// Shared CFO Dashboard calculations — mirrors Sports Card CFO Profit & Pool Ledger.
// Safe to import from client or server.

import { DEFAULT_PNL_SETTINGS, estimateEbayFee, roundMoney, type PnlSettings } from './pnl';
import { orderHeadIds } from './order-costs';

export const CFO_ACQ_TYPES = ['Box Rip', 'Lot', 'Single', 'Grading'] as const;
export type CfoAcqType = (typeof CFO_ACQ_TYPES)[number];

export const CFO_SUPPLY_CATEGORIES = [
  'Sleeves',
  'Toploaders',
  'Team Bags',
  'Ding Defenders',
  'Envelopes',
  'Bubble Mailers',
  'Thermal Labels',
  'Tape',
  'Store Fees',
] as const;
export type CfoSupplyCategory = (typeof CFO_SUPPLY_CATEGORIES)[number];

export const POOL_TYPES = [
  'Player Pool',
  'Box Product',
  'Card Lot',
  'Personal Collection',
  'Consignment',
  'Unassigned',
] as const;
export type PoolType = (typeof POOL_TYPES)[number];

export const SUPPLY_FLOOR_REFERENCE = [
  {
    service: 'eBay Standard Envelope (ESE)',
    floorCost: 0.3,
    breakdown: 'Penny sleeve + toploader/card saver + team bag + #10 envelope + thermal label',
  },
  {
    service: 'USPS Ground Advantage (BMWT)',
    floorCost: 0.75,
    breakdown: 'Penny sleeve + toploader + team bag + ding defenders + 6x9 bubble mailer + tape + thermal label',
  },
] as const;

export type PoolStatus = 'House Money' | 'Recovering' | 'No Sales Yet' | 'No Cost Basis';

// ─── Raw DB Input Shapes ─────────────────────────────────────────────────────

export interface RawSaleRow {
  id: string;
  order_number: string;
  sales_record_number?: string | null;
  ebay_item_id?: string | null;
  item_title: string;
  sku?: string | null;
  sale_date?: string | null;
  quantity_sold?: number | null;
  sold_for: number | string;
  order_shipping_cost?: number | string | null;
  order_subtotal?: number | string | null;
  order_total?: number | string | null;
  ebay_fee?: number | string | null;
  advertising_fee?: number | string | null;
  shipping_cost?: number | string | null;
  refund_amount?: number | string | null;
  exclude_from_stats?: boolean | null;
  cfo_notes?: string | null;
}

export interface RawPurchaseRow {
  id: string;
  purchase_date: string;
  year?: number | null;
  brand?: string | null;
  series?: string | null;
  sport?: string | null;
  team?: string | null;
  box_size?: string | null;
  cost: number | string;
  quantity?: number | null;
  sku?: string | null;
  bought_from?: string | null;
  notes?: string | null;
  cfo_acq_type?: string | null;
  cfo_description?: string | null;
}

export interface RawSupplyRow {
  id: string;
  purchase_date: string;
  category: CfoSupplyCategory;
  item_description: string;
  vendor?: string | null;
  qty: number | string;
  unit_cost: number | string;
  notes?: string | null;
}

export interface RawPoolMetaRow {
  pool_sku: string;
  pool_type?: PoolType | null;
  notes?: string | null;
}

// ─── Computed Ledger Row Shapes ──────────────────────────────────────────────

export interface CfoTransactionRow {
  id: string;
  saleDate: string; // YYYY-MM-DD (ET)
  month: string; // YYYY-MM (ET)
  orderNumber: string;
  salesRecordNumber: string;
  itemId: string;
  title: string;
  rawSku: string;
  poolSku: string;
  qty: number;
  grossSale: number;
  buyerShipping: number; // Counted once per order (on head line)
  storedBuyerShipping: number;
  finalValueFee: number;
  adFee: number | null;
  shippingLabel: number | null;
  refunds: number;
  netAmount: number;
  excludedFromStats: boolean;
  isConsignment: boolean;
  isOrderHead: boolean;
  hasOverstatedShipping: boolean;
  overstatedShippingDelta: number;
  isEstimatedFvf: boolean;
  autoNotes: string;
  customNotes: string;
  notes: string;
}

export interface CfoAcquisitionRow {
  id: string;
  date: string; // YYYY-MM-DD
  month: string; // YYYY-MM
  poolSku: string;
  type: CfoAcqType | '';
  isExplicitType: boolean;
  vendor: string;
  description: string;
  qty: number;
  totalCost: number;
  unitCost: number;
  rawBoxSize: string;
  typeNote: string;
  notes: string;
}

export interface CfoSupplyLedgerRow {
  id: string;
  date: string;
  month: string;
  category: CfoSupplyCategory;
  description: string;
  vendor: string;
  qty: number;
  unitCost: number;
  totalCost: number;
  notes: string;
}

export interface CfoPoolMasterRow {
  poolSku: string;
  poolType: PoolType;
  acqRows: number;
  salesLines: number;
  autoNotes: string;
  customNotes: string;
  notes: string;
}

export interface CfoPoolRoiRow {
  poolSku: string;
  poolType: PoolType;
  acqCost: number;
  unitsAcquired: number;
  avgUnitCost: number | null;
  salesLines: number;
  unitsSold: number;
  grossSales: number;
  netEbayPayouts: number;
  poolCashProfit: number;
  roiPct: number | null;
  status: PoolStatus;
}

export interface CfoAcqTypeSummaryRow {
  type: CfoAcqType | 'Unmapped' | 'Total';
  rowCount: number;
  totalCost: number;
}

export interface CfoSupplyCategorySummaryRow {
  category: CfoSupplyCategory | 'Total';
  rowCount: number;
  totalSpend: number;
}

export interface CfoMonthlyPoint {
  month: string;
  netPayouts: number;
  acquisitions: number;
  supplies: number;
  netCashFlow: number;
}

export interface CfoDataQualityFlags {
  combinedOverstatedOrders: number;
  overstatedShippingTotal: number;
  blankAdFeeLines: number;
  blankLabelLines: number;
  estimatedFvfLines: number;
  excludedSalesLines: number;
  excludedSalesGross: number;
  consignmentLines: number;
  consignmentGross: number;
  unmappedAcqRows: number;
  unmappedAcqCost: number;
  refundedLines: number;
  refundsTotal: number;
}

export interface CfoLedgerModel {
  summary: {
    totalNetEbayPayouts: number;
    totalGrossSales: number;
    totalBuyerShipping: number;
    totalFinalValueFees: number;
    totalAdFees: number;
    totalShippingLabels: number;
    totalRefunds: number;
    totalAcquisitions: number;
    totalSupplies: number;
    actualNetCashProfit: number;
    netProfitMarginPct: number | null;
    orderCount: number;
    transactionCount: number;
    acquisitionCount: number;
    supplyCount: number;
    poolCount: number;
  };
  flags: CfoDataQualityFlags;
  poolsRoi: CfoPoolRoiRow[];
  poolsMaster: CfoPoolMasterRow[];
  transactions: CfoTransactionRow[];
  acquisitions: CfoAcquisitionRow[];
  acqTypeSummary: CfoAcqTypeSummaryRow[];
  supplies: CfoSupplyLedgerRow[];
  supplyCategorySummary: CfoSupplyCategorySummaryRow[];
  monthlySeries: CfoMonthlyPoint[];
  availableMonths: string[];
  availableYears: string[];
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function nullableNum(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Format an ISO timestamp or YYYY-MM-DD date string into YYYY-MM-DD in America/New_York (ET). */
export function formatDateET(raw: string | null | undefined): string {
  if (!raw) return '';
  const trimmed = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const d = new Date(trimmed);
  if (Number.isNaN(d.getTime())) return trimmed.slice(0, 10);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const y = parts.find((p) => p.type === 'year')?.value ?? '';
  const m = parts.find((p) => p.type === 'month')?.value ?? '';
  const day = parts.find((p) => p.type === 'day')?.value ?? '';
  return y && m && day ? `${y}-${m}-${day}` : trimmed.slice(0, 10);
}

export function normalizePoolSku(sku: string | null | undefined): string {
  const trimmed = String(sku ?? '').trim();
  return trimmed.length > 0 ? trimmed : 'UNASSIGNED';
}

export function isConsignmentSku(sku: string): boolean {
  return /^JE[_-]/i.test(sku) || /\bconsign/i.test(sku);
}

export function classifyPoolType(
  poolSku: string,
  acqs: CfoAcquisitionRow[],
  sales: CfoTransactionRow[],
  override?: PoolType | null
): PoolType {
  if (override && (POOL_TYPES as readonly string[]).includes(override)) return override;
  if (poolSku === 'UNASSIGNED') return 'Unassigned';
  if (isConsignmentSku(poolSku) || sales.some((s) => s.isConsignment)) return 'Consignment';
  if (/^PC[_-]|PERSONAL/i.test(poolSku)) return 'Personal Collection';
  if (/_LOT$/i.test(poolSku) || /LOT$/i.test(poolSku)) {
    const prefix = poolSku.replace(/[_-]?LOT$/i, '');
    if (prefix.length > 0 && !/^\d{4}/.test(prefix)) return 'Player Pool';
    return 'Card Lot';
  }
  const hasBox = acqs.some((a) => a.type === 'Box Rip');
  if (hasBox || /^\d{4}[-_]/.test(poolSku)) return 'Box Product';
  if (acqs.some((a) => a.type === 'Lot')) return 'Card Lot';
  return 'Player Pool';
}

export function classifyAcquisitionType(row: RawPurchaseRow): {
  type: CfoAcqType | '';
  isExplicit: boolean;
  typeNote: string;
} {
  const explicit = String(row.cfo_acq_type ?? '').trim();
  if ((CFO_ACQ_TYPES as readonly string[]).includes(explicit)) {
    return {
      type: explicit as CfoAcqType,
      isExplicit: true,
      typeNote: 'Manual CFO override',
    };
  }

  const boxSize = String(row.box_size ?? '').trim();
  const notes = String(row.notes ?? '').trim();
  const sku = String(row.sku ?? '').trim();

  if (/\b(psa|bgs|sgc|cgc|grading|grade fee)\b/i.test(boxSize) || /\bgrading fee\b/i.test(notes)) {
    return { type: 'Grading', isExplicit: false, typeNote: 'Auto: Grading' };
  }

  if (/\bbreak\b/i.test(boxSize) || /\bgroup break\b/i.test(notes)) {
    return { type: 'Box Rip', isExplicit: false, typeNote: 'Group break -> Box Rip' };
  }

  if (
    /\b(blaster|hobby|mega|retail|hanger|value|cello|fat pack|pack|box|tin|case|monster|collector|super box|deluxe)\b/i.test(
      boxSize
    )
  ) {
    return { type: 'Box Rip', isExplicit: false, typeNote: `Auto from box_size: ${boxSize}` };
  }

  if (/\blot\b/i.test(boxSize) || /\bbulk\b/i.test(boxSize) || /_lot$/i.test(sku)) {
    return { type: 'Lot', isExplicit: false, typeNote: boxSize ? `Auto from box_size: ${boxSize}` : 'Auto from SKU' };
  }

  if (/\b(single|raw|slab|card)\b/i.test(boxSize)) {
    return { type: 'Single', isExplicit: false, typeNote: `Auto from box_size: ${boxSize}` };
  }

  return {
    type: '',
    isExplicit: false,
    typeNote: boxSize ? `Unmapped box_size "${boxSize}" — select Type` : 'Blank box_size — select Type',
  };
}

function buildDescription(row: RawPurchaseRow): string {
  const explicit = String(row.cfo_description ?? '').trim();
  if (explicit) return explicit;
  const parts = [row.year ? String(row.year) : '', row.brand, row.series, row.sport, row.team]
    .map((p) => String(p ?? '').trim())
    .filter(Boolean);
  return parts.length > 0 ? parts.join(' ') : normalizePoolSku(row.sku);
}

// ─── Main Ledger Builder ─────────────────────────────────────────────────────

export interface BuildLedgerOptions {
  settings?: PnlSettings;
  includeExcludedAndConsignment?: boolean;
  yearFilter?: string;
  monthFilter?: string;
  poolMeta?: RawPoolMetaRow[];
}

export function buildCfoLedger(
  rawSales: RawSaleRow[],
  rawPurchases: RawPurchaseRow[],
  rawSupplies: RawSupplyRow[],
  options: BuildLedgerOptions = {}
): CfoLedgerModel {
  const settings = options.settings ?? DEFAULT_PNL_SETTINGS;
  const includeExcluded = options.includeExcludedAndConsignment ?? true;
  const yearFilter = options.yearFilter ?? 'ALL';
  const monthFilter = options.monthFilter ?? 'ALL';

  const poolMetaMap = new Map<string, RawPoolMetaRow>();
  for (const pm of options.poolMeta ?? []) {
    if (pm.pool_sku) poolMetaMap.set(pm.pool_sku, pm);
  }

  const headMap = orderHeadIds(
    rawSales.map((s) => ({
      id: s.id,
      order_number: s.order_number,
      shipping_cost: nullableNum(s.shipping_cost),
      sale_date: s.sale_date ?? null,
    }))
  );

  const orderLineCounts = new Map<string, number>();
  for (const s of rawSales) {
    orderLineCounts.set(s.order_number, (orderLineCounts.get(s.order_number) ?? 0) + 1);
  }

  const allMonthsSet = new Set<string>();
  const allYearsSet = new Set<string>();

  const matchesPeriod = (month: string) => {
    if (!month) return yearFilter === 'ALL' && monthFilter === 'ALL';
    if (monthFilter !== 'ALL' && month !== monthFilter) return false;
    if (yearFilter !== 'ALL' && !month.startsWith(`${yearFilter}-`)) return false;
    return true;
  };

  // 1. Build eBay_Transactions rows
  const transactions: CfoTransactionRow[] = [];
  for (const s of rawSales) {
    const saleDate = formatDateET(s.sale_date);
    const month = saleDate.slice(0, 7);
    if (month) {
      allMonthsSet.add(month);
      allYearsSet.add(month.slice(0, 4));
    }
    if (!matchesPeriod(month)) continue;

    const rawSku = String(s.sku ?? '');
    const poolSku = normalizePoolSku(s.sku);
    const isOrderHead = headMap.get(s.order_number) === s.id;
    const isCombined = (orderLineCounts.get(s.order_number) ?? 1) > 1;
    const grossSale = roundMoney(num(s.sold_for));
    const storedBuyerShipping = roundMoney(num(s.order_shipping_cost));
    const buyerShipping = isOrderHead ? storedBuyerShipping : 0;

    let hasOverstatedShipping = false;
    let overstatedShippingDelta = 0;
    if (isOrderHead && isCombined && buyerShipping > 0) {
      const orderTotal = nullableNum(s.order_total);
      const orderSubtotal = nullableNum(s.order_subtotal);
      if (orderTotal != null && orderSubtotal != null) {
        const impliedMaxShip = roundMoney(Math.max(orderTotal - orderSubtotal, 0));
        if (buyerShipping > impliedMaxShip + 0.01) {
          hasOverstatedShipping = true;
          overstatedShippingDelta = roundMoney(buyerShipping - impliedMaxShip);
        }
      }
    }

    const rawFvf = nullableNum(s.ebay_fee);
    const estItemOnly = estimateEbayFee(grossSale, settings);
    const estWithShip = estimateEbayFee(grossSale + buyerShipping, settings);
    const finalValueFee = rawFvf != null ? roundMoney(rawFvf) : estWithShip;
    const isEstimatedFvf =
      rawFvf == null ||
      Math.abs(finalValueFee - estItemOnly) < 0.015 ||
      Math.abs(finalValueFee - estWithShip) < 0.015;

    const adFee = nullableNum(s.advertising_fee);
    const shippingLabel = nullableNum(s.shipping_cost);
    const refunds = roundMoney(num(s.refund_amount));
    const excludedFromStats = Boolean(s.exclude_from_stats);
    const isConsignment = isConsignmentSku(poolSku);

    const netAmount = roundMoney(
      grossSale + buyerShipping - finalValueFee - (adFee ?? 0) - (shippingLabel ?? 0) - refunds
    );

    const noteParts: string[] = [];
    if (hasOverstatedShipping) {
      noteParts.push(`Combined order: stored shipping overstated by ~$${overstatedShippingDelta.toFixed(2)}`);
    }
    if (isEstimatedFvf) noteParts.push('Est. FVF (13.25%+$0.30)');
    if (adFee == null) noteParts.push('Ad fee pending');
    if (shippingLabel == null) noteParts.push('Label pending');
    if (excludedFromStats) noteParts.push('Excluded from stats');
    if (isConsignment) noteParts.push('JE Consignment');
    if (refunds > 0) noteParts.push(`Refund -$${refunds.toFixed(2)}`);

    const autoNotes = noteParts.join(' · ');
    const customNotes = String(s.cfo_notes ?? '').trim();

    transactions.push({
      id: s.id,
      saleDate,
      month,
      orderNumber: s.order_number,
      salesRecordNumber: String(s.sales_record_number ?? ''),
      itemId: String(s.ebay_item_id ?? ''),
      title: s.item_title,
      rawSku,
      poolSku,
      qty: Math.max(Math.round(num(s.quantity_sold)) || 1, 1),
      grossSale,
      buyerShipping,
      storedBuyerShipping,
      finalValueFee,
      adFee: adFee != null ? roundMoney(adFee) : null,
      shippingLabel: shippingLabel != null ? roundMoney(shippingLabel) : null,
      refunds,
      netAmount,
      excludedFromStats,
      isConsignment,
      isOrderHead,
      hasOverstatedShipping,
      overstatedShippingDelta,
      isEstimatedFvf,
      autoNotes,
      customNotes,
      notes: customNotes || autoNotes,
    });
  }

  // 2. Build Acquisitions rows
  const acquisitions: CfoAcquisitionRow[] = [];
  for (const p of rawPurchases) {
    const date = formatDateET(p.purchase_date);
    const month = date.slice(0, 7);
    if (month) {
      allMonthsSet.add(month);
      allYearsSet.add(month.slice(0, 4));
    }
    if (!matchesPeriod(month)) continue;

    const poolSku = normalizePoolSku(p.sku);
    const { type, isExplicit, typeNote } = classifyAcquisitionType(p);
    const qty = Math.max(Math.round(num(p.quantity)) || 1, 1);
    const totalCost = roundMoney(num(p.cost));
    const unitCost = roundMoney(totalCost / qty);

    acquisitions.push({
      id: p.id,
      date,
      month,
      poolSku,
      type,
      isExplicitType: isExplicit,
      vendor: String(p.bought_from ?? '').trim() || 'eBay',
      description: buildDescription(p),
      qty,
      totalCost,
      unitCost,
      rawBoxSize: String(p.box_size ?? '').trim(),
      typeNote,
      notes: String(p.notes ?? '').trim(),
    });
  }

  // 3. Build Supplies & Overhead rows
  const supplies: CfoSupplyLedgerRow[] = [];
  for (const sup of rawSupplies) {
    const date = formatDateET(sup.purchase_date);
    const month = date.slice(0, 7);
    if (month) {
      allMonthsSet.add(month);
      allYearsSet.add(month.slice(0, 4));
    }
    if (!matchesPeriod(month)) continue;

    const qty = num(sup.qty);
    const unitCost = roundMoney(num(sup.unit_cost));
    const totalCost = roundMoney(qty * unitCost);

    supplies.push({
      id: sup.id,
      date,
      month,
      category: sup.category,
      description: sup.item_description,
      vendor: String(sup.vendor ?? '').trim(),
      qty,
      unitCost,
      totalCost,
      notes: String(sup.notes ?? '').trim(),
    });
  }

  const activeTransactions = includeExcluded
    ? transactions
    : transactions.filter((t) => !t.excludedFromStats && !t.isConsignment);

  // 4. Data Quality & Reconciliation Flags
  const flags: CfoDataQualityFlags = {
    combinedOverstatedOrders: 0,
    overstatedShippingTotal: 0,
    blankAdFeeLines: 0,
    blankLabelLines: 0,
    estimatedFvfLines: 0,
    excludedSalesLines: 0,
    excludedSalesGross: 0,
    consignmentLines: 0,
    consignmentGross: 0,
    unmappedAcqRows: 0,
    unmappedAcqCost: 0,
    refundedLines: 0,
    refundsTotal: 0,
  };

  for (const t of transactions) {
    if (t.hasOverstatedShipping) {
      flags.combinedOverstatedOrders += 1;
      flags.overstatedShippingTotal = roundMoney(flags.overstatedShippingTotal + t.overstatedShippingDelta);
    }
    if (t.adFee == null) flags.blankAdFeeLines += 1;
    if (t.shippingLabel == null) flags.blankLabelLines += 1;
    if (t.isEstimatedFvf) flags.estimatedFvfLines += 1;
    if (t.excludedFromStats) {
      flags.excludedSalesLines += 1;
      flags.excludedSalesGross = roundMoney(flags.excludedSalesGross + t.grossSale);
    }
    if (t.isConsignment) {
      flags.consignmentLines += 1;
      flags.consignmentGross = roundMoney(flags.consignmentGross + t.grossSale);
    }
    if (t.refunds > 0) {
      flags.refundedLines += 1;
      flags.refundsTotal = roundMoney(flags.refundsTotal + t.refunds);
    }
  }
  for (const a of acquisitions) {
    if (!a.type) {
      flags.unmappedAcqRows += 1;
      flags.unmappedAcqCost = roundMoney(flags.unmappedAcqCost + a.totalCost);
    }
  }

  // 5. Acquisitions Type Summary
  const acqByType = new Map<CfoAcqType | 'Unmapped', { count: number; cost: number }>();
  for (const k of [...CFO_ACQ_TYPES, 'Unmapped' as const]) {
    acqByType.set(k, { count: 0, cost: 0 });
  }
  for (const a of acquisitions) {
    const key = a.type || 'Unmapped';
    const entry = acqByType.get(key)!;
    entry.count += 1;
    entry.cost = roundMoney(entry.cost + a.totalCost);
  }
  const totalAcquisitions = roundMoney(acquisitions.reduce((s, a) => s + a.totalCost, 0));
  const acqTypeSummary: CfoAcqTypeSummaryRow[] = [
    ...CFO_ACQ_TYPES.map((type) => ({
      type,
      rowCount: acqByType.get(type)!.count,
      totalCost: acqByType.get(type)!.cost,
    })),
    {
      type: 'Unmapped',
      rowCount: acqByType.get('Unmapped')!.count,
      totalCost: acqByType.get('Unmapped')!.cost,
    },
    {
      type: 'Total',
      rowCount: acquisitions.length,
      totalCost: totalAcquisitions,
    },
  ];

  // 6. Supplies Category Summary
  const supByCat = new Map<CfoSupplyCategory, { count: number; spend: number }>();
  for (const c of CFO_SUPPLY_CATEGORIES) {
    supByCat.set(c, { count: 0, spend: 0 });
  }
  for (const s of supplies) {
    const entry = supByCat.get(s.category);
    if (entry) {
      entry.count += 1;
      entry.spend = roundMoney(entry.spend + s.totalCost);
    }
  }
  const totalSupplies = roundMoney(supplies.reduce((s, x) => s + x.totalCost, 0));
  const supplyCategorySummary: CfoSupplyCategorySummaryRow[] = [
    ...CFO_SUPPLY_CATEGORIES.map((category) => ({
      category,
      rowCount: supByCat.get(category)!.count,
      totalSpend: supByCat.get(category)!.spend,
    })),
    {
      category: 'Total',
      rowCount: supplies.length,
      totalSpend: totalSupplies,
    },
  ];

  // 7. Pools Master & Pool / SKU ROI Tracker
  const poolSkus = new Set<string>();
  const acqsByPool = new Map<string, CfoAcquisitionRow[]>();
  const salesByPool = new Map<string, CfoTransactionRow[]>();

  for (const a of acquisitions) {
    poolSkus.add(a.poolSku);
    const list = acqsByPool.get(a.poolSku) ?? [];
    list.push(a);
    acqsByPool.set(a.poolSku, list);
  }
  for (const t of activeTransactions) {
    poolSkus.add(t.poolSku);
    const list = salesByPool.get(t.poolSku) ?? [];
    list.push(t);
    salesByPool.set(t.poolSku, list);
  }

  const poolsMaster: CfoPoolMasterRow[] = [];
  const poolsRoi: CfoPoolRoiRow[] = [];

  for (const poolSku of Array.from(poolSkus).sort((a, b) => a.localeCompare(b))) {
    const pAcqs = acqsByPool.get(poolSku) ?? [];
    const pSales = salesByPool.get(poolSku) ?? [];
    const meta = poolMetaMap.get(poolSku);
    const poolType = classifyPoolType(poolSku, pAcqs, pSales, meta?.pool_type ?? null);

    const acqCost = roundMoney(pAcqs.reduce((s, a) => s + a.totalCost, 0));
    const unitsAcquired = pAcqs.reduce((s, a) => s + a.qty, 0);
    const avgUnitCost = unitsAcquired > 0 && acqCost > 0 ? roundMoney(acqCost / unitsAcquired) : null;
    const unitsSold = pSales.reduce((s, t) => s + t.qty, 0);
    const grossSales = roundMoney(pSales.reduce((s, t) => s + t.grossSale, 0));
    const netEbayPayouts = roundMoney(pSales.reduce((s, t) => s + t.netAmount, 0));
    const poolCashProfit = roundMoney(netEbayPayouts - acqCost);
    const roi = acqCost > 0 ? ((netEbayPayouts - acqCost) / acqCost) * 100 : null;

    let status: PoolStatus;
    if (acqCost <= 0) status = 'No Cost Basis';
    else if (netEbayPayouts >= acqCost) status = 'House Money';
    else if (pSales.length > 0) status = 'Recovering';
    else status = 'No Sales Yet';

    const masterNotes: string[] = [];
    if (poolSku === 'UNASSIGNED') masterNotes.push('Missing SKU on sales or purchases');
    if (pAcqs.length === 0 && pSales.length > 0) masterNotes.push('Sales without logged acquisition cost');
    if (pAcqs.length > 0 && pSales.length === 0) masterNotes.push('No sales recorded yet');

    const autoNotes = masterNotes.join(' · ');
    const customNotes = String(meta?.notes ?? '').trim();

    poolsMaster.push({
      poolSku,
      poolType,
      acqRows: pAcqs.length,
      salesLines: pSales.length,
      autoNotes,
      customNotes,
      notes: customNotes || autoNotes,
    });

    poolsRoi.push({
      poolSku,
      poolType,
      acqCost,
      unitsAcquired,
      avgUnitCost,
      salesLines: pSales.length,
      unitsSold,
      grossSales,
      netEbayPayouts,
      poolCashProfit,
      roiPct: roi,
      status,
    });
  }

  poolsRoi.sort((a, b) => b.poolCashProfit - a.poolCashProfit);

  // 8. Company-Wide Cash P&L Summary
  const totalGrossSales = roundMoney(activeTransactions.reduce((s, t) => s + t.grossSale, 0));
  const totalBuyerShipping = roundMoney(activeTransactions.reduce((s, t) => s + t.buyerShipping, 0));
  const totalFinalValueFees = roundMoney(activeTransactions.reduce((s, t) => s + t.finalValueFee, 0));
  const totalAdFees = roundMoney(activeTransactions.reduce((s, t) => s + (t.adFee ?? 0), 0));
  const totalShippingLabels = roundMoney(activeTransactions.reduce((s, t) => s + (t.shippingLabel ?? 0), 0));
  const totalRefunds = roundMoney(activeTransactions.reduce((s, t) => s + t.refunds, 0));
  const totalNetEbayPayouts = roundMoney(activeTransactions.reduce((s, t) => s + t.netAmount, 0));
  const actualNetCashProfit = roundMoney(totalNetEbayPayouts - totalAcquisitions - totalSupplies);
  const netProfitMarginPct =
    totalNetEbayPayouts > 0 ? (actualNetCashProfit / totalNetEbayPayouts) * 100 : null;
  const orderCount = new Set(activeTransactions.map((t) => t.orderNumber)).size;

  // 9. Monthly Cash Flow Series
  const monthBuckets = new Map<string, { netPayouts: number; acquisitions: number; supplies: number }>();
  const touchMonth = (m: string) => {
    if (!m) return null;
    let b = monthBuckets.get(m);
    if (!b) {
      b = { netPayouts: 0, acquisitions: 0, supplies: 0 };
      monthBuckets.set(m, b);
    }
    return b;
  };
  for (const t of activeTransactions) {
    const b = touchMonth(t.month);
    if (b) b.netPayouts = roundMoney(b.netPayouts + t.netAmount);
  }
  for (const a of acquisitions) {
    const b = touchMonth(a.month);
    if (b) b.acquisitions = roundMoney(b.acquisitions + a.totalCost);
  }
  for (const s of supplies) {
    const b = touchMonth(s.month);
    if (b) b.supplies = roundMoney(b.supplies + s.totalCost);
  }
  const monthlySeries: CfoMonthlyPoint[] = Array.from(monthBuckets.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, b]) => ({
      month,
      netPayouts: b.netPayouts,
      acquisitions: b.acquisitions,
      supplies: b.supplies,
      netCashFlow: roundMoney(b.netPayouts - b.acquisitions - b.supplies),
    }));

  return {
    summary: {
      totalNetEbayPayouts,
      totalGrossSales,
      totalBuyerShipping,
      totalFinalValueFees,
      totalAdFees,
      totalShippingLabels,
      totalRefunds,
      totalAcquisitions,
      totalSupplies,
      actualNetCashProfit,
      netProfitMarginPct,
      orderCount,
      transactionCount: activeTransactions.length,
      acquisitionCount: acquisitions.length,
      supplyCount: supplies.length,
      poolCount: poolsMaster.length,
    },
    flags,
    poolsRoi,
    poolsMaster,
    transactions,
    acquisitions,
    acqTypeSummary,
    supplies,
    supplyCategorySummary,
    monthlySeries,
    availableMonths: Array.from(allMonthsSet).sort((a, b) => b.localeCompare(a)),
    availableYears: Array.from(allYearsSet).sort((a, b) => b.localeCompare(a)),
  };
}
