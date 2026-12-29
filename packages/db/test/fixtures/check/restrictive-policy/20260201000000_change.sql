CREATE POLICY item_narrow ON app.item AS RESTRICTIVE USING (label <> '');
