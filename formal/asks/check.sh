#!/usr/bin/env bash
# Model-check the asks model (formal/asks/README.md).
#
#   formal/asks/check.sh             every model, witness, mutant, gap and limit
#   formal/asks/check.sh AsksMember  one model (a .cfg name in this folder)
#
# A model passes when TLC finds no violation. A witness, a mutant, a gap and
# a limit pass when TLC reports the one property they name as violated:
#   - witness: a step that must be reachable (a property that holds proves
#     nothing if its step never happens);
#   - mutant: a defect put back (Bugs); the property must catch it;
#   - gap: a model of the code where a gap can happen (README "Gaps"); the
#     property must see it, so the run flips red when a fix lands in the code
#     and the model is not brought in step;
#   - limit: a documented limit switched on (Limits); the property shows it.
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
module=Asks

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
    cp "$log" "$logs/asks-$name.log"
    echo "FAIL  $name (TLC exit $code); trace in $logs/asks-$name.log"
    grep -m1 "^Error:" "$log" || true
    failed=1
  fi
}

# derive <base> <out> <property> <bugs>: a cfg that checks only <property>,
# with Bugs set.
derive() {
  local base=$1 out=$2 prop=$3 bugs=$4
  sed -e '/^INVARIANT/d' -e "s/^    Bugs = .*/    Bugs = {$bugs}/" \
    "$here/$base.cfg" >"$out"
  printf 'INVARIANT %s\n' "$prop" >>"$out"
}

# expect <label> <cfg> <property>: TLC must report <property> violated.
expect() {
  local label=$1 cfg=$2 prop=$3 log="$work/$1.log" code
  code=$(tlc "$cfg" "$log")
  if grep -qE "Invariant $prop is violated" "$log"; then
    echo "ok    $label: $(grep -m1 -oE "Invariant $prop is violated" "$log"), as it must be"
  else
    cp "$log" "$logs/asks-$label.log"
    echo "FAIL  $label: TLC exit $code, $prop was not violated; log in $logs/asks-$label.log"
    grep -m1 "^Error:" "$log" || true
    failed=1
  fi
}

# The models that hold every property (README "Models").
models=(AsksMember AsksSeveral AsksRoom AsksValues AsksValuesNamed AsksRace
  AsksRaceRewrite)

# <base cfg>:<witness>
witnesses=(
  AsksMember:W_Reply AsksMember:W_Dismiss AsksMember:W_Postpone
  AsksMember:W_RewriteEdit AsksMember:W_RuleDecline AsksMember:W_OwnerOther
  AsksMember:W_TakeBack AsksMember:W_Delete AsksMember:W_Busy
  AsksMember:W_RefusedAgain
  AsksSeveral:W_SecondMember AsksSeveral:W_Busy AsksSeveral:W_Lost
  AsksRoom:W_SecondMember AsksRoom:W_Lost
  AsksValues:W_Save AsksValues:W_MoveSave AsksValues:W_Run
  AsksValues:W_Decline AsksValues:W_ValueRefused
  AsksValuesNamed:W_Save AsksValuesNamed:W_MoveSave
  AsksRace:W_Reply AsksRace:W_Delete AsksRace:W_TakeBack
  AsksRace:W_VersionRefused AsksRace:W_EditBusy AsksRace:W_DeleteBusy
  AsksRaceRewrite:W_EditBusy AsksStop:W_TakeBackKept
)

# <label>:<bugs put back>:<base cfg>:<property>
mutants=(
  'agentAnswers:"agentAnswers":AsksMember:OnlyNamed'
  'agentAnswersValue:"agentAnswers":AsksValues:OnlyNamed'
  'ownerAgentSudo:"ownerAgentSudo":AsksValues:OnlyNamed'
  'noReachCheck:"noReachCheck":AsksSeveral:OnlyNamed'
  'noReachCheckRoom:"noReachCheck":AsksRoom:OnlyNamed'
  'roomOwnerOther:"roomOwnerOther":AsksRoom:OnlyNamed'
  'ownerOtherOnValue:"ownerOtherOnValue":AsksValues:OnlyNamed'
  'sudoNoLiveOwner:"sudoNoLiveOwner":AsksValues:OnlyNamed'
  'noBusy:"noBusy":AsksSeveral:AnswerOnce'
  'ruleReply:"ruleReply":AsksMember:AnswerOnce'
  'secretReply:"secretReply":AsksValues:ValueOnlyItsRequest'
  'sudoReply:"sudoReply":AsksValues:ValueOnlyItsRequest'
  'moveKeepsId:"moveKeepsId":AsksValuesNamed:ValueOnlyItsRequest'
  'editValueAsk:"editValueAsk":AsksValues:ValueOnlyItsRequest'
  'editSudoAsk:"editSudoAsk":AsksValues:ValueOnlyItsRequest'
  'editAtRuleStage:"editAtRuleStage":AsksMember:NoOldTextAnswer'
  'answerClosed:"answerClosed":AsksMember:DeletedTakesNone'
  'noAnswerVersion:"noAnswerVersion":AsksRace:NoStaleQuote'
  'noAnswerVersionRule:"noAnswerVersion":AsksRace:RuleOnAnswered'
  'editInFlight:"editInFlight":AsksRace:NoCloseNewer'
  'editInFlightRewrite:"editInFlight":AsksRaceRewrite:NoCloseNewer'
  'deleteInFlight:"deleteInFlight":AsksRace:DeletedTakesNone'
  'deleteTakeBack:"deleteInFlight","takeBackWithdrawn":AsksRace:NoWithdrawnReopen'
  'stopTakeBack:"takeBackWithdrawn":AsksStop:NoWithdrawnReopen'
  'stopDeleted:"takeBackWithdrawn":AsksStop:DeletedTakesNone'
)

# <gap>:<cfg>:<property>, one run per property the gap breaks.
gaps=(
  stopAnswerTwice:AsksStop:AnswerOnce
)

# <label>:<cfg>:<property>
limits=(
  writeFail:AsksWriteFail:AnswerOnce
)

# Every property, one by one (NoOldTextAnswer is NoStaleQuote, NoCloseNewer
# and RuleOnAnswered).
props=(OnlyNamed AnswerOnce NoStaleQuote NoCloseNewer RuleOnAnswered
  ValueOnlyItsRequest DeletedTakesNone NoWithdrawnReopen)

# <cfg>:<the properties its gap and limit runs break>: the cfg must hold
# every other property.
rest=(
  'AsksStop:AnswerOnce'
  'AsksWriteFail:AnswerOnce'
)

if [ $# -gt 0 ]; then
  for name in "$@"; do check_model "$name"; done
  exit $failed
fi

for name in "${models[@]}"; do check_model "$name"; done
for entry in "${witnesses[@]}"; do
  base=${entry%%:*} w=${entry#*:}
  derive "$base" "$work/$base-$w.cfg" "$w" ""
  expect "$base-$w" "$work/$base-$w.cfg" "$w"
done
for entry in "${mutants[@]}"; do
  IFS=: read -r label bugs base prop <<<"$entry"
  derive "$base" "$work/$base-$label.cfg" "$prop" "$bugs"
  expect "$base-$label" "$work/$base-$label.cfg" "$prop"
done
for entry in "${gaps[@]}"; do
  IFS=: read -r gap base prop <<<"$entry"
  derive "$base" "$work/$base-gap-$gap.cfg" "$prop" ""
  expect "$base-gap-$gap" "$work/$base-gap-$gap.cfg" "$prop"
done
for entry in "${limits[@]}"; do
  IFS=: read -r label base prop <<<"$entry"
  derive "$base" "$work/$base-limit-$label.cfg" "$prop" ""
  expect "$base-limit-$label" "$work/$base-limit-$label.cfg" "$prop"
done
for entry in "${rest[@]}"; do
  base=${entry%%:*} broken=" ${entry#*:} "
  out="$work/$base-rest.cfg" log="$work/$base-rest.log"
  sed -e '/^INVARIANT/d' "$here/$base.cfg" >"$out"
  printf 'INVARIANT TypeOK\n' >>"$out"
  for prop in "${props[@]}"; do
    case "$broken" in *" $prop "*) ;; *) printf 'INVARIANT %s\n' "$prop" >>"$out" ;; esac
  done
  code=$(tlc "$out" "$log")
  if [ "$code" = 0 ] && grep -q "No error has been found" "$log"; then
    echo "ok    $base-rest: holds every property but$broken"
  else
    cp "$log" "$logs/asks-$base-rest.log"
    echo "FAIL  $base-rest (TLC exit $code); trace in $logs/asks-$base-rest.log"
    grep -m1 "^Error:" "$log" || true
    failed=1
  fi
done
exit $failed
