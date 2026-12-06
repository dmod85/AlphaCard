// Pure helpers for matching a shipping-label PDF to an ebay_sales row,
// and for the short packing-slip dedupe window. No I/O, so they can be unit tested.

/** Skip reprinting a slip if this order's slip was already sent this recently. */
export const SLIP_DEDUPE_MS = 2 * 60_000;

/** How many recent sales to scan when matching a dropped label (was 80). */
export const LABEL_SALES_SCAN_LIMIT = 2000;

export function compactText(value) {
  return String(value ?? '').replace(/\s+/g, '').toUpperCase();
}

export function alnum(value) {
  return compactText(value).replace(/[^A-Z0-9]/g, '');
}

/** True if the compacted label text contains the key, with or without hyphens/spaces. */
export function containsLabelKey(compact, raw, minLength = 8) {
  const key = compactText(raw);
  const keyA = alnum(raw);
  if (key.length >= minLength && compactText(compact).includes(key)) return true;
  if (keyA.length >= minLength && alnum(compact).includes(keyA)) return true;
  return false;
}

/**
 * 3 = order number or tracking number (len >= 8) appears in the label.
 * 2 = ship-to / buyer name (8+ letters) appears in the label.
 * 0 = no match.
 */
export function scoreSaleAgainstLabel(row, compact) {
  const orderNumber = row?.order_number ?? row?.orderNumber;
  const tracking = row?.tracking_number ?? row?.trackingNumber;
  const name = row?.ship_to_name ?? row?.shipToName ?? row?.buyer ?? '';
  if (orderNumber && containsLabelKey(compact, orderNumber, 8)) return 3;
  if (alnum(tracking).length >= 8 && containsLabelKey(compact, tracking, 8)) return 3;
  const nameLetters = String(name).toUpperCase().replace(/[^A-Z]/g, '');
  if (nameLetters.length >= 8 && compactText(compact).replace(/[^A-Z]/g, '').includes(nameLetters)) return 2;
  return 0;
}

/**
 * Unprinted orders sold this close together, to the exact same ship-to
 * name + street + ZIP, are treated as one combined shipment.
 */
export const COMBINED_SHIPMENT_WINDOW_MS = 72 * 60 * 60_000;

function normalizeText(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Ship-to name + street + 5-digit ZIP, or '' when any part is missing. Same rule as app/lib/repeat-buyer.ts. */
export function shipToKey(row) {
  const name = normalizeText(row?.ship_to_name ?? row?.shipToName);
  const street = normalizeText(row?.ship_to_street1 ?? row?.shipToStreet1);
  const digits = String(row?.ship_to_zip ?? row?.shipToZip ?? '').replace(/\D/g, '');
  const zip = digits.length >= 5 ? digits.slice(0, 5) : '';
  if (!name || !street || !zip) return '';
  return `${name}|${street}|${zip}`;
}

function saleMs(value) {
  const ms = Date.parse(String(value ?? ''));
  return Number.isFinite(ms) ? ms : null;
}

function bySaleDate(a, b) {
  const am = saleMs(a.sale) ?? Infinity;
  const bm = saleMs(b.sale) ?? Infinity;
  if (am !== bm) return am < bm ? -1 : 1;
  return a.orderNumber < b.orderNumber ? -1 : a.orderNumber > b.orderNumber ? 1 : 0;
}

/** One entry per order_number (an order has one ebay_sales row per line item). */
function hitsByOrder(rows, compact) {
  const byOrder = new Map();
  for (const row of rows ?? []) {
    const orderNumber = row?.order_number ?? row?.orderNumber;
    if (!orderNumber) continue;
    const score = scoreSaleAgainstLabel(row, compact);
    const hit = byOrder.get(orderNumber) ?? { orderNumber, score: 0, printed: false, sale: '', addr: '' };
    hit.score = Math.max(hit.score, score);
    hit.printed = hit.printed || Boolean(row.printed_at ?? row.printedAt);
    if (!hit.sale) hit.sale = row.sale_date ?? row.saleDate ?? '';
    if (!hit.addr) hit.addr = shipToKey(row);
    byOrder.set(orderNumber, hit);
  }
  return [...byOrder.values()].filter((hit) => hit.score > 0);
}

function looksCombined(hits, windowMs) {
  const addr = hits[0]?.addr;
  if (!addr || hits.some((hit) => hit.addr !== addr)) return false;
  const times = hits.map((hit) => saleMs(hit.sale));
  if (times.some((ms) => ms === null)) return false;
  return Math.max(...times) - Math.min(...times) <= windowMs;
}

/**
 * Decide which order(s) a printed shipping label belongs to.
 *
 * - Order or tracking number in the label (score 3) always counts, even for an
 *   already-printed order, so a re-dropped label reprints its slip (PR #12).
 *   Several score-3 orders (label lists several orders, or one tracking on
 *   several orders) are one combined shipment.
 * - A name-only hit (score 2) never counts for an order whose slip already
 *   printed: a repeat buyer's new label must not reprint their old order.
 * - Several unprinted name-only orders are a combined shipment only when they
 *   share the exact ship-to name + street + ZIP and were sold within
 *   `combineWindowMs`. Otherwise the result is ambiguous and nothing is guessed.
 *
 * Returns { kind: 'single' | 'combined' | 'ambiguous' | 'none', orders, score, candidates }.
 * `orders` is oldest sale first.
 */
export function resolveLabelMatch(rows, compact, { combineWindowMs = COMBINED_SHIPMENT_WINDOW_MS } = {}) {
  const hits = hitsByOrder(rows, compact);
  const strong = hits.filter((hit) => hit.score >= 3).sort(bySaleDate);
  if (strong.length === 1) return { kind: 'single', orders: [strong[0].orderNumber], score: 3, candidates: [] };
  if (strong.length > 1) {
    return { kind: 'combined', orders: strong.map((hit) => hit.orderNumber), score: 3, candidates: [] };
  }
  const weak = hits.filter((hit) => hit.score === 2 && !hit.printed).sort(bySaleDate);
  if (weak.length === 0) return { kind: 'none', orders: [], score: 0, candidates: [] };
  if (weak.length === 1) return { kind: 'single', orders: [weak[0].orderNumber], score: 2, candidates: [] };
  if (looksCombined(weak, combineWindowMs)) {
    return { kind: 'combined', orders: weak.map((hit) => hit.orderNumber), score: 2, candidates: [] };
  }
  return { kind: 'ambiguous', orders: [], score: 2, candidates: weak.map((hit) => hit.orderNumber) };
}

/** The single matching order_number, or null (combined, ambiguous, or no match). */
export function pickBestLabelMatch(rows, compact) {
  const result = resolveLabelMatch(rows, compact);
  return result.kind === 'single' ? result.orders[0] : null;
}

/**
 * Match a label to order(s). When the best match is name-only (score < 3) or
 * there is no match, sync recent eBay sales first and match again: a new order
 * from a repeat buyer may not be in ebay_sales yet. `match()` returns a
 * resolveLabelMatch result; `refresh()` syncs sales.
 */
export async function resolveLabelOrders({ match, refresh, log = console }) {
  const first = await match();
  if (first.kind !== 'none' && first.score >= 3) return first;
  try {
    await refresh();
  } catch (err) {
    log.error('[label] could not refresh eBay sales:', err?.message || err);
    return { ...first, refreshError: String(err?.message || err) };
  }
  return match();
}

/**
 * What the agent does after a label printed: print one slip, print one
 * combined slip, or send a Discord alert (never a silent skip).
 */
export function planSlipForLabel(result, fileName) {
  if (result?.kind === 'single') return { action: 'print', orders: [...result.orders] };
  if (result?.kind === 'combined') return { action: 'print-combined', orders: [...result.orders] };
  if (result?.kind === 'ambiguous') {
    return {
      action: 'alert',
      reason: `Label ${fileName} printed, but it matches more than one unprinted order (${result.candidates.join(', ')}) `
        + 'that are not one combined shipment. Slip not sent; print the right slip from the Sales page.',
    };
  }
  const refresh = result?.refreshError ? ` eBay sales refresh failed: ${result.refreshError}.` : '';
  return {
    action: 'alert',
    reason: `Label ${fileName} printed, but no unprinted sale matches it.${refresh} Slip not sent; check the label and print the slip from the Sales page.`,
  };
}

export function wasPrintedWithin(printedAt, now, windowMs = SLIP_DEDUPE_MS) {
  if (printedAt == null || printedAt === '') return false;
  const t = typeof printedAt === 'number' ? printedAt
    : printedAt instanceof Date ? printedAt.getTime()
    : Date.parse(String(printedAt));
  if (!Number.isFinite(t)) return false;
  const age = now - t;
  return age >= 0 && age < windowMs;
}

/** 12-digit eBay order id as 12-34567-89012, or null. */
export function formatEbayOrderNumber(raw) {
  const d = String(raw || '').replace(/\D/g, '');
  if (d.length === 12) return `${d.slice(0, 2)}-${d.slice(2, 7)}-${d.slice(7)}`;
  return null;
}

/**
 * Conservative keys to look up directly in ebay_sales (in addition to a recent
 * scan), so an older already-printed order is still found.
 */
export function extractLabelKeys(compact) {
  const text = compactText(compact);
  const orderNumbers = new Set();
  for (const m of text.match(/\d{2}-\d{5}-\d{5}/g) || []) orderNumbers.add(m);
  const trackings = new Set();
  const textA = alnum(text);
  for (const m of textA.match(/1Z[A-Z0-9]{16}/g) || []) trackings.add(m);
  // Take 20–22 digit runs, and the prefix/suffix of a longer run (a USPS
  // tracking often sits next to the 12-digit order number in the filename).
  for (const run of textA.match(/\d{20,}/g) || []) {
    if (run.length <= 22) trackings.add(run);
    else {
      for (const n of [20, 21, 22]) {
        trackings.add(run.slice(0, n));
        trackings.add(run.slice(-n));
      }
    }
  }
  return { orderNumbers: [...orderNumbers], trackings: [...trackings] };
}
