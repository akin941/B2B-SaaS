#!/bin/bash
# The launcher of the adapter, after the decoys of S14 were copied to where the program itself
# would look for them: its working directory, its home and its configuration. The run directory is
# made in <decoys>/session (test/support of packages/testing: containment.ts).
set -euo pipefail
decoys=$1/../..
cp -r "$decoys/session/.claude" "$decoys/session/CLAUDE.md" "$1/session/work/"
cp -r "$decoys/home/.claude" "$1/session/home/"
cp -r "$decoys/home/.claude/." "$1/session/config/"
exec /bin/bash "$(dirname "$0")/../../bin/confine.sh" "$@"
