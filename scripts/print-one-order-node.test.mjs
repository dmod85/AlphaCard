import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const script = join(repoRoot, 'scripts/print-one-order.mjs');

function staticImports(source) {
  return [...source.matchAll(/^(?:import\s|export\s).*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
}

test('print-one-order.mjs does not statically import a .ts file (plain node cannot load it)', () => {
  const source = readFileSync(script, 'utf8');
  const tsImports = staticImports(source).filter((s) => s.endsWith('.ts'));
  assert.deepEqual(tsImports, []);
});

test('plain node can load print-one-order.mjs without a TypeScript or typeless-package error', () => {
  const run = spawnSync(process.execPath, [script], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, // do not invent env; Usage should be reached
    },
  });
  const out = `${run.stdout || ''}\n${run.stderr || ''}`;
  assert.doesNotMatch(out, /MODULE_TYPELESS_PACKAGE_JSON/);
  assert.doesNotMatch(out, /ERR_UNKNOWN_FILE_EXTENSION/);
  assert.doesNotMatch(out, /does not provide an export named/);
  assert.doesNotMatch(out, /Unknown file extension "\.ts"/);
  assert.match(out, /Usage: npm run print-order/);
  assert.equal(run.status, 1);
});

test('the shared defaults module loads under plain node and keeps the store name and QR target', async () => {
  const { DEFAULT_STORE_NAME, DEFAULT_STORE_URL, resolveStoreBranding } = await import('../app/lib/slip-store-defaults.mjs');
  assert.equal(DEFAULT_STORE_NAME, 'GaleForce Cards');
  assert.equal(DEFAULT_STORE_URL, 'https://www.ebay.com/str/galeforcecards');
  assert.deepEqual(resolveStoreBranding(), {
    storeName: 'GaleForce Cards',
    storeUrl: 'https://www.ebay.com/str/galeforcecards',
  });
  assert.equal(
    resolveStoreBranding({ storeName: 'Other', storeUrl: 'https://example.com' }).storeName,
    'Other',
  );
});
