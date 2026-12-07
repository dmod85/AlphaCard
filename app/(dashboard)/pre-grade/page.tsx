'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    CORNER_KEYS,
    CORNER_STATES,
    EDGE_KEYS,
    EV_VERDICT_LABELS,
    FLAW_TYPE_LABELS,
    PRESETS,
    SIZE_LABELS,
    STOCK_TYPES,
    VISIBILITY_LABELS,
    ZONES,
    createDefaultInput,
    detectZoneFromCoords,
    evaluateCard,
    evaluateEV,
    formatPreGradeReport,
    formatSignedMoney,
    getDefaultCoordsForZone,
    getPreset,
    type CheckLevel,
    type CornerKey,
    type CornerState,
    type EdgeKey,
    type EdgeState,
    type EvInputs,
    type Flaw,
    type FlawSize,
    type FlawType,
    type Preset,
    type PreGradeInput,
    type Side,
    type StockId,
    type Visibility,
    type ZoneId,
} from '../../lib/pre-grade';
import {
    BATCH_STORAGE_KEY,
    batchToCsv,
    createBatchEntry,
    parseBatch,
    serializeBatch,
    type BatchEntry,
} from '../../lib/pre-grade-batch';
import CenteringTool, { type CenteringValues } from './components/CenteringTool';
import BatchQueue from './components/BatchQueue';
import CardCanvas from './components/CardCanvas';
import Dashboard from './components/Dashboard';
import ReferenceModal from './components/ReferenceModal';
import { Chip, Section, capLabel, gradeBg, inputClass, labelClass } from './components/shared';

const DEFAULT_CARD_NAME = '2025 Topps Chrome #100 Refractor';

const DEFAULT_EV = { raw: '50', fee: '25', v10: '160', v9: '65', v8: '35' };
type EvText = typeof DEFAULT_EV;

const PREP_ITEMS = [
    { id: 'wipe', label: 'Wiped with a clean microfiber cloth (dust, lint and fingerprints cleared before the final surface read)' },
    { id: 'sleeve', label: 'Fresh penny sleeve (no tight seams or dust)' },
    { id: 'saver', label: 'Semi-rigid card saver (no top loaders)' },
    { id: 'tab', label: 'Pull tab or clean upright orientation' },
    { id: 'portal', label: 'Order line item matches the PSA submission portal' },
] as const;
type PrepState = Record<(typeof PREP_ITEMS)[number]['id'], boolean>;
const EMPTY_PREP: PrepState = { wipe: false, sleeve: false, saver: false, tab: false, portal: false };

const PRESET_TONE: Record<Preset['id'], string> = {
    clean_gem: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/20',
    back_hairline: 'bg-blue-500/10 text-blue-300 border-blue-500/30 hover:bg-blue-500/20',
    back_dimple: 'bg-indigo-500/10 text-indigo-300 border-indigo-500/30 hover:bg-indigo-500/20',
    front_color_loss: 'bg-amber-500/10 text-amber-300 border-amber-500/30 hover:bg-amber-500/20',
    reset: 'ml-auto bg-gray-800 text-gray-300 border-gray-700 hover:bg-gray-700',
};

const CORNER_TONE: Record<CornerState, string> = {
    sharp: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/50',
    micro: 'bg-amber-500/15 text-amber-300 border-amber-500/50',
    white: 'bg-orange-500/15 text-orange-300 border-orange-500/50',
    ding: 'bg-red-500/15 text-red-300 border-red-500/50',
};

const CORNER_POS: Record<'tl' | 'tr' | 'bl' | 'br', string> = {
    tl: 'top-1 left-1',
    tr: 'top-1 right-1',
    bl: 'bottom-1 left-1',
    br: 'bottom-1 right-1',
};

interface FlawForm {
    zone: ZoneId;
    type: FlawType;
    visibility: Visibility;
    size: FlawSize;
    telegraphs: boolean;
    edgeSplit: boolean;
}

const DEFAULT_FORM: FlawForm = {
    zone: 'focal',
    type: 'hairline_gloss',
    visibility: 'indirect',
    size: 'tiny',
    telegraphs: false,
    edgeSplit: false,
};

function toNumber(text: string): number {
    const n = Number.parseFloat(text);
    return Number.isFinite(n) ? n : 0;
}

function evInputsFrom(text: EvText): EvInputs {
    return { raw: toNumber(text.raw), fee: toNumber(text.fee), v10: toNumber(text.v10), v9: toNumber(text.v9), v8: toNumber(text.v8) };
}

export default function PreGradePage() {
    const [input, setInput] = useState<PreGradeInput>(() => createDefaultInput());
    const [cardName, setCardName] = useState(DEFAULT_CARD_NAME);
    const [sku, setSku] = useState('');
    const [activeSide, setActiveSide] = useState<Side>('front');
    const [pending, setPending] = useState<{ x: number; y: number } | null>(null);
    const [highlightedId, setHighlightedId] = useState<number | null>(null);
    const [form, setForm] = useState<FlawForm>(DEFAULT_FORM);
    const [evText, setEvText] = useState<EvText>(DEFAULT_EV);
    const [evOpen, setEvOpen] = useState(true);
    const [prep, setPrep] = useState<PrepState>(EMPTY_PREP);
    const [batch, setBatch] = useState<BatchEntry[]>([]);
    const [batchLoaded, setBatchLoaded] = useState(false);
    const [showRef, setShowRef] = useState(false);
    const [toast, setToast] = useState<string | null>(null);
    const nextFlawId = useRef(1);
    const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    // Batch queue lives in localStorage only (no server, no database).
    useEffect(() => {
        try {
            setBatch(parseBatch(window.localStorage.getItem(BATCH_STORAGE_KEY)));
        } catch {
            setBatch([]);
        }
        setBatchLoaded(true);
    }, []);

    useEffect(() => {
        if (!batchLoaded) return;
        try {
            window.localStorage.setItem(BATCH_STORAGE_KEY, serializeBatch(batch));
        } catch {
            /* storage unavailable or full: the queue still works for this session */
        }
    }, [batch, batchLoaded]);

    useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);

    const showToast = useCallback((msg: string) => {
        setToast(msg);
        if (toastTimer.current) clearTimeout(toastTimer.current);
        toastTimer.current = setTimeout(() => setToast(null), 2600);
    }, []);

    const evaluation = useMemo(() => evaluateCard(input), [input]);
    const evInputs = useMemo(() => evInputsFrom(evText), [evText]);
    const money = useMemo(() => evaluateEV(evaluation, evInputs), [evaluation, evInputs]);
    const stockObj = STOCK_TYPES.find(s => s.id === input.stock) ?? STOCK_TYPES[0];

    const patch = (fn: (draft: PreGradeInput) => PreGradeInput) => setInput(prev => fn(prev));

    // ---- side / zone helpers -------------------------------------------------

    function switchSide(side: Side) {
        setActiveSide(side);
        setPending(null);
        setForm(f => (ZONES[side].some(z => z.id === f.zone) ? f : { ...f, zone: ZONES[side][0].id }));
    }

    function placePin(x: number, y: number) {
        setPending({ x, y });
        setForm(f => ({ ...f, zone: detectZoneFromCoords(activeSide, x, y) }));
    }

    function addFlaw() {
        const coords = pending ?? getDefaultCoordsForZone(form.zone);
        const flaw: Flaw = { id: nextFlawId.current++, side: activeSide, ...form, x: coords.x, y: coords.y };
        patch(d => ({ ...d, flaws: [...d.flaws, flaw] }));
        setPending(null);
        setForm(f => ({ ...f, telegraphs: false, edgeSplit: false }));
    }

    function removeFlaw(id: number) {
        patch(d => ({ ...d, flaws: d.flaws.filter(f => f.id !== id) }));
        setHighlightedId(h => (h === id ? null : h));
    }

    function selectFlaw(id: number) {
        const flaw = input.flaws.find(f => f.id === id);
        if (!flaw) return;
        setHighlightedId(id);
        if (flaw.side !== activeSide) switchSide(flaw.side);
    }

    // ---- presets / reset -----------------------------------------------------

    function applyPreset(id: Preset['id']) {
        const preset = getPreset(id);
        const flaws = preset.input.flaws.map(f => ({ ...f, id: nextFlawId.current++ }));
        setInput({ ...preset.input, flaws });
        setCardName(preset.cardName);
        setSku('');
        setPending(null);
        setHighlightedId(null);
        setPrep(EMPTY_PREP);
        setActiveSide(preset.side);
        setForm(f => ({ ...f, zone: ZONES[preset.side][0].id }));
    }

    function resetCard() {
        setInput(createDefaultInput());
        setCardName('');
        setSku('');
        setPending(null);
        setHighlightedId(null);
        setPrep(EMPTY_PREP);
        setActiveSide('front');
        setForm(DEFAULT_FORM);
        // Keep the grading fee (it rarely changes within a batch); comps are per card.
        setEvText(t => ({ ...DEFAULT_EV, fee: t.fee }));
    }

    // ---- output actions ------------------------------------------------------

    async function copyReport() {
        const text = formatPreGradeReport({ cardName, sku, stock: input.stock, evaluation, money });
        try {
            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(text);
            } else {
                const ta = document.createElement('textarea');
                ta.value = text;
                ta.style.position = 'fixed';
                ta.style.opacity = '0';
                document.body.appendChild(ta);
                ta.select();
                const ok = document.execCommand('copy');
                document.body.removeChild(ta);
                if (!ok) throw new Error('copy failed');
            }
            showToast('Pre-grade report copied to clipboard');
        } catch {
            showToast('Could not copy automatically');
        }
    }

    function saveToBatch() {
        const entry = createBatchEntry({ cardName, sku, input, evaluation, money, evInputs, now: Date.now() });
        setBatch(prev => [entry, ...prev.filter(e => e.id !== entry.id)]);
        resetCard();
        showToast(`Saved "${entry.desc}" to the batch queue`);
    }

    function exportCsv() {
        if (batch.length === 0) {
            showToast('Batch queue is empty');
            return;
        }
        const blob = new Blob([batchToCsv(batch)], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `psa_pregrade_batch_${new Date().toISOString().slice(0, 10)}.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        showToast('Batch queue exported to CSV');
    }

    // ---- centering -----------------------------------------------------------

    function setCentering(key: keyof PreGradeInput['centering'], raw: number) {
        const max = key.startsWith('front') ? 85 : 95;
        const n = Math.max(50, Math.min(max, Number.isFinite(raw) ? Math.round(raw) : 50));
        patch(d => ({ ...d, centering: { ...d.centering, [key]: n } }));
    }

    // Written by the photo tool. Values go through the same clamps as typing; the fields stay editable.
    const applyMeasuredCentering = useCallback((values: CenteringValues) => {
        for (const [key, v] of Object.entries(values) as [keyof PreGradeInput['centering'], number][]) setCentering(key, v);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const c = evaluation.centering;
    const insetX = 24; // % of card width that is border (preview only)
    const insetY = 20;
    const preview = {
        left: `${(input.centering.frontLR / 100) * insetX}%`,
        right: `${((100 - input.centering.frontLR) / 100) * insetX}%`,
        top: `${(input.centering.frontTB / 100) * insetY}%`,
        bottom: `${((100 - input.centering.frontTB) / 100) * insetY}%`,
    };

    const evNetTone = money.verdict === 'strong_submit' ? 'text-green-400' : money.verdict === 'marginal' ? 'text-amber-400' : 'text-red-400';
    const evBadgeTone = money.verdict === 'strong_submit' ? 'bg-emerald-500/15 text-emerald-300'
        : money.verdict === 'marginal' ? 'bg-amber-500/15 text-amber-300' : 'bg-red-500/15 text-red-300';
    const prepDone = PREP_ITEMS.filter(i => prep[i.id]).length;

    return (
        <div className="h-full overflow-y-auto">
            {/* Mobile summary: keeps the live result in view while scrolling the long form */}
            <div className="lg:hidden sticky top-0 z-30 flex items-center justify-between gap-3 px-4 py-2 bg-gray-950/95 backdrop-blur border-b border-gray-800">
                <div className="text-xs text-gray-400">
                    {evaluation.killSwitch ? (
                        <span className="font-mono font-bold text-red-400">NO-GRADE</span>
                    ) : (
                        <>
                            Most likely <span className="font-mono font-bold text-white">{evaluation.mostLikely <= 5 ? 'PSA ≤5' : `PSA ${evaluation.mostLikely}`}</span>
                            {' · '}ceiling {capLabel(evaluation.overallCeiling)}
                        </>
                    )}
                </div>
                <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${evBadgeTone}`}>{EV_VERDICT_LABELS[money.verdict]}</span>
            </div>

            <div className="max-w-7xl mx-auto p-4 sm:p-6 space-y-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <h2 className="text-xl font-bold text-white">PSA Pre-Grade</h2>
                        <p className="text-sm text-gray-500 mt-1">
                            Weakest-link ceiling model for modern cards (no 9.5). Map flaws on the card, audit corners, edges and centering, then check whether grading beats selling raw.
                        </p>
                    </div>
                    <div className="flex flex-wrap gap-2 text-[11px]">
                        <span className="px-2.5 py-1 rounded-full bg-gray-800 border border-gray-700 text-gray-300">70/30 front-back weight</span>
                        <span className="px-2.5 py-1 rounded-full bg-gray-800 border border-gray-700 text-gray-300">55/45 gem centering</span>
                        <button type="button" onClick={() => setShowRef(true)} className="px-2.5 py-1 rounded-full bg-green-500/10 border border-green-500/30 text-green-300 hover:bg-green-500/20 transition">
                            Reference guide
                        </button>
                        <a href="#batch-queue" className="px-2.5 py-1 rounded-full bg-gray-800 border border-gray-700 text-gray-300 hover:text-white transition">
                            Batch queue ({batch.length})
                        </a>
                    </div>
                </div>

                {/* Quick scenarios */}
                <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[11px] font-medium uppercase tracking-wide text-gray-500 mr-1">Quick scenarios</span>
                    {PRESETS.map(p => (
                        <button key={p.id} type="button" onClick={() => applyPreset(p.id)} className={`px-3 py-1.5 rounded-lg text-xs border transition ${PRESET_TONE[p.id]}`}>
                            {p.label}
                        </button>
                    ))}
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                    {/* ---------------- LEFT: inspection inputs ---------------- */}
                    <div className="lg:col-span-7 space-y-5 min-w-0">
                        <Section title="1. Card profile">
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                <div className="sm:col-span-2">
                                    <label htmlFor="pg-name" className={labelClass}>Card name / description</label>
                                    <input id="pg-name" className={inputClass} value={cardName} onChange={e => setCardName(e.target.value)} placeholder="e.g. 2025 Topps Chrome #100 Refractor" />
                                </div>
                                <div>
                                    <label htmlFor="pg-sku" className={labelClass}>SKU / lot ID (optional)</label>
                                    <input id="pg-sku" className={inputClass} value={sku} onChange={e => setSku(e.target.value)} placeholder="e.g. SUB-014" />
                                </div>
                            </div>
                            <div>
                                <span className={labelClass}>Card stock type</span>
                                <div className="grid grid-cols-2 gap-2">
                                    {STOCK_TYPES.map(s => {
                                        const active = input.stock === s.id;
                                        return (
                                            <button
                                                key={s.id}
                                                type="button"
                                                aria-pressed={active}
                                                onClick={() => patch(d => ({ ...d, stock: s.id as StockId }))}
                                                className={`text-left p-2.5 rounded-lg border transition ${active ? 'bg-green-500/10 border-green-500/50' : 'bg-gray-800 border-gray-700 hover:border-gray-600'}`}
                                            >
                                                <div className={`text-xs font-semibold ${active ? 'text-green-300' : 'text-gray-200'}`}>{s.label}</div>
                                                <div className="text-[11px] text-gray-500">{s.sub}</div>
                                            </button>
                                        );
                                    })}
                                </div>
                                <p className="mt-2 text-xs text-gray-400 rounded-lg bg-gray-800/60 border border-gray-800 px-3 py-2">
                                    <strong className="text-gray-200">Stock tip ({stockObj.label}):</strong> {stockObj.tip}
                                </p>
                            </div>
                        </Section>

                        <Section
                            title="2. Authenticity & alteration gate"
                            aside={evaluation.killSwitch ? <span className="text-xs font-semibold text-red-400">No-grade risk</span> : <span className="text-xs text-gray-500">Check first</span>}
                        >
                            <p className="text-xs text-gray-500">Tick anything that looks wrong. Any one of these means a no-grade (N1–N9) return, so do not submit.</p>
                            {([
                                ['dimensions', 'Dimensions or edge straightness look off', 'Compare against a known pack-pulled card for trimming or wavy cuts (N1 risk).'],
                                ['ink', 'Ink pattern or stock looks wrong', 'Rosette dot pattern, crisp micro-text and authentic modern cardstock.'],
                                ['altered', 'Surface looks altered', 'Aftermarket wax, polish, recoloring or a pressed-out crease (N4–N9 risk).'],
                            ] as const).map(([key, title, sub]) => (
                                <label key={key} className={`flex items-start gap-3 p-3 rounded-lg border cursor-pointer transition ${input.gate[key] ? 'bg-red-500/10 border-red-500/50' : 'bg-gray-800/60 border-gray-800 hover:border-gray-700'}`}>
                                    <input
                                        type="checkbox"
                                        checked={input.gate[key]}
                                        onChange={e => patch(d => ({ ...d, gate: { ...d.gate, [key]: e.target.checked } }))}
                                        className="mt-0.5 h-4 w-4 accent-red-500"
                                    />
                                    <span>
                                        <span className={`block text-sm font-medium ${input.gate[key] ? 'text-red-300' : 'text-gray-200'}`}>{title}</span>
                                        <span className="block text-xs text-gray-500">{sub}</span>
                                    </span>
                                </label>
                            ))}
                        </Section>

                        <Section
                            title="3. Corners, edges & print"
                            aside={<span className="text-xs text-gray-500">10x loupe</span>}
                        >
                            <div>
                                <p className="text-xs text-gray-500 mb-2">Tap a corner to cycle: sharp → micro-touch → white touch → frayed / ding.</p>
                                <div className="grid grid-cols-2 gap-4">
                                    {(['f', 'b'] as const).map(prefix => (
                                        <div key={prefix}>
                                            <div className="text-[11px] font-medium uppercase tracking-wide text-gray-500 mb-1.5 text-center">{prefix === 'f' ? 'Front corners' : 'Back corners'}</div>
                                            <div className="relative mx-auto w-full max-w-[170px] rounded-md border border-gray-700 bg-gray-950" style={{ aspectRatio: '2.5 / 3.5' }}>
                                                <span className="absolute inset-0 flex items-center justify-center text-[10px] font-bold tracking-widest text-gray-700">{prefix === 'f' ? 'FRONT' : 'BACK'}</span>
                                                {(['tl', 'tr', 'bl', 'br'] as const).map(pos => {
                                                    const key = `${prefix}_${pos}` as CornerKey;
                                                    const st = CORNER_STATES.find(s => s.id === input.corners[key]) ?? CORNER_STATES[0];
                                                    return (
                                                        <button
                                                            key={key}
                                                            type="button"
                                                            aria-label={`${prefix === 'f' ? 'Front' : 'Back'} ${pos.toUpperCase()} corner: ${st.label}. Tap to change.`}
                                                            onClick={() => patch(d => {
                                                                const idx = CORNER_STATES.findIndex(s => s.id === d.corners[key]);
                                                                return { ...d, corners: { ...d.corners, [key]: CORNER_STATES[(idx + 1) % CORNER_STATES.length].id } };
                                                            })}
                                                            className={`absolute ${CORNER_POS[pos]} w-[44%] min-h-11 rounded-md border text-[10px] leading-tight font-semibold px-1 py-1 transition ${CORNER_TONE[st.id]}`}
                                                        >
                                                            {pos.toUpperCase()}<br />{st.label}
                                                        </button>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                                <p className="text-xs text-gray-400 mt-2">
                                    Scored as: <strong className="text-gray-200">{evaluation.factors.find(f => f.name === 'Base Corners')?.detail}</strong>
                                </p>
                            </div>

                            <div>
                                <span className={labelClass}>Edges (all four borders)</span>
                                <div className="space-y-2">
                                    {EDGE_KEYS.map((key: EdgeKey) => (
                                        <div key={key} className="flex flex-wrap items-center gap-2">
                                            <span className="w-16 text-xs capitalize text-gray-300">{key}</span>
                                            {([
                                                ['pass', 'Pass', 'green'],
                                                ['minor', 'Rough cut (minor)', 'amber'],
                                                ['fail', 'Chip / nick (cap 7–8)', 'red'],
                                            ] as const).map(([val, label, tone]) => (
                                                <Chip key={val} tone={tone} active={input.edges[key] === val} onClick={() => patch(d => ({ ...d, edges: { ...d.edges, [key]: val as EdgeState } }))}>
                                                    {label}
                                                </Chip>
                                            ))}
                                        </div>
                                    ))}
                                </div>
                                <p className="text-xs text-gray-400 mt-2">
                                    Scored as: <strong className="text-gray-200">{evaluation.factors.find(f => f.name === 'Base Edges')?.detail}</strong>
                                </p>
                            </div>

                            <div>
                                <span className={labelClass}>Print registration, vibrancy & focus (arm&apos;s length)</span>
                                <div className="flex flex-wrap gap-2">
                                    {([
                                        ['pass', 'Pass', 'green'],
                                        ['minor', 'Minor softness (grace point)', 'amber'],
                                        ['fail', 'Out of register / dull (cap 8)', 'red'],
                                    ] as const).map(([val, label, tone]) => (
                                        <Chip key={val} tone={tone} active={input.print === val} onClick={() => patch(d => ({ ...d, print: val as CheckLevel }))}>
                                            {label}
                                        </Chip>
                                    ))}
                                </div>
                            </div>
                        </Section>

                        <Section
                            title="4. Centering (worst axis)"
                            aside={<span className={`px-2.5 py-0.5 rounded-full text-xs font-bold text-white ${gradeBg(c.ceiling)}`}>Ceiling: PSA {capLabel(c.ceiling)}</span>}
                        >
                            <CenteringTool onApply={applyMeasuredCentering} />
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                                <div className="space-y-4">
                                    {([
                                        ['Front', [['frontLR', 'Left / Right'], ['frontTB', 'Top / Bottom']], c.frontWorst],
                                        ['Back', [['backLR', 'Left / Right'], ['backTB', 'Top / Bottom']], c.backWorst],
                                    ] as const).map(([title, axes, worst]) => (
                                        <div key={title} className="space-y-2">
                                            <div className="flex items-center justify-between">
                                                <span className="text-xs font-semibold text-gray-200">{title} centering</span>
                                                <span className="px-2 py-0.5 rounded-md bg-gray-800 text-[11px] font-mono text-gray-300">Worst axis: {worst}/{100 - worst}</span>
                                            </div>
                                            {axes.map(([key, label]) => {
                                                const value = input.centering[key];
                                                const max = key.startsWith('front') ? 85 : 95;
                                                return (
                                                    <div key={key}>
                                                        <div className="flex items-center justify-between text-xs text-gray-500">
                                                            <label htmlFor={`pg-${key}`}>{label}</label>
                                                            <span className="font-mono text-gray-300">{value} / {100 - value}</span>
                                                        </div>
                                                        <div className="flex items-center gap-2">
                                                            <input
                                                                id={`pg-${key}`}
                                                                type="range"
                                                                min={50}
                                                                max={max}
                                                                value={value}
                                                                onChange={e => setCentering(key, Number(e.target.value))}
                                                                className="flex-1 accent-green-500"
                                                            />
                                                            <input
                                                                type="number"
                                                                aria-label={`${title} ${label} larger side`}
                                                                min={50}
                                                                max={max}
                                                                value={value}
                                                                onChange={e => setCentering(key, Number(e.target.value))}
                                                                className="w-16 bg-gray-800 text-white text-xs font-mono rounded-lg px-2 py-1.5 border border-gray-700 focus:outline-none focus:border-gray-500"
                                                            />
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    ))}
                                </div>
                                <div className="flex flex-col items-center gap-2">
                                    <span className="text-[11px] font-medium uppercase tracking-wide text-gray-500">Front alignment preview</span>
                                    <div className="relative w-36 rounded-md border border-gray-600 bg-gray-300" style={{ aspectRatio: '2.5 / 3.5' }}>
                                        <div className="absolute rounded-sm bg-gray-800 border border-gray-600 flex items-center justify-center text-[10px] font-bold text-gray-400" style={preview}>ART</div>
                                    </div>
                                    <p className="text-xs text-gray-400 text-center">{c.hint}</p>
                                </div>
                            </div>
                        </Section>

                        <Section
                            title="5. Interactive flaw mapper"
                            aside={
                                <div className="flex rounded-lg bg-gray-800 p-0.5">
                                    {(['front', 'back'] as const).map(s => (
                                        <button
                                            key={s}
                                            type="button"
                                            onClick={() => switchSide(s)}
                                            aria-pressed={activeSide === s}
                                            className={`px-3 py-1 rounded-md text-xs font-medium capitalize transition ${activeSide === s ? 'bg-green-500 text-black' : 'text-gray-400 hover:text-white'}`}
                                        >
                                            {s}
                                        </button>
                                    ))}
                                </div>
                            }
                        >
                            <p className="text-xs text-gray-500">
                                Click anywhere on the <strong className="text-gray-300">{activeSide}</strong> to drop a flaw pin, or pick a zone below. Pin colour shows the grade cap.
                            </p>
                            <CardCanvas side={activeSide} pins={evaluation.evaluatedFlaws} pending={pending} highlightedId={highlightedId} onPlace={placePin} onSelectPin={selectFlaw} />
                            <div className="flex flex-wrap justify-center gap-4 text-[10px] text-gray-500">
                                <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-emerald-600" />9–10</span>
                                <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-amber-500" />7–8</span>
                                <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-red-600" />≤6</span>
                            </div>

                            <div className="rounded-lg bg-gray-800/40 border border-gray-800 p-3 space-y-3">
                                <div className="flex items-center justify-between">
                                    <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-300">Log surface / structural flaw</h4>
                                    <span className="text-[11px] text-gray-500">{pending ? `Pin: ${pending.x}%, ${pending.y}%` : 'Click card or select zone'}</span>
                                </div>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    <div>
                                        <label htmlFor="pg-zone" className={labelClass}>Zone / location ({activeSide})</label>
                                        <select id="pg-zone" className={inputClass} value={form.zone} onChange={e => setForm(f => ({ ...f, zone: e.target.value as ZoneId }))}>
                                            {ZONES[activeSide].map(z => <option key={z.id} value={z.id}>{z.label}</option>)}
                                        </select>
                                    </div>
                                    <div>
                                        <label htmlFor="pg-type" className={labelClass}>Flaw type</label>
                                        <select id="pg-type" className={inputClass} value={form.type} onChange={e => setForm(f => ({ ...f, type: e.target.value as FlawType }))}>
                                            {(Object.keys(FLAW_TYPE_LABELS) as FlawType[]).map(t => <option key={t} value={t}>{FLAW_TYPE_LABELS[t]}</option>)}
                                        </select>
                                    </div>
                                    <div>
                                        <label htmlFor="pg-vis" className={labelClass}>Visibility / depth</label>
                                        <select id="pg-vis" className={inputClass} value={form.visibility} onChange={e => setForm(f => ({ ...f, visibility: e.target.value as Visibility }))}>
                                            {(Object.keys(VISIBILITY_LABELS) as Visibility[]).map(v => <option key={v} value={v}>{VISIBILITY_LABELS[v]}</option>)}
                                        </select>
                                    </div>
                                    <div>
                                        <label htmlFor="pg-size" className={labelClass}>Size</label>
                                        <select id="pg-size" className={inputClass} value={form.size} onChange={e => setForm(f => ({ ...f, size: e.target.value as FlawSize }))}>
                                            {(Object.keys(SIZE_LABELS) as FlawSize[]).map(s => <option key={s} value={s}>{SIZE_LABELS[s]}</option>)}
                                        </select>
                                    </div>
                                </div>
                                <label className="flex items-start gap-2 text-xs text-gray-300 cursor-pointer">
                                    <input type="checkbox" checked={form.telegraphs} onChange={e => setForm(f => ({ ...f, telegraphs: e.target.checked }))} className="mt-0.5 accent-red-500" />
                                    <span><strong>Telegraphs</strong> a raised bump to the opposite side <span className="text-gray-500">(PSA 5–6 cap)</span></span>
                                </label>
                                <label className="flex items-start gap-2 text-xs text-gray-300 cursor-pointer">
                                    <input type="checkbox" checked={form.edgeSplit} onChange={e => setForm(f => ({ ...f, edgeSplit: e.target.checked }))} className="mt-0.5 accent-amber-500" />
                                    <span><strong>Reaches or splits the card edge</strong> <span className="text-gray-500">(tear / N1 trim risk)</span></span>
                                </label>
                                <button type="button" onClick={addFlaw} className="w-full px-4 py-2 bg-green-500 text-black text-sm font-medium rounded-lg hover:bg-green-400 transition">
                                    + Add flaw to card
                                </button>
                            </div>

                            <div>
                                <div className="flex items-center justify-between mb-2">
                                    <h4 className="text-sm font-semibold text-white">Logged flaws ({input.flaws.length})</h4>
                                    {input.flaws.length > 0 && (
                                        <button type="button" onClick={() => { patch(d => ({ ...d, flaws: [] })); setHighlightedId(null); }} className="text-xs text-gray-500 hover:text-red-400 transition">
                                            Clear all flaws
                                        </button>
                                    )}
                                </div>
                                {evaluation.evaluatedFlaws.length === 0 ? (
                                    <div className="text-xs text-gray-500 italic text-center py-4 rounded-lg border border-dashed border-gray-800">
                                        No surface or structural flaws logged. Click the card diagram above to map a flaw.
                                    </div>
                                ) : (
                                    <div className="space-y-2">
                                        {evaluation.evaluatedFlaws.map((ef, idx) => (
                                            <div
                                                key={ef.flaw.id}
                                                onClick={() => selectFlaw(ef.flaw.id)}
                                                className={`flex items-center justify-between gap-3 p-3 rounded-lg border cursor-pointer transition ${highlightedId === ef.flaw.id ? 'bg-yellow-400/10 border-yellow-400/50' : 'bg-gray-800/60 border-gray-800 hover:border-gray-700'}`}
                                            >
                                                <div className="flex items-start gap-2.5 min-w-0">
                                                    <span className={`w-6 h-6 rounded-full ${gradeBg(ef.ceiling)} text-white text-xs font-bold flex items-center justify-center shrink-0`}>{idx + 1}</span>
                                                    <div className="min-w-0">
                                                        <div className="flex flex-wrap items-center gap-1.5">
                                                            <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${ef.flaw.side === 'front' ? 'bg-green-500/20 text-green-300' : 'bg-gray-700 text-gray-300'}`}>{ef.flaw.side}</span>
                                                            <span className="text-xs font-medium text-white">{FLAW_TYPE_LABELS[ef.flaw.type]}</span>
                                                        </div>
                                                        <div className="text-[11px] text-gray-500 mt-0.5">
                                                            {ef.zoneLabel} • {VISIBILITY_LABELS[ef.flaw.visibility]} • {SIZE_LABELS[ef.flaw.size]}
                                                            {ef.flaw.telegraphs && <strong className="text-red-400"> • Telegraphs</strong>}
                                                            {ef.flaw.edgeSplit && <strong className="text-amber-400"> • Edge split</strong>}
                                                        </div>
                                                    </div>
                                                </div>
                                                <div className="flex items-center gap-2 shrink-0">
                                                    <span className={`px-2 py-0.5 rounded text-[11px] font-mono font-bold text-white ${gradeBg(ef.ceiling)}`}>Cap: {capLabel(ef.ceiling)}</span>
                                                    <button type="button" onClick={e => { e.stopPropagation(); removeFlaw(ef.flaw.id); }} className="p-1.5 rounded-lg text-gray-500 hover:text-red-400 hover:bg-gray-800 transition" aria-label="Remove flaw">✕</button>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        </Section>

                        <Section title="6. Prep-to-ship checklist" aside={<span className="text-xs text-gray-500">{prepDone} / {PREP_ITEMS.length}</span>}>
                            <div className="space-y-2">
                                {PREP_ITEMS.map(item => (
                                    <label key={item.id} className="flex items-start gap-3 text-xs text-gray-300 cursor-pointer">
                                        <input type="checkbox" checked={prep[item.id]} onChange={e => setPrep(p => ({ ...p, [item.id]: e.target.checked }))} className="mt-0.5 h-4 w-4 accent-green-500" />
                                        <span>{item.label}</span>
                                    </label>
                                ))}
                            </div>
                        </Section>
                    </div>

                    {/* ---------------- RIGHT: live projection ---------------- */}
                    <aside className="lg:col-span-5 space-y-4 min-w-0 lg:sticky lg:top-4 lg:self-start lg:max-h-[calc(100vh-2rem)] lg:overflow-y-auto lg:pr-1">
                        <Dashboard evaluation={evaluation} cardName={cardName} stock={input.stock} onCopy={copyReport} onSave={saveToBatch} />

                        <section className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
                            <button type="button" onClick={() => setEvOpen(o => !o)} aria-expanded={evOpen} className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left hover:bg-gray-800/40 transition">
                                <span>
                                    <span className="block text-sm font-semibold text-white">Submit vs. sell raw (EV check)</span>
                                    <span className="block text-xs text-gray-500">Expected value using the live grade odds</span>
                                </span>
                                <span className="text-gray-400 text-lg leading-none">{evOpen ? '−' : '+'}</span>
                            </button>
                            {evOpen && (
                                <div className="px-4 pb-4 space-y-3 border-t border-gray-800 pt-3">
                                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                                        {([
                                            ['raw', 'Raw value ($)'],
                                            ['fee', 'Grading fee + ship ($)'],
                                            ['v10', 'PSA 10 comp ($)'],
                                            ['v9', 'PSA 9 comp ($)'],
                                            ['v8', 'PSA 8 comp ($)'],
                                        ] as const).map(([key, label]) => (
                                            <div key={key}>
                                                <label htmlFor={`pg-ev-${key}`} className={labelClass}>{label}</label>
                                                <input
                                                    id={`pg-ev-${key}`}
                                                    type="number"
                                                    inputMode="decimal"
                                                    min={0}
                                                    value={evText[key]}
                                                    onChange={e => setEvText(t => ({ ...t, [key]: e.target.value }))}
                                                    className={`${inputClass} font-mono`}
                                                />
                                            </div>
                                        ))}
                                    </div>
                                    <div className="rounded-lg bg-gray-950 border border-gray-800 p-3 space-y-2 text-xs">
                                        <div className="flex justify-between"><span className="text-gray-400">Expected graded value (gross EV)</span><span className="font-mono font-semibold text-white">${money.gross.toFixed(2)}</span></div>
                                        <div className="flex justify-between"><span className="text-gray-400">Net EV (gross − fee − raw)</span><span className={`font-mono font-semibold ${evNetTone}`}>{formatSignedMoney(money.net)}</span></div>
                                        <div className="flex justify-between">
                                            <span className="text-gray-400">Break-even PSA 10 rate</span>
                                            <span className="font-mono font-semibold text-white">
                                                {money.breakEvenGemRate === null ? 'N/A' : `${money.breakEvenGemRate}%`}
                                                <span className="text-gray-500 font-normal"> (yours: {evaluation.probs[10]}%)</span>
                                            </span>
                                        </div>
                                        <div className="pt-2 border-t border-gray-800 flex items-center justify-between">
                                            <span className="text-[11px] font-medium uppercase tracking-wide text-gray-500">Verdict</span>
                                            <span className={`px-2.5 py-1 rounded-full text-xs font-bold ${evBadgeTone}`}>{EV_VERDICT_LABELS[money.verdict]}</span>
                                        </div>
                                    </div>
                                    <p className="text-[11px] text-gray-500">
                                        Odds below PSA 8 are valued at 72% / 52% / 35% of your PSA 8 comp. Break-even assumes every non-10 sells at your PSA 9 comp.
                                    </p>
                                </div>
                            )}
                        </section>
                    </aside>
                </div>

                <BatchQueue
                    entries={batch}
                    onDelete={id => { setBatch(prev => prev.filter(e => e.id !== id)); showToast('Card removed from the batch queue'); }}
                    onClear={() => { setBatch([]); showToast('Batch queue cleared'); }}
                    onExport={exportCsv}
                />

                <div className="flex justify-end pb-2">
                    <button type="button" onClick={resetCard} className="px-4 py-2 bg-gray-800 text-gray-400 text-sm rounded-lg hover:bg-gray-700 transition">
                        Reset current card
                    </button>
                </div>
            </div>

            {showRef && <ReferenceModal onClose={() => setShowRef(false)} />}

            {toast && (
                <div role="status" className="fixed bottom-5 right-5 z-[70] bg-gray-800 text-white text-xs font-medium px-4 py-3 rounded-xl shadow-lg border border-green-500/40 flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-green-400" />
                    {toast}
                </div>
            )}
        </div>
    );
}
