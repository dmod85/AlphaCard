import assert from 'node:assert/strict';
import test from 'node:test';
import {
    addTurns,
    rotateAiFlawsForSide,
    rotateCandidates,
    rotateCardBox,
    rotateCardPoint,
    rotateCornersForSide,
    rotateEdges,
    rotateFlawsForSide,
    rotateGray,
    rotateGuides,
    rotateManualMarks,
    rotatePoint,
    rotateSide,
    rotatedSize,
    type QuarterTurns,
} from './photo-rotate';
import type { Guides } from './centering-detect';

const near = (a: number, b: number, msg?: string) => assert.ok(Math.abs(a - b) < 1e-9, msg ?? `${a} != ${b}`);

test('quarter turns add and wrap', () => {
    assert.equal(addTurns(0, 'cw'), 1);
    assert.equal(addTurns(3, 'cw'), 0);
    assert.equal(addTurns(0, 'ccw'), 3);
    assert.equal(addTurns(1, 'ccw'), 0);
});

test('four clockwise turns bring a point back; size swaps on odd turns', () => {
    const W = 300, H = 500;
    let p = { x: 40, y: 120 };
    let w = W, h = H;
    for (let i = 0; i < 4; i++) {
        p = rotatePoint(p.x, p.y, w, h, 1);
        const s = rotatedSize(w, h, 1);
        w = s.W; h = s.H;
    }
    near(p.x, 40); near(p.y, 120);
    assert.deepEqual(rotatedSize(W, H, 1), { W: 500, H: 300 });
    assert.deepEqual(rotatedSize(W, H, 2), { W: 300, H: 500 });
});

test('clockwise 90: top-left corner of the image goes to the top-right', () => {
    const p = rotatePoint(0, 0, 300, 500, 1);
    near(p.x, 500); near(p.y, 0);
});

test('sides move with the image', () => {
    assert.equal(rotateSide('l', 1), 't');
    assert.equal(rotateSide('t', 1), 'r');
    assert.equal(rotateSide('l', 3), 'b');
    assert.equal(rotateSide('b', 2), 't');
});

const G: Guides = {
    outer: { l: 20, r: 280, t: 30, b: 470 },
    inner: { l: 40, r: 250, t: 60, b: 440 },
};

test('guides: clockwise 90 maps left->top, top->right, right->bottom, bottom->left', () => {
    const W = 300, H = 500;
    const r = rotateGuides(G, W, H, 1);
    near(r.outer.t, 20);          // old left
    near(r.outer.r, H - 30);      // old top
    near(r.outer.b, 280);         // old right
    near(r.outer.l, H - 470);     // old bottom
    near(r.inner.t, 40);
});

test('guides: border widths are preserved, left/right and top/bottom swap on odd turns', () => {
    const W = 300, H = 500;
    const width = (g: Guides) => ({
        l: g.inner.l - g.outer.l, r: g.outer.r - g.inner.r, t: g.inner.t - g.outer.t, b: g.outer.b - g.inner.b,
    });
    const before = width(G);
    const cw = width(rotateGuides(G, W, H, 1));
    near(cw.t, before.l); near(cw.r, before.t); near(cw.b, before.r); near(cw.l, before.b);
    // rotate cw then ccw = identity
    const back = rotateGuides(rotateGuides(G, W, H, 1), H, W, 3);
    assert.deepEqual(back, G);
    const twice = rotateGuides(rotateGuides(G, W, H, 1), H, W, 1);
    assert.deepEqual(twice, rotateGuides(G, W, H, 2));
});

test('candidates follow their side', () => {
    const c = { l: [{ pos: 20, strength: 1 }], r: [{ pos: 280, strength: 1 }], t: [{ pos: 30, strength: 1 }], b: [{ pos: 470, strength: 1 }] };
    const r = rotateCandidates(c, 300, 500, 1);
    assert.equal(r.t[0].pos, 20);
    assert.equal(r.r[0].pos, 470);
    assert.equal(r.b[0].pos, 280);
    assert.equal(r.l[0].pos, 30);
});

test('grayscale buffer rotates the same way as points', () => {
    // 3 wide, 2 tall; value = 10*y + x
    const w = 3, h = 2;
    const g = new Float32Array([0, 1, 2, 10, 11, 12]);
    const cw = rotateGray(g, w, h, 1);
    assert.equal(cw.w, 2); assert.equal(cw.h, 3);
    // original top-left (0) -> top-right of new image
    assert.equal(cw.gray[0 * 2 + 1], 0);
    // original top-right (2) -> bottom-right of new image
    assert.equal(cw.gray[2 * 2 + 1], 2);
    // original bottom-left (10) -> top-left
    assert.equal(cw.gray[0], 10);
    let cur = { gray: g as Float32Array, w, h };
    for (let i = 0; i < 4; i++) cur = rotateGray(cur.gray, cur.w, cur.h, 1);
    assert.deepEqual(Array.from(cur.gray), Array.from(g));
});

test('card-relative points and boxes rotate; odd turns swap box width/height', () => {
    const p = rotateCardPoint(0, 0, 1);
    near(p.u, 1); near(p.v, 0);
    const b = rotateCardBox({ x: 0.1, y: 0.2, w: 0.3, h: 0.1 }, 1);
    near(b.x, 1 - 0.3); near(b.y, 0.1); near(b.w, 0.1); near(b.h, 0.3);
    let box = { x: 0.1, y: 0.2, w: 0.3, h: 0.1 };
    for (let i = 0; i < 4; i++) box = rotateCardBox(box, 1);
    near(box.x, 0.1); near(box.y, 0.2); near(box.w, 0.3); near(box.h, 0.1);
});

test('a card point computed from image pixels lands on the same spot after rotation', () => {
    // image point inside the card, card-relative
    const W = 300, H = 500;
    const outer = G.outer;
    const rel = (x: number, y: number, o: typeof outer) => ({ u: (x - o.l) / (o.r - o.l), v: (y - o.t) / (o.b - o.t) });
    const px = 100, py = 200;
    for (const turns of [1, 2, 3] as QuarterTurns[]) {
        const before = rel(px, py, outer);
        const rp = rotatePoint(px, py, W, H, turns);
        const rg = rotateGuides(G, W, H, turns).outer;
        const after = rel(rp.x, rp.y, rg);
        const expect = rotateCardPoint(before.u, before.v, turns);
        near(after.u, expect.u, `u turns=${turns}`);
        near(after.v, expect.v, `v turns=${turns}`);
    }
});

test('flaw pins and AI boxes rotate only on the rotated side; zone is re-detected', () => {
    const flaws = [
        { id: 1, side: 'front', zone: 'corner_tl', type: 'scratch', x: 5, y: 5 },
        { id: 2, side: 'back', zone: 'corner_tl', type: 'scratch', x: 5, y: 5 },
    ] as never[];
    const r = rotateFlawsForSide(flaws, 'front', 1) as Array<{ id: number; x: number; y: number; zone: string }>;
    near(r[0].x, 95); near(r[0].y, 5);
    assert.equal(r[0].zone, 'corner_tr');
    near(r[1].x, 5); near(r[1].y, 5);
    const ai = [
        { id: 'a', side: 'front', box: { x: 0, y: 0, w: 0.1, h: 0.2 } },
        { id: 'b', side: 'back', box: { x: 0, y: 0, w: 0.1, h: 0.2 } },
    ] as never[];
    const ra = rotateAiFlawsForSide(ai, 'front', 1) as Array<{ id: string; box: { x: number; y: number } }>;
    near(ra[0].box.x, 0.8); near(ra[0].box.y, 0);
    near(ra[1].box.x, 0);
});

test('corner grades stay on the same physical corner; other side untouched', () => {
    const corners = { f_tl: 'white', f_tr: 'sharp', f_bl: 'sharp', f_br: 'ding', b_tl: 'micro', b_tr: 'sharp', b_bl: 'sharp', b_br: 'sharp' } as const;
    const r = rotateCornersForSide({ ...corners }, 'front', 1);
    assert.equal(r.f_tr, 'white');
    assert.equal(r.f_bl, 'ding');
    assert.equal(r.f_tl, 'sharp');
    assert.equal(r.b_tl, 'micro');
    const e = rotateEdges({ top: 'fail', right: 'pass', bottom: 'minor', left: 'pass' }, 1);
    assert.equal(e.right, 'fail');
    assert.equal(e.left, 'minor');
});

test('manual-edit marks move with their corner', () => {
    const m = new Set(['corner:f_tl', 'corner:b_tl', 'edge:top', 'detail:year']);
    const r = rotateManualMarks(m, 'front', 1, true);
    assert.ok(r.has('corner:f_tr'));
    assert.ok(r.has('corner:b_tl'));
    assert.ok(r.has('edge:right'));
    assert.ok(r.has('detail:year'));
    const noEdges = rotateManualMarks(m, 'front', 1, false);
    assert.ok(noEdges.has('edge:top'));
});
