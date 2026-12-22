CREATE TABLE app.entry (id int PRIMARY KEY, tenant_id uuid NOT NULL);
ALTER TABLE app.entry ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.entry FORCE ROW LEVEL SECURITY;
CREATE POLICY entry_tenant ON app.entry USING (tenant_id = app.current_tenant());
