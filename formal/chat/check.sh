#!/usr/bin/env bash
# Model-check the chat model (formal/chat/README.md).
#
#   formal/chat/check.sh             every model, witness, mutant, gap,
#                                    ablation and window
#   formal/chat/check.sh RoomBase    one model (a .cfg name in this folder)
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

# module_of <cfg file>: the spec a cfg checks.
module_of() {
  case $(basename "$1") in
    Files*) echo ChatFiles ;;
    *) echo MCChat ;;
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
    cp "$log" "$logs/chat-$name.log"
    echo "FAIL  $name (TLC exit $code); trace in $logs/chat-$name.log"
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
    cp "$log" "$logs/chat-$label.log"
    echo "FAIL  $label: TLC exit $code, $prop was not violated; log in $logs/chat-$label.log"
    grep -m1 "^Error:" "$log" || true
    failed=1
  fi
}

models=(RoomBase DmBase FilesBase)

# <base cfg>:<witness>
witnesses=(
  RoomBase:W_RoomRead RoomBase:W_RoomReadBound RoomBase:W_RoomReadPrivOther
  RoomBase:W_TokenLobby RoomBase:W_TokenRoom RoomBase:W_ReadOnlyPack
  RoomBase:W_Push RoomBase:W_PushExpired RoomBase:W_File
  RoomBase:W_EditAgentPostBySession RoomBase:W_EditOwnAfterManagerChange
  RoomBase:W_PrivEditManagerPost RoomBase:W_OwnerDelete RoomBase:W_PrivOwnerDelete
  RoomBase:W_PinBound RoomBase:W_Thumbs RoomBase:W_MarkRead RoomBase:W_MarkReadPriv
  RoomBase:W_GainMarks RoomBase:W_PackGain RoomBase:W_RoleGain
  RoomBase:W_Close RoomBase:W_ExportClosed RoomBase:W_ExportDeleted
  RoomBase:W_Removed RoomBase:W_RemovedPostStays RoomBase:W_Restore
  DmBase:W_DmRead DmBase:W_DmPriv DmBase:W_DmToken DmBase:W_DmPush
  DmBase:W_DmPeerRemovedRead DmBase:W_DmPeerRemovedEdit
  DmBase:W_DmExport DmBase:W_DmPrivEditManagerMsg
  DmBase:W_DmPushExpired DmBase:W_DmNotifyCut DmBase:W_DmNotifyRead
  FilesBase:W_FilesFailedThenGood FilesBase:W_FilesSnapshotUnreadable
  FilesBase:W_FilesAccessUnreadable FilesBase:W_FilesAccessMarks
  FilesBase:W_FilesMarkRefused FilesBase:W_FilesPostRefused
  FilesBase:W_FilesFailedWriteOnDisk FilesBase:W_FilesFileServed
  FilesBase:W_FilesPageTwoMonths
)

# <label>:<bugs put back>:<base cfg>:<property>.
mutants=(
  'agentAnyRoom:"agentAnyRoom":RoomBase:RoomReadOnlyAccess'
  'noTokenRooms:"noTokenRooms":RoomBase:RoomReadOnlyAccess'
  'noPackGate:"noPackGate":RoomBase:RoomWriteOnlyAccess'
  'closedToOwners:"closedToOwners":RoomBase:ClosedOnlyOwners'
  'fanoutNoAccess:"fanoutNoAccess":RoomBase:RoomPushOnlyAccess'
  'fanoutNoPack:"fanoutNoPack":RoomBase:RoomPushOnlyAccess'
  'ownerEdit:"ownerEdit":RoomBase:ChatChangeOnlyAuthor'
  'ownerDeleteRoomBound:"ownerDeleteRoomBound":RoomBase:ChatChangeOnlyAuthor'
  'markReadRoomBound:"markReadRoomBound":RoomBase:PointerOnlyOwn'
  'noMarkOnGain:"noMarkOnGain":RoomBase:GainOpensRead'
  'bodyAuthor:"bodyAuthor":RoomBase:AuthorFromToken'
  'removeKeepsToken:"removeKeepsToken":RoomBase:RemovedReadsNothing'
  'dmNoPair:"dmNoPair":DmBase:DmOnlyPair'
  'dmPushEveryone:"dmPushEveryone":DmBase:DmOnlyPair'
  'dmChangeAnyPair:"dmChangeAnyPair":DmBase:DmChangeOnlyAuthor'
  'dmPostRemoved:"dmPostRemoved":DmBase:DmPostOnlyLive'
  'dmNoPackGate:"noPackGate":DmBase:DmWriteOnlyPair'
  'dmFanoutNoPack:"dmFanoutNoPack":DmBase:DmPushOnlyAccess'
  'deletedFileServed:"deletedFileServed":RoomBase:DeletedGone'
  'dmDeletedFileServed:"deletedFileServed":DmBase:DeletedGone'
  'pushGoneRecord:"pushGoneRecord":DmBase:RemovedReadsNothing'
  'dmPushGoneRecord:"pushGoneRecord":DmBase:DmPushOnlyAccess'
  'dmNotifyNoPack:"dmNotifyNoPack":DmBase:DmPushOnlyAccess'
  'readsErrorEmpty:"readsErrorEmpty":FilesBase:MarkMovesOnlyOwn'
  'monthErrorEmpty:"monthErrorEmpty":FilesBase:DeletedFileGone'
  'monthErrorEmptyPage:"monthErrorEmpty":FilesBase:PageWhole'
  'folderErrorEmpty:"folderErrorEmpty":FilesBase:DeletedFileGone'
  'readAfterAppend:"readAfterAppend":FilesBase:FailedWritesNothing'
  'failedAppendKeeps:"failedAppendKeeps":FilesBase:DeletedFileGone'
  'hookStops:"hookStops":FilesBase:AccessChangeCompletes'
  'snapshotStops:"snapshotStops":FilesBase:SnapshotSent'
)

# <gap>:<base cfg>:<property>, one run per property the gap excuses.
gaps=(
)

# <exemption>:<base cfg>:<property>: the property with the exemption taken
# out must fail.
ablations=(
  exportClosed:RoomBase:ClosedOnlyOwners
  exportDeleted:RoomBase:DeletedGone
  exportDm:DmBase:DmOnlyPair
)

# <cfg>:<property>: a config that leaves out an excuse the code relies on;
# TLC must find the window.
windows=(
  RoomExpiry:RoomPushOnlyAccess
  DmExpiry:DmPushOnlyAccess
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
