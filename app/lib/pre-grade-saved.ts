/**
 * Saved pre-grade cards (table public.pre_grade_cards): mapping between the page's state and table rows,
 * plus validation for the /api/pre-grade/cards route. Data only: photos are never saved (no column for them,
 * no Storage bucket). The grade columns are recomputed on the server from the form inputs.
 */
import {
    CORNER_KEYS,
    EDGE_KEYS,
    FLAW_TYPE_LABELS,
    SIZE_LABELS,
    STOCK_TYPES,
    VISIBILITY_LABELS,
    ZONES,
    createDefaultInput,
    withPassedGate,
    evaluateCard,
    type Flaw,
    type PreGradeInput,
} from './pre-grade';
import { AI_FLAW_TYPES, AI_SEVERITIES, EMPTY_DETAILS, type AiFlaw, type CardDetailsForm } from './pre-grade-ai';
import type { Guides } from './centering-detect';

export type SaveStatus = 'draft' | 'final';

export interface EvTextState { raw: string; fee: string; v10: string; v9: string; v8: string }

export interface SavedCardState {
    id?: string;
    status: SaveStatus;
    cardName: string;
    sku: string;
    details: CardDetailsForm;
    input: PreGradeInput;
    guides: { front: Guides | null; back: Guides | null };
    aiFlaws: AiFlaw[];
    ai: { model: string | null; processedAt: string | null };
    ev: EvTextState;
}

export interface SavedCardSummary {
    id: string;
    status: SaveStatus;
    cardName: string;
    sku: string;
    gradeMostLikely: number | null;
    gradeCeiling: number | null;
    flawCount: number;
    updatedAt: string;
}

export const TABLE = 'pre_grade_cards';
export const LIST_COLUMNS = 'id,status,card_name,sku,grade_most_likely,grade_ceiling,flaws,updated_at';

const EMPTY_EV: EvTextState = { raw: '', fee: '', v10: '', v9: '', v8: '' };
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

// ---- state -> row ---------------------------------------------------------------

export function toRow(s: SavedCardState): Record<string, unknown> {
    s = { ...s, input: withPassedGate(s.input) }; // step 2 removed: always stored as passed
    const ev = evaluateCard(s.input);
    return {
        status: s.status,
        card_name: s.cardName,
        sku: s.sku || null,
        subject: s.details.subject || null,
        year: s.details.year || null,
        brand: s.details.brand || null,
        set_name: s.details.set || null,
        card_number: s.details.cardNumber || null,
        parallel: s.details.parallel || null,
        serial_number: s.details.serial || null,
        sport: s.details.sport || null,
        is_rookie: s.details.rookie,
        is_insert: s.details.insert,
        stock: s.input.stock,
        front_lr: s.input.centering.frontLR,
        front_tb: s.input.centering.frontTB,
        back_lr: s.input.centering.backLR,
        back_tb: s.input.centering.backTB,
        front_guides: s.guides.front,
        back_guides: s.guides.back,
        flaws: s.input.flaws,
        ai_flaws: s.aiFlaws,
        form_inputs: { input: s.input, ev: s.ev },
        grade_most_likely: ev.mostLikely,
        grade_ceiling: ev.overallCeiling,
        grade_probs: ev.probs,
        ai_model: s.ai.model,
        ai_processed_at: s.ai.processedAt,
    };
}

// ---- row -> state (tolerant: a bad column falls back to defaults) -------------------------

function guidesOk(v: unknown): v is Guides {
    if (!isObj(v) || !isObj(v.outer) || !isObj(v.inner)) return false;
    return ['l', 'r', 't', 'b'].every(k => num(v.outer[k]) && num(v.inner[k]));
}

export function fromRow(row: Record<string, any>): SavedCardState {
    const fi = isObj(row.form_inputs) ? row.form_inputs : {};
    // Step 2 (authenticity & alteration gate) was removed: old drafts that stored a failure load as passed.
    const input = withPassedGate(checkInput(fi.input) === null ? (fi.input as PreGradeInput) : createDefaultInput());
    const evRaw = isObj(fi.ev) ? fi.ev : {};
    const ev = { ...EMPTY_EV };
    for (const k of Object.keys(EMPTY_EV) as (keyof EvTextState)[]) if (typeof evRaw[k] === 'string') ev[k] = evRaw[k];
    const s = (v: unknown) => (typeof v === 'string' ? v : '');
    return {
        id: typeof row.id === 'string' ? row.id : undefined,
        status: row.status === 'final' ? 'final' : 'draft',
        cardName: s(row.card_name),
        sku: s(row.sku),
        details: {
            ...EMPTY_DETAILS,
            subject: s(row.subject), year: s(row.year), brand: s(row.brand), set: s(row.set_name),
            cardNumber: s(row.card_number), parallel: s(row.parallel), serial: s(row.serial_number), sport: s(row.sport),
            rookie: row.is_rookie === true, insert: row.is_insert === true,
        },
        input,
        guides: { front: guidesOk(row.front_guides) ? row.front_guides : null, back: guidesOk(row.back_guides) ? row.back_guides : null },
        aiFlaws: Array.isArray(row.ai_flaws) ? (row.ai_flaws as unknown[]).filter(aiFlawOk) as AiFlaw[] : [],
        ai: { model: typeof row.ai_model === 'string' ? row.ai_model : null, processedAt: typeof row.ai_processed_at === 'string' ? row.ai_processed_at : null },
        ev,
    };
}

export function summarizeRow(row: Record<string, any>): SavedCardSummary {
    return {
        id: String(row.id),
        status: row.status === 'final' ? 'final' : 'draft',
        cardName: typeof row.card_name === 'string' ? row.card_name : '',
        sku: typeof row.sku === 'string' ? row.sku : '',
        gradeMostLikely: num(row.grade_most_likely) ? row.grade_most_likely : null,
        gradeCeiling: num(row.grade_ceiling) ? row.grade_ceiling : null,
        flawCount: Array.isArray(row.flaws) ? row.flaws.length : 0,
        updatedAt: typeof row.updated_at === 'string' ? row.updated_at : '',
    };
}

// ---- validation -------------------------------------------------------------------

const STOCK_IDS = STOCK_TYPES.map(s => s.id) as string[];
const CORNER_STATES = ['sharp', 'micro', 'white', 'ding'];
const EDGE_STATES = ['pass', 'minor', 'fail'];
const LEVELS = ['pass', 'minor', 'fail'];
const ZONE_IDS = new Set([...ZONES.front, ...ZONES.back].map(z => z.id as string));
export const MAX_FLAWS = 200;

function flawOk(f: unknown): f is Flaw {
    if (!isObj(f)) return false;
    return num(f.id) && (f.side === 'front' || f.side === 'back') && ZONE_IDS.has(f.zone)
        && f.type in FLAW_TYPE_LABELS && f.visibility in VISIBILITY_LABELS && f.size in SIZE_LABELS
        && typeof f.telegraphs === 'boolean' && typeof f.edgeSplit === 'boolean'
        && num(f.x) && num(f.y) && f.x >= 0 && f.x <= 100 && f.y >= 0 && f.y <= 100
        && (f.aiId === undefined || (typeof f.aiId === 'string' && f.aiId.length <= 40));
}

function aiFlawOk(f: unknown): f is AiFlaw {
    if (!isObj(f) || !isObj(f.box)) return false;
    return typeof f.id === 'string' && f.id.length <= 40 && (AI_FLAW_TYPES as readonly string[]).includes(f.type)
        && (f.side === 'front' || f.side === 'back') && (AI_SEVERITIES as readonly string[]).includes(f.severity)
        && ['x', 'y', 'w', 'h'].every(k => num(f.box[k]) && f.box[k] >= 0 && f.box[k] <= 1)
        && num(f.confidence) && typeof f.note === 'string' && f.note.length <= 200;
}

/** null when the form input is valid, else the reason. */
export function checkInput(v: unknown): string | null {
    if (!isObj(v)) return 'form inputs missing';
    if (!STOCK_IDS.includes(v.stock)) return 'unknown stock';
    if (!isObj(v.corners) || !CORNER_KEYS.every(k => CORNER_STATES.includes(v.corners[k]))) return 'bad corners';
    if (!isObj(v.edges) || !EDGE_KEYS.every(k => EDGE_STATES.includes(v.edges[k]))) return 'bad edges';
    const c = v.centering;
    if (!isObj(c)) return 'bad centering';
    const inRange = (n: unknown, max: number) => num(n) && n >= 50 && n <= max;
    if (!inRange(c.frontLR, 85) || !inRange(c.frontTB, 85) || !inRange(c.backLR, 95) || !inRange(c.backTB, 95)) return 'centering out of range';
    if (!LEVELS.includes(v.print)) return 'bad print level';
    if (!isObj(v.gate) || !['dimensions', 'ink', 'altered'].every(k => typeof v.gate[k] === 'boolean')) return 'bad gate';
    if (!Array.isArray(v.flaws) || v.flaws.length > MAX_FLAWS || !v.flaws.every(flawOk)) return 'bad flaws';
    return null;
}

export type SaveValidation = { ok: true; row: Record<string, unknown>; id?: string } | { ok: false; error: string };

export function validateSaveBody(body: unknown): SaveValidation {
    if (!isObj(body)) return { ok: false, error: 'Nothing to save.' };
    if (body.id !== undefined && !isUuid(body.id)) return { ok: false, error: 'Bad card id.' };
    if (body.status !== 'draft' && body.status !== 'final') return { ok: false, error: 'Status must be draft or final.' };
    const strOk = (v: unknown, max: number) => typeof v === 'string' && v.length <= max;
    if (!strOk(body.cardName, 300) || !strOk(body.sku, 100)) return { ok: false, error: 'Card name or SKU is too long.' };
    const d = body.details;
    if (!isObj(d)) return { ok: false, error: 'Card details missing.' };
    for (const k of ['subject', 'year', 'brand', 'set', 'cardNumber', 'parallel', 'serial', 'sport']) {
        if (!strOk(d[k], 200)) return { ok: false, error: `Card detail "${k}" is invalid.` };
    }
    if (typeof d.rookie !== 'boolean' || typeof d.insert !== 'boolean') return { ok: false, error: 'Rookie/insert must be true or false.' };
    const why = checkInput(body.input);
    if (why) return { ok: false, error: `Form inputs are invalid (${why}).` };
    const g = body.guides;
    if (!isObj(g) || !(g.front === null || guidesOk(g.front)) || !(g.back === null || guidesOk(g.back))) return { ok: false, error: 'Bad centering guides.' };
    if (!Array.isArray(body.aiFlaws) || body.aiFlaws.length > 60 || !body.aiFlaws.every(aiFlawOk)) return { ok: false, error: 'Bad AI flaw list.' };
    const ai = isObj(body.ai) ? body.ai : {};
    const ev = isObj(body.ev) ? body.ev : {};
    const evText = { ...EMPTY_EV };
    for (const k of Object.keys(EMPTY_EV) as (keyof EvTextState)[]) {
        if (ev[k] !== undefined && !strOk(ev[k], 20)) return { ok: false, error: 'Bad EV inputs.' };
        if (typeof ev[k] === 'string') evText[k] = ev[k];
    }
    const state: SavedCardState = {
        status: body.status,
        cardName: body.cardName,
        sku: body.sku,
        details: {
            subject: d.subject, year: d.year, brand: d.brand, set: d.set, cardNumber: d.cardNumber,
            parallel: d.parallel, serial: d.serial, sport: d.sport, rookie: d.rookie, insert: d.insert,
        },
        input: body.input as PreGradeInput,
        guides: { front: g.front ?? null, back: g.back ?? null },
        aiFlaws: body.aiFlaws as AiFlaw[],
        ai: {
            model: strOk(ai.model, 80) ? ai.model : null,
            processedAt: strOk(ai.processedAt, 40) && !Number.isNaN(Date.parse(ai.processedAt)) ? ai.processedAt : null,
        },
        ev: evText,
    };
    return { ok: true, row: toRow(state), ...(body.id ? { id: body.id as string } : {}) };
}
