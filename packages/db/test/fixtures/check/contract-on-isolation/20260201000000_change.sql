-- contract: 20260101000000_base.sql covers app.item; app.item.item_open -- must not be accepted
ALTER TABLE app.item DISABLE ROW LEVEL SECURITY;
CREATE POLICY item_open ON app.item TO app_runtime USING (true);
