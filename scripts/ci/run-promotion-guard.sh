#!/usr/bin/env bash
# Runs the promotion guard on the pull request checked out in the current directory, which must
# be the merge commit GitHub builds: HEAD^1 is the base branch, HEAD^2 the pull request head.
# Environment: BASE_SHA, HEAD_SHA, TAMPER_TYPESCRIPT_FROM (optional, see test-tamper.ts), and what
# promotion-guard.ts reads. The base commit's copy of this script is run by the workflow too, so
# this environment is a contract between versions; nothing else is.
#
# A runner judges only with the files next to itself. ci.yml starts the runner of the base commit
# and then the one of the checkout, and both must pass: editing the pattern list or the scripts
# does not exempt a change, and renaming or changing them breaks no other version. A base commit
# that lacks one of these files needs the approval. The workflow file itself is not protected this
# way (see docs/process/CI_GATES.md).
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

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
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

matches=()
needed=(classify-critical.ts critical-paths.txt promotion-guard.ts run-promotion-guard.sh
  test-tamper.ts git-range.ts)
for name in "${needed[@]}"; do
  if [ -z "$(git ls-tree --name-only "$BASE_SHA" -- "scripts/ci/$name")" ]; then
    matches+=("{\"path\":\"scripts/ci/$name\",\"pattern\":\"missing on the base commit\"}")
  fi
done
# Set by ci.yml when the base commit names no TypeScript version for test-tamper to run on.
if [ -e "${TAMPER_TYPESCRIPT_FROM:-.}/typescript-from-head" ]; then
  matches+=('{"path":"package.json","pattern":"no TypeScript version on the base commit"}')
fi

status=0
# What test-tamper finds in the same two comparisons. Its exit code 1 (hard findings) still writes
# the result; on any other failure there is none, and the guard fails for lack of it. It reads the
# pull request with code that needs no token.
results=()
if [ -f "$here/test-tamper.ts" ]; then
  for ends in "$BASE_SHA $HEAD_SHA pr" "HEAD^1 HEAD merge"; do
    read -r base tip name <<< "$ends"
    code=0
    env -u GITHUB_TOKEN node "$here/test-tamper.ts" --base "$base" --head "$tip" \
      --json "$work/$name.json" || code=$?
    if [ "$code" -gt 1 ]; then status="$code"; fi
    results+=("$work/$name.json")
  done
fi

decide="$here/promotion-guard.ts"
# Only a base commit whose guard is incomplete gets here: it has no decision of its own to make.
if [ ! -f "$decide" ]; then
  decide="$(git rev-parse --show-toplevel)/scripts/ci/promotion-guard.ts"
fi
classify() {
  node "$here/classify-critical.ts" "$here/critical-paths.txt" < "$work/paths"
}
if [ "${#matches[@]}" -eq 0 ]; then
  classify > "$work/result.json"
else
  # Without all of the base's guard the change cannot vouch for itself: it needs the approval. The
  # owner still sees what else is critical, as far as the files that are here can say it.
  if ! classify > "$work/own.json"; then echo '{"matches":[]}' > "$work/own.json"; fi
  node -e '
    const [file, ...missing] = process.argv.slice(1);
    const own = JSON.parse(require("node:fs").readFileSync(file, "utf8")).matches;
    const matches = [...missing.map((text) => JSON.parse(text)), ...own];
    console.log(JSON.stringify({ critical: true, matches }));
  ' "$work/own.json" "${matches[@]}" > "$work/result.json"
fi
node "$decide" "$work/result.json" "${results[@]}" || status=$?
exit "$status"
