/**
 * Zoom / pan math for the flaw mapper. Reuses the centering tool's view math (app/lib/centering-view.ts).
 *
 * The mapper's "image" is the card itself, in card units: 100 wide x 140 tall (the 2.5:3.5 card ratio).
 * A card point in percent (the normalized coordinates pins and AI boxes are stored in) is
 * (u, v) = (x, y / 1.4) in card units. The viewport is a fixed 2.5/3.5 box, so at fit the card fills it.
 * Pure, no DOM.
 */
import {
    clampView,
    fitView,
    panBy,
    pinchView,
    screenToImage,
    viewLimits,
    zoomAt,
    type Limits,
    type View,
} from './centering-view';

export const CARD_W = 100;
export const CARD_H = 140;

/** Pointer travel (screen px) above which a press+release counts as a pan/drag, not a tap that drops a pin. */
export const TAP_SLOP_PX = 6;

export function mapperFitView(vw: number, vh: number): View {
    return fitView(CARD_W, CARD_H, vw, vh);
}

export function mapperLimits(vw: number, vh: number): Limits {
    return viewLimits(CARD_W, CARD_H, vw, vh);
}

export function mapperZoomAt(v: View, factor: number, sx: number, sy: number, vw: number, vh: number): View {
    return zoomAt(v, v.s * factor, sx, sy, mapperLimits(vw, vh), CARD_W, CARD_H, vw, vh);
}

export function mapperPanBy(v: View, dx: number, dy: number, vw: number, vh: number): View {
    return panBy(v, dx, dy, CARD_W, CARD_H, vw, vh);
}

export function mapperPinch(v0: View, start: readonly [readonly [number, number], readonly [number, number]], cur: readonly [readonly [number, number], readonly [number, number]], vw: number, vh: number): View {
    return pinchView(v0, start, cur, mapperLimits(vw, vh), CARD_W, CARD_H, vw, vh);
}

/** Keep the view valid when the viewport is resized (e.g. phone rotation): keep the zoom multiple and re-clamp. */
export function mapperResizeView(v: View, oldVw: number, oldVh: number, vw: number, vh: number): View {
    if (!(oldVw > 0 && oldVh > 0 && vw > 0 && vh > 0)) return mapperFitView(vw, vh);
    const oldFit = mapperFitView(oldVw, oldVh);
    const mult = v.s / oldFit.s;
    const fit = mapperFitView(vw, vh);
    // Card-unit point that was at the viewport centre stays at the centre.
    const cx = (oldVw / 2 - v.tx) / v.s, cy = (oldVh / 2 - v.ty) / v.s;
    const s = fit.s * mult;
    return clampView({ s, tx: vw / 2 - cx * s, ty: vh / 2 - cy * s }, CARD_W, CARD_H, vw, vh);
}

export function zoomMultiple(v: View, vw: number, vh: number): number {
    const fit = mapperFitView(vw, vh).s;
    return fit > 0 ? v.s / fit : 1;
}

/** CSS transform for the card layer (transform-origin 0 0): card units -> viewport px. */
export function cardLayerTransform(v: View): string {
    return `translate(${v.tx}px, ${v.ty}px) scale(${v.s})`;
}

const clampPct = (p: number) => Math.max(2, Math.min(98, p));

/**
 * Viewport-local screen point -> card point in percent (rounded, clamped 2..98 like the old click handler).
 * Returns null if the point is outside the card.
 */
export function screenToCardPct(sx: number, sy: number, v: View): { x: number; y: number } | null {
    if (!(v.s > 0)) return null;
    const p = screenToImage(sx, sy, v);
    const x = (p.x / CARD_W) * 100;
    const y = (p.y / CARD_H) * 100;
    if (x < 0 || x > 100 || y < 0 || y > 100) return null;
    return { x: Math.round(clampPct(x)), y: Math.round(clampPct(y)) };
}

/** Card point in percent -> viewport-local screen px (inverse of screenToCardPct, before rounding). */
export function cardPctToScreen(xPct: number, yPct: number, v: View): { x: number; y: number } {
    return { x: (xPct / 100) * CARD_W * v.s + v.tx, y: (yPct / 100) * CARD_H * v.s + v.ty };
}

/** True when a press that moved `dist` px and involved `maxPointers` pointers is a tap (may drop a pin). */
export function isTap(dist: number, maxPointers: number): boolean {
    return maxPointers <= 1 && dist <= TAP_SLOP_PX;
}
