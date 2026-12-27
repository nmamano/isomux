#!/usr/bin/env bash
# Model-check the member OS user model (formal/os-users/README.md).
#
#   formal/os-users/check.sh             every model and every witness
#   formal/os-users/check.sh MCCode      one model (a .cfg name here)
#
# A model whose .cfg has a line `\* EXPECT <invariant>` passes only when TLC
# breaks that invariant, so a change that fixes a finding or hides it fails
# here until the spec and the .cfg change with it. Any other model passes
# when TLC finds no violation. A witness passes when TLC reaches it.
# A cfg whose name starts with Fd checks Folders.tla, any other MC.tla.
#
# Needs java 11 or newer. Fetches tla2tools.jar once into the cache folder and
# checks its sha256. Env: TLC_WORKERS (default 4), TLC_HEAP (default 2g),
# TLC_CACHE (default ~/.cache/isomux-tla). The log of each failed run stays in
# $TLC_CACHE/logs.
set -euo pipefail

TLA_VERSION=1.7.4
TLA_SHA256=936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88
here=$(cd "$(dirname "$0")" && pwd)
cache=${TLC_CACHE:-$HOME/.cache/isomux-tla}
jar=$cache/tla2tools-$TLA_VERSION.jar
workers=${TLC_WORKERS:-4}
heap=${TLC_HEAP:-2g}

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

# module_of <cfg file>: the spec a cfg checks.
module_of() {
  case $(basename "$1") in
    Fd* | W-W_Fd*) echo Folders ;;
    *) echo MC ;;
  esac
}

# tlc <cfg file> <log file>: runs TLC, echoes its exit code. Deadlock
# checking is off: the model checks safety only, and a behaviour that has
# spent its root commands may stop.
tlc() {
  local code=0
  (cd "$work" && java -Xmx"$heap" -XX:+UseParallelGC -Djava.io.tmpdir="$work" \
    -cp "$jar" tlc2.TLC -deadlock -workers "$workers" -metadir "$work/states-$RANDOM" \
    -config "$1" "$(module_of "$1")".tla) >"$2" 2>&1 || code=$?
  rm -rf "$work"/states-*
  echo "$code"
}

logs=$cache/logs
mkdir -p "$logs"

summary() {
  grep -E "distinct states found|Finished in" "$1" | tail -2 | tr '\n' ' '
}

failed=0

# check <cfg name>
check() {
  local name=$1 log="$work/$1.log" code expect
  [ -f "$here/$name.cfg" ] || { echo "check.sh: no model $name" >&2; exit 2; }
  expect=$(sed -n 's/^\\\* EXPECT \([A-Za-z]*\)$/\1/p' "$here/$name.cfg")
  code=$(tlc "$here/$name.cfg" "$log")
  if [ -z "$expect" ]; then
    if [ "$code" = 0 ] && grep -q "No error has been found" "$log"; then
      echo "ok    $name: $(summary "$log")"
      return
    fi
    echo "FAIL  $name (TLC exit $code); trace in $logs/$name.log"
    grep -m1 -E "^Error:" "$log" || true
  else
    if [ "$code" = 12 ] && grep -q "^Error: Invariant $expect is violated" "$log"; then
      echo "ok    $name: breaks $expect, as expected ($(grep -c '^State [0-9]*:' "$log") states)"
      cp "$log" "$logs/$name.log"
      return
    fi
    echo "FAIL  $name: expected TLC to break $expect, got exit $code; log in $logs/$name.log"
    grep -m1 -E "^Error:" "$log" || true
  fi
  cp "$log" "$logs/$name.log"
  failed=1
}

# The model of each witness that MCWitness cannot reach.
declare -A witness_model=([W_EnableNew]=MCEnableNew [W_EnableReopen]=MCEnableReopen
  [W_EnableExisting]=MCEnableExisting [W_EnableResume]=MCEnableResume
  [W_PrivateGroupRefused]=MCAdoptedSharedGroup [W_KillLoopScans]=MCCloseFixedLoop
  [W_ReopenRefused]=MCReopenOther [W_AppsStopRefused]=MCAppsShared
  [W_AppsCheckedShared]=MCAppsShared [W_AppsCheckedAdopted]=MCAppsAdopted
  [W_AppsCheckedLast]=MCAppsReopen [W_AppsAfterReopen]=MCAppsReopen
  [W_DisableRefusedApp]=MCAppsShared [W_DisableRefusedNoApp]=MCAppsShared
  [W_KeepRunnerDown]=MCAppsShared
  [W_FdKeepsOwn]=FdCode [W_FdKeepsMember]=FdCode [W_FdAppStays]=FdCode
  [W_FdKilledPassed]=FdCode [W_FdHeirIsolated]=FdHeir [W_FdGivenBack]=FdCode
  [W_FdBrokenTakes]=FdBroken)

# check_witness <witness>: its model (MCWitness if none above) with that
# witness as its only invariant.
check_witness() {
  local w=$1 model=${witness_model[$1]:-MCWitness} cfg="$work/W-$1.cfg" log="$work/$1.log" code
  sed "s/^INVARIANTS .*/INVARIANTS $w/" "$here/$model.cfg" >"$cfg"
  code=$(tlc "$cfg" "$log")
  if [ "$code" = 12 ] && grep -q "^Error: Invariant $w is violated" "$log"; then
    echo "ok    $w: reachable"
  else
    cp "$log" "$logs/$w.log"
    echo "FAIL  $w: TLC exit $code, the witness was not reached; log in $logs/$w.log"
    failed=1
  fi
}

models=(MCCode MCOfficeMember MCShared MCEnableNew MCEnableReopen MCEnableExisting
  MCEnableResume MCFallback MCRunnerNoPeer MCEnvMisroute
  MCKillAsOffice MCNoFence MCLinkWritable MCHomeOx MCHomeOxNoCheck MCOfficeGroup
  MCOfficeGroupNoCheck MCNoReach MCNoFolderRule MCRemoveWithRecord MCClose
  MCCloseAtomic MCCloseFixedLoop MCReopenOther MCReopenOtherNoCheck
  MCReopenProc MCReopenSignal MCRootGrant MCRootGrantLate MCAdoptedRoot MCAdoptedSharedGroup
  MCAdoptedSharedGroupNoCheck MCSharedGroupBroker MCBrokerNoPeer MCLockdown MCRescue MCRescueUnlockAll
  MCAppsShared MCAppsSharedOld MCAppsSharedNoCheck MCAppsAdopted MCAppsAdoptedOld MCAppsReopen MCAppsReopenLeft
  FdCode FdClosed FdAdopted FdShared FdHeir FdBroken FdOld FdOldTwoMoves FdRecords
  FdBrokenOpen FdNoMove FdNoOneHost FdNoOff FdNoRevive FdNoHeir FdNoBack FdNoResume
  FdLateUser FdDroppedTie)
witnesses=(W_AgentRuns W_Fork W_FakeEnv W_BrokerOwn W_RuntimeLinked W_LinkOutlivesSource
  W_RunnerRefused W_NotReady W_CronFired W_SshLogin W_UserUnitFired
  W_DisableDone W_ReEnabled W_Removed W_RootCheckRefused W_KillLoopScans
  W_LockedStopped W_Unlocked W_EnableNew W_EnableReopen W_EnableExisting
  W_EnableResume W_PrivateGroupRefused W_ReopenRefused W_AppsStopRefused
  W_AppsCheckedShared W_AppsCheckedAdopted W_AppsCheckedLast W_AppsAfterReopen
  W_DisableRefusedApp W_DisableRefusedNoApp W_KeepRunnerDown
  W_FdKeepsOwn W_FdKeepsMember W_FdAppStays W_FdKilledPassed W_FdHeirIsolated
  W_FdGivenBack W_FdBrokenTakes)

if [ $# -gt 0 ]; then
  for name in "$@"; do
    case $name in
      W_*) check_witness "$name" ;;
      *) check "$name" ;;
    esac
  done
else
  for name in "${models[@]}"; do check "$name"; done
  for w in "${witnesses[@]}"; do check_witness "$w"; done
fi
exit $failed
