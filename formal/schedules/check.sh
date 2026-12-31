#!/usr/bin/env bash
# Model-check the schedules models (formal/schedules/README.md).
#
#   formal/schedules/check.sh           every model, witness, mutant and gap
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

# derive <base> <out> <property> <bugs> <drop gap>: a cfg that checks only
# <property>, with Bugs set and one gap taken out of KnownGaps. A cfg names
# its derived copy after the base, so module_of still reads it.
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
    echo "ok    $label: $prop violated, as it must be"
  else
    cp "$log" "$logs/schedules-$label.log"
    echo "FAIL  $label: TLC exit $code, $prop was not violated; log in $logs/schedules-$label.log"
    grep -m1 "^Error:" "$log" || true
    failed=1
  fi
}

models=(MsgCrash MsgSave MsgFit MsgQuota MsgResume MsgResumeSave
        RunTriggers RunCrash RunSave RunSaveNotice RunWait RunCover RunNotice RunOffice
        RunOfficeWait RunMemberSession RunMemberCommand RunTarget RunNone
        RunGoOn RunGoOnMember RunGoOnWait RunCutCommand RunCutTarget)

# <base cfg>:<witness>
witnesses=(
  MsgCrash:W_Delivered MsgCrash:W_Cancelled MsgCrash:W_DropGone
  MsgCrash:W_DropDeadline MsgCrash:W_DeliveredAfterRestart MsgCrash:W_Waits
  MsgFit:W_DropFit MsgFit:W_KilledSender MsgQuota:W_Quota
  MsgResume:W_ResumeSent MsgResume:W_ResumeAfterRestart
  MsgResume:W_ResumeDropped
  MsgCrash:W_Deduped MsgCrash:W_CancelDelivered MsgSave:W_RetrySave
  MsgResume:W_ResumeDeduped RunCrash:W_SlotChecked RunSave:W_SlotChecked
  RunTriggers:W_Ran RunTriggers:W_Skipped RunTriggers:W_Webhook
  RunTriggers:W_CatchUp RunCrash:W_CatchUp
  RunWait:W_Wait RunWait:W_WaitOver RunNotice:W_Notice RunNotice:W_Refused
  RunMemberSession:W_LateStart RunMemberCommand:W_LateStart
  RunTarget:W_LateStart RunMemberSession:W_LateRefused
  RunMemberCommand:W_LateRefused RunTarget:W_LateRefused
  RunMemberSession:W_PackEnds RunMemberCommand:W_PackEnds
  RunOffice:W_Refused RunOfficeWait:W_LateRefused
  RunNone:W_Webhook RunWait:W_OnThenRan
  RunCover:W_Lifted RunCover:W_DueHeld
  RunSaveNotice:W_LateEnd RunSaveNotice:W_LateNotice
  RunSaveNotice:W_CardDrops
  RunCrash:W_WentOn RunGoOn:W_WentOn RunGoOn:W_SecondCut RunGoOn:W_OwedTwice
  RunGoOn:W_GoOnRefused RunGoOn:W_OwedSkips RunGoOnMember:W_WentOn
  RunGoOnMember:W_GoOnRefused RunGoOnMember:W_PackEnds RunGoOnWait:W_WentOn
  RunSave:W_EndedGoesOn RunCutCommand:W_CutTold RunCutTarget:W_CutTold
)

# <label>:<bugs put back>:<base cfg>:<property>
mutants=(
  'removeThenEnqueue:"removeThenEnqueue":MsgCrash:NoLoss'
  'cancelNotSaved:"cancelNotSaved":MsgCrash:NoDeliveryAfterCancel'
  'quotaOnlyFuture:"quotaOnlyFuture":MsgQuota:QuotaHolds'
  'noFitCheck:"noFitCheck":MsgFit:FitAtFire'
  'noKilledFit:"noKilledFit":MsgFit:FitAtFire'
  'leapfrog:"leapfrog":MsgSave:NoLeapfrog'
  'dropOn500:"dropOn500":MsgSave:NoLoss'
  'noDedupeKey:"noDedupeKey":MsgCrash:AtMostOnce'
  'noDedupeKey:"noDedupeKey":MsgSave:AtMostOnce'
  'cancelLive:"cancelLive":MsgCrash:CancelHonest'
  'noResumeKey:"noResumeKey":MsgResume:ResumeOnce'
  'noResumeKey:"noResumeKey":MsgResumeSave:ResumeOnce'
  'dropMemOnly:"dropMemOnly":MsgResume:NoResumeAfterDrop'
  'saveThenRow:"saveThenRow":RunCrash:NoSlotLost'
  'noSlotCheck:"noSlotCheck":RunCrash:OneRunPerSlot'
  'noSlotCheck:"noSlotCheck":RunSave:OneRunPerSlot'
  'oneSlotCheck:"oneSlotCheck":RunSave:OneRunPerSlot'
  'rowNotThrown:"rowNotThrown":RunSave:NoSlotLost'
  'noCatchUp:"noCatchUp":RunTriggers:NoSlotLost'
  'noSkip:"noSkip":RunTriggers:NoOverlap'
  'ignoreWait:"ignoreWait":RunWait:WaitShown'
  'noRaise:"noRaise","noRealign":RunWait:WaitHolds'
  'noRealign:"noRealign":RunCover:WaitHolds'
  'neverLift:"neverLift":RunCover:WaitShown'
  'endMovesDue:"endMovesDue":RunCover:NoSlotLost'
  'modelKeepsSlot:"modelKeepsSlot":RunCover:WaitShown'
  'turnOnKeepsSlot:"turnOnKeepsSlot":RunWait:NoCatchUpAfterOn'
  'noticeEveryFailure:"noticeEveryFailure":RunNotice:NoticeRule'
  'noFirstNotice:"noFirstNotice":RunNotice:NoticeRule'
  'endNotRetried:"endNotRetried":RunSaveNotice:NoticeRule'
  'endNotRetried:"endNotRetried":RunSaveNotice:EndKept'
  'noticeNotKept:"noticeNotKept":RunSaveNotice:NoticeRule'
  'rowBeforeEnds:"rowBeforeEnds":RunSaveNotice:NoticeRule'
  'noRetryAfterRestart:"noRetryAfterRestart":RunSaveNotice:NoticeRule'
  'cardNotSent:"cardNotSent":RunNotice:NoticeRule'
  'noCheck:"noCheck":RunOffice:MakerLimitsAtStart'
  'noRecheck:"noRecheck":RunMemberSession:MakerLimitsAtStart'
  'noRecheck:"noRecheck":RunOfficeWait:MakerLimitsAtStart'
  'noRecheck:"noRecheck":RunMemberCommand:MakerLimitsAtStart'
  'noRecheck:"noRecheck":RunTarget:MakerLimitsAtStart'
  'noRecheck:"noRecheck":RunGoOn:MakerLimitsAtStart'
  'noRecheck:"noRecheck":RunGoOnMember:MakerLimitsAtStart'
  'goOnUnmarked:"goOnUnmarked":RunGoOn:GoOnOnce'
  'markLater:"markLater":RunGoOn:GoOnOnce'
  'commandGoesOn:"commandGoesOn":RunCutCommand:GoOnOnce'
  'commandGoesOn:"commandGoesOn":RunCutTarget:GoOnOnce'
  'noHoldAtBoot:"noHoldAtBoot":RunGoOn:NoOverlap'
  'goOnIgnoresWait:"goOnIgnoresWait":RunGoOnWait:WaitHolds'
  'cutNotTold:"cutNotTold":RunGoOn:NoticeRule'
  'cutNotTold:"cutNotTold":RunCutCommand:NoticeRule'
  'stopEndsRuns:"stopEndsRuns":RunGoOn:CutGoesOn'
  'stopEndsRuns:"stopEndsRuns":RunCutCommand:CutGoesOn'
  'stopDropsEnds:"stopDropsEnds":RunSave:NoGoOnAfterEnd'
)

# <gap>:<base cfg>:<property>, one run per property the gap excuses.
gaps=(
  dropBackAfterFailedSave:MsgResumeSave:NoResumeAfterDrop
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
