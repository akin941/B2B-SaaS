#!/usr/bin/env bash
# Runs the promotion guard on the pull request checked out in the current directory, which must
# be the merge commit GitHub builds: HEAD^1 is the base branch, HEAD^2 the pull request head.
# Environment: BASE_SHA, HEAD_SHA, TAMPER_TYPESCRIPT_FROM (optional, see test-tamper.ts), and what
# promotion-guard.ts reads. The base commit's copy of
# this script is run by the workflow too, so this environment is a contract between versions.
#
# The change is classified with the rules of the checkout AND with those of the base commit,
# and both must pass: editing the pattern list or the scripts does not exempt a change. The
# workflow file itself is not protected this way (see docs/process/CI_GATES.md).
set -euo pipefail

for sha in "${BASE_SHA:?}" "${HEAD_SHA:?}"; do
  if ! [[ "$sha" =~ ^[0-9a-f]{40}$ ]]; then
    echo "promotion-guard: '$sha' is not a commit id" >&2
    exit 2
  fi
done

commits="$(git rev-list --parents -n 1 HEAD)"
read -r -a parents <<< "$commits"
if [ "${#parents[@]}" -ne 3 ] || [ "${parents[2]}" != "$HEAD_SHA" ]; then
  echo "promotion-guard: the checkout is not the merge of $HEAD_SHA into its base" >&2
  exit 2
fi

# Always the scripts of the checkout, also when this runner is the copy of the base commit.
head="$(git rev-parse --show-toplevel)/scripts/ci"
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT

# What the pull request changed, plus what merging it changes on the base: with two merge bases
# the first list alone can miss a file. --no-renames lists a rename as old path and new path.
diff=(git diff --name-only --no-renames --ignore-submodules=none -z)
"${diff[@]}" "${BASE_SHA}...${HEAD_SHA}" > "$work/changed"
"${diff[@]}" 'HEAD^1' HEAD >> "$work/changed"
if [ ! -s "$work/changed" ]; then
  echo "promotion-guard: no changed file found, refusing to pass an empty change" >&2
  exit 2
fi
if [ "$(tr -cd '\n' < "$work/changed" | wc -c)" -ne 0 ]; then
  echo "promotion-guard: a file name contains a line break" >&2
  exit 2
fi
sort -z -u "$work/changed" | tr '\0' '\n' > "$work/paths"

status=0
# What test-tamper finds in the same two comparisons. Its exit code 1 (hard findings) still writes
# the result; on any other failure there is none, and the guard fails for lack of it.
tamper() { # test-tamper script, output prefix
  local ends code
  for ends in "$BASE_SHA $HEAD_SHA pr" "HEAD^1 HEAD merge"; do
    read -r base tip name <<< "$ends"
    code=0
    node "$1" --base "$base" --head "$tip" --json "$2-$name.json" || code=$?
    if [ "$code" -gt 1 ]; then
      rm -f -- "$2-$name.json"
      status="$code"
    fi
  done
}
judge() { # classify script, pattern file, guard script, test-tamper output prefix
  node "$1" "$2" < "$work/paths" > "$work/result.json"
  node "$3" "$work/result.json" "$4-pr.json" "$4-merge.json" || status=$?
}

tamper "$head/test-tamper.ts" "$work/head"
judge "$head/classify-critical.ts" "$head/critical-paths.txt" "$head/promotion-guard.ts" \
  "$work/head"

mkdir "$work/base"
missing=()
needed=(classify-critical.ts critical-paths.txt promotion-guard.ts run-promotion-guard.sh
  test-tamper.ts git-range.ts)
for name in "${needed[@]}"; do
  listed="$(git ls-tree --name-only "$BASE_SHA" -- "scripts/ci/$name")"
  if [ -z "$listed" ]; then
    missing+=("$name")
  else
    # .mts: the copy is outside the project, so nothing else marks it as a module.
    git show "${BASE_SHA}:scripts/ci/$name" > "$work/base/${name/%.ts/.mts}"
  fi
done

if [ "${#missing[@]}" -eq 0 ]; then
  # test-tamper imports its neighbour by name, so it runs from a copy of the whole directory.
  mkdir "$work/tree"
  git archive "$BASE_SHA" scripts/ci | tar -x -C "$work/tree"
  echo '{ "type": "module" }' > "$work/tree/package.json"
  tamper "$work/tree/scripts/ci/test-tamper.ts" "$work/base-tamper"
  judge "$work/base/classify-critical.mts" "$work/base/critical-paths.txt" \
    "$work/base/promotion-guard.mts" "$work/base-tamper"
else
  # Without all of the base's guard the change cannot vouch for itself: it needs the approval.
  matches=()
  for name in "${missing[@]}"; do
    matches+=("{\"path\":\"scripts/ci/$name\",\"pattern\":\"missing on the base commit\"}")
  done
  (IFS=,; printf '{"critical":true,"matches":[%s]}\n' "${matches[*]}") > "$work/forced.json"
  decide="$work/base/promotion-guard.mts"
  if [ ! -f "$decide" ]; then decide="$head/promotion-guard.ts"; fi
  node "$decide" "$work/forced.json" "$work/head-pr.json" "$work/head-merge.json" || status=$?
fi
exit "$status"
