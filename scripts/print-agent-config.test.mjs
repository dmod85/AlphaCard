import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_QUEUE_POLL_MS,
  MIN_QUEUE_POLL_MS,
  resolveQueuePollMs,
  resubscribeDelayMs,
  isChannelFailure,
} from './print-agent-config.mjs';

test('queue poll defaults to 60 s when unset, empty, or junk', () => {
  for (const raw of [undefined, null, '', '   ', 'abc', 'NaN', '0', '-5', 'Infinity']) {
    assert.equal(resolveQueuePollMs(raw), DEFAULT_QUEUE_POLL_MS, String(raw));
  }
  assert.equal(DEFAULT_QUEUE_POLL_MS, 60000);
});

test('queue poll is clamped to at least 60 s', () => {
  assert.equal(resolveQueuePollMs('1000'), MIN_QUEUE_POLL_MS);
  assert.equal(resolveQueuePollMs('59999'), MIN_QUEUE_POLL_MS);
  assert.equal(resolveQueuePollMs(5), MIN_QUEUE_POLL_MS);
});

test('queue poll honours a slower override', () => {
  assert.equal(resolveQueuePollMs('60000'), 60000);
  assert.equal(resolveQueuePollMs('120000'), 120000);
  assert.equal(resolveQueuePollMs(300000), 300000);
  assert.equal(resolveQueuePollMs('90000.9'), 90000);
});

test('resubscribe backoff starts at 30 s, doubles, and caps at 5 min', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 50].map(resubscribeDelayMs), [30000, 60000, 120000, 240000, 300000, 300000, 300000]);
});

test('resubscribe delay is never under 30 s, even for bad attempt numbers', () => {
  for (const a of [0, -3, NaN, undefined, 0.2]) assert.ok(resubscribeDelayMs(a) >= 30000, String(a));
});

test('only error/timeout/closed statuses trigger a rejoin', () => {
  assert.ok(isChannelFailure('CHANNEL_ERROR'));
  assert.ok(isChannelFailure('TIMED_OUT'));
  assert.ok(isChannelFailure('CLOSED'));
  assert.ok(!isChannelFailure('SUBSCRIBED'));
  assert.ok(!isChannelFailure('JOINING'));
});
