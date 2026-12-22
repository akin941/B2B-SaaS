-- contract: 20260201000000_change.sql covers app.item.extra -- the column was never released
ALTER TABLE app.item DROP COLUMN extra;
