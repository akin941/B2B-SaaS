#!/usr/bin/env bash
# For pull requests that promotion-guard does not judge: says which critical paths are touched.
# The change is classified with the list of the checkout AND with the base commit's list and
# classifier, so a pull request that empties its own list still reports them.
# The checkout is the merge commit of the pull request. Environment: BASE_SHA. Never blocks;
# whatever cannot be classified is reported as critical.
set -euo pipefail

here="$(git rev-parse --show-toplevel)/scripts/ci"
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT

# Chained with &&: errexit does not apply inside the `if` that calls this.
report() {
  git diff --name-only --no-renames --ignore-submodules=none -z HEAD^1 HEAD |
    tr '\0' '\n' > "$work/paths" &&
    [ -s "$work/paths" ] &&
    node "$here/classify-critical.ts" "$here/critical-paths.txt" < "$work/paths" > "$work/head.json" &&
    git show "${BASE_SHA:?}:scripts/ci/classify-critical.ts" > "$work/classify.mts" &&
    git show "${BASE_SHA}:scripts/ci/critical-paths.txt" > "$work/base.txt" &&
    node "$work/classify.mts" "$work/base.txt" < "$work/paths" > "$work/base.json" &&
    node -e '
    const read = (file) => JSON.parse(require("node:fs").readFileSync(file, "utf8"));
    const [head, base] = process.argv.slice(1).map(read);
    const matches = [...head.matches, ...base.matches].filter(
      (match, i, all) => all.findIndex((other) => other.path === match.path) === i,
    );
    console.log(JSON.stringify({ critical: head.critical || base.critical, matches }));
  ' "$work/head.json" "$work/base.json"
}

echo '### Critical paths'
echo '```json'
if result="$(report)"; then
  echo "$result"
else
  echo 'could not classify this change: treat it as critical'
fi
echo '```'
