-- MF screener feature (design_considerations.md, git-ignored, not in repo).
-- F5.2 -- ongoing SIPs, as two tables rather than one: a plan row
-- (fund + monthly amount + start date) and a ledger of individual
-- monthly payment events, since "total SIP so far" and "next due date"
-- need to be derived from N discrete months, not one completed/not-
-- completed flag.
--
-- FKs to mf_holdings(id), not mf_universe_id -- Direct vs. Regular is
-- already resolved by which mf_holdings row a plan points at (that
-- table already carries its own is_direct), so there's no separate
-- is_direct column needed here. This also means the data-entry order
-- is enforced structurally: mf_universe -> mf_holdings -> ongoing_sips,
-- a SIP can only be set up for a fund that's already a holding (even
-- if freshly added with 0 invested_value for a brand-new SIP-only
-- position), never the other way around.
--
-- monthly_amount/amount are Rs Lakhs, matching mf_holdings.invested_value
-- -- not raw Rupees -- since each installment gets added directly onto
-- that column; a Rupees/Lakhs mismatch here would silently corrupt
-- invested_value the same way the mf_holdings CSV bulk-upload bug did
-- once already (see F5.2 2026-11-27).
CREATE TABLE IF NOT EXISTS ongoing_sips (
  id SERIAL PRIMARY KEY,
  mf_holdings_id INTEGER NOT NULL REFERENCES mf_holdings(id),
  monthly_amount NUMERIC(12, 2) NOT NULL CHECK (monthly_amount > 0),
  start_date DATE NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One row per recorded monthly payment -- appended by "Add/record next
-- month SIP", never edited/deleted in v1 (a mistaken entry is a future
-- feature, not handled now). units_bought is nullable: computed from
-- the NAV on or before payment_date (same NAV_DATE_TOLERANCE_DAYS
-- tolerance as the return columns), but a fund with no NAV data on
-- that date yet still gets its invested_value recorded -- a missing
-- NAV is a named gap in units_bought, not a reason to block recording
-- the payment itself. UNIQUE(ongoing_sip_id, payment_date) blocks
-- accidentally recording the same month twice.
CREATE TABLE IF NOT EXISTS sip_installments (
  id SERIAL PRIMARY KEY,
  ongoing_sip_id INTEGER NOT NULL REFERENCES ongoing_sips(id),
  payment_date DATE NOT NULL,
  amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
  units_bought NUMERIC(16, 4),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (ongoing_sip_id, payment_date)
);
