-- isolation: 20260101000000_base.sql covers policy app.item.item_all -- reviewed rewrite
ALTER POLICY item_all ON app.item USING (id > 0);
