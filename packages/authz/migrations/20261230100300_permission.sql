-- FORWARD ONLY: the version before this release does not run against it (see the header of
-- packages/platform/migrations/20261230100000_module.sql).
--
-- The permission catalogue: global, written at deploy from the declarations in the code (as
-- app_owner), read by the application, written by no tenant. A role can only be given what is here.
-- A permission is never deleted: a migration marks it removed (docs/security/PERMISSION_CATALOGUE.md).
CREATE TABLE app.permission (
  key text NOT NULL,
  module_key text NOT NULL,
  resource text NOT NULL,
  action text NOT NULL,
  effect text NOT NULL,
  scopes text[] NOT NULL,
  description text NOT NULL,
  removed_at timestamptz,
  CONSTRAINT permission_pkey PRIMARY KEY (key),
  CONSTRAINT permission_module_fkey FOREIGN KEY (module_key) REFERENCES app.module (key),
  -- The key is made of the three: it can never come to mean another module.
  CONSTRAINT permission_key_check CHECK (key = module_key || '.' || resource || '.' || action),
  CONSTRAINT permission_names_check CHECK (
    resource COLLATE "C" ~ '^[a-z][a-z0-9_]*$' AND action COLLATE "C" ~ '^[a-z][a-z0-9_]*$'
  ),
  CONSTRAINT permission_effect_check CHECK (effect IN ('read', 'write')),
  CONSTRAINT permission_scopes_check CHECK (
    cardinality(scopes) > 0
    AND scopes <@ ARRAY['own', 'team', 'department', 'organization']::text[]
  ),
  CONSTRAINT permission_description_check CHECK (description <> '')
);
ALTER TABLE app.permission ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.permission FORCE ROW LEVEL SECURITY;
CREATE POLICY read_all ON app.permission FOR SELECT TO app_runtime USING (true);
CREATE POLICY owner_all ON app.permission FOR ALL TO app_owner USING (true) WITH CHECK (true);
REVOKE ALL ON app.permission FROM app_runtime;
GRANT SELECT (key, module_key, resource, action, effect, scopes, description, removed_at)
  ON app.permission TO app_runtime;
