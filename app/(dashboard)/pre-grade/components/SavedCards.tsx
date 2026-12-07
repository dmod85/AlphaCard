'use client';

import { useCallback, useEffect, useState } from 'react';
import type { SavedCardSummary } from '../../../lib/pre-grade-saved';
import { capLabel, gradeBg } from './shared';

/**
 * Saved pre-grade cards (Supabase table pre_grade_cards, via /api/pre-grade/cards). Open loads a card
 * back into the form for editing; Save / Save draft on the page re-saves it. Data only, no photos.
 */
export default function SavedCards({
    currentId,
    refreshKey,
    onOpen,
    onDeleted,
}: {
    currentId: string | null;
    refreshKey: number;
    onOpen: (id: string) => void;
    onDeleted: (id: string) => void;
}) {
    const [cards, setCards] = useState<SavedCardSummary[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [confirmId, setConfirmId] = useState<string | null>(null);
    const [busyId, setBusyId] = useState<string | null>(null);

    const load = useCallback(async () => {
        setError(null);
        try {
            const res = await fetch('/api/pre-grade/cards', { cache: 'no-store' });
            const body = await res.json().catch(() => null);
            if (!res.ok || !body) throw new Error(body?.error || `Could not load saved cards (HTTP ${res.status}).`);
            setCards(body.cards ?? []);
        } catch (e) {
            setCards([]);
            setError(e instanceof Error ? e.message : 'Could not load saved cards.');
        }
    }, []);

    useEffect(() => { void load(); }, [load, refreshKey]);

    async function remove(id: string) {
        if (confirmId !== id) { setConfirmId(id); return; }
        setConfirmId(null);
        setBusyId(id);
        try {
            const res = await fetch(`/api/pre-grade/cards?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
            const body = await res.json().catch(() => null);
            if (!res.ok) throw new Error(body?.error || `Delete failed (HTTP ${res.status}).`);
            setCards(prev => (prev ?? []).filter(c => c.id !== id));
            onDeleted(id);
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Delete failed.');
        } finally {
            setBusyId(null);
        }
    }

    return (
        <section id="saved-cards" className="bg-gray-900 rounded-xl border border-gray-800" data-testid="saved-cards">
            <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-gray-800">
                <h3 className="text-sm font-semibold text-white">Saved cards {cards ? `(${cards.length})` : ''}</h3>
                <button type="button" onClick={() => void load()} className="px-2.5 py-1 rounded-lg text-xs bg-gray-800 border border-gray-700 text-gray-300 hover:text-white">Refresh</button>
            </div>
            <div className="p-4 space-y-2">
                {error && <p role="alert" className="text-xs text-amber-300">{error}</p>}
                {cards === null ? (
                    <p className="text-xs text-gray-500">Loading…</p>
                ) : cards.length === 0 ? (
                    !error && <p className="text-xs text-gray-500 italic">No saved cards yet. Use “Save draft” or “Save” above.</p>
                ) : (
                    <ul className="divide-y divide-gray-800">
                        {cards.map(c => (
                            <li key={c.id} className={`flex flex-wrap items-center justify-between gap-2 py-2 ${c.id === currentId ? 'bg-green-500/5' : ''}`}>
                                <div className="min-w-0">
                                    <div className="flex items-center gap-2">
                                        <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${c.status === 'final' ? 'bg-emerald-500/20 text-emerald-300' : 'bg-amber-500/20 text-amber-300'}`}>{c.status}</span>
                                        <span className="truncate text-sm text-white">{c.cardName || 'Untitled card'}</span>
                                        {c.id === currentId && <span className="text-[10px] text-green-400">editing</span>}
                                    </div>
                                    <div className="text-[11px] text-gray-500">
                                        {c.sku && <>{c.sku} · </>}{c.flawCount} flaw{c.flawCount === 1 ? '' : 's'}
                                        {c.updatedAt && <> · updated {new Date(c.updatedAt).toLocaleString()}</>}
                                    </div>
                                </div>
                                <div className="flex items-center gap-2">
                                    {c.gradeMostLikely !== null && (
                                        <span className={`px-2 py-0.5 rounded text-[11px] font-mono font-bold text-white ${gradeBg(c.gradeMostLikely)}`}>
                                            PSA {c.gradeMostLikely <= 5 ? '≤5' : c.gradeMostLikely}{c.gradeCeiling !== null ? ` · cap ${capLabel(c.gradeCeiling)}` : ''}
                                        </span>
                                    )}
                                    <button type="button" onClick={() => onOpen(c.id)} className="px-2.5 py-1 rounded-lg text-xs bg-green-600 hover:bg-green-500 text-white">Open / edit</button>
                                    <button
                                        type="button"
                                        disabled={busyId === c.id}
                                        onClick={() => void remove(c.id)}
                                        className={`px-2.5 py-1 rounded-lg text-xs border ${confirmId === c.id ? 'bg-red-600 border-red-500 text-white' : 'bg-gray-800 border-gray-700 text-gray-400 hover:text-red-300'}`}
                                    >
                                        {confirmId === c.id ? 'Tap again to delete' : 'Delete'}
                                    </button>
                                </div>
                            </li>
                        ))}
                    </ul>
                )}
            </div>
        </section>
    );
}
