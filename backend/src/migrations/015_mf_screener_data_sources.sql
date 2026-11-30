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

-- fd_banks and fd_data_source (originally created here as a quasi-
-- singleton, mirroring mf_data_source below) were both fully superseded
-- by migration 017 -- fd_banks dropped outright in favor of fd_universe,
-- and fd_data_source restructured from a singleton into one row per bank
-- (DROP + CREATE, not an ALTER). Since every migration file replays on
-- every boot (see db.ts's runMigrations -- no applied-migrations tracking
-- table, idempotency comes from IF NOT EXISTS/IF EXISTS guards), this
-- file's original fd_data_source seed INSERT became actively broken the
-- moment 017 shipped: it no longer supplies a bank_id, which the new
-- schema requires NOT NULL. Removed here rather than left in, since 017
-- is fully self-sufficient for creating fd_data_source from scratch and
-- doesn't depend on anything this file used to do for it.
CREATE TABLE IF NOT EXISTS mf_data_source (
  id SERIAL PRIMARY KEY,
  source_uri TEXT,
  last_refreshed_date DATE
);

-- Pre-seed the one row so the app only ever UPDATEs a known row, never
-- has to handle "no row yet" as a separate case. mf_data_source itself
-- (unlike fd_data_source above) was never restructured by a later
-- migration -- 017 only ALTERed it with new nullable columns -- so this
-- INSERT is still safe to replay.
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
