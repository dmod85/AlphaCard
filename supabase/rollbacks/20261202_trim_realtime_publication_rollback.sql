-- ============================================================================
-- ROLLBACK for supabase/migrations/20261202_trim_realtime_publication.sql
-- Re-adds public.inventory and public.ebay_webhook_events to the
-- supabase_realtime publication. Run by hand only if needed. Idempotent.
-- (ebay_sales was never removed, so it is not touched here.)
-- ============================================================================

DO $$
BEGIN
  IF to_regclass('public.inventory') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'inventory'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.inventory;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('public.ebay_webhook_events') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'ebay_webhook_events'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.ebay_webhook_events;
  END IF;
END $$;
