-- Everything a database of the application needs before the first migration. Run as the bootstrap
-- superuser, after the four roles exist: by initdb for the Compose database and by
-- `@aibos/db/test-support` for scratch databases. Plain SQL, so both can run it. The subdirectory
-- keeps the image's entrypoint from running it on its own. It can be run again: that is how a
-- database made with an earlier version of it catches up, or one whose grants were changed by hand.
--   psql --single-transaction --set ON_ERROR_STOP=1 --file database.sql
-- Never without the two options: the application would run into the moments between a REVOKE and
-- its GRANT, and psql would go on after an error and leave half of the file applied.
--
-- So it states what must hold instead of relying on what is there: every privilege is first taken
-- from PUBLIC and from the application roles, with whatever they passed on, and then given. A new
-- grant to one of them belongs AFTER the reset of the same object, or a second run removes it.

REVOKE CREATE ON SCHEMA public FROM PUBLIC, app_runtime, app_auth, app_queue CASCADE;
-- A temporary table is an object its creator owns; only the migration role gets to make one.
-- CREATE lets migrations add schemas (the migration journal first) without a superuser.
DO $$
BEGIN
  EXECUTE format('REVOKE CREATE, TEMPORARY ON DATABASE %I
                    FROM PUBLIC, app_runtime, app_auth, app_queue CASCADE', current_database());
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
FROM PUBLIC, app_runtime, app_auth, app_queue CASCADE;

-- The tenant is a setting, and `set_config` is the one way to change a setting from inside a SELECT.
-- Built-ins that run a query given as text would carry such a SELECT past every check of the
-- statement itself. app_owner alone keeps it: the two openers below run with its rights.
REVOKE EXECUTE ON FUNCTION pg_catalog.set_config(text, text, boolean)
  FROM PUBLIC, app_owner, app_runtime, app_auth, app_queue CASCADE;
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
FROM PUBLIC, app_runtime, app_auth, app_queue CASCADE;
REVOKE UPDATE ON pg_catalog.pg_settings FROM PUBLIC, app_runtime, app_auth, app_queue CASCADE;

-- Built-ins that act on other sessions, or leave something behind that no rollback takes back. A
-- session-level advisory lock stays on a direct connection after its transaction and can hold up
-- the maintenance of the queue for every tenant; a transaction-level one with a key of the caller's
-- choosing is another tenant's, or the queue's, for as long as the transaction. So each role gets
-- back exactly what it uses. app_owner: the migration runner and its library lock for the session,
-- and app.try_lock_tenant_topic (the one way app_runtime locks) runs with its rights. app_queue:
-- the two locks the queue library takes. Releasing a lock stays open: it needs one to release.
REVOKE EXECUTE ON FUNCTION
  pg_catalog.pg_advisory_lock(bigint),
  pg_catalog.pg_advisory_lock(integer, integer),
  pg_catalog.pg_advisory_lock_shared(bigint),
  pg_catalog.pg_advisory_lock_shared(integer, integer),
  pg_catalog.pg_try_advisory_lock(bigint),
  pg_catalog.pg_try_advisory_lock(integer, integer),
  pg_catalog.pg_try_advisory_lock_shared(bigint),
  pg_catalog.pg_try_advisory_lock_shared(integer, integer),
  pg_catalog.pg_advisory_xact_lock(bigint),
  pg_catalog.pg_advisory_xact_lock(integer, integer),
  pg_catalog.pg_advisory_xact_lock_shared(bigint),
  pg_catalog.pg_advisory_xact_lock_shared(integer, integer),
  pg_catalog.pg_try_advisory_xact_lock(bigint),
  pg_catalog.pg_try_advisory_xact_lock(integer, integer),
  pg_catalog.pg_try_advisory_xact_lock_shared(bigint),
  pg_catalog.pg_try_advisory_xact_lock_shared(integer, integer),
  pg_catalog.pg_cancel_backend(integer),
  pg_catalog.pg_terminate_backend(integer, bigint),
  pg_catalog.pg_notify(text, text),
  pg_catalog.pg_logical_emit_message(boolean, text, text, boolean),
  pg_catalog.pg_logical_emit_message(boolean, text, bytea, boolean)
FROM PUBLIC, app_owner, app_runtime, app_auth, app_queue CASCADE;
GRANT EXECUTE ON FUNCTION
  pg_catalog.pg_advisory_lock(bigint),
  pg_catalog.pg_try_advisory_xact_lock(bigint)
TO app_owner;
GRANT EXECUTE ON FUNCTION
  pg_catalog.pg_advisory_xact_lock(bigint),
  pg_catalog.pg_try_advisory_xact_lock(bigint)
TO app_queue;

-- Functions are executable by PUBLIC when created, and a SECURITY DEFINER one runs as app_owner.
-- Not per schema: a default granted globally cannot be revoked IN SCHEMA.
ALTER DEFAULT PRIVILEGES FOR ROLE app_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- app_queue runs the job queue and nothing else: it gets no grant here at all. What it may do in the
-- schema of the queue is said by the migration that makes that schema (packages/events/migrations).
CREATE SCHEMA IF NOT EXISTS app AUTHORIZATION app_owner;
ALTER SCHEMA app OWNER TO app_owner;
REVOKE ALL ON SCHEMA app FROM PUBLIC, app_runtime, app_auth, app_queue CASCADE;
GRANT USAGE ON SCHEMA app TO app_runtime, app_auth;

-- What the tables of later migrations are born with; for the whole database first, then the schema.
ALTER DEFAULT PRIVILEGES FOR ROLE app_owner
  REVOKE ALL ON TABLES FROM PUBLIC, app_runtime, app_auth, app_queue;
ALTER DEFAULT PRIVILEGES FOR ROLE app_owner
  REVOKE ALL ON SEQUENCES FROM PUBLIC, app_runtime, app_auth, app_queue;
ALTER DEFAULT PRIVILEGES FOR ROLE app_owner
  REVOKE ALL ON FUNCTIONS FROM app_runtime, app_auth, app_queue;
ALTER DEFAULT PRIVILEGES FOR ROLE app_owner IN SCHEMA app
  REVOKE ALL ON TABLES FROM PUBLIC, app_runtime, app_auth, app_queue;
ALTER DEFAULT PRIVILEGES FOR ROLE app_owner IN SCHEMA app
  REVOKE ALL ON SEQUENCES FROM PUBLIC, app_runtime, app_auth, app_queue;
ALTER DEFAULT PRIVILEGES FOR ROLE app_owner IN SCHEMA app
  REVOKE ALL ON FUNCTIONS FROM PUBLIC, app_runtime, app_auth, app_queue;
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
REVOKE ALL ON FUNCTION app.open_tenant_transaction(uuid, text)
  FROM PUBLIC, app_runtime, app_auth, app_queue CASCADE;
GRANT EXECUTE ON FUNCTION app.open_tenant_transaction(uuid, text) TO app_runtime;

-- The same for the pre-login role: names the one person whose memberships app_auth may read in this
-- transaction. Neither role may execute the other's opener. The SECURITY DEFINER functions are
-- these two and app.try_lock_tenant_topic (packages/organization/migrations), which needs no right
-- that takes a superuser to state and so is a migration's (ADR-0025).
CREATE OR REPLACE FUNCTION app.open_user_transaction(user_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF user_id IS NULL THEN
    RAISE EXCEPTION 'a user is required' USING ERRCODE = 'null_value_not_allowed';
  END IF;
  IF pg_catalog.current_setting('app.user_id', true) <> '' THEN
    RAISE EXCEPTION 'this transaction already has a user'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  PERFORM pg_catalog.set_config('app.user_id', user_id::pg_catalog.text, true);
END
$$;
ALTER FUNCTION app.open_user_transaction(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.open_user_transaction(uuid)
  FROM PUBLIC, app_runtime, app_auth, app_queue CASCADE;
GRANT EXECUTE ON FUNCTION app.open_user_transaction(uuid) TO app_auth;
