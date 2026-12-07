-- ============================================================================
-- ROLLBACK for supabase/migrations/20261207_pre_grade_cards.sql
-- Drops the saved pre-grade cards table (and its policy, trigger and indexes).
-- DESTRUCTIVE: deletes every saved draft/final. Run by hand only if needed.
-- ============================================================================

DROP TABLE IF EXISTS pre_grade_cards;
