'use client';

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import {
    cardLayerTransform,
    TAP_SLOP_PX,
    cardPctToScreen,
    isTap,
    mapperFitView,
    mapperPanBy,
    mapperPinch,
    mapperResizeView,
    mapperZoomAt,
    screenToCardPct,
    CARD_W,
    CARD_H,
    zoomMultiple,
} from '../../../lib/mapper-zoom';
import type { View } from '../../../lib/centering-view';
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

    // ---- zoom / pan (same view math as the centering tool) -----------------------------------
    const viewportRef = useRef<HTMLDivElement>(null);
    const [vp, setVp] = useState({ w: 0, h: 0 });
    const [view, setView] = useState<View>({ s: 0, tx: 0, ty: 0 });
    const vpRef = useRef(vp);
    const viewRef = useRef(view);
    viewRef.current = view;

    useEffect(() => {
        const el = viewportRef.current;
        if (!el) return;
        const measure = () => {
            const w = el.clientWidth, h = el.clientHeight;
            const old = vpRef.current;
            if (w === old.w && h === old.h) return;
            setView(v => (old.w > 0 && v.s > 0 ? mapperResizeView(v, old.w, old.h, w, h) : mapperFitView(w, h)));
            vpRef.current = { w, h };
            setVp({ w, h });
        };
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    // Switching front/back keeps the zoom but re-fits if the viewport changed size.
    useEffect(() => {
        const { w, h } = vpRef.current;
        if (w > 0) setView(v => (v.s > 0 ? v : mapperFitView(w, h)));
    }, [side]);

    const zoomBy = useCallback((factor: number, sx?: number, sy?: number) => {
        const { w, h } = vpRef.current;
        if (!(w > 0)) return;
        setView(v => mapperZoomAt(v, factor, sx ?? w / 2, sy ?? h / 2, w, h));
    }, []);
    const fit = useCallback(() => {
        const { w, h } = vpRef.current;
        if (w > 0) setView(mapperFitView(w, h));
    }, []);

    // Wheel zoom needs a non-passive listener to stop the page from scrolling.
    useEffect(() => {
        const el = viewportRef.current;
        if (!el) return;
        const onWheel = (e: WheelEvent) => {
            e.preventDefault();
            const r = el.getBoundingClientRect();
            const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
            zoomBy(Math.exp(-dy * 0.0015), e.clientX - r.left, e.clientY - r.top);
        };
        el.addEventListener('wheel', onWheel, { passive: false });
        return () => el.removeEventListener('wheel', onWheel);
    }, [zoomBy]);

    const pointers = useRef(new Map<number, [number, number]>());
    const gesture = useRef<{ start: [number, number]; dist: number; maxPointers: number; pinching: boolean; pinchV0: View | null; pinchStart: [[number, number], [number, number]] | null; panLast: [number, number] | null; onPin: boolean; pinId: number | null } | null>(null);

    const localPt = (e: { clientX: number; clientY: number }): [number, number] => {
        const r = viewportRef.current!.getBoundingClientRect();
        return [e.clientX - r.left, e.clientY - r.top];
    };

    const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        const onControl = !!(e.target as HTMLElement).closest('[data-mapper-controls]');
        if (onControl) return;
        viewportRef.current?.focus({ preventScroll: true });
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
        const pt = localPt(e);
        pointers.current.set(e.pointerId, pt);
        const pinEl = (e.target as HTMLElement).closest('button[data-pin]');
        const onPin = !!pinEl;
        const pinId = pinEl ? Number(pinEl.getAttribute('data-pin')) : null;
        if (!gesture.current || pointers.current.size === 1) {
            gesture.current = { start: pt, dist: 0, maxPointers: 1, pinching: false, pinchV0: null, pinchStart: null, panLast: pt, onPin, pinId };
        }
        if (pointers.current.size === 2) {
            const [a, b] = Array.from(pointers.current.values());
            gesture.current.maxPointers = Math.max(gesture.current.maxPointers, 2);
            gesture.current.pinching = true;
            gesture.current.pinchV0 = viewRef.current;
            gesture.current.pinchStart = [a, b];
        }
    };

    const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
        if (!pointers.current.has(e.pointerId)) return;
        const pt = localPt(e);
        pointers.current.set(e.pointerId, pt);
        const g = gesture.current;
        if (!g) return;
        const { w, h } = vpRef.current;
        if (g.pinching && pointers.current.size >= 2 && g.pinchV0 && g.pinchStart) {
            const [a, b] = Array.from(pointers.current.values());
            setView(mapperPinch(g.pinchV0, g.pinchStart, [a, b], w, h));
            return;
        }
        g.dist = Math.max(g.dist, Math.hypot(pt[0] - g.start[0], pt[1] - g.start[1]));
        if (g.panLast) {
            const dx = pt[0] - g.panLast[0], dy = pt[1] - g.panLast[1];
            g.panLast = pt;
            // Only pan once the drag is past the tap slop, so a small wobble on a click still drops a pin.
            if (g.dist > TAP_SLOP_PX) setView(v => mapperPanBy(v, dx, dy, w, h));
        }
    };

    const endPointer = (e: PointerEvent<HTMLDivElement>, cancelled: boolean) => {
        const g = gesture.current;
        const wasTracked = pointers.current.delete(e.pointerId);
        if (!g || !wasTracked) return;
        if (pointers.current.size > 0) {
            // One finger of a pinch lifted: continue as a pan with the remaining finger, never as a tap.
            const [last] = Array.from(pointers.current.values());
            g.pinchV0 = null;
            g.pinchStart = null;
            g.pinching = false;
            g.panLast = last;
            return;
        }
        gesture.current = null;
        if (cancelled) return;
        if (g.onPin) {
            if (isTap(g.dist, g.maxPointers) && g.pinId !== null && e.detail !== 0) onSelectPin(g.pinId);
            return;
        }
        if (!isTap(g.dist, g.maxPointers)) return;
        const pt = localPt(e);
        const card = screenToCardPct(pt[0], pt[1], viewRef.current);
        if (card) onPlace(card.x, card.y);
    };

    const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
        if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomBy(1.6); }
        else if (e.key === '-' || e.key === '_') { e.preventDefault(); zoomBy(1 / 1.6); }
        else if (e.key === '0') { e.preventDefault(); fit(); }
    };

    const zoomPct = vp.w > 0 && view.s > 0 ? Math.round(zoomMultiple(view, vp.w, vp.h) * 100) : 100;
    // The layer is laid out at the fit size (so labels keep their normal size at 100 %) and scaled by the
    // zoom multiple. Same mapping as cardLayerTransform(view) applied to a CARD_W x CARD_H layer.
    const fitS = vp.w > 0 ? mapperFitView(vp.w, vp.h).s : 0;
    const layerStyle = view.s > 0 && fitS > 0
        ? {
            width: `${CARD_W * fitS}px`,
            height: `${CARD_H * fitS}px`,
            transform: cardLayerTransform({ s: view.s / fitS, tx: view.tx, ty: view.ty }),
            transformOrigin: '0 0',
        }
        : { width: '100%', height: '100%' };

    const pinStyle = (x: number, y: number) => {
        if (!(view.s > 0)) return { left: `${x}%`, top: `${y}%` };
        const p = cardPctToScreen(x, y, view);
        return { left: `${p.x}px`, top: `${p.y}px` };
    };

    const ctl = 'h-8 min-w-8 rounded-md bg-gray-800/90 px-1.5 text-gray-200 hover:bg-gray-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-green-500';

    return (
        <div className="relative mx-auto w-full max-w-[300px]">
        <div
            ref={viewportRef}
            tabIndex={0}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={e => endPointer(e, false)}
            onPointerCancel={e => endPointer(e, true)}
            onKeyDown={onKeyDown}
            className="relative w-full cursor-crosshair select-none rounded-lg border border-gray-700 bg-gray-950 overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-green-500"
            style={{ aspectRatio: '2.5 / 3.5', touchAction: 'none' }}
            role="img"
            aria-label={`${side === 'front' ? 'Front' : 'Back'} of the card. Click or tap to drop a flaw pin. Scroll or pinch to zoom, drag to pan. Keys + and - zoom, 0 fits.`}
            data-testid="mapper-viewport"
            data-zoom={zoomPct}
        >
          <div className="absolute left-0 top-0" style={layerStyle} data-testid="mapper-layer">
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

          </div>

            {pending && (
                <div
                    className="absolute z-20 w-5 h-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-dashed border-green-400 bg-green-400/20 text-green-300 text-xs flex items-center justify-center pointer-events-none"
                    style={pinStyle(pending.x, pending.y)}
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
                        data-pin={ef.flaw.id}
                        onClick={e => { e.stopPropagation(); if (e.detail === 0) onSelectPin(ef.flaw.id); }}
                        title={`Pin #${idx + 1}: ${FLAW_TYPE_LABELS[ef.flaw.type]}`}
                        className={`absolute z-10 w-6 h-6 -translate-x-1/2 -translate-y-1/2 rounded-full ${gradeBg(ef.ceiling)} text-white text-[11px] font-bold flex items-center justify-center border-2 border-white shadow-md transition-transform ${hi ? 'scale-125 z-30 ring-4 ring-yellow-300/70' : 'hover:scale-125'}`}
                        style={pinStyle(ef.flaw.x, ef.flaw.y)}
                    >
                        {idx + 1}
                    </button>
                );
            })}
            <div data-mapper-controls className="absolute bottom-2 left-2 z-40 flex items-center gap-1" onPointerDown={e => e.stopPropagation()}>
                <button type="button" onClick={() => zoomBy(1.6)} className={`${ctl} text-sm`} aria-label="Zoom in on the flaw mapper" title="Zoom in (+)">+</button>
                <button type="button" onClick={() => zoomBy(1 / 1.6)} className={`${ctl} text-sm`} aria-label="Zoom out on the flaw mapper" title="Zoom out (−)">−</button>
                <button type="button" onClick={fit} className={`${ctl} text-xs`} aria-label="Fit the card in the flaw mapper" title="Fit (0)">Fit</button>
                <span className="rounded-md bg-gray-900/85 px-1.5 py-1 font-mono text-[10px] text-gray-300" data-testid="mapper-zoom-readout" aria-live="off">{zoomPct}%</span>
            </div>
        </div>
        </div>
    );
}