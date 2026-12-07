import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDefaultInput, evaluateCard } from './pre-grade';
import { EMPTY_DETAILS } from './pre-grade-ai';
import { fromRow, summarizeRow, toRow, validateSaveBody, isUuid, type SavedCardState } from './pre-grade-saved';

const guides = { outer: { l: 10, r: 410, t: 20, b: 580 }, inner: { l: 40, r: 380, t: 50, b: 550 } };

function state(): SavedCardState {
    const input = createDefaultInput();
    input.centering = { frontLR: 55, frontTB: 52, backLR: 60, backTB: 50 };
    input.corners.f_tr = 'white';
    input.flaws = [{ id: 3, side: 'front', zone: 'focal', type: 'print_line', visibility: 'indirect', size: 'small', telegraphs: false, edgeSplit: false, x: 40, y: 30, aiId: 'ai-1' }];
    return {
        status: 'draft',
        cardName: '2025 Topps Chrome A #1',
        sku: 'SUB-1',
        details: { ...EMPTY_DETAILS, subject: 'A', year: '2025', brand: 'Topps', set: 'Topps Chrome', cardNumber: '1', rookie: true, sport: 'Baseball' },
        input,
        guides: { front: guides, back: null },
        aiFlaws: [{ id: 'ai-1', type: 'print_line', side: 'front', box: { x: 0.3, y: 0.3, w: 0.2, h: 0.01 }, severity: 'minor', confidence: 0.7, note: '' }],
        ai: { model: 'gemini-3.6-flash', processedAt: '2026-12-07T17:20:00.000Z' },
        ev: { raw: '20', fee: '25', v10: '200', v9: '60', v8: '30' },
    };
}

test('toRow maps state to table columns and recomputes the grade from the form', () => {
    const s = state();
    const row = toRow(s);
    assert.equal(row.status, 'draft');
    assert.equal(row.card_name, '2025 Topps Chrome A #1');
    assert.equal(row.subject, 'A');
    assert.equal(row.set_name, 'Topps Chrome');
    assert.equal(row.is_rookie, true);
    assert.equal(row.front_lr, 55);
    assert.equal(row.back_lr, 60);
    assert.deepEqual(row.front_guides, guides);
    assert.equal(row.back_guides, null);
    assert.equal((row.flaws as unknown[]).length, 1);
    assert.equal((row.ai_flaws as unknown[]).length, 1);
    const ev = evaluateCard(s.input);
    assert.equal(row.grade_most_likely, ev.mostLikely);
    assert.equal(row.grade_ceiling, ev.overallCeiling);
    assert.equal(row.ai_model, 'gemini-3.6-flash');
    assert.equal((row.form_inputs as any).input.corners.f_tr, 'white');
    assert.ok(!('id' in row));
});

test('fromRow(toRow(state)) round-trips everything the form needs', () => {
    const s = state();
    const back = fromRow({ ...toRow(s), id: '0b6f5c2e-6a8f-4f3b-9a51-2e3c4d5e6f70', updated_at: 'x', created_at: 'y' });
    assert.equal(back.id, '0b6f5c2e-6a8f-4f3b-9a51-2e3c4d5e6f70');
    assert.deepEqual(back.input, s.input);
    assert.deepEqual(back.details, s.details);
    assert.deepEqual(back.guides, s.guides);
    assert.deepEqual(back.aiFlaws, s.aiFlaws);
    assert.deepEqual(back.ev, s.ev);
    assert.equal(back.cardName, s.cardName);
    assert.equal(back.status, 'draft');
});

test('fromRow tolerates missing or corrupt JSON columns with safe defaults', () => {
    const back = fromRow({ id: 'x', status: 'weird', card_name: null, form_inputs: 'garbage', ai_flaws: 5, front_guides: { outer: 1 } });
    assert.equal(back.status, 'draft');
    assert.equal(back.cardName, '');
    assert.deepEqual(back.input, createDefaultInput());
    assert.deepEqual(back.aiFlaws, []);
    assert.equal(back.guides.front, null);
});

test('validateSaveBody accepts a good state and returns a row', () => {
    const r = validateSaveBody(JSON.parse(JSON.stringify(state())));
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.row.front_lr, 55);
});

test('validateSaveBody rejects bad status, bad form inputs and oversized fields', () => {
    const bad = (mut: (s: any) => void) => { const s: any = JSON.parse(JSON.stringify(state())); mut(s); return validateSaveBody(s).ok; };
    assert.equal(bad(s => { s.status = 'published'; }), false);
    assert.equal(bad(s => { s.input.stock = 'acetate'; }), false);
    assert.equal(bad(s => { s.input.corners.f_tl = 'mint'; }), false);
    assert.equal(bad(s => { s.input.edges.top = 'ok'; }), false);
    assert.equal(bad(s => { s.input.centering.frontLR = 99; }), false);
    assert.equal(bad(s => { s.input.flaws = [{ type: 'laser' }]; }), false);
    assert.equal(bad(s => { s.input.flaws = Array.from({ length: 201 }, () => s.input.flaws[0]); }), false);
    assert.equal(bad(s => { s.cardName = 'x'.repeat(501); }), false);
    assert.equal(bad(s => { s.details.subject = 5; }), false);
    assert.equal(bad(s => { s.aiFlaws = 'x'; }), false);
    assert.equal(validateSaveBody(null).ok, false);
});

test('validateSaveBody requires a valid uuid id when one is given (update)', () => {
    const s: any = JSON.parse(JSON.stringify(state()));
    s.id = 'not-a-uuid';
    assert.equal(validateSaveBody(s).ok, false);
    s.id = '0b6f5c2e-6a8f-4f3b-9a51-2e3c4d5e6f70';
    const r = validateSaveBody(s);
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.id, s.id);
    assert.equal(isUuid('0B6F5C2E-6A8F-4F3B-9A51-2E3C4D5E6F70'), true);
});

test('summarizeRow gives the list view fields', () => {
    const sum = summarizeRow({ ...toRow(state()), id: 'abc', updated_at: '2026-12-07T17:00:00Z' });
    assert.deepEqual(Object.keys(sum).sort(), ['cardName', 'flawCount', 'gradeCeiling', 'gradeMostLikely', 'id', 'sku', 'status', 'updatedAt']);
    assert.equal(sum.flawCount, 1);
});
