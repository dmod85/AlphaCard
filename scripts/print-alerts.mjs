import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  addError,
  addExpected,
  alertKey,
  findOverdue,
  formatFailureAlert,
  formatOverdueAlert,
  markDone,
  pruneAlerted,
  resolveAlertAfterMs,
} from './print-watchdog.mjs';

// Print-failure alerts for the print agent. The agent only talks to Discord when a
// print FAILS or does not happen within PRINT_ALERT_AFTER_MS (default 5 min, min 2 min).
// Successful prints are logged locally and never sent to Discord.
//
// Uses DISCORD_WEBHOOK_URL (read lazily, so .env.local loaded later still works).
// Alerted keys are kept in logs/print-alerts.json so a restart does not re-alert.
// Everything here is local: no Supabase queries.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_STATE_PATH = path.join(repoRoot, 'logs', 'print-alerts.json');

export function createPrintAlerts({
  getWebhookUrl = () => process.env.DISCORD_WEBHOOK_URL,
  getAlertAfterMs = () => resolveAlertAfterMs(process.env.PRINT_ALERT_AFTER_MS),
  fetchImpl = (...args) => fetch(...args),
  now = () => Date.now(),
  statePath = DEFAULT_STATE_PATH,
  log = console,
} = {}) {
  let pending = {}; // in memory only; the agent re-registers items after a restart
  let alerted = {};
  let loaded = false;

  function load() {
    if (loaded) return;
    loaded = true;
    try {
      const raw = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      alerted = pruneAlerted(raw?.alerted || {}, now());
    } catch {
      alerted = {};
    }
  }

  function save() {
    try {
      fs.mkdirSync(path.dirname(statePath), { recursive: true });
      fs.writeFileSync(statePath, JSON.stringify({ alerted }, null, 2));
    } catch (err) {
      log.error('[print-alert] could not save state:', err.message || err);
    }
  }

  async function send(text) {
    const url = getWebhookUrl();
    if (!url) {
      log.log(`[print-alert] (DISCORD_WEBHOOK_URL not set, not sent) ${text.split('\n')[0]}`);
      return false;
    }
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: text.slice(0, 1900) }),
      });
      log.log(`[print-alert] sent, status: ${res.status}`);
      return res.ok !== false;
    } catch (err) {
      log.error('[print-alert]', err.message || err);
      return false;
    }
  }

  return {
    /** A print is expected for (type, id). `expectedAt` may be an ISO timestamp from the DB. */
    expect(type, id, { expectedAt, detail } = {}) {
      load();
      pending = addExpected(pending, { type, id, expectedAt, detail }, now(), getAlertAfterMs());
    },

    /** The print finished (or is no longer needed). Clears pending and the alerted flag. */
    done(type, id) {
      load();
      const key = alertKey(type, id);
      const hadAlert = Boolean(alerted[key]);
      ({ pending, alerted } = markDone(pending, alerted, type, id));
      if (hadAlert) save();
    },

    /** Record an error for a pending print without alerting (shown if it later goes overdue). */
    note(type, id, reason) {
      load();
      pending = addError(pending, { type, id, reason });
    },

    /** A print failed right now: alert once per (type, id) until it prints. */
    async fail(type, id, reason, { detail } = {}) {
      load();
      const key = alertKey(type, id);
      pending = addError(pending, { type, id, reason });
      if (alerted[key]) return false;
      alerted[key] = now();
      save();
      return send(formatFailureAlert({ type, id, detail: detail ?? pending[key]?.detail, reason }));
    },

    /** Local-only check; alert for everything still pending after the delay. Call on a timer. */
    async sweep() {
      load();
      const t = now();
      const overdue = findOverdue(pending, alerted, t, getAlertAfterMs());
      for (const item of overdue) {
        const key = alertKey(item.type, item.id);
        alerted[key] = t;
        save();
        await send(formatOverdueAlert(item, t));
      }
      return overdue.length;
    },

    // test helpers
    _state: () => ({ pending, alerted }),
  };
}

export const printAlerts = createPrintAlerts();
