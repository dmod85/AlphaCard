import assert from 'node:assert/strict';
import test from 'node:test';
import { createHoldRepeater } from './rotate-hold';

/** Fake clock: timers fire in order when time is advanced. */
function fakeClock() {
    let now = 0, seq = 0;
    const timers = new Map<number, { at: number; fn: () => void }>();
    return {
        setTimer: (fn: () => void, ms: number) => { const id = ++seq; timers.set(id, { at: now + ms, fn }); return id; },
        clearTimer: (id: unknown) => { timers.delete(id as number); },
        advance(ms: number) {
            const end = now + ms;
            for (;;) {
                let next: [number, { at: number; fn: () => void }] | null = null;
                for (const e of Array.from(timers)) if (e[1].at <= end && (!next || e[1].at < next[1].at)) next = e;
                if (!next) break;
                now = next[1].at;
                timers.delete(next[0]);
                next[1].fn();
            }
            now = end;
        },
        pending: () => timers.size,
    };
}

function setup() {
    const clock = fakeClock();
    let steps = 0;
    const hold = createHoldRepeater(() => { steps++; }, { delayMs: 400, intervalMs: 100, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
    return { clock, hold, steps: () => steps };
}

test('a tap: one step on press, none after release', () => {
    const t = setup();
    t.hold.press();
    assert.equal(t.steps(), 1);
    t.clock.advance(200);
    t.hold.release();
    t.clock.advance(5000);
    assert.equal(t.steps(), 1);
    assert.equal(t.clock.pending(), 0);
});

test('holding: one step at once, then repeats after the delay at the interval', () => {
    const t = setup();
    t.hold.press();
    t.clock.advance(399);
    assert.equal(t.steps(), 1);
    t.clock.advance(1);      // 400 ms: first repeat
    assert.equal(t.steps(), 2);
    t.clock.advance(100);
    assert.equal(t.steps(), 3);
    t.clock.advance(1000);   // 10 more
    assert.equal(t.steps(), 13);
    t.hold.release();
    t.clock.advance(5000);
    assert.equal(t.steps(), 13);
    assert.equal(t.hold.isHeld(), false);
});

test('release, cancel and leaving all stop the repeat (they all call release)', () => {
    for (const _ of ['up', 'cancel', 'leave']) {
        const t = setup();
        t.hold.press();
        t.clock.advance(650);
        const before = t.steps();
        t.hold.release();
        t.clock.advance(3000);
        assert.equal(t.steps(), before);
    }
});

test('keyboard activation is exactly one step and never starts repeating', () => {
    const t = setup();
    t.hold.tap();
    t.clock.advance(5000);
    assert.equal(t.steps(), 1);
    assert.equal(t.clock.pending(), 0);
});

test('a second press while held restarts cleanly (no doubled timers)', () => {
    const t = setup();
    t.hold.press();
    t.hold.press();
    assert.equal(t.steps(), 2);
    assert.equal(t.clock.pending(), 1);
    t.clock.advance(400);
    assert.equal(t.steps(), 3);
});
