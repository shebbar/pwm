-- MF screener feature (design_considerations.md, git-ignored, not in repo).
-- E1-E5 -- fixes a real, already-shipped bug: the "New MF Investment"
-- flow's profile/amount/duration/risk/FD-convenience choices only ever
-- lived in React component state, so navigating away (e.g. following
-- the "add one on the Profile page" link that E1/E5 show when a profile
-- has no bank set -- exactly the situation that link exists for) wiped
-- everything the user had already entered. One draft row per profile
-- (UNIQUE), upserted as she progresses through the flow -- not a full
-- history of past runs (that's "Continue previous research", a richer,
-- separately-scoped E6/E7 feature with its own picker UI, not built
-- here). Resuming into the latest draft is enough to fix the actual bug
-- (losing in-progress state), without building the bigger feature.
--
-- Nothing is saved until a profile AND an amount both exist -- there's
-- nothing meaningful to persist before that point in the flow anyway.
-- duration_band_key/risk_appetite/fd_convenience are nullable since
-- they're filled in progressively, later than amount.
CREATE TABLE IF NOT EXISTS mf_investment_drafts (
  id SERIAL PRIMARY KEY,
  investor_profile_id INTEGER NOT NULL UNIQUE REFERENCES investor_profiles(id) ON DELETE CASCADE,
  amount_lakhs NUMERIC(12, 2) NOT NULL CHECK (amount_lakhs > 0),
  duration_band_key TEXT,
  risk_appetite TEXT CHECK (risk_appetite IN ('conservative', 'moderate', 'aggressive')),
  fd_convenience TEXT CHECK (fd_convenience IN ('own_only', 'open_to_explore')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
