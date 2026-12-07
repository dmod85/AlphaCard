import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDefaultInput, evaluateCard, formatPreGradeReport, evaluateEV, type PreGradeInput } from './pre-grade';
import { fromRow, toRow, validateSaveBody } from './pre-grade-saved';

const failedGate = (): PreGradeInput => ({ ...createDefaultInput(), gate: { dimensions: true, ink: true, altered: false } });

test('the engine always treats the removed step 2 (authenticity & alteration gate) as passed', () => {
    const clean = evaluateCard(createDefaultInput());
    const ev = evaluateCard(failedGate());
    assert.equal(ev.killSwitch, false);
    assert.deepEqual(ev.killReasons, []);
    assert.equal(ev.overallCeiling, clean.overallCeiling);
    assert.ok(!ev.factors.some(f => f.name === 'Authenticity / Alteration Gate'));
});

test('the copied report does not mention the gate as a user input', () => {
    const input = failedGate();
    const ev = evaluateCard(input);
    const money = evaluateEV(ev, { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 });
    const text = formatPreGradeReport({ cardName: 'X', sku: '', stock: input.stock, evaluation: ev, money, input });
    assert.doesNotMatch(text, /DO NOT SUBMIT/);
    assert.doesNotMatch(text, /Authenticity \/ Alteration Gate/);
});

test('an old saved draft with step-2 failures still loads, with step 2 forced to pass', () => {
    const row = {
        id: '11111111-1111-4111-8111-111111111111',
        status: 'draft',
        card_name: 'Old draft',
        form_inputs: { input: failedGate(), ev: {} },
    };
    const s = fromRow(row);
    assert.deepEqual(s.input.gate, { dimensions: false, ink: false, altered: false });
    assert.equal(evaluateCard(s.input).killSwitch, false);
});

test('saving a card stores the gate as passed', () => {
    const v = validateSaveBody({ status: 'draft', cardName: 'x', sku: '', details: { subject: '', year: '', brand: '', set: '', cardNumber: '', parallel: '', serial: '', sport: '', rookie: false, insert: false }, input: failedGate(), guides: { front: null, back: null }, aiFlaws: [] });
    assert.equal(v.ok, true, v.ok ? '' : v.error);
    if (v.ok) {
        const fi = v.row.form_inputs as { input: PreGradeInput };
        assert.deepEqual(fi.input.gate, { dimensions: false, ink: false, altered: false });
    }
    void toRow;
});
