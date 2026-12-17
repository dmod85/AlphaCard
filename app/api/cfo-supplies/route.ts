import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/app/lib/supabase-admin';
import { CFO_SUPPLY_CATEGORIES, type CfoSupplyCategory } from '@/app/lib/cfo-ledger';

function isSupplyCategory(v: unknown): v is CfoSupplyCategory {
  return typeof v === 'string' && (CFO_SUPPLY_CATEGORIES as readonly string[]).includes(v);
}

function sanitizeSupply(raw: Record<string, any>) {
  const out: Record<string, unknown> = {};
  if (raw.purchase_date !== undefined) {
    out.purchase_date = raw.purchase_date || new Date().toISOString().slice(0, 10);
  }
  if (raw.category !== undefined) {
    if (!isSupplyCategory(raw.category)) {
      throw new Error(`Invalid category: ${raw.category}`);
    }
    out.category = raw.category;
  }
  if (raw.item_description !== undefined) {
    const desc = String(raw.item_description || '').trim();
    if (!desc) throw new Error('Item description is required');
    out.item_description = desc;
  }
  if (raw.vendor !== undefined) out.vendor = String(raw.vendor || '').trim() || null;
  if (raw.qty !== undefined) out.qty = Math.max(parseFloat(raw.qty) || 0, 0);
  if (raw.unit_cost !== undefined) out.unit_cost = Math.max(parseFloat(raw.unit_cost) || 0, 0);
  if (raw.notes !== undefined) out.notes = String(raw.notes || '').trim() || null;
  return out;
}

export async function GET() {
  try {
    const { data, error } = await supabaseAdmin
      .from('cfo_supplies')
      .select('*')
      .order('purchase_date', { ascending: false })
      .order('created_at', { ascending: false });
    if (error) throw error;
    return NextResponse.json({ supplies: data ?? [] });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const row = sanitizeSupply({
      purchase_date: body.purchase_date || new Date().toISOString().slice(0, 10),
      category: body.category,
      item_description: body.item_description,
      vendor: body.vendor,
      qty: body.qty ?? 1,
      unit_cost: body.unit_cost ?? 0,
      notes: body.notes,
    });
    if (!row.category) return NextResponse.json({ error: 'category required' }, { status: 400 });
    if (!row.item_description) {
      return NextResponse.json({ error: 'item_description required' }, { status: 400 });
    }

    const { data, error } = await supabaseAdmin
      .from('cfo_supplies')
      .insert(row)
      .select()
      .single();
    if (error) throw error;
    return NextResponse.json({ supply: data });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const { id, ...fields } = await request.json();
    if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 });

    const { data, error } = await supabaseAdmin
      .from('cfo_supplies')
      .update(sanitizeSupply(fields))
      .eq('id', id)
      .select()
      .single();
    if (error) throw error;
    return NextResponse.json({ supply: data });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');
    if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 });

    const { error } = await supabaseAdmin.from('cfo_supplies').delete().eq('id', id);
    if (error) throw error;
    return NextResponse.json({ success: true });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
