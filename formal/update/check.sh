#!/usr/bin/env bash
# Model-check the self-hosted update model (formal/update/README.md).
#
#   formal/update/check.sh              every check below
#   formal/update/check.sh <label>...   only the checks with these labels
#
# Each check runs TLC on one base config (MCGood, MCBad, MCClaimed) with the
# overrides it names, for example StateBackCompat=FALSE. A "holds" check
# lists every invariant and passes when TLC finds no error. An assumption and
# a witness check one invariant and pass only when TLC reports that invariant
# violated: a change that makes a witness unreachable fails here until the
# spec, the README and this list change with it. A parse error or a TLC crash
# never counts as a violation.
#
# Needs java 11 or newer. Fetches tla2tools.jar once into the cache folder and
# checks its sha256. Env: TLC_WORKERS (default 4), TLC_HEAP (default 2g),
# TLC_CACHE (default ~/.cache/isomux-tla), TLC_DISK_MB (default 5000: a run
# whose state files pass it is stopped and fails), TLC_KEEP (1 keeps every
# log, so a reader can check that a violation tells the intended story). The
# log of each failed run stays in $TLC_CACHE/logs.
set -euo pipefail

TLA_VERSION=1.7.4
TLA_SHA256=936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88
here=$(cd "$(dirname "$0")" && pwd)
cache=${TLC_CACHE:-$HOME/.cache/isomux-tla}
jar=$cache/tla2tools-$TLA_VERSION.jar
workers=${TLC_WORKERS:-4}
heap=${TLC_HEAP:-2g}
disk_mb=${TLC_DISK_MB:-5000}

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
logs=$cache/logs
mkdir -p "$logs"

# tlc <cfg file> <log file>: runs TLC with deadlock checking on (the Rest
# step stutters only when no updater runs, so a stuck updater is a
# deadlock), echoes its exit code. Stops the run when its state files pass
# $disk_mb.
tlc() {
  local cfg=$1 log=$2 meta code=0 pid
  meta=$(mktemp -d "$work/states-XXXX")
  (cd "$work" && exec java -Xmx"$heap" -XX:+UseParallelGC -Djava.io.tmpdir="$meta" \
    -cp "$jar" tlc2.TLC -workers "$workers" -metadir "$meta/s" \
    -config "$cfg" "$module") </dev/null >"$log" 2>&1 &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    if [ "$(du -sm "$meta" 2>/dev/null | cut -f1)" -gt "$disk_mb" ]; then
      kill "$pid" 2>/dev/null || true
      echo "check.sh: stopped, state files over $disk_mb MB" >>"$log"
    fi
    sleep 2
  done
  wait "$pid" || code=$?
  rm -rf "$meta"
  echo "$code"
}

# Every invariant the model must hold.
ALL="TypeOK NoHalfState OldCommitKept OfficeUp ResumeLands StateReadable StateWhole RestoreHeld NoWorkLost FailedStartRestoresOld StatusTruthful LandedIsSaid FirewallOnlyRecorded CaddyAsFound OutcomeNote RecordsCatchUp Converges"

# The same for Container.tla.
CONTAINER_ALL="OfficeUp OneRelease StartsWhole OldImageStays PreviousKnown LandedIsSaid"

# derive <base> <out> <invariants> <overrides...>: <base>.cfg with each
# Key=Value override applied and only those invariants.
derive() {
  local base=$1 out=$2 invs=$3 kv key value
  shift 3
  cp "$here/$base.cfg" "$out"
  for kv in "$@"; do
    key=${kv%%=*}
    value=${kv#*=}
    sed -i "s/^    $key = .*/    $key = $value/" "$out"
    # An override the sed missed would run the base model.
    grep -qxF "    $key = $value" "$out" || return 1
  done
  printf 'INVARIANTS %s\n' "$invs" >>"$out"
  [ "$invs" != "$ALL" ] || printf 'PROPERTIES StartsWhole\n' >>"$out"
}

summary() {
  grep -E "distinct states found|Finished in" "$1" | tail -2 | tr '\n' ' '
}

failed=0

# run <label> <base> <invariant|ALL> <want: holds|violated> <overrides...>
run() {
  local label=$1 base=$2 inv=$3 want=$4 invs module
  shift 4
  local cfg="$work/$label.cfg" log="$work/$label.log" code
  invs=$inv module=MC.tla
  [ "$inv" != ALL ] || invs=$ALL
  if [ "$base" = MCContainer ]; then
    module=Container.tla
    [ "$inv" != ALL ] || invs=$CONTAINER_ALL
  fi
  if ! derive "$base" "$cfg" "$invs" "$@"; then
    echo "FAIL  $label: an override does not match a line of $base.cfg"
    failed=1
    return
  fi
  code=$(tlc "$cfg" "$log")
  if [ "${TLC_KEEP:-0}" = 1 ]; then cp "$log" "$logs/update-$label.log"; fi
  if [ "$want" = holds ]; then
    if [ "$code" = 0 ] && grep -q "No error has been found" "$log"; then
      echo "ok    $label: holds; $(summary "$log")"
      return
    fi
    echo "FAIL  $label: should hold, TLC exit $code; log in $logs/update-$label.log"
  else
    if [ "$code" = 12 ] && grep -q "^Error: Invariant $inv is violated" "$log"; then
      echo "ok    $label: $inv violated, as expected"
      return
    fi
    echo "FAIL  $label: expected $inv violated, TLC exit $code; log in $logs/update-$label.log"
  fi
  grep -m1 -E "^Error:" "$log" || true
  cp "$log" "$logs/update-$label.log"
  failed=1
}

# <label> <base> <invariant> <want> <overrides>, one per line.
checks="
good MCGood ALL holds
bad MCBad ALL holds
claimed MCClaimed ALL holds
old-updater MCGood ALL holds OldUpdater=TRUE MaxRuns=1
old-updater-bad MCBad ALL holds OldUpdater=TRUE MaxRuns=1
user-kind MCGood ALL holds SyncDeps=FALSE
user-kind-bad MCBad ALL holds SyncDeps=FALSE
m-no-resume MCGood OfficeUp violated HasResume=FALSE MaxRuns=1
m-no-gate MCGood NoHalfState violated HasGate=FALSE MaxRuns=1
m-no-sync MCGood NoHalfState violated SyncWhole=FALSE MaxRuns=1
m-back-not-written MCBad NoHalfState violated WriteBack=FALSE MaxRuns=1
m-repair-no-journal MCGood OfficeUp violated RepairJournal=FALSE MaxRuns=1
m-no-keep MCGood OldCommitKept violated KeepBranch=FALSE MaxRuns=1
old-state MCGood ALL holds StateBackCompat=FALSE
old-state-bad MCBad ALL holds StateBackCompat=FALSE
w-state-restored MCBad W_StateRestored violated StateBackCompat=FALSE
w-restore-finished MCGood W_RestoreFinished violated StateBackCompat=FALSE
w-release-accepted MCGood W_ReleaseAccepted violated StateBackCompat=FALSE
w-updated MCGood W_Updated violated
w-rolled-back MCGood W_RolledBack violated
w-build-restored MCGood W_BuildRestored violated
w-repaired MCGood W_Repaired violated
w-second-start MCGood W_SecondStart violated
w-noop-restart MCGood W_NoopRestart violated
w-records-caught-up MCGood W_RecordsCaughtUp violated
w-refresh-failed MCGood W_RefreshFailed violated
w-deps-down MCGood W_DepsDown violated
w-fw-restored MCGood W_FwRestored violated
w-caddy-masked MCGood W_CaddyMasked violated
w-landed-after-term MCGood W_LandedAfterTerm violated
w-landed-after-kill MCGood W_LandedAfterKill violated
w-snap-from-file MCGood W_SnapFromFile violated
w-note-kept MCGood W_NoteKept violated
w-rolled-back-after-kill MCBad W_RolledBackAfterKill violated
w-full-rollback-deps MCGood W_FullRollbackFromDeps violated
w-full-rollback-build MCGood W_FullRollbackFromBuild violated
w-resume-landed MCGood W_ResumeLanded violated
w-resume-took-back MCGood W_ResumeTookBack violated
w-resume-rolled-back MCBad W_ResumeRolledBack violated
w-resume-twice MCGood W_ResumeTwice violated
w-resume-caddy MCGood W_ResumeCaddy violated
w-resume-v1 MCGood W_ResumeV1 violated OldUpdater=TRUE
w-resume-repair MCGood W_ResumeRepair violated
w-gate-refuses MCGood W_GateRefuses violated
container MCContainer ALL holds
container-bad MCContainer ALL holds NewGood=FALSE
c-no-copy MCContainer StartsWhole violated KeepCopy=FALSE
c-no-sync MCContainer StartsWhole violated SyncWhole=FALSE
c-no-gate MCContainer StartsWhole violated HasGate=FALSE
c-no-resume MCContainer OfficeUp violated HasResume=FALSE
c-records MCContainer PreviousKnown violated RecordsFromCopy=FALSE
c-image MCContainer OldImageStays violated KeepOldImage=FALSE
c-no-finalize MCContainer OneRelease violated ResumeFinalizes=FALSE
c-says-late MCContainer LandedIsSaid violated SaysFirst=FALSE
c-w-updated MCContainer W_Updated violated
c-w-taken-back MCContainer W_TakenBack violated NewGood=FALSE
"

want_labels=("$@")
while read -r label base inv want overrides; do
  [ -n "$label" ] || continue
  if [ ${#want_labels[@]} -gt 0 ]; then
    match=0
    for l in "${want_labels[@]}"; do [ "$l" = "$label" ] && match=1; done
    [ $match = 1 ] || continue
  fi
  # shellcheck disable=SC2086 # the overrides are words
  run "$label" "$base" "$inv" "$want" $overrides
done <<<"$checks"
exit $failed
