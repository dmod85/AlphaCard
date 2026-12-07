import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleProcess, mapModelError, validateProcessRequest, type ModelReply } from './pre-grade-ai-handler';

const IMG = 'A'.repeat(400) + '==';
const body = (extra: object = {}) => ({ images: [{ side: 'front', data: IMG }], centering: { frontLR: 55, frontTB: 50, backLR: 50, backTB: 50 }, ...extra });
const reply = (obj: unknown): ModelReply => ({ text: typeof obj === 'string' ? obj : JSON.stringify(obj), finishReason: 'STOP' });
const goodObj = {
    isCard: true,
    details: { subject: 'A', year: '2025', brand: 'Topps', set: 'Chrome', cardNumber: '1', parallel: '', serial: '', rookie: true, insert: false, sport: 'Baseball', confidence: 'medium' },
    flaws: [{ type: 'stain', side: 'front', box_2d: [100, 100, 200, 200], severity: 'minor', confidence: 0.7, note: '' }],
    photoIssues: [],
};
const silent = { info() {}, warn() {}, error() {} };
const deps = (callModel: (a: any) => Promise<ModelReply>, extra: object = {}) => ({ apiKey: 'test-key', model: 'gemini-test', callModel, log: silent, ...extra });

test('validateProcessRequest accepts one or two distinct sides of base64 JPEG data', () => {
    assert.equal(validateProcessRequest(body()).ok, true);
    assert.equal(validateProcessRequest(body({ images: [{ side: 'front', data: IMG }, { side: 'back', data: IMG }] })).ok, true);
});

test('validateProcessRequest rejects bad bodies', () => {
    for (const b of [
        null, {}, { images: [] },
        { images: [{ side: 'front', data: IMG }, { side: 'front', data: IMG }] },
        { images: [{ side: 'top', data: IMG }] },
        { images: [{ side: 'front', data: 'not base64 !!' }] },
        { images: [{ side: 'front', data: 'A'.repeat(4_500_000) }] },
        { images: [{ side: 'front', data: IMG }, { side: 'back', data: IMG }, { side: 'back', data: IMG }] },
    ]) assert.equal(validateProcessRequest(b).ok, false, JSON.stringify(b)?.slice(0, 80));
});

test('handleProcess returns the parsed result and model name on success', async () => {
    let seen: any = null;
    const r = await handleProcess(body(), deps(async a => { seen = a; return reply(goodObj); }));
    assert.equal(r.status, 200);
    assert.equal(r.body.result?.flaws.length, 1);
    assert.equal(r.body.model, 'gemini-test');
    assert.equal(seen.images.length, 1);
    assert.equal(seen.model, 'gemini-test');
    assert.match(seen.prompt, /FRONT/);
});

test('handleProcess with no API key fails clearly without calling the model', async () => {
    let called = false;
    const r = await handleProcess(body(), deps(async () => { called = true; return reply(goodObj); }, { apiKey: '' }));
    assert.equal(r.status, 503);
    assert.equal(r.body.error?.code, 'no_api_key');
    assert.match(r.body.error!.message, /GEMINI_API_KEY/);
    assert.equal(called, false);
});

test('handleProcess rejects a bad request with 400 before calling the model', async () => {
    const r = await handleProcess({ images: [] }, deps(async () => reply(goodObj)));
    assert.equal(r.status, 400);
    assert.equal(r.body.error?.code, 'bad_request');
});

test('handleProcess times out', async () => {
    const r = await handleProcess(body(), deps(({ signal }) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })))), { timeoutMs: 20 }));
    assert.equal(r.status, 504);
    assert.equal(r.body.error?.code, 'timeout');
});

test('handleProcess times out even if the model ignores the abort signal', async () => {
    const r = await handleProcess(body(), deps(() => new Promise(() => {}), { timeoutMs: 20 }));
    assert.equal(r.status, 504);
});

test('handleProcess maps bad JSON, empty text, truncation and refusals', async () => {
    assert.equal((await handleProcess(body(), deps(async () => reply('{"isCard": tr')))).body.error?.code, 'invalid_json');
    assert.equal((await handleProcess(body(), deps(async () => reply({ isCard: true })))).body.error?.code, 'invalid_json');
    assert.equal((await handleProcess(body(), deps(async () => ({ text: '' })))).body.error?.code, 'empty_completion');
    assert.equal((await handleProcess(body(), deps(async () => ({ text: '{', finishReason: 'MAX_TOKENS' })))).body.error?.code, 'invalid_json');
    const refused = await handleProcess(body(), deps(async () => ({ text: '', finishReason: 'SAFETY' })));
    assert.equal(refused.status, 422);
    assert.equal(refused.body.error?.code, 'refused');
    assert.equal((await handleProcess(body(), deps(async () => ({ blockReason: 'OTHER' })))).body.error?.code, 'refused');
});

test('handleProcess maps thrown model errors', async () => {
    const r = await handleProcess(body(), deps(async () => { throw Object.assign(new Error('quota'), { status: 429 }); }));
    assert.equal(r.status, 429);
    assert.equal(r.body.error?.code, 'rate_limited');
});

test('mapModelError covers key, model, image and generic failures', () => {
    assert.equal(mapModelError({ status: 403 })[1], 'bad_api_key');
    assert.equal(mapModelError({ status: 400, message: 'API key not valid' })[1], 'bad_api_key');
    assert.equal(mapModelError({ status: 404 })[1], 'bad_model');
    assert.equal(mapModelError({ status: 400, message: 'image too large' })[1], 'image_rejected');
    assert.equal(mapModelError(new Error('socket hang up'))[1], 'upstream_error');
});

test('handleProcess never logs image data', async () => {
    const lines: string[] = [];
    const log = { info: (...a: unknown[]) => lines.push(JSON.stringify(a)), warn: (...a: unknown[]) => lines.push(JSON.stringify(a)), error: (...a: unknown[]) => lines.push(JSON.stringify(a)) };
    await handleProcess(body(), deps(async () => reply(goodObj), { log }));
    await handleProcess(body(), deps(async () => { throw new Error('boom ' + IMG); }, { log }));
    assert.ok(lines.length > 0);
    for (const l of lines) assert.ok(!l.includes('AAAAAAAAAAAAAAAAAAAA'), l.slice(0, 120));
});
