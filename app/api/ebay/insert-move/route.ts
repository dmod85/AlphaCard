import { NextRequest, NextResponse } from 'next/server';
import { getValidToken, isOAuthToken, getEbayApiHeaders, getEbayApiUrl, clearTokenCache } from '@/app/lib/ebay-auth';
import { supabaseAdmin } from '@/app/lib/supabase-admin';
import {
  applyInsertMove,
  classifyInsertMove,
  describeInsertFields,
  verifyInsertMove,
  type MoveGroup,
  type MoveLogRow,
  type Spec,
} from '@/app/lib/insert-move';
// The same handler the Listing Details editor's Save uses (ReviseItem + cache update).
import { POST as reviseSpecifics } from '../revise-specifics/route';

export const maxDuration = 60;

function decodeXml(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

interface FreshItem {
  status: string;
  title: string;
  specifics: Spec[];
}

// Always asks eBay (never the cache). Unlike the editor's cache parser this keeps
// every <Value> of a multi-valued specific, so revising from it drops nothing.
async function getFreshItem(itemId: string, token: string): Promise<FreshItem> {
  const credentials = isOAuthToken(token)
    ? ''
    : `<RequesterCredentials><eBayAuthToken>${token}</eBayAuthToken></RequesterCredentials>`;
  const xml = `<?xml version="1.0" encoding="utf-8"?>
<GetItemRequest xmlns="urn:ebay:apis:eBLBaseComponents">
  ${credentials}
  <ItemID>${itemId}</ItemID>
  <IncludeItemSpecifics>true</IncludeItemSpecifics>
  <ErrorLanguage>en_US</ErrorLanguage>
  <WarningLevel>High</WarningLevel>
</GetItemRequest>`;
  const res = await fetch(getEbayApiUrl(), { method: 'POST', headers: getEbayApiHeaders('GetItem', token), body: xml });
  const text = await res.text();
  const ack = text.match(/<Ack>(.*?)<\/Ack>/)?.[1];
  if (ack !== 'Success' && ack !== 'Warning') {
    if (/validation of the authentication token/i.test(text)) throw new Error('EBAY_AUTH_REQUIRED');
    const msg =
      text.match(/<LongMessage>(.*?)<\/LongMessage>/)?.[1] ||
      text.match(/<ShortMessage>(.*?)<\/ShortMessage>/)?.[1] ||
      'GetItem failed';
    throw new Error(decodeXml(msg));
  }
  const status = text.match(/<ListingStatus>(.*?)<\/ListingStatus>/)?.[1] ?? 'Unknown';
  const title = decodeXml(text.match(/<Title>([\s\S]*?)<\/Title>/)?.[1] ?? '');
  const block = text.match(/<ItemSpecifics>([\s\S]*?)<\/ItemSpecifics>/)?.[1] ?? '';
  const specifics: Spec[] = [];
  const nv = /<NameValueList>([\s\S]*?)<\/NameValueList>/g;
  let m;
  while ((m = nv.exec(block)) !== null) {
    const name = decodeXml((m[1].match(/<Name>([\s\S]*?)<\/Name>/)?.[1] || '').trim());
    const values: string[] = [];
    const vr = /<Value>([\s\S]*?)<\/Value>/g;
    let v;
    while ((v = vr.exec(m[1])) !== null) {
      const val = decodeXml(v[1].trim());
      if (val) values.push(val);
    }
    if (name && values.length > 0) {
      specifics.push(values.length > 1 ? { name, value: values[0], values } : { name, value: values[0] });
    }
  }
  return { status, title, specifics };
}

async function callRevise(itemId: string, specifics: Spec[]): Promise<{ ok: boolean; error: string }> {
  // No title and no description are sent, so eBay leaves both unchanged.
  const req = new NextRequest('http://internal/api/ebay/revise-specifics', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: [{ itemId, specifics }] }),
  });
  const res = await reviseSpecifics(req);
  const data = (await res.json()) as { results?: { success: boolean; error?: string }[]; error?: string };
  if (data.error) return { ok: false, error: data.error };
  const r = data.results?.[0];
  return r?.success ? { ok: true, error: '' } : { ok: false, error: r?.error || 'Revise failed' };
}

/**
 * POST /api/ebay/insert-move   Body: { itemId: string, verify?: boolean }
 * One listing per call (the page paces them). Fresh GetItem -> regroup -> revise with the
 * full specifics list -> optional re-read to verify. Behind the auth middleware.
 */
export async function POST(request: NextRequest) {
  const { itemId, verify } = (await request.json()) as { itemId?: string; verify?: boolean };
  if (!itemId || !/^\d+$/.test(itemId)) {
    return NextResponse.json({ error: 'itemId is required' }, { status: 400 });
  }
  const at = new Date().toISOString();
  const row = (o: Partial<MoveLogRow>): MoveLogRow => ({
    itemId,
    group: '',
    before: '',
    after: '',
    result: 'failed',
    verified: false,
    error: '',
    at,
    ...o,
  });

  try {
    const token = await getValidToken();
    const fresh = await getFreshItem(itemId, token);
    const before = describeInsertFields(fresh.specifics);

    if (fresh.status !== 'Active') {
      return NextResponse.json({ row: row({ group: 'n/a', before, result: 'skipped_ended', error: `ListingStatus=${fresh.status}` }) });
    }
    const c = classifyInsertMove(fresh.specifics);
    if (c.kind === 'differ') {
      return NextResponse.json({ row: row({ group: 'differ', before, result: 'skipped_differ' }) });
    }
    if (c.kind !== 'insert_only' && c.kind !== 'duplicate') {
      return NextResponse.json({ row: row({ group: c.kind, before, result: 'skipped_not_qualifying' }) });
    }
    const group: MoveGroup = c.kind;
    const next = applyInsertMove(fresh.specifics, group);

    const revised = await callRevise(itemId, next);
    if (!revised.ok) {
      return NextResponse.json({ row: row({ group, before, result: 'failed', error: revised.error }) });
    }

    if (!verify) {
      return NextResponse.json({ row: row({ group, before, after: describeInsertFields(next), result: 'revised' }) });
    }

    const reread = await getFreshItem(itemId, token);
    const check = verifyInsertMove(fresh.specifics, reread.specifics, group, fresh.title, reread.title);
    // Make the cache match what eBay now has (the revise path wrote what we sent).
    await supabaseAdmin
      .from('ebay_item_specifics')
      .update({ specifics: reread.specifics, updated_at: new Date().toISOString() })
      .eq('item_id', itemId);
    return NextResponse.json({
      row: row({
        group,
        before,
        after: describeInsertFields(reread.specifics),
        result: check.ok ? 'revised' : 'verify_failed',
        verified: check.ok,
        error: check.problems.join('; '),
      }),
    });
  } catch (err: any) {
    if (err.message === 'EBAY_AUTH_REQUIRED') {
      clearTokenCache();
      return NextResponse.json({ error: 'EBAY_AUTH_REQUIRED' }, { status: 401 });
    }
    return NextResponse.json({ row: row({ result: 'failed', error: err.message || 'Unexpected error' }) });
  }
}
