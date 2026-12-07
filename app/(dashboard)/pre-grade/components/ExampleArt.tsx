'use client';

import type { Illustration } from '../../../lib/pre-grade-examples';

// Simple in-code illustrations of grading examples (magnified corner / edge / surface, centering diagram).
// Hand-drawn SVG shapes only; no photos from PSA or anywhere else.

const BORDER = '#f5e6b8';
const ART = '#3b82f6';
const WHITE = '#ffffff';

function CardFrame({ children }: { children?: React.ReactNode }) {
    return (
        <svg viewBox="0 0 100 140" className="w-full h-auto block" aria-hidden="true">
            <rect x="1" y="1" width="98" height="138" rx="5" fill={BORDER} stroke="#d4c48e" />
            <rect x="11" y="13" width="78" height="114" fill={ART} />
            <circle cx="50" cy="55" r="18" fill="#93c5fd" opacity="0.8" />
            <rect x="20" y="95" width="60" height="6" rx="2" fill="#bfdbfe" opacity="0.8" />
            {children}
        </svg>
    );
}

function Magnifier({ children }: { children?: React.ReactNode }) {
    // Corner magnified: card corner tip at top-left, clipped to a rounded square.
    return (
        <svg viewBox="0 0 100 100" className="w-full h-auto block" aria-hidden="true">
            <rect x="0.5" y="0.5" width="99" height="99" rx="8" fill="#111827" stroke="#374151" />
            {children}
        </svg>
    );
}

function CornerArt({ state, count = 1 }: { state: 'sharp' | 'micro' | 'white' | 'ding'; count?: number }) {
    const id = `corner-clip-${state}-${count}`;
    return (
        <Magnifier>
            <defs>
                <clipPath id={id}><rect x="0" y="0" width="100" height="100" rx="8" /></clipPath>
                <pattern id={`${id}-out`} width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                    <rect width="8" height="8" fill="#111827" />
                    <line x1="0" y1="0" x2="0" y2="8" stroke="#1f2937" strokeWidth="3" />
                </pattern>
            </defs>
            <g clipPath={`url(#${id})`}>
                <rect x="0" y="0" width="100" height="100" fill={`url(#${id}-out)`} />
                {count >= 2 ? (
                    // Two corners side by side (top-left and top-right of the card).
                    <>
                        <path d="M6 30 Q6 6 30 6 L48 6 L48 104 L6 104 Z" fill={BORDER} />
                        <path d="M18 42 Q18 20 40 20 L48 20 L48 104 L18 104 Z" fill={ART} />
                        <path d="M52 6 L70 6 Q94 6 94 30 L94 104 L52 104 Z" fill={BORDER} />
                        <path d="M52 20 L60 20 Q82 20 82 42 L82 104 L52 104 Z" fill={ART} />
                        <path d="M6 24 Q6 6 24 6 L18 12 Q12 12 12 18 Z" fill={WHITE} stroke="#d1d5db" strokeWidth="0.6" />
                        <path d="M76 6 Q94 6 94 24 L88 18 Q88 12 82 12 Z" fill={WHITE} stroke="#d1d5db" strokeWidth="0.6" />
                    </>
                ) : (
                    <>
                        <path d="M8 32 Q8 8 32 8 L104 8 L104 104 L8 104 Z" fill={BORDER} />
                        <path d="M22 46 Q22 22 46 22 L104 22 L104 104 L22 104 Z" fill={ART} />
                        {state === 'micro' && <circle cx="13" cy="13" r="3" fill={WHITE} stroke="#d1d5db" strokeWidth="0.6" />}
                        {state === 'white' && (
                            <>
                                <path d="M8 28 Q8 8 28 8 L20 15 Q15 15 15 20 Z" fill={WHITE} stroke="#d1d5db" strokeWidth="0.6" />
                                <circle cx="8" cy="8" r="14" fill="none" stroke="#f97316" strokeWidth="1.2" strokeDasharray="3 2" />
                            </>
                        )}
                        {state === 'ding' && (
                            <>
                                <path d="M8 30 Q8 8 30 8 L24 15 Q17 13 14 21 L18 25 L11 28 L13 32 L8 32 Z" fill="#374151" opacity="0.85" />
                                <path d="M8 28 Q8 8 28 8 L21 15 Q15 15 15 21 Z" fill={WHITE} opacity="0.9" />
                                <path d="M12 10 L36 34" stroke="#6b7280" strokeWidth="1.6" />
                                <path d="M9 18 L40 28" stroke="#6b7280" strokeWidth="1.3" />
                                <path d="M18 9 L26 38" stroke="#6b7280" strokeWidth="1.1" />
                            </>
                        )}
                    </>
                )}
            </g>
        </Magnifier>
    );
}

function EdgeArt({ state, count = 1 }: { state: 'pass' | 'minor' | 'fail'; count?: number }) {
    return (
        <Magnifier>
            <rect x="0" y="30" width="100" height="70" fill={ART} />
            <rect x="0" y="0" width="100" height="30" fill={BORDER} />
            {state === 'pass' && <line x1="0" y1="0.75" x2="100" y2="0.75" stroke="#e5e7eb" strokeWidth="1.5" />}
            {state === 'minor' && (
                <path d="M0 1 L6 2.5 L12 1 L18 2.8 L24 1 L30 2.5 L36 1 L42 2.8 L48 1 L54 2.5 L60 1 L66 2.8 L72 1 L78 2.5 L84 1 L90 2.8 L96 1 L100 2.5"
                    fill="none" stroke="#e5e7eb" strokeWidth="2" strokeDasharray="1 1" />
            )}
            {state === 'fail' && (
                <>
                    <path d="M22 0 L26 7 L30 3 L34 8 L38 0 Z" fill="#111827" />
                    <path d="M22 0 L26 6 L30 3 L34 7 L38 0" fill="none" stroke={WHITE} strokeWidth="1.5" />
                    {count >= 2 && (
                        <>
                            <path d="M62 0 L66 8 L70 3 L74 7 L78 0 Z" fill="#111827" />
                            <path d="M62 0 L66 7 L70 3 L74 6 L78 0" fill="none" stroke={WHITE} strokeWidth="1.5" />
                        </>
                    )}
                    <rect x="0" y="0" width="6" height="3" fill={WHITE} opacity="0.8" />
                </>
            )}
            <text x="4" y="95" fontSize="8" fill="#dbeafe" opacity="0.7">edge, magnified</text>
        </Magnifier>
    );
}

function SurfaceArt({ flaw }: { flaw: string }) {
    return (
        <Magnifier>
            <rect x="0" y="0" width="100" height="100" rx="8" fill={ART} />
            <circle cx="40" cy="45" r="26" fill="#60a5fa" opacity="0.5" />
            {flaw === 'hairline' && <path d="M20 70 Q45 40 80 25" fill="none" stroke="#e0f2fe" strokeWidth="0.6" opacity="0.8" />}
            {flaw === 'scratch' && <path d="M15 75 Q45 45 88 20" fill="none" stroke="#f8fafc" strokeWidth="1.8" />}
            {flaw === 'deep' && (
                <>
                    <path d="M12 80 Q45 45 90 18" fill="none" stroke="#0f172a" strokeWidth="3" opacity="0.8" />
                    <path d="M12 80 Q45 45 90 18" fill="none" stroke="#f8fafc" strokeWidth="1" />
                </>
            )}
            {flaw === 'printline' && <line x1="60" y1="0" x2="60" y2="100" stroke="#1e3a8a" strokeWidth="1.2" />}
            {flaw === 'crease' && (
                <>
                    <path d="M8 30 Q50 55 92 40" fill="none" stroke="#f8fafc" strokeWidth="2" />
                    <path d="M8 34 Q50 59 92 44" fill="none" stroke="#1e3a8a" strokeWidth="1.2" opacity="0.8" />
                </>
            )}
            {flaw === 'dent' && <ellipse cx="50" cy="50" rx="10" ry="7" fill="#1e40af" opacity="0.7" />}
        </Magnifier>
    );
}

function CenteringArt({ frontLR, frontTB }: { frontLR: number; frontTB: number }) {
    // Border widths in viewBox units proportional to the ratio, total 18 units per axis.
    const totalX = 18;
    const left = (totalX * frontLR) / 100;
    const right = totalX - left;
    const totalY = 18;
    const top = (totalY * frontTB) / 100;
    const bottom = totalY - top;
    const x0 = 6 + left;
    const y0 = 6 + top;
    return (
        <svg viewBox="0 0 130 190" className="w-full h-auto block" aria-hidden="true">
            <rect x="6" y="6" width="118" height="158" rx="5" fill={BORDER} stroke="#d4c48e" />
            <rect x={x0} y={y0} width={118 - left - right} height={158 - top - bottom} fill={ART} />
            <circle cx={x0 + (118 - left - right) / 2} cy={y0 + 45} r="16" fill="#93c5fd" opacity="0.8" />
            {/* left/right border width dimension lines under the card, labelled with the ratio */}
            {(() => {
                const xr = x0 + 118 - left - right;
                const y = 170;
                const tick = (x: number) => <line key={x} x1={x} y1={y - 4} x2={x} y2={y + 4} stroke="#fb923c" strokeWidth="1.5" />;
                return (
                    <g fontSize="11" fontWeight="bold" fill="#fdba74" textAnchor="middle">
                        <line x1="6" y1={y} x2={x0} y2={y} stroke="#fb923c" strokeWidth="1.5" />
                        <line x1={xr} y1={y} x2="124" y2={y} stroke="#fb923c" strokeWidth="1.5" />
                        {[6, x0, xr, 124].map(tick)}
                        <text x={(6 + x0) / 2} y={y + 15}>{frontLR}</text>
                        <text x={(xr + 124) / 2} y={y + 15}>{100 - frontLR}</text>
                    </g>
                );
            })()}
        </svg>
    );
}

function PrintArt({ state }: { state: 'pass' | 'minor' | 'fail' }) {
    const blur = state === 'minor' ? 0.8 : state === 'fail' ? 1.8 : 0;
    return (
        <Magnifier>
            <defs>
                <filter id={`print-blur-${state}`}><feGaussianBlur stdDeviation={blur} /></filter>
            </defs>
            <g filter={`url(#print-blur-${state})`}>
                <rect x="10" y="10" width="80" height="80" fill="#60a5fa" />
                <circle cx="50" cy="45" r="20" fill="#fde68a" />
                <rect x="20" y="74" width="60" height="8" fill="#1e3a8a" />
            </g>
            {state === 'fail' && (
                <>
                    <circle cx="53" cy="47" r="20" fill="#f43f5e" opacity="0.35" />
                    <circle cx="47" cy="43" r="20" fill="#22d3ee" opacity="0.35" />
                </>
            )}
        </Magnifier>
    );
}

export default function ExampleArt({ art }: { art: Illustration }) {
    switch (art.kind) {
        case 'centering':
            return <CenteringArt frontLR={art.frontLR} frontTB={art.frontTB} />;
        case 'corner':
            return <CornerArt state={art.state} count={art.count} />;
        case 'edge':
            return <EdgeArt state={art.state} count={art.count} />;
        case 'surface':
            return <SurfaceArt flaw={art.flaw} />;
        case 'print':
            return <PrintArt state={art.state} />;
    }
}

export { CardFrame };
