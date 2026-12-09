import test from 'node:test';
import assert from 'node:assert/strict';
import {
  describeSupabaseError,
  isTransientSupabaseError,
  retryTransient,
  supabaseErrorStatus,
  supabaseLookupError,
} from './supabase-error.mjs';

const CF_522 = `<!DOCTYPE html>
<!--[if lt IE 7]> <html class="no-js ie6 oldie" lang="en-US"> <![endif]-->
<title>supabase.co | 522: Connection timed out</title>
<span class="code-label">Error code 522</span>`;
const URL_ = 'https://abcdefgh.supabase.co';

test('HTML Cloudflare page becomes a short "HTTP 522 from <host>" message', () => {
  const msg = describeSupabaseError({ message: CF_522 }, 522, URL_);
  assert.equal(msg, 'HTTP 522 from abcdefgh.supabase.co (HTML error page)');
  assert.ok(!msg.includes('<html'));
});

test('status is read from the Cloudflare page text when the status is missing', () => {
  assert.equal(supabaseErrorStatus({ message: CF_522 }, undefined), 522);
  assert.equal(describeSupabaseError({ message: CF_522 }, 0, URL_), 'HTTP 522 from abcdefgh.supabase.co (HTML error page)');
});

test('HTML without a code is still shortened', () => {
  assert.equal(describeSupabaseError({ message: '<!DOCTYPE html><html></html>' }, 200, URL_), 'Non-JSON response from abcdefgh.supabase.co (HTML error page)');
});

test('normal PostgREST JSON errors keep their message', () => {
  assert.equal(describeSupabaseError({ message: 'column ebay_sales.foo does not exist' }, 400, URL_), 'column ebay_sales.foo does not exist');
});

test('transient: 5xx, 429, HTML pages, network failures; not 4xx JSON errors', () => {
  assert.equal(isTransientSupabaseError({ message: CF_522 }, 522), true);
  assert.equal(isTransientSupabaseError({ message: 'Bad gateway' }, 502), true);
  assert.equal(isTransientSupabaseError({ message: 'Too many requests' }, 429), true);
  assert.equal(isTransientSupabaseError({ message: 'TypeError: fetch failed' }, 0), true);
  assert.equal(isTransientSupabaseError({ message: 'column ebay_sales.foo does not exist' }, 400), false);
  assert.equal(isTransientSupabaseError({ message: 'Invalid API key' }, 401), false);
});

test('retryTransient retries transient failures and then succeeds', async () => {
  let calls = 0;
  const logs = [];
  const result = await retryTransient(async () => {
    calls++;
    if (calls < 3) throw supabaseLookupError({ message: CF_522 }, 522, URL_);
    return 'ok';
  }, { sleep: async () => {}, log: { error: (m) => logs.push(m) } });
  assert.equal(result, 'ok');
  assert.equal(calls, 3);
  assert.equal(logs.length, 2);
  assert.match(logs[0], /HTTP 522 from abcdefgh\.supabase\.co \(HTML error page\); retrying in 2s \(attempt 1\/3\)/);
});

test('retryTransient gives up after the delays and rethrows the short error', async () => {
  let calls = 0;
  await assert.rejects(
    retryTransient(async () => {
      calls++;
      throw supabaseLookupError({ message: CF_522 }, 522, URL_);
    }, { sleep: async () => {}, log: { error: () => {} } }),
    (err) => err.message === 'HTTP 522 from abcdefgh.supabase.co (HTML error page)',
  );
  assert.equal(calls, 3);
});

test('retryTransient does not retry non-transient errors', async () => {
  let calls = 0;
  await assert.rejects(retryTransient(async () => {
    calls++;
    throw supabaseLookupError({ message: 'Invalid API key' }, 401, URL_);
  }, { sleep: async () => {}, log: { error: () => {} } }));
  assert.equal(calls, 1);
});
