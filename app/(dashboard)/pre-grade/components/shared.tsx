import type { ReactNode } from 'react';

export const inputClass =
    'w-full bg-gray-800 text-white text-sm rounded-lg px-3 py-2 border border-gray-700 placeholder-gray-600 focus:outline-none focus:border-gray-500';

export const labelClass = 'block text-[11px] font-medium uppercase tracking-wide text-gray-500 mb-1';

export function gradeBg(grade: number): string {
    if (grade >= 10) return 'bg-emerald-600';
    if (grade === 9) return 'bg-blue-600';
    if (grade >= 7) return 'bg-amber-500';
    return 'bg-red-600';
}

export function gradeText(grade: number): string {
    if (grade >= 10) return 'text-emerald-400';
    if (grade === 9) return 'text-blue-400';
    if (grade >= 7) return 'text-amber-400';
    return 'text-red-400';
}

export function capLabel(grade: number): string {
    return grade <= 5 ? '≤5' : String(grade);
}

export function Section({
    title,
    aside,
    children,
}: {
    title: string;
    aside?: ReactNode;
    children: ReactNode;
}) {
    return (
        <section className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
            <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-gray-800">
                <h3 className="text-sm font-semibold text-white">{title}</h3>
                {aside}
            </div>
            <div className="p-4 space-y-4">{children}</div>
        </section>
    );
}

export function Chip({ active, tone = 'green', onClick, children, title }: {
    active: boolean;
    tone?: 'green' | 'amber' | 'red';
    onClick: () => void;
    children: ReactNode;
    title?: string;
}) {
    const on = {
        green: 'bg-green-500/15 text-green-300 border-green-500/50',
        amber: 'bg-amber-500/15 text-amber-300 border-amber-500/50',
        red: 'bg-red-500/15 text-red-300 border-red-500/50',
    }[tone];
    return (
        <button
            type="button"
            title={title}
            onClick={onClick}
            aria-pressed={active}
            className={`px-3 py-1.5 rounded-lg text-xs border transition ${active ? on : 'bg-gray-800 text-gray-400 border-gray-700 hover:text-gray-200 hover:border-gray-600'}`}
        >
            {children}
        </button>
    );
}
