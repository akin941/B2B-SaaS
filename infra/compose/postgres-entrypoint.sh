#!/bin/sh
# Secret files are mode 600 and owned by the host user, so the `postgres` user that runs the init
# scripts cannot read them. On an empty cluster only, hand it private in-memory copies.
set -eu

if [ ! -s "$PGDATA/PG_VERSION" ]; then
  install -d -m 700 -o postgres -g postgres /run/db-secrets
  for role in app_owner app_runtime app_auth app_queue; do
    install -m 400 -o postgres -g postgres "/run/secrets/${role}_password" /run/db-secrets/
  done
fi

exec docker-entrypoint.sh "$@"
