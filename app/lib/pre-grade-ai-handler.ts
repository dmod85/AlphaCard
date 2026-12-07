/**
 * Server-side logic for POST /api/pre-grade/process, written against an injected `callModel` so it can be
 * tested without the network. The route file wires in Gemini (@google/genai).
 *
 * Images arrive as base64 JPEG, go to the model, and are dropped when the request ends: never stored and
 * never logged (log lines carry only counts, sizes, codes and a scrubbed error message).
 */
import { buildProcessPrompt, parseAiResponse, type AiProcessResult } from './pre-grade-ai';
import type { Centering, Side } from './pre-grade';

export const MAX_IMAGE_CHARS = 4_000_000; // ~3 MB of JPEG per side; a 1600 px JPEG is usually 150-600 KB
export const DEFAULT_TIMEOUT_MS = 50_000;

export interface ProcessImage { side: Side; data: string }
export interface ProcessRequest { images: ProcessImage[]; centering: Centering | null }

export interface ModelReply {
    text?: string;
    finishReason?: string;
    blockReason?: string;
}

export interface ModelCall {
    model: string;
    prompt: string;
    images: ProcessImage[];
    signal: AbortSignal;
}

interface Log {
    info: (...a: unknown[]) => void;
    warn: (...a: unknown[]) => void;
    error: (...a: unknown[]) => void;
}

export interface ProcessDeps {
    apiKey: string | undefined;
    model: string;
    callModel: (call: ModelCall) => Promise<ModelReply>;
    timeoutMs?: number;
    log?: Log;
}

export interface ProcessResponse {
    status: number;
    body: { result?: AiProcessResult; model?: string; error?: { code: string; message: string } };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;

export type Validation = { ok: true; value: ProcessRequest } | { ok: false; error: string };

export function validateProcessRequest(body: unknown): Validation {
    if (!isObj(body) || !Array.isArray(body.images)) return { ok: false, error: 'Send the card photo(s) to process.' };
    const imgs = body.images;
    if (imgs.length < 1 || imgs.length > 2) return { ok: false, error: 'Send a front photo, a back photo, or both.' };
    const seen = new Set<string>();
    const images: ProcessImage[] = [];
    for (const img of imgs) {
        if (!isObj(img) || (img.side !== 'front' && img.side !== 'back')) return { ok: false, error: 'Each photo must be marked front or back.' };
        if (seen.has(img.side)) return { ok: false, error: 'Send at most one front and one back photo.' };
        seen.add(img.side);
        const data = img.data;
        if (typeof data !== 'string' || data.length < 100 || !B64.test(data.slice(0, 256)) || !B64.test(data.slice(-256))) {
            return { ok: false, error: `The ${img.side} photo could not be read.` };
        }
        if (data.length > MAX_IMAGE_CHARS) return { ok: false, error: `The ${img.side} photo is too large. Try again (it is resized before sending).` };
        images.push({ side: img.side, data });
    }
    let centering: Centering | null = null;
    const c = body.centering;
    if (isObj(c) && ['frontLR', 'frontTB', 'backLR', 'backTB'].every(k => typeof c[k] === 'number' && Number.isFinite(c[k]))) {
        centering = { frontLR: c.frontLR as number, frontTB: c.frontTB as number, backLR: c.backLR as number, backTB: c.backTB as number };
    }
    // front first, so prompt order matches image order
    images.sort((a, b) => (a.side === b.side ? 0 : a.side === 'front' ? -1 : 1));
    return { ok: true, value: { images, centering } };
}

/** Long base64-looking runs (image data echoed in an error) are replaced before logging. */
function scrub(s: string): string {
    return s.replace(/[A-Za-z0-9+/=]{40,}/g, '[data]').slice(0, 200);
}

export function mapModelError(err: unknown): [number, string, string] {
    const e = (err ?? {}) as { status?: number; message?: string; name?: string };
    const status = e.status;
    const msg = String(e.message ?? '');
    if (status === 429) return [429, 'rate_limited', 'Gemini rate limit reached. Wait a minute and try again.'];
    if (status === 401 || status === 403 || /api key/i.test(msg)) return [502, 'bad_api_key', 'The Gemini API key was rejected. Check GEMINI_API_KEY in the server environment.'];
    if (status === 404) return [502, 'bad_model', 'Gemini does not recognize the model name. Check GEMINI_MODEL.'];
    if (status === 400 && /image|inline|size/i.test(msg)) return [400, 'image_rejected', 'Gemini rejected one of the photos.'];
    return [502, 'upstream_error', 'Gemini could not be reached. Try again.'];
}

const fail = (status: number, code: string, message: string): ProcessResponse => ({ status, body: { error: { code, message } } });

export async function handleProcess(body: unknown, deps: ProcessDeps): Promise<ProcessResponse> {
    const log = deps.log ?? console;
    if (!deps.apiKey?.trim()) {
        return fail(503, 'no_api_key', 'AI Process is not set up: GEMINI_API_KEY is not set on the server. The form still works by hand.');
    }
    const v = validateProcessRequest(body);
    if (!v.ok) return fail(400, 'bad_request', v.error);
    const { images, centering } = v.value;
    const sides = images.map(i => i.side);
    const prompt = buildProcessPrompt(sides, centering);

    const ctl = new AbortController();
    const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>(resolve => {
        timer = setTimeout(() => { ctl.abort(); resolve('timeout'); }, timeoutMs);
    });
    const started = Date.now();
    try {
        const reply = await Promise.race([deps.callModel({ model: deps.model, prompt, images, signal: ctl.signal }), timeout]);
        if (reply === 'timeout') {
            log.warn('[pre-grade/process] timeout', { ms: timeoutMs, sides });
            return fail(504, 'timeout', `Gemini took longer than ${Math.round(timeoutMs / 1000)} s. Try again.`);
        }
        if (reply.blockReason || ['SAFETY', 'IMAGE_SAFETY', 'PROHIBITED_CONTENT', 'RECITATION'].includes(reply.finishReason ?? '')) {
            return fail(422, 'refused', 'Gemini declined to process these photos.');
        }
        if (reply.finishReason === 'MAX_TOKENS') return fail(502, 'invalid_json', "Gemini's answer was cut off. Try again.");
        if (!reply.text) return fail(502, 'empty_completion', 'Gemini returned nothing. Try again.');
        const parsed = parseAiResponse(reply.text, sides);
        if (!parsed.ok) {
            log.warn('[pre-grade/process] unreadable reply', { reason: parsed.error, chars: reply.text.length });
            return fail(502, 'invalid_json', "Gemini's answer couldn't be read. Try again.");
        }
        log.info('[pre-grade/process] ok', { sides, flaws: parsed.value.flaws.length, dropped: parsed.value.dropped, ms: Date.now() - started, model: deps.model });
        return { status: 200, body: { result: parsed.value, model: deps.model } };
    } catch (err) {
        if (ctl.signal.aborted) return fail(504, 'timeout', `Gemini took longer than ${Math.round(timeoutMs / 1000)} s. Try again.`);
        const e = (err ?? {}) as { status?: number; message?: string };
        log.error('[pre-grade/process] model error', { status: e.status, message: scrub(String(e.message ?? '')) });
        const [status, code, message] = mapModelError(err);
        return fail(status, code, message);
    } finally {
        if (timer) clearTimeout(timer);
    }
}
