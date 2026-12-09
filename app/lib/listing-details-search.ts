/**
 * Server-side reads behind the Listing Details value filters. Read-only:
 * no GetItem calls, no upserts, no realtime.
 *
 * - loadFilterOptions: distinct values for the filter columns, from the
 *   cached specifics in ebay_item_specifics. Specifics are one JSONB array per
 *   row, so a per-column SELECT DISTINCT isn't possible through PostgREST
 *   without an RPC/view (see supabase/proposed/, NOT APPLIED). Instead this
 *   reads item_id + specifics in 1000-row pages and dedupes in the route,
 *   one pass for all filter columns at once. Cost: one sequential read of the
 *   table (a few thousand small rows) per cache miss.
 * - searchListingSpecifics: only the rows that match the filters, matched in
 *   Postgres with JSONB containment, one page at a time (range + exact
 *   count), selecting only the columns the grid needs.
 */

import type { EditorSpec } from './editor-specifics';
import {
  applyValueFiltersToQuery,
  collectDistinctValues,
  hasValueFilters,
  normalizeValueFilters,
  VALUE_FILTER_COLS,
  type ValueFilters,
} from './listing-value-filters';

// Supabase's PostgREST caps a response at 1000 rows by default.
export const OPTIONS_PAGE_SIZE = 1000;
// Stop after this many option pages (50k cached listings) so a runaway table can't loop forever.
export const OPTIONS_MAX_PAGES = 50;
export const SEARCH_DEFAULT_PAGE_SIZE = 200;
export const SEARCH_MAX_PAGE_SIZE = 500;

// Structural type so tests can pass a fake; supabaseAdmin satisfies it.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type SupabaseLike = { from(table: string): any };

export interface SearchResultRow {
  itemId: string;
  specifics: EditorSpec[];
  descriptionOk: boolean;
  titleLocked: boolean;
  hidden: boolean;
  watchCount: number | null;
}

export interface SearchResponse {
  results: SearchResultRow[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
}

export function clampPageSize(raw: number | null | undefined): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return SEARCH_DEFAULT_PAGE_SIZE;
  return Math.min(Math.floor(n), SEARCH_MAX_PAGE_SIZE);
}

export function clampPage(raw: number | null | undefined): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.floor(n);
}

/** Inclusive [from, to] for Supabase .range() */
export function pageRange(page: number, pageSize: number): [number, number] {
  const from = (page - 1) * pageSize;
  return [from, from + pageSize - 1];
}

export async function searchListingSpecifics(
  client: SupabaseLike,
  opts: { filters: ValueFilters; page?: number; pageSize?: number }
): Promise<SearchResponse> {
  const filters = normalizeValueFilters(opts.filters);
  if (!hasValueFilters(filters)) {
    // Never page through the whole table from here; the grid's normal load covers "no filter".
    throw new Error('At least one filter value is required');
  }
  const page = clampPage(opts.page);
  const pageSize = clampPageSize(opts.pageSize);
  const [from, to] = pageRange(page, pageSize);

  let query = client
    .from('ebay_item_specifics')
    .select('item_id, specifics, description_ok, watch_count', { count: 'exact' });
  query = applyValueFiltersToQuery(query, filters);
  // eBay item ids are fixed-width and increase over time, so id desc ≈ newest first
  // (the grid's default order) and gives stable paging.
  const { data, error, count } = await query.order('item_id', { ascending: false }).range(from, to);
  if (error) throw new Error(error.message || 'Search failed');

  const rows = (data ?? []) as Array<{
    item_id: string;
    specifics: EditorSpec[] | null;
    description_ok: boolean | null;
    watch_count: number | null;
  }>;
  const ids = rows.map((r) => r.item_id);

  let lockedIds = new Set<string>();
  let hiddenIds = new Set<string>();
  if (ids.length > 0) {
    const [{ data: locks }, { data: hidden }] = await Promise.all([
      client.from('ebay_title_locks').select('item_id').in('item_id', ids),
      client.from('ebay_hidden_listings').select('item_id').in('item_id', ids),
    ]);
    lockedIds = new Set(((locks ?? []) as { item_id: string }[]).map((r) => r.item_id));
    hiddenIds = new Set(((hidden ?? []) as { item_id: string }[]).map((r) => r.item_id));
  }

  const total = typeof count === 'number' ? count : rows.length;
  return {
    results: rows.map((r) => ({
      itemId: r.item_id,
      specifics: Array.isArray(r.specifics) ? r.specifics : [],
      descriptionOk: r.description_ok ?? false,
      titleLocked: lockedIds.has(r.item_id),
      hidden: hiddenIds.has(r.item_id),
      watchCount: r.watch_count ?? null,
    })),
    total,
    page,
    pageSize,
    hasMore: from + rows.length < total,
  };
}

export async function loadFilterOptions(
  client: SupabaseLike,
  cols: readonly string[] = VALUE_FILTER_COLS
): Promise<{ options: Record<string, string[]>; rowsScanned: number }> {
  const rows: Array<{ specifics: EditorSpec[] | null }> = [];
  for (let page = 1; page <= OPTIONS_MAX_PAGES; page++) {
    const [from, to] = pageRange(page, OPTIONS_PAGE_SIZE);
    const { data, error } = await client
      .from('ebay_item_specifics')
      .select('item_id, specifics')
      .order('item_id', { ascending: true })
      .range(from, to);
    if (error) throw new Error(error.message || 'Failed to load filter options');
    const batch = (data ?? []) as Array<{ specifics: EditorSpec[] | null }>;
    rows.push(...batch);
    if (batch.length < OPTIONS_PAGE_SIZE) break;
  }
  return { options: collectDistinctValues(rows, cols), rowsScanned: rows.length };
}
