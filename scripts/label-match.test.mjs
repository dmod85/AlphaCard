import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SLIP_DEDUPE_MS,
  alnum,
  containsLabelKey,
  extractLabelKeys,
  formatEbayOrderNumber,
  pickBestLabelMatch,
  scoreSaleAgainstLabel,
  wasPrintedWithin,
} from './label-match.mjs';

const NOW = 1_800_000_000_000;
const MIN = 60_000;

const printedRow = {
  order_number: '14-15198-21993',
  tracking_number: '9400111899223197428492',
  printed_at: new Date(NOW - 3 * 60 * MIN).toISOString(),
  sale_date: '2026-11-01T12:00:00Z',
  ship_to_name: 'Jane Receiver',
  buyer: 'jane_buyer',
};

test('containsLabelKey matches hyphenated order numbers even when the PDF has only digits', () => {
  assert.equal(containsLabelKey('SHIPPINGLABEL141519821993USPS', '14-15198-21993'), true);
  assert.equal(containsLabelKey('label-14-15198-21993.pdf', '14-15198-21993'), true);
  assert.equal(containsLabelKey('NOTHINGRELEVANTHERE', '14-15198-21993'), false);
});

test('tracking numbers match with or without spaces', () => {
  const compact = compactLabel('eBay label 9400 1118 9922 3197 4284 92.pdf', 'Tracking: 9400 1118 9922 3197 4284 92');
  assert.equal(scoreSaleAgainstLabel(printedRow, compact), 3);
  assert.equal(scoreSaleAgainstLabel({ ...printedRow, order_number: '00-00000-00000' }, compact), 3);
});

test('pickBestLabelMatch still returns an order whose slip was already printed', () => {
  const compact = compactLabel('eBay-14-15198-21993.pdf', '');
  assert.equal(pickBestLabelMatch([printedRow], compact), '14-15198-21993');
});

test('a previously printed order is chosen over a weaker name-only hit', () => {
  const compact = compactLabel('eBay-14-15198-21993.pdf', 'JANE RECEIVER');
  const nameOnly = {
    order_number: '11-11111-11111',
    tracking_number: null,
    printed_at: null,
    sale_date: '2026-12-01T12:00:00Z',
    ship_to_name: 'Jane Receiver',
  };
  assert.equal(pickBestLabelMatch([nameOnly, printedRow], compact), '14-15198-21993');
});

test('repeat buyer, name-only: the unprinted new sale wins, never the printed old one', () => {
  const compact = compactLabel('JANERECEIVER', 'JANERECEIVER');
  const older = { ...printedRow, order_number: 'old', tracking_number: null, sale_date: '2026-01-01T00:00:00Z' };
  const newer = { ...printedRow, order_number: 'new', tracking_number: null, printed_at: null, sale_date: '2026-06-01T00:00:00Z' };
  assert.equal(scoreSaleAgainstLabel(older, compact), 2);
  assert.equal(pickBestLabelMatch([older, newer], compact), 'new');
  assert.equal(pickBestLabelMatch([older], compact), null); // printed + name-only: not attributed
});

test('no rows or no overlap returns null', () => {
  assert.equal(pickBestLabelMatch([], 'ANYTHING'), null);
  assert.equal(pickBestLabelMatch([printedRow], 'UNRELATEDFILE'), null);
});

test('wasPrintedWithin is the short dedupe window, not a match exclusion', () => {
  assert.equal(SLIP_DEDUPE_MS, 2 * MIN);
  assert.equal(wasPrintedWithin(null, NOW), false);
  assert.equal(wasPrintedWithin('', NOW), false);
  assert.equal(wasPrintedWithin(new Date(NOW - MIN).toISOString(), NOW), true);
  assert.equal(wasPrintedWithin(NOW - (2 * MIN - 1), NOW), true);
  assert.equal(wasPrintedWithin(NOW - 2 * MIN, NOW), false);
  assert.equal(wasPrintedWithin(NOW - 10 * MIN, NOW), false);
  assert.equal(wasPrintedWithin(NOW + MIN, NOW), false); // future / bad clock
});

test('formatEbayOrderNumber and extractLabelKeys find hyphenated orders and long trackings', () => {
  assert.equal(formatEbayOrderNumber('141519821993'), '14-15198-21993');
  assert.equal(formatEbayOrderNumber('14-15198-21993'), '14-15198-21993');
  assert.equal(formatEbayOrderNumber('123'), null);
  const keys = extractLabelKeys(compactLabel('eBay-14-15198-21993-9400111899223197428492.pdf', '1Z999AA10123456784'));
  assert.ok(keys.orderNumbers.includes('14-15198-21993'));
  assert.ok(keys.trackings.includes('9400111899223197428492'));
  assert.ok(keys.trackings.includes('1Z999AA10123456784'));
});

test('alnum strips punctuation', () => {
  assert.equal(alnum('14-15198-21993'), '141519821993');
});

function compactLabel(filename, pdfText) {
  return `${filename}\n${pdfText}`.replace(/\s+/g, '').toUpperCase();
}
