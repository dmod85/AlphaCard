/**
 * Centering guides for the /pre-grade photo tool: find the card's outer edge and the inner
 * print border on all four sides of a photo, turn guide positions into L/R and T/B ratios,
 * and map those to the form's centering fields.
 *
 * Pure functions on a grayscale Float32Array (no DOM, no canvas) so they run in the browser
 * and under `tsx --test`. Images never leave the browser; this file only sees pixel arrays.
 *
 * Coordinates: every guide is an absolute image coordinate in pixels, x for the left/right
 * guides and y for the top/bottom guides, measured on the pixel grid (pixel i spans [i, i+1)).
 * So a card occupying columns 40..359 has outer.l = 40 and outer.r = 360.
 *
 * Detection approach, adapted from pre-grade-cards.web.app's centering.js and extended:
 *  - For each side, sample ~96 lines across the side, and at every depth take the brightness
 *    step between a short window before and after, divided by the local brightness so shading
 *    doesn't matter. The strength at a depth is the 30th percentile across the lines, so a line
 *    must run along most of the side (artwork patches don't count). Peaks become candidates.
 *  - Unlike the reference (which expects an already squared-up crop), this finds the card's
 *    outer edge against the background first (pass 1, sampling the middle of the photo), then
 *    re-samples along the middle 15-85% of the detected card (pass 2) for the inner border.
 *  - Polarity independent: light or dark backgrounds both work.
 */

export type Side = 'l' | 'r' | 't' | 'b';
export const SIDES: readonly Side[] = ['l', 'r', 't', 'b'];

export type GuideKey = 'outerL' | 'innerL' | 'innerR' | 'outerR' | 'outerT' | 'innerT' | 'innerB' | 'outerB';
export const GUIDE_KEYS: readonly GuideKey[] = ['outerL', 'innerL', 'innerR', 'outerR', 'outerT', 'innerT', 'innerB', 'outerB'];

export interface Guides {
    outer: Record<Side, number>;
    inner: Record<Side, number>;
}

export interface Candidate {
    /** Absolute image coordinate (x for l/r, y for t/b). */
    pos: number;
    /** Normalised contrast of the line, roughly the relative brightness step. */
    strength: number;
}

export interface Detection {
    guides: Guides;
    candidates: Record<Side, Candidate[]>;
    sideConfident: Record<Side, boolean>;
    /** Every side has a clear outer edge (or cropped mode) and a clear inner border line. */
    confident: boolean;
    /** Detection was run in cropped mode: the photo edge is treated as the card edge. */
    cropped: boolean;
    /** Most sides showed a single line and no inner border: the photo may be cropped tight to the card. */
    suggestCropped: boolean;
}

export interface DetectOptions {
    /** Treat the photo's own edge as the card's outer edge (photo cropped tight to the card). */
    cropped?: boolean;
}

const CFG = {
    samples: 96,
    coverage: 0.3,          // percentile that must clear the bar: ~70% of sampled lines agree
    minPeak: 0.08,          // weakest candidate kept
    minConfident: 0.16,     // inner line at least this strong => side is confident
    outerMinAbs: 0.15,      // the outer edge must be at least this strong...
    outerRel: 0.3,          // ...and at least this share of the strongest line on that side
    outerSearch: 0.45,      // outer edge searched up to this share of the image size from the border
    innerMax: 0.25,         // inner border searched up to this share of the card size inside the outer edge
    innerGap: 0.004,        // ...starting this share of the card size inside the outer edge
    innerRel: 0.5,          // first line at least this share as strong as the strongest in range wins
    fallbackInset: 0.04,    // when no inner line is found, place the inner guide this share of the card inside
};

export function toGray(rgba: ArrayLike<number>, w: number, h: number): Float32Array {
    const g = new Float32Array(w * h);
    for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = 0.3 * rgba[j] + 0.59 * rgba[j + 1] + 0.11 * rgba[j + 2];
    return g;
}

const isVertical = (side: Side) => side === 'l' || side === 'r';

/** Depth (distance in from the named side) -> absolute coordinate. */
function depthToPos(side: Side, d: number, w: number, h: number): number {
    if (side === 'l' || side === 't') return d;
    return (side === 'r' ? w : h) - d;
}

interface DepthCandidate { d: number; strength: number }

/**
 * Candidate lines on one side, as depths from that side, sorted by depth.
 * along0/along1 bound the sampled lines (absolute coordinate along the side).
 */
function sideCandidates(gray: Float32Array, w: number, h: number, side: Side, along0: number, along1: number): DepthCandidate[] {
    const vert = isVertical(side);
    const depthDim = vert ? w : h;
    const alongDim = vert ? h : w;
    const k = Math.max(2, Math.round(Math.min(w, h) * 0.003));
    const maxD = Math.floor(depthDim / 2) - k - 1;
    if (maxD <= k + 2) return [];
    const a0 = Math.max(0, Math.min(alongDim - 1, Math.round(along0)));
    const a1 = Math.max(a0, Math.min(alongDim - 1, Math.round(along1)));
    const n = Math.max(1, Math.min(CFG.samples, a1 - a0 + 1));
    const len = maxD + k + 1;
    const L = new Float32Array(len);
    const pre = new Float64Array(len + 1);
    const pos: Float32Array[] = [], neg: Float32Array[] = [];
    for (let d = 0; d <= maxD; d++) { pos.push(new Float32Array(n)); neg.push(new Float32Array(n)); }
    for (let s = 0; s < n; s++) {
        const a = n === 1 ? a0 : a0 + Math.round((s * (a1 - a0)) / (n - 1));
        for (let d = 0; d < len; d++) {
            const x = side === 'l' ? d : side === 'r' ? w - 1 - d : a;
            const y = side === 't' ? d : side === 'b' ? h - 1 - d : a;
            L[d] = gray[y * w + x];
        }
        for (let d = 0; d < len; d++) pre[d + 1] = pre[d] + L[d];
        for (let d = 1; d <= maxD; d++) {
            const lo = Math.max(0, d - k);
            const before = (pre[d] - pre[lo]) / (d - lo);
            const after = (pre[d + k] - pre[d]) / k;
            const g = (after - before) / ((after + before) / 2 + 25);
            if (g > 0) pos[d][s] = g; else neg[d][s] = -g;
        }
    }
    const pctl = (arr: Float32Array) => {
        const t = Float32Array.from(arr).sort();
        return t[Math.min(t.length - 1, Math.floor(t.length * CFG.coverage))];
    };
    const S = new Float32Array(maxD + 1);
    for (let d = 1; d <= maxD; d++) S[d] = Math.max(pctl(pos[d]), pctl(neg[d]));
    const r = Math.max(k, Math.round(depthDim * 0.012));
    const out: DepthCandidate[] = [];
    for (let d = 1; d <= maxD; d++) {
        if (S[d] < CFG.minPeak) continue;
        let top = true;
        for (let e = Math.max(1, d - r); e <= Math.min(maxD, d + r) && top; e++) {
            if (e !== d && (S[e] > S[d] || (S[e] === S[d] && e < d))) top = false;
        }
        if (!top) continue;
        let p = d;
        if (d > 1 && d < maxD) {
            const y0 = S[d - 1], y1 = S[d], y2 = S[d + 1], den = y0 - 2 * y1 + y2;
            if (den < 0) p = d + Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / den));
        }
        out.push({ d: p, strength: S[d] });
    }
    return out;
}

function pickOuter(cands: DepthCandidate[], depthDim: number): DepthCandidate | null {
    const inRange = cands.filter(c => c.d <= depthDim * CFG.outerSearch);
    if (!inRange.length) return null;
    const top = Math.max(...inRange.map(c => c.strength));
    const bar = Math.max(CFG.outerMinAbs, top * CFG.outerRel);
    return inRange.find(c => c.strength >= bar) ?? null;
}

function pickInner(cands: DepthCandidate[], outerD: number, cardDim: number): DepthCandidate | null {
    const from = outerD + Math.max(2, cardDim * CFG.innerGap);
    const to = outerD + cardDim * CFG.innerMax;
    const range = cands.filter(c => c.d >= from && c.d <= to);
    if (!range.length) return null;
    const top = Math.max(...range.map(c => c.strength));
    return range.find(c => c.strength >= Math.max(CFG.minPeak, top * CFG.innerRel)) ?? null;
}

export function detectGuides(gray: Float32Array, w: number, h: number, opts: DetectOptions = {}): Detection {
    const cropped = !!opts.cropped;
    const dimOf = (s: Side) => (isVertical(s) ? w : h);

    // Pass 1: outer edges, sampling the middle of the photo.
    const outerD: Record<Side, number> = { l: 0, r: 0, t: 0, b: 0 };
    const outerFound: Record<Side, boolean> = { l: false, r: false, t: false, b: false };
    const pass1: Record<Side, DepthCandidate[]> = { l: [], r: [], t: [], b: [] };
    for (const s of SIDES) {
        const alongDim = isVertical(s) ? h : w;
        pass1[s] = sideCandidates(gray, w, h, s, alongDim * 0.35, alongDim * 0.65);
        if (cropped) continue;
        const o = pickOuter(pass1[s], dimOf(s));
        if (o) { outerD[s] = o.d; outerFound[s] = true; }
    }

    // Pass 2: re-sample along the middle of the detected card for the inner border.
    const box = {
        l: depthToPos('l', outerD.l, w, h), r: depthToPos('r', outerD.r, w, h),
        t: depthToPos('t', outerD.t, w, h), b: depthToPos('b', outerD.b, w, h),
    };
    const cardW = Math.max(1, box.r - box.l), cardH = Math.max(1, box.b - box.t);
    const candidates: Record<Side, Candidate[]> = { l: [], r: [], t: [], b: [] };
    const innerD: Record<Side, number> = { l: 0, r: 0, t: 0, b: 0 };
    const innerStrength: Record<Side, number> = { l: 0, r: 0, t: 0, b: 0 };
    const innerFound: Record<Side, boolean> = { l: false, r: false, t: false, b: false };
    for (const s of SIDES) {
        const vert = isVertical(s);
        const lo = vert ? box.t : box.l, hi = vert ? box.b : box.r;
        const span = hi - lo;
        const cands = sideCandidates(gray, w, h, s, lo + span * 0.15, lo + span * 0.85);
        candidates[s] = cands.map(c => ({ pos: depthToPos(s, c.d, w, h), strength: c.strength }));
        const cardDim = vert ? cardW : cardH;
        if (outerFound[s]) {
            // refine the outer edge with the better-placed samples
            const tol = Math.max(3, dimOf(s) * 0.015);
            const near = cands.filter(c => Math.abs(c.d - outerD[s]) <= tol);
            if (near.length) outerD[s] = near.reduce((a, b) => (b.strength > a.strength ? b : a)).d;
        }
        const inner = pickInner(cands, cropped ? -Math.max(2, cardDim * CFG.innerGap) + 1 : outerD[s], cardDim);
        if (inner) {
            innerD[s] = inner.d;
            innerStrength[s] = inner.strength;
            innerFound[s] = true;
        } else {
            innerD[s] = outerD[s] + Math.max(2, cardDim * CFG.fallbackInset);
        }
    }

    const sideConfident = {} as Record<Side, boolean>;
    for (const s of SIDES) sideConfident[s] = (cropped || outerFound[s]) && innerFound[s] && innerStrength[s] >= CFG.minConfident;
    const confident = SIDES.every(s => sideConfident[s]);
    const lonely = SIDES.filter(s => outerFound[s] && !innerFound[s]).length;
    const suggestCropped = !cropped && lonely >= 3;

    let guides: Guides = {
        outer: {
            l: depthToPos('l', outerD.l, w, h), r: depthToPos('r', outerD.r, w, h),
            t: depthToPos('t', outerD.t, w, h), b: depthToPos('b', outerD.b, w, h),
        },
        inner: {
            l: depthToPos('l', innerD.l, w, h), r: depthToPos('r', innerD.r, w, h),
            t: depthToPos('t', innerD.t, w, h), b: depthToPos('b', innerD.b, w, h),
        },
    };
    if (!guidesValid(guides, w, h)) guides = defaultGuides(w, h);
    return { guides, candidates, sideConfident, confident, cropped, suggestCropped };
}

/** Starting guides when nothing usable was detected: the photo edge and a 6% border. */
export function defaultGuides(w: number, h: number): Guides {
    const ix = Math.max(1, Math.round(w * 0.06)), iy = Math.max(1, Math.round(h * 0.06));
    return { outer: { l: 0, r: w, t: 0, b: h }, inner: { l: ix, r: w - ix, t: iy, b: h - iy } };
}

// ---- ratio math ---------------------------------------------------------------------------

export function borderWidths(g: Guides): Record<Side, number> {
    return {
        l: Math.max(0, g.inner.l - g.outer.l),
        r: Math.max(0, g.outer.r - g.inner.r),
        t: Math.max(0, g.inner.t - g.outer.t),
        b: Math.max(0, g.outer.b - g.inner.b),
    };
}

export interface AxisRatio {
    /** Left (for L/R) or top (for T/B) border share, percent, one decimal. */
    first: number;
    /** Right or bottom share; first + second = 100. */
    second: number;
    /** The larger of the two: what the form's centering field stores (55 means 55/45). */
    larger: number;
}

function axisRatio(a: number, b: number): AxisRatio {
    const sum = a + b;
    const first = sum > 0 ? Math.round((a / sum) * 1000) / 10 : 50;
    const second = Math.round((100 - first) * 10) / 10;
    return { first, second, larger: Math.max(first, second) };
}

export function centeringRatios(g: Guides): { lr: AxisRatio; tb: AxisRatio } {
    const b = borderWidths(g);
    return { lr: axisRatio(b.l, b.r), tb: axisRatio(b.t, b.b) };
}

// ---- form mapping ---------------------------------------------------------------------------

export type CardFace = 'front' | 'back';

/** The same limits the page's centering inputs use: front 50-85, back 50-95, whole numbers. */
export const FORM_MAX: Record<CardFace, number> = { front: 85, back: 95 };

export function toFormCentering(face: 'front', r: { lr: AxisRatio; tb: AxisRatio }): { frontLR: number; frontTB: number };
export function toFormCentering(face: 'back', r: { lr: AxisRatio; tb: AxisRatio }): { backLR: number; backTB: number };
export function toFormCentering(face: CardFace, r: { lr: AxisRatio; tb: AxisRatio }): Record<string, number>;
export function toFormCentering(face: CardFace, r: { lr: AxisRatio; tb: AxisRatio }): Record<string, number> {
    const clamp = (v: number) => Math.max(50, Math.min(FORM_MAX[face], Math.round(v)));
    return face === 'front'
        ? { frontLR: clamp(r.lr.larger), frontTB: clamp(r.tb.larger) }
        : { backLR: clamp(r.lr.larger), backTB: clamp(r.tb.larger) };
}

// ---- guide editing ----------------------------------------------------------------------------

export function guideSide(key: GuideKey): Side {
    return key.slice(-1).toLowerCase() as Side;
}
export function guideLayer(key: GuideKey): 'outer' | 'inner' {
    return key.startsWith('outer') ? 'outer' : 'inner';
}
export function getGuide(g: Guides, key: GuideKey): number {
    return g[guideLayer(key)][guideSide(key)];
}

/** Allowed range for one guide given the others: outer < inner on each side, inner l/t < inner r/b, all inside the image. */
export function guideRange(g: Guides, key: GuideKey, w: number, h: number): [number, number] {
    const GAP = 1;
    const side = guideSide(key);
    const dim = isVertical(side) ? w : h;
    const [lo, hi] = isVertical(side) ? (['l', 'r'] as const) : (['t', 'b'] as const);
    switch (key) {
        case 'outerL': case 'outerT': return [0, g.inner[lo] - GAP];
        case 'innerL': case 'innerT': return [g.outer[lo] + GAP, g.inner[hi] - GAP];
        case 'innerR': case 'innerB': return [g.inner[lo] + GAP, g.outer[hi] - GAP];
        case 'outerR': case 'outerB': return [g.inner[hi] + GAP, dim];
    }
}

export function clampGuide(g: Guides, key: GuideKey, value: number, w: number, h: number): Guides {
    const [lo, hi] = guideRange(g, key, w, h);
    const v = Math.max(lo, Math.min(hi, value));
    const layer = guideLayer(key), side = guideSide(key);
    return { ...g, [layer]: { ...g[layer], [side]: v } } as Guides;
}

export function nudgeGuide(g: Guides, key: GuideKey, delta: number, w: number, h: number): Guides {
    return clampGuide(g, key, getGuide(g, key) + delta, w, h);
}

export function scaleGuides(g: Guides, k: number): Guides {
    const m = (r: Record<Side, number>) => ({ l: r.l * k, r: r.r * k, t: r.t * k, b: r.b * k });
    return { outer: m(g.outer), inner: m(g.inner) };
}

export function guidesValid(g: Guides, w: number, h: number): boolean {
    const { outer: o, inner: i } = g;
    const all = [o.l, o.r, o.t, o.b, i.l, i.r, i.t, i.b];
    if (!all.every(Number.isFinite)) return false;
    return o.l >= 0 && o.l < i.l && i.l < i.r && i.r < o.r && o.r <= w
        && o.t >= 0 && o.t < i.t && i.t < i.b && i.b < o.b && o.b <= h;
}

/** Snap a dragged guide to the nearest detected line within `threshold` pixels (same units). */
export function snapToCandidate(pos: number, cands: readonly Candidate[], threshold: number): { pos: number; snapped: boolean } {
    let best: Candidate | null = null, bd = Infinity;
    if (threshold > 0) for (const c of cands) {
        const d = Math.abs(c.pos - pos);
        if (d <= threshold && d < bd) { bd = d; best = c; }
    }
    return best ? { pos: best.pos, snapped: true } : { pos, snapped: false };
}
