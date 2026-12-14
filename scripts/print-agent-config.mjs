// Pure helpers for scripts/print-agent.mjs (no side effects, so they can be unit tested).

/** Never poll the ebay_webhook_events queue more often than this. */
export const MIN_QUEUE_POLL_MS = 60_000;
export const DEFAULT_QUEUE_POLL_MS = 60_000;

/** Never try to rejoin the realtime channel sooner than this after an error. */
export const MIN_RESUBSCRIBE_MS = 30_000;
/** Cap on the rejoin backoff. It was 5 min, which left the agent deaf for minutes after the network returned. */
export const MAX_RESUBSCRIBE_MS = 60_000;

/**
 * Resolve the queue poll interval. `raw` is the PRINT_QUEUE_POLL_MS env value.
 * Missing, empty, non-numeric, or non-positive values fall back to the default.
 * Anything below MIN_QUEUE_POLL_MS is raised to MIN_QUEUE_POLL_MS.
 */
export function resolveQueuePollMs(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return DEFAULT_QUEUE_POLL_MS;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_QUEUE_POLL_MS;
  return Math.max(MIN_QUEUE_POLL_MS, Math.floor(n));
}

/**
 * Delay before the Nth consecutive resubscribe attempt (attempt starts at 1):
 * 30 s, then 60 s for every later attempt (capped at 60 s). Never below 30 s.
 */
export function resubscribeDelayMs(attempt) {
  const a = Number.isFinite(attempt) && attempt >= 1 ? Math.floor(attempt) : 1;
  const delay = MIN_RESUBSCRIBE_MS * 2 ** (a - 1);
  return Math.min(MAX_RESUBSCRIBE_MS, Math.max(MIN_RESUBSCRIBE_MS, delay));
}

/** Realtime channel statuses that mean the subscription is dead and needs a rejoin. */
export function isChannelFailure(status) {
  return status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED';
}
