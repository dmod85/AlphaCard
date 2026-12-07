import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    BATCH_STORAGE_KEY,
    batchToCsv,
    createBatchEntry,
    parseBatch,
    serializeBatch,
    summarizeBatch,
    verdictForBatch,
    type BatchEntry,
} from './pre-grade-batch';
import { createDefaultInput, evaluateCard, evaluateEV, type PreGradeInput } from './pre-grade';

const ev = { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 };

function entry(partial: Partial<BatchEntry> = {}): BatchEntry {
    return {
        id: 1,
        desc: 'Card A',
        sku: '',
        stock: 'chromium',
        ceiling: 'PSA 10',
        worstFront: '50/50',
        flaws: 'Clean',
        fee: 25,
        netEV: 70.15,
        verdict: 'Submit',
        ...partial,
    };
}

test('storage key is versioned and namespaced to AlphaCard', () => {
    assert.equal(BATCH_STORAGE_KEY, 'alphacard_pregrade_batch_v1');
});

test('verdictForBatch maps the EV verdict; no-grade risk is always Sell Raw', () => {
    assert.equal(verdictForBatch('strong_submit'), 'Submit');
    assert.equal(verdictForBatch('marginal'), 'Borderline');
    assert.equal(verdictForBatch('sell_raw'), 'Sell Raw');
    assert.equal(verdictForBatch('do_not_submit'), 'Sell Raw');
});

test('createBatchEntry snapshots the evaluation for a clean card', () => {
    const input = createDefaultInput();
    const evaluation = evaluateCard(input);
    const money = evaluateEV(evaluation, ev);
    const e = createBatchEntry({ cardName: '  2025 Chrome #1  ', sku: ' SUB-1 ', input, evaluation, money, evInputs: ev, now: 1234 });
    assert.equal(e.id, 1234);
    assert.equal(e.desc, '2025 Chrome #1');
    assert.equal(e.sku, 'SUB-1');
    assert.equal(e.stock, 'chromium');
    assert.equal(e.ceiling, 'PSA 10');
    assert.equal(e.worstFront, '50/50');
    assert.equal(e.flaws, 'Clean');
    assert.equal(e.fee, 25);
    assert.equal(e.netEV, 70.15);
    assert.equal(e.verdict, 'Submit');
});

test('createBatchEntry: blank name, low ceiling and flaws list (stored gate failure ignored: step 2 removed)', () => {
    const input: PreGradeInput = { ...createDefaultInput(), gate: { dimensions: false, ink: true, altered: false } };
    input.centering = { frontLR: 63, frontTB: 50, backLR: 50, backTB: 50 };
    const evaluation = evaluateCard(input);
    const money = evaluateEV(evaluation, ev);
    const e = createBatchEntry({ cardName: '   ', sku: '', input, evaluation, money, evInputs: ev, now: 5 });
    assert.equal(e.desc, 'Untitled Modern Card');
    assert.notEqual(e.ceiling, 'NO-GRADE');
    assert.equal(e.worstFront, '63/37');
    assert.equal(e.verdict, 'Sell Raw');
    assert.doesNotMatch(e.flaws, /Authenticity/);

    const low = createDefaultInput();
    low.corners.f_tl = 'ding';
    const le = evaluateCard(low);
    const e2 = createBatchEntry({ cardName: 'x', sku: '', input: low, evaluation: le, money: evaluateEV(le, ev), evInputs: ev, now: 6 });
    assert.equal(e2.ceiling, 'PSA 5–6');
    assert.match(e2.flaws, /Dinged \/ Bent Corner/);
});

test('summarizeBatch counts submits and totals only the submit rows', () => {
    const rows = [
        entry({ id: 1, verdict: 'Submit', fee: 25, netEV: 70.15 }),
        entry({ id: 2, verdict: 'Submit', fee: 30, netEV: 10 }),
        entry({ id: 3, verdict: 'Borderline', fee: 25, netEV: 1 }),
        entry({ id: 4, verdict: 'Sell Raw', fee: 25, netEV: -50 }),
    ];
    const s = summarizeBatch(rows);
    assert.deepEqual(s, { total: 4, submits: 2, fees: 55, netEv: 80.15 });
    assert.deepEqual(summarizeBatch([]), { total: 0, submits: 0, fees: 0, netEv: 0 });
});

test('batchToCsv: header, quoting, quote doubling and spreadsheet formula neutralising', () => {
    const csv = batchToCsv([
        entry({ id: 1, desc: 'He said "wow", ok', sku: 'S-1', flaws: 'a; b' }),
        entry({ id: 2, desc: '=HYPERLINK("http://x")', sku: '+1', flaws: '@cmd', netEV: -5.5, verdict: 'Sell Raw' }),
    ]);
    const lines = csv.split('\n');
    assert.equal(lines[0], 'Card Name,SKU,Stock,Projected Ceiling,Worst Front Centering,Flaw Summary,Net EV ($),Verdict');
    assert.equal(lines[1], '"He said ""wow"", ok","S-1",chromium,PSA 10,50/50,"a; b",70.15,Submit');
    assert.equal(lines[2], '"\'=HYPERLINK(""http://x"")","\'+1",chromium,PSA 10,50/50,"\'@cmd",-5.50,Sell Raw');
    assert.equal(batchToCsv([]).split('\n').length, 1);
});

test('parseBatch tolerates missing, corrupt or wrongly shaped storage', () => {
    assert.deepEqual(parseBatch(null), []);
    assert.deepEqual(parseBatch(''), []);
    assert.deepEqual(parseBatch('not json'), []);
    assert.deepEqual(parseBatch('{"a":1}'), []);
    assert.deepEqual(parseBatch('[1,"x",null,{"id":1}]'), []);
});

test('serializeBatch / parseBatch round-trip and drop invalid rows', () => {
    const rows = [entry({ id: 1 }), entry({ id: 2, verdict: 'Borderline' })];
    assert.deepEqual(parseBatch(serializeBatch(rows)), rows);
    const mixed = JSON.stringify([rows[0], { ...rows[1], verdict: 'bogus' }, { ...rows[1], netEV: 'x' }, rows[1]]);
    assert.deepEqual(parseBatch(mixed).map(r => r.id), [1, 2]);
});
