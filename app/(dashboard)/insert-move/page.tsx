'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  APPROVED_LIVE_TOTAL,
  LIVE_CONFIRM_THRESHOLD,
  canaryPassed,
  logToCsv,
  needsLiveConfirmation,
  pacingDelayMs,
  shouldStopRun,
  type MoveLogRow,
} from '@/app/lib/insert-move';

type Candidate = { itemId: string; group: 'insert_only' | 'duplicate' };
type Phase = 'idle' | 'previewing' | 'previewed' | 'canary' | 'canary_done' | 'running' | 'stopped' | 'done';
type Counts = { insert_only: number; duplicate: number; differ: number; none: number; multi_value: number; movable: number; total: number };

const LOG_KEY = 'insertMoveLog';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export default function InsertMovePage() {
  const [phase, setPhase] = useState<Phase>('idle');
  const [message, setMessage] = useState('');
  const [counts, setCounts] = useState<Counts | null>(null);
  const [liveTotal, setLiveTotal] = useState(0);
  const [uncached, setUncached] = useState(0);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [log, setLog] = useState<MoveLogRow[]>([]);
  const [stopReason, setStopReason] = useState('');
  const stopRef = useRef(false);
  const statsRef = useRef({ attempted: 0, failed: 0, consecutive: 0 });
  const nextIdxRef = useRef(0);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(LOG_KEY);
      if (saved) setLog(JSON.parse(saved));
    } catch {}
  }, []);

  const pushLog = useCallback((row: MoveLogRow) => {
    setLog((prev) => {
      const next = [...prev, row];
      try { localStorage.setItem(LOG_KEY, JSON.stringify(next)); } catch {}
      return next;
    });
  }, []);

  async function runPreview() {
    setPhase('previewing');
    setMessage('Loading live listings (no changes are made)...');
    setConfirmed(false);
    try {
      const asOf = new Date().toISOString();
      let page = 1;
      let totalPages = 1;
      const agg: Counts = { insert_only: 0, duplicate: 0, differ: 0, none: 0, multi_value: 0, movable: 0, total: 0 };
      const cands: Candidate[] = [];
      let live = 0;
      let unc = 0;
      while (page <= totalPages) {
        const res = await fetch(`/api/ebay/insert-move/preview?page=${page}&asOf=${encodeURIComponent(asOf)}`);
        const data = await res.json();
        if (!res.ok || data.error) throw new Error(data.error || 'Preview failed');
        totalPages = data.totalPages;
        live += data.liveOnPage;
        unc += data.uncached;
        for (const k of Object.keys(agg) as (keyof Counts)[]) agg[k] += data.counts[k];
        cands.push(...data.candidates);
        setMessage(`Loaded page ${page} of ${totalPages}...`);
        page += 1;
      }
      cands.sort((a, b) => a.itemId.localeCompare(b.itemId));
      setCounts(agg);
      setLiveTotal(live);
      setUncached(unc);
      setCandidates(cands);
      nextIdxRef.current = 0;
      statsRef.current = { attempted: 0, failed: 0, consecutive: 0 };
      setStopReason('');
      setPhase('previewed');
      setMessage('');
    } catch (err: any) {
      setPhase('idle');
      setMessage(err.message || 'Preview failed');
    }
  }

  // Runs one listing. Returns the log row, or null if the request itself failed to authenticate.
  async function processOne(c: Candidate, verify: boolean): Promise<MoveLogRow | null> {
    let row: MoveLogRow;
    try {
      const res = await fetch('/api/ebay/insert-move', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ itemId: c.itemId, verify }),
      });
      const data = await res.json();
      if (res.status === 401 || data.error === 'EBAY_AUTH_REQUIRED') {
        setMessage('eBay needs to be reconnected (EBAY_AUTH_REQUIRED). Nothing was changed for this listing.');
        return null;
      }
      if (!res.ok || !data.row) throw new Error(data.error || `HTTP ${res.status}`);
      row = data.row as MoveLogRow;
    } catch (err: any) {
      row = {
        itemId: c.itemId, group: c.group, before: '', after: '', result: 'failed',
        verified: false, error: err.message || 'Request failed', at: new Date().toISOString(),
      };
    }
    pushLog(row);
    const s = statsRef.current;
    if (row.result === 'revised') {
      s.attempted += 1;
      s.consecutive = 0;
    } else if (row.result === 'failed' || row.result === 'verify_failed') {
      s.attempted += 1;
      s.failed += 1;
      s.consecutive += 1;
    } // skipped_* count as neither
    return row;
  }

  async function runCanary() {
    stopRef.current = false;
    setPhase('canary');
    const done: MoveLogRow[] = [];
    // Take candidates in order until 3 listings were actually revised (skipped ones are logged and passed over).
    while (done.length < 3 && nextIdxRef.current < candidates.length && !stopRef.current) {
      setMessage(`Canary: listing ${done.length + 1} of 3...`);
      const row = await processOne(candidates[nextIdxRef.current], true);
      nextIdxRef.current += 1;
      if (!row) { setPhase('previewed'); return; }
      if (row.result.startsWith('skipped')) continue;
      done.push(row);
      if (row.result !== 'revised' || !row.verified) break;
      await sleep(pacingDelayMs(Math.random()));
    }
    if (canaryPassed(done)) {
      setPhase('canary_done');
      setMessage('Canary passed: all 3 were revised and re-read from eBay. Check them below, then continue.');
    } else {
      setPhase('stopped');
      setStopReason('Canary did not pass - nothing further was changed.');
      setMessage('');
    }
  }

  async function runRest() {
    stopRef.current = false;
    setPhase('running');
    while (nextIdxRef.current < candidates.length) {
      if (stopRef.current) { setPhase('stopped'); setStopReason('Stopped by you.'); setMessage(''); return; }
      const c = candidates[nextIdxRef.current];
      setMessage(`Revising ${nextIdxRef.current + 1} of ${candidates.length}...`);
      const row = await processOne(c, false);
      nextIdxRef.current += 1;
      if (!row) { setPhase('stopped'); setStopReason('eBay authorization needed.'); return; }
      const why = shouldStopRun({ attempted: statsRef.current.attempted, failed: statsRef.current.failed, consecutiveErrors: statsRef.current.consecutive });
      if (why) {
        setPhase('stopped');
        setStopReason(why === 'consecutive_errors' ? 'Stopped: 5 errors in a row.' : 'Stopped: more than 3% of revisions failed.');
        setMessage('');
        return;
      }
      await sleep(pacingDelayMs(Math.random()));
    }
    setPhase('done');
    setMessage('');
  }

  function downloadCsv() {
    const blob = new Blob([logToCsv(log)], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `insert-move-log-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const tally = log.reduce<Record<string, number>>((m, r) => { m[r.result] = (m[r.result] ?? 0) + 1; return m; }, {});
  const overThreshold = counts ? needsLiveConfirmation(counts.movable) : false;
  const canStart = phase === 'previewed' && counts !== null && counts.movable > 0 && (!overThreshold || confirmed);
  const busy = phase === 'previewing' || phase === 'canary' || phase === 'running';

  return (
    <div className="h-full overflow-auto p-6 text-gray-200">
      <div className="max-w-4xl space-y-5">
        <div>
          <h1 className="text-xl font-bold text-white">Move Insert → Insert Set</h1>
          <p className="text-sm text-gray-400 mt-1">
            Live listings only. Moves Insert into Insert Set (Insert filled, Insert Set empty) and removes a duplicate Insert (same value as Insert Set).
            Listings where the two differ are never touched. Titles and descriptions are not changed.
          </p>
        </div>

        <div className="space-x-3">
          <button onClick={runPreview} disabled={busy}
            className="px-4 py-2 rounded-lg bg-gray-800 hover:bg-gray-700 disabled:opacity-50 text-sm">
            1. Preview (no changes)
          </button>
          {log.length > 0 && (
            <button onClick={downloadCsv} className="px-4 py-2 rounded-lg bg-gray-800 hover:bg-gray-700 text-sm">
              Download log CSV ({log.length})
            </button>
          )}
          {log.length > 0 && !busy && (
            <button
              onClick={() => { if (confirm('Clear the saved log from this browser? Download the CSV first.')) { setLog([]); localStorage.removeItem(LOG_KEY); } }}
              className="px-3 py-2 rounded-lg text-xs text-gray-400 hover:text-white">
              Clear saved log
            </button>
          )}
        </div>

        {message && <p className="text-sm text-yellow-300">{message}</p>}

        {counts && (
          <div className="bg-gray-900 border border-gray-800 rounded-xl p-4 space-y-2 text-sm">
            <div className="font-semibold text-white">Preview (from cached specifics; each listing is re-read from eBay before it is changed)</div>
            <div>Live listings loaded: {liveTotal}{uncached > 0 ? ` (${uncached} not in cache yet - open Listing Details once to load them; they are not included)` : ''}</div>
            <div>(a) Insert only → move to Insert Set: <b>{counts.insert_only}</b></div>
            <div>(b) Insert = Insert Set → remove Insert: <b>{counts.duplicate}</b></div>
            <div className="text-gray-400">Total to change: <b className="text-white">{counts.movable}</b> (approved about {APPROVED_LIVE_TOTAL}: 122 + 176)</div>
            <div className="text-gray-400">Left alone: differ {counts.differ}, no Insert {counts.none}, multi-valued {counts.multi_value}</div>
            {overThreshold && (
              <label className="flex items-start gap-2 text-red-300 bg-red-950/40 border border-red-900 rounded-lg p-3">
                <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-1" />
                <span>
                  Warning: {counts.movable} listings is more than the {LIVE_CONFIRM_THRESHOLD} limit (approved about {APPROVED_LIVE_TOTAL}).
                  Tick to confirm you really want to change this many.
                </span>
              </label>
            )}
            <div className="pt-2 space-x-3">
              <button onClick={runCanary} disabled={!canStart}
                className="px-4 py-2 rounded-lg bg-green-700 hover:bg-green-600 disabled:opacity-40 text-sm">
                2. Run canary (3 listings, verified on eBay)
              </button>
              {phase === 'canary_done' && (
                <button onClick={runRest} className="px-4 py-2 rounded-lg bg-green-700 hover:bg-green-600 text-sm">
                  3. Continue with the rest ({candidates.length - nextIdxRef.current} left)
                </button>
              )}
              {(phase === 'running' || phase === 'canary') && (
                <button onClick={() => { stopRef.current = true; }} className="px-4 py-2 rounded-lg bg-red-800 hover:bg-red-700 text-sm">
                  Stop
                </button>
              )}
            </div>
          </div>
        )}

        {stopReason && <p className="text-sm text-red-300">{stopReason} Download the log, then run Preview again to resume (finished listings drop out).</p>}
        {phase === 'done' && <p className="text-sm text-green-300">Done. Download the log CSV.</p>}

        {log.length > 0 && (
          <div className="bg-gray-900 border border-gray-800 rounded-xl p-4 text-sm space-y-2">
            <div className="font-semibold text-white">
              Log: {Object.entries(tally).map(([k, v]) => `${k} ${v}`).join(' · ')}
            </div>
            <div className="max-h-96 overflow-auto font-mono text-xs space-y-1">
              {[...log].reverse().slice(0, 200).map((r, i) => (
                <div key={`${r.itemId}-${i}`} className={r.result === 'revised' ? 'text-green-300' : r.result.startsWith('skipped') ? 'text-gray-400' : 'text-red-300'}>
                  {r.itemId} · {r.group} · {r.result}{r.verified ? ' ✓verified' : ''} · {r.before} → {r.after}{r.error ? ` · ${r.error}` : ''}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
