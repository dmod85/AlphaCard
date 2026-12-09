// Runs the Python unit tests for scripts/bt-send.py as part of `npm test`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

test('bt-send.py: connect retries, 4 KB chunked send, drain before a single close, exit codes', () => {
    const result = spawnSync('python3', [path.join(here, 'bt-send.test.py')], { encoding: 'utf8' });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stderr, /\nOK\s*$/);
});
