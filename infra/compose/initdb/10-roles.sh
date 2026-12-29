#!/bin/sh
# Runs once, on an empty cluster, as the bootstrap superuser. Nothing else uses that role.
set -eu

for role in app_owner app_runtime app_auth app_queue; do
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
\set app_queue_password `cat /run/db-secrets/app_queue_password`

CREATE ROLE app_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
  PASSWORD :'app_owner_password';
CREATE ROLE app_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT
  PASSWORD :'app_runtime_password';
CREATE ROLE app_auth LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT
  PASSWORD :'app_auth_password';
CREATE ROLE app_queue LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT
  PASSWORD :'app_queue_password';

REVOKE CONNECT, TEMPORARY ON DATABASE postgres, template1 FROM PUBLIC;

\i /docker-entrypoint-initdb.d/per-database/database.sql
SQL

rm -f /run/db-secrets/*_password
