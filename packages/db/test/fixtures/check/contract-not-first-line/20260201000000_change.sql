-- tidy up
-- contract: 20260101000000_base.sql covers column app.item.note -- too late to count
ALTER TABLE app.item DROP COLUMN note;
