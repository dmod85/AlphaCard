import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ALERTED_TTL_MS,
  DEFAULT_ALERT_AFTER_MS,
  MAX_EXPECTED_AGE_MS,
  MAX_REASON_LENGTH,
  MIN_ALERT_AFTER_MS,
  addError,
  addExpected,
  alertKey,
  cleanReason,
  describeAge,
  findOverdue,
  formatFailureAlert,
  formatOverdueAlert,
  isMissingLabelPdf,
  markDone,
  pruneAlerted,
  resolveAlertAfterMs,
  resolveExpectedAt,
} from './print-watchdog.mjs';

const NOW = 1_800_000_000_000;
const MIN = 60_000;

test('alert delay defaults to 5 min when unset, empty, or junk', () => {
  for (const raw of [undefined, null, '', '  ', 'abc', 'NaN', '0', '-1', 'Infinity']) {
    assert.equal(resolveAlertAfterMs(raw), DEFAULT_ALERT_AFTER_MS, String(raw));
  }
  assert.equal(DEFAULT_ALERT_AFTER_MS, 5 * MIN);
});

test('alert delay is clamped to at least 2 min and accepts larger values', () => {
  assert.equal(resolveAlertAfterMs('1000'), MIN_ALERT_AFTER_MS);
  assert.equal(resolveAlertAfterMs('119999'), MIN_ALERT_AFTER_MS);
  assert.equal(resolveAlertAfterMs('120000'), 120000);
  assert.equal(resolveAlertAfterMs(600000), 600000);
  assert.equal(resolveAlertAfterMs('600000.9'), 600000);
});

test('resolveExpectedAt keeps recent timestamps and falls back to now otherwise', () => {
  const recent = NOW - 3 * MIN;
  assert.equal(resolveExpectedAt(new Date(recent).toISOString(), NOW), recent);
  assert.equal(resolveExpectedAt(recent, NOW), recent);
  assert.equal(resolveExpectedAt(new Date(recent), NOW), recent);
  for (const raw of [undefined, null, '', 'not a date', NOW + 5 * MIN, NOW - MAX_EXPECTED_AGE_MS - 1]) {
    assert.equal(resolveExpectedAt(raw, NOW), NOW, String(raw));
  }
});

test('addExpected is idempotent and the earliest expectedAt wins', () => {
  let p = addExpected({}, { type: 'slip', id: 'A', expectedAt: NOW - MIN, detail: 'Card' }, NOW);
  p = addExpected(p, { type: 'slip', id: 'A', expectedAt: NOW }, NOW + 10 * MIN);
  assert.equal(Object.keys(p).length, 1);
  assert.equal(p['slip:A'].expectedAt, NOW - MIN);
  assert.equal(p['slip:A'].detail, 'Card');
  p = addExpected(p, { type: 'label', id: 'A', expectedAt: NOW }, NOW);
  assert.equal(Object.keys(p).length, 2); // slip and label for the same order are separate
});

test('nothing is overdue before the delay, one item is overdue after it', () => {
  const p = addExpected({}, { type: 'slip', id: 'A', expectedAt: NOW }, NOW);
  assert.deepEqual(findOverdue(p, {}, NOW + 5 * MIN - 1, 5 * MIN), []);
  const overdue = findOverdue(p, {}, NOW + 5 * MIN, 5 * MIN);
  assert.equal(overdue.length, 1);
  assert.equal(overdue[0].id, 'A');
});

test('already alerted items are not overdue again (dedupe)', () => {
  const p = addExpected({}, { type: 'slip', id: 'A', expectedAt: NOW }, NOW);
  assert.deepEqual(findOverdue(p, { [alertKey('slip', 'A')]: NOW + 6 * MIN }, NOW + 60 * MIN, 5 * MIN), []);
});

test('overdue items are sorted oldest first', () => {
  // Track each item starting at its own time (inside the window so they are not clamped).
  let p = addExpected({}, { type: 'slip', id: 'old' }, NOW - 20 * MIN);
  p = addExpected(p, { type: 'slip', id: 'new' }, NOW - 6 * MIN);
  assert.deepEqual(findOverdue(p, {}, NOW, 5 * MIN).map((i) => i.id), ['old', 'new']);
});

test('markDone clears the expectation and the alerted flag so a later failure can alert again', () => {
  const p = addExpected({}, { type: 'slip', id: 'A' }, NOW);
  const alerted = { 'slip:A': NOW, 'slip:B': NOW };
  const out = markDone(p, alerted, 'slip', 'A');
  assert.deepEqual(out.pending, {});
  assert.deepEqual(out.alerted, { 'slip:B': NOW });
  assert.equal(findOverdue(out.pending, out.alerted, NOW + 99 * MIN, 5 * MIN).length, 0);
});

test('a print that finishes in time never alerts', () => {
  let p = addExpected({}, { type: 'label', id: 'x.pdf' }, NOW);
  ({ pending: p } = markDone(p, {}, 'label', 'x.pdf'));
  assert.equal(findOverdue(p, {}, NOW + 60 * MIN, 5 * MIN).length, 0);
});

test('addError stores the latest cleaned reason and ignores unknown items', () => {
  const p = addExpected({}, { type: 'slip', id: 'A' }, NOW);
  const withErr = addError(p, { type: 'slip', id: 'A', reason: new Error('lp: printer\n  not   ready') });
  assert.equal(withErr['slip:A'].lastError, 'lp: printer not ready');
  assert.equal(addError(p, { type: 'slip', id: 'zzz', reason: 'x' }), p);
});

test('cleanReason truncates long text and handles empty values', () => {
  assert.equal(cleanReason(undefined), '');
  assert.equal(cleanReason(null), '');
  const long = cleanReason('x'.repeat(1000));
  assert.equal(long.length, MAX_REASON_LENGTH);
  assert.ok(long.endsWith('…'));
});

test('pruneAlerted drops entries older than the TTL and junk values', () => {
  const out = pruneAlerted({ a: NOW - ALERTED_TTL_MS - 1, b: NOW - 1000, c: 'x', d: null }, NOW);
  assert.deepEqual(out, { b: NOW - 1000 });
  assert.deepEqual(pruneAlerted(undefined, NOW), {});
});

test('describeAge', () => {
  assert.equal(describeAge(10 * 1000), '1 min');
  assert.equal(describeAge(5 * MIN), '5 min');
  assert.equal(describeAge(3 * 60 * MIN), '3 h');
});

test('overdue slip alert names the order, item, age and reason', () => {
  const item = { type: 'slip', id: '14-1', detail: '2024 Prizm Card', expectedAt: NOW - 6 * MIN, lastError: 'lp: no such printer' };
  const text = formatOverdueAlert(item, NOW);
  assert.match(text, /Packing slip for order 14-1 \(2024 Prizm Card\) has not printed after 6 min/);
  assert.match(text, /Last error: lp: no such printer/);
});

test('overdue alert with no known error points at the agent and printer', () => {
  const text = formatOverdueAlert({ type: 'label', id: '14-2', detail: 'reprint', expectedAt: NOW - 5 * MIN, lastError: '' }, NOW);
  assert.match(text, /Shipping label for order 14-2 \(reprint\) has not printed after 5 min/);
  assert.match(text, /Is the print agent running/);
});

test('label file ids read as a file, not an order', () => {
  const text = formatOverdueAlert({ type: 'label', id: 'ebay-label.pdf', detail: 'new label file', expectedAt: NOW - 5 * MIN, lastError: '' }, NOW);
  assert.match(text, /Shipping label for file ebay-label\.pdf/);
});

test('realtime outage alert explains the effect', () => {
  const text = formatOverdueAlert({ type: 'realtime', id: 'channel', detail: '', expectedAt: NOW - 7 * MIN, lastError: 'realtime status TIMED_OUT' }, NOW);
  assert.match(text, /disconnected from live updates for 7 min/);
  assert.match(text, /will not auto-print/);
  assert.match(text, /TIMED_OUT/);
});

test('failure alert includes the reason and never any URL', () => {
  const text = formatFailureAlert({ type: 'slip', id: '14-3', detail: '', reason: new Error('download failed: HTTP 404') });
  assert.equal(text, '❌ Packing slip for order 14-3 failed to print.\nReason: download failed: HTTP 404');
  assert.doesNotMatch(text, /discord\.com/);
  assert.equal(formatFailureAlert({ type: 'label', id: '9', reason: '' }), '❌ Shipping label for order 9 failed to print.');
});

test('a slip generated more than the alert delay ago is not already overdue when first tracked', () => {
  const generatedAt = NOW - 20 * MIN; // packing_slip_generated_at from hours-ago ship, or leftover unprinted row
  const p = addExpected({}, { type: 'slip', id: 'A', expectedAt: new Date(generatedAt).toISOString(), detail: 'Card' }, NOW, 5 * MIN);
  assert.equal(p['slip:A'].expectedAt, NOW, 'clock starts when the agent begins tracking, not when the slip was first generated');
  assert.equal(findOverdue(p, {}, NOW, 5 * MIN).length, 0);
  assert.equal(findOverdue(p, {}, NOW + 5 * MIN - 1, 5 * MIN).length, 0);
  assert.equal(findOverdue(p, {}, NOW + 5 * MIN, 5 * MIN).length, 1);
});

test('a recent generatedAt inside the window is kept, so a 3-min-old slip alerts after 2 more minutes', () => {
  const generatedAt = NOW - 3 * MIN;
  const p = addExpected({}, { type: 'slip', id: 'A', expectedAt: generatedAt }, NOW, 5 * MIN);
  assert.equal(p['slip:A'].expectedAt, generatedAt);
  assert.equal(findOverdue(p, {}, NOW + 2 * MIN - 1, 5 * MIN).length, 0);
  assert.equal(findOverdue(p, {}, NOW + 2 * MIN, 5 * MIN).length, 1);
});

test('isMissingLabelPdf detects the inbox-miss message and not a printer error', () => {
  assert.equal(isMissingLabelPdf('No shipping-label PDF found for this order. Download it from eBay into /inbox or /Downloads, then run the command again.'), true);
  assert.equal(isMissingLabelPdf(new Error('No shipping-label PDF found for this order.')), true);
  assert.equal(isMissingLabelPdf('lp: printer offline'), false);
  assert.equal(isMissingLabelPdf(undefined), false);
  assert.equal(isMissingLabelPdf(''), false);
});
