import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    CARD_H,
    CARD_W,
    cardPctToScreen,
    isTap,
    mapperFitView,
    mapperPanBy,
    mapperPinch,
    mapperResizeView,
    mapperZoomAt,
    screenToCardPct,
    zoomMultiple,
} from './mapper-zoom';

const VW = 300, VH = 420; // 2.5:3.5 viewport

const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

test('fit view fills the 2.5/3.5 viewport exactly', () => {
    const v = mapperFitView(VW, VH);
    near(v.s, VW / CARD_W);
    near(CARD_H * v.s, VH);
    near(v.tx, 0);
    near(v.ty, 0);
    near(zoomMultiple(v, VW, VH), 1);
});

test('at fit, a click maps to the same percent as the old handler', () => {
    const v = mapperFitView(VW, VH);
    assert.deepEqual(screenToCardPct(90, 294, v), { x: 30, y: 70 });
    assert.deepEqual(screenToCardPct(0, 0, v), { x: 2, y: 2 }); // clamped like before
});

test('zoom around the cursor keeps the card point under the cursor fixed', () => {
    const v0 = mapperFitView(VW, VH);
    const cursor: [number, number] = [210, 120];
    const before = screenToCardPct(...cursor, v0)!;
    const v1 = mapperZoomAt(v0, 2.5, ...cursor, VW, VH);
    near(zoomMultiple(v1, VW, VH), 2.5);
    const after = screenToCardPct(...cursor, v1)!;
    assert.deepEqual(after, before);
});

test('pin placement under zoom: screen -> card % -> screen round-trips at several zooms and pans', () => {
    let v = mapperFitView(VW, VH);
    v = mapperZoomAt(v, 3, 150, 210, VW, VH);
    v = mapperPanBy(v, -80, 40, VW, VH);
    for (const [x, y] of [[10, 10], [50, 50], [90, 30], [33, 77]]) {
        const s = cardPctToScreen(x, y, v);
        assert.deepEqual(screenToCardPct(s.x, s.y, v), { x, y });
    }
    // A zoomed click: the cursor at 3x over the centre must still be the centre.
    const v3 = mapperZoomAt(mapperFitView(VW, VH), 3, VW / 2, VH / 2, VW, VH);
    assert.deepEqual(screenToCardPct(VW / 2, VH / 2, v3), { x: 50, y: 50 });
});

test('clicks outside the card (letterbox after panning) do not produce a pin', () => {
    let v = mapperFitView(VW, VH);
    v = mapperZoomAt(v, 2, 0, 0, VW, VH);
    v = mapperPanBy(v, 500, 500, VW, VH); // clamped: card can only move by the pad
    const tl = cardPctToScreen(0, 0, v);
    if (tl.x > 1 && tl.y > 1) assert.equal(screenToCardPct(0, 0, v), null);
});

test('pinch zooms about the fingers midpoint and two-finger move pans', () => {
    const v0 = mapperFitView(VW, VH);
    const start = [[100, 200], [200, 200]] as const;
    const spread = [[50, 200], [250, 200]] as const;
    const v1 = mapperPinch(v0, start, spread, VW, VH);
    near(zoomMultiple(v1, VW, VH), 2);
    const mid = { x: 50, y: (200 / 420) * 100 }; // unrounded card point under the midpoint
    const moved = [[80, 230], [280, 230]] as const;
    const v2 = mapperPinch(v0, start, moved, VW, VH);
    near(zoomMultiple(v2, VW, VH), 2);
    const p = cardPctToScreen(mid.x, mid.y, v2);
    near(p.x, 180, 1.5);
    near(p.y, 230, 1.5);
});

test('zoom is limited to fit on the low side', () => {
    const v0 = mapperFitView(VW, VH);
    const v = mapperZoomAt(v0, 0.2, 10, 10, VW, VH);
    near(zoomMultiple(v, VW, VH), 1);
});

test('resize keeps the zoom multiple and the centred card point', () => {
    let v = mapperZoomAt(mapperFitView(VW, VH), 2, 200, 100, VW, VH);
    v = mapperPanBy(v, -20, 30, VW, VH);
    const centreBefore = screenToCardPct(VW / 2, VH / 2, v)!;
    const v2 = mapperResizeView(v, VW, VH, 200, 280);
    near(zoomMultiple(v2, 200, 280), 2, 1e-9);
    const centreAfter = screenToCardPct(100, 140, v2)!;
    assert.ok(Math.abs(centreAfter.x - centreBefore.x) <= 1 && Math.abs(centreAfter.y - centreBefore.y) <= 1);
});

test('a press that moved, or involved two fingers, is not a tap', () => {
    assert.equal(isTap(0, 1), true);
    assert.equal(isTap(5, 1), true);
    assert.equal(isTap(7, 1), false);
    assert.equal(isTap(0, 2), false);
});
