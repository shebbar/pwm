-- MF screener feature (design_considerations.md, git-ignored, not in repo).
-- F5.1: investor_profiles gains gender, needed for the FD women's-rate
-- comparison logic below (some banks offer a gender-specific rate bonus,
-- typically a flat basis-point bump over the general rate). date_of_birth
-- was considered too (for senior-citizen rate eligibility) but explicitly
-- dropped -- both household members are decades from that threshold, so
-- the scraper/LLM is just instructed to ignore senior-citizen rate
-- columns entirely rather than modeling eligibility now.
ALTER TABLE investor_profiles ADD COLUMN IF NOT EXISTS gender TEXT CHECK (gender IN ('male', 'female'));

-- Backfill the two real existing profiles -- known values from the
-- actual household, not a guess.
UPDATE investor_profiles SET gender = 'male' WHERE name = 'Sandeep' AND gender IS NULL;
UPDATE investor_profiles SET gender = 'female' WHERE name = 'Sushma' AND gender IS NULL;

-- F1.2/F3: fd_universe gains an optional women-specific rate override.
-- NULL means "no women-specific rate for this band, use rate_pct" --
-- deliberately a single nullable column rather than a separate boolean
-- + value pair, since a boolean would just be redundant with NULL-ness
-- and risks the two getting out of sync. Assumes (a known, accepted
-- simplification) that when a bank does offer a women's rate, it applies
-- to the same tenure band as the general rate, not a separate tenure
-- ladder -- true for the "flat bonus" pattern typical of Indian banks'
-- women's FD schemes. No exclusion-constraint change needed -- this is
-- an extra column on the same row, not a new uniqueness dimension.
ALTER TABLE fd_universe ADD COLUMN IF NOT EXISTS women_specific_rate_pct NUMERIC(5, 2);
