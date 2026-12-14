import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createPollHealth,
  createRealtimeLink,
  resolvePollExitAfterMs,
  DEFAULT_POLL_EXIT_AFTER_MS,
} from './print-agent-recovery.mjs';
import { resubscribeDelayMs, MAX_RESUBSCRIBE_MS } from './print-agent-config.mjs';

// ---- poll health ---------------------------------------------------------

test('poll health: success resets the streak', () => {
  let t = 0;
  const h = createPollHealth({ now: () => t });
  h.recordFailure();
  h.recordFailure();
  const ok = h.recordSuccess();
  assert.equal(ok.recoveredAfter, 2);
  assert.equal(h.recordFailure().failures, 1);
});

test('poll health: recreate the client on every 2nd consecutive failure', () => {
  const h = createPollHealth({ now: () => 0 });
  const acts = [1, 2, 3, 4, 5, 6].map(() => h.recordFailure().recreateClient);
  assert.deepEqual(acts, [false, true, false, true, false, true]);
});

test('poll health: exit only after failing continuously for the whole window', () => {
  let t = 1000;
  const h = createPollHealth({ now: () => t, exitAfterMs: 10 * 60_000 });
  assert.equal(h.recordFailure().exit, false);
  t += 9 * 60_000;
  assert.equal(h.recordFailure().exit, false);
  h.recordSuccess(); // network came back: window restarts
  t += 20 * 60_000;
  assert.equal(h.recordFailure().exit, false);
  t += 10 * 60_000;
  assert.equal(h.recordFailure().exit, true);
});

test('poll health: exitAfterMs 0 disables the safety net', () => {
  let t = 0;
  const h = createPollHealth({ now: () => t, exitAfterMs: 0 });
  h.recordFailure();
  t += 24 * 3600_000;
  assert.equal(h.recordFailure().exit, false);
});

test('PRINT_POLL_EXIT_AFTER_MS: default 10 min, 0 disables, small values raised to 2 min', () => {
  assert.equal(DEFAULT_POLL_EXIT_AFTER_MS, 600000);
  for (const raw of [undefined, '', 'abc', '-1']) assert.equal(resolvePollExitAfterMs(raw), DEFAULT_POLL_EXIT_AFTER_MS, String(raw));
  assert.equal(resolvePollExitAfterMs('0'), 0);
  assert.equal(resolvePollExitAfterMs('1000'), 120000);
  assert.equal(resolvePollExitAfterMs('900000'), 900000);
});

// ---- realtime backoff ----------------------------------------------------

test('realtime backoff is capped at 60 s (was 5 min)', () => {
  assert.equal(MAX_RESUBSCRIBE_MS, 60000);
  assert.deepEqual([1, 2, 3, 38].map(resubscribeDelayMs), [30000, 60000, 60000, 60000]);
});

// ---- realtime link with a simulated outage --------------------------------

/** Fake clock: timers fire only when the test advances time. */
function fakeClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    setTimer(fn, ms) { const id = nextId++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimer(id) { timers.delete(id); },
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        now = due[1].at;
        timers.delete(due[0]);
        due[1].fn();
        await Promise.resolve();
      }
      now = end;
    },
    pending: () => timers.size,
  };
}

/**
 * Fake Supabase client. While `net.up` is false every channel ends in TIMED_OUT.
 * A client created during an outage that is "wedged" stays dead even after the network
 * returns (the stuck-socket / stale-connection case seen on the Pi); only a fresh client works.
 */
function fakeWorld() {
  const net = { up: true };
  const clients = [];
  const world = {
    net,
    clients,
    makeClient() {
      const c = {
        id: clients.length,
        wedged: !net.up,
        channels: new Set(),
        disconnects: 0,
        removed: 0,
        removeChannel(ch) { c.channels.delete(ch); c.removed++; return Promise.resolve('ok'); },
        removeAllChannels() { c.channels.clear(); return Promise.resolve([]); },
        realtime: { disconnect() { c.disconnects++; return Promise.resolve('ok'); } },
      };
      clients.push(c);
      return c;
    },
    /** Every live channel reports a failure status, as the Pi's did after the Wi-Fi dropped. */
    kill(status) {
      for (const c of clients) for (const ch of [...c.channels]) ch.onStatus(status);
    },
    join(client, onStatus) {
      const ch = { client, handlers: 1, onStatus };
      client.channels.add(ch);
      queueMicrotask(() => {
        if (!client.channels.has(ch)) return onStatus('CLOSED');
        if (!net.up) client.wedged = true;
        onStatus(client.wedged ? 'TIMED_OUT' : 'SUBSCRIBED');
      });
      return ch;
    },
  };
  return world;
}

function makeLink(world, clock, extra = {}) {
  const log = [];
  const caught = [];
  const first = world.makeClient();
  const link = createRealtimeLink({
    client: first,
    makeClient: () => world.makeClient(),
    join: world.join,
    onSubscribed: ({ rejoined }) => { if (rejoined) caught.push('catch-up'); },
    log: (m) => log.push(m),
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    ...extra,
  });
  return { link, log, caught, first };
}

const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

test('realtime link: wedged channel is torn down and recreated; recovers within ~1 min of the network returning', async () => {
  const world = fakeWorld();
  const clock = fakeClock();
  const { link, caught } = makeLink(world, clock);

  link.start();
  await flush();
  assert.equal(link.status(), 'SUBSCRIBED');

  // Wi-Fi drops: the channel dies and every rejoin attempt fails for 20 minutes.
  world.net.up = false;
  world.kill('TIMED_OUT');
  await flush();
  await clock.advance(20 * 60_000);
  await flush();
  assert.notEqual(link.status(), 'SUBSCRIBED');

  // Wi-Fi returns. The agent must rejoin by itself within 60 s + one join.
  world.net.up = true;
  await clock.advance(60_000);
  await flush();
  assert.equal(link.status(), 'SUBSCRIBED', 'realtime did not rejoin within a minute of the network returning');
  assert.deepEqual(caught, ['catch-up'], 'a catch-up scan must run after the rejoin');
});

test('realtime link: never more than one live channel, and old ones are removed', async () => {
  const world = fakeWorld();
  const clock = fakeClock();
  const { link } = makeLink(world, clock);
  link.start();
  await flush();
  world.net.up = false;
  world.kill('CLOSED');
  for (let i = 0; i < 40; i++) {
    await clock.advance(61_000);
    await flush();
    const live = world.clients.reduce((n, c) => n + c.channels.size, 0);
    assert.ok(live <= 1, 'attempt ' + i + ': ' + live + ' live channels');
  }
  assert.equal(clock.pending(), 1, 'exactly one pending rejoin timer');
});

test('realtime link: backoff delays never exceed 60 s', async () => {
  const world = fakeWorld();
  const clock = fakeClock();
  const delays = [];
  const { link } = makeLink(world, clock, { setTimer: (fn, ms) => { delays.push(ms); return clock.setTimer(fn, ms); } });
  link.start();
  await flush();
  world.net.up = false;
  world.kill('TIMED_OUT');
  for (let i = 0; i < 38; i++) { await clock.advance(61_000); await flush(); }
  assert.ok(delays.length >= 38);
  assert.ok(Math.max(...delays) <= 60_000, 'max delay ' + Math.max(...delays));
});

test('realtime link: recreateClient swaps the client, drops the old sockets and rejoins at once', async () => {
  const world = fakeWorld();
  const clock = fakeClock();
  const swapped = [];
  const { link, first, caught } = makeLink(world, clock, { onClientChange: (c) => swapped.push(c) });
  link.start();
  await flush();
  link.recreateClient('queue poll failing');
  await flush();
  assert.equal(swapped.length, 1);
  assert.notEqual(swapped[0], first);
  assert.equal(first.channels.size, 0);
  assert.ok(first.disconnects >= 1, 'old realtime socket must be disconnected');
  assert.equal(link.client, swapped[0]);
  assert.equal(link.status(), 'SUBSCRIBED');
  assert.deepEqual(caught, ['catch-up']);
  assert.equal(clock.pending(), 0);
});

test('realtime link: status from a torn-down channel is ignored (no double rejoin)', async () => {
  const world = fakeWorld();
  const clock = fakeClock();
  const { link } = makeLink(world, clock);
  link.start();
  await flush();
  link.recreateClient('x');
  await flush();
  assert.equal(clock.pending(), 0, 'CLOSED from the old channel must not schedule a rejoin');
});
