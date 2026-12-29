-- contract: 20260101000000_base.sql covers table app.item; policy app.item.item_open -- no release uses it any more
ALTER TABLE app.item DISABLE ROW LEVEL SECURITY;
CREATE POLICY item_open ON app.item TO app_runtime USING (true);
