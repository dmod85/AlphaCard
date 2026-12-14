// Network-drop recovery for scripts/print-agent.mjs (pure logic + injected deps, so it is unit tested).
//
// What went wrong on the Pi (2026-12-14): after the Wi-Fi dropped, every queue poll kept failing with
// "TypeError: fetch failed" and realtime sat in TIMED_OUT/CLOSED ("resubscribing in 300s (attempt 38)")
// until `pm2 restart print-watcher`. The agent held ONE Supabase client for its whole life, and
// supabase-js's removeChannel() only tears a channel down when the unsubscribe is acknowledged. On a dead
// socket it times out, the channel stays registered and the socket is never reset, so every rejoin reused
// the same wedged client. Nothing ever rebuilt it, and the backoff had grown to 5 minutes.
//
// Fix: (1) rebuild the Supabase client when polls keep failing and on every rejoin after the first,
// closing the old client's channels and socket; (2) cap the realtime backoff at 60 s;
// (3) safety net: if polls fail continuously for PRINT_POLL_EXIT_AFTER_MS (default 10 min) the agent exits 1
// and pm2 restarts it. Claims (printed_at) are still taken in the database, so a rebuilt client or
// a second channel can never print an order twice.

import { resubscribeDelayMs, isChannelFailure } from './print-agent-config.mjs';

export const DEFAULT_POLL_EXIT_AFTER_MS = 10 * 60_000;
export const MIN_POLL_EXIT_AFTER_MS = 2 * 60_000;
/** Rebuild the Supabase client on every Nth consecutive queue-poll failure. */
export const RECREATE_CLIENT_EVERY_FAILURES = 2;

/**
 * PRINT_POLL_EXIT_AFTER_MS: how long the queue poll may fail without a single success before the agent
 * exits so pm2 restarts it. Missing/junk = 10 min, "0" = never exit, anything under 2 min is raised to 2 min.
 */
export function resolvePollExitAfterMs(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return DEFAULT_POLL_EXIT_AFTER_MS;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_POLL_EXIT_AFTER_MS;
  if (n === 0) return 0;
  return Math.max(MIN_POLL_EXIT_AFTER_MS, Math.floor(n));
}

/** Tracks consecutive queue-poll failures and says when to rebuild the client or give up (exit). */
export function createPollHealth({
  now = Date.now,
  recreateEvery = RECREATE_CLIENT_EVERY_FAILURES,
  exitAfterMs = DEFAULT_POLL_EXIT_AFTER_MS,
} = {}) {
  let failures = 0;
  let firstFailureAt = 0;
  return {
    recordSuccess() {
      const recoveredAfter = failures;
      failures = 0;
      firstFailureAt = 0;
      return { recoveredAfter };
    },
    recordFailure() {
      if (failures === 0) firstFailureAt = now();
      failures += 1;
      const downMs = now() - firstFailureAt;
      return {
        failures,
        downMs,
        recreateClient: failures % recreateEvery === 0,
        exit: exitAfterMs > 0 && downMs >= exitAfterMs,
      };
    },
    failures: () => failures,
  };
}

function quietly(fn) {
  try {
    const r = fn();
    if (r && typeof r.catch === 'function') r.catch(() => {});
  } catch {
    // tearing down a dead client must never throw into the agent
  }
}

/** Close every channel and the realtime socket of a client we are done with. */
export function discardClient(client) {
  if (!client) return;
  quietly(() => client.removeAllChannels?.());
  quietly(() => client.realtime?.disconnect?.());
}

/**
 * Owns the Supabase client + the realtime channel and keeps them alive.
 *  - client: the current client (may be swapped; `onClientChange` is told)
 *  - join(client, onStatus): create + subscribe the channel (with its handlers) and return it
 *  - onSubscribed({ rejoined }): called on every SUBSCRIBED; rejoined=true means events may have been missed
 */
export function createRealtimeLink({
  client,
  makeClient,
  join,
  onClientChange = () => {},
  onSubscribed = () => {},
  onFailure = () => {},
  log = console.log,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  delayMs = resubscribeDelayMs,
}) {
  let current = client;
  let live = null; // { channel, token } of the one channel we own
  let timer = null;
  let attempts = 0;
  let wasDown = false;
  let lastStatus = 'NONE';

  function swapClient(reason) {
    const old = current;
    current = makeClient();
    discardClient(old);
    log(`[print-agent] Supabase client rebuilt (${reason})`);
    onClientChange(current);
  }

  function dropChannel() {
    if (!live) return;
    const { channel } = live;
    live = null; // CLOSED from this teardown must not trigger another rejoin
    quietly(() => current.removeChannel(channel));
  }

  function schedule(reason) {
    if (timer) return; // one pending rejoin at a time
    attempts += 1;
    const delay = delayMs(attempts);
    log(`[print-agent] realtime ${reason}; resubscribing in ${Math.round(delay / 1000)}s (attempt ${attempts})`);
    timer = setTimer(() => {
      timer = null;
      // First rejoin: reset the socket on the same client. After that the client is presumed wedged: replace it.
      if (attempts >= 2) {
        dropChannel();
        swapClient(`realtime still down after ${attempts} attempts`);
      } else {
        dropChannel();
        quietly(() => current.realtime?.disconnect?.());
      }
      subscribe();
    }, delay);
  }

  function subscribe() {
    dropChannel(); // never hold two subscriptions
    const token = {};
    live = { channel: null, token };
    const channel = join(current, (status) => {
      if (!live || live.token !== token) return; // stale channel
      lastStatus = status;
      log(`[print-agent] realtime status: ${status}`);
      if (status === 'SUBSCRIBED') {
        const rejoined = wasDown;
        attempts = 0;
        wasDown = false;
        onSubscribed({ rejoined });
      } else if (isChannelFailure(status)) {
        wasDown = true;
        onFailure(status);
        schedule(status);
      }
    });
    if (live && live.token === token) live.channel = channel;
    return channel;
  }

  return {
    get client() { return current; },
    status: () => lastStatus,
    start: subscribe,
    /** Replace the client now (the queue poll keeps failing) and rejoin straight away. */
    recreateClient(reason = 'requested') {
      if (timer) { clearTimer(timer); timer = null; }
      dropChannel();
      swapClient(reason);
      attempts = 0;
      wasDown = true; // anything missed while the old client was dead is caught up on SUBSCRIBED
      subscribe();
    },
    stop() {
      if (timer) { clearTimer(timer); timer = null; }
      dropChannel();
      discardClient(current);
    },
  };
}
