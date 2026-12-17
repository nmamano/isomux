#!/usr/bin/env bash
# Model-check the usage accounting model (formal/usage/README.md).
#
#   formal/usage/check.sh            every model, every witness and the trace
#   formal/usage/check.sh Trace      the spec's ledger operators against the
#                                    server's functions (trace.ts, Trace.tla)
#   formal/usage/check.sh <cfg>      one model (a .cfg name here)
#
# A model with no expected violation passes when TLC finds none. A model
# with an expected violation passes only when TLC breaks that property, so
# a change that fixes a finding or hides it fails here until the spec and
# this list change with it. A witness passes when TLC reaches it.
#
# Needs java 11 or newer, and bun for Trace. Fetches tla2tools.jar once into
# the cache folder and checks its sha256. Env: TLC_WORKERS (default 4),
# TLC_HEAP (default 2g), TLC_CACHE (default ~/.cache/isomux-tla). The log of
# each failed run stays in $TLC_CACHE/logs.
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

# tlc <module> <cfg file> <log file>: runs TLC, echoes its exit code.
tlc() {
  local code=0
  (cd "$work" && java -Xmx"$heap" -XX:+UseParallelGC -Djava.io.tmpdir="$work" \
    -cp "$jar" tlc2.TLC -workers "$workers" -metadir "$work/states-$RANDOM" \
    -config "$2" "$1") >"$3" 2>&1 || code=$?
  echo "$code"
}

logs=$cache/logs
mkdir -p "$logs"

summary() {
  grep -E "distinct states found|Finished in" "$1" | tail -2 | tr '\n' ' '
}

failed=0

# check <cfg name> [<property it must break>]
check() {
  local name=$1 expect=${2:-} log="$work/$1.log" module=MC.tla code
  if [ "$name" = Trace ]; then
    command -v bun >/dev/null || { echo "check.sh: Trace needs bun" >&2; exit 2; }
    bun "$here/trace.ts" "$work/TraceLines.tla"
    module=Trace.tla
  fi
  code=$(tlc "$module" "$here/$name.cfg" "$log")
  if [ -z "$expect" ]; then
    if [ "$code" = 0 ] && grep -q "No error has been found" "$log"; then
      echo "ok    $name: $(summary "$log")"
      return
    fi
    echo "FAIL  $name (TLC exit $code); trace in $logs/$name.log"
    grep -m1 -E "^Error:" "$log" || true
    [ "$name" = Trace ] && cp "$work/TraceLines.tla" "$logs/TraceLines.tla"
  else
    if [ "$code" != 0 ] && grep -qE "^Error: (Invariant|Action property) $expect is violated" "$log"; then
      echo "ok    $name: breaks $expect, as expected"
      return
    fi
    echo "FAIL  $name: expected TLC to break $expect, got exit $code; log in $logs/$name.log"
    grep -m1 -E "^Error:" "$log" || true
  fi
  cp "$log" "$logs/$name.log"
  failed=1
}

# check_witness <cfg> <witness>: that witness cfg with the witness as its
# invariant.
check_witness() {
  local base=$1 w=$2 cfg="$work/$1-$2.cfg" log="$work/$2.log" code
  sed "s/WITNESS/$w/" "$here/$base.cfg" >"$cfg"
  code=$(tlc MC.tla "$cfg" "$log")
  if [ "$code" = 12 ] && grep -q "^Error: Invariant $w is violated" "$log"; then
    echo "ok    $w: reachable"
  else
    cp "$log" "$logs/$w.log"
    echo "FAIL  $w: TLC exit $code, the witness was not reached; log in $logs/$w.log"
    failed=1
  fi
}

# The expected violation of each model; none for a model that must hold.
# Mutants: each wrong version must break its property.
declare -A expects=(
  [Trace]=""
  [MCClaude]=""
  [MCCodex]=""
  [MCOpenCode]=""
  [MCCodexWriteFail]=""
  [MCOpenCodeWriteFail]=""
  [MCClaudeFaults]=""
  [MCCodexFaults]=""
  [MCOpenCodeFaults]=""
  [MCClaudeUnreadable]=""
  [MCClaudeIOFail]=""
  [MCClaudeOfficeNull]=""
  [MutNoBase]=NoDoubleCount
  [MutNoMin]=CountedOnce
  [MutNoRefine]=CountedOnce
  [MutLastReportedNoBase]=NoDoubleCount
  [MutRollKeepsCur]=NoDoubleCount
  [MutNoDedupe]=NoDoubleCount
  [MutCodexNoBaseline]=NoDoubleCount
  [MutForkBase]=CountedOnce
  [MutReadWipes]=LifetimeNeverDrops
  [MutRollGoesOn]=CountedOnce
  [MutRollGoesOnDrops]=LifetimeNeverDrops
  [MutRefineGoesOn]=CountedOnce
  [MutSplitNoDedupe]=SplitMatchesTotal
  [MutSplitRolled]=SplitMatchesTotal
)
models=(Trace MCClaude MCCodex MCOpenCode MCCodexWriteFail MCOpenCodeWriteFail
  MCClaudeFaults MCCodexFaults MCOpenCodeFaults
  MCClaudeUnreadable MCClaudeIOFail MCClaudeOfficeNull
  MutNoBase MutNoMin MutNoRefine MutLastReportedNoBase MutRollKeepsCur MutNoDedupe
  MutCodexNoBaseline MutForkBase MutReadWipes MutRollGoesOn MutRollGoesOnDrops
  MutRefineGoesOn MutSplitNoDedupe MutSplitRolled)
# <witness cfg>:<witness>
witnesses=(
  MCWitness:W_RefineRestored MCWitness:W_RefineMinReported
  MCWitness:W_RefineWriteFail MCWitness:W_RefineReadFail
  MCWitness:W_OfficeNull MCWitness:W_Unreadable
  MCWitness:W_RollLastReported MCWitness:W_RollZeroSkip MCWitness:W_RollMoves
  MCWitness:W_AccBased MCWitness:W_AccReanchor MCWitness:W_Lost
  MCWitness:W_KillPastCostState MCWitness:W_Fork MCWitness:W_Fresh
  MCWitness:W_AccWriteFail MCWitness:W_AccReadFail
  MCWitness:W_RollWriteFail MCWitness:W_RollReadFail
  MCWitness:W_ForkCounts MCWitnessCodex:W_ForkCounts
  MCWitnessOpenCode:W_ForkCounts
  MCWitnessCodex:W_AccReplay MCWitnessCodex:W_CodexResumedTokens
  MCWitnessOpenCode:W_AccDedupe
)

if [ $# -gt 0 ]; then
  for name in "$@"; do
    [ -v "expects[$name]" ] || { echo "check.sh: no model $name" >&2; exit 2; }
    check "$name" "${expects[$name]}"
  done
else
  for name in "${models[@]}"; do check "$name" "${expects[$name]}"; done
  for w in "${witnesses[@]}"; do check_witness "${w%%:*}" "${w#*:}"; done
fi
exit $failed
