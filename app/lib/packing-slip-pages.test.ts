// A long packing slip must flow onto extra pages instead of running off the bottom of the single
// 5 x 8.5 in slip page, and a short slip must come out exactly as it always did.
// Synthetic data only. 'server-only' is stubbed so the generator can run under tsx --test.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { PDFDocument, PDFPage } from 'pdf-lib';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const serverOnlyPath = require.resolve('server-only');
require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} } as unknown as NodeJS.Module;

const SLIP_H = 8.5 * 72;
const GOLDEN = path.join(__dirname, 'fixtures', 'short-slip-ops.json');

type Op = { page: number; op: string; args: (string | number)[] };

/** Records every draw call the generator makes, with the slip page it went to. */
function recordOps() {
  const ops: Op[] = [];
  const pageIds = new Map<unknown, number>();
  const proto = PDFPage.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  const originals: Record<string, (...a: unknown[]) => unknown> = {};
  const r = (n: unknown): any => (typeof n === 'number' ? Math.round(n * 100) / 100 : n);
  const pick: Record<string, (o: any) => (string | number)[]> = {
    drawText: () => [],
    drawLine: (o) => [r(o.start.x), r(o.start.y), r(o.end.x), r(o.end.y), r(o.thickness)],
    drawRectangle: (o) => [r(o.x), r(o.y), r(o.width), r(o.height)],
    drawImage: (o) => [r(o.x), r(o.y), r(o.width), r(o.height)],
    drawCircle: (o) => [r(o.x), r(o.y), r(o.size)],
    drawSvgPath: (o) => [r(o.x), r(o.y)],
    drawPage: (o) => [r(o.x), r(o.y), r(o.xScale), r(o.yScale)],
  };
  for (const name of Object.keys(pick)) {
    originals[name] = proto[name];
    proto[name] = function (this: PDFPage, ...a: unknown[]) {
      if (!pageIds.has(this)) pageIds.set(this, pageIds.size);
      const first = a[0];
      const o = a[1] as any; // options for drawText/drawSvgPath/drawImage/drawPage; first arg is the options for the rest
      let args: (string | number)[];
      if (name === 'drawText') args = [String(first), r(o.x), r(o.y), r(o.size)];
      else if (name === 'drawSvgPath') args = [String(first).slice(0, 12), ...pick[name](o)];
      else if (name === 'drawImage' || name === 'drawPage') args = pick[name](o);
      else args = pick[name](first);
      ops.push({ page: pageIds.get(this)!, op: name, args });
      return originals[name].apply(this, a);
    };
  }
  return {
    ops,
    restore() {
      for (const name of Object.keys(originals)) proto[name] = originals[name];
    },
  };
}

function order(itemCount: number, extra: Record<string, unknown> = {}) {
  return {
    orderNumber: '99-99999-99999',
    salesRecordNumber: '12345',
    saleDate: '2026-12-01T15:00:00Z',
    buyer: 'synthetic_buyer',
    shipTo: { name: 'Pat Example', street1: '123 Sample Street', street2: null, city: 'Springfield', state: 'IL', zip: '62701', country: 'US' },
    shippingService: null,
    subtotal: 10 * itemCount,
    shippingCost: 4.5,
    tax: 0.8,
    total: 10 * itemCount + 5.3,
    storeName: 'Synthetic Card Shop',
    storeUrl: 'https://example.com/store',
    items: Array.from({ length: itemCount }, (_, i) => ({
      title: `Synthetic Sample Card ${i + 1} Rookie Refractor Parallel Numbered ${i + 1}/99 Mint`,
      sku: null,
      ebayItemId: null,
      quantity: 1,
      soldFor: 10,
      pictureUrl: null,
    })),
    ...extra,
  };
}

async function generate(o: ReturnType<typeof order>) {
  const { generatePackingSlipPdf } = await import('./packing-slip');
  const rec = recordOps();
  try {
    const bytes = await generatePackingSlipPdf(o as never);
    const doc = await PDFDocument.load(bytes);
    return { ops: rec.ops, pdfPages: doc.getPageCount(), slipPages: new Set(rec.ops.filter((x) => x.op === 'drawText').map((x) => x.page)).size };
  } finally {
    rec.restore();
  }
}

test('a 40-item slip continues onto extra pages and prints one PDF page per slip page', async () => {
  const { ops, pdfPages } = await generate(order(40));
  assert.ok(pdfPages >= 3, `expected 3+ pages for 40 items, got ${pdfPages}`);
  const slipDrawPages = new Set(ops.filter((x) => x.op === 'drawPage').map((x) => x.page));
  assert.equal(slipDrawPages.size, pdfPages, 'every slip page must be placed on its own sheet');
});

test('nothing in a 40-item slip is lost: every item, the totals and the order number land inside a page', async () => {
  const { ops } = await generate(order(40));
  const texts = ops.filter((x) => x.op === 'drawText');
  for (let i = 1; i <= 40; i++) {
    assert.ok(texts.some((t) => String(t.args[0]).includes(`Card ${i} `)), `item ${i} is missing`);
  }
  assert.ok(texts.some((t) => t.args[0] === '$405.30'), 'grand total missing');
  const clipped = texts.filter((t) => (t.args[2] as number) < 0 || (t.args[2] as number) > SLIP_H);
  assert.equal(clipped.length, 0, `${clipped.length} text runs fall outside the page, e.g. ${JSON.stringify(clipped[0])}`);
  assert.ok(texts.some((t) => t.args[0] === '99-99999-99999'), 'order number missing');
});

test('continuation pages repeat the order number and say Page X of Y', async () => {
  const { ops, pdfPages } = await generate(order(40));
  const texts = ops.filter((x) => x.op === 'drawText').map((x) => String(x.args[0]));
  for (let p = 1; p <= pdfPages; p++) assert.ok(texts.includes(`Page ${p} of ${pdfPages}`), `missing Page ${p} of ${pdfPages}`);
  assert.ok(texts.filter((t) => t.includes('99-99999-99999')).length >= pdfPages, 'order number should appear on every page');
});

test('a short slip is one page, with no page counter', async () => {
  const { pdfPages, ops } = await generate(order(3));
  assert.equal(pdfPages, 1);
  assert.ok(!ops.some((x) => x.op === 'drawText' && /^Page \d+ of \d+$/.test(String(x.args[0]))));
});

test('a short slip is drawn exactly as before (golden draw-call list from master)', async () => {
  const { ops } = await generate(order(3, { repeatBuyerOrders: 3 }));
  if (process.env.UPDATE_GOLDEN === '1') {
    fs.mkdirSync(path.dirname(GOLDEN), { recursive: true });
    fs.writeFileSync(GOLDEN, JSON.stringify(ops, null, 1) + '\n');
  }
  const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
  assert.deepEqual(ops, golden);
});

test('a title that needs more than 2 lines is not cut off', async () => {
  const long = Array.from({ length: 14 }, (_, i) => `Longword${i}`).join(' ');
  const o = order(1);
  o.items[0].title = long;
  const { ops } = await generate(o);
  const text = ops.filter((x) => x.op === 'drawText').map((x) => String(x.args[0])).join(' ');
  assert.ok(text.includes('Longword13'), 'the end of a long title was dropped');
});
