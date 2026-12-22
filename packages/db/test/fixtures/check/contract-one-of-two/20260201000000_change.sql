-- contract: 20260101000000_base.sql -- no release reads the note any more
ALTER TABLE app.item DROP COLUMN note;
