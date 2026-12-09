// Pure helpers for retrying a shipping-label print after a Bluetooth glitch.
// No I/O, so they can be unit tested. The 5s inbox scan calls these and only
// reprints when decideLabelRetry says the backoff has elapsed.

/** Wait after the first failed attempt. Then doubles, up to LABEL_RETRY_MAX_DELAY_MS. */
export const LABEL_RETRY_INITIAL_MS = 45_000;
export const LABEL_RETRY_MAX_DELAY_MS = 4 * 60_000;
/** Failed attempts (the first print counts) before we give up. */
export const LABEL_RETRY_MAX_ATTEMPTS = 5;
/** Wall-clock cap from the first failure, including printer timeouts. */
export const LABEL_RETRY_MAX_TOTAL_MS = 15 * 60_000;

/**
 * True for transient Bluetooth failures (connect timeout, Errno 16 busy, BT
 * send timeout). Hard errors (missing Sumatra, bad PDF, no printer) are false.
 */
export function isRetryableLabelError(reason) {
  const text = String(reason?.message ?? reason ?? '');
  if (!text.trim()) return false;
  if (/Errno 16|Device or resource busy/i.test(text)) return true;
  if (/\bBT\b/i.test(text) && /timed out|timeout|busy|EHOSTDOWN|host is down|errno 112\b|ECONNREFUSED|EIO/i.test(text)) return true;
  if (/bluetooth/i.test(text) && /timed out|timeout|busy|EHOSTDOWN|host is down|errno 112\b|ECONNREFUSED|EIO/i.test(text)) return true;
  return false;
}

/** Backoff after `failedAttempts` failures: 45s, 90s, 180s, then capped. */
export function retryDelayMs(
  failedAttempts,
  initialMs = LABEL_RETRY_INITIAL_MS,
  maxDelayMs = LABEL_RETRY_MAX_DELAY_MS,
) {
  const n = Number.isFinite(failedAttempts) && failedAttempts >= 1 ? Math.floor(failedAttempts) : 1;
  const raw = initialMs * 2 ** (n - 1);
  return Math.min(maxDelayMs, Math.max(initialMs, raw));
}

export function recordLabelFailure(retryState, now, error, { mtime, size } = {}) {
  return {
    attempts: (retryState?.attempts || 0) + 1,
    firstFailedAt: retryState?.firstFailedAt ?? now,
    lastFailedAt: now,
    lastError: String(error?.message ?? error ?? ''),
    mtime: mtime ?? retryState?.mtime,
    size: size ?? retryState?.size,
  };
}

/**
 * What the inbox watcher should do with a file that already failed at least once.
 * No state → first attempt (`print`). Otherwise `wait`, `retry`, or `exhausted`.
 */
export function decideLabelRetry(retryState, now, {
  initialMs = LABEL_RETRY_INITIAL_MS,
  maxDelayMs = LABEL_RETRY_MAX_DELAY_MS,
  maxAttempts = LABEL_RETRY_MAX_ATTEMPTS,
  maxTotalMs = LABEL_RETRY_MAX_TOTAL_MS,
} = {}) {
  if (!retryState || !retryState.attempts) return { type: 'print' };
  const attempts = retryState.attempts;
  if (attempts >= maxAttempts) return { type: 'exhausted', reason: 'max attempts' };
  if (now - retryState.firstFailedAt >= maxTotalMs) return { type: 'exhausted', reason: 'time limit' };
  const delayMs = retryDelayMs(attempts, initialMs, maxDelayMs);
  const dueAt = retryState.lastFailedAt + delayMs;
  if (now < dueAt) return { type: 'wait', retryAt: dueAt, delayMs: dueAt - now };
  return { type: 'retry', delayMs: 0 };
}
