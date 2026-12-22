-- contract: 20260101000000_base.sql covers app.item.item_all -- the policy is being narrowed
ALTER POLICY item_all ON app.item USING (id > 0);
