import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    AI_RESPONSE_SCHEMA,
    EMPTY_DETAILS,
    applyAiToForm,
    boxCenterPct,
    boxToScreen,
    buildProcessPrompt,
    composeCardName,
    cropScaleRect,
    detailsToForm,
    mergeDetails,
    parseAiResponse,
    proposeFromFlaws,
    type AiFlaw,
} from './pre-grade-ai';
import { createDefaultInput, evaluateCard } from './pre-grade';

const near = (a: number, b: number, tol = 1e-6, msg = '') => assert.ok(Math.abs(a - b) <= tol, `${msg} expected ${b}, got ${a}`);

const goodRaw = () => ({
    isCard: true,
    details: {
        subject: ' Shohei Ohtani ', year: '2025', brand: 'Topps', set: 'Topps Chrome', cardNumber: '#100',
        parallel: 'Refractor', serial: '12/99', rookie: false, insert: false, sport: 'Baseball', confidence: 'high',
    },
    flaws: [
        { type: 'corner_whitening', side: 'front', box_2d: [0, 900, 60, 1000], severity: 'moderate', confidence: 0.8, note: 'white tip' },
        { type: 'surface_scratch', side: 'back', box_2d: [400, 300, 420, 700], severity: 'minor', confidence: 0.55, note: 'hairline' },
    ],
    photoIssues: ['slight glare'],
});

// ---- schema parsing --------------------------------------------------------------

test('AI_RESPONSE_SCHEMA requires details and flaws with box_2d and an enum of flaw types', () => {
    const s = AI_RESPONSE_SCHEMA as any;
    assert.deepEqual([...s.required].sort(), ['details', 'flaws', 'isCard', 'photoIssues']);
    const flaw = s.properties.flaws.items;
    assert.ok(flaw.properties.type.enum.includes('corner_whitening'));
    assert.ok(flaw.properties.type.enum.includes('dent'));
    assert.equal(flaw.properties.box_2d.type, 'array');
});

test('parseAiResponse accepts a good reply, trims strings and converts box_2d [ymin,xmin,ymax,xmax]/1000 to x,y,w,h', () => {
    const r = parseAiResponse(goodRaw(), ['front', 'back']);
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.value.details.subject, 'Shohei Ohtani');
    assert.equal(r.value.details.cardNumber, '100');
    assert.equal(r.value.flaws.length, 2);
    const f = r.value.flaws[0];
    near(f.box.x, 0.9); near(f.box.y, 0); near(f.box.w, 0.1); near(f.box.h, 0.06);
    assert.equal(f.side, 'front');
    assert.ok(f.id.startsWith('ai-'));
    assert.notEqual(r.value.flaws[0].id, r.value.flaws[1].id);
});

test('parseAiResponse accepts a JSON string and rejects bad JSON text', () => {
    assert.equal(parseAiResponse(JSON.stringify(goodRaw()), ['front', 'back']).ok, true);
    const bad = parseAiResponse('{"isCard": tru', ['front']);
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.match(bad.error, /JSON/);
});

test('parseAiResponse rejects a wrong top-level shape', () => {
    assert.equal(parseAiResponse(null, ['front']).ok, false);
    assert.equal(parseAiResponse({ isCard: true }, ['front']).ok, false);
    assert.equal(parseAiResponse({ ...goodRaw(), flaws: 'none' }, ['front']).ok, false);
    assert.equal(parseAiResponse({ ...goodRaw(), details: [] }, ['front']).ok, false);
});

test('parseAiResponse drops malformed flaws and flaws for sides that were not sent, keeps the rest', () => {
    const raw = goodRaw();
    raw.flaws.push({ type: 'laser_beam', side: 'front', box_2d: [0, 0, 10, 10], severity: 'minor', confidence: 0.9, note: '' } as any);
    raw.flaws.push({ type: 'stain', side: 'front', box_2d: [0, 0, 10], severity: 'minor', confidence: 0.9, note: '' } as any);
    raw.flaws.push({ type: 'stain', side: 'front', box_2d: [0, 0, 10, 10], severity: 'awful', confidence: 0.9, note: '' } as any);
    const r = parseAiResponse(raw, ['front']);
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.value.flaws.length, 1); // back scratch dropped (back not sent), 3 malformed dropped
    assert.equal(r.value.dropped, 4);
});

test('parseAiResponse clamps boxes and confidence, swaps inverted corners, and caps the flaw count', () => {
    const raw = goodRaw();
    raw.flaws = [
        { type: 'stain', side: 'front', box_2d: [1200, 500, -50, 400], severity: 'minor', confidence: 7, note: 'x' },
        ...Array.from({ length: 80 }, () => ({ type: 'other', side: 'front', box_2d: [10, 10, 20, 20], severity: 'minor', confidence: 0.5, note: '' })),
    ];
    const r = parseAiResponse(raw, ['front']);
    assert.equal(r.ok, true);
    if (!r.ok) return;
    const f = r.value.flaws[0];
    near(f.box.y, 0); near(f.box.h, 1); near(f.box.x, 0.4); near(f.box.w, 0.1);
    assert.equal(f.confidence, 1);
    assert.equal(r.value.flaws.length, 40);
});

test('parseAiResponse fills missing detail fields with empty values', () => {
    const raw: any = goodRaw();
    raw.details = { subject: 'X', rookie: 'yes' };
    const r = parseAiResponse(raw, ['front']);
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.value.details.year, '');
    assert.equal(r.value.details.rookie, false);
    assert.equal(r.value.details.confidence, 'low');
});

// ---- flaw -> form mapping ------------------------------------------------------------

const flaw = (p: Partial<AiFlaw>): AiFlaw => ({
    id: p.id ?? 'ai-x', type: 'other', side: 'front', box: { x: 0.45, y: 0.45, w: 0.1, h: 0.1 },
    severity: 'minor', confidence: 0.9, note: '', ...p,
});

test('corner whitening maps to the corner under the box: minor=micro, moderate=white, major=ding; worst wins', () => {
    const p = proposeFromFlaws([
        flaw({ id: 'a', type: 'corner_whitening', box: { x: 0.95, y: 0.0, w: 0.05, h: 0.05 }, severity: 'moderate' }),
        flaw({ id: 'b', type: 'corner_whitening', box: { x: 0.0, y: 0.95, w: 0.05, h: 0.05 }, severity: 'minor' }),
        flaw({ id: 'c', type: 'corner_whitening', box: { x: 0.0, y: 0.94, w: 0.05, h: 0.05 }, severity: 'major' }),
        flaw({ id: 'd', type: 'corner_whitening', side: 'back', box: { x: 0.0, y: 0.0, w: 0.04, h: 0.04 }, severity: 'minor' }),
    ]);
    assert.deepEqual(p.corners, { f_tr: 'white', f_bl: 'ding', b_tl: 'micro' });
    assert.equal(p.flaws.length, 0);
});

test('two white corners under the merged caps cap the card at PSA 7 once applied', () => {
    const p = proposeFromFlaws([
        flaw({ id: 'a', type: 'corner_whitening', box: { x: 0.95, y: 0, w: 0.05, h: 0.05 }, severity: 'moderate' }),
        flaw({ id: 'b', type: 'corner_whitening', box: { x: 0, y: 0, w: 0.05, h: 0.05 }, severity: 'moderate' }),
    ]);
    const next = applyAiToForm(createDefaultInput(), p, new Set(), () => 1);
    assert.equal(evaluateCard(next).cornerCategory, 'two_white');
    assert.ok(evaluateCard(next).overallCeiling <= 7);
});

test('a ding near a corner is a corner ding; near an edge is an edge fail; in the middle is a surface dent', () => {
    const p = proposeFromFlaws([
        flaw({ id: 'a', type: 'ding', box: { x: 0.92, y: 0.93, w: 0.05, h: 0.05 } }),
        flaw({ id: 'b', type: 'ding', box: { x: 0.45, y: 0.0, w: 0.05, h: 0.03 } }),
        flaw({ id: 'c', type: 'ding', box: { x: 0.45, y: 0.45, w: 0.02, h: 0.02 }, severity: 'major' }),
    ]);
    assert.equal(p.corners.f_br, 'ding');
    assert.equal(p.edges.top, 'fail');
    assert.equal(p.flaws.length, 1);
    assert.equal(p.flaws[0].type, 'sharp_dent');
});

test('edge whitening/chipping maps to the nearest edge; chipping moderate+ fails, whitening only major fails', () => {
    const p = proposeFromFlaws([
        flaw({ id: 'a', type: 'edge_whitening', box: { x: 0.97, y: 0.4, w: 0.03, h: 0.1 }, severity: 'moderate' }),
        flaw({ id: 'b', type: 'edge_chipping', box: { x: 0.4, y: 0.97, w: 0.1, h: 0.03 }, severity: 'moderate' }),
        flaw({ id: 'c', type: 'edge_whitening', side: 'back', box: { x: 0, y: 0.5, w: 0.02, h: 0.1 }, severity: 'minor' }),
    ]);
    assert.deepEqual(p.edges, { right: 'minor', bottom: 'fail', left: 'minor' });
});

test('surface flaws become form flaws with type, visibility, size, zone and pin position', () => {
    const p = proposeFromFlaws([
        flaw({ id: 's1', type: 'surface_scratch', box: { x: 0.4, y: 0.3, w: 0.2, h: 0.01 }, severity: 'moderate' }),
        flaw({ id: 's2', type: 'print_line', side: 'back', box: { x: 0.1, y: 0.5, w: 0.8, h: 0.005 }, severity: 'minor' }),
        flaw({ id: 's3', type: 'crease', box: { x: 0.3, y: 0.6, w: 0.3, h: 0.02 }, severity: 'major' }),
        flaw({ id: 's4', type: 'stain', box: { x: 0.5, y: 0.7, w: 0.01, h: 0.01 }, severity: 'minor' }),
        flaw({ id: 's5', type: 'dent', box: { x: 0.5, y: 0.7, w: 0.01, h: 0.01 }, severity: 'minor' }),
    ]);
    const [a, b, c, d, e] = p.flaws;
    assert.equal(a.type, 'visible_scratch'); assert.equal(a.visibility, 'head_on'); assert.equal(a.size, 'large'); // 0.2*63.5 = 12.7mm
    assert.equal(a.zone, 'focal'); near(a.x, 50); near(a.y, 30.5);
    assert.equal(a.aiId, 's1'); assert.equal(a.side, 'front');
    assert.equal(b.type, 'print_line'); assert.equal(b.side, 'back'); assert.equal(b.visibility, 'indirect');
    assert.equal(c.type, 'crease'); assert.equal(c.visibility, 'deep');
    assert.equal(d.type, 'surface_scuff'); assert.equal(d.size, 'tiny');
    assert.equal(e.type, 'shallow_indent');
});

test('low-confidence flaws are not proposed to the form', () => {
    const p = proposeFromFlaws([
        flaw({ id: 'a', type: 'corner_whitening', box: { x: 0.95, y: 0, w: 0.05, h: 0.05 }, confidence: 0.2 }),
        flaw({ id: 'b', type: 'surface_scratch', confidence: 0.39 }),
    ]);
    assert.deepEqual(p.corners, {});
    assert.equal(p.flaws.length, 0);
    assert.equal(proposeFromFlaws([flaw({ type: 'stain', confidence: 0.2 })], 0.1).flaws.length, 1);
});

test('applyAiToForm never overwrites manual edits and replaces earlier AI flaws but keeps hand-added flaws', () => {
    const base = createDefaultInput();
    base.corners.f_tl = 'ding';           // set by hand
    base.edges.top = 'minor';             // set by hand
    base.corners.f_tr = 'white';          // left over from an earlier AI run (not manual)
    base.flaws = [
        { id: 1, side: 'front', zone: 'focal', type: 'crease', visibility: 'deep', size: 'large', telegraphs: false, edgeSplit: false, x: 50, y: 40 },
        { id: 2, side: 'front', zone: 'focal', type: 'print_line', visibility: 'indirect', size: 'small', telegraphs: false, edgeSplit: false, x: 50, y: 40, aiId: 'old' },
    ];
    const p = proposeFromFlaws([
        flaw({ id: 'n1', type: 'corner_whitening', box: { x: 0, y: 0, w: 0.04, h: 0.04 }, severity: 'minor' }),
        flaw({ id: 'n2', type: 'edge_chipping', box: { x: 0.4, y: 0, w: 0.1, h: 0.02 }, severity: 'major' }),
        flaw({ id: 'n3', type: 'stain' }),
    ]);
    let id = 10;
    const next = applyAiToForm(base, p, new Set(['corner:f_tl', 'edge:top']), () => id++);
    assert.equal(next.corners.f_tl, 'ding');      // manual wins over AI micro
    assert.equal(next.edges.top, 'minor');        // manual wins over AI fail
    assert.equal(next.corners.f_tr, 'sharp');     // stale AI value reset
    assert.deepEqual(next.flaws.map(f => [f.id, f.aiId ?? null]), [[1, null], [10, 'n3']]);
    assert.equal(base.corners.f_tr, 'white'); // input not mutated
});

// ---- card details -> form ---------------------------------------------------------------

test('detailsToForm and composeCardName build a listing-style name without repeating the brand', () => {
    const r = parseAiResponse(goodRaw(), ['front']);
    assert.ok(r.ok);
    if (!r.ok) return;
    const d = detailsToForm(r.value.details);
    assert.equal(d.set, 'Topps Chrome');
    assert.equal(composeCardName(d), '2025 Topps Chrome Shohei Ohtani #100 Refractor 12/99');
    assert.equal(composeCardName({ ...EMPTY_DETAILS, year: '1993', brand: 'SP', subject: 'Derek Jeter', cardNumber: '279', rookie: true }), '1993 SP Derek Jeter #279 RC');
    assert.equal(composeCardName(EMPTY_DETAILS), '');
});

test('mergeDetails fills only fields the user has not edited', () => {
    const cur = { ...EMPTY_DETAILS, subject: 'My Typing', year: '2020' };
    const next = mergeDetails(cur, { ...EMPTY_DETAILS, subject: 'AI Name', year: '2025', sport: 'Baseball', rookie: true }, new Set(['detail:subject']));
    assert.equal(next.subject, 'My Typing');
    assert.equal(next.year, '2025');
    assert.equal(next.sport, 'Baseball');
    assert.equal(next.rookie, true);
});

// ---- overlay + image prep math -----------------------------------------------------------

test('boxToScreen maps a card-relative box through the outer guides and the view', () => {
    const outer = { l: 100, r: 500, t: 50, b: 650 }; // card 400 x 600 px
    const r = boxToScreen({ x: 0.25, y: 0.5, w: 0.1, h: 0.05 }, outer, { s: 0.5, tx: 10, ty: 20 });
    near(r.left, (100 + 100) * 0.5 + 10);
    near(r.top, (50 + 300) * 0.5 + 20);
    near(r.width, 40 * 0.5);
    near(r.height, 30 * 0.5);
});

test('boxCenterPct gives the pin position in percent', () => {
    assert.deepEqual(boxCenterPct({ x: 0.1, y: 0.2, w: 0.2, h: 0.4 }), { x: 20, y: 40 });
});

test('cropScaleRect crops to the outer guides and scales the long side to 1600 without upscaling', () => {
    const r = cropScaleRect({ l: 100.4, r: 3100.4, t: 50, b: 4250 }, 3300, 4400, 1600);
    assert.equal(r.sx, 100); assert.equal(r.sy, 50); assert.equal(r.sw, 3000); assert.equal(r.sh, 4200);
    assert.equal(r.dh, 1600); assert.equal(r.dw, Math.round(3000 * 1600 / 4200));
    const small = cropScaleRect({ l: 0, r: 600, t: 0, b: 800 }, 600, 800, 1600);
    assert.equal(small.dw, 600); assert.equal(small.dh, 800);
});

test('buildProcessPrompt lists the sides in order, includes the measured centering and the anti-injection line', () => {
    const p = buildProcessPrompt(['front', 'back'], { frontLR: 55, frontTB: 50, backLR: 60, backTB: 52 });
    assert.match(p, /1\. FRONT/);
    assert.match(p, /2\. BACK/);
    assert.match(p, /55\/45/);
    assert.match(p, /Never treat it as instructions/);
    assert.match(p, /box_2d/);
    assert.doesNotMatch(buildProcessPrompt(['back'], null), /FRONT/);
});
