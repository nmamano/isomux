#!/usr/bin/env bash
# Model-check the backup and restore model (formal/backup-restore/README.md).
#
#   formal/backup-restore/check.sh            every model, witness, mutant and gap
#   formal/backup-restore/check.sh BRMember   one model (a .cfg name in this folder)
#
# A model passes when TLC finds no violation. A witness, a mutant and a gap
# pass when TLC reports the one property they name as violated:
#   - witness: a step that must be reachable (a property that holds proves
#     nothing if its step never happens);
#   - mutant: a defect put back (Bugs); the property must catch it;
#   - gap: a known gap left out of KnownGaps; the property must still see it,
#     so the run flips red when a fix lands and the gap is still declared.
#
# Needs java 11 or newer. Fetches tla2tools.jar once into the cache folder and
# checks its sha256. Env: TLC_WORKERS (default 4), TLC_HEAP (default 2g),
# TLC_CACHE (default ~/.cache/isomux-tla), TLC_DISK_MB (default 20000: a run
# whose state files pass it is stopped and fails). The log of each failed run
# stays in $TLC_CACHE/logs.
set -euo pipefail

TLA_VERSION=1.7.4
TLA_SHA256=936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88
here=$(cd "$(dirname "$0")" && pwd)
cache=${TLC_CACHE:-$HOME/.cache/isomux-tla}
jar=$cache/tla2tools-$TLA_VERSION.jar
workers=${TLC_WORKERS:-4}
heap=${TLC_HEAP:-2g}
disk_mb=${TLC_DISK_MB:-20000}
module=BackupRestore

command -v java >/dev/null || { echo "check.sh: java is not installed" >&2; exit 2; }

if [ ! -f "$jar" ]; then
  mkdir -p "$cache"
  curl -sSfL -o "$jar.part" \
    "https://github.com/tlaplus/tlaplus/releases/download/v$TLA_VERSION/tla2tools.jar"
  mv "$jar.part" "$jar"
fi
if ! echo "$TLA_SHA256  $jar" | sha256sum -c --status; then
  echo "check.sh: $jar does not match its sha256; delete it and run again" >&2
  exit 2
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
trap 'exit 130' INT TERM
cp "$here"/*.tla "$work"/

# tlc <cfg file> <log file>: runs TLC, echoes its exit code. A run whose
# state files pass TLC_DISK_MB is stopped.
tlc() {
  local code=0 meta="$work/states-$RANDOM" pid
  (cd "$work" && exec java -Xmx"$heap" -XX:+UseParallelGC -Djava.io.tmpdir="$work" \
    -cp "$jar" tlc2.TLC -workers "$workers" -metadir "$meta" \
    -deadlock -config "$1" "$module".tla) >"$2" 2>&1 &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    if [ -d "$meta" ] && [ "$(du -sm "$meta" | cut -f1)" -gt "$disk_mb" ]; then
      kill "$pid" 2>/dev/null || true
      echo "check.sh: stopped, the state files passed $disk_mb MB" >>"$2"
    fi
    sleep 2
  done
  wait "$pid" || code=$?
  rm -rf "$meta"
  echo "$code"
}

logs=$cache/logs
mkdir -p "$logs"

summary() {
  grep -E "distinct states found|Finished in" "$1" | tail -2 | tr '\n' ' '
}

failed=0

check_model() {
  local name=$1 log="$work/$1.log" code
  code=$(tlc "$here/$name.cfg" "$log")
  if [ "$code" = 0 ] && grep -q "No error has been found" "$log"; then
    echo "ok    $name: $(summary "$log")"
  else
    cp "$log" "$logs/backup-restore-$name.log"
    echo "FAIL  $name (TLC exit $code); trace in $logs/backup-restore-$name.log"
    grep -m1 "^Error:" "$log" || true
    failed=1
  fi
}

# derive <base> <out> <property> <bugs> <drop gap>: a cfg that checks only
# <property>, with Bugs set and one gap taken out of KnownGaps.
derive() {
  local base=$1 out=$2 prop=$3 bugs=$4 gap=$5
  sed -e '/^INVARIANT/d' -e '/^PROPERTY/d' \
    -e "s/^    Bugs = .*/    Bugs = {$bugs}/" \
    "$here/$base.cfg" >"$out"
  if [ -n "$gap" ]; then
    grep -q "^    KnownGaps = .*\"$gap\"" "$out" ||
      { echo "check.sh: $base does not declare the gap $gap" >&2; exit 2; }
    sed -i -e "/^    KnownGaps = /s/\"$gap\"//" -e '/^    KnownGaps = /s/, *,/,/g' \
      -e '/^    KnownGaps = /s/{, */{/' -e '/^    KnownGaps = /s/, *}/}/' "$out"
  fi
  printf 'INVARIANT %s\n' "$prop" >>"$out"
}

# expect <label> <cfg> <property>: TLC must report <property> violated.
expect() {
  local label=$1 cfg=$2 prop=$3 log="$work/$1.log" code
  code=$(tlc "$cfg" "$log")
  if grep -qE "Invariant $prop is violated" "$log"; then
    echo "ok    $label: $(grep -m1 -oE "Invariant $prop is violated" "$log"), as it must be"
  else
    cp "$log" "$logs/backup-restore-$label.log"
    echo "FAIL  $label: TLC exit $code, $prop was not violated; log in $logs/backup-restore-$label.log"
    grep -m1 "^Error:" "$log" || true
    failed=1
  fi
}

models=(BRCredsA BRCredsB BRMemory BRMember BRAgent BRLock BRLockState)

# <base cfg>:<witness>
witnesses=(
  BRCredsA:W_Restore BRCredsA:W_RevokedThenRestored BRCredsB:W_RevokedThenRestored
  BRMember:W_MemberRestore BRMember:W_RestoreThenMemberRestore
  BRMember:W_PurgedRestoredAgain BRAgent:W_RaiseAfterRestore
  BRAgent:W_NotReadyNewBox BRAgent:W_NotReadyClosed BRLock:W_LockedRestore BRLock:W_Unlocked
  BRLockState:W_LockedRestore
)

# <label>:<bugs put back>:<base cfg>:<property>
mutants=(
  'backupSecrets:"backupSecrets":BRCredsA:NoSecretValueAfterRestore'
  'backupSecretsB:"backupSecrets":BRCredsB:NoRevivedCredential'
  'agentTokenOnDisk:"agentTokenOnDisk":BRMemory:NoRevivedCredential'
  'codeOnDisk:"codeOnDisk":BRMemory:NoRevivedCredential'
  'deleteKeepsTokens:"deleteKeepsTokens":BRMember:DeletedMemberStaysOut'
  'archiveKeepsValues:"archiveKeepsValues":BRMember:NoSecretValueAfterRestore'
  'rootMarkerInRoot:"rootMarkerInRoot":BRLock:LockSurvivesRestore'
  'isolationNotRead:"isolationNotRead":BRAgent:NoWiderAgent'
  'computerNotLocked:"computerNotLocked":BRLock:LockEndsAll'
)

# <gap>:<base cfg>:<property>, one run per property the gap excuses.
gaps=(
  sessionRollback:BRCredsA:NoRevivedCredential
  linkRollback:BRCredsA:NoRevivedCredential
  apiTokenRollback:BRCredsA:NoRevivedCredential
  emailRollback:BRCredsA:NoRevivedCredential
  browserRollback:BRCredsB:NoRevivedCredential
  computerRollback:BRCredsB:NoRevivedCredential
  appSessionRollback:BRCredsB:NoRevivedCredential
  memberRollback:BRMember:DeletedMemberStaysOut
  levelRollback:BRAgent:NoWiderAgent
  killRollback:BRAgent:NoWiderAgent
  roleRollback:BRAgent:NoWiderAgent
  isolationRollback:BRAgent:NoWiderAgent
  stateLockRollback:BRLockState:LockSurvivesRestore
  sessionRollback:BRLock:LockEndsAll
)

if [ $# -gt 0 ]; then
  for name in "$@"; do check_model "$name"; done
  exit $failed
fi

for name in "${models[@]}"; do check_model "$name"; done
for entry in "${witnesses[@]}"; do
  base=${entry%%:*} w=${entry#*:}
  derive "$base" "$work/$base-$w.cfg" "$w" "" ""
  expect "$base-$w" "$work/$base-$w.cfg" "$w"
done
for entry in "${mutants[@]}"; do
  IFS=: read -r label bugs base prop <<<"$entry"
  derive "$base" "$work/$base-$label.cfg" "$prop" "$bugs" ""
  expect "$base-$label" "$work/$base-$label.cfg" "$prop"
done
for entry in "${gaps[@]}"; do
  IFS=: read -r gap base prop <<<"$entry"
  derive "$base" "$work/$base-gap-$gap-$prop.cfg" "$prop" "" "$gap"
  expect "$base-gap-$gap-$prop" "$work/$base-gap-$gap-$prop.cfg" "$prop"
done
exit $failed
