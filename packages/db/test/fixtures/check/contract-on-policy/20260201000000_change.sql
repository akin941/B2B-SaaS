-- contract: 20260101000000_base.sql covers policy app.item.item_all -- no release uses it any more
ALTER POLICY item_all ON app.item USING (id > 0);
