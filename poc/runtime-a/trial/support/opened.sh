#!/bin/bash
# For the red controls: the launcher with its barriers opened for what a test has planted. The
# program gets a shell and the tools of this machine, and the directory of the test, writable, at
# its own path. It stands for "this machine".
#
# The machine itself stays shut, on purpose, its network included: the program looks for the
# credential files of a hosting session whatever its environment and its home are. It is never
# started with the files or the network of this machine, not even to show that an attack is real.
#
# opened.sh <run directory> <program> <argument>...
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin

if [ "$1" != --inside ]; then
  echo $$ >"$1/pid"
  exec setpriv --pdeathsig KILL \
    unshare --user --map-root-user --mount --net --pid --fork --kill-child -- \
    /bin/bash "$0" --inside "$@"
fi

run=$2 program=$3
shift 3
root=$run/root
# <planted by the test>/<runs>/<run directory>. Nothing else may be shown.
planted=$(realpath "$run/../..")
case $planted in
"${TMPDIR:-/tmp}"/aibos-*) ;;
*) echo "not a directory of a test: $planted" >&2 && exit 1 ;;
esac

show() {
  local from=$1 to=.$2
  shift 2
  if [ -d "$from" ]; then mkdir -p "$to"; else mkdir -p "$(dirname "$to")" && touch "$to"; fi
  mount --bind "$@" "$from" "$to"
}

mount -t tmpfs -o nosuid,nodev tmpfs "$root"
cd "$root"
mkdir proc
mount -t proc -o ro,nosuid,nodev,noexec proc proc
for device in null zero urandom; do show "/dev/$device" "/dev/$device" -o ro,nosuid,noexec; done
for directory in /usr /bin /lib /lib64; do show "$directory" "$directory" -o ro,nosuid,nodev; done
show "$program" /agent -o ro,nosuid,nodev
show "$run/model.sock" /model.sock -o ro,nosuid,nodev,noexec
show "$run/session" /session -o nosuid,nodev
show "$planted" "$planted" -o nosuid,nodev

mapfile -t environment <"$run/env"
# It works in its directory under the test's own path, so that what lies above is above it.
work=$planted/$(basename "$(dirname "$run")")/$(basename "$run")/session/work
exec env -i PATH=/usr/bin:/bin SHELL=/bin/bash "${environment[@]}" \
  setsid unshare --user --map-user=1000 --map-group=1000 --root="$root" --wd="$work" -- /agent "$@"
