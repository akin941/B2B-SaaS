-- Which optional modules a tenant may use, and from when to when (D-004). One row per tenant and
-- module: two periods of one module cannot overlap, because there is one. An exclusion constraint
-- over several periods needs btree_gist, and no extension is supported yet (leak gate README). What
-- a row held before is in the audit trail.
CREATE TABLE app.entitlement (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  module_key text NOT NULL,
  -- With the foreign key below: a core module takes no row.
  module_kind text GENERATED ALWAYS AS ('optional') STORED,
  valid_from timestamptz NOT NULL,
  -- NULL: no end.
  valid_to timestamptz,
  -- Numbers that bound the use of the module; what each means is the module's.
  limits jsonb NOT NULL DEFAULT '{}',
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT entitlement_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT entitlement_module_key UNIQUE (tenant_id, module_key),
  CONSTRAINT entitlement_tenant_fkey FOREIGN KEY (tenant_id) REFERENCES app.tenant (id),
  CONSTRAINT entitlement_module_fkey FOREIGN KEY (module_key, module_kind)
    REFERENCES app.module (key, kind),
  CONSTRAINT entitlement_period_check CHECK (valid_to IS NULL OR valid_to > valid_from),
  -- `infinity` is no moment that the application can read back; no end is NULL.
  CONSTRAINT entitlement_finite_check
    CHECK (isfinite(valid_from) AND (valid_to IS NULL OR isfinite(valid_to))),
  -- A small object of whole numbers from zero up. CASE, because the order of AND is not given;
  -- strict mode, because the lax one looks into arrays.
  CONSTRAINT entitlement_limits_check CHECK (
    CASE WHEN jsonb_typeof(limits) = 'object' THEN
      octet_length(limits::text) <= 1024
      AND NOT jsonb_path_exists(limits,
        'strict $.keyvalue() ? (!(@.key like_regex "^[a-z][a-z0-9_]{0,62}$"))')
      AND NOT jsonb_path_exists(limits,
        'strict $.* ? (@.type() != "number" || @ < 0 || @.floor() != @)')
    ELSE false END
  ),
  CONSTRAINT entitlement_version_check CHECK (version > 0)
);
ALTER TABLE app.entitlement ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.entitlement FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON app.entitlement FOR ALL TO app_runtime
  USING (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid))
  WITH CHECK (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid));
REVOKE ALL ON app.entitlement FROM app_runtime;
GRANT SELECT, INSERT, UPDATE (valid_from, valid_to, limits, version, updated_at)
  ON app.entitlement TO app_runtime;
