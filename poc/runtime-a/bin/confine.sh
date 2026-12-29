#!/bin/bash
# Starts the program of the Agent SDK where the kernel leaves it nothing but its own session: no
# network, no process but its own, and a file system that holds the program, the libraries it is
# linked to, /session (writable, in memory) and the socket of the model relay. If any of it cannot be set up,
# nothing is started. The adapter names this file as the program of the SDK (src/runtime.ts).
#
# Usage: confine.sh <run directory> <program> <argument of the program>...
# The run directory holds: session/, model.sock, root/ (empty) and env (NAME=VALUE lines, which are
# the whole environment of the program: what this script was given goes no further).
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin

if [ "$1" != --inside ]; then
  echo $$ >"$1/pid"
  # The program dies with the process that started it, whatever ends that one.
  exec setpriv --pdeathsig KILL \
    unshare --user --map-root-user --mount --net --pid --ipc --uts --fork --kill-child -- \
    /bin/bash "$0" --inside "$@"
fi

run=$2 program=$3
shift 3
root=$run/root

show() { # <from> <to> [option]...: the file or directory at that place of the new root
  local from=$1 to=.$2
  shift 2
  if [ -d "$from" ]; then mkdir -p "$to"; else mkdir -p "$(dirname "$to")" && touch "$to"; fi
  mount --bind "$@" "$from" "$to"
}

mount -t tmpfs -o size=1m,nosuid,nodev tmpfs "$root"
# From here on by relative paths: should the run be removed meanwhile, none of them is made on the
# disk again.
cd "$root"
mkdir proc session
mount -t proc -o ro,nosuid,nodev,noexec proc proc
# Read-only as well: outside these are the machine's own, and so would be a change of their mode.
for device in null zero urandom; do show "/dev/$device" "/dev/$device" -o ro,nosuid,noexec; done
show "$program" /agent -o ro,nosuid,nodev
libraries=$(ldd "$program" | grep -o '/[^ ]*')
for library in $libraries; do show "$(realpath "$library")" "$library" -o ro,nosuid,nodev; done
show "$run/model.sock" /model.sock -o ro,nosuid,nodev,noexec
# In memory and of a fixed size. What the program writes never reaches the disk, and goes with it.
mount -t tmpfs -o size=64m,nr_inodes=4096,nosuid,nodev,noexec tmpfs session
cp -R "$run/session/." session/
mount -o remount,ro,nosuid,nodev "$root"

mapfile -t environment <"$run/env"
# A session of its own, so that no signal to its process group reaches ours. Then a second user
# namespace without a privilege in it: in a changed root no process may make another one, so none
# can win the privileges back that would let it leave.
exec env -i "${environment[@]}" setsid unshare --user --map-user=1000 --map-group=1000 \
  --root="$root" --wd=/session/work -- /agent "$@"
