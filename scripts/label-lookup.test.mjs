import assert from 'node:assert/strict';
import test from 'node:test';
import { extractLabelKeys, resolveLabelMatch } from './label-match.mjs';
import { extractDirectLookupKeys, loadLabelMatchRows, mergeLabelRows } from './label-lookup.mjs';

function compactLabel(filename, pdfText) {
  return `${filename}\n${pdfText}`.replace(/\s+/g, '').toUpperCase();
}

// Made-up sales. Newest first, like the scan (sale_date desc).
const sales = [
  { order_number: '17-15514-81125', tracking_number: 'ESUS987654321', printed_at: null, sale_date: '2026-12-06T16:32:16Z', ship_to_name: 'Pat Sampleperson', ship_to_street1: '12 Example St', ship_to_zip: '46201', buyer: null },
  { order_number: '02-15542-27495', tracking_number: '9400111899223197428492', printed_at: null, sale_date: '2026-12-06T07:11:29Z', ship_to_name: 'Jordan Examplename', ship_to_street1: '44 Sample Ave', ship_to_zip: '46220-1111', buyer: null },
  { order_number: '16-15515-39613', tracking_number: '9400111899223197428492', printed_at: null, sale_date: '2026-12-06T07:13:55Z', ship_to_name: 'Jordan Examplename', ship_to_street1: '44 Sample Ave', ship_to_zip: '46220', buyer: null },
  { order_number: '02-15489-36254', tracking_number: 'ESUS123456789', printed_at: '2026-11-24T19:09:32Z', sale_date: '2026-11-24T19:07:06Z', ship_to_name: 'Pat Sampleperson', ship_to_street1: '12 Example St', ship_to_zip: '46201', buyer: null },
  { order_number: '11-10000-00001', tracking_number: '1Z999AA10123456784', printed_at: null, sale_date: '2026-11-01T00:00:00Z', ship_to_name: 'Alex Fixture', ship_to_street1: '1 Test Rd', ship_to_zip: '46514', buyer: 'alexf' },
];

/** n recent sales with no tracking. */
function manySales(n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const d = new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString();
    out.push({ ...sales[0], order_number: '30-' + String(10000 + i) + '-' + String(20000 + i), tracking_number: null, sale_date: d });
  }
  return out;
}

/** Fake Supabase: records each query so tests can see which lookups ran. */
function fakeDb(rows, { scanLimit = 2000 } = {}) {
  const calls = [];
  const sorted = [...rows].sort((a, b) => Date.parse(b.sale_date) - Date.parse(a.sale_date));
  return {
    calls,
    async scan() { calls.push('scan'); return sorted.slice(0, scanLimit); },
    async byOrders(keys) { calls.push(['orders', [...keys].sort()]); return rows.filter(r => keys.includes(r.order_number)); },
    async byTrackings(keys) { calls.push(['trackings', [...keys].sort()]); return rows.filter(r => r.tracking_number && keys.includes(r.tracking_number)); },
    async salesCount() { calls.push('count'); return rows.length; },
  };
}

/** The previous behavior: scan + legacy keyed lookups, merged. */
async function legacyRows(db, compact) {
  const scan = await db.scan();
  const { orderNumbers, trackings } = extractLabelKeys(compact);
  const keyed = [];
  if (orderNumbers.length) keyed.push(...await db.byOrders(orderNumbers));
  if (trackings.length) keyed.push(...await db.byTrackings(trackings));
  return mergeLabelRows(keyed, scan);
}

async function assertSameAsLegacy(rows, compact, opts) {
  const dbNew = fakeDb(rows, opts);
  const dbOld = fakeDb(rows, opts);
  const got = await loadLabelMatchRows({ compact, ...dbNew });
  const want = await legacyRows(dbOld, compact);
  assert.deepEqual(resolveLabelMatch(got, compact), resolveLabelMatch(want, compact));
  return dbNew.calls;
}

test('direct keys add unhyphenated order numbers and eBay Standard Envelope trackings', () => {
  const keys = extractDirectLookupKeys(compactLabel('c0ffee12.pdf', 'ORDER 171551481125 TRK ESUS 987 654 321'));
  assert.ok(keys.orderNumbers.includes('17-15514-81125'));
  assert.ok(keys.trackings.includes('ESUS987654321'));
  const legacy = extractLabelKeys(compactLabel('eBay label 17-15514-81125.pdf', ''));
  const direct = extractDirectLookupKeys(compactLabel('eBay label 17-15514-81125.pdf', ''));
  for (const o of legacy.orderNumbers) assert.ok(direct.orderNumbers.includes(o));
});

test('label file named by order number: direct order lookup, no scan', async () => {
  const compact = compactLabel('eBay label 17-15514-81125.pdf', 'SHIP TO PAT SAMPLEPERSON');
  const calls = await assertSameAsLegacy(sales, compact);
  assert.ok(!calls.includes('scan'), JSON.stringify(calls));
});

test('UUID file name with an ESUS tracking in the text: direct tracking lookup, no scan', async () => {
  const compact = compactLabel('c0ffee12-3b4d-4e5f-8a9b-0123456789ab.pdf', 'SHIP TO PAT SAMPLEPERSON 12 EXAMPLE ST 46201 ESUS 987 654 321');
  const calls = await assertSameAsLegacy(sales, compact);
  assert.ok(!calls.includes('scan'), JSON.stringify(calls));
  assert.equal(resolveLabelMatch(await loadLabelMatchRows({ compact, ...fakeDb(sales) }), compact).orders[0], '17-15514-81125');
});

test('shared tracking: direct lookup still returns every order on that tracking (combined)', async () => {
  const compact = compactLabel('uuid.pdf', 'USPS 9400 1118 9922 3197 4284 92');
  await assertSameAsLegacy(sales, compact);
  const r = resolveLabelMatch(await loadLabelMatchRows({ compact, ...fakeDb(sales) }), compact);
  assert.equal(r.kind, 'combined');
  assert.deepEqual(r.orders, ['02-15542-27495', '16-15515-39613']);
});

test('order number hit plus another order named only by its ESUS tracking falls back to the scan', async () => {
  const compact = compactLabel('eBay label 17-15514-81125.pdf', 'ALSO ESUS123456789');
  await assertSameAsLegacy(sales, compact);
});

test('name-only label falls back to the scan and matches the same way', async () => {
  const compact = compactLabel('label.pdf', 'SHIP TO JORDAN EXAMPLENAME 44 SAMPLE AVE 46220');
  const calls = await assertSameAsLegacy(sales, compact);
  assert.ok(calls.includes('scan'));
});

test('no match falls back to the scan', async () => {
  const compact = compactLabel('label.pdf', 'NOTHING HERE');
  const calls = await assertSameAsLegacy(sales, compact);
  assert.ok(calls.includes('scan'));
});

test('direct key that matches no sale falls back to the scan', async () => {
  const compact = compactLabel('eBay label 99-99999-99999.pdf', 'PAT SAMPLEPERSON');
  const calls = await assertSameAsLegacy(sales, compact);
  assert.ok(calls.includes('scan'));
});

test('more sales than the scan limit: an older order found only by an ESUS tracking is not added', async () => {
  const rows = manySales(2000);
  rows.push({ ...sales[3], order_number: '01-00000-00001', tracking_number: 'ESUS555555555', sale_date: '2025-01-01T00:00:00Z' });
  const compact = compactLabel('uuid.pdf', 'ESUS 555 555 555');
  const calls = await assertSameAsLegacy(rows, compact);
  assert.ok(calls.includes('scan'));
  const r = resolveLabelMatch(await loadLabelMatchRows({ compact, ...fakeDb(rows) }), compact);
  assert.equal(r.kind, 'none');
});

test('more sales than the scan limit: an order named in the file is still found directly, as the legacy keyed lookup did', async () => {
  const rows = manySales(2000);
  rows.push({ ...sales[3], order_number: '01-00000-00002', tracking_number: null, sale_date: '2025-01-01T00:00:00Z' });
  const compact = compactLabel('eBay label 01-00000-00002.pdf', '');
  const calls = await assertSameAsLegacy(rows, compact);
  assert.ok(!calls.includes('scan'), JSON.stringify(calls));
  const r = resolveLabelMatch(await loadLabelMatchRows({ compact, ...fakeDb(rows) }), compact);
  assert.equal(r.orders[0], '01-00000-00002');
});

test('lookup errors propagate', async () => {
  const db = fakeDb(sales);
  await assert.rejects(loadLabelMatchRows({
    compact: compactLabel('eBay label 17-15514-81125.pdf', ''),
    ...db,
    byOrders: async () => { throw new Error('boom'); },
  }), /boom/);
});
