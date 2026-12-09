/**
 * Listing Details multi-select value filters.
 *
 * Pick one or more values per column (Sport, Player/Athlete, Team,
 * Manufacturer, Set, Parallel/Variety, Insert Set). Values picked within one
 * column combine with OR; columns combine with AND.
 *
 * Item specifics live in Supabase as one JSONB array per listing
 * (ebay_item_specifics.specifics = [{ name, value, values? }, ...]), not as a
 * column per specific. So the server-side match uses JSONB containment
 * (PostgREST `cs`, i.e. `specifics @> '[{"name":"Set","value":"Prizm"}]'`)
 * instead of `.in()` on a column. Everything here is pure so it can be tested
 * without a database.
 */

import { editorSpecValues, type EditorSpec } from './editor-specifics';

export const VALUE_FILTER_COLS = [
  'Sport',
  'Player/Athlete',
  'Team',
  'Manufacturer',
  'Set',
  'Parallel/Variety',
  'Insert Set',
] as const;

export type ValueFilterCol = (typeof VALUE_FILTER_COLS)[number];

/** Option meaning "this listing has no value for the column". */
export const BLANK_FILTER_VALUE = '__blank__';

/** Upper bound on values selected in one column (keeps the query string sane). */
export const MAX_VALUES_PER_COL = 100;

/** col -> selected values. A column with no values is not filtered. */
export type ValueFilters = Record<string, string[]>;

export function isValueFilterCol(col: string): col is ValueFilterCol {
  return (VALUE_FILTER_COLS as readonly string[]).includes(col);
}

/**
 * Drops unknown columns, empty values and duplicates, caps the value count,
 * and orders columns and values so equal filters serialize identically (used
 * as a cache key).
 */
export function normalizeValueFilters(filters: ValueFilters | null | undefined): ValueFilters {
  const out: ValueFilters = {};
  if (!filters) return out;
  for (const col of VALUE_FILTER_COLS) {
    const raw = filters[col];
    if (!Array.isArray(raw)) continue;
    const seen = new Set<string>();
    const vals: string[] = [];
    for (const v of raw) {
      if (typeof v !== 'string') continue;
      const t = v.trim();
      if (!t || seen.has(t)) continue;
      seen.add(t);
      vals.push(t);
    }
    if (vals.length === 0) continue;
    vals.sort();
    out[col] = vals.slice(0, MAX_VALUES_PER_COL);
  }
  return out;
}

export function activeValueFilterCols(filters: ValueFilters): string[] {
  return Object.keys(normalizeValueFilters(filters));
}

export function countSelectedValues(filters: ValueFilters): number {
  return Object.values(normalizeValueFilters(filters)).reduce((n, v) => n + v.length, 0);
}

export function hasValueFilters(filters: ValueFilters): boolean {
  return activeValueFilterCols(filters).length > 0;
}

export function toggleFilterValue(filters: ValueFilters, col: string, value: string): ValueFilters {
  const cur = filters[col] ?? [];
  const next = cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value];
  const out = { ...filters };
  if (next.length === 0) delete out[col];
  else out[col] = next;
  return out;
}

export function clearFilterColumn(filters: ValueFilters, col: string): ValueFilters {
  const out = { ...filters };
  delete out[col];
  return out;
}

/** Stable string form, used as the session cache key and the search query param. */
export function serializeValueFilters(filters: ValueFilters): string {
  return JSON.stringify(normalizeValueFilters(filters));
}

export function parseValueFilters(raw: string | null | undefined): ValueFilters {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return normalizeValueFilters(parsed as ValueFilters);
  } catch {
    return {};
  }
}

/** Every value of one named specific (case-insensitive name match, like getSpecificValue). */
export function specValuesFor(specifics: EditorSpec[] | null | undefined, col: string): string[] {
  if (!Array.isArray(specifics)) return [];
  const lower = col.toLowerCase().trim();
  return specifics
    .filter((s) => s && typeof s.name === 'string' && s.name.toLowerCase().trim() === lower)
    .flatMap(editorSpecValues);
}

/**
 * Client-side check: true when the listing passes every active column.
 * Within a column any selected value may match (OR); every active column must
 * match (AND). Comparison is trimmed and case-insensitive. BLANK_FILTER_VALUE
 * matches a listing with no value in that column.
 */
export function matchesValueFilters(
  getValues: (col: string) => string[],
  filters: ValueFilters
): boolean {
  const norm = normalizeValueFilters(filters);
  for (const col of Object.keys(norm)) {
    const selected = norm[col];
    const have = getValues(col).map((v) => v.trim().toLowerCase()).filter(Boolean);
    const ok = selected.some((sel) =>
      sel === BLANK_FILTER_VALUE ? have.length === 0 : have.includes(sel.toLowerCase())
    );
    if (!ok) return false;
  }
  return true;
}

/** Distinct values per column across rows, sorted naturally. Exact spellings are kept. */
export function collectDistinctValues(
  rows: Array<{ specifics: EditorSpec[] | null | undefined }>,
  cols: readonly string[] = VALUE_FILTER_COLS
): Record<string, string[]> {
  const sets: Record<string, Set<string>> = {};
  for (const col of cols) sets[col] = new Set<string>();
  for (const row of rows) {
    for (const col of cols) {
      for (const v of specValuesFor(row.specifics, col)) sets[col].add(v);
    }
  }
  const out: Record<string, string[]> = {};
  for (const col of cols) {
    out[col] = Array.from(sets[col]).sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
    );
  }
  return out;
}

/** Union of two option lists, keeping natural sort order. */
export function mergeOptionLists(a: string[] | undefined, b: string[] | undefined): string[] {
  const set = new Set<string>([...(a ?? []), ...(b ?? [])]);
  return Array.from(set).sort((x, y) => x.localeCompare(y, undefined, { numeric: true, sensitivity: 'base' }));
}

// ── PostgREST query building ───────────────────────────────────────────────

/** Double-quotes a value for a PostgREST logical (or/and) filter list. */
export function quotePostgrestValue(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function containsClause(fragment: unknown): string {
  return `specifics.cs.${quotePostgrestValue(JSON.stringify([fragment]))}`;
}

/**
 * The OR list for one column. Each value matches either a single-valued
 * specific ({name, value}) or any entry of a multi-valued one ({name, values}).
 * The blank option matches rows without that specific.
 */
export function buildColumnOrClauses(col: string, values: string[]): string[] {
  const clauses: string[] = [];
  for (const v of values) {
    if (v === BLANK_FILTER_VALUE) {
      clauses.push(`specifics.not.cs.${quotePostgrestValue(JSON.stringify([{ name: col }]))}`);
      continue;
    }
    clauses.push(containsClause({ name: col, value: v }));
    clauses.push(containsClause({ name: col, values: [v] }));
  }
  return clauses;
}

/**
 * One expression for supabase-js `.or()`: in-column OR, cross-column AND.
 * - one column:  `a,b`             -> or=(a,b)
 * - two or more: `and(or(a,b),or(c))` -> or=(and(or(a,b),or(c)))
 * Returns null when nothing is selected.
 */
export function buildValueFilterExpression(filters: ValueFilters): string | null {
  const norm = normalizeValueFilters(filters);
  const cols = Object.keys(norm);
  if (cols.length === 0) return null;
  if (cols.length === 1) return buildColumnOrClauses(cols[0], norm[cols[0]]).join(',');
  return `and(${cols.map((c) => `or(${buildColumnOrClauses(c, norm[c]).join(',')})`).join(',')})`;
}

export interface OrFilterable<Q> {
  or(filters: string): Q;
}

/** Applies the filters to a Supabase query builder (no-op when nothing is selected). */
export function applyValueFiltersToQuery<Q extends OrFilterable<Q>>(query: Q, filters: ValueFilters): Q {
  const expr = buildValueFilterExpression(filters);
  return expr ? query.or(expr) : query;
}
