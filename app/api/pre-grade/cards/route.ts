import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/app/lib/supabase-admin';
import { LIST_COLUMNS, TABLE, fromRow, isUuid, summarizeRow, validateSaveBody } from '@/app/lib/pre-grade-saved';

// Saved pre-grade cards (drafts and finals). Data only: no photos are accepted or stored.
//   GET                 -> { cards: SavedCardSummary[] }
//   GET ?id=<uuid>      -> { card: SavedCardState }
//   POST   <state>      -> create  -> { card }
//   PATCH  <state + id> -> update  -> { card }
//   DELETE ?id=<uuid>   -> { ok: true }

function dbError(err: { message?: string; code?: string } | null | undefined) {
    const msg = String(err?.message ?? 'Database error');
    // 42P01 / PGRST205: table missing (migration not applied yet)
    if (err?.code === '42P01' || err?.code === 'PGRST205' || /pre_grade_cards/.test(msg) && /does not exist|not find/i.test(msg)) {
        return NextResponse.json({ error: 'Saved cards are not set up yet: the pre_grade_cards migration has not been applied.', code: 'not_migrated' }, { status: 503 });
    }
    return NextResponse.json({ error: msg }, { status: 500 });
}

export async function GET(request: NextRequest) {
    const id = new URL(request.url).searchParams.get('id');
    if (id !== null) {
        if (!isUuid(id)) return NextResponse.json({ error: 'Bad card id' }, { status: 400 });
        const { data, error } = await supabaseAdmin.from(TABLE).select('*').eq('id', id).maybeSingle();
        if (error) return dbError(error);
        if (!data) return NextResponse.json({ error: 'Card not found' }, { status: 404 });
        return NextResponse.json({ card: fromRow(data) });
    }
    const { data, error } = await supabaseAdmin.from(TABLE).select(LIST_COLUMNS).order('updated_at', { ascending: false }).limit(200);
    if (error) return dbError(error);
    return NextResponse.json({ cards: (data ?? []).map(r => summarizeRow(r as Record<string, unknown>)) });
}

async function readBody(request: NextRequest): Promise<unknown> {
    try { return await request.json(); } catch { return null; }
}

export async function POST(request: NextRequest) {
    const v = validateSaveBody(await readBody(request));
    if (!v.ok) return NextResponse.json({ error: v.error }, { status: 400 });
    if (v.id) return NextResponse.json({ error: 'Use PATCH to update an existing card' }, { status: 400 });
    const { data, error } = await supabaseAdmin.from(TABLE).insert(v.row).select('*').single();
    if (error) return dbError(error);
    return NextResponse.json({ card: fromRow(data) });
}

export async function PATCH(request: NextRequest) {
    const v = validateSaveBody(await readBody(request));
    if (!v.ok) return NextResponse.json({ error: v.error }, { status: 400 });
    if (!v.id) return NextResponse.json({ error: 'id required' }, { status: 400 });
    const { data, error } = await supabaseAdmin.from(TABLE).update(v.row).eq('id', v.id).select('*').maybeSingle();
    if (error) return dbError(error);
    if (!data) return NextResponse.json({ error: 'Card not found' }, { status: 404 });
    return NextResponse.json({ card: fromRow(data) });
}

export async function DELETE(request: NextRequest) {
    const id = new URL(request.url).searchParams.get('id');
    if (!isUuid(id)) return NextResponse.json({ error: 'Bad card id' }, { status: 400 });
    const { error } = await supabaseAdmin.from(TABLE).delete().eq('id', id);
    if (error) return dbError(error);
    return NextResponse.json({ ok: true });
}
