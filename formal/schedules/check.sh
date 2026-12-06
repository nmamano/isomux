#!/usr/bin/env bash
# Model-check the schedules models (formal/schedules/README.md).
#
#   formal/schedules/check.sh           every model, witness, mutant, gap and fix
#   formal/schedules/check.sh MsgCrash  one model (a .cfg name in this folder)
#
# A cfg whose name starts with Msg checks Messages.tla, Run checks Runs.tla.
#
# A model passes when TLC finds no violation. A witness, a mutant, a gap and
# a limit pass when TLC reports the one property they name as violated:
#   - witness: a step that must be reachable (a property that holds proves
#     nothing if its step never happens);
#   - mutant: a defect put back (Bugs); the property must catch it;
#   - gap: a known gap left out of KnownGaps; the property must still see it,
#     so the run flips red when a fix lands and the gap is still declared;
# A fix passes when TLC finds no violation with the fix switched on and its
# gap taken out of KnownGaps: the proposed fix closes the gap.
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
    Msg*) echo Messages ;;
    Run*) echo Runs ;;
    *) echo "check.sh: no spec for $1" >&2; exit 2 ;;
  esac
}

# tlc <cfg file> <log file>: runs TLC, echoes its exit code. A run whose
# state files pass TLC_DISK_MB is stopped.
tlc() {
  local code=0 meta="$work/states-$RANDOM" pid
  (cd "$work" && exec java -Xmx"$heap" -XX:+UseParallelGC -Djava.io.tmpdir="$work" \
    -cp "$jar" tlc2.TLC -workers "$workers" -metadir "$meta" \
    -deadlock -config "$1" "$(module_of "$1")".tla) >"$2" 2>&1 &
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
    cp "$log" "$logs/schedules-$name.log"
    echo "FAIL  $name (TLC exit $code); trace in $logs/schedules-$name.log"
    grep -m1 "^Error:" "$log" || true
    failed=1
  fi
}

# derive <base> <out> <property> <bugs> <drop gap> <fixes>: a cfg that
# checks only <property>, with Bugs set, one gap taken out of KnownGaps and,
# when given, Fixes set. A cfg names its derived copy after the base, so
# module_of still reads it.
derive() {
  local base=$1 out=$2 prop=$3 bugs=$4 gap=$5 fixes=${6-}
  sed -e '/^INVARIANT/d' -e '/^PROPERTY/d' \
    -e "s/^    Bugs = .*/    Bugs = {$bugs}/" \
    "$here/$base.cfg" >"$out"
  if [ -n "$fixes" ]; then
    grep -q "^    Fixes = " "$out" ||
      { echo "check.sh: $base has no Fixes" >&2; exit 2; }
    sed -i -e "s/^    Fixes = .*/    Fixes = {$fixes}/" "$out"
  fi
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
    echo "ok    $label: $prop violated, as it must be"
  else
    cp "$log" "$logs/schedules-$label.log"
    echo "FAIL  $label: TLC exit $code, $prop was not violated; log in $logs/schedules-$label.log"
    grep -m1 "^Error:" "$log" || true
    failed=1
  fi
}

# holds <label> <cfg>: TLC must find no violation.
holds() {
  local label=$1 cfg=$2 log="$work/$1.log" code
  code=$(tlc "$cfg" "$log")
  if [ "$code" = 0 ] && grep -q "No error has been found" "$log"; then
    echo "ok    $label: holds, as it must"
  else
    cp "$log" "$logs/schedules-$label.log"
    echo "FAIL  $label (TLC exit $code); trace in $logs/schedules-$label.log"
    grep -m1 "^Error:" "$log" || true
    failed=1
  fi
}

models=(MsgCrash MsgSave MsgFit MsgQuota MsgResume MsgResumeSave
        RunTriggers RunCrash RunSave RunWait RunNotice RunOffice
        RunMemberSession RunMemberCommand RunTarget RunNone)

# <base cfg>:<witness>
witnesses=(
  MsgCrash:W_Delivered MsgCrash:W_Cancelled MsgCrash:W_DropGone
  MsgCrash:W_DropDeadline MsgCrash:W_DeliveredAfterRestart MsgCrash:W_Waits
  MsgFit:W_DropFit MsgFit:W_KilledSender MsgQuota:W_Quota
  MsgResume:W_ResumeSent MsgResume:W_ResumeAfterRestart
  MsgResume:W_ResumeDropped
  RunTriggers:W_Ran RunTriggers:W_Skipped RunTriggers:W_Webhook
  RunTriggers:W_CatchUp RunCrash:W_Cut RunCrash:W_CatchUp
  RunWait:W_Wait RunWait:W_WaitOver RunNotice:W_Notice RunNotice:W_Refused
  RunMemberSession:W_LateStart RunMemberCommand:W_LateStart
  RunTarget:W_LateStart RunMemberSession:W_PackEnds RunOffice:W_Refused
  RunNone:W_Webhook
)

# <label>:<bugs put back>:<base cfg>:<property>
mutants=(
  'removeThenEnqueue:"removeThenEnqueue":MsgCrash:NoLoss'
  'cancelNotSaved:"cancelNotSaved":MsgCrash:NoDeliveryAfterCancel'
  'quotaOnlyFuture:"quotaOnlyFuture":MsgQuota:QuotaHolds'
  'noFitCheck:"noFitCheck":MsgFit:FitAtFire'
  'leapfrog:"leapfrog":MsgSave:NoLeapfrog'
  'dropOn500:"dropOn500":MsgSave:NoLoss'
  'sendThenDrop:"sendThenDrop":MsgResume:ResumeOnce'
  'dropMemOnly:"dropMemOnly":MsgResume:NoResumeAfterDrop'
  'rowThenSave:"rowThenSave":RunCrash:OneRunPerSlot'
  'noCatchUp:"noCatchUp":RunTriggers:NoSlotLost'
  'noSkip:"noSkip":RunTriggers:NoOverlap'
  'ignoreWait:"ignoreWait":RunWait:WaitHolds'
  'noRaise:"noRaise":RunWait:WaitHolds'
  'noticeEveryFailure:"noticeEveryFailure":RunNotice:NoticeRule'
  'noFirstNotice:"noFirstNotice":RunNotice:NoticeRule'
  'noCheck:"noCheck":RunOffice:MakerLimitsAtStart'
)

# <gap>:<base cfg>:<property>, one run per property the gap excuses.
gaps=(
  refireAfterCrash:MsgCrash:AtMostOnce
  refireAfterCrash:MsgCrash:CancelHonest
  refireAfterFailedSave:MsgSave:AtMostOnce
  refireAfterFailedSave:MsgSave:CancelHonest
  killedSenderUnfit:MsgFit:FitAtFire
  resumeFailedSave:MsgResumeSave:ResumeOnce
  resumeFailedSave:MsgResumeSave:NoResumeAfterDrop
  lostFireOnCrash:RunCrash:NoSlotLost
  refireAfterFailedJobSave:RunSave:OneRunPerSlot
  refireAfterFailedJobSave:RunSave:Spaced
  lostRowOnFailedSave:RunSave:NoSlotLost
  checkBeforeAwait:RunMemberSession:MakerLimitsAtStart
  checkBeforeAwait:RunMemberCommand:MakerLimitsAtStart
  checkBeforeAwait:RunTarget:MakerLimitsAtStart
)

# <label>:<fixes>:<base cfg>:<gap>: the base with the fix on and the gap out
# holds every property.
fixes=(
  'recheckMemberSession:"recheck":RunMemberSession:checkBeforeAwait'
  'recheckMemberCommand:"recheck":RunMemberCommand:checkBeforeAwait'
  'recheckTarget:"recheck":RunTarget:checkBeforeAwait'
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
for entry in "${fixes[@]}"; do
  IFS=: read -r label fx base gap <<<"$entry"
  sed -e "s/^    Fixes = .*/    Fixes = {$fx}/" \
      -e "/^    KnownGaps = /s/\"$gap\"//" -e '/^    KnownGaps = /s/, *,/,/g' \
      -e '/^    KnownGaps = /s/{, */{/' -e '/^    KnownGaps = /s/, *}/}/' \
      "$here/$base.cfg" >"$work/$base-fix-$label.cfg"
  holds "$base-fix-$label" "$work/$base-fix-$label.cfg"
done
exit $failed
