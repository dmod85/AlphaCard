'use client';

/**
 * The rotate buttons shared by the centering tool and the flaw mapper:
 *   [↺ Left] angle [↻ Right]   [↺ 0.1] [↻ 0.1]   [↺ 90°] [↻ 90°]   [Reset]
 * Left / Right step 0.25° (Shift-click: 0.1°). The small pair steps 0.1°, and works on touch.
 * Holding any step button repeats the step (pointer events, so touch and mouse both work).
 */
import { useEffect, useRef, type PointerEvent as ReactPointerEvent, type MouseEvent as ReactMouseEvent } from 'react';
import {
    STEP_FINE_H,
    STEP_MAIN_H,
    STEP_QUARTER_H,
    formatHundredths,
    type RotateAction,
} from '@/app/lib/photo-rotate';
import { createHoldRepeater } from '@/app/lib/rotate-hold';

type Variant = 'centering' | 'mapper';

const STYLE: Record<Variant, { btn: string; fine: string; angle: string }> = {
    centering: {
        btn: 'px-2.5 py-1.5 rounded-lg text-xs border border-gray-700 bg-gray-800 text-gray-300 hover:text-white',
        fine: 'px-1.5 py-1.5 rounded-lg text-[11px] border border-gray-700/70 bg-gray-800/70 text-gray-400 hover:text-white',
        angle: 'text-xs',
    },
    mapper: {
        btn: 'rounded-md border border-gray-700 bg-gray-800 px-2 py-1 text-gray-300 hover:text-white',
        fine: 'rounded-md border border-gray-700/70 bg-gray-800/70 px-1.5 py-1 text-[11px] text-gray-400 hover:text-white',
        angle: '',
    },
};

const HOLD_STYLE = { touchAction: 'none', WebkitUserSelect: 'none', userSelect: 'none', WebkitTouchCallout: 'none' } as const;

interface StepButtonProps {
    stepH: number;
    /** Also use the fine step when Shift is held (desktop). */
    shiftFine?: boolean;
    onRotate: (a: RotateAction) => void;
    className: string;
    label: string;
    title: string;
    testId: string;
    children: React.ReactNode;
}

function StepButton({ stepH, shiftFine, onRotate, className, label, title, testId, children }: StepButtonProps) {
    const latest = useRef({ stepH, shiftFine, onRotate });
    latest.current = { stepH, shiftFine, onRotate };
    const fine = useRef(false);
    const hold = useRef<ReturnType<typeof createHoldRepeater> | null>(null);
    if (!hold.current) {
        hold.current = createHoldRepeater(() => {
            const { stepH: s, onRotate: go } = latest.current;
            go({ stepH: fine.current ? Math.sign(s) * STEP_FINE_H : s });
        });
    }
    // Leaving the page / unmounting mid-hold must not leave a timer running.
    useEffect(() => () => hold.current?.release(), []);

    const onPointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        fine.current = !!latest.current.shiftFine && e.shiftKey;
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
        hold.current!.press();
    };
    const stop = () => hold.current!.release();
    // With pointer capture the button keeps receiving moves after the pointer slides off it: stop if it has.
    const onPointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
        if (!hold.current!.isHeld()) return;
        const r = e.currentTarget.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) stop();
    };
    const onClick = (e: ReactMouseEvent<HTMLButtonElement>) => {
        // Keyboard (Enter/Space) and assistive clicks have detail 0; a pointer press already stepped on pointerdown.
        if (e.detail !== 0) return;
        fine.current = !!latest.current.shiftFine && e.shiftKey;
        hold.current!.tap();
    };

    return (
        <button
            type="button"
            className={className}
            style={HOLD_STYLE}
            aria-label={label}
            title={title}
            data-testid={testId}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={stop}
            onPointerCancel={stop}
            // (no onLostPointerCapture: browsers that refuse pointer capture fire it right after pointerdown)
            onPointerLeave={stop}
            onClick={onClick}
            onContextMenu={e => e.preventDefault()}
        >
            {children}
        </button>
    );
}

export interface RotateControlsProps {
    /** Current angle of the shown photo, in integer hundredths of a degree. */
    angleH: number;
    onRotate: (a: RotateAction) => void;
    variant: Variant;
    testId: string;
    /** What is being rotated, for screen readers: "photo" / "card image". */
    noun: string;
    busy?: boolean;
}

export default function RotateControls({ angleH, onRotate, variant, testId, noun, busy }: RotateControlsProps) {
    const s = STYLE[variant];
    return (
        <span className="inline-flex flex-wrap items-center gap-1" data-testid={testId} role="group" aria-label={`Rotate ${noun}`}>
            <StepButton stepH={-STEP_MAIN_H} shiftFine onRotate={onRotate} className={s.btn} testId={`${testId}-left`}
                label={`Rotate ${noun} 0.25° left`} title="Rotate 0.25° counter-clockwise (hold to repeat; Shift for 0.1°)">↺ Left</StepButton>
            <span className={`min-w-[3.25rem] text-center tabular-nums text-gray-200 ${s.angle}`} data-testid={`${testId}-angle`} aria-live="polite" title="Current rotation (clockwise is +)">{formatHundredths(angleH)}</span>
            <StepButton stepH={STEP_MAIN_H} shiftFine onRotate={onRotate} className={s.btn} testId={`${testId}-right`}
                label={`Rotate ${noun} 0.25° right`} title="Rotate 0.25° clockwise (hold to repeat; Shift for 0.1°)">↻ Right</StepButton>
            <StepButton stepH={-STEP_FINE_H} onRotate={onRotate} className={s.fine} testId={`${testId}-fine-left`}
                label={`Rotate ${noun} 0.1° left (fine)`} title="Fine: rotate 0.1° counter-clockwise (hold to repeat)">↺ 0.1</StepButton>
            <StepButton stepH={STEP_FINE_H} onRotate={onRotate} className={s.fine} testId={`${testId}-fine-right`}
                label={`Rotate ${noun} 0.1° right (fine)`} title="Fine: rotate 0.1° clockwise (hold to repeat)">↻ 0.1</StepButton>
            <StepButton stepH={-STEP_QUARTER_H} onRotate={onRotate} className={s.btn} testId={`${testId}-90-left`}
                label={`Rotate ${noun} 90° left`} title="Rotate 90° counter-clockwise">↺ 90°</StepButton>
            <StepButton stepH={STEP_QUARTER_H} onRotate={onRotate} className={s.btn} testId={`${testId}-90-right`}
                label={`Rotate ${noun} 90° right`} title="Rotate 90° clockwise">↻ 90°</StepButton>
            {angleH !== 0 && (
                <button type="button" onClick={() => onRotate('reset')} className={s.btn} data-testid={`${testId}-reset`} title="Back to the uploaded orientation (0°)">Reset</button>
            )}
            {busy && <span className="text-[11px] text-gray-500" aria-hidden="true">…</span>}
        </span>
    );
}
