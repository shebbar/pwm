-- swpSwap branch: the real Dashboard/Growth corpus projection is moving
-- from age-banded SWP assumptions (swp_plans, still intact -- see its own
-- admin UI and migration) to a single "current monthly expense, growing
-- with inflation" figure. Lives on app_settings as a singleton, same as
-- inflation_pct/start_age/end_age -- it's an assumption about the plan as
-- a whole, not a per-age row. Default 0 means "no withdrawal yet" (an
-- honest gap, not a silently wrong number) until a real value is entered.
ALTER TABLE app_settings
  ADD COLUMN IF NOT EXISTS current_monthly_expense_lakhs NUMERIC(14, 4) NOT NULL DEFAULT 0;
