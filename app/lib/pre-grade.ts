/**
 * PSA modern-card pre-grading engine (weakest-link ceiling model).
 *
 * Ported from the "PSA Modern Sports Card Pre-Grading Calculator" (the base) with the
 * checklist's authenticity gate, per-corner / per-edge audit, print-quality check and
 * break-even maths folded in. Pure functions only: no DOM, no network, no storage.
 *
 * The flaw engine, centering cutoffs, grace-point stacking and probability model are a
 * faithful port of the original (pre-grade.test.ts compares them against golden values
 * captured from the original script). One deliberate fix: a front centering worse than
 * 80/20 (PSA 4 cap) used to produce NaN probabilities; it now lands 100% in the "<=5" bucket.
 */

import { flawItemLine, listFlawItems } from './pre-grade-flaw-items';

// ---------------------------------------------------------------------------
// Types and reference data
// ---------------------------------------------------------------------------

export type StockId = 'chromium' | 'glossy' | 'matte' | 'thick';
export type Side = 'front' | 'back';

export const STOCK_TYPES: ReadonlyArray<{ id: StockId; label: string; sub: string; tip: string }> = [
    {
        id: 'chromium',
        label: 'Chromium / Foil',
        sub: 'Prizm, Topps Chrome, Optic',
        tip: 'Single pinpoint factory coating dimples on the back get slight leniency; watch closely for roller lines and chrome surface flaking.',
    },
    {
        id: 'glossy',
        label: 'Glossy Paper',
        sub: 'Topps Flagship, Bowman Paper',
        tip: 'Clear coat can hide shallow scratches head-on; sweep slowly under angled LED and check colored borders for edge chipping.',
    },
    {
        id: 'matte',
        label: 'Matte / Dark Border',
        sub: 'Heritage, Stadium Club, dark backs',
        tip: 'Dimples usually indicate physical paper compression (harsher cap). Dark matte edges and corners expose white fiber ticks immediately.',
    },
    {
        id: 'thick',
        label: 'Thick / Memorabilia',
        sub: '100pt+ patch / relic stock',
        tip: 'Thick stock shows corner and edge wear more readily, so soft corners and edge chips are penalised slightly harder.',
    },
];

export type ZoneId =
    | 'focal' | 'solid' | 'busy' | 'border'
    | 'stat_box' | 'solid_back' | 'fine_print' | 'border_back'
    | 'corner_tl' | 'corner_tr' | 'corner_bl' | 'corner_br';

export interface Zone {
    id: ZoneId;
    label: string;
    /** Score modifier applied to a flaw in this zone (negative = more visible). */
    mod: number;
}

export const ZONES: Record<Side, Zone[]> = {
    front: [
        { id: 'focal', label: 'Focal Area (Face / Main Subject)', mod: -0.45 },
        { id: 'solid', label: 'Solid Color / Jersey', mod: -0.25 },
        { id: 'busy', label: 'Busy Background', mod: 0.25 },
        { id: 'border', label: 'Border / Edge', mod: -0.15 },
        { id: 'corner_tl', label: 'Top-Left Corner', mod: -0.2 },
        { id: 'corner_tr', label: 'Top-Right Corner', mod: -0.2 },
        { id: 'corner_bl', label: 'Bottom-Left Corner', mod: -0.2 },
        { id: 'corner_br', label: 'Bottom-Right Corner', mod: -0.2 },
    ],
    back: [
        { id: 'stat_box', label: 'Main Stat Box / Bio', mod: 0.1 },
        { id: 'solid_back', label: 'Solid Color Block', mod: -0.2 },
        { id: 'fine_print', label: 'Fine Print / Logo / Margins', mod: 0.3 },
        { id: 'border_back', label: 'Border / Edge', mod: -0.1 },
        { id: 'corner_tl', label: 'Top-Left Corner', mod: -0.15 },
        { id: 'corner_tr', label: 'Top-Right Corner', mod: -0.15 },
        { id: 'corner_bl', label: 'Bottom-Left Corner', mod: -0.15 },
        { id: 'corner_br', label: 'Bottom-Right Corner', mod: -0.15 },
    ],
};

export const FLAW_TYPE_LABELS = {
    hairline_gloss: 'Hairline Gloss Scratch / Factory Line',
    visible_scratch: 'Visible Surface Scratch',
    deep_scratch: 'Deep Scratch / Sharp Groove',
    true_cut: 'True Cut / Razor Nick (Fiber Break)',
    pinpoint_dimple: 'Pinpoint Factory Dimple (<1mm)',
    shallow_indent: 'Shallow Handling Indent / Dimple',
    sharp_dent: 'Sharp Dent / Crater',
    color_loss_dimple: 'Dimple w/ Color Loss / Chipped Chrome',
    ink_void: 'Factory Ink Void ("Fish-Eye")',
    impact_gouge: 'Impact Gouge / Paper Loss',
    crease: 'Crease / Surface Wrinkle',
    print_line: 'Print Line / Roller Mark',
    surface_scuff: 'Surface Scuff / Dull Gloss Patch',
    corner_micro: 'Corner Micro-Softness / White Tick',
    corner_ding: 'Corner Ding / Blunting / Peel',
    edge_chip: 'Edge Chipping / Silvering / Nick',
} as const;

export type FlawType = keyof typeof FLAW_TYPE_LABELS;

export const VISIBILITY_LABELS = {
    indirect: 'Indirect / Raking Light Only',
    head_on: 'Visible Head-On',
    deep: 'Deep / Breaks Ink or Fibers',
} as const;

export type Visibility = keyof typeof VISIBILITY_LABELS;

export const SIZE_LABELS = {
    tiny: 'Tiny (<1mm)',
    small: 'Small (1–4mm)',
    medium: 'Medium (5–10mm)',
    large: 'Large (>10mm)',
} as const;

export type FlawSize = keyof typeof SIZE_LABELS;

export interface Flaw {
    id: number;
    side: Side;
    zone: ZoneId;
    type: FlawType;
    visibility: Visibility;
    size: FlawSize;
    /** Raised bump pushes through to the opposite side. */
    telegraphs: boolean;
    /** Flaw reaches or splits the card edge (tear / trimming risk). */
    edgeSplit: boolean;
    /** Pin position on the card diagram, in percent. */
    x: number;
    y: number;
    /** Set when the flaw came from AI Process (links it to its box on the photo). */
    aiId?: string;
}

// Per-corner / per-edge audit (from the checklist) -------------------------------

export const CORNER_KEYS = ['f_tl', 'f_tr', 'f_bl', 'f_br', 'b_tl', 'b_tr', 'b_bl', 'b_br'] as const;
export type CornerKey = (typeof CORNER_KEYS)[number];
export type CornerState = 'sharp' | 'micro' | 'white' | 'ding';
export const CORNER_STATES: ReadonlyArray<{ id: CornerState; label: string; short: string }> = [
    { id: 'sharp', label: 'Sharp', short: '10' },
    { id: 'micro', label: 'Micro-touch', short: '9' },
    { id: 'white', label: 'White touch', short: '8' },
    { id: 'ding', label: 'Frayed / ding', short: '6-7' },
];

export const EDGE_KEYS = ['top', 'bottom', 'left', 'right'] as const;
export type EdgeKey = (typeof EDGE_KEYS)[number];
export type EdgeState = 'pass' | 'minor' | 'fail';

export type CheckLevel = 'pass' | 'minor' | 'fail';

/**
 * `true` means the check FAILED. Kept so old saved drafts still validate; the page no longer shows these
 * checks and evaluateCard always treats them as passed (step 2 removed).
 */
export const PASSED_GATE: AuthGate = { dimensions: false, ink: false, altered: false };

/** Copy of the input with the removed step-2 gate forced to pass. */
export function withPassedGate<T extends { gate: AuthGate }>(input: T): T {
    return { ...input, gate: { ...PASSED_GATE } };
}

export interface AuthGate {
    dimensions: boolean;
    ink: boolean;
    altered: boolean;
}

export interface Centering {
    frontLR: number;
    frontTB: number;
    backLR: number;
    backTB: number;
}

export interface PreGradeInput {
    stock: StockId;
    corners: Record<CornerKey, CornerState>;
    edges: Record<EdgeKey, EdgeState>;
    centering: Centering;
    print: CheckLevel;
    gate: AuthGate;
    flaws: Flaw[];
}

export function createDefaultInput(): PreGradeInput {
    return {
        stock: 'chromium',
        corners: Object.fromEntries(CORNER_KEYS.map(k => [k, 'sharp'])) as Record<CornerKey, CornerState>,
        edges: Object.fromEntries(EDGE_KEYS.map(k => [k, 'pass'])) as Record<EdgeKey, EdgeState>,
        centering: { frontLR: 50, frontTB: 50, backLR: 50, backTB: 50 },
        print: 'pass',
        gate: { dimensions: false, ink: false, altered: false },
        flaws: [],
    };
}

// ---------------------------------------------------------------------------
// Centering
// ---------------------------------------------------------------------------

export interface CenteringResult {
    ceiling: number;
    frontCeiling: number;
    backCeiling: number;
    frontWorst: number;
    backWorst: number;
    isBorderlineGem: boolean;
    hint: string;
}

export function evaluateCentering(centering: Centering): CenteringResult {
    const { frontLR, frontTB, backLR, backTB } = centering;
    const frontWorst = Math.max(frontLR, frontTB);
    const backWorst = Math.max(backLR, backTB);

    // PSA modern front centering cutoffs
    let frontCeiling = 10;
    if (frontWorst > 80) frontCeiling = 4;
    else if (frontWorst > 75) frontCeiling = 5;
    else if (frontWorst > 70) frontCeiling = 6;
    else if (frontWorst > 65) frontCeiling = 7;
    else if (frontWorst > 60) frontCeiling = 8;
    else if (frontWorst > 55) frontCeiling = 9;

    // PSA modern back centering cutoffs
    let backCeiling = 10;
    if (backWorst > 90) backCeiling = 8;
    else if (backWorst > 75) backCeiling = 9;

    const ceiling = Math.min(frontCeiling, backCeiling);
    const isBorderlineGem = ceiling === 10 && (frontWorst >= 54 || backWorst >= 72);

    let hint: string;
    if (ceiling === 10 && !isBorderlineGem) hint = 'Well within PSA 10 modern centering standards.';
    else if (isBorderlineGem) hint = 'Borderline 54–55/45: counts as 1 PSA 10 grace point.';
    else hint = `Worst axis caps centering at PSA ${ceiling}.`;

    return { ceiling, frontCeiling, backCeiling, frontWorst, backWorst, isBorderlineGem, hint };
}

// ---------------------------------------------------------------------------
// Single-flaw engine (faithful port of the original)
// ---------------------------------------------------------------------------

export interface EvaluatedFlaw {
    flaw: Flaw;
    zoneLabel: string;
    baseScore: number;
    ceiling: number;
    isGraceEligible: boolean;
    gemChance: number;
    n1Risk: boolean;
    note: string;
}

export function evaluateSingleFlaw(flaw: Flaw, stock: StockId): EvaluatedFlaw {
    const isFront = flaw.side === 'front';
    const zoneObj = ZONES[flaw.side].find(z => z.id === flaw.zone) ?? { label: flaw.zone as string, mod: 0 };

    let baseScore = 9.0;
    let ceiling = 10;
    let isGraceEligible = false;
    let gemChance = 0; // individual gem probability if this is the only flaw
    let n1Risk = false;
    let note = '';

    switch (flaw.type) {
        case 'hairline_gloss':
            if (!isFront && flaw.visibility === 'indirect') {
                baseScore = 9.25;
                ceiling = 10;
                isGraceEligible = true;
                gemChance = flaw.size === 'tiny' || flaw.size === 'small' ? 0.35 : 0.15;
                note = 'Minimal back gloss hairline under indirect light (9/10 borderline).';
            } else if (isFront && flaw.visibility === 'indirect') {
                baseScore = 8.7;
                ceiling = 9;
                note = 'Front hairline visible under raking light typically caps at PSA 9.';
            } else {
                baseScore = isFront ? 7.6 : 8.3;
                ceiling = isFront ? 8 : 9;
                note = 'Visible gloss scratch pulls eye appeal down.';
            }
            break;

        case 'visible_scratch':
            baseScore = isFront ? 7.2 : 8.0;
            ceiling = 8;
            note = 'Head-on surface scratch in top ink/coating.';
            break;

        case 'deep_scratch':
            baseScore = isFront ? 6.0 : 6.7;
            ceiling = isFront ? 6 : 7;
            note = 'Deep groove catching light acts as a structural surface flaw.';
            break;

        case 'true_cut':
            baseScore = isFront ? 5.2 : 5.7;
            ceiling = 6;
            note = 'True cut slicing paper fibers enforces a strict PSA 5–6 structural ceiling.';
            if (flaw.edgeSplit) {
                baseScore = 4.6;
                ceiling = 5;
                n1Risk = true;
                note = 'Cut reaching edge grades as minor tear (PSA 4–5) with N1 trimming risk.';
            }
            break;

        case 'pinpoint_dimple':
            if (!isFront && flaw.visibility === 'indirect' && stock === 'chromium') {
                baseScore = 8.95;
                ceiling = 10;
                isGraceEligible = true;
                gemChance = 0.15;
                note = 'Tiny back chrome factory dimple: PSA 9 most likely, slim ~15% shot at 10.';
            } else if (!isFront && flaw.visibility === 'indirect') {
                baseScore = stock === 'matte' ? 8.1 : 8.5;
                ceiling = 9;
                note = 'Subtle back dimple on paper stock typically lands PSA 8–9.';
            } else {
                baseScore = isFront ? 8.0 : 8.4;
                ceiling = 9;
                note = 'Front pinpoint dimple limits Gem Mint upside.';
            }
            break;

        case 'shallow_indent':
            baseScore = isFront ? 7.0 : 7.8;
            ceiling = 8;
            note = 'Handling indentation alters the surface plane.';
            break;

        case 'sharp_dent':
            baseScore = isFront ? 5.4 : 5.9;
            ceiling = 6;
            note = 'Sharp crater/dent with rim shadow enforces a PSA 5–6 ceiling.';
            break;

        case 'color_loss_dimple':
            if (isFront) {
                baseScore = stock === 'chromium' ? 6.4 : 5.8;
                ceiling = stock === 'chromium' ? 7 : 6;
                note = 'Front pen-tip dimple with color loss kills eye appeal (PSA 6–7 chrome, 5–6 paper).';
            } else {
                baseScore = 7.2;
                ceiling = 8;
                note = 'Back color-loss dimple is noticeable but slightly less punitive than front.';
            }
            break;

        case 'ink_void':
            baseScore = isFront ? 7.4 : 8.3;
            ceiling = isFront ? 8 : 9;
            note = 'Factory ink void ("fish-eye") is penalized less than physical gouging.';
            break;

        case 'impact_gouge':
            baseScore = isFront ? 5.2 : 5.8;
            ceiling = 6;
            note = 'Exposed paper fibers / gouge treated as minor paper loss (PSA 5–6).';
            break;

        case 'crease':
            baseScore = 5.2;
            ceiling = 6;
            note = 'Any crease or surface wrinkle enforces an automatic PSA 5–6 ceiling.';
            break;

        case 'print_line':
            if (!isFront && flaw.visibility === 'indirect') {
                baseScore = 9.15;
                ceiling = 10;
                isGraceEligible = true;
                gemChance = stock === 'chromium' ? 0.3 : 0.2;
                note = 'Faint back factory print line can survive review on clean chrome.';
            } else {
                baseScore = isFront ? 8.4 : 8.8;
                ceiling = 9;
                note = 'Visible factory print/roller line typically caps at PSA 9.';
            }
            break;

        case 'surface_scuff':
            baseScore = isFront ? 7.5 : 8.2;
            ceiling = isFront ? 8 : 9;
            note = 'Cloudy scuff breaks gloss reflection.';
            break;

        case 'corner_micro':
            baseScore = isFront ? 8.7 : 9.0;
            ceiling = 9;
            note = 'Corner micro-softness/white tick locks out Gem Mint 10.';
            break;

        case 'corner_ding':
            baseScore = 6.2;
            ceiling = 7;
            note = 'Blunted or dinged corner drops card into EX-MT / NM territory.';
            break;

        case 'edge_chip':
            baseScore = isFront ? 7.8 : 8.3;
            ceiling = isFront ? 8 : 9;
            note = 'Edge chipping/silvering stands out on modern borders.';
            break;
    }

    // Visibility & depth adjustments
    if (flaw.visibility === 'deep') {
        baseScore = Math.min(baseScore - 1.1, 6.0);
        ceiling = Math.min(ceiling, 6);
        isGraceEligible = false;
        gemChance = 0;
    } else if (flaw.visibility === 'head_on' && isGraceEligible) {
        baseScore -= 0.7;
        ceiling = Math.min(ceiling, 9);
        isGraceEligible = false;
        gemChance = 0;
    }

    // Size adjustments
    if (flaw.size === 'medium') {
        baseScore -= 0.45;
        if (isGraceEligible) {
            gemChance *= 0.4;
            if (gemChance < 0.08) {
                isGraceEligible = false;
                ceiling = Math.min(ceiling, 9);
            }
        }
    } else if (flaw.size === 'large') {
        baseScore -= 0.95;
        ceiling = Math.min(ceiling, isFront ? 7 : 8);
        isGraceEligible = false;
        gemChance = 0;
    }

    // Zone modifier
    baseScore += zoneObj.mod;

    // Stock modifier
    if (stock === 'matte' && ['visible_scratch', 'deep_scratch', 'true_cut', 'edge_chip', 'corner_micro', 'shallow_indent'].includes(flaw.type)) {
        baseScore -= 0.35;
    }
    if (stock === 'thick' && ['corner_micro', 'corner_ding', 'edge_chip'].includes(flaw.type)) {
        baseScore -= 0.25;
    }

    // Telegraphing to the opposite side
    if (flaw.telegraphs) {
        baseScore = Math.min(baseScore, 5.5);
        ceiling = Math.min(ceiling, 6);
        isGraceEligible = false;
        gemChance = 0;
        note = 'Telegraphing bump on opposite side grades as structural deformation (PSA 5–6 cap).';
    }

    // Edge split
    if (flaw.edgeSplit && flaw.type !== 'true_cut') {
        baseScore = Math.min(baseScore - 0.8, 5.8);
        ceiling = Math.min(ceiling, 6);
        isGraceEligible = false;
        gemChance = 0;
    }

    baseScore = Math.max(4.0, Math.min(10.0, baseScore));
    ceiling = Math.max(4, Math.min(10, Math.min(ceiling, Math.ceil(baseScore + 0.35))));

    return { flaw, zoneLabel: zoneObj.label, baseScore, ceiling, isGraceEligible, gemChance, n1Risk, note };
}

// ---------------------------------------------------------------------------
// Corners and edges
// ---------------------------------------------------------------------------

export type CornerCategory = 'razor_sharp' | 'whisper_soft' | 'visible_touch' | 'two_soft' | 'two_white' | 'dinged';
export type EdgeCategory = 'clean' | 'minor_rough' | 'light_chipping' | 'heavy_chipping';

interface Pillar {
    ceiling: number;
    score: number;
    label: string;
    grace?: boolean;
    gemChance?: number;
}

const CORNER_MAP: Record<CornerCategory, Pillar> = {
    razor_sharp: { ceiling: 10, score: 10, label: 'Razor Sharp (10x clean)' },
    whisper_soft: { ceiling: 9, score: 8.9, label: '1 Whisper-Soft Corner' },
    visible_touch: { ceiling: 8, score: 8.0, label: '1 Visible White Touch' },
    two_soft: { ceiling: 8, score: 7.5, label: '2+ Soft / Frayed Corners' },
    two_white: { ceiling: 7, score: 6.8, label: '2+ White / Blunted Corners' },
    dinged: { ceiling: 6, score: 5.6, label: 'Dinged / Bent Corner' },
};

const EDGE_MAP: Record<EdgeCategory, Pillar> = {
    clean: { ceiling: 10, score: 10, label: 'Clean Factory Cut' },
    minor_rough: { ceiling: 10, score: 9.3, label: 'Minor Rough Paper Cut', grace: true, gemChance: 0.45 },
    light_chipping: { ceiling: 8, score: 8.0, label: 'Light Edge Chipping / Silvering' },
    heavy_chipping: { ceiling: 7, score: 6.5, label: 'Heavy Chipping / Edge Nick' },
};

/**
 * Reduce the eight per-corner states to calibrated categories.
 * Caps follow the checklist's stricter rules (Dusten, 11:25 AM ET 2026-12-07):
 *   1 micro = 9; 1 white = 8; 2+ micros or 1 white + micros = 8; 2+ whites = 7; any ding = 6.
 * 3+ white touches stay at the same PSA 7 cap as 2 (checklist: count of whites >= 2).
 * 3+ micro touches stay at the same PSA 8 cap as 2 (checklist: count of micros >= 2).
 */
export function deriveCornerCategory(corners: Record<CornerKey, CornerState>): CornerCategory {
    const states = CORNER_KEYS.map(k => corners[k]);
    const dings = states.filter(s => s === 'ding').length;
    const whites = states.filter(s => s === 'white').length;
    const micros = states.filter(s => s === 'micro').length;
    if (dings >= 1) return 'dinged';
    if (whites >= 2) return 'two_white';
    if (whites + micros >= 2) return 'two_soft';
    if (whites === 1) return 'visible_touch';
    if (micros === 1) return 'whisper_soft';
    return 'razor_sharp';
}

/** Reduce the four per-edge states to the base calculator's four calibrated categories. */
export function deriveEdgeCategory(edges: Record<EdgeKey, EdgeState>): EdgeCategory {
    const states = EDGE_KEYS.map(k => edges[k]);
    const fails = states.filter(s => s === 'fail').length;
    const minors = states.filter(s => s === 'minor').length;
    if (fails >= 2) return 'heavy_chipping';
    if (fails === 1) return 'light_chipping';
    if (minors >= 1) return 'minor_rough';
    return 'clean';
}

export function evaluateBasePillars(stock: StockId, corners: CornerCategory, edges: EdgeCategory): { corners: Pillar; edges: Pillar } {
    const c = { ...CORNER_MAP[corners] };
    const e = { ...EDGE_MAP[edges] };
    // Matte / thick stock are slightly stricter on imperfect corners / edges
    if (stock === 'matte' && c.ceiling < 10) c.score -= 0.25;
    if (stock === 'thick' && e.ceiling < 10) e.score -= 0.25;
    return { corners: c, edges: e };
}

// ---------------------------------------------------------------------------
// Probability distribution
// ---------------------------------------------------------------------------

export type GradeBuckets = Record<10 | 9 | 8 | 7 | 6 | 5, number>;

export function buildProbabilityDistribution(overallCeiling: number, effectiveScore: number, gemProb: number): GradeBuckets {
    // Buckets: 10, 9, 8, 7, 6, 5 (5 represents <= 5)
    const buckets: GradeBuckets = { 10: 0, 9: 0, 8: 0, 7: 0, 6: 0, 5: 0 };

    if (overallCeiling < 5) {
        // Ceiling below the lowest bucket (front centering worse than 80/20): everything is "<= 5".
        buckets[5] = 100;
        return buckets;
    }

    if (overallCeiling === 10 && gemProb > 0) {
        buckets[10] = Math.round(gemProb * 100);
        const rem = 100 - buckets[10];
        if (effectiveScore >= 9.0) {
            buckets[9] = Math.round(rem * 0.88);
            buckets[8] = rem - buckets[9];
        } else {
            buckets[9] = Math.round(rem * 0.72);
            buckets[8] = rem - buckets[9];
        }
        return buckets;
    }

    // Distribute around the effective score, strictly capped at the overall ceiling
    const grades = [9, 8, 7, 6, 5] as const;
    const weights: Record<number, number> = {};
    let totalW = 0;
    for (const g of grades) {
        if (g > overallCeiling) {
            weights[g] = 0;
        } else {
            const dist = Math.abs(g - effectiveScore);
            const w = Math.exp(-Math.pow(dist, 2) / 0.65);
            weights[g] = w;
            totalW += w;
        }
    }

    let assigned = 0;
    for (const g of grades) {
        if (weights[g] > 0) {
            const pct = Math.round((weights[g] / totalW) * 100);
            buckets[g] = pct;
            assigned += pct;
        }
    }

    // Fix the rounding remainder on the highest-weight bucket
    const diff = 100 - assigned;
    if (diff !== 0) {
        const topG = grades.reduce<number>((a, b) => (weights[b] > weights[a] ? b : a), Math.min(9, overallCeiling));
        const key = topG as keyof GradeBuckets;
        buckets[key] = Math.max(0, buckets[key] + diff);
    }
    return buckets;
}

// ---------------------------------------------------------------------------
// Whole-card evaluation
// ---------------------------------------------------------------------------

export interface Factor {
    name: string;
    ceiling: number;
    score: number;
    isGrace: boolean;
    gemChance: number;
    detail: string;
    n1Risk?: boolean;
}

export interface Evaluation {
    overallCeiling: number;
    mostLikely: number;
    /** The score the probability model is centred on after grace and flaw stacking. */
    effectiveScore: number;
    probs: GradeBuckets;
    weakestFactor: Factor;
    stackingNote: string;
    factors: Factor[];
    evaluatedFlaws: EvaluatedFlaw[];
    hasN1Risk: boolean;
    /** Number of borderline "grace point" items (PSA allows one trivial flaw for a 10). */
    graceCount: number;
    killSwitch: boolean;
    killReasons: string[];
    centering: CenteringResult;
    cornerCategory: CornerCategory;
    edgeCategory: EdgeCategory;
}

const KILL_REASONS: Array<{ key: keyof AuthGate; text: string }> = [
    { key: 'dimensions', text: 'Trimming / dimension mismatch (N1 risk)' },
    { key: 'ink', text: 'Authenticity / ink pattern fail' },
    { key: 'altered', text: 'Altered surface / pressed crease (N4–N9 risk)' },
];

export function evaluateCard(input: PreGradeInput): Evaluation {
    const centering = evaluateCentering(input.centering);
    const cornerCategory = deriveCornerCategory(input.corners);
    const edgeCategory = deriveEdgeCategory(input.edges);
    const base = evaluateBasePillars(input.stock, cornerCategory, edgeCategory);
    const evaluatedFlaws = input.flaws.map(f => evaluateSingleFlaw(f, input.stock));
    // Step 2 (authenticity & alteration gate) was removed from the page: every card is treated as passing
    // those checks, including old saved drafts that stored a failed gate.
    const killReasons: string[] = [];
    void KILL_REASONS;
    const killSwitch = killReasons.length > 0;

    const factors: Factor[] = [];
    if (killSwitch) {
        factors.push({
            name: 'Authenticity / Alteration Gate',
            ceiling: 5,
            score: 4,
            isGrace: false,
            gemChance: 0,
            detail: `${killReasons.join('; ')} — no-grade risk`,
        });
    }

    factors.push(
        {
            name: 'Centering',
            ceiling: centering.ceiling,
            score: centering.ceiling === 10 ? (centering.isBorderlineGem ? 9.35 : 10) : centering.ceiling - 0.1,
            isGrace: centering.isBorderlineGem,
            gemChance: centering.isBorderlineGem ? 0.55 : 1.0,
            detail: `Front ${centering.frontWorst}/${100 - centering.frontWorst}, Back ${centering.backWorst}/${100 - centering.backWorst}`,
        },
        {
            name: 'Base Corners',
            ceiling: base.corners.ceiling,
            score: base.corners.score,
            isGrace: false,
            gemChance: base.corners.ceiling === 10 ? 1.0 : 0,
            detail: base.corners.label,
        },
        {
            name: 'Base Edges',
            ceiling: base.edges.ceiling,
            score: base.edges.score,
            isGrace: !!base.edges.grace,
            gemChance: base.edges.grace ? (base.edges.gemChance ?? 0) : base.edges.ceiling === 10 ? 1.0 : 0,
            detail: base.edges.label,
        },
    );

    // Print registration / focus (added from the checklist); "pass" adds no row.
    if (input.print === 'minor') {
        factors.push({
            name: 'Print Quality',
            ceiling: 10,
            score: 9.2,
            isGrace: true,
            gemChance: 0.4,
            detail: 'Minor print registration / focus softness',
        });
    } else if (input.print === 'fail') {
        factors.push({
            name: 'Print Quality',
            ceiling: 8,
            score: 7.6,
            isGrace: false,
            gemChance: 0,
            detail: 'Out-of-register or dull print',
        });
    }

    evaluatedFlaws.forEach((ef, idx) => {
        factors.push({
            name: `Pin #${idx + 1} (${ef.flaw.side.toUpperCase()} — ${FLAW_TYPE_LABELS[ef.flaw.type]})`,
            ceiling: ef.ceiling,
            score: ef.baseScore,
            isGrace: ef.isGraceEligible,
            gemChance: ef.gemChance,
            detail: `${ef.zoneLabel} • ${ef.note}`,
            n1Risk: ef.n1Risk,
        });
    });

    // Weakest-link ceiling
    let overallCeiling = Math.min(...factors.map(f => f.ceiling));
    let minScore = Math.min(...factors.map(f => f.score));

    // Grace-point stacking rule for PSA 10
    const graceFactors = factors.filter(f => f.isGrace);
    let gemProb = 0;
    let stackingNote = '';

    if (overallCeiling === 10) {
        if (graceFactors.length === 0) {
            gemProb = 0.85; // even clean modern cards carry ~15% subjective 9 risk
        } else if (graceFactors.length === 1) {
            gemProb = graceFactors[0].gemChance;
        } else {
            overallCeiling = 9;
            minScore = Math.min(minScore, 8.85);
            gemProb = 0;
            stackingNote = `Flaw Stacking: ${graceFactors.length} borderline grace flaws stack together, eliminating Gem Mint 10 upside and locking the ceiling at PSA 9.`;
        }
    }

    // Moderate flaw stacking at the same tier (2+ items at PSA 8 or lower)
    const flawsAtLowestTier = factors.filter(f => f.ceiling <= overallCeiling && f.ceiling <= 8);
    if (flawsAtLowestTier.length >= 2) {
        minScore = Math.max(4.0, minScore - 0.55);
        stackingNote = `Multiple moderate flaws (${flawsAtLowestTier.length} items at PSA ${overallCeiling} or lower) compound and increase the chance of dropping a full grade.`;
    }

    let probs = buildProbabilityDistribution(overallCeiling, minScore, gemProb);

    let mostLikely = 10;
    let maxPct = -1;
    for (const g of [10, 9, 8, 7, 6, 5] as const) {
        if (probs[g] > maxPct) {
            maxPct = probs[g];
            mostLikely = g;
        }
    }

    const weakestFactor = factors.reduce((prev, curr) => (curr.score < prev.score ? curr : prev), factors[0]);
    const hasN1Risk = evaluatedFlaws.some(ef => ef.n1Risk);

    if (killSwitch) {
        // No grade is expected at all: report zero odds rather than a misleading distribution.
        probs = { 10: 0, 9: 0, 8: 0, 7: 0, 6: 0, 5: 0 };
        mostLikely = 5;
        overallCeiling = 5;
        stackingNote = '';
    }

    return {
        overallCeiling,
        mostLikely,
        effectiveScore: minScore,
        probs,
        weakestFactor,
        stackingNote,
        factors,
        evaluatedFlaws,
        hasN1Risk,
        graceCount: graceFactors.length,
        killSwitch,
        killReasons,
        centering,
        cornerCategory,
        edgeCategory,
    };
}

// ---------------------------------------------------------------------------
// Submit vs sell raw (EV)
// ---------------------------------------------------------------------------

export interface EvInputs {
    raw: number;
    fee: number;
    v10: number;
    v9: number;
    v8: number;
}

export type EvVerdict = 'strong_submit' | 'marginal' | 'sell_raw' | 'do_not_submit';

export interface EvResult {
    gross: number;
    net: number;
    verdict: EvVerdict;
    /** PSA 10 rate at which submitting breaks even, assuming every non-10 sells at the PSA 9 comp. */
    breakEvenGemRate: number | null;
}

export const EV_VERDICT_LABELS: Record<EvVerdict, string> = {
    strong_submit: 'Strong Submit',
    marginal: 'Coin Flip / Marginal',
    sell_raw: 'Sell Raw',
    do_not_submit: 'Do Not Submit',
};

const money = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0);

export function evaluateEV(evaluation: Pick<Evaluation, 'probs' | 'killSwitch'>, inputs: EvInputs): EvResult {
    const raw = money(inputs.raw);
    const fee = money(inputs.fee);
    const v10 = money(inputs.v10);
    const v9 = money(inputs.v9);
    const v8 = money(inputs.v8);
    // Estimate <= 7 values conservatively relative to PSA 8
    const v7 = v8 * 0.72;
    const v6 = v8 * 0.52;
    const v5 = v8 * 0.35;

    const p = evaluation.probs;
    const gross = evaluation.killSwitch
        ? 0
        : (p[10] / 100) * v10 + (p[9] / 100) * v9 + (p[8] / 100) * v8 + (p[7] / 100) * v7 + (p[6] / 100) * v6 + (p[5] / 100) * v5;
    const net = gross - fee - raw;

    let verdict: EvVerdict;
    if (evaluation.killSwitch) verdict = 'do_not_submit';
    else if (net >= 15) verdict = 'strong_submit';
    else if (net >= -5) verdict = 'marginal';
    else verdict = 'sell_raw';

    const spread = v10 - v9;
    const breakEvenGemRate = spread > 0 ? Math.max(0, Math.min(100, Math.round(((raw + fee - v9) / spread) * 100))) : null;

    return { gross, net, verdict, breakEvenGemRate };
}

export function formatSignedMoney(n: number): string {
    return `${n >= 0 ? '+' : '-'}$${Math.abs(n).toFixed(2)}`;
}

// ---------------------------------------------------------------------------
// Canvas helpers (flaw mapper)
// ---------------------------------------------------------------------------

export function detectZoneFromCoords(side: Side, xPct: number, yPct: number): ZoneId {
    // Corners (within 15% of each corner)
    if (xPct <= 15 && yPct <= 15) return 'corner_tl';
    if (xPct >= 85 && yPct <= 15) return 'corner_tr';
    if (xPct <= 15 && yPct >= 85) return 'corner_bl';
    if (xPct >= 85 && yPct >= 85) return 'corner_br';

    // Borders / edges
    if (xPct <= 11 || xPct >= 89 || yPct <= 9 || yPct >= 91) {
        return side === 'front' ? 'border' : 'border_back';
    }

    if (side === 'front') {
        if (xPct >= 26 && xPct <= 74 && yPct >= 22 && yPct <= 50) return 'focal';
        if (xPct >= 22 && xPct <= 78 && yPct > 50 && yPct <= 84) return 'solid';
        return 'busy';
    }
    if (yPct >= 13 && yPct <= 35) return 'solid_back';
    if (yPct > 35 && yPct <= 74) return 'stat_box';
    return 'fine_print';
}

export function getDefaultCoordsForZone(zoneId: ZoneId): { x: number; y: number } {
    const map: Record<ZoneId, { x: number; y: number }> = {
        corner_tl: { x: 8, y: 7 },
        corner_tr: { x: 92, y: 7 },
        corner_bl: { x: 8, y: 93 },
        corner_br: { x: 92, y: 93 },
        border: { x: 6, y: 50 },
        border_back: { x: 94, y: 50 },
        focal: { x: 50, y: 36 },
        solid: { x: 50, y: 66 },
        busy: { x: 24, y: 24 },
        solid_back: { x: 50, y: 24 },
        stat_box: { x: 50, y: 55 },
        fine_print: { x: 50, y: 82 },
    };
    return map[zoneId] ?? { x: 50, y: 50 };
}

// ---------------------------------------------------------------------------
// Presets
// ---------------------------------------------------------------------------

export interface Preset {
    id: 'clean_gem' | 'back_hairline' | 'back_dimple' | 'front_color_loss' | 'reset';
    label: string;
    cardName: string;
    side: Side;
    input: PreGradeInput;
}

function presetInput(flaws: Array<Omit<Flaw, 'id' | 'telegraphs' | 'edgeSplit'>>): PreGradeInput {
    const input = createDefaultInput();
    input.flaws = flaws.map((f, i) => ({ id: i + 1, telegraphs: false, edgeSplit: false, ...f }));
    return input;
}

export const PRESETS: Preset[] = [
    { id: 'clean_gem', label: 'Clean Gem Candidate', cardName: '2025 Topps Chrome #100 Refractor', side: 'front', input: presetInput([]) },
    {
        id: 'back_hairline',
        label: 'Minimal Back Hairline (Indirect Light)',
        cardName: '2025 Prizm Silver Rookie #201',
        side: 'back',
        input: presetInput([{ side: 'back', zone: 'stat_box', type: 'hairline_gloss', visibility: 'indirect', size: 'small', x: 52, y: 56 }]),
    },
    {
        id: 'back_dimple',
        label: 'Back Pinpoint Chrome Dimple',
        cardName: '2025 Optic Rated Rookie Holo',
        side: 'back',
        input: presetInput([{ side: 'back', zone: 'fine_print', type: 'pinpoint_dimple', visibility: 'indirect', size: 'tiny', x: 62, y: 82 }]),
    },
    {
        id: 'front_color_loss',
        label: 'Front Pen-Tip Color-Loss Dimple',
        cardName: '2025 Topps Chrome #100 Blue Refractor',
        side: 'front',
        input: presetInput([{ side: 'front', zone: 'solid', type: 'color_loss_dimple', visibility: 'head_on', size: 'tiny', x: 48, y: 64 }]),
    },
    { id: 'reset', label: 'Reset / New Card', cardName: '', side: 'front', input: presetInput([]) },
];

export function getPreset(id: Preset['id']): Preset {
    const preset = PRESETS.find(p => p.id === id);
    if (!preset) throw new Error(`Unknown pre-grade preset: ${id}`);
    // Hand out a fresh copy so callers can mutate it freely.
    return { ...preset, input: JSON.parse(JSON.stringify(preset.input)) as PreGradeInput };
}

// ---------------------------------------------------------------------------
// Copyable report
// ---------------------------------------------------------------------------

export function gradeLabel(grade: number): string {
    return grade <= 5 ? 'PSA <=5' : `PSA ${grade}`;
}

export function formatPreGradeReport(args: {
    cardName: string;
    sku: string;
    stock: StockId;
    evaluation: Evaluation;
    money: EvResult;
    /** When given, the report adds one line per flaw (listFlawItems). */
    input?: PreGradeInput;
    aiKeys?: ReadonlySet<string>;
}): string {
    const { evaluation: ev, money: m } = args;
    const stockObj = STOCK_TYPES.find(s => s.id === args.stock) ?? STOCK_TYPES[0];
    const name = args.cardName.trim() || 'Untitled Modern Card';
    const sku = args.sku.trim();
    const p = ev.probs;
    const lines = [
        'PSA PRE-GRADE REPORT',
        '====================',
        `Card: ${name}${sku ? ` (${sku})` : ''}`,
        `Stock: ${stockObj.label}`,
    ];
    if (ev.killSwitch) {
        lines.push(`DO NOT SUBMIT — no-grade risk: ${ev.killReasons.join('; ')}`);
    } else {
        lines.push(
            `Projected Most Likely: ${gradeLabel(ev.mostLikely)}`,
            `Realistic Ceiling: ${gradeLabel(ev.overallCeiling)}`,
            '',
            'Grade Probabilities:',
            `  PSA 10: ${p[10]}% | PSA 9: ${p[9]}% | PSA 8: ${p[8]}% | PSA 7: ${p[7]}% | PSA 6: ${p[6]}% | PSA <=5: ${p[5]}%`,
        );
    }
    lines.push(
        '',
        'Primary Limiting Factor:',
        `  ${ev.stackingNote || `${ev.weakestFactor.name} - ${ev.weakestFactor.detail}`}`,
        '',
        `PSA 10 grace points used: ${ev.graceCount} / 1`,
        `Net EV vs. selling raw: ${formatSignedMoney(m.net)} (Gross EV: $${m.gross.toFixed(2)})`,
        '',
        "Grader's Desk Breakdown:",
    );
    for (const f of ev.factors) {
        lines.push(`  - ${f.name}: Cap PSA ${f.ceiling <= 5 ? '<=5' : f.ceiling} (${f.detail})`);
    }
    if (args.input) {
        const items = listFlawItems(args.input, ev, { aiKeys: args.aiKeys });
        lines.push('', `Every flaw counted (${items.length}):`);
        if (items.length === 0) lines.push('  (none)');
        for (const it of items) lines.push(`  - ${flawItemLine(it)}`);
    }
    return lines.join('\n');
}
