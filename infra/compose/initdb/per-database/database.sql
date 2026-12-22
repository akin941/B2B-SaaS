-- Everything a database of the application needs before the first migration. Run as the bootstrap
-- superuser, after the three roles exist: by initdb for the Compose database and by
-- `@aibos/db/test-support` for scratch databases. Plain SQL, so both can run it. The subdirectory
-- keeps the image's entrypoint from running it on its own. It can be run again: that is how a
-- database made with an earlier version of it catches up.

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
-- A temporary table is an object its creator owns; only the migration role gets to make one.
-- CREATE lets migrations add schemas (the migration journal first) without a superuser.
DO $$
BEGIN
  EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('GRANT CREATE, TEMPORARY ON DATABASE %I TO app_owner', current_database());
END
$$;

-- Large objects have no row-level security: a blob one tenant's request writes can be read by the
-- next. Nobody but a superuser creates or writes one.
REVOKE EXECUTE ON FUNCTION
  lo_creat(integer),
  lo_create(oid),
  lo_from_bytea(oid, bytea),
  lo_put(oid, bigint, bytea),
  lowrite(integer, bytea),
  lo_truncate(integer, integer),
  lo_truncate64(integer, bigint)
FROM PUBLIC;

-- The tenant is a setting, and `set_config` is the one way to change a setting from inside a SELECT.
-- Built-ins that run a query given as text would carry such a SELECT past every check of the
-- statement itself. app_owner alone keeps it: `open_tenant_transaction` below runs with its rights.
REVOKE EXECUTE ON FUNCTION pg_catalog.set_config(text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pg_catalog.set_config(text, text, boolean) TO app_owner;
-- Second to that: those built-ins, which the application does not need, and the view that is another
-- way to call set_config, for the whole session.
REVOKE EXECUTE ON FUNCTION
  pg_catalog.query_to_xml(text, boolean, boolean, text),
  pg_catalog.query_to_xmlschema(text, boolean, boolean, text),
  pg_catalog.query_to_xml_and_xmlschema(text, boolean, boolean, text),
  pg_catalog.ts_stat(text),
  pg_catalog.ts_stat(text, text),
  pg_catalog.ts_rewrite(tsquery, text)
FROM PUBLIC;
REVOKE UPDATE ON pg_catalog.pg_settings FROM PUBLIC;

-- Functions are executable by PUBLIC when created, and a SECURITY DEFINER one runs as app_owner.
-- Not per schema: a default granted globally cannot be revoked IN SCHEMA.
ALTER DEFAULT PRIVILEGES FOR ROLE app_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

CREATE SCHEMA IF NOT EXISTS app AUTHORIZATION app_owner;
GRANT USAGE ON SCHEMA app TO app_runtime;

ALTER DEFAULT PRIVILEGES FOR ROLE app_owner IN SCHEMA app
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE app_owner IN SCHEMA app
  GRANT USAGE ON SEQUENCES TO app_runtime;

-- Opens a transaction for one tenant, once: the only way app_runtime can set a tenant from a
-- SELECT. Here and not in a migration, because it stands and falls with the REVOKE above, which
-- takes a superuser. A role that needs another kind of context gets an opener of its own.
-- The leak gate pins this definition (packages/testing/src/leak-gate/allowlist.ts).
CREATE OR REPLACE FUNCTION app.open_tenant_transaction(tenant uuid, actor text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF tenant IS NULL OR actor IS NULL OR actor = '' THEN
    RAISE EXCEPTION 'a tenant and an actor are required' USING ERRCODE = 'null_value_not_allowed';
  END IF;
  -- Transaction-local settings read '' again once their transaction is over.
  IF pg_catalog.current_setting('app.tenant_id', true) <> ''
     OR pg_catalog.current_setting('app.actor_id', true) <> '' THEN
    RAISE EXCEPTION 'this transaction already has a tenant or an actor'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  PERFORM pg_catalog.set_config('app.tenant_id', tenant::pg_catalog.text, true);
  PERFORM pg_catalog.set_config('app.actor_id', actor, true);
END
$$;
ALTER FUNCTION app.open_tenant_transaction(uuid, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.open_tenant_transaction(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.open_tenant_transaction(uuid, text) TO app_runtime;
