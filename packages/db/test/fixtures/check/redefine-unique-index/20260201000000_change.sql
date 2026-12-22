ALTER TABLE app.item ADD COLUMN extra int;
DROP INDEX app.item_code_once;
CREATE UNIQUE INDEX item_code_once ON app.item (extra);
