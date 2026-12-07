import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EXAMPLE_TOPICS, examplesFor } from './pre-grade-examples';

const caps = (topic: Parameters<typeof examplesFor>[0]) => Object.fromEntries(examplesFor(topic).map(e => [e.id, e.cap]));

test('every topic has a PSA 10 example first and at least two steps down', () => {
    assert.deepEqual(EXAMPLE_TOPICS.map(t => t.id), ['centering', 'corners', 'edges', 'surface', 'print']);
    for (const t of EXAMPLE_TOPICS) {
        const ex = examplesFor(t.id);
        assert.ok(ex.length >= 3, t.id);
        assert.equal(ex[0].cap, 10, `${t.id} first example is a 10`);
        assert.ok(ex.some(e => e.cap < 10), `${t.id} has a not-a-10 example`);
    }
});

test('corner captions match the stricter caps as merged', () => {
    assert.deepEqual(caps('corners'), { 'k-sharp': 10, 'k-micro': 9, 'k-white': 8, 'k-two-white': 7, 'k-ding': 6 });
});

test('edge captions match the engine', () => {
    assert.deepEqual(caps('edges'), { 'e-clean': 10, 'e-minor': 10, 'e-fail': 8, 'e-two-fail': 7 });
    assert.equal(examplesFor('edges').find(e => e.id === 'e-minor')!.grace, true);
});

test('centering captions match the front cutoffs (55 = 10 borderline, 60 = 9, 65 = 8, 70 = 7)', () => {
    assert.deepEqual(caps('centering'), { 'c-50': 10, 'c-55': 10, 'c-60': 9, 'c-65': 8, 'c-70': 7 });
});

test('surface and print captions match the engine', () => {
    const s = caps('surface');
    assert.equal(s['s-clean'], 10);
    assert.equal(s['s-back-hairline'], 10);
    assert.equal(examplesFor('surface').find(e => e.id === 's-back-hairline')!.grace, true);
    assert.equal(s['s-front-hairline'], 9);
    assert.equal(s['s-scratch'], 8);
    assert.equal(s['s-deep'], 5);
    assert.equal(s['s-crease'], 6);
    assert.deepEqual(caps('print'), { 'p-pass': 10, 'p-minor': 10, 'p-fail': 8 });
});

test('captions state the cap they were computed with', () => {
    for (const t of EXAMPLE_TOPICS) for (const e of examplesFor(t.id)) {
        if (/caps? [a-z ]*PSA (\d+)/.test(e.caption)) {
            const n = Number(/PSA (\d+)/.exec(e.caption)![1]);
            assert.equal(n, e.cap, `${e.id}: caption says ${n}, engine says ${e.cap}`);
        }
    }
});
