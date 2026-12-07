'use client';

import { useEffect } from 'react';

// The centering numbers mirror the cutoffs in app/lib/pre-grade.ts (evaluateCentering).
const CENTERING_ROWS = [
    ['PSA 10 (Gem Mint)', '55/45 or better*', '75/25 or better'],
    ['PSA 9 (Mint)', '60/40 or better', '90/10 or better'],
    ['PSA 8 (NM-MT)', '65/35 or better', 'Worse than 90/10 (caps here)'],
    ['PSA 7 (NM)', '70/30 or better', '—'],
    ['PSA 6 (EX-MT)', '75/25 or better', '—'],
    ['PSA 5 (EX)', '80/20 or better', '—'],
];

export default function ReferenceModal({ onClose }: { onClose: () => void }) {
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    return (
        <div
            className="fixed inset-0 z-[60] bg-black/70 flex items-center justify-center p-4"
            onClick={e => { if (e.target === e.currentTarget) onClose(); }}
            role="dialog"
            aria-modal="true"
            aria-label="PSA modern grading reference"
        >
            <div className="bg-gray-900 border border-gray-800 rounded-xl w-full max-w-2xl max-h-[85vh] overflow-y-auto">
                <div className="flex items-center justify-between px-5 py-3 border-b border-gray-800 sticky top-0 bg-gray-900">
                    <h3 className="text-sm font-semibold text-white">PSA Modern Grading Reference</h3>
                    <button type="button" onClick={onClose} className="text-gray-400 hover:text-white text-sm">Close ✕</button>
                </div>
                <div className="p-5 space-y-5 text-sm text-gray-300">
                    <div>
                        <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-2">1. Centering cutoffs (worst axis)</h4>
                        <div className="overflow-x-auto rounded-lg border border-gray-800">
                            <table className="w-full text-xs">
                                <thead className="bg-gray-800/60 text-gray-400">
                                    <tr>
                                        <th className="text-left px-3 py-2 font-medium">Grade</th>
                                        <th className="text-left px-3 py-2 font-medium">Front worst axis</th>
                                        <th className="text-left px-3 py-2 font-medium">Back worst axis</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-800">
                                    {CENTERING_ROWS.map(r => (
                                        <tr key={r[0]}>
                                            <td className="px-3 py-2 font-medium text-white">{r[0]}</td>
                                            <td className="px-3 py-2 font-mono">{r[1]}</td>
                                            <td className="px-3 py-2 font-mono">{r[2]}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        <p className="text-xs text-gray-500 mt-2">
                            *54/46–55/45 on the front (or 72–75 on the back) is borderline and uses your single PSA 10 grace point.
                            Worse than 80/20 on the front caps at PSA 4. A back worse than 90/10 caps at PSA 8; it never drags the grade lower than that.
                        </p>
                    </div>
                    <div>
                        <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-2">2. Structural ceilings (weakest-link rule)</h4>
                        <ul className="list-disc pl-5 space-y-1.5 text-xs leading-relaxed">
                            <li><strong className="text-white">Authenticity / trimming / altered surface:</strong> no-grade (N1–N9). Do not submit.</li>
                            <li><strong className="text-white">Crease, true cut (fiber break) or telegraphed bump:</strong> hard PSA 5–6 ceiling.</li>
                            <li><strong className="text-white">Front pen-tip dimple with missing color:</strong> PSA 6–7 on chrome, PSA 5–6 on paper.</li>
                            <li><strong className="text-white">Corners (10x loupe):</strong> 1 micro-touch = max PSA 9; 1 white touch = max PSA 8; 2+ micro-touches = max PSA 8; 2 or more white touches = max PSA 7 (3+ stay at 7); dinged or bent = PSA 6.</li>
                            <li><strong className="text-white">PSA 10 grace point:</strong> allows one trivial flaw (for example a minimal indirect-only back hairline or a pinpoint back chrome dimple). Two stack and drop the card to a PSA 9.</li>
                            <li><strong className="text-white">No 9.5:</strong> PSA skips half-grades on modern cards, so a borderline 10 is priced as a 9 first.</li>
                        </ul>
                    </div>
                </div>
            </div>
        </div>
    );
}
