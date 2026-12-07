import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    APPROVED_LIVE_TOTAL,
    LIVE_CONFIRM_THRESHOLD,
    applyInsertMove,
    canaryPassed,
    classifyInsertMove,
    logToCsv,
    needsLiveConfirmation,
    pacingDelayMs,
    shouldStopRun,
    summarizeGroups,
    verifyInsertMove,
    type MoveLogRow,
    type Spec,
} from './insert-move';

const base: Spec[] = [
    { name: 'Set', value: '2026 Topps Series 1' },
    { name: 'Player/Athlete', value: 'Sample Player' },
    { name: 'Features', value: 'Rookie', values: ['Rookie', 'Insert'] },
    { name: 'Card Number', value: 'GD-1' },
];

const withFields = (insert?: string, insertSet?: string): Spec[] => {
    const out = [...base];
    if (insert !== undefined) out.splice(2, 0, { name: 'Insert', value: insert });
    if (insertSet !== undefined) out.push({ name: 'Insert Set', value: insertSet });
    return out;
};

test('classify: Insert filled, Insert Set empty or missing -> insert_only', () => {
    assert.equal(classifyInsertMove(withFields('Gameday Drip')).kind, 'insert_only');
    assert.equal(classifyInsertMove(withFields('Gameday Drip', '')).kind, 'insert_only');
    assert.equal(classifyInsertMove(withFields('Gameday Drip', '   ')).kind, 'insert_only');
});

test('classify: both filled with the same trimmed value -> duplicate (also when only case differs)', () => {
    assert.equal(classifyInsertMove(withFields('My House', 'My House')).kind, 'duplicate');
    assert.equal(classifyInsertMove(withFields(' My House ', 'My House')).kind, 'duplicate');
    assert.equal(classifyInsertMove(withFields('my house', 'My House')).kind, 'duplicate');
});

test('classify: both filled and different -> differ (never moved)', () => {
    assert.equal(classifyInsertMove(withFields('Press Proof', 'My House')).kind, 'differ');
    assert.equal(classifyInsertMove(withFields('My House', 'My House!')).kind, 'differ');
    assert.equal(classifyInsertMove(withFields('1991', '1991 Topps Baseball')).kind, 'differ');
});

test('classify: no Insert value -> none; multi-valued Insert or Insert Set -> multi_value', () => {
    assert.equal(classifyInsertMove(withFields(undefined, 'My House')).kind, 'none');
    assert.equal(classifyInsertMove(withFields('', 'My House')).kind, 'none');
    assert.equal(classifyInsertMove(base).kind, 'none');
    const multi: Spec[] = [{ name: 'Insert', value: 'A', values: ['A', 'B'] }];
    assert.equal(classifyInsertMove(multi).kind, 'multi_value');
    const multiSet: Spec[] = [{ name: 'Insert', value: 'A' }, { name: 'Insert Set', value: 'A', values: ['A', 'B'] }];
    assert.equal(classifyInsertMove(multiSet).kind, 'multi_value');
});

test('classify: names match case-insensitively but "Insert" never matches "Insert Set"', () => {
    const specs: Spec[] = [{ name: 'insert set', value: 'X' }, { name: ' INSERT ', value: 'X' }];
    const c = classifyInsertMove(specs);
    assert.equal(c.kind, 'duplicate');
    assert.equal(c.insert, 'X');
    assert.equal(c.insertSet, 'X');
    assert.equal(classifyInsertMove([{ name: 'Insert Set', value: 'X' }]).kind, 'none');
});

test('apply insert_only: Insert Set takes the Insert value in Insert\'s place, Insert is removed, everything else untouched', () => {
    const before = withFields('Gameday Drip', '');
    const after = applyInsertMove(before, 'insert_only');
    assert.deepEqual(after.map((s) => s.name), ['Set', 'Player/Athlete', 'Insert Set', 'Features', 'Card Number']);
    assert.equal(after.find((s) => s.name === 'Insert Set')?.value, 'Gameday Drip');
    assert.ok(!after.some((s) => s.name === 'Insert'));
    // multi-value pair is preserved exactly (not truncated to its first value)
    assert.deepEqual(after.find((s) => s.name === 'Features'), { name: 'Features', value: 'Rookie', values: ['Rookie', 'Insert'] });
    // input not mutated
    assert.equal(before.length, 6);
});

test('apply duplicate: only Insert is removed; Insert Set keeps its own value and spelling', () => {
    const before = withFields('my house', 'My House');
    const after = applyInsertMove(before, 'duplicate');
    assert.ok(!after.some((s) => s.name === 'Insert'));
    assert.equal(after.find((s) => s.name === 'Insert Set')?.value, 'My House');
    assert.equal(after.length, before.length - 1);
});

test('apply refuses a group that no longer matches the fresh data (differ rows are never touched)', () => {
    assert.throws(() => applyInsertMove(withFields('Press Proof', 'My House'), 'duplicate'));
    assert.throws(() => applyInsertMove(withFields('Press Proof', 'My House'), 'insert_only'));
    assert.throws(() => applyInsertMove(withFields('A', 'A'), 'insert_only'));
    assert.throws(() => applyInsertMove(withFields(undefined, 'A'), 'duplicate'));
});

test('verify: ok when Insert Set is right, Insert gone, nothing else changed', () => {
    const before = withFields('Gameday Drip', '');
    const after = applyInsertMove(before, 'insert_only');
    assert.deepEqual(verifyInsertMove(before, after, 'insert_only', 'T', 'T'), { ok: true, problems: [] });
});

test('verify: flags a leftover Insert, a wrong Insert Set, a dropped specific, or a changed title', () => {
    const before = withFields('Gameday Drip', '');
    const good = applyInsertMove(before, 'insert_only');
    const leftover = [...good, { name: 'Insert', value: 'Gameday Drip' }];
    assert.equal(verifyInsertMove(before, leftover, 'insert_only').ok, false);
    const wrong = good.map((s) => (s.name === 'Insert Set' ? { ...s, value: 'Other' } : s));
    assert.equal(verifyInsertMove(before, wrong, 'insert_only').ok, false);
    const dropped = good.filter((s) => s.name !== 'Card Number');
    assert.equal(verifyInsertMove(before, dropped, 'insert_only').ok, false);
    const truncated = good.map((s) => (s.name === 'Features' ? { name: 'Features', value: 'Rookie' } : s));
    assert.equal(verifyInsertMove(before, truncated, 'insert_only').ok, false);
    const titleChanged = verifyInsertMove(before, good, 'insert_only', 'Old title', 'New title');
    assert.equal(titleChanged.ok, false);
    assert.match(titleChanged.problems.join(' '), /title/i);
});

test('stop: 5 consecutive errors stops, 4 does not', () => {
    assert.equal(shouldStopRun({ attempted: 5, failed: 5, consecutiveErrors: 5 }), 'consecutive_errors');
    assert.equal(shouldStopRun({ attempted: 4, failed: 4, consecutiveErrors: 4 }), null);
});

test('stop: failure rate above 3% stops once the sample is meaningful; at or below 3% does not', () => {
    assert.equal(shouldStopRun({ attempted: 100, failed: 4, consecutiveErrors: 0 }), 'failure_rate');
    assert.equal(shouldStopRun({ attempted: 100, failed: 3, consecutiveErrors: 0 }), null);
    assert.equal(shouldStopRun({ attempted: 200, failed: 7, consecutiveErrors: 1 }), 'failure_rate');
    // one early failure out of 10 is not enough sample to trip the rate rule
    assert.equal(shouldStopRun({ attempted: 10, failed: 1, consecutiveErrors: 1 }), null);
    assert.equal(shouldStopRun({ attempted: 0, failed: 0, consecutiveErrors: 0 }), null);
});

const row = (o: Partial<MoveLogRow> = {}): MoveLogRow => ({
    itemId: '1',
    group: 'insert_only',
    before: 'Insert=A | Insert Set=',
    after: 'Insert= | Insert Set=A',
    result: 'revised',
    verified: true,
    error: '',
    at: '2026-12-06T21:00:00.000Z',
    ...o,
});

test('canary passes only when all three were revised and verified', () => {
    assert.equal(canaryPassed([row(), row(), row()]), true);
    assert.equal(canaryPassed([row(), row(), row({ result: 'failed', verified: false, error: 'x' })]), false);
    assert.equal(canaryPassed([row(), row(), row({ verified: false })]), false);
    assert.equal(canaryPassed([row(), row()]), false);
    // skipped items do not count towards the canary
    assert.equal(canaryPassed([row(), row(), row({ result: 'skipped_ended' })]), false);
});

test('summarize: counts per group and the live-total confirmation threshold', () => {
    const s = summarizeGroups(['insert_only', 'insert_only', 'duplicate', 'differ', 'none', 'multi_value']);
    assert.deepEqual(s, { insert_only: 2, duplicate: 1, differ: 1, none: 1, multi_value: 1, movable: 3, total: 6 });
    assert.equal(APPROVED_LIVE_TOTAL, 298);
    assert.equal(LIVE_CONFIRM_THRESHOLD, 330);
    assert.equal(needsLiveConfirmation(298), false);
    assert.equal(needsLiveConfirmation(330), false);
    assert.equal(needsLiveConfirmation(331), true);
});

test('pacing: one revision every 1 to 2 seconds', () => {
    assert.equal(pacingDelayMs(0), 1000);
    assert.equal(pacingDelayMs(0.5), 1500);
    assert.ok(pacingDelayMs(0.999999) < 2000);
    assert.ok(pacingDelayMs(1) <= 2000);
});

test('csv: header, quoting of commas/quotes/newlines, one line per item', () => {
    const csv = logToCsv([
        row({ itemId: '10', before: 'Insert=A, B | Insert Set=', error: 'bad "thing"\nnext' }),
        row({ itemId: '11', group: 'duplicate', result: 'skipped_ended' }),
    ]);
    const lines = csv.split('\r\n');
    assert.equal(lines[0], 'item_id,group,before,after,result,verified,error,at');
    assert.match(lines[1], /^10,insert_only,"Insert=A, B \| Insert Set=",/);
    assert.match(csv, /"bad ""thing""\nnext"/);
    assert.match(csv, /\r\n11,duplicate,/);
});
