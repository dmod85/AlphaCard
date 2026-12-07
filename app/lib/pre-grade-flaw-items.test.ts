import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    CORNER_KEYS,
    EDGE_KEYS,
    createDefaultInput,
    evaluateCard,
    formatPreGradeReport,
    type Flaw,
    type PreGradeInput,
    evaluateEV,
} from './pre-grade';
import { flawItemLine, listFlawItems } from './pre-grade-flaw-items';
import { applyAiToForm, proposeFromFlaws, type AiFlaw } from './pre-grade-ai';

const flaw = (id: number, p: Partial<Flaw> = {}): Flaw => ({
    id, side: 'front', zone: 'focal', type: 'visible_scratch', visibility: 'head_on', size: 'small',
    telegraphs: false, edgeSplit: false, x: 50, y: 40, ...p,
});

test('N flaws in the same zone are all counted: each gets its own line, and added flaws lower the score without raising it', () => {
    const scores: number[] = [];
    for (let n = 1; n <= 4; n++) {
        const input = createDefaultInput();
        input.flaws = Array.from({ length: n }, (_, i) => flaw(i + 1));
        const ev = evaluateCard(input);
        const lines = listFlawItems(input, ev);
        assert.equal(lines.length, n, `${n} flaws -> ${lines.length} lines`);
        assert.equal(new Set(lines.map(l => l.key)).size, n);
        scores.push(ev.effectiveScore);
    }
    for (let i = 1; i < scores.length; i++) assert.ok(scores[i] <= scores[i - 1], `score must not rise with extra flaws: ${scores}`);
    assert.ok(scores[1] < scores[0], `a second flaw at the same tier lowers the score (stacking): ${scores}`);
    const four = createDefaultInput();
    four.flaws = [flaw(1), flaw(2), flaw(3), flaw(4)];
    const one = createDefaultInput();
    one.flaws = [flaw(1)];
    assert.ok(evaluateCard(four).probs[5] > evaluateCard(one).probs[5], 'more flaws shift probability toward lower grades');
});

test('every corner and edge flaw set in the audit gets its own line with side, zone, severity, ceiling and grace', () => {
    const input = createDefaultInput();
    input.corners.f_tl = 'white';
    input.corners.b_br = 'micro';
    input.edges.left = 'fail';
    input.print = 'minor';
    const ev = evaluateCard(input);
    const lines = listFlawItems(input, ev);
    const corners = lines.filter(l => l.source === 'corner');
    const edges = lines.filter(l => l.source === 'edge');
    assert.equal(corners.length, 2);
    assert.equal(edges.length, 1);
    assert.equal(lines.filter(l => l.source === 'print').length, 1);
    const tl = corners.find(l => l.key === 'corner:f_tl')!;
    assert.equal(tl.side, 'front');
    assert.equal(tl.zone, 'Top-Left Corner');
    assert.equal(tl.severity, 'White touch');
    assert.equal(tl.ceiling, 8);
    const micro = corners.find(l => l.key === 'corner:b_br')!;
    assert.equal(micro.side, 'back');
    // 1 white + 1 micro = "2+ Soft / Frayed" category: cap 8 (stricter caps as merged)
    assert.equal(micro.ceiling, 8);
    assert.equal(edges[0].severity, 'Chip / nick');
    assert.equal(edges[0].ceiling, 8);
    const print = lines.find(l => l.source === 'print')!;
    assert.equal(print.grace, true);
});

test('corner lines reflect the stricter combined caps: a second white touch drops that line to 7', () => {
    const one = createDefaultInput();
    one.corners.f_tl = 'white';
    const two = createDefaultInput();
    two.corners.f_tl = 'white';
    two.corners.f_tr = 'white';
    const l1 = listFlawItems(one, evaluateCard(one)).find(l => l.key === 'corner:f_tl')!;
    const l2 = listFlawItems(two, evaluateCard(two)).filter(l => l.source === 'corner');
    assert.equal(l1.ceiling, 8);
    assert.ok(l2.every(l => l.ceiling === 7));
    assert.equal(evaluateCard(two).overallCeiling, 7);
});

test('mapper pins and AI-kept flaws are listed with their zone, side, severity, ceiling, grace and origin', () => {
    const base = createDefaultInput();
    base.flaws = [flaw(1, { side: 'back', zone: 'stat_box', type: 'print_line', visibility: 'indirect' })];
    const ai: AiFlaw[] = [
        { id: 'ai-1', type: 'surface_scratch', side: 'front', box: { x: 0.4, y: 0.3, w: 0.2, h: 0.01 }, severity: 'moderate', confidence: 0.7, note: '' },
        { id: 'ai-2', type: 'corner_whitening', side: 'front', box: { x: 0.95, y: 0, w: 0.05, h: 0.05 }, severity: 'moderate', confidence: 0.8, note: '' },
        { id: 'ai-3', type: 'edge_chipping', side: 'back', box: { x: 0.97, y: 0.4, w: 0.03, h: 0.1 }, severity: 'moderate', confidence: 0.6, note: '' },
    ];
    let i = 10;
    const input = applyAiToForm(base, proposeFromFlaws(ai), new Set(), () => i++);
    const ev = evaluateCard(input);
    const lines = listFlawItems(input, ev);
    // 1 hand-added back print line + 1 AI surface scratch + 1 AI corner + 1 AI edge
    assert.equal(lines.length, 4, JSON.stringify(lines.map(l => l.key)));
    const hand = lines.find(l => l.key === 'flaw:1')!;
    assert.equal(hand.origin, 'manual');
    assert.equal(hand.side, 'back');
    assert.equal(hand.zone, 'Main Stat Box / Bio');
    assert.equal(hand.grace, true);
    const aiScratch = lines.find(l => l.key === 'flaw:10')!;
    assert.equal(aiScratch.origin, 'ai');
    assert.equal(aiScratch.severity, 'Visible Head-On');
    assert.equal(aiScratch.ceiling, 7); // large (box 0.2 of card width ~12.7 mm) front scratch
    assert.equal(lines.find(l => l.key === 'corner:f_tr')!.origin, 'manual');
    const tagged = listFlawItems(input, ev, { aiKeys: new Set(['corner:f_tr', 'edge:right']) });
    assert.equal(tagged.find(l => l.key === 'corner:f_tr')!.origin, 'ai');
    assert.equal(tagged.find(l => l.key === 'edge:right')!.origin, 'ai');
});

test('clean card has no flaw lines', () => {
    const input = createDefaultInput();
    assert.deepEqual(listFlawItems(input, evaluateCard(input)), []);
});

test('the copied report lists every flaw line', () => {
    const input: PreGradeInput = createDefaultInput();
    input.flaws = [flaw(1), flaw(2, { zone: 'solid' }), flaw(3, { zone: 'busy' })];
    input.corners.b_bl = 'ding';
    const ev = evaluateCard(input);
    const text = formatPreGradeReport({ cardName: 'X', sku: '', stock: input.stock, evaluation: ev, money: evaluateEV(ev, { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 }), input });
    assert.match(text, /Every flaw counted \(4\)/);
    const section = text.slice(text.indexOf('Every flaw counted'));
    assert.equal((section.match(/^ {2}- (Pin|Corner|Edge|Print)/gm) ?? []).length, 4);
    assert.match(text, /Bottom-Left Corner/);
});

test('all eight corners and four edges can be flawed and each is listed', () => {
    const input = createDefaultInput();
    for (const k of CORNER_KEYS) input.corners[k] = 'white';
    for (const k of EDGE_KEYS) input.edges[k] = 'minor';
    const lines = listFlawItems(input, evaluateCard(input));
    assert.equal(lines.filter(l => l.source === 'corner').length, 8);
    assert.equal(lines.filter(l => l.source === 'edge').length, 4);
});

test('each corner/edge line carries the cap that corner/edge would get on its own; the line cap stays the combined category cap', () => {
    const input = createDefaultInput();
    input.corners.f_tl = 'micro';
    input.corners.f_tr = 'white';
    input.corners.b_bl = 'white';
    input.edges.top = 'minor';
    input.edges.right = 'fail';
    input.edges.bottom = 'fail';
    const lines = listFlawItems(input, evaluateCard(input));
    const by = (k: string) => lines.find(l => l.key === k)!;
    // micro alone = 9, but with two whites the combined corner category is two_white = 7
    assert.equal(by('corner:f_tl').ownCeiling, 9);
    assert.equal(by('corner:f_tr').ownCeiling, 8);
    assert.equal(by('corner:f_tl').ceiling, 7);
    // one minor edge alone is a grace point (cap 10); two chipped edges make the combined edge cap 7
    assert.equal(by('edge:top').ownGrace, true);
    assert.equal(by('edge:right').ownCeiling, 8);
    assert.equal(by('edge:right').ceiling, 7);
});
