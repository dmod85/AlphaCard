// Helpers for Supabase REST errors that are really gateway/edge failures.
// When Cloudflare in front of Supabase answers with an HTML error page
// (522 connection timed out, 524, 502/503/504), postgrest-js cannot parse it
// as JSON and puts the whole HTML body in error.message. These helpers turn
// that into a short "HTTP 522 from <host>" and say whether it is worth retrying.

const TRANSIENT_NETWORK = /fetch failed|network|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up|upstream request timeout|timed out|UND_ERR/i;

export function supabaseHost(supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL) {
  try {
    return new URL(String(supabaseUrl || '')).host || 'Supabase';
  } catch {
    return 'Supabase';
  }
}

function looksLikeHtml(text) {
  return /^\s*<(!doctype\s+html|html\b|!--\[if)/i.test(text) || /<html[\s>]/i.test(text);
}

/** Status from the response, or from a Cloudflare page's "Error code NNN" text. */
export function supabaseErrorStatus(error, status) {
  const code = Number(status);
  if (Number.isFinite(code) && code >= 400) return code;
  const text = String(error?.message ?? error ?? '');
  const m = text.match(/error\s*code\s*(\d{3})/i) || text.match(/\b(5\d\d):\s/);
  return m ? Number(m[1]) : null;
}

/** Short, log-safe description. HTML bodies become "HTTP 522 from <host> (HTML error page)". */
export function describeSupabaseError(error, status, supabaseUrl) {
  const text = String(error?.message ?? error ?? '').trim();
  const code = supabaseErrorStatus(error, status);
  const host = supabaseHost(supabaseUrl);
  if (looksLikeHtml(text)) {
    return `${code ? `HTTP ${code}` : 'Non-JSON response'} from ${host} (HTML error page)`;
  }
  const short = text.length > 300 ? `${text.slice(0, 300)}…` : text;
  return code && code >= 500 && !short.includes(String(code)) ? `HTTP ${code} from ${host}: ${short}` : short;
}

/** True for gateway/edge/network failures that usually clear on their own. */
export function isTransientSupabaseError(error, status) {
  const code = supabaseErrorStatus(error, status);
  if (code && (code === 408 || code === 429 || code >= 500)) return true;
  const text = String(error?.message ?? error ?? '');
  if (looksLikeHtml(text)) return true;
  if (/^\s*upstream connect error|disconnect\/reset before headers/i.test(text)) return true;
  return TRANSIENT_NETWORK.test(text);
}

/** Build an Error whose message is short, keeping status/transient for retry decisions. */
export function supabaseLookupError(error, status, supabaseUrl) {
  const err = new Error(describeSupabaseError(error, status, supabaseUrl));
  err.status = supabaseErrorStatus(error, status);
  err.transient = isTransientSupabaseError(error, status);
  return err;
}

/** Run fn; on a transient failure wait and try again. Non-transient errors throw at once. */
export async function retryTransient(fn, {
  delaysMs = [2000, 5000],
  log = console,
  label = 'order lookup',
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (!err?.transient || attempt >= delaysMs.length) throw err;
      const wait = delaysMs[attempt];
      log.error(`[label] ${label} failed: ${err.message}; retrying in ${Math.round(wait / 1000)}s (attempt ${attempt + 1}/${delaysMs.length + 1})`);
      await sleep(wait);
    }
  }
}
