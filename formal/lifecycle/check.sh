#!/usr/bin/env bash
# Model-check the lifecycle model (formal/lifecycle/README.md).
#
#   formal/lifecycle/check.sh             every model, witness, mutant and gap
#   formal/lifecycle/check.sh LifeRevive  one model (a .cfg name in this folder)
#
# A model passes when TLC finds no violation. A witness, a mutant and a gap
# pass when TLC reports the one property they name as violated:
#   - witness: a step that must be reachable (a property that holds proves
#     nothing if its step never happens);
#   - mutant: a defect put back (Bugs); the property must catch it;
#   - gap: a known gap left out of KnownGaps; the property must still see it,
#     so the run flips red when a fix lands and the gap is still declared;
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

# module_of <cfg file>: the spec a cfg checks. A derived cfg is named after
# its base.
module_of() {
  case $(basename "$1") in
    Life*) echo Lifecycle ;;
    Seats*) echo Seats ;;
    Removal*) echo Removal ;;
    Ceiling*) echo Ceiling ;;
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
    cp "$log" "$logs/lifecycle-$name.log"
    echo "FAIL  $name (TLC exit $code); trace in $logs/lifecycle-$name.log"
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

# trace <log>: the steps of TLC's trace, as the kind of each step's event
# (TLC prints a record's fields sorted, over one or more lines).
trace() {
  awk '/^\/\\ /{ inev = ($0 ~ /^\/\\ ev = /) } inev' "$1" |
    grep -oE 'kind \|-> "[A-Za-z]+"' | sed -E 's/.*"([A-Za-z]+)"/\1/' |
    tail -n +2 | paste -sd' ' - | sed 's/ / > /g'
}

# expect <label> <cfg> <property>: TLC must report <property> violated.
expect() {
  local label=$1 cfg=$2 prop=$3 log="$work/$1.log" code
  code=$(tlc "$cfg" "$log")
  if grep -qE "Invariant $prop is violated" "$log"; then
    echo "ok    $label: $(grep -m1 -oE "Invariant $prop is violated" "$log"), as it must be; trace: $(trace "$log")"
  else
    cp "$log" "$logs/lifecycle-$label.log"
    echo "FAIL  $label: TLC exit $code, $prop was not violated; log in $logs/lifecycle-$label.log"
    grep -m1 "^Error:" "$log" || true
    failed=1
  fi
}

models=(LifeRevive LifeTasks LifeSched LifeRoutes LifeRoutesMembers LifeSpawn Seats Removal Ceiling)

# <base cfg>:<witness>
witnesses=(
  LifeRevive:W_Revive LifeRevive:W_ReviveClamped LifeRevive:W_ReviveByAgent
  LifeRevive:W_MoveDownTwin LifeRevive:W_RemoveHeir
  LifeTasks:W_KilledHolderTask LifeTasks:W_NameRowFollowsName LifeTasks:W_RenameSync
  LifeSched:W_FireLive LifeSched:W_FireKilled LifeSched:W_ManagerChange
  LifeRoutes:W_RouteDeliver LifeRoutes:W_Hook LifeRoutes:W_AppReach
  LifeRoutesMembers:W_DeliverAfterDemote LifeRoutesMembers:W_DeliverOwnerBypass
  LifeSpawn:W_SpawnByAgent LifeSpawn:W_SpawnerKill
  LifeRevive:ReviveStrict LifeSched:ScheduleStrict
  Seats:W_Join Seats:W_JoinAfterKill Seats:W_OtherSeat
  Seats:W_RefuseAlive Seats:W_RefuseEntry
  Seats:W_RefuseHome Seats:W_RefuseLastRoom Seats:W_RefuseRoom
  Seats:W_RefuseDesk Seats:W_RefuseName
  Removal:W_Delete Removal:W_DeleteHeir Removal:W_Refuse Removal:W_Refuse409
  Removal:W_RestoreInTail Removal:W_GiveBack
  Removal:W_Stayed Removal:W_RefusedCreate Removal:W_RefusedGive
  Removal:W_RefusedUpdate Removal:W_RefusedUpdateOfAnother
  Removal:W_RefusedBot Removal:W_RefusedCred Removal:W_RefusedAfterDelete
  Removal:W_LandAfterRefuse
  Ceiling:W_Lowered Ceiling:W_LeftAlone Ceiling:W_CannotStays
  Ceiling:W_SecondLap Ceiling:W_LateRefuse Ceiling:W_Undo
)

# <label>:<bugs put back>:<base cfg>:<property>
mutants=(
  'noClamp:"noClamp":LifeRevive:ReviveWithinTwin'
  'reviveAtCeiling:"reviveAtCeiling":LifeRevive:ReviveWithinTwin'
  'reviveSnapshotManager:"reviveSnapshotManager":LifeRevive:ReviveWithinTwin'
  'noLastRoomCheck:"noLastRoomCheck":LifeRevive:ReviveWhereMovable'
  'noLiveNameCheck:"noLiveNameCheck":LifeTasks:NoHandOverList'
  'claimByName:"claimByName":LifeTasks:NoHandOverClaim'
  'noMakerCheck:"noMakerCheck":LifeSched:ScheduleWithinMaker'
  'noKilledMakerCheck:"noKilledMakerCheck":LifeSched:ScheduleWithinMaker'
  'noDeadMark:"noDeadMark":LifeRoutes:RouteDeadAfterFit'
  'reviveClearsDead:"reviveClearsDead":LifeRoutes:RouteDeadAfterFit'
  'noFitOnMove:"noFitOnMove":LifeRoutes:RouteDeadAfterFit'
  'noFitOnRooms:"noFitOnRooms":LifeRoutes:RouteDeadAfterFit'
  'noFitOnMoveNoRoomCheck:"noFitOnMove", "noRouteRoomCheck":LifeRoutes:RouteDeadAfterFit'
  'noOwnerRoleCheck:"noOwnerRoleCheck":LifeRoutesMembers:RouteDeadAfterFit'
  'hookToKilled:"hookToKilled":LifeRoutes:HookNoKilled'
  'appKilledReach:"appKilledReach":LifeRoutes:AppNoKilledReach'
  'noModeCheck:"noModeCheck":LifeSpawn:SpawnWithinSpawner'
  'spawnOtherRoom:"spawnOtherRoom":LifeSpawn:SpawnWithinSpawner'
  'noSpawnerMatch:"noSpawnerMatch":LifeSpawn:SpawnerKillsOwn'
  'noAliveCheck:"alive", "entry", "name":Seats:OneSession'
  'noEntryCheck:"entry":Seats:FolderLookedFor'
  'noEntryCheckRoom:"entry":Seats:LastRoomAllowed'
  'noHomeCheck:"home":Seats:FolderLookedFor'
  'noLastRoomExists:"lastRoom":Seats:LastRoomAllowed'
  'noRoomCheck:"room":Seats:LandsWhereAsked'
  'noDeskCheck:"desk":Seats:OneAtADesk'
  'noNameCheck:"name":Seats:OneName'
  'noKillWaitSession:"kill":Seats:OneSession'
  'noKillWaitShown:"kill":Seats:ShownRight'
  'noKillWaitKeys:"kill":Seats:KeysStay'
  'noGateRecord:"noGate":Removal:NoOrphan'
  'noGateCredential:"noGate":Removal:NoLeftCredential'
  'noGateCreate:"noGate_create":Removal:NoOrphan'
  'noGateGive:"noGate_give":Removal:NoOrphan'
  'noGateGiveBack:"noGate_giveBack":Removal:NoOrphan'
  'noGateUpdate:"noGate_update":Removal:HeirNotOn'
  'noAuthorizeAgain:"noAuthorizeAgain":Removal:HeirNotOn'
  'noGateBot:"noGate_bot":Removal:NoLeftCredential'
  'noGateCred:"noGate_cred":Removal:NoLeftCredential'
  'noDoor:"noDoor":Removal:NoLeftCredential'
  'heirClosed:"heirClosed":Removal:NoOrphan'
  'heirRemovable:"heirRemovable":Removal:NoOrphan'
  'noReopen:"noReopen":Removal:OpenAgain'
  'blindFinally:"blindFinally":Removal:OpenAgain'
  'restoreOpensFirst:"restoreOpensFirst":Removal:NoOrphan'
  'noCeilingAtTurn:"ceiling":Ceiling:AtCeilingAtRest'
  'noCeilingAtTurnWaiting:"ceiling":Ceiling:AtCeiling'
  'noStopAtTurn:"stop":Ceiling:WithinLastChoice'
  'noManagerCeiling:"manager":Ceiling:AtCeilingAtRest'
  'noUndoCheck:"undo":Ceiling:WithinLastChoice'
)

# <gap>:<base cfg>:<property>, one run per property the gap excuses.
gaps=()

# <label>:<bugs put back>:<base cfg>: the base with a guard off, which must
# stay green: a check the properties do not need while another one holds.
holds=(
  'noRouteRoomCheck:"noRouteRoomCheck":LifeRoutes'
  'noRouteRoomCheck:"noRouteRoomCheck":LifeRoutesMembers'
  'noAliveCheckAlone:"alive":Seats'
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
for entry in "${holds[@]}"; do
  IFS=: read -r label bugs base <<<"$entry"
  sed -e "s/^    Bugs = .*/    Bugs = {$bugs}/" "$here/$base.cfg" >"$work/$base-holds-$label.cfg"
  log="$work/$base-holds-$label.log"
  code=$(tlc "$work/$base-holds-$label.cfg" "$log")
  if [ "$code" = 0 ] && grep -q "No error has been found" "$log"; then
    echo "ok    $base-holds-$label: holds with $bugs, as it must"
  else
    cp "$log" "$logs/lifecycle-$base-holds-$label.log"
    echo "FAIL  $base-holds-$label (TLC exit $code); trace in $logs/lifecycle-$base-holds-$label.log"
    grep -m1 "^Error:" "$log" || true
    failed=1
  fi
done
exit $failed
