import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/app/lib/supabase-admin';
import { DEFAULT_PNL_SETTINGS, type PnlSettings } from '@/app/lib/pnl';
import { setSalesExcluded, withExclusionFlags } from '@/app/lib/sale-exclusions';
import { CFO_ACQ_TYPES, CFO_SUPPLY_CATEGORIES, POOL_TYPES } from '@/app/lib/cfo-ledger';

const PAGE_SIZE = 1000;

async function fetchAllRows<T = Record<string, any>>(
  table: string,
  orderColumn: string,
  select = '*'
): Promise<T[]> {
  const rows: T[] = [];
  let from = 0;

  while (true) {
    const to = from + PAGE_SIZE - 1;
    const { data, error } = await supabaseAdmin
      .from(table)
      .select(select)
      .order(orderColumn, { ascending: false })
      .range(from, to);

    if (error) throw error;
    const batch = (data ?? []) as T[];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }

  return rows;
}

async function loadPnlSettings(): Promise<PnlSettings> {
  const { data, error } = await supabaseAdmin
    .from('pnl_settings')
    .select('*')
    .eq('id', 1)
    .maybeSingle();

  if (error || !data) return DEFAULT_PNL_SETTINGS;
  return {
    id: 1,
    default_shipping_cost: Number(data.default_shipping_cost),
    default_supplies_cost: Number(data.default_supplies_cost),
    default_fee_rate: Number(data.default_fee_rate),
    default_processing_fee: Number(data.default_processing_fee),
    default_ad_rate: Number(data.default_ad_rate),
  };
}

function parseNullableMoney(val: unknown): number | null {
  if (val === '' || val === null || val === undefined) return null;
  const n = parseFloat(String(val));
  return Number.isFinite(n) ? n : null;
}

function parseMoney(val: unknown): number {
  const n = parseFloat(String(val ?? 0));
  return Number.isFinite(n) ? n : 0;
}

function parsePositiveInt(val: unknown): number {
  const n = parseInt(String(val ?? 1), 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

// -----------------------------------------------------------------------
// GET /api/cfo-dashboard
// -----------------------------------------------------------------------
export async function GET() {
  try {
    let migrationNeeded = false;

    const [rawSales, purchases, settings, suppliesRes, poolsRes, opExpRes] = await Promise.all([
      fetchAllRows('ebay_sales', 'sale_date'),
      fetchAllRows('card_purchases', 'purchase_date'),
      loadPnlSettings(),
      supabaseAdmin
        .from('cfo_supplies')
        .select('*')
        .order('purchase_date', { ascending: false })
        .order('created_at', { ascending: false }),
      supabaseAdmin.from('cfo_pools').select('*'),
      supabaseAdmin
        .from('operating_expenses')
        .select('*')
        .order('expense_date', { ascending: false }),
    ]);

    let supplies: Record<string, any>[] = [];
    if (suppliesRes.error) {
      if (suppliesRes.error.code === '42P01' || /cfo_supplies/i.test(suppliesRes.error.message || '')) {
        migrationNeeded = true;
      } else {
        throw suppliesRes.error;
      }
    } else {
      supplies = suppliesRes.data ?? [];
    }

    let poolMeta: Record<string, any>[] = [];
    if (poolsRes.error) {
      if (poolsRes.error.code === '42P01' || /cfo_pools/i.test(poolsRes.error.message || '')) {
        migrationNeeded = true;
      } else {
        throw poolsRes.error;
      }
    } else {
      poolMeta = poolsRes.data ?? [];
    }

    const sales = await withExclusionFlags(
      rawSales as Array<{ id: string; exclude_from_stats?: boolean | null }>
    );

    return NextResponse.json({
      sales,
      purchases,
      supplies,
      poolMeta,
      operatingExpenses: opExpRes.error ? [] : (opExpRes.data ?? []),
      settings,
      migrationNeeded,
    });
  } catch (err: any) {
    console.error('[cfo-dashboard GET]', err);
    return NextResponse.json({ error: err.message || 'Failed to load CFO data' }, { status: 500 });
  }
}

// -----------------------------------------------------------------------
// POST /api/cfo-dashboard
// Insert a new row on Acquisitions or eBay Transactions directly from the grid
// -----------------------------------------------------------------------
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();

    if (body.type === 'purchase') {
      const today = new Date().toISOString().slice(0, 10);
      const row: Record<string, unknown> = {
        purchase_date: body.purchase_date || today,
        sku: body.sku ? String(body.sku).trim() : null,
        bought_from: body.bought_from ? String(body.bought_from).trim() : 'eBay',
        box_size: body.box_size ? String(body.box_size).trim() : null,
        quantity: parsePositiveInt(body.quantity ?? 1),
        cost: parseMoney(body.cost ?? 0),
        notes: body.notes ? String(body.notes).trim() : null,
        cfo_acq_type: body.cfo_acq_type || null,
        cfo_description: body.cfo_description ? String(body.cfo_description).trim() : null,
      };
      let { data, error } = await supabaseAdmin.from('card_purchases').insert(row).select().single();
      if (error && (error.code === '42703' || /cfo_acq_type|cfo_description/i.test(error.message || ''))) {
        const { cfo_acq_type: _a, cfo_description: _d, ...fallback } = row;
        ({ data, error } = await supabaseAdmin.from('card_purchases').insert(fallback).select().single());
      }
      if (error) throw error;
      return NextResponse.json({ purchase: data });
    }

    if (body.type === 'sale') {
      const todayIso = new Date().toISOString();
      const orderNum = String(body.order_number || `MANUAL-${Date.now()}`).trim();
      const row: Record<string, unknown> = {
        sale_date: body.sale_date || todayIso,
        order_number: orderNum,
        sales_record_number: body.sales_record_number ? String(body.sales_record_number).trim() : null,
        ebay_item_id: body.ebay_item_id ? String(body.ebay_item_id).trim() : `M-${Date.now()}`,
        item_title: String(body.item_title || 'Manual Sale').trim(),
        sku: body.sku ? String(body.sku).trim() : null,
        quantity_sold: parsePositiveInt(body.quantity_sold ?? 1),
        sold_for: parseMoney(body.sold_for ?? 0),
        order_shipping_cost: parseMoney(body.order_shipping_cost ?? 0),
        ebay_fee: parseNullableMoney(body.ebay_fee),
        advertising_fee: parseNullableMoney(body.advertising_fee),
        shipping_cost: parseNullableMoney(body.shipping_cost),
      };
      const { data, error } = await supabaseAdmin.from('ebay_sales').insert(row).select().single();
      if (error) throw error;
      return NextResponse.json({ sale: { ...data, exclude_from_stats: Boolean(data.exclude_from_stats) } });
    }

    return NextResponse.json({ error: 'Unknown insert type' }, { status: 400 });
  } catch (err: any) {
    console.error('[cfo-dashboard POST]', err);
    return NextResponse.json({ error: err.message || 'Insert failed' }, { status: 500 });
  }
}

// -----------------------------------------------------------------------
// PATCH /api/cfo-dashboard
// Spreadsheet-style single-cell or multi-field updates:
//   { type: 'sale',     id, fields: { ... } }
//   { type: 'purchase', id, fields: { ... } }
//   { type: 'supply',   id, fields: { ... } }
//   { type: 'pool',     pool_sku, fields: { pool_type?, notes?, new_pool_sku? } }
// -----------------------------------------------------------------------
export async function PATCH(request: NextRequest) {
  try {
    const body = await request.json();

    // ── 1. eBay Sales cell edit ───────────────────────────────────────────
    if (body.type === 'sale') {
      const id = body.id || body.saleId;
      if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 });
      const raw = body.fields ?? body;
      const patch: Record<string, unknown> = {};

      if ('sale_date' in raw) {
        const d = String(raw.sale_date ?? '').trim();
        patch.sale_date = d ? (/^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d}T12:00:00Z` : d) : null;
      }
      if ('order_number' in raw) patch.order_number = String(raw.order_number ?? '').trim();
      if ('sales_record_number' in raw) patch.sales_record_number = String(raw.sales_record_number ?? '').trim() || null;
      if ('ebay_item_id' in raw) patch.ebay_item_id = String(raw.ebay_item_id ?? '').trim() || null;
      if ('item_title' in raw) patch.item_title = String(raw.item_title ?? '').trim() || 'Untitled';
      if ('sku' in raw) patch.sku = String(raw.sku ?? '').trim() || null;
      if ('quantity_sold' in raw) patch.quantity_sold = parsePositiveInt(raw.quantity_sold);
      if ('sold_for' in raw) patch.sold_for = parseMoney(raw.sold_for);
      if ('order_shipping_cost' in raw) patch.order_shipping_cost = parseMoney(raw.order_shipping_cost);
      if ('ebay_fee' in raw) patch.ebay_fee = parseNullableMoney(raw.ebay_fee);
      if ('advertising_fee' in raw) patch.advertising_fee = parseNullableMoney(raw.advertising_fee);
      if ('shipping_cost' in raw) patch.shipping_cost = parseNullableMoney(raw.shipping_cost);
      if ('refund_amount' in raw) {
        const parsed = parseNullableMoney(raw.refund_amount);
        patch.refund_amount = parsed != null ? Math.max(parsed, 0) : null;
      }
      if ('cfo_notes' in raw) patch.cfo_notes = String(raw.cfo_notes ?? '').trim() || null;

      if ('exclude_from_stats' in raw) {
        await setSalesExcluded([id], Boolean(raw.exclude_from_stats));
      }

      if (Object.keys(patch).length > 0) {
        const { data, error } = await supabaseAdmin
          .from('ebay_sales')
          .update(patch)
          .eq('id', id)
          .select('*')
          .single();

        if (error) {
          if (error.code === '42703' || /refund_amount|cfo_notes/i.test(error.message || '')) {
            return NextResponse.json(
              { error: 'Run migration 20261217_cfo_dashboard.sql to save refunds & CFO notes.' },
              { status: 400 }
            );
          }
          throw error;
        }
        const [flagged] = await withExclusionFlags([data]);
        return NextResponse.json({ sale: flagged });
      }

      const { data, error } = await supabaseAdmin.from('ebay_sales').select('*').eq('id', id).single();
      if (error) throw error;
      const [flagged] = await withExclusionFlags([data]);
      return NextResponse.json({ sale: flagged });
    }

    // ── 2. Card Purchases cell edit ───────────────────────────────────────
    if (body.type === 'purchase') {
      const id = body.id || body.purchaseId;
      if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 });
      const raw = body.fields ?? body;
      const patch: Record<string, unknown> = {};

      if ('purchase_date' in raw) patch.purchase_date = String(raw.purchase_date ?? '').trim() || null;
      if ('sku' in raw) patch.sku = String(raw.sku ?? '').trim() || null;
      if ('bought_from' in raw) patch.bought_from = String(raw.bought_from ?? '').trim() || 'eBay';
      if ('box_size' in raw) patch.box_size = String(raw.box_size ?? '').trim() || null;
      if ('quantity' in raw) patch.quantity = parsePositiveInt(raw.quantity);
      if ('cost' in raw) patch.cost = parseMoney(raw.cost);
      if ('notes' in raw) patch.notes = String(raw.notes ?? '').trim() || null;
      if ('cfo_description' in raw) {
        patch.cfo_description = String(raw.cfo_description ?? '').trim() || null;
      }
      if ('cfo_acq_type' in raw) {
        const val = raw.cfo_acq_type ? String(raw.cfo_acq_type).trim() : null;
        if (val && !(CFO_ACQ_TYPES as readonly string[]).includes(val)) {
          return NextResponse.json({ error: 'Invalid acquisition type' }, { status: 400 });
        }
        patch.cfo_acq_type = val;
      }

      const { data, error } = await supabaseAdmin
        .from('card_purchases')
        .update(patch)
        .eq('id', id)
        .select('*')
        .single();

      if (error) {
        if (error.code === '42703' || /cfo_acq_type|cfo_description/i.test(error.message || '')) {
          return NextResponse.json(
            { error: 'Run migration 20261217_cfo_dashboard.sql to save CFO type & description overrides.' },
            { status: 400 }
          );
        }
        throw error;
      }
      return NextResponse.json({ purchase: data });
    }

    // ── 3. Supplies cell edit ─────────────────────────────────────────────
    if (body.type === 'supply') {
      const id = body.id;
      if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 });
      const raw = body.fields ?? body;
      const patch: Record<string, unknown> = {};

      if ('purchase_date' in raw) patch.purchase_date = String(raw.purchase_date ?? '').trim();
      if ('category' in raw) {
        if (!(CFO_SUPPLY_CATEGORIES as readonly string[]).includes(String(raw.category))) {
          return NextResponse.json({ error: 'Invalid supply category' }, { status: 400 });
        }
        patch.category = raw.category;
      }
      if ('item_description' in raw) {
        patch.item_description = String(raw.item_description ?? '').trim() || 'Supply Item';
      }
      if ('vendor' in raw) patch.vendor = String(raw.vendor ?? '').trim() || null;
      if ('qty' in raw) patch.qty = Math.max(parseMoney(raw.qty), 0);
      if ('unit_cost' in raw) patch.unit_cost = Math.max(parseMoney(raw.unit_cost), 0);
      if ('notes' in raw) patch.notes = String(raw.notes ?? '').trim() || null;

      const { data, error } = await supabaseAdmin
        .from('cfo_supplies')
        .update(patch)
        .eq('id', id)
        .select('*')
        .single();
      if (error) throw error;
      return NextResponse.json({ supply: data });
    }

    // ── 4. Pools Master metadata & SKU rename ─────────────────────────────
    if (body.type === 'pool') {
      const poolSku = String(body.pool_sku ?? '').trim();
      if (!poolSku) return NextResponse.json({ error: 'pool_sku required' }, { status: 400 });
      const raw = body.fields ?? body;

      // Rename a Pool_SKU across card_purchases, ebay_sales, and cfo_pools
      if (raw.new_pool_sku !== undefined) {
        const nextSku = String(raw.new_pool_sku ?? '').trim();
        if (!nextSku || nextSku === poolSku) {
          return NextResponse.json({ renamed: false, pool_sku: poolSku });
        }
        const targetVal = nextSku === 'UNASSIGNED' ? null : nextSku;
        if (poolSku === 'UNASSIGNED') {
          await Promise.all([
            supabaseAdmin.from('card_purchases').update({ sku: targetVal }).is('sku', null),
            supabaseAdmin.from('ebay_sales').update({ sku: targetVal }).is('sku', null),
          ]);
        } else {
          await Promise.all([
            supabaseAdmin.from('card_purchases').update({ sku: targetVal }).eq('sku', poolSku),
            supabaseAdmin.from('ebay_sales').update({ sku: targetVal }).eq('sku', poolSku),
          ]);
        }
        // Best-effort rename in cfo_pools if table exists
        const { data: oldMeta } = await supabaseAdmin
          .from('cfo_pools')
          .select('*')
          .eq('pool_sku', poolSku)
          .maybeSingle();
        if (oldMeta) {
          await supabaseAdmin
            .from('cfo_pools')
            .upsert(
              { pool_sku: nextSku, pool_type: oldMeta.pool_type, notes: oldMeta.notes },
              { onConflict: 'pool_sku' }
            );
          await supabaseAdmin.from('cfo_pools').delete().eq('pool_sku', poolSku);
        }
        return NextResponse.json({ renamed: true, old_pool_sku: poolSku, pool_sku: nextSku });
      }

      const upsertRow: Record<string, unknown> = { pool_sku: poolSku };
      if ('pool_type' in raw) {
        const pt = raw.pool_type ? String(raw.pool_type).trim() : null;
        if (pt && !(POOL_TYPES as readonly string[]).includes(pt)) {
          return NextResponse.json({ error: 'Invalid pool_type' }, { status: 400 });
        }
        upsertRow.pool_type = pt;
      }
      if ('notes' in raw) upsertRow.notes = String(raw.notes ?? '').trim() || null;

      const { data, error } = await supabaseAdmin
        .from('cfo_pools')
        .upsert(upsertRow, { onConflict: 'pool_sku' })
        .select('*')
        .single();

      if (error) {
        if (error.code === '42P01' || /cfo_pools/i.test(error.message || '')) {
          return NextResponse.json(
            { error: 'Run migration 20261217_cfo_dashboard.sql to save Pool Type & Notes.' },
            { status: 400 }
          );
        }
        throw error;
      }
      return NextResponse.json({ poolMeta: data });
    }

    return NextResponse.json({ error: 'Unknown update type' }, { status: 400 });
  } catch (err: any) {
    console.error('[cfo-dashboard PATCH]', err);
    return NextResponse.json({ error: err.message || 'Update failed' }, { status: 500 });
  }
}

// -----------------------------------------------------------------------
// DELETE /api/cfo-dashboard?type=purchase|sale|supply&id=<uuid>
// -----------------------------------------------------------------------
export async function DELETE(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const type = searchParams.get('type');
    const id = searchParams.get('id');
    if (!id || !type) return NextResponse.json({ error: 'type and id required' }, { status: 400 });

    const table =
      type === 'purchase'
        ? 'card_purchases'
        : type === 'sale'
          ? 'ebay_sales'
          : type === 'supply'
            ? 'cfo_supplies'
            : null;
    if (!table) return NextResponse.json({ error: 'Invalid delete type' }, { status: 400 });

    const { error } = await supabaseAdmin.from(table).delete().eq('id', id);
    if (error) throw error;
    return NextResponse.json({ success: true });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Delete failed' }, { status: 500 });
  }
}
