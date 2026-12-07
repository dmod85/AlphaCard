'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { EXAMPLE_TOPICS, examplesFor, type Example, type ExampleTopic } from '../../../lib/pre-grade-examples';
import { EXAMPLE_ZONES, zoneAspect, zoneCropStyle } from '../../../lib/mapper-photo';
import { capLabel, gradeBg } from './shared';
import ExampleArt from './ExampleArt';
import type { MapperPhotoSource } from './CenteringTool';

export interface YourCardPhotos {
    front: MapperPhotoSource | null;
    back: MapperPhotoSource | null;
}

/** Small round (i) button placed next to a grading section. */
export function InfoButton({ topic, onOpen }: { topic: ExampleTopic; onOpen: (topic: ExampleTopic, trigger: HTMLElement) => void }) {
    const title = EXAMPLE_TOPICS.find(t => t.id === topic)?.title ?? topic;
    return (
        <button
            type="button"
            data-testid={`info-${topic}`}
            aria-haspopup="dialog"
            aria-label={`${title}: see PSA 10 vs not a 10 examples`}
            title={`${title}: PSA 10 vs not a 10 examples`}
            onClick={e => onOpen(topic, e.currentTarget)}
            className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-gray-600 text-[11px] font-bold italic text-gray-300 hover:border-green-500 hover:text-green-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-green-500"
        >
            i
        </button>
    );
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';

function YourCardCrop({ photo, side, zone }: { photo: MapperPhotoSource; side: 'front' | 'back'; zone: NonNullable<Example['zone']> }) {
    const outer = photo.guides?.outer;
    if (!outer || outer.r - outer.l <= 1 || outer.b - outer.t <= 1) return null;
    const win = EXAMPLE_ZONES[zone];
    const s = zoneCropStyle(outer, photo.W, photo.H, win);
    return (
        <div className="w-full">
            <div className="relative w-full overflow-hidden rounded-md border border-violet-500/60 bg-gray-950" style={{ aspectRatio: String(zoneAspect(outer, win)) }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                    src={photo.url}
                    alt={`Your card (${side}): ${zone} zone`}
                    data-testid="your-card-crop"
                    className="absolute max-w-none"
                    style={{ width: `${s.width}%`, height: `${s.height}%`, left: `${s.left}%`, top: `${s.top}%` }}
                />
            </div>
            <p className="mt-1 text-center text-[10px] text-violet-300">Your card ({side})</p>
        </div>
    );
}

export default function ExamplesModal({
    topic,
    onClose,
    onTopicChange,
    yourPhotos,
}: {
    topic: ExampleTopic;
    onClose: () => void;
    onTopicChange?: (t: ExampleTopic) => void;
    yourPhotos?: YourCardPhotos;
}) {
    const panelRef = useRef<HTMLDivElement>(null);
    const closeRef = useRef<HTMLButtonElement>(null);
    const titleId = useId();
    const [yourSide, setYourSide] = useState<'front' | 'back'>('front');
    const title = EXAMPLE_TOPICS.find(t => t.id === topic)?.title ?? topic;
    const examples = examplesFor(topic);
    const photo = yourPhotos ? (yourPhotos[yourSide] ?? yourPhotos[yourSide === 'front' ? 'back' : 'front']) : null;
    const photoSide: 'front' | 'back' = yourPhotos && yourPhotos[yourSide] ? yourSide : yourSide === 'front' ? 'back' : 'front';
    const bothPhotos = !!(yourPhotos?.front && yourPhotos?.back);

    useEffect(() => {
        closeRef.current?.focus();
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.stopPropagation();
                onClose();
                return;
            }
            if (e.key !== 'Tab' || !panelRef.current) return;
            const nodes = Array.from(panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(n => n.offsetParent !== null);
            if (nodes.length === 0) return;
            const first = nodes[0];
            const last = nodes[nodes.length - 1];
            if (e.shiftKey && document.activeElement === first) {
                e.preventDefault();
                last.focus();
            } else if (!e.shiftKey && document.activeElement === last) {
                e.preventDefault();
                first.focus();
            }
        };
        document.addEventListener('keydown', onKey);
        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => {
            document.removeEventListener('keydown', onKey);
            document.body.style.overflow = prevOverflow;
        };
    }, [onClose]);

    return (
        <div
            className="fixed inset-0 z-[70] flex items-end justify-center bg-black/75 sm:items-center sm:p-4"
            onClick={e => { if (e.target === e.currentTarget) onClose(); }}
        >
            <div
                ref={panelRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                data-testid={`examples-modal-${topic}`}
                className="flex max-h-[92vh] w-full flex-col rounded-t-2xl border border-gray-800 bg-gray-900 sm:max-w-4xl sm:rounded-xl"
            >
                <div className="sticky top-0 flex items-center justify-between gap-3 border-b border-gray-800 bg-gray-900 px-4 py-3">
                    <h3 id={titleId} className="text-sm font-semibold text-white">{title}: PSA 10 vs not a 10</h3>
                    <button
                        ref={closeRef}
                        type="button"
                        onClick={onClose}
                        aria-label="Close examples"
                        className="min-h-9 rounded-md px-2 text-sm text-gray-400 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-green-500"
                    >
                        Close ✕
                    </button>
                </div>
                {onTopicChange && (
                    <div className="flex gap-1 overflow-x-auto border-b border-gray-800 px-3 py-2" role="tablist" aria-label="Grading topics">
                        {EXAMPLE_TOPICS.map(t => (
                            <button
                                key={t.id}
                                type="button"
                                role="tab"
                                aria-selected={t.id === topic}
                                onClick={() => onTopicChange(t.id)}
                                className={`min-h-9 shrink-0 rounded-md px-3 text-xs font-medium ${t.id === topic ? 'bg-green-500 text-black' : 'text-gray-400 hover:text-white'}`}
                            >
                                {t.title}
                            </button>
                        ))}
                    </div>
                )}
                <div className="overflow-y-auto p-4">
                    {photo && (
                        <div className="mb-3 flex items-center justify-between gap-2 text-xs text-gray-400">
                            <span>Each example also shows your loaded {photoSide} photo in the matching zone (browser-only).</span>
                            {bothPhotos && (
                                <div className="flex rounded-md bg-gray-800 p-0.5">
                                    {(['front', 'back'] as const).map(s => (
                                        <button
                                            key={s}
                                            type="button"
                                            aria-pressed={yourSide === s}
                                            onClick={() => setYourSide(s)}
                                            className={`rounded px-2 py-1 text-[11px] capitalize ${yourSide === s ? 'bg-violet-500 text-white' : 'text-gray-400'}`}
                                        >
                                            {s}
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}
                    <ul className={`grid gap-3 ${photo ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3' : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-5'}`}>
                        {examples.map(ex => {
                            const good = ex.cap === 10 && !ex.grace;
                            return (
                                <li key={ex.id} data-testid={`example-${ex.id}`} className="rounded-lg border border-gray-800 bg-gray-950/60 p-2.5">
                                    <div className="mb-2 flex items-center justify-between gap-2">
                                        <span className="text-xs font-semibold text-white">{ex.label}</span>
                                        <span className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold text-white ${gradeBg(ex.cap)}`}>
                                            {good ? 'PSA 10' : ex.cap === 10 ? 'PSA 10 · grace' : `Cap PSA ${capLabel(ex.cap)}`}
                                        </span>
                                    </div>
                                    <div className={`grid gap-2 ${photo ? 'grid-cols-2' : 'grid-cols-1'}`}>
                                        <div className="mx-auto w-full max-w-[180px]">
                                            <ExampleArt art={ex.art} />
                                            {photo && <p className="mt-1 text-center text-[10px] text-gray-500">Example drawing</p>}
                                        </div>
                                        {photo && <div className="mx-auto w-full max-w-[180px]"><YourCardCrop photo={photo} side={photoSide} zone={ex.zone ?? 'card'} /></div>}
                                    </div>
                                    <p className="mt-2 text-[11px] leading-snug text-gray-300">{ex.caption}</p>
                                </li>
                            );
                        })}
                    </ul>
                    <p className="mt-3 text-[10px] text-gray-500">
                        Illustrations are simplified drawings, not photos. Caps come from this page&apos;s grading engine.
                    </p>
                </div>
            </div>
        </div>
    );
}
