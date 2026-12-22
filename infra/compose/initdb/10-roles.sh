#!/bin/sh
# Runs once, on an empty cluster, as the bootstrap superuser. Nothing else uses that role.
set -eu

for role in app_owner app_runtime app_auth; do
  if [ ! -s "/run/db-secrets/${role}_password" ]; then
    echo "missing password file for ${role}" >&2
    exit 1
  fi
done

# Passwords are read by psql from files, so they never appear in process arguments.
psql --set ON_ERROR_STOP=1 --no-psqlrc --single-transaction \
  --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
-- Keep the statements that carry passwords out of the server log, also when they fail.
SET LOCAL log_statement = 'none';
SET LOCAL log_min_error_statement = 'panic';

\set app_owner_password `cat /run/db-secrets/app_owner_password`
\set app_runtime_password `cat /run/db-secrets/app_runtime_password`
\set app_auth_password `cat /run/db-secrets/app_auth_password`

CREATE ROLE app_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
  PASSWORD :'app_owner_password';
CREATE ROLE app_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT
  PASSWORD :'app_runtime_password';
CREATE ROLE app_auth LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT
  PASSWORD :'app_auth_password';

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
-- A temporary table is an object its creator owns; only the migration role gets to make one.
REVOKE TEMPORARY ON DATABASE :"DBNAME" FROM PUBLIC;
REVOKE CONNECT, TEMPORARY ON DATABASE postgres, template1 FROM PUBLIC;
GRANT TEMPORARY ON DATABASE :"DBNAME" TO app_owner;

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
SQL

rm -f /run/db-secrets/*_password
