#!/usr/bin/env bash
# Model-check the tab grant model (formal/browser-grants/README.md).
#
#   formal/browser-grants/check.sh             every model, witness and finding
#   formal/browser-grants/check.sh MCAuth      one model or finding (a .cfg name)
#   formal/browser-grants/check.sh MCPopups3 MCFull   the desktop-only models
#
# A model passes when TLC finds no violation; every fix of a known finding
# is on in it, so the rest of the protocol is still checked. A witness
# passes when TLC reaches its step: a witness that never happens means part
# of the model is dead. A finding passes when TLC breaks exactly the
# invariant its .cfg names, with that finding's fix off; when the code fix
# lands, its task deletes the finding .cfg and the fix flag. A mutant (Set*
# models only) passes when TLC breaks the invariant that the list below
# names, with one defect put back.
#
# Needs java 11 or newer. Fetches tla2tools.jar once into the cache folder and
# checks its sha256. Env: TLC_WORKERS (default 2 per run), TLC_JOBS (runs at
# once, default 2), TLC_HEAP (per run, default 2g), TLC_CACHE (default
# ~/.cache/isomux-tla), TLC_NOSYM (set: run without the symmetry of
# assignment ids, to check that it prunes nothing). The log of each failed
# run stays in $TLC_CACHE/logs, and so do all logs of a run that is stopped
# (Ctrl-C, or TERM from timeout): a desktop model that hits a time cap has
# no other record.
set -euo pipefail

TLA_VERSION=1.7.4
TLA_SHA256=936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88
here=$(cd "$(dirname "$0")" && pwd)
cache=${TLC_CACHE:-$HOME/.cache/isomux-tla}
jar=$cache/tla2tools-$TLA_VERSION.jar
workers=${TLC_WORKERS:-2}
jobs=${TLC_JOBS:-2}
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
logs=$cache/logs
mkdir -p "$logs"
runner=

# The pid and its descendants, parents first.
tree() {
  local c
  echo "$1"
  for c in $(pgrep -P "$1" || true); do tree "$c"; done
}

# A stopped run: end the TLC runs and keep their logs before $work goes.
stopped() {
  trap - INT TERM
  local f n=0
  if [ -n "$runner" ]; then
    # shellcheck disable=SC2046 # one pid per word
    kill -TERM $(tree "$runner") 2>/dev/null || true
    wait "$runner" 2>/dev/null || true
  fi
  for f in "$work"/*.log; do
    [ -f "$f" ] || continue
    cp "$f" "$logs/" && n=$((n + 1))
  done
  echo "check.sh: stopped; $n TLC logs in $logs" >&2
  exit 130
}
trap stopped INT TERM

# The models, each with the witnesses it must reach.
declare -A witnesses=(
  [MCAuth]="otherAgentRuns continue clientClose srvAccess expired"
  [MCReach]="revalidate deleteAgent retire"
  [MCOpen]="openedRuns agentClose off released"
  [MCGen]="resumedOn runsOnLaterConnection duplicateHello cleanup srvClosed disconnect resumeExpired"
  [MCRevoke]="revoke revokeAll refused pair"
  [MCPopups]="popupReady popupRuns onDetach recAttach pageClosed pageSwapped recTimer popupGoneRootOn recovered"
  [MCRecovery]="recAttach recTimer srvRecTimeout pageClosed popupRuns popupGoneRootOn recovered"
  [MCOffices]="cleanup offer"
  [MCPopups3]="recDropped"
  [SetSave]="change widerApplies overtaken narrowNotSaved wideNotSaved mixedNotSaved reconnectNotSaved restartInSave orphanLands chromeRestart"
)
models=(MCAuth MCReach MCOpen MCGen MCRevoke MCPopups MCRecovery MCOffices SetSave)
findings=()
# <defect put back>:<the invariant it must break>, in SetSave.
mutants=(
  applyAfterSave:OfficeAgreesAtRest applyAfterSave:OfficeAgrees
  noSession:NarrowHolds sessionOnFailure:NarrowHolds noOvertaken:NarrowHolds
  wideFirst:NoUnsavedWide sessionStays:SavedHolds
  okOnFailure:NoFalseOk overtakenOk:NoFalseOk
)
# Too large for the default run: name them to run them (on the desktop).
# shellcheck disable=SC2034 # a list for the reader
desktop=(MCPopups3 MCFull)

# run <name> <cfg file>: TLC in its own folder; writes $work/<name>.log and
# $work/<name>.code. Set* models check AccessSetting.tla.
run() {
  local name=$1 cfg=$2 dir="$work/$1" code=0 spec=MC
  [[ $name == *Set[A-Z]* ]] && spec=AccessSetting
  mkdir -p "$dir"
  cp "$here"/*.tla "$dir"/
  (cd "$dir" && java -Xmx"$heap" -XX:+UseParallelGC -Djava.io.tmpdir="$dir" \
    -cp "$jar" tlc2.TLC -workers "$workers" -metadir "$dir/states" \
    -deadlock -config "$cfg" "$spec.tla") >"$work/$name.log" 2>&1 || code=$?
  echo "$code" >"$work/$name.code"
}

summary() {
  grep -E "distinct states found" "$1" | tail -1 | sed 's/.*generated, //'
}

# verdict <kind> <name> [witness or invariant]: prints ok or FAIL, returns 1 on FAIL.
verdict() {
  local kind=$1 name=$2 arg=${3:-} log="$work/$2.log" code
  code=$(cat "$work/$name.code")
  case $kind in
    model)
      if [ "$code" = 0 ] && grep -q "No error has been found" "$log"; then
        echo "ok    $name: $(summary "$log")"; return 0; fi ;;
    witness)
      if [ "$code" = 12 ] && grep -q "Invariant WitnessNotReached is violated" "$log"; then
        echo "ok    $name: reachable"; return 0; fi ;;
    finding|mutant)
      if [ "$code" = 12 ] && grep -q "Invariant $arg is violated" "$log"; then
        echo "ok    $name: TLC breaks $arg"; return 0; fi ;;
  esac
  cp "$log" "$logs/$name.log"
  echo "FAIL  $name ($kind, TLC exit $code); log in $logs/$name.log"
  grep -m1 -E "^Error:" "$log" || true
  return 1
}

# The invariant a finding's .cfg names (its only INVARIANT line).
invariant_of() { awk '$1 == "INVARIANT" {print $2}' "$1"; }

jobs_list=()
add() { jobs_list+=("$1|$2|$3|${4:-}"); }

plan() {
  local name=$1 cfg="$here/$1.cfg"
  [ -f "$cfg" ] || { echo "check.sh: no $cfg" >&2; exit 2; }
  if [ -n "${TLC_NOSYM:-}" ]; then
    sed '/^SYMMETRY /d' "$cfg" >"$work/$name.cfg"
    cfg="$work/$name.cfg"
  fi
  if [[ $name == MCFinding* ]]; then
    add finding "$name" "$cfg" "$(invariant_of "$cfg")"
    return
  fi
  add model "$name" "$cfg"
  for w in ${witnesses[$name]:-}; do
    local wcfg="$work/W_${name}_$w.cfg"
    sed -e "s/^    Witness = .*/    Witness = \"$w\"/" -e '/^INVARIANT /d' "$cfg" >"$wcfg"
    echo "INVARIANT WitnessNotReached" >>"$wcfg"
    add witness "W_${name}_$w" "$wcfg" "$w"
  done
  [ "$name" = SetSave ] || return 0
  for m in "${mutants[@]}"; do
    local mname="M_${name}_${m/:/_}"
    sed -e "s/^    Bugs = .*/    Bugs = {\"${m%%:*}\"}/" -e '/^INVARIANT /d' "$cfg" >"$work/$mname.cfg"
    echo "INVARIANT ${m#*:}" >>"$work/$mname.cfg"
    add mutant "$mname" "$work/$mname.cfg" "${m#*:}"
  done
}

if [ $# -gt 0 ]; then
  for name in "$@"; do plan "$name"; done
else
  for name in "${models[@]}" "${findings[@]}"; do plan "$name"; done
fi

export -f run
export work here jar heap workers
# In the background, so that a signal runs stopped() at once: bash runs a
# trap only after its foreground command ends.
printf '%s\n' "${jobs_list[@]}" | cut -d'|' -f2,3 | tr '|' ' ' |
  xargs -P "$jobs" -n 2 bash -c 'run "$0" "$1"' &
runner=$!
wait "$runner"
runner=

failed=0
for job in "${jobs_list[@]}"; do
  IFS='|' read -r kind name cfg arg <<<"$job"
  verdict "$kind" "$name" "$arg" || failed=1
done
exit $failed
