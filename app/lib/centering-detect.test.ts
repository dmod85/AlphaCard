import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    GUIDE_KEYS,
    borderWidths,
    centeringRatios,
    clampGuide,
    detectGuides,
    guidesValid,
    nudgeGuide,
    scaleGuides,
    snapToCandidate,
    toFormCentering,
    toGray,
    type Guides,
} from './centering-detect';

// ---- synthetic card images ---------------------------------------------------

type Box = { x0: number; y0: number; x1: number; y1: number }; // x1/y1 exclusive

function makeCard(opts: {
    w: number; h: number;
    bg?: number; card?: number; art?: number;
    cardBox: Box | null; artBox: Box | null;
    noise?: number; seed?: number;
    blobs?: number;
}): Float32Array {
    const { w, h, bg = 25, card = 235, art = 95, cardBox, artBox, noise = 0, blobs = 0 } = opts;
    let s = opts.seed ?? 1;
    const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
    const g = new Float32Array(w * h);
    const inside = (b: Box | null, x: number, y: number) => !!b && x >= b.x0 && x < b.x1 && y >= b.y0 && y < b.y1;
    // artwork blobs: random light rectangles inside the art box so the art is not flat
    const blobList: Box[] = [];
    if (artBox) for (let i = 0; i < blobs; i++) {
        const bw = 10 + rnd() * 60, bh = 10 + rnd() * 60;
        const x0 = artBox.x0 + rnd() * (artBox.x1 - artBox.x0 - bw), y0 = artBox.y0 + rnd() * (artBox.y1 - artBox.y0 - bh);
        blobList.push({ x0, y0, x1: x0 + bw, y1: y0 + bh });
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        let v = bg;
        if (inside(cardBox, x, y) || cardBox === null) v = card;
        if (inside(artBox, x, y)) {
            v = art;
            if (blobList.some(b => inside(b, x, y))) v = 170;
        }
        if (noise) v += (rnd() - 0.5) * 2 * noise;
        g[y * w + x] = v;
    }
    return g;
}

const near = (a: number, b: number, tol: number, msg?: string) =>
    assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} expected ${b} ± ${tol}, got ${a}`);

// Card 320 x 500 at (40,30) inside a 400 x 560 photo; left border 20, right 30, top 25, bottom 25.
const W = 400, H = 560;
const CARD: Box = { x0: 40, y0: 30, x1: 360, y1: 530 };
const ART: Box = { x0: 60, y0: 55, x1: 330, y1: 505 };

// ---- edge detection ------------------------------------------------------------

test('toGray uses luma weights on RGBA data', () => {
    const rgba = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 200, 200, 200, 255]);
    const g = toGray(rgba, 4, 1);
    near(g[0], 76.5, 0.01);
    near(g[1], 150.45, 0.01);
    near(g[2], 28.05, 0.01);
    near(g[3], 200, 0.01);
});

test('detectGuides finds outer card edge and inner print border on a clean synthetic card', () => {
    const g = makeCard({ w: W, h: H, cardBox: CARD, artBox: ART });
    const d = detectGuides(g, W, H);
    near(d.guides.outer.l, 40, 1, 'outer.l');
    near(d.guides.outer.r, 360, 1, 'outer.r');
    near(d.guides.outer.t, 30, 1, 'outer.t');
    near(d.guides.outer.b, 530, 1, 'outer.b');
    near(d.guides.inner.l, 60, 1, 'inner.l');
    near(d.guides.inner.r, 330, 1, 'inner.r');
    near(d.guides.inner.t, 55, 1, 'inner.t');
    near(d.guides.inner.b, 505, 1, 'inner.b');
    assert.equal(d.confident, true);
    assert.equal(d.cropped, false);
    assert.equal(d.suggestCropped, false);
});

test('detectGuides survives noise and busy artwork', () => {
    const g = makeCard({ w: W, h: H, cardBox: CARD, artBox: ART, noise: 12, blobs: 25, seed: 7 });
    const d = detectGuides(g, W, H);
    near(d.guides.outer.l, 40, 1.5, 'outer.l');
    near(d.guides.outer.r, 360, 1.5, 'outer.r');
    near(d.guides.inner.l, 60, 1.5, 'inner.l');
    near(d.guides.inner.r, 330, 1.5, 'inner.r');
    near(d.guides.inner.t, 55, 1.5, 'inner.t');
    near(d.guides.inner.b, 505, 1.5, 'inner.b');
});

test('detectGuides works on a light background (polarity independent)', () => {
    const g = makeCard({ w: W, h: H, bg: 250, card: 150, art: 40, cardBox: CARD, artBox: ART });
    const d = detectGuides(g, W, H);
    near(d.guides.outer.l, 40, 1, 'outer.l');
    near(d.guides.inner.l, 60, 1, 'inner.l');
    near(d.guides.outer.b, 530, 1, 'outer.b');
    near(d.guides.inner.b, 505, 1, 'inner.b');
});

test('detectGuides handles a card that is off-centre in the photo', () => {
    const card: Box = { x0: 15, y0: 70, x1: 300, y1: 520 };
    const art: Box = { x0: 30, y0: 90, x1: 280, y1: 498 };
    const g = makeCard({ w: W, h: H, cardBox: card, artBox: art });
    const d = detectGuides(g, W, H);
    near(d.guides.outer.l, 15, 1, 'outer.l');
    near(d.guides.outer.r, 300, 1, 'outer.r');
    near(d.guides.inner.l, 30, 1, 'inner.l');
    near(d.guides.inner.r, 280, 1, 'inner.r');
    near(d.guides.outer.t, 70, 1, 'outer.t');
    near(d.guides.inner.b, 498, 1, 'inner.b');
});

test('detectGuides on a photo cropped to the card edge is not confident and suggests cropped mode', () => {
    // A tight crop and a borderless card on a background look the same (one strong line per side),
    // so cropped mode is never switched on automatically; the tool suggests it instead.
    const g = makeCard({ w: 300, h: 420, cardBox: null, artBox: { x0: 18, y0: 20, x1: 276, y1: 400 } });
    const d = detectGuides(g, 300, 420);
    assert.equal(d.cropped, false);
    assert.equal(d.confident, false);
    assert.equal(d.suggestCropped, true);
    const c = detectGuides(g, 300, 420, { cropped: true });
    assert.equal(c.cropped, true);
    assert.equal(c.confident, true);
    assert.equal(c.guides.outer.l, 0);
    assert.equal(c.guides.outer.r, 300);
    assert.equal(c.guides.outer.t, 0);
    assert.equal(c.guides.outer.b, 420);
    near(c.guides.inner.l, 18, 1, 'inner.l');
    near(c.guides.inner.r, 276, 1, 'inner.r');
    near(c.guides.inner.t, 20, 1, 'inner.t');
    near(c.guides.inner.b, 400, 1, 'inner.b');
});

test('detectGuides can be forced into cropped mode', () => {
    const g = makeCard({ w: W, h: H, cardBox: CARD, artBox: ART });
    const d = detectGuides(g, W, H, { cropped: true });
    assert.equal(d.cropped, true);
    assert.equal(d.guides.outer.l, 0);
    near(d.guides.inner.l, 40, 1, 'inner.l is the first strong line');
});

test('detectGuides on a borderless (full-art) card is not confident but still returns ordered guides', () => {
    const g = makeCard({ w: W, h: H, cardBox: CARD, artBox: CARD });
    const d = detectGuides(g, W, H);
    assert.equal(d.confident, false);
    assert.ok(guidesValid(d.guides, W, H));
});

test('detectGuides on a flat image returns valid fallback guides and no confidence', () => {
    const g = new Float32Array(200 * 280).fill(128);
    const d = detectGuides(g, 200, 280);
    assert.equal(d.confident, false);
    assert.ok(guidesValid(d.guides, 200, 280));
});

test('detectGuides exposes per-side snap candidates in absolute image coordinates', () => {
    const g = makeCard({ w: W, h: H, cardBox: CARD, artBox: ART });
    const d = detectGuides(g, W, H);
    assert.ok(d.candidates.l.some(c => Math.abs(c.pos - 40) <= 1));
    assert.ok(d.candidates.l.some(c => Math.abs(c.pos - 60) <= 1));
    assert.ok(d.candidates.r.some(c => Math.abs(c.pos - 330) <= 1));
    assert.ok(d.candidates.b.some(c => Math.abs(c.pos - 530) <= 1));
});

// ---- ratio math ---------------------------------------------------------------

const G = (o: [number, number, number, number], i: [number, number, number, number]): Guides => ({
    outer: { l: o[0], r: o[1], t: o[2], b: o[3] },
    inner: { l: i[0], r: i[1], t: i[2], b: i[3] },
});

test('borderWidths measures each border from outer to inner guide', () => {
    assert.deepEqual(borderWidths(G([40, 360, 30, 530], [60, 330, 55, 505])), { l: 20, r: 30, t: 25, b: 25 });
});

test('centeringRatios gives per-side percentages and the larger side', () => {
    const r = centeringRatios(G([40, 360, 30, 530], [60, 330, 55, 505]));
    assert.equal(r.lr.first, 40);
    assert.equal(r.lr.second, 60);
    assert.equal(r.lr.larger, 60);
    assert.equal(r.tb.first, 50);
    assert.equal(r.tb.second, 50);
    assert.equal(r.tb.larger, 50);
});

test('centeringRatios rounds to one decimal and the pair always sums to 100', () => {
    const r = centeringRatios(G([0, 100, 0, 100], [1, 97, 2, 99])); // L1 R3, T2 B1
    assert.equal(r.lr.first, 25);
    assert.equal(r.lr.second, 75);
    near(r.tb.first, 66.7, 0.001);
    near(r.tb.first + r.tb.second, 100, 1e-9);
});

test('centeringRatios with zero borders on an axis reports 50/50', () => {
    const r = centeringRatios(G([0, 100, 0, 100], [0, 100, 10, 90]));
    assert.equal(r.lr.first, 50);
    assert.equal(r.lr.larger, 50);
});

// ---- form mapping ---------------------------------------------------------------

test('toFormCentering maps front ratios to frontLR/frontTB as the larger-side integer', () => {
    const r = centeringRatios(G([40, 360, 30, 530], [60, 330, 55, 505]));
    assert.deepEqual(toFormCentering('front', r), { frontLR: 60, frontTB: 50 });
});

test('toFormCentering maps back ratios to backLR/backTB', () => {
    const r = centeringRatios(G([0, 100, 0, 100], [1, 97, 2, 99]));
    assert.deepEqual(toFormCentering('back', r), { backLR: 75, backTB: 67 });
});

test('toFormCentering clamps to the form ranges (front 85, back 95)', () => {
    const r = centeringRatios(G([0, 100, 0, 100], [1, 80, 1, 99])); // L1 R20 -> 95.2
    assert.deepEqual(toFormCentering('front', r), { frontLR: 85, frontTB: 50 });
    assert.deepEqual(toFormCentering('back', r), { backLR: 95, backTB: 50 });
});

// ---- guide editing and snapping ---------------------------------------------------

test('snapToCandidate snaps within the threshold and picks the nearest', () => {
    const cands = [{ pos: 40, strength: 1 }, { pos: 60, strength: 0.6 }, { pos: 63, strength: 0.3 }];
    assert.deepEqual(snapToCandidate(58, cands, 4), { pos: 60, snapped: true });
    assert.deepEqual(snapToCandidate(62, cands, 4), { pos: 63, snapped: true });
    assert.deepEqual(snapToCandidate(50, cands, 4), { pos: 50, snapped: false });
    assert.deepEqual(snapToCandidate(44, cands, 4), { pos: 40, snapped: true });
    assert.deepEqual(snapToCandidate(44.5, cands, 4), { pos: 44.5, snapped: false });
});

test('snapToCandidate with no candidates or zero threshold leaves the position alone', () => {
    assert.deepEqual(snapToCandidate(10, [], 5), { pos: 10, snapped: false });
    assert.deepEqual(snapToCandidate(10, [{ pos: 11, strength: 1 }], 0), { pos: 10, snapped: false });
});

test('clampGuide keeps outer < inner and inner left < inner right, inside the image', () => {
    const g = G([40, 360, 30, 530], [60, 330, 55, 505]);
    assert.equal(clampGuide(g, 'innerL', 20, W, H).inner.l, 41);      // cannot cross outer.l
    assert.equal(clampGuide(g, 'outerL', 90, W, H).outer.l, 59);      // cannot cross inner.l
    assert.equal(clampGuide(g, 'outerL', -5, W, H).outer.l, 0);
    assert.equal(clampGuide(g, 'outerR', 999, W, H).outer.r, W);
    assert.equal(clampGuide(g, 'innerR', 10, W, H).inner.r, 61);      // cannot cross inner.l
    assert.equal(clampGuide(g, 'innerB', 600, W, H).inner.b, 529);
    assert.equal(clampGuide(g, 'innerT', 70, W, H).inner.t, 70);
    // the original is not mutated
    assert.equal(g.inner.t, 55);
});

test('nudgeGuide moves one guide by whole pixels and respects the limits', () => {
    const g = G([40, 360, 30, 530], [60, 330, 55, 505]);
    assert.equal(nudgeGuide(g, 'innerL', 1, W, H).inner.l, 61);
    assert.equal(nudgeGuide(g, 'innerL', -10, W, H).inner.l, 50);
    assert.equal(nudgeGuide(g, 'outerT', -100, W, H).outer.t, 0);
});

test('GUIDE_KEYS lists all eight guides', () => {
    assert.deepEqual([...GUIDE_KEYS].sort(), ['innerB', 'innerL', 'innerR', 'innerT', 'outerB', 'outerL', 'outerR', 'outerT']);
});

test('scaleGuides converts detection-resolution guides to full resolution', () => {
    const s = scaleGuides(G([10, 90, 20, 180], [15, 80, 30, 170]), 2.5);
    assert.deepEqual(s, G([25, 225, 50, 450], [37.5, 200, 75, 425]));
});

test('guidesValid rejects crossed or out-of-image guides', () => {
    assert.equal(guidesValid(G([40, 360, 30, 530], [60, 330, 55, 505]), W, H), true);
    assert.equal(guidesValid(G([40, 360, 30, 530], [30, 330, 55, 505]), W, H), false);
    assert.equal(guidesValid(G([40, 460, 30, 530], [60, 330, 55, 505]), W, H), false);
});
