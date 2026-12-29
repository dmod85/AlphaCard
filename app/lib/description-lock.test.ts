import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  normalizeItemIds,
  setListingsDescriptionOk,
  type DescriptionLockSupabaseLike,
} from './description-lock';
import { needsSpecificsRefresh } from './editor-specifics';

type Row = {
  item_id: string;
  specifics: Array<{ name: string; value: string }>;
  description_ok: boolean;
  watch_count?: number | null;
  stats_updated_at: string | null;
  updated_at: string;
};

function makeInMemoryClient(initialRows: Row[], opts?: { failInsertOnce?: boolean }) {
  const store = new Map<string, Row>(initialRows.map((r) => [r.item_id, { ...r }]));
  const calls: Array<{ op: string; payload?: unknown; ids?: string[] }> = [];
  let failInsert = opts?.failInsertOnce ?? false;

  const client: DescriptionLockSupabaseLike = {
    from(table: string) {
      assert.equal(table, 'ebay_item_specifics');
      return {
        update(patch: Partial<Row>) {
          return {
            in(col: string, ids: string[]) {
              assert.equal(col, 'item_id');
              calls.push({ op: 'update', payload: patch, ids });
              const matched: Array<{ item_id: string }> = [];
              for (const id of ids) {
                const existing = store.get(id);
                if (existing) {
                  store.set(id, { ...existing, ...patch });
                  matched.push({ item_id: id });
                }
              }
              const result = { data: matched, error: null };
              return {
                select(sel: string) {
                  assert.equal(sel, 'item_id');
                  return Promise.resolve(result);
                },
                then(resolve: (v: unknown) => void) {
                  resolve({ error: null });
                },
              };
            },
          };
        },
        insert(rows: Row[]) {
          calls.push({ op: 'insert', payload: rows });
          if (failInsert) {
            failInsert = false;
            // Simulate concurrent GetItem inserting the row with full specifics right before our insert.
            for (const r of rows) {
              store.set(r.item_id, {
                item_id: r.item_id,
                specifics: [{ name: 'Set', value: '2026 Topps Chrome' }],
                description_ok: false,
                watch_count: 4,
                stats_updated_at: '2026-12-29T12:00:00.000Z',
                updated_at: '2026-12-29T12:00:00.000Z',
              });
            }
            return Promise.resolve({ error: { message: 'duplicate key value violates unique constraint' } });
          }
          for (const r of rows) {
            store.set(r.item_id, { ...r });
          }
          return Promise.resolve({ error: null });
        },
      };
    },
  };

  return { client, store, calls };
}

test('normalizeItemIds trims, dedupes, and filters blank or non-string entries', () => {
  assert.deepEqual(
    normalizeItemIds({
      itemId: ' 111 ',
      itemIds: ['222', '111', '  ', 42 as unknown as string, ' 333 '],
    }),
    ['111', '222', '333']
  );
  assert.deepEqual(normalizeItemIds({}), []);
});

test('setListingsDescriptionOk updates existing rows without overwriting cached specifics or stats', async () => {
  const now = '2026-12-29T15:00:00.000Z';
  const { client, store, calls } = makeInMemoryClient([
    {
      item_id: '1001',
      specifics: [{ name: 'Player/Athlete', value: 'Caitlin Clark' }],
      description_ok: false,
      watch_count: 7,
      stats_updated_at: '2026-12-29T14:30:00.000Z',
      updated_at: '2026-12-29T14:30:00.000Z',
    },
  ]);

  const res = await setListingsDescriptionOk(client, ['1001'], true, now);
  assert.deepEqual(res.updatedIds, ['1001']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].op, 'update');

  const row = store.get('1001')!;
  assert.equal(row.description_ok, true);
  assert.deepEqual(row.specifics, [{ name: 'Player/Athlete', value: 'Caitlin Clark' }]);
  assert.equal(row.watch_count, 7);
  assert.equal(row.stats_updated_at, '2026-12-29T14:30:00.000Z');
  assert.equal(row.updated_at, now);

  // Unlocking flips description_ok back to false so Description Check includes it again.
  await setListingsDescriptionOk(client, ['1001'], false, '2026-12-29T15:05:00.000Z');
  assert.equal(store.get('1001')!.description_ok, false);
});

test('setListingsDescriptionOk inserts a stale placeholder only for uncached listings', async () => {
  const now = '2026-12-29T15:00:00.000Z';
  const { client, store, calls } = makeInMemoryClient([
    {
      item_id: '1001',
      specifics: [{ name: 'Set', value: 'Prizm' }],
      description_ok: false,
      stats_updated_at: '2026-12-29T14:00:00.000Z',
      updated_at: '2026-12-29T14:00:00.000Z',
    },
  ]);

  await setListingsDescriptionOk(client, ['1001', '2002'], true, now);
  assert.deepEqual(calls.map((c) => c.op), ['update', 'insert']);

  assert.equal(store.get('1001')!.description_ok, true);
  assert.deepEqual(store.get('1001')!.specifics, [{ name: 'Set', value: 'Prizm' }]);

  const placeholder = store.get('2002')!;
  assert.equal(placeholder.description_ok, true);
  assert.deepEqual(placeholder.specifics, []);
  assert.equal(placeholder.stats_updated_at, null);
  // Placeholder must look stale so /api/ebay/listing-details still fetches live specifics from eBay.
  assert.equal(needsSpecificsRefresh(placeholder.stats_updated_at), true);
});

test('setListingsDescriptionOk recovers from a concurrent insert without clobbering specifics', async () => {
  const now = '2026-12-29T15:00:00.000Z';
  const { client, store, calls } = makeInMemoryClient([], { failInsertOnce: true });

  await setListingsDescriptionOk(client, ['3003'], true, now);
  assert.deepEqual(calls.map((c) => c.op), ['update', 'insert', 'update']);

  const row = store.get('3003')!;
  assert.equal(row.description_ok, true);
  assert.deepEqual(row.specifics, [{ name: 'Set', value: '2026 Topps Chrome' }]);
  assert.equal(row.watch_count, 4);
});

test('setListingsDescriptionOk rejects an empty item list without hitting Supabase', async () => {
  const { client, calls } = makeInMemoryClient([]);
  await assert.rejects(() => setListingsDescriptionOk(client, ['  '], true), /itemId is required/);
  assert.equal(calls.length, 0);
});
