'use client';

import type { Evaluation, StockId } from '../../../lib/pre-grade';
import { STOCK_TYPES } from '../../../lib/pre-grade';
import { capLabel, gradeBg, gradeText } from './shared';
import type { FlawItem } from '../../../lib/pre-grade-flaw-items';

const BARS: Array<{ g: 10 | 9 | 8 | 7 | 6 | 5; text: string; color: string }> = [
    { g: 10, text: 'PSA 10', color: 'bg-emerald-500' },
    { g: 9, text: 'PSA 9', color: 'bg-blue-500' },
    { g: 8, text: 'PSA 8', color: 'bg-amber-500' },
    { g: 7, text: 'PSA 7', color: 'bg-orange-500' },
    { g: 6, text: 'PSA 6', color: 'bg-red-500' },
    { g: 5, text: 'PSA ≤5', color: 'bg-red-800' },
];

export default function Dashboard({
    evaluation: ev,
    cardName,
    stock,
    onCopy,
    onSave,
    flawItems = [],
}: {
    evaluation: Evaluation;
    flawItems?: FlawItem[];
    cardName: string;
    stock: StockId;
    onCopy: () => void;
    onSave: () => void;
}) {
    const stockObj = STOCK_TYPES.find(s => s.id === stock) ?? STOCK_TYPES[0];
    const graceTone = ev.graceCount === 0 ? 'text-emerald-300 border-emerald-500/40 bg-emerald-500/10'
        : ev.graceCount === 1 ? 'text-amber-300 border-amber-500/40 bg-amber-500/10'
            : 'text-red-300 border-red-500/40 bg-red-500/10';
    const graceText = ev.graceCount === 0 ? '0 / 1 grace points used — clean Gem shot'
        : ev.graceCount === 1 ? '1 / 1 grace point used — no margin left'
            : `${ev.graceCount} borderline flaws stacked — no PSA 10 upside`;

    return (
        <div className="space-y-4">
            {/* Slab preview */}
            <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
                <div className="flex items-center justify-between px-4 py-2 border-b border-gray-800 bg-gray-800/40">
                    <span className="text-xs font-bold tracking-wide text-red-400">PSA</span>
                    <span className="text-[11px] uppercase tracking-wide text-gray-500">Pre-grade projection</span>
                </div>
                <div className="p-4 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                        <div className="text-sm font-semibold text-white truncate">{cardName.trim() || 'Untitled Modern Card'}</div>
                        <div className="text-xs text-gray-500 mt-0.5">{stockObj.label} stock</div>
                    </div>
                    <div className="text-right shrink-0">
                        <div className="text-[10px] uppercase tracking-wide text-gray-500">{ev.killSwitch ? 'Verdict' : 'Most likely'}</div>
                        {ev.killSwitch ? (
                            <div className="font-mono font-bold text-lg leading-none mt-0.5 text-red-400">NO-GRADE</div>
                        ) : (
                            <div className={`font-mono font-bold text-3xl leading-none mt-0.5 ${gradeText(ev.mostLikely)}`}>
                                {ev.mostLikely <= 5 ? 'PSA ≤5' : `PSA ${ev.mostLikely}`}
                            </div>
                        )}
                        <div className="text-[11px] text-gray-500 mt-1">
                            {ev.killSwitch ? 'Do not submit' : `Ceiling: PSA ${capLabel(ev.overallCeiling)}`}
                        </div>
                    </div>
                </div>
            </div>

            {ev.killSwitch && (
                <div className="rounded-xl border border-red-500/50 bg-red-500/10 p-3 text-xs text-red-200" role="alert">
                    <strong className="block text-red-300 mb-0.5">DO NOT SUBMIT — no-grade (N1–N9) risk</strong>
                    {ev.killReasons.join('; ')}. PSA will return the card without a grade (or label it altered); grading fees are lost.
                </div>
            )}

            {ev.hasN1Risk && !ev.killSwitch && (
                <div className="rounded-xl border border-amber-500/50 bg-amber-500/10 p-3 text-xs text-amber-200" role="alert">
                    <strong className="block text-amber-300 mb-0.5">Edge tear / N1 (evidence of trimming) risk</strong>
                    A sharp cut reaching the card border can grade as a minor tear (PSA 4–5) or trigger a no-grade N1 return if it resembles a slipped blade.
                </div>
            )}

            {/* Limiting factor + grace meter */}
            <div className="bg-gray-900 border border-gray-800 rounded-xl p-4 space-y-3">
                <div>
                    <div className="text-[11px] font-medium uppercase tracking-wide text-gray-500 mb-1">Primary limiting factor (weakest link)</div>
                    <div className="text-xs text-gray-300 leading-relaxed">
                        {ev.stackingNote ? (
                            <span className="text-amber-300 font-medium">{ev.stackingNote}</span>
                        ) : ev.weakestFactor.ceiling === 10 && !ev.weakestFactor.isGrace ? (
                            'No limiting flaws logged — strong Gem Mint 10 candidate.'
                        ) : (
                            <>
                                <strong className="text-white">{ev.weakestFactor.name}:</strong> {ev.weakestFactor.detail}
                            </>
                        )}
                    </div>
                </div>
                <div>
                    <div className="text-[11px] font-medium uppercase tracking-wide text-gray-500 mb-1">PSA 10 grace-point meter</div>
                    <div className={`text-xs rounded-lg border px-3 py-2 ${graceTone}`}>{graceText}</div>
                </div>
            </div>

            {/* Probability bars */}
            <div className="bg-gray-900 border border-gray-800 rounded-xl p-4">
                <div className="flex items-center justify-between mb-3">
                    <h3 className="text-sm font-semibold text-white">Grade probability</h3>
                    <span className="text-[10px] text-gray-500">PSA skips 9.5</span>
                </div>
                <div className="space-y-2">
                    {BARS.map(b => {
                        const pct = ev.probs[b.g];
                        return (
                            <div key={b.g} className={`flex items-center gap-2.5 ${pct === 0 ? 'opacity-40' : ''}`}>
                                <span className="w-14 text-xs font-mono text-gray-300 shrink-0">{b.text}</span>
                                <div className="flex-1 h-3.5 bg-gray-800 rounded-full overflow-hidden">
                                    <div className={`h-full ${b.color} rounded-full transition-all duration-300`} style={{ width: `${pct}%` }} />
                                </div>
                                <span className="w-10 text-right text-xs font-mono text-gray-200">{pct}%</span>
                            </div>
                        );
                    })}
                </div>
            </div>

            {/* Desk breakdown */}
            <div className="bg-gray-900 border border-gray-800 rounded-xl p-4">
                <h3 className="text-sm font-semibold text-white mb-2">Grader&apos;s desk breakdown</h3>
                <ul className="divide-y divide-gray-800">
                    {ev.factors.map(f => (
                        <li key={f.name} className="flex items-start justify-between gap-2 py-2">
                            <div className="min-w-0">
                                <span className="block text-xs font-medium text-white">{f.name}</span>
                                <span className="block text-[11px] text-gray-500 leading-snug">{f.detail}</span>
                            </div>
                            <span className={`shrink-0 px-2 py-0.5 rounded text-[11px] font-mono font-bold text-white ${gradeBg(f.ceiling)}`}>
                                {f.ceiling <= 5 ? '≤5' : `PSA ${f.ceiling}`}
                            </span>
                        </li>
                    ))}
                </ul>
                <div className="mt-3 border-t border-gray-800 pt-3" data-testid="flaw-items">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-400 mb-1">Every flaw counted ({flawItems.length})</h4>
                    {flawItems.length === 0 ? (
                        <p className="text-[11px] text-gray-500 italic">No flaws logged.</p>
                    ) : (
                        <ul className="divide-y divide-gray-800">
                            {flawItems.map(it => (
                                <li key={it.key} className="flex items-start justify-between gap-2 py-1.5">
                                    <div className="min-w-0">
                                        <span className="block text-xs text-white">
                                            {it.label}
                                            {it.origin === 'ai' && <span className="ml-1.5 rounded bg-violet-500/20 px-1 text-[10px] font-semibold text-violet-300">AI</span>}
                                        </span>
                                        <span className="block text-[11px] text-gray-500 leading-snug">
                                            {it.side === 'card' ? 'Card' : it.side === 'front' ? 'Front' : 'Back'} • {it.zone} • {it.severity}{it.grace ? ' • grace point' : ''}
                                            {it.ownCeiling !== undefined && (it.ownCeiling !== it.ceiling || !!it.ownGrace !== it.grace) && (
                                                <> • alone: PSA {it.ownCeiling <= 5 ? '≤5' : it.ownCeiling}{it.ownGrace ? ' (grace)' : ''}</>
                                            )}
                                        </span>
                                    </div>
                                    <span className={`shrink-0 px-2 py-0.5 rounded text-[11px] font-mono font-bold text-white ${gradeBg(it.ceiling)}`}>
                                        {it.ceiling <= 5 ? '≤5' : `PSA ${it.ceiling}`}
                                    </span>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
                <button type="button" onClick={onCopy} className="px-4 py-2 bg-gray-800 text-gray-200 text-sm rounded-lg hover:bg-gray-700 transition">
                    Copy report
                </button>
                <button type="button" onClick={onSave} className="px-4 py-2 bg-green-500 text-black text-sm font-medium rounded-lg hover:bg-green-400 transition">
                    Save to batch &amp; next
                </button>
            </div>
        </div>
    );
}
