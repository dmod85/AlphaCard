import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { PDFDocument, degrees } from 'pdf-lib';
import { describeSlipPdf, formatSlipPdfInfo } from './slip-pdf-info.mjs';

async function slipLikePdf({ rotate = 90, pageRotation = 0 } = {}) {
  const src = await PDFDocument.create();
  src.addPage([360, 612]).drawText('slip', { x: 10, y: 10 });
  const out = await PDFDocument.create();
  const [embedded] = await out.embedPdf(src, [0]);
  const page = out.addPage([612, 792]);
  if (pageRotation) page.setRotation(degrees(pageRotation));
  page.drawPage(embedded, { x: 590.4, y: 435.8, rotate: degrees(rotate), xScale: 0.93, yScale: 0.93 });
  return out.save();
}

test('describeSlipPdf reports page size, /Rotate, embedded slip box and placement angle', async () => {
  const info = await describeSlipPdf(await slipLikePdf({ rotate: 90 }));
  assert.equal(info.pages, 1);
  assert.equal(info.width, 612);
  assert.equal(info.height, 792);
  assert.equal(info.pageRotate, 0);
  assert.deepEqual(info.formBox, [0, 0, 360, 612]);
  assert.equal(info.placementDegrees, 90);
});

test('describeSlipPdf tells a different placement angle and a /Rotate entry apart', async () => {
  const minus = await describeSlipPdf(await slipLikePdf({ rotate: -90 }));
  assert.equal(minus.placementDegrees, -90);
  const flagged = await describeSlipPdf(await slipLikePdf({ rotate: 90, pageRotation: 90 }));
  assert.equal(flagged.pageRotate, 90);
});

test('formatSlipPdfInfo is one greppable log line with a short hash', async () => {
  const bytes = await slipLikePdf();
  const line = formatSlipPdfInfo('25-15502-39647', 'downloaded', bytes, await describeSlipPdf(bytes));
  assert.match(line, /^\[print-agent\] slip pdf 25-15502-39647 \(downloaded\): 612x792 pageRotate=0 placement=90deg form=0,0,360,612 bytes=\d+ sha1=[0-9a-f]{8}$/);
});

test('a multi-page slip says how many pages it sent; a one-page slip line is unchanged', async () => {
  const one = await slipLikePdf();
  const two = await PDFDocument.load(one);
  const [copy] = await two.copyPages(await PDFDocument.load(one), [0]);
  two.addPage(copy);
  const twoBytes = await two.save();
  const line = formatSlipPdfInfo('X', 'local', twoBytes, await describeSlipPdf(twoBytes));
  assert.match(line, / form=0,0,360,612 pages=2 bytes=/);
  assert.doesNotMatch(formatSlipPdfInfo('X', 'local', one, await describeSlipPdf(one)), /pages=/);
});

test('an unreadable PDF is described, not thrown', async () => {
  const info = await describeSlipPdf(Buffer.from('not a pdf'));
  assert.equal(info.error != null, true);
  assert.match(formatSlipPdfInfo('X', 'local', Buffer.from('not a pdf'), info), /unreadable/);
});

// The slip generator must place the slip the same way for every order, whatever it
// contains. This runs the real generator (it needs the react-server condition).
test('generatePackingSlipPdf uses one page geometry and one placement for every slip', () => {
  const probe = `
    const slipModule = await import('./app/lib/packing-slip.ts');
    const generatePackingSlipPdf = slipModule.generatePackingSlipPdf ?? slipModule.default?.generatePackingSlipPdf;
    const { describeSlipPdf } = await import('./scripts/slip-pdf-info.mjs');
    const jpeg = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');
    globalThis.fetch = async () => new Response(new Uint8Array(jpeg), { status: 200 });
    const base = { orderNumber: '1', salesRecordNumber: '1', saleDate: '2026-12-07T00:55:48Z', buyer: null,
      shipTo: { name: 'A B', street1: '1 St', street2: null, city: 'X', state: 'GA', zip: '30096', country: 'US' },
      shippingService: null, subtotal: 1, shippingCost: 0, tax: 0, total: 1, repeatBuyerOrders: null };
    const item = (n, pic) => ({ title: 'Card ' + n, sku: null, ebayItemId: String(n), quantity: 1, soldFor: 1, pictureUrl: pic });
    const variants = [
      { ...base, storeName: 'Packing Slip', storeUrl: null, items: [item(1, null)] },
      { ...base, storeName: 'Shop', storeUrl: 'https://example.com', items: [item(1, 'https://i.ebayimg.com/a/s-l1600.jpg')] },
      { ...base, storeName: 'Shop', storeUrl: 'https://example.com', repeatBuyerOrders: 3, items: [item(1, 'https://i.ebayimg.com/a/s-l1600.jpg'), item(2, null)] },
    ];
    const out = [];
    for (const v of variants) out.push(await describeSlipPdf(await generatePackingSlipPdf(v)));
    console.log('PROBE' + JSON.stringify(out));
  `;
  const run = spawnSync(process.execPath, ['--conditions=react-server', '--import', 'tsx', '--input-type=module', '-e', probe], {
    cwd: new URL('..', import.meta.url).pathname,
    encoding: 'utf8',
    timeout: 60000,
  });
  const line = (run.stdout || '').split('\n').find((l) => l.startsWith('PROBE'));
  assert.ok(line, `probe produced no result: ${run.stderr}`);
  const infos = JSON.parse(line.slice(5));
  assert.equal(infos.length, 3);
  for (const info of infos) {
    assert.equal(info.pages, 1);
    assert.equal(info.width, 612);
    assert.equal(info.height, 792);
    assert.equal(info.pageRotate, 0);
    assert.deepEqual(info.formBox, [0, 0, 360, 612]);
    assert.equal(info.placementDegrees, 90);
  }
  // Same translation for every variant: the slip never shifts with its content.
  assert.equal(new Set(infos.map((i) => i.placementMatrix)).size, 1);
});
