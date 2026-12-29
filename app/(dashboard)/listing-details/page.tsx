'use client';

import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { buildTitleFromSpecifics, resolveInsert } from '@/app/lib/title-from-specifics';
import { buildEditorSaveSpecifics, getSpecificValue, type EditorSpec } from '@/app/lib/editor-specifics';
import { EditableGridCell as EditableCell, SPECIFIC_CELL_MAX_WIDTH_CLASS } from '@/app/lib/editable-grid-cell';
import { LISTING_EDITOR_PRIORITY_COLS } from '@/app/lib/listing-editor-columns';
import {
  clearFilterColumn,
  hasValueFilters,
  isValueFilterCol,
  matchesValueFilters,
  mergeOptionLists,
  normalizeValueFilters,
  serializeValueFilters,
  specValuesFor,
  toggleFilterValue,
  type ValueFilters,
} from '@/app/lib/listing-value-filters';
import { ValueFilterButton, ValueFilterChips, ValueFilterMenu } from './components/ValueFilterMenu';

type NameValuePair = EditorSpec;

interface ActiveListing {
  itemId: string;
  title: string;
  price: number;
  url: string;
  pictureUrl?: string;
  quantity: number;
  quantityAvailable: number;
  startTime: string;
  isSeoFriendly: boolean;
  sku?: string;
}

const PRIORITY_COLS = [...LISTING_EDITOR_PRIORITY_COLS];

// Columns that should be flagged when left blank on a listing
const HIGHLIGHT_EMPTY_COLS = new Set(['Sport', 'Player/Athlete', 'Team', 'Manufacturer', 'Set']);

// How many rows to render up front, growing as the user scrolls — keeps the
// initial paint fast even once every listing has been fetched into memory.
const ROW_BATCH = 50;
// eBay's GetSellerList call (used to list active listings) does NOT return
// item specifics, so they're fetched separately via GetItem, batched and
// cached server-side (see /api/ebay/listing-details) to avoid burning
// through eBay's daily call limit on every page load.
const SPEC_BATCH = 20;
const SPEC_CONCURRENCY = 4;
// Initial load only pulls this many of the most recently listed items (one
// fast request + ~5 specifics batches) instead of all 2000+; the user can
// opt into the full load with the "Load all" button.
const RECENT_COUNT = 100;

type LoadMode = 'recent' | 'all';

// Value filters (column header funnels): wait this long after the last click
// before asking the server for matches, so ticking several boxes = one query.
const VALUE_FILTER_DEBOUNCE_MS = 400;
// Matches are fetched from /api/ebay/listing-details/search this many at a
// time, up to SEARCH_MAX_PAGES pages (2,000 matches) per filter combination.
const SEARCH_PAGE_SIZE = 500;
const SEARCH_MAX_PAGES = 4;
const FILTER_OPTIONS_STORAGE_KEY = 'listing-details:filter-options:v1';

type SpecificsResult = {
  itemId: string; specifics: NameValuePair[]; descriptionOk: boolean; titleLocked: boolean; hidden: boolean;
  watchCount: number | null;
};
type ServerMatch = { key: string; ids: Set<string>; total: number; truncated: boolean; rows: SpecificsResult[] };

type SpecificMap = Record<string, NameValuePair[] | 'loading' | 'error'>;
// Watchers (WatchCount) — fetched alongside specifics but kept in its own
// map since, unlike specifics, it's never cached forever.
type ListingStats = { watchCount: number | null };
type StatsMap = Record<string, ListingStats | 'loading' | 'error'>;
type SortDir = 'asc' | 'desc';
// edits[itemId][colName] = new value
type EditMap = Record<string, Record<string, string>>;
// submitResult[itemId] = 'pending' | 'success' | 'error' | string (error msg)
type SubmitResultMap = Record<string, 'pending' | 'success' | string>;

// ── Advanced field filtering ──────────────────────────────────────────────
type FilterOperator =
  | 'equals' | 'not_equals'
  | 'contains' | 'not_contains'
  | 'starts_with' | 'ends_with'
  | 'is_empty' | 'is_not_empty';

interface FilterCondition {
  id: string;
  column: string; // '__title__' or a specifics column name
  operator: FilterOperator;
  value: string;
  joiner: 'AND' | 'OR'; // how this condition combines with the accumulated result so far (ignored for the first row)
}

const FILTER_OPERATORS: { value: FilterOperator; label: string }[] = [
  { value: 'equals', label: 'is' },
  { value: 'not_equals', label: 'is not' },
  { value: 'contains', label: 'contains' },
  { value: 'not_contains', label: 'does not contain' },
  { value: 'starts_with', label: 'starts with' },
  { value: 'ends_with', label: 'ends with' },
  { value: 'is_empty', label: 'is empty' },
  { value: 'is_not_empty', label: 'is not empty' },
];

function isValuelessOperator(op: FilterOperator): boolean {
  return op === 'is_empty' || op === 'is_not_empty';
}

// Builds the listing description from its title — mirrors buildDescription()
// in app/api/ebay/active-listings/route.ts. Kept in sync with whatever title
// is currently in effect (auto-generated or manually locked).
function buildDescriptionFromTitle(title: string): string {
  return `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.8;color:#222;max-width:700px">
  <p><b>Card Details:</b> &gt; ${title}.</p>
  <p><b>Condition:</b> &gt; Pack fresh, placed directly into a penny sleeve and toploader. Card is Near Mint or Better. Please see high-resolution photos for exact condition.</p>
  <p><b>Shipping:</b> &gt; Shipped securely via eBay Standard Envelope in a reinforced mailer to ensure it arrives safely.</p>
</div>`;
}

// Whitespace-insensitive comparison — mirrors normalizeDesc() server-side
function normalizeDescription(html: string): string {
  return html.replace(/[\s\r\n]+/g, ' ').trim();
}

// eBay gallery thumbnails are served at a fixed small size (e.g. ".../s-l140.jpg",
// sometimes under a "/thumbs/" path) — bumping the size suffix and dropping "/thumbs/"
// gets the same image at full resolution for the lightbox, with the thumbnail URL as
// a safe fallback if the pattern doesn't match.
function getLargeImageUrl(url: string): string {
  return url
    .replace('/thumbs/', '/')
    .replace(/s-l\d+(\.(jpg|jpeg|png|webp))/i, 's-l1600$1');
}

/** Strips HTML tags down to a compact plain-text preview for the Description Check panel */
function stripHtmlPreview(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Current value shown for a listing's column, accounting for unsaved edits */
function getFieldValue(listing: ActiveListing, col: string, specificMap: SpecificMap, edits: EditMap, statsMap?: StatsMap): string {
  if (col === '__title__') {
    return edits[listing.itemId]?.['__title__'] ?? listing.title;
  }
  if (col === '__watchers__') {
    const stats = statsMap?.[listing.itemId];
    if (!stats || stats === 'loading' || stats === 'error') return '';
    const n = stats.watchCount;
    return n === null || n === undefined ? '' : String(n);
  }
  const specs = specificMap[listing.itemId];
  const original = Array.isArray(specs) ? getSpecificValue(specs, col) : '';
  return edits[listing.itemId]?.[col] ?? original;
}

function matchesCondition(value: string, operator: FilterOperator, condValue: string): boolean {
  const v = value.trim().toLowerCase();
  const c = condValue.trim().toLowerCase();
  switch (operator) {
    case 'equals': return v === c;
    case 'not_equals': return v !== c;
    case 'contains': return v.includes(c);
    case 'not_contains': return !v.includes(c);
    case 'starts_with': return v.startsWith(c);
    case 'ends_with': return v.endsWith(c);
    case 'is_empty': return v === '';
    case 'is_not_empty': return v !== '';
  }
}

/** Evaluates a sequence of conditions left-to-right, combining with each row's own AND/OR joiner */
function evaluateConditions(
  listing: ActiveListing,
  conditions: FilterCondition[],
  specificMap: SpecificMap,
  edits: EditMap,
  statsMap: StatsMap
): boolean {
  let result: boolean | null = null;
  for (const cond of conditions) {
    const value = getFieldValue(listing, cond.column, specificMap, edits, statsMap);
    const match = matchesCondition(value, cond.operator, cond.value);
    result = result === null ? match : (cond.joiner === 'AND' ? result && match : result || match);
  }
  return result ?? true;
}

// MMA is an individual sport — there's no Team to report, so eBay's
// required "Team" specific gets auto-filled with N/A instead of being left
// blank (which would otherwise need a manual edit on every MMA listing).
function isMma(sportValue: string): boolean {
  return sportValue.trim().toUpperCase().includes('MMA');
}

function buildColumns(specificMap: SpecificMap): string[] {
  const seen = new Set<string>(PRIORITY_COLS.map((c) => c.toLowerCase().trim()));
  const extras: string[] = [];
  for (const val of Object.values(specificMap)) {
    if (Array.isArray(val)) {
      for (const s of val) {
        const k = s.name.toLowerCase().trim();
        if (!seen.has(k)) { seen.add(k); extras.push(s.name); }
      }
    }
  }
  return [...PRIORITY_COLS, ...extras];
}

/** Formats an ISO timestamp as e.g. "12:00 AM PT (in 6h 12m)" */
function formatResetTime(iso: string): string {
  const target = new Date(iso);
  const clock = target.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles', timeZoneName: 'short' });
  const diffMs = target.getTime() - Date.now();
  if (diffMs <= 0) return clock;
  const hours = Math.floor(diffMs / 3_600_000);
  const minutes = Math.round((diffMs % 3_600_000) / 60_000);
  return `${clock} (in ${hours}h ${minutes}m)`;
}

/** Replace all occurrences of `find` in `str` with `replace` */
function replaceOccurrences(str: string, find: string, replace: string, caseSensitive: boolean): string {
  if (!find) return str;
  const escaped = find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return str.replace(new RegExp(escaped, caseSensitive ? 'g' : 'gi'), replace);
}

function SortIndicator({ col, sortCol, sortDir }: { col: string; sortCol: string | null; sortDir: SortDir }) {
  const active = sortCol === col;
  return (
    <span className={`ml-1 inline-block ${active ? 'text-green-400' : 'text-gray-700'}`}>
      {active ? (sortDir === 'asc' ? '▲' : '▼') : '⇅'}
    </span>
  );
}

function SkeletonRow({ cols }: { cols: number }) {
  return (
    <tr className="border-b border-gray-800/50 animate-pulse">
      <td className="px-2 py-2 w-9 sticky left-0 z-10 bg-gray-950" />
      <td className="px-3 py-2 w-14 sticky left-9 z-10 bg-gray-950">
        <div className="h-10 w-10 bg-gray-800 rounded" />
      </td>
      <td className="px-3 py-2 min-w-[260px] max-w-[340px]">
        <div className="h-3 bg-gray-800 rounded w-5/6 mb-1.5" />
      </td>
      <td className="px-3 py-2"><div className="h-2.5 w-8 bg-gray-800 rounded" /></td>
      {Array.from({ length: cols }).map((_, i) => (
        <td key={i} className="px-3 py-2">
          <div className="h-3 bg-gray-800 rounded w-14" />
        </td>
      ))}
    </tr>
  );
}

export default function ListingDetailsPage() {
  const [allListings, setAllListings] = useState<ActiveListing[]>([]);
  const [visibleCount, setVisibleCount] = useState(ROW_BATCH);
  const [loading, setLoading] = useState(true);
  const [pagesLoading, setPagesLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [total, setTotal] = useState(0);
  const [loadMode, setLoadMode] = useState<LoadMode>('recent');
  const [search, setSearch] = useState('');
  const [sortCol, setSortCol] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<SortDir>('asc');

  const [specificMap, setSpecificMap] = useState<SpecificMap>({});
  const [statsMap, setStatsMap] = useState<StatsMap>({});
  // descriptionOkMap[itemId] = true when eBay description matches our template
  // (stamped server-side after each successful ReviseItem — read from Supabase cache)
  const [descriptionOkMap, setDescriptionOkMap] = useState<Record<string, boolean>>({});
  const [edits, setEdits] = useState<EditMap>({});
  const [editingCell, setEditingCell] = useState<{ itemId: string; col: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitResults, setSubmitResults] = useState<SubmitResultMap>({});

  // ── Search & Replace state ─────────────────────────────────────────────────
  const [srCol, setSrCol] = useState<string | null>(null);
  const [srFind, setSrFind] = useState('');
  const [srReplace, setSrReplace] = useState('');
  const [srCase, setSrCase] = useState(false);
  const srFindRef = useRef<HTMLInputElement>(null);

  // ── Title sync state ────────────────────────────────────────────────────────
  const [titleSyncOpen, setTitleSyncOpen] = useState(false);
  const [titleSyncSelected, setTitleSyncSelected] = useState<Set<string>>(new Set());
  // itemId -> true once the title has been manually locked against the
  // auto-template (persisted in Supabase — see /api/ebay/title-locks)
  const [titleLocked, setTitleLockedMap] = useState<Record<string, boolean>>({});

  // ── Hidden listings state ────────────────────────────────────────────────
  // itemId -> true once manually hidden from the page and all checks
  // (persisted in Supabase — see /api/ebay/hidden-listings)
  const [hiddenMap, setHiddenMap] = useState<Record<string, boolean>>({});
  const [hiddenPanelOpen, setHiddenPanelOpen] = useState(false);

  // ── Row selection + List Similar state ────────────────────────────────────
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [listSimilarOpen, setListSimilarOpen] = useState(false);
  const [listSimilarRunning, setListSimilarRunning] = useState(false);
  // itemId -> outcome of the last List Similar run for that item.
  // status 'error' + ended:true is the critical case: the original was ended
  // but its replacement failed, leaving the item unlisted with nothing live.
  // status 'success' + ended:false means the replacement went live but the
  // original failed to end (endError set) — a harmless duplicate, end it manually.
  const [listSimilarResults, setListSimilarResults] = useState<Record<string, {
    status: 'pending' | 'success' | 'error';
    ended?: boolean;
    newItemId?: string;
    newItemUrl?: string;
    error?: string;
    endError?: string;
  }>>({});

  // ── Description sync state ──────────────────────────────────────────────────
  const [descSyncOpen, setDescSyncOpen] = useState(false);
  const [descSyncSelected, setDescSyncSelected] = useState<Set<string>>(new Set());

  // ── Duplicate check state ───────────────────────────────────────────────────
  const [dupCheckOpen, setDupCheckOpen] = useState(false);

  // ── Old listings check state ────────────────────────────────────────────────
  const [oldListingsOpen, setOldListingsOpen] = useState(false);
  const [oldListingsDays, setOldListingsDays] = useState(20);

  // ── Image lightbox ──────────────────────────────────────────────────────
  const [lightboxListing, setLightboxListing] = useState<ActiveListing | null>(null);

  // ── Advanced filter state ───────────────────────────────────────────────────
  const [filterPanelOpen, setFilterPanelOpen] = useState(false);
  const [filterConditions, setFilterConditions] = useState<FilterCondition[]>([]);

  // ── eBay API usage panel ──────────────────────────────────────────────────
  const [usageOpen, setUsageOpen] = useState(false);
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageError, setUsageError] = useState<string | null>(null);
  const [usageData, setUsageData] = useState<{
    resetsAt: string;
    aggregate: { used: number; limit: number; percent: number; status: string } | null;
    rules: { callName: string; used: number; limit: number; percent: number; status: string }[];
  } | null>(null);

  const checkApiUsage = useCallback(async () => {
    setUsageLoading(true);
    setUsageError(null);
    try {
      const res = await fetch('/api/ebay/api-usage');
      const data = await res.json();
      if (res.status === 401 || data.error === 'EBAY_AUTH_REQUIRED') {
        setUsageError('eBay auth required — please reconnect your account.');
        return;
      }
      if (!res.ok || data.error) throw new Error(data.error || 'Failed to check usage');
      setUsageData(data);
    } catch (err: any) {
      setUsageError(err.message || 'Failed to check usage');
    } finally {
      setUsageLoading(false);
    }
  }, []);

  const sentinelRef = useRef<HTMLDivElement>(null);
  const fetchingRef = useRef<Set<string>>(new Set());
  // Queue that listing pages push their item IDs into as soon as they arrive,
  // drained continuously by the specifics workers below — lets specifics
  // fetching run *at the same time* as later listing pages, instead of
  // waiting for every page to finish first.
  const specQueueRef = useRef<string[]>([]);
  const pagesDoneRef = useRef(false);
  // Bumped on every loadEverything() call. All shared refs above (fetchingRef,
  // specQueueRef, pagesDoneRef) and the async work below are keyed off this —
  // without it, a second call (StrictMode's double-invoke on mount, or hitting
  // Refresh while a load is still in flight) races the first one on the same
  // refs/state, double-counting listings and leaving the "loading…" indicator
  // stuck since one call's finally block can clobber the other's flags.
  const loadGenRef = useRef(0);
  // Item IDs already in allListings, and those whose specifics have landed —
  // lets "Load all" keep the recent rows already on screen and only fetch
  // what's new, instead of starting over from an empty grid.
  const loadedIdsRef = useRef<Set<string>>(new Set());
  const specLoadedRef = useRef<Set<string>>(new Set());
  // Rows loaded by a filter-driven load (skipSpecifics): their specifics are
  // only fetched when they're actually rendered, or via "Load all details".
  const indexOnlyIdsRef = useRef<Set<string>>(new Set());
  // Bumped whenever a load starts from scratch, so the filter search re-applies its rows.
  const [dataVersion, setDataVersion] = useState(0);

  // ── Store a batch of specifics rows (from /api/ebay/listing-details or the
  // filter search) in the grid's maps ──────────────────────────────────────
  const ingestSpecificsResults = useCallback((results: SpecificsResult[]) => {
    setSpecificMap((prev) => {
      const next = { ...prev };
      for (const r of results) next[r.itemId] = r.specifics;
      return next;
    });
    setStatsMap((prev) => {
      const next = { ...prev };
      for (const r of results) next[r.itemId] = { watchCount: r.watchCount };
      return next;
    });
    setTitleLockedMap((prev) => {
      const next = { ...prev };
      for (const r of results) next[r.itemId] = r.titleLocked;
      return next;
    });
    setHiddenMap((prev) => {
      const next = { ...prev };
      for (const r of results) next[r.itemId] = r.hidden;
      return next;
    });
    setDescriptionOkMap((prev) => {
      const next = { ...prev };
      for (const r of results) next[r.itemId] = r.descriptionOk;
      return next;
    });
    // Auto-fill Team = N/A for MMA listings that don't already have one
    setEdits((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const r of results) {
        if (!isMma(getSpecificValue(r.specifics, 'Sport'))) continue;
        if (getSpecificValue(r.specifics, 'Team').trim()) continue;
        if (next[r.itemId]?.Team) continue;
        next[r.itemId] = { ...(next[r.itemId] || {}), Team: 'N/A' };
        changed = true;
      }
      return changed ? next : prev;
    });
  }, []);

  // ── Fetch a batch of item specifics (server caches these in Supabase) ────
  const fetchSpecifics = useCallback(async (itemIds: string[], gen: number) => {
    const toFetch = itemIds.filter((id) => !fetchingRef.current.has(id));
    if (toFetch.length === 0) return;
    toFetch.forEach((id) => fetchingRef.current.add(id));
    setSpecificMap((prev) => {
      const next = { ...prev };
      toFetch.forEach((id) => { next[id] = 'loading'; });
      return next;
    });
    setStatsMap((prev) => {
      const next = { ...prev };
      toFetch.forEach((id) => { next[id] = 'loading'; });
      return next;
    });
    try {
      const res = await fetch(`/api/ebay/listing-details?itemIds=${toFetch.join(',')}`);
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || 'Failed');
      if (gen !== loadGenRef.current) return; // superseded by a newer load — drop the result
      const results = data.results as SpecificsResult[];
      for (const r of results) {
        specLoadedRef.current.add(r.itemId);
        fetchingRef.current.delete(r.itemId);
      }
      ingestSpecificsResults(results);
    } catch {
      if (gen !== loadGenRef.current) return; // superseded — nothing to reconcile
      setSpecificMap((prev) => {
        const next = { ...prev };
        toFetch.forEach((id) => { next[id] = 'error'; fetchingRef.current.delete(id); });
        return next;
      });
      setStatsMap((prev) => {
        const next = { ...prev };
        toFetch.forEach((id) => { next[id] = 'error'; });
        return next;
      });
    }
  }, [ingestSpecificsResults]);

  // Persistent pool of workers that drain specQueueRef as items land in it —
  // started once per load, they keep pulling batches until every page has
  // been fetched *and* the queue is empty. Each worker bails immediately once
  // a newer load has started (gen mismatch), instead of continuing to drain
  // a queue/ref set that the new load has already reset out from under it.
  const runSpecificsWorkers = useCallback(async (gen: number) => {
    async function worker() {
      while (gen === loadGenRef.current) {
        const batch = specQueueRef.current.splice(0, SPEC_BATCH);
        if (batch.length > 0) {
          await fetchSpecifics(batch, gen);
        } else if (pagesDoneRef.current) {
          return;
        } else {
          await new Promise((r) => setTimeout(r, 100));
        }
      }
    }
    await Promise.all(Array.from({ length: SPEC_CONCURRENCY }, worker));
  }, [fetchSpecifics]);

  // ── Load listing pages and their specifics concurrently ──────────────────
  // mode 'recent' → only the RECENT_COUNT newest listings (single request).
  // mode 'all'    → every active listing, 200 per page.
  // keepExisting  → used by "Load all" after a recent load: keeps the rows,
  //                 specifics, and edits already on screen and appends the rest.
  // skipSpecifics → used when column value filters are active: pages in every
  //                 active listing row from eBay (no Supabase reads) but does
  //                 NOT fetch specifics/watchers for each one — the filter
  //                 search already returned specifics for the matching rows.
  const loadEverything = useCallback(async (mode: LoadMode, keepExisting = false, skipSpecifics = false) => {
    const gen = ++loadGenRef.current;

    setLoadMode(mode);
    if (!keepExisting) setLoading(true);
    setPagesLoading(true);
    setError(null);
    fetchingRef.current.clear();
    specQueueRef.current = [];
    pagesDoneRef.current = false;

    if (keepExisting) {
      // Specifics batches from the previous load that were still in flight
      // got dropped by the gen bump above — re-queue anything not yet loaded
      // (for a skipSpecifics load, only rows that weren't index-only already).
      specQueueRef.current.push(
        ...Array.from(loadedIdsRef.current).filter(
          (id) => !specLoadedRef.current.has(id) && (!skipSpecifics || !indexOnlyIdsRef.current.has(id))
        )
      );
      if (!skipSpecifics) indexOnlyIdsRef.current = new Set();
    } else {
      setDataVersion((v) => v + 1);
      indexOnlyIdsRef.current = new Set();
      setAllListings([]);
      setSpecificMap({});
      setStatsMap({});
      setTitleLockedMap({});
      setHiddenMap({});
      setDescriptionOkMap({});
      setVisibleCount(ROW_BATCH);
      loadedIdsRef.current = new Set();
      specLoadedRef.current = new Set();
    }

    const specificsDone = runSpecificsWorkers(gen);

    // Anchors eBay's EndTimeFrom/EndTimeTo window to the moment this load started —
    // shared across every page request so the underlying result set can't drift
    // mid-load (see /api/ebay/active-listings), which was silently dropping items.
    const asOf = new Date().toISOString();

    try {
      let page = 1;
      let totalPages = 1;
      while (page <= totalPages) {
        if (gen !== loadGenRef.current) return; // superseded by a newer load — stop paging
        const url = mode === 'recent'
          ? `/api/ebay/active-listings?recent=${RECENT_COUNT}&asOf=${encodeURIComponent(asOf)}`
          : `/api/ebay/active-listings?page=${page}&asOf=${encodeURIComponent(asOf)}`;
        const res = await fetch(url);
        const data = await res.json();
        if (gen !== loadGenRef.current) return; // superseded while the request was in flight
        if (res.status === 401 || data.error === 'EBAY_AUTH_REQUIRED') {
          setError('eBay auth required — please reconnect your account.');
          return;
        }
        if (!res.ok) throw new Error(data.error || 'Failed to fetch listings');
        // De-dupe: skips rows already shown (from the recent load) and any
        // item that shows up on two pages.
        const fresh = (data.listings as ActiveListing[]).filter((l) => !loadedIdsRef.current.has(l.itemId));
        fresh.forEach((l) => loadedIdsRef.current.add(l.itemId));
        setAllListings((prev) => [...prev, ...fresh]);
        // Queue this page's items for specifics immediately — the worker
        // pool above is already running and will pick them up right away,
        // in parallel with fetching the next page.
        if (skipSpecifics) fresh.forEach((l) => indexOnlyIdsRef.current.add(l.itemId));
        else specQueueRef.current.push(...fresh.map((l) => l.itemId));
        totalPages = data.totalPages || 1;
        setTotal(data.total || 0);
        setLoading(false); // reveal rows as soon as the first page is in
        page += 1;
      }
    } catch (err: any) {
      if (gen === loadGenRef.current) setError(err.message);
    } finally {
      if (gen === loadGenRef.current) {
        setLoading(false);
        setPagesLoading(false);
      }
      pagesDoneRef.current = true;
      await specificsDone;
    }
  }, [runSpecificsWorkers]);

  useEffect(() => { loadEverything('recent'); }, [loadEverything]);

  // ── Column value filters (multi-select per column) ───────────────────────
  // Values within a column are OR'd, columns are AND'd. Matching runs in
  // Supabase (/api/ebay/listing-details/search) across every cached listing,
  // so filtering doesn't need every listing's specifics loaded first.
  const [valueFilters, setValueFilters] = useState<ValueFilters>({});
  const [debouncedFilterKey, setDebouncedFilterKey] = useState(serializeValueFilters({}));
  const [filterMenu, setFilterMenu] = useState<{ col: string; anchor: DOMRect } | null>(null);
  const [filterOptions, setFilterOptions] = useState<Record<string, string[]> | null>(null);
  const [filterOptionsLoading, setFilterOptionsLoading] = useState(false);
  const [filterOptionsError, setFilterOptionsError] = useState<string | null>(null);
  const [serverMatch, setServerMatch] = useState<ServerMatch | null>(null);
  const [serverMatchLoading, setServerMatchLoading] = useState(false);
  const [serverMatchError, setServerMatchError] = useState<string | null>(null);
  const searchCacheRef = useRef<Map<string, ServerMatch>>(new Map());
  const loadModeRef = useRef<LoadMode>(loadMode);
  useEffect(() => { loadModeRef.current = loadMode; }, [loadMode]);

  const activeValueFilters = useMemo(() => normalizeValueFilters(valueFilters), [valueFilters]);
  const valueFiltersActive = hasValueFilters(activeValueFilters);

  useEffect(() => {
    const key = serializeValueFilters(valueFilters);
    const t = setTimeout(() => setDebouncedFilterKey(key), VALUE_FILTER_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [valueFilters]);

  // Option lists: one read-only request the first time any filter opens,
  // kept for the browser session (sessionStorage) — never re-fetched per open.
  const ensureFilterOptions = useCallback(async () => {
    if (filterOptions || filterOptionsLoading) return;
    try {
      const stored = sessionStorage.getItem(FILTER_OPTIONS_STORAGE_KEY);
      if (stored) { setFilterOptions(JSON.parse(stored)); return; }
    } catch { /* storage unavailable — fall through to the request */ }
    setFilterOptionsLoading(true);
    setFilterOptionsError(null);
    try {
      const res = await fetch('/api/ebay/listing-details/filter-options');
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || 'Failed to load filter values');
      setFilterOptions(data.options);
      try { sessionStorage.setItem(FILTER_OPTIONS_STORAGE_KEY, JSON.stringify(data.options)); } catch { /* ignore */ }
    } catch (err: any) {
      setFilterOptionsError(err.message || 'Failed');
    } finally {
      setFilterOptionsLoading(false);
    }
  }, [filterOptions, filterOptionsLoading]);

  const openFilterMenu = useCallback((col: string, anchor: DOMRect) => {
    setFilterMenu((cur) => (cur?.col === col ? null : { col, anchor }));
    ensureFilterOptions();
  }, [ensureFilterOptions]);
  const closeFilterMenu = useCallback(() => setFilterMenu(null), []);

  // Matching rows for the (debounced) filters: paged server-side, cached per
  // filter combination for the session so toggling back costs nothing.
  useEffect(() => {
    const filters = normalizeValueFilters(JSON.parse(debouncedFilterKey) as ValueFilters);
    if (!hasValueFilters(filters)) {
      setServerMatch(null);
      setServerMatchError(null);
      setServerMatchLoading(false);
      return;
    }
    let cancelled = false;
    const apply = (m: ServerMatch) => {
      ingestSpecificsResults(m.rows);
      setServerMatch(m);
      // Matching rows need their listing row (title, price, photo) from eBay.
      // Page in every active listing once — eBay calls only, no specifics
      // fetch per listing — unless a full load already has them.
      if (loadModeRef.current === 'recent') loadEverything('all', true, true);
    };
    const cached = searchCacheRef.current.get(debouncedFilterKey);
    if (cached) { setServerMatchError(null); apply(cached); return; }

    (async () => {
      setServerMatchLoading(true);
      setServerMatchError(null);
      try {
        const rows: SpecificsResult[] = [];
        let total = 0;
        let page = 1;
        let hasMore = true;
        while (hasMore && page <= SEARCH_MAX_PAGES) {
          const params = new URLSearchParams({ filters: debouncedFilterKey, page: String(page), pageSize: String(SEARCH_PAGE_SIZE) });
          const res = await fetch(`/api/ebay/listing-details/search?${params}`);
          const data = await res.json();
          if (!res.ok || data.error) throw new Error(data.error || 'Search failed');
          if (cancelled) return;
          rows.push(...(data.results as SpecificsResult[]));
          total = data.total;
          hasMore = data.hasMore;
          page += 1;
        }
        const match: ServerMatch = {
          key: debouncedFilterKey,
          ids: new Set(rows.map((r) => r.itemId)),
          total,
          truncated: hasMore,
          rows,
        };
        searchCacheRef.current.set(debouncedFilterKey, match);
        if (!cancelled) apply(match);
      } catch (err: any) {
        // Fall back to filtering whatever is already loaded on the client.
        if (!cancelled) { setServerMatch(null); setServerMatchError(err.message || 'Search failed'); }
      } finally {
        if (!cancelled) setServerMatchLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [debouncedFilterKey, dataVersion, ingestSpecificsResults, loadEverything]);

  const toggleValueFilter = useCallback((col: string, value: string) => {
    setValueFilters((prev) => toggleFilterValue(prev, col, value));
    setVisibleCount(ROW_BATCH);
  }, []);
  const clearValueFilterColumn = useCallback((col: string) => {
    setValueFilters((prev) => clearFilterColumn(prev, col));
  }, []);
  const clearAllValueFilters = useCallback(() => { setValueFilters({}); setFilterMenu(null); }, []);

  // ── Bottom sentinel — reveals more already-loaded rows as you scroll ─────
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      setVisibleCount((v) => v + ROW_BATCH);
    }, { rootMargin: '400px' });
    if (sentinelRef.current) observer.observe(sentinelRef.current);
    return () => observer.disconnect();
  }, []);

  // Listings excluded from the page and every check (Title/Description/Duplicate)
  // via the hide toggle. hiddenListings backs the "Hidden" review panel.
  const visibleListings = useMemo(() => allListings.filter((l) => !hiddenMap[l.itemId]), [allListings, hiddenMap]);
  const hiddenListings = useMemo(() => allListings.filter((l) => hiddenMap[l.itemId]), [allListings, hiddenMap]);

  // ── Sort ──────────────────────────────────────────────────────────────────
  const handleSort = useCallback((col: string) => {
    if (sortCol === col) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortCol(col);
      setSortDir('asc');
    }
  }, [sortCol]);

  // ── Clear all values in a column ──────────────────────────────────────────
  const handleClearColumn = useCallback((col: string) => {
    const newEdits: EditMap = { ...edits };
    let affected = 0;

    for (const listing of visibleListings) {
      const specs = specificMap[listing.itemId];
      if (!Array.isArray(specs)) continue;
      const original = getSpecificValue(specs, col);
      const current = newEdits[listing.itemId]?.[col] ?? original;
      if (current === '') continue;
      affected++;
      newEdits[listing.itemId] = { ...(newEdits[listing.itemId] || {}), [col]: '' };
    }

    if (affected > 0) {
      setEdits(newEdits);
      setSubmitResults({});
    }
  }, [visibleListings, specificMap, edits]);

  // ── Open S&R for a column ─────────────────────────────────────────────────
  const openSr = useCallback((col: string) => {
    setSrCol(col);
    setSrFind('');
    setSrReplace('');
    setTimeout(() => srFindRef.current?.focus(), 50);
  }, []);

  // ── S&R match count (across all loaded data) ──────────────────────────────
  const srMatchCount = useMemo(() => {
    if (!srCol || !srFind) return 0;
    let count = 0;
    for (const listing of visibleListings) {
      let current = '';
      if (srCol === '__title__') {
        current = edits[listing.itemId]?.['__title__'] ?? listing.title;
      } else {
        const specs = specificMap[listing.itemId];
        if (!Array.isArray(specs)) continue;
        current = edits[listing.itemId]?.[srCol] ?? getSpecificValue(specs, srCol);
      }
      const regex = new RegExp(
        srFind.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
        srCase ? '' : 'i'
      );
      if (regex.test(current)) count++;
    }
    return count;
  }, [srCol, srFind, srCase, visibleListings, specificMap, edits]);

  // ── Replace All ───────────────────────────────────────────────────────────
  const handleReplaceAll = useCallback(() => {
    if (!srCol || !srFind) return;
    const newEdits: EditMap = { ...edits };
    let affected = 0;

    for (const listing of visibleListings) {
      let current = '';
      let original = '';

      if (srCol === '__title__') {
        original = listing.title;
        current = newEdits[listing.itemId]?.['__title__'] ?? original;
      } else {
        const specs = specificMap[listing.itemId];
        if (!Array.isArray(specs)) continue;
        original = getSpecificValue(specs, srCol);
        current = newEdits[listing.itemId]?.[srCol] ?? original;
      }

      const replaced = replaceOccurrences(current, srFind, srReplace, srCase);
      if (replaced === current) continue;
      affected++;

      if (replaced.trim() === original.trim()) {
        // Reverted to original — clean up the edit key
        if (newEdits[listing.itemId]) {
          const { [srCol]: _, ...rest } = newEdits[listing.itemId];
          if (Object.keys(rest).length === 0) delete newEdits[listing.itemId];
          else newEdits[listing.itemId] = rest;
        }
      } else {
        newEdits[listing.itemId] = { ...(newEdits[listing.itemId] || {}), [srCol]: replaced.trim() };
      }
    }

    if (affected > 0) {
      setEdits(newEdits);
      setSubmitResults({});
    }
  }, [srCol, srFind, srReplace, srCase, visibleListings, specificMap, edits]);

  // ── Title sync: listings whose title doesn't match the generated template ──
  const titleMismatches = useMemo(() => {
    const results: { itemId: string; currentTitle: string; suggestedTitle: string }[] = [];
    for (const listing of visibleListings) {
      if (titleLocked[listing.itemId]) continue;
      const specs = specificMap[listing.itemId];
      if (!Array.isArray(specs)) continue;
      const itemEdits = edits[listing.itemId] || {};
      const effective = (col: string) => itemEdits[col] ?? getSpecificValue(specs, col);
      const currentTitle = (itemEdits['__title__'] ?? listing.title).trim();
      const suggestedTitle = buildTitleFromSpecifics({
        set: effective('Set'),
        player: effective('Player/Athlete'),
        cardNumber: effective('Card Number'),
        parallel: effective('Parallel/Variety'),
        insert: effective('Insert'),
        insertSet: effective('Insert Set'),
        team: effective('Team'),
        printRun: effective('Print Run'),
      });
      if (suggestedTitle && suggestedTitle !== currentTitle) {
        results.push({ itemId: listing.itemId, currentTitle, suggestedTitle });
      }
    }
    return results;
  }, [visibleListings, specificMap, edits, titleLocked]);

  const titleSyncMismatchIds = useMemo(() => new Set(titleMismatches.map((m) => m.itemId)), [titleMismatches]);
  const lockedCount = useMemo(() => Object.values(titleLocked).filter(Boolean).length, [titleLocked]);

  const toggleTitleSyncSelected = useCallback((itemId: string) => {
    setTitleSyncSelected((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  }, []);

  const toggleTitleSyncSelectAll = useCallback(() => {
    setTitleSyncSelected((prev) =>
      prev.size === titleMismatches.length ? new Set() : new Set(titleMismatches.map((m) => m.itemId))
    );
  }, [titleMismatches]);

  const applyTitleSync = useCallback(() => {
    const toApply = titleMismatches.filter((m) => titleSyncSelected.has(m.itemId));
    if (toApply.length === 0) return;
    setEdits((prev) => {
      const next = { ...prev };
      for (const m of toApply) {
        next[m.itemId] = { ...(next[m.itemId] || {}), __title__: m.suggestedTitle };
      }
      return next;
    });
    setSubmitResults((prev) => {
      const next = { ...prev };
      for (const m of toApply) delete next[m.itemId];
      return next;
    });
    setTitleSyncSelected(new Set());
  }, [titleMismatches, titleSyncSelected]);

  // Lock (or unlock) a listing's title against the auto-template — persisted
  // in Supabase so it stays skipped across reloads. Optimistic with rollback.
  const toggleTitleLock = useCallback(async (itemId: string, locked: boolean) => {
    setTitleLockedMap((prev) => ({ ...prev, [itemId]: locked }));
    setTitleSyncSelected((prev) => {
      if (!prev.has(itemId)) return prev;
      const next = new Set(prev);
      next.delete(itemId);
      return next;
    });
    try {
      const res = await fetch('/api/ebay/title-locks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ itemId, locked }),
      });
      if (!res.ok) throw new Error('Failed to update title lock');
    } catch {
      setTitleLockedMap((prev) => ({ ...prev, [itemId]: !locked }));
    }
  }, []);

  // Hide (or unhide) a listing — persisted in Supabase so it stays excluded
  // from the page and all checks (Title/Description/Duplicate) across reloads.
  // Optimistic with rollback.
  const toggleHidden = useCallback(async (itemId: string, hidden: boolean) => {
    setHiddenMap((prev) => ({ ...prev, [itemId]: hidden }));
    try {
      const res = await fetch('/api/ebay/hidden-listings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ itemId, hidden }),
      });
      if (!res.ok) throw new Error('Failed to update hidden listing');
    } catch {
      setHiddenMap((prev) => ({ ...prev, [itemId]: !hidden }));
    }
  }, []);

  // ── Row selection ─────────────────────────────────────────────────────────
  const toggleSelected = useCallback((itemId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => setSelectedIds(new Set()), []);

  // Snapshot titles at the moment the modal opens so item names still show
  // even after a successful run removes ended originals from allListings.
  const [listSimilarItems, setListSimilarItems] = useState<{ itemId: string; title: string }[]>([]);

  const openListSimilar = useCallback(() => {
    setListSimilarItems(
      allListings.filter((l) => selectedIds.has(l.itemId)).map((l) => ({ itemId: l.itemId, title: l.title }))
    );
    setListSimilarResults({});
    setListSimilarOpen(true);
  }, [allListings, selectedIds]);

  const closeListSimilar = useCallback(() => {
    if (listSimilarRunning) return;
    setListSimilarOpen(false);
  }, [listSimilarRunning]);

  // ── List Similar: for each selected item, the server tries the safe order
  // first (create replacement, then end original — zero risk if create
  // fails). Only if that create fails does it fall back to ending the
  // original first and retrying, which can rescue eBay's "identical item"
  // duplicate-policy block but is riskier: a failure there (ended:true,
  // success:false) means the item is now unlisted with nothing to replace
  // it, unlike ended:false (nothing happened — safe to retry).
  const runListSimilar = useCallback(async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0 || listSimilarRunning) return;
    setListSimilarRunning(true);
    setListSimilarResults((prev) => {
      const next = { ...prev };
      ids.forEach((id) => { next[id] = { status: 'pending' }; });
      return next;
    });

    try {
      const res = await fetch('/api/ebay/list-similar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ itemIds: ids }),
      });
      const data = await res.json();

      if (res.status === 401 || data.error === 'EBAY_AUTH_REQUIRED') {
        setListSimilarResults((prev) => {
          const next = { ...prev };
          ids.forEach((id) => { next[id] = { status: 'error', error: 'eBay auth required — please reconnect your account.' }; });
          return next;
        });
        return;
      }
      if (!res.ok || data.error) throw new Error(data.error || 'Request failed');

      const results = data.results as {
        itemId: string; success: boolean; ended: boolean;
        newItemId?: string; newItemUrl?: string; error?: string; endError?: string;
      }[];

      setListSimilarResults((prev) => {
        const next = { ...prev };
        for (const r of results) {
          next[r.itemId] = {
            status: r.success ? 'success' : 'error',
            ended: r.ended,
            newItemId: r.newItemId,
            newItemUrl: r.newItemUrl,
            error: r.error,
            endError: r.endError,
          };
        }
        return next;
      });

      // Drop originals from the grid whenever they were actually ended on
      // eBay — including the critical case where the replacement then failed
      // to create, since the original genuinely isn't active anymore either
      // way. That failure is surfaced prominently in the modal itself.
      const endedIds = new Set(results.filter((r) => r.ended).map((r) => r.itemId));
      if (endedIds.size > 0) {
        setAllListings((prev) => prev.filter((l) => !endedIds.has(l.itemId)));
        setSelectedIds((prev) => {
          const next = new Set(prev);
          endedIds.forEach((id) => next.delete(id));
          return next;
        });
      }
    } catch (err: any) {
      setListSimilarResults((prev) => {
        const next = { ...prev };
        ids.forEach((id) => {
          if (next[id]?.status === 'pending') next[id] = { status: 'error', error: err.message || 'Failed' };
        });
        return next;
      });
    } finally {
      setListSimilarRunning(false);
    }
  }, [selectedIds, listSimilarRunning]);

  // ── Description sync: listings whose description doesn't match the template
  // built from whatever title is currently in effect (auto-generated, edited,
  // or locked) — independent of Title Check, so a locked custom title still
  // gets a properly formatted description.
  // Description mismatches: listings whose Supabase cache flag says description_ok = false
  // and that have no pending __description__ edit already queued.
  // The flag is stamped true server-side after each successful ReviseItem call, so this
  // reflects real state without re-fetching live HTML from eBay on every page load.
  const descriptionMismatches = useMemo(() => {
    const results: { itemId: string; currentDescription: string; suggestedDescription: string }[] = [];
    for (const listing of visibleListings) {
      const itemEdits = edits[listing.itemId] || {};
      // Already has a pending description edit — skip, it's about to be fixed
      if ('__description__' in itemEdits) continue;
      // Only flag if we have a cache entry that explicitly says description_ok = false
      // (undefined = not yet loaded from cache — treat as OK to avoid noise on first load)
      if (descriptionOkMap[listing.itemId] !== false) continue;
      const currentTitle = (itemEdits['__title__'] ?? listing.title).trim();
      if (!currentTitle) continue;
      const suggestedDescription = buildDescriptionFromTitle(currentTitle);
      results.push({ itemId: listing.itemId, currentDescription: '', suggestedDescription });
    }
    return results;
  }, [visibleListings, edits, descriptionOkMap]);

  const descSyncMismatchIds = useMemo(() => new Set(descriptionMismatches.map((m) => m.itemId)), [descriptionMismatches]);

  // ── Duplicate check: group listings by Set+Player+CardNumber+Parallel+Insert Set (or Insert) ──
  // Only considers listings whose specifics have fully loaded.
  const duplicateGroups = useMemo(() => {
    // Build a fingerprint for each listing
    const grouped = new Map<string, { itemId: string; title: string; url: string }[]>();
    for (const listing of visibleListings) {
      const specs = specificMap[listing.itemId];
      if (!Array.isArray(specs)) continue;
      const itemEdits = edits[listing.itemId] || {};
      const effective = (col: string) => itemEdits[col] ?? getSpecificValue(specs, col);
      const key = [
        effective('Set').trim().toLowerCase(),
        effective('Player/Athlete').trim().toLowerCase(),
        effective('Card Number').trim().replace(/^#/, '').toLowerCase(),
        effective('Parallel/Variety').trim().toLowerCase(),
        resolveInsert(effective('Insert Set'), effective('Insert')).toLowerCase(),
      ].join('|');
      // Skip listings with an empty key (all five specifics are blank)
      if (key === '||||') continue;
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key)!.push({ itemId: listing.itemId, title: listing.title, url: listing.url });
    }
    // Return only groups with more than one listing
    return Array.from(grouped.values()).filter((g) => g.length > 1);
  }, [visibleListings, specificMap, edits]);

  const duplicateItemIds = useMemo(
    () => new Set(duplicateGroups.flatMap((g) => g.map((l) => l.itemId))),
    [duplicateGroups]
  );

  // ── Old listings: live longer than oldListingsDays, oldest first ──────────
  const oldListings = useMemo(() => {
    const cutoff = Date.now() - oldListingsDays * 24 * 60 * 60 * 1000;
    return visibleListings
      .filter((l) => new Date(l.startTime).getTime() < cutoff)
      .map((l) => ({
        itemId: l.itemId,
        title: l.title,
        url: l.url,
        daysLive: Math.floor((Date.now() - new Date(l.startTime).getTime()) / 86_400_000),
      }))
      .sort((a, b) => b.daysLive - a.daysLive);
  }, [visibleListings, oldListingsDays]);

  const oldListingItemIds = useMemo(() => new Set(oldListings.map((l) => l.itemId)), [oldListings]);

  const toggleDescSyncSelected = useCallback((itemId: string) => {
    setDescSyncSelected((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  }, []);

  const toggleDescSyncSelectAll = useCallback(() => {
    setDescSyncSelected((prev) =>
      prev.size === descriptionMismatches.length ? new Set() : new Set(descriptionMismatches.map((m) => m.itemId))
    );
  }, [descriptionMismatches]);

  const applyDescSync = useCallback(() => {
    const toApply = descriptionMismatches.filter((m) => descSyncSelected.has(m.itemId));
    if (toApply.length === 0) return;
    setEdits((prev) => {
      const next = { ...prev };
      for (const m of toApply) {
        next[m.itemId] = { ...(next[m.itemId] || {}), __description__: m.suggestedDescription };
      }
      return next;
    });
    setSubmitResults((prev) => {
      const next = { ...prev };
      for (const m of toApply) delete next[m.itemId];
      return next;
    });
    setDescSyncSelected(new Set());
  }, [descriptionMismatches, descSyncSelected]);

  const setCachedSearchDescOk = useCallback((ids: string[], locked: boolean) => {
    const idSet = new Set(ids);
    searchCacheRef.current.forEach((entry) => {
      for (const row of entry.rows) {
        if (idSet.has(row.itemId)) row.descriptionOk = locked;
      }
    });
  }, []);

  // Exclude (locked=true -> description_ok=true) or re-include (locked=false ->
  // description_ok=false) one or more listings from Description Check template
  // overwrites. Persisted in Supabase via /api/ebay/description-locks with
  // optimistic UI update and rollback on failure.
  const updateDescriptionLocks = useCallback(async (ids: string[], locked: boolean) => {
    if (ids.length === 0) return;
    const prevValues = new Map<string, boolean | undefined>();
    setDescriptionOkMap((prev) => {
      const next = { ...prev };
      for (const id of ids) {
        prevValues.set(id, prev[id]);
        next[id] = locked;
      }
      return next;
    });
    setCachedSearchDescOk(ids, locked);
    setDescSyncSelected((prev) => {
      if (prev.size === 0) return prev;
      const next = new Set(prev);
      for (const id of ids) next.delete(id);
      return next.size === prev.size ? prev : next;
    });
    if (locked) {
      // Clear any queued __description__ overwrite on newly locked listings so
      // an earlier "Rewrite selected" cannot overwrite them on Submit Changes.
      setEdits((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const id of ids) {
          if (next[id] && '__description__' in next[id]) {
            const { __description__: _, ...rest } = next[id];
            if (Object.keys(rest).length === 0) delete next[id];
            else next[id] = rest;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }
    try {
      const res = await fetch('/api/ebay/description-locks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(ids.length === 1 ? { itemId: ids[0], locked } : { itemIds: ids, locked }),
      });
      if (!res.ok) throw new Error('Failed to update description lock');
    } catch {
      setDescriptionOkMap((prev) => {
        const next = { ...prev };
        for (const id of ids) {
          const prior = prevValues.get(id);
          if (prior === undefined) delete next[id];
          else next[id] = prior;
        }
        return next;
      });
      for (const id of ids) {
        const prior = prevValues.get(id);
        if (typeof prior === 'boolean') setCachedSearchDescOk([id], prior);
      }
    }
  }, [setCachedSearchDescOk]);

  const toggleDescriptionLock = useCallback((itemId: string, locked: boolean) => {
    void updateDescriptionLocks([itemId], locked);
  }, [updateDescriptionLocks]);

  const skipSelectedDescriptions = useCallback(() => {
    const ids = descriptionMismatches
      .filter((m) => descSyncSelected.has(m.itemId))
      .map((m) => m.itemId);
    if (ids.length === 0) return;
    void updateDescriptionLocks(ids, true);
  }, [descriptionMismatches, descSyncSelected, updateDescriptionLocks]);

  // ── Advanced filter handlers ────────────────────────────────────────────────
  const addFilterCondition = useCallback(() => {
    setFilterConditions((prev) => [
      ...prev,
      { id: crypto.randomUUID(), column: '__title__', operator: 'equals', value: '', joiner: 'AND' },
    ]);
    setFilterPanelOpen(true);
  }, []);

  const updateFilterCondition = useCallback((id: string, patch: Partial<FilterCondition>) => {
    setFilterConditions((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  }, []);

  const removeFilterCondition = useCallback((id: string) => {
    setFilterConditions((prev) => prev.filter((c) => c.id !== id));
  }, []);

  const clearFilters = useCallback(() => {
    setFilterConditions([]);
  }, []);

  // ── Cell edit handlers ────────────────────────────────────────────────────
  const startEdit = useCallback((itemId: string, col: string) => {
    setEditingCell({ itemId, col });
  }, []);

  const commitEdit = useCallback((itemId: string, col: string, newVal: string) => {
    setEditingCell(null);
    // Determine the original value — title comes from allListings, specifics from specificMap
    let originalVal = '';
    if (col === '__title__') {
      originalVal = allListings.find((l) => l.itemId === itemId)?.title ?? '';
    } else {
      const specs = specificMap[itemId];
      originalVal = Array.isArray(specs) ? getSpecificValue(specs, col) : '';
    }
    if (newVal.trim() === originalVal.trim()) {
      // No change — remove any stale edit for this col
      setEdits((prev) => {
        const next = { ...prev };
        if (next[itemId]) {
          const { [col]: _, ...rest } = next[itemId];
          if (Object.keys(rest).length === 0) delete next[itemId];
          else next[itemId] = rest;
        }
        return next;
      });
      return;
    }

    // Columns whose changes should auto-rebuild the title
    const TITLE_DRIVING_COLS = new Set(['Set', 'Player/Athlete', 'Card Number', 'Parallel/Variety', 'Insert Set', 'Team', 'Print Run']);

    setEdits((prev) => {
      const next = {
        ...prev,
        [itemId]: { ...(prev[itemId] || {}), [col]: newVal.trim() },
      };

      // Auto-rebuild title from updated effective values when a key attribute changes
      // Skip if: editing the title directly, or title is locked
      if (TITLE_DRIVING_COLS.has(col) && !titleLocked[itemId]) {
        const specs = specificMap[itemId];
        const itemEditsNow = next[itemId] || {};
        const effective = (c: string) => itemEditsNow[c] ?? (Array.isArray(specs) ? getSpecificValue(specs, c) : '');
        const newGeneratedTitle = buildTitleFromSpecifics({
          set: effective('Set'),
          player: effective('Player/Athlete'),
          cardNumber: effective('Card Number'),
          parallel: effective('Parallel/Variety'),
          insert: effective('Insert'),
          insertSet: effective('Insert Set'),
          team: effective('Team'),
          printRun: effective('Print Run'),
        });
        const currentTitle = allListings.find((l) => l.itemId === itemId)?.title ?? '';
        if (newGeneratedTitle && newGeneratedTitle !== currentTitle) {
          next[itemId] = { ...next[itemId], __title__: newGeneratedTitle };
        } else if (newGeneratedTitle === currentTitle) {
          // Generated title matches eBay — no need to store a __title__ edit
          const { __title__: _, ...rest } = next[itemId];
          next[itemId] = rest;
        }
      }

      return next;
    });

    // MMA has no Team — auto-fill it with N/A when Sport is set to MMA
    if (col === 'Sport' && isMma(newVal)) {
      const specs = specificMap[itemId];
      const existingTeam = Array.isArray(specs) ? getSpecificValue(specs, 'Team') : '';
      setEdits((prev) => {
        const currentTeam = prev[itemId]?.Team ?? existingTeam;
        if (currentTeam.trim()) return prev;
        return { ...prev, [itemId]: { ...(prev[itemId] || {}), Team: 'N/A' } };
      });
    }

    // Clear any stale submit result for this item
    setSubmitResults((prev) => {
      const next = { ...prev };
      delete next[itemId];
      return next;
    });
  }, [specificMap, allListings, titleLocked]);

  const cancelEdit = useCallback(() => {
    setEditingCell(null);
  }, []);

  // ── Submit changes (all changed items, or a specific subset) ─────────────
  const changedItemIds = Object.keys(edits);
  const changedCount = changedItemIds.length;

  const submitChanges = useCallback(async (onlyItemIds?: string[]) => {
    const idsToSubmit = onlyItemIds ?? changedItemIds;
    if (idsToSubmit.length === 0 || submitting) return;
    setSubmitting(true);

    // Mark items as pending
    setSubmitResults((prev) => {
      const next = { ...prev };
      idsToSubmit.forEach((id) => { next[id] = 'pending'; });
      return next;
    });

    const items = idsToSubmit.map((itemId) => {
      const baseSpecs = Array.isArray(specificMap[itemId]) ? (specificMap[itemId] as NameValuePair[]) : [];
      const itemEdits = edits[itemId];

      // Pull out title/description edits if present
      const newTitle = itemEdits['__title__'] ?? undefined;
      const newDescription = itemEdits['__description__'] ?? undefined;

      // Merge specifics edits (exclude the __title__/__description__ keys)
      const specifics: NameValuePair[] = buildEditorSaveSpecifics(baseSpecs, itemEdits);

      return { itemId, specifics, title: newTitle, description: newDescription };
    });

    try {
      const res = await fetch('/api/ebay/revise-specifics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items }),
      });
      const data = await res.json();

      if (!res.ok || data.error) throw new Error(data.error || 'Request failed');

      const successIds = new Set<string>();
      const newResults: SubmitResultMap = {};

      for (const r of data.results as { itemId: string; success: boolean; error?: string }[]) {
        newResults[r.itemId] = r.success ? 'success' : (r.error || 'Error');
        if (r.success) successIds.add(r.itemId);
      }

      setSubmitResults((prev) => ({ ...prev, ...newResults }));

      // Apply successful edits into specificMap / allListings and clear those edits
      if (successIds.size > 0) {
        setSpecificMap((prev) => {
          const next = { ...prev };
          for (const item of items) {
            if (successIds.has(item.itemId)) next[item.itemId] = item.specifics;
          }
          return next;
        });
        // Sync updated titles back into allListings
        setAllListings((prev) =>
          prev.map((l) => {
            if (!successIds.has(l.itemId)) return l;
            const item = items.find((i) => i.itemId === l.itemId);
            if (!item) return l;
            return {
              ...l,
              ...(item.title ? { title: item.title } : {}),
            };
          })
        );
        // Optimistically mark description as OK only for items whose description
        // was actually included in this revision (matching revise-specifics server behavior)
        const revisedDescIds = items
          .filter((item) => successIds.has(item.itemId) && Boolean(item.description))
          .map((item) => item.itemId);
        if (revisedDescIds.length > 0) {
          setDescriptionOkMap((prev) => {
            const next = { ...prev };
            revisedDescIds.forEach((id) => { next[id] = true; });
            return next;
          });
          setCachedSearchDescOk(revisedDescIds, true);
        }
        setEdits((prev) => {
          const next = { ...prev };
          successIds.forEach((id) => delete next[id]);
          return next;
        });
      }
    } catch (err: any) {
      const errResult: SubmitResultMap = {};
      idsToSubmit.forEach((id) => { errResult[id] = err.message || 'Failed'; });
      setSubmitResults((prev) => ({ ...prev, ...errResult }));
    } finally {
      setSubmitting(false);
    }
  }, [changedItemIds, submitting, edits, specificMap, setCachedSearchDescOk]);

  // ── Filter + sort ─────────────────────────────────────────────────────────
  // Only conditions with a usable value (or a valueless operator) actually filter anything
  const activeFilterConditions = useMemo(
    () => filterConditions.filter((c) => isValuelessOperator(c.operator) || c.value.trim() !== ''),
    [filterConditions]
  );

  const filtered = useMemo(() => {
    // Hidden panel reviews exactly the hidden set — every other filter/check
    // below only ever applies to visible (non-hidden) listings.
    const base = hiddenPanelOpen ? hiddenListings : visibleListings;
    let result = search.trim()
      ? base.filter((l) => l.title.toLowerCase().includes(search.toLowerCase()))
      : base;

    if (hiddenPanelOpen) return result;

    if (valueFiltersActive) {
      // Rows with specifics on hand are checked here (so unsaved edits count);
      // rows whose specifics were never loaded pass only if the server matched them.
      result = result.filter((l) => {
        const specs = specificMap[l.itemId];
        if (!Array.isArray(specs)) return serverMatch?.ids.has(l.itemId) ?? false;
        return matchesValueFilters((col) => {
          const edited = edits[l.itemId]?.[col];
          if (edited === undefined) return specValuesFor(specs, col);
          return [edited, ...edited.split(',')];
        }, activeValueFilters);
      });
    }

    if (activeFilterConditions.length > 0) {
      result = result.filter((l) => evaluateConditions(l, activeFilterConditions, specificMap, edits, statsMap));
    }

    if (titleSyncOpen) {
      result = result.filter((l) => titleSyncMismatchIds.has(l.itemId));
    }

    if (descSyncOpen) {
      result = result.filter((l) => descSyncMismatchIds.has(l.itemId));
    }

    if (dupCheckOpen) {
      result = result.filter((l) => duplicateItemIds.has(l.itemId));
    }

    if (oldListingsOpen) {
      result = result.filter((l) => oldListingItemIds.has(l.itemId));
    }

    return result;
  }, [
    visibleListings, hiddenListings, hiddenPanelOpen, search, activeFilterConditions, specificMap, edits, statsMap,
    valueFiltersActive, activeValueFilters, serverMatch,
    titleSyncOpen, titleSyncMismatchIds,
    descSyncOpen, descSyncMismatchIds,
    dupCheckOpen, duplicateItemIds,
    oldListingsOpen, oldListingItemIds
  ]);

  const sortedFiltered = useMemo(() => {
    if (!sortCol) {
      // Default: most recently posted listings first
      return [...filtered].sort((a, b) => new Date(b.startTime).getTime() - new Date(a.startTime).getTime());
    }
    return [...filtered].sort((a, b) => {
      let aVal = '', bVal = '';
      if (sortCol === '__title__') { aVal = a.title; bVal = b.title; }
      else if (sortCol === '__watchers__') {
        const aStats = statsMap[a.itemId];
        const bStats = statsMap[b.itemId];
        aVal = aStats && aStats !== 'loading' && aStats !== 'error' && aStats.watchCount !== null ? String(aStats.watchCount) : '￿';
        bVal = bStats && bStats !== 'loading' && bStats !== 'error' && bStats.watchCount !== null ? String(bStats.watchCount) : '￿';
      } else {
        const aSpecs = specificMap[a.itemId];
        const bSpecs = specificMap[b.itemId];
        aVal = Array.isArray(aSpecs) ? getSpecificValue(aSpecs, sortCol) : '￿';
        bVal = Array.isArray(bSpecs) ? getSpecificValue(bSpecs, sortCol) : '￿';
      }
      const cmp = aVal.localeCompare(bVal, undefined, { numeric: true, sensitivity: 'base' });
      return sortDir === 'asc' ? cmp : -cmp;
    });
  }, [filtered, sortCol, sortDir, specificMap, statsMap]);

  // ── Select all (across the full filtered/sorted set, not just the rendered slice) ──
  const allFilteredSelected = sortedFiltered.length > 0 && sortedFiltered.every((l) => selectedIds.has(l.itemId));
  const someFilteredSelected = sortedFiltered.some((l) => selectedIds.has(l.itemId));

  const toggleSelectAllFiltered = useCallback(() => {
    setSelectedIds((prev) => {
      const allSelected = sortedFiltered.length > 0 && sortedFiltered.every((l) => prev.has(l.itemId));
      return allSelected ? new Set() : new Set(sortedFiltered.map((l) => l.itemId));
    });
  }, [sortedFiltered]);

  // ── Batch select: grab the first N listings (in the current search/filter/
  // sort order) in one click, for working through a big list N at a time
  // instead of clicking every checkbox — e.g. batching List Similar runs.
  const [batchSelectCount, setBatchSelectCount] = useState(100);
  const selectFirstBatch = useCallback(() => {
    setSelectedIds(new Set(sortedFiltered.slice(0, batchSelectCount).map((l) => l.itemId)));
  }, [sortedFiltered, batchSelectCount]);

  // Listings the lightbox can browse to — same order as the grid, image-only
  // since there's nothing to show for listings without a picture.
  const lightboxNavigable = useMemo(
    () => sortedFiltered.slice(0, visibleCount).filter((l) => l.pictureUrl),
    [sortedFiltered, visibleCount]
  );

  const goToLightbox = useCallback((dir: 'prev' | 'next') => {
    setLightboxListing((current) => {
      if (!current) return current;
      const idx = lightboxNavigable.findIndex((l) => l.itemId === current.itemId);
      if (idx === -1) return current;
      const newIdx = idx + (dir === 'next' ? 1 : -1);
      if (newIdx < 0 || newIdx >= lightboxNavigable.length) return current;
      return lightboxNavigable[newIdx];
    });
  }, [lightboxNavigable]);

  // ── Lightbox keyboard controls: Escape closes, ←/→ browse listings ────────
  useEffect(() => {
    if (!lightboxListing) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxListing(null);
      else if (e.key === 'ArrowLeft') goToLightbox('prev');
      else if (e.key === 'ArrowRight') goToLightbox('next');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxListing, goToLightbox]);

  const lightboxIndex = lightboxListing
    ? lightboxNavigable.findIndex((l) => l.itemId === lightboxListing.itemId)
    : -1;
  const lightboxHasPrev = lightboxIndex > 0;
  const lightboxHasNext = lightboxIndex !== -1 && lightboxIndex < lightboxNavigable.length - 1;

  const visible = sortedFiltered.slice(0, visibleCount);
  const columns = buildColumns(specificMap);

  // Move the active edit box to an adjacent cell, Excel-style: Tab/Shift+Tab
  // steps across columns on the same row, Enter/Shift+Enter steps up/down
  // within the same column. No-ops at the grid's edges.
  const navigateCell = (itemId: string, col: string, dir: 'up' | 'down' | 'left' | 'right') => {
    const allCols = ['__title__', ...columns];
    const rowIdx = visible.findIndex((l) => l.itemId === itemId);
    const colIdx = allCols.indexOf(col);
    if (rowIdx === -1 || colIdx === -1) return;

    const newRowIdx = rowIdx + (dir === 'up' ? -1 : dir === 'down' ? 1 : 0);
    const newColIdx = colIdx + (dir === 'left' ? -1 : dir === 'right' ? 1 : 0);
    if (newRowIdx < 0 || newRowIdx >= visible.length) return;
    if (newColIdx < 0 || newColIdx >= allCols.length) return;

    startEdit(visible[newRowIdx].itemId, allCols[newColIdx]);
  };

  // Rows paged in by a filter-driven load (skipSpecifics) fetch their
  // specifics only once they're actually rendered (e.g. after clearing filters).
  useEffect(() => {
    if (indexOnlyIdsRef.current.size === 0) return;
    const ids = visible
      .map((l) => l.itemId)
      .filter((id) => indexOnlyIdsRef.current.has(id) && specificMap[id] === undefined && !fetchingRef.current.has(id));
    if (ids.length === 0) return;
    const gen = loadGenRef.current;
    const batches: string[][] = [];
    for (let i = 0; i < ids.length; i += SPEC_BATCH) batches.push(ids.slice(i, i + SPEC_BATCH));
    // All batches start now so each marks its ids in-flight before the next render.
    batches.forEach((batch) => { fetchSpecifics(batch, gen); });
  }, [visible, specificMap, fetchSpecifics]);

  const specificsLoadedCount = useMemo(
    () => allListings.reduce((n, l) => n + (Array.isArray(specificMap[l.itemId]) ? 1 : 0), 0),
    [allListings, specificMap]
  );
  // Index-only rows without specifics aren't "pending" — they load on demand.
  const lazyDetailsCount = useMemo(
    () => allListings.reduce(
      (n, l) => n + (indexOnlyIdsRef.current.has(l.itemId) && specificMap[l.itemId] === undefined ? 1 : 0), 0
    ),
    [allListings, specificMap]
  );
  const specificsPending = allListings.length > 0 && specificsLoadedCount + lazyDetailsCount < allListings.length;

  return (
    <div className="h-full bg-gray-950 text-white flex flex-col">
      {/* ── Header ── */}
      <div className="sticky top-0 z-20 bg-gray-950/95 backdrop-blur border-b border-gray-800 px-6 py-3 flex items-center gap-3 flex-wrap">
        <div className="flex-1 min-w-0">
          <h1 className="text-base font-semibold text-white tracking-tight">Listing Details</h1>
          <p className="text-xs text-gray-500 mt-0.5">
            {loading
              ? 'Loading…'
              : `${sortedFiltered.length.toLocaleString()} of ${total.toLocaleString()} listings`}
            {!loading && loadMode === 'recent' && total > allListings.length && (
              <span className="ml-2 text-sky-400/80">
                showing the {allListings.length.toLocaleString()} most recent
              </span>
            )}
            {sortCol && (
              <span className="ml-2 text-green-400/80">
                sorted by {sortCol === '__title__' ? 'Title' : sortCol} {sortDir === 'asc' ? '↑' : '↓'}
              </span>
            )}
            {!loading && valueFiltersActive && (
              <span className="ml-2 text-amber-400/80">
                filtered by {Object.keys(activeValueFilters).length} column{Object.keys(activeValueFilters).length === 1 ? '' : 's'}
              </span>
            )}
            {!loading && (pagesLoading || specificsPending) && (
              <span className="ml-2 text-amber-400/70">
                loading details… ({specificsLoadedCount.toLocaleString()}/{allListings.length.toLocaleString()})
              </span>
            )}
          </p>
        </div>

        {/* Search */}
        <div className="relative">
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-xs">🔍</span>
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search titles…"
            className="bg-gray-900 border border-gray-700 rounded-lg pl-8 pr-4 py-1.5 text-sm text-gray-200 placeholder-gray-600 focus:outline-none focus:border-gray-500 w-56"
          />
        </div>

        {/* Advanced filter toggle */}
        <button
          onClick={() => setFilterPanelOpen((v) => !v)}
          className={`flex items-center gap-1.5 px-3 py-1.5 border text-xs rounded-lg transition ${filterPanelOpen || activeFilterConditions.length > 0
            ? 'bg-blue-500/15 border-blue-500/40 text-blue-300 hover:bg-blue-500/25'
            : 'bg-gray-800 hover:bg-gray-700 border-gray-700 text-gray-300'
            }`}
        >
          ⚗ Filter
          {activeFilterConditions.length > 0 && (
            <span className="inline-flex items-center justify-center w-4 h-4 bg-blue-500/30 text-blue-300 rounded-full text-[10px] font-bold">
              {activeFilterConditions.length}
            </span>
          )}
        </button>

        {/* Clear filters */}
        {filterConditions.length > 0 && (
          <button
            onClick={clearFilters}
            className="px-3 py-1.5 bg-blue-500/10 hover:bg-blue-500/20 border border-blue-500/30 text-blue-400 text-xs rounded-lg transition"
          >
            ✕ Clear filters
          </button>
        )}

        {/* Title sync toggle */}
        <button
          onClick={() => setTitleSyncOpen((v) => !v)}
          title="Find listings whose title doesn't match the generated template (Set - Player # - Parallel Team)"
          className={`flex items-center gap-1.5 px-3 py-1.5 border text-xs rounded-lg transition ${titleSyncOpen
            ? 'bg-teal-500/15 border-teal-500/40 text-teal-300 hover:bg-teal-500/25'
            : 'bg-gray-800 hover:bg-gray-700 border-gray-700 text-gray-300'
            }`}
        >
          🏷 Title Check
          {titleMismatches.length > 0 && (
            <span className="inline-flex items-center justify-center w-4 h-4 bg-teal-500/30 text-teal-300 rounded-full text-[10px] font-bold">
              {titleMismatches.length}
            </span>
          )}
        </button>

        {/* Description sync toggle */}
        <button
          onClick={() => setDescSyncOpen((v) => !v)}
          title="Find listings whose description doesn't match the generated template built from the current title"
          className={`flex items-center gap-1.5 px-3 py-1.5 border text-xs rounded-lg transition ${descSyncOpen
            ? 'bg-indigo-500/15 border-indigo-500/40 text-indigo-300 hover:bg-indigo-500/25'
            : 'bg-gray-800 hover:bg-gray-700 border-gray-700 text-gray-300'
            }`}
        >
          📝 Description Check
          {descriptionMismatches.length > 0 && (
            <span className="inline-flex items-center justify-center w-4 h-4 bg-indigo-500/30 text-indigo-300 rounded-full text-[10px] font-bold">
              {descriptionMismatches.length}
            </span>
          )}
        </button>

        {/* Duplicate listing check toggle */}
        <button
          onClick={() => setDupCheckOpen((v) => !v)}
          title="Find listings that appear to be duplicates (same Set, Player, Card Number, and Parallel/Variety)"
          className={`flex items-center gap-1.5 px-3 py-1.5 border text-xs rounded-lg transition ${dupCheckOpen
            ? 'bg-orange-500/15 border-orange-500/40 text-orange-300 hover:bg-orange-500/25'
            : 'bg-gray-800 hover:bg-gray-700 border-gray-700 text-gray-300'
            }`}
        >
          🔎 Duplicate Check
          {duplicateGroups.length > 0 && (
            <span className="inline-flex items-center justify-center w-4 h-4 bg-orange-500/30 text-orange-300 rounded-full text-[10px] font-bold">
              {duplicateGroups.length}
            </span>
          )}
        </button>

        {/* Old listings toggle */}
        <button
          onClick={() => setOldListingsOpen((v) => !v)}
          title={`Find listings that have been live for more than ${oldListingsDays} days`}
          className={`flex items-center gap-1.5 px-3 py-1.5 border text-xs rounded-lg transition ${oldListingsOpen
            ? 'bg-rose-500/15 border-rose-500/40 text-rose-300 hover:bg-rose-500/25'
            : 'bg-gray-800 hover:bg-gray-700 border-gray-700 text-gray-300'
            }`}
        >
          🕰 Old Listings
          {oldListings.length > 0 && (
            <span className="inline-flex items-center justify-center w-4 h-4 bg-rose-500/30 text-rose-300 rounded-full text-[10px] font-bold">
              {oldListings.length}
            </span>
          )}
        </button>

        {/* Hidden listings toggle — review/unhide items excluded from the page and all checks */}
        <button
          onClick={() => setHiddenPanelOpen((v) => !v)}
          title="Listings hidden from this page and every check (Title/Description/Duplicate). Click to review and unhide."
          className={`flex items-center gap-1.5 px-3 py-1.5 border text-xs rounded-lg transition ${hiddenPanelOpen
            ? 'bg-gray-500/20 border-gray-500/40 text-gray-200 hover:bg-gray-500/30'
            : 'bg-gray-800 hover:bg-gray-700 border-gray-700 text-gray-300'
            }`}
        >
          🙈 Hidden
          {hiddenListings.length > 0 && (
            <span className="inline-flex items-center justify-center w-4 h-4 bg-gray-500/40 text-gray-200 rounded-full text-[10px] font-bold">
              {hiddenListings.length}
            </span>
          )}
        </button>

        {/* Batch select — grab N listings at a time, in the current search/filter/sort order */}
        <div className="flex items-center gap-1">
          <input
            type="number"
            min={1}
            value={batchSelectCount}
            onChange={(e) => setBatchSelectCount(Math.max(1, parseInt(e.target.value, 10) || 1))}
            className="w-16 bg-gray-800 border border-gray-700 rounded-lg px-2 py-1.5 text-xs text-gray-200 outline-none focus:border-cyan-500/60"
          />
          <button
            onClick={selectFirstBatch}
            title="Select the first N listings currently shown (after search/filter/sort) — replaces the current selection"
            className="px-3 py-1.5 bg-gray-800 hover:bg-gray-700 border border-gray-700 text-gray-300 text-xs rounded-lg transition"
          >
            Select first {batchSelectCount}
          </button>
        </div>

        {/* Selection + List Similar */}
        {selectedIds.size > 0 && (
          <>
            <button
              onClick={openListSimilar}
              title="Create a fresh eBay listing for each selected item, then end the original"
              className="flex items-center gap-1.5 px-3 py-1.5 border text-xs rounded-lg transition bg-cyan-500/15 border-cyan-500/40 text-cyan-300 hover:bg-cyan-500/25"
            >
              📋 List Similar
              <span className="inline-flex items-center justify-center w-4 h-4 bg-cyan-500/30 text-cyan-300 rounded-full text-[10px] font-bold">
                {selectedIds.size}
              </span>
            </button>
            <button
              onClick={clearSelection}
              className="px-3 py-1.5 bg-gray-800 hover:bg-gray-700 border border-gray-700 text-gray-400 text-xs rounded-lg transition"
            >
              Clear selection
            </button>
          </>
        )}

        {/* Clear sort */}
        {sortCol && (
          <button
            onClick={() => { setSortCol(null); setSortDir('asc'); }}
            className="px-3 py-1.5 bg-green-500/10 hover:bg-green-500/20 border border-green-500/30 text-green-400 text-xs rounded-lg transition"
          >
            ✕ Clear sort
          </button>
        )}

        {/* Submit Changes */}
        {changedCount > 0 && (
          <button
            onClick={() => submitChanges()}
            disabled={submitting}
            className={`
              flex items-center gap-2 px-4 py-1.5 rounded-lg text-xs font-semibold border transition
              ${submitting
                ? 'bg-gray-700 border-gray-600 text-gray-400 cursor-not-allowed'
                : 'bg-amber-500/15 border-amber-500/40 text-amber-300 hover:bg-amber-500/25 hover:border-amber-400/60'}
            `}
          >
            {submitting ? (
              <>
                <div className="w-3 h-3 border border-gray-500 border-t-amber-400 rounded-full animate-spin" />
                Submitting…
              </>
            ) : (
              <>
                <span className="inline-flex items-center justify-center w-4 h-4 bg-amber-500/30 text-amber-300 rounded-full text-[10px] font-bold">
                  {changedCount}
                </span>
                Submit Changes
              </>
            )}
          </button>
        )}

        {/* Discard */}
        {changedCount > 0 && !submitting && (
          <button
            onClick={() => { setEdits({}); setSubmitResults({}); }}
            className="px-3 py-1.5 bg-gray-800 hover:bg-gray-700 border border-gray-700 text-gray-400 text-xs rounded-lg transition"
          >
            Discard
          </button>
        )}

        {/* Load all — the page starts with just the most recent listings */}
        {!loading && loadMode === 'all' && !pagesLoading && lazyDetailsCount > 0 && (
          <button
            onClick={() => loadEverything('all', true)}
            title="Fetch item specifics and watchers for every loaded listing (needed by the Title/Description/Duplicate checks)"
            className="px-3 py-1.5 bg-sky-700 hover:bg-sky-600 border border-sky-600 text-white text-xs rounded-lg transition"
          >
            Load all details ({lazyDetailsCount.toLocaleString()})
          </button>
        )}
        {!loading && loadMode === 'recent' && total > allListings.length && (
          <button
            onClick={() => loadEverything('all', true)}
            title="Fetch every active listing (slower — several eBay calls plus item specifics for each listing)"
            className="px-3 py-1.5 bg-sky-700 hover:bg-sky-600 border border-sky-600 text-white text-xs rounded-lg transition"
          >
            Load all {total.toLocaleString()}
          </button>
        )}

        {/* Refresh — reloads in whichever mode (recent / all) is active */}
        <button
          onClick={() => {
            setEdits({}); setSubmitResults({}); setSortCol(null);
            searchCacheRef.current.clear();
            // After a filter-driven load, stay in that cheaper mode (rows only, details on demand).
            loadEverything(loadMode, false, loadMode === 'all' && indexOnlyIdsRef.current.size > 0);
          }}
          className="px-3 py-1.5 bg-gray-800 hover:bg-gray-700 border border-gray-700 text-gray-300 text-xs rounded-lg transition"
        >
          ↺ Refresh
        </button>

        {/* API usage */}
        <div className="relative">
          <button
            onClick={() => {
              const next = !usageOpen;
              setUsageOpen(next);
              if (next && !usageData && !usageLoading) checkApiUsage();
            }}
            className="px-3 py-1.5 bg-gray-800 hover:bg-gray-700 border border-gray-700 text-gray-300 text-xs rounded-lg transition"
          >
            📊 API Usage
          </button>

          {usageOpen && (
            <div className="absolute right-0 top-full mt-2 w-72 bg-gray-900 border border-gray-700 rounded-xl shadow-xl p-4 z-30 text-xs">
              <div className="flex items-center justify-between mb-2">
                <span className="text-gray-400 font-semibold uppercase tracking-widest text-[10px]">eBay API Usage</span>
                <button
                  onClick={checkApiUsage}
                  disabled={usageLoading}
                  className="text-gray-500 hover:text-gray-300 transition disabled:opacity-40"
                  title="Refresh usage (diagnostic call — avoid checking too often)"
                >
                  ↺
                </button>
              </div>

              {usageLoading && (
                <div className="flex items-center gap-2 text-gray-500 py-2">
                  <div className="w-3 h-3 border border-gray-600 border-t-green-500 rounded-full animate-spin" />
                  Checking usage…
                </div>
              )}

              {!usageLoading && usageError && (
                <p className="text-red-400 py-1">{usageError}</p>
              )}

              {!usageLoading && !usageError && usageData && (
                <div className="space-y-3">
                  {usageData.aggregate ? (
                    <div>
                      <div className="flex items-center justify-between text-gray-300 mb-1">
                        <span>Daily calls used</span>
                        <span className="font-semibold">
                          {usageData.aggregate.used.toLocaleString()} / {usageData.aggregate.limit.toLocaleString()}
                        </span>
                      </div>
                      <div className="h-1.5 w-full bg-gray-800 rounded-full overflow-hidden">
                        <div
                          className={`h-full rounded-full ${usageData.aggregate.percent >= 85 ? 'bg-red-500' : usageData.aggregate.percent >= 60 ? 'bg-amber-500' : 'bg-green-500'
                            }`}
                          style={{ width: `${Math.min(100, usageData.aggregate.percent)}%` }}
                        />
                      </div>
                      <p className="text-gray-500 mt-1">{usageData.aggregate.percent}% used</p>
                    </div>
                  ) : (
                    <p className="text-gray-500">No application-wide usage rule returned.</p>
                  )}

                  <p className="text-gray-400">Resets at {formatResetTime(usageData.resetsAt)}</p>

                  {usageData.rules.filter((r) => r.used > 0).length > 0 && (
                    <div className="pt-2 border-t border-gray-800">
                      <p className="text-gray-500 mb-1">By call:</p>
                      {usageData.rules
                        .filter((r) => r.used > 0)
                        .sort((a, b) => b.percent - a.percent)
                        .slice(0, 5)
                        .map((r) => (
                          <div key={r.callName} className="flex items-center justify-between text-gray-400">
                            <span>{r.callName}</span>
                            <span>{r.used.toLocaleString()} / {r.limit.toLocaleString()}</span>
                          </div>
                        ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* ── Search & Replace Panel ── */}
      {srCol && (
        <div className="bg-gray-900/98 border-b border-purple-500/40 px-5 py-3 flex items-center gap-3 flex-wrap">
          {/* Column badge */}
          <div className="flex items-center gap-2 shrink-0">
            <span className="text-[10px] text-purple-400/70 uppercase tracking-widest font-semibold">Find & Replace</span>
            <span className="px-2 py-0.5 bg-purple-500/20 border border-purple-500/40 text-purple-300 text-xs rounded font-medium">
              {srCol === '__title__' ? 'Title' : srCol}
            </span>
          </div>

          <span className="text-gray-700 text-xs hidden sm:block">in</span>

          {/* Find input */}
          <div className="relative">
            <input
              ref={srFindRef}
              type="text"
              value={srFind}
              onChange={(e) => setSrFind(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') handleReplaceAll(); if (e.key === 'Escape') setSrCol(null); }}
              placeholder="Find…"
              className="bg-gray-800 border border-gray-700 focus:border-purple-500/60 rounded-lg px-3 py-1.5 text-xs text-gray-200 placeholder-gray-600 outline-none w-48 transition"
            />
          </div>

          <span className="text-gray-600 text-xs">→</span>

          {/* Replace input */}
          <input
            type="text"
            value={srReplace}
            onChange={(e) => setSrReplace(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') handleReplaceAll(); if (e.key === 'Escape') setSrCol(null); }}
            placeholder="Replace with…"
            className="bg-gray-800 border border-gray-700 focus:border-purple-500/60 rounded-lg px-3 py-1.5 text-xs text-gray-200 placeholder-gray-600 outline-none w-48 transition"
          />

          {/* Case sensitive toggle */}
          <label className="flex items-center gap-1.5 cursor-pointer select-none shrink-0">
            <input
              type="checkbox"
              checked={srCase}
              onChange={(e) => setSrCase(e.target.checked)}
              className="w-3 h-3 accent-purple-500"
            />
            <span className="text-[11px] text-gray-500">Aa</span>
          </label>

          {/* Match count */}
          {srFind && (
            <span className="text-[11px] text-gray-500 shrink-0">
              {srMatchCount === 0
                ? 'No matches'
                : `${srMatchCount.toLocaleString()} match${srMatchCount === 1 ? '' : 'es'}`}
              {allListings.length < total && (
                <span className="text-gray-700"> (in {allListings.length.toLocaleString()} loaded)</span>
              )}
            </span>
          )}

          {/* Replace All button */}
          <button
            onClick={handleReplaceAll}
            disabled={!srFind || srMatchCount === 0}
            className="px-3 py-1.5 bg-purple-500/15 hover:bg-purple-500/25 border border-purple-500/40 hover:border-purple-400/60 text-purple-300 text-xs rounded-lg font-medium transition disabled:opacity-30 disabled:cursor-not-allowed shrink-0"
          >
            Replace All
          </button>

          {/* Close */}
          <button
            onClick={() => setSrCol(null)}
            className="ml-auto px-2 py-1.5 text-gray-600 hover:text-gray-400 text-xs rounded transition"
            title="Close (Esc)"
          >
            ✕
          </button>
        </div>
      )}

      {/* ── Column value filters: active chips + open dropdown ── */}
      <ValueFilterChips
        filters={activeValueFilters}
        onClearColumn={clearValueFilterColumn}
        onClearAll={clearAllValueFilters}
        onEdit={openFilterMenu}
        status={
          serverMatchError
            ? <span className="text-amber-400/80" title={serverMatchError}>Server filter unavailable, so only loaded listings are filtered</span>
            : serverMatchLoading
              ? 'Finding matches…'
              : serverMatch
                ? `${serverMatch.total.toLocaleString()} cached listing${serverMatch.total === 1 ? '' : 's'} match${serverMatch.truncated ? `, showing the first ${serverMatch.ids.size.toLocaleString()}` : ''}${pagesLoading ? ' · loading listing rows…' : ''}`
                : null
        }
      />
      {filterMenu && (
        <ValueFilterMenu
          key={filterMenu.col}
          col={filterMenu.col}
          anchor={filterMenu.anchor}
          options={mergeOptionLists(
            filterOptions?.[filterMenu.col],
            // Values on loaded rows too, so new or just-edited values are pickable.
            Array.from(new Set(allListings.flatMap((l) => {
              const specs = specificMap[l.itemId];
              return Array.isArray(specs) ? specValuesFor(specs, filterMenu.col) : [];
            })))
          )}
          selected={valueFilters[filterMenu.col] ?? []}
          loading={filterOptionsLoading}
          error={filterOptionsError}
          onToggle={(v) => toggleValueFilter(filterMenu.col, v)}
          onClear={() => clearValueFilterColumn(filterMenu.col)}
          onClose={closeFilterMenu}
        />
      )}

      {/* ── Advanced Filter Panel ── */}
      {filterPanelOpen && (
        <div className="bg-gray-900/98 border-b border-blue-500/40 px-5 py-3 flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-[10px] text-blue-400/70 uppercase tracking-widest font-semibold">Filter listings</span>
            <button
              onClick={() => setFilterPanelOpen(false)}
              className="px-2 py-1 text-gray-600 hover:text-gray-400 text-xs rounded transition"
              title="Close"
            >
              ✕
            </button>
          </div>

          {filterConditions.length === 0 && (
            <p className="text-xs text-gray-600">No conditions yet — add one to filter by any field (e.g. Sport is Soccer).</p>
          )}

          {filterConditions.map((cond, idx) => (
            <div key={cond.id} className="flex items-center gap-2 flex-wrap">
              {idx === 0 ? (
                <span className="w-14 shrink-0 text-[10px] text-gray-600 uppercase tracking-wide">Where</span>
              ) : (
                <select
                  value={cond.joiner}
                  onChange={(e) => updateFilterCondition(cond.id, { joiner: e.target.value as 'AND' | 'OR' })}
                  className="w-14 shrink-0 bg-gray-800 border border-gray-700 rounded-lg px-1.5 py-1.5 text-xs text-blue-300 font-semibold outline-none focus:border-blue-500/60"
                >
                  <option value="AND">AND</option>
                  <option value="OR">OR</option>
                </select>
              )}

              <select
                value={cond.column}
                onChange={(e) => updateFilterCondition(cond.id, { column: e.target.value })}
                className="bg-gray-800 border border-gray-700 rounded-lg px-2 py-1.5 text-xs text-gray-200 outline-none focus:border-blue-500/60 max-w-[180px]"
              >
                <option value="__title__">Title</option>
                <option value="__watchers__">Watchers</option>
                {columns.map((col) => (
                  <option key={col} value={col}>{col}</option>
                ))}
              </select>

              <select
                value={cond.operator}
                onChange={(e) => updateFilterCondition(cond.id, { operator: e.target.value as FilterOperator })}
                className="bg-gray-800 border border-gray-700 rounded-lg px-2 py-1.5 text-xs text-gray-200 outline-none focus:border-blue-500/60"
              >
                {FILTER_OPERATORS.map((op) => (
                  <option key={op.value} value={op.value}>{op.label}</option>
                ))}
              </select>

              {!isValuelessOperator(cond.operator) && (
                <input
                  type="text"
                  value={cond.value}
                  onChange={(e) => updateFilterCondition(cond.id, { value: e.target.value })}
                  placeholder="Value…"
                  className="bg-gray-800 border border-gray-700 focus:border-blue-500/60 rounded-lg px-3 py-1.5 text-xs text-gray-200 placeholder-gray-600 outline-none w-40 transition"
                />
              )}

              <button
                onClick={() => removeFilterCondition(cond.id)}
                className="px-2 py-1.5 text-gray-600 hover:text-red-400 text-xs rounded transition"
                title="Remove condition"
              >
                🗑
              </button>
            </div>
          ))}

          <div className="flex items-center gap-3 pt-1">
            <button
              onClick={addFilterCondition}
              className="px-3 py-1.5 bg-blue-500/15 hover:bg-blue-500/25 border border-blue-500/40 hover:border-blue-400/60 text-blue-300 text-xs rounded-lg font-medium transition"
            >
              + Add condition
            </button>
            {activeFilterConditions.length > 0 && (
              <span className="text-[11px] text-gray-500">
                {sortedFiltered.length.toLocaleString()} match{sortedFiltered.length === 1 ? '' : 'es'}
              </span>
            )}
          </div>
        </div>
      )}

      {/* ── Title Sync Panel ── */}
      {titleSyncOpen && (
        <div className="bg-gray-900/98 border-b border-teal-500/40 px-5 py-3 flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="text-[10px] text-teal-400/70 uppercase tracking-widest font-semibold">
                Titles not matching template
              </span>
              {lockedCount > 0 && (
                <span className="text-[11px] text-gray-600">
                  🔒 {lockedCount.toLocaleString()} title{lockedCount === 1 ? '' : 's'} locked (skipped)
                </span>
              )}
            </div>
            <button
              onClick={() => setTitleSyncOpen(false)}
              className="px-2 py-1 text-gray-600 hover:text-gray-400 text-xs rounded transition"
              title="Close"
            >
              ✕
            </button>
          </div>

          {titleMismatches.length === 0 ? (
            <p className="text-xs text-gray-600">
              {specificsPending
                ? 'Still loading item specifics — checking as they come in…'
                : lockedCount > 0
                  ? `Every unlocked listing's title matches its template. ${lockedCount.toLocaleString()} title${lockedCount === 1 ? ' is' : 's are'} locked and skipped.`
                  : 'Every loaded listing’s title matches its template. Nice.'}
            </p>
          ) : (
            <>
              <div className="flex items-center gap-3">
                <label className="flex items-center gap-1.5 cursor-pointer select-none text-xs text-gray-400">
                  <input
                    type="checkbox"
                    checked={titleSyncSelected.size === titleMismatches.length}
                    ref={(el) => {
                      if (el) el.indeterminate = titleSyncSelected.size > 0 && titleSyncSelected.size < titleMismatches.length;
                    }}
                    onChange={toggleTitleSyncSelectAll}
                    className="w-3.5 h-3.5 accent-teal-500"
                  />
                  Select all ({titleMismatches.length.toLocaleString()})
                  {allListings.length < total && (
                    <span className="text-gray-700"> (in {allListings.length.toLocaleString()} loaded)</span>
                  )}
                </label>

                <button
                  onClick={applyTitleSync}
                  disabled={titleSyncSelected.size === 0}
                  className="ml-auto px-3 py-1.5 bg-teal-500/15 hover:bg-teal-500/25 border border-teal-500/40 hover:border-teal-400/60 text-teal-300 text-xs rounded-lg font-medium transition disabled:opacity-30 disabled:cursor-not-allowed"
                >
                  Update selected ({titleSyncSelected.size})
                </button>
              </div>

              <div className="max-h-64 overflow-y-auto rounded-lg border border-gray-800 divide-y divide-gray-800/70">
                {titleMismatches.map((m) => (
                  <div
                    key={m.itemId}
                    className="flex items-start gap-2.5 px-3 py-2 hover:bg-gray-800/40"
                  >
                    <label className="flex items-start gap-2.5 flex-1 min-w-0 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={titleSyncSelected.has(m.itemId)}
                        onChange={() => toggleTitleSyncSelected(m.itemId)}
                        className="mt-0.5 w-3.5 h-3.5 accent-teal-500 shrink-0"
                      />
                      <div className="min-w-0 flex-1 text-xs">
                        <p className="text-gray-500 truncate" title={m.currentTitle}>
                          <span className="text-gray-700">was</span> {m.currentTitle || <em className="text-gray-700">(empty)</em>}
                        </p>
                        <p className="text-teal-300 truncate" title={m.suggestedTitle}>
                          <span className="text-teal-600">→</span> {m.suggestedTitle}
                        </p>
                      </div>
                    </label>
                    <button
                      onClick={() => toggleTitleLock(m.itemId, true)}
                      title="This title is fine as-is — lock it so Title Check stops flagging it"
                      className="shrink-0 px-2 py-1 bg-gray-800 hover:bg-amber-500/15 border border-gray-700 hover:border-amber-500/40 text-gray-400 hover:text-amber-300 text-[11px] rounded transition"
                    >
                      🔒 Skip
                    </button>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* ── Description Sync Panel ── */}
      {descSyncOpen && (
        <div className="bg-gray-900/98 border-b border-indigo-500/40 px-5 py-3 flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-[10px] text-indigo-400/70 uppercase tracking-widest font-semibold">
              Descriptions not matching template
            </span>
            <button
              onClick={() => setDescSyncOpen(false)}
              className="px-2 py-1 text-gray-600 hover:text-gray-400 text-xs rounded transition"
              title="Close"
            >
              ✕
            </button>
          </div>

          {descriptionMismatches.length === 0 ? (
            <p className="text-xs text-gray-600">Every loaded listing’s description matches its template. Nice.</p>
          ) : (
            <>
              <div className="flex items-center gap-3">
                <label className="flex items-center gap-1.5 cursor-pointer select-none text-xs text-gray-400">
                  <input
                    type="checkbox"
                    checked={descSyncSelected.size === descriptionMismatches.length}
                    ref={(el) => {
                      if (el) el.indeterminate = descSyncSelected.size > 0 && descSyncSelected.size < descriptionMismatches.length;
                    }}
                    onChange={toggleDescSyncSelectAll}
                    className="w-3.5 h-3.5 accent-indigo-500"
                  />
                  Select all ({descriptionMismatches.length.toLocaleString()})
                  {allListings.length < total && (
                    <span className="text-gray-700"> (in {allListings.length.toLocaleString()} loaded)</span>
                  )}
                </label>

                <div className="ml-auto flex items-center gap-2">
                  <button
                    type="button"
                    onClick={skipSelectedDescriptions}
                    disabled={descSyncSelected.size === 0}
                    title="Keep current descriptions for selected listings — exclude them from Description Check"
                    className="px-3 py-1.5 bg-gray-800 hover:bg-amber-500/15 border border-gray-700 hover:border-amber-500/40 text-gray-300 hover:text-amber-300 text-xs rounded-lg font-medium transition disabled:opacity-30 disabled:cursor-not-allowed"
                  >
                    🔒 Skip selected ({descSyncSelected.size})
                  </button>
                  <button
                    type="button"
                    onClick={applyDescSync}
                    disabled={descSyncSelected.size === 0}
                    className="px-3 py-1.5 bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/40 hover:border-indigo-400/60 text-indigo-300 text-xs rounded-lg font-medium transition disabled:opacity-30 disabled:cursor-not-allowed"
                  >
                    Rewrite selected ({descSyncSelected.size})
                  </button>
                </div>
              </div>

              <div className="max-h-64 overflow-y-auto rounded-lg border border-gray-800 divide-y divide-gray-800/70">
                {descriptionMismatches.map((m) => (
                  <div
                    key={m.itemId}
                    className="flex items-start gap-2.5 px-3 py-2 hover:bg-gray-800/40"
                  >
                    <label className="flex items-start gap-2.5 flex-1 min-w-0 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={descSyncSelected.has(m.itemId)}
                        onChange={() => toggleDescSyncSelected(m.itemId)}
                        className="mt-0.5 w-3.5 h-3.5 accent-indigo-500 shrink-0"
                      />
                      <div className="min-w-0 flex-1 text-xs">
                        <p className="text-gray-500 truncate" title={stripHtmlPreview(m.currentDescription)}>
                          <span className="text-gray-700">was</span> {stripHtmlPreview(m.currentDescription) || <em className="text-gray-700">(empty)</em>}
                        </p>
                        <p className="text-indigo-300 truncate" title={stripHtmlPreview(m.suggestedDescription)}>
                          <span className="text-indigo-600">→</span> {stripHtmlPreview(m.suggestedDescription)}
                        </p>
                      </div>
                    </label>
                    <button
                      type="button"
                      onClick={() => toggleDescriptionLock(m.itemId, true)}
                      title="Keep this description as-is — lock/skip it so Description Check stops flagging it"
                      className="shrink-0 px-2 py-1 bg-gray-800 hover:bg-amber-500/15 border border-gray-700 hover:border-amber-500/40 text-gray-400 hover:text-amber-300 text-[11px] rounded transition"
                    >
                      🔒 Skip
                    </button>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* ── Duplicate Check Panel ── */}
      {dupCheckOpen && (
        <div className="bg-gray-900/98 border-b border-orange-500/40 px-5 py-3 flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="text-[10px] text-orange-400/70 uppercase tracking-widest font-semibold">
                Possible duplicate listings
              </span>
              <span className="text-[11px] text-gray-600">
                Grouped by Set · Player · Card # · Parallel
              </span>
            </div>
            <button
              onClick={() => setDupCheckOpen(false)}
              className="px-2 py-1 text-gray-600 hover:text-gray-400 text-xs rounded transition"
              title="Close"
            >
              ✕
            </button>
          </div>

          {specificsPending && duplicateGroups.length === 0 && (
            <p className="text-xs text-gray-600">Still loading item specifics — checking as they come in…</p>
          )}

          {!specificsPending && duplicateGroups.length === 0 && (
            <p className="text-xs text-gray-600">No duplicate listings detected. Nice.</p>
          )}

          {duplicateGroups.length > 0 && (
            <div className="max-h-64 overflow-y-auto rounded-lg border border-gray-800 divide-y divide-gray-800/70">
              {duplicateGroups.map((group, gi) => (
                <div key={gi} className="px-3 py-2">
                  <p className="text-[10px] text-orange-400/70 uppercase tracking-widest font-semibold mb-1">
                    Group {gi + 1} — {group.length} listings
                  </p>
                  <div className="space-y-0.5">
                    {group.map((item) => (
                      <div key={item.itemId} className="flex items-center gap-2">
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-xs text-orange-300/80 hover:text-orange-200 truncate flex-1 min-w-0 underline underline-offset-2 decoration-orange-500/30 hover:decoration-orange-300/60 transition-colors"
                          title={`Open on eBay: ${item.title}`}
                        >
                          {item.title || <em className="text-gray-600">(no title)</em>}
                        </a>
                        <span className="text-[10px] text-gray-700 shrink-0">{item.itemId}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ── Old Listings Panel ── */}
      {oldListingsOpen && (
        <div className="bg-gray-900/98 border-b border-rose-500/40 px-5 py-3 flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="text-[10px] text-rose-400/70 uppercase tracking-widest font-semibold">
                Listings live more than
              </span>
              <input
                type="number"
                min={1}
                value={oldListingsDays}
                onChange={(e) => setOldListingsDays(Math.max(1, parseInt(e.target.value, 10) || 1))}
                className="w-14 bg-gray-800 border border-gray-700 focus:border-rose-500/60 rounded-lg px-2 py-1 text-xs text-gray-200 outline-none transition"
              />
              <span className="text-[11px] text-gray-600">days ago</span>
            </div>
            <button
              onClick={() => setOldListingsOpen(false)}
              className="px-2 py-1 text-gray-600 hover:text-gray-400 text-xs rounded transition"
              title="Close"
            >
              ✕
            </button>
          </div>

          {oldListings.length === 0 ? (
            <p className="text-xs text-gray-600">No listings older than {oldListingsDays} days.</p>
          ) : (
            <div className="max-h-64 overflow-y-auto rounded-lg border border-gray-800 divide-y divide-gray-800/70">
              {oldListings.map((item) => (
                <div key={item.itemId} className="flex items-center gap-2 px-3 py-2">
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs text-rose-300/80 hover:text-rose-200 truncate flex-1 min-w-0 underline underline-offset-2 decoration-rose-500/30 hover:decoration-rose-300/60 transition-colors"
                    title={`Open on eBay: ${item.title}`}
                  >
                    {item.title || <em className="text-gray-600">(no title)</em>}
                  </a>
                  <span className="text-[10px] text-gray-500 shrink-0">{item.daysLive}d</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Legend */}
      {changedCount > 0 && (
        <div className="px-6 py-2 bg-amber-500/5 border-b border-amber-500/20 flex items-center gap-4 text-[11px] text-amber-400/80">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 bg-amber-400 rounded-full" />
            Unsaved edit
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 bg-green-400 rounded-full" />
            Saved to eBay
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 bg-red-400 rounded-full" />
            Error
          </span>
          <span className="text-gray-600">Press Enter to confirm · Esc to cancel</span>
        </div>
      )}

      {error && (
        <div className="m-6 p-4 bg-red-500/10 border border-red-500/30 rounded-xl text-red-400 text-sm">
          {error}
        </div>
      )}

      {/* ── Table ── */}
      <div className="flex-1 min-h-0 overflow-auto">
        <table className="w-full text-sm border-collapse min-w-max">
          <thead className="sticky top-0 z-10">
            <tr className="bg-gray-900 border-b border-gray-700">
              {/* Selection header — frozen alongside the thumbnail column */}
              <th className="px-2 py-3 w-9 sticky left-0 z-30 bg-gray-900">
                <input
                  type="checkbox"
                  checked={allFilteredSelected}
                  ref={(el) => {
                    if (el) el.indeterminate = someFilteredSelected && !allFilteredSelected;
                  }}
                  onChange={toggleSelectAllFiltered}
                  title="Select all matching listings"
                  className="w-3.5 h-3.5 accent-cyan-500"
                />
              </th>
              {/* Thumbnail header — frozen so the image stays visible while scrolling right */}
              <th className="px-3 py-3 w-14 sticky left-9 z-30 bg-gray-900"></th>
              {/* Title header */}
              <th className="px-3 py-3 text-left text-xs uppercase tracking-widest font-semibold min-w-[260px] max-w-[340px] whitespace-nowrap">
                <div className="flex items-center gap-1 group/hdr">
                  <span
                    className={`cursor-pointer select-none hover:text-gray-200 transition-colors ${sortCol === '__title__' ? 'text-green-400' : 'text-gray-500'}`}
                    onClick={() => handleSort('__title__')}
                  >
                    Title
                    <SortIndicator col="__title__" sortCol={sortCol} sortDir={sortDir} />
                  </span>
                  <button
                    onClick={(e) => { e.stopPropagation(); openSr('__title__'); }}
                    className={`ml-1 px-1 py-0.5 rounded text-[10px] transition-all select-none ${srCol === '__title__'
                      ? 'opacity-100 text-purple-300 bg-purple-500/25 border border-purple-500/40'
                      : 'opacity-0 group-hover/hdr:opacity-100 text-gray-600 hover:text-purple-400 hover:bg-purple-500/10'
                      }`}
                    title="Search & Replace in Title"
                  >
                    ⇄
                  </button>
                </div>
              </th>
              {/* Watchers (WatchCount) header */}
              <th className="px-3 py-3 text-left text-xs uppercase tracking-widest font-semibold whitespace-nowrap">
                <span
                  className={`cursor-pointer select-none hover:text-gray-200 transition-colors ${sortCol === '__watchers__' ? 'text-green-400' : 'text-gray-500'}`}
                  onClick={() => handleSort('__watchers__')}
                  title="Number of people watching this listing"
                >
                  Watchers
                  <SortIndicator col="__watchers__" sortCol={sortCol} sortDir={sortDir} />
                </span>
              </th>
              {/* Specifics headers */}
              {columns.map((col) => (
                <th key={col} className={`px-3 py-3 text-left text-xs uppercase tracking-widest font-semibold whitespace-nowrap ${SPECIFIC_CELL_MAX_WIDTH_CLASS} ${activeValueFilters[col] ? 'bg-amber-500/10' : ''}`}>
                  <div className="flex items-center gap-1 group/hdr">
                    <span
                      className={`cursor-pointer select-none hover:text-gray-200 transition-colors ${sortCol === col ? 'text-green-400' : activeValueFilters[col] ? 'text-amber-300' : 'text-gray-500'}`}
                      onClick={() => handleSort(col)}
                    >
                      {col}
                      <SortIndicator col={col} sortCol={sortCol} sortDir={sortDir} />
                    </span>
                    {isValueFilterCol(col) && (
                      <ValueFilterButton
                        col={col}
                        count={activeValueFilters[col]?.length ?? 0}
                        open={filterMenu?.col === col}
                        onOpen={(rect) => openFilterMenu(col, rect)}
                      />
                    )}
                    <button
                      onClick={(e) => { e.stopPropagation(); openSr(col); }}
                      className={`ml-1 px-1 py-0.5 rounded text-[10px] transition-all select-none ${srCol === col
                        ? 'opacity-100 text-purple-300 bg-purple-500/25 border border-purple-500/40'
                        : 'opacity-0 group-hover/hdr:opacity-100 text-gray-600 hover:text-purple-400 hover:bg-purple-500/10'
                        }`}
                      title={`Search & Replace in ${col}`}
                    >
                      ⇄
                    </button>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        if (confirm(`Clear "${col}" for all ${visibleListings.length.toLocaleString()} loaded listings?`)) {
                          handleClearColumn(col);
                        }
                      }}
                      className="ml-0.5 px-1 py-0.5 rounded text-[10px] transition-all select-none opacity-0 group-hover/hdr:opacity-100 text-gray-600 hover:text-red-400 hover:bg-red-500/10"
                      title={`Clear all values in ${col}`}
                    >
                      🗑
                    </button>
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading
              ? Array.from({ length: 20 }).map((_, i) => <SkeletonRow key={i} cols={PRIORITY_COLS.length} />)
              : visible.map((listing) => {
                const specs = specificMap[listing.itemId];
                const specsLoaded = Array.isArray(specs);
                const specsError = specs === 'error';
                const itemEdits = edits[listing.itemId] || {};
                const submitResult = submitResults[listing.itemId];
                const isItemPending = submitResult === 'pending';

                return (
                  <tr
                    key={listing.itemId}
                    className={`group border-b border-gray-800/50 transition-colors ${isItemPending ? 'opacity-60' : 'hover:bg-gray-800/20'
                      }`}
                  >
                    {/* Selection checkbox — frozen alongside the thumbnail column */}
                    <td className="px-2 py-1.5 w-9 sticky left-0 z-10 bg-gray-950 group-hover:bg-gray-800/20">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(listing.itemId)}
                        onChange={() => toggleSelected(listing.itemId)}
                        className="w-3.5 h-3.5 accent-cyan-500"
                      />
                    </td>

                    {/* Thumbnail — click to enlarge; the lightbox links out to the live listing. Frozen while scrolling right */}
                    <td className="px-2 py-1.5 w-14 sticky left-9 z-10 bg-gray-950 group-hover:bg-gray-800/20">
                      <div className="relative w-10 h-10">
                        <button
                          type="button"
                          onClick={() => listing.pictureUrl && setLightboxListing(listing)}
                          title={listing.pictureUrl ? 'Click to enlarge' : 'No image'}
                          disabled={!listing.pictureUrl}
                          className="block w-10 h-10 rounded overflow-hidden bg-gray-800 border border-gray-800 hover:border-green-500/50 transition-colors shrink-0 disabled:cursor-default disabled:hover:border-gray-800"
                        >
                          {listing.pictureUrl ? (
                            <img
                              src={listing.pictureUrl}
                              alt=""
                              className="w-full h-full object-cover"
                              loading="lazy"
                            />
                          ) : (
                            <span className="w-full h-full flex items-center justify-center text-gray-700 text-[9px]">—</span>
                          )}
                        </button>
                        {/* Per-row submit button — appears on hover when this row has unsaved edits */}
                        {Object.keys(itemEdits).length > 0 && !isItemPending && (
                          <button
                            onClick={() => submitChanges([listing.itemId])}
                            disabled={submitting}
                            title="Submit changes for this listing"
                            className="absolute inset-0 w-10 h-10 rounded flex items-center justify-center bg-amber-500/80 hover:bg-amber-400/90 text-white text-[10px] font-bold opacity-0 group-hover:opacity-100 transition-opacity disabled:cursor-not-allowed"
                          >
                            ↑
                          </button>
                        )}
                        {submitResult === 'success' && (
                          <span className="absolute inset-0 w-10 h-10 rounded flex items-center justify-center bg-green-500/80 text-white text-[11px] font-bold pointer-events-none">
                            ✓
                          </span>
                        )}
                        {submitResult && submitResult !== 'success' && submitResult !== 'pending' && (
                          <span
                            className="absolute inset-0 w-10 h-10 rounded flex items-center justify-center bg-red-500/80 text-white text-[11px] font-bold pointer-events-none"
                            title={String(submitResult)}
                          >
                            ✗
                          </span>
                        )}
                        <button
                          onClick={() => toggleHidden(listing.itemId, !hiddenMap[listing.itemId])}
                          title={
                            hiddenMap[listing.itemId]
                              ? 'Hidden from this page and every check — click to unhide'
                              : 'Hide this listing from the page and every check (Title/Description/Duplicate)'
                          }
                          className={`absolute -top-1 -right-1 w-4 h-4 rounded-full flex items-center justify-center text-[9px] leading-none transition-opacity ${hiddenMap[listing.itemId]
                            ? 'opacity-100 bg-gray-600 text-gray-200'
                            : 'opacity-0 group-hover:opacity-100 bg-gray-800 border border-gray-700 text-gray-400 hover:text-white hover:bg-gray-700'
                            }`}
                        >
                          {hiddenMap[listing.itemId] ? '👁' : '🙈'}
                        </button>
                      </div>
                    </td>

                    {/* Title (editable) */}
                    <td className="px-2 py-1.5 min-w-[260px] max-w-[400px] relative">
                      {(() => {
                        const originalTitle = listing.title;
                        const editedTitle = '__title__' in itemEdits ? itemEdits['__title__'] : originalTitle;
                        const isTitleEdited = '__title__' in itemEdits;
                        const isTitleEditing = editingCell?.itemId === listing.itemId && editingCell?.col === '__title__';
                        return (
                          <EditableCell
                            value={editedTitle}
                            edited={isTitleEdited}
                            isEditing={isTitleEditing}
                            submitResult={isItemPending ? 'pending' : submitResult}
                            onStartEdit={() => !isItemPending && startEdit(listing.itemId, '__title__')}
                            onCommit={(v) => commitEdit(listing.itemId, '__title__', v)}
                            onCancel={cancelEdit}
                            onNavigate={(dir) => navigateCell(listing.itemId, '__title__', dir)}
                          />
                        );
                      })()}
                      {!('__title__' in itemEdits) && titleSyncMismatchIds.has(listing.itemId) && (
                        <span
                          className="absolute top-1.5 right-1.5 w-1.5 h-1.5 bg-teal-400 rounded-full"
                          title="Title doesn't match the generated template — see Title Check"
                        />
                      )}
                      {!('__description__' in itemEdits) && descSyncMismatchIds.has(listing.itemId) && (
                        <span
                          className="absolute bottom-1.5 right-1.5 w-1.5 h-1.5 bg-indigo-400 rounded-full group-hover:opacity-0 transition-opacity pointer-events-none"
                          title="Description doesn't match the generated template — see Description Check"
                        />
                      )}
                      {duplicateItemIds.has(listing.itemId) && (
                        <span
                          className="absolute bottom-1.5 left-1.5 w-1.5 h-1.5 bg-orange-400 rounded-full"
                          title="Possible duplicate listing — see Duplicate Check"
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => toggleTitleLock(listing.itemId, !titleLocked[listing.itemId])}
                        aria-label={
                          titleLocked[listing.itemId]
                            ? 'Unlock title for Title Check'
                            : 'Lock title to exclude from Title Check'
                        }
                        title={
                          titleLocked[listing.itemId]
                            ? 'Title locked — excluded from Title Check. Click to unlock.'
                            : 'Lock this title so Title Check always skips it'
                        }
                        className={`absolute top-1.5 left-1.5 leading-none text-[11px] transition-opacity ${titleLocked[listing.itemId]
                          ? 'opacity-100 text-amber-400'
                          : 'opacity-0 group-hover:opacity-60 hover:!opacity-100 text-gray-600 hover:text-gray-300'
                          }`}
                      >
                        {titleLocked[listing.itemId] ? '🔒' : '🔓'}
                      </button>
                      {listing.itemId in descriptionOkMap && (
                        <button
                          type="button"
                          onClick={() => toggleDescriptionLock(listing.itemId, !descriptionOkMap[listing.itemId])}
                          aria-label={
                            descriptionOkMap[listing.itemId]
                              ? 'Unlock description to include in Description Check'
                              : 'Lock description to exclude from Description Check'
                          }
                          title={
                            descriptionOkMap[listing.itemId]
                              ? 'Description locked/OK — excluded from Description Check (won’t be overwritten). Click to unlock and include in Description Check.'
                              : 'Description flagged in Description Check — click to lock/skip so its description won’t be overwritten'
                          }
                          className={`absolute bottom-1 right-1.5 leading-none text-[10px] px-1 py-0.5 rounded transition-opacity opacity-0 group-hover:opacity-80 hover:!opacity-100 ${descriptionOkMap[listing.itemId]
                            ? 'text-indigo-300 bg-gray-900/90 hover:bg-indigo-500/20'
                            : 'text-amber-300 bg-gray-900/90 hover:bg-amber-500/20'
                            }`}
                        >
                          {descriptionOkMap[listing.itemId] ? '📝🔒' : '📝🔓'}
                        </button>
                      )}
                    </td>

                    {/* Watchers — read-only, not editable (eBay's own live counter) */}
                    {(() => {
                      const stats = statsMap[listing.itemId];
                      if (!stats || stats === 'loading') {
                        return <td className="px-3 py-2"><div className="h-2.5 w-8 bg-gray-800 rounded animate-pulse" /></td>;
                      }
                      if (stats === 'error') {
                        return <td className="px-3 py-2"><span className="text-[10px] text-red-700">err</span></td>;
                      }
                      return (
                        <td className="px-3 py-2 whitespace-nowrap">
                          <span className="text-xs text-gray-300">{stats.watchCount ?? <span className="text-gray-700">—</span>}</span>
                        </td>
                      );
                    })()}

                    {/* Specifics (editable) */}
                    {columns.map((col) => {
                      if (!specsLoaded) {
                        return (
                          <td key={col} className="px-3 py-2">
                            {specs === 'loading' || specs === undefined
                              ? <div className="h-2.5 w-12 bg-gray-800 rounded animate-pulse" />
                              : specsError
                                ? <span className="text-[10px] text-red-700">err</span>
                                : <span className="text-xs text-gray-800">—</span>
                            }
                          </td>
                        );
                      }

                      const originalVal = getSpecificValue(specs as NameValuePair[], col);
                      const editedVal = col in itemEdits ? itemEdits[col] : originalVal;
                      const isEdited = col in itemEdits;
                      const isEditing =
                        editingCell?.itemId === listing.itemId && editingCell?.col === col;

                      return (
                        <td key={col} className={`px-2 py-1.5 ${isEditing ? '' : SPECIFIC_CELL_MAX_WIDTH_CLASS}`}>
                          <EditableCell
                            value={editedVal}
                            edited={isEdited}
                            isEditing={isEditing}
                            truncate
                            submitResult={isItemPending ? 'pending' : submitResult}
                            highlightEmpty={HIGHLIGHT_EMPTY_COLS.has(col)}
                            onStartEdit={() => !isItemPending && startEdit(listing.itemId, col)}
                            onCommit={(v) => commitEdit(listing.itemId, col, v)}
                            onCancel={cancelEdit}
                            onNavigate={(dir) => navigateCell(listing.itemId, col, dir)}
                          />
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
          </tbody>
        </table>

        {/* Reveal-more sentinel */}
        <div ref={sentinelRef} className="h-16 flex items-center justify-center">
          {!loading && visibleCount < sortedFiltered.length && (
            <div className="flex items-center gap-2 text-xs text-gray-500">
              <div className="w-4 h-4 border-2 border-gray-700 border-t-green-500 rounded-full animate-spin" />
              Showing more…
            </div>
          )}
          {!loading && sortedFiltered.length === 0 && !error && (
            <p className="text-xs text-gray-600">No listings found.</p>
          )}
        </div>
      </div>

      {/* ── Image lightbox ── */}
      {lightboxListing && (
        <div
          className="fixed inset-0 bg-black/80 flex items-center justify-center z-50 p-6"
          onClick={() => setLightboxListing(null)}
        >
          {lightboxHasPrev && (
            <button
              onClick={(e) => { e.stopPropagation(); goToLightbox('prev'); }}
              title="Previous listing"
              className="absolute left-4 top-1/2 -translate-y-1/2 w-10 h-10 flex items-center justify-center rounded-full bg-gray-900/80 border border-gray-700 text-gray-300 hover:text-white hover:bg-gray-800 transition text-2xl leading-none z-10"
            >
              ‹
            </button>
          )}
          {lightboxHasNext && (
            <button
              onClick={(e) => { e.stopPropagation(); goToLightbox('next'); }}
              title="Next listing"
              className="absolute right-4 top-1/2 -translate-y-1/2 w-10 h-10 flex items-center justify-center rounded-full bg-gray-900/80 border border-gray-700 text-gray-300 hover:text-white hover:bg-gray-800 transition text-2xl leading-none z-10"
            >
              ›
            </button>
          )}
          <div
            className="bg-gray-900 border border-gray-700 rounded-xl max-w-2xl w-full max-h-[85vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 p-3 border-b border-gray-800 shrink-0">
              <p className="text-xs text-gray-300 truncate">{lightboxListing.title}</p>
              <button
                onClick={() => setLightboxListing(null)}
                className="text-gray-500 hover:text-gray-300 text-lg leading-none shrink-0"
              >
                ×
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-auto flex items-center justify-center bg-black/30 p-4">
              <img
                src={getLargeImageUrl(lightboxListing.pictureUrl || '')}
                alt={lightboxListing.title}
                className="max-w-full max-h-full object-contain"
              />
            </div>
            <div className="flex items-center justify-between gap-3 p-3 border-t border-gray-800 shrink-0">
              <span className="text-xs text-gray-500">Item #{lightboxListing.itemId}</span>
              <a
                href={lightboxListing.url}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1.5 px-3 py-1.5 bg-green-500/15 hover:bg-green-500/25 border border-green-500/40 text-green-300 text-xs rounded-lg transition"
              >
                View listing on eBay ↗
              </a>
            </div>
          </div>
        </div>
      )}

      {/* ── List Similar modal ── */}
      {listSimilarOpen && (
        <div
          className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-6"
          onClick={closeListSimilar}
        >
          <div
            className="bg-gray-900 border border-cyan-500/40 rounded-xl max-w-xl w-full max-h-[85vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 p-4 border-b border-gray-800 shrink-0">
              <h2 className="text-sm font-semibold text-white">
                List Similar — {listSimilarItems.length.toLocaleString()} listing{listSimilarItems.length === 1 ? '' : 's'}
              </h2>
              <button
                onClick={closeListSimilar}
                disabled={listSimilarRunning}
                className="text-gray-500 hover:text-gray-300 text-lg leading-none shrink-0 disabled:opacity-30 disabled:cursor-not-allowed"
              >
                ×
              </button>
            </div>

            <div className="px-4 py-3 border-b border-gray-800 shrink-0">
              <p className="text-xs text-amber-300/90 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">
                ⚠ This creates a brand-new eBay listing for each item below using its current title, description
                and specifics, then ends the original. If eBay blocks the new listing as a duplicate of the
                still-live original, it falls back to ending the original first and retrying — and if that retry
                then fails, the item is left <strong>unlisted with nothing to replace it</strong>, requiring a
                manual relist. New listings may incur eBay insertion fees, and ended listings cannot be restored.
              </p>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-gray-800/70">
              {listSimilarItems.map((item) => {
                const result = listSimilarResults[item.itemId];
                return (
                  <div key={item.itemId} className="flex items-start gap-2.5 px-4 py-2.5 text-xs">
                    <div className="min-w-0 flex-1">
                      <p className="text-gray-300 truncate" title={item.title}>{item.title || <em className="text-gray-600">(no title)</em>}</p>
                      {result?.status === 'success' && result.ended && (
                        <p className="text-green-400/90 mt-0.5">
                          ✓ Created{' '}
                          {result.newItemUrl ? (
                            <a href={result.newItemUrl} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 decoration-green-500/40 hover:decoration-green-300">
                              new listing
                            </a>
                          ) : 'new listing'} · original ended
                        </p>
                      )}
                      {result?.status === 'success' && !result.ended && (
                        <p className="text-amber-400/90 mt-0.5">
                          ⚠{' '}
                          {result.newItemUrl ? (
                            <a href={result.newItemUrl} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 decoration-amber-500/40 hover:decoration-amber-300">
                              New listing
                            </a>
                          ) : 'New listing'} created, but ending the original failed: {result.endError}. End it manually on eBay.
                        </p>
                      )}
                      {result?.status === 'error' && result.ended && (
                        <p className="text-red-300 mt-0.5 font-medium">
                          ‼ Original was ended, but creating the replacement failed: {result.error}. This item is
                          now unlisted — relist it manually.
                        </p>
                      )}
                      {result?.status === 'error' && !result.ended && (
                        <p className="text-red-400/90 mt-0.5">✗ {result.error}</p>
                      )}
                    </div>
                    <span className="shrink-0 mt-0.5">
                      {result?.status === 'pending' && (
                        <div className="w-3 h-3 border border-gray-600 border-t-cyan-400 rounded-full animate-spin" />
                      )}
                      {result?.status === 'success' && result.ended && <span className="text-green-400">✓</span>}
                      {result?.status === 'success' && !result.ended && <span className="text-amber-400">⚠</span>}
                      {result?.status === 'error' && result.ended && <span className="text-red-300">‼</span>}
                      {result?.status === 'error' && !result.ended && <span className="text-red-400">✗</span>}
                    </span>
                  </div>
                );
              })}
            </div>

            <div className="flex items-center justify-end gap-2 p-4 border-t border-gray-800 shrink-0">
              <button
                onClick={closeListSimilar}
                disabled={listSimilarRunning}
                className="px-3 py-1.5 bg-gray-800 hover:bg-gray-700 border border-gray-700 text-gray-300 text-xs rounded-lg transition disabled:opacity-30 disabled:cursor-not-allowed"
              >
                {Object.keys(listSimilarResults).length > 0 ? 'Close' : 'Cancel'}
              </button>
              <button
                onClick={runListSimilar}
                disabled={listSimilarRunning || listSimilarItems.length === 0}
                className="flex items-center gap-2 px-4 py-1.5 bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 hover:border-cyan-400/60 text-cyan-300 text-xs font-semibold rounded-lg transition disabled:opacity-30 disabled:cursor-not-allowed"
              >
                {listSimilarRunning ? (
                  <>
                    <div className="w-3 h-3 border border-gray-500 border-t-cyan-400 rounded-full animate-spin" />
                    Working…
                  </>
                ) : (
                  'Create similar listings & end originals'
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
