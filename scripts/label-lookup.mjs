// Loads the ebay_sales rows a dropped shipping label is matched against.
//
// Before: every label ran the 2,000-row scan (about 1,450 buffers) and then the
// keyed order/tracking lookups. Now the keyed lookups run first, widened to the
// key shapes labels actually carry (unhyphenated order numbers, eBay Standard
// Envelope trackings). The scan runs only when the direct rows cannot be proven
// to give the same resolveLabelMatch result as scan + keyed lookups.

import {
  alnum,
  compactText,
  extractLabelKeys,
  LABEL_SALES_SCAN_LIMIT,
  formatEbayOrderNumber,
  resolveLabelMatch,
  scoreSaleAgainstLabel,
} from './label-match.mjs';

/** Merge keyed rows and scan rows, keyed first, de-duplicated per order + tracking (as before). */
export function mergeLabelRows(keyed, scanned) {
  const seen = new Set();
  const rows = [];
  for (const row of [...(keyed ?? []), ...(scanned ?? [])]) {
    const id = `${row.order_number}|${row.tracking_number || ''}`;
    if (seen.has(id)) continue;
    seen.add(id);
    rows.push(row);
  }
  return rows;
}

/** eBay Standard Envelope tracking, e.g. ESUS + 9 digits (stored as 4 letters + 9 digits). */
const ENVELOPE_TRACKING = /[A-Z]{4}\d{9}/g;

/**
 * Keys for the direct lookup: everything extractLabelKeys finds, plus
 * unhyphenated 12-digit order numbers and envelope trackings.
 */
export function extractDirectLookupKeys(compact) {
  const legacy = extractLabelKeys(compact);
  const orderNumbers = new Set(legacy.orderNumbers);
  const trackings = new Set(legacy.trackings);
  const text = compactText(compact);
  const textA = alnum(text);

  for (const m of text.match(/\d{12}-\d{14}/g) || []) orderNumbers.add(m);

  // 12-digit windows of every digit run: an order number can sit right next to
  // a numeric tracking number once spaces are removed.
  for (const run of textA.match(/\d{12,}/g) || []) {
    for (let i = 0; i + 12 <= run.length; i++) {
      const part = run.slice(i, i + 12);
      orderNumbers.add(formatEbayOrderNumber(part));
      trackings.add(part);
    }
  }
  for (const m of textA.match(ENVELOPE_TRACKING) || []) trackings.add(m);

  return { orderNumbers: [...orderNumbers], trackings: [...trackings] };
}

function legacyReachable(row, legacy) {
  if (row?.order_number && legacy.orderNumbers.includes(row.order_number)) return true;
  if (row?.tracking_number && legacy.trackings.includes(row.tracking_number)) return true;
  return false;
}

async function fetchByKeys(keys, byOrders, byTrackings) {
  const rows = [];
  if (keys.orderNumbers.length) rows.push(...((await byOrders(keys.orderNumbers)) ?? []));
  if (keys.trackings.length) rows.push(...((await byTrackings(keys.trackings)) ?? []));
  return rows;
}

/**
 * Rows for resolveLabelMatch. Fetchers:
 * - scan(): latest LABEL_SALES_SCAN_LIMIT sales, sale_date desc
 * - byOrders(list), byTrackings(list): keyed lookups
 * - salesCount(): number of ebay_sales rows
 */
export async function loadLabelMatchRows({ compact, scan, byOrders, byTrackings, salesCount }) {
  const directKeys = extractDirectLookupKeys(compact);
  const direct = mergeLabelRows(await fetchByKeys(directKeys, byOrders, byTrackings), []);
  const directResult = resolveLabelMatch(direct, compact);

  if (
    directResult.score >= 3
    && (directResult.kind === 'single' || directResult.kind === 'combined')
  ) {
    const legacy = extractLabelKeys(compact);
    const extra = direct.filter((row) => scoreSaleAgainstLabel(row, compact) >= 3 && !legacyReachable(row, legacy));
    let usable = true;
    if (extra.length) {
      // Expanded keys can reach sales older than the scan. That only changes
      // the result once ebay_sales has more rows than the scan limit.
      const count = await salesCount();
      usable = Number.isFinite(count) && count <= LABEL_SALES_SCAN_LIMIT;
    }
    if (usable) return direct;
  }

  const scanned = await scan();
  const keyed = await fetchByKeys(extractLabelKeys(compact), byOrders, byTrackings);
  return mergeLabelRows(keyed, scanned);
}
