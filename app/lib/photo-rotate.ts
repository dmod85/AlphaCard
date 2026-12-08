/**
 * Rotating a pre-grade photo by quarter turns, with every coordinate system that sits on top of it.
 * Pure math, no DOM, so it can be unit tested.
 *
 * Approach: the photo's pixels are rotated on a canvas into a new image, and the guides, snap
 * candidates, detection confidence, flaw pins and AI boxes are re-mapped with the same transform.
 * Everything downstream (centering tool view, loupe, flaw-mapper photo background, example crops,
 * the image sent to Process) keeps using plain image pixels / card-relative 0..1 coordinates, so
 * nothing has to know about rotation and nothing can drift out of line.
 *
 * Coordinates: image pixels, origin top-left, x right, y down. A quarter turn "cw" is clockwise.
 */
import type { Candidate, Detection, Guides, Side } from './centering-detect';
import type { CornerKey, CornerState, EdgeKey, EdgeState, Flaw, Side as CardSide } from './pre-grade';
import { detectZoneFromCoords } from './pre-grade';
import type { AiBox, AiFlaw } from './pre-grade-ai';

/** Clockwise quarter turns from the uploaded orientation: 0, 1 (90°), 2 (180°), 3 (270°). */
export type QuarterTurns = 0 | 1 | 2 | 3;
export type TurnDirection = 'cw' | 'ccw';

export function addTurns(turns: QuarterTurns, dir: TurnDirection): QuarterTurns {
    return (((turns + (dir === 'cw' ? 1 : 3)) % 4) as QuarterTurns);
}

export function turnsDegrees(turns: QuarterTurns): number {
    return turns * 90;
}

/** Size of the image after `turns` clockwise quarter turns. */
export function rotatedSize(W: number, H: number, turns: QuarterTurns): { W: number; H: number } {
    return turns % 2 === 1 ? { W: H, H: W } : { W, H };
}

/**
 * Where a point (x, y) of a W x H image lands after `turns` clockwise quarter turns.
 * One clockwise turn: (x, y) -> (H - y, x) in an H x W image.
 */
export function rotatePoint(x: number, y: number, W: number, H: number, turns: QuarterTurns): { x: number; y: number } {
    switch (turns) {
        case 1: return { x: H - y, y: x };
        case 2: return { x: W - x, y: H - y };
        case 3: return { x: y, y: W - x };
        default: return { x, y };
    }
}

/** Which side of the rotated image an original side ends up on. */
export function rotateSide(side: Side, turns: QuarterTurns): Side {
    // cw: left -> top -> right -> bottom -> left
    const cw: Record<Side, Side> = { l: 't', t: 'r', r: 'b', b: 'l' };
    let s = side;
    for (let i = 0; i < turns; i++) s = cw[s];
    return s;
}

/**
 * Guides after rotation. W, H are the size BEFORE rotating.
 * One cw turn: new top = old left, new right = H - old top, new bottom = old right, new left = H - old bottom.
 */
export function rotateGuides(g: Guides, W: number, H: number, turns: QuarterTurns): Guides {
    if (turns === 0) return g;
    const out: Guides = { outer: { ...g.outer }, inner: { ...g.inner } };
    for (const layer of ['outer', 'inner'] as const) {
        const src = g[layer];
        const dst = {} as Record<Side, number>;
        for (const s of ['l', 'r', 't', 'b'] as const) {
            const target = rotateSide(s, turns);
            // Position along its axis. Vertical sides (l/r) are x; after an odd turn they become y and keep
            // their value. Horizontal sides (t/b) are y; after an odd turn they become x, measured from the
            // other end (H - y for cw, W - y for ccw... handled by the generic point map below).
            const vertical = s === 'l' || s === 'r';
            const p = vertical ? rotatePoint(src[s], 0, W, H, turns) : rotatePoint(0, src[s], W, H, turns);
            const targetVertical = target === 'l' || target === 'r';
            dst[target] = targetVertical ? p.x : p.y;
        }
        out[layer] = dst;
    }
    return out;
}

export function rotateCandidates(
    c: Record<Side, Candidate[]>, W: number, H: number, turns: QuarterTurns,
): Record<Side, Candidate[]> {
    const out = {} as Record<Side, Candidate[]>;
    for (const s of ['l', 'r', 't', 'b'] as const) {
        const target = rotateSide(s, turns);
        const vertical = s === 'l' || s === 'r';
        const targetVertical = target === 'l' || target === 'r';
        out[target] = c[s].map(q => {
            const p = vertical ? rotatePoint(q.pos, 0, W, H, turns) : rotatePoint(0, q.pos, W, H, turns);
            return { pos: targetVertical ? p.x : p.y, strength: q.strength };
        });
    }
    return out;
}

export function rotateDetection(d: Detection, W: number, H: number, turns: QuarterTurns): Detection {
    if (turns === 0) return d;
    const sideConfident = {} as Record<Side, boolean>;
    for (const s of ['l', 'r', 't', 'b'] as const) sideConfident[rotateSide(s, turns)] = d.sideConfident[s];
    return {
        ...d,
        guides: rotateGuides(d.guides, W, H, turns),
        candidates: rotateCandidates(d.candidates, W, H, turns),
        sideConfident,
    };
}

/**
 * Rotate a grayscale buffer (row-major, w x h) by `turns` clockwise quarter turns.
 * Returns the new buffer and its size.
 */
export function rotateGray(
    gray: Float32Array, w: number, h: number, turns: QuarterTurns,
): { gray: Float32Array; w: number; h: number } {
    if (turns === 0) return { gray, w, h };
    const size = rotatedSize(w, h, turns);
    const out = new Float32Array(gray.length);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            // pixel centers: rotatePoint on the continuous coordinate (x + .5, y + .5), then back to index
            const p = rotatePoint(x + 0.5, y + 0.5, w, h, turns);
            const nx = Math.min(size.W - 1, Math.max(0, Math.floor(p.x)));
            const ny = Math.min(size.H - 1, Math.max(0, Math.floor(p.y)));
            out[ny * size.W + nx] = gray[y * w + x];
        }
    }
    return { gray: out, w: size.W, h: size.H };
}

// ---- card-relative coordinates (0..1 from the card's outer top-left) ----------------------------

/** Card-relative point after `turns` clockwise quarter turns: cw (u, v) -> (1 - v, u). */
export function rotateCardPoint(u: number, v: number, turns: QuarterTurns): { u: number; v: number } {
    switch (turns) {
        case 1: return { u: 1 - v, v: u };
        case 2: return { u: 1 - u, v: 1 - v };
        case 3: return { u: v, v: 1 - u };
        default: return { u, v };
    }
}

/** Card-relative box after `turns` clockwise quarter turns. Odd turns swap width and height. */
export function rotateCardBox(b: AiBox, turns: QuarterTurns): AiBox {
    if (turns === 0) return b;
    const a = rotateCardPoint(b.x, b.y, turns);
    const c = rotateCardPoint(b.x + b.w, b.y + b.h, turns);
    const x = Math.min(a.u, c.u), y = Math.min(a.v, c.v);
    return { x, y, w: Math.abs(c.u - a.u), h: Math.abs(c.v - a.v) };
}

/** Flaw-mapper pins are in percent (0..100). */
export function rotatePinPct(xPct: number, yPct: number, turns: QuarterTurns): { x: number; y: number } {
    const p = rotateCardPoint(xPct / 100, yPct / 100, turns);
    return { x: p.u * 100, y: p.v * 100 };
}

/** Rotate the pins (and re-detect their zone) of flaws on one card side. Other sides are unchanged. */
export function rotateFlawsForSide(flaws: readonly Flaw[], side: CardSide, turns: QuarterTurns): Flaw[] {
    if (turns === 0) return [...flaws];
    return flaws.map(f => {
        if (f.side !== side) return f;
        const p = rotatePinPct(f.x, f.y, turns);
        return { ...f, x: p.x, y: p.y, zone: detectZoneFromCoords(side, p.x, p.y) };
    });
}

/** Rotate the boxes of AI findings on one card side. */
export function rotateAiFlawsForSide(flaws: readonly AiFlaw[], side: CardSide, turns: QuarterTurns): AiFlaw[] {
    if (turns === 0) return [...flaws];
    return flaws.map(f => (f.side === side ? { ...f, box: rotateCardBox(f.box, turns) } : f));
}

// ---- corner / edge grades ------------------------------------------------------------------

type CornerPos = 'tl' | 'tr' | 'bl' | 'br';
const CORNER_CW: Record<CornerPos, CornerPos> = { tl: 'tr', tr: 'br', br: 'bl', bl: 'tl' };

/** Where a corner of the card ends up after rotation (cw: tl -> tr -> br -> bl). */
export function rotateCornerPos(pos: CornerPos, turns: QuarterTurns): CornerPos {
    let p = pos;
    for (let i = 0; i < turns; i++) p = CORNER_CW[p];
    return p;
}

const EDGE_CW: Record<EdgeKey, EdgeKey> = { top: 'right', right: 'bottom', bottom: 'left', left: 'top' };

export function rotateEdgeKey(edge: EdgeKey, turns: QuarterTurns): EdgeKey {
    let e = edge;
    for (let i = 0; i < turns; i++) e = EDGE_CW[e];
    return e;
}

/** Rotate the four corner grades of one card side so each grade stays on the same physical corner. */
export function rotateCornersForSide(
    corners: Record<CornerKey, CornerState>, side: CardSide, turns: QuarterTurns,
): Record<CornerKey, CornerState> {
    if (turns === 0) return corners;
    const prefix = side === 'front' ? 'f' : 'b';
    const out = { ...corners };
    for (const pos of ['tl', 'tr', 'bl', 'br'] as const) {
        out[`${prefix}_${rotateCornerPos(pos, turns)}` as CornerKey] = corners[`${prefix}_${pos}` as CornerKey];
    }
    return out;
}

/**
 * Edges are one shared set of four for the whole card (not per side), so they are only rotated when
 * both faces have turned the same way. Caller decides; this just does the permutation.
 */
export function rotateEdges(edges: Record<EdgeKey, EdgeState>, turns: QuarterTurns): Record<EdgeKey, EdgeState> {
    if (turns === 0) return edges;
    const out = {} as Record<EdgeKey, EdgeState>;
    for (const e of ['top', 'bottom', 'left', 'right'] as const) out[rotateEdgeKey(e, turns)] = edges[e];
    return out;
}

/** Move "manually edited" marks (corner:f_tl, edge:top) along with the grades they protect. */
export function rotateManualMarks(
    manual: ReadonlySet<string>, side: CardSide, turns: QuarterTurns, includeEdges: boolean,
): Set<string> {
    const out = new Set<string>();
    const prefix = side === 'front' ? 'f' : 'b';
    for (const m of Array.from(manual)) {
        const corner = /^corner:([fb])_(tl|tr|bl|br)$/.exec(m);
        if (corner && corner[1] === prefix) {
            out.add(`corner:${prefix}_${rotateCornerPos(corner[2] as CornerPos, turns)}`);
            continue;
        }
        const edge = /^edge:(top|bottom|left|right)$/.exec(m);
        if (edge && includeEdges) {
            out.add(`edge:${rotateEdgeKey(edge[1] as EdgeKey, turns)}`);
            continue;
        }
        out.add(m);
    }
    return out;
}
