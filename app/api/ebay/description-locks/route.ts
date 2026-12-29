import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/app/lib/supabase-admin';
import { normalizeItemIds, setListingsDescriptionOk } from '@/app/lib/description-lock';

/**
 * POST /api/ebay/description-locks
 * Body: { itemId?: string, itemIds?: string[], locked?: boolean, descriptionOk?: boolean }
 *
 * Excludes (locked / descriptionOk = true) or re-includes (false) one or more
 * listings from Description Check template overwrites using the existing
 * `ebay_item_specifics.description_ok` column (no schema migration required).
 */
export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as {
      itemId?: string;
      itemIds?: string[];
      locked?: boolean;
      descriptionOk?: boolean;
    };

    const ids = normalizeItemIds({ itemId: body.itemId, itemIds: body.itemIds });
    if (ids.length === 0) {
      return NextResponse.json({ error: 'itemId or itemIds is required' }, { status: 400 });
    }

    const flag =
      typeof body.descriptionOk === 'boolean'
        ? body.descriptionOk
        : typeof body.locked === 'boolean'
          ? body.locked
          : undefined;

    if (typeof flag !== 'boolean') {
      return NextResponse.json({ error: 'locked (boolean) is required' }, { status: 400 });
    }

    const { updatedIds } = await setListingsDescriptionOk(supabaseAdmin, ids, flag);
    return NextResponse.json({ success: true, updatedIds, descriptionOk: flag });
  } catch (err: any) {
    return NextResponse.json(
      { error: err.message || 'Failed to update description lock' },
      { status: 500 }
    );
  }
}
