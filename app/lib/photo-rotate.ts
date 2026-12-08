/**
 * Rotating a pre-grade photo by any angle, with every coordinate system that sits on top of it.
 * Pure math, no DOM, so it can be unit tested.
 *
 * Approach: the photo is always re-rendered from the ORIGINAL upload at the cumulative angle (never
 * rotated again from an already-rotated copy). The canvas is expanded to the rotated bounding box and
 * the blank corners are filled with the photo's own border colour, so there is no stretching and no
 * new edge for card detection to latch onto. The detection grayscale buffer is sampled from the
 * original buffer with the same transform. Guides, flaw pins, AI boxes and corner grades are then
 * re-mapped with that same transform, so everything downstream keeps using plain image pixels or
 * card-relative coordinates and nothing has to know about rotation.
 *
 * Coordinates: image pixels, origin top-left, x right, y down. A positive angle is clockwise on screen.
 */
import type { Guides, Side } from './centering-detect';
import type { CornerKey, CornerState, Flaw, Side as CardSide } from './pre-grade';
import type { AiBox, AiFlaw, Rect4 } from './pre-grade-ai';

/** Largest canvas we render (iOS Safari caps a canvas at about 16.7 million pixels). */
export const MAX_ROTATED_PIXELS = 16_000_000;
/** Detection runs on a copy with the long side at most this many pixels (matches the centering tool). */
export const DETECT_LONG_SIDE = 1000;

/** An angle change request: relative hundredths of a degree, or back to the uploaded orientation. */
export type RotateAction = { stepH: number } | 'reset';

// ---- angles as integer hundredths of a degree -----------------------------------------------------
// Every stored angle is an integer count of 0.01° (so 0.1° = 10, 0.25° = 25). Adding integers never drifts:
// 40 steps of 0.1° is exactly 400 hundredths = 4.00°. Degrees (h / 100) are only derived for trig and display.

/** Main Left / Right step: 0.25°. */
export const STEP_MAIN_H = 25;
/** Fine step: 0.1° (small fine buttons, or Shift-click on a main button). */
export const STEP_FINE_H = 10;
/** Quarter turn: 90°. */
export const STEP_QUARTER_H = 9000;

const TURN_H = 36000;

/** Wrap an integer count of hundredths into (-18000, 18000]. */
export function normalizeHundredths(h: number): number {
    if (!Number.isFinite(h)) return 0;
    h = Math.round(h);
    let a = h % TURN_H;
    if (a > TURN_H / 2) a -= TURN_H;
    if (a <= -TURN_H / 2) a += TURN_H;
    return a === 0 ? 0 : a;
}

/** Hundredths of a degree -> degrees. */
export const hundredthsToDegrees = (h: number): number => normalizeHundredths(h) / 100;

/** Degrees -> integer hundredths (rounded to the nearest 0.01°). */
export const degreesToHundredths = (deg: number): number => normalizeHundredths(Math.round(deg * 100));

/** Add a step (in hundredths) to an angle (in hundredths), wrapped. */
export const addHundredths = (angleH: number, stepH: number): number => normalizeHundredths(angleH + stepH);

/** Wrap any angle (degrees) into (-180, 180], snapped to hundredths of a degree. */
export function normalizeAngle(deg: number): number {
    return hundredthsToDegrees(degreesToHundredths(deg));
}

/** "+0.35°", "-1.25°", "0.00°" (always two decimals). Takes degrees. */
export function formatAngle(deg: number): string {
    const h = degreesToHundredths(deg);
    return `${h > 0 ? '+' : h < 0 ? '-' : ''}${(Math.abs(h) / 100).toFixed(2)}°`;
}

/** Same as formatAngle, but takes integer hundredths. */
export const formatHundredths = (h: number): string => formatAngle(h / 100);

/** Which quarter turn the card's corner labels follow: the nearest multiple of 90° (0..3). */
export function quarterIndex(deg: number): 0 | 1 | 2 | 3 {
    return ((((Math.round(normalizeAngle(deg) / 90) % 4) + 4) % 4) as 0 | 1 | 2 | 3);
}

/** Quarter turns the corner labels move when the angle goes from `from` to `to` (path independent). */
export function quarterDelta(from: number, to: number): 0 | 1 | 2 | 3 {
    return ((quarterIndex(to) - quarterIndex(from) + 4) % 4) as 0 | 1 | 2 | 3;
}

// ---- the transform ------------------------------------------------------------------------------

/** Original (W0 x H0) -> rotated canvas (W x H): p' = c' + scale * R(angle) * (p - c). */
export interface Xform {
    W0: number;
    H0: number;
    /** Normalized angle in degrees, positive clockwise. */
    angle: number;
    cos: number;
    sin: number;
    /** Uniform scale (1 unless the rotated canvas would exceed the pixel cap). */
    scale: number;
    W: number;
    H: number;
}

function exactTrig(angle: number): { cos: number; sin: number } {
    // Multiples of 90 must be exact, or ceil() on the bounding box drifts by a pixel.
    if (angle === 0) return { cos: 1, sin: 0 };
    if (angle === 90) return { cos: 0, sin: 1 };
    if (angle === 180) return { cos: -1, sin: 0 };
    if (angle === -90) return { cos: 0, sin: -1 };
    const r = (angle * Math.PI) / 180;
    return { cos: Math.cos(r), sin: Math.sin(r) };
}

export function makeXform(W0: number, H0: number, angleDeg: number, maxPixels = MAX_ROTATED_PIXELS): Xform {
    const angle = normalizeAngle(angleDeg);
    const { cos, sin } = exactTrig(angle);
    const bw = Math.abs(W0 * cos) + Math.abs(H0 * sin);
    const bh = Math.abs(W0 * sin) + Math.abs(H0 * cos);
    // The untouched original is never resampled; any other angle may be scaled down to fit the cap.
    const scale = angle === 0 ? 1 : Math.min(1, Math.sqrt(maxPixels / (bw * bh)));
    const W = Math.max(1, Math.ceil(bw * scale - 1e-6));
    const H = Math.max(1, Math.ceil(bh * scale - 1e-6));
    return { W0, H0, angle, cos, sin, scale, W, H };
}

/** Original image point -> rotated canvas point. */
export function xformPoint(t: Xform, x: number, y: number): { x: number; y: number } {
    const dx = x - t.W0 / 2, dy = y - t.H0 / 2;
    return {
        x: t.W / 2 + t.scale * (t.cos * dx - t.sin * dy),
        y: t.H / 2 + t.scale * (t.sin * dx + t.cos * dy),
    };
}

/** Rotated canvas point -> original image point. */
export function xformInverse(t: Xform, x: number, y: number): { x: number; y: number } {
    const ex = (x - t.W / 2) / t.scale, ey = (y - t.H / 2) / t.scale;
    return {
        x: t.W0 / 2 + (t.cos * ex + t.sin * ey),
        y: t.H0 / 2 + (-t.sin * ex + t.cos * ey),
    };
}

/** A point drawn with transform `from` -> the same physical spot under transform `to` (both from the same original). */
export function remapImagePoint(from: Xform, to: Xform, x: number, y: number): { x: number; y: number } {
    const o = xformInverse(from, x, y);
    return xformPoint(to, o.x, o.y);
}

// ---- guides -------------------------------------------------------------------------------------

const SIDES: readonly Side[] = ['l', 'r', 't', 'b'];
const isVert = (s: Side) => s === 'l' || s === 'r';
const CW_SIDE: Record<Side, Side> = { l: 't', t: 'r', r: 'b', b: 'l' };

/** Which side of the image an original side ends up on after `q` quarter turns. */
export function rotateSide(side: Side, q: number): Side {
    let s = side;
    for (let i = 0; i < ((q % 4) + 4) % 4; i++) s = CW_SIDE[s];
    return s;
}

/**
 * Guides after the transform changes from `from` to `to`.
 * A guide line is vertical or horizontal, but a tilted photo has no axis-aligned image of it, so each
 * guide is carried by the midpoint of its side of the card frame: the line stays through where that
 * midpoint lands. Exact at multiples of 90° (where sides also swap), and the border widths, and so the
 * centering ratios, are preserved at any angle because both layers use the same midpoint line.
 */
export function remapGuides(g: Guides, from: Xform, to: Xform): Guides {
    const q = quarterDelta(from.angle, to.angle);
    const cx = (g.outer.l + g.outer.r) / 2;
    const cy = (g.outer.t + g.outer.b) / 2;
    const out: Guides = { outer: { ...g.outer }, inner: { ...g.inner } };
    for (const layer of ['outer', 'inner'] as const) {
        const src = g[layer];
        const dst = {} as Record<Side, number>;
        for (const s of SIDES) {
            const p = remapImagePoint(from, to, isVert(s) ? src[s] : cx, isVert(s) ? cy : src[s]);
            const target = rotateSide(s, q);
            dst[target] = isVert(target) ? p.x : p.y;
        }
        out[layer] = dst;
    }
    return out;
}

/** The guides the user last set, and the photo angle they were set at. Rotation always re-derives from this. */
export interface GuideBase { angle: number; guides: Guides }

/**
 * Guides for `angle`, derived from the base in one step (never chained from the previous rotation).
 * Chaining would lose a little each step (a tilted line has no exact vertical twin), so going 0° -> 5° -> Reset
 * would not come back; deriving from the base makes Reset, and any return to the base angle, exact.
 */
export function guidesFromBase(base: GuideBase, W0: number, H0: number, angle: number): Guides {
    return remapGuides(base.guides, makeXform(W0, H0, base.angle), makeXform(W0, H0, angle));
}

export function sameGuides(a: Guides, b: Guides, eps = 1e-6): boolean {
    for (const layer of ['outer', 'inner'] as const) {
        for (const side of SIDES) if (Math.abs(a[layer][side] - b[layer][side]) > eps) return false;
    }
    return true;
}

// ---- card-relative things (pins in percent, AI boxes 0..1) -------------------------------------------

/** Pin (percent of the card frame, 0..100) -> the same physical spot in the new frame. null if a frame is unusable. */
export function remapPin(
    xPct: number, yPct: number, from: Xform, to: Xform, oldOuter: Rect4 | null, newOuter: Rect4 | null,
): { x: number; y: number } | null {
    if (!oldOuter || !newOuter) return null;
    const ow = oldOuter.r - oldOuter.l, oh = oldOuter.b - oldOuter.t;
    const nw = newOuter.r - newOuter.l, nh = newOuter.b - newOuter.t;
    if (!(ow > 0 && oh > 0 && nw > 0 && nh > 0)) return null;
    const p = remapImagePoint(from, to, oldOuter.l + (xPct / 100) * ow, oldOuter.t + (yPct / 100) * oh);
    return { x: ((p.x - newOuter.l) / nw) * 100, y: ((p.y - newOuter.t) / nh) * 100 };
}

/**
 * AI box (0..1 of the card frame): its centre follows the same physical spot, and it keeps its size in
 * pixels (width and height swap on an odd number of quarter turns). Keeping the size, instead of
 * enclosing the tilted box, means 1° steps never make a box grow, and it comes back exactly on Reset.
 */
export function remapBox(
    b: AiBox, from: Xform, to: Xform, oldOuter: Rect4 | null, newOuter: Rect4 | null,
): AiBox | null {
    if (!oldOuter || !newOuter) return null;
    const ow = oldOuter.r - oldOuter.l, oh = oldOuter.b - oldOuter.t;
    const nw = newOuter.r - newOuter.l, nh = newOuter.b - newOuter.t;
    const c = remapPin((b.x + b.w / 2) * 100, (b.y + b.h / 2) * 100, from, to, oldOuter, newOuter);
    if (!c || !(ow > 0 && oh > 0 && nw > 0 && nh > 0)) return null;
    const swap = quarterDelta(from.angle, to.angle) % 2 === 1;
    const wPx = (swap ? b.h * oh : b.w * ow), hPx = (swap ? b.w * ow : b.h * oh);
    const w = wPx / nw, h = hPx / nh;
    return { x: c.x / 100 - w / 2, y: c.y / 100 - h / 2, w, h };
}

export interface RotationEvent {
    face: CardSide;
    from: Xform;
    to: Xform;
    /** Card frame (outer guides) before and after, in each image's own pixels. */
    oldOuter: Rect4 | null;
    newOuter: Rect4 | null;
}

/** Move one side's pins to the same physical spots. The saved zone is kept, so no grade changes. */
export function remapFlawsForSide(flaws: readonly Flaw[], ev: RotationEvent): Flaw[] {
    return flaws.map(f => {
        if (f.side !== ev.face) return f;
        const p = remapPin(f.x, f.y, ev.from, ev.to, ev.oldOuter, ev.newOuter);
        return p ? { ...f, x: p.x, y: p.y } : f;
    });
}

export function remapAiFlawsForSide(flaws: readonly AiFlaw[], ev: RotationEvent): AiFlaw[] {
    return flaws.map(f => {
        if (f.side !== ev.face) return f;
        const box = remapBox(f.box, ev.from, ev.to, ev.oldOuter, ev.newOuter);
        return box ? { ...f, box } : f;
    });
}

// ---- corner grades -------------------------------------------------------------------------------

type CornerPos = 'tl' | 'tr' | 'bl' | 'br';
const CORNER_CW: Record<CornerPos, CornerPos> = { tl: 'tr', tr: 'br', br: 'bl', bl: 'tl' };

/** Where a corner of the card ends up after `q` clockwise quarter turns (tl -> tr -> br -> bl). */
export function rotateCornerPos(pos: CornerPos, q: number): CornerPos {
    let p = pos;
    for (let i = 0; i < ((q % 4) + 4) % 4; i++) p = CORNER_CW[p];
    return p;
}

/** Move one side's four corner grades so each grade stays on the same physical corner. */
export function rotateCornersForSide(
    corners: Record<CornerKey, CornerState>, side: CardSide, q: number,
): Record<CornerKey, CornerState> {
    if (((q % 4) + 4) % 4 === 0) return corners;
    const prefix = side === 'front' ? 'f' : 'b';
    const out = { ...corners };
    for (const pos of ['tl', 'tr', 'bl', 'br'] as const) {
        out[`${prefix}_${rotateCornerPos(pos, q)}` as CornerKey] = corners[`${prefix}_${pos}` as CornerKey];
    }
    return out;
}

/** Move "manually edited" marks (corner:f_tl) along with the corner grades they protect. Edge marks stay. */
export function rotateManualMarks(manual: ReadonlySet<string>, side: CardSide, q: number): Set<string> {
    const out = new Set<string>();
    const prefix = side === 'front' ? 'f' : 'b';
    for (const m of Array.from(manual)) {
        const corner = /^corner:([fb])_(tl|tr|bl|br)$/.exec(m);
        if (corner && corner[1] === prefix) {
            out.add(`corner:${prefix}_${rotateCornerPos(corner[2] as CornerPos, q)}`);
        } else {
            out.add(m);
        }
    }
    return out;
}

// ---- fill colour and the detection grayscale buffer ------------------------------------------------

export interface Fill { r: number; g: number; b: number; gray: number }

const median = (v: number[]) => { v.sort((a, b) => a - b); return v[Math.floor(v.length / 2)] ?? 0; };

/**
 * The photo's own background colour: the median of a thin band along its border (RGBA data, w x h).
 * Used for the blank corners, so the fill melts into the picture instead of forming a new edge.
 */
export function borderFill(rgba: ArrayLike<number>, w: number, h: number): Fill {
    const band = Math.max(1, Math.round(Math.min(w, h) * 0.02));
    const rs: number[] = [], gs: number[] = [], bs: number[] = [];
    for (let y = 0; y < h; y++) {
        const inY = y < band || y >= h - band;
        for (let x = 0; x < w; x++) {
            if (!inY && x >= band && x < w - band) { x = w - band - 1; continue; }
            const i = (y * w + x) * 4;
            rs.push(rgba[i]); gs.push(rgba[i + 1]); bs.push(rgba[i + 2]);
        }
    }
    const r = median(rs), g = median(gs), b = median(bs);
    return { r, g, b, gray: 0.3 * r + 0.59 * g + 0.11 * b };
}

export function fillCss(f: Fill): string {
    return `rgb(${Math.round(f.r)}, ${Math.round(f.g)}, ${Math.round(f.b)})`;
}

export interface GrayBuf { gray: Float32Array; dw: number; dh: number }

/**
 * The detection buffer for the rotated photo, sampled (bilinear) from the ORIGINAL buffer through the
 * inverse transform. Outside the original photo it holds the fill's gray value, so the blank corners are
 * flat background and cannot be mistaken for a card edge. At 0° the original buffer is returned as is.
 */
export function rotatedGray(orig: GrayBuf, t: Xform, fillGray: number, longSide = DETECT_LONG_SIDE): GrayBuf {
    if (t.angle === 0) return orig;
    const k = Math.min(1, longSide / Math.max(t.W, t.H));
    const dw = Math.max(1, Math.round(t.W * k)), dh = Math.max(1, Math.round(t.H * k));
    const out = new Float32Array(dw * dh);
    const sx = t.W / dw, sy = t.H / dh;          // rotated-canvas pixels per detection pixel
    const gx = orig.dw / t.W0, gy = orig.dh / t.H0; // original detection pixels per original pixel
    for (let j = 0; j < dh; j++) {
        for (let i = 0; i < dw; i++) {
            const o = xformInverse(t, (i + 0.5) * sx, (j + 0.5) * sy);
            if (o.x < 0 || o.y < 0 || o.x > t.W0 || o.y > t.H0) { out[j * dw + i] = fillGray; continue; }
            const fx = o.x * gx - 0.5, fy = o.y * gy - 0.5;
            const x0 = Math.floor(fx), y0 = Math.floor(fy);
            const ax = fx - x0, ay = fy - y0;
            const cx = (v: number) => Math.min(orig.dw - 1, Math.max(0, v));
            const cyy = (v: number) => Math.min(orig.dh - 1, Math.max(0, v));
            const p = (x: number, y: number) => orig.gray[cyy(y) * orig.dw + cx(x)];
            out[j * dw + i] =
                p(x0, y0) * (1 - ax) * (1 - ay) + p(x0 + 1, y0) * ax * (1 - ay) +
                p(x0, y0 + 1) * (1 - ax) * ay + p(x0 + 1, y0 + 1) * ax * ay;
        }
    }
    return { gray: out, dw, dh };
}
