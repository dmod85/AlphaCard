import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createPrintAlerts } from './print-alerts.mjs';

const MIN = 60_000;
const silent = { log() {}, error() {} };

function harness({ webhook = 'https://example.invalid/hook', alertAfterMs = 5 * MIN, statePath } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'print-alerts-'));
  const sent = [];
  const clock = { t: 1_800_000_000_000 };
  const options = {
    getWebhookUrl: () => webhook,
    getAlertAfterMs: () => alertAfterMs,
    fetchImpl: async (url, init) => {
      sent.push({ url, body: JSON.parse(init.body) });
      return { ok: true, status: 204 };
    },
    now: () => clock.t,
    statePath: statePath || path.join(dir, 'print-alerts.json'),
    log: silent,
  };
  return { alerts: createPrintAlerts(options), sent, clock, options, dir };
}

test('a print that completes in time sends nothing to Discord', async () => {
  const { alerts, sent, clock } = harness();
  alerts.expect('slip', 'A');
  clock.t += 2 * MIN;
  alerts.done('slip', 'A');
  clock.t += 30 * MIN;
  assert.equal(await alerts.sweep(), 0);
  assert.equal(sent.length, 0);
});

test('an overdue print alerts exactly once, even across many sweeps', async () => {
  const { alerts, sent, clock } = harness();
  alerts.expect('slip', 'A', { detail: 'Some Card' });
  clock.t += 4 * MIN;
  assert.equal(await alerts.sweep(), 0);
  clock.t += 1 * MIN;
  assert.equal(await alerts.sweep(), 1);
  clock.t += 60 * MIN;
  assert.equal(await alerts.sweep(), 0);
  assert.equal(sent.length, 1);
  assert.match(sent[0].body.content, /Packing slip for order A \(Some Card\) has not printed after 5 min/);
});

test('a queue row already older than the delay is given a fresh window, then alerts once it elapses', async () => {
  const { alerts, sent, clock } = harness();
  alerts.expect('label', 'A', { expectedAt: new Date(clock.t - 8 * MIN).toISOString(), detail: 'reprint' });
  assert.equal(await alerts.sweep(), 0, 'must not alert the instant the agent starts tracking a stale row');
  clock.t += 5 * MIN - 1;
  assert.equal(await alerts.sweep(), 0);
  clock.t += 1;
  assert.equal(await alerts.sweep(), 1);
  assert.match(sent[0].body.content, /after 5 min/);
});

test('an immediate failure alerts once and the later overdue sweep stays quiet', async () => {
  const { alerts, sent, clock } = harness();
  alerts.expect('slip', 'A');
  assert.equal(await alerts.fail('slip', 'A', new Error('lp: printer offline')), true);
  assert.equal(await alerts.fail('slip', 'A', new Error('lp: printer offline')), false); // retry loop, same order
  clock.t += 30 * MIN;
  assert.equal(await alerts.sweep(), 0);
  assert.equal(sent.length, 1);
  assert.match(sent[0].body.content, /failed to print/);
  assert.match(sent[0].body.content, /printer offline/);
});

test('after a success a new failure for the same order alerts again', async () => {
  const { alerts, sent } = harness();
  await alerts.fail('slip', 'A', 'first');
  alerts.done('slip', 'A');
  await alerts.fail('slip', 'A', 'second');
  assert.equal(sent.length, 2);
});

test('slip and label for the same order alert separately', async () => {
  const { alerts, sent } = harness();
  await alerts.fail('slip', 'A', 'x');
  await alerts.fail('label', 'A', 'y');
  assert.equal(sent.length, 2);
});

test('the overdue alert carries the last noted error as the likely reason', async () => {
  const { alerts, sent, clock } = harness();
  alerts.expect('slip', 'A');
  alerts.note('slip', 'A', 'download failed: HTTP 403');
  clock.t += 5 * MIN;
  await alerts.sweep();
  assert.match(sent[0].body.content, /Last error: download failed: HTTP 403/);
});

test('alerted keys persist, so a restarted agent does not re-alert', async () => {
  const first = harness();
  first.alerts.expect('slip', 'A');
  first.clock.t += 6 * MIN;
  await first.alerts.sweep();
  assert.equal(first.sent.length, 1);

  const restarted = createPrintAlerts({ ...first.options }); // same state file, fresh memory
  restarted.expect('slip', 'A'); // catch-up re-registers it
  first.clock.t += 60 * MIN;
  assert.equal(await restarted.sweep(), 0);
  assert.equal(first.sent.length, 1);
});

test('state file holds only alerted keys with timestamps (no URLs or secrets)', async () => {
  const { alerts, options } = harness({ webhook: 'https://example.invalid/SECRET-TOKEN' });
  await alerts.fail('slip', 'A', 'boom');
  const raw = fs.readFileSync(options.statePath, 'utf8');
  assert.deepEqual(Object.keys(JSON.parse(raw)), ['alerted']);
  assert.doesNotMatch(raw, /SECRET-TOKEN/);
});

test('no webhook configured: nothing is sent and nothing throws', async () => {
  const { alerts, sent, clock } = harness({ webhook: '' });
  alerts.expect('slip', 'A');
  clock.t += 6 * MIN;
  assert.equal(await alerts.sweep(), 1);
  assert.equal(await alerts.fail('label', 'B', 'x'), false);
  assert.equal(sent.length, 0);
});

test('a failing Discord request does not throw', async () => {
  const { options } = harness();
  const alerts = createPrintAlerts({ ...options, fetchImpl: async () => { throw new Error('network down'); } });
  assert.equal(await alerts.fail('slip', 'A', 'x'), false);
});

test('respects a longer configured delay', async () => {
  const { alerts, sent, clock } = harness({ alertAfterMs: 10 * MIN });
  alerts.expect('slip', 'A');
  clock.t += 9 * MIN;
  await alerts.sweep();
  assert.equal(sent.length, 0);
  clock.t += 1 * MIN;
  await alerts.sweep();
  assert.equal(sent.length, 1);
});

test('realtime outage alerts once and rejoining clears it', async () => {
  const { alerts, sent, clock } = harness();
  alerts.expect('realtime', 'channel');
  alerts.note('realtime', 'channel', 'realtime status TIMED_OUT');
  clock.t += 5 * MIN;
  await alerts.sweep();
  clock.t += 5 * MIN;
  await alerts.sweep();
  assert.equal(sent.length, 1);
  assert.match(sent[0].body.content, /disconnected from live updates/);
  alerts.done('realtime', 'channel');
  alerts.expect('realtime', 'channel'); // a later outage can alert again
  clock.t += 5 * MIN;
  await alerts.sweep();
  assert.equal(sent.length, 2);
});

test('no successful-print message is ever sent', async () => {
  const { alerts, sent, clock } = harness();
  for (const type of ['slip', 'label']) {
    alerts.expect(type, 'A');
    alerts.done(type, 'A');
  }
  clock.t += 60 * MIN;
  await alerts.sweep();
  assert.equal(sent.length, 0);
});

test('catch-up of a slip generated 20 min ago does not Discord-alert if it prints right away', async () => {
  const { alerts, sent, clock } = harness();
  alerts.expect('slip', 'A', { expectedAt: new Date(clock.t - 20 * MIN).toISOString(), detail: 'Card' });
  assert.equal(await alerts.sweep(), 0, 'must not be overdue at the moment we start tracking');
  alerts.done('slip', 'A'); // printOrder completed
  clock.t += 30 * MIN;
  assert.equal(await alerts.sweep(), 0);
  assert.equal(sent.length, 0);
});

test('a queued label with no PDF yet does not fail immediately; a later watcher print clears it', async () => {
  const { alerts, sent, clock } = harness();
  alerts.expect('label', 'A', { detail: 'reprint' });
  // agent used to call fail() here when printShippingLabel returned "No shipping-label PDF found"
  clock.t += 30 * 1000;
  assert.equal(await alerts.sweep(), 0);
  alerts.done('label', 'A'); // watcher printed it and matched the order
  clock.t += 30 * MIN;
  assert.equal(await alerts.sweep(), 0);
  assert.equal(sent.length, 0);
});

test('a queued label with no PDF does alert once if nothing prints within the delay', async () => {
  const { alerts, sent, clock } = harness();
  alerts.expect('label', 'A', { detail: 'reprint' });
  clock.t += 5 * MIN;
  assert.equal(await alerts.sweep(), 1);
  assert.match(sent[0].body.content, /Shipping label for order A \(reprint\) has not printed after 5 min/);
});
