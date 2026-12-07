/**
 * Photo background for the /pre-grade flaw mapper: place a centering photo so that the area inside its
 * outer guides (the card edge) exactly fills the mapper's card outline. The mapper's pins and boxes use
 * percentages of that outline, so they line up with the card. Pure math, no DOM.
 *
 * If the photo's card ratio differs from the mapper's 2.5/3.5 outline, the photo is stretched slightly
 * so the card edges still meet the outline on all four sides (alignment wins over aspect).
 */
import type { Guides } from './centering-detect';
import type { Rect4 } from './pre-grade-ai';

/** CSS values in percent of the mapper's width (left, width) and height (top, height). */
export interface PhotoPlacement { width: number; height: number; left: number; top: number }

export const DEFAULT_PHOTO_OPACITY = 0.7;

export function outerRectOf(g: Guides | null | undefined): Rect4 | null {
    if (!g || !g.outer) return null;
    const { l, r, t, b } = g.outer;
    if (![l, r, t, b].every(v => typeof v === 'number' && Number.isFinite(v))) return null;
    if (r - l <= 1 || b - t <= 1) return null;
    return { l, r, t, b };
}

export function imagePlacementStyle(outer: Rect4, W: number, H: number): PhotoPlacement {
    const cw = outer.r - outer.l, ch = outer.b - outer.t;
    return {
        width: (W / cw) * 100,
        height: (H / ch) * 100,
        left: -(outer.l / cw) * 100,
        top: -(outer.t / ch) * 100,
    };
}

/** Card-relative point (percent, 0..100) -> image pixels. */
export function cardPointToImage(xPct: number, yPct: number, outer: Rect4): { x: number; y: number } {
    return {
        x: outer.l + (xPct / 100) * (outer.r - outer.l),
        y: outer.t + (yPct / 100) * (outer.b - outer.t),
    };
}

/** Image pixels -> card-relative point (percent, 0..100). */
export function imageToCardPoint(x: number, y: number, outer: Rect4): { x: number; y: number } {
    return {
        x: ((x - outer.l) / (outer.r - outer.l)) * 100,
        y: ((y - outer.t) / (outer.b - outer.t)) * 100,
    };
}

export function clampPhotoOpacity(v: number): number {
    if (!Number.isFinite(v)) return DEFAULT_PHOTO_OPACITY;
    return Math.max(0, Math.min(1, v));
}

/** A window on the card in card-normalized units (0..1 from the card's outer top-left). */
export interface CardWindow { u0: number; v0: number; u1: number; v1: number }

export type ExampleZone = 'corner' | 'edge' | 'surface' | 'card';

/** Zones the example modals can show from the user's own photo. */
export const EXAMPLE_ZONES: Record<ExampleZone, CardWindow> = {
    corner: { u0: 0.72, v0: 0, u1: 1, v1: 0.2 }, // top-right corner
    edge: { u0: 0.85, v0: 0.3, u1: 1, v1: 0.7 }, // right edge, middle
    surface: { u0: 0.25, v0: 0.25, u1: 0.75, v1: 0.75 }, // centre
    card: { u0: 0, v0: 0, u1: 1, v1: 1 }, // whole card (centering)
};

/**
 * Style for an absolutely positioned <img> inside an overflow-hidden preview so that the given card
 * window fills the preview. Same idea as imagePlacementStyle, scaled up by the window size.
 */
export function zoneCropStyle(outer: Rect4, W: number, H: number, win: CardWindow): PhotoPlacement {
    const cw = outer.r - outer.l;
    const ch = outer.b - outer.t;
    const zw = (win.u1 - win.u0) * cw;
    const zh = (win.v1 - win.v0) * ch;
    return {
        width: (W / zw) * 100,
        height: (H / zh) * 100,
        left: (-(outer.l + win.u0 * cw) / zw) * 100,
        top: (-(outer.t + win.v0 * ch) / zh) * 100,
    };
}

/** Preview aspect ratio (width / height) that keeps the zone's card-space shape. */
export function zoneAspect(outer: Rect4, win: CardWindow): number {
    const cw = outer.r - outer.l;
    const ch = outer.b - outer.t;
    return ((win.u1 - win.u0) * cw) / ((win.v1 - win.v0) * ch);
}
