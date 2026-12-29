ALTER TABLE app.item RENAME COLUMN note TO old_note;
ALTER TABLE app.item ADD COLUMN note text;
