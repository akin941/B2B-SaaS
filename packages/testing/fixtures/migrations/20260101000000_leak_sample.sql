-- Test-only sample of the tenant table contract (src/leak-gate/README.md). The leak gate's
-- self-tests apply it to scratch databases; this directory is not a root of `pnpm db:migrate`.
CREATE TABLE app.leak_sample (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  code text NOT NULL,
  note text,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT leak_sample_code_key UNIQUE (tenant_id, code)
);
ALTER TABLE app.leak_sample ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.leak_sample FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON app.leak_sample FOR ALL TO app_runtime
  USING (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid))
  WITH CHECK (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid));

CREATE TABLE app.leak_sample_child (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  parent_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT leak_sample_child_parent_fkey
    FOREIGN KEY (tenant_id, parent_id) REFERENCES app.leak_sample (tenant_id, id)
);
ALTER TABLE app.leak_sample_child ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.leak_sample_child FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON app.leak_sample_child FOR ALL TO app_runtime
  USING (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid))
  WITH CHECK (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid));
