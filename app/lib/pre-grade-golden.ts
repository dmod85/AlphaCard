// Golden outputs captured by running the ORIGINAL precalculator-base.html script (stubbed DOM)
// on each scenario. The TypeScript port in pre-grade.ts must reproduce them exactly.
// The original's "front centering > 80" case is intentionally excluded: it produced NaN
// probabilities, which the port fixes (see pre-grade.test.ts).

export type GoldenStock = 'chromium' | 'glossy' | 'matte' | 'thick';
export type GoldenCorners = 'razor_sharp' | 'whisper_soft' | 'visible_touch' | 'two_soft' | 'dinged';
export type GoldenEdges = 'clean' | 'minor_rough' | 'light_chipping' | 'heavy_chipping';

export interface GoldenFlaw {
    side: 'front' | 'back';
    zone: string;
    type: string;
    visibility: string;
    size: string;
    telegraphs: boolean;
    edgeSplit: boolean;
}

export interface GoldenScenario {
    name: string;
    stock: GoldenStock;
    corners: GoldenCorners;
    edges: GoldenEdges;
    centering: { frontLR: number; frontTB: number; backLR: number; backTB: number };
    flaws: GoldenFlaw[];
    ev: { raw: number; fee: number; v10: number; v9: number; v8: number };
    expect: {
        overallCeiling: number;
        mostLikely: number;
        probs: Record<number, number>;
        stackingNote: string;
        hasN1Risk: boolean;
        weakest: { name: string; ceiling: number; score: number };
        factors: Array<{ name: string; ceiling: number; score: number; isGrace: boolean; gemChance: number; detail: string }>;
        evGross: string;
        evNet: string;
        evVerdict: string;
    };
}

export const GOLDEN: GoldenScenario[] = [
    {
        name: 'clean',
        stock: 'chromium',
        corners: 'razor_sharp',
        edges: 'clean',
        centering: { frontLR: 50, frontTB: 50, backLR: 50, backTB: 50 },
        flaws: [],
        ev: { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 },
        expect: {
            overallCeiling: 10,
            mostLikely: 10,
            probs: { 5: 0, 6: 0, 7: 0, 8: 2, 9: 13, 10: 85 },
            stackingNote: '',
            hasN1Risk: false,
            weakest: { name: 'Centering', ceiling: 10, score: 10 },
            factors: [
                { name: 'Centering', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Front 50/50, Back 50/50' },
                { name: 'Base Corners', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Razor Sharp (10x clean)' },
                { name: 'Base Edges', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Clean Factory Cut' }
            ],
            evGross: '$145.15',
            evNet: '+$70.15',
            evVerdict: 'Strong Submit'
        }
    },
    {
        name: 'back_hairline',
        stock: 'chromium',
        corners: 'razor_sharp',
        edges: 'clean',
        centering: { frontLR: 50, frontTB: 50, backLR: 50, backTB: 50 },
        flaws: [
            { side: 'back', zone: 'stat_box', type: 'hairline_gloss', visibility: 'indirect', size: 'small', telegraphs: false, edgeSplit: false }
        ],
        ev: { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 },
        expect: {
            overallCeiling: 10,
            mostLikely: 9,
            probs: { 5: 0, 6: 0, 7: 0, 8: 8, 9: 57, 10: 35 },
            stackingNote: '',
            hasN1Risk: false,
            weakest: { name: 'Pin #1 (BACK — Hairline Gloss Scratch / Factory Line)', ceiling: 10, score: 9.35 },
            factors: [
                { name: 'Centering', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Front 50/50, Back 50/50' },
                { name: 'Base Corners', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Razor Sharp (10x clean)' },
                { name: 'Base Edges', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Clean Factory Cut' },
                {
                    name: 'Pin #1 (BACK — Hairline Gloss Scratch / Factory Line)',
                    ceiling: 10,
                    score: 9.35,
                    isGrace: true,
                    gemChance: 0.35,
                    detail: 'Main Stat Box / Bio • Minimal back gloss hairline under indirect light (9/10 borderline).'
                }
            ],
            evGross: '$95.85',
            evNet: '+$20.85',
            evVerdict: 'Strong Submit'
        }
    },
    {
        name: 'back_dimple',
        stock: 'chromium',
        corners: 'razor_sharp',
        edges: 'clean',
        centering: { frontLR: 50, frontTB: 50, backLR: 50, backTB: 50 },
        flaws: [
            { side: 'back', zone: 'fine_print', type: 'pinpoint_dimple', visibility: 'indirect', size: 'tiny', telegraphs: false, edgeSplit: false }
        ],
        ev: { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 },
        expect: {
            overallCeiling: 10,
            mostLikely: 9,
            probs: { 5: 0, 6: 0, 7: 0, 8: 10, 9: 75, 10: 15 },
            stackingNote: '',
            hasN1Risk: false,
            weakest: { name: 'Pin #1 (BACK — Pinpoint Factory Dimple (<1mm))', ceiling: 10, score: 9.25 },
            factors: [
                { name: 'Centering', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Front 50/50, Back 50/50' },
                { name: 'Base Corners', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Razor Sharp (10x clean)' },
                { name: 'Base Edges', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Clean Factory Cut' },
                {
                    name: 'Pin #1 (BACK — Pinpoint Factory Dimple (<1mm))',
                    ceiling: 10,
                    score: 9.25,
                    isGrace: true,
                    gemChance: 0.15,
                    detail: 'Fine Print / Logo / Margins • Tiny back chrome factory dimple: PSA 9 most likely, slim ~15% shot at 10.'
                }
            ],
            evGross: '$76.25',
            evNet: '+$1.25',
            evVerdict: 'Coin Flip / Marginal'
        }
    },
    {
        name: 'front_color_loss',
        stock: 'chromium',
        corners: 'razor_sharp',
        edges: 'clean',
        centering: { frontLR: 50, frontTB: 50, backLR: 50, backTB: 50 },
        flaws: [
            { side: 'front', zone: 'solid', type: 'color_loss_dimple', visibility: 'head_on', size: 'tiny', telegraphs: false, edgeSplit: false }
        ],
        ev: { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 },
        expect: {
            overallCeiling: 7,
            mostLikely: 6,
            probs: { 5: 9, 6: 68, 7: 23, 8: 0, 9: 0, 10: 0 },
            stackingNote: '',
            hasN1Risk: false,
            weakest: { name: 'Pin #1 (FRONT — Dimple w/ Color Loss / Chipped Chrome)', ceiling: 7, score: 6.15 },
            factors: [
                { name: 'Centering', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Front 50/50, Back 50/50' },
                { name: 'Base Corners', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Razor Sharp (10x clean)' },
                { name: 'Base Edges', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Clean Factory Cut' },
                {
                    name: 'Pin #1 (FRONT — Dimple w/ Color Loss / Chipped Chrome)',
                    ceiling: 7,
                    score: 6.15,
                    isGrace: false,
                    gemChance: 0,
                    detail: 'Solid Color / Jersey • Front pen-tip dimple with color loss kills eye appeal (PSA 6–7 chrome, 5–6 paper).'
                }
            ],
            evGross: '$19.27',
            evNet: '-$55.73',
            evVerdict: 'Sell Raw'
        }
    },
    {
        name: 'two_grace_stack',
        stock: 'chromium',
        corners: 'razor_sharp',
        edges: 'clean',
        centering: { frontLR: 50, frontTB: 50, backLR: 50, backTB: 50 },
        flaws: [
            { side: 'back', zone: 'stat_box', type: 'hairline_gloss', visibility: 'indirect', size: 'small', telegraphs: false, edgeSplit: false },
            { side: 'back', zone: 'fine_print', type: 'pinpoint_dimple', visibility: 'indirect', size: 'tiny', telegraphs: false, edgeSplit: false }
        ],
        ev: { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 },
        expect: {
            overallCeiling: 9,
            mostLikely: 9,
            probs: { 5: 0, 6: 0, 7: 0, 8: 25, 9: 75, 10: 0 },
            stackingNote: 'Flaw Stacking: 2 borderline grace flaws stack together, eliminating Gem Mint 10 upside and locking the ceiling at PSA 9.',
            hasN1Risk: false,
            weakest: { name: 'Pin #2 (BACK — Pinpoint Factory Dimple (<1mm))', ceiling: 10, score: 9.25 },
            factors: [
                { name: 'Centering', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Front 50/50, Back 50/50' },
                { name: 'Base Corners', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Razor Sharp (10x clean)' },
                { name: 'Base Edges', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Clean Factory Cut' },
                {
                    name: 'Pin #1 (BACK — Hairline Gloss Scratch / Factory Line)',
                    ceiling: 10,
                    score: 9.35,
                    isGrace: true,
                    gemChance: 0.35,
                    detail: 'Main Stat Box / Bio • Minimal back gloss hairline under indirect light (9/10 borderline).'
                },
                {
                    name: 'Pin #2 (BACK — Pinpoint Factory Dimple (<1mm))',
                    ceiling: 10,
                    score: 9.25,
                    isGrace: true,
                    gemChance: 0.15,
                    detail: 'Fine Print / Logo / Margins • Tiny back chrome factory dimple: PSA 9 most likely, slim ~15% shot at 10.'
                }
            ],
            evGross: '$57.50',
            evNet: '-$17.50',
            evVerdict: 'Sell Raw'
        }
    },
    {
        name: 'true_cut_edge_split',
        stock: 'chromium',
        corners: 'razor_sharp',
        edges: 'clean',
        centering: { frontLR: 50, frontTB: 50, backLR: 50, backTB: 50 },
        flaws: [
            { side: 'front', zone: 'border', type: 'true_cut', visibility: 'head_on', size: 'small', telegraphs: false, edgeSplit: true }
        ],
        ev: { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 },
        expect: {
            overallCeiling: 5,
            mostLikely: 5,
            probs: { 5: 100, 6: 0, 7: 0, 8: 0, 9: 0, 10: 0 },
            stackingNote: '',
            hasN1Risk: true,
            weakest: { name: 'Pin #1 (FRONT — True Cut / Razor Nick (Fiber Break))', ceiling: 5, score: 4.45 },
            factors: [
                { name: 'Centering', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Front 50/50, Back 50/50' },
                { name: 'Base Corners', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Razor Sharp (10x clean)' },
                { name: 'Base Edges', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Clean Factory Cut' },
                {
                    name: 'Pin #1 (FRONT — True Cut / Razor Nick (Fiber Break))',
                    ceiling: 5,
                    score: 4.45,
                    isGrace: false,
                    gemChance: 0,
                    detail: 'Border / Edge • Cut reaching edge grades as minor tear (PSA 4–5) with N1 trimming risk.'
                }
            ],
            evGross: '$12.25',
            evNet: '-$62.75',
            evVerdict: 'Sell Raw'
        }
    },
    {
        name: 'telegraph_dimple',
        stock: 'chromium',
        corners: 'razor_sharp',
        edges: 'clean',
        centering: { frontLR: 50, frontTB: 50, backLR: 50, backTB: 50 },
        flaws: [
            { side: 'back', zone: 'stat_box', type: 'shallow_indent', visibility: 'head_on', size: 'medium', telegraphs: true, edgeSplit: false }
        ],
        ev: { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 },
        expect: {
            overallCeiling: 6,
            mostLikely: 6,
            probs: { 5: 50, 6: 50, 7: 0, 8: 0, 9: 0, 10: 0 },
            stackingNote: '',
            hasN1Risk: false,
            weakest: { name: 'Pin #1 (BACK — Shallow Handling Indent / Dimple)', ceiling: 6, score: 5.5 },
            factors: [
                { name: 'Centering', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Front 50/50, Back 50/50' },
                { name: 'Base Corners', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Razor Sharp (10x clean)' },
                { name: 'Base Edges', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Clean Factory Cut' },
                {
                    name: 'Pin #1 (BACK — Shallow Handling Indent / Dimple)',
                    ceiling: 6,
                    score: 5.5,
                    isGrace: false,
                    gemChance: 0,
                    detail: 'Main Stat Box / Bio • Telegraphing bump on opposite side grades as structural deformation (PSA 5–6 cap).'
                }
            ],
            evGross: '$15.22',
            evNet: '-$59.77',
            evVerdict: 'Sell Raw'
        }
    },
    {
        name: 'matte_scratch',
        stock: 'matte',
        corners: 'razor_sharp',
        edges: 'clean',
        centering: { frontLR: 50, frontTB: 50, backLR: 50, backTB: 50 },
        flaws: [
            { side: 'front', zone: 'focal', type: 'visible_scratch', visibility: 'head_on', size: 'small', telegraphs: false, edgeSplit: false }
        ],
        ev: { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 },
        expect: {
            overallCeiling: 7,
            mostLikely: 6,
            probs: { 5: 3, 6: 56, 7: 41, 8: 0, 9: 0, 10: 0 },
            stackingNote: '',
            hasN1Risk: false,
            weakest: { name: 'Pin #1 (FRONT — Visible Surface Scratch)', ceiling: 7, score: 6.4 },
            factors: [
                { name: 'Centering', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Front 50/50, Back 50/50' },
                { name: 'Base Corners', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Razor Sharp (10x clean)' },
                { name: 'Base Edges', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Clean Factory Cut' },
                {
                    name: 'Pin #1 (FRONT — Visible Surface Scratch)',
                    ceiling: 7,
                    score: 6.4,
                    isGrace: false,
                    gemChance: 0,
                    detail: 'Focal Area (Face / Main Subject) • Head-on surface scratch in top ink/coating.'
                }
            ],
            evGross: '$20.89',
            evNet: '-$54.11',
            evVerdict: 'Sell Raw'
        }
    },
    {
        name: 'thick_corner_micro',
        stock: 'thick',
        corners: 'razor_sharp',
        edges: 'clean',
        centering: { frontLR: 50, frontTB: 50, backLR: 50, backTB: 50 },
        flaws: [
            { side: 'front', zone: 'corner_tl', type: 'corner_micro', visibility: 'head_on', size: 'tiny', telegraphs: false, edgeSplit: false }
        ],
        ev: { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 },
        expect: {
            overallCeiling: 9,
            mostLikely: 8,
            probs: { 5: 0, 6: 0, 7: 6, 8: 64, 9: 30, 10: 0 },
            stackingNote: '',
            hasN1Risk: false,
            weakest: { name: 'Pin #1 (FRONT — Corner Micro-Softness / White Tick)', ceiling: 9, score: 8.25 },
            factors: [
                { name: 'Centering', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Front 50/50, Back 50/50' },
                { name: 'Base Corners', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Razor Sharp (10x clean)' },
                { name: 'Base Edges', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Clean Factory Cut' },
                {
                    name: 'Pin #1 (FRONT — Corner Micro-Softness / White Tick)',
                    ceiling: 9,
                    score: 8.25,
                    isGrace: false,
                    gemChance: 0,
                    detail: 'Top-Left Corner • Corner micro-softness/white tick locks out Gem Mint 10.'
                }
            ],
            evGross: '$43.41',
            evNet: '-$31.59',
            evVerdict: 'Sell Raw'
        }
    },
    {
        name: 'paper_back_dimple',
        stock: 'glossy',
        corners: 'razor_sharp',
        edges: 'clean',
        centering: { frontLR: 50, frontTB: 50, backLR: 50, backTB: 50 },
        flaws: [
            { side: 'back', zone: 'stat_box', type: 'pinpoint_dimple', visibility: 'indirect', size: 'small', telegraphs: false, edgeSplit: false }
        ],
        ev: { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 },
        expect: {
            overallCeiling: 9,
            mostLikely: 9,
            probs: { 5: 0, 6: 0, 7: 1, 8: 42, 9: 57, 10: 0 },
            stackingNote: '',
            hasN1Risk: false,
            weakest: { name: 'Pin #1 (BACK — Pinpoint Factory Dimple (<1mm))', ceiling: 9, score: 8.6 },
            factors: [
                { name: 'Centering', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Front 50/50, Back 50/50' },
                { name: 'Base Corners', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Razor Sharp (10x clean)' },
                { name: 'Base Edges', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Clean Factory Cut' },
                {
                    name: 'Pin #1 (BACK — Pinpoint Factory Dimple (<1mm))',
                    ceiling: 9,
                    score: 8.6,
                    isGrace: false,
                    gemChance: 0,
                    detail: 'Main Stat Box / Bio • Subtle back dimple on paper stock typically lands PSA 8–9.'
                }
            ],
            evGross: '$52.00',
            evNet: '-$23.00',
            evVerdict: 'Sell Raw'
        }
    },
    {
        name: 'deep_scratch_large',
        stock: 'chromium',
        corners: 'razor_sharp',
        edges: 'clean',
        centering: { frontLR: 50, frontTB: 50, backLR: 50, backTB: 50 },
        flaws: [
            { side: 'front', zone: 'focal', type: 'deep_scratch', visibility: 'deep', size: 'large', telegraphs: false, edgeSplit: false }
        ],
        ev: { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 },
        expect: {
            overallCeiling: 5,
            mostLikely: 5,
            probs: { 5: 100, 6: 0, 7: 0, 8: 0, 9: 0, 10: 0 },
            stackingNote: '',
            hasN1Risk: false,
            weakest: { name: 'Pin #1 (FRONT — Deep Scratch / Sharp Groove)', ceiling: 5, score: 4 },
            factors: [
                { name: 'Centering', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Front 50/50, Back 50/50' },
                { name: 'Base Corners', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Razor Sharp (10x clean)' },
                { name: 'Base Edges', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Clean Factory Cut' },
                {
                    name: 'Pin #1 (FRONT — Deep Scratch / Sharp Groove)',
                    ceiling: 5,
                    score: 4,
                    isGrace: false,
                    gemChance: 0,
                    detail: 'Focal Area (Face / Main Subject) • Deep groove catching light acts as a structural surface flaw.'
                }
            ],
            evGross: '$12.25',
            evNet: '-$62.75',
            evVerdict: 'Sell Raw'
        }
    },
    {
        name: 'print_line_back_chrome',
        stock: 'chromium',
        corners: 'razor_sharp',
        edges: 'clean',
        centering: { frontLR: 50, frontTB: 50, backLR: 50, backTB: 50 },
        flaws: [
            { side: 'back', zone: 'solid_back', type: 'print_line', visibility: 'indirect', size: 'tiny', telegraphs: false, edgeSplit: false }
        ],
        ev: { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 },
        expect: {
            overallCeiling: 10,
            mostLikely: 9,
            probs: { 5: 0, 6: 0, 7: 0, 8: 20, 9: 50, 10: 30 },
            stackingNote: '',
            hasN1Risk: false,
            weakest: { name: 'Pin #1 (BACK — Print Line / Roller Mark)', ceiling: 10, score: 8.95 },
            factors: [
                { name: 'Centering', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Front 50/50, Back 50/50' },
                { name: 'Base Corners', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Razor Sharp (10x clean)' },
                { name: 'Base Edges', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Clean Factory Cut' },
                {
                    name: 'Pin #1 (BACK — Print Line / Roller Mark)',
                    ceiling: 10,
                    score: 8.95,
                    isGrace: true,
                    gemChance: 0.3,
                    detail: 'Solid Color Block • Faint back factory print line can survive review on clean chrome.'
                }
            ],
            evGross: '$87.50',
            evNet: '+$12.50',
            evVerdict: 'Coin Flip / Marginal'
        }
    },
    {
        name: 'medium_hairline_grace_decay',
        stock: 'chromium',
        corners: 'razor_sharp',
        edges: 'clean',
        centering: { frontLR: 50, frontTB: 50, backLR: 50, backTB: 50 },
        flaws: [
            { side: 'back', zone: 'stat_box', type: 'hairline_gloss', visibility: 'indirect', size: 'medium', telegraphs: false, edgeSplit: false }
        ],
        ev: { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 },
        expect: {
            overallCeiling: 9,
            mostLikely: 9,
            probs: { 5: 0, 6: 0, 7: 0, 8: 23, 9: 77, 10: 0 },
            stackingNote: '',
            hasN1Risk: false,
            weakest: { name: 'Pin #1 (BACK — Hairline Gloss Scratch / Factory Line)', ceiling: 9, score: 8.9 },
            factors: [
                { name: 'Centering', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Front 50/50, Back 50/50' },
                { name: 'Base Corners', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Razor Sharp (10x clean)' },
                { name: 'Base Edges', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Clean Factory Cut' },
                {
                    name: 'Pin #1 (BACK — Hairline Gloss Scratch / Factory Line)',
                    ceiling: 9,
                    score: 8.9,
                    isGrace: false,
                    gemChance: 0.06,
                    detail: 'Main Stat Box / Bio • Minimal back gloss hairline under indirect light (9/10 borderline).'
                }
            ],
            evGross: '$58.10',
            evNet: '-$16.90',
            evVerdict: 'Sell Raw'
        }
    },
    {
        name: 'two_moderate_stack',
        stock: 'chromium',
        corners: 'razor_sharp',
        edges: 'clean',
        centering: { frontLR: 50, frontTB: 50, backLR: 50, backTB: 50 },
        flaws: [
            { side: 'front', zone: 'busy', type: 'surface_scuff', visibility: 'head_on', size: 'small', telegraphs: false, edgeSplit: false },
            { side: 'back', zone: 'stat_box', type: 'edge_chip', visibility: 'head_on', size: 'small', telegraphs: false, edgeSplit: false }
        ],
        ev: { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 },
        expect: {
            overallCeiling: 8,
            mostLikely: 8,
            probs: { 5: 0, 6: 1, 7: 31, 8: 68, 9: 0, 10: 0 },
            stackingNote: '',
            hasN1Risk: false,
            weakest: { name: 'Pin #1 (FRONT — Surface Scuff / Dull Gloss Patch)', ceiling: 8, score: 7.75 },
            factors: [
                { name: 'Centering', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Front 50/50, Back 50/50' },
                { name: 'Base Corners', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Razor Sharp (10x clean)' },
                { name: 'Base Edges', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Clean Factory Cut' },
                {
                    name: 'Pin #1 (FRONT — Surface Scuff / Dull Gloss Patch)',
                    ceiling: 8,
                    score: 7.75,
                    isGrace: false,
                    gemChance: 0,
                    detail: 'Busy Background • Cloudy scuff breaks gloss reflection.'
                },
                {
                    name: 'Pin #2 (BACK — Edge Chipping / Silvering / Nick)',
                    ceiling: 9,
                    score: 8.4,
                    isGrace: false,
                    gemChance: 0,
                    detail: 'Main Stat Box / Bio • Edge chipping/silvering stands out on modern borders.'
                }
            ],
            evGross: '$31.79',
            evNet: '-$43.21',
            evVerdict: 'Sell Raw'
        }
    },
    {
        name: 'borderline_centering',
        stock: 'chromium',
        corners: 'razor_sharp',
        edges: 'clean',
        centering: { frontLR: 55, frontTB: 52, backLR: 50, backTB: 50 },
        flaws: [],
        ev: { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 },
        expect: {
            overallCeiling: 10,
            mostLikely: 10,
            probs: { 5: 0, 6: 0, 7: 0, 8: 5, 9: 40, 10: 55 },
            stackingNote: '',
            hasN1Risk: false,
            weakest: { name: 'Centering', ceiling: 10, score: 9.35 },
            factors: [
                { name: 'Centering', ceiling: 10, score: 9.35, isGrace: true, gemChance: 0.55, detail: 'Front 55/45, Back 50/50' },
                { name: 'Base Corners', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Razor Sharp (10x clean)' },
                { name: 'Base Edges', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Clean Factory Cut' }
            ],
            evGross: '$115.75',
            evNet: '+$40.75',
            evVerdict: 'Strong Submit'
        }
    },
    {
        name: 'borderline_back_centering',
        stock: 'chromium',
        corners: 'razor_sharp',
        edges: 'clean',
        centering: { frontLR: 50, frontTB: 50, backLR: 73, backTB: 50 },
        flaws: [],
        ev: { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 },
        expect: {
            overallCeiling: 10,
            mostLikely: 10,
            probs: { 5: 0, 6: 0, 7: 0, 8: 5, 9: 40, 10: 55 },
            stackingNote: '',
            hasN1Risk: false,
            weakest: { name: 'Centering', ceiling: 10, score: 9.35 },
            factors: [
                { name: 'Centering', ceiling: 10, score: 9.35, isGrace: true, gemChance: 0.55, detail: 'Front 50/50, Back 73/27' },
                { name: 'Base Corners', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Razor Sharp (10x clean)' },
                { name: 'Base Edges', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Clean Factory Cut' }
            ],
            evGross: '$115.75',
            evNet: '+$40.75',
            evVerdict: 'Strong Submit'
        }
    },
    {
        name: 'centering_60',
        stock: 'chromium',
        corners: 'razor_sharp',
        edges: 'clean',
        centering: { frontLR: 62, frontTB: 50, backLR: 50, backTB: 50 },
        flaws: [],
        ev: { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 },
        expect: {
            overallCeiling: 8,
            mostLikely: 8,
            probs: { 5: 0, 6: 0, 7: 23, 8: 77, 9: 0, 10: 0 },
            stackingNote: '',
            hasN1Risk: false,
            weakest: { name: 'Centering', ceiling: 8, score: 7.9 },
            factors: [
                { name: 'Centering', ceiling: 8, score: 7.9, isGrace: false, gemChance: 1, detail: 'Front 62/38, Back 50/50' },
                { name: 'Base Corners', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Razor Sharp (10x clean)' },
                { name: 'Base Edges', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Clean Factory Cut' }
            ],
            evGross: '$32.75',
            evNet: '-$42.25',
            evVerdict: 'Sell Raw'
        }
    },
    {
        name: 'corners_whisper_edges_rough',
        stock: 'chromium',
        corners: 'whisper_soft',
        edges: 'minor_rough',
        centering: { frontLR: 50, frontTB: 50, backLR: 50, backTB: 50 },
        flaws: [],
        ev: { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 },
        expect: {
            overallCeiling: 9,
            mostLikely: 9,
            probs: { 5: 0, 6: 0, 7: 0, 8: 23, 9: 77, 10: 0 },
            stackingNote: '',
            hasN1Risk: false,
            weakest: { name: 'Base Corners', ceiling: 9, score: 8.9 },
            factors: [
                { name: 'Centering', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Front 50/50, Back 50/50' },
                { name: 'Base Corners', ceiling: 9, score: 8.9, isGrace: false, gemChance: 0, detail: '1 Whisper-Soft Corner' },
                { name: 'Base Edges', ceiling: 10, score: 9.3, isGrace: true, gemChance: 0.45, detail: 'Minor Rough Paper Cut' }
            ],
            evGross: '$58.10',
            evNet: '-$16.90',
            evVerdict: 'Sell Raw'
        }
    },
    {
        name: 'corners_two_soft_matte',
        stock: 'matte',
        corners: 'two_soft',
        edges: 'clean',
        centering: { frontLR: 50, frontTB: 50, backLR: 50, backTB: 50 },
        flaws: [],
        ev: { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 },
        expect: {
            overallCeiling: 8,
            mostLikely: 7,
            probs: { 5: 0, 6: 6, 7: 64, 8: 30, 9: 0, 10: 0 },
            stackingNote: '',
            hasN1Risk: false,
            weakest: { name: 'Base Corners', ceiling: 8, score: 7.25 },
            factors: [
                { name: 'Centering', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Front 50/50, Back 50/50' },
                { name: 'Base Corners', ceiling: 8, score: 7.25, isGrace: false, gemChance: 0, detail: '2+ Soft / Frayed Corners' },
                { name: 'Base Edges', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Clean Factory Cut' }
            ],
            evGross: '$27.72',
            evNet: '-$47.28',
            evVerdict: 'Sell Raw'
        }
    },
    {
        name: 'corners_dinged',
        stock: 'chromium',
        corners: 'dinged',
        edges: 'clean',
        centering: { frontLR: 50, frontTB: 50, backLR: 50, backTB: 50 },
        flaws: [],
        ev: { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 },
        expect: {
            overallCeiling: 6,
            mostLikely: 6,
            probs: { 5: 42, 6: 58, 7: 0, 8: 0, 9: 0, 10: 0 },
            stackingNote: '',
            hasN1Risk: false,
            weakest: { name: 'Base Corners', ceiling: 6, score: 5.6 },
            factors: [
                { name: 'Centering', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Front 50/50, Back 50/50' },
                { name: 'Base Corners', ceiling: 6, score: 5.6, isGrace: false, gemChance: 0, detail: 'Dinged / Bent Corner' },
                { name: 'Base Edges', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Clean Factory Cut' }
            ],
            evGross: '$15.70',
            evNet: '-$59.30',
            evVerdict: 'Sell Raw'
        }
    },
    {
        name: 'edges_heavy_thick',
        stock: 'thick',
        corners: 'razor_sharp',
        edges: 'heavy_chipping',
        centering: { frontLR: 50, frontTB: 50, backLR: 50, backTB: 50 },
        flaws: [],
        ev: { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 },
        expect: {
            overallCeiling: 7,
            mostLikely: 6,
            probs: { 5: 6, 6: 64, 7: 30, 8: 0, 9: 0, 10: 0 },
            stackingNote: '',
            hasN1Risk: false,
            weakest: { name: 'Base Edges', ceiling: 7, score: 6.25 },
            factors: [
                { name: 'Centering', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Front 50/50, Back 50/50' },
                { name: 'Base Corners', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Razor Sharp (10x clean)' },
                { name: 'Base Edges', ceiling: 7, score: 6.25, isGrace: false, gemChance: 0, detail: 'Heavy Chipping / Edge Nick' }
            ],
            evGross: '$19.94',
            evNet: '-$55.06',
            evVerdict: 'Sell Raw'
        }
    },
    {
        name: 'edges_light',
        stock: 'chromium',
        corners: 'razor_sharp',
        edges: 'light_chipping',
        centering: { frontLR: 50, frontTB: 50, backLR: 50, backTB: 50 },
        flaws: [],
        ev: { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 },
        expect: {
            overallCeiling: 8,
            mostLikely: 8,
            probs: { 5: 0, 6: 0, 7: 18, 8: 82, 9: 0, 10: 0 },
            stackingNote: '',
            hasN1Risk: false,
            weakest: { name: 'Base Edges', ceiling: 8, score: 8 },
            factors: [
                { name: 'Centering', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Front 50/50, Back 50/50' },
                { name: 'Base Corners', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Razor Sharp (10x clean)' },
                { name: 'Base Edges', ceiling: 8, score: 8, isGrace: false, gemChance: 0, detail: 'Light Edge Chipping / Silvering' }
            ],
            evGross: '$33.24',
            evNet: '-$41.76',
            evVerdict: 'Sell Raw'
        }
    },
    {
        name: 'rough_edge_plus_hairline',
        stock: 'chromium',
        corners: 'razor_sharp',
        edges: 'minor_rough',
        centering: { frontLR: 50, frontTB: 50, backLR: 50, backTB: 50 },
        flaws: [
            { side: 'back', zone: 'stat_box', type: 'hairline_gloss', visibility: 'indirect', size: 'tiny', telegraphs: false, edgeSplit: false }
        ],
        ev: { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 },
        expect: {
            overallCeiling: 9,
            mostLikely: 9,
            probs: { 5: 0, 6: 0, 7: 0, 8: 25, 9: 75, 10: 0 },
            stackingNote: 'Flaw Stacking: 2 borderline grace flaws stack together, eliminating Gem Mint 10 upside and locking the ceiling at PSA 9.',
            hasN1Risk: false,
            weakest: { name: 'Base Edges', ceiling: 10, score: 9.3 },
            factors: [
                { name: 'Centering', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Front 50/50, Back 50/50' },
                { name: 'Base Corners', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Razor Sharp (10x clean)' },
                { name: 'Base Edges', ceiling: 10, score: 9.3, isGrace: true, gemChance: 0.45, detail: 'Minor Rough Paper Cut' },
                {
                    name: 'Pin #1 (BACK — Hairline Gloss Scratch / Factory Line)',
                    ceiling: 10,
                    score: 9.35,
                    isGrace: true,
                    gemChance: 0.35,
                    detail: 'Main Stat Box / Bio • Minimal back gloss hairline under indirect light (9/10 borderline).'
                }
            ],
            evGross: '$57.50',
            evNet: '-$17.50',
            evVerdict: 'Sell Raw'
        }
    },
    {
        name: 'ev_negative',
        stock: 'chromium',
        corners: 'razor_sharp',
        edges: 'clean',
        centering: { frontLR: 50, frontTB: 50, backLR: 50, backTB: 50 },
        flaws: [
            { side: 'front', zone: 'focal', type: 'crease', visibility: 'head_on', size: 'small', telegraphs: false, edgeSplit: false }
        ],
        ev: { raw: 80, fee: 30, v10: 200, v9: 90, v8: 50 },
        expect: {
            overallCeiling: 6,
            mostLikely: 5,
            probs: { 5: 91, 6: 9, 7: 0, 8: 0, 9: 0, 10: 0 },
            stackingNote: '',
            hasN1Risk: false,
            weakest: { name: 'Pin #1 (FRONT — Crease / Surface Wrinkle)', ceiling: 6, score: 4.75 },
            factors: [
                { name: 'Centering', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Front 50/50, Back 50/50' },
                { name: 'Base Corners', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Razor Sharp (10x clean)' },
                { name: 'Base Edges', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Clean Factory Cut' },
                {
                    name: 'Pin #1 (FRONT — Crease / Surface Wrinkle)',
                    ceiling: 6,
                    score: 4.75,
                    isGrace: false,
                    gemChance: 0,
                    detail: 'Focal Area (Face / Main Subject) • Any crease or surface wrinkle enforces an automatic PSA 5–6 ceiling.'
                }
            ],
            evGross: '$18.27',
            evNet: '-$91.73',
            evVerdict: 'Sell Raw'
        }
    },
    {
        name: 'ev_zero_values',
        stock: 'chromium',
        corners: 'razor_sharp',
        edges: 'clean',
        centering: { frontLR: 50, frontTB: 50, backLR: 50, backTB: 50 },
        flaws: [],
        ev: { raw: 0, fee: 0, v10: 0, v9: 0, v8: 0 },
        expect: {
            overallCeiling: 10,
            mostLikely: 10,
            probs: { 5: 0, 6: 0, 7: 0, 8: 2, 9: 13, 10: 85 },
            stackingNote: '',
            hasN1Risk: false,
            weakest: { name: 'Centering', ceiling: 10, score: 10 },
            factors: [
                { name: 'Centering', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Front 50/50, Back 50/50' },
                { name: 'Base Corners', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Razor Sharp (10x clean)' },
                { name: 'Base Edges', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Clean Factory Cut' }
            ],
            evGross: '$0.00',
            evNet: '+$0.00',
            evVerdict: 'Coin Flip / Marginal'
        }
    },
    {
        name: 'impact_gouge_front',
        stock: 'chromium',
        corners: 'razor_sharp',
        edges: 'clean',
        centering: { frontLR: 50, frontTB: 50, backLR: 50, backTB: 50 },
        flaws: [
            { side: 'front', zone: 'focal', type: 'impact_gouge', visibility: 'head_on', size: 'medium', telegraphs: false, edgeSplit: false }
        ],
        ev: { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 },
        expect: {
            overallCeiling: 5,
            mostLikely: 5,
            probs: { 5: 100, 6: 0, 7: 0, 8: 0, 9: 0, 10: 0 },
            stackingNote: '',
            hasN1Risk: false,
            weakest: { name: 'Pin #1 (FRONT — Impact Gouge / Paper Loss)', ceiling: 5, score: 4.3 },
            factors: [
                { name: 'Centering', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Front 50/50, Back 50/50' },
                { name: 'Base Corners', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Razor Sharp (10x clean)' },
                { name: 'Base Edges', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Clean Factory Cut' },
                {
                    name: 'Pin #1 (FRONT — Impact Gouge / Paper Loss)',
                    ceiling: 5,
                    score: 4.3,
                    isGrace: false,
                    gemChance: 0,
                    detail: 'Focal Area (Face / Main Subject) • Exposed paper fibers / gouge treated as minor paper loss (PSA 5–6).'
                }
            ],
            evGross: '$12.25',
            evNet: '-$62.75',
            evVerdict: 'Sell Raw'
        }
    },
    {
        name: 'ink_void_back',
        stock: 'chromium',
        corners: 'razor_sharp',
        edges: 'clean',
        centering: { frontLR: 50, frontTB: 50, backLR: 50, backTB: 50 },
        flaws: [
            { side: 'back', zone: 'fine_print', type: 'ink_void', visibility: 'head_on', size: 'small', telegraphs: false, edgeSplit: false }
        ],
        ev: { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 },
        expect: {
            overallCeiling: 9,
            mostLikely: 9,
            probs: { 5: 0, 6: 0, 7: 1, 8: 42, 9: 57, 10: 0 },
            stackingNote: '',
            hasN1Risk: false,
            weakest: { name: 'Pin #1 (BACK — Factory Ink Void ("Fish-Eye"))', ceiling: 9, score: 8.6 },
            factors: [
                { name: 'Centering', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Front 50/50, Back 50/50' },
                { name: 'Base Corners', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Razor Sharp (10x clean)' },
                { name: 'Base Edges', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Clean Factory Cut' },
                {
                    name: 'Pin #1 (BACK — Factory Ink Void ("Fish-Eye"))',
                    ceiling: 9,
                    score: 8.6,
                    isGrace: false,
                    gemChance: 0,
                    detail: 'Fine Print / Logo / Margins • Factory ink void ("fish-eye") is penalized less than physical gouging.'
                }
            ],
            evGross: '$52.00',
            evNet: '-$23.00',
            evVerdict: 'Sell Raw'
        }
    },
    {
        name: 'corner_ding_flaw',
        stock: 'chromium',
        corners: 'razor_sharp',
        edges: 'clean',
        centering: { frontLR: 50, frontTB: 50, backLR: 50, backTB: 50 },
        flaws: [
            { side: 'front', zone: 'corner_tr', type: 'corner_ding', visibility: 'head_on', size: 'small', telegraphs: false, edgeSplit: false }
        ],
        ev: { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 },
        expect: {
            overallCeiling: 7,
            mostLikely: 6,
            probs: { 5: 15, 6: 70, 7: 15, 8: 0, 9: 0, 10: 0 },
            stackingNote: '',
            hasN1Risk: false,
            weakest: { name: 'Pin #1 (FRONT — Corner Ding / Blunting / Peel)', ceiling: 7, score: 6 },
            factors: [
                { name: 'Centering', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Front 50/50, Back 50/50' },
                { name: 'Base Corners', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Razor Sharp (10x clean)' },
                { name: 'Base Edges', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Clean Factory Cut' },
                {
                    name: 'Pin #1 (FRONT — Corner Ding / Blunting / Peel)',
                    ceiling: 7,
                    score: 6,
                    isGrace: false,
                    gemChance: 0,
                    detail: 'Top-Right Corner • Blunted or dinged corner drops card into EX-MT / NM territory.'
                }
            ],
            evGross: '$18.36',
            evNet: '-$56.64',
            evVerdict: 'Sell Raw'
        }
    },
    {
        name: 'sharp_dent_back',
        stock: 'chromium',
        corners: 'razor_sharp',
        edges: 'clean',
        centering: { frontLR: 50, frontTB: 50, backLR: 50, backTB: 50 },
        flaws: [
            { side: 'back', zone: 'stat_box', type: 'sharp_dent', visibility: 'head_on', size: 'large', telegraphs: false, edgeSplit: false }
        ],
        ev: { raw: 50, fee: 25, v10: 160, v9: 65, v8: 35 },
        expect: {
            overallCeiling: 6,
            mostLikely: 5,
            probs: { 5: 80, 6: 20, 7: 0, 8: 0, 9: 0, 10: 0 },
            stackingNote: '',
            hasN1Risk: false,
            weakest: { name: 'Pin #1 (BACK — Sharp Dent / Crater)', ceiling: 6, score: 5.05 },
            factors: [
                { name: 'Centering', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Front 50/50, Back 50/50' },
                { name: 'Base Corners', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Razor Sharp (10x clean)' },
                { name: 'Base Edges', ceiling: 10, score: 10, isGrace: false, gemChance: 1, detail: 'Clean Factory Cut' },
                {
                    name: 'Pin #1 (BACK — Sharp Dent / Crater)',
                    ceiling: 6,
                    score: 5.05,
                    isGrace: false,
                    gemChance: 0,
                    detail: 'Main Stat Box / Bio • Sharp crater/dent with rim shadow enforces a PSA 5–6 ceiling.'
                }
            ],
            evGross: '$13.44',
            evNet: '-$61.56',
            evVerdict: 'Sell Raw'
        }
    }
];
