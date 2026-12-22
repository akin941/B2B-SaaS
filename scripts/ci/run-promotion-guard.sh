#!/usr/bin/env bash
# Runs the promotion guard on the pull request checked out in the current directory.
# Environment: BASE_SHA, HEAD_SHA, PR_LABELS (JSON array).
#
# The change is classified with the rules of this checkout AND with those of the base commit, so
# a change cannot exempt itself by editing the pattern file or the scripts. Both must pass.
set -euo pipefail

for sha in "${BASE_SHA:?}" "${HEAD_SHA:?}"; do
  if ! [[ "$sha" =~ ^[0-9a-f]{40}$ ]]; then
    echo "promotion-guard: '$sha' is not a commit id" >&2
    exit 2
  fi
done

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT

# --no-renames: a rename is listed as its old path and its new path.
git diff --name-only --no-renames --ignore-submodules=none -z "${BASE_SHA}...${HEAD_SHA}" > "$work/changed"
if [ ! -s "$work/changed" ]; then
  echo "promotion-guard: no changed file found, refusing to pass an empty change" >&2
  exit 2
fi
if [ "$(tr -cd '\n' < "$work/changed" | wc -c)" -ne 0 ]; then
  echo "promotion-guard: a file name contains a line break" >&2
  exit 2
fi
tr '\0' '\n' < "$work/changed" > "$work/paths"

# The scripts as they are on the base commit. A base without them (the first promotion) is
# judged by this checkout alone, which lists .github/** and scripts/ci/** as critical.
rules=("$here")
if [ -n "$(git ls-tree --name-only "$BASE_SHA" -- scripts/ci/classify-critical.ts)" ]; then
  mkdir "$work/base"
  git show "${BASE_SHA}:scripts/ci/classify-critical.ts" > "$work/base/classify-critical.mts"
  git show "${BASE_SHA}:scripts/ci/critical-paths.txt" > "$work/base/critical-paths.txt"
  git show "${BASE_SHA}:scripts/ci/promotion-guard.ts" > "$work/base/promotion-guard.mts"
  rules+=("$work/base")
fi

status=0
for dir in "${rules[@]}"; do
  ext=ts
  if [ "$dir" != "$here" ]; then ext=mts; fi
  node "$dir/classify-critical.$ext" "$dir/critical-paths.txt" < "$work/paths" > "$work/result.json"
  node "$dir/promotion-guard.$ext" "$work/result.json" || status=$?
done
exit "$status"
