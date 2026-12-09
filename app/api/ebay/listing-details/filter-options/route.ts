import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/app/lib/supabase-admin';
import { loadFilterOptions } from '@/app/lib/listing-details-search';

// Distinct values change only when listings are revised or added, so a short
// per-instance cache keeps repeated page opens from re-reading the table.
const CACHE_TTL_MS = 10 * 60 * 1000;
let cache: { at: number; body: { options: Record<string, string[]>; rowsScanned: number } } | null = null;

/**
 * GET /api/ebay/listing-details/filter-options
 * Distinct values for the Listing Details filter columns (Sport, Player/Athlete,
 * Team, Manufacturer, Set, Parallel/Variety, Insert Set), read from the cached
 * specifics in ebay_item_specifics. Read-only. The page calls this once, the
 * first time a filter dropdown opens, and keeps the result for the session.
 */
export async function GET() {
  try {
    if (cache && Date.now() - cache.at < CACHE_TTL_MS) {
      return NextResponse.json({ ...cache.body, cached: true });
    }
    const body = await loadFilterOptions(supabaseAdmin);
    cache = { at: Date.now(), body };
    return NextResponse.json({ ...body, cached: false });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to load filter options' }, { status: 500 });
  }
}
