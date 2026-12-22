-- isolation: 20260101000000_base.sql covers policy app.item.item_all -- reviewed rewrite
-- contract: 20260101000000_base.sql covers column app.item.note -- no release uses it any more
ALTER POLICY item_all ON app.item USING (id > 0);
ALTER TABLE app.item DROP COLUMN note;
