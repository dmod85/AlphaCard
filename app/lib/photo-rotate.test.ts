import assert from 'node:assert/strict';
import test from 'node:test';
import {
    borderFill,
    STEP_FINE_H,
    STEP_MAIN_H,
    STEP_QUARTER_H,
    addHundredths,
    degreesToHundredths,
    formatHundredths,
    hundredthsToDegrees,
    normalizeHundredths,
    sameGuides,
    formatAngle,
    makeXform,
    normalizeAngle,
    quarterDelta,
    quarterIndex,
    remapAiFlawsForSide,
    remapBox,
    remapFlawsForSide,
    guidesFromBase,
    remapGuides,
    remapImagePoint,
    remapPin,
    rotateCornersForSide,
    rotateManualMarks,
    rotatedGray,
    xformInverse,
    xformPoint,
    type RotationEvent,
} from './photo-rotate';
import { detectGuides, type Guides } from './centering-detect';

const near = (a: number, b: number, tol = 1e-9, msg?: string) =>
    assert.ok(Math.abs(a - b) <= tol, msg ?? `${a} != ${b} (tol ${tol})`);

// ---- angles --------------------------------------------------------------------------------

test('angles wrap into (-180, 180] and format with a sign', () => {
    assert.equal(normalizeAngle(0), 0);
    assert.equal(normalizeAngle(181), -179);
    assert.equal(normalizeAngle(-181), 179);
    assert.equal(normalizeAngle(180), 180);
    assert.equal(normalizeAngle(-180), 180);
    assert.equal(normalizeAngle(360), 0);
    assert.equal(Object.is(normalizeAngle(-360), -0), false);
    assert.equal(formatAngle(3), '+3.00°');
    assert.equal(formatAngle(-3), '-3.00°');
    assert.equal(formatAngle(0), '0.00°');
    assert.equal(formatAngle(-0.004), '0.00°');
    assert.equal(formatAngle(0.35), '+0.35°');
    assert.equal(formatAngle(-0.1), '-0.10°');
    assert.equal(formatAngle(181), '-179.00°');
});

test('1° steps accumulate: 5 left steps then Reset', () => {
    let a = 0;
    for (let i = 0; i < 5; i++) a = normalizeAngle(a - 1);
    assert.equal(a, -5);
    assert.equal(formatAngle(a), '-5.00°');
    a = 0; // Reset
    assert.equal(a, 0);
    let b = 0;
    for (let i = 0; i < 181; i++) b = normalizeAngle(b + 1);
    assert.equal(b, -179); // wrapped past 180
});

test('corner labels follow the nearest quarter turn, independent of the path taken', () => {
    assert.equal(quarterIndex(0), 0);
    assert.equal(quarterIndex(44), 0);
    assert.equal(quarterIndex(46), 1);
    assert.equal(quarterIndex(-90), 3);
    assert.equal(quarterIndex(180), 2);
    assert.equal(quarterDelta(0, 3), 0);
    assert.equal(quarterDelta(0, 90), 1);
    assert.equal(quarterDelta(120, 0), 3);
    // path independent: 0 -> 100 -> 10 equals 0 -> 10
    assert.equal((quarterDelta(0, 100) + quarterDelta(100, 10)) % 4, quarterDelta(0, 10));
    // 5 one-degree steps never move a corner label
    let a = 0, moved = 0;
    for (let i = 0; i < 5; i++) { const n = normalizeAngle(a + 1); moved += quarterDelta(a, n); a = n; }
    assert.equal(moved, 0);
});

// ---- the transform -------------------------------------------------------------------------

test('0° leaves the image untouched; 90° swaps the size exactly', () => {
    const t0 = makeXform(301, 500, 0);
    assert.deepEqual([t0.W, t0.H, t0.scale], [301, 500, 1]);
    const p0 = xformPoint(t0, 12.5, 40);
    near(p0.x, 12.5); near(p0.y, 40);
    const t90 = makeXform(301, 500, 90);
    assert.deepEqual([t90.W, t90.H], [500, 301]);
    const tm90 = makeXform(301, 500, -90);
    assert.deepEqual([tm90.W, tm90.H], [500, 301]);
    const t180 = makeXform(301, 500, 180);
    assert.deepEqual([t180.W, t180.H], [301, 500]);
});

test('90° maps exactly: image top-left goes to the top-right, bottom-left to the top-left', () => {
    const t = makeXform(300, 500, 90);
    const tl = xformPoint(t, 0, 0);
    near(tl.x, 500); near(tl.y, 0);
    const bl = xformPoint(t, 0, 500);
    near(bl.x, 0); near(bl.y, 0);
    const tr = xformPoint(t, 300, 0);
    near(tr.x, 500); near(tr.y, 300);
    const tm = makeXform(300, 500, -90);
    const tl2 = xformPoint(tm, 0, 0);
    near(tl2.x, 0); near(tl2.y, 300);
});

test('canvas expands to the rotated bounding box: no stretching, whole photo stays inside', () => {
    for (const a of [1, -1, 3, -3, 45, -45, 89.5]) {
        const t = makeXform(3000, 4000, a, Infinity);
        const rad = Math.abs(a * Math.PI / 180);
        const bw = 3000 * Math.cos(rad) + 4000 * Math.sin(rad);
        const bh = 3000 * Math.sin(rad) + 4000 * Math.cos(rad);
        assert.equal(t.scale, 1);
        assert.ok(t.W >= bw - 1e-6 && t.W <= bw + 1.0001, `W ${t.W} vs ${bw} at ${a}`);
        assert.ok(t.H >= bh - 1e-6 && t.H <= bh + 1.0001, `H ${t.H} vs ${bh} at ${a}`);
        for (const [x, y] of [[0, 0], [3000, 0], [0, 4000], [3000, 4000]]) {
            const p = xformPoint(t, x, y);
            assert.ok(p.x >= -1e-6 && p.x <= t.W + 1e-6 && p.y >= -1e-6 && p.y <= t.H + 1e-6, `corner ${x},${y} outside at ${a}`);
        }
    }
    // a 12 MP photo at 45° would exceed the canvas cap, so it is scaled (uniformly) instead
    assert.ok(makeXform(3000, 4000, 45).scale < 1);
    // uniform: a rotation preserves distances (no stretch)
    const t = makeXform(3000, 4000, 37, Infinity);
    const a = xformPoint(t, 100, 200), b = xformPoint(t, 1100, 1700);
    near(Math.hypot(b.x - a.x, b.y - a.y), Math.hypot(1000, 1500), 1e-6);
});

test('45° bounding box is about (W+H)/√2 on both sides', () => {
    const t = makeXform(3000, 4000, 45, Infinity);
    near(t.W, (3000 + 4000) / Math.SQRT2, 1.001);
    near(t.H, (3000 + 4000) / Math.SQRT2, 1.001);
});

test('a huge photo is scaled down uniformly to the canvas cap, never distorted', () => {
    const t = makeXform(6000, 8000, 30, 16_000_000);
    assert.ok(t.scale < 1);
    assert.ok(t.W * t.H <= 16_000_000 * 1.002);
    const a = xformPoint(t, 0, 0), b = xformPoint(t, 6000, 0);
    near(Math.hypot(b.x - a.x, b.y - a.y), 6000 * t.scale, 1e-6);
    assert.equal(makeXform(6000, 8000, 0).scale, 1); // 0° is never resampled
});

test('point round trip is exact in floats and within a pixel after rounding to canvas pixels', () => {
    const W0 = 3000, H0 = 4000;
    for (const a of [1, -1, 3, -3, 45, 90, -90, 180]) {
        const t = makeXform(W0, H0, a);
        for (const [x, y] of [[0, 0], [1500, 2000], [2999, 3999], [123.4, 3456.7]]) {
            const p = xformPoint(t, x, y);
            const back = xformInverse(t, p.x, p.y);
            near(back.x, x, 1e-6); near(back.y, y, 1e-6);
            // snapped to whole canvas pixels, as a rendered image would be
            const b2 = xformInverse(t, Math.round(p.x), Math.round(p.y));
            assert.ok(Math.hypot(b2.x - x, b2.y - y) <= 1, `pixel round trip at ${a}`);
        }
    }
});

test('remapping 0 -> 1° -> 0 returns the same point (within 1e-6 px), and so does +1 then -1 in separate renders', () => {
    const t0 = makeXform(3000, 4000, 0), t1 = makeXform(3000, 4000, 1), tm1 = makeXform(3000, 4000, -1);
    const p = { x: 812.3, y: 2750.9 };
    const q = remapImagePoint(t0, t1, p.x, p.y);
    const r = remapImagePoint(t1, t0, q.x, q.y);
    near(r.x, p.x, 1e-6); near(r.y, p.y, 1e-6);
    const q2 = remapImagePoint(t1, tm1, q.x, q.y); // 1° -> -1° (a 2° turn back)
    const q3 = remapImagePoint(tm1, t0, q2.x, q2.y);
    near(q3.x, p.x, 1e-6); near(q3.y, p.y, 1e-6);
});

test('five left steps then Reset brings every mapped point back to where it started', () => {
    const W0 = 2000, H0 = 3000;
    let t = makeXform(W0, H0, 0);
    let p = { x: 500.5, y: 1700.25 };
    const start = { ...p };
    for (let i = 1; i <= 5; i++) {
        const n = makeXform(W0, H0, -i);
        p = remapImagePoint(t, n, p.x, p.y);
        t = n;
    }
    const reset = makeXform(W0, H0, 0);
    p = remapImagePoint(t, reset, p.x, p.y);
    near(p.x, start.x, 1e-6); near(p.y, start.y, 1e-6);
});

// ---- guides ---------------------------------------------------------------------------------

const G: Guides = {
    outer: { l: 20, r: 280, t: 30, b: 470 },
    inner: { l: 40, r: 250, t: 60, b: 440 },
};
const widths = (g: Guides) => ({
    l: g.inner.l - g.outer.l, r: g.outer.r - g.inner.r, t: g.inner.t - g.outer.t, b: g.outer.b - g.inner.b,
});

test('90° guides: left->top, top->right, right->bottom, bottom->left, exactly', () => {
    const from = makeXform(300, 500, 0), to = makeXform(300, 500, 90);
    const r = remapGuides(G, from, to);
    near(r.outer.t, 20);        // old left
    near(r.outer.r, 500 - 30);  // old top
    near(r.outer.b, 280);       // old right
    near(r.outer.l, 500 - 470); // old bottom
    near(r.inner.t, 40);
    const w = widths(r), w0 = widths(G);
    near(w.t, w0.l); near(w.r, w0.t); near(w.b, w0.r); near(w.l, w0.b);
});

test('small-angle guides keep their sides, stay near the right place, and keep the border widths', () => {
    for (const a of [1, -1, 3, -3]) {
        const from = makeXform(300, 500, 0), to = makeXform(300, 500, a);
        const r = remapGuides(G, from, to);
        const cosA = Math.cos((a * Math.PI) / 180);
        const w = widths(r), w0 = widths(G);
        near(w.l, w0.l * cosA, 1e-9); near(w.r, w0.r * cosA, 1e-9);
        near(w.t, w0.t * cosA, 1e-9); near(w.b, w0.b * cosA, 1e-9);
        // each guide sits where the midpoint of that side of the frame lands
        const cy = (G.outer.t + G.outer.b) / 2, cx = (G.outer.l + G.outer.r) / 2;
        near(r.outer.l, remapImagePoint(from, to, G.outer.l, cy).x, 1e-9);
        near(r.outer.t, remapImagePoint(from, to, cx, G.outer.t).y, 1e-9);
        // frame is still a frame
        assert.ok(r.outer.l < r.inner.l && r.inner.l < r.inner.r && r.inner.r < r.outer.r);
        assert.ok(r.outer.t < r.inner.t && r.inner.t < r.inner.b && r.inner.b < r.outer.b);
    }
});

test('centering ratios do not change when the photo is rotated by a small angle', () => {
    const ratio = (g: Guides) => { const w = widths(g); return [w.l / (w.l + w.r), w.t / (w.t + w.b)]; };
    const before = ratio(G);
    for (const a of [1, -1, 3, 45]) {
        const r = remapGuides(G, makeXform(300, 500, 0), makeXform(300, 500, a));
        const after = ratio(r);
        const q = quarterDelta(0, a);
        if (q === 0) { near(after[0], before[0], 1e-9); near(after[1], before[1], 1e-9); }
    }
});

test('guides: five 1° steps then Reset land exactly back on the originals (derived from the base, not chained)', () => {
    const base = { angle: 0, guides: G };
    for (let i = 1; i <= 5; i++) {
        const g = guidesFromBase(base, 300, 500, i);
        assert.ok(g.outer.r - g.outer.l < G.outer.r - G.outer.l); // tilted: narrower in the frame
    }
    const back = guidesFromBase(base, 300, 500, 0);
    for (const layer of ['outer', 'inner'] as const) {
        for (const s of ['l', 'r', 't', 'b'] as const) near(back[layer][s], G[layer][s], 1e-9, `${layer}.${s}`);
    }
    // a base set at a tilted angle returns to itself too
    const tilted = { angle: 3, guides: guidesFromBase(base, 300, 500, 3) };
    const again = guidesFromBase(tilted, 300, 500, 3);
    near(again.outer.l, tilted.guides.outer.l, 1e-9);
    // 90° from a 90° base is exact
    const g90 = guidesFromBase(base, 300, 500, 90), g0 = guidesFromBase({ angle: 90, guides: g90 }, 300, 500, 0);
    near(g0.outer.l, G.outer.l, 1e-9); near(g0.inner.b, G.inner.b, 1e-9);
});

// ---- pins, AI boxes, corner grades -----------------------------------------------------------

function event(face: 'front' | 'back', a0: number, a1: number, W0 = 300, H0 = 500): RotationEvent {
    const from = makeXform(W0, H0, a0), to = makeXform(W0, H0, a1);
    const g0 = G, g1 = remapGuides(G, from, to);
    return { face, from, to, oldOuter: g0.outer, newOuter: g1.outer };
}

test('90°: a pin in the top-left corner of the card ends up in the top-right, exactly', () => {
    const ev = event('front', 0, 90);
    const p = remapPin(5, 5, ev.from, ev.to, ev.oldOuter, ev.newOuter)!;
    near(p.x, 95, 1e-9); near(p.y, 5, 1e-9);
    const b = remapBox({ x: 0.1, y: 0.2, w: 0.3, h: 0.1 }, ev.from, ev.to, ev.oldOuter, ev.newOuter)!;
    near(b.x, 0.7, 1e-9); near(b.y, 0.1, 1e-9); near(b.w, 0.1, 1e-9); near(b.h, 0.3, 1e-9);
});

test('a pin stays on the same physical spot of the card at small angles', () => {
    // physical spot = original image pixel; its card-relative position in the new frame is what remapPin returns
    for (const a of [1, -1, 3, -3, 20]) {
        const ev = event('front', 0, a);
        const pct = { x: 30, y: 70 };
        const o = { x: G.outer.l + (pct.x / 100) * (G.outer.r - G.outer.l), y: G.outer.t + (pct.y / 100) * (G.outer.b - G.outer.t) };
        const p = remapPin(pct.x, pct.y, ev.from, ev.to, ev.oldOuter, ev.newOuter)!;
        const imgPoint = xformPoint(ev.to, o.x, o.y);
        near(ev.newOuter!.l + (p.x / 100) * (ev.newOuter!.r - ev.newOuter!.l), imgPoint.x, 1e-9);
        near(ev.newOuter!.t + (p.y / 100) * (ev.newOuter!.b - ev.newOuter!.t), imgPoint.y, 1e-9);
    }
});

test('5 one-degree steps then Reset: pins and AI boxes land back where they started', () => {
    const W0 = 300, H0 = 500, base = { angle: 0, guides: G };
    let t = makeXform(W0, H0, 0), outer = G.outer;
    let pin = { x: 12, y: 88 }, box = { x: 0.2, y: 0.3, w: 0.1, h: 0.05 };
    for (const a of [1, 2, 3, 4, 5, 0]) {
        const n = makeXform(W0, H0, a), ng = guidesFromBase(base, W0, H0, a);
        pin = remapPin(pin.x, pin.y, t, n, outer, ng.outer)!;
        box = remapBox(box, t, n, outer, ng.outer)!;
        t = n; outer = ng.outer;
    }
    near(pin.x, 12, 1e-9); near(pin.y, 88, 1e-9);
    near(box.x, 0.2, 1e-9); near(box.y, 0.3, 1e-9); near(box.w, 0.1, 1e-9); near(box.h, 0.05, 1e-9);
});

test('pins keep their saved zone (a rotation never changes a grade) and only the rotated side moves', () => {
    const flaws = [
        { id: 1, side: 'front', zone: 'corner_tl', type: 'scratch', visibility: 'direct', size: 'small', telegraphs: false, edgeSplit: false, x: 5, y: 5 },
        { id: 2, side: 'back', zone: 'corner_tl', type: 'scratch', visibility: 'direct', size: 'small', telegraphs: false, edgeSplit: false, x: 5, y: 5 },
    ] as never[];
    const r = remapFlawsForSide(flaws, event('front', 0, 90)) as Array<{ id: number; x: number; y: number; zone: string; type: string }>;
    near(r[0].x, 95, 1e-9); near(r[0].y, 5, 1e-9);
    assert.equal(r[0].zone, 'corner_tl'); // zone kept, even though the pin is now at the top-right
    assert.equal(r[0].type, 'scratch');
    assert.deepEqual([r[1].x, r[1].y, r[1].zone], [5, 5, 'corner_tl']);
    const ai = [
        { id: 'a', side: 'front', box: { x: 0, y: 0, w: 0.1, h: 0.2 } },
        { id: 'b', side: 'back', box: { x: 0, y: 0, w: 0.1, h: 0.2 } },
    ] as never[];
    const ra = remapAiFlawsForSide(ai, event('front', 0, 90)) as Array<{ id: string; box: { x: number; y: number; w: number; h: number } }>;
    near(ra[0].box.x, 0.8, 1e-9); near(ra[0].box.y, 0, 1e-9); near(ra[0].box.w, 0.2, 1e-9); near(ra[0].box.h, 0.1, 1e-9);
    assert.deepEqual(ra[1].box, { x: 0, y: 0, w: 0.1, h: 0.2 });
});

test('an unusable frame leaves pins where they are instead of throwing', () => {
    const ev = event('front', 0, 3);
    assert.equal(remapPin(10, 10, ev.from, ev.to, null, ev.newOuter), null);
    const flaws = [{ id: 1, side: 'front', zone: 'focal', x: 10, y: 10 }] as never[];
    const r = remapFlawsForSide(flaws, { ...ev, oldOuter: null }) as Array<{ x: number }>;
    assert.equal(r[0].x, 10);
});

test('corner grades stay on the same physical corner; small steps move nothing; edge marks stay', () => {
    const corners = { f_tl: 'white', f_tr: 'sharp', f_bl: 'sharp', f_br: 'ding', b_tl: 'micro', b_tr: 'sharp', b_bl: 'sharp', b_br: 'sharp' } as const;
    const r = rotateCornersForSide({ ...corners }, 'front', quarterDelta(0, 90));
    assert.equal(r.f_tr, 'white');
    assert.equal(r.f_bl, 'ding');
    assert.equal(r.f_tl, 'sharp');
    assert.equal(r.b_tl, 'micro');
    assert.deepEqual(rotateCornersForSide({ ...corners }, 'front', quarterDelta(0, 3)), corners);
    const m = rotateManualMarks(new Set(['corner:f_tl', 'corner:b_tl', 'edge:top', 'detail:year']), 'front', 1);
    assert.ok(m.has('corner:f_tr') && m.has('corner:b_tl') && m.has('edge:top') && m.has('detail:year'));
});

// ---- fill colour and the detection buffer ------------------------------------------------------------

test('the fill colour is the photo border colour, not the card', () => {
    const w = 100, h = 150;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4, inCard = x > 20 && x < 80 && y > 20 && y < 130;
        rgba[i] = inCard ? 220 : 40; rgba[i + 1] = inCard ? 30 : 50; rgba[i + 2] = inCard ? 30 : 60; rgba[i + 3] = 255;
    }
    const f = borderFill(rgba, w, h);
    assert.deepEqual([f.r, f.g, f.b], [40, 50, 60]);
    near(f.gray, 0.3 * 40 + 0.59 * 50 + 0.11 * 60, 1e-9);
});

/** A card on a flat background, big enough for the detector: edge at 40, print border inside it. */
function syntheticCard(w: number, h: number, bg = 60) {
    const gray = new Float32Array(w * h).fill(bg);
    const card = { l: 150, r: 450, t: 100, b: 600 }; // 300 x 500 card in a 600 x 700 photo
    const print = { l: 180, r: 420, t: 135, b: 565 };
    for (let y = card.t; y < card.b; y++) for (let x = card.l; x < card.r; x++) {
        const inPrint = x >= print.l && x < print.r && y >= print.t && y < print.b;
        gray[y * w + x] = inPrint ? 110 : 220;
    }
    return { gray, card, print };
}

test('rotated detection buffer: 0° is the original; the blank corners are flat fill, not an edge', () => {
    const W0 = 600, H0 = 700;
    const { gray } = syntheticCard(W0, H0);
    const orig = { gray, dw: W0, dh: H0 };
    assert.equal(rotatedGray(orig, makeXform(W0, H0, 0), 60), orig);
    const t = makeXform(W0, H0, 7);
    const r = rotatedGray(orig, t, 60);
    // every pixel whose source point lies outside the photo is exactly the fill value
    let outside = 0, strayOutside = 0;
    for (let j = 0; j < r.dh; j++) for (let i = 0; i < r.dw; i++) {
        const o = xformInverse(t, (i + 0.5) * (t.W / r.dw), (j + 0.5) * (t.H / r.dh));
        if (o.x < 0 || o.y < 0 || o.x > W0 || o.y > H0) { outside++; if (r.gray[j * r.dw + i] !== 60) strayOutside++; }
    }
    assert.ok(outside > 1000, 'there are blank corners to check');
    assert.equal(strayOutside, 0);
    // nothing is brighter or darker than the source range
    let lo = Infinity, hi = -Infinity;
    for (const v of Array.from(r.gray)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    assert.ok(lo >= 60 - 1e-6 && hi <= 220 + 1e-6);
});

test('straightening a crooked photo: card detection on the rotated buffer is not fooled by the fill', () => {
    const W0 = 600, H0 = 700;
    const { gray, card } = syntheticCard(W0, H0);
    // the "uploaded" photo: the card is crooked by +3°, with its own background around it
    const tilt = makeXform(W0, H0, 3);
    const up = rotatedGray({ gray, dw: W0, dh: H0 }, tilt, 60);
    const upW = tilt.W, upH = tilt.H;
    assert.deepEqual([up.dw, up.dh], [upW, upH]);
    // the user straightens it: 3° the other way, rendered from the upload
    const fix = makeXform(upW, upH, -3);
    const r = rotatedGray(up, fix, 60);
    const det = detectGuides(r.gray, r.dw, r.dh, { cropped: false });
    const k = fix.W / r.dw, o = det.guides.outer;
    // the card is upright again, edges where they started, shifted by the two canvas expansions
    const shiftX = (fix.W - W0) / 2, shiftY = (fix.H - H0) / 2;
    near(o.l * k, card.l + shiftX, 4, `left ${o.l * k}`);
    near(o.r * k, card.r + shiftX, 4, `right ${o.r * k}`);
    near(o.t * k, card.t + shiftY, 4, `top ${o.t * k}`);
    near(o.b * k, card.b + shiftY, 4, `bottom ${o.b * k}`);
    // no candidate sits on the fill/photo boundary (the blank corners are flat, so they make no edge)
    for (const s of ['l', 'r', 't', 'b'] as const) {
        const best = det.candidates[s][0];
        assert.ok(!best || best.pos * k > 20 && best.pos * k < ((s === 'l' || s === 'r') ? fix.W : fix.H) - 20, `candidate on ${s} edge of the canvas`);
    }
});

test('90° detection buffer is an exact permutation of the original pixels', () => {
    const w = 8, h = 5;
    const gray = new Float32Array(w * h).map((_, i) => i);
    const t = makeXform(w, h, 90);
    const r = rotatedGray({ gray, dw: w, dh: h }, t, -1);
    assert.deepEqual([r.dw, r.dh], [5, 8]);
    // original (x, y) -> new (h - 1 - y, x)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) assert.equal(r.gray[x * r.dw + (h - 1 - y)], gray[y * w + x]);
});

// ---- fine steps: 0.25° and 0.1°, stored as integer hundredths -------------------------------------

test('steps: main Left/Right are 0.25°, fine is 0.1°, quarter turn is 90°', () => {
    assert.equal(STEP_MAIN_H, 25);
    assert.equal(STEP_FINE_H, 10);
    assert.equal(STEP_QUARTER_H, 9000);
    assert.equal(hundredthsToDegrees(STEP_MAIN_H), 0.25);
    assert.equal(hundredthsToDegrees(STEP_FINE_H), 0.1);
});

test('no float drift: 40 fine steps of 0.1° = 4.00° exactly, 4 main steps of 0.25° = 1.00° exactly', () => {
    let h = 0;
    for (let i = 0; i < 40; i++) h = addHundredths(h, STEP_FINE_H);
    assert.equal(h, 400);
    assert.equal(hundredthsToDegrees(h), 4);
    assert.equal(formatHundredths(h), '+4.00°');

    let m = 0;
    for (let i = 0; i < 4; i++) m = addHundredths(m, STEP_MAIN_H);
    assert.equal(m, 100);
    assert.equal(formatHundredths(m), '+1.00°');

    let l = 0;
    for (let i = 0; i < 40; i++) l = addHundredths(l, -STEP_FINE_H);
    assert.equal(l, -400);
    assert.equal(formatHundredths(l), '-4.00°');
});

test('mixed steps then Reset = 0; wrapping past 180° keeps hundredths exact', () => {
    let h = 0;
    for (const s of [STEP_MAIN_H, STEP_FINE_H, STEP_MAIN_H, -STEP_FINE_H, STEP_FINE_H, -STEP_MAIN_H, STEP_MAIN_H]) h = addHundredths(h, s);
    assert.equal(h, 60); // 0.25 + 0.10 + 0.25 - 0.10 + 0.10 - 0.25 + 0.25
    assert.equal(formatHundredths(h), '+0.60°');
    h = 0; // Reset
    assert.equal(h, 0);
    assert.equal(addHundredths(17990, STEP_MAIN_H), -17985);
    assert.equal(addHundredths(-17990, -STEP_FINE_H), 18000);
    assert.equal(normalizeHundredths(36000), 0);
    assert.equal(Object.is(normalizeHundredths(-36000), -0), false);
});

test('hundredths <-> degrees round trip is exact for every 0.01° from -180 to 180', () => {
    for (let h = -17999; h <= 18000; h++) assert.equal(degreesToHundredths(hundredthsToDegrees(h)), h);
});

test('overlay round trip at 0.1°: a point mapped 0 -> 0.1° -> 0 comes back within 1e-6 px, and pins/guides likewise', () => {
    const W0 = 3000, H0 = 4000;
    const t0 = makeXform(W0, H0, hundredthsToDegrees(0));
    const t1 = makeXform(W0, H0, hundredthsToDegrees(addHundredths(0, STEP_FINE_H)));
    assert.equal(t1.angle, 0.1);
    const p = { x: 812.3, y: 2750.9 };
    const q = remapImagePoint(t0, t1, p.x, p.y);
    assert.ok(Math.hypot(q.x - p.x, q.y - p.y) > 0.5, 'a 0.1° turn does move a point far from the centre');
    const r = remapImagePoint(t1, t0, q.x, q.y);
    near(r.x, p.x, 1e-6); near(r.y, p.y, 1e-6);

    // 40 fine steps out and back, each derived from the base guides: exactly the original guides
    const base = { angle: 0, guides: G };
    let h = 0;
    for (let i = 0; i < 40; i++) h = addHundredths(h, STEP_FINE_H);
    const tilted = guidesFromBase(base, 300, 500, hundredthsToDegrees(h));
    assert.ok(!sameGuides(tilted, G, 1e-9));
    const back = guidesFromBase(base, 300, 500, hundredthsToDegrees(0));
    assert.ok(sameGuides(back, G, 1e-9));
    // pins: 0 -> +0.1° (40 times) -> Reset
    const g0 = G.outer, gh = tilted.outer;
    const to = makeXform(300, 500, hundredthsToDegrees(h));
    const from = makeXform(300, 500, 0);
    const pin = remapPin(12, 88, from, to, g0, gh)!;
    const pinBack = remapPin(pin.x, pin.y, to, from, gh, g0)!;
    near(pinBack.x, 12, 1e-9); near(pinBack.y, 88, 1e-9);
});
