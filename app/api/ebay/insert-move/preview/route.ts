import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/app/lib/supabase-admin';
import { classifyInsertMove, summarizeGroups, type InsertKind, type Spec } from '@/app/lib/insert-move';
// Same live-listing source the Listing Details page loads from (GetSellerList, 200 per page).
import { GET as getActiveListings } from '../../active-listings/route';

export const maxDuration = 60;

/**
 * GET /api/ebay/insert-move/preview?page=N&asOf=ISO
 * Read-only. One page of live listings -> grouped from the Supabase specifics cache (no GetItem
 * calls, nothing written). The real run re-groups every listing on fresh eBay data.
 */
export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const page = parseInt(searchParams.get('page') || '1', 10);
  const asOf = searchParams.get('asOf') || new Date().toISOString();

  const live = await getActiveListings(
    new NextRequest(`http://internal/api/ebay/active-listings?page=${page}&asOf=${encodeURIComponent(asOf)}`)
  );
  const data = (await live.json()) as { listings?: { itemId: string }[]; totalPages?: number; total?: number; error?: string };
  if (!live.ok || data.error) {
    return NextResponse.json({ error: data.error || 'Failed to load live listings' }, { status: live.status || 500 });
  }

  const ids = (data.listings ?? []).map((l) => l.itemId);
  const cached = new Map<string, Spec[]>();
  for (let i = 0; i < ids.length; i += 100) {
    const { data: rows, error } = await supabaseAdmin
      .from('ebay_item_specifics')
      .select('item_id, specifics')
      .in('item_id', ids.slice(i, i + 100));
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    for (const r of rows ?? []) cached.set(r.item_id as string, r.specifics as Spec[]);
  }

  const kinds: InsertKind[] = [];
  const candidates: { itemId: string; group: 'insert_only' | 'duplicate' }[] = [];
  let uncached = 0;
  for (const id of ids) {
    const specs = cached.get(id);
    if (!Array.isArray(specs)) {
      uncached += 1;
      continue;
    }
    const c = classifyInsertMove(specs);
    kinds.push(c.kind);
    if (c.kind === 'insert_only' || c.kind === 'duplicate') candidates.push({ itemId: id, group: c.kind });
  }

  return NextResponse.json({
    page,
    totalPages: data.totalPages ?? 1,
    liveOnPage: ids.length,
    uncached,
    counts: summarizeGroups(kinds),
    candidates,
  });
}
