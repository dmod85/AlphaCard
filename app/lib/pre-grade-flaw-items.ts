/**
 * "Every flaw counted": one line per flaw on the card, for the Grader's desk breakdown and the copied
 * report. Covers flaws in the flaw list / mapper pins (hand-added or AI-kept), each imperfect corner and
 * edge in the corner/edge audit, and a print-quality problem.
 *
 * The lines are a listing of what the engine already counts; they do not add a second penalty. Caps:
 *  - pins: the per-flaw ceiling from evaluateSingleFlaw (unchanged).
 *  - corners: each flawed corner shows the ceiling of the combined corner category (stricter caps as
 *    merged: 1 white = 8, 2+ whites = 7, any ding = 6 ...), so two whites both read 7.
 *  - edges: the combined edge category's ceiling.
 *  - print: the Print Quality factor.
 */
import {
    CORNER_KEYS,
    EDGE_KEYS,
    FLAW_TYPE_LABELS,
    VISIBILITY_LABELS,
    ZONES,
    createDefaultInput,
    evaluateCard,
    type CornerKey,
    type CornerState,
    type EdgeKey,
    type EdgeState,
    type Evaluation,
    type PreGradeInput,
    type Side,
} from './pre-grade';

export type FlawOrigin = 'manual' | 'ai';

export interface FlawItem {
    key: string;
    source: 'pin' | 'corner' | 'edge' | 'print';
    label: string;
    /** Edges are audited once for the whole card (not per side), so edge lines say 'card'. */
    side: Side | 'card';
    zone: string;
    severity: string;
    /** Cap of the combined category the engine uses for this line (corners / edges), or the flaw's own cap. */
    ceiling: number;
    score: number;
    grace: boolean;
    origin: FlawOrigin;
    /** Corners/edges only: cap (and grace) this single corner/edge would get if it were the only flawed one. */
    ownCeiling?: number;
    ownGrace?: boolean;
}

const CORNER_NAMES: Record<string, string> = { tl: 'Top-Left Corner', tr: 'Top-Right Corner', bl: 'Bottom-Left Corner', br: 'Bottom-Right Corner' };
const CORNER_SEVERITY: Record<CornerState, string> = { sharp: 'Sharp', micro: 'Micro-touch', white: 'White touch', ding: 'Frayed / ding' };
const EDGE_SEVERITY: Record<EdgeState, string> = { pass: 'Pass', minor: 'Rough cut (minor)', fail: 'Chip / nick' };

const CORNER_OWN: Partial<Record<CornerState, { ceiling: number; grace: boolean }>> = {};
function ownCorner(st: CornerState) {
    if (!CORNER_OWN[st]) {
        const d = createDefaultInput();
        d.corners[CORNER_KEYS[0]] = st;
        const f = evaluateCard(d).factors.find(x => x.name === 'Base Corners');
        CORNER_OWN[st] = { ceiling: f?.ceiling ?? 10, grace: !!f?.isGrace };
    }
    return CORNER_OWN[st]!;
}
const EDGE_OWN: Partial<Record<EdgeState, { ceiling: number; grace: boolean }>> = {};
function ownEdge(st: EdgeState) {
    if (!EDGE_OWN[st]) {
        const d = createDefaultInput();
        d.edges[EDGE_KEYS[0]] = st;
        const f = evaluateCard(d).factors.find(x => x.name === 'Base Edges');
        EDGE_OWN[st] = { ceiling: f?.ceiling ?? 10, grace: !!f?.isGrace };
    }
    return EDGE_OWN[st]!;
}

export interface FlawItemOptions {
    /** Corner/edge keys whose state came from AI Process (for the origin tag). */
    aiKeys?: ReadonlySet<string>;
}

export function listFlawItems(input: PreGradeInput, ev: Evaluation, opts: FlawItemOptions = {}): FlawItem[] {
    const items: FlawItem[] = [];
    const cornerFactor = ev.factors.find(f => f.name === 'Base Corners');
    const edgeFactor = ev.factors.find(f => f.name === 'Base Edges');

    for (const k of CORNER_KEYS) {
        const st = input.corners[k];
        if (st === 'sharp') continue;
        const side: Side = k.startsWith('f_') ? 'front' : 'back';
        const zone = CORNER_NAMES[k.slice(2)];
        items.push({
            key: `corner:${k}`,
            source: 'corner',
            label: `Corner (${side === 'front' ? 'Front' : 'Back'} ${k.slice(2).toUpperCase()})`,
            side,
            zone,
            severity: CORNER_SEVERITY[st],
            ceiling: cornerFactor?.ceiling ?? 10,
            score: cornerFactor?.score ?? 10,
            grace: !!cornerFactor?.isGrace,
            origin: opts.aiKeys?.has(`corner:${k}`) ? 'ai' : 'manual',
            ownCeiling: ownCorner(st).ceiling,
            ownGrace: ownCorner(st).grace,
        });
    }

    for (const k of EDGE_KEYS) {
        const st = input.edges[k];
        if (st === 'pass') continue;
        items.push({
            key: `edge:${k}`,
            source: 'edge',
            label: `Edge (${k[0].toUpperCase()}${k.slice(1)})`,
            side: 'card',
            zone: `${k[0].toUpperCase()}${k.slice(1)} edge`,
            severity: EDGE_SEVERITY[st],
            ceiling: edgeFactor?.ceiling ?? 10,
            score: edgeFactor?.score ?? 10,
            grace: !!edgeFactor?.isGrace,
            origin: opts.aiKeys?.has(`edge:${k}`) ? 'ai' : 'manual',
            ownCeiling: ownEdge(st).ceiling,
            ownGrace: ownEdge(st).grace,
        });
    }

    if (input.print !== 'pass') {
        const pf = ev.factors.find(f => f.name === 'Print Quality');
        items.push({
            key: 'print',
            source: 'print',
            label: 'Print Quality',
            side: 'card',
            zone: 'Whole card',
            severity: input.print === 'minor' ? 'Minor softness' : 'Out of register / dull',
            ceiling: pf?.ceiling ?? 10,
            score: pf?.score ?? 10,
            grace: !!pf?.isGrace,
            origin: 'manual',
        });
    }

    ev.evaluatedFlaws.forEach((ef, idx) => {
        const f = ef.flaw;
        const zoneLabel = ZONES[f.side].find(z => z.id === f.zone)?.label ?? ef.zoneLabel;
        items.push({
            key: `flaw:${f.id}`,
            source: 'pin',
            label: `Pin #${idx + 1} (${FLAW_TYPE_LABELS[f.type]})`,
            side: f.side,
            zone: zoneLabel,
            severity: VISIBILITY_LABELS[f.visibility],
            ceiling: ef.ceiling,
            score: ef.baseScore,
            grace: ef.isGraceEligible,
            origin: f.aiId ? 'ai' : 'manual',
        });
    });

    return items;
}

export function flawItemLine(it: FlawItem): string {
    const side = it.side === 'card' ? 'Card (edges/print are not split by side)' : it.side === 'front' ? 'Front' : 'Back';
    const cap = (n: number) => (n <= 5 ? '<=5' : String(n));
    const combined = it.source === 'corner' ? 'corners' : it.source === 'edge' ? 'edges' : '';
    const alone = it.ownCeiling !== undefined && (it.ownCeiling !== it.ceiling || !!it.ownGrace !== it.grace)
        ? ` (alone: PSA ${cap(it.ownCeiling)}${it.ownGrace ? ', grace point' : ''})` : '';
    const capText = combined ? `${combined} cap PSA ${cap(it.ceiling)}${alone}` : `cap PSA ${cap(it.ceiling)}`;
    return `${it.label} — ${side} • ${it.zone} • ${it.severity} • ${capText}${it.grace ? ' • grace point' : ''}${it.origin === 'ai' ? ' • AI' : ''}`;
}
