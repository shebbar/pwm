-- MF screener feature (design_considerations.md, git-ignored, not in repo).
-- Fixes a real bug in migration 021: mf_navs's FK to mf_universe had no
-- ON DELETE behavior specified, so Postgres defaulted to blocking the
-- delete outright (same as a plain NO ACTION) -- and removeMfUniverseFund
-- added its own app-level guard on top of that, treating mf_navs like
-- mf_holdings (real, irreplaceable financial data that must never be
-- silently lost). That's wrong for mf_navs specifically: a fund's NAV
-- history is a re-fetchable cache (cheap to rebuild from mfapi.in/AMFI
-- any time), not irreplaceable effort or real-world truth -- unlike
-- mf_holdings, which really does represent an investor's actual money and
-- must stay a hard block. Concretely: adding 3 benchmark funds by
-- mistake, backfilling all 3, then wanting to delete the 2 wrong ones
-- would have been stuck -- there was no way to remove a mistakenly-added
-- fund without a separate manual mf_navs cleanup step first.
--
-- ON DELETE CASCADE is set at the DB level (not just app logic) so this
-- guarantee holds regardless of which code path ever deletes a fund, not
-- just today's removeMfUniverseFund. mf_holdings' own FK is untouched --
-- it keeps the default blocking behavior, which is the correct guard to
-- keep.
ALTER TABLE mf_navs DROP CONSTRAINT IF EXISTS mf_navs_mf_universe_id_fkey;
ALTER TABLE mf_navs
  ADD CONSTRAINT mf_navs_mf_universe_id_fkey
  FOREIGN KEY (mf_universe_id) REFERENCES mf_universe(id) ON DELETE CASCADE;
