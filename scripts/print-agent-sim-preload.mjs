// Time warp for scripts/print-agent-outage-sim.mjs only: runs timers and Date.now() SIM_TIME_SCALE times faster,
// so a 5-minute outage plays out in seconds. Never used by the real agent.
const scale = Number(process.env.SIM_TIME_SCALE || 1);
if (scale > 1) {
  const realNow = Date.now.bind(Date);
  const t0 = realNow();
  Date.now = () => t0 + (realNow() - t0) * scale;
  const st = globalThis.setTimeout;
  const si = globalThis.setInterval;
  globalThis.setTimeout = (fn, ms, ...args) => st(fn, Math.max(1, Math.floor((Number(ms) || 0) / scale)), ...args);
  globalThis.setInterval = (fn, ms, ...args) => si(fn, Math.max(1, Math.floor((Number(ms) || 0) / scale)), ...args);
}
