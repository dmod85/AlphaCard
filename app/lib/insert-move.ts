/**
 * Pure logic for the "Move Insert -> Insert Set" bulk action.
 *
 * Two approved groups, both decided on the FRESH eBay item specifics:
 *   insert_only  Insert filled, Insert Set empty  -> Insert Set = Insert value, Insert removed
 *   duplicate    both filled, same trimmed value  -> Insert removed
 * Anything else (differ, none, multi-valued) is never touched.
 */

export interface Spec {
  name: string;
  value: string;
  /** All values when a specific is multi-valued on eBay (value is the first). */
  values?: string[];
}

export const INSERT = 'Insert';
export const INSERT_SET = 'Insert Set';

export type MoveGroup = 'insert_only' | 'duplicate';
export type InsertKind = MoveGroup | 'differ' | 'none' | 'multi_value';

export const APPROVED_LIVE_TOTAL = 298; // 122 insert_only + 176 duplicate
export const LIVE_CONFIRM_THRESHOLD = 330; // ~10% over approved

export const STOP_MAX_CONSECUTIVE_ERRORS = 5;
export const STOP_MAX_FAILURE_RATE = 0.03;
// The rate rule needs a meaningful sample; consecutive errors protect the start.
export const STOP_MIN_SAMPLE = 20;

const norm = (s: string) => s.trim().toLowerCase();

export function specValues(s: Spec): string[] {
  const all = s.values && s.values.length > 0 ? s.values : [s.value];
  return all.map((v) => (v ?? '').trim()).filter(Boolean);
}

function pairsNamed(specs: Spec[], name: string): Spec[] {
  return specs.filter((s) => norm(s.name) === norm(name));
}

export function classifyInsertMove(specs: Spec[]): { kind: InsertKind; insert: string; insertSet: string } {
  const insertPairs = pairsNamed(specs, INSERT);
  const setPairs = pairsNamed(specs, INSERT_SET);
  const insertVals = insertPairs.flatMap(specValues);
  const setVals = setPairs.flatMap(specValues);
  const insert = insertVals[0] ?? '';
  const insertSet = setVals[0] ?? '';

  if (insertVals.length > 1 || setVals.length > 1) return { kind: 'multi_value', insert, insertSet };
  if (!insert) return { kind: 'none', insert, insertSet };
  if (!insertSet) return { kind: 'insert_only', insert, insertSet };
  if (insert === insertSet || norm(insert) === norm(insertSet)) return { kind: 'duplicate', insert, insertSet };
  return { kind: 'differ', insert, insertSet };
}

/** Returns the new full specifics list. Throws if the fresh data no longer qualifies for `group`. */
export function applyInsertMove(specs: Spec[], group: MoveGroup): Spec[] {
  const c = classifyInsertMove(specs);
  if (c.kind !== group) {
    throw new Error(`Listing is now "${c.kind}", not "${group}" - not moving`);
  }
  const out: Spec[] = [];
  for (const s of specs) {
    const n = norm(s.name);
    if (n === norm(INSERT)) {
      if (group === 'insert_only') out.push({ name: INSERT_SET, value: c.insert });
      continue;
    }
    if (n === norm(INSERT_SET) && group === 'insert_only') continue; // the empty placeholder
    out.push(s);
  }
  return out;
}

function sameSpec(a: Spec, b: Spec): boolean {
  const av = specValues(a);
  const bv = specValues(b);
  return norm(a.name) === norm(b.name) && av.length === bv.length && av.every((v, i) => v === bv[i]);
}

/** Checks a re-read of the listing after the revise. */
export function verifyInsertMove(
  before: Spec[],
  after: Spec[],
  group: MoveGroup,
  beforeTitle?: string,
  afterTitle?: string
): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  const c = classifyInsertMove(before);
  if (pairsNamed(after, INSERT).flatMap(specValues).length > 0) problems.push('Insert is still present');
  const setVals = pairsNamed(after, INSERT_SET).flatMap(specValues);
  const expected = group === 'insert_only' ? c.insert : c.insertSet;
  if (setVals.length !== 1 || setVals[0] !== expected) {
    problems.push(`Insert Set is "${setVals.join(' / ')}", expected "${expected}"`);
  }
  const others = (list: Spec[]) => list.filter((s) => norm(s.name) !== norm(INSERT) && norm(s.name) !== norm(INSERT_SET));
  const bo = others(before);
  const ao = others(after);
  for (const b of bo) {
    const match = ao.find((a) => norm(a.name) === norm(b.name));
    if (!match) problems.push(`"${b.name}" is missing after the revise`);
    else if (!sameSpec(b, match)) problems.push(`"${b.name}" changed`);
  }
  for (const a of ao) {
    if (!bo.some((b) => norm(b.name) === norm(a.name))) problems.push(`"${a.name}" appeared after the revise`);
  }
  if (beforeTitle !== undefined && afterTitle !== undefined && beforeTitle !== afterTitle) {
    problems.push('title changed');
  }
  return { ok: problems.length === 0, problems };
}

export function shouldStopRun(s: {
  attempted: number;
  failed: number;
  consecutiveErrors: number;
}): 'consecutive_errors' | 'failure_rate' | null {
  if (s.consecutiveErrors >= STOP_MAX_CONSECUTIVE_ERRORS) return 'consecutive_errors';
  if (s.attempted >= STOP_MIN_SAMPLE && s.failed / s.attempted > STOP_MAX_FAILURE_RATE) return 'failure_rate';
  return null;
}

export type MoveResult =
  | 'revised'
  | 'failed'
  | 'verify_failed'
  | 'skipped_ended'
  | 'skipped_differ'
  | 'skipped_not_qualifying';

export interface MoveLogRow {
  itemId: string;
  group: string;
  before: string;
  after: string;
  result: MoveResult;
  verified: boolean;
  error: string;
  at: string;
}

export function canaryPassed(results: MoveLogRow[]): boolean {
  return results.length === 3 && results.every((r) => r.result === 'revised' && r.verified);
}

export function summarizeGroups(kinds: InsertKind[]) {
  const s = { insert_only: 0, duplicate: 0, differ: 0, none: 0, multi_value: 0, movable: 0, total: kinds.length };
  for (const k of kinds) s[k] += 1;
  s.movable = s.insert_only + s.duplicate;
  return s;
}

export function needsLiveConfirmation(movable: number): boolean {
  return movable > LIVE_CONFIRM_THRESHOLD;
}

/** 1 to 2 seconds between revisions. `rand` is Math.random(). */
export function pacingDelayMs(rand: number): number {
  return 1000 + Math.min(Math.max(rand, 0), 1) * 1000;
}

export function describeInsertFields(specs: Spec[]): string {
  const ins = pairsNamed(specs, INSERT).flatMap(specValues).join(' / ');
  const set = pairsNamed(specs, INSERT_SET).flatMap(specValues).join(' / ');
  return `Insert=${ins} | Insert Set=${set}`;
}

const CSV_COLUMNS = ['item_id', 'group', 'before', 'after', 'result', 'verified', 'error', 'at'] as const;

function csvCell(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function logToCsv(rows: MoveLogRow[]): string {
  const lines = [CSV_COLUMNS.join(',')];
  for (const r of rows) {
    lines.push(
      [r.itemId, r.group, r.before, r.after, r.result, String(r.verified), r.error, r.at].map(csvCell).join(',')
    );
  }
  return lines.join('\r\n');
}
