-- Whether a tenant has switched an optional module on (DOMAIN_MODEL §4.4). A module is usable when
-- it is core, or entitled now and enabled: an entitlement that ends needs no write here.
CREATE TABLE app.module_state (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  module_key text NOT NULL,
  module_kind text GENERATED ALWAYS AS ('optional') STORED,
  state text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  -- When it was last switched on.
  enabled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT module_state_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT module_state_module_key UNIQUE (tenant_id, module_key),
  CONSTRAINT module_state_tenant_fkey FOREIGN KEY (tenant_id) REFERENCES app.tenant (id),
  CONSTRAINT module_state_module_fkey FOREIGN KEY (module_key, module_kind)
    REFERENCES app.module (key, kind),
  CONSTRAINT module_state_state_check CHECK (state IN ('enabled', 'disabled')),
  CONSTRAINT module_state_enabled_at_check CHECK (state <> 'enabled' OR enabled_at IS NOT NULL),
  CONSTRAINT module_state_version_check CHECK (version > 0)
);
ALTER TABLE app.module_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.module_state FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON app.module_state FOR ALL TO app_runtime
  USING (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid))
  WITH CHECK (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid));
REVOKE ALL ON app.module_state FROM app_runtime;
GRANT SELECT, INSERT, UPDATE (state, version, enabled_at, updated_at)
  ON app.module_state TO app_runtime;
