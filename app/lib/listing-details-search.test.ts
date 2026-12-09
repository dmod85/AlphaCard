import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clampPage,
  clampPageSize,
  loadFilterOptions,
  pageRange,
  searchListingSpecifics,
  SEARCH_MAX_PAGE_SIZE,
  type SupabaseLike,
} from './listing-details-search';
import { buildValueFilterExpression } from './listing-value-filters';

type Call = { table: string; op: string; args: unknown[] };

/** Records the builder calls and returns canned results per table. */
function fakeClient(results: Record<string, (calls: Call[]) => { data: unknown; count?: number; error?: unknown }>) {
  const calls: Call[] = [];
  const client: SupabaseLike = {
    from(table: string) {
      const mine: Call[] = [];
      const builder: any = {};
      for (const op of ['select', 'or', 'order', 'range', 'in']) {
        builder[op] = (...args: unknown[]) => {
          const c = { table, op, args };
          calls.push(c);
          mine.push(c);
          return builder;
        };
      }
      builder.then = (resolve: (v: unknown) => void, reject: (e: unknown) => void) => {
        try { resolve(results[table](mine)); } catch (e) { reject(e); }
      };
      return builder;
    },
  };
  return { client, calls };
}

test('search maps filters to one .or(), selects only grid columns, pages with range and exact count', async () => {
  const filters = { Set: ['Prizm', 'Mosaic'], Team: ['Miami Heat'] };
  const { client, calls } = fakeClient({
    ebay_item_specifics: () => ({
      data: [
        { item_id: '237236844479', specifics: [{ name: 'Set', value: 'Mosaic' }], description_ok: true, watch_count: 2 },
        { item_id: '237236843409', specifics: null, description_ok: null, watch_count: null },
      ],
      count: 7,
    }),
    ebay_title_locks: () => ({ data: [{ item_id: '237236844479' }] }),
    ebay_hidden_listings: () => ({ data: [] }),
  });

  const res = await searchListingSpecifics(client, { filters, page: 2, pageSize: 2 });

  const main = calls.filter((c) => c.table === 'ebay_item_specifics');
  assert.deepEqual(main.map((c) => c.op), ['select', 'or', 'order', 'range']);
  assert.deepEqual(main[0].args, ['item_id, specifics, description_ok, watch_count', { count: 'exact' }]);
  assert.equal(main[1].args[0], buildValueFilterExpression(filters));
  assert.deepEqual(main[2].args, ['item_id', { ascending: false }]);
  assert.deepEqual(main[3].args, [2, 3]);

  // Lock/hidden lookups are by primary key for just this page's ids.
  const inCalls = calls.filter((c) => c.op === 'in');
  assert.equal(inCalls.length, 2);
  assert.deepEqual(inCalls[0].args, ['item_id', ['237236844479', '237236843409']]);

  assert.equal(res.total, 7);
  assert.equal(res.hasMore, true);
  assert.deepEqual(res.results[0], {
    itemId: '237236844479', specifics: [{ name: 'Set', value: 'Mosaic' }], descriptionOk: true,
    titleLocked: true, hidden: false, watchCount: 2,
  });
  assert.deepEqual(res.results[1].specifics, []);
  assert.equal(res.results[1].descriptionOk, false);
});

test('search refuses to run without a filter (never pages the whole table)', async () => {
  const { client, calls } = fakeClient({});
  await assert.rejects(() => searchListingSpecifics(client, { filters: {} }), /filter value is required/);
  await assert.rejects(() => searchListingSpecifics(client, { filters: { Bogus: ['x'] } }), /filter value is required/);
  assert.equal(calls.length, 0);
});

test('search skips the lock/hidden lookups when nothing matches and surfaces DB errors', async () => {
  const empty = fakeClient({ ebay_item_specifics: () => ({ data: [], count: 0 }) });
  const res = await searchListingSpecifics(empty.client, { filters: { Sport: ['Hockey'] } });
  assert.equal(res.total, 0);
  assert.equal(res.hasMore, false);
  assert.equal(empty.calls.filter((c) => c.op === 'in').length, 0);

  const broken = fakeClient({ ebay_item_specifics: () => ({ data: null, error: { message: 'boom' } }) });
  await assert.rejects(() => searchListingSpecifics(broken.client, { filters: { Sport: ['Hockey'] } }), /boom/);
});

test('page helpers clamp bad input', () => {
  assert.equal(clampPageSize(0), 200);
  assert.equal(clampPageSize(10_000), SEARCH_MAX_PAGE_SIZE);
  assert.equal(clampPage(-3), 1);
  assert.deepEqual(pageRange(1, 200), [0, 199]);
  assert.deepEqual(pageRange(3, 200), [400, 599]);
});

test('filter options read item_id + specifics in 1000-row pages and dedupe once for all columns', async () => {
  let page = 0;
  const { client, calls } = fakeClient({
    ebay_item_specifics: () => {
      page += 1;
      if (page === 1) {
        return { data: Array.from({ length: 1000 }, (_, i) => ({ item_id: String(i), specifics: [{ name: 'Set', value: i % 2 ? 'Prizm' : 'Mosaic' }] })) };
      }
      return { data: [{ item_id: 'x', specifics: [{ name: 'Insert Set', value: 'Fearless' }] }] };
    },
  });
  const { options, rowsScanned } = await loadFilterOptions(client);
  assert.equal(rowsScanned, 1001);
  assert.deepEqual(options.Set, ['Mosaic', 'Prizm']);
  assert.deepEqual(options['Insert Set'], ['Fearless']);
  const selects = calls.filter((c) => c.op === 'select');
  assert.equal(selects.length, 2);
  assert.deepEqual(selects[0].args, ['item_id, specifics']);
  assert.deepEqual(calls.filter((c) => c.op === 'range').map((c) => c.args), [[0, 999], [1000, 1999]]);
});
