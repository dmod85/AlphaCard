'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownUp,
  Download,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { DEFAULT_PNL_SETTINGS, type PnlSettings } from '@/app/lib/pnl';
import {
  buildCfoLedger,
  CFO_ACQ_TYPES,
  CFO_SUPPLY_CATEGORIES,
  SUPPLY_FLOOR_REFERENCE,
  type CfoAcqType,
  type CfoPoolRoiRow,
  type CfoSupplyCategory,
  type PoolStatus,
  type PoolType,
  type RawPurchaseRow,
  type RawSaleRow,
  type RawSupplyRow,
} from '@/app/lib/cfo-ledger';

type TabKey = 'dashboard' | 'pools' | 'transactions' | 'acquisitions' | 'supplies';
type PoolSortKey = 'poolCashProfit' | 'roiPct' | 'netEbayPayouts' | 'acqCost' | 'poolSku';
type TxFlagFilter =
  | 'all'
  | 'flagged'
  | 'overstated'
  | 'blank_ads'
  | 'blank_labels'
  | 'excluded';

interface OperatingExpenseRow {
  id: string;
  expense_date: string;
  category: string;
  amount: number;
  notes: string | null;
}

const TABS: { key: TabKey; label: string }[] = [
  { key: 'dashboard', label: 'CFO Dashboard' },
  { key: 'pools', label: 'Pools Master' },
  { key: 'transactions', label: 'eBay Transactions' },
  { key: 'acquisitions', label: 'Acquisitions' },
  { key: 'supplies', label: 'Supplies & Overhead' },
];

const TX_PAGE_SIZE = 100;

function fmtMoney(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  const sign = n < 0 ? '-' : '';
  return `${sign}$${Math.abs(n).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function fmtPct(n: number | null | undefined, digits = 1): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  const sign = n > 0 ? '+' : '';
  return `${sign}${n.toFixed(digits)}%`;
}

function moneyTone(n: number): string {
  if (n > 0) return 'text-green-400';
  if (n < 0) return 'text-red-400';
  return 'text-gray-300';
}

function statusBadgeClass(status: PoolStatus): string {
  switch (status) {
    case 'House Money':
      return 'bg-green-500/15 text-green-400 border-green-500/30';
    case 'Recovering':
      return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
    case 'No Sales Yet':
      return 'bg-gray-800 text-gray-400 border-gray-700';
    case 'No Cost Basis':
      return 'bg-blue-500/15 text-blue-300 border-blue-500/30';
  }
}

function downloadCsv(filename: string, headers: string[], rows: (string | number | null | undefined)[][]) {
  const escapeCell = (v: string | number | null | undefined) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [headers.map(escapeCell).join(','), ...rows.map((r) => r.map(escapeCell).join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export default function CfoDashboardPage() {
  const [activeTab, setActiveTab] = useState<TabKey>('dashboard');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Raw Supabase payloads
  const [rawSales, setRawSales] = useState<RawSaleRow[]>([]);
  const [rawPurchases, setRawPurchases] = useState<RawPurchaseRow[]>([]);
  const [rawSupplies, setRawSupplies] = useState<RawSupplyRow[]>([]);
  const [operatingExpenses, setOperatingExpenses] = useState<OperatingExpenseRow[]>([]);
  const [settings, setSettings] = useState<PnlSettings>(DEFAULT_PNL_SETTINGS);
  const [migrationNeeded, setMigrationNeeded] = useState(false);

  // Global filters
  const [yearFilter, setYearFilter] = useState<string>('ALL');
  const [monthFilter, setMonthFilter] = useState<string>('ALL');
  const [includeExcluded, setIncludeExcluded] = useState<boolean>(true);

  // Tab 1 (Pool ROI) controls
  const [roiSearch, setRoiSearch] = useState('');
  const [roiTypeFilter, setRoiTypeFilter] = useState<PoolType | 'ALL'>('ALL');
  const [roiStatusFilter, setRoiStatusFilter] = useState<PoolStatus | 'ALL'>('ALL');
  const [roiSortKey, setRoiSortKey] = useState<PoolSortKey>('poolCashProfit');
  const [roiSortAsc, setRoiSortAsc] = useState(false);

  // Tab 2 (Pools Master) controls
  const [masterSearch, setMasterSearch] = useState('');
  const [masterTypeFilter, setMasterTypeFilter] = useState<PoolType | 'ALL'>('ALL');

  // Tab 3 (eBay Transactions) controls
  const [txSearch, setTxSearch] = useState('');
  const [txFlagFilter, setTxFlagFilter] = useState<TxFlagFilter>('all');
  const [txPage, setTxPage] = useState(1);
  const [editingRefundId, setEditingRefundId] = useState<string | null>(null);
  const [refundDraft, setRefundDraft] = useState<string>('');
  const [savingRowId, setSavingRowId] = useState<string | null>(null);

  // Tab 4 (Acquisitions) controls
  const [acqSearch, setAcqSearch] = useState('');
  const [acqTypeFilter, setAcqTypeFilter] = useState<CfoAcqType | 'UNMAPPED' | 'ALL'>('ALL');

  // Tab 5 (Supplies & Overhead) form state
  const [supDate, setSupDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [supCategory, setSupCategory] = useState<CfoSupplyCategory>('Sleeves');
  const [supDesc, setSupDesc] = useState('');
  const [supVendor, setSupVendor] = useState('');
  const [supQty, setSupQty] = useState('1');
  const [supUnitCost, setSupUnitCost] = useState('');
  const [supNotes, setSupNotes] = useState('');
  const [savingSupply, setSavingSupply] = useState(false);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((prev) => (prev === msg ? null : prev)), 3500);
  }, []);

  const loadData = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/cfo-dashboard', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load CFO dashboard');
      setRawSales(data.sales ?? []);
      setRawPurchases(data.purchases ?? []);
      setRawSupplies(data.supplies ?? []);
      setOperatingExpenses(data.operatingExpenses ?? []);
      if (data.settings) setSettings(data.settings);
      setMigrationNeeded(Boolean(data.migrationNeeded));
    } catch (err: any) {
      setError(err.message || 'Failed to load CFO dashboard');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadData(false);
  }, [loadData]);

  // Compute full 5-tab ledger model reactively
  const ledger = useMemo(
    () =>
      buildCfoLedger(rawSales, rawPurchases, rawSupplies, {
        settings,
        includeExcludedAndConsignment: includeExcluded,
        yearFilter,
        monthFilter,
      }),
    [rawSales, rawPurchases, rawSupplies, settings, includeExcluded, yearFilter, monthFilter]
  );

  // Reset transaction pagination when filters change
  useEffect(() => {
    setTxPage(1);
  }, [txSearch, txFlagFilter, yearFilter, monthFilter]);

  // Filtered & sorted Pool ROI rows
  const filteredPoolsRoi = useMemo(() => {
    const q = roiSearch.trim().toLowerCase();
    const list = ledger.poolsRoi.filter((p) => {
      if (roiTypeFilter !== 'ALL' && p.poolType !== roiTypeFilter) return false;
      if (roiStatusFilter !== 'ALL' && p.status !== roiStatusFilter) return false;
      if (q && !p.poolSku.toLowerCase().includes(q) && !p.poolType.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
    return [...list].sort((a, b) => {
      const dir = roiSortAsc ? 1 : -1;
      if (roiSortKey === 'poolSku') return a.poolSku.localeCompare(b.poolSku) * dir;
      const av = a[roiSortKey] ?? (roiSortAsc ? Infinity : -Infinity);
      const bv = b[roiSortKey] ?? (roiSortAsc ? Infinity : -Infinity);
      return (Number(av) - Number(bv)) * dir;
    });
  }, [ledger.poolsRoi, roiSearch, roiTypeFilter, roiStatusFilter, roiSortKey, roiSortAsc]);

  // Filtered Pools Master rows
  const filteredPoolsMaster = useMemo(() => {
    const q = masterSearch.trim().toLowerCase();
    return ledger.poolsMaster.filter((p) => {
      if (masterTypeFilter !== 'ALL' && p.poolType !== masterTypeFilter) return false;
      if (q && !p.poolSku.toLowerCase().includes(q) && !p.notes.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [ledger.poolsMaster, masterSearch, masterTypeFilter]);

  // Filtered Transactions rows
  const filteredTransactions = useMemo(() => {
    const q = txSearch.trim().toLowerCase();
    return ledger.transactions.filter((t) => {
      if (txFlagFilter === 'flagged' && !t.notes) return false;
      if (txFlagFilter === 'overstated' && !t.hasOverstatedShipping) return false;
      if (txFlagFilter === 'blank_ads' && t.adFee !== null) return false;
      if (txFlagFilter === 'blank_labels' && t.shippingLabel !== null) return false;
      if (txFlagFilter === 'excluded' && !t.excludedFromStats && !t.isConsignment) return false;
      if (q) {
        const hay = `${t.orderNumber} ${t.salesRecordNumber} ${t.itemId} ${t.title} ${t.poolSku} ${t.notes}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [ledger.transactions, txSearch, txFlagFilter]);

  const txTotalPages = Math.max(1, Math.ceil(filteredTransactions.length / TX_PAGE_SIZE));
  const pagedTransactions = useMemo(() => {
    const start = (txPage - 1) * TX_PAGE_SIZE;
    return filteredTransactions.slice(start, start + TX_PAGE_SIZE);
  }, [filteredTransactions, txPage]);

  // Filtered Acquisitions rows
  const filteredAcquisitions = useMemo(() => {
    const q = acqSearch.trim().toLowerCase();
    return ledger.acquisitions.filter((a) => {
      if (acqTypeFilter === 'UNMAPPED' && a.type !== '') return false;
      if (acqTypeFilter !== 'ALL' && acqTypeFilter !== 'UNMAPPED' && a.type !== acqTypeFilter) {
        return false;
      }
      if (q) {
        const hay = `${a.poolSku} ${a.vendor} ${a.description} ${a.rawBoxSize} ${a.notes} ${a.typeNote}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [ledger.acquisitions, acqSearch, acqTypeFilter]);

  const legacyOpExpTotal = useMemo(
    () => operatingExpenses.reduce((s, e) => s + Number(e.amount || 0), 0),
    [operatingExpenses]
  );

  // ─── Mutations ─────────────────────────────────────────────────────────────

  function togglePoolSort(key: PoolSortKey) {
    if (roiSortKey === key) setRoiSortAsc((prev) => !prev);
    else {
      setRoiSortKey(key);
      setRoiSortAsc(key === 'poolSku');
    }
  }

  function jumpToPoolTransactions(poolSku: string) {
    setTxSearch(poolSku);
    setTxFlagFilter('all');
    setActiveTab('transactions');
  }

  async function saveRefund(saleId: string) {
    setSavingRowId(saleId);
    try {
      const val = refundDraft.trim() === '' ? null : parseFloat(refundDraft);
      const res = await fetch('/api/cfo-dashboard', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'refund', saleId, refund_amount: val }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save refund');
      setRawSales((prev) =>
        prev.map((s) => (s.id === saleId ? { ...s, refund_amount: data.sale.refund_amount } : s))
      );
      setEditingRefundId(null);
      showToast('Refund updated');
    } catch (err: any) {
      showToast(err.message || 'Failed to save refund');
    } finally {
      setSavingRowId(null);
    }
  }

  async function saveAcqType(purchaseId: string, nextType: string) {
    setSavingRowId(purchaseId);
    try {
      const res = await fetch('/api/cfo-dashboard', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'acq_type',
          purchaseId,
          cfo_acq_type: nextType || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save type');
      setRawPurchases((prev) =>
        prev.map((p) => (p.id === purchaseId ? { ...p, cfo_acq_type: data.purchase.cfo_acq_type } : p))
      );
      showToast(`Acquisition type set to ${nextType || 'Auto'}`);
    } catch (err: any) {
      showToast(err.message || 'Failed to save acquisition type');
    } finally {
      setSavingRowId(null);
    }
  }

  async function handleAddSupply(e: React.FormEvent) {
    e.preventDefault();
    if (!supDesc.trim()) {
      showToast('Enter an item description');
      return;
    }
    setSavingSupply(true);
    try {
      const res = await fetch('/api/cfo-supplies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          purchase_date: supDate,
          category: supCategory,
          item_description: supDesc.trim(),
          vendor: supVendor.trim() || null,
          qty: parseFloat(supQty) || 1,
          unit_cost: parseFloat(supUnitCost) || 0,
          notes: supNotes.trim() || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to add supply');
      setRawSupplies((prev) => [data.supply, ...prev]);
      setSupDesc('');
      setSupVendor('');
      setSupQty('1');
      setSupUnitCost('');
      setSupNotes('');
      showToast('Supply purchase saved to Supabase');
    } catch (err: any) {
      showToast(err.message || 'Failed to save supply');
    } finally {
      setSavingSupply(false);
    }
  }

  async function handleDeleteSupply(id: string) {
    setSavingRowId(id);
    try {
      const res = await fetch(`/api/cfo-supplies?id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to delete supply');
      setRawSupplies((prev) => prev.filter((s) => s.id !== id));
      showToast('Supply row deleted');
    } catch (err: any) {
      showToast(err.message || 'Failed to delete supply');
    } finally {
      setSavingRowId(null);
    }
  }

  // ─── Render ────────────────────────────────────────────────────────────────

  if (loading) {
    return (
      <div className="h-full flex items-center justify-center text-gray-500 text-sm">
        Loading CFO Dashboard from Supabase...
      </div>
    );
  }

  if (error) {
    return (
      <div className="h-full flex flex-col items-center justify-center gap-3 p-6 text-center">
        <div className="text-red-400 text-sm font-medium">{error}</div>
        <button
          onClick={() => loadData(false)}
          className="px-3 py-1.5 rounded-lg bg-gray-800 hover:bg-gray-700 text-xs text-white transition"
        >
          Retry
        </button>
      </div>
    );
  }

  const { summary, flags } = ledger;

  return (
    <div className="h-full overflow-y-auto bg-gray-950 text-gray-100">
      <div className="max-w-[1600px] mx-auto p-4 md:p-6 space-y-5">
        {/* Header + Global Controls */}
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <h2 className="text-xl font-bold text-white">CFO Dashboard</h2>
            <p className="text-xs text-gray-500 mt-0.5">
              Cash P&amp;L &amp; Option 2 Shared Pool Ledger · Live from Supabase ({summary.transactionCount.toLocaleString()} sales, {summary.acquisitionCount.toLocaleString()} acquisitions, {summary.poolCount} pools)
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Year filter */}
            <select
              value={yearFilter}
              onChange={(e) => {
                setYearFilter(e.target.value);
                setMonthFilter('ALL');
              }}
              className="bg-gray-900 border border-gray-800 rounded-lg px-2.5 py-1.5 text-xs text-gray-200 focus:outline-none focus:border-green-500"
            >
              <option value="ALL">All Years</option>
              {ledger.availableYears.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>

            {/* Month filter */}
            <select
              value={monthFilter}
              onChange={(e) => setMonthFilter(e.target.value)}
              className="bg-gray-900 border border-gray-800 rounded-lg px-2.5 py-1.5 text-xs text-gray-200 focus:outline-none focus:border-green-500"
            >
              <option value="ALL">All Months</option>
              {ledger.availableMonths
                .filter((m) => yearFilter === 'ALL' || m.startsWith(`${yearFilter}-`))
                .map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
            </select>

            {/* Excluded & Consignment toggle */}
            <label className="flex items-center gap-2 bg-gray-900 border border-gray-800 rounded-lg px-2.5 py-1.5 text-xs text-gray-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={includeExcluded}
                onChange={(e) => setIncludeExcluded(e.target.checked)}
                className="accent-green-500 rounded"
              />
              <span>Include Excluded &amp; Consignment</span>
            </label>

            {/* Refresh */}
            <button
              onClick={() => loadData(true)}
              disabled={refreshing}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-gray-900 hover:bg-gray-800 border border-gray-800 text-xs text-gray-200 transition disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Toast notification */}
        {toast && (
          <div className="fixed bottom-5 right-5 z-50 bg-gray-900 border border-green-500/40 text-green-300 text-xs px-4 py-2.5 rounded-lg shadow-xl">
            {toast}
          </div>
        )}

        {/* Optional migration banner */}
        {migrationNeeded && (
          <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3.5 flex items-start gap-3 text-xs text-amber-200">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div>
              <span className="font-semibold text-amber-300">Migration pending:</span>{' '}
              Run <code className="bg-gray-900 px-1.5 py-0.5 rounded text-amber-200">supabase/migrations/20261217_cfo_dashboard.sql</code> in Supabase to enable saving{' '}
              <span className="font-medium">Supplies &amp; Overhead</span> rows, manual{' '}
              <span className="font-medium">Refunds</span>, and{' '}
              <span className="font-medium">Acquisition Type</span> overrides. All live sales, acquisitions, and Pool ROI metrics are already active.
            </div>
          </div>
        )}

        {/* 5-Tab Navigation Bar (mirrors Google Sheet tabs) */}
        <div className="flex items-center gap-1 border-b border-gray-800 overflow-x-auto pb-px">
          {TABS.map((tab) => {
            const active = activeTab === tab.key;
            const badge =
              tab.key === 'pools'
                ? summary.poolCount
                : tab.key === 'transactions'
                  ? ledger.transactions.length
                  : tab.key === 'acquisitions'
                    ? ledger.acquisitions.length
                    : tab.key === 'supplies'
                      ? ledger.supplies.length
                      : null;

            return (
              <button
                key={tab.key}
                onClick={() => setActiveTab(tab.key)}
                className={`px-3.5 py-2.5 text-xs font-medium whitespace-nowrap border-b-2 transition flex items-center gap-2 ${
                  active
                    ? 'border-green-400 text-white'
                    : 'border-transparent text-gray-400 hover:text-gray-200 hover:border-gray-700'
                }`}
              >
                <span>{tab.label}</span>
                {badge !== null && (
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10px] ${
                      active ? 'bg-green-500/20 text-green-300' : 'bg-gray-800 text-gray-400'
                    }`}
                  >
                    {badge.toLocaleString()}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* ════════════════════════════════════════════════════════════════════
            TAB 1: CFO DASHBOARD (Executive Overview + Flags + Pool ROI)
           ════════════════════════════════════════════════════════════════════ */}
        {activeTab === 'dashboard' && (
          <div className="space-y-6">
            {/* Section A: Company-Wide Cash P&L Summary */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wider">
                  Section A — Company-Wide Cash P&amp;L Summary
                </h3>
                <span className="text-[11px] text-gray-500">
                  {summary.orderCount.toLocaleString()} orders · {summary.transactionCount.toLocaleString()} lines
                </span>
              </div>

              <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
                <KpiCard
                  label="Total Net eBay Payouts"
                  value={fmtMoney(summary.totalNetEbayPayouts)}
                  sub={`Gross ${fmtMoney(summary.totalGrossSales)} + Ship ${fmtMoney(summary.totalBuyerShipping)}`}
                  valueClass="text-green-400"
                />
                <KpiCard
                  label="Total Acquisitions"
                  value={fmtMoney(summary.totalAcquisitions)}
                  sub={`${summary.acquisitionCount} boxes, lots, singles & grading`}
                  valueClass="text-white"
                />
                <KpiCard
                  label="Supplies & Overhead"
                  value={fmtMoney(summary.totalSupplies)}
                  sub={`${summary.supplyCount} logged supply purchases`}
                  valueClass="text-white"
                />
                <KpiCard
                  label="Actual Net Cash Profit"
                  value={fmtMoney(summary.actualNetCashProfit)}
                  sub="Net Payouts − Acquisitions − Supplies"
                  valueClass={moneyTone(summary.actualNetCashProfit)}
                  highlight
                />
                <KpiCard
                  label="Net Profit Margin %"
                  value={fmtPct(summary.netProfitMarginPct, 1)}
                  sub="Cash Profit / Net eBay Payouts"
                  valueClass={
                    summary.netProfitMarginPct != null && summary.netProfitMarginPct >= 0
                      ? 'text-green-400'
                      : 'text-red-400'
                  }
                />
              </div>

              {/* Fee Breakdown Strip */}
              <div className="grid grid-cols-2 md:grid-cols-6 gap-2 bg-gray-900/70 border border-gray-800 rounded-xl p-3 text-xs">
                <MiniStat label="Gross Sales" value={fmtMoney(summary.totalGrossSales)} />
                <MiniStat label="Buyer Shipping" value={fmtMoney(summary.totalBuyerShipping)} />
                <MiniStat label="Final Value Fees" value={`-${fmtMoney(summary.totalFinalValueFees)}`} tone="text-red-300" />
                <MiniStat label="Ad Fees" value={`-${fmtMoney(summary.totalAdFees)}`} tone="text-red-300" />
                <MiniStat label="Shipping Labels" value={`-${fmtMoney(summary.totalShippingLabels)}`} tone="text-red-300" />
                <MiniStat label="Refunds" value={`-${fmtMoney(summary.totalRefunds)}`} tone="text-red-300" />
              </div>
            </section>

            {/* Monthly Cash Flow Chart */}
            {ledger.monthlySeries.length > 0 && (
              <section className="bg-gray-900 border border-gray-800 rounded-xl p-4">
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wider">
                    Monthly Cash Flow (Net Payouts vs. Acquisitions &amp; Supplies)
                  </h3>
                </div>
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={ledger.monthlySeries} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#1f2937" />
                      <XAxis dataKey="month" stroke="#9ca3af" fontSize={11} />
                      <YAxis
                        stroke="#9ca3af"
                        fontSize={11}
                        tickFormatter={(v) => `$${v}`}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#111827',
                          borderColor: '#374151',
                          borderRadius: '0.5rem',
                          fontSize: '12px',
                        }}
                        formatter={(value: any) => fmtMoney(Number(value))}
                      />
                      <Legend wrapperStyle={{ fontSize: '11px' }} />
                      <Bar dataKey="netPayouts" name="Net eBay Payouts" fill="#4ade80" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="acquisitions" name="Acquisitions" fill="#60a5fa" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="supplies" name="Supplies & Overhead" fill="#fbbf24" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </section>
            )}

            {/* Section B: Data Quality & Reconciliation Notes */}
            <section className="bg-gray-900 border border-gray-800 rounded-xl p-4 space-y-3">
              <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wider">
                Section B — Data Quality &amp; Reconciliation Notes
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                <FlagCard
                  title="Combined-Order Shipping Overstated"
                  metric={`${flags.combinedOverstatedOrders} orders (~${fmtMoney(flags.overstatedShippingTotal)})`}
                  detail="Buyer shipping is counted once per order head; flagged where stored shipping exceeds order total minus subtotal."
                  tone={flags.combinedOverstatedOrders > 0 ? 'amber' : 'green'}
                  onClick={() => {
                    setTxFlagFilter('overstated');
                    setActiveTab('transactions');
                  }}
                />
                <FlagCard
                  title="Pending eBay Finances Costs"
                  metric={`${flags.blankAdFeeLines} blank ads · ${flags.blankLabelLines} blank labels`}
                  detail={`${flags.estimatedFvfLines} lines use the default 13.25% + $0.30 FVF estimate.`}
                  tone={flags.blankLabelLines > 0 ? 'amber' : 'neutral'}
                  onClick={() => {
                    setTxFlagFilter('blank_labels');
                    setActiveTab('transactions');
                  }}
                />
                <FlagCard
                  title="Excluded & JE Consignment"
                  metric={`${flags.excludedSalesLines} excluded (${fmtMoney(flags.excludedSalesGross)}) · ${flags.consignmentLines} JE (${fmtMoney(flags.consignmentGross)})`}
                  detail={
                    includeExcluded
                      ? 'Currently included in totals (matching sheet). Toggle above to exclude.'
                      : 'Currently excluded from totals.'
                  }
                  tone="blue"
                  onClick={() => {
                    setTxFlagFilter('excluded');
                    setActiveTab('transactions');
                  }}
                />
                <FlagCard
                  title="Unmapped Acquisitions & Refunds"
                  metric={`${flags.unmappedAcqRows} unmapped (${fmtMoney(flags.unmappedAcqCost)})`}
                  detail={`Refunds recorded: ${flags.refundedLines} lines (${fmtMoney(flags.refundsTotal)}). Assign types on Acquisitions tab.`}
                  tone={flags.unmappedAcqRows > 0 ? 'amber' : 'green'}
                  onClick={() => {
                    setAcqTypeFilter('UNMAPPED');
                    setActiveTab('acquisitions');
                  }}
                />
              </div>
            </section>

            {/* Section C: Pool / SKU ROI Tracker (Option 2 Shared Pools) */}
            <section className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
              <div className="p-4 border-b border-gray-800 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                <div>
                  <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wider">
                    Section C — Pool / SKU ROI Tracker (Option 2 Shared Pools)
                  </h3>
                  <p className="text-[11px] text-gray-500 mt-0.5">
                    Click any Pool SKU to inspect its eBay transactions.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-gray-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      value={roiSearch}
                      onChange={(e) => setRoiSearch(e.target.value)}
                      placeholder="Search Pool SKU..."
                      className="bg-gray-950 border border-gray-800 rounded-lg pl-8 pr-3 py-1.5 text-xs text-gray-200 placeholder:text-gray-600 focus:outline-none focus:border-green-500 w-48"
                    />
                  </div>

                  <select
                    value={roiTypeFilter}
                    onChange={(e) => setRoiTypeFilter(e.target.value as PoolType | 'ALL')}
                    className="bg-gray-950 border border-gray-800 rounded-lg px-2.5 py-1.5 text-xs text-gray-200"
                  >
                    <option value="ALL">All Pool Types</option>
                    <option value="Player Pool">Player Pool</option>
                    <option value="Box Product">Box Product</option>
                    <option value="Card Lot">Card Lot</option>
                    <option value="Personal Collection">Personal Collection</option>
                    <option value="Consignment">Consignment</option>
                    <option value="Unassigned">Unassigned</option>
                  </select>

                  <select
                    value={roiStatusFilter}
                    onChange={(e) => setRoiStatusFilter(e.target.value as PoolStatus | 'ALL')}
                    className="bg-gray-950 border border-gray-800 rounded-lg px-2.5 py-1.5 text-xs text-gray-200"
                  >
                    <option value="ALL">All Statuses</option>
                    <option value="House Money">House Money</option>
                    <option value="Recovering">Recovering</option>
                    <option value="No Sales Yet">No Sales Yet</option>
                    <option value="No Cost Basis">No Cost Basis</option>
                  </select>

                  <button
                    onClick={() =>
                      downloadCsv(
                        `cfo-pool-roi-${new Date().toISOString().slice(0, 10)}.csv`,
                        [
                          'Pool_SKU',
                          'Pool_Type',
                          'Acq_Cost',
                          'Units_Acq',
                          'Avg_Unit_Cost',
                          'Sales_Lines',
                          'Units_Sold',
                          'Gross_Sales',
                          'Net_eBay_Payouts',
                          'Pool_Cash_Profit',
                          'ROI_Pct',
                          'Status',
                        ],
                        filteredPoolsRoi.map((p) => [
                          p.poolSku,
                          p.poolType,
                          p.acqCost,
                          p.unitsAcquired,
                          p.avgUnitCost ?? '',
                          p.salesLines,
                          p.unitsSold,
                          p.grossSales,
                          p.netEbayPayouts,
                          p.poolCashProfit,
                          p.roiPct != null ? p.roiPct.toFixed(1) : '',
                          p.status,
                        ])
                      )
                    }
                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-gray-800 hover:bg-gray-700 text-xs text-gray-200 transition"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>CSV</span>
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-gray-950/70 text-[11px] text-gray-400 uppercase tracking-wider border-b border-gray-800">
                    <tr>
                      <SortableTh label="Pool SKU" active={roiSortKey === 'poolSku'} onClick={() => togglePoolSort('poolSku')} />
                      <th className="px-3 py-2.5">Pool Type</th>
                      <SortableTh label="Acq Cost" align="right" active={roiSortKey === 'acqCost'} onClick={() => togglePoolSort('acqCost')} />
                      <th className="px-3 py-2.5 text-right">Units Acq</th>
                      <th className="px-3 py-2.5 text-right">Avg Unit</th>
                      <th className="px-3 py-2.5 text-right">Lines / Sold</th>
                      <th className="px-3 py-2.5 text-right">Gross Sales</th>
                      <SortableTh label="Net Payouts" align="right" active={roiSortKey === 'netEbayPayouts'} onClick={() => togglePoolSort('netEbayPayouts')} />
                      <SortableTh label="Cash Profit" align="right" active={roiSortKey === 'poolCashProfit'} onClick={() => togglePoolSort('poolCashProfit')} />
                      <SortableTh label="ROI %" align="right" active={roiSortKey === 'roiPct'} onClick={() => togglePoolSort('roiPct')} />
                      <th className="px-3 py-2.5">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-800/70">
                    {filteredPoolsRoi.map((p: CfoPoolRoiRow) => (
                      <tr key={p.poolSku} className="hover:bg-gray-800/40 transition">
                        <td className="px-3 py-2.5 font-mono text-gray-100">
                          <button
                            onClick={() => jumpToPoolTransactions(p.poolSku)}
                            className="hover:text-green-400 hover:underline text-left"
                          >
                            {p.poolSku}
                          </button>
                        </td>
                        <td className="px-3 py-2.5 text-gray-400">{p.poolType}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{fmtMoney(p.acqCost)}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-gray-400">{p.unitsAcquired}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-gray-400">{fmtMoney(p.avgUnitCost)}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-gray-400">
                          {p.salesLines} / {p.unitsSold}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{fmtMoney(p.grossSales)}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-gray-100">{fmtMoney(p.netEbayPayouts)}</td>
                        <td className={`px-3 py-2.5 text-right tabular-nums font-semibold ${moneyTone(p.poolCashProfit)}`}>
                          {fmtMoney(p.poolCashProfit)}
                        </td>
                        <td className={`px-3 py-2.5 text-right tabular-nums font-medium ${p.roiPct != null ? moneyTone(p.roiPct) : 'text-gray-500'}`}>
                          {fmtPct(p.roiPct, 1)}
                        </td>
                        <td className="px-3 py-2.5">
                          <span className={`inline-block px-2 py-0.5 rounded-full text-[10px] border ${statusBadgeClass(p.status)}`}>
                            {p.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                    {filteredPoolsRoi.length === 0 && (
                      <tr>
                        <td colSpan={11} className="px-4 py-8 text-center text-gray-500">
                          No pools match the current filters.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}

        {/* ════════════════════════════════════════════════════════════════════
            TAB 2: POOLS MASTER
           ════════════════════════════════════════════════════════════════════ */}
        {activeTab === 'pools' && (
          <section className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
            <div className="p-4 border-b border-gray-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-white">Pools Master Registry</h3>
                <p className="text-xs text-gray-500">
                  Every unique Pool SKU across Acquisitions and eBay Transactions ({filteredPoolsMaster.length} shown).
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-gray-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    value={masterSearch}
                    onChange={(e) => setMasterSearch(e.target.value)}
                    placeholder="Search Pool SKU..."
                    className="bg-gray-950 border border-gray-800 rounded-lg pl-8 pr-3 py-1.5 text-xs text-gray-200 w-48"
                  />
                </div>
                <select
                  value={masterTypeFilter}
                  onChange={(e) => setMasterTypeFilter(e.target.value as PoolType | 'ALL')}
                  className="bg-gray-950 border border-gray-800 rounded-lg px-2.5 py-1.5 text-xs text-gray-200"
                >
                  <option value="ALL">All Pool Types</option>
                  <option value="Player Pool">Player Pool</option>
                  <option value="Box Product">Box Product</option>
                  <option value="Card Lot">Card Lot</option>
                  <option value="Personal Collection">Personal Collection</option>
                  <option value="Consignment">Consignment</option>
                  <option value="Unassigned">Unassigned</option>
                </select>
                <button
                  onClick={() =>
                    downloadCsv(
                      `cfo-pools-master-${new Date().toISOString().slice(0, 10)}.csv`,
                      ['Pool_SKU', 'Pool_Type', 'Acq_Rows', 'Sales_Lines', 'Notes'],
                      filteredPoolsMaster.map((p) => [p.poolSku, p.poolType, p.acqRows, p.salesLines, p.notes])
                    )
                  }
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-gray-800 hover:bg-gray-700 text-xs text-gray-200"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>CSV</span>
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-gray-950/70 text-[11px] text-gray-400 uppercase tracking-wider border-b border-gray-800">
                  <tr>
                    <th className="px-3 py-2.5">Pool SKU</th>
                    <th className="px-3 py-2.5">Pool Type</th>
                    <th className="px-3 py-2.5 text-right">Acq Rows</th>
                    <th className="px-3 py-2.5 text-right">Sales Lines</th>
                    <th className="px-3 py-2.5">Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-800/70">
                  {filteredPoolsMaster.map((p) => (
                    <tr key={p.poolSku} className="hover:bg-gray-800/40 transition">
                      <td className="px-3 py-2.5 font-mono text-gray-100">
                        <button
                          onClick={() => jumpToPoolTransactions(p.poolSku)}
                          className="hover:text-green-400 hover:underline text-left"
                        >
                          {p.poolSku}
                        </button>
                      </td>
                      <td className="px-3 py-2.5 text-gray-300">{p.poolType}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-gray-300">{p.acqRows}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-gray-300">{p.salesLines}</td>
                      <td className="px-3 py-2.5 text-gray-500">{p.notes || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* ════════════════════════════════════════════════════════════════════
            TAB 3: EBAY TRANSACTIONS
           ════════════════════════════════════════════════════════════════════ */}
        {activeTab === 'transactions' && (
          <section className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
            <div className="p-4 border-b border-gray-800 space-y-3">
              <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-white">eBay Transactions Ledger</h3>
                  <p className="text-xs text-gray-500">
                    {filteredTransactions.length.toLocaleString()} lines shown · Click any Refund cell to enter a refund (auto-subtracts from Net).
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-gray-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      value={txSearch}
                      onChange={(e) => setTxSearch(e.target.value)}
                      placeholder="Order #, SKU, title..."
                      className="bg-gray-950 border border-gray-800 rounded-lg pl-8 pr-3 py-1.5 text-xs text-gray-200 w-56"
                    />
                  </div>
                  <button
                    onClick={() =>
                      downloadCsv(
                        `cfo-ebay-transactions-${new Date().toISOString().slice(0, 10)}.csv`,
                        [
                          'Sale_Date',
                          'Month',
                          'Order_Number',
                          'Sales_Record',
                          'Item_ID',
                          'Title',
                          'Raw_SKU',
                          'Pool_SKU',
                          'Qty',
                          'Gross_Sale',
                          'Buyer_Shipping',
                          'Final_Value_Fees',
                          'Ad_Fees',
                          'Shipping_Labels',
                          'Refunds',
                          'Net_Amount',
                          'Excluded',
                          'Notes',
                        ],
                        filteredTransactions.map((t) => [
                          t.saleDate,
                          t.month,
                          t.orderNumber,
                          t.salesRecordNumber,
                          t.itemId,
                          t.title,
                          t.rawSku,
                          t.poolSku,
                          t.qty,
                          t.grossSale,
                          t.buyerShipping,
                          t.finalValueFee,
                          t.adFee ?? '',
                          t.shippingLabel ?? '',
                          t.refunds || '',
                          t.netAmount,
                          t.excludedFromStats ? 'YES' : '',
                          t.notes,
                        ])
                      )
                    }
                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-gray-800 hover:bg-gray-700 text-xs text-gray-200"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>CSV</span>
                  </button>
                </div>
              </div>

              {/* Filter pills */}
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    ['all', 'All Lines'],
                    ['flagged', 'Any Flag'],
                    ['overstated', `Overstated Shipping (${flags.combinedOverstatedOrders})`],
                    ['blank_ads', `Blank Ads (${flags.blankAdFeeLines})`],
                    ['blank_labels', `Blank Labels (${flags.blankLabelLines})`],
                    ['excluded', `Excluded / Consignment (${flags.excludedSalesLines + flags.consignmentLines})`],
                  ] as [TxFlagFilter, string][]
                ).map(([key, label]) => (
                  <button
                    key={key}
                    onClick={() => setTxFlagFilter(key)}
                    className={`px-2.5 py-1 rounded-full text-[11px] border transition ${
                      txFlagFilter === key
                        ? 'bg-green-500/20 border-green-500/40 text-green-300'
                        : 'bg-gray-950 border-gray-800 text-gray-400 hover:text-gray-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-gray-950/70 text-[11px] text-gray-400 uppercase tracking-wider border-b border-gray-800">
                  <tr>
                    <th className="px-2.5 py-2.5 whitespace-nowrap">Sale Date</th>
                    <th className="px-2.5 py-2.5 whitespace-nowrap">Order #</th>
                    <th className="px-2.5 py-2.5 whitespace-nowrap">Rec #</th>
                    <th className="px-2.5 py-2.5 min-w-[200px]">Title</th>
                    <th className="px-2.5 py-2.5 whitespace-nowrap">Pool SKU</th>
                    <th className="px-2.5 py-2.5 text-right">Qty</th>
                    <th className="px-2.5 py-2.5 text-right">Gross</th>
                    <th className="px-2.5 py-2.5 text-right">Buyer Ship</th>
                    <th className="px-2.5 py-2.5 text-right">FVF</th>
                    <th className="px-2.5 py-2.5 text-right">Ad Fee</th>
                    <th className="px-2.5 py-2.5 text-right">Label</th>
                    <th className="px-2.5 py-2.5 text-right">Refund</th>
                    <th className="px-2.5 py-2.5 text-right">Net</th>
                    <th className="px-2.5 py-2.5 min-w-[180px]">Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-800/70">
                  {pagedTransactions.map((t) => (
                    <tr
                      key={t.id}
                      className={`hover:bg-gray-800/40 transition ${
                        t.excludedFromStats ? 'opacity-65' : ''
                      }`}
                    >
                      <td className="px-2.5 py-2 whitespace-nowrap text-gray-400">{t.saleDate}</td>
                      <td className="px-2.5 py-2 whitespace-nowrap font-mono text-[11px] text-gray-300">
                        {t.orderNumber}
                      </td>
                      <td className="px-2.5 py-2 whitespace-nowrap text-gray-500">
                        {t.salesRecordNumber || '—'}
                      </td>
                      <td className="px-2.5 py-2 text-gray-200 max-w-[280px] truncate" title={t.title}>
                        {t.title}
                      </td>
                      <td className="px-2.5 py-2 whitespace-nowrap font-mono text-[11px] text-green-300">
                        {t.poolSku}
                      </td>
                      <td className="px-2.5 py-2 text-right tabular-nums text-gray-400">{t.qty}</td>
                      <td className="px-2.5 py-2 text-right tabular-nums">{fmtMoney(t.grossSale)}</td>
                      <td
                        className={`px-2.5 py-2 text-right tabular-nums ${
                          t.hasOverstatedShipping ? 'text-amber-300 font-medium' : 'text-gray-300'
                        }`}
                      >
                        {fmtMoney(t.buyerShipping)}
                      </td>
                      <td
                        className={`px-2.5 py-2 text-right tabular-nums ${
                          t.isEstimatedFvf ? 'text-amber-300/90' : 'text-red-300'
                        }`}
                      >
                        {fmtMoney(t.finalValueFee)}
                      </td>
                      <td className="px-2.5 py-2 text-right tabular-nums text-gray-400">
                        {t.adFee !== null ? fmtMoney(t.adFee) : <span className="text-gray-600">—</span>}
                      </td>
                      <td className="px-2.5 py-2 text-right tabular-nums text-gray-400">
                        {t.shippingLabel !== null ? fmtMoney(t.shippingLabel) : <span className="text-gray-600">—</span>}
                      </td>
                      <td className="px-2.5 py-2 text-right tabular-nums">
                        {editingRefundId === t.id ? (
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            autoFocus
                            value={refundDraft}
                            onChange={(e) => setRefundDraft(e.target.value)}
                            onBlur={() => saveRefund(t.id)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') saveRefund(t.id);
                              if (e.key === 'Escape') setEditingRefundId(null);
                            }}
                            disabled={savingRowId === t.id}
                            className="w-20 bg-gray-950 border border-green-500 rounded px-1.5 py-0.5 text-right text-xs text-white"
                          />
                        ) : (
                          <button
                            onClick={() => {
                              setEditingRefundId(t.id);
                              setRefundDraft(t.refunds > 0 ? String(t.refunds) : '');
                            }}
                            title="Click to edit refund amount"
                            className="hover:text-white hover:underline text-right w-full"
                          >
                            {t.refunds > 0 ? (
                              <span className="text-red-400 font-medium">{fmtMoney(t.refunds)}</span>
                            ) : (
                              <span className="text-gray-600">$0.00</span>
                            )}
                          </button>
                        )}
                      </td>
                      <td className={`px-2.5 py-2 text-right tabular-nums font-semibold ${moneyTone(t.netAmount)}`}>
                        {fmtMoney(t.netAmount)}
                      </td>
                      <td className="px-2.5 py-2 text-[11px] text-gray-500 max-w-[260px] truncate" title={t.notes}>
                        {t.notes || '—'}
                      </td>
                    </tr>
                  ))}
                  {pagedTransactions.length === 0 && (
                    <tr>
                      <td colSpan={14} className="px-4 py-8 text-center text-gray-500">
                        No transactions match the current filters.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination footer */}
            {txTotalPages > 1 && (
              <div className="p-3 border-t border-gray-800 flex items-center justify-between text-xs text-gray-400">
                <span>
                  Page {txPage} of {txTotalPages} ({filteredTransactions.length.toLocaleString()} lines)
                </span>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setTxPage((p) => Math.max(1, p - 1))}
                    disabled={txPage <= 1}
                    className="px-2.5 py-1 rounded bg-gray-800 hover:bg-gray-700 disabled:opacity-40 text-gray-200"
                  >
                    Prev
                  </button>
                  <button
                    onClick={() => setTxPage((p) => Math.min(txTotalPages, p + 1))}
                    disabled={txPage >= txTotalPages}
                    className="px-2.5 py-1 rounded bg-gray-800 hover:bg-gray-700 disabled:opacity-40 text-gray-200"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </section>
        )}

        {/* ════════════════════════════════════════════════════════════════════
            TAB 4: ACQUISITIONS
           ════════════════════════════════════════════════════════════════════ */}
        {activeTab === 'acquisitions' && (
          <div className="space-y-4">
            {/* Type Summary Breakdown (mirrors SUMIF summary table) */}
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
              {ledger.acqTypeSummary.map((row) => {
                const filterVal: CfoAcqType | 'UNMAPPED' | 'ALL' =
                  row.type === 'Total' ? 'ALL' : row.type === 'Unmapped' ? 'UNMAPPED' : row.type;
                const isSelected = acqTypeFilter === filterVal;
                return (
                  <button
                    key={row.type}
                    onClick={() => setAcqTypeFilter(filterVal)}
                    className={`text-left rounded-xl p-3.5 border transition ${
                      isSelected
                        ? 'bg-gray-800 border-green-500/50'
                        : 'bg-gray-900 border-gray-800 hover:border-gray-700'
                    }`}
                  >
                    <div className="flex items-center justify-between text-[11px] text-gray-400">
                      <span>{row.type}</span>
                      <span className="text-gray-500">{row.rowCount}</span>
                    </div>
                    <div
                      className={`text-base font-semibold mt-1 tabular-nums ${
                        row.type === 'Unmapped' && row.rowCount > 0 ? 'text-amber-300' : 'text-white'
                      }`}
                    >
                      {fmtMoney(row.totalCost)}
                    </div>
                  </button>
                );
              })}
            </div>

            <section className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
              <div className="p-4 border-b border-gray-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-white">Acquisitions Ledger</h3>
                  <p className="text-xs text-gray-500">
                    {filteredAcquisitions.length.toLocaleString()} rows shown · Change any Type dropdown to override &amp; save to Supabase.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-gray-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      value={acqSearch}
                      onChange={(e) => setAcqSearch(e.target.value)}
                      placeholder="Pool SKU, vendor, desc..."
                      className="bg-gray-950 border border-gray-800 rounded-lg pl-8 pr-3 py-1.5 text-xs text-gray-200 w-52"
                    />
                  </div>
                  <button
                    onClick={() =>
                      downloadCsv(
                        `cfo-acquisitions-${new Date().toISOString().slice(0, 10)}.csv`,
                        [
                          'Date',
                          'Month',
                          'Pool_SKU',
                          'Type',
                          'Vendor',
                          'Description',
                          'Qty',
                          'Total_Cost',
                          'Unit_Cost',
                          'Raw_Box_Size',
                          'Type_Note',
                          'Notes',
                        ],
                        filteredAcquisitions.map((a) => [
                          a.date,
                          a.month,
                          a.poolSku,
                          a.type,
                          a.vendor,
                          a.description,
                          a.qty,
                          a.totalCost,
                          a.unitCost,
                          a.rawBoxSize,
                          a.typeNote,
                          a.notes,
                        ])
                      )
                    }
                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-gray-800 hover:bg-gray-700 text-xs text-gray-200"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>CSV</span>
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-gray-950/70 text-[11px] text-gray-400 uppercase tracking-wider border-b border-gray-800">
                    <tr>
                      <th className="px-2.5 py-2.5">Date</th>
                      <th className="px-2.5 py-2.5">Pool SKU</th>
                      <th className="px-2.5 py-2.5">Type</th>
                      <th className="px-2.5 py-2.5">Vendor</th>
                      <th className="px-2.5 py-2.5 min-w-[180px]">Description</th>
                      <th className="px-2.5 py-2.5 text-right">Qty</th>
                      <th className="px-2.5 py-2.5 text-right">Total Cost</th>
                      <th className="px-2.5 py-2.5 text-right">Unit Cost</th>
                      <th className="px-2.5 py-2.5">Raw Box Size</th>
                      <th className="px-2.5 py-2.5">Type Note</th>
                      <th className="px-2.5 py-2.5">Notes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-800/70">
                    {filteredAcquisitions.map((a) => (
                      <tr key={a.id} className="hover:bg-gray-800/40 transition">
                        <td className="px-2.5 py-2 whitespace-nowrap text-gray-400">{a.date}</td>
                        <td className="px-2.5 py-2 whitespace-nowrap font-mono text-[11px] text-green-300">
                          {a.poolSku}
                        </td>
                        <td className="px-2.5 py-2 whitespace-nowrap">
                          <select
                            value={a.type}
                            disabled={savingRowId === a.id}
                            onChange={(e) => saveAcqType(a.id, e.target.value)}
                            className={`rounded px-2 py-1 text-xs border bg-gray-950 focus:outline-none focus:border-green-500 ${
                              a.type === ''
                                ? 'border-amber-500/50 text-amber-300'
                                : 'border-gray-800 text-gray-200'
                            }`}
                          >
                            <option value="">— Unmapped —</option>
                            {CFO_ACQ_TYPES.map((t) => (
                              <option key={t} value={t}>
                                {t}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-2.5 py-2 whitespace-nowrap text-gray-300">{a.vendor}</td>
                        <td className="px-2.5 py-2 text-gray-200 max-w-[240px] truncate" title={a.description}>
                          {a.description}
                        </td>
                        <td className="px-2.5 py-2 text-right tabular-nums text-gray-400">{a.qty}</td>
                        <td className="px-2.5 py-2 text-right tabular-nums font-medium text-white">
                          {fmtMoney(a.totalCost)}
                        </td>
                        <td className="px-2.5 py-2 text-right tabular-nums text-gray-400">
                          {fmtMoney(a.unitCost)}
                        </td>
                        <td className="px-2.5 py-2 whitespace-nowrap text-gray-400">{a.rawBoxSize || '—'}</td>
                        <td className="px-2.5 py-2 text-[11px] text-gray-500 max-w-[200px] truncate" title={a.typeNote}>
                          {a.typeNote}
                        </td>
                        <td className="px-2.5 py-2 text-[11px] text-gray-500 max-w-[200px] truncate" title={a.notes}>
                          {a.notes || '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}

        {/* ════════════════════════════════════════════════════════════════════
            TAB 5: SUPPLIES & OVERHEAD
           ════════════════════════════════════════════════════════════════════ */}
        {activeTab === 'supplies' && (
          <div className="space-y-5">
            {/* Top Row: Category Summary + Per-Order Supply Floor Reference */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              <div className="lg:col-span-2 bg-gray-900 border border-gray-800 rounded-xl p-4">
                <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-3">
                  Category Spend Summary
                </h3>
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2.5">
                  {ledger.supplyCategorySummary.map((c) => (
                    <div
                      key={c.category}
                      className={`rounded-lg p-2.5 border ${
                        c.category === 'Total'
                          ? 'bg-gray-800/80 border-green-500/40'
                          : 'bg-gray-950/70 border-gray-800'
                      }`}
                    >
                      <div className="text-[11px] text-gray-400 truncate">{c.category}</div>
                      <div className="text-sm font-semibold text-white mt-0.5 tabular-nums">
                        {fmtMoney(c.totalSpend)}
                      </div>
                      <div className="text-[10px] text-gray-500">{c.rowCount} rows</div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="bg-gray-900 border border-gray-800 rounded-xl p-4 space-y-3">
                <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wider">
                  Per-Order Supply Floor Reference
                </h3>
                {SUPPLY_FLOOR_REFERENCE.map((ref) => (
                  <div key={ref.service} className="bg-gray-950/70 border border-gray-800 rounded-lg p-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-white">{ref.service}</span>
                      <span className="text-sm font-bold text-green-400 tabular-nums">
                        {fmtMoney(ref.floorCost)}
                      </span>
                    </div>
                    <p className="text-[11px] text-gray-500 mt-1">{ref.breakdown}</p>
                  </div>
                ))}
                {operatingExpenses.length > 0 && (
                  <div className="text-[11px] text-gray-500 border-t border-gray-800 pt-2">
                    Note: AlphaCard also has {operatingExpenses.length} legacy{' '}
                    <code className="text-gray-400">operating_expenses</code> rows totaling{' '}
                    <span className="text-gray-300 font-medium">{fmtMoney(legacyOpExpTotal)}</span>.
                  </div>
                )}
              </div>
            </div>

            {/* Add Supply Purchase Form */}
            <form
              onSubmit={handleAddSupply}
              className="bg-gray-900 border border-gray-800 rounded-xl p-4 space-y-3"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wider">
                  Add Supply / Overhead Purchase
                </h3>
                <span className="text-xs text-gray-400">
                  Line Total:{' '}
                  <span className="text-green-400 font-semibold tabular-nums">
                    {fmtMoney((parseFloat(supQty) || 0) * (parseFloat(supUnitCost) || 0))}
                  </span>
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-2.5">
                <input
                  type="date"
                  value={supDate}
                  onChange={(e) => setSupDate(e.target.value)}
                  className="bg-gray-950 border border-gray-800 rounded-lg px-2.5 py-1.5 text-xs text-gray-200"
                  required
                />
                <select
                  value={supCategory}
                  onChange={(e) => setSupCategory(e.target.value as CfoSupplyCategory)}
                  className="bg-gray-950 border border-gray-800 rounded-lg px-2.5 py-1.5 text-xs text-gray-200"
                >
                  {CFO_SUPPLY_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={supDesc}
                  onChange={(e) => setSupDesc(e.target.value)}
                  placeholder="Item / Description *"
                  className="lg:col-span-2 bg-gray-950 border border-gray-800 rounded-lg px-2.5 py-1.5 text-xs text-gray-200"
                  required
                />
                <input
                  type="text"
                  value={supVendor}
                  onChange={(e) => setSupVendor(e.target.value)}
                  placeholder="Vendor (Amazon, BCW...)"
                  className="bg-gray-950 border border-gray-800 rounded-lg px-2.5 py-1.5 text-xs text-gray-200"
                />
                <input
                  type="number"
                  step="any"
                  min="0"
                  value={supQty}
                  onChange={(e) => setSupQty(e.target.value)}
                  placeholder="Qty"
                  className="bg-gray-950 border border-gray-800 rounded-lg px-2.5 py-1.5 text-xs text-gray-200"
                  required
                />
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={supUnitCost}
                  onChange={(e) => setSupUnitCost(e.target.value)}
                  placeholder="Unit Cost ($)"
                  className="bg-gray-950 border border-gray-800 rounded-lg px-2.5 py-1.5 text-xs text-gray-200"
                  required
                />
              </div>

              <div className="flex flex-col sm:flex-row gap-2.5">
                <input
                  type="text"
                  value={supNotes}
                  onChange={(e) => setSupNotes(e.target.value)}
                  placeholder="Optional notes..."
                  className="flex-1 bg-gray-950 border border-gray-800 rounded-lg px-2.5 py-1.5 text-xs text-gray-200"
                />
                <button
                  type="submit"
                  disabled={savingSupply || migrationNeeded}
                  className="flex items-center justify-center gap-1.5 px-4 py-1.5 rounded-lg bg-green-600 hover:bg-green-500 text-xs font-medium text-white transition disabled:opacity-40"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{savingSupply ? 'Saving...' : 'Add Expense'}</span>
                </button>
              </div>
            </form>

            {/* Supplies Table */}
            <section className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
              <div className="p-4 border-b border-gray-800 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white">Supplies &amp; Overhead Ledger</h3>
                <button
                  onClick={() =>
                    downloadCsv(
                      `cfo-supplies-${new Date().toISOString().slice(0, 10)}.csv`,
                      ['Date', 'Month', 'Category', 'Description', 'Vendor', 'Qty', 'Unit_Cost', 'Total_Cost', 'Notes'],
                      ledger.supplies.map((s) => [
                        s.date,
                        s.month,
                        s.category,
                        s.description,
                        s.vendor,
                        s.qty,
                        s.unitCost,
                        s.totalCost,
                        s.notes,
                      ])
                    )
                  }
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-gray-800 hover:bg-gray-700 text-xs text-gray-200"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>CSV</span>
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-gray-950/70 text-[11px] text-gray-400 uppercase tracking-wider border-b border-gray-800">
                    <tr>
                      <th className="px-3 py-2.5">Date</th>
                      <th className="px-3 py-2.5">Month</th>
                      <th className="px-3 py-2.5">Category</th>
                      <th className="px-3 py-2.5">Item / Description</th>
                      <th className="px-3 py-2.5">Vendor</th>
                      <th className="px-3 py-2.5 text-right">Qty</th>
                      <th className="px-3 py-2.5 text-right">Unit Cost</th>
                      <th className="px-3 py-2.5 text-right">Total Cost</th>
                      <th className="px-3 py-2.5">Notes</th>
                      <th className="px-3 py-2.5 w-10"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-800/70">
                    {ledger.supplies.map((s) => (
                      <tr key={s.id} className="hover:bg-gray-800/40 transition">
                        <td className="px-3 py-2 whitespace-nowrap text-gray-400">{s.date}</td>
                        <td className="px-3 py-2 whitespace-nowrap text-gray-500">{s.month}</td>
                        <td className="px-3 py-2 whitespace-nowrap text-gray-200">{s.category}</td>
                        <td className="px-3 py-2 text-gray-100">{s.description}</td>
                        <td className="px-3 py-2 text-gray-400">{s.vendor || '—'}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-gray-300">{s.qty}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-gray-300">{fmtMoney(s.unitCost)}</td>
                        <td className="px-3 py-2 text-right tabular-nums font-semibold text-white">
                          {fmtMoney(s.totalCost)}
                        </td>
                        <td className="px-3 py-2 text-gray-500">{s.notes || '—'}</td>
                        <td className="px-3 py-2 text-right">
                          <button
                            onClick={() => handleDeleteSupply(s.id)}
                            disabled={savingRowId === s.id}
                            title="Delete supply row"
                            className="text-gray-600 hover:text-red-400 transition disabled:opacity-40"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                    {ledger.supplies.length === 0 && (
                      <tr>
                        <td colSpan={10} className="px-4 py-8 text-center text-gray-500">
                          No supplies logged yet. Add sleeves, toploaders, bubble mailers, or store fees above.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Small Presentational Helpers ────────────────────────────────────────────

function KpiCard({
  label,
  value,
  sub,
  valueClass = 'text-white',
  highlight = false,
}: {
  label: string;
  value: string;
  sub: string;
  valueClass?: string;
  highlight?: boolean;
}) {
  return (
    <div
      className={`rounded-xl p-4 border ${
        highlight ? 'bg-gray-900 border-green-500/30' : 'bg-gray-900 border-gray-800'
      }`}
    >
      <div className="text-[11px] text-gray-400">{label}</div>
      <div className={`text-xl font-bold mt-1 tabular-nums ${valueClass}`}>{value}</div>
      <div className="text-[11px] text-gray-500 mt-1 truncate" title={sub}>
        {sub}
      </div>
    </div>
  );
}

function MiniStat({ label, value, tone = 'text-gray-200' }: { label: string; value: string; tone?: string }) {
  return (
    <div>
      <div className="text-[10px] text-gray-500 uppercase tracking-wider">{label}</div>
      <div className={`font-semibold tabular-nums mt-0.5 ${tone}`}>{value}</div>
    </div>
  );
}

function FlagCard({
  title,
  metric,
  detail,
  tone,
  onClick,
}: {
  title: string;
  metric: string;
  detail: string;
  tone: 'amber' | 'green' | 'blue' | 'neutral';
  onClick: () => void;
}) {
  const toneStyles = {
    amber: 'border-amber-500/30 hover:border-amber-400/50',
    green: 'border-green-500/30 hover:border-green-400/50',
    blue: 'border-blue-500/30 hover:border-blue-400/50',
    neutral: 'border-gray-800 hover:border-gray-700',
  }[tone];

  return (
    <button
      onClick={onClick}
      className={`text-left bg-gray-950/70 rounded-lg p-3 border transition ${toneStyles}`}
    >
      <div className="text-[11px] font-medium text-gray-300">{title}</div>
      <div className="text-xs font-semibold text-white mt-1">{metric}</div>
      <p className="text-[11px] text-gray-500 mt-1 leading-relaxed">{detail}</p>
    </button>
  );
}

function SortableTh({
  label,
  align = 'left',
  active,
  onClick,
}: {
  label: string;
  align?: 'left' | 'right';
  active: boolean;
  onClick: () => void;
}) {
  return (
    <th className={`px-3 py-2.5 ${align === 'right' ? 'text-right' : 'text-left'}`}>
      <button
        onClick={onClick}
        className={`inline-flex items-center gap-1 hover:text-white transition ${
          active ? 'text-green-400' : ''
        }`}
      >
        <span>{label}</span>
        <ArrowDownUp className="w-3 h-3 opacity-70" />
      </button>
    </th>
  );
}
