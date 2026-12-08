/**
 * Press-and-hold for the rotate step buttons. Pure logic with injectable timers, so it can be unit tested.
 * A press does one step at once; if it is still held after `delayMs` the step repeats every `intervalMs`.
 * Release, cancel or leaving the button stops it. One step per press when tapped.
 */
export interface HoldOptions {
    /** Time held before repeating starts. */
    delayMs?: number;
    /** Time between repeats. */
    intervalMs?: number;
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (id: unknown) => void;
}

export interface HoldRepeater {
    /** Pointer went down on the button (one step now, then repeating after the delay). */
    press(): void;
    /** Pointer up, cancel, or left the button. */
    release(): void;
    /** Keyboard activation (Enter/Space) or an assistive click: exactly one step, no repeat. */
    tap(): void;
    isHeld(): boolean;
}

export const HOLD_DELAY_MS = 400;
export const HOLD_INTERVAL_MS = 110;

export function createHoldRepeater(step: () => void, opts: HoldOptions = {}): HoldRepeater {
    const delay = opts.delayMs ?? HOLD_DELAY_MS;
    const interval = opts.intervalMs ?? HOLD_INTERVAL_MS;
    const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    const clearTimer = opts.clearTimer ?? (id => clearTimeout(id as ReturnType<typeof setTimeout>));
    let timer: unknown = null;
    let held = false;

    const stop = () => {
        held = false;
        if (timer !== null) { clearTimer(timer); timer = null; }
    };
    const repeat = () => {
        if (!held) return;
        step();
        timer = setTimer(repeat, interval);
    };
    return {
        press() {
            stop();
            held = true;
            step();
            timer = setTimer(() => { timer = null; repeat(); }, delay);
        },
        release: stop,
        tap() {
            stop();
            step();
        },
        isHeld: () => held,
    };
}
