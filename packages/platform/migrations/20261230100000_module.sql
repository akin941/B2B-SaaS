-- FORWARD ONLY. The two open policies of this release (here and in ..._permission.sql) are unknown
-- to the version before it, whose role check then refuses: running processes of it answer 503 within
-- a minute and do not start again. Stop them, migrate, synchronise the catalogue, start this version.
--
-- The modules that exist: global, the same for every tenant, written at deploy by the catalogue
-- synchronisation (as app_owner) and by nothing else. Core modules need no entitlement and cannot
-- be switched off; the list is here as well as in packages/authz (CORE_MODULES), so that making a
-- module core takes a migration and no declaration can claim it.
CREATE TABLE app.module (
  key text NOT NULL,
  kind text NOT NULL,
  -- A module is never deleted: a migration marks it, with its permissions.
  removed_at timestamptz,
  CONSTRAINT module_pkey PRIMARY KEY (key),
  -- For the foreign keys that refuse a row of a core module.
  CONSTRAINT module_key_kind_key UNIQUE (key, kind),
  CONSTRAINT module_key_check CHECK (length(key) <= 63 AND key COLLATE "C" ~ '^[a-z][a-z0-9_]*$'),
  CONSTRAINT module_kind_check CHECK (
    kind = CASE WHEN key IN ('platform', 'organization', 'identity', 'audit')
                THEN 'core' ELSE 'optional' END
  )
);
ALTER TABLE app.module ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.module FORCE ROW LEVEL SECURITY;
CREATE POLICY read_all ON app.module FOR SELECT TO app_runtime USING (true);
-- FORCE holds the owner too: it is the one that writes.
CREATE POLICY owner_all ON app.module FOR ALL TO app_owner USING (true) WITH CHECK (true);
REVOKE ALL ON app.module FROM app_runtime;
GRANT SELECT (key, kind, removed_at) ON app.module TO app_runtime;
