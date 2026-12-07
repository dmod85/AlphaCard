/**
 * View math for the centering photo tool: fit, zoom about a point, pan, pinch, and mapping guides
 * between image and screen coordinates. A view is { s, tx, ty }: image point (x, y) is drawn at
 * screen point (x*s + tx, y*s + ty) in CSS pixels. Adapted from pre-grade-cards.web.app's
 * zoomview.js / centerview.js. Pure, no DOM.
 */
import { getGuide, guideSide, GUIDE_KEYS, type GuideKey, type Guides } from './centering-detect';

export interface View { s: number; tx: number; ty: number }
export interface Limits { min: number; max: number; fit: number }

const MAX_FIT = 12;     // deepest zoom: 12x fit-to-screen...
const MAX_PIXEL = 8;    // ...or 8 screen px per image pixel, whichever is larger
const PAD = 0.1;        // zoomed-in image may be dragged this share of the viewport past its edge

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function fitScale(W: number, H: number, vw: number, vh: number): number {
    if (!(W > 0 && H > 0 && vw > 0 && vh > 0)) return 1;
    return Math.min(vw / W, vh / H);
}

export function viewLimits(W: number, H: number, vw: number, vh: number): Limits {
    const fit = fitScale(W, H, vw, vh);
    return { fit, min: fit, max: Math.max(fit * MAX_FIT, MAX_PIXEL) };
}

export function clampView(v: View, W: number, H: number, vw: number, vh: number): View {
    const w = W * v.s, h = H * v.s;
    const tx = w <= vw + 1e-6 ? (vw - w) / 2 : clamp(v.tx, vw - w - vw * PAD, vw * PAD);
    const ty = h <= vh + 1e-6 ? (vh - h) / 2 : clamp(v.ty, vh - h - vh * PAD, vh * PAD);
    return { s: v.s, tx, ty };
}

export function fitView(W: number, H: number, vw: number, vh: number): View {
    return clampView({ s: fitScale(W, H, vw, vh), tx: 0, ty: 0 }, W, H, vw, vh);
}

export function zoomAt(v: View, newS: number, sx: number, sy: number, lim: Limits, W: number, H: number, vw: number, vh: number): View {
    const s = clamp(newS, lim.min, lim.max), k = s / v.s;
    return clampView({ s, tx: sx - (sx - v.tx) * k, ty: sy - (sy - v.ty) * k }, W, H, vw, vh);
}

export function panBy(v: View, dx: number, dy: number, W: number, H: number, vw: number, vh: number): View {
    return clampView({ s: v.s, tx: v.tx + dx, ty: v.ty + dy }, W, H, vw, vh);
}

type Pt = readonly [number, number];
export function pinchView(v0: View, start: readonly [Pt, Pt], cur: readonly [Pt, Pt], lim: Limits, W: number, H: number, vw: number, vh: number): View {
    const d0 = Math.hypot(start[0][0] - start[1][0], start[0][1] - start[1][1]);
    const d1 = Math.hypot(cur[0][0] - cur[1][0], cur[0][1] - cur[1][1]);
    const m0 = [(start[0][0] + start[1][0]) / 2, (start[0][1] + start[1][1]) / 2];
    const m1 = [(cur[0][0] + cur[1][0]) / 2, (cur[0][1] + cur[1][1]) / 2];
    const s = clamp(d0 > 1 ? v0.s * (d1 / d0) : v0.s, lim.min, lim.max);
    const px = (m0[0] - v0.tx) / v0.s, py = (m0[1] - v0.ty) / v0.s;
    return clampView({ s, tx: m1[0] - px * s, ty: m1[1] - py * s }, W, H, vw, vh);
}

export function screenToImage(sx: number, sy: number, v: View): { x: number; y: number } {
    return { x: (sx - v.tx) / v.s, y: (sy - v.ty) / v.s };
}

const vertical = (key: GuideKey) => guideSide(key) === 'l' || guideSide(key) === 'r';

/** Screen coordinate of a guide along its own axis (x for left/right guides, y for top/bottom). */
export function guideToScreen(key: GuideKey, g: Guides, v: View): number {
    const p = getGuide(g, key);
    return vertical(key) ? p * v.s + v.tx : p * v.s + v.ty;
}

export function screenToGuide(key: GuideKey, sc: number, v: View): number {
    return vertical(key) ? (sc - v.tx) / v.s : (sc - v.ty) / v.s;
}

/** The guide under a pointer, within `radius` screen px. Inner guides win ties (they are the ones usually adjusted). */
export function hitGuide(sx: number, sy: number, g: Guides, v: View, radius: number): GuideKey | null {
    let best: GuideKey | null = null, bd = Infinity;
    for (const key of GUIDE_KEYS) {
        const d = Math.abs((vertical(key) ? sx : sy) - guideToScreen(key, g, v));
        if (d > radius) continue;
        const inner = key.startsWith('inner');
        if (d < bd - 1e-9 || (Math.abs(d - bd) <= 1e-9 && inner)) { bd = d; best = key; }
    }
    return best;
}
