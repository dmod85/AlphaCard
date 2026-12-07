import fs from 'fs';
import os from 'os';
import net from 'net';
import http from 'http';
import path from 'path';
import { execFile, spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { describeSlipPdf, formatSlipPdfInfo } from './slip-pdf-info.mjs';
import { createClient } from '@supabase/supabase-js';
import { ordersForLabel, saveLabelCopy, scanNewLabels } from './label-print.mjs';
import { planSlipForLabel, wasPrintedWithin, SLIP_DEDUPE_MS } from './label-match.mjs';
import { resolveQueuePollMs, resubscribeDelayMs, isChannelFailure } from './print-agent-config.mjs';
import { printAlerts } from './print-alerts.mjs';
import { isMissingLabelPdf } from './print-watchdog.mjs';

// -----------------------------------------------------------------------
// Local packing-slip print agent.
//
// Runs on a machine that can see both Supabase (internet) and the printer
// (local network/WiFi) — the two things Vercel's serverless webhook can't
// reach at once. Listens on Supabase Realtime for ebay_sales rows that get
// a packing_slip_url set (i.e. the webhook just generated a slip) and sends
// the PDF straight to the printer via SumatraPDF's silent CLI printing.
// Also does a one-time catch-up scan on startup for anything generated
// while this script wasn't running.
//
// Manual reprint requests (ebay_webhook_events rows with topic
// PACKING_SLIP_PRINT / SHIPPING_LABEL_PRINT) are picked up by polling the
// queue every QUEUE_POLL_MS (default and minimum 60 s, optional env
// PRINT_QUEUE_POLL_MS). ebay_webhook_events is NOT on Realtime, so a reprint
// request can take up to ~60 s to start printing.
//
// Discord: the agent does NOT post when a print succeeds. It posts one alert when
// a print fails, or when an expected print has not finished within
// PRINT_ALERT_AFTER_MS (default 5 min, minimum 2 min). See print-alerts.mjs.
//
// Required env vars (reads from .env.local in the repo root):
//   NEXT_PUBLIC_SUPABASE_URL
//   SUPABASE_SERVICE_KEY
//   PRINTER_NAME   — exact Windows printer name (Settings > Printers & Scanners)
//   SUMATRA_PATH   — path to SumatraPDF.exe (https://www.sumatrapdfreader.org,
//                    portable build, no install needed)
// Optional:
//   DISCORD_WEBHOOK_URL    — where print-failure alerts go (none sent if unset)
//   PRINT_ALERT_AFTER_MS   — how long a print may take before alerting (default 300000)
//
// Run with: node scripts/print-agent.mjs   (leave the window open, or wire
// it to Task Scheduler "at log on" with "restart on failure" to survive
// reboots).
// -----------------------------------------------------------------------

function loadEnvLocal() {
  const envPath = path.join(process.cwd(), '.env.local');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m && !process.env[m[1]]) {
      process.env[m[1]] = m[2].trim().replace(/^'|'$/g, '');
    }
  }
}
loadEnvLocal();

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_KEY;
const PRINTER_NAME = process.env.PRINTER_NAME;
const SUMATRA_PATH = process.env.SUMATRA_PATH;
function shortTitle(title) {
  const t = String(title || '').replace(/\s+/g, ' ').trim();
  return t.length > 70 ? `${t.slice(0, 69)}…` : t;
}

const requiredEnvVars = { SUPABASE_URL, SUPABASE_KEY, PRINTER_NAME };
if (process.platform === 'win32') {
  requiredEnvVars.SUMATRA_PATH = SUMATRA_PATH;
}

for (const [name, val] of Object.entries(requiredEnvVars)) {
  if (!val) {
    console.error(`[print-agent] Missing required env var: ${name} (set it in .env.local)`);
    process.exit(1);
  }
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

const lock = net.createServer();
await new Promise((resolve, reject) => {
  lock.once('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error('[print-agent] another print agent is already running');
      process.exit(0);
    }
    reject(err);
  });
  lock.listen(47621, '127.0.0.1', resolve);
});

// In-flight guard so a burst of realtime events for the same order (one per
// line item) doesn't try to print it twice concurrently before the DB claim
// (printed_at) round-trips.
const printing = new Set();

async function claimOrder(orderNumber) {
  const { data, error } = await supabase
    .from('ebay_sales')
    .update({ printed_at: new Date().toISOString() })
    .eq('order_number', orderNumber)
    .is('printed_at', null)
    .not('packing_slip_url', 'is', null)
    .select('id, packing_slip_url');
  if (error) {
    console.error(`[print-agent] claim failed for ${orderNumber}:`, error.message);
    return { error };
  }
  if (!data || data.length === 0) return { url: null }; // already claimed/printed elsewhere
  return { url: data[0].packing_slip_url };
}

function printPdf(filePath) {
  return new Promise((resolve, reject) => {
    if (process.platform === 'win32') {
      execFile(
        SUMATRA_PATH,
        ['-print-to', PRINTER_NAME, '-print-settings', 'noscale,landscape,paper=letter', '-silent', '-exit-when-done', filePath],
        (err, stdout, stderr) => {
          if (err) reject(new Error(stderr || err.message));
          else resolve();
        }
      );
    } else {
      execFile(
        'lp',
        ['-d', PRINTER_NAME, '-o', 'media=Letter', '-o', 'fit-to-page', '-o', 'InputSlot=Rear', '-o', 'orientation-requested=3', filePath],
        (err, stdout, stderr) => {
          if (err) reject(new Error(stderr || err.message));
          else {
            console.log(`[print-agent] lp ${PRINTER_NAME}: ${String(stdout).trim() || 'sent'}`);
            resolve();
          }
        }
      );
    }
  });
}

async function printOrder(orderNumber) {
  if (printing.has(orderNumber)) return;
  printing.add(orderNumber);
  try {
    const claimed = await claimOrder(orderNumber);
    if (claimed.error) {
      // Transient DB error — keep the expectation so the watchdog can still alert.
      printAlerts.note('slip', orderNumber, claimed.error);
      return;
    }
    if (!claimed.url) {
      printAlerts.done('slip', orderNumber); // already printed elsewhere, or no slip yet
      return;
    }
    const slipUrl = claimed.url;

    console.log(`[print-agent] printing order ${orderNumber}...`);
    const res = await fetch(slipUrl);
    if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    console.log(formatSlipPdfInfo(orderNumber, 'downloaded, first print', bytes, await describeSlipPdf(bytes)));

    const tempFile = path.join(os.tmpdir(), `packing-slip-${orderNumber.replace(/[^a-z0-9-]/gi, '_')}.pdf`);
    fs.writeFileSync(tempFile, bytes);

    await printPdf(tempFile);
    fs.unlinkSync(tempFile);

    console.log(`[print-agent] printed order ${orderNumber}`);
    printAlerts.done('slip', orderNumber);
  } catch (err) {
    console.error(`[print-agent] failed to print order ${orderNumber}:`, err.message || err);
    await printAlerts.fail('slip', orderNumber, err);
    // Roll back the claim so it gets retried (next realtime event, or next startup catch-up).
    await supabase.from('ebay_sales').update({ printed_at: null }).eq('order_number', orderNumber);
  } finally {
    printing.delete(orderNumber);
  }
}

async function catchUpPending() {
  const { data, error } = await supabase
    .from('ebay_sales')
    .select('order_number, item_title, packing_slip_generated_at')
    .not('packing_slip_url', 'is', null)
    .is('printed_at', null);
  if (error) {
    console.error('[print-agent] catch-up query failed:', error.message);
    return;
  }
  for (const r of data ?? []) {
    printAlerts.expect('slip', r.order_number, { expectedAt: r.packing_slip_generated_at, detail: shortTitle(r.item_title) });
  }
  const orders = [...new Set((data ?? []).map((r) => r.order_number))];
  if (orders.length > 0) {
    console.log(`[print-agent] catch-up: ${orders.length} pending slip(s)`);
  }
  for (const orderNumber of orders) {
    await printOrder(orderNumber);
  }
}

let realtimeChannel = null;
let resubscribeTimer = null;
let resubscribeAttempts = 0;
let realtimeWasDown = false;

function scheduleResubscribe(reason) {
  if (resubscribeTimer) return; // one pending rejoin at a time
  resubscribeAttempts += 1;
  const delay = resubscribeDelayMs(resubscribeAttempts);
  console.log(`[print-agent] realtime ${reason}; resubscribing in ${Math.round(delay / 1000)}s (attempt ${resubscribeAttempts})`);
  resubscribeTimer = setTimeout(() => {
    resubscribeTimer = null;
    subscribe();
  }, delay);
}

function subscribe() {
  // Drop any previous channel first so we never hold two subscriptions.
  if (realtimeChannel) {
    const old = realtimeChannel;
    realtimeChannel = null; // CLOSED from this teardown must not trigger another rejoin
    supabase.removeChannel(old).catch(() => {});
  }
  const channel = supabase
    .channel('packing-slip-print')
    .on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'ebay_sales' },
      (payload) => {
        const row = payload.new;
        if (row.packing_slip_url && !row.printed_at) {
          printAlerts.expect('slip', row.order_number, { expectedAt: row.packing_slip_generated_at, detail: shortTitle(row.item_title) });
          printOrder(row.order_number);
        }
      }
    )
    .subscribe((status) => {
      console.log(`[print-agent] realtime status: ${status}`);
      if (channel !== realtimeChannel) return; // stale channel
      if (status === 'SUBSCRIBED') {
        resubscribeAttempts = 0;
        printAlerts.done('realtime', 'channel');
        if (realtimeWasDown) {
          realtimeWasDown = false;
          // Slips generated while the channel was down never arrived as events; pick them up now.
          catchUpPending().catch((err) => console.error('[print-agent] catch-up after rejoin:', err.message || err));
        }
      } else if (isChannelFailure(status)) {
        realtimeWasDown = true;
        printAlerts.expect('realtime', 'channel');
        printAlerts.note('realtime', 'channel', `realtime status ${status}`);
        scheduleResubscribe(status);
      }
    });
  realtimeChannel = channel;
  return channel;
}

async function printSlipFromSite(orderNumber) {
  // Try to use the already-generated PDF from the cloud to ensure re-prints are identical
  const { data, error } = await supabase
    .from('ebay_sales')
    .select('packing_slip_url')
    .eq('order_number', orderNumber)
    .not('packing_slip_url', 'is', null)
    .limit(1);

  if (!error && data && data.length > 0 && data[0].packing_slip_url) {
    console.log(`[print-agent] reprinting existing slip for ${orderNumber}...`);
    try {
      const res = await fetch(data[0].packing_slip_url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = Buffer.from(await res.arrayBuffer());
      console.log(formatSlipPdfInfo(orderNumber, 'downloaded, reprint', bytes, await describeSlipPdf(bytes)));
      const tempFile = path.join(os.tmpdir(), `packing-slip-${orderNumber.replace(/[^a-z0-9-]/gi, '_')}.pdf`);
      fs.writeFileSync(tempFile, bytes);
      await printPdf(tempFile);
      fs.unlinkSync(tempFile);
      console.log(`[print-agent] reprinted downloaded slip for ${orderNumber}`);
      printAlerts.done('slip', orderNumber);
      return;
    } catch (err) {
      console.error(`[print-agent] failed to download existing slip for ${orderNumber}, falling back to local generation:`, err.message);
    }
  }

  await printSlipLocally([orderNumber]);
  printAlerts.done('slip', orderNumber);
}

/** Generate and print a fresh slip with print-one-order.mjs. 2+ orders = one combined slip. */
function printSlipLocally(orderNumbers) {
  const script = fileURLToPath(new URL('./print-one-order.mjs', import.meta.url));
  return new Promise((resolve, reject) => {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const child = spawn(process.execPath, [script, ...orderNumbers, 'print', 'slip'], {
      cwd: repoRoot,
      env: process.env,
    });
    let err = '';
    let slipNotes = '';
    child.stderr.on('data', (chunk) => { err += chunk; slipNotes += chunk; });
    child.stdout.on('data', (chunk) => { err += chunk; slipNotes += chunk; });
    child.on('error', reject);
    child.on('exit', (code) => {
      // Photo fetch problems and the PDF/lp details are logged by the child. Show them even when the print succeeds.
      for (const line of slipNotes.split(/\r?\n/)) {
        if (line.startsWith('[print-agent]')) console.log(line);
        else if (line.startsWith('[packing-slip]')) console.warn(`[print-agent] ${line}`);
      }
      if (code === 0) resolve();
      else reject(new Error(err.trim() || `print exited ${code}`));
    });
  });
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

const slipSite = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (url.pathname !== '/print-slip') {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }
    const orderNumber = url.searchParams.get('order')?.trim();
    if (!orderNumber) {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('Missing order');
      return;
    }
    try {
      await printSlipFromSite(orderNumber);
    } catch (err) {
      await printAlerts.fail('slip', orderNumber, err);
      throw err;
    }
    const safe = escapeHtml(orderNumber);
    const printer = escapeHtml(PRINTER_NAME);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><meta charset="utf-8"><title>Printed</title><p>Packing slip ${safe} was sent to ${printer}. Portrait 5x8.5.</p>`);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(err.message || String(err));
  }
});
slipSite.on('error', (err) => {
  console.error('[print-agent] slip link:', err.message);
});
slipSite.listen(47622, '127.0.0.1', () => {
  console.log('[print-agent] website print-slip link → http://127.0.0.1:47622/print-slip');
});

console.log(`[print-agent] starting — packing slips on "${PRINTER_NAME}", shipping labels on "${process.env.LABEL_PRINTER_NAME || 'Y41BT Label'}"`);
await catchUpPending();
subscribe();
async function printedRecently(orderNumber) {
  const { data, error } = await supabase
    .from('ebay_sales')
    .select('printed_at')
    .eq('order_number', orderNumber)
    .not('printed_at', 'is', null)
    .limit(1);
  if (error || !data?.length || !data[0].printed_at) return false;
  // Short window so a label that arrives with a brand-new (webhook) slip
  // does not print that slip twice. A re-dropped label later still reprints.
  return wasPrintedWithin(data[0].printed_at, Date.now(), SLIP_DEDUPE_MS);
}

// The ship webhook prints a slip as soon as the slip URL is saved. The label
// watcher used to print that same slip again. One order keeps the in-flight
// slot until the first print finishes.
async function printSlipOnce(orderNumber) {
  if (printing.has(orderNumber)) return;
  printing.add(orderNumber);
  try {
    if (await printedRecently(orderNumber)) {
      console.log(`[print-agent] packing slip for ${orderNumber} already sent`);
      printAlerts.done('slip', orderNumber);
      return;
    }
    await printSlipFromSite(orderNumber);
    console.log(`[print-agent] packing slip for ${orderNumber} sent with the shipping label`);
  } finally {
    printing.delete(orderNumber);
  }
}

// Combined shipment: one fresh slip listing every order. Skipped only if every
// order's slip was already sent in the last SLIP_DEDUPE_MS.
async function printCombinedSlipOnce(orderNumbers) {
  if (orderNumbers.some((orderNumber) => printing.has(orderNumber))) return;
  for (const orderNumber of orderNumbers) printing.add(orderNumber);
  const id = orderNumbers.join(' + ');
  try {
    const recent = await Promise.all(orderNumbers.map((orderNumber) => printedRecently(orderNumber)));
    if (recent.every(Boolean)) {
      console.log(`[print-agent] combined packing slip for ${id} already sent`);
    } else {
      await printSlipLocally(orderNumbers);
      console.log(`[print-agent] combined packing slip for ${id} sent with the shipping label`);
    }
    printAlerts.done('slip', id);
  } finally {
    for (const orderNumber of orderNumbers) printing.delete(orderNumber);
  }
}

// Every label that printed ends with its slip printed, or with a Discord alert.
async function printSlipsForNewLabels() {
  const files = await scanNewLabels();
  for (const filePath of files) {
    const fileName = path.basename(filePath);
    let result;
    try {
      result = await ordersForLabel(filePath);
    } catch (err) {
      const reason = `Label ${fileName} printed, but looking up its order failed: ${err.message || err}. Slip not sent.`;
      console.error(`[label] ${reason}`);
      await printAlerts.fail('slip', fileName, reason, { detail: 'label printed, slip not sent' });
      continue;
    }
    if (result.orders?.length) saveLabelCopy(filePath, result.orders);
    const plan = planSlipForLabel(result, fileName);
    if (plan.action === 'alert') {
      console.log(`[label] ${plan.reason}`);
      await printAlerts.fail('slip', fileName, plan.reason, { detail: 'label printed, slip not sent' });
      continue;
    }
    const id = plan.orders.join(' + ');
    try {
      if (plan.action === 'print-combined') {
        console.log(`[label] ${fileName} is one combined shipment: ${plan.orders.join(', ')}`);
        printAlerts.expect('slip', id, { detail: 'combined, with label' });
        await printCombinedSlipOnce(plan.orders);
      } else {
        printAlerts.expect('slip', id, { detail: 'with label' });
        await printSlipOnce(plan.orders[0]);
      }
    } catch (err) {
      console.error(`[print-agent] packing slip for ${id}: ${err.message || err}`);
      await printAlerts.fail('slip', id, err);
    }
  }
}

await printSlipsForNewLabels();
let slipQueueBusy = false;
async function printQueuedSlips() {
  if (slipQueueBusy) return;
  slipQueueBusy = true;
  try {
    const { data, error } = await supabase
      .from('ebay_webhook_events')
      .select('notification_id, order_number, received_at')
      .eq('topic', 'PACKING_SLIP_PRINT')
      .order('received_at', { ascending: true })
      .limit(5);
    if (error) {
      console.error('[print-agent] slip queue:', error.message);
      return;
    }
    const seen = new Set();
    for (const row of data ?? []) {
      if (!row.order_number || seen.has(row.order_number)) {
        await supabase.from('ebay_webhook_events').delete().eq('notification_id', row.notification_id);
        continue;
      }
      seen.add(row.order_number);
      printAlerts.expect('slip', row.order_number, { expectedAt: row.received_at, detail: 'reprint' });
      try {
        await printSlipFromSite(row.order_number);
        await supabase.from('ebay_webhook_events').delete().eq('notification_id', row.notification_id);
        console.log(`[print-agent] printed queued slip ${row.order_number}`);
      } catch (err) {
        const message = err.message || String(err);
        console.error(`[print-agent] queued slip ${row.order_number}: ${message}`);
        if (/No sales found/.test(message)) {
          await supabase.from('ebay_webhook_events').delete().eq('notification_id', row.notification_id);
          printAlerts.done('slip', row.order_number); // bogus request, nothing to print
        } else {
          await printAlerts.fail('slip', row.order_number, err);
        }
      }
    }
  } finally {
    slipQueueBusy = false;
  }
}

let labelQueueBusy = false;
async function printQueuedLabels() {
  if (labelQueueBusy) return;
  labelQueueBusy = true;
  try {
    const { data, error } = await supabase
      .from('ebay_webhook_events')
      .select('notification_id, order_number, received_at')
      .eq('topic', 'SHIPPING_LABEL_PRINT')
      .order('received_at', { ascending: true })
      .limit(5);
    if (error) {
      console.error('[print-agent] label queue:', error.message);
      return;
    }
    const seen = new Set();
    for (const row of data ?? []) {
      if (!row.order_number || seen.has(row.order_number)) {
        await supabase.from('ebay_webhook_events').delete().eq('notification_id', row.notification_id);
        continue;
      }
      seen.add(row.order_number);
      printAlerts.expect('label', row.order_number, { expectedAt: row.received_at, detail: 'reprint' });
      try {
        const repoRoot = process.cwd();
        const savedFile = path.join(repoRoot, 'labels', 'saved', `${row.order_number}.pdf`);
        const { printShippingLabel } = await import('./label-print.mjs');
        const fileToPrint = fs.existsSync(savedFile) ? savedFile : null;
        const result = await printShippingLabel({ file: fileToPrint, orderNumber: row.order_number, force: true });

        if (result.printed) {
          await supabase.from('ebay_webhook_events').delete().eq('notification_id', row.notification_id);
          console.log(`[print-agent] reprinted queued label ${row.order_number}`);
          printAlerts.done('label', row.order_number);
        } else if (isMissingLabelPdf(result.reason)) {
          // Drop the queue row so a later poll does not reprint after the
          // watcher already sent it. Keep the expectation: if the PDF appears
          // in the inbox, the watcher prints it and calls done('label', order).
          // If it never appears, the watchdog alerts once after the delay.
          await supabase.from('ebay_webhook_events').delete().eq('notification_id', row.notification_id);
          console.log(`[print-agent] queued label ${row.order_number} waiting for PDF`);
        } else {
          await supabase.from('ebay_webhook_events').delete().eq('notification_id', row.notification_id);
          console.log(`[print-agent] queued label ${row.order_number} failed: ${result.reason}`);
          await printAlerts.fail('label', row.order_number, result.reason || 'label was not printed');
        }
      } catch (err) {
        console.error(`[print-agent] queued label ${row.order_number}: ${err.message || String(err)}`);
        await printAlerts.fail('label', row.order_number, err);
      }
    }
  } finally {
    labelQueueBusy = false;
  }
}

await printQueuedSlips();
await printQueuedLabels();
setInterval(() => {
  printSlipsForNewLabels().catch((err) => console.error('[label]', err.message || err));
}, 5000);

// Reprint requests arrive as ebay_webhook_events rows. Poll them (no realtime
// subscription on that table). One cheap query covers both topics; the queue
// handlers (with their in-flight guards) only run when a row is waiting.
const QUEUE_POLL_MS = resolveQueuePollMs(process.env.PRINT_QUEUE_POLL_MS);
let queuePollBusy = false;
async function pollQueues() {
  if (queuePollBusy) return;
  queuePollBusy = true;
  try {
    const { data, error } = await supabase
      .from('ebay_webhook_events')
      .select('topic')
      .in('topic', ['PACKING_SLIP_PRINT', 'SHIPPING_LABEL_PRINT'])
      .limit(20);
    if (error) {
      console.error('[print-agent] queue poll:', error.message);
      return;
    }
    const topics = new Set((data ?? []).map((row) => row.topic));
    if (topics.has('PACKING_SLIP_PRINT')) {
      printQueuedSlips().catch((err) => console.error('[print-agent] slip queue:', err.message || err));
    }
    if (topics.has('SHIPPING_LABEL_PRINT')) {
      printQueuedLabels().catch((err) => console.error('[print-agent] label queue:', err.message || err));
    }
  } finally {
    queuePollBusy = false;
  }
}
setInterval(() => {
  pollQueues().catch((err) => console.error('[print-agent] queue poll:', err.message || err));
}, QUEUE_POLL_MS);
console.log(`[print-agent] polling the print queue every ${Math.round(QUEUE_POLL_MS / 1000)}s`);

function cleanupSavedLabels() {
  try {
    const savedDir = path.join(process.cwd(), 'labels', 'saved');
    if (!fs.existsSync(savedDir)) return;
    const now = Date.now();
    const maxAge = 7 * 24 * 60 * 60 * 1000; // 7 days
    for (const file of fs.readdirSync(savedDir)) {
      if (!file.endsWith('.pdf')) continue;
      const p = path.join(savedDir, file);
      try {
        const stats = fs.statSync(p);
        if (now - stats.mtimeMs > maxAge) {
          fs.unlinkSync(p);
          console.log(`[label] cleaned up old saved label ${file}`);
        }
      } catch (err) {}
    }
  } catch (err) {
    console.error('[label] cleanup error:', err.message);
  }
}

// Print watchdog: local check only (no Supabase), alerts once per overdue print.
setInterval(() => {
  printAlerts.sweep().catch((err) => console.error('[print-alert] sweep:', err.message || err));
}, 30 * 1000);

setInterval(cleanupSavedLabels, 60 * 60 * 1000);
cleanupSavedLabels();

console.log('[print-agent] listening for new packing slips and shipping labels (Ctrl+C to stop)...');
