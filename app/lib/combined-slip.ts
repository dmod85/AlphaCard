// Combined shipment: one packing slip for several orders that ship in one
// package (same buyer / ship-to, one label). Pure, so it is unit-testable and
// the local print script can use it. No 'server-only' and no Supabase here.
import type { PackingSlipOrder } from '@/app/lib/packing-slip';

/** The ebay_sales columns a combined slip reads (one row per line item). */
export interface CombinedSlipRow {
  order_number: string;
  sales_record_number: string | null;
  sale_date: string | null;
  buyer: string | null;
  ship_to_name: string | null;
  ship_to_street1: string | null;
  ship_to_street2: string | null;
  ship_to_city: string | null;
  ship_to_state: string | null;
  ship_to_zip: string | null;
  ship_to_country: string | null;
  shipping_service: string | null;
  order_subtotal: number | string | null;
  order_shipping_cost: number | string | null;
  order_tax: number | string | null;
  order_total: number | string | null;
  item_title: string;
  sku: string | null;
  ebay_item_id: string | null;
  quantity_sold: number | string | null;
  sold_for: number | string | null;
  picture_url: string | null;
}

function num(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function saleMs(value: string | null | undefined): number {
  const ms = value ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : Number.POSITIVE_INFINITY;
}

/** Rows grouped by order_number, oldest sale first; line rows keep their order. */
export function groupRowsByOrder<T extends Pick<CombinedSlipRow, 'order_number' | 'sale_date'>>(rows: readonly T[]): T[][] {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const list = groups.get(row.order_number) ?? [];
    list.push(row);
    groups.set(row.order_number, list);
  }
  return Array.from(groups.values()).sort((a, b) => {
    const d = saleMs(a[0].sale_date) - saleMs(b[0].sale_date);
    if (d !== 0) return d;
    return a[0].order_number < b[0].order_number ? -1 : a[0].order_number > b[0].order_number ? 1 : 0;
  });
}

/** Sum one order-level amount per order (order fields repeat on every line row). Null if no order has it. */
function sumPerOrder(groups: CombinedSlipRow[][], field: keyof CombinedSlipRow): number | null {
  let total: number | null = null;
  for (const group of groups) {
    const value = num(group[0][field]);
    if (value === null) continue;
    total = (total ?? 0) + value;
  }
  return total === null ? null : Math.round(total * 100) / 100;
}

/**
 * The row to use for the repeat-buyer lookup: the newest order. The other
 * orders in the shipment were sold earlier, so they count as prior orders
 * and the slip keeps the repeat-buyer badge.
 */
export function repeatLookupRow<T extends Pick<CombinedSlipRow, 'order_number' | 'sale_date'>>(rows: readonly T[]): T {
  const groups = groupRowsByOrder(rows);
  if (!groups.length) throw new Error('No sales rows to build a packing slip');
  return groups[groups.length - 1][0];
}

/** One packing slip listing every order number and each order's items. */
export function buildCombinedSlipOrder(
  rows: readonly CombinedSlipRow[],
  store: { storeName?: string | null; storeUrl?: string | null },
): PackingSlipOrder & { orderNumbers: string[] } {
  const groups = groupRowsByOrder(rows);
  if (!groups.length) throw new Error('No sales rows to build a packing slip');
  const first = groups[0][0];
  const orderNumbers = groups.map((group) => group[0].order_number);
  const records = Array.from(new Set(groups.map((g) => g[0].sales_record_number).filter((v): v is string => !!v)));
  return {
    orderNumber: orderNumbers.join(', '),
    orderNumbers,
    salesRecordNumber: records.length ? records.join(', ') : null,
    saleDate: first.sale_date,
    buyer: groups.map((g) => g[0].buyer).find((b) => !!b) ?? null,
    shipTo: {
      name: first.ship_to_name,
      street1: first.ship_to_street1,
      street2: first.ship_to_street2,
      city: first.ship_to_city,
      state: first.ship_to_state,
      zip: first.ship_to_zip,
      country: first.ship_to_country,
    },
    shippingService: first.shipping_service,
    subtotal: sumPerOrder(groups, 'order_subtotal'),
    shippingCost: sumPerOrder(groups, 'order_shipping_cost'),
    tax: sumPerOrder(groups, 'order_tax'),
    total: sumPerOrder(groups, 'order_total'),
    items: groups.flatMap((group) =>
      group.map((row) => ({
        orderNumber: row.order_number,
        title: row.item_title,
        sku: row.sku,
        ebayItemId: row.ebay_item_id,
        quantity: num(row.quantity_sold) ?? 1,
        soldFor: num(row.sold_for) ?? 0,
        pictureUrl: row.picture_url,
      })),
    ),
    storeName: store.storeName?.trim() || 'Packing Slip',
    storeUrl: store.storeUrl?.trim() || null,
  };
}
