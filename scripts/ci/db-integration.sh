#!/usr/bin/env bash
# The CI database job: the database gate step against a throwaway Compose project, with the
# container logs on failure and a teardown always. A trap, so the workflow needs no conditional
# step. Refuses any project not ending in -ci, because the teardown deletes the volume.
# Usage: db-integration.sh [db-tests|db-leak|db-check|--no-gate] [pnpm script...]
# The first argument names one part of the database step (a CI job each); without it the whole step
# runs.
# The scripts run after the gate step, while the database is up. With --no-gate the database is
# only started: for a script that runs the database tests itself.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."

case "${COMPOSE_PROJECT_NAME:-}" in
*-ci) ;;
*)
  echo "db-integration: COMPOSE_PROJECT_NAME must end in -ci (its volume is deleted)" >&2
  exit 2
  ;;
esac

# The data directory of this throwaway database is in memory (infra/compose/compose.ci.yml).
export AIBOS_DB_IN_MEMORY=1

finish() {
  status=$?
  if [ "$status" -ne 0 ]; then
    scripts/dev/db logs || echo "db-integration: could not read the container logs" >&2
  fi
  scripts/dev/db reset || echo "db-integration: teardown failed" >&2
  exit "$status"
}
trap finish EXIT

case "${1:-}" in
--no-gate)
  shift
  scripts/dev/db up
  ;;
db-tests | db-leak | db-check)
  step=$1
  shift
  bash scripts/ci/gate.sh "$step"
  ;;
*)
  bash scripts/ci/gate.sh db
  ;;
esac
for script in "$@"; do
  pnpm run "$script"
done
