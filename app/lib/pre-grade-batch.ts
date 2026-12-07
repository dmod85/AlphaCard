/**
 * Batch queue for the pre-grade page: card snapshots saved in the browser (localStorage),
 * summary stats and a CSV export. Pure helpers only; the page owns the actual storage calls.
 */
import type { EvInputs, EvResult, EvVerdict, Evaluation, PreGradeInput, StockId } from './pre-grade';

export const BATCH_STORAGE_KEY = 'alphacard_pregrade_batch_v1';

export type BatchVerdict = 'Submit' | 'Borderline' | 'Sell Raw';

export interface BatchEntry {
    id: number;
    desc: string;
    sku: string;
    stock: StockId;
    ceiling: string;
    worstFront: string;
    flaws: string;
    fee: number;
    netEV: number;
    verdict: BatchVerdict;
}

const STOCKS: StockId[] = ['chromium', 'glossy', 'matte', 'thick'];
const VERDICTS: BatchVerdict[] = ['Submit', 'Borderline', 'Sell Raw'];

export function verdictForBatch(verdict: EvVerdict): BatchVerdict {
    if (verdict === 'strong_submit') return 'Submit';
    if (verdict === 'marginal') return 'Borderline';
    return 'Sell Raw';
}

export function createBatchEntry(args: {
    cardName: string;
    sku: string;
    input: PreGradeInput;
    evaluation: Evaluation;
    money: EvResult;
    evInputs: EvInputs;
    now: number;
}): BatchEntry {
    const { evaluation: ev } = args;
    const limiting = ev.factors.filter(f => f.ceiling < 10 || f.isGrace).map(f => `${f.name}: ${f.detail}`);
    const flaws = ev.killSwitch ? [...ev.killReasons, ...limiting.slice(1)] : limiting;
    const worst = ev.centering.frontWorst;
    return {
        id: args.now,
        desc: args.cardName.trim() || 'Untitled Modern Card',
        sku: args.sku.trim(),
        stock: args.input.stock,
        ceiling: ev.killSwitch ? 'NO-GRADE' : `PSA ${ev.overallCeiling <= 6 ? '5–6' : ev.overallCeiling}`,
        worstFront: `${worst}/${100 - worst}`,
        flaws: flaws.length ? flaws.join('; ') : 'Clean',
        fee: Number.isFinite(args.evInputs.fee) && args.evInputs.fee > 0 ? args.evInputs.fee : 0,
        netEV: Number(args.money.net.toFixed(2)),
        verdict: verdictForBatch(args.money.verdict),
    };
}

export interface BatchSummary {
    total: number;
    submits: number;
    fees: number;
    netEv: number;
}

export function summarizeBatch(entries: BatchEntry[]): BatchSummary {
    const submits = entries.filter(e => e.verdict === 'Submit');
    return {
        total: entries.length,
        submits: submits.length,
        fees: submits.reduce((a, e) => a + e.fee, 0),
        netEv: Number(submits.reduce((a, e) => a + e.netEV, 0).toFixed(2)),
    };
}

/** Quote a text cell; neutralise spreadsheet formulas (=, +, -, @) so imported cells can't execute. */
function csvText(value: string): string {
    const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
    return `"${safe.replace(/"/g, '""')}"`;
}

export function batchToCsv(entries: BatchEntry[]): string {
    const header = ['Card Name', 'SKU', 'Stock', 'Projected Ceiling', 'Worst Front Centering', 'Flaw Summary', 'Net EV ($)', 'Verdict'];
    const rows = entries.map(e =>
        [csvText(e.desc), csvText(e.sku), e.stock, e.ceiling, e.worstFront, csvText(e.flaws), e.netEV.toFixed(2), e.verdict].join(','),
    );
    return [header.join(','), ...rows].join('\n');
}

function isEntry(v: unknown): v is BatchEntry {
    if (typeof v !== 'object' || v === null) return false;
    const e = v as Record<string, unknown>;
    return (
        typeof e.id === 'number' &&
        typeof e.desc === 'string' &&
        typeof e.sku === 'string' &&
        typeof e.stock === 'string' && STOCKS.includes(e.stock as StockId) &&
        typeof e.ceiling === 'string' &&
        typeof e.worstFront === 'string' &&
        typeof e.flaws === 'string' &&
        typeof e.fee === 'number' && Number.isFinite(e.fee) &&
        typeof e.netEV === 'number' && Number.isFinite(e.netEV) &&
        typeof e.verdict === 'string' && VERDICTS.includes(e.verdict as BatchVerdict)
    );
}

export function parseBatch(raw: string | null): BatchEntry[] {
    if (!raw) return [];
    try {
        const parsed: unknown = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter(isEntry) : [];
    } catch {
        return [];
    }
}

export function serializeBatch(entries: BatchEntry[]): string {
    return JSON.stringify(entries);
}
