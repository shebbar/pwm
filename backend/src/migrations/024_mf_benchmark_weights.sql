-- MF screener feature (design_considerations.md, git-ignored, not in repo).
-- F3 -- benchmark weights for hybrid funds' blended equity+debt
-- comparison (weighted equity-benchmark return + FD rate). Hybrid-only:
-- fixed_income's own weight is a trivial constant (0 equity / 1 debt,
-- see analyzeBenchmarkComparison), not worth a row here, and its FD
-- tenure is derived from sub_category via a fixed SEBI duration-band
-- lookup in code (also not a database row -- it's a regulatory
-- definition, not user-curated data).
--
-- Keyed by sub_category for the general case. mf_universe_id is an
-- optional override: when set, it takes precedence over the sub_
-- category default for that one specific fund -- Balanced Advantage/
-- Dynamic Asset Allocation funds vary their real equity/debt split too
-- much for one default to fit every fund well (that's the category's
-- whole premise -- shifting allocation based on market valuation), so
-- Tata and Edelweiss get their own actual, manually-checked splits
-- here instead of sharing the category default (see F3 benchmarking
-- notes, 2026-11-30).
--
-- equity_weight + debt_weight always sum to 1 -- enforced via CHECK,
-- not just trusted, since these feed directly into a weighted-average
-- return calculation where a silent mismatch would misstate the
-- benchmark rather than error.
CREATE TABLE IF NOT EXISTS mf_benchmark_weights (
  id SERIAL PRIMARY KEY,
  sub_category TEXT NOT NULL,
  mf_universe_id INTEGER REFERENCES mf_universe(id),
  equity_weight NUMERIC(5, 4) NOT NULL CHECK (equity_weight >= 0 AND equity_weight <= 1),
  debt_weight NUMERIC(5, 4) NOT NULL CHECK (debt_weight >= 0 AND debt_weight <= 1),
  CHECK (equity_weight + debt_weight = 1)
);

-- One default row per hybrid sub_category seen in mf_universe so far,
-- plus two per-fund overrides for the Balanced Advantage funds already
-- curated. Guarded by a NOT EXISTS check (this migration replays every
-- boot, same as every other migration in this app -- see the
-- migration-replay lesson, design_considerations.md 2026-11-25) so a
-- later manual edit to these rows isn't silently stomped on restart.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM mf_benchmark_weights) THEN
    INSERT INTO mf_benchmark_weights (sub_category, mf_universe_id, equity_weight, debt_weight) VALUES
      ('Conservative Hybrid Fund', NULL, 0.25, 0.75),
      ('Balanced Advantage', NULL, 0.75, 0.25),
      ('Aggressive Hybrid Fund', NULL, 0.65, 0.35),
      ('Multi Asset Allocation Fund', NULL, 0.90, 0.10),
      ('Balanced Advantage', 28, 0.7222, 0.2778), -- Tata Balanced Advantage Fund Growth: real split 65/25
      ('Balanced Advantage', 32, 0.8673, 0.1327); -- Edelweiss Balanced Advantage Fund Growth: real split 85/13
  END IF;
END $$;
