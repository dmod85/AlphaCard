import type { PDFDocument, PDFImage } from 'pdf-lib';

// Product photo for the packing slip.
//
// The slip used to fetch the photo once, with no timeout, and drop it silently
// on any problem. One slow or failed request printed a slip with no photo and
// left nothing in the logs. This retries, bounds each request, reads the real
// file type from the bytes, falls back to eBay's smaller size, and logs why.

export type SlipImageKind = 'jpg' | 'png';

export type SlipImageOptions = {
  fetchImpl?: typeof fetch;
  /** Tries on the original URL (default 3). The fallback size gets one try. */
  attempts?: number;
  /** Per-request limit (default 8000 ms). */
  timeoutMs?: number;
  /** Wait before retry n is delayMs * n (default 750 ms). */
  delayMs?: number;
  warn?: (message: string) => void;
};

/** JPEG and PNG are the only formats pdf-lib can embed. */
export function sniffImageType(bytes: Uint8Array): SlipImageKind | 'webp' | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) return 'webp';
  return null;
}

/** eBay serves the same picture at /s-l500.jpg; smaller, always a JPEG. */
function fallbackUrl(url: string): string | null {
  const next = url.replace(/\/s-l\d+\.(jpg|jpeg|png|webp)(\?.*)?$/i, '/s-l500.jpg');
  return next === url ? null : next;
}

class PermanentError extends Error {}

async function fetchOnce(url: string, fetchImpl: typeof fetch, timeoutMs: number) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { signal: controller.signal });
    if (!res.ok) {
      const msg = `HTTP ${res.status}`;
      // 408/429 and 5xx can clear up; other 4xx will not.
      if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) throw new PermanentError(msg);
      throw new Error(msg);
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    const kind = sniffImageType(bytes);
    if (kind !== 'jpg' && kind !== 'png') throw new PermanentError(`unsupported image type${kind ? ` (${kind})` : ''}`);
    return { bytes, kind };
  } catch (err: any) {
    if (err instanceof PermanentError) throw err;
    throw new Error(controller.signal.aborted ? `timed out after ${timeoutMs} ms` : err?.message || String(err));
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchSlipImage(
  url: string | null | undefined,
  options: SlipImageOptions = {}
): Promise<{ bytes: Uint8Array; kind: SlipImageKind } | null> {
  if (!url) return null;
  const {
    fetchImpl = fetch,
    attempts = 3,
    timeoutMs = 8000,
    delayMs = 750,
    warn = (m: string) => console.warn(m),
  } = options;

  const fallback = fallbackUrl(url);
  const plan: Array<{ url: string; tries: number }> = [{ url, tries: attempts }];
  if (fallback) plan.push({ url: fallback, tries: 1 });

  let lastError = 'unknown error';
  for (const step of plan) {
    for (let attempt = 1; attempt <= step.tries; attempt++) {
      try {
        return await fetchOnce(step.url, fetchImpl, timeoutMs);
      } catch (err: any) {
        lastError = err?.message || String(err);
        warn(`[packing-slip] photo fetch failed (${step.url}, try ${attempt}/${step.tries}): ${lastError}`);
        if (err instanceof PermanentError) break; // retrying the same URL cannot help
        if (attempt < step.tries && delayMs > 0) await new Promise((r) => setTimeout(r, delayMs * attempt));
      }
    }
  }
  warn(`[packing-slip] giving up on the photo, slip prints without it (${url}): ${lastError}`);
  return null;
}

/** Fetch (with retries) and embed. Returns null, never throws, if the photo cannot be used. */
export async function embedSlipImage(
  pdfDoc: PDFDocument,
  url: string | null | undefined,
  options: SlipImageOptions = {}
): Promise<PDFImage | null> {
  const warn = options.warn ?? ((m: string) => console.warn(m));
  const img = await fetchSlipImage(url, { ...options, warn });
  if (!img) return null;
  try {
    return img.kind === 'png' ? await pdfDoc.embedPng(img.bytes) : await pdfDoc.embedJpg(img.bytes);
  } catch (err: any) {
    warn(`[packing-slip] could not embed the photo (${url}): ${err?.message || err}`);
    return null;
  }
}
