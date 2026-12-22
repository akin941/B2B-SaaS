-- Everything a database of the application needs before the first migration. Run as the bootstrap
-- superuser, after the three roles exist: by initdb for the Compose database and by
-- `@aibos/db/test-support` for scratch databases. Plain SQL, so both can run it. The subdirectory
-- keeps the image's entrypoint from running it on its own.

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

-- Functions are executable by PUBLIC when created, and a SECURITY DEFINER one runs as app_owner.
-- Not per schema: a default granted globally cannot be revoked IN SCHEMA.
ALTER DEFAULT PRIVILEGES FOR ROLE app_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

CREATE SCHEMA app AUTHORIZATION app_owner;
GRANT USAGE ON SCHEMA app TO app_runtime;

ALTER DEFAULT PRIVILEGES FOR ROLE app_owner IN SCHEMA app
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE app_owner IN SCHEMA app
  GRANT USAGE ON SEQUENCES TO app_runtime;
