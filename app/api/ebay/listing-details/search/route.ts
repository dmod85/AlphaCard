import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/app/lib/supabase-admin';
import { searchListingSpecifics } from '@/app/lib/listing-details-search';
import { hasValueFilters, parseValueFilters } from '@/app/lib/listing-value-filters';

/**
 * GET /api/ebay/listing-details/search?filters={"Set":["Prizm"]}&page=1&pageSize=200
 * Cached specifics (plus watchers, description/title-lock/hidden flags) for
 * only the listings matching the filters. Values within a column are OR'd,
 * columns are AND'd, all matched in Postgres. Paged with range + exact count.
 * Read-only: no eBay calls and no writes, unlike /api/ebay/listing-details.
 */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const filters = parseValueFilters(searchParams.get('filters'));
    if (!hasValueFilters(filters)) {
      return NextResponse.json({ error: 'filters is required' }, { status: 400 });
    }
    const body = await searchListingSpecifics(supabaseAdmin, {
      filters,
      page: Number(searchParams.get('page') || 1),
      pageSize: Number(searchParams.get('pageSize') || 0),
    });
    return NextResponse.json(body);
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Search failed' }, { status: 500 });
  }
}
