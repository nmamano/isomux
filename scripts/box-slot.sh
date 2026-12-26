#!/usr/bin/env bash
# Runs a heavy command in one of the slots that all worktrees of this clone
# share, so that many agents on one box do not all start one at once.
#
#   bash scripts/box-slot.sh <command> [<arg>...]
#
# `git config isomux.boxSlots <n>` sets the number of slots, for every
# worktree of the clone. Unset (a contributor's clone, GitHub, the checkouts
# of scripts/ci-remote.sh), or inside a command that already holds a slot, the
# command runs as it is. Otherwise it waits for a slot, with no time limit, and
# then runs at nice 10. Exit code, signals and stdout are the command's own;
# the lines of this script go to stderr.
#
# The command keeps the slot's lock open, so the slot is free when the command
# ends, however it ends. Bun passes the lock to no child. A shell does: a
# process that a shell command leaves running keeps the slot.
#
# A slot that cannot be set up never stops the work: one warning, and the
# command runs as it is.
set -uo pipefail

# Set for the command that holds a slot, and so for all that it starts.
MARKER=ISOMUX_BOX_SLOT
# The slot files are slot-1 to slot-<n> in this folder of the git common dir.
SLOT_DIR=isomux-box-slots
# A waiting command names the holders on stderr this often (seconds).
NOTE_EVERY=60

if (($# == 0)); then
  echo "usage: box-slot.sh <command> [<arg>...]" >&2
  exit 2
fi

# Says why there is no slot, then runs the command that follows.
without_slot() {
  echo "! box-slot: $1; running without a slot" >&2
  shift
  exec "$@"
}

[[ -z ${!MARKER:-} ]] || exec "$@"
slots=$(git config --get isomux.boxSlots 2>/dev/null) || exec "$@"
[[ $slots =~ ^[1-9][0-9]{0,2}$ ]] ||
  without_slot "git config isomux.boxSlots is \"$slots\", not a whole number from 1 to 999" "$@"
command -v flock >/dev/null || without_slot "flock is missing" "$@"
common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) ||
  without_slot "no git folder found" "$@"
dir=$common/$SLOT_DIR
mkdir -p "$dir" 2>/dev/null || without_slot "cannot create $dir" "$@"

noted=""
while :; do
  for ((n = 1; n <= slots; n++)); do
    # >> keeps the line of the slot's holder.
    { exec {lock}>>"$dir/slot-$n"; } 2>/dev/null ||
      without_slot "cannot open $dir/slot-$n" "$@"
    if flock -n "$lock"; then
      line="$(date '+%F %T')  $PWD  $*"
      line=${line//$'\n'/ }
      printf '%s\n' "${line:0:300}" >"$dir/slot-$n"
      export "$MARKER=$n"
      exec nice -n 10 "$@"
    fi
    exec {lock}>&-
  done
  if [[ -z $noted ]] || ((SECONDS - noted >= NOTE_EVERY)); then
    noted=$SECONDS
    {
      echo "box-slot: waiting for one of $slots slots on this box, held by:"
      for ((n = 1; n <= slots; n++)); do
        echo "  slot $n: $(cat "$dir/slot-$n" 2>/dev/null)"
      done
    } >&2
  fi
  sleep 1
done
