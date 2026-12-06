// Pure helpers for the print-failure Discord alerts (no I/O, so they can be unit tested).
//
// Model: when a print is *expected* (a packing slip was generated, a reprint was
// queued, a label file showed up) the agent calls expect(). When the print
// finishes it calls done(). If a print is still pending PRINT_ALERT_AFTER_MS
// later, ONE alert goes to Discord. A print that throws alerts right away.
// Each (type, id) pair alerts at most once until it prints successfully.

export const DEFAULT_ALERT_AFTER_MS = 5 * 60_000;
export const MIN_ALERT_AFTER_MS = 2 * 60_000;
/** An expectation older than this at the moment we first see it is treated as "just seen" (avoids alert floods for stale rows after a restart). */
export const MAX_EXPECTED_AGE_MS = 24 * 60 * 60_000;
/** Remembered alerts are dropped after this long. */
export const ALERTED_TTL_MS = 14 * 24 * 60 * 60_000;
export const MAX_REASON_LENGTH = 300;

const TYPE_LABEL = {
  slip: 'Packing slip',
  label: 'Shipping label',
  realtime: 'Print agent live connection',
};

/**
 * Resolve the alert delay. `raw` is the PRINT_ALERT_AFTER_MS env value.
 * Missing / junk -> 5 min. Anything below 2 min is raised to 2 min.
 */
export function resolveAlertAfterMs(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return DEFAULT_ALERT_AFTER_MS;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_ALERT_AFTER_MS;
  return Math.max(MIN_ALERT_AFTER_MS, Math.floor(n));
}

export function alertKey(type, id) {
  return `${type}:${id}`;
}

/** Turn a timestamp (ISO string / ms / Date) into ms. Missing, invalid, future, or ancient values become `now`. */
export function resolveExpectedAt(raw, now, maxAgeMs = MAX_EXPECTED_AGE_MS) {
  if (raw === undefined || raw === null || raw === '') return now;
  const ms = raw instanceof Date ? raw.getTime() : typeof raw === 'number' ? raw : Date.parse(String(raw));
  if (!Number.isFinite(ms)) return now;
  if (ms > now) return now;
  if (now - ms > maxAgeMs) return now;
  return ms;
}

export function cleanReason(reason) {
  if (reason === undefined || reason === null) return '';
  const text = String(reason?.message ?? reason).replace(/\s+/g, ' ').trim();
  return text.length > MAX_REASON_LENGTH ? `${text.slice(0, MAX_REASON_LENGTH - 1)}…` : text;
}

/** Add (or keep) an expectation. The earliest expectedAt wins. Returns a new map. */
/**
 * A missing inbox/saved PDF is not a hard failure: the Sales-page reprint may
 * race the folder watcher, or the file may not have been dropped yet.
 */
export function isMissingLabelPdf(reason) {
  return /No shipping-label PDF found/i.test(String(reason?.message ?? reason ?? ''));
}

/**
 * Add (or keep) an expectation. The earliest expectedAt wins, but a timestamp
 * that is already past the alert delay is clamped to `now`. Otherwise a catch-up
 * or realtime event for a slip generated >5 min ago would alert immediately,
 * even as the agent is printing it.
 */
export function addExpected(pending, { type, id, expectedAt, detail }, now, alertAfterMs = DEFAULT_ALERT_AFTER_MS) {
  const key = alertKey(type, id);
  const next = { ...pending };
  const prev = next[key];
  const delay = Number.isFinite(alertAfterMs) && alertAfterMs > 0 ? alertAfterMs : DEFAULT_ALERT_AFTER_MS;
  let at = resolveExpectedAt(expectedAt, now);
  if (now - at >= delay) at = now;
  next[key] = {
    type,
    id: String(id),
    expectedAt: prev ? Math.min(prev.expectedAt, at) : at,
    detail: detail || prev?.detail || '',
    lastError: prev?.lastError || '',
  };
  return next;
}

/** Remember the latest error for a pending item (shown as the likely reason if it goes overdue). */
export function addError(pending, { type, id, reason }) {
  const key = alertKey(type, id);
  if (!pending[key]) return pending;
  return { ...pending, [key]: { ...pending[key], lastError: cleanReason(reason) } };
}

/** Mark finished: forget the expectation AND the alerted flag, so a later failure can alert again. */
export function markDone(pending, alerted, type, id) {
  const key = alertKey(type, id);
  const nextPending = { ...pending };
  const nextAlerted = { ...alerted };
  delete nextPending[key];
  delete nextAlerted[key];
  return { pending: nextPending, alerted: nextAlerted };
}

/** Pending items older than alertAfterMs that have not alerted yet, oldest first. */
export function findOverdue(pending, alerted, now, alertAfterMs) {
  return Object.entries(pending)
    .filter(([key, item]) => !alerted[key] && now - item.expectedAt >= alertAfterMs)
    .map(([, item]) => item)
    .sort((a, b) => a.expectedAt - b.expectedAt);
}

export function pruneAlerted(alerted, now, ttlMs = ALERTED_TTL_MS) {
  const next = {};
  for (const [key, at] of Object.entries(alerted || {})) {
    if (typeof at === 'number' && now - at < ttlMs) next[key] = at;
  }
  return next;
}

export function describeAge(ms) {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 120) return `${minutes} min`;
  return `${Math.round(minutes / 60)} h`;
}

function subject(item) {
  const label = TYPE_LABEL[item.type] || item.type;
  if (item.type === 'realtime') return label;
  // Label files, and slips for a label that matched no single order, are keyed by file name.
  const what = (item.type === 'label' || item.type === 'slip') && item.id.includes('.') ? `file ${item.id}` : `order ${item.id}`;
  return `${label} for ${what}${item.detail ? ` (${item.detail})` : ''}`;
}

/** Discord text for a print that is still pending after the delay. */
export function formatOverdueAlert(item, now) {
  const age = describeAge(now - item.expectedAt);
  if (item.type === 'realtime') {
    return [
      `⚠️ Print agent has been disconnected from live updates for ${age}.`,
      'New packing slips will not auto-print until it reconnects. Restart the print agent if this persists.',
      item.lastError ? `Last error: ${item.lastError}` : '',
    ].filter(Boolean).join('\n');
  }
  const why = item.lastError
    ? `Last error: ${item.lastError}`
    : 'No print attempt has finished yet. Is the print agent running and is the printer on?';
  return `⚠️ ${subject(item)} has not printed after ${age}.\n${why}`;
}

/** Discord text for a print that failed right away. */
export function formatFailureAlert({ type, id, detail, reason }) {
  const why = cleanReason(reason);
  return `❌ ${subject({ type, id, detail: detail || '' })} failed to print.${why ? `\nReason: ${why}` : ''}`;
}
