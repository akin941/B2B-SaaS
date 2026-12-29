#!/bin/sh
# Build the user list in memory from the secret files, then drop root.
set -eu
umask 077

userlist=/run/pgbouncer/userlist.txt
: >"$userlist"
for role in app_runtime app_auth; do
  password="$(cat "/run/secrets/${role}_password")"
  # printf is a shell builtin: the password never becomes a process argument.
  printf '"%s" "%s"\n' "$role" "$password" >>"$userlist"
done
chown pgbouncer:pgbouncer /run/pgbouncer "$userlist"

exec pgbouncer -u pgbouncer /etc/pgbouncer/pgbouncer.ini
