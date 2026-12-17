'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownUp,
  Download,
  ExternalLink,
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
  POOL_TYPES,
  SUPPLY_FLOOR_REFERENCE,
  type CfoAcqType,
  type CfoPoolRoiRow,
  type CfoSupplyCategory,
  type PoolStatus,
  type PoolType,
  type RawPoolMetaRow,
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

interface ActiveCell {
  table: string;
  rowId: string;
  col: string;
}

type CellState = 'saving' | 'saved' | 'error';

const TABS: { key: TabKey; label: string }[] = [
  { key: 'dashboard', label: 'CFO Dashboard' },
  { key: 'pools', label: 'Pools Master' },
  { key: 'transactions', label: 'eBay Transactions' },
  { key: 'acquisitions', label: 'Acquisitions' },
  { key: 'supplies', label: 'Supplies & Overhead' },
];

const TX_PAGE_SIZE = 100;

// Ordered editable columns per table for Tab / Shift+Tab / Enter / Shift+Enter navigation
const ROI_COLS = ['poolSku', 'poolType'] as const;
const MASTER_COLS = ['poolSku', 'poolType', 'notes'] as const;
const TX_COLS = [
  'sale_date',
  'order_number',
  'sales_record_number',
  'ebay_item_id',
  'item_title',
  'sku',
  'quantity_sold',
  'sold_for',
  'order_shipping_cost',
  'ebay_fee',
  'advertising_fee',
  'shipping_cost',
  'refund_amount',
  'cfo_notes',
] as const;
const ACQ_COLS = [
  'purchase_date',
  'sku',
  'cfo_acq_type',
  'bought_from',
  'cfo_description',
  'quantity',
  'cost',
  'box_size',
  'notes',
] as const;
const SUP_COLS = [
  'purchase_date',
  'category',
  'item_description',
  'vendor',
  'qty',
  'unit_cost',
  'notes',
] as const;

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

function downloadCsv(
  filename: string,
  headers: string[],
  rows: (string | number | null | undefined)[][]
) {
  const escapeCell = (v: string | number | null | undefined) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [
    headers.map(escapeCell).join(','),
    ...rows.map((r) => r.map(escapeCell).join(',')),
  ].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// ─── Spreadsheet Inline Cell Component ───────────────────────────────────────

function SheetCell({
  cellKey,
  value,
  displayValue,
  type = 'text',
  options,
  align = 'left',
  isActive,
  saveState,
  className = '',
  placeholder = '—',
  onActivate,
  onCommit,
  onCancel,
  onNavigate,
}: {
  cellKey: string;
  value: string;
  displayValue?: React.ReactNode;
  type?: 'text' | 'number' | 'money' | 'date' | 'select';
  options?: { value: string; label: string }[];
  align?: 'left' | 'right';
  isActive: boolean;
  saveState?: CellState;
  className?: string;
  placeholder?: string;
  onActivate: () => void;
  onCommit: (nextValue: string) => void;
  onCancel: () => void;
  onNavigate: (dir: 'up' | 'down' | 'left' | 'right') => void;
}) {
  const [draft, setDraft] = useState(value);
  const inputRef = useRef<HTMLInputElement | HTMLSelectElement>(null);
  const committedRef = useRef(false);

  useEffect(() => {
    if (isActive) {
      setDraft(value);
      committedRef.current = false;
      setTimeout(() => {
        const el = inputRef.current;
        if (el) {
          el.focus();
          if (el instanceof HTMLInputElement && type !== 'date') {
            el.select();
          }
        }
      }, 0);
    }
  }, [isActive, value, type]);

  const commitOnce = (val: string) => {
    if (committedRef.current) return;
    committedRef.current = true;
    onCommit(val);
  };

  if (isActive) {
    if (type === 'select' && options) {
      return (
        <select
          ref={inputRef as React.RefObject<HTMLSelectElement>}
          value={draft}
          onChange={(e) => {
            const v = e.target.value;
            setDraft(v);
            commitOnce(v);
          }}
          onBlur={() => commitOnce(draft)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              committedRef.current = true;
              onCancel();
            } else if (e.key === 'Tab') {
              e.preventDefault();
              commitOnce(draft);
              onNavigate(e.shiftKey ? 'left' : 'right');
            } else if (e.key === 'Enter') {
              e.preventDefault();
              commitOnce(draft);
              onNavigate(e.shiftKey ? 'up' : 'down');
            }
          }}
          className="w-full min-w-[110px] bg-gray-950 text-white text-xs px-1.5 py-1 rounded ring-2 ring-green-400 outline-none"
        >
          {options.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      );
    }

    return (
      <input
        ref={inputRef as React.RefObject<HTMLInputElement>}
        type={type === 'money' || type === 'number' ? 'number' : type}
        step={type === 'money' ? '0.01' : type === 'number' ? 'any' : undefined}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => commitOnce(draft)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commitOnce(draft);
            onNavigate(e.shiftKey ? 'up' : 'down');
          } else if (e.key === 'Tab') {
            e.preventDefault();
            commitOnce(draft);
            onNavigate(e.shiftKey ? 'left' : 'right');
          } else if (e.key === 'Escape') {
            e.preventDefault();
            committedRef.current = true;
            onCancel();
          }
        }}
        className={`w-full min-w-[70px] bg-gray-950 text-white text-xs px-1.5 py-1 rounded ring-2 ring-green-400 outline-none tabular-nums ${
          align === 'right' ? 'text-right' : 'text-left'
        }`}
      />
    );
  }

  const stateRing =
    saveState === 'saving'
      ? 'bg-amber-500/15 ring-1 ring-amber-400/50 animate-pulse'
      : saveState === 'saved'
        ? 'bg-green-500/20 ring-1 ring-green-400/50'
        : saveState === 'error'
          ? 'bg-red-500/20 ring-1 ring-red-400/60'
          : 'hover:bg-gray-800/80 hover:ring-1 hover:ring-gray-700';

  return (
    <div
      data-cell={cellKey}
      onClick={onActivate}
      title="Click to edit (Enter/Tab to move)"
      className={`cursor-text rounded px-1.5 py-1 transition-colors min-h-[24px] flex items-center ${
        align === 'right' ? 'justify-end text-right tabular-nums' : 'justify-start text-left'
      } ${stateRing} ${className}`}
    >
      {displayValue !== undefined ? (
        displayValue
      ) : value ? (
        <span className="truncate">{value}</span>
      ) : (
        <span className="text-gray-600">{placeholder}</span>
      )}
    </div>
  );
}

// ─── Main Page Component ─────────────────────────────────────────────────────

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
  const [rawPoolMeta, setRawPoolMeta] = useState<RawPoolMetaRow[]>([]);
  const [operatingExpenses, setOperatingExpenses] = useState<OperatingExpenseRow[]>([]);
  const [settings, setSettings] = useState<PnlSettings>(DEFAULT_PNL_SETTINGS);
  const [migrationNeeded, setMigrationNeeded] = useState(false);

  // Active spreadsheet cell & per-cell save feedback
  const [activeCell, setActiveCell] = useState<ActiveCell | null>(null);
  const [cellStates, setCellStates] = useState<Record<string, CellState>>({});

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

  // Tab 4 (Acquisitions) controls
  const [acqSearch, setAcqSearch] = useState('');
  const [acqTypeFilter, setAcqTypeFilter] = useState<CfoAcqType | 'UNMAPPED' | 'ALL'>('ALL');

  // Tab 5 (Supplies & Overhead) quick-add form state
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
    setTimeout(() => setToast((prev) => (prev === msg ? null : prev)), 3200);
  }, []);

  const flashCellState = useCallback((key: string, state: CellState) => {
    setCellStates((prev) => ({ ...prev, [key]: state }));
    if (state === 'saved' || state === 'error') {
      setTimeout(() => {
        setCellStates((prev) => {
          if (prev[key] !== state) return prev;
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }, state === 'saved' ? 1200 : 2800);
    }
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
      setRawPoolMeta(data.poolMeta ?? []);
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
        poolMeta: rawPoolMeta,
      }),
    [rawSales, rawPurchases, rawSupplies, rawPoolMeta, settings, includeExcluded, yearFilter, monthFilter]
  );

  useEffect(() => {
    setTxPage(1);
  }, [txSearch, txFlagFilter, yearFilter, monthFilter]);

  // Filtered & sorted lists per tab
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

  // ─── Spreadsheet Keyboard Navigation Helper ────────────────────────────────

  const navigateGrid = useCallback(
    (
      table: string,
      rowIds: string[],
      cols: readonly string[],
      currentRowId: string,
      currentCol: string,
      dir: 'up' | 'down' | 'left' | 'right'
    ) => {
      const rIdx = rowIds.indexOf(currentRowId);
      const cIdx = cols.indexOf(currentCol);
      if (rIdx < 0 || cIdx < 0) {
        setActiveCell(null);
        return;
      }
      let nextR = rIdx;
      let nextC = cIdx;
      if (dir === 'down') nextR = Math.min(rowIds.length - 1, rIdx + 1);
      if (dir === 'up') nextR = Math.max(0, rIdx - 1);
      if (dir === 'right') {
        if (cIdx + 1 < cols.length) nextC = cIdx + 1;
        else if (rIdx + 1 < rowIds.length) {
          nextR = rIdx + 1;
          nextC = 0;
        }
      }
      if (dir === 'left') {
        if (cIdx - 1 >= 0) nextC = cIdx - 1;
        else if (rIdx - 1 >= 0) {
          nextR = rIdx - 1;
          nextC = cols.length - 1;
        }
      }
      setActiveCell({ table, rowId: rowIds[nextR], col: cols[nextC] });
    },
    []
  );

  // ─── Cell Mutation Handlers (Supabase-backed) ──────────────────────────────

  const patchSaleCell = useCallback(
    async (saleId: string, field: string, value: unknown, currentComparable: string) => {
      setActiveCell(null);
      const nextStr = value === null || value === undefined ? '' : String(value);
      if (nextStr === currentComparable && typeof value !== 'boolean') return;

      const key = `tx:${saleId}:${field}`;
      flashCellState(key, 'saving');
      try {
        const res = await fetch('/api/cfo-dashboard', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'sale', id: saleId, fields: { [field]: value } }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to save cell');
        setRawSales((prev) => prev.map((s) => (s.id === saleId ? { ...s, ...data.sale } : s)));
        flashCellState(key, 'saved');
      } catch (err: any) {
        flashCellState(key, 'error');
        showToast(err.message || 'Save failed');
      }
    },
    [flashCellState, showToast]
  );

  const patchPurchaseCell = useCallback(
    async (purchaseId: string, field: string, value: unknown, currentComparable: string) => {
      setActiveCell(null);
      const nextStr = value === null || value === undefined ? '' : String(value);
      if (nextStr === currentComparable) return;

      const key = `acq:${purchaseId}:${field}`;
      flashCellState(key, 'saving');
      try {
        const res = await fetch('/api/cfo-dashboard', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'purchase', id: purchaseId, fields: { [field]: value } }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to save cell');
        setRawPurchases((prev) =>
          prev.map((p) => (p.id === purchaseId ? { ...p, ...data.purchase } : p))
        );
        flashCellState(key, 'saved');
      } catch (err: any) {
        flashCellState(key, 'error');
        showToast(err.message || 'Save failed');
      }
    },
    [flashCellState, showToast]
  );

  const patchSupplyCell = useCallback(
    async (supplyId: string, field: string, value: unknown, currentComparable: string) => {
      setActiveCell(null);
      const nextStr = value === null || value === undefined ? '' : String(value);
      if (nextStr === currentComparable) return;

      const key = `sup:${supplyId}:${field}`;
      flashCellState(key, 'saving');
      try {
        const res = await fetch('/api/cfo-dashboard', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'supply', id: supplyId, fields: { [field]: value } }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to save supply');
        setRawSupplies((prev) =>
          prev.map((s) => (s.id === supplyId ? { ...s, ...data.supply } : s))
        );
        flashCellState(key, 'saved');
      } catch (err: any) {
        flashCellState(key, 'error');
        showToast(err.message || 'Save failed');
      }
    },
    [flashCellState, showToast]
  );

  const patchPoolCell = useCallback(
    async (
      tablePrefix: 'roi' | 'master',
      poolSku: string,
      field: 'poolSku' | 'poolType' | 'notes',
      value: string,
      currentComparable: string
    ) => {
      setActiveCell(null);
      const trimmed = value.trim();
      if (trimmed === currentComparable) return;

      const key = `${tablePrefix}:${poolSku}:${field}`;
      flashCellState(key, 'saving');
      try {
        const payloadFields =
          field === 'poolSku'
            ? { new_pool_sku: trimmed }
            : field === 'poolType'
              ? { pool_type: trimmed || null }
              : { notes: trimmed || null };

        const res = await fetch('/api/cfo-dashboard', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'pool', pool_sku: poolSku, fields: payloadFields }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to update pool');

        if (field === 'poolSku' && data.renamed) {
          const nextSku = data.pool_sku === 'UNASSIGNED' ? null : data.pool_sku;
          const matchSku = (s: string | null | undefined) =>
            (poolSku === 'UNASSIGNED' ? !s || !s.trim() : (s ?? '').trim() === poolSku);
          setRawPurchases((prev) => prev.map((p) => (matchSku(p.sku) ? { ...p, sku: nextSku } : p)));
          setRawSales((prev) => prev.map((s) => (matchSku(s.sku) ? { ...s, sku: nextSku } : s)));
          setRawPoolMeta((prev) =>
            prev.map((pm) => (pm.pool_sku === poolSku ? { ...pm, pool_sku: data.pool_sku } : pm))
          );
          showToast(`Renamed pool "${poolSku}" → "${data.pool_sku}"`);
        } else if (data.poolMeta) {
          setRawPoolMeta((prev) => {
            const exists = prev.some((pm) => pm.pool_sku === poolSku);
            return exists
              ? prev.map((pm) => (pm.pool_sku === poolSku ? data.poolMeta : pm))
              : [...prev, data.poolMeta];
          });
        }
        flashCellState(key, 'saved');
      } catch (err: any) {
        flashCellState(key, 'error');
        showToast(err.message || 'Pool update failed');
      }
    },
    [flashCellState, showToast]
  );

  // ─── Row Add / Delete Handlers ─────────────────────────────────────────────

  async function handleAddRow(entity: 'purchase' | 'sale') {
    try {
      const res = await fetch('/api/cfo-dashboard', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: entity }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to add row');
      if (entity === 'purchase' && data.purchase) {
        setRawPurchases((prev) => [data.purchase, ...prev]);
        setAcqTypeFilter('ALL');
        setActiveCell({ table: 'acq', rowId: data.purchase.id, col: 'sku' });
        showToast('New acquisition row added');
      } else if (entity === 'sale' && data.sale) {
        setRawSales((prev) => [data.sale, ...prev]);
        setTxFlagFilter('all');
        setTxPage(1);
        setActiveCell({ table: 'tx', rowId: data.sale.id, col: 'item_title' });
        showToast('New transaction row added');
      }
    } catch (err: any) {
      showToast(err.message || 'Could not add row');
    }
  }

  async function handleDeleteRow(entity: 'purchase' | 'sale' | 'supply', id: string) {
    if (entity !== 'supply' && !window.confirm(`Delete this ${entity} row from Supabase?`)) return;
    try {
      const url =
        entity === 'supply'
          ? `/api/cfo-supplies?id=${encodeURIComponent(id)}`
          : `/api/cfo-dashboard?type=${entity}&id=${encodeURIComponent(id)}`;
      const res = await fetch(url, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Delete failed');
      if (entity === 'purchase') setRawPurchases((prev) => prev.filter((p) => p.id !== id));
      if (entity === 'sale') setRawSales((prev) => prev.filter((s) => s.id !== id));
      if (entity === 'supply') setRawSupplies((prev) => prev.filter((s) => s.id !== id));
      showToast('Row deleted');
    } catch (err: any) {
      showToast(err.message || 'Delete failed');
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
  const roiRowIds = filteredPoolsRoi.map((p) => p.poolSku);
  const masterRowIds = filteredPoolsMaster.map((p) => p.poolSku);
  const txRowIds = pagedTransactions.map((t) => t.id);
  const acqRowIds = filteredAcquisitions.map((a) => a.id);
  const supRowIds = ledger.supplies.map((s) => s.id);

  const poolTypeOptions = POOL_TYPES.map((t) => ({ value: t, label: t }));
  const acqTypeOptions = [
    { value: '', label: '— Unmapped —' },
    ...CFO_ACQ_TYPES.map((t) => ({ value: t, label: t })),
  ];
  const supplyCatOptions = CFO_SUPPLY_CATEGORIES.map((c) => ({ value: c, label: c }));

  return (
    <div className="h-full overflow-y-auto bg-gray-950 text-gray-100">
      <div className="max-w-[1680px] mx-auto p-4 md:p-6 space-y-5">
        {/* Header + Global Controls */}
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <h2 className="text-xl font-bold text-white">CFO Dashboard</h2>
            <p className="text-xs text-gray-500 mt-0.5">
              Live Supabase Spreadsheet · Click any cell to edit · Enter/Tab navigates &amp; saves automatically
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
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

            <label className="flex items-center gap-2 bg-gray-900 border border-gray-800 rounded-lg px-2.5 py-1.5 text-xs text-gray-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={includeExcluded}
                onChange={(e) => setIncludeExcluded(e.target.checked)}
                className="accent-green-500 rounded"
              />
              <span>Include Excluded &amp; Consignment</span>
            </label>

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
              <span className="font-medium">Supplies &amp; Overhead</span>,{' '}
              <span className="font-medium">Pools Master</span> notes/types, manual{' '}
              <span className="font-medium">Refunds</span>, and{' '}
              <span className="font-medium">Acquisition Type</span> overrides. Editing core fields on existing sales and purchases works immediately.
            </div>
          </div>
        )}

        {/* 5-Tab Navigation Bar */}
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
                onClick={() => {
                  setActiveCell(null);
                  setActiveTab(tab.key);
                }}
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
            TAB 1: CFO DASHBOARD
           ════════════════════════════════════════════════════════════════════ */}
        {activeTab === 'dashboard' && (
          <div className="space-y-6">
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

              <div className="grid grid-cols-2 md:grid-cols-6 gap-2 bg-gray-900/70 border border-gray-800 rounded-xl p-3 text-xs">
                <MiniStat label="Gross Sales" value={fmtMoney(summary.totalGrossSales)} />
                <MiniStat label="Buyer Shipping" value={fmtMoney(summary.totalBuyerShipping)} />
                <MiniStat label="Final Value Fees" value={`-${fmtMoney(summary.totalFinalValueFees)}`} tone="text-red-300" />
                <MiniStat label="Ad Fees" value={`-${fmtMoney(summary.totalAdFees)}`} tone="text-red-300" />
                <MiniStat label="Shipping Labels" value={`-${fmtMoney(summary.totalShippingLabels)}`} tone="text-red-300" />
                <MiniStat label="Refunds" value={`-${fmtMoney(summary.totalRefunds)}`} tone="text-red-300" />
              </div>
            </section>

            {ledger.monthlySeries.length > 0 && (
              <section className="bg-gray-900 border border-gray-800 rounded-xl p-4">
                <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-3">
                  Monthly Cash Flow (Net Payouts vs. Acquisitions &amp; Supplies)
                </h3>
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={ledger.monthlySeries} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#1f2937" />
                      <XAxis dataKey="month" stroke="#9ca3af" fontSize={11} />
                      <YAxis stroke="#9ca3af" fontSize={11} tickFormatter={(v) => `$${v}`} />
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

            <section className="bg-gray-900 border border-gray-800 rounded-xl p-4 space-y-3">
              <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wider">
                Section B — Data Quality &amp; Reconciliation Notes
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                <FlagCard
                  title="Combined-Order Shipping Overstated"
                  metric={`${flags.combinedOverstatedOrders} orders (~${fmtMoney(flags.overstatedShippingTotal)})`}
                  detail="Buyer shipping counted once per order head; flagged where stored shipping exceeds order total minus subtotal."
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
                      ? 'Included in totals (matching sheet). Toggle above to exclude.'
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
                  detail={`Refunds recorded: ${flags.refundedLines} lines (${fmtMoney(flags.refundsTotal)}). Click to edit inline.`}
                  tone={flags.unmappedAcqRows > 0 ? 'amber' : 'green'}
                  onClick={() => {
                    setAcqTypeFilter('UNMAPPED');
                    setActiveTab('acquisitions');
                  }}
                />
              </div>
            </section>

            {/* Section C: Pool / SKU ROI Tracker */}
            <section className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
              <div className="p-4 border-b border-gray-800 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                <div>
                  <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wider">
                    Section C — Pool / SKU ROI Tracker (Option 2 Shared Pools)
                  </h3>
                  <p className="text-[11px] text-gray-500 mt-0.5">
                    Click Pool SKU or Pool Type to edit inline (renaming a SKU updates all linked purchases &amp; sales).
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
                    {POOL_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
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
                <table className="w-full text-xs text-left border-collapse">
                  <thead className="bg-gray-950/70 text-[11px] text-gray-400 uppercase tracking-wider border-b border-gray-800">
                    <tr>
                      <SortableTh label="Pool SKU" active={roiSortKey === 'poolSku'} onClick={() => togglePoolSort('poolSku')} />
                      <th className="px-2 py-2.5">Pool Type</th>
                      <SortableTh label="Acq Cost" align="right" active={roiSortKey === 'acqCost'} onClick={() => togglePoolSort('acqCost')} />
                      <th className="px-2 py-2.5 text-right">Units Acq</th>
                      <th className="px-2 py-2.5 text-right">Avg Unit</th>
                      <th className="px-2 py-2.5 text-right">Lines / Sold</th>
                      <th className="px-2 py-2.5 text-right">Gross Sales</th>
                      <SortableTh label="Net Payouts" align="right" active={roiSortKey === 'netEbayPayouts'} onClick={() => togglePoolSort('netEbayPayouts')} />
                      <SortableTh label="Cash Profit" align="right" active={roiSortKey === 'poolCashProfit'} onClick={() => togglePoolSort('poolCashProfit')} />
                      <SortableTh label="ROI %" align="right" active={roiSortKey === 'roiPct'} onClick={() => togglePoolSort('roiPct')} />
                      <th className="px-2 py-2.5">Status</th>
                      <th className="px-2 py-2.5 w-8"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-800/70">
                    {filteredPoolsRoi.map((p: CfoPoolRoiRow) => (
                      <tr key={p.poolSku} className="hover:bg-gray-800/30 transition">
                        <td className="px-1.5 py-1 font-mono text-gray-100">
                          <SheetCell
                            cellKey={`roi:${p.poolSku}:poolSku`}
                            value={p.poolSku}
                            isActive={
                              activeCell?.table === 'roi' &&
                              activeCell.rowId === p.poolSku &&
                              activeCell.col === 'poolSku'
                            }
                            saveState={cellStates[`roi:${p.poolSku}:poolSku`]}
                            onActivate={() =>
                              setActiveCell({ table: 'roi', rowId: p.poolSku, col: 'poolSku' })
                            }
                            onCommit={(v) => patchPoolCell('roi', p.poolSku, 'poolSku', v, p.poolSku)}
                            onCancel={() => setActiveCell(null)}
                            onNavigate={(dir) =>
                              navigateGrid('roi', roiRowIds, ROI_COLS, p.poolSku, 'poolSku', dir)
                            }
                          />
                        </td>
                        <td className="px-1.5 py-1 text-gray-300">
                          <SheetCell
                            cellKey={`roi:${p.poolSku}:poolType`}
                            value={p.poolType}
                            type="select"
                            options={poolTypeOptions}
                            isActive={
                              activeCell?.table === 'roi' &&
                              activeCell.rowId === p.poolSku &&
                              activeCell.col === 'poolType'
                            }
                            saveState={cellStates[`roi:${p.poolSku}:poolType`]}
                            onActivate={() =>
                              setActiveCell({ table: 'roi', rowId: p.poolSku, col: 'poolType' })
                            }
                            onCommit={(v) => patchPoolCell('roi', p.poolSku, 'poolType', v, p.poolType)}
                            onCancel={() => setActiveCell(null)}
                            onNavigate={(dir) =>
                              navigateGrid('roi', roiRowIds, ROI_COLS, p.poolSku, 'poolType', dir)
                            }
                          />
                        </td>
                        <td className="px-2 py-1.5 text-right tabular-nums text-gray-200" title="Formula: SUM(Acquisitions)">
                          {fmtMoney(p.acqCost)}
                        </td>
                        <td className="px-2 py-1.5 text-right tabular-nums text-gray-400">{p.unitsAcquired}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums text-gray-400">{fmtMoney(p.avgUnitCost)}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums text-gray-400">
                          {p.salesLines} / {p.unitsSold}
                        </td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{fmtMoney(p.grossSales)}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums text-gray-100">{fmtMoney(p.netEbayPayouts)}</td>
                        <td className={`px-2 py-1.5 text-right tabular-nums font-semibold ${moneyTone(p.poolCashProfit)}`}>
                          {fmtMoney(p.poolCashProfit)}
                        </td>
                        <td className={`px-2 py-1.5 text-right tabular-nums font-medium ${p.roiPct != null ? moneyTone(p.roiPct) : 'text-gray-500'}`}>
                          {fmtPct(p.roiPct, 1)}
                        </td>
                        <td className="px-2 py-1.5">
                          <span className={`inline-block px-2 py-0.5 rounded-full text-[10px] border ${statusBadgeClass(p.status)}`}>
                            {p.status}
                          </span>
                        </td>
                        <td className="px-1.5 py-1 text-right">
                          <button
                            onClick={() => jumpToPoolTransactions(p.poolSku)}
                            title="View eBay transactions for this pool"
                            className="p-1 text-gray-500 hover:text-green-400 transition"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </button>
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
            TAB 2: POOLS MASTER (Spreadsheet Editable)
           ════════════════════════════════════════════════════════════════════ */}
        {activeTab === 'pools' && (
          <section className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
            <div className="p-4 border-b border-gray-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-white">Pools Master Registry</h3>
                <p className="text-xs text-gray-500">
                  Click any Pool SKU, Pool Type, or Notes cell to edit inline ({filteredPoolsMaster.length} pools).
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
                  {POOL_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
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
              <table className="w-full text-xs text-left border-collapse">
                <thead className="bg-gray-950/70 text-[11px] text-gray-400 uppercase tracking-wider border-b border-gray-800">
                  <tr>
                    <th className="px-2 py-2.5">Pool SKU</th>
                    <th className="px-2 py-2.5">Pool Type</th>
                    <th className="px-2 py-2.5 text-right">Acq Rows</th>
                    <th className="px-2 py-2.5 text-right">Sales Lines</th>
                    <th className="px-2 py-2.5">Notes</th>
                    <th className="px-2 py-2.5 w-8"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-800/70">
                  {filteredPoolsMaster.map((p) => (
                    <tr key={p.poolSku} className="hover:bg-gray-800/30 transition">
                      <td className="px-1.5 py-1 font-mono text-gray-100">
                        <SheetCell
                          cellKey={`master:${p.poolSku}:poolSku`}
                          value={p.poolSku}
                          isActive={
                            activeCell?.table === 'master' &&
                            activeCell.rowId === p.poolSku &&
                            activeCell.col === 'poolSku'
                          }
                          saveState={cellStates[`master:${p.poolSku}:poolSku`]}
                          onActivate={() =>
                            setActiveCell({ table: 'master', rowId: p.poolSku, col: 'poolSku' })
                          }
                          onCommit={(v) => patchPoolCell('master', p.poolSku, 'poolSku', v, p.poolSku)}
                          onCancel={() => setActiveCell(null)}
                          onNavigate={(dir) =>
                            navigateGrid('master', masterRowIds, MASTER_COLS, p.poolSku, 'poolSku', dir)
                          }
                        />
                      </td>
                      <td className="px-1.5 py-1 text-gray-300 w-44">
                        <SheetCell
                          cellKey={`master:${p.poolSku}:poolType`}
                          value={p.poolType}
                          type="select"
                          options={poolTypeOptions}
                          isActive={
                            activeCell?.table === 'master' &&
                            activeCell.rowId === p.poolSku &&
                            activeCell.col === 'poolType'
                          }
                          saveState={cellStates[`master:${p.poolSku}:poolType`]}
                          onActivate={() =>
                            setActiveCell({ table: 'master', rowId: p.poolSku, col: 'poolType' })
                          }
                          onCommit={(v) => patchPoolCell('master', p.poolSku, 'poolType', v, p.poolType)}
                          onCancel={() => setActiveCell(null)}
                          onNavigate={(dir) =>
                            navigateGrid('master', masterRowIds, MASTER_COLS, p.poolSku, 'poolType', dir)
                          }
                        />
                      </td>
                      <td className="px-2 py-1.5 text-right tabular-nums text-gray-400">{p.acqRows}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums text-gray-400">{p.salesLines}</td>
                      <td className="px-1.5 py-1 text-gray-300 min-w-[240px]">
                        <SheetCell
                          cellKey={`master:${p.poolSku}:notes`}
                          value={p.customNotes || p.autoNotes}
                          isActive={
                            activeCell?.table === 'master' &&
                            activeCell.rowId === p.poolSku &&
                            activeCell.col === 'notes'
                          }
                          saveState={cellStates[`master:${p.poolSku}:notes`]}
                          onActivate={() =>
                            setActiveCell({ table: 'master', rowId: p.poolSku, col: 'notes' })
                          }
                          onCommit={(v) => patchPoolCell('master', p.poolSku, 'notes', v, p.customNotes)}
                          onCancel={() => setActiveCell(null)}
                          onNavigate={(dir) =>
                            navigateGrid('master', masterRowIds, MASTER_COLS, p.poolSku, 'notes', dir)
                          }
                        />
                      </td>
                      <td className="px-1.5 py-1 text-right">
                        <button
                          onClick={() => jumpToPoolTransactions(p.poolSku)}
                          title="View eBay transactions for this pool"
                          className="p-1 text-gray-500 hover:text-green-400 transition"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* ════════════════════════════════════════════════════════════════════
            TAB 3: EBAY TRANSACTIONS (Full Spreadsheet Grid)
           ════════════════════════════════════════════════════════════════════ */}
        {activeTab === 'transactions' && (
          <section className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
            <div className="p-4 border-b border-gray-800 space-y-3">
              <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-white">eBay Transactions Ledger</h3>
                  <p className="text-xs text-gray-500">
                    {filteredTransactions.length.toLocaleString()} lines · Every input cell is editable inline; Net &amp; Month recalculate live.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-gray-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      value={txSearch}
                      onChange={(e) => setTxSearch(e.target.value)}
                      placeholder="Order #, SKU, title..."
                      className="bg-gray-950 border border-gray-800 rounded-lg pl-8 pr-3 py-1.5 text-xs text-gray-200 w-52"
                    />
                  </div>
                  <button
                    onClick={() => handleAddRow('sale')}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-green-600 hover:bg-green-500 text-xs font-medium text-white transition"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Row</span>
                  </button>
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
              <table className="w-full text-xs text-left border-collapse">
                <thead className="bg-gray-950/70 text-[11px] text-gray-400 uppercase tracking-wider border-b border-gray-800">
                  <tr>
                    <th className="px-1.5 py-2.5 whitespace-nowrap">Date</th>
                    <th className="px-1.5 py-2.5 whitespace-nowrap">Order #</th>
                    <th className="px-1.5 py-2.5 whitespace-nowrap">Rec #</th>
                    <th className="px-1.5 py-2.5 whitespace-nowrap">Item ID</th>
                    <th className="px-1.5 py-2.5 min-w-[200px]">Title</th>
                    <th className="px-1.5 py-2.5 whitespace-nowrap">Pool SKU</th>
                    <th className="px-1.5 py-2.5 text-right">Qty</th>
                    <th className="px-1.5 py-2.5 text-right">Gross</th>
                    <th className="px-1.5 py-2.5 text-right">Buyer Ship</th>
                    <th className="px-1.5 py-2.5 text-right">FVF</th>
                    <th className="px-1.5 py-2.5 text-right">Ad Fee</th>
                    <th className="px-1.5 py-2.5 text-right">Label</th>
                    <th className="px-1.5 py-2.5 text-right">Refund</th>
                    <th className="px-2 py-2.5 text-right">Net (fx)</th>
                    <th className="px-1.5 py-2.5 text-center">Excl</th>
                    <th className="px-1.5 py-2.5 min-w-[180px]">Notes</th>
                    <th className="px-1.5 py-2.5 w-8"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-800/70">
                  {pagedTransactions.map((t) => {
                    const bind = (
                      col: (typeof TX_COLS)[number],
                      rawVal: string,
                      opts?: {
                        type?: 'text' | 'number' | 'money' | 'date';
                        align?: 'left' | 'right';
                        display?: React.ReactNode;
                        className?: string;
                      }
                    ) => (
                      <SheetCell
                        cellKey={`tx:${t.id}:${col}`}
                        value={rawVal}
                        displayValue={opts?.display}
                        type={opts?.type ?? 'text'}
                        align={opts?.align ?? 'left'}
                        className={opts?.className}
                        isActive={
                          activeCell?.table === 'tx' &&
                          activeCell.rowId === t.id &&
                          activeCell.col === col
                        }
                        saveState={cellStates[`tx:${t.id}:${col}`]}
                        onActivate={() => setActiveCell({ table: 'tx', rowId: t.id, col })}
                        onCommit={(v) => patchSaleCell(t.id, col, v, rawVal)}
                        onCancel={() => setActiveCell(null)}
                        onNavigate={(dir) => navigateGrid('tx', txRowIds, TX_COLS, t.id, col, dir)}
                      />
                    );

                    return (
                      <tr
                        key={t.id}
                        className={`hover:bg-gray-800/30 transition ${
                          t.excludedFromStats ? 'opacity-65' : ''
                        }`}
                      >
                        <td className="px-1 py-0.5 whitespace-nowrap text-gray-300">
                          {bind('sale_date', t.saleDate, { type: 'date' })}
                        </td>
                        <td className="px-1 py-0.5 whitespace-nowrap font-mono text-[11px] text-gray-300">
                          {bind('order_number', t.orderNumber)}
                        </td>
                        <td className="px-1 py-0.5 whitespace-nowrap text-gray-400">
                          {bind('sales_record_number', t.salesRecordNumber)}
                        </td>
                        <td className="px-1 py-0.5 whitespace-nowrap font-mono text-[11px] text-gray-400">
                          {bind('ebay_item_id', t.itemId)}
                        </td>
                        <td className="px-1 py-0.5 text-gray-200 max-w-[260px]">
                          {bind('item_title', t.title)}
                        </td>
                        <td className="px-1 py-0.5 whitespace-nowrap font-mono text-[11px] text-green-300">
                          {bind('sku', t.rawSku, {
                            display: <span>{t.poolSku}</span>,
                          })}
                        </td>
                        <td className="px-1 py-0.5 w-14 text-gray-300">
                          {bind('quantity_sold', String(t.qty), { type: 'number', align: 'right' })}
                        </td>
                        <td className="px-1 py-0.5 w-20">
                          {bind('sold_for', String(t.grossSale), {
                            type: 'money',
                            align: 'right',
                            display: <span>{fmtMoney(t.grossSale)}</span>,
                          })}
                        </td>
                        <td className="px-1 py-0.5 w-20">
                          {bind('order_shipping_cost', String(t.storedBuyerShipping), {
                            type: 'money',
                            align: 'right',
                            display: (
                              <span
                                className={
                                  t.hasOverstatedShipping ? 'text-amber-300 font-medium' : 'text-gray-300'
                                }
                              >
                                {fmtMoney(t.buyerShipping)}
                              </span>
                            ),
                          })}
                        </td>
                        <td className="px-1 py-0.5 w-20">
                          {bind('ebay_fee', String(t.finalValueFee), {
                            type: 'money',
                            align: 'right',
                            display: (
                              <span className={t.isEstimatedFvf ? 'text-amber-300/90' : 'text-red-300'}>
                                {fmtMoney(t.finalValueFee)}
                              </span>
                            ),
                          })}
                        </td>
                        <td className="px-1 py-0.5 w-20">
                          {bind('advertising_fee', t.adFee !== null ? String(t.adFee) : '', {
                            type: 'money',
                            align: 'right',
                            display:
                              t.adFee !== null ? (
                                <span className="text-gray-300">{fmtMoney(t.adFee)}</span>
                              ) : (
                                <span className="text-gray-600">—</span>
                              ),
                          })}
                        </td>
                        <td className="px-1 py-0.5 w-20">
                          {bind('shipping_cost', t.shippingLabel !== null ? String(t.shippingLabel) : '', {
                            type: 'money',
                            align: 'right',
                            display:
                              t.shippingLabel !== null ? (
                                <span className="text-gray-300">{fmtMoney(t.shippingLabel)}</span>
                              ) : (
                                <span className="text-gray-600">—</span>
                              ),
                          })}
                        </td>
                        <td className="px-1 py-0.5 w-20">
                          {bind('refund_amount', t.refunds > 0 ? String(t.refunds) : '', {
                            type: 'money',
                            align: 'right',
                            display:
                              t.refunds > 0 ? (
                                <span className="text-red-400 font-medium">{fmtMoney(t.refunds)}</span>
                              ) : (
                                <span className="text-gray-600">$0.00</span>
                              ),
                          })}
                        </td>
                        <td
                          className={`px-2 py-1 text-right tabular-nums font-semibold ${moneyTone(t.netAmount)}`}
                          title="Auto-calculated: Gross + Buyer Ship - FVF - Ad - Label - Refund"
                        >
                          {fmtMoney(t.netAmount)}
                        </td>
                        <td className="px-1.5 py-1 text-center">
                          <input
                            type="checkbox"
                            checked={t.excludedFromStats}
                            onChange={(e) =>
                              patchSaleCell(
                                t.id,
                                'exclude_from_stats',
                                e.target.checked,
                                String(t.excludedFromStats)
                              )
                            }
                            className="accent-green-500 cursor-pointer"
                            title="Exclude from stats"
                          />
                        </td>
                        <td className="px-1 py-0.5 max-w-[240px] text-[11px] text-gray-400">
                          {bind('cfo_notes', t.customNotes, {
                            display: (
                              <span className="truncate" title={t.notes}>
                                {t.notes || <span className="text-gray-600">—</span>}
                              </span>
                            ),
                          })}
                        </td>
                        <td className="px-1 py-0.5 text-right">
                          <button
                            onClick={() => handleDeleteRow('sale', t.id)}
                            title="Delete transaction row"
                            className="p-1 text-gray-600 hover:text-red-400 transition"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {pagedTransactions.length === 0 && (
                    <tr>
                      <td colSpan={17} className="px-4 py-8 text-center text-gray-500">
                        No transactions match the current filters.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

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
            TAB 4: ACQUISITIONS (Full Spreadsheet Grid)
           ════════════════════════════════════════════════════════════════════ */}
        {activeTab === 'acquisitions' && (
          <div className="space-y-4">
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
                    {filteredAcquisitions.length.toLocaleString()} rows · Click any cell to edit; Unit Cost &amp; summaries recalculate live.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-gray-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      value={acqSearch}
                      onChange={(e) => setAcqSearch(e.target.value)}
                      placeholder="Pool SKU, vendor, desc..."
                      className="bg-gray-950 border border-gray-800 rounded-lg pl-8 pr-3 py-1.5 text-xs text-gray-200 w-48"
                    />
                  </div>
                  <button
                    onClick={() => handleAddRow('purchase')}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-green-600 hover:bg-green-500 text-xs font-medium text-white transition"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Row</span>
                  </button>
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
                <table className="w-full text-xs text-left border-collapse">
                  <thead className="bg-gray-950/70 text-[11px] text-gray-400 uppercase tracking-wider border-b border-gray-800">
                    <tr>
                      <th className="px-1.5 py-2.5">Date</th>
                      <th className="px-1.5 py-2.5">Pool SKU</th>
                      <th className="px-1.5 py-2.5">Type</th>
                      <th className="px-1.5 py-2.5">Vendor</th>
                      <th className="px-1.5 py-2.5 min-w-[180px]">Description</th>
                      <th className="px-1.5 py-2.5 text-right">Qty</th>
                      <th className="px-1.5 py-2.5 text-right">Total Cost</th>
                      <th className="px-2 py-2.5 text-right">Unit (fx)</th>
                      <th className="px-1.5 py-2.5">Raw Box Size</th>
                      <th className="px-1.5 py-2.5 min-w-[160px]">Notes</th>
                      <th className="px-1.5 py-2.5 w-8"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-800/70">
                    {filteredAcquisitions.map((a) => {
                      const bind = (
                        col: (typeof ACQ_COLS)[number],
                        rawVal: string,
                        opts?: {
                          type?: 'text' | 'number' | 'money' | 'date' | 'select';
                          options?: { value: string; label: string }[];
                          align?: 'left' | 'right';
                          display?: React.ReactNode;
                          className?: string;
                        }
                      ) => (
                        <SheetCell
                          cellKey={`acq:${a.id}:${col}`}
                          value={rawVal}
                          displayValue={opts?.display}
                          type={opts?.type ?? 'text'}
                          options={opts?.options}
                          align={opts?.align ?? 'left'}
                          className={opts?.className}
                          isActive={
                            activeCell?.table === 'acq' &&
                            activeCell.rowId === a.id &&
                            activeCell.col === col
                          }
                          saveState={cellStates[`acq:${a.id}:${col}`]}
                          onActivate={() => setActiveCell({ table: 'acq', rowId: a.id, col })}
                          onCommit={(v) => patchPurchaseCell(a.id, col, v, rawVal)}
                          onCancel={() => setActiveCell(null)}
                          onNavigate={(dir) => navigateGrid('acq', acqRowIds, ACQ_COLS, a.id, col, dir)}
                        />
                      );

                      return (
                        <tr key={a.id} className="hover:bg-gray-800/30 transition">
                          <td className="px-1 py-0.5 whitespace-nowrap text-gray-300">
                            {bind('purchase_date', a.date, { type: 'date' })}
                          </td>
                          <td className="px-1 py-0.5 whitespace-nowrap font-mono text-[11px] text-green-300">
                            {bind('sku', a.poolSku === 'UNASSIGNED' ? '' : a.poolSku, {
                              display: <span>{a.poolSku}</span>,
                            })}
                          </td>
                          <td className="px-1 py-0.5 whitespace-nowrap w-32">
                            {bind('cfo_acq_type', a.type, {
                              type: 'select',
                              options: acqTypeOptions,
                              display: (
                                <span className={a.type === '' ? 'text-amber-300' : 'text-gray-200'}>
                                  {a.type || '— Unmapped —'}
                                </span>
                              ),
                            })}
                          </td>
                          <td className="px-1 py-0.5 whitespace-nowrap text-gray-300">
                            {bind('bought_from', a.vendor)}
                          </td>
                          <td className="px-1 py-0.5 text-gray-200 max-w-[240px]">
                            {bind('cfo_description', a.description)}
                          </td>
                          <td className="px-1 py-0.5 w-16 text-gray-300">
                            {bind('quantity', String(a.qty), { type: 'number', align: 'right' })}
                          </td>
                          <td className="px-1 py-0.5 w-24 font-medium text-white">
                            {bind('cost', String(a.totalCost), {
                              type: 'money',
                              align: 'right',
                              display: <span>{fmtMoney(a.totalCost)}</span>,
                            })}
                          </td>
                          <td
                            className="px-2 py-1 text-right tabular-nums text-gray-400"
                            title="Auto-calculated: Total Cost / Qty"
                          >
                            {fmtMoney(a.unitCost)}
                          </td>
                          <td className="px-1 py-0.5 whitespace-nowrap text-gray-400">
                            {bind('box_size', a.rawBoxSize)}
                          </td>
                          <td className="px-1 py-0.5 text-[11px] text-gray-400 max-w-[220px]">
                            {bind('notes', a.notes)}
                          </td>
                          <td className="px-1 py-0.5 text-right">
                            <button
                              onClick={() => handleDeleteRow('purchase', a.id)}
                              title="Delete acquisition row"
                              className="p-1 text-gray-600 hover:text-red-400 transition"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}

        {/* ════════════════════════════════════════════════════════════════════
            TAB 5: SUPPLIES & OVERHEAD (Full Spreadsheet Grid)
           ════════════════════════════════════════════════════════════════════ */}
        {activeTab === 'supplies' && (
          <div className="space-y-5">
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

            <form
              onSubmit={handleAddSupply}
              className="bg-gray-900 border border-gray-800 rounded-xl p-4 space-y-3"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wider">
                  Add Supply / Overhead Row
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

            <section className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
              <div className="p-4 border-b border-gray-800 flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-white">Supplies &amp; Overhead Ledger</h3>
                  <p className="text-xs text-gray-500">Click any cell to edit inline; Total Cost = Qty × Unit Cost.</p>
                </div>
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
                <table className="w-full text-xs text-left border-collapse">
                  <thead className="bg-gray-950/70 text-[11px] text-gray-400 uppercase tracking-wider border-b border-gray-800">
                    <tr>
                      <th className="px-1.5 py-2.5">Date</th>
                      <th className="px-2 py-2.5">Month (fx)</th>
                      <th className="px-1.5 py-2.5">Category</th>
                      <th className="px-1.5 py-2.5 min-w-[200px]">Item / Description</th>
                      <th className="px-1.5 py-2.5">Vendor</th>
                      <th className="px-1.5 py-2.5 text-right">Qty</th>
                      <th className="px-1.5 py-2.5 text-right">Unit Cost</th>
                      <th className="px-2 py-2.5 text-right">Total (fx)</th>
                      <th className="px-1.5 py-2.5">Notes</th>
                      <th className="px-1.5 py-2.5 w-8"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-800/70">
                    {ledger.supplies.map((s) => {
                      const bind = (
                        col: (typeof SUP_COLS)[number],
                        rawVal: string,
                        opts?: {
                          type?: 'text' | 'number' | 'money' | 'date' | 'select';
                          options?: { value: string; label: string }[];
                          align?: 'left' | 'right';
                          display?: React.ReactNode;
                        }
                      ) => (
                        <SheetCell
                          cellKey={`sup:${s.id}:${col}`}
                          value={rawVal}
                          displayValue={opts?.display}
                          type={opts?.type ?? 'text'}
                          options={opts?.options}
                          align={opts?.align ?? 'left'}
                          isActive={
                            activeCell?.table === 'sup' &&
                            activeCell.rowId === s.id &&
                            activeCell.col === col
                          }
                          saveState={cellStates[`sup:${s.id}:${col}`]}
                          onActivate={() => setActiveCell({ table: 'sup', rowId: s.id, col })}
                          onCommit={(v) => patchSupplyCell(s.id, col, v, rawVal)}
                          onCancel={() => setActiveCell(null)}
                          onNavigate={(dir) => navigateGrid('sup', supRowIds, SUP_COLS, s.id, col, dir)}
                        />
                      );

                      return (
                        <tr key={s.id} className="hover:bg-gray-800/30 transition">
                          <td className="px-1 py-0.5 whitespace-nowrap text-gray-300">
                            {bind('purchase_date', s.date, { type: 'date' })}
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap text-gray-500">{s.month}</td>
                          <td className="px-1 py-0.5 whitespace-nowrap w-36">
                            {bind('category', s.category, { type: 'select', options: supplyCatOptions })}
                          </td>
                          <td className="px-1 py-0.5 text-gray-100">
                            {bind('item_description', s.description)}
                          </td>
                          <td className="px-1 py-0.5 text-gray-300">
                            {bind('vendor', s.vendor)}
                          </td>
                          <td className="px-1 py-0.5 w-20 text-gray-300">
                            {bind('qty', String(s.qty), { type: 'number', align: 'right' })}
                          </td>
                          <td className="px-1 py-0.5 w-24 text-gray-300">
                            {bind('unit_cost', String(s.unitCost), {
                              type: 'money',
                              align: 'right',
                              display: <span>{fmtMoney(s.unitCost)}</span>,
                            })}
                          </td>
                          <td
                            className="px-2 py-1 text-right tabular-nums font-semibold text-white"
                            title="Auto-calculated: Qty * Unit Cost"
                          >
                            {fmtMoney(s.totalCost)}
                          </td>
                          <td className="px-1 py-0.5 text-gray-400">
                            {bind('notes', s.notes)}
                          </td>
                          <td className="px-1 py-0.5 text-right">
                            <button
                              onClick={() => handleDeleteRow('supply', s.id)}
                              title="Delete supply row"
                              className="p-1 text-gray-600 hover:text-red-400 transition"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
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
    <th className={`px-2 py-2.5 ${align === 'right' ? 'text-right' : 'text-left'}`}>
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
