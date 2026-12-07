import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    CORNER_KEYS,
    EDGE_KEYS,
    FLAW_TYPE_LABELS,
    PRESETS,
    ZONES,
    buildProbabilityDistribution,
    createDefaultInput,
    deriveCornerCategory,
    deriveEdgeCategory,
    detectZoneFromCoords,
    evaluateCard,
    evaluateCentering,
    evaluateEV,
    evaluateSingleFlaw,
    formatPreGradeReport,
    formatSignedMoney,
    getPreset,
    type CornerKey,
    type CornerState,
    type EdgeKey,
    type EdgeState,
    type Flaw,
    type PreGradeInput,
} from './pre-grade';
import { GOLDEN, type GoldenCorners, type GoldenEdges, type GoldenScenario } from './pre-grade-golden';

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function cornersFor(category: GoldenCorners): Record<CornerKey, CornerState> {
    const c = Object.fromEntries(CORNER_KEYS.map(k => [k, 'sharp'])) as Record<CornerKey, CornerState>;
    if (category === 'whisper_soft') c.f_tl = 'micro';
    if (category === 'visible_touch') c.f_tl = 'white';
    if (category === 'two_soft') { c.f_tl = 'micro'; c.b_br = 'white'; }
    if (category === 'dinged') c.f_tl = 'ding';
    return c;
}

function edgesFor(category: GoldenEdges): Record<EdgeKey, EdgeState> {
    const e = Object.fromEntries(EDGE_KEYS.map(k => [k, 'pass'])) as Record<EdgeKey, EdgeState>;
    if (category === 'minor_rough') e.top = 'minor';
    if (category === 'light_chipping') e.top = 'fail';
    if (category === 'heavy_chipping') { e.top = 'fail'; e.left = 'fail'; }
    return e;
}

function inputFromGolden(s: GoldenScenario): PreGradeInput {
    const input = createDefaultInput();
    input.stock = s.stock;
    input.corners = cornersFor(s.corners);
    input.edges = edgesFor(s.edges);
    input.centering = { ...s.centering };
    input.flaws = s.flaws.map((f, i) => ({
        id: i + 1,
        x: 50,
        y: 50,
        ...f,
    })) as Flaw[];
    return input;
}

function flaw(partial: Partial<Flaw> & Pick<Flaw, 'side' | 'type'>): Flaw {
    return {
        id: 1,
        zone: partial.side === 'front' ? 'focal' : 'stat_box',
        visibility: 'head_on',
        size: 'small',
        telegraphs: false,
        edgeSplit: false,
        x: 50,
        y: 50,
        ...partial,
    };
}

const near = (a: number, b: number, eps = 1e-3) => assert.ok(Math.abs(a - b) <= eps, `${a} !~ ${b}`);

// ---------------------------------------------------------------------------
// Parity with the original precalculator-base.html engine (golden values)
// ---------------------------------------------------------------------------

test('parity: the port reproduces the original engine on every golden scenario', () => {
    assert.ok(GOLDEN.length >= 25);
    for (const s of GOLDEN) {
        const ev = evaluateCard(inputFromGolden(s));
        assert.equal(ev.overallCeiling, s.expect.overallCeiling, `${s.name}: ceiling`);
        assert.equal(ev.mostLikely, s.expect.mostLikely, `${s.name}: mostLikely`);
        assert.deepEqual(ev.probs, s.expect.probs, `${s.name}: probs`);
        assert.equal(ev.stackingNote, s.expect.stackingNote, `${s.name}: stackingNote`);
        assert.equal(ev.hasN1Risk, s.expect.hasN1Risk, `${s.name}: n1`);
        assert.equal(ev.weakestFactor.name, s.expect.weakest.name, `${s.name}: weakest name`);
        assert.equal(ev.weakestFactor.ceiling, s.expect.weakest.ceiling, `${s.name}: weakest ceiling`);
        near(ev.weakestFactor.score, s.expect.weakest.score);
        assert.equal(ev.factors.length, s.expect.factors.length, `${s.name}: factor count`);
        s.expect.factors.forEach((f, i) => {
            const got = ev.factors[i];
            assert.equal(got.name, f.name, `${s.name}: factor ${i} name`);
            assert.equal(got.ceiling, f.ceiling, `${s.name}: factor ${i} ceiling`);
            near(got.score, f.score);
            assert.equal(got.isGrace, f.isGrace, `${s.name}: factor ${i} grace`);
            assert.equal(got.gemChance, f.gemChance, `${s.name}: factor ${i} gemChance`);
            assert.equal(got.detail, f.detail, `${s.name}: factor ${i} detail`);
        });

        const money = evaluateEV(ev, s.ev);
        assert.equal(`$${money.gross.toFixed(2)}`, s.expect.evGross, `${s.name}: gross EV`);
        assert.equal(formatSignedMoney(money.net), s.expect.evNet, `${s.name}: net EV`);
        const label = { strong_submit: 'Strong Submit', marginal: 'Coin Flip / Marginal', sell_raw: 'Sell Raw', do_not_submit: 'Do Not Submit' }[money.verdict];
        assert.equal(label, s.expect.evVerdict, `${s.name}: EV verdict`);
    }
});

test('parity: the four original quick-scenario presets match the golden scenarios', () => {
    for (const [presetId, goldenName] of [
        ['clean_gem', 'clean'],
        ['back_hairline', 'back_hairline'],
        ['back_dimple', 'back_dimple'],
        ['front_color_loss', 'front_color_loss'],
    ] as const) {
        const preset = getPreset(presetId);
        const s = GOLDEN.find(g => g.name === goldenName)!;
        const ev = evaluateCard(preset.input);
        assert.deepEqual(ev.probs, s.expect.probs, presetId);
        assert.equal(ev.overallCeiling, s.expect.overallCeiling, presetId);
        assert.equal(ev.mostLikely, s.expect.mostLikely, presetId);
    }
    assert.ok(PRESETS.some(p => p.id === 'reset'));
});

// ---------------------------------------------------------------------------
// Fix: centering beyond 80 on the front used to produce NaN probabilities
// ---------------------------------------------------------------------------

test('centering: front worse than 80/20 caps at PSA 4 and puts 100% in the <=5 bucket (original produced NaN)', () => {
    const input = createDefaultInput();
    input.centering = { frontLR: 84, frontTB: 50, backLR: 50, backTB: 95 };
    const c = evaluateCentering(input.centering);
    assert.equal(c.ceiling, 4);
    const ev = evaluateCard(input);
    assert.equal(ev.overallCeiling, 4);
    assert.deepEqual(ev.probs, { 5: 100, 6: 0, 7: 0, 8: 0, 9: 0, 10: 0 });
    assert.equal(ev.mostLikely, 5);
    const money = evaluateEV(ev, { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 });
    assert.ok(Number.isFinite(money.gross) && Number.isFinite(money.net));
});

test('probability distribution always sums to 100 for every ceiling and score', () => {
    for (const ceiling of [4, 5, 6, 7, 8, 9, 10]) {
        for (let score = 4; score <= 10; score += 0.25) {
            for (const gem of [0, 0.15, 0.55, 0.85]) {
                const b = buildProbabilityDistribution(ceiling, score, gem);
                const sum = Object.values(b).reduce((a, n) => a + n, 0);
                assert.equal(sum, 100, `ceiling ${ceiling} score ${score} gem ${gem}`);
                assert.ok(Object.values(b).every(n => Number.isFinite(n) && n >= 0));
            }
        }
    }
});

// ---------------------------------------------------------------------------
// Centering
// ---------------------------------------------------------------------------

test('centering: ceilings follow the PSA modern cutoffs and the 54-55 / 72-75 grace window', () => {
    const c = (frontLR: number, backLR = 50) => evaluateCentering({ frontLR, frontTB: 50, backLR, backTB: 50 });
    assert.equal(c(50).ceiling, 10);
    assert.equal(c(55).ceiling, 10);
    assert.equal(c(55).isBorderlineGem, true);
    assert.equal(c(53).isBorderlineGem, false);
    assert.equal(c(56).ceiling, 9);
    assert.equal(c(61).ceiling, 8);
    assert.equal(c(66).ceiling, 7);
    assert.equal(c(71).ceiling, 6);
    assert.equal(c(76).ceiling, 5);
    assert.equal(c(81).ceiling, 4);
    assert.equal(c(50, 75).ceiling, 10);
    assert.equal(c(50, 72).isBorderlineGem, true);
    assert.equal(c(50, 76).ceiling, 9);
    assert.equal(c(50, 91).ceiling, 8);
    assert.equal(c(50).hint, 'Well within PSA 10 modern centering standards.');
    assert.equal(c(55).hint, 'Borderline 54–55/45: counts as 1 PSA 10 grace point.');
    assert.equal(c(62).hint, 'Worst axis caps centering at PSA 8.');
});

test('centering: exact boundaries match the reference table shown on the page', () => {
    const front = (n: number) => evaluateCentering({ frontLR: n, frontTB: 50, backLR: 50, backTB: 50 }).ceiling;
    assert.deepEqual([55, 60, 65, 70, 75, 80].map(front), [10, 9, 8, 7, 6, 5]);
    assert.deepEqual([56, 61, 66, 71, 76, 81].map(front), [9, 8, 7, 6, 5, 4]);
    const back = (n: number) => evaluateCentering({ frontLR: 50, frontTB: 50, backLR: 50, backTB: n }).ceiling;
    assert.deepEqual([75, 90, 91, 95].map(back), [10, 9, 8, 8]);
});

// ---------------------------------------------------------------------------
// Corners and edges (8-corner / 4-edge inputs fold into the base's categories)
// ---------------------------------------------------------------------------

test('corners: eight per-corner states reduce to the calibrated categories, including 2+ whites', () => {
    const base = (): Record<CornerKey, CornerState> => cornersFor('razor_sharp');
    assert.equal(deriveCornerCategory(base()), 'razor_sharp');
    assert.equal(deriveCornerCategory({ ...base(), b_bl: 'micro' }), 'whisper_soft');
    assert.equal(deriveCornerCategory({ ...base(), b_bl: 'white' }), 'visible_touch');
    // 2+ micros, or 1 white plus any micros, still fold into two_soft (cap 8)
    assert.equal(deriveCornerCategory({ ...base(), b_bl: 'micro', f_tr: 'micro' }), 'two_soft');
    assert.equal(deriveCornerCategory({ ...base(), b_bl: 'white', f_tr: 'micro', f_tl: 'micro' }), 'two_soft');
    // 3+ micros (no whites) stay two_soft — same as 2, matching the checklist (count of micros >= 2)
    assert.equal(deriveCornerCategory({ ...base(), b_bl: 'micro', f_tr: 'micro', f_tl: 'micro' }), 'two_soft');
    assert.equal(deriveCornerCategory({ ...base(), b_bl: 'micro', f_tr: 'micro', f_tl: 'micro', f_br: 'micro' }), 'two_soft');
    // 2 or more white touches are their own, stricter category (cap 7)
    assert.equal(deriveCornerCategory({ ...base(), b_bl: 'white', f_tr: 'white' }), 'two_white');
    // 3+ white touches are scored the same as 2 (checklist: count of whites >= 2 → cap 7)
    assert.equal(deriveCornerCategory({ ...base(), b_bl: 'white', f_tr: 'white', f_tl: 'white' }), 'two_white');
    assert.equal(deriveCornerCategory({ ...base(), b_bl: 'white', f_tr: 'white', f_tl: 'white', f_br: 'white' }), 'two_white');
    // Whites win over micros when there are 2+ whites
    assert.equal(deriveCornerCategory({ ...base(), b_bl: 'white', f_tr: 'white', f_tl: 'micro' }), 'two_white');
    assert.equal(deriveCornerCategory({ ...base(), b_bl: 'ding' }), 'dinged');
    // A ding always wins, even with two white touches
    assert.equal(deriveCornerCategory({ ...base(), b_bl: 'ding', f_tr: 'micro' }), 'dinged');
    assert.equal(deriveCornerCategory({ ...base(), b_bl: 'ding', f_tr: 'white', f_tl: 'white' }), 'dinged');
});

test('corners: stricter caps — 1 white touch = 8, 2 whites = 7, 3+ whites stay at 7', () => {
    const input = createDefaultInput();

    // 1 micro-touch is unchanged (PSA 9)
    input.corners = { ...input.corners, f_tl: 'micro' };
    let ev = evaluateCard(input);
    assert.equal(ev.cornerCategory, 'whisper_soft');
    assert.equal(ev.factors.find(f => f.name === 'Base Corners')!.ceiling, 9);
    assert.equal(ev.overallCeiling, 9);

    // 1 white touch now caps at PSA 8 (was 9 under the base calibration)
    input.corners = { ...createDefaultInput().corners, f_tl: 'white' };
    ev = evaluateCard(input);
    assert.equal(ev.cornerCategory, 'visible_touch');
    const oneWhite = ev.factors.find(f => f.name === 'Base Corners')!;
    assert.equal(oneWhite.ceiling, 8);
    assert.equal(oneWhite.score, 8.0);
    assert.equal(oneWhite.detail, '1 Visible White Touch');
    assert.equal(ev.overallCeiling, 8);

    // 2 white touches cap at PSA 7
    input.corners = { ...createDefaultInput().corners, f_tl: 'white', b_br: 'white' };
    ev = evaluateCard(input);
    assert.equal(ev.cornerCategory, 'two_white');
    const twoWhite = ev.factors.find(f => f.name === 'Base Corners')!;
    assert.equal(twoWhite.ceiling, 7);
    assert.equal(twoWhite.score, 6.8);
    assert.equal(twoWhite.detail, '2+ White / Blunted Corners');
    assert.equal(ev.overallCeiling, 7);

    // 3+ white touches stay at the same PSA 7 cap as 2 (checklist: count of whites >= 2)
    input.corners = { ...createDefaultInput().corners, f_tl: 'white', f_tr: 'white', b_br: 'white' };
    ev = evaluateCard(input);
    assert.equal(ev.cornerCategory, 'two_white');
    assert.equal(ev.factors.find(f => f.name === 'Base Corners')!.ceiling, 7);
    assert.equal(ev.overallCeiling, 7);

    input.corners = { ...createDefaultInput().corners, f_tl: 'white', f_tr: 'white', f_bl: 'white', b_br: 'white' };
    ev = evaluateCard(input);
    assert.equal(ev.factors.find(f => f.name === 'Base Corners')!.ceiling, 7);
    assert.equal(ev.overallCeiling, 7);

    // 2+ or 3+ micros still cap at PSA 8, not 7
    input.corners = { ...createDefaultInput().corners, f_tl: 'micro', f_tr: 'micro', f_bl: 'micro' };
    ev = evaluateCard(input);
    assert.equal(ev.cornerCategory, 'two_soft');
    assert.equal(ev.factors.find(f => f.name === 'Base Corners')!.ceiling, 8);
    assert.equal(ev.overallCeiling, 8);

    // A ding still forces PSA 6, ahead of any white-touch count
    input.corners = { ...createDefaultInput().corners, f_tl: 'white', f_tr: 'white', b_br: 'ding' };
    ev = evaluateCard(input);
    assert.equal(ev.cornerCategory, 'dinged');
    assert.equal(ev.factors.find(f => f.name === 'Base Corners')!.ceiling, 6);
    assert.equal(ev.overallCeiling, 6);
});

test('edges: four per-edge states reduce to the base calibration categories', () => {
    const base = (): Record<EdgeKey, EdgeState> => edgesFor('clean');
    assert.equal(deriveEdgeCategory(base()), 'clean');
    assert.equal(deriveEdgeCategory({ ...base(), left: 'minor' }), 'minor_rough');
    assert.equal(deriveEdgeCategory({ ...base(), left: 'minor', right: 'minor' }), 'minor_rough');
    assert.equal(deriveEdgeCategory({ ...base(), left: 'fail' }), 'light_chipping');
    assert.equal(deriveEdgeCategory({ ...base(), left: 'fail', top: 'minor' }), 'light_chipping');
    assert.equal(deriveEdgeCategory({ ...base(), left: 'fail', right: 'fail' }), 'heavy_chipping');
});

test('corners and edges feed the weakest-link ceiling and the desk breakdown', () => {
    const input = createDefaultInput();
    input.corners.f_tr = 'ding';
    input.edges.top = 'fail';
    input.edges.bottom = 'fail';
    const ev = evaluateCard(input);
    assert.equal(ev.overallCeiling, 6);
    const names = ev.factors.map(f => f.name);
    assert.deepEqual(names.slice(0, 3), ['Centering', 'Base Corners', 'Base Edges']);
    assert.equal(ev.factors[1].detail, 'Dinged / Bent Corner');
    assert.equal(ev.factors[2].detail, 'Heavy Chipping / Edge Nick');
});

// ---------------------------------------------------------------------------
// Authenticity gate (added from the checklist)
// ---------------------------------------------------------------------------

test('gate: a failed authenticity/alteration check flags no-grade risk and a do-not-submit verdict', () => {
    const input = createDefaultInput();
    assert.equal(evaluateCard(input).killSwitch, false);

    input.gate = { dimensions: true, ink: false, altered: false };
    const ev = evaluateCard(input);
    assert.equal(ev.killSwitch, true);
    assert.deepEqual(ev.killReasons, ['Trimming / dimension mismatch (N1 risk)']);
    assert.deepEqual(ev.probs, { 5: 0, 6: 0, 7: 0, 8: 0, 9: 0, 10: 0 });
    assert.equal(ev.overallCeiling, 5);

    const money = evaluateEV(ev, { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 });
    assert.equal(money.verdict, 'do_not_submit');
    assert.equal(money.gross, 0);
    assert.equal(money.net, -75);

    input.gate = { dimensions: true, ink: true, altered: true };
    assert.equal(evaluateCard(input).killReasons.length, 3);
});

// ---------------------------------------------------------------------------
// Print quality (added from the checklist's print-registration check)
// ---------------------------------------------------------------------------

test('print quality: pass adds nothing, minor uses a grace point, fail caps at PSA 8', () => {
    const clean = evaluateCard(createDefaultInput());
    assert.equal(clean.factors.some(f => f.name === 'Print Quality'), false);

    const minor = createDefaultInput();
    minor.print = 'minor';
    const m = evaluateCard(minor);
    const mf = m.factors.find(f => f.name === 'Print Quality')!;
    assert.equal(mf.isGrace, true);
    assert.equal(mf.ceiling, 10);
    assert.equal(m.overallCeiling, 10);
    assert.equal(m.graceCount, 1);

    minor.flaws = [flaw({ side: 'back', type: 'hairline_gloss', visibility: 'indirect', size: 'small' })];
    const stacked = evaluateCard(minor);
    assert.equal(stacked.overallCeiling, 9);
    assert.equal(stacked.probs[10], 0);
    assert.match(stacked.stackingNote, /2 borderline grace flaws/);

    const fail = createDefaultInput();
    fail.print = 'fail';
    const f = evaluateCard(fail);
    assert.equal(f.overallCeiling, 8);
    assert.equal(f.factors.find(x => x.name === 'Print Quality')!.ceiling, 8);
});

// ---------------------------------------------------------------------------
// Flaw engine spot checks (behavioural, independent of golden file)
// ---------------------------------------------------------------------------

test('flaw engine: telegraphing and edge split force structural ceilings', () => {
    const tele = evaluateSingleFlaw(flaw({ side: 'back', type: 'pinpoint_dimple', visibility: 'indirect', size: 'tiny', telegraphs: true }), 'chromium');
    assert.equal(tele.ceiling, 6);
    assert.equal(tele.isGraceEligible, false);
    const cut = evaluateSingleFlaw(flaw({ side: 'front', type: 'true_cut', edgeSplit: true }), 'chromium');
    assert.equal(cut.n1Risk, true);
    assert.equal(cut.ceiling, 5);
    assert.equal(evaluateCard({ ...createDefaultInput(), flaws: [flaw({ side: 'front', type: 'true_cut', edgeSplit: true })] }).hasN1Risk, true);
});

test('flaw engine: every flaw type yields a bounded score and ceiling for every side, visibility and size', () => {
    for (const type of Object.keys(FLAW_TYPE_LABELS) as Array<keyof typeof FLAW_TYPE_LABELS>) {
        for (const side of ['front', 'back'] as const) {
            for (const visibility of ['indirect', 'head_on', 'deep'] as const) {
                for (const size of ['tiny', 'small', 'medium', 'large'] as const) {
                    const r = evaluateSingleFlaw(flaw({ side, type, visibility, size, zone: ZONES[side][0].id }), 'matte');
                    assert.ok(r.baseScore >= 4 && r.baseScore <= 10, `${type}/${side}/${visibility}/${size}`);
                    assert.ok(r.ceiling >= 4 && r.ceiling <= 10);
                }
            }
        }
    }
});

test('zone detection from canvas coordinates', () => {
    assert.equal(detectZoneFromCoords('front', 5, 5), 'corner_tl');
    assert.equal(detectZoneFromCoords('front', 95, 95), 'corner_br');
    assert.equal(detectZoneFromCoords('front', 5, 50), 'border');
    assert.equal(detectZoneFromCoords('back', 95, 50), 'border_back');
    assert.equal(detectZoneFromCoords('front', 50, 36), 'focal');
    assert.equal(detectZoneFromCoords('front', 50, 66), 'solid');
    assert.equal(detectZoneFromCoords('front', 20, 30), 'busy');
    assert.equal(detectZoneFromCoords('back', 50, 24), 'solid_back');
    assert.equal(detectZoneFromCoords('back', 50, 55), 'stat_box');
    assert.equal(detectZoneFromCoords('back', 50, 82), 'fine_print');
});

// ---------------------------------------------------------------------------
// EV (submit vs sell raw) and break-even gem rate (added from the checklist)
// ---------------------------------------------------------------------------

test('EV: verdict thresholds follow the base (>= +$15 strong, >= -$5 marginal, else sell raw)', () => {
    const ev = evaluateCard(createDefaultInput()); // clean gem: 85/13/2
    const at = (v10: number) => evaluateEV(ev, { raw: 50, fee: 25, v10, v9: 65, v8: 35 });
    assert.equal(at(160).verdict, 'strong_submit');
    assert.equal(at(160).net.toFixed(2), '70.15');
    assert.equal(at(0).verdict, 'sell_raw');
    const marginal = evaluateEV(ev, { raw: 0, fee: 0, v10: 0, v9: 0, v8: 0 });
    assert.equal(marginal.verdict, 'marginal');
    assert.equal(marginal.net, 0);
});

test('EV: sub-8 grades are valued as fixed fractions of the PSA 8 comp (0.72 / 0.52 / 0.35)', () => {
    const input = createDefaultInput();
    input.corners.f_tl = 'ding'; // ceiling 6: 42% <=5, 58% PSA 6
    const ev = evaluateCard(input);
    const r = evaluateEV(ev, { raw: 0, fee: 0, v10: 100, v9: 100, v8: 100 });
    near(r.gross, 0.58 * 52 + 0.42 * 35, 1e-9);
});

test('EV: break-even gem rate = (raw + fee - PSA 9 comp) / (PSA 10 comp - PSA 9 comp), clamped 0..100', () => {
    const ev = evaluateCard(createDefaultInput());
    const be = (raw: number, fee: number, v10: number, v9: number) => evaluateEV(ev, { raw, fee, v10, v9, v8: 0 }).breakEvenGemRate;
    assert.equal(be(45, 25, 150, 60), 11);
    assert.equal(be(10, 5, 150, 60), 0);
    assert.equal(be(500, 25, 150, 60), 100);
    assert.equal(be(45, 25, 60, 60), null);
    assert.equal(be(45, 25, 50, 60), null);
});

test('EV: non-numeric or negative inputs are treated as zero', () => {
    const ev = evaluateCard(createDefaultInput());
    const r = evaluateEV(ev, { raw: Number.NaN, fee: -5, v10: Number.NaN, v9: 10, v8: Number.NaN });
    assert.ok(Number.isFinite(r.gross) && Number.isFinite(r.net));
    assert.equal(r.gross, 0.13 * 10);
});

test('formatSignedMoney', () => {
    assert.equal(formatSignedMoney(12.5), '+$12.50');
    assert.equal(formatSignedMoney(-0.004), '-$0.00');
    assert.equal(formatSignedMoney(0), '+$0.00');
    assert.equal(formatSignedMoney(-75), '-$75.00');
});

// ---------------------------------------------------------------------------
// Report text
// ---------------------------------------------------------------------------

test('report: includes card, SKU, ceiling, odds, limiting factor and desk breakdown', () => {
    const input = createDefaultInput();
    input.flaws = [flaw({ side: 'back', type: 'hairline_gloss', visibility: 'indirect', size: 'small' })];
    const ev = evaluateCard(input);
    const money = evaluateEV(ev, { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 });
    const text = formatPreGradeReport({ cardName: '2025 Prizm #201', sku: 'SUB-014', stock: 'chromium', evaluation: ev, money });
    assert.match(text, /PSA PRE-GRADE REPORT/);
    assert.match(text, /Card: 2025 Prizm #201 \(SUB-014\)/);
    assert.match(text, /Stock: Chromium \/ Foil/);
    assert.match(text, /Projected Most Likely: PSA 9/);
    assert.match(text, /Realistic Ceiling: PSA 10/);
    assert.match(text, /PSA 10: 35% \| PSA 9: 57%/);
    assert.match(text, /Grader's Desk Breakdown:/);
    assert.match(text, /Net EV vs\. selling raw: \+\$20\.85/);
    const flagged = evaluateCard({ ...createDefaultInput(), gate: { dimensions: false, ink: true, altered: false } });
    const t2 = formatPreGradeReport({ cardName: '', sku: '', stock: 'matte', evaluation: flagged, money: evaluateEV(flagged, { raw: 1, fee: 1, v10: 1, v9: 1, v8: 1 }) });
    assert.match(t2, /Card: Untitled Modern Card/);
    assert.match(t2, /DO NOT SUBMIT/);
});
