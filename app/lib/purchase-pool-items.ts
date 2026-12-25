// Helpers for GET /api/purchases: load purchase_pool_items once and attach them
// in the route, instead of the per-purchase PostgREST embed (which seq-scanned
// purchase_pool_items once per purchase).

export type PoolItemRow = { purchase_id?: string | null } & Record<string, unknown>;

/** Same shape as `select('*, items:purchase_pool_items(*)')`: every purchase gets an `items` array. */
export function attachPoolItems<T extends { id?: string | null }>(
  purchases: T[] | null | undefined,
  items: PoolItemRow[] | null | undefined,
): Array<T & { items: PoolItemRow[] }> {
  const byPurchase = new Map<string, PoolItemRow[]>();
  for (const item of items ?? []) {
    const key = item?.purchase_id;
    if (!key) continue;
    const list = byPurchase.get(key);
    if (list) list.push(item);
    else byPurchase.set(key, [item]);
  }
  return (purchases ?? []).map(p => ({ ...p, items: (p.id && byPurchase.get(p.id)) || [] }));
}

/** Errors that mean the pool table/relationship or pool columns are not migrated yet. */
export function isMissingPoolRelation(message: string | undefined | null): boolean {
  return /purchase_pool_items|allocation_mode|expected_bulk_recovery/i.test(message || '');
}
