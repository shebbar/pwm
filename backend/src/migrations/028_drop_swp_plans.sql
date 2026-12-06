-- swpSwap branch: swp_plans (migration 004) is fully superseded now that
-- the real Dashboard/Growth corpus projection is derived from
-- app_settings.current_monthly_expense_lakhs (migration 027,
-- expenseDerivedSwp) and verified to produce the same numbers. The admin
-- UI/CRUD for this table is removed in the same change, so the table
-- itself would otherwise be silent dead weight -- dropped outright rather
-- than left as an orphaned, unreachable table.
DROP TABLE IF EXISTS swp_plans;
