-- ============================================================================
-- AlphaCard: Trim the supabase_realtime publication (Disk IO)
--
-- NOT APPLIED AUTOMATICALLY. Apply this by hand in the Supabase SQL editor,
-- and ONLY AFTER the updated scripts/print-agent.mjs from the same PR is
-- deployed and restarted on the print machine. The old print agent gets its
-- instant "print now" trigger from a Realtime INSERT event on
-- ebay_webhook_events; once that table leaves the publication the old agent
-- only sees reprint requests when its own poll runs.
--
-- Why: Supabase Realtime polls the WAL (wal2json) for every table in the
-- publication. On this project that polling is ~99% of database time and the
-- cause of the Disk IO budget alerts. Nothing in the repo subscribes to
-- inventory, and ebay_webhook_events is a constantly inserted/deleted queue
-- that the print agent now polls instead.
--
-- Removes:  public.inventory, public.ebay_webhook_events
-- Keeps:    public.ebay_sales (Sales page live updates + print agent UPDATE
--           handler for new packing slips)
--
-- Supersedes the ebay_webhook_events add in 20261012_disk_io_indexes.sql
-- (~line 51) and the inventory add in 002_rpc_functions.sql. Those older
-- migrations are intentionally left unchanged.
--
-- Safe to re-run: each table is only dropped if it is currently published.
-- Rollback: see the commented block at the bottom, or
-- supabase/rollbacks/20261202_trim_realtime_publication_rollback.sql
-- ============================================================================

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'inventory'
  ) THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.inventory;
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'ebay_webhook_events'
  ) THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.ebay_webhook_events;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- ROLLBACK (run by hand to undo; idempotent). Same as
-- supabase/rollbacks/20261202_trim_realtime_publication_rollback.sql
-- ----------------------------------------------------------------------------
-- DO $$
-- BEGIN
--   IF to_regclass('public.inventory') IS NOT NULL AND NOT EXISTS (
--     SELECT 1 FROM pg_publication_tables
--     WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'inventory'
--   ) THEN
--     ALTER PUBLICATION supabase_realtime ADD TABLE public.inventory;
--   END IF;
-- END $$;
--
-- DO $$
-- BEGIN
--   IF to_regclass('public.ebay_webhook_events') IS NOT NULL AND NOT EXISTS (
--     SELECT 1 FROM pg_publication_tables
--     WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'ebay_webhook_events'
--   ) THEN
--     ALTER PUBLICATION supabase_realtime ADD TABLE public.ebay_webhook_events;
--   END IF;
-- END $$;
