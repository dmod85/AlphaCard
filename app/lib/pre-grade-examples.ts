/**
 * Content for the (i) "good vs not a 10" example modals on /pre-grade. Captions are checked against the
 * engine by pre-grade-examples.test.ts, so they follow the caps as merged (stricter corner caps,
 * print-quality weights, grace window). The drawings are simple SVG illustrations in code; no photos.
 */
import { createDefaultInput, evaluateCard, type CornerState, type EdgeState, type Flaw, type PreGradeInput } from './pre-grade';

export type ExampleTopic = 'centering' | 'corners' | 'edges' | 'surface' | 'print';

export const EXAMPLE_TOPICS: ReadonlyArray<{ id: ExampleTopic; title: string }> = [
    { id: 'centering', title: 'Centering' },
    { id: 'corners', title: 'Corners' },
    { id: 'edges', title: 'Edges' },
    { id: 'surface', title: 'Surface flaws' },
    { id: 'print', title: 'Print quality' },
];

export type Illustration =
    | { kind: 'centering'; frontLR: number; frontTB: number }
    | { kind: 'corner'; state: CornerState; count?: number }
    | { kind: 'edge'; state: EdgeState; count?: number }
    | { kind: 'surface'; flaw: 'clean' | 'hairline' | 'scratch' | 'deep' | 'printline' | 'crease' | 'dent' }
    | { kind: 'print'; state: 'pass' | 'minor' | 'fail' };

export interface Example {
    id: string;
    label: string;
    /** Engine ceiling for a card whose only problem is this example. */
    cap: number;
    grace: boolean;
    caption: string;
    art: Illustration;
    /** Matching zone to crop from the user's own photo, if one is loaded. */
    zone?: 'corner' | 'edge' | 'surface' | 'card';
}

const pin = (p: Partial<Flaw>): Flaw => ({
    id: 1, side: 'front', zone: 'focal', type: 'visible_scratch', visibility: 'head_on', size: 'small',
    telegraphs: false, edgeSplit: false, x: 50, y: 40, ...p,
});

function ceilingOf(mut: (d: PreGradeInput) => void): { cap: number; grace: boolean } {
    const d = createDefaultInput();
    mut(d);
    const ev = evaluateCard(d);
    const grace = ev.graceCount > 0;
    return { cap: ev.overallCeiling, grace };
}

const corners = (states: Partial<Record<keyof PreGradeInput['corners'], CornerState>>) => ceilingOf(d => { Object.assign(d.corners, states); });
const edges = (states: Partial<Record<keyof PreGradeInput['edges'], EdgeState>>) => ceilingOf(d => { Object.assign(d.edges, states); });
const surface = (f: Partial<Flaw>) => ceilingOf(d => { d.flaws = [pin(f)]; });

export function examplesFor(topic: ExampleTopic): Example[] {
    switch (topic) {
        case 'centering': {
            const c = (frontLR: number, frontTB = 50) => ceilingOf(d => { d.centering.frontLR = frontLR; d.centering.frontTB = frontTB; });
            return [
                { id: 'c-50', label: '50/50', ...c(50), caption: 'Even borders on both axes. Centering is not the limit.', art: { kind: 'centering', frontLR: 50, frontTB: 50 }, zone: 'card' },
                { id: 'c-55', label: '55/45', ...c(55), caption: 'Front 55/45 is the PSA 10 limit (a borderline gem).', art: { kind: 'centering', frontLR: 55, frontTB: 50 }, zone: 'card' },
                { id: 'c-60', label: '60/40', ...c(60), caption: 'Front 60/40 caps centering at PSA 9.', art: { kind: 'centering', frontLR: 60, frontTB: 50 }, zone: 'card' },
                { id: 'c-65', label: '65/35', ...c(65), caption: 'Front 65/35 caps centering at PSA 8.', art: { kind: 'centering', frontLR: 65, frontTB: 50 }, zone: 'card' },
                { id: 'c-70', label: '70/30', ...c(70), caption: 'Front 70/30 caps centering at PSA 7.', art: { kind: 'centering', frontLR: 70, frontTB: 50 }, zone: 'card' },
            ];
        }
        case 'corners':
            return [
                { id: 'k-sharp', label: 'Razor sharp', ...corners({}), caption: 'All eight corners sharp, no white at the tip. PSA 10 corners.', art: { kind: 'corner', state: 'sharp' }, zone: 'corner' },
                { id: 'k-micro', label: '1 micro-touch', ...corners({ f_tr: 'micro' }), caption: 'One faint touch / whisper of white caps corners at PSA 9.', art: { kind: 'corner', state: 'micro' }, zone: 'corner' },
                { id: 'k-white', label: '1 white touch', ...corners({ f_tr: 'white' }), caption: 'One visible white touch caps corners at PSA 8.', art: { kind: 'corner', state: 'white' }, zone: 'corner' },
                { id: 'k-two-white', label: '2+ white touches', ...corners({ f_tr: 'white', f_bl: 'white' }), caption: 'Two or more white touches cap corners at PSA 7.', art: { kind: 'corner', state: 'white', count: 2 }, zone: 'corner' },
                { id: 'k-ding', label: 'Frayed / ding', ...corners({ f_tr: 'ding' }), caption: 'Any dinged, frayed or bent corner caps corners at PSA 6.', art: { kind: 'corner', state: 'ding' }, zone: 'corner' },
            ];
        case 'edges':
            return [
                { id: 'e-clean', label: 'Clean cut', ...edges({}), caption: 'Clean factory cut on all four edges. PSA 10 edges.', art: { kind: 'edge', state: 'pass' }, zone: 'edge' },
                { id: 'e-minor', label: 'Rough cut (minor)', ...edges({ top: 'minor' }), caption: 'Minor roughness keeps a PSA 10 ceiling but uses the grace point.', art: { kind: 'edge', state: 'minor' }, zone: 'edge' },
                { id: 'e-fail', label: 'Chip / nick', ...edges({ right: 'fail' }), caption: 'One chipped, silvered or nicked edge caps edges at PSA 8.', art: { kind: 'edge', state: 'fail' }, zone: 'edge' },
                { id: 'e-two-fail', label: '2+ chipped edges', ...edges({ right: 'fail', bottom: 'fail' }), caption: 'Two or more chipped edges cap edges at PSA 7.', art: { kind: 'edge', state: 'fail', count: 2 }, zone: 'edge' },
            ];
        case 'surface':
            return [
                { id: 's-clean', label: 'Clean surface', ...ceilingOf(() => {}), caption: 'No scratches, print lines, dents or creases.', art: { kind: 'surface', flaw: 'clean' }, zone: 'surface' },
                { id: 's-back-hairline', label: 'Faint back hairline', ...surface({ side: 'back', zone: 'solid_back', type: 'hairline_gloss', visibility: 'indirect' }), caption: 'A faint back gloss hairline seen only under raking light can be a grace point.', art: { kind: 'surface', flaw: 'hairline' }, zone: 'surface' },
                { id: 's-front-hairline', label: 'Front hairline (raking light)', ...surface({ type: 'hairline_gloss', visibility: 'indirect' }), caption: 'A front hairline visible under raking light caps surface at PSA 9.', art: { kind: 'surface', flaw: 'hairline' }, zone: 'surface' },
                { id: 's-scratch', label: 'Visible scratch', ...surface({ type: 'visible_scratch', visibility: 'head_on' }), caption: 'A head-on surface scratch caps surface at PSA 8.', art: { kind: 'surface', flaw: 'scratch' }, zone: 'surface' },
                { id: 's-deep', label: 'Deep scratch', ...surface({ type: 'deep_scratch', visibility: 'deep' }), caption: 'A deep scratch or sharp groove on the front caps the card at PSA 5.', art: { kind: 'surface', flaw: 'deep' }, zone: 'surface' },
                { id: 's-crease', label: 'Small crease', ...surface({ type: 'crease', visibility: 'head_on', size: 'small' }), caption: 'A small crease or wrinkle caps the card at PSA 6 (medium or larger: PSA 5).', art: { kind: 'surface', flaw: 'crease' }, zone: 'surface' },
            ];
        case 'print':
            return [
                { id: 'p-pass', label: 'Pass', ...ceilingOf(() => {}), caption: 'In register, sharp focus, full colour.', art: { kind: 'print', state: 'pass' }, zone: 'surface' },
                { id: 'p-minor', label: 'Minor softness', ...ceilingOf(d => { d.print = 'minor'; }), caption: 'Minor print / focus softness keeps a PSA 10 ceiling but uses the grace point.', art: { kind: 'print', state: 'minor' }, zone: 'surface' },
                { id: 'p-fail', label: 'Out of register / dull', ...ceilingOf(d => { d.print = 'fail'; }), caption: 'Out-of-register or dull print caps the card at PSA 8.', art: { kind: 'print', state: 'fail' }, zone: 'surface' },
            ];
    }
}
