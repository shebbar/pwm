-- MF screener feature (design_considerations.md, git-ignored, not in repo).
-- Fixes a real, confirmed data-correctness bug (2026-12-03): mf_universe/
-- mf_navs only ever tracked a fund's DIRECT-plan NAV series (see migration
-- 021's comment), and mf_holdings.is_direct=false (Regular) holdings still
-- had their current_value computed off that same Direct NAV. Verified
-- against Sandeep's bank portal + Dezerv (Axis Large Cap: Regular NAV
-- ~65.00 vs Direct ~75.65 on the same date) -- the expense-ratio gap
-- between Direct and Regular compounds to 10-15% over a multi-year hold,
-- large enough to overstate his total current_value by ~16L. Migration
-- 021's own comment called this out as a "named approximation" expected
-- to be small; it isn't, so it's being fixed rather than left as-is.
--
-- mf_holdings already treats (mf_universe_id, is_direct) as the grain a
-- holding exists at (its own UNIQUE constraint), so mf_navs gets that same
-- dimension rather than splitting mf_universe into two catalog rows per
-- fund -- one NAV series per plan, under the same fund row. Existing rows
-- all default to is_direct = true since every NAV ever backfilled so far
-- really is the Direct plan's.
ALTER TABLE mf_navs ADD COLUMN IF NOT EXISTS is_direct BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE mf_navs DROP CONSTRAINT IF EXISTS mf_navs_mf_universe_id_nav_date_key;
DROP INDEX IF EXISTS mf_navs_mf_universe_id_nav_date_key;
CREATE UNIQUE INDEX IF NOT EXISTS mf_navs_mf_universe_id_is_direct_nav_date_key
  ON mf_navs (mf_universe_id, is_direct, nav_date);

-- The Regular plan's own AMFI scheme code, only populated for funds where
-- at least one real holding is Regular -- there's no need to track this
-- for the rest of the catalog. Nullable, unique when present (same partial-
-- index pattern as mf_universe.isin, since multiple NULLs must stay legal).
ALTER TABLE mf_universe ADD COLUMN IF NOT EXISTS regular_scheme_code TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS mf_universe_regular_scheme_code_unique
  ON mf_universe (regular_scheme_code) WHERE regular_scheme_code IS NOT NULL;
