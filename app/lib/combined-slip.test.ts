import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCombinedSlipOrder, repeatLookupRow, type CombinedSlipRow } from './combined-slip';

// Made-up buyer details. Order-level money fields repeat on every line row.
function row(o: Partial<CombinedSlipRow>): CombinedSlipRow {
  return {
    order_number: '02-15542-27495',
    sales_record_number: '1001',
    sale_date: '2026-12-06T07:11:29Z',
    buyer: null,
    ship_to_name: 'Jordan Examplename',
    ship_to_street1: '44 Sample Ave',
    ship_to_street2: null,
    ship_to_city: 'Indianapolis',
    ship_to_state: 'IN',
    ship_to_zip: '46220',
    ship_to_country: 'US',
    shipping_service: 'eBay Standard Envelope',
    order_subtotal: 3,
    order_shipping_cost: 0.75,
    order_tax: 0.21,
    order_total: 3.96,
    item_title: 'Card A',
    sku: null,
    ebay_item_id: '1',
    quantity_sold: 1,
    sold_for: 3,
    picture_url: null,
    ...o,
  };
}

const A = row({});
const B1 = row({ order_number: '16-15515-39613', sales_record_number: '1002', sale_date: '2026-12-06T07:13:55Z', item_title: 'Card B1', ebay_item_id: '2', sold_for: 2, order_subtotal: 5, order_shipping_cost: 0, order_tax: 0.35, order_total: 5.35 });
const B2 = row({ ...B1, item_title: 'Card B2', ebay_item_id: '3', sold_for: 3 });

test('combined slip lists every order number, oldest first, and every item tagged with its order', () => {
  const slip = buildCombinedSlipOrder([B1, A, B2], { storeName: 'Store', storeUrl: null });
  assert.deepEqual(slip.orderNumbers, ['02-15542-27495', '16-15515-39613']);
  assert.equal(slip.orderNumber, '02-15542-27495, 16-15515-39613');
  assert.deepEqual(
    slip.items.map((i) => [i.orderNumber, i.title]),
    [['02-15542-27495', 'Card A'], ['16-15515-39613', 'Card B1'], ['16-15515-39613', 'Card B2']]
  );
  assert.equal(slip.saleDate, '2026-12-06T07:11:29Z');
  assert.equal(slip.shipTo.name, 'Jordan Examplename');
});

test('combined totals add each order once, not once per line row', () => {
  const slip = buildCombinedSlipOrder([A, B1, B2], { storeName: 'Store', storeUrl: null });
  assert.equal(slip.subtotal, 8);
  assert.equal(slip.shippingCost, 0.75);
  assert.equal(slip.tax, 0.56);
  assert.equal(slip.total, 9.31);
});

test('a null money field on every order stays null', () => {
  const slip = buildCombinedSlipOrder([row({ order_tax: null }), row({ ...B1, order_tax: null })], { storeName: 'S', storeUrl: null });
  assert.equal(slip.tax, null);
});

test('repeat-buyer lookup uses the newest order, so the combined orders keep the repeat badge', () => {
  assert.equal(repeatLookupRow([A, B1, B2]).order_number, '16-15515-39613');
});

test('throws with no rows', () => {
  assert.throws(() => buildCombinedSlipOrder([], { storeName: 'S', storeUrl: null }), /No sales rows/);
});
