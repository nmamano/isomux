#!/usr/bin/env bash
# Model-check the push gate model (formal/push-gate/README.md).
#
#   formal/push-gate/check.sh          every model, witness, mutant, inert guard and gap
#   formal/push-gate/check.sh MCTwo    one model (a .cfg name in this folder)
#
# A model passes when TLC finds no violation. A witness, a mutant and a gap
# pass when TLC reports the one property they name as violated:
#   - witness: a step that must be reachable;
#   - mutant: a past bug put back (Bugs); the property must catch it;
#   - gap: a finding left out of KnownGaps; the property must still see it,
#     so the run flips red when a fix lands and the gap is still declared.
# An inert guard passes when TLC finds no violation with it off (README
# "Teeth"): the guard has no effect in the model.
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

# tlc <cfg file> <log file>: runs TLC, echoes its exit code.
tlc() {
  local code=0
  (cd "$work" && java -Xmx"$heap" -XX:+UseParallelGC -Djava.io.tmpdir="$work" \
    -cp "$jar" tlc2.TLC -workers "$workers" -metadir "$work/states-$RANDOM" \
    -deadlock -lncheck final -config "$1" MC.tla) >"$2" 2>&1 || code=$?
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
    cp "$log" "$logs/push-gate-$name.log"
    echo "FAIL  $name (TLC exit $code); trace in $logs/push-gate-$name.log"
    grep -m1 "^Error:" "$log" || true
    failed=1
  fi
}

# derive <base> <out> <property> <bugs> <drop gap>: a cfg that checks only
# <property>, with Bugs and KnownGaps changed.
derive() {
  local base=$1 out=$2 prop=$3 bugs=$4 gap=$5 spec=Spec kind=PROPERTY
  case $prop in
    SignedOffGetsPushed) spec=LiveSpec ;;
    W_* | RejectedNotOut | PointPassesStart) kind=INVARIANT ;;
  esac
  sed -e '/^INVARIANT/d' -e '/^PROPERTIES/d' -e '/^SPECIFICATION/d' \
    -e "s/^    Bugs = .*/    Bugs = {$bugs}/" \
    "$here/$base.cfg" >"$out"
  if [ -n "$gap" ]; then
    sed -i -e "/^    KnownGaps = /s/\"$gap\"//" -e '/^    KnownGaps = /s/, *,/,/g' \
      -e '/^    KnownGaps = /s/{, */{/' -e '/^    KnownGaps = /s/, *}/}/' "$out"
  fi
  printf 'SPECIFICATION %s\n%s %s\n' "$spec" "$kind" "$prop" >>"$out"
}

# expect <label> <cfg> <property>: TLC must report <property> violated.
expect() {
  local label=$1 cfg=$2 prop=$3 log="$work/$1.log" code pattern
  case $prop in
    SignedOffGetsPushed) pattern="Temporal properties were violated" ;;
    *) pattern="(Invariant|Action property) $prop is violated" ;;
  esac
  code=$(tlc "$cfg" "$log")
  if grep -qE "$pattern" "$log"; then
    echo "ok    $label: $prop violated, as it must be"
  else
    cp "$log" "$logs/push-gate-$label.log"
    echo "FAIL  $label: TLC exit $code, $prop was not violated; log in $logs/push-gate-$label.log"
    grep -m1 "^Error:" "$log" || true
    failed=1
  fi
}

models=(
  MCTwo MCEdits MCNone MCLive MCLiveEdits MCLiveRepost MCOwn MCOwnParts MCOwnLive
  MCLate MCLateTwo MCLatePair MCLateParts MCLateNone MCLateAgain MCLateTwice
  MCLateThree MCLateEdits
  MCLateLive MCLateLivePair MCLateLiveParts
)

# <base cfg>:<witness>
witnesses=(
  MCTwo:W_Push MCTwo:W_RevertOnOrigin MCTwo:W_TwoParts MCTwo:W_Button
  MCTwo:W_Undo MCEdits:W_EditsWithIt MCNone:W_NoneOut
  MCTwo:W_PostDuringPush MCLive:WA_RefusedGo
  MCLate:W_RefusedRejected MCLate:W_RefusedNothing MCLate:W_RefusedUnsigned
  MCLate:W_RefusedEdits MCLate:W_RefusedPoint MCLate:WA_CandOnPushedX
  MCLate:W_LateRevertOut MCLate:W_EditsByCand MCLate:WA_BringKeeps
  MCLate:WA_BringAfterPush MCLate:W_OutByMain MCLate:W_PointAfterCand
  MCLate:WA_LeaveRevert MCLate:W_NotFastForward MCLate:W_NameHolds
  MCLateNone:W_RefusedMissing MCLateNone:W_RefusedExtra MCLateNone:WA_NoneTwoLate
  MCLateParts:W_RefusedPartly MCLateParts:W_RevertInParts MCLateParts:WA_RefusedThenTaken
  MCLateAgain:W_RedoInMain MCLateAgain:W_TwoOpen MCOwn:W_OwnRevertOut
)

# <label>:<bugs put back>:<base cfg>:<property> (README "Teeth"). The
# entries from keepDecision on put back the code before the fixes of
# isomux-loop ce5b83e, 8f5421b and 375c12f, one guard per mutant.
mutants=(
  'noItemFailOpen:"noItemFailOpen":MCTwo:PushOnlySignedOff'
  'noSpans:"noSpans":MCTwo:PushNoRejected'
  'noFirst:"noFirst":MCTwo:PushOnlySignedOff'
  'noEditsHold:"noEditsHold":MCEdits:PushOnlySignedOff'
  'repostTakesPushedMerge:"repostTakesPushedMerge", "noPushStart":MCLiveRepost:SignedOffGetsPushed'
  'holdsLostOnRepost:"holdsLostOnRepost":MCEdits:PushOnlySignedOff'
  'holdsLostOnUndo:"holdsLostOnUndo":MCEdits:PushOnlySignedOff'
  'noPushStart:"noPushStart":MCTwo:PushOnlySignedOff'
  'keepDecision:"keepDecision":MCTwo:PushOnlySignedOff'
  'revertLast:"revertLast", "revertBelowAll":MCTwo:PushNoRejected'
  'wakeOnce:"wakeOnce":MCLive:SignedOffGetsPushed'
  'rejectDuringPush:"rejectDuringPush":MCTwo:PushNoRejected'
  'commentsDuringPush:"commentsDuringPush":MCEdits:PushOnlySignedOff'
  'rejectedStays:"rejectedStays":MCTwo:PushOnlySignedOff'
  'editsAtPoint:"editsAtPoint":MCEdits:PushOnlySignedOff'
  'goStaysOnEnd:"goStaysOnEnd":MCLive:SignedOffGetsPushed'
  'undoOnOrigin:"undoOnOrigin":MCTwo:NoUndoOnOrigin'
  'rejectOnOrigin:"rejectOnOrigin":MCTwo:NoRejectOnOrigin'
  'undoSeesUnpushedOnly:"undoSeesUnpushedOnly":MCTwo:NoUndoOnOrigin'
  'revertUnpushedOnly:"revertUnpushedOnly", "revertBelowAll":MCTwo:RejectRevertsTask'
  'postDropsCovered:"postDropsCovered":MCTwo:RejectRevertsTask'
  'goStaysOnRefusal:"goStaysOnRefusal":MCLive:SignedOffGetsPushed'
  'buttonTakesItems:"buttonTakesItems":MCOwn:PushOnlySignedOff'
  'ownRevertKeepsItem:"ownRevertKeepsItem":MCOwnLive:SignedOffGetsPushed'
  'revertBelowAll:"revertBelowAll":MCOwnParts:RejectRevertsTask'
  'revertItemFirst:"revertItemFirst":MCLateTwice:RevertCounts'
  'revertJoins:"revertJoins":MCLateAgain:RevertCounts'
  'leftNoClose:"leftNoClose":MCLateLiveParts:SignedOffGetsPushed'
  'leftInMain:"leftInMain":MCLateLiveParts:SignedOffGetsPushed'
  'firstBlocker:"firstBlocker":MCLateThree:PointPassesStart'
  'nameWaiting:"nameWaiting":MCLate:PushOnlySignedOff'
  'nameRejected:"nameRejected":MCLate:PushNoRejected'
  'nameEdits:"nameEdits":MCLate:PushOnlySignedOff'
  'nameLiftsHold:"nameLiftsHold":MCLate:PushOnlySignedOff'
  'nameLiftsEdits:"nameLiftsEdits":MCLateEdits:PushOnlySignedOff'
  'candExtra:"candExtra":MCLateParts:PushOnlySignedOff'
  'partInCand:"partInCand":MCLateParts:PushNoRejected'
  'spanCarryAny:"spanCarryAny":MCLateParts:PushNoRejected'
  'lockNoNames:"lockNoNames":MCLate:PushNoRejected'
  'lateIsPoint:"lateIsPoint":MCLate:PushOnlySignedOff'
  'lateEditsPass:"lateEditsPass":MCLate:PushOnlySignedOff'
  'leaveDropsTask:"leaveDropsTask":MCLate:PushOnlySignedOff'
  'leaveClosesSpan:"leaveClosesSpan":MCLate:PushNoRejected'
  'leaveKeepsApproval:"leaveKeepsApproval":MCLate:PushOnlySignedOff'
  'revertTakesAll:"revertTakesAll":MCLateParts:PushNoRejected'
  'partCloses:"partCloses":MCLateParts:PushNoRejected'
  'spanClosesEarly:"spanClosesEarly":MCLate:PushNoRejected'
  'changeOfOff:"changeOfOff":MCLate:NoUndoOnOrigin'
  'changeOfOff-reject:"changeOfOff":MCLate:NoRejectOnOrigin'
  'settleResets:"settleResets":MCLate:BringKeepsApproval'
  'landedForgotten:"landedForgotten":MCLate:BringKeepsApproval'
  'freshReverted:"freshReverted":MCLateParts:BringKeepsApproval'
  'settleKeepsItem:"settleKeepsItem":MCLate:PushNoRejected'
  'pushedNoOrigin:"pushedNoOrigin":MCLate:PushOnlySignedOff'
  'ownRevertNoSpan:"ownRevertNoSpan":MCOwn:PushOnlySignedOff'
  'settleOff:"settleOff":MCLateLive:SignedOffGetsPushed'
)

# <label>:<bugs put back>:<base cfg>:<property> that must still hold
# (README "Teeth": guards with no effect in the model).
# noneDropsLate is no guard but a bug that only makes the app refuse a good
# candidate: with it on, the witness must not be reached any more.
inert=(
  'postDuringPush:"postDuringPush":MCTwo:PushNoRejected'
  'lastPartOnly:"lastPartOnly":MCTwo:PushOnlySignedOff'
  'mergedDropsCovered:"mergedDropsCovered":MCTwo:RejectRevertsTask'
  'partTaken:"partTaken":MCLateParts:PushNoRejected'
  'nameNotIn:"nameNotIn":MCLateParts:PushOnlySignedOff'
  'carriedStays:"carriedStays":MCLateLive:SignedOffGetsPushed'
  'lateLockOnly:"lateLockOnly":MCLateLive:SignedOffGetsPushed'
  'noneDropsLate:"noneDropsLate":MCLateNone:WA_NoneTwoLate'
)

# <gap>:<base cfg>:<property>, one run per property the gap excuses
# (README "Gaps").
gaps=(
  lostReport:MCTwo:PushOnlySignedOff
  lateUnnamed:MCLate:PushOnlySignedOff
  lateLeftBack:MCLateParts:RejectRevertsTask
  lateLeftBack:MCLateParts:PushOnlySignedOff
)

if [ $# -gt 0 ]; then
  for name in "$@"; do check_model "$name"; done
  exit $failed
fi

for name in "${models[@]}"; do check_model "$name"; done
for entry in "${witnesses[@]}"; do
  base=${entry%%:*} w=${entry#*:}
  derive "$base" "$work/$w.cfg" "$w" "" ""
  expect "$w" "$work/$w.cfg" "$w"
done
for entry in "${mutants[@]}"; do
  IFS=: read -r label bugs base prop <<<"$entry"
  derive "$base" "$work/$label.cfg" "$prop" "$bugs" ""
  expect "$label" "$work/$label.cfg" "$prop"
done
for entry in "${inert[@]}"; do
  IFS=: read -r label bugs base prop <<<"$entry"
  derive "$base" "$work/inert-$label.cfg" "$prop" "$bugs" ""
  log="$work/inert-$label.log"
  code=$(tlc "$work/inert-$label.cfg" "$log")
  if [ "$code" = 0 ] && grep -q "No error has been found" "$log"; then
    echo "ok    inert $label: $prop holds with it off: $(summary "$log")"
  else
    cp "$log" "$logs/push-gate-inert-$label.log"
    echo "FAIL  inert $label (TLC exit $code): $prop does not hold with it off; log in $logs/push-gate-inert-$label.log"
    grep -m1 "^Error:" "$log" || true
    failed=1
  fi
done
for entry in "${gaps[@]}"; do
  IFS=: read -r gap base prop <<<"$entry"
  derive "$base" "$work/gap-$gap-$prop.cfg" "$prop" "" "$gap"
  expect "gap-$gap-$prop" "$work/gap-$gap-$prop.cfg" "$prop"
done
exit $failed
