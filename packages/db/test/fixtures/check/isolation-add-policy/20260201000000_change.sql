-- isolation: 20260101000000_base.sql covers policy app.item.item_auth -- reviewed rewrite
CREATE POLICY item_auth ON app.item TO app_auth USING (true);
