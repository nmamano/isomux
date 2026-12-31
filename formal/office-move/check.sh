#!/usr/bin/env bash
# Model-check the office move model (formal/office-move/README.md).
#
#   formal/office-move/check.sh                every check below
#   formal/office-move/check.sh <group|label>... only these. Groups: quick,
#                                              holds, rules, today, witnesses
#
# Each check runs TLC on OfficeMove.tla with a set of rules left out (Off) and
# its bounds. A check that expects a property to break passes only when TLC
# reports that property violated: a parse error, a TLC crash, a stop at a cap
# or another property never counts.
#
# Needs java 11 or newer. Fetches tla2tools.jar once into the cache folder and
# checks its sha256. Env: TLC_JOBS (default 1 check at once), TLC_WORKERS (4
# each), TLC_HEAP (2g each), TLC_CACHE (~/.cache/isomux-tla), TLC_DISK_MB
# (6000: a run whose state files pass it is stopped and fails), TLC_KEEP (1
# keeps every log). The log of each failed run stays in $TLC_CACHE/logs.
# TODAY replaces the set of rules that the code does not have yet, for the
# "after" of a fix (README).
set -euo pipefail

TLA_VERSION=1.7.4
TLA_SHA256=936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88
here=$(cd "$(dirname "$0")" && pwd)
cache=${TLC_CACHE:-$HOME/.cache/isomux-tla}
jar=$cache/tla2tools-$TLA_VERSION.jar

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
logs=$cache/logs
mkdir -p "$logs" "$work/results"

ALL="OneLive WayBack FewSteps FinishLands CopyWhole NoHalfHome Agree RecordWins LockHolds NoWorkingCode LockEndsCopy SwapWhole CancelHolds StageAtRest KnownState"

# one <label> <holds|property> <Off> <properties> <bounds>: runs TLC and
# leaves results/<label>. Bounds: Pair Data Crash Lost WriteFail Act.
one() {
  local n=$1 want=$2 off=$3 props=$4 d="$work/$1" got=none code=0 states p pid
  read -r a b c e f h <<<"$5"
  mkdir -p "$d"
  cp "$here/OfficeMove.tla" "$d/"
  {
    echo "SPECIFICATION Spec"
    echo "CONSTANTS"
    echo "  Off = $off"
    echo "  MaxPair = $a"
    echo "  MaxData = $b"
    echo "  MaxCrash = $c"
    echo "  MaxLost = $e"
    echo "  MaxWriteFail = $f"
    echo "  MaxAct = $h"
    echo "  MaxSteps = 8"
    for p in $props; do echo "INVARIANT $p"; done
    echo "CHECK_DEADLOCK FALSE"
  } >"$d/OfficeMove.cfg"
  (cd "$d" && exec java -Xmx"${TLC_HEAP:-2g}" -XX:+UseParallelGC \
    -Djava.io.tmpdir="$d" -cp "$jar" tlc2.TLC -workers "${TLC_WORKERS:-4}" \
    -metadir "$d/meta" OfficeMove) </dev/null >"$d/tlc.log" 2>&1 &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    if [ "$(du -sm "$d/meta" 2>/dev/null | cut -f1)" -gt "${TLC_DISK_MB:-6000}" ] 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
      echo "check.sh: stopped, state files over the cap" >>"$d/tlc.log"
    fi
    sleep 1
  done
  wait "$pid" || code=$?
  rm -rf "$d/meta"
  if [ "$code" = 0 ] && grep -q "No error has been found" "$d/tlc.log"; then
    got=holds
  elif [ "$code" = 12 ]; then
    got=$(sed -n 's/^Error: Invariant \(.*\) is violated.*/\1/p' "$d/tlc.log" | head -1)
  fi
  states=$(sed -n 's/.*, \([0-9,]*\) distinct states found.*/\1/p' "$d/tlc.log" | tail -1)
  if [ "$got" = "$want" ]; then
    echo "ok    $n: $want$([ "$want" = holds ] || echo " violated, as expected"), $states distinct states" >"$work/results/$n"
  else
    echo "FAIL  $n: want $want, got ${got:-none}, TLC exit $code; log in $logs/office-move-$n.log" >"$work/results/$n"
  fi
  if [ "$got" != "$want" ] || [ "${TLC_KEEP:-0}" = 1 ]; then
    cp "$d/tlc.log" "$logs/office-move-$n.log"
  fi
  cat "$work/results/$n"
}

wanted=" $* "
known=" quick holds rules today witnesses "
started=0
q() {
  local group=holds
  case "$1" in
    off-*) group=rules ;;
    quick-*) group=quick ;;
    today-*) group=today ;;
    w-*) group=witnesses ;;
  esac
  known="$known$1 "
  if [ "$wanted" != "  " ]; then
    case "$wanted" in *" $1 "* | *" $group "*) ;; *) return 0 ;; esac
  fi
  while [ "$(jobs -rp | wc -l)" -ge "${TLC_JOBS:-1}" ]; do wait -n || true; done
  started=$((started + 1))
  one "$@" &
}

# Bounds: S is small and has one of everything but a second pairing. W and R:
# the delete of swap.json fails after the write that failed before it.
S="1 1 1 1 1 1" W="1 0 1 0 3 0" R="2 0 1 0 2 1"

q small holds '{}' "$ALL" "$S"
q pairs holds '{}' "$ALL" "2 1 1 1 0 0"
q crashes holds '{}' "$ALL" "1 2 2 1 1 0"
q acts holds '{}' "$ALL" "1 1 1 1 0 2"
q writes holds '{}' "$ALL" "$W"
q writes-restore holds '{}' "$ALL" "$R"
q writes-pairs holds '{}' "$ALL" "2 0 1 0 3 1"
q lost-pairs holds '{}' "$ALL" "2 0 1 1 1 0"

q quick-write holds '{}' "$ALL" "1 0 1 0 1 0"
q quick-lost holds '{}' "$ALL" "1 0 0 1 1 0"
q quick-act holds '{}' "$ALL" "1 0 0 0 1 1"

# A rule left out, and the property that needs it.
# "a+b": two rules left out, because each one hides the other.
m() { q "off-$1-$2" "$2" "{\"${1//+/\", \"}\"}" "$2" "${3:-$S}"; }
m pullAgain FewSteps
m lostByCode FinishLands
m unclearLock Agree
m diskFirst WayBack
m diskFirst FinishLands
m movedStays OneLive
m gateFirst LockHolds
m lockEndsIn NoWorkingCode
m stripStage LockEndsCopy
m appsOff OneLive
m keepServed+appsOff CopyWhole
m recordWins RecordWins
m confirmMoved OneLive
m askAfterDone FinishLands
m doneFirst OneLive
m wholeHome NoHalfHome
m lockEndsMove NoWorkingCode
m lockKeepsSwap FinishLands
m pullLocked+keepServed CopyWhole
m stopEnds CopyWhole
# pullStrict is two writes, of the new pull (PullAgain) and of its manifest
# (PullStart): with one of them strict the property holds.
m pullStrict StageAtRest
# The next pairing pulls while the swap.json of the last one is there.
m finishDropsSwap StageAtRest "$R"
m finishDropsSwap SwapWhole "$R"
m finishDropsSwap OneLive "$R"
# The cancel removes the stage while swap.json is there.
m cancelSwapFirst StageAtRest "$W"
# Each of the two keeps a cancelled copy from going live, while the delete of
# swap.json works. When it can fail, only cancelSwapFirst does.
for p in CancelHolds SwapWhole; do
  m backDropsSwap+cancelSwapFirst $p
  q "off-backDropsSwap-$p-holds" holds '{"backDropsSwap"}' "$p" "$S"
  q "off-cancelSwapFirst-$p-holds" holds '{"cancelSwapFirst"}' "$p" "$S"
  q "off-backDropsSwap-$p-writes-holds" holds '{"backDropsSwap"}' "$p" "$W"
  q "off-cancelSwapFirst-$p-writes" $p '{"cancelSwapFirst"}' "$p" "$W"
done

# The code as it is: the rules that it does not have yet (README, Known gaps).
TODAY=${TODAY:-'{"gateFirst", "lockEndsIn", "stripStage", "appsOff"}'}
for p in OneLive LockHolds NoWorkingCode LockEndsCopy; do
  q "today-$p" $p "$TODAY" $p "$S"
done
q today-holds holds "$TODAY" "WayBack FewSteps FinishLands Agree CopyWhole NoHalfHome RecordWins SwapWhole CancelHolds StageAtRest KnownState" "$S"

# Each witness must be reachable.
w() { q "w-${1#W_}" "$1" '{}' "$1" "${2:-$S}"; }
for x in Moved MovedAfterCrashes LostDone LateLock LateLockLands PullAgain \
  SwapResumed Missing CancelledDuringPull BackAfterCrashInCancel \
  UnlockThenSwap WriteFailLands CalmFinish CalmBack CancelBeforeLock \
  CancelThenLocked CancelCut LockedInMemory FailedInMemory; do
  w W_$x
done
w W_BackKeepsSwap "$W"
w W_SecondPairing "2 1 1 1 0 0"
w W_LateMeetsSecond "2 1 1 1 0 0"
w W_FailedPairOverFinishing "2 0 0 0 3 1"
wait

for x in "$@"; do
  case "$known" in *" $x "*) ;; *) echo "FAIL  no check or group is named $x" >&2; exit 2 ;; esac
done
# Every check that started must have left a pass.
passed=$(cat "$work"/results/* | grep -c '^ok ' || true)
echo "$passed of $started checks pass"
[ "$passed" = "$started" ]
