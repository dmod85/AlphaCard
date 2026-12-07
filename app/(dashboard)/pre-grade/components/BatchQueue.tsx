'use client';

import { useEffect, useRef, useState } from 'react';
import { summarizeBatch, type BatchEntry } from '../../../lib/pre-grade-batch';
import { formatSignedMoney } from '../../../lib/pre-grade';

const VERDICT_CLASS: Record<BatchEntry['verdict'], string> = {
    Submit: 'bg-emerald-500/15 text-emerald-300',
    Borderline: 'bg-amber-500/15 text-amber-300',
    'Sell Raw': 'bg-red-500/15 text-red-300',
};

export default function BatchQueue({
    entries,
    onDelete,
    onClear,
    onExport,
}: {
    entries: BatchEntry[];
    onDelete: (id: number) => void;
    onClear: () => void;
    onExport: () => void;
}) {
    const stats = summarizeBatch(entries);
    const [confirming, setConfirming] = useState(false);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

    function requestClear() {
        if (entries.length === 0) return;
        if (!confirming) {
            setConfirming(true);
            timer.current = setTimeout(() => setConfirming(false), 3500);
            return;
        }
        if (timer.current) clearTimeout(timer.current);
        setConfirming(false);
        onClear();
    }

    return (
        <section id="batch-queue" className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden scroll-mt-4">
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-gray-800">
                <div>
                    <h3 className="text-sm font-semibold text-white">Batch queue</h3>
                    <p className="text-xs text-gray-500">Saved in this browser only. Export to CSV to keep or share it.</p>
                </div>
                <div className="flex gap-2">
                    <button type="button" onClick={onExport} disabled={entries.length === 0} className="px-3 py-1.5 bg-gray-800 text-gray-200 text-xs rounded-lg hover:bg-gray-700 disabled:opacity-40 transition">
                        Export CSV
                    </button>
                    <button
                        type="button"
                        onClick={requestClear}
                        disabled={entries.length === 0}
                        className={`px-3 py-1.5 text-xs rounded-lg disabled:opacity-40 transition ${confirming ? 'bg-red-600 text-white' : 'bg-gray-800 text-gray-400 hover:bg-gray-700'}`}
                    >
                        {confirming ? 'Click again to confirm' : 'Clear batch'}
                    </button>
                </div>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 p-4">
                <Stat label="Total inspected" value={String(stats.total)} />
                <Stat label="Recommended submits" value={String(stats.submits)} tone="text-green-400" />
                <Stat label="Est. grading fees (submits)" value={`$${stats.fees.toFixed(0)}`} />
                <Stat label="Total est. net EV (submits)" value={formatSignedMoney(stats.netEv)} tone={stats.netEv >= 0 ? 'text-green-400' : 'text-red-400'} />
            </div>

            <div className="overflow-x-auto">
                <table className="w-full text-xs">
                    <thead className="bg-gray-800/50 text-gray-400">
                        <tr>
                            {['Card / SKU', 'Stock', 'Ceiling', 'Front centering', 'Flaw summary', 'Net EV', 'Verdict', ''].map(h => (
                                <th key={h} className="text-left font-medium px-3 py-2 whitespace-nowrap">{h}</th>
                            ))}
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-800">
                        {entries.length === 0 ? (
                            <tr>
                                <td colSpan={8} className="px-3 py-8 text-center text-gray-500">
                                    No cards saved yet. Finish an inspection and choose &quot;Save to batch &amp; next&quot;.
                                </td>
                            </tr>
                        ) : entries.map(row => (
                            <tr key={row.id} className="align-top">
                                <td className="px-3 py-2 min-w-[10rem]">
                                    <div className="font-medium text-white">{row.desc}</div>
                                    {row.sku && <div className="font-mono text-[11px] text-gray-500">{row.sku}</div>}
                                </td>
                                <td className="px-3 py-2 capitalize text-gray-300">{row.stock}</td>
                                <td className="px-3 py-2 font-mono font-semibold text-white whitespace-nowrap">{row.ceiling}</td>
                                <td className="px-3 py-2 font-mono text-gray-300">{row.worstFront}</td>
                                <td className="px-3 py-2 text-gray-400 max-w-[18rem]">{row.flaws}</td>
                                <td className={`px-3 py-2 font-mono font-semibold whitespace-nowrap ${row.netEV >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                                    {formatSignedMoney(row.netEV)}
                                </td>
                                <td className="px-3 py-2">
                                    <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap ${VERDICT_CLASS[row.verdict]}`}>{row.verdict}</span>
                                </td>
                                <td className="px-3 py-2">
                                    <button type="button" onClick={() => onDelete(row.id)} className="text-gray-500 hover:text-red-400 transition" aria-label={`Remove ${row.desc}`}>
                                        ✕
                                    </button>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </section>
    );
}

function Stat({ label, value, tone = 'text-white' }: { label: string; value: string; tone?: string }) {
    return (
        <div className="bg-gray-950 rounded-lg p-3 border border-gray-800">
            <div className="text-[11px] text-gray-500">{label}</div>
            <div className={`text-lg font-semibold font-mono ${tone}`}>{value}</div>
        </div>
    );
}
