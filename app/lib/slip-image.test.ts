import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { embedSlipImage, fetchSlipImage, sniffImageType } from './slip-image';

const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCAAQAAwDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDBooortPvj/9k=', 'base64');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAwAAAAQCAIAAACtAwlQAAAAG0lEQVR4nGM8IVfBQAgwEVQxqmhUEQMDAwMDAE5xAX4Rx6wOAAAAAElFTkSuQmCC', 'base64');
const WEBP = Buffer.from('UklGRjgAAABXRUJQVlA4ICwAAACQAQCdASoMABAAAUAmJaACdLoAA5gA/vAb36kYYux//ucD/uDj/sHH8SAAAA==', 'base64');

const URL_1600 = 'https://i.ebayimg.com/images/g/abcDEFG~lrFNSK/s-l1600.jpg';
const URL_500 = 'https://i.ebayimg.com/images/g/abcDEFG~lrFNSK/s-l500.jpg';

type Reply = Buffer | { status: number } | Error | 'hang';

// Scripted fetch: each call takes the next reply for that URL (the last reply repeats).
function scriptedFetch(script: Record<string, Reply[]>) {
  const calls: string[] = [];
  const fetchImpl = (async (input: any, init?: any) => {
    const url = String(input);
    calls.push(url);
    const replies = script[url] ?? [{ status: 404 }];
    const idx = calls.filter((c) => c === url).length - 1;
    const reply = replies[Math.min(idx, replies.length - 1)];
    if (reply === 'hang') {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }
    if (reply instanceof Error) throw reply;
    if (Buffer.isBuffer(reply)) return new Response(new Uint8Array(reply), { status: 200 });
    return new Response('nope', { status: reply.status });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

const fast = { delayMs: 0, timeoutMs: 200 };

test('sniffImageType reads the file signature, not the header or URL', () => {
  assert.equal(sniffImageType(new Uint8Array(JPEG)), 'jpg');
  assert.equal(sniffImageType(new Uint8Array(PNG)), 'png');
  assert.equal(sniffImageType(new Uint8Array(WEBP)), 'webp');
  assert.equal(sniffImageType(new Uint8Array([1, 2, 3])), null);
});

test('no URL means no fetch and no photo', async () => {
  const { fetchImpl, calls } = scriptedFetch({});
  assert.equal(await fetchSlipImage(null, { fetchImpl, ...fast }), null);
  assert.equal(await fetchSlipImage('', { fetchImpl, ...fast }), null);
  assert.equal(calls.length, 0);
});

test('a transient network error is retried and the photo still prints', async () => {
  const { fetchImpl, calls } = scriptedFetch({
    [URL_1600]: [new Error('fetch failed'), new Error('fetch failed'), JPEG],
  });
  const warnings: string[] = [];
  const img = await fetchSlipImage(URL_1600, { fetchImpl, warn: (m) => warnings.push(m), ...fast });
  assert.equal(img?.kind, 'jpg');
  assert.equal(calls.length, 3);
  assert.equal(warnings.length, 2);
});

test('a 503 is retried', async () => {
  const { fetchImpl, calls } = scriptedFetch({ [URL_1600]: [{ status: 503 }, JPEG] });
  const img = await fetchSlipImage(URL_1600, { fetchImpl, warn: () => {}, ...fast });
  assert.equal(img?.kind, 'jpg');
  assert.equal(calls.length, 2);
});

test('a hung connection times out and is retried', async () => {
  const { fetchImpl, calls } = scriptedFetch({ [URL_1600]: ['hang', JPEG] });
  const img = await fetchSlipImage(URL_1600, { fetchImpl, warn: () => {}, delayMs: 0, timeoutMs: 30 });
  assert.equal(img?.kind, 'jpg');
  assert.equal(calls.length, 2);
});

test('a 404 is not retried but the smaller eBay size is tried', async () => {
  const { fetchImpl, calls } = scriptedFetch({ [URL_1600]: [{ status: 404 }], [URL_500]: [JPEG] });
  const img = await fetchSlipImage(URL_1600, { fetchImpl, warn: () => {}, ...fast });
  assert.equal(img?.kind, 'jpg');
  assert.deepEqual(calls, [URL_1600, URL_500]);
});

test('a webp the PDF library cannot embed falls back to the jpg size', async () => {
  const webpUrl = URL_1600.replace('.jpg', '.webp');
  const { fetchImpl, calls } = scriptedFetch({ [webpUrl]: [WEBP], [URL_500]: [JPEG] });
  const img = await fetchSlipImage(webpUrl, { fetchImpl, warn: () => {}, ...fast });
  assert.equal(img?.kind, 'jpg');
  assert.deepEqual(calls, [webpUrl, URL_500]);
});

test('png bytes are detected even when the URL says jpg', async () => {
  const { fetchImpl } = scriptedFetch({ [URL_1600]: [PNG] });
  const img = await fetchSlipImage(URL_1600, { fetchImpl, warn: () => {}, ...fast });
  assert.equal(img?.kind, 'png');
});

test('when every attempt fails it returns null, logs the URL, and never throws', async () => {
  const { fetchImpl, calls } = scriptedFetch({
    [URL_1600]: [new Error('fetch failed')],
    [URL_500]: [new Error('fetch failed')],
  });
  const warnings: string[] = [];
  const img = await fetchSlipImage(URL_1600, { fetchImpl, warn: (m) => warnings.push(m), ...fast });
  assert.equal(img, null);
  assert.equal(calls.length, 4); // 3 tries on the full size, 1 on the fallback
  assert.ok(warnings.some((w) => w.includes(URL_1600) && w.includes('giving up')));
  assert.ok(warnings.every((w) => w.startsWith('[packing-slip]')));
});

test('embedSlipImage embeds a fetched photo into the PDF after one failure', async () => {
  const { fetchImpl } = scriptedFetch({ [URL_1600]: [new Error('fetch failed'), JPEG] });
  const pdf = await PDFDocument.create();
  const embedded = await embedSlipImage(pdf, URL_1600, { fetchImpl, warn: () => {}, ...fast });
  assert.ok(embedded);
  assert.equal(embedded.width, 12);
  assert.equal(embedded.height, 16);
});

test('embedSlipImage returns null instead of throwing on junk bytes', async () => {
  const { fetchImpl } = scriptedFetch({ [URL_1600]: [Buffer.from('not an image')], [URL_500]: [Buffer.from('still not')] });
  const pdf = await PDFDocument.create();
  assert.equal(await embedSlipImage(pdf, URL_1600, { fetchImpl, warn: () => {}, ...fast }), null);
});
