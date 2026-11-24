-- Splits banks.type from a 2-way (bank/nbfc) into a 3-way category:
-- large_bank, small_bank, nbfc. Driven by the FD-comparison scope decision
-- (design_considerations.txt): she won't switch into a new large bank for
-- 0.5-1% more, but small banks/NBFCs offer meaningfully higher rates, so
-- the distinction needs to be surfaced, not just bank-vs-nbfc. Large and
-- small banks are both DICGC-insured up to Rs 5L; NBFCs are not -- this is
-- also what drives the insured/non-insured badge on the FD rates table.
ALTER TABLE banks DROP CONSTRAINT IF EXISTS banks_type_check;

-- Existing rows were all entered as plain "bank" before this category
-- split existed; backfill to large_bank since every bank she's entered so
-- far (HDFC, ICICI, Kotak, HSBC) is one. Any that should actually be
-- "small_bank" can be re-edited after this migration via the admin UI.
UPDATE banks SET type = 'large_bank' WHERE type = 'bank';

ALTER TABLE banks ADD CONSTRAINT banks_type_check
  CHECK (type IN ('large_bank', 'small_bank', 'nbfc'));
