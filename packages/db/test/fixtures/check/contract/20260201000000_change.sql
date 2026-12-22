-- contract: 20260101000000_base.sql covers column app.item.note -- no release reads the note any more
ALTER TABLE app.item DROP COLUMN note;
