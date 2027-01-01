#!/usr/bin/env bash
# Model-check the apps model (formal/apps/README.md).
#
#   formal/apps/check.sh              every model, witness, mutant and gap
#   formal/apps/check.sh AppsBase     one model (a .cfg name in this folder)
#
# A cfg whose name starts with PutBack checks PutBack.tla, any other MCApps.tla.
#
# A model passes when TLC finds no violation. A witness, a mutant and a gap
# pass when TLC reports the one property they name as violated:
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
    PutBack*) echo PutBack ;;
    *) echo MCApps ;;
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
    cp "$log" "$logs/apps-$name.log"
    echo "FAIL  $name (TLC exit $code); trace in $logs/apps-$name.log"
    grep -m1 "^Error:" "$log" || true
    failed=1
  fi
}

# derive <base> <out> <property> <bugs> <drop gap>: a cfg that checks only
# <property>, with Bugs set and one gap taken out of KnownGaps.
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
    echo "ok    $label: $(grep -m1 -oE "Invariant $prop is violated" "$log"), as it must be; last step: $(grep -oE "^State [0-9]+: <[A-Za-z]+ line [0-9]+" "$log" | tail -1 | sed 's/: </ /')"
  else
    cp "$log" "$logs/apps-$label.log"
    echo "FAIL  $label: TLC exit $code, $prop was not violated; log in $logs/apps-$label.log"
    grep -m1 "^Error:" "$log" || true
    failed=1
  fi
}

models=(AppsBase AppsPublic PutBackBase)

# <base cfg>:<witness>
witnesses=(
  AppsBase:W_CallOwnerReach AppsBase:W_CallBase AppsBase:W_PrivCall
  AppsBase:W_Redeem AppsBase:W_Relay AppsBase:W_Frame AppsBase:W_StaleFrame
  AppsBase:W_HttpFrame AppsBase:W_ConnectRefused AppsBase:W_RecheckEndsHttp
  AppsBase:W_RecheckCloses AppsBase:W_RolledBack AppsBase:W_HeirApp
  AppsBase:W_PreBootCall AppsBase:W_MovedDown AppsBase:W_SliderCut
  AppsBase:W_PassedStopped AppsBase:W_PassThrew AppsBase:W_KeptApp
  AppsBase:W_LaterPromotion AppsBase:W_CwdRefused
  AppsPublic:W_Stranger AppsPublic:W_StrangerFrame AppsPublic:W_StoppedByOff
  AppsPublic:W_StoppedByCaller AppsPublic:W_StartRefused
  AppsPublic:W_OffForgotten AppsPublic:W_SwitchKept AppsPublic:W_PlainUnit
  AppsPublic:W_RegisterRefused AppsPublic:W_BootStartRefused
  AppsPublic:W_ArriveRefused
  PutBackBase:W_BackByReturn PutBackBase:W_BackByEnd
  PutBackBase:W_BackByConnect PutBackBase:W_PassCut PutBackBase:W_StopWaits
)

# <label>:<bugs put back>:<base cfg>:<property>.
mutants=(
  'noMatch:"noMatch":AppsBase:AppWithinOwner'
  'cachedReach:"cachedReach":AppsBase:RestartNoWiden'
  'noPackApp:"noPackApp":AppsBase:AppWithinOwner'
  'bootAllows:"bootAllows":AppsBase:RestartNoWiden'
  'noPrivGuard:"noPrivGuard":AppsBase:PrivReachHumanCode'
  'noCreatedAt:"noCreatedAt":AppsBase:SessionOnlyThatApp'
  'noGenCheck:"noGenCheck","noPurge":AppsBase:SessionOnlyThatApp'
  'noPurge:"noPurge":AppsBase:DeleteEnds'
  'noRecheckOnKill:"noRecheckOnKill":AppsBase:RelayOnlyWithAccess'
  'noAskAtOpen:"noAskAtOpen":AppsBase:RelayOnlyWithAccess'
  'noHttpRecheck:"noHttpRecheck":AppsBase:RelayOnlyWithAccess'
  'noHttpRecheckRemoved:"noHttpRecheck":AppsBase:KilledOrRemovedEnds'
  'noEvict:"noEvict":AppsBase:KilledOrRemovedEnds'
  'noLiveCheck:"noLiveCheck":AppsBase:SessionRowsLive'
  'noMoveApps:"noMoveApps":AppsBase:RemovedOwnsNothing'
  'noPassApps:"noPassApps":AppsBase:RemovedOwnsNothing'
  'noBackstop:"noBackstop":AppsBase:KilledOrRemovedEnds'
  'unknownMayRun:"unknownMayRun":AppsBase:KilledOrRemovedEnds'
  'noPackBelow:"noPackBelow":AppsBase:AppWithinOwner'
  'noCwdRecheck:"noCwdRecheck":AppsBase:PrivReachHumanCode'
  'noSliderLimits:"noSliderLimits":AppsBase:AppWithinOwner'
  'noCutAtOff:"noCutAtOff":AppsPublic:StrangerOnlyPublic'
  'noDoorRecheck:"noDoorRecheck","noCutAtOff":AppsPublic:StrangersRechecked'
  'noClosedMark:"noClosedMark":AppsPublic:StrangerOnlyPublic'
  'noOffCheck:"noOffCheck":AppsPublic:StrangerOnlyPublic'
  'noSandboxProof:"noSandboxProof":AppsPublic:StrangerOnlyPublic'
  'noBootPass:"noBootPass":AppsPublic:UnitFitsRecord'
  'noIsoCheck:"noIsoCheck","keepToken":AppsPublic:SandboxNoCalls'
  'noPublishRecheck:"noPublishRecheck":AppsPublic:PublishByOwner'
  'noStartCheck:"noStartCheck":AppsPublic:KilledOrRemovedEnds'
  'noStartCheckPack:"noStartCheck":AppsPublic:OnlyWhoMayRun'
  'noRegisterCheck:"noRegisterCheck":AppsPublic:OnlyWhoMayRun'
  'noBootStartCheck:"noBootStartCheck":AppsPublic:OnlyWhoMayRun'
  'noArriveCheck:"noArriveCheck":AppsPublic:OnlyWhoMayRun'
  'noReturnPass:"noReturnPass":PutBackBase:NoAppLeftDown'
  'noEndPass:"noEndPass":PutBackBase:NoAppLeftDown'
  'failedPassForgets:"failedPassForgets":PutBackBase:NoAppLeftDown'
  'stopKeepsNote:"stopKeepsNote":PutBackBase:OnlyWhatRan'
  'restoreAll:"restoreAll":PutBackBase:OnlyWhatRan'
  'noIntentCheck:"noIntentCheck","restoreAll":PutBackBase:OnlyWhatRan'
  'failedStopForgotten:"failedStopForgotten":PutBackBase:OnlyWhatRan'
  'restoreChanged:"restoreChanged":PutBackBase:OnlyWhatRan'
  'processWins:"processWins":PutBackBase:OnlyWhatRan'
  'passKeepsProcess:"passKeepsProcess":PutBackBase:OnlyWhatRan'
  'passDuringMove:"passDuringMove":PutBackBase:NoStartInMoveOrLock'
  'passWhileLocked:"passWhileLocked":PutBackBase:NoStartInMoveOrLock'
)

# <gap>:<base cfg>:<property>, one run per property the gap excuses.
gaps=(
  laterPromotion:AppsBase:PrivReachHumanCode
)

# <cfg>:<property>: a config that leaves out an excuse the code relies on;
# TLC must find the window.
windows=(
  AppsExpiry:RelayOnlyWithAccess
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
for entry in "${windows[@]}"; do
  cfg=${entry%%:*} prop=${entry#*:}
  expect "$cfg-window" "$here/$cfg.cfg" "$prop"
done
exit $failed
