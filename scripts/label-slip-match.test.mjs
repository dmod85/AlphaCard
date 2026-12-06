import assert from 'node:assert/strict';
import test from 'node:test';
import * as match from './label-match.mjs';
import * as tspl from './label-tspl.mjs';
import { formatFailureAlert } from './print-watchdog.mjs';

// Fixtures use made-up names and addresses. Order numbers match the incident
// on 2026-12-06 so the tests read like the bug report.
const OLD_PRINTED = {
  order_number: '02-15489-36254',
  tracking_number: 'EB123456789US',
  printed_at: '2026-11-24T19:09:32Z',
  sale_date: '2026-11-24T19:07:06Z',
  ship_to_name: 'Pat Sampleperson',
  ship_to_street1: '12 Example St',
  ship_to_zip: '46201',
  buyer: null,
};
const NEW_UNSYNCED = {
  order_number: '17-15514-81125',
  tracking_number: 'EB987654321US',
  printed_at: null,
  sale_date: '2026-12-06T16:32:16Z',
  ship_to_name: 'Pat Sampleperson',
  ship_to_street1: '12 Example St',
  ship_to_zip: '46201',
  buyer: null,
};
// New label for the new order: UUID file name, ship-to name + new tracking in the text.
const NEW_LABEL = compactLabel('c0ffee12-3b4d-4e5f-8a9b-0123456789ab.pdf', 'SHIP TO PAT SAMPLEPERSON 12 EXAMPLE ST INDIANAPOLIS IN 46201 EB 987 654 321 US');
// Same person, but the text only carries the name (e.g. OCR missed the tracking).
const NAME_ONLY_LABEL = compactLabel('label.pdf', 'SHIP TO PAT SAMPLEPERSON 12 EXAMPLE ST INDIANAPOLIS IN 46201');

const COMBO_A = {
  order_number: '02-15542-27495',
  tracking_number: null,
  printed_at: null,
  sale_date: '2026-12-06T07:11:29Z',
  ship_to_name: 'Jordan Examplename',
  ship_to_street1: '44 Sample Ave',
  ship_to_zip: '46220-1111',
  buyer: null,
};
const COMBO_B = { ...COMBO_A, order_number: '16-15515-39613', sale_date: '2026-12-06T07:13:55Z', ship_to_zip: '46220' };
const COMBO_LABEL = compactLabel('label-2.pdf', 'SHIP TO JORDAN EXAMPLENAME 44 SAMPLE AVE INDIANAPOLIS IN 46220');

function compactLabel(filename, pdfText) {
  return `${filename}\n${pdfText}`.replace(/\s+/g, '').toUpperCase();
}

// ---- A: name-only (or no) match refreshes eBay sales before deciding --------

test('A: a name-only hit on an old order refreshes sales and then picks the new order', async () => {
  let rows = [OLD_PRINTED]; // the new order is not synced yet
  let refreshes = 0;
  const result = await match.resolveLabelOrders({
    match: async () => match.resolveLabelMatch(rows, NEW_LABEL),
    refresh: async () => { refreshes += 1; rows = [NEW_UNSYNCED, OLD_PRINTED]; },
    log: { log() {}, error() {} },
  });
  assert.equal(refreshes, 1);
  assert.equal(result.kind, 'single');
  assert.deepEqual(result.orders, ['17-15514-81125']);
});

test('A: an order/tracking (score 3) match does not refresh', async () => {
  let refreshes = 0;
  const result = await match.resolveLabelOrders({
    match: async () => match.resolveLabelMatch([NEW_UNSYNCED, OLD_PRINTED], NEW_LABEL),
    refresh: async () => { refreshes += 1; },
    log: { log() {}, error() {} },
  });
  assert.equal(refreshes, 0);
  assert.deepEqual(result.orders, ['17-15514-81125']);
});

test('A: if the refresh fails and nothing unprinted matched, report none with the refresh error', async () => {
  const result = await match.resolveLabelOrders({
    match: async () => match.resolveLabelMatch([OLD_PRINTED], NEW_LABEL),
    refresh: async () => { throw new Error('eBay sync timed out'); },
    log: { log() {}, error() {} },
  });
  assert.equal(result.kind, 'none');
  assert.match(result.refreshError, /eBay sync timed out/);
});

// ---- B: a name-only label never goes to an already-printed order -------------

test('B: name-only match on an already-printed order is not used', () => {
  const result = match.resolveLabelMatch([OLD_PRINTED], NEW_LABEL);
  assert.equal(result.kind, 'none');
  assert.equal(match.pickBestLabelMatch([OLD_PRINTED], NEW_LABEL), null);
});

test('B: a re-dropped label with the tracking still reprints a printed order (PR #12)', () => {
  const redrop = compactLabel('label.pdf', 'PAT SAMPLEPERSON EB123456789US');
  const result = match.resolveLabelMatch([OLD_PRINTED], redrop);
  assert.equal(result.kind, 'single');
  assert.deepEqual(result.orders, ['02-15489-36254']);
  assert.equal(result.score, 3);
});

test('B: name-only with a printed old order and one unprinted new order picks the new order', () => {
  const result = match.resolveLabelMatch([OLD_PRINTED, NEW_UNSYNCED], NAME_ONLY_LABEL);
  assert.equal(result.kind, 'single');
  assert.deepEqual(result.orders, ['17-15514-81125']);
});

// ---- C: several unprinted orders that are not a combined shipment ------------

test('C: two unprinted name-only orders at different addresses are ambiguous, not guessed', () => {
  const other = { ...NEW_UNSYNCED, order_number: '11-11111-11111', ship_to_street1: '99 Other Rd', tracking_number: null };
  const result = match.resolveLabelMatch([{ ...NEW_UNSYNCED, tracking_number: null }, other], NAME_ONLY_LABEL);
  assert.equal(result.kind, 'ambiguous');
  assert.deepEqual([...result.candidates].sort(), ['11-11111-11111', '17-15514-81125']);
  assert.deepEqual(result.orders, []);
});

test('C: same address but sold far apart is ambiguous, not combined', () => {
  const older = { ...COMBO_A, sale_date: '2026-11-20T07:11:29Z' };
  const result = match.resolveLabelMatch([older, COMBO_B], COMBO_LABEL);
  assert.equal(result.kind, 'ambiguous');
});

test('C: ambiguous and no-match labels plan a Discord alert naming the file and candidates', () => {
  const amb = match.planSlipForLabel({ kind: 'ambiguous', orders: [], candidates: ['11-11111-11111', '17-15514-81125'] }, 'c0ffee12.pdf');
  assert.equal(amb.action, 'alert');
  assert.match(amb.reason, /c0ffee12\.pdf/);
  assert.match(amb.reason, /11-11111-11111/);
  assert.match(amb.reason, /17-15514-81125/);
  const none = match.planSlipForLabel({ kind: 'none', orders: [], refreshError: 'eBay sync timed out' }, 'c0ffee12.pdf');
  assert.equal(none.action, 'alert');
  assert.match(none.reason, /c0ffee12\.pdf/);
  assert.match(none.reason, /eBay sync timed out/);
  assert.deepEqual(match.planSlipForLabel({ kind: 'single', orders: ['17-15514-81125'] }, 'x.pdf'), { action: 'print', orders: ['17-15514-81125'] });
});

test('C: a slip alert keyed by label file name says "file", not "order"', () => {
  const text = formatFailureAlert({ type: 'slip', id: 'c0ffee12.pdf', detail: 'label printed', reason: 'no match' });
  assert.match(text, /file c0ffee12\.pdf/);
});

// ---- D: combined shipments -------------------------------------------------

test('D: unprinted orders with the same exact ship-to name+address close together are one combined slip', () => {
  const result = match.resolveLabelMatch([COMBO_B, COMBO_A], COMBO_LABEL);
  assert.equal(result.kind, 'combined');
  assert.deepEqual(result.orders, ['02-15542-27495', '16-15515-39613']); // oldest sale first
  assert.deepEqual(match.planSlipForLabel(result, 'label-2.pdf'), { action: 'print-combined', orders: ['02-15542-27495', '16-15515-39613'] });
});

test('D: a label that lists several order numbers is one combined slip', () => {
  const label = compactLabel('label.pdf', 'ORDERS 02-15542-27495 16-15515-39613');
  const unrelated = { ...COMBO_A, ship_to_name: 'Someone Different', ship_to_street1: '1 Elsewhere', order_number: '16-15515-39613' };
  const result = match.resolveLabelMatch([COMBO_A, unrelated], label);
  assert.equal(result.kind, 'combined');
  assert.deepEqual(result.orders, ['02-15542-27495', '16-15515-39613']);
});

test('D: one tracking number shared by two orders is one combined slip', () => {
  const a = { ...COMBO_A, tracking_number: 'EB555555555US' };
  const b = { ...COMBO_B, tracking_number: 'EB555555555US' };
  const result = match.resolveLabelMatch([a, b], compactLabel('l.pdf', 'EB 555 555 555 US'));
  assert.equal(result.kind, 'combined');
  assert.deepEqual(result.orders, ['02-15542-27495', '16-15515-39613']);
});

test('D: multi-line-item rows of one order are still a single order', () => {
  const line2 = { ...COMBO_A };
  const result = match.resolveLabelMatch([COMBO_A, line2], COMBO_LABEL);
  assert.equal(result.kind, 'single');
  assert.deepEqual(result.orders, ['02-15542-27495']);
});

// ---- E: a label that prints must be a valid single-page TSPL bitmap ---------

const BITMAP_BYTES = (800 / 8) * 1200;
function pbmPage(fill) {
  return Buffer.concat([Buffer.from('P4\n# Image generated by GPL Ghostscript (device=pbmraw)\n800 1200\n'), Buffer.alloc(BITMAP_BYTES, fill)]);
}
const TSPL_HEAD = 'SIZE 100 mm, 150 mm\r\nGAP 3 mm, 0 mm\r\nCLS\r\nBITMAP 0,0,100,1200,0,';
const TSPL_FOOT = '\r\nPRINT 1,1\r\n';

test('E: a one-page label becomes exactly one 100x1200 TSPL bitmap', () => {
  const out = tspl.buildTsplLabelPayload(pbmPage(0x00));
  assert.equal(out.length, TSPL_HEAD.length + BITMAP_BYTES + TSPL_FOOT.length);
  assert.equal(out[TSPL_HEAD.length], 0xff); // inverted
  assert.equal(out.subarray(out.length - TSPL_FOOT.length).toString(), TSPL_FOOT);
});

test('E: a two-page PDF render does not leak page 2 into the BITMAP command', () => {
  const out = tspl.buildTsplLabelPayload(Buffer.concat([pbmPage(0x00), pbmPage(0x0f)]));
  assert.equal(out.length, TSPL_HEAD.length + BITMAP_BYTES + TSPL_FOOT.length);
  assert.equal(out.subarray(out.length - TSPL_FOOT.length).toString(), TSPL_FOOT);
});

test('E: a truncated or wrong-size render throws instead of being sent as "printed"', () => {
  const short = pbmPage(0).subarray(0, 1000);
  assert.throws(() => tspl.buildTsplLabelPayload(short), /label bitmap/i);
  const wrong = Buffer.concat([Buffer.from('P4\n400 600\n'), Buffer.alloc(50 * 600)]);
  assert.throws(() => tspl.buildTsplLabelPayload(wrong), /label bitmap/i);
  assert.throws(() => tspl.buildTsplLabelPayload(Buffer.alloc(0)), /label bitmap/i);
});
