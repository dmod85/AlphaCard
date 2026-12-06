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
 * Best matching order_number, or null. Already-printed slips are not excluded
 * here — the agent decides whether to reprint with wasPrintedWithin().
 */
export function pickBestLabelMatch(rows, compact) {
  const hits = [];
  for (const row of rows ?? []) {
    const score = scoreSaleAgainstLabel(row, compact);
    if (!score) continue;
    hits.push({
      orderNumber: row.order_number ?? row.orderNumber,
      score,
      sale: row.sale_date ?? row.saleDate ?? '',
    });
  }
  hits.sort((a, b) => b.score - a.score || (a.sale < b.sale ? 1 : -1));
  return hits[0]?.orderNumber ?? null;
}

/**
 * Decide which order(s) a label belongs to.
 * Returns { kind: 'single' | 'none', orders, score }.
 */
export function resolveLabelMatch(rows, compact) {
  const best = pickBestLabelMatch(rows, compact);
  if (!best) return { kind: 'none', orders: [], score: 0 };
  let score = 0;
  for (const row of rows ?? []) {
    if ((row.order_number ?? row.orderNumber) === best) score = Math.max(score, scoreSaleAgainstLabel(row, compact));
  }
  return { kind: 'single', orders: [best], score };
}

/**
 * Match a label, refreshing recent eBay sales first when nothing matched.
 * `match()` returns a resolveLabelMatch result; `refresh()` syncs sales.
 */
export async function resolveLabelOrders({ match, refresh, log = console }) {
  const first = await match();
  if (first.kind !== 'none') return first;
  try {
    await refresh();
  } catch (err) {
    log.error('[label] could not refresh eBay sales:', err?.message || err);
    return { ...first, refreshError: String(err?.message || err) };
  }
  return match();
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
