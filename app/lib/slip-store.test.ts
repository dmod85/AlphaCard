import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import {
  DEFAULT_STORE_NAME,
  DEFAULT_STORE_URL,
  resolveStoreBranding,
} from './slip-store';

test('shared defaults are GaleForce Cards and the public eBay store URL', () => {
  assert.equal(DEFAULT_STORE_NAME, 'GaleForce Cards');
  assert.equal(DEFAULT_STORE_URL, 'https://www.ebay.com/str/galeforcecards');
});

test('with no env and no arguments, the Pi path gets the store name and QR target', () => {
  const store = resolveStoreBranding();
  assert.equal(store.storeName, 'GaleForce Cards');
  assert.equal(store.storeUrl, 'https://www.ebay.com/str/galeforcecards');
});

test('blank or missing values fall back to the same defaults', () => {
  assert.deepEqual(resolveStoreBranding({}), resolveStoreBranding());
  assert.deepEqual(resolveStoreBranding({ storeName: null, storeUrl: null }), resolveStoreBranding());
  assert.deepEqual(resolveStoreBranding({ storeName: '  ', storeUrl: '' }), resolveStoreBranding());
  assert.deepEqual(resolveStoreBranding({ storeName: undefined, storeUrl: undefined }), resolveStoreBranding());
});

test('env still overrides either field independently', () => {
  assert.deepEqual(
    resolveStoreBranding({ storeName: 'Other Shop', storeUrl: 'https://example.com/store' }),
    { storeName: 'Other Shop', storeUrl: 'https://example.com/store' },
  );
  assert.equal(resolveStoreBranding({ storeName: 'Other Shop', storeUrl: null }).storeName, 'Other Shop');
  assert.equal(resolveStoreBranding({ storeName: 'Other Shop', storeUrl: null }).storeUrl, DEFAULT_STORE_URL);
  assert.equal(resolveStoreBranding({ storeName: '  ', storeUrl: 'https://example.com/store' }).storeName, DEFAULT_STORE_NAME);
  assert.equal(resolveStoreBranding({ storeName: '  ', storeUrl: 'https://example.com/store' }).storeUrl, 'https://example.com/store');
});

test('website-path values (STORE_NAME and STORE_URL set) are passed through unchanged', () => {
  // Production website slips print "GaleForceCards" (no space) from env, and a QR
  // for https://www.ebay.com/str/galeforcecards, decoded from the 8:00 PM ET
  // reprint of order 25-15502-39647.
  const website = resolveStoreBranding({
    storeName: 'GaleForceCards',
    storeUrl: 'https://www.ebay.com/str/galeforcecards',
  });
  assert.equal(website.storeName, 'GaleForceCards');
  assert.equal(website.storeUrl, 'https://www.ebay.com/str/galeforcecards');
});

test('overrides are trimmed', () => {
  assert.deepEqual(
    resolveStoreBranding({ storeName: '  GaleForceCards  ', storeUrl: '  https://www.ebay.com/str/galeforcecards  ' }),
    { storeName: 'GaleForceCards', storeUrl: 'https://www.ebay.com/str/galeforcecards' },
  );
});

test('a generated Pi-path slip (no env) includes the store name and a QR image', () => {
  const probe = `
    const slipModule = await import('./app/lib/packing-slip.ts');
    const generatePackingSlipPdf = slipModule.generatePackingSlipPdf ?? slipModule.default?.generatePackingSlipPdf;
    const storeModule = await import('./app/lib/slip-store.ts');
    const resolveStoreBranding = storeModule.resolveStoreBranding ?? storeModule.default?.resolveStoreBranding;
    const { PDFDocument } = await import('pdf-lib');
    const store = resolveStoreBranding();
    const pdf = await generatePackingSlipPdf({
      orderNumber: '25-15502-39647', salesRecordNumber: '1753', saleDate: '2026-12-07T00:55:48Z',
      buyer: null,
      shipTo: { name: 'A B', street1: '1 St', street2: null, city: 'X', state: 'GA', zip: '30096', country: 'US' },
      shippingService: null, subtotal: 20, shippingCost: 0, tax: 1.2, total: 21.2,
      items: [{ title: 'Card', sku: null, ebayItemId: '1', quantity: 1, soldFor: 20, pictureUrl: null }],
      repeatBuyerOrders: null,
      ...store,
    });
    const { PDFName, PDFDict } = await import('pdf-lib');
    const doc = await PDFDocument.load(pdf);
    const sizes = [];
    function walk(node) {
      const res = node.Resources?.() ?? (node.dict?.get(PDFName.of('Resources')) && doc.context.lookup(node.dict.get(PDFName.of('Resources'))));
      const xo = res?.get?.(PDFName.of('XObject'));
      if (!(xo instanceof PDFDict)) return;
      for (const [, ref] of xo.entries()) {
        const obj = doc.context.lookup(ref);
        const d = obj.dict ?? obj;
        const subtype = d.get?.(PDFName.of('Subtype'))?.toString();
        const w = d.get?.(PDFName.of('Width'));
        const h = d.get?.(PDFName.of('Height'));
        if (w && h) sizes.push([Number(w.toString()), Number(h.toString())]);
        if (subtype === '/Form') walk(obj);
      }
    }
    walk(doc.getPage(0).node);
    console.log('PROBE' + JSON.stringify({ store, byteLength: pdf.length, imageSizes: sizes }));
  `;
  const run = spawnSync(process.execPath, ['--conditions=react-server', '--import', 'tsx', '--input-type=module', '-e', probe], {
    cwd: new URL('../..', import.meta.url).pathname,
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, STORE_NAME: '', STORE_URL: '' },
  });
  const line = (run.stdout || '').split('\n').find((l) => l.startsWith('PROBE'));
  assert.ok(line, `probe produced no result (status ${run.status}): stdout=${run.stdout} stderr=${run.stderr}`);
  const out = JSON.parse(line.slice(5));
  assert.equal(out.store.storeName, 'GaleForce Cards');
  assert.equal(out.store.storeUrl, 'https://www.ebay.com/str/galeforcecards');
  // Logo (png) + QR (200x200 png). No product photo in this fixture.
  assert.ok(out.imageSizes.some((s: number[]) => s[0] === 200 && s[1] === 200), `expected a 200x200 QR, got ${JSON.stringify(out.imageSizes)}`);
});
