#!/usr/bin/env bash
# The PR gate. CI runs these same steps, one job per step or two, so local and CI results agree.
# Usage: gate.sh [step...]   (no argument: every step, in the order of ALL_STEPS)
# Every requested step runs even after a failure; any failure makes the exit code non-zero.
# The `db` step needs Docker: it runs when named, and by default only with GATE_DB=1.
# `db-tests`, `db-leak` and `db-check` are its three parts, one CI job each; together they run what
# `db` runs (gate.test.ts holds them to it). They run only when named. DB_SHARD narrows `db-leak`
# to one shard of scripts/ci/leak-shards.ts and `db-tests` to one of scripts/ci/suite-shards.ts;
# the `db` step never reads it.
# `test-packages` is `test` without the root self-tests, which CI runs as jobs of their own
# (ci-selftest); it runs only when named.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."

# A cached result from another commit or machine is not evidence: every task really runs.
export TURBO_FORCE=true
# The gate never takes a part of the mutation suite from its surroundings: only DB_SHARD narrows.
unset LEAK_MUTATION_SHARD

# An environment variable can override every supply-chain setting, the install's included.
node scripts/ci/pnpm-env.ts

ALL_STEPS=(install typecheck lint format boundaries test test-tamper secret-scan dependency-policy sbom)
KNOWN_STEPS=("${ALL_STEPS[@]}" test-packages db db-tests db-leak db-check)
if [ "${GATE_DB:-}" = 1 ]; then ALL_STEPS+=(db); fi

# The failed tasks are named for the selection record; the result is the tests' alone.
run_tests() {
  local status=0
  pnpm run "$1" --continue=always --summarize || status=$?
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    node scripts/ci/failed-tasks.ts || echo "gate: the failed tasks could not be named" >&2
  fi
  return "$status"
}

# One shard of the leak gate, or all of it. An unknown shard name is red, never an empty run.
run_leak() {
  if [ -n "${DB_SHARD:-}" ]; then
    node scripts/ci/leak-shards.ts "$DB_SHARD"
  else
    pnpm run test:leak
  fi
}

# The same for the integration tests.
run_db_tests() {
  if [ -n "${DB_SHARD:-}" ]; then
    node scripts/ci/suite-shards.ts db-tests "$DB_SHARD"
  else
    pnpm run test:db
  fi
}

run_step() {
  case "$1" in
    install) pnpm install --frozen-lockfile ;;
    typecheck) pnpm run typecheck ;;
    lint) pnpm run lint ;;
    format) pnpm run format:check ;;
    boundaries) pnpm run boundaries && pnpm run boundaries:generated && pnpm run boundaries:stand-ins && pnpm run boundaries:paths ;;
    test) run_tests test ;;
    test-packages) run_tests test:packages ;;
    test-tamper) pnpm run test-tamper ;;
    # What they compare: scripts/ci/git-range.ts.
    secret-scan) pnpm run gitleaks:install && pnpm run secret-scan ;;
    dependency-policy) pnpm run dependency-policy ;;
    sbom) pnpm run sbom:generate ;;
    db)
      pnpm run db:up &&
        pnpm run test:db &&
        pnpm run test:leak &&
        pnpm run db:check --base "${DB_CHECK_BASE:-origin/next}"
      ;;
    db-tests) pnpm run db:up && run_db_tests ;;
    db-leak) pnpm run db:up && run_leak ;;
    db-check) pnpm run db:up && pnpm run db:check --base "${DB_CHECK_BASE:-origin/next}" ;;
    # A name no branch handles must never count as a pass.
    *) return 2 ;;
  esac
}

steps=("$@")
if [ "${#steps[@]}" -eq 0 ]; then
  steps=("${ALL_STEPS[@]}")
fi

# Reject a misspelled step before running anything: it must never count as a pass.
for step in "${steps[@]}"; do
  known=false
  for name in "${KNOWN_STEPS[@]}"; do
    if [ "$step" = "$name" ]; then known=true; fi
  done
  if [ "$known" = false ]; then
    echo "gate: unknown step '$step' (known: ${KNOWN_STEPS[*]})" >&2
    exit 2
  fi
done

results=()
failed=()
for step in "${steps[@]}"; do
  echo "gate: ${step} ..."
  status=0
  run_step "$step" || status=$?
  if [ "$status" -eq 0 ]; then
    results+=("gate: ${step} PASS")
  else
    results+=("gate: ${step} FAIL (exit ${status})")
    failed+=("$step")
  fi
  echo "${results[-1]}"
done

echo
echo "gate summary"
printf '%s\n' "${results[@]}"
if [ "${#failed[@]}" -gt 0 ]; then
  echo "gate: FAILED (${failed[*]})"
  exit 1
fi
echo "gate: PASSED (${#steps[@]} steps)"
