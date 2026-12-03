// Repeat-buyer detection for the packing slip.
//
// A "repeat buyer" is someone who has ordered from the store before. We
// identify the buyer by their eBay username (ebay_sales.buyer, the order's
// Buyer/UserID). Rows with no username fall back to ship-to name + street
// number/name + 5-digit ZIP. Orders are counted by distinct order_number
// (an order has one ebay_sales row per line item).
//
// This file is deliberately free of 'server-only' and Supabase imports so the
// counting logic is unit-testable and the local print scripts can use it.

/** Columns the lookup needs. Keep this list short: no select('*'). */
export const REPEAT_BUYER_COLUMNS =
  'order_number, sale_date, buyer, ship_to_name, ship_to_street1, ship_to_zip, exclude_from_stats';

/** Upper bound on line-item rows read for one buyer. */
export const REPEAT_BUYER_ROW_LIMIT = 500;

export interface RepeatBuyerRow {
  order_number: string;
  sale_date?: string | null;
  buyer?: string | null;
  ship_to_name?: string | null;
  ship_to_street1?: string | null;
  ship_to_zip?: string | null;
  /** Sales the owner hid from stats (tests, adjustments); never counted. */
  exclude_from_stats?: boolean | null;
}

export type RepeatBuyerMatch = 'buyer' | 'address';

export interface RepeatBuyerInfo {
  /** Total orders from this buyer including the current one (1 = first-time). */
  orderCount: number;
  /** Which identifier produced the match. */
  matchedBy: RepeatBuyerMatch;
}

/** eBay usernames are case-insensitive. */
export function normalizeBuyerId(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

/** Lowercase, drop punctuation, collapse whitespace. */
export function normalizeText(value: string | null | undefined): string {
  return (value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** First five digits of a ZIP so "46201" and "46201-1234" match. */
export function normalizeZip(value: string | null | undefined): string {
  const digits = (value ?? '').replace(/\D/g, '');
  return digits.length >= 5 ? digits.slice(0, 5) : digits;
}

/** Name + street + ZIP key, or '' when too little is known to trust. */
export function addressKey(row: RepeatBuyerRow): string {
  const name = normalizeText(row.ship_to_name);
  const street = normalizeText(row.ship_to_street1);
  const zip = normalizeZip(row.ship_to_zip);
  if (!name || !street || zip.length < 5) return '';
  return `${name}|${street}|${zip}`;
}

function toMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Count this buyer's orders. `current` is any line row of the order being
 * printed; `candidates` are rows that may belong to the same buyer (it is fine
 * if they include other buyers or the current order's own rows).
 *
 * Counts distinct prior orders: not the current order, not excluded from
 * stats, and dated before the current order (so reprinting an old order does
 * not claim later orders as history). Returns null when the buyer cannot be
 * identified at all.
 */
export function countRepeatBuyerOrders(
  current: RepeatBuyerRow,
  candidates: readonly RepeatBuyerRow[]
): RepeatBuyerInfo | null {
  const buyerId = normalizeBuyerId(current.buyer);
  const curKey = addressKey(current);
  let matchedBy: RepeatBuyerMatch;
  if (buyerId) matchedBy = 'buyer';
  else if (curKey) matchedBy = 'address';
  else return null;

  const currentMs = toMs(current.sale_date);
  const prior = new Set<string>();
  for (const row of candidates) {
    if (!row.order_number || row.order_number === current.order_number) continue;
    if (row.exclude_from_stats) continue;
    const same =
      matchedBy === 'buyer'
        ? normalizeBuyerId(row.buyer) === buyerId
        : addressKey(row) === curKey;
    if (!same) continue;
    const ms = toMs(row.sale_date);
    if (currentMs !== null && ms !== null && ms >= currentMs) continue;
    prior.add(row.order_number);
  }
  return { orderCount: prior.size + 1, matchedBy };
}

/** Minimal slice of the Supabase client this lookup uses. */
interface QueryResult {
  data: RepeatBuyerRow[] | null;
  error: { code?: string; message?: string } | null;
}
export interface RepeatBuyerClient {
  from(table: 'ebay_sales'): {
    select(columns: string): {
      eq(column: string, value: string): {
        limit(n: number): PromiseLike<QueryResult>;
      };
    };
  };
}

/**
 * One filtered query per slip generation (no polling). Looks up by eBay
 * username, or by ship-to name when there is no username, then counts in JS.
 * Never throws: on any error the slip simply prints without the badge.
 */
export async function fetchRepeatBuyerInfo(
  client: RepeatBuyerClient,
  current: RepeatBuyerRow
): Promise<RepeatBuyerInfo | null> {
  try {
    const buyer = (current.buyer ?? '').trim();
    const name = (current.ship_to_name ?? '').trim();
    let column: string;
    let value: string;
    if (buyer) {
      column = 'buyer';
      value = buyer;
    } else if (name && addressKey(current)) {
      column = 'ship_to_name';
      value = name;
    } else {
      return null;
    }

    const run = (columns: string) =>
      client.from('ebay_sales').select(columns).eq(column, value).limit(REPEAT_BUYER_ROW_LIMIT);

    let { data, error } = await run(REPEAT_BUYER_COLUMNS);
    if (error && (error.code === '42703' || /exclude_from_stats/i.test(error.message ?? ''))) {
      // exclude_from_stats migration not applied yet: retry without it.
      ({ data, error } = await run(REPEAT_BUYER_COLUMNS.replace(', exclude_from_stats', '')));
    }
    if (error) {
      console.error('[repeat-buyer] lookup failed:', error.message);
      return null;
    }
    return countRepeatBuyerOrders(current, data ?? []);
  } catch (err: any) {
    console.error('[repeat-buyer] lookup failed:', err?.message ?? err);
    return null;
  }
}

/** Badge/thank-you copy. */
export function repeatBuyerLabel(orderCount: number): { badge: string; detail: string } {
  return { badge: 'REPEAT BUYER', detail: `(${orderCount} orders)` };
}
