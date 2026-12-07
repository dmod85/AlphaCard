'use client';

import { useEffect, useRef, useState } from 'react';

/** Shared cap for long or multi-value item-specific cells in the listing grid. */
export const SPECIFIC_CELL_MAX_WIDTH_CLASS = 'max-w-[240px]';
/** Tailwind `truncate` is overflow-hidden, text-ellipsis, and whitespace-nowrap. */
export const SPECIFIC_CELL_TRUNCATE_CLASS = 'max-w-[240px] truncate';

export function EditableGridCell({
  value,
  edited,
  isEditing,
  submitResult,
  highlightEmpty,
  truncate,
  onStartEdit,
  onCommit,
  onCancel,
  onNavigate,
}: {
  value: string;
  edited: boolean;
  isEditing: boolean;
  submitResult?: 'pending' | 'success' | string;
  highlightEmpty?: boolean;
  /** Cap the display width and ellipsize; the full value stays in the tooltip and in the editor. */
  truncate?: boolean;
  onStartEdit: () => void;
  onCommit: (val: string) => void;
  onCancel: () => void;
  onNavigate?: (dir: 'up' | 'down' | 'left' | 'right') => void;
}) {
  const [draft, setDraft] = useState(value);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isEditing) {
      setDraft(value);
      setTimeout(() => inputRef.current?.select(), 0);
    }
  }, [isEditing, value]);

  if (isEditing) {
    return (
      <input
        ref={inputRef}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => onCommit(draft)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); onCommit(draft); onNavigate?.(e.shiftKey ? 'up' : 'down'); }
          if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
          if (e.key === 'Tab') { e.preventDefault(); onCommit(draft); onNavigate?.(e.shiftKey ? 'left' : 'right'); }
        }}
        className={
          truncate
            ? 'w-auto min-w-[240px] max-w-[min(90vw,72rem)] bg-gray-800 border border-green-500/60 rounded px-2 py-0.5 text-xs text-white outline-none focus:border-green-400'
            : 'w-full min-w-[80px] max-w-[200px] bg-gray-800 border border-green-500/60 rounded px-2 py-0.5 text-xs text-white outline-none focus:border-green-400'
        }
        autoFocus
      />
    );
  }

  const isPending = submitResult === 'pending';
  const isSuccess = submitResult === 'success';
  const isError = submitResult && submitResult !== 'pending' && submitResult !== 'success';
  const isFlaggedEmpty = highlightEmpty && !value && !edited && !isSuccess && !isError;

  const tooltip = truncate && value
    ? (isError ? `${value}\n${submitResult}` : value)
    : isError
      ? String(submitResult)
      : edited
        ? 'Edited — click to change'
        : isFlaggedEmpty
          ? 'Missing required field — click to fill in'
          : 'Click to edit';

  return (
    <div
      onClick={isPending ? undefined : onStartEdit}
      className={`
        group relative min-w-[60px] rounded px-1.5 py-0.5 text-xs cursor-text transition-all
        ${truncate ? SPECIFIC_CELL_TRUNCATE_CLASS : ''}
        ${isPending ? 'opacity-50 cursor-not-allowed' : 'hover:bg-gray-700/60'}
        ${edited && !isSuccess && !isError ? 'bg-amber-500/10 border border-amber-500/30' : ''}
        ${isSuccess ? 'bg-green-500/10 border border-green-500/30' : ''}
        ${isError ? 'bg-red-500/10 border border-red-500/30' : ''}
        ${isFlaggedEmpty ? 'bg-red-500/20 border border-red-500/40' : ''}
      `}
      title={tooltip}
    >
      {value ? (
        <span className={isSuccess ? 'text-green-300' : isError ? 'text-red-300' : edited ? 'text-amber-200' : 'text-gray-200'}>
          {value}
        </span>
      ) : (
        <span className={isFlaggedEmpty ? 'text-red-400' : 'text-gray-700 group-hover:text-gray-500 transition-colors'}>—</span>
      )}
      {isSuccess && <span className="ml-1 text-green-400 text-[9px]">✓</span>}
      {isError && <span className="ml-1 text-red-400 text-[9px]" title={String(submitResult)}>✗</span>}
      {edited && !isSuccess && !isError && (
        <span className="absolute -top-1 -right-1 w-1.5 h-1.5 bg-amber-400 rounded-full" />
      )}
    </div>
  );
}
