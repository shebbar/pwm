-- MF screener feature (design_considerations.md, git-ignored, not in repo).
-- F3/F5.2 -- schema only, per the decisions already settled in that doc
-- (fund classification/benchmarking and returns-sourcing sections,
-- 2026-11-26). No importer/scraper/CRUD code yet -- this just lays the
-- three tables down.

-- The curated fund catalog -- one row per actual fund's DIRECT plan only
-- (see the "Direct vs. Regular plan" decision): mf_navs below only ever
-- tracks a fund's Direct-plan NAV series, never Regular, so scheme_code
-- here is always the Direct variant's AMFI scheme code. A Regular-plan
-- holding still FKs into this same row (see mf_holdings.is_direct).
--
-- category is the coarse, SEBI-derived risk bucket that actually drives
-- scoring (Conservative -> FD + fixed_income, Moderate -> hybrid,
-- Aggressive -> equity) -- cap_size does NOT drive scoring, it's display/
-- analysis only, since cap-size rotation is cyclical and not reliably
-- timeable (same reasoning already applied to rejecting market-timing
-- logic elsewhere in this app).
--
-- sub_category is the precise SEBI scheme-type string (e.g. "Aggressive
-- Hybrid Fund") -- category alone can't carry enough information to pick
-- a hybrid fund's benchmark blend weight, since Conservative Hybrid and
-- Aggressive Hybrid share the same top-level category but need very
-- different weights.
--
-- cap_size is nullable (NULL = not applicable, for fixed_income/hybrid
-- rows) but uses the literal value 'diversified' rather than NULL for
-- equity funds with no SEBI-mandated cap composition (Multi Cap, Flexi
-- Cap, Focused, Value/Contra, Sectoral/Thematic, ELSS) -- a real, named
-- classification, not a gap. Derived from sub_category at curation time
-- for equity rows, not an independently curated fact.
--
-- is_benchmark flags the handful of index-fund rows used as equity
-- benchmarks (one per cap_size bucket: Nifty 50/Midcap 150/Smallcap 250/
-- Nifty 500) -- these are ordinary funds with their own NAV series, not a
-- separate mechanism. Fixed-income's benchmark is the best scraped FD
-- rate (fd_universe), not a row here; hybrid's benchmark is a blend of
-- the equity benchmark + that FD rate, computed, not stored as a row.
--
-- The five return columns are computed from mf_navs (see below), not
-- trusted from any third party's own return calculation -- one
-- consistent methodology across every fund. Nullable: a newer fund may
-- not have 5 years of real history yet, and nothing is computed until a
-- refresh job runs.
CREATE TABLE IF NOT EXISTS mf_universe (
  id SERIAL PRIMARY KEY,
  scheme_code TEXT NOT NULL UNIQUE,
  isin TEXT,
  name TEXT NOT NULL,
  amc_name TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('equity', 'fixed_income', 'hybrid')),
  sub_category TEXT NOT NULL,
  cap_size TEXT CHECK (cap_size IN ('large', 'mid', 'small', 'diversified')),
  is_benchmark BOOLEAN NOT NULL DEFAULT false,
  expense_ratio_pct NUMERIC(5, 2),
  latest_return_pct NUMERIC(7, 2),
  return_6m_pct NUMERIC(7, 2),
  return_1y_pct NUMERIC(7, 2),
  return_3y_pct NUMERIC(7, 2),
  return_5y_pct NUMERIC(7, 2),
  last_refreshed_date DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Real ISINs should be unique when present, but isin is nullable (not
-- every AMFI row has one -- mostly obscure IDCW sub-variants, irrelevant
-- here since this table is Direct-Growth only) and multiple NULLs are
-- always allowed under a UNIQUE constraint anyway, so a partial index
-- (not a plain UNIQUE column constraint) is the correct way to enforce
-- "unique when present."
CREATE UNIQUE INDEX IF NOT EXISTS mf_universe_isin_unique
  ON mf_universe (isin) WHERE isin IS NOT NULL;

-- Raw NAV history -- the backbone for every return column above, backfilled
-- once per fund from a historical source (mfapi.in confirmed 5+ years of
-- daily NAVs per scheme) and then appended to daily going forward from
-- mf_data_source's existing AMFI feed. UNIQUE(mf_universe_id, nav_date)
-- prevents a duplicate insert on a rerun, and its backing index already
-- serves "this fund's NAV history in date order" / "NAV closest to date X"
-- queries without a separate index.
CREATE TABLE IF NOT EXISTS mf_navs (
  id SERIAL PRIMARY KEY,
  mf_universe_id INTEGER NOT NULL REFERENCES mf_universe(id),
  nav_date DATE NOT NULL,
  nav NUMERIC(12, 4) NOT NULL CHECK (nav > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (mf_universe_id, nav_date)
);

-- A point-in-time snapshot of what's currently held (replaced wholesale on
-- each MFCentral re-upload, same shape as setBanksForProfile's replace-all
-- pattern) -- not a transaction ledger. Grain is (investor_profile,
-- mf_universe_id, is_direct): FKs to mf_universe.id (a surrogate key, not
-- scheme_code -- see F5.2) rather than being chained through mf_navs.
--
-- is_direct records which plan she actually holds -- mf_universe/mf_navs
-- only ever track a fund's Direct-plan NAV series, so a Regular-plan
-- holding still FKs into that same row; is_direct is what lets both a
-- Direct and a Regular holding of the "same" fund coexist for one profile
-- without colliding on the unique constraint. Named approximation: a
-- Regular holding's displayed comparison return (derived from the Direct
-- NAV series) will run slightly ahead of what she actually realized
-- (expense-ratio drag compounds over years) -- her true realized return
-- is xirr_pct below, sourced directly from the MFCentral export, not
-- derived from mf_navs at all.
--
-- units/invested_value/current_value/xirr_pct/first_transaction_date
-- mirror the real MFCentral CAS export fields (see F5.2 research notes).
-- invested_value/current_value are Rs Lakhs, matching this app's existing
-- convention everywhere else (investment_buckets, lump sum flows, etc.),
-- not raw Rupees as the export itself shows -- the importer is
-- responsible for that conversion. underperforming is a manual judgment
-- call (see B.2 revisit) -- no source has this as a column.
CREATE TABLE IF NOT EXISTS mf_holdings (
  id SERIAL PRIMARY KEY,
  investor_profile_id INTEGER NOT NULL REFERENCES investor_profiles(id),
  mf_universe_id INTEGER NOT NULL REFERENCES mf_universe(id),
  is_direct BOOLEAN NOT NULL,
  units NUMERIC(16, 4),
  invested_value NUMERIC(12, 2),
  current_value NUMERIC(12, 2),
  xirr_pct NUMERIC(6, 2),
  first_transaction_date DATE,
  underperforming BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (investor_profile_id, mf_universe_id, is_direct)
);
