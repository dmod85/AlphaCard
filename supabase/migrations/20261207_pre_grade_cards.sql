-- ============================================================================
-- AlphaCard: saved /pre-grade cards (drafts and finals)
-- Data only. Photos are never stored: there is no image column and no Storage bucket.
-- Safe to re-run (IF NOT EXISTS / duplicate_object guards).
-- Rollback: supabase/rollbacks/20261207_pre_grade_cards_rollback.sql
-- ============================================================================

CREATE TABLE IF NOT EXISTS pre_grade_cards (
  id                 UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  status             TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'final')),

  -- card details
  card_name          TEXT NOT NULL DEFAULT '',
  sku                TEXT,
  subject            TEXT,
  year               TEXT,
  brand              TEXT,
  set_name           TEXT,
  card_number        TEXT,
  parallel           TEXT,
  serial_number      TEXT,
  sport              TEXT,
  is_rookie          BOOLEAN NOT NULL DEFAULT FALSE,
  is_insert          BOOLEAN NOT NULL DEFAULT FALSE,
  stock              TEXT,

  -- centering (larger side %, e.g. 55 = 55/45) and the guide positions used to measure it
  front_lr           NUMERIC(4, 1),
  front_tb           NUMERIC(4, 1),
  back_lr            NUMERIC(4, 1),
  back_tb            NUMERIC(4, 1),
  front_guides       JSONB,          -- { outer: {l,r,t,b}, inner: {l,r,t,b} } in photo pixels
  back_guides        JSONB,

  -- flaws on the form, and the AI's raw findings (type, side, normalized box, severity, confidence)
  flaws              JSONB NOT NULL DEFAULT '[]'::jsonb,
  ai_flaws           JSONB NOT NULL DEFAULT '[]'::jsonb,

  -- full form state (PreGradeInput + EV inputs) so a draft re-opens exactly
  form_inputs        JSONB NOT NULL DEFAULT '{}'::jsonb,

  -- grade estimate, recomputed by the API from form_inputs on every save
  grade_most_likely  SMALLINT,
  grade_ceiling      SMALLINT,
  grade_probs        JSONB,

  ai_model           TEXT,
  ai_processed_at    TIMESTAMPTZ,

  created_at         TIMESTAMPTZ DEFAULT NOW(),
  updated_at         TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pre_grade_cards_updated ON pre_grade_cards(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_pre_grade_cards_status  ON pre_grade_cards(status);

ALTER TABLE pre_grade_cards ENABLE ROW LEVEL SECURITY;

-- Same as the other app tables: only the service role (server routes behind the
-- dashboard login) can read or write. The anon key gets nothing.
DO $$ BEGIN
  CREATE POLICY "Service role full access" ON pre_grade_cards FOR ALL
    USING (auth.role() = 'service_role');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TRIGGER trg_pre_grade_cards_updated
    BEFORE UPDATE ON pre_grade_cards
    FOR EACH ROW EXECUTE FUNCTION update_modified_column();
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
