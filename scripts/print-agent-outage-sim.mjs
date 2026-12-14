// Local check for the print agent's network-drop recovery. No real Supabase, no printer, no secrets:
// a fake Supabase (REST + realtime websocket) on 127.0.0.1 is switched off and on while the real
// scripts/print-agent.mjs runs against it with time running 20x faster.
//
//   node scripts/print-agent-outage-sim.mjs                      # outage, then recovery (expects recovery <= 60 s)
//   node scripts/print-agent-outage-sim.mjs --exit-scenario      # never recovers (expects exit code 1)
//   node scripts/print-agent-outage-sim.mjs --agent <path>       # run another copy of print-agent.mjs (e.g. old master)
//
// Needs `npm ci` first (uses the `ws` package that supabase-js already pulls in). Exit code 0 = expectation met.

import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const SCALE = 20;
const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const exitScenario = argv.includes('--exit-scenario');
const agentArg = argv.indexOf('--agent');
const agent = agentArg >= 0 ? path.resolve(argv[agentArg + 1]) : path.join(here, 'print-agent.mjs');
const virt = (realMs) => Math.round((realMs * SCALE) / 1000); // real ms -> simulated seconds

// ---- fake Supabase -------------------------------------------------------------------------------
let up = true;
const sockets = new Set();
const stats = { polls: [], joins: [] }; // real timestamps of successful queue polls / realtime joins
const server = http.createServer((req, res) => {
  if (!up) return req.socket.destroy();
  if (req.url.startsWith('/rest/v1/ebay_webhook_events')) stats.polls.push(Date.now());
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end('[]');
});
const wss = new WebSocketServer({ noServer: true });
server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
server.on('upgrade', (req, socket, head) => {
  if (!up) return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.on('message', (raw) => {
      // Phoenix protocol v2.0.0 frames: [join_ref, ref, topic, event, payload]
      let frame;
      try { frame = JSON.parse(String(raw)); } catch { return; }
      if (!Array.isArray(frame)) return;
      const [joinRef, ref, topic, event] = frame;
      const m = { event };
      const reply = (response) => ws.send(JSON.stringify([joinRef, ref, topic, 'phx_reply', { status: 'ok', response }]));
      if (m.event === 'phx_join') {
        stats.joins.push(Date.now());
        reply({ postgres_changes: [{ id: 1, event: 'UPDATE', schema: 'public', table: 'ebay_sales' }] });
      } else if (m.event === 'heartbeat' || m.event === 'phx_leave') reply({});
    });
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
function setNetwork(on) {
  up = on;
  if (!on) {
    for (const s of sockets) s.destroy();
    for (const c of wss.clients) c.terminate();
  }
}

// ---- run the real agent ----------------------------------------------------------------------------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'print-agent-sim-'));
const out = [];
const child = spawn(process.execPath, ['--import', path.join(here, 'print-agent-sim-preload.mjs'), agent], {
  cwd: tmp,
  env: {
    PATH: process.env.PATH,
    HOME: tmp,
    NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${port}`,
    SUPABASE_SERVICE_KEY: 'sim-fake-key-not-a-secret',
    PRINTER_NAME: 'sim-printer',
    LABEL_INBOX: path.join(tmp, 'inbox'),
    LABEL_WATCH_DIR: path.join(tmp, 'downloads'),
    SIM_TIME_SCALE: String(SCALE),
    PRINT_POLL_EXIT_AFTER_MS: '600000',
  },
});
let exitCode = null;
child.on('exit', (code) => { exitCode = code; });
const tag = (d) => { for (const l of String(d).split('\n').filter(Boolean)) { out.push(l); if (process.env.SIM_VERBOSE) console.log('  agent|', l); } };
child.stdout.on('data', tag);
child.stderr.on('data', tag);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const done = (code) => { child.kill(); server.close(); wss.close(); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(code); };

const warmMs = 5000;
const outageMs = exitScenario ? 40000 : 16000; // 320 simulated seconds (the exit scenario never gets the network back)
await sleep(warmMs);
console.log(`agent up: ${stats.polls.length} poll(s), ${stats.joins.length} realtime join(s) while the network was healthy`);
const downAt = Date.now();
setNetwork(false);
console.log(`NETWORK DOWN (simulated outage of ${virt(outageMs)} s)`);

if (exitScenario) {
  const until = Date.now() + outageMs;
  while (exitCode === null && Date.now() < until) await sleep(100);
  console.log(`agent exit code after ${virt(Date.now() - downAt)} simulated s of outage: ${exitCode}`);
  console.log(out.filter((l) => /queue poll has failed|exiting/.test(l)).join('\n'));
  done(exitCode === 1 ? 0 : 1);
}

await sleep(outageMs);
const upAt = Date.now();
setNetwork(true);
console.log('NETWORK BACK');
await sleep(12000);
const firstAfter = (arr) => arr.find((t) => t >= upAt);
const poll = firstAfter(stats.polls);
const join = firstAfter(stats.joins);
const pollS = poll ? virt(poll - upAt) : null;
const joinS = join ? virt(join - upAt) : null;
console.log(`queue poll succeeded again ${pollS === null ? 'NEVER' : pollS + ' s'} after the network returned`);
console.log(`realtime rejoined          ${joinS === null ? 'NEVER' : joinS + ' s'} after the network returned`);
console.log(`agent still running without restart: ${exitCode === null}`);
console.log(out.filter((l) => /rebuilt|resubscribing|recovered|exiting/.test(l)).slice(-8).join('\n'));
const LIMIT = 75; // 60 s backoff cap + one join
done(exitCode === null && pollS !== null && pollS <= LIMIT && joinS !== null && joinS <= LIMIT ? 0 : 1);
