#!/usr/bin/env bash
# Model-check the queue and turn model (formal/turns/README.md).
#
#   formal/turns/check.sh            every model, witness, mutant and gap
#   formal/turns/check.sh MCQueue    one model (a .cfg name in this folder)
#
# A model passes when TLC finds no violation. A witness, a mutant and a gap
# pass when TLC reports the one property they name as violated:
#   - witness: a step that must be reachable (a property that holds proves
#     nothing if its step never happens);
#   - mutant: a past bug put back (Bugs); the property must catch it;
#   - gap: a known gap left out of KnownGaps; the property must still see it,
#     so the run flips red when a fix lands and the gap is still declared.
#
# Needs java 11 or newer. Fetches tla2tools.jar once into the cache folder and
# checks its sha256. Env: TLC_WORKERS (default 4), TLC_HEAP (default 4g),
# TLC_CACHE (default ~/.cache/isomux-tla). The log of each failed run stays in
# $TLC_CACHE/logs.
set -euo pipefail

TLA_VERSION=1.7.4
TLA_SHA256=936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88
here=$(cd "$(dirname "$0")" && pwd)
cache=${TLC_CACHE:-$HOME/.cache/isomux-tla}
jar=$cache/tla2tools-$TLA_VERSION.jar
workers=${TLC_WORKERS:-4}
heap=${TLC_HEAP:-4g}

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

# module_of <cfg file>: the spec a cfg checks. Only a Turns.tla cfg takes its
# constants from MC.tla.
module_of() {
  if grep -q '<- MC' "$1"; then echo MC; else echo Wake; fi
}

# tlc <cfg file> <log file>: runs TLC, echoes its exit code.
tlc() {
  local code=0
  (cd "$work" && java -Xmx"$heap" -XX:+UseParallelGC -Djava.io.tmpdir="$work" \
    -cp "$jar" tlc2.TLC -workers "$workers" -metadir "$work/states-$RANDOM" \
    -deadlock -config "$1" "$(module_of "$1")".tla) >"$2" 2>&1 || code=$?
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
    cp "$log" "$logs/turns-$name.log"
    echo "FAIL  $name (TLC exit $code); trace in $logs/turns-$name.log"
    grep -m1 "^Error:" "$log" || true
    failed=1
  fi
}

# derive <base> <out> <property> <bugs> <drop gap> <watchdog>: a cfg that
# checks only <property>, with Bugs, KnownGaps and Watchdog changed.
derive() {
  local base=$1 out=$2 prop=$3 bugs=$4 gap=$5 dog=$6 spec=Spec kind=INVARIANT
  case $prop in
    EveryQueuedGetsTurn) spec=LiveSpec kind=PROPERTY ;;
    GoesOnAfterStop) kind=PROPERTY ;;
    W_*) grep -q "^$prop == \[\]" "$here/Turns.tla" && kind=PROPERTY ;;
  esac
  sed -e '/^INVARIANT/d' -e '/^PROPERT/d' -e '/^SPECIFICATION/d' \
    -e "s/^    Bugs = .*/    Bugs = {$bugs}/" \
    "$here/$base.cfg" >"$out"
  if [ -n "$gap" ]; then
    sed -i -e "/^    KnownGaps = /s/\"$gap\"//" -e '/^    KnownGaps = /s/, *,/,/g' \
      -e '/^    KnownGaps = /s/{, */{/' -e '/^    KnownGaps = /s/, *}/}/' "$out"
  fi
  case $dog in
    base) ;;
    none) sed -i "s/^    Watchdog = .*/    Watchdog = {}/" "$out" ;;
    *) sed -i "s/^    Watchdog = .*/    Watchdog = {$dog}/" "$out" ;;
  esac
  printf 'SPECIFICATION %s\n%s %s\n' "$spec" "$kind" "$prop" >>"$out"
}

# expect <label> <cfg> <property>: TLC must report <property> violated.
expect() {
  local label=$1 cfg=$2 prop=$3 log="$work/$1.log" code pattern
  case $prop in
    EveryQueuedGetsTurn) pattern="Temporal properties were violated" ;;
    *) pattern="(Invariant|Action property) $prop is violated" ;;
  esac
  code=$(tlc "$cfg" "$log")
  if grep -qE "$pattern" "$log"; then
    echo "ok    $label: $prop violated, as it must be"
  else
    cp "$log" "$logs/turns-$label.log"
    echo "FAIL  $label: TLC exit $code, $prop was not violated; log in $logs/turns-$label.log"
    grep -m1 "^Error:" "$log" || true
    failed=1
  fi
}

models=(MCQueue MCDeep MCCrash MCOpenCode MCUnsaved MCLive MCLiveTriggers MCNoTell MCLiveNoTell
        WakeRestart WakeLimit)

# <base cfg>:<witness>
witnesses=(
  MCQueue:W_EarlyStart MCQueue:W_IdleRelease MCQueue:W_EnvRelease MCQueue:W_PreSendCancel
  MCQueue:W_EngineTurnHoldsQueue MCQueue:W_CancelOutsideBatch
  MCQueue:W_Requeue MCQueue:W_Reconcile MCLive:W_UnsavedRecovered
  MCQueue:W_NamelessRecovered MCCrash:W_CancelRefused
  MCQueue:W_GoneRecovered MCQueue:W_GoneRefused MCQueue:W_DiedInTurn
  MCQueue:W_LateDied
  MCQueue:W_Normalized MCQueue:W_CleanEnd
  MCQueue:W_BusyArm MCQueue:W_ForcedArm
  MCQueue:W_OwnInputInTurn MCQueue:W_OwnInputAtRecord
  MCQueue:W_FailRecovered MCQueue:W_CutTold
  MCCrash:W_BootFromCut MCCrash:W_CutGivenBack MCCrash:W_StopNotWarned
  MCCrash:W_AtLeastOnce MCCrash:W_RestartWake MCCrash:W_DropEmpty
  MCOpenCode:W_ServerRetry MCQueue:W_SendNowResent
  MCOpenCode:W_LateStop MCOpenCode:W_LateNow
  MCQueue:W_InPlaceResent
  MCCrash:W_StopKill
  MCCrash:W_BootFromRecord MCCrash:W_BootNames MCQueue:W_ChangeBeforeReport
  WakeRestart:W_QueuedAtHandoff WakeRestart:W_FiredAfterPick
  WakeRestart:W_FiredAfterHold WakeRestart:W_Superseded WakeRestart:W_Ended
  WakeRestart:W_WokenOnce WakeLimit:W_AfterEngineTurn
  WakeRestart:W_StopCutsWoken WakeRestart:W_WokenAgain
  WakeRestart:W_CrashAfterStop
)

# <label>:<bugs put back>:<base cfg>:<property>. The liveness mutants except
# noDropEmpty run on MCLiveTriggers, with the watchdog's idle and forced arms
# off: those arms would hide a missed trigger. noBusyArm puts no bug back:
# it is MCLiveTriggers with the busy arm taken out too. memberCutCause needs
# the release that cuts a call, as in a930bbf4, where both were present.
mutants=(
  'earlyDropsNotice:"earlyDropsNotice":MCCrash:CutTold'
  'editForgetsCut:"editForgetsCut":MCCrash:CutTold'
  'cutEndsAtSend:"cutEndsAtSend":MCCrash:CutTold'
  'stopSetsCut:"stopSetsCut":MCCrash:NoFalseAlarm'
  'wrapWake:"wrapWake":MCLiveTriggers:EveryQueuedGetsTurn'
  'noPostSwapKick:"noPostSwapKick":MCLiveTriggers:EveryQueuedGetsTurn'
  'noPostSwapKickIdle:"noPostSwapKick":MCQueue:NoIdleStall'
  'noCleanEndSettle:"noCleanEndSettle":MCLiveTriggers:EveryQueuedGetsTurn'
  'noBusyArm::MCLiveTriggers:EveryQueuedGetsTurn'
  'goneStaysBusy:"goneStaysBusy":MCLiveTriggers:EveryQueuedGetsTurn'
  'noDropEmpty:"noDropEmpty":MCLive:EveryQueuedGetsTurn'
  'noFailedTurnRecovery:"noFailedTurnRecovery":MCLiveTriggers:EveryQueuedGetsTurn'
  'noRequeueUnsaved:"noRequeueUnsaved":MCCrash:NoLoss'
  'releaseEngineTurn:"releaseEngineTurn":MCQueue:ReleaseOnlyWhenQuiet'
  'memberCutCause:"releaseEngineTurn", "memberCutCause":MCQueue:NoFalseBlame'
  'ownInputEndsTurn:"ownInputEndsTurn":MCQueue:NoLoss'
  'ownInputClears:"ownInputClears":MCQueue:NoLoss'
  'cancelDropsAsk:"cancelDropsAsk":MCQueue:AskNeverOrphaned'
  'retryAfterEffect:"retryAfterEffect":MCOpenCode:NoDuplicate'
  'cancelInFlight:"cancelInFlight":MCQueue:CancelHonest'
  'cancelIgnoresWrite:"cancelIgnoresWrite":MCCrash:CancelHonest'
  'noReconcile:"noReconcile":MCUnsaved:NoLoss'
  'stopClearsAll:"stopClearsAll":MCNoTell:NoLoss'
  'sendNowDropsRecord:"sendNowDropsRecord":MCQueue:NoLoss'
  'interruptClears:"interruptClears":MCQueue:NoLoss'
  'lateNoRecord:"lateNoRecord":MCOpenCode:NoLoss'
  'lateGoneNoRecord:"lateGoneNoRecord":MCQueue:NoLoss'
  'lateDeadNoRecord:"lateDeadNoRecord":MCQueue:NoLoss'
  'noUnsavedRecovery:"noUnsavedRecovery":MCLiveTriggers:EveryQueuedGetsTurn'
  'noNamelessRecovery:"noNamelessRecovery":MCLiveTriggers:EveryQueuedGetsTurn'
  'noRequeueRecovery:"noRequeueRecovery":MCLiveNoTell:EveryQueuedGetsTurn'
  'bootIgnoresRecord:"bootIgnoresRecord":MCCrash:NoLoss'
  'bootSendsNameless:"bootSendsNameless":MCCrash:NoDuplicate'
  'changeKeepsOpen:"changeKeepsOpen":MCCrash:ClearedStaysCleared'
  'stopUnseenWake:"stopUnseen":MCCrash:StopCutWoken'
  'stopUnseenStart:"stopUnseen":MCCrash:StopStartsNothing'
  'changeKeepsNameless:"changeKeepsNameless":MCQueue:ClearedStaysCleared'
  'wakeCarried:"wakeCarried":MCCrash:WakeHasConversation'
  'skipArmedWake:"skipArmed":WakeRestart:NeverSkipped'
  'skipArmedLimit:"skipArmed":WakeLimit:NeverSkipped'
  'skipPicker:"skipPicker":WakeRestart:NeverSkipped'
  'skipHold:"skipHold":WakeRestart:NeverSkipped'
  'skipEngineTurn:"skipEngineTurn":WakeLimit:NeverSkipped'
  'queuePicker:"queuePicker", "directKeepsQueued":WakeRestart:NeverStale'
  'directKeepsQueued:"directKeepsQueued":WakeRestart:NeverStale'
  'carryQueued:"carryQueued":WakeRestart:NeverLeaks'
  'keepOwed:"keepOwed":WakeRestart:NeverLeaks'
  'briefNoMark:"briefNoMark":WakeRestart:NoRestartLoop'
  'guardOnStop:"guardOnStop":WakeRestart:GoesOnAfterStop'
  'crashForgives:"crashForgives":WakeRestart:NoRestartLoop'
)

# <gap>:<base cfg>:<property>, one run per property the gap excuses. All
# are by design (README "Known gaps").
gaps=(
  atLeastOnce:MCCrash:NoDuplicate
  cannotTell:MCNoTell:NoLoss
  cannotTell:MCLiveNoTell:EveryQueuedGetsTurn
  convChangeEnds:MCQueue:NoLoss
  stopEnds:MCQueue:NoLoss
)

if [ $# -gt 0 ]; then
  for name in "$@"; do check_model "$name"; done
  exit $failed
fi

for name in "${models[@]}"; do check_model "$name"; done
for entry in "${witnesses[@]}"; do
  base=${entry%%:*} w=${entry#*:}
  derive "$base" "$work/$w.cfg" "$w" "" "" base
  expect "$w" "$work/$w.cfg" "$w"
done
for entry in "${mutants[@]}"; do
  IFS=: read -r label bugs base prop <<<"$entry"
  dog=base
  [ "$label" = noBusyArm ] && dog=none
  derive "$base" "$work/$label.cfg" "$prop" "$bugs" "" "$dog"
  expect "$label" "$work/$label.cfg" "$prop"
done
for entry in "${gaps[@]}"; do
  IFS=: read -r gap base prop <<<"$entry"
  derive "$base" "$work/gap-$gap-$prop.cfg" "$prop" "" "$gap" base
  expect "gap-$gap-$prop" "$work/gap-$gap-$prop.cfg" "$prop"
done
exit $failed
