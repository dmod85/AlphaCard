'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { BLANK_FILTER_VALUE } from '@/app/lib/listing-value-filters';

const MAX_RENDERED_OPTIONS = 300;

/** Funnel button in a column header. Shows how many values are selected. */
export function ValueFilterButton({
  col,
  count,
  open,
  onOpen,
}: {
  col: string;
  count: number;
  open: boolean;
  onOpen: (rect: DOMRect) => void;
}) {
  const active = count > 0;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onOpen((e.currentTarget as HTMLElement).getBoundingClientRect());
      }}
      className={`ml-1 px-1 py-0.5 rounded text-[10px] transition-all select-none border ${active || open
        ? 'opacity-100 text-amber-300 bg-amber-500/20 border-amber-500/40'
        : 'opacity-60 group-hover/hdr:opacity-100 border-transparent text-gray-500 hover:text-amber-300 hover:bg-amber-500/10'
        }`}
      title={active ? `Filtering ${col} by ${count} value${count === 1 ? '' : 's'}` : `Filter by ${col} values`}
      aria-label={`Filter ${col}`}
    >
      ⛃{active ? <span className="ml-0.5 font-semibold">{count}</span> : null}
    </button>
  );
}

/**
 * Checkbox list of a column's values, opened from the header funnel. Fixed
 * positioned under the button so the table's scroll container can't clip it.
 */
export function ValueFilterMenu({
  col,
  anchor,
  options,
  selected,
  loading,
  error,
  onToggle,
  onClear,
  onClose,
}: {
  col: string;
  anchor: DOMRect;
  options: string[];
  selected: string[];
  loading: boolean;
  error: string | null;
  onToggle: (value: string) => void;
  onClear: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    // Selected values first so they stay visible, then the rest in order.
    const all = [
      ...selected.filter((v) => v !== BLANK_FILTER_VALUE),
      ...options.filter((v) => !selectedSet.has(v)),
    ];
    return q ? all.filter((v) => v.toLowerCase().includes(q)) : all;
  }, [options, selected, selectedSet, query]);

  const width = 288;
  const left = Math.max(8, Math.min(anchor.left, (typeof window !== 'undefined' ? window.innerWidth : 1200) - width - 8));
  const top = anchor.bottom + 6;

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={`Filter ${col}`}
      style={{ position: 'fixed', top, left, width }}
      className="z-50 bg-gray-900 border border-gray-700 rounded-lg shadow-2xl text-xs normal-case tracking-normal font-normal"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="px-3 pt-2.5 pb-2 border-b border-gray-800 flex items-center gap-2">
        <span className="text-amber-300 font-semibold">{col}</span>
        <span className="text-gray-500">{selected.length > 0 ? `${selected.length} selected` : 'any value'}</span>
        <button
          type="button"
          onClick={onClear}
          disabled={selected.length === 0}
          className="ml-auto text-gray-400 hover:text-red-300 disabled:opacity-30 disabled:hover:text-gray-400"
        >
          Clear
        </button>
      </div>
      <div className="px-3 py-2">
        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={`Search ${col} values…`}
          className="w-full bg-gray-950 border border-gray-700 rounded px-2 py-1 text-gray-200 placeholder-gray-600 focus:outline-none focus:border-amber-500/60"
        />
      </div>
      <div className="max-h-72 overflow-y-auto px-1 pb-2">
        {!query.trim() && (
          <label className="flex items-center gap-2 px-2 py-1 rounded hover:bg-gray-800 cursor-pointer text-gray-400 italic">
            <input
              type="checkbox"
              checked={selectedSet.has(BLANK_FILTER_VALUE)}
              onChange={() => onToggle(BLANK_FILTER_VALUE)}
              className="w-3.5 h-3.5 accent-amber-500"
            />
            (blank)
          </label>
        )}
        {shown.slice(0, MAX_RENDERED_OPTIONS).map((v) => (
          <label key={v} className="flex items-center gap-2 px-2 py-1 rounded hover:bg-gray-800 cursor-pointer text-gray-200">
            <input
              type="checkbox"
              checked={selectedSet.has(v)}
              onChange={() => onToggle(v)}
              className="w-3.5 h-3.5 accent-amber-500"
            />
            <span className="truncate" title={v}>{v}</span>
          </label>
        ))}
        {shown.length > MAX_RENDERED_OPTIONS && (
          <p className="px-2 py-1 text-gray-600">{(shown.length - MAX_RENDERED_OPTIONS).toLocaleString()} more — type to narrow</p>
        )}
        {loading && <p className="px-2 py-1 text-gray-500">Loading values…</p>}
        {error && <p className="px-2 py-1 text-amber-400/80">Couldn&apos;t load every value ({error}); showing values from loaded listings.</p>}
        {!loading && shown.length === 0 && <p className="px-2 py-1 text-gray-600">No values</p>}
      </div>
    </div>
  );
}

/** Active filters as chips, with per-column clear and clear-all. */
export function ValueFilterChips({
  filters,
  status,
  onClearColumn,
  onClearAll,
  onEdit,
}: {
  filters: Record<string, string[]>;
  status: React.ReactNode;
  onClearColumn: (col: string) => void;
  onClearAll: () => void;
  onEdit: (col: string, rect: DOMRect) => void;
}) {
  const cols = Object.keys(filters).filter((c) => filters[c].length > 0);
  if (cols.length === 0) return null;
  const label = (v: string) => (v === BLANK_FILTER_VALUE ? '(blank)' : v);
  return (
    <div className="bg-gray-900/80 border-b border-amber-500/30 px-5 py-2 flex items-center gap-2 flex-wrap text-xs">
      <span className="text-[10px] text-amber-400/80 uppercase tracking-widest font-semibold mr-1">Filters</span>
      {cols.map((col, i) => (
        <span key={col} className="flex items-center gap-1">
          {i > 0 && <span className="text-gray-600 text-[10px] mr-1">AND</span>}
          <span className="flex items-center bg-amber-500/15 border border-amber-500/40 text-amber-200 rounded-full pl-2.5 pr-1 py-0.5">
            <button
              type="button"
              onClick={(e) => onEdit(col, (e.currentTarget as HTMLElement).getBoundingClientRect())}
              className="hover:text-white"
              title={`${col}: ${filters[col].map(label).join(' OR ')}`}
            >
              <span className="text-amber-400/80">{col}:</span>{' '}
              {filters[col].length <= 2 ? filters[col].map(label).join(' or ') : `${label(filters[col][0])} +${filters[col].length - 1}`}
            </button>
            <button
              type="button"
              onClick={() => onClearColumn(col)}
              className="ml-1 w-4 h-4 rounded-full hover:bg-amber-500/30 text-amber-300"
              title={`Clear ${col} filter`}
              aria-label={`Clear ${col} filter`}
            >
              ✕
            </button>
          </span>
        </span>
      ))}
      <button type="button" onClick={onClearAll} className="ml-1 text-gray-400 hover:text-red-300 underline-offset-2 hover:underline">
        Clear all filters
      </button>
      <span className="ml-auto text-gray-500">{status}</span>
    </div>
  );
}
