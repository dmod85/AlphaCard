/**
 * Persist per-listing description exclusion state in `ebay_item_specifics.description_ok`
 * without requiring any schema migration or clobbering cached `specifics` / watcher stats.
 *
 * - `description_ok = true`  -> excluded from Description Check (won't be overwritten).
 * - `description_ok = false` -> flagged in Description Check for template rewrite.
 */

// Structural Supabase client type so unit tests can pass an in-memory fake.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type DescriptionLockSupabaseLike = { from(table: string): any };

export function normalizeItemIds(input: { itemId?: unknown; itemIds?: unknown }): string[] {
  const rawList: unknown[] = [];
  if (typeof input.itemId === 'string') rawList.push(input.itemId);
  if (Array.isArray(input.itemIds)) rawList.push(...input.itemIds);

  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of rawList) {
    if (typeof v !== 'string') continue;
    const trimmed = v.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/**
 * Updates `description_ok` for one or more listings.
 *
 * Uses `.update()` first so existing cached `specifics`, `watch_count`, and
 * `stats_updated_at` are never overwritten. If an item does not have a cache
 * row yet, inserts a placeholder row with `specifics: []` and
 * `stats_updated_at: null` so `/api/ebay/listing-details` still fetches live
 * specifics from eBay while preserving `description_ok`.
 */
export async function setListingsDescriptionOk(
  client: DescriptionLockSupabaseLike,
  rawIds: string[],
  descriptionOk: boolean,
  nowIso = new Date().toISOString()
): Promise<{ updatedIds: string[] }> {
  const ids = normalizeItemIds({ itemIds: rawIds });
  if (ids.length === 0) {
    throw new Error('At least one itemId is required');
  }

  const { data: updatedRows, error: updateError } = await client
    .from('ebay_item_specifics')
    .update({ description_ok: descriptionOk, updated_at: nowIso })
    .in('item_id', ids)
    .select('item_id');

  if (updateError) {
    throw new Error(updateError.message || 'Failed to update description status');
  }

  const updatedSet = new Set(
    ((updatedRows ?? []) as Array<{ item_id: string }>).map((r) => r.item_id)
  );
  const missingIds = ids.filter((id) => !updatedSet.has(id));

  if (missingIds.length > 0) {
    const placeholderRows = missingIds.map((id) => ({
      item_id: id,
      specifics: [],
      description_ok: descriptionOk,
      stats_updated_at: null,
      updated_at: nowIso,
    }));

    const { error: insertError } = await client
      .from('ebay_item_specifics')
      .insert(placeholderRows);

    if (insertError) {
      // If a concurrent GetItem inserted the row between our update and insert,
      // retry the update so cached specifics remain intact.
      const { error: retryError } = await client
        .from('ebay_item_specifics')
        .update({ description_ok: descriptionOk, updated_at: nowIso })
        .in('item_id', missingIds);

      if (retryError) {
        throw new Error(insertError.message || 'Failed to save description status');
      }
    }
  }

  return { updatedIds: ids };
}
