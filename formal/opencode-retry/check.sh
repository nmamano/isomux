#!/usr/bin/env bash
# Model-check the OpenCode retry-once model (formal/opencode-retry/README.md).
#
#   formal/opencode-retry/check.sh               every model and every witness
#   formal/opencode-retry/check.sh MCClientId    one model (a .cfg name here)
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
# exit code. A turn that can never end is a deadlock (the model's Done step
# stutters only after the turn ended).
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
      echo "ok    $name: breaks $expect, as expected"
      return
    fi
    echo "FAIL  $name: expected TLC to break $expect, got exit $code; log in $logs/$name.log"
    grep -m1 -E "^Error:" "$log" || true
  fi
  cp "$log" "$logs/$name.log"
  failed=1
}

# check_witness <witness>: MCWitness.cfg with that witness as its invariant.
check_witness() {
  local w=$1 cfg="$work/MCWitness-$1.cfg" log="$work/$1.log" code
  sed "s/WITNESS/$w/" "$here/MCWitness.cfg" >"$cfg"
  code=$(tlc "$cfg" "$log")
  if [ "$code" = 12 ] && grep -q "^Error: Invariant $w is violated" "$log"; then
    echo "ok    $w: reachable"
  else
    cp "$log" "$logs/$w.log"
    echo "FAIL  $w: TLC exit $code, the witness was not reached; log in $logs/$w.log"
    failed=1
  fi
}

# The expected violation of each model; none for a model that must hold.
declare -A expects=(
  [MCClientId]=""
  [MCAnswerId]=NoDoubleAct
  [MCAnswerIdClean]=RetryWhenClean
  [MCNoKill]=NoDoubleAct
  [MCNoPersist]=NoDoubleAct
)
witnesses=(W_RetriedOk W_RetryRefused W_LostServerActed W_SecondLossFails
  W_StopInRetryWait W_RetryOnSameServer)

if [ $# -gt 0 ]; then
  for name in "$@"; do
    [ -v "expects[$name]" ] || { echo "check.sh: no model $name" >&2; exit 2; }
    check "$name" "${expects[$name]}"
  done
else
  for name in MCClientId MCAnswerId MCAnswerIdClean MCNoKill MCNoPersist; do
    check "$name" "${expects[$name]}"
  done
  for w in "${witnesses[@]}"; do check_witness "$w"; done
fi
exit $failed
