import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/app/lib/supabase-admin';
import { DEFAULT_PNL_SETTINGS, type PnlSettings } from '@/app/lib/pnl';
import { withExclusionFlags } from '@/app/lib/sale-exclusions';
import { CFO_ACQ_TYPES } from '@/app/lib/cfo-ledger';

const PAGE_SIZE = 1000;

/**
 * Fetch every row from a Supabase table by paginating past the default 1,000-row cap.
 */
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

// -----------------------------------------------------------------------
// GET /api/cfo-dashboard
// Returns all ebay_sales (with exclusion flags), card_purchases,
// cfo_supplies, operating_expenses (legacy reference), and pnl_settings.
// -----------------------------------------------------------------------
export async function GET() {
  try {
    let suppliesMigrationMissing = false;

    const [rawSales, purchases, settings, suppliesResult, opExpResult] = await Promise.all([
      fetchAllRows('ebay_sales', 'sale_date'),
      fetchAllRows('card_purchases', 'purchase_date'),
      loadPnlSettings(),
      supabaseAdmin
        .from('cfo_supplies')
        .select('*')
        .order('purchase_date', { ascending: false })
        .order('created_at', { ascending: false }),
      supabaseAdmin
        .from('operating_expenses')
        .select('*')
        .order('expense_date', { ascending: false }),
    ]);

    let supplies: Record<string, any>[] = [];
    if (suppliesResult.error) {
      if (
        suppliesResult.error.code === '42P01' ||
        /cfo_supplies/i.test(suppliesResult.error.message || '')
      ) {
        suppliesMigrationMissing = true;
      } else {
        throw suppliesResult.error;
      }
    } else {
      supplies = suppliesResult.data ?? [];
    }

    const sales = await withExclusionFlags(rawSales as Array<{ id: string; exclude_from_stats?: boolean | null }>);

    return NextResponse.json({
      sales,
      purchases,
      supplies,
      operatingExpenses: opExpResult.error ? [] : (opExpResult.data ?? []),
      settings,
      migrationNeeded: suppliesMigrationMissing,
    });
  } catch (err: any) {
    console.error('[cfo-dashboard GET]', err);
    return NextResponse.json({ error: err.message || 'Failed to load CFO data' }, { status: 500 });
  }
}

// -----------------------------------------------------------------------
// PATCH /api/cfo-dashboard
// Inline updates for CFO-only fields:
//   { type: 'refund',   saleId, refund_amount }
//   { type: 'acq_type', purchaseId, cfo_acq_type }
// -----------------------------------------------------------------------
export async function PATCH(request: NextRequest) {
  try {
    const body = await request.json();

    if (body.type === 'refund') {
      const { saleId, refund_amount } = body;
      if (!saleId) return NextResponse.json({ error: 'saleId required' }, { status: 400 });
      const parsed =
        refund_amount === '' || refund_amount === null || refund_amount === undefined
          ? null
          : Math.max(parseFloat(refund_amount) || 0, 0);

      const { data, error } = await supabaseAdmin
        .from('ebay_sales')
        .update({ refund_amount: parsed })
        .eq('id', saleId)
        .select('id, refund_amount')
        .single();

      if (error) {
        if (error.code === '42703' || /refund_amount/i.test(error.message || '')) {
          return NextResponse.json(
            { error: 'Run migration 20261217_cfo_dashboard.sql to enable refund persistence.' },
            { status: 400 }
          );
        }
        throw error;
      }
      return NextResponse.json({ sale: data });
    }

    if (body.type === 'acq_type') {
      const { purchaseId, cfo_acq_type } = body;
      if (!purchaseId) return NextResponse.json({ error: 'purchaseId required' }, { status: 400 });
      const val = cfo_acq_type ? String(cfo_acq_type).trim() : null;
      if (val && !(CFO_ACQ_TYPES as readonly string[]).includes(val)) {
        return NextResponse.json({ error: 'Invalid acquisition type' }, { status: 400 });
      }

      const { data, error } = await supabaseAdmin
        .from('card_purchases')
        .update({ cfo_acq_type: val })
        .eq('id', purchaseId)
        .select('id, cfo_acq_type')
        .single();

      if (error) {
        if (error.code === '42703' || /cfo_acq_type/i.test(error.message || '')) {
          return NextResponse.json(
            { error: 'Run migration 20261217_cfo_dashboard.sql to enable acquisition type overrides.' },
            { status: 400 }
          );
        }
        throw error;
      }
      return NextResponse.json({ purchase: data });
    }

    return NextResponse.json({ error: 'Unknown update type' }, { status: 400 });
  } catch (err: any) {
    console.error('[cfo-dashboard PATCH]', err);
    return NextResponse.json({ error: err.message || 'Update failed' }, { status: 500 });
  }
}
