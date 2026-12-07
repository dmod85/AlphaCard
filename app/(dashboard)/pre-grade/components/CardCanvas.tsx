'use client';

import type { MouseEvent } from 'react';
import type { EvaluatedFlaw, Side } from '../../../lib/pre-grade';
import { FLAW_TYPE_LABELS } from '../../../lib/pre-grade';
import { gradeBg } from './shared';
import { imagePlacementStyle } from '../../../lib/mapper-photo';
import { AI_FLAW_LABELS, type AiFlaw, type Rect4 } from '../../../lib/pre-grade-ai';

/** A centering photo to draw behind the mapper, cropped to the card's outer guides. */
export interface MapperPhoto {
    url: string;
    W: number;
    H: number;
    outer: Rect4;
}

const AI_BORDER = { minor: '#facc15', moderate: '#fb923c', major: '#ef4444' } as const;

const tag = 'absolute w-7 h-7 flex items-center justify-center text-[8px] font-bold text-gray-300 border-dashed border-gray-500/50 bg-gray-700/40';

export default function CardCanvas({
    side,
    pins,
    pending,
    highlightedId,
    onPlace,
    onSelectPin,
    photo = null,
    photoOpacity = 0.7,
    aiBoxes = [],
}: {
    side: Side;
    pins: EvaluatedFlaw[];
    pending: { x: number; y: number } | null;
    highlightedId: number | null;
    onPlace: (x: number, y: number) => void;
    onSelectPin: (id: number) => void;
    /** Photo background for this side, or null for the plain diagram. */
    photo?: MapperPhoto | null;
    /** 0..1 */
    photoOpacity?: number;
    /** AI findings for this side (card-relative boxes, 0..1). */
    aiBoxes?: AiFlaw[];
}) {
    const placement = photo ? imagePlacementStyle(photo.outer, photo.W, photo.H) : null;
    function handleClick(e: MouseEvent<HTMLDivElement>) {
        const rect = e.currentTarget.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return;
        const x = Math.max(2, Math.min(98, ((e.clientX - rect.left) / rect.width) * 100));
        const y = Math.max(2, Math.min(98, ((e.clientY - rect.top) / rect.height) * 100));
        onPlace(Math.round(x), Math.round(y));
    }

    return (
        <div
            onClick={handleClick}
            className="relative mx-auto w-full max-w-[300px] cursor-crosshair select-none rounded-lg border border-gray-700 bg-gray-950 overflow-hidden"
            style={{ aspectRatio: '2.5 / 3.5', touchAction: 'manipulation' }}
            role="img"
            aria-label={`${side === 'front' ? 'Front' : 'Back'} of the card. Click to drop a flaw pin.`}
        >
            <div className={`absolute inset-0 border-[12px] ${side === 'front' ? 'border-green-400/10' : 'border-gray-500/15'}`} />
            <div className={`${tag} top-0 left-0 border-r border-b`}>TL</div>
            <div className={`${tag} top-0 right-0 border-l border-b`}>TR</div>
            <div className={`${tag} bottom-0 left-0 border-r border-t`}>BL</div>
            <div className={`${tag} bottom-0 right-0 border-l border-t`}>BR</div>

            {photo && placement && (
                <img
                    src={photo.url}
                    alt=""
                    aria-hidden
                    draggable={false}
                    data-testid="mapper-photo"
                    className="absolute max-w-none pointer-events-none select-none"
                    style={{
                        width: `${placement.width}%`,
                        height: `${placement.height}%`,
                        left: `${placement.left}%`,
                        top: `${placement.top}%`,
                        opacity: photoOpacity,
                    }}
                />
            )}

            {side === 'front' && !photo ? (
                <>
                    <div className="absolute inset-[14%] rounded-lg bg-sky-400/5 border border-dashed border-sky-500/40 flex items-start justify-center pt-1.5">
                        <span className="text-[9px] font-bold uppercase tracking-wider text-sky-300/70">Busy Background</span>
                    </div>
                    <div className="absolute top-[22%] left-[26%] right-[26%] h-[28%] rounded-full bg-amber-400/10 border border-dashed border-amber-500/60 flex items-center justify-center text-center px-1">
                        <span className="text-[9px] font-bold text-amber-200 leading-tight">Focal Area<br />(Face)</span>
                    </div>
                    <div className="absolute top-[52%] left-[22%] right-[22%] bottom-[16%] rounded-t-2xl bg-gray-600/20 border border-dashed border-gray-500/60 flex items-center justify-center text-center px-1">
                        <span className="text-[9px] font-bold text-gray-300 leading-tight">Solid Color /<br />Jersey</span>
                    </div>
                </>
            ) : side === 'back' && !photo ? (
                <>
                    <div className="absolute top-[13%] left-[13%] right-[13%] h-[22%] rounded bg-gray-600/20 border border-dashed border-gray-500/60 flex items-center justify-center">
                        <span className="text-[9px] font-bold text-gray-300">Solid Color Block</span>
                    </div>
                    <div className="absolute top-[38%] left-[13%] right-[13%] h-[36%] rounded bg-gray-800/80 border border-dashed border-gray-600 flex items-center justify-center">
                        <span className="text-[9px] font-bold text-gray-300">Main Stat Box / Bio</span>
                    </div>
                    <div className="absolute bottom-[11%] left-[13%] right-[13%] h-[12%] rounded bg-emerald-400/10 border border-dashed border-emerald-500/50 flex items-center justify-center">
                        <span className="text-[8px] font-bold text-emerald-300">Fine Print / Logo / Margins</span>
                    </div>
                </>
            ) : null}

            {aiBoxes.filter(f => f.side === side).map(f => {
                const w = Math.max(f.box.w * 100, 3), h = Math.max(f.box.h * 100, 3);
                return (
                    <div
                        key={f.id}
                        data-testid="mapper-ai-box"
                        className="absolute z-[5] pointer-events-none rounded-sm"
                        style={{
                            left: `${(f.box.x + f.box.w / 2) * 100 - w / 2}%`,
                            top: `${(f.box.y + f.box.h / 2) * 100 - h / 2}%`,
                            width: `${w}%`,
                            height: `${h}%`,
                            border: `2px solid ${AI_BORDER[f.severity]}`,
                            borderStyle: f.confidence < 0.4 ? 'dashed' : 'solid',
                        }}
                        title={`AI: ${AI_FLAW_LABELS[f.type]} · ${f.severity} · ${Math.round(f.confidence * 100)}%`}
                    />
                );
            })}

            {pending && (
                <div
                    className="absolute z-20 w-5 h-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-dashed border-green-400 bg-green-400/20 text-green-300 text-xs flex items-center justify-center pointer-events-none"
                    style={{ left: `${pending.x}%`, top: `${pending.y}%` }}
                >
                    +
                </div>
            )}

            {pins.map((ef, idx) => {
                if (ef.flaw.side !== side) return null;
                const hi = highlightedId === ef.flaw.id;
                return (
                    <button
                        key={ef.flaw.id}
                        type="button"
                        onClick={e => { e.stopPropagation(); onSelectPin(ef.flaw.id); }}
                        title={`Pin #${idx + 1}: ${FLAW_TYPE_LABELS[ef.flaw.type]}`}
                        className={`absolute z-10 w-6 h-6 -translate-x-1/2 -translate-y-1/2 rounded-full ${gradeBg(ef.ceiling)} text-white text-[11px] font-bold flex items-center justify-center border-2 border-white shadow-md transition-transform ${hi ? 'scale-125 z-30 ring-4 ring-yellow-300/70' : 'hover:scale-125'}`}
                        style={{ left: `${ef.flaw.x}%`, top: `${ef.flaw.y}%` }}
                    >
                        {idx + 1}
                    </button>
                );
            })}
        </div>
    );
}
