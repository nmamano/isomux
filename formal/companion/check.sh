#!/usr/bin/env bash
# Model-check the computer use companion model (formal/companion/README.md).
#
#   formal/companion/check.sh             the ablation and witness models
#   formal/companion/check.sh --all       also the MCFixed models (hours)
#   formal/companion/check.sh MCNoFifo ...  the named models (.cfg names here)
#
# A model with no expected violation passes when TLC finds none. A model
# with an expected violation passes only when TLC breaks that invariant, so
# a change that fixes a finding or hides it fails here until the spec and
# this list change with it. A witness passes when TLC reaches it.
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

# tlc <cfg file> <log file>: runs TLC with deadlock checking on, echoes its
# exit code. A companion that can get stuck is a deadlock (the Done step
# stutters only when nothing runs and the member's steps are used up).
tlc() {
  local code=0
  (cd "$work" && java -Xmx"$heap" -XX:+UseParallelGC -Djava.io.tmpdir="$work" \
    -cp "$jar" tlc2.TLC -workers "$workers" -metadir "$work/states-$RANDOM" \
    -config "$1" MC.tla) >"$2" 2>&1 || code=$?
  echo "$code"
}

logs=$cache/logs
mkdir -p "$logs"

summary() {
  grep -E "distinct states found|Finished in" "$1" | tail -2 | tr '\n' ' '
}

failed=0

# check <cfg name> [<invariant it must break>]
check() {
  local name=$1 expect=${2:-} log="$work/$1.log" code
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
      echo "ok    $name: breaks $expect, as expected: $(summary "$log")"
      return
    fi
    echo "FAIL  $name: expected TLC to break $expect, got exit $code; log in $logs/$name.log"
    grep -m1 -E "^Error:" "$log" || true
  fi
  cp "$log" "$logs/$name.log"
  failed=1
}

# check_witness <platform> <witness>: MCWitness<platform>.cfg with that
# witness as its invariant.
check_witness() {
  local plat=$1 w=$2 cfg="$work/MCWitness-$2.cfg" log="$work/$2.log" code
  sed "s/WITNESS/$w/" "$here/MCWitness$plat.cfg" >"$cfg"
  code=$(tlc "$cfg" "$log")
  if [ "$code" = 12 ] && grep -q "^Error: Invariant $w is violated" "$log"; then
    echo "ok    $w ($plat): reachable: $(summary "$log")"
  else
    cp "$log" "$logs/$w.log"
    echo "FAIL  $w ($plat): TLC exit $code, the witness was not reached; log in $logs/$w.log"
    failed=1
  fi
}

# The expected violation of each model; none for a model that must hold.
declare -A expects=(
  [MCFixedCore]=""
  [MCFixedCoreMac]=""
  [MCFixedUpdWin]=""
  [MCFixedUpdTask]=""
  [MCFixedUpdMac]=""
  [MCFixedCli]=""
  [MCCrashAfterStop]=StopWinsStrict
  [MCNoFifo]=AlwaysEndsAtUnpair
  [MCClickAnyTime]=StopWins
  [MCAnyStart]=StopWins
  [MCFixedCard]=""
  [MCFixedCardCrash]=""
  [MCCardAnyId]=CardOwn
  [MCCardNoExpiry]=CardShortLife
  [MCFixedFail]=""
  [MCFixedFailMac]=""
  [MCFailUncaught]=StopWins
  [MCFailUncaughtMac]=StopWins
  [MCFailUnmarked]=StopWins
  [MCFailSaysUnpaired]=UnpairTold
  [MCFailAskedOnly]=UnpairTold
  [MCFailAnsweredOnly]=UnpairTold
)
quick=(MCCrashAfterStop MCNoFifo MCClickAnyTime MCAnyStart MCCardAnyId
  MCCardNoExpiry MCFailUncaught MCFailUncaughtMac MCFailUnmarked
  MCFailSaysUnpaired MCFailAskedOnly MCFailAnsweredOnly)
witnesses=(Win:W_Updated Win:W_StopInUpdate Win:W_Replaced Win:W_PromptAct
  Win:W_WdRestart Win:W_TaskRestart Win:W_Refused Win:W_CliUnpair Win:W_UnpairDone
  Mac:W_Updated Mac:W_LaunchdRestart Card:W_CardAct Fail:W_SaysPaired
  Fail:W_StopKept)

if [ $# -gt 0 ] && [ "$1" != --all ]; then
  for name in "$@"; do
    [ -v "expects[$name]" ] || { echo "check.sh: no model $name" >&2; exit 2; }
    check "$name" "${expects[$name]}"
  done
else
  for name in "${quick[@]}"; do check "$name" "${expects[$name]}"; done
  for pw in "${witnesses[@]}"; do check_witness "${pw%%:*}" "${pw#*:}"; done
  if [ "${1:-}" = --all ]; then
    for name in MCFixedCore MCFixedCoreMac MCFixedCli MCFixedUpdWin MCFixedUpdTask MCFixedUpdMac MCFixedCard MCFixedCardCrash MCFixedFail MCFixedFailMac; do
      check "$name" ""
    done
  fi
fi
exit $failed
