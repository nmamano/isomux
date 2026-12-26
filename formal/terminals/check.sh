#!/usr/bin/env bash
# Model-check the terminals model (formal/terminals/README.md).
#
#   formal/terminals/check.sh             every model, witness, mutant, gap,
#                                         ablation and window
#   formal/terminals/check.sh TermBase    one model (a .cfg name in this folder)
#
# A model passes when TLC finds no violation. A witness, a mutant and a gap
# pass when TLC reports the one property they name as violated:
#   - witness: a step that must be reachable (a property that holds proves
#     nothing if its step never happens);
#   - mutant: a defect put back (Bugs); the property must catch it;
#   - gap: a known gap left out of KnownGaps; the property must still see it,
#     so the run flips red when a fix lands and the gap is still declared;
#   - ablation: an exemption taken out of a property; the property must then
#     fail, so the exemption is one the model uses.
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

module_of() {
  case $(basename "$1") in
    LeftSched*) echo LeftSchedules ;;
    Left*) echo Leftovers ;;
    *) echo MCTerminals ;;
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
    cp "$log" "$logs/terminals-$name.log"
    echo "FAIL  $name (TLC exit $code); trace in $logs/terminals-$name.log"
    grep -m1 "^Error:" "$log" || true
    failed=1
  fi
}

# derive <base> <out> <property> <bugs> <drop gap> [<ablate>]: a cfg that
# checks only <property>, with Bugs set, one gap taken out of KnownGaps and
# Ablate set.
derive() {
  local base=$1 out=$2 prop=$3 bugs=$4 gap=$5 ablate=${6:-}
  sed -e '/^INVARIANT/d' -e '/^PROPERTY/d' \
    -e "s/^    Bugs = .*/    Bugs = {$bugs}/" \
    -e "s/^    Ablate = .*/    Ablate = {$ablate}/" \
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
    cp "$log" "$logs/terminals-$label.log"
    echo "FAIL  $label: TLC exit $code, $prop was not violated; log in $logs/terminals-$label.log"
    grep -m1 "^Error:" "$log" || true
    failed=1
  fi
}

models=(TermBase FilesBase EditorBase LeftBase LeftSched)

# <base cfg>:<witness>
witnesses=(
  TermBase:W_TermOpen TermBase:W_SeeNotType TermBase:W_Typed
  TermBase:W_RecordedOpen TermBase:W_Told TermBase:W_Recording TermBase:W_PrivAgentRecording
  TermBase:W_ReadTermApi TermBase:W_ReadTermPacked TermBase:W_ReadTermSelf
  TermBase:W_Proposal TermBase:W_AppRecording
  TermBase:W_HostMoveCloses TermBase:W_SameHostKeeps
  TermBase:W_MoveRefuses TermBase:W_MoveEndsTerm
  TermBase:W_DemotedFrame TermBase:W_ExpiredSock TermBase:W_Removed
  FilesBase:W_FileLive FilesBase:W_FileKilled FilesBase:W_FileGone
  FilesBase:W_Shown FilesBase:W_Uploaded FilesBase:W_Shared
  FilesBase:W_ShareOutsideRoom FilesBase:W_RoomGone
  FilesBase:W_FileAgentsDoorApi FilesBase:W_UploadAgentsDoorApp
  EditorBase:W_Watch EditorBase:W_EditorSave EditorBase:W_StaleWatch
  EditorBase:W_PackCutsWatch EditorBase:W_PackedEditor
  LeftBase:W_LeftByClose LeftBase:W_MovedAfterKill
  LeftBase:W_RootFails LeftBase:W_GivenUp
  LeftSched:W_DeletedEnded LeftSched:W_DeletedInHold LeftSched:W_DeleteKeeps
  LeftSched:W_OtherAgentKept
  LeftSched:W_OldLeft LeftSched:W_FollowUpSpared LeftSched:W_RootFails
)

# <label>:<bugs put back>:<base cfg>:<property>.
mutants=(
  'noReach:"noReach":TermBase:TermInputOnlyAllowed'
  'noFrameRecheck:"noFrameRecheck":TermBase:TermInputOnlyAllowed'
  'noSessionRecheck:"noSessionRecheck":TermBase:TermInputOnlyAllowed'
  'fanoutNoPackCut:"fanoutNoPackCut":TermBase:TermOutputOnlyRoom'
  'revokeKeepsSocket:"revokeKeepsSocket":TermBase:TermOutputOnlyRoom'
  'removeKeepsSession:"removeKeepsSession":TermBase:RemovedNoTerminal'
  'moveKeepsPty:"moveKeepsPty":TermBase:TermOnManagerHost'
  'moveOpensTerm:"moveOpensTerm":TermBase:HeldNoTerminal'
  'killKeepsPty:"killKeepsPty":TermBase:TermOnManagerHost'
  'proposalOtherPty:"proposalOtherPty":TermBase:ProposalOwnPty'
  'panelEnter:"panelEnter":TermBase:ProposalOwnPty'
  'uploadOtherStore:"uploadOtherStore":FilesBase:UploadOnlyAgentStore'
  'noCredentialCheck:"noCredentialCheck":FilesBase:ShowFileNoCredential'
  'moveKeepsShare:"moveKeepsShare":FilesBase:ShareOnlyManager'
  'watchNoPackCut:"watchNoPackCut","watchNoRecheck":EditorBase:WatchOnlyFilesPack'
  'watchNoRecheck:"watchNoRecheck":EditorBase:EditorOnlyAccess'
  'replayNoReach:"replayNoReach":TermBase:ReplayOnlyAllowed'
  'readNoPack:"readNoPack":TermBase:TermReadOnlyAllowed'
  'recordingAnyMember:"recordingAnyMember":TermBase:RecordingOnlyAuditReaders'
  'chatDoorAdmitsApi:"chatDoorAdmitsApi":FilesBase:AttachmentOnlyRoom'
  'uploadNoRoom:"uploadNoRoom":FilesBase:UploadOnlyAgentStore'
  'editorNoReach:"editorNoReach":EditorBase:EditorOnlyAccess'
  'showAnyAgent:"affordanceAnyAgent":FilesBase:ShowFileNoCredential'
  'proposeAnyAgent:"affordanceAnyAgent":TermBase:ProposalOwnPty'
  'fanoutDropsRecorded:"fanoutDropsRecorded":TermBase:RecordedNotice'
  'acceptsControl:"acceptsControl":TermBase:ProposalOwnPty'
  'mainOnly:"mainOnly":LeftBase:NothingLeft'
  'mainOnlyTracked:"mainOnly":LeftBase:LeftIsTracked'
  'trustsStep:"trustsStep":LeftBase:NothingLeft'
  'noOwner:"noOwner":LeftSched:NoneOnOldHost'
  'noMaker:"noMaker":LeftSched:EndsOnlyTheirs'
  'endsUnknown:"endsUnknown":LeftSched:EndsOnlyTheirs'
  'readEarly:"readEarly":LeftSched:NoneOnOldHost'
  'followUntracked:"followUntracked":LeftSched:NoneOnOldHost'
  'deleteNoStep:"deleteNoStep":LeftSched:StopEndsItsRun'
  'deleteEndsAll:"deleteEndsAll":LeftSched:EndsOnlyTheirs'
  'noLimit:"noLimit":LeftSched:EndsOnlyTheirs'
)

# <gap>:<base cfg>:<property>, one run per property the gap excuses.
gaps=(
)

# <exemption>:<base cfg>:<property>: the property with the exemption taken
# out must fail.
ablations=(
  killed:FilesBase:AttachmentOnlyRoom
  gone:FilesBase:AttachmentOnlyRoom
  managerShare:FilesBase:AttachmentOnlyRoom
)

# <cfg>:<property>: a config that leaves out an excuse the code relies on;
# TLC must find the window.
windows=(
  TermExpiry:TermOutputOnlyRoom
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
for entry in "${ablations[@]}"; do
  IFS=: read -r ex base prop <<<"$entry"
  derive "$base" "$work/$base-ablate-$ex.cfg" "$prop" "" "" "\"$ex\""
  expect "$base-ablate-$ex" "$work/$base-ablate-$ex.cfg" "$prop"
done
for entry in "${windows[@]}"; do
  cfg=${entry%%:*} prop=${entry#*:}
  expect "$cfg-window" "$here/$cfg.cfg" "$prop"
done
exit $failed
