import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    cardPointToImage,
    clampPhotoOpacity,
    imagePlacementStyle,
    imageToCardPoint,
    outerRectOf,
} from './mapper-photo';

const near = (a: number, b: number, tol = 1e-6, msg = '') => assert.ok(Math.abs(a - b) <= tol, `${msg} expected ${b}, got ${a}`);

// Photo 1200 x 1600; card outer edge at x 150..1050, y 170..1430 (900 x 1260, ratio 2.5/3.5).
const outer = { l: 150, r: 1050, t: 170, b: 1430 };

test('imagePlacementStyle sizes and offsets the photo so the outer guides fill the mapper', () => {
    const s = imagePlacementStyle(outer, 1200, 1600);
    near(s.width, 1200 / 900 * 100, 1e-9);   // 133.333% of the mapper width
    near(s.height, 1600 / 1260 * 100, 1e-9); // 126.984% of the mapper height
    near(s.left, -150 / 900 * 100, 1e-9);
    near(s.top, -170 / 1260 * 100, 1e-9);
});

test('a photo cropped exactly to the card fills the mapper with no offset', () => {
    const s = imagePlacementStyle({ l: 0, r: 800, t: 0, b: 1120 }, 800, 1120);
    near(s.width, 100); near(s.height, 100); near(s.left, 0); near(s.top, 0);
});

test('card-relative points (0..100) map to image pixels and back', () => {
    const p = cardPointToImage(50, 25, outer);
    near(p.x, 150 + 450);
    near(p.y, 170 + 315);
    const c = imageToCardPoint(600, 485, outer);
    near(c.x, 50);
    near(c.y, 25);
    // the corners of the card
    assert.deepEqual(imageToCardPoint(150, 170, outer), { x: 0, y: 0 });
    const br = imageToCardPoint(1050, 1430, outer);
    near(br.x, 100); near(br.y, 100);
});

test('round trip holds for an off-centre card in the photo', () => {
    const o = { l: 20, r: 700, t: 300, b: 1500 };
    const img = cardPointToImage(83, 12, o);
    const back = imageToCardPoint(img.x, img.y, o);
    near(back.x, 83); near(back.y, 12);
});

test('a changed guide moves the mapping live', () => {
    const before = imagePlacementStyle(outer, 1200, 1600);
    const moved = imagePlacementStyle({ ...outer, l: 170 }, 1200, 1600);
    assert.notEqual(before.width, moved.width);
    assert.notEqual(before.left, moved.left);
    // a point at card x=0 now sits at image x=170
    near(cardPointToImage(0, 0, { ...outer, l: 170 }).x, 170);
});

test('outerRectOf guards against degenerate or missing guides', () => {
    assert.equal(outerRectOf(null), null);
    assert.equal(outerRectOf({ outer: { l: 10, r: 10, t: 0, b: 100 }, inner: { l: 0, r: 0, t: 0, b: 0 } }), null);
    assert.deepEqual(outerRectOf({ outer, inner: { l: 170, r: 1030, t: 190, b: 1410 } }), outer);
});

test('clampPhotoOpacity keeps the value between 0 and 1 and defaults sensibly', () => {
    assert.equal(clampPhotoOpacity(0.6), 0.6);
    assert.equal(clampPhotoOpacity(1.5), 1);
    assert.equal(clampPhotoOpacity(-1), 0);
    assert.equal(clampPhotoOpacity(Number.NaN), 0.7);
});

import { EXAMPLE_ZONES, zoneCropStyle } from './mapper-photo';
import { outerRectOf as outerOf } from './mapper-photo';

test('zone crop: whole-card window equals the plain placement', () => {
    const outer = { l: 150, r: 1050, t: 170, b: 1430 };
    const full = zoneCropStyle(outer, 1200, 1600, EXAMPLE_ZONES.card);
    assert.ok(Math.abs(full.width - (1200 / 900) * 100) < 1e-9);
    assert.ok(Math.abs(full.left - (-150 / 900) * 100) < 1e-9);
    assert.ok(Math.abs(full.top - (-170 / 1260) * 100) < 1e-9);
});

test('zone crop: the top-right corner window maps to the right edge and top of the preview', () => {
    const outer = { l: 150, r: 1050, t: 170, b: 1430 };
    const w = EXAMPLE_ZONES.corner;
    const s = zoneCropStyle(outer, 1200, 1600, w);
    // Card point (u, v) in the preview: left + (outer.l + u*cw)/W*width
    const at = (u: number, v: number) => ({
        x: s.left + ((outer.l + u * (outer.r - outer.l)) / 1200) * s.width,
        y: s.top + ((outer.t + v * (outer.b - outer.t)) / 1600) * s.height,
    });
    assert.ok(Math.abs(at(w.u0, w.v0).x) < 1e-9 && Math.abs(at(w.u0, w.v0).y) < 1e-9, 'window top-left at preview origin');
    assert.ok(Math.abs(at(w.u1, w.v1).x - 100) < 1e-9 && Math.abs(at(w.u1, w.v1).y - 100) < 1e-9, 'window bottom-right at preview 100%');
    assert.equal(outerOf(null), null);
});
