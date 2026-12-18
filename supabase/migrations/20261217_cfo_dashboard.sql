-- ============================================================================
-- AlphaCard: CFO Dashboard & Live Supabase Spreadsheet schema
-- Safe to re-run (IF NOT EXISTS / duplicate_object guards).
-- ============================================================================

-- 1. Supplies & Overhead ledger
CREATE TABLE IF NOT EXISTS public.cfo_supplies (
  id               UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  purchase_date    DATE NOT NULL,
  category         TEXT NOT NULL CHECK (
    category IN (
      'Sleeves',
      'Toploaders',
      'Team Bags',
      'Ding Defenders',
      'Envelopes',
      'Bubble Mailers',
      'Thermal Labels',
      'Tape',
      'Store Fees'
    )
  ),
  item_description TEXT NOT NULL,
  vendor           TEXT,
  qty              NUMERIC(10, 2) NOT NULL DEFAULT 1,
  unit_cost        NUMERIC(10, 2) NOT NULL DEFAULT 0,
  notes            TEXT,
  created_at       TIMESTAMPTZ DEFAULT NOW(),
  updated_at       TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cfo_supplies_purchase_date
  ON public.cfo_supplies(purchase_date DESC);

ALTER TABLE public.cfo_supplies ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  CREATE POLICY "Service role full access" ON public.cfo_supplies
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 2. Pools Master metadata (Pool Type & Notes per Pool_SKU)
CREATE TABLE IF NOT EXISTS public.cfo_pools (
  pool_sku   TEXT PRIMARY KEY,
  pool_type  TEXT CHECK (
    pool_type IS NULL OR pool_type IN (
      'Player Pool',
      'Box Product',
      'Card Lot',
      'Personal Collection',
      'Consignment',
      'Unassigned'
    )
  ),
  notes      TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE public.cfo_pools ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  CREATE POLICY "Service role full access" ON public.cfo_pools
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 3. Acquisitions overrides on card_purchases
ALTER TABLE public.card_purchases
  ADD COLUMN IF NOT EXISTS cfo_acq_type TEXT CHECK (
    cfo_acq_type IS NULL OR cfo_acq_type IN ('Box Rip', 'Lot', 'Single', 'Grading')
  );

ALTER TABLE public.card_purchases
  ADD COLUMN IF NOT EXISTS cfo_description TEXT;

-- 4. Manual refunds & CFO notes on ebay_sales
ALTER TABLE public.ebay_sales
  ADD COLUMN IF NOT EXISTS refund_amount NUMERIC(10, 2);

ALTER TABLE public.ebay_sales
  ADD COLUMN IF NOT EXISTS cfo_notes TEXT;
