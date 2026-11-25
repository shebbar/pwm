-- MF screener feature (design_considerations.md, git-ignored, not in repo).
-- Restructures FD data sourcing: fd_data_source moves from a single global
-- row to one row per bank (since real FD-rate scraping will eventually hit
-- each bank's own website individually, not one shared aggregator), and
-- fd_banks is replaced by fd_universe, which references the bank's data
-- source rather than the bank directly -- the bank is derivable via that
-- source's bank_id, so fd_universe doesn't need its own bank_id column.
-- No real FD-rate or data-source data existed yet (confirmed via the live
-- API before writing this), so both old tables were dropped outright
-- rather than migrated row-by-row.
--
-- fd_banks is never written to again after this point, so dropping it
-- unconditionally on every replay (every migration file re-runs on every
-- boot -- see db.ts's runMigrations) is harmless. fd_data_source is NOT
-- -- it holds real, ongoing per-bank data from here on, so dropping it
-- unconditionally would silently wipe that data on every future restart.
-- Guarded to only run the one-time shape transition (old 3-column
-- singleton -> new per-bank table), skipped once the new shape (bank_id
-- column) already exists.
DROP TABLE IF EXISTS fd_banks;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'fd_data_source' AND column_name = 'bank_id'
  ) THEN
    DROP TABLE IF EXISTS fd_data_source;
  END IF;
END $$;

-- One row per bank -- not a global singleton, since a real scraper will
-- need each bank's own source page. bank_id is UNIQUE (one source per
-- bank) and NOT NULL: per the agreed data-entry order (banks -> their
-- fd_data_source row -> fd_universe filled by a scraping run), a bank's
-- source is expected to exist before any of its rates do.
CREATE TABLE IF NOT EXISTS fd_data_source (
  id SERIAL PRIMARY KEY,
  bank_id INTEGER NOT NULL UNIQUE REFERENCES banks(id),
  name TEXT,
  source_uri TEXT NOT NULL,
  alt_uri TEXT,
  last_refreshed_date DATE,
  refresh_cadence_days INTEGER NOT NULL DEFAULT 60
);

-- btree_gist adds GiST support for plain equality comparisons, needed
-- alongside the range-overlap check in fd_universe's exclusion
-- constraint below (a GiST index can't mix a plain '=' column with a
-- range-overlap column without it).
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- Replaces fd_banks. References the bank's data source rather than the
-- bank itself -- since fd_data_source.bank_id is NOT NULL and UNIQUE, the
-- bank is always derivable via data_source_id, so a separate bank_id
-- column here would just be redundant (and risk drifting out of sync with
-- the source it supposedly belongs to).
--
-- Tenure is a range (tenure_start_days to tenure_end_days), not a single
-- value -- real bank FD rate cards (e.g. HDFC's) list bands like "46 days
-- to 60 days" or "6 months to 9 months," not one tenure per rate. Stored
-- in days, not months, so short bands under a month don't need a
-- separate unit -- the scraper/import step converts "6 months" etc. to
-- an approximate day count.
--
-- The EXCLUDE constraint stops two overlapping bands from existing for
-- the same bank -- without it, a scraper bug or data-entry mistake could
-- create ambiguous overlapping ranges, which would silently break "which
-- band does the user's target duration fall into," the entire reason
-- this table exists.
CREATE TABLE IF NOT EXISTS fd_universe (
  id SERIAL PRIMARY KEY,
  data_source_id INTEGER NOT NULL REFERENCES fd_data_source(id),
  tenure_start_days INTEGER NOT NULL CHECK (tenure_start_days > 0),
  tenure_end_days INTEGER NOT NULL CHECK (tenure_end_days >= tenure_start_days),
  rate_pct NUMERIC(5, 2) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  EXCLUDE USING gist (
    data_source_id WITH =,
    int4range(tenure_start_days, tenure_end_days, '[]') WITH &&
  )
);

-- mf_data_source stays a true global singleton (AMFI's NAVAll.txt is one
-- feed covering every fund, unlike FD's per-bank sourcing) -- just gains
-- the fields F1.1 now calls for. source_uri is pre-filled with AMFI's
-- real, verified feed URL (confirmed reachable 2026-11-24) rather than
-- left null, since there's no reason to leave a known-good default empty.
ALTER TABLE mf_data_source ADD COLUMN IF NOT EXISTS name TEXT;
ALTER TABLE mf_data_source ADD COLUMN IF NOT EXISTS alt_uri TEXT;
ALTER TABLE mf_data_source ADD COLUMN IF NOT EXISTS refresh_cadence_days INTEGER NOT NULL DEFAULT 1;

UPDATE mf_data_source
  SET name = 'AMFI NAVAll.txt', source_uri = 'https://www.amfiindia.com/spages/NAVAll.txt'
  WHERE id = 1 AND source_uri IS NULL;
