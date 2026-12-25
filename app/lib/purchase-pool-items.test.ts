import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachPoolItems, isMissingPoolRelation } from './purchase-pool-items';

const purchases = [
  { id: 'p1', sku: 'A', allocation_mode: 'equal' },
  { id: 'p2', sku: 'B', allocation_mode: null },
  { id: 'p3', sku: 'C' },
];

test('attaches each pool item to its purchase and keeps purchase order', () => {
  const items = [
    { id: 'i1', purchase_id: 'p2', sort_order: 0 },
    { id: 'i2', purchase_id: 'p1', sort_order: 0 },
    { id: 'i3', purchase_id: 'p2', sort_order: 1 },
  ];
  const out = attachPoolItems(purchases, items);
  assert.deepEqual(out.map(p => p.id), ['p1', 'p2', 'p3']);
  assert.deepEqual(out[0].items.map((i: any) => i.id), ['i2']);
  assert.deepEqual(out[1].items.map((i: any) => i.id), ['i1', 'i3']);
  assert.deepEqual(out[2].items, []);
  assert.equal(out[0].sku, 'A');
});

test('item order within a purchase follows the pool query order', () => {
  const items = [
    { id: 'b', purchase_id: 'p1' },
    { id: 'a', purchase_id: 'p1' },
  ];
  assert.deepEqual(attachPoolItems(purchases, items)[0].items.map((i: any) => i.id), ['b', 'a']);
});

test('items carry every column, including purchase_id, like the embed did', () => {
  const item = { id: 'i1', purchase_id: 'p1', label: 'x', estimated_value: 1, allocated_cost: null, status: 'in_stock', qty: 1, sale_id: null, sort_order: 0 };
  assert.deepEqual(attachPoolItems(purchases, [item])[0].items, [item]);
});

test('empty purchases or no pool items gives empty items arrays', () => {
  assert.deepEqual(attachPoolItems([], [{ id: 'i', purchase_id: 'p1' }]), []);
  for (const p of attachPoolItems(purchases, [])) assert.deepEqual(p.items, []);
  for (const p of attachPoolItems(purchases, null)) assert.deepEqual(p.items, []);
});

test('pool items whose purchase is not in the result are ignored', () => {
  const out = attachPoolItems([purchases[0]], [{ id: 'i9', purchase_id: 'other' }, { id: 'i0', purchase_id: null }]);
  assert.deepEqual(out[0].items, []);
});

test('does not mutate the input rows', () => {
  const input = [{ id: 'p1' }];
  attachPoolItems(input, [{ id: 'i', purchase_id: 'p1' }]);
  assert.deepEqual(input, [{ id: 'p1' }]);
});

test('missing pool table or relationship is recognized, other errors are not', () => {
  assert.equal(isMissingPoolRelation("Could not find a relationship between 'card_purchases' and 'purchase_pool_items' in the schema cache"), true);
  assert.equal(isMissingPoolRelation('relation "public.purchase_pool_items" does not exist'), true);
  assert.equal(isMissingPoolRelation('column card_purchases.allocation_mode does not exist'), true);
  assert.equal(isMissingPoolRelation('JWT expired'), false);
  assert.equal(isMissingPoolRelation(undefined), false);
});
