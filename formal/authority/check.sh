#!/usr/bin/env bash
# Model-check the authority model (formal/authority/README.md).
#
#   formal/authority/check.sh            every model and every witness
#   formal/authority/check.sh MCPack     one model (a .cfg name in this folder)
#   formal/authority/check.sh MCFull     every step family at once (about an hour)
#   formal/authority/check.sh Trace      the model's guards against the server's
#                                        checks (trace.ts, Trace.tla; about a minute)
#   formal/authority/check.sh MCPack/2   part 2 of MCPack's last step (LastParts
#                                        in Authority.tla; the CI runs each part)
#
# A model passes when TLC finds no violation. A witness passes when TLC finds
# a step that matches it and no other check fails: a witness that holds means
# part of the model is unreachable, so the run fails.
#
# Needs java 11 or newer, and bun for Trace. Fetches tla2tools.jar once into the cache folder and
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

# tlc <cfg file> <log file> [module]: runs TLC (on MC.tla by default),
# echoes its exit code.
tlc() {
  local code=0
  (cd "$work" && java -Xmx"$heap" -XX:+UseParallelGC -Djava.io.tmpdir="$work" \
    -cp "$jar" tlc2.TLC -workers "$workers" -metadir "$work/states-$RANDOM" \
    -deadlock -config "$1" "${3:-MC.tla}") >"$2" 2>&1 || code=$?
  echo "$code"
}

logs=$cache/logs
mkdir -p "$logs"

# The step that broke a check: the last `bad` record of a TLC trace.
bad_step() {
  awk '/^\/\\ bad = /{b=""; on=1} on{b=b $0 "\n"} on && /^\/\\ / && !/^\/\\ bad = /{on=0} END{printf "%s", b}' "$1" | sed '$d'
}

summary() {
  grep -E "distinct states found|Finished in" "$1" | tail -2 | tr '\n' ' '
}

failed=0

# A model: no violation (TLC exit 0). Trace first writes the lines it checks.
check_model() {
  local name=$1 cfg="$here/$1.cfg" log="$work/${1//\//-}.log" module=MC.tla code
  # MCPack/<k>: MCPack, taking at its last step only the families of part k.
  if [[ "$name" == */* ]]; then
    local part=${name#*/}
    [[ "$part" =~ ^[0-9]+$ ]] || { echo "check.sh: $name: the part must be a number" >&2; exit 2; }
    cfg="$work/${name%%/*}-$part.cfg"
    { cat "$here/${name%%/*}.cfg"; echo "CONSTANT LastPart = $part"; } >"$cfg"
  fi
  if [ "$name" = Trace ]; then
    command -v bun >/dev/null || { echo "check.sh: Trace needs bun" >&2; exit 2; }
    bun "$here/trace.ts" "$work/TraceLines.tla"
    module=Trace.tla
  fi
  code=$(tlc "$cfg" "$log" "$module")
  if [ "$code" = 0 ] && grep -q "No error has been found" "$log"; then
    echo "ok    $name: $(summary "$log")"
  else
    cp "$log" "$logs/${name//\//-}.log"
    echo "FAIL  $name (TLC exit $code); trace in $logs/${name//\//-}.log"
    if [ "$name" = Trace ]; then
      # The failing line names its office by index: keep the module.
      cp "$work/TraceLines.tla" "$logs/TraceLines.tla"
      echo "      the line's state |-> k is States[k] in $logs/TraceLines.tla"
    fi
    grep -m1 "^Error:" "$log" || true
    if [ "$name" = Trace ]; then
      # The line whose guard did not give the server's answer.
      awk '/^\/\\ line = /{on=1} on && /^\/\\ / && !/^\/\\ line = /{exit} on' "$log"
    else
      bad_step "$log"
    fi
    failed=1
  fi
}

# A witness: the cfg names one witness in Checked; TLC must report a step
# whose fails set is exactly that witness.
check_witness() {
  local base=$1 witness=$2 cfg="$work/$1-$2.cfg" log="$work/$1-$2.log" code
  sed "s/WITNESS/\"$witness\"/" "$here/$base.cfg" >"$cfg"
  code=$(tlc "$cfg" "$log")
  if [ "$code" = 12 ] && grep -q "fails |-> {\"$witness\"}" "$log"; then
    echo "ok    $witness ($base): reachable"
  else
    cp "$log" "$logs/$witness.log"
    echo "FAIL  $witness ($base): TLC exit $code, the witness step was not reached; log in $logs/$witness.log"
    failed=1
  fi
}

# A mutant: the model with one definition of the spec replaced breaks the
# property that the definition is for. On a witness cfg, it is the one property
# checked.
check_mutant() {
  local base=$1 from=$2 to=$3 property=$4
  local cfg="$work/$1-$3.cfg" log="$work/$1-$3.log" code
  { sed "s/WITNESS}/\"$property\"}/" "$here/$base.cfg"; echo "CONSTANT $from <- $to"; } >"$cfg"
  code=$(tlc "$cfg" "$log")
  if [ "$code" = 12 ] && grep -q "fails |-> {\"$property\"}" "$log"; then
    echo "ok    $to ($base): breaks $property"
  else
    cp "$log" "$logs/$to.log"
    echo "FAIL  $to ($base): TLC exit $code, $property was not broken; log in $logs/$to.log"
    failed=1
  fi
}

models=(Trace MCPack MCTaintPrompt MCTaintInjectable MCMembers MCIsolated)
prompt_witnesses=(W_OwnerMakesPrivileged W_TokenSpawns W_NewMemberActs W_HookDrivesShell
  W_ScheduleDrivesShell W_SysTextDrivesSpawn W_InstructionsOutliveRaise
  W_MessageOutlivesRaise W_RelayAfterRaise W_MessageOutsideRooms
  W_LimitedAnswersToken W_LimitedWritesFirst W_LimitedFirstToShell)
injectable_witnesses=(W_InjectionReachesShell W_PackedTextDrivesShell W_LaunderedTaint)

if [ $# -gt 0 ]; then
  for name in "$@"; do check_model "$name"; done
else
  for name in "${models[@]}"; do check_model "$name"; done
  for w in "${prompt_witnesses[@]}"; do check_witness MCWitnessPrompt "$w"; done
  for w in "${injectable_witnesses[@]}"; do check_witness MCWitnessInjectable "$w"; done
  check_mutant MCTaintPrompt StopRuleRead NoStopRule TokenWriteBound
  check_mutant MCTaintPrompt RoomLimitRead PackRoomLimit TokenWriteBound
  check_mutant MCWitnessPrompt FirstRoomRead NoFirstRoomRule LimitedFirstBound
  check_mutant MCWitnessPrompt FirstPackRead NoFirstPackRule LimitedFirstBound
  check_mutant MCWitnessPrompt LimitedMarkRead NoLimitedMark NoTaintedPrivilege
fi
exit $failed
