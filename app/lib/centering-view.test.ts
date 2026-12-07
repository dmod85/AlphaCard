import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    clampView,
    fitView,
    guideToScreen,
    hitGuide,
    pinchView,
    screenToGuide,
    screenToImage,
    viewLimits,
    zoomAt,
} from './centering-view';
import type { Guides } from './centering-detect';

const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `expected ${b}, got ${a}`);

test('fitView centres the whole image in the viewport', () => {
    const v = fitView(400, 560, 300, 300);
    near(v.s, 300 / 560);
    near(v.ty, 0);
    near(v.tx, (300 - 400 * v.s) / 2);
});

test('zoomAt keeps the image point under the cursor fixed', () => {
    const lim = viewLimits(400, 560, 300, 300);
    const v0 = fitView(400, 560, 300, 300);
    const before = screenToImage(150, 100, v0);
    const v1 = zoomAt(v0, v0.s * 3, 150, 100, lim, 400, 560, 300, 300);
    const after = screenToImage(150, 100, v1);
    near(after.x, before.x, 1e-6);
    near(after.y, before.y, 1e-6);
});

test('zoomAt is limited to fit..max', () => {
    const lim = viewLimits(400, 560, 300, 300);
    const v0 = fitView(400, 560, 300, 300);
    assert.equal(zoomAt(v0, 0.0001, 0, 0, lim, 400, 560, 300, 300).s, lim.min);
    assert.equal(zoomAt(v0, 1000, 0, 0, lim, 400, 560, 300, 300).s, lim.max);
    assert.ok(lim.max >= lim.min * 8);
});

test('clampView stops the zoomed image from being dragged away', () => {
    const v = clampView({ s: 2, tx: 5000, ty: -5000 }, 400, 560, 300, 300);
    assert.ok(v.tx <= 300 * 0.1 + 1e-9);
    assert.ok(v.ty >= 300 - 560 * 2 - 300 * 0.1 - 1e-9);
});

test('pinchView zooms by finger distance around the midpoint', () => {
    const lim = viewLimits(400, 560, 300, 300);
    const v0 = { s: 1, tx: -50, ty: -100 };
    const v1 = pinchView(v0, [[100, 100], [200, 100]], [[50, 100], [250, 100]], lim, 400, 560, 300, 300);
    near(v1.s, 2);
    const p0 = screenToImage(150, 100, v0), p1 = screenToImage(150, 100, v1);
    near(p0.x, p1.x);
    near(p0.y, p1.y);
});

const guides: Guides = { outer: { l: 40, r: 360, t: 30, b: 530 }, inner: { l: 60, r: 330, t: 55, b: 505 } };

test('guideToScreen / screenToGuide round-trip for vertical and horizontal guides', () => {
    const v = { s: 0.5, tx: 10, ty: 20 };
    near(guideToScreen('innerR', guides, v), 330 * 0.5 + 10);
    near(guideToScreen('outerB', guides, v), 530 * 0.5 + 20);
    near(screenToGuide('innerR', guideToScreen('innerR', guides, v), v), 330);
    near(screenToGuide('outerT', guideToScreen('outerT', guides, v), v), 30);
});

test('hitGuide picks the nearest guide within the touch radius, preferring inner on ties', () => {
    const v = { s: 1, tx: 0, ty: 0 };
    assert.equal(hitGuide(61, 300, guides, v, 12), 'innerL');
    assert.equal(hitGuide(41, 300, guides, v, 12), 'outerL');
    assert.equal(hitGuide(200, 54, guides, v, 12), 'innerT');
    assert.equal(hitGuide(200, 300, guides, v, 12), null);
    // equal distance to outerL (40) and innerL (60) -> inner wins
    assert.equal(hitGuide(50, 300, guides, v, 12), 'innerL');
});
