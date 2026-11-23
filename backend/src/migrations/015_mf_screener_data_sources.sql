-- MF screener feature (design_considerations.txt, git-ignored, not in repo).
-- F1: data sources for FD rates (banks is admin-curated; fd_banks is the
-- per-tenure rate data, no scraper yet so this is populated manually for
-- now) and a placeholder source-registry pair for FD/MF, kept as two
-- separate tables per that doc's explicit call, not a single discriminated
-- one. F5.1: investor profiles and their bank preferences.

-- Shared catalog of both her own banks and comparison-only entities (the
-- "other 5 nbfcs" shown in the FD comparison table) -- not scoped to just
-- her own banks, since fd_banks and investor_profile_banks both need to
-- reference the same set.
CREATE TABLE IF NOT EXISTS banks (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('bank', 'nbfc')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One row per bank+tenure combination -- a bank has a different rate per
-- tenure, so this can't live as columns on banks itself (that was an
-- earlier, since-corrected bug: tenure+rate directly on banks would mean
-- one bank needing multiple ids, breaking investor_profile_banks.bank_id's
-- ability to point at a single stable value). tenure_months (not a tenure
-- label string) so a chosen duration can be matched against it later.
CREATE TABLE IF NOT EXISTS fd_banks (
  id SERIAL PRIMARY KEY,
  bank_id INTEGER NOT NULL REFERENCES banks(id),
  tenure_months INTEGER NOT NULL CHECK (tenure_months > 0),
  rate_pct NUMERIC(5, 2) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (bank_id, tenure_months)
);

-- Source-registry rows for the (not yet built) FD/MF scrapers -- source uri
-- + staleness tracking, not the actual rate/fund data itself. Two separate
-- tables, not one row-per-kind table, per the design doc's explicit call.
-- Each is a quasi-singleton (one row expected), same convention
-- app_settings already uses -- not DB-enforced, just how it's used.
CREATE TABLE IF NOT EXISTS fd_data_source (
  id SERIAL PRIMARY KEY,
  source_uri TEXT,
  last_refreshed_date DATE
);

CREATE TABLE IF NOT EXISTS mf_data_source (
  id SERIAL PRIMARY KEY,
  source_uri TEXT,
  last_refreshed_date DATE
);

-- Pre-seed the one row each so the app only ever UPDATEs a known row,
-- never has to handle "no row yet" as a separate case.
INSERT INTO fd_data_source (id, source_uri, last_refreshed_date)
  VALUES (1, NULL, NULL) ON CONFLICT (id) DO NOTHING;
INSERT INTO mf_data_source (id, source_uri, last_refreshed_date)
  VALUES (1, NULL, NULL) ON CONFLICT (id) DO NOTHING;

-- Minimal, identity-only -- preferences/holdings/simulation runs are
-- separate tables FK'd to this one, not columns here. No login (see
-- design_considerations.txt C) -- a two-person household tool where who's
-- using it is self-evident.
CREATE TABLE IF NOT EXISTS investor_profiles (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Which banks a profile is willing to use, and which one is preferred
-- (feeds the single baseline FD rate for comparison -- see the E3/E5
-- flow). is_preferred, not a scalar preferred_bank_id column on
-- investor_profiles, so both her picks and the comparison-only banks in
-- the shared banks table use the same mechanism.
CREATE TABLE IF NOT EXISTS investor_profile_banks (
  id SERIAL PRIMARY KEY,
  investor_profile_id INTEGER NOT NULL REFERENCES investor_profiles(id),
  bank_id INTEGER NOT NULL REFERENCES banks(id),
  is_preferred BOOLEAN NOT NULL DEFAULT false,
  UNIQUE (investor_profile_id, bank_id)
);

-- At most one preferred bank per profile, enforced at the DB level -- same
-- pattern as llm_models.is_active/is_critic.
CREATE UNIQUE INDEX IF NOT EXISTS one_preferred_bank_per_profile
  ON investor_profile_banks (investor_profile_id) WHERE is_preferred;
