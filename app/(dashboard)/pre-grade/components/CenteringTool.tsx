'use client';

import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import {
    GUIDE_KEYS,
    SIDES,
    borderWidths,
    centeringRatios,
    clampGuide,
    detectGuides,
    getGuide,
    guideSide,
    nudgeGuide,
    scaleGuides,
    snapToCandidate,
    toFormCentering,
    toGray,
    type CardFace,
    type Candidate,
    type Detection,
    type GuideKey,
    type Guides,
    type Side,
} from '@/app/lib/centering-detect';
import {
    fitView,
    guideToScreen,
    hitGuide,
    panBy,
    pinchView,
    screenToGuide,
    screenToImage,
    viewLimits,
    zoomAt,
    type View,
} from '@/app/lib/centering-view';
import { AI_FLAW_LABELS, boxToScreen, cropScaleRect, type AiFlaw } from '@/app/lib/pre-grade-ai';
import { Chip } from './shared';
import {
    borderFill,
    fillCss,
    formatAngle,
    guidesFromBase,
    makeXform,
    normalizeAngle,
    rotatedGray,
    sameGuides,
    type Fill,
    type GrayBuf,
    type GuideBase,
    type RotateAction,
    type RotationEvent,
} from '@/app/lib/photo-rotate';

/**
 * Front/back centering measurement from photos. Photos are read with an object URL and a canvas in
 * this tab; they are never saved anywhere and the URL is revoked on replace/unmount. The only time a
 * photo leaves the tab is when the user presses Process: getProcessImages() hands the page a resized
 * JPEG copy (cropped to the card) for that one AI request.
 * Writing to the form happens only through onApply; the form's own centering fields stay editable.
 */

export type CenteringValues = { frontLR?: number; frontTB?: number; backLR?: number; backTB?: number };

export interface CenteringToolHandle {
    /** Resized JPEG (base64, no data: prefix) of each loaded face, cropped to its outer guides. */
    getProcessImages: () => Promise<Array<{ side: CardFace; data: string }>>;
    /** Current guides per face (null when that face has no photo). */
    getGuides: () => { front: Guides | null; back: Guides | null };
    /** Rotate one face's photo by `step` degrees (clockwise positive), or back to 0°. Resolves with the angle it ends at. */
    rotatePhoto: (face: CardFace, action: RotateAction) => Promise<number>;
    /** Degrees (clockwise positive) currently applied to each face's photo, relative to the upload. */
    getRotations: () => { front: number; back: number };
}

interface CenteringToolProps {
    onApply: (values: CenteringValues) => void;
    /** AI findings to draw on the photos (card-relative boxes). */
    aiFlaws?: AiFlaw[];
    showFlaws?: boolean;
    onDeleteFlaw?: (id: string) => void;
    onPhotosChange?: (loaded: { front: boolean; back: boolean }) => void;
    /** Live photo + guides per face, for the flaw mapper's background (browser-only object URLs). */
    onPhotosUpdate?: (photos: MapperPhotos) => void;
    /**
     * A face's photo was re-rendered at a new angle (the pixels are already rotated and the guides
     * re-mapped). The event carries the old and new transforms and card frames, so the page can move
     * flaw pins, AI boxes and corner grades for that face to the same physical spots.
     */
    onPhotoRotated?: (ev: RotationEvent) => void;
}

/** One uploaded centering photo and its current guides (full-resolution image pixels). */
export interface MapperPhotoSource { url: string; W: number; H: number; guides: Guides; /** Degrees applied to the uploaded photo (clockwise positive). */ angle?: number; originalUrl?: string }
export type MapperPhotos = { front: MapperPhotoSource | null; back: MapperPhotoSource | null };

const PROCESS_STEPS: Array<[number, number]> = [[1600, 0.85], [1600, 0.7], [1200, 0.7]];
const PROCESS_MAX_CHARS = 1_900_000; // keeps two faces under Vercel's 4.5 MB request limit
const SEVERITY_COLOR = { minor: '#facc15', moderate: '#fb923c', major: '#ef4444' } as const;

interface FaceState {
    url: string;
    name: string;
    W: number;
    H: number;
    gray: Float32Array;   // detection-resolution grayscale
    dw: number;
    dh: number;
    detection: Detection;
    candidates: Record<Side, Candidate[]>; // full resolution
    guides: Guides;       // full resolution
    touched: boolean;
    cropped: boolean;
    /** The photo as uploaded (never rotated). Rotations are always rendered from this, so no re-encode loss. */
    originalUrl: string;
    /** Uploaded photo size in pixels (never changes while this photo is loaded). */
    W0: number;
    H0: number;
    /** Degrees applied to the uploaded photo, clockwise positive, in (-180, 180]. */
    angle: number;
    /** Detection grayscale of the UPLOADED photo; every rotated buffer is sampled from this one. */
    grayOrig: GrayBuf;
    /** The photo's border colour: fills the blank corners when the canvas is expanded. */
    fill: Fill;
    /** Guides as last set by detection or by hand, with the angle they were set at. Rotation derives from this. */
    guideBase: GuideBase;
    /** The guides the last rotation produced, to tell whether the user has moved them since. */
    guideOut: Guides;
}

const DETECT_MAX = 1000;          // long side used for edge detection
const SNAP_PX = 7;                // snap distance in screen pixels
const LOUPE_WIDE = 150;           // loupe size in CSS px
const LOUPE_NARROW = 110;         // ...on phones, where it only shows while dragging

const GUIDE_LABEL: Record<GuideKey, string> = {
    outerL: 'Edge L', innerL: 'Print L', innerR: 'Print R', outerR: 'Edge R',
    outerT: 'Edge T', innerT: 'Print T', innerB: 'Print B', outerB: 'Edge B',
};
const isVert = (k: GuideKey) => guideSide(k) === 'l' || guideSide(k) === 'r';
const OUTER_COLOR = '#22d3ee';   // cyan
const INNER_COLOR = '#f472b6';   // pink

function fmt(n: number) {
    return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

function scaleCandidates(c: Record<Side, Candidate[]>, k: number): Record<Side, Candidate[]> {
    const out = {} as Record<Side, Candidate[]>;
    for (const s of SIDES) out[s] = c[s].map(q => ({ pos: q.pos * k, strength: q.strength }));
    return out;
}

function runDetection(gray: Float32Array, dw: number, dh: number, W: number, cropped: boolean) {
    const detection = detectGuides(gray, dw, dh, { cropped });
    const k = W / dw;
    return { detection, guides: scaleGuides(detection.guides, k), candidates: scaleCandidates(detection.candidates, k) };
}

/**
 * Draw the ORIGINAL upload rotated by `xf.angle` onto the expanded canvas, blank corners filled with the
 * photo's border colour. Lossless PNG for exact quarter turns, high-quality JPEG otherwise (a 16 MP
 * PNG takes seconds to encode, too slow for 1° clicks). Always from the original, so nothing compounds.
 */
function renderRotated(img: HTMLImageElement, xf: ReturnType<typeof makeXform>, fill: Fill): Promise<string> {
    return new Promise((resolve, reject) => {
        const canvas = document.createElement('canvas');
        canvas.width = xf.W; canvas.height = xf.H;
        const ctx = canvas.getContext('2d');
        if (!ctx) { reject(new Error('This browser cannot rotate the photo.')); return; }
        ctx.fillStyle = fillCss(fill);
        ctx.fillRect(0, 0, xf.W, xf.H);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.translate(xf.W / 2, xf.H / 2);
        ctx.rotate((xf.angle * Math.PI) / 180);
        ctx.scale(xf.scale, xf.scale);
        ctx.drawImage(img, -xf.W0 / 2, -xf.H0 / 2);
        const lossless = xf.angle % 90 === 0;
        canvas.toBlob(blob => {
            if (!blob) { reject(new Error('Could not rotate the photo.')); return; }
            resolve(URL.createObjectURL(blob));
        }, lossless ? 'image/png' : 'image/jpeg', 0.95);
    });
}

function loadImage(url: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Could not open the rotated photo.'));
        img.src = url;
    });
}

const CenteringTool = forwardRef<CenteringToolHandle, CenteringToolProps>(function CenteringTool({ onApply, aiFlaws = [], showFlaws = true, onDeleteFlaw, onPhotosChange, onPhotosUpdate, onPhotoRotated }, ref) {
    const [face, setFace] = useState<CardFace>('front');
    const [faces, setFaces] = useState<Partial<Record<CardFace, FaceState>>>({});
    const [view, setView] = useState<View>({ s: 1, tx: 0, ty: 0 });
    const [vp, setVp] = useState({ w: 0, h: 0 });
    const [selected, setSelected] = useState<GuideKey>('innerL');
    const [dragging, setDragging] = useState(false);
    const [snapOn, setSnapOn] = useState(true);
    const [autoFill, setAutoFill] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [applied, setApplied] = useState<string | null>(null);

    const viewportRef = useRef<HTMLDivElement | null>(null);
    const loupeRef = useRef<HTMLCanvasElement | null>(null);
    const fileRef = useRef<HTMLInputElement | null>(null);
    const imgs = useRef<Partial<Record<CardFace, HTMLImageElement>>>({});
    const pointers = useRef(new Map<number, [number, number]>());
    const gesture = useRef<
        | { kind: 'guide'; key: GuideKey; moved: boolean }
        | { kind: 'pan'; last: [number, number] }
        | { kind: 'pinch'; v0: View; start: [[number, number], [number, number]] }
        | null
    >(null);

    const cur = faces[face];
    const state = useRef({ faces, face, view, vp, snapOn, autoFill });
    state.current = { faces, face, view, vp, snapOn, autoFill };

    // ---- form write-back ------------------------------------------------------------------

    const apply = useCallback((f: CardFace, fs: FaceState, force = false) => {
        if (!force && !state.current.autoFill) return;
        if (!force && !fs.detection.confident && !fs.touched) return; // never auto-fill an unchecked guess
        const vals = toFormCentering(f, centeringRatios(fs.guides));
        onApply(vals);
        setApplied(`${f === 'front' ? 'Front' : 'Back'} → ${Object.values(vals).map(v => `${v}/${100 - v}`).join(', ')}`);
    }, [onApply]);

    // ---- viewport size ---------------------------------------------------------------------

    useEffect(() => {
        const el = viewportRef.current;
        if (!el) return;
        const ro = new ResizeObserver(() => {
            const r = el.getBoundingClientRect();
            const prev = state.current.vp;
            if (prev.w === r.width && prev.h === r.height) return;
            setVp({ w: r.width, h: r.height });
            const fs = state.current.faces[state.current.face];
            if (fs) setView(fitView(fs.W, fs.H, r.width, r.height));
        });
        ro.observe(el);
        return () => ro.disconnect();
    }, [cur ? 1 : 0]);

    // fit when switching tabs or loading a new photo
    useEffect(() => {
        if (cur && vp.w > 0) setView(fitView(cur.W, cur.H, vp.w, vp.h));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [face, cur?.url, vp.w > 0]);

    // revoke object URLs on unmount
    useEffect(() => () => {
        for (const f of Object.values(state.current.faces)) {
            if (!f) continue;
            URL.revokeObjectURL(f.url);
            if (f.originalUrl !== f.url) URL.revokeObjectURL(f.originalUrl);
        }
    }, []);

    // ---- Process support (page asks for images / guides) ------------------------------------

    useImperativeHandle(ref, () => ({
        async getProcessImages() {
            const out: Array<{ side: CardFace; data: string }> = [];
            for (const f of ['front', 'back'] as const) {
                const fs = state.current.faces[f], img = imgs.current[f];
                if (!fs || !img) continue;
                let data = '';
                for (const [maxLong, quality] of PROCESS_STEPS) {
                    const r = cropScaleRect(fs.guides.outer, fs.W, fs.H, maxLong);
                    const canvas = document.createElement('canvas');
                    canvas.width = r.dw; canvas.height = r.dh;
                    const ctx = canvas.getContext('2d');
                    if (!ctx) throw new Error('This browser cannot prepare the photo.');
                    ctx.imageSmoothingQuality = 'high';
                    ctx.drawImage(img, r.sx, r.sy, r.sw, r.sh, 0, 0, r.dw, r.dh);
                    const url = canvas.toDataURL('image/jpeg', quality);
                    data = url.slice(url.indexOf(',') + 1);
                    if (data.length <= PROCESS_MAX_CHARS) break;
                }
                out.push({ side: f, data });
            }
            return out;
        },
        getGuides() {
            const f = state.current.faces;
            return { front: f.front?.guides ?? null, back: f.back?.guides ?? null };
        },
        rotatePhoto: (f, action) => rotateFace(f, action),
        getRotations() {
            const f = state.current.faces;
            return { front: f.front?.angle ?? 0, back: f.back?.angle ?? 0 };
        },
    }));

    // ---- rotate ------------------------------------------------------------------------------

    const originals = useRef<Partial<Record<CardFace, HTMLImageElement>>>({});
    /** The angle each face is heading to; clicks only move this, one render loop per face catches up. */
    const targetAngle = useRef<Partial<Record<CardFace, number>>>({});
    const loops = useRef<Partial<Record<CardFace, Promise<number>>>>({});
    const [rotating, setRotating] = useState(false);

    /** Render one face from its uploaded original at `target` degrees and re-map everything onto it. */
    async function renderAt(f: CardFace, target: number): Promise<boolean> {
        const fs = state.current.faces[f];
        const original = originals.current[f];
        if (!fs || !original) return false;
        const xf = makeXform(fs.W0, fs.H0, target);
        const url = xf.angle === 0 ? fs.originalUrl : await renderRotated(original, xf, fs.fill);
        const img = xf.angle === 0 ? original : await loadImage(url);
        const latest = state.current.faces[f];
        if (!latest || latest.originalUrl !== fs.originalUrl) {   // the photo was replaced or removed meanwhile
            if (url !== fs.originalUrl) URL.revokeObjectURL(url);
            return false;
        }
        // Guides come from the last hand-set/detected guides at their own angle, so Reset is exact.
        const edited = !sameGuides(latest.guides, latest.guideOut);
        const guideBase: GuideBase = edited ? { angle: latest.angle, guides: latest.guides } : latest.guideBase;
        const guides = guidesFromBase(guideBase, latest.W0, latest.H0, xf.angle);
        // Detection buffer: sampled from the ORIGINAL buffer, flat fill outside it. Fresh snap candidates.
        const gray = rotatedGray(latest.grayOrig, xf, latest.fill.gray);
        const det = runDetection(gray.gray, gray.dw, gray.dh, xf.W, latest.cropped);
        const next: FaceState = {
            ...latest, url, W: xf.W, H: xf.H, gray: gray.gray, dw: gray.dw, dh: gray.dh,
            detection: det.detection, candidates: det.candidates, guides, guideBase, guideOut: guides, angle: xf.angle,
        };
        const ev: RotationEvent = {
            face: f, from: makeXform(latest.W0, latest.H0, latest.angle), to: xf,
            oldOuter: latest.guides.outer, newOuter: guides.outer,
        };
        if (latest.url !== latest.originalUrl) URL.revokeObjectURL(latest.url);
        imgs.current[f] = img;
        state.current.faces = { ...state.current.faces, [f]: next }; // visible to the next loop turn right away
        setFaces(prev => ({ ...prev, [f]: next }));
        setError(null);
        apply(f, next);
        onPhotoRotated?.(ev);
        return true;
    }

    /**
     * Turn one face's photo by `step` degrees (or back to 0°). Rapid clicks add up on a target angle and a
     * single loop renders the latest target, so nothing races and nothing is rotated twice.
     */
    function rotateFace(f: CardFace, action: RotateAction): Promise<number> {
        const fs = state.current.faces[f];
        if (!fs || !originals.current[f]) return Promise.resolve(0);
        const from = targetAngle.current[f] ?? fs.angle;
        targetAngle.current[f] = action === 'reset' ? 0 : normalizeAngle(from + action.step);
        const running = loops.current[f];
        if (running) return running;
        const loop = (async () => {
            setRotating(true);
            try {
                for (;;) {
                    const cur = state.current.faces[f];
                    const want = targetAngle.current[f];
                    if (!cur || want === undefined || normalizeAngle(want) === cur.angle) break;
                    if (!(await renderAt(f, want))) break;
                }
            } catch (err) {
                setError(err instanceof Error ? err.message : 'Could not rotate the photo.');
            } finally {
                delete loops.current[f];
                const now = state.current.faces[f];
                targetAngle.current[f] = now?.angle;
                setRotating(Object.keys(loops.current).length > 0);
            }
            return state.current.faces[f]?.angle ?? 0;
        })();
        loops.current[f] = loop;
        return loop;
    }

    useEffect(() => {
        onPhotosChange?.({ front: !!faces.front, back: !!faces.back });
    }, [faces.front, faces.back, onPhotosChange]);

    useEffect(() => {
        if (!onPhotosUpdate) return;
        const pick = (f: CardFace): MapperPhotoSource | null => {
            const fs = faces[f];
            return fs ? { url: fs.url, W: fs.W, H: fs.H, guides: fs.guides, angle: fs.angle, originalUrl: fs.originalUrl } : null;
        };
        onPhotosUpdate({ front: pick('front'), back: pick('back') });
    }, [faces, onPhotosUpdate]);

    // ---- loading a photo --------------------------------------------------------------------

    const loadFile = useCallback((file: File, f: CardFace) => {
        if (!file.type.startsWith('image/')) { setError('That file is not an image.'); return; }
        setError(null);
        setBusy(true);
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
            const W = img.naturalWidth, H = img.naturalHeight;
            const k = Math.min(1, DETECT_MAX / Math.max(W, H));
            const dw = Math.max(1, Math.round(W * k)), dh = Math.max(1, Math.round(H * k));
            const canvas = document.createElement('canvas');
            canvas.width = dw; canvas.height = dh;
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            if (!ctx) { setBusy(false); setError('This browser cannot read the photo.'); URL.revokeObjectURL(url); return; }
            ctx.drawImage(img, 0, 0, dw, dh);
            const rgba = ctx.getImageData(0, 0, dw, dh).data;
            const gray = toGray(rgba, dw, dh);
            const det = runDetection(gray, dw, dh, W, false);
            const fs: FaceState = {
                url, name: file.name, W, H, gray, dw, dh, ...det, touched: false, cropped: false, originalUrl: url,
                W0: W, H0: H, angle: 0, grayOrig: { gray, dw, dh }, fill: borderFill(rgba, dw, dh),
                guideBase: { angle: 0, guides: det.guides }, guideOut: det.guides,
            };
            targetAngle.current[f] = 0;
            imgs.current[f] = img;
            originals.current[f] = img;
            setFaces(prev => {
                const old = prev[f];
                if (old) {
                    URL.revokeObjectURL(old.url);
                    if (old.originalUrl !== old.url) URL.revokeObjectURL(old.originalUrl);
                }
                return { ...prev, [f]: fs };
            });
            setSelected('innerL');
            setBusy(false);
            apply(f, fs);
        };
        img.onerror = () => { setBusy(false); setError('Could not open that image.'); URL.revokeObjectURL(url); };
        img.src = url;
    }, [apply]);

    const removePhoto = () => {
        if (!cur) return;
        URL.revokeObjectURL(cur.url);
        if (cur.originalUrl !== cur.url) URL.revokeObjectURL(cur.originalUrl);
        delete imgs.current[face];
        delete originals.current[face];
        setFaces(prev => { const n = { ...prev }; delete n[face]; return n; });
    };

    const updateFace = (f: CardFace, fn: (fs: FaceState) => FaceState, write: boolean) => {
        const fs = state.current.faces[f];
        if (!fs) return;
        const next = fn(fs);
        setFaces(prev => ({ ...prev, [f]: next }));
        if (write) apply(f, next);
    };

    const redetect = (cropped: boolean) => {
        updateFace(face, fs => ({ ...fs, ...runDetection(fs.gray, fs.dw, fs.dh, fs.W, cropped), cropped, touched: false }), true);
    };

    // ---- pointer gestures ---------------------------------------------------------------------

    const localPt = (e: { clientX: number; clientY: number }): [number, number] => {
        const r = viewportRef.current!.getBoundingClientRect();
        return [e.clientX - r.left, e.clientY - r.top];
    };

    const moveGuide = (key: GuideKey, screenCoord: number, snap: boolean, commit: boolean) => {
        const { face: f, view: v } = state.current;
        updateFace(f, fs => {
            let p = screenToGuide(key, screenCoord, v);
            if (snap) p = snapToCandidate(p, fs.candidates[guideSide(key)], SNAP_PX / v.s).pos;
            return { ...fs, guides: clampGuide(fs.guides, key, p, fs.W, fs.H), touched: true };
        }, commit);
    };

    const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
        if (!cur) return;
        viewportRef.current?.focus({ preventScroll: true });
        e.currentTarget.setPointerCapture(e.pointerId);
        const pt = localPt(e);
        pointers.current.set(e.pointerId, pt);
        if (pointers.current.size === 2) {
            const [a, b] = Array.from(pointers.current.values());
            gesture.current = { kind: 'pinch', v0: view, start: [a, b] };
            setDragging(false);
            return;
        }
        const hit = hitGuide(pt[0], pt[1], cur.guides, view, e.pointerType === 'touch' ? 22 : 10);
        if (hit) {
            setSelected(hit);
            setDragging(true);
            gesture.current = { kind: 'guide', key: hit, moved: false };
        } else {
            gesture.current = { kind: 'pan', last: pt };
        }
    };

    const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
        if (!pointers.current.has(e.pointerId)) return;
        const pt = localPt(e);
        pointers.current.set(e.pointerId, pt);
        const g = gesture.current, fs = state.current.faces[state.current.face];
        if (!g || !fs) return;
        const { vp: size } = state.current;
        if (g.kind === 'pinch' && pointers.current.size >= 2) {
            const [a, b] = Array.from(pointers.current.values());
            setView(pinchView(g.v0, g.start, [a, b], viewLimits(fs.W, fs.H, size.w, size.h), fs.W, fs.H, size.w, size.h));
        } else if (g.kind === 'pan') {
            const dx = pt[0] - g.last[0], dy = pt[1] - g.last[1];
            g.last = pt;
            setView(v => panBy(v, dx, dy, fs.W, fs.H, size.w, size.h));
        } else if (g.kind === 'guide') {
            g.moved = true;
            moveGuide(g.key, isVert(g.key) ? pt[0] : pt[1], state.current.snapOn && !e.altKey, false);
        }
    };

    const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
        pointers.current.delete(e.pointerId);
        const g = gesture.current;
        if (g?.kind === 'guide' && g.moved) {
            const f = state.current.face, fs = state.current.faces[f];
            if (fs) apply(f, fs);
        }
        if (pointers.current.size === 0) { gesture.current = null; setDragging(false); }
        else if (g?.kind === 'pinch') {
            const [last] = Array.from(pointers.current.values());
            gesture.current = { kind: 'pan', last };
        }
    };

    // wheel zoom needs a non-passive listener to stop the page scrolling
    useEffect(() => {
        const el = viewportRef.current;
        if (!el) return;
        const onWheel = (e: WheelEvent) => {
            const { faces: fsAll, face: f, vp: size } = state.current;
            const fs = fsAll[f];
            if (!fs) return;
            e.preventDefault();
            const r = el.getBoundingClientRect();
            const factor = Math.exp(-e.deltaY * 0.0015);
            setView(v => zoomAt(v, v.s * factor, e.clientX - r.left, e.clientY - r.top, viewLimits(fs.W, fs.H, size.w, size.h), fs.W, fs.H, size.w, size.h));
        };
        el.addEventListener('wheel', onWheel, { passive: false });
        return () => el.removeEventListener('wheel', onWheel);
    }, [cur ? 1 : 0]);

    const zoomBy = (factor: number, sx?: number, sy?: number) => {
        if (!cur) return;
        const lim = viewLimits(cur.W, cur.H, vp.w, vp.h);
        setView(v => zoomAt(v, v.s * factor, sx ?? vp.w / 2, sy ?? vp.h / 2, lim, cur.W, cur.H, vp.w, vp.h));
    };
    const fit = () => cur && setView(fitView(cur.W, cur.H, vp.w, vp.h));

    const onDoubleClick = (e: ReactMouseEvent<HTMLDivElement>) => {
        if (!cur) return;
        const [x, y] = localPt(e);
        const lim = viewLimits(cur.W, cur.H, vp.w, vp.h);
        if (view.s > lim.fit * 1.05) fit(); else zoomBy(4, x, y);
    };

    // bring a guide into view when it is selected from the keyboard or the chips while zoomed in
    const reveal = (key: GuideKey, fs: FaceState) => {
        const sc = guideToScreen(key, fs.guides, view), size = isVert(key) ? vp.w : vp.h, m = 30;
        if (sc >= m && sc <= size - m) return;
        const d = sc < m ? m - sc : size - m - sc;
        setView(v => (isVert(key) ? panBy(v, d, 0, fs.W, fs.H, vp.w, vp.h) : panBy(v, 0, d, fs.W, fs.H, vp.w, vp.h)));
    };

    const select = (key: GuideKey) => { setSelected(key); if (cur) reveal(key, cur); };

    const nudge = (dir: 'left' | 'right' | 'up' | 'down', step: number) => {
        if (!cur) return;
        const vertical = isVert(selected);
        if (vertical !== (dir === 'left' || dir === 'right')) return;
        const delta = dir === 'left' || dir === 'up' ? -step : step;
        updateFace(face, fs => ({ ...fs, guides: nudgeGuide(fs.guides, selected, delta, fs.W, fs.H), touched: true }), true);
    };

    const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
        if (!cur) return;
        const step = e.shiftKey ? 10 : 1;
        const keyMap: Record<string, 'left' | 'right' | 'up' | 'down'> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };
        if (keyMap[e.key]) { e.preventDefault(); nudge(keyMap[e.key], step); return; }
        const idx = GUIDE_KEYS.indexOf(selected);
        if (e.key === ']' || e.key === 'n') { e.preventDefault(); select(GUIDE_KEYS[(idx + 1) % GUIDE_KEYS.length]); return; }
        if (e.key === '[' || e.key === 'p') { e.preventDefault(); select(GUIDE_KEYS[(idx + GUIDE_KEYS.length - 1) % GUIDE_KEYS.length]); return; }
        if (/^[1-8]$/.test(e.key)) { e.preventDefault(); select(GUIDE_KEYS[Number(e.key) - 1]); return; }
        if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomBy(1.6); return; }
        if (e.key === '-' || e.key === '_') { e.preventDefault(); zoomBy(1 / 1.6); return; }
        if (e.key === '0') { e.preventDefault(); fit(); return; }
        if (e.key === 's' || e.key === 'S') { e.preventDefault(); setSnapOn(v => !v); }
    };

    // ---- loupe -------------------------------------------------------------------------------

    const narrow = vp.w > 0 && vp.w < 500;
    const LOUPE = narrow ? LOUPE_NARROW : LOUPE_WIDE;
    const flawsOnFace = showFlaws && aiFlaws.some(f => f.side === face);
    // On phones, or when AI boxes are drawn (so it never covers a corner marker), the loupe shows only while dragging.
    const showLoupe = dragging || (!narrow && !flawsOnFace);

    useEffect(() => {
        const canvas = loupeRef.current, img = imgs.current[face];
        if (!canvas || !img || !cur) return;
        const dpr = window.devicePixelRatio || 1;
        canvas.width = LOUPE * dpr; canvas.height = LOUPE * dpr;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const g = cur.guides;
        // a point on the selected guide, at the middle of the visible stretch of the card
        const centre = screenToImage(vp.w / 2, vp.h / 2, view);
        const along = isVert(selected)
            ? Math.min(Math.max(centre.y, g.outer.t), g.outer.b)
            : Math.min(Math.max(centre.x, g.outer.l), g.outer.r);
        const p = getGuide(g, selected);
        const cx = isVert(selected) ? p : along, cy = isVert(selected) ? along : p;
        const z = Math.max(view.s * 4, 3); // screen px per image px inside the loupe
        const half = LOUPE / 2 / z;
        ctx.fillStyle = '#111827';
        ctx.fillRect(0, 0, LOUPE, LOUPE);
        ctx.imageSmoothingEnabled = z < 6;
        ctx.drawImage(img, cx - half, cy - half, half * 2, half * 2, 0, 0, LOUPE, LOUPE);
        const toL = (ix: number, iy: number) => [(ix - (cx - half)) * z, (iy - (cy - half)) * z];
        for (const key of GUIDE_KEYS) {
            const v = getGuide(g, key);
            const on = key === selected;
            ctx.strokeStyle = key.startsWith('outer') ? OUTER_COLOR : INNER_COLOR;
            ctx.globalAlpha = on ? 1 : 0.55;
            ctx.lineWidth = on ? 1.5 : 1;
            ctx.beginPath();
            if (isVert(key)) { const [x] = toL(v, 0); ctx.moveTo(x, 0); ctx.lineTo(x, LOUPE); }
            else { const [, y] = toL(0, v); ctx.moveTo(0, y); ctx.lineTo(LOUPE, y); }
            ctx.stroke();
        }
        ctx.globalAlpha = 1;
    }, [cur, face, selected, view, vp, LOUPE, showLoupe]);

    // ---- render ------------------------------------------------------------------------------

    const ratios = cur ? centeringRatios(cur.guides) : null;
    const widths = cur ? borderWidths(cur.guides) : null;
    const formPreview = cur && ratios ? toFormCentering(face, ratios) : null;
    const loupeLeft = cur ? guideSide(selected) === 'r' : false;

    const tabSummary = (f: CardFace) => {
        const fs = faces[f];
        if (!fs) return 'no photo';
        const r = centeringRatios(fs.guides);
        return `${fmt(r.lr.first)}/${fmt(r.lr.second)} · ${fmt(r.tb.first)}/${fmt(r.tb.second)}`;
    };

    return (
        <div className="rounded-xl border border-gray-800 bg-gray-950/40 p-3 space-y-3" data-testid="centering-tool">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                    <div className="text-xs font-semibold text-gray-200">Measure from photos</div>
                    <div className="text-[11px] text-gray-500">Photos stay in this browser tab and are never saved. Process sends a resized copy to Gemini for that one request.</div>
                </div>
                <div className="flex rounded-lg bg-gray-800 p-0.5" role="tablist" aria-label="Card side">
                    {(['front', 'back'] as const).map(f => (
                        <button
                            key={f}
                            type="button"
                            role="tab"
                            aria-selected={face === f}
                            onClick={() => setFace(f)}
                            className={`px-3 py-1 rounded-md text-xs transition ${face === f ? 'bg-gray-700 text-white' : 'text-gray-400 hover:text-gray-200'}`}
                        >
                            <span className="font-semibold capitalize">{f}</span>
                            <span className="ml-1.5 font-mono text-[10px] text-gray-400">{tabSummary(f)}</span>
                        </button>
                    ))}
                </div>
            </div>

            <input
                ref={fileRef}
                type="file"
                accept="image/*"
                className="hidden"
                aria-label={`Choose ${face} photo`}
                onChange={e => { const file = e.target.files?.[0]; if (file) loadFile(file, face); e.target.value = ''; }}
            />

            {!cur ? (
                <div
                    ref={viewportRef}
                    onDragOver={e => e.preventDefault()}
                    onDrop={e => { e.preventDefault(); const file = e.dataTransfer.files?.[0]; if (file) loadFile(file, face); }}
                    className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-gray-700 bg-gray-900/60 px-4 py-8 text-center"
                >
                    <button
                        type="button"
                        onClick={() => fileRef.current?.click()}
                        className="px-4 py-2 rounded-lg bg-green-600 hover:bg-green-500 text-white text-sm font-semibold"
                        disabled={busy}
                    >
                        {busy ? 'Reading photo…' : `Add ${face} photo`}
                    </button>
                    <p className="text-[11px] text-gray-500 max-w-sm">
                        Drop or pick a straight-on scan or photo of the card {face}. Guides are placed on the card edge (cyan) and the print border (pink) automatically; drag them to fine-tune.
                    </p>
                    {error && <p className="text-xs text-red-400">{error}</p>}
                </div>
            ) : (
                <>
                    <div
                        ref={viewportRef}
                        tabIndex={0}
                        role="application"
                        aria-label={`${face} centering photo. Arrow keys move the selected guide (Shift for 10 px), [ and ] or 1-8 pick a guide, + and - zoom, 0 fits, S toggles snapping.`}
                        onPointerDown={onPointerDown}
                        onPointerMove={onPointerMove}
                        onPointerUp={onPointerUp}
                        onPointerCancel={onPointerUp}
                        onDoubleClick={onDoubleClick}
                        onKeyDown={onKeyDown}
                        className="relative h-[60vh] min-h-[320px] max-h-[640px] w-full overflow-hidden rounded-lg bg-gray-900 outline-none ring-green-500/60 focus-visible:ring-2 select-none"
                        style={{ touchAction: 'none', cursor: dragging ? (isVert(selected) ? 'ew-resize' : 'ns-resize') : 'grab' }}
                    >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                            src={cur.url}
                            alt={`${face} of card`}
                            draggable={false}
                            className="absolute left-0 top-0 max-w-none pointer-events-none"
                            style={{ width: cur.W, height: cur.H, transformOrigin: '0 0', transform: `translate(${view.tx}px, ${view.ty}px) scale(${view.s})` }}
                        />
                        <svg className="absolute inset-0 h-full w-full pointer-events-none" aria-hidden>
                            {/* shade the four border bands */}
                            {(() => {
                                const g = cur.guides, S = (x: number) => x * view.s;
                                const ox = S(g.outer.l) + view.tx, oy = S(g.outer.t) + view.ty, ow = S(g.outer.r - g.outer.l), oh = S(g.outer.b - g.outer.t);
                                const ix = S(g.inner.l) + view.tx, iy = S(g.inner.t) + view.ty, iw = S(g.inner.r - g.inner.l), ih = S(g.inner.b - g.inner.t);
                                return <path d={`M${ox},${oy}h${ow}v${oh}h${-ow}Z M${ix},${iy}v${ih}h${iw}v${-ih}Z`} fill="rgba(244,114,182,0.10)" fillRule="evenodd" />;
                            })()}
                            {GUIDE_KEYS.map(key => {
                                const sc = guideToScreen(key, cur.guides, view);
                                const on = key === selected;
                                const color = key.startsWith('outer') ? OUTER_COLOR : INNER_COLOR;
                                return isVert(key) ? (
                                    <line key={key} x1={sc} x2={sc} y1={0} y2="100%" stroke={color} strokeWidth={on ? 2 : 1} strokeDasharray={on ? undefined : '5 4'} opacity={on ? 1 : 0.8} />
                                ) : (
                                    <line key={key} y1={sc} y2={sc} x1={0} x2="100%" stroke={color} strokeWidth={on ? 2 : 1} strokeDasharray={on ? undefined : '5 4'} opacity={on ? 1 : 0.8} />
                                );
                            })}
                        </svg>
                        {showFlaws && aiFlaws.filter(f => f.side === face).map(f => {
                            const r = boxToScreen(f.box, cur.guides.outer, view);
                            const color = SEVERITY_COLOR[f.severity];
                            const w = Math.max(r.width, 8), h = Math.max(r.height, 8);
                            return (
                                <div
                                    key={f.id}
                                    data-testid="ai-flaw-box"
                                    className="absolute pointer-events-none rounded-sm"
                                    style={{ left: r.left - (w - r.width) / 2, top: r.top - (h - r.height) / 2, width: w, height: h, border: `2px solid ${color}`, opacity: f.confidence < 0.4 ? 0.55 : 1, borderStyle: f.confidence < 0.4 ? 'dashed' : 'solid' }}
                                    title={`${AI_FLAW_LABELS[f.type]} · ${f.severity} · ${Math.round(f.confidence * 100)}%${f.note ? ` · ${f.note}` : ''}`}
                                >
                                    <span className="absolute -top-5 left-0 whitespace-nowrap rounded px-1 text-[10px] font-semibold text-gray-950" style={{ background: color }}>
                                        {AI_FLAW_LABELS[f.type]}
                                    </span>
                                    {onDeleteFlaw && (
                                        <button
                                            type="button"
                                            aria-label={`Delete AI marker: ${AI_FLAW_LABELS[f.type]}`}
                                            onPointerDown={e => e.stopPropagation()}
                                            onClick={e => { e.stopPropagation(); onDeleteFlaw(f.id); }}
                                            className="pointer-events-auto absolute -right-3 -top-3 h-6 w-6 rounded-full bg-gray-900 border border-gray-500 text-[12px] leading-none text-gray-100 hover:bg-red-600"
                                        >
                                            ×
                                        </button>
                                    )}
                                </div>
                            );
                        })}
                        <canvas
                            ref={loupeRef}
                            className={`absolute top-2 ${loupeLeft ? 'left-2' : 'right-2'} ${showLoupe ? '' : 'hidden'} rounded-full border-2 border-gray-200/80 shadow-lg pointer-events-none`}
                            style={{ width: LOUPE, height: LOUPE }}
                            aria-hidden
                        />
                        <div className="absolute bottom-2 left-2 flex gap-1">
                            <button type="button" onPointerDown={e => e.stopPropagation()} onClick={() => zoomBy(1.6)} className="h-8 w-8 rounded-md bg-gray-800/90 text-gray-200 text-sm" aria-label="Zoom in">+</button>
                            <button type="button" onPointerDown={e => e.stopPropagation()} onClick={() => zoomBy(1 / 1.6)} className="h-8 w-8 rounded-md bg-gray-800/90 text-gray-200 text-sm" aria-label="Zoom out">−</button>
                            <button type="button" onPointerDown={e => e.stopPropagation()} onClick={fit} className="h-8 px-2 rounded-md bg-gray-800/90 text-gray-200 text-xs" aria-label="Fit photo">Fit</button>
                        </div>
                        <div className="absolute bottom-2 right-2 rounded-md bg-gray-900/85 px-2 py-1 font-mono text-[11px] text-gray-200">
                            {GUIDE_LABEL[selected]} · {fmt(Math.round(getGuide(cur.guides, selected) * 10) / 10)} px
                        </div>
                    </div>

                    {/* guide picker + nudge pad (works with touch where there is no keyboard) */}
                    <div className="flex flex-wrap items-center gap-2">
                        <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Selected guide">
                            {GUIDE_KEYS.map((key, i) => (
                                <button
                                    key={key}
                                    type="button"
                                    role="radio"
                                    aria-checked={key === selected}
                                    onClick={() => select(key)}
                                    title={`Select ${GUIDE_LABEL[key]} (key ${i + 1})`}
                                    className={`px-2 py-1 rounded-md border text-[11px] ${key === selected ? 'border-gray-300 text-white bg-gray-700' : 'border-gray-700 text-gray-400 bg-gray-800 hover:text-gray-200'}`}
                                    style={{ borderLeftColor: key.startsWith('outer') ? OUTER_COLOR : INNER_COLOR, borderLeftWidth: 3 }}
                                >
                                    {GUIDE_LABEL[key]}
                                </button>
                            ))}
                        </div>
                        <div className="flex gap-1" aria-label="Nudge selected guide by one pixel">
                            {(isVert(selected) ? (['left', 'right'] as const) : (['up', 'down'] as const)).map(dir => (
                                <button
                                    key={dir}
                                    type="button"
                                    onClick={() => nudge(dir, 1)}
                                    className="h-8 w-10 rounded-md bg-gray-800 border border-gray-700 text-gray-200 text-sm"
                                    aria-label={`Nudge ${dir} 1 px`}
                                >
                                    {{ left: '◀', right: '▶', up: '▲', down: '▼' }[dir]}
                                </button>
                            ))}
                        </div>
                    </div>

                    {/* live ratios */}
                    {ratios && widths && formPreview && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2" data-testid="centering-ratios">
                            {([
                                ['Left / Right', ratios.lr, widths.l, widths.r, 'L', 'R'],
                                ['Top / Bottom', ratios.tb, widths.t, widths.b, 'T', 'B'],
                            ] as const).map(([label, r, a, b, na, nb]) => (
                                <div key={label} className="rounded-lg bg-gray-900 border border-gray-800 px-3 py-2">
                                    <div className="flex items-center justify-between text-[11px] text-gray-500">
                                        <span>{label}</span>
                                        <span className="font-mono">{na} {fmt(Math.round(a * 10) / 10)} px · {nb} {fmt(Math.round(b * 10) / 10)} px</span>
                                    </div>
                                    <div className="font-mono text-lg text-white">{fmt(r.first)} / {fmt(r.second)}</div>
                                    <div className="mt-1 h-1.5 rounded-full bg-gray-800 overflow-hidden flex">
                                        <div className="bg-pink-400/80" style={{ width: `${r.first}%` }} />
                                        <div className="bg-cyan-400/60" style={{ width: `${r.second}%` }} />
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2 text-xs">
                        {cur.detection.confident || cur.touched ? (
                            <span className="px-2 py-1 rounded-md bg-emerald-500/10 text-emerald-300">{cur.touched ? 'Guides adjusted by hand' : 'Edges found on all four sides'}</span>
                        ) : (
                            <span className="px-2 py-1 rounded-md bg-amber-500/10 text-amber-300">
                                Check the guides: {SIDES.filter(s => !cur.detection.sideConfident[s]).map(s => s.toUpperCase()).join(', ')} not clear.
                                {' '}Move any guide (or press Apply) to fill the form.
                            </span>
                        )}
                        {cur.detection.suggestCropped && !cur.cropped && (
                            <span className="text-amber-300">Looks cropped tight to the card edge? Turn on “Cropped to card edge”.</span>
                        )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                        <Chip active={snapOn} onClick={() => setSnapOn(v => !v)} title="Snap dragged guides to detected lines (hold Alt to drag freely)">Snap to edges</Chip>
                        <Chip active={autoFill} onClick={() => setAutoFill(v => !v)} title="Write the measured ratios into the centering fields after each adjustment">Auto-fill form</Chip>
                        <Chip active={cur.cropped} tone="amber" onClick={() => redetect(!cur.cropped)} title="Treat the photo edge as the card edge">Cropped to card edge</Chip>
                        <button type="button" onClick={() => redetect(cur.cropped)} className="px-3 py-1.5 rounded-lg text-xs border border-gray-700 bg-gray-800 text-gray-300 hover:text-white">Re-detect</button>
                        <span className="inline-flex items-center gap-1" data-testid="centering-rotate-controls" role="group" aria-label={`Rotate ${face} photo`}>
                            <button type="button" onClick={() => { void rotateFace(face, { step: -1 }); }} className="px-2.5 py-1.5 rounded-lg text-xs border border-gray-700 bg-gray-800 text-gray-300 hover:text-white" aria-label="Rotate photo 1° left" title="Rotate 1° counter-clockwise">↺ Left</button>
                            <span className="min-w-[2.75rem] text-center text-xs tabular-nums text-gray-200" data-testid="centering-rotate-angle" aria-live="polite" title="Current rotation (clockwise is +)">{formatAngle(cur.angle)}</span>
                            <button type="button" onClick={() => { void rotateFace(face, { step: 1 }); }} className="px-2.5 py-1.5 rounded-lg text-xs border border-gray-700 bg-gray-800 text-gray-300 hover:text-white" aria-label="Rotate photo 1° right" title="Rotate 1° clockwise">↻ Right</button>
                            <button type="button" onClick={() => { void rotateFace(face, { step: -90 }); }} className="px-2.5 py-1.5 rounded-lg text-xs border border-gray-700 bg-gray-800 text-gray-300 hover:text-white" aria-label="Rotate photo 90° left" title="Rotate 90° counter-clockwise">↺ 90°</button>
                            <button type="button" onClick={() => { void rotateFace(face, { step: 90 }); }} className="px-2.5 py-1.5 rounded-lg text-xs border border-gray-700 bg-gray-800 text-gray-300 hover:text-white" aria-label="Rotate photo 90° right" title="Rotate 90° clockwise">↻ 90°</button>
                            {cur.angle !== 0 && (
                                <button type="button" onClick={() => { void rotateFace(face, 'reset'); }} className="px-2.5 py-1.5 rounded-lg text-xs border border-gray-700 bg-gray-800 text-gray-300 hover:text-white" title="Back to the uploaded orientation (0°)">Reset</button>
                            )}
                            {rotating && <span className="text-[11px] text-gray-500" aria-hidden="true">…</span>}
                        </span>
                        <button type="button" onClick={() => fileRef.current?.click()} className="px-3 py-1.5 rounded-lg text-xs border border-gray-700 bg-gray-800 text-gray-300 hover:text-white">Replace photo</button>
                        <button type="button" onClick={removePhoto} className="px-3 py-1.5 rounded-lg text-xs border border-gray-700 bg-gray-800 text-gray-300 hover:text-red-300">Remove</button>
                        <button
                            type="button"
                            onClick={() => apply(face, cur, true)}
                            className="ml-auto px-3 py-1.5 rounded-lg text-xs font-semibold bg-green-600 hover:bg-green-500 text-white"
                        >
                            Apply to {face} ({Object.values(formPreview ?? {}).map(v => `${v}/${100 - v}`).join(', ')})
                        </button>
                    </div>
                    {applied && <p className="text-[11px] text-gray-500">Last written to the form: {applied}. The fields below stay editable.</p>}
                </>
            )}
        </div>
    );
});

export default CenteringTool;
