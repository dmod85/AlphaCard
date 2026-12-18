export interface DbErrorLike {
  code?: string | null;
  message?: string | null;
}

export function isMissingRelationError(
  error: DbErrorLike | null | undefined,
  tableName: string
): boolean {
  if (!error) return false;
  const code = error.code ?? '';
  const msg = error.message ?? '';
  const tableRe = new RegExp(`\\b${tableName}\\b`, 'i');
  if (code === '42P01' || code === 'PGRST205') {
    return !msg || tableRe.test(msg);
  }
  return tableRe.test(msg) && /does not exist|schema cache|could not find the table/i.test(msg);
}

export function isMissingColumnError(
  error: DbErrorLike | null | undefined,
  columns: readonly string[]
): boolean {
  if (!error) return false;
  const code = error.code ?? '';
  const msg = error.message ?? '';
  if (code === '42703' || code === 'PGRST204') return true;
  return (
    columns.some((col) => new RegExp(`\\b${col}\\b`, 'i').test(msg)) &&
    /does not exist|schema cache|could not find/i.test(msg)
  );
}

/**
 * Remove only the column(s) actually named as missing in the database error.
 * If the error does not identify a specific column, remove all candidate columns.
 */
export function stripMissingColumns<T extends Record<string, unknown>>(
  row: T,
  error: DbErrorLike | null | undefined,
  candidateColumns: readonly string[]
): Record<string, unknown> {
  const msg = error?.message ?? '';
  const named = candidateColumns.filter((col) => new RegExp(`\\b${col}\\b`, 'i').test(msg));
  const toStrip = new Set(named.length > 0 ? named : candidateColumns);
  const next: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (!toStrip.has(k)) next[k] = v;
  }
  return next;
}
