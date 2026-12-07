#!/usr/bin/env bash
# Model-check the members model (formal/members/README.md).
#
#   formal/members/check.sh                every model, witness, mutant and gap
#   formal/members/check.sh MembersSeats   one model (a .cfg name in this folder)
#
# A model passes when TLC finds no violation. A witness and a mutant pass
# when TLC reports the one property they name as violated:
#   - witness: a step that must be reachable (a property that holds proves
#     nothing if its step never happens);
#   - mutant: a defect put back (Bugs); the property must catch it;
#   - gap: a model with one known gap no longer excused (KnownGaps); the
#     property it breaks must be violated, so the excuse is not dead.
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
module=Members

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

# tlc <cfg file> <log file>: runs TLC, echoes its exit code. A run whose
# state files pass TLC_DISK_MB is stopped.
tlc() {
  local code=0 meta="$work/states-$RANDOM" pid
  (cd "$work" && exec java -Xmx"$heap" -XX:+UseParallelGC -Djava.io.tmpdir="$work" \
    -cp "$jar" tlc2.TLC -workers "$workers" -metadir "$meta" \
    -deadlock -config "$1" "$module".tla) >"$2" 2>&1 &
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

check_model() { check_cfg "$1" "$here/$1.cfg"; }

# check_cfg <name> <cfg>: TLC must find no violation.
check_cfg() {
  local name=$1 log="$work/$1.log" code
  code=$(tlc "$2" "$log")
  if [ "$code" = 0 ] && grep -q "No error has been found" "$log"; then
    echo "ok    $name: $(summary "$log")"
  else
    cp "$log" "$logs/members-$name.log"
    echo "FAIL  $name (TLC exit $code); trace in $logs/members-$name.log"
    grep -m1 "^Error:" "$log" || true
    failed=1
  fi
}

# derive <base> <out> <property> <bugs> <watch> <gaps>: a cfg that checks
# only <property>, with Bugs, Watch and, when <gaps> is not "-", KnownGaps.
derive() {
  local base=$1 out=$2 prop=$3 bugs=$4 watch=$5 gaps=$6
  sed -e '/^INVARIANT/d' -e "s/^    Bugs = .*/    Bugs = {$bugs}/" \
    -e "s/^    Watch = .*/    Watch = \"$watch\"/" \
    "$here/$base.cfg" >"$out"
  if [ "$gaps" != - ]; then
    sed -i "s/^    KnownGaps = .*/    KnownGaps = {$gaps}/" "$out"
  fi
  printf 'INVARIANT %s\n' "$prop" >>"$out"
}

# expect <label> <cfg> <property>: TLC must report <property> violated.
expect() {
  local label=$1 cfg=$2 prop=$3 log="$work/$1.log" code
  code=$(tlc "$cfg" "$log")
  if grep -qE "Invariant $prop is violated" "$log"; then
    echo "ok    $label: $(grep -m1 -oE "Invariant $prop is violated" "$log"), as it must be"
  else
    cp "$log" "$logs/members-$label.log"
    echo "FAIL  $label: TLC exit $code, $prop was not violated; log in $logs/members-$label.log"
    grep -m1 "^Error:" "$log" || true
    failed=1
  fi
}

# The models that hold every property (README "Models").
models=(MembersLinks MembersDelete MembersSeats MembersBox MembersOwners
  MembersOwnersOff MembersLegacy)

# <base cfg>:<branch>: the branch must run in that model (the witness W).
witnesses=(
  MembersLinks:mint MembersLinks:mintAdmin MembersLinks:revoke
  MembersLinks:extend MembersLinks:expire MembersLinks:accept
  MembersLinks:signOut MembersLinks:adminRevoke MembersLinks:promote
  MembersLinks:demote
  MembersDelete:deleteStart MembersDelete:deleteRemove
  MembersDelete:deleteSecrets MembersDelete:deleteEvict
  MembersDelete:deleteLinks MembersDelete:deleteLinksFail
  MembersDelete:seatOff MembersDelete:restoreStart MembersDelete:restoreGo
  MembersDelete:restoreLinksFail
  MembersSeats:queued MembersSeats:seatSend MembersSeats:seatOk
  MembersSeats:seatFull MembersSeats:seatUnreachable MembersSeats:seatRefused
  MembersSeats:seatNoSecret MembersSeats:releaseOk MembersSeats:releaseFailed
  MembersSeats:releaseNoCall MembersSeats:env MembersOwners:deleteRefused
  MembersOwners:createStale MembersOwners:restoreStale MembersOwners:deleteStale
  MembersOwnersOff:restoreStale MembersOwnersOff:deleteStale
  MembersBox:settings MembersBox:on MembersBox:offOk MembersBox:offKept
  MembersBox:offRefused MembersBox:offNoSecret MembersBox:offPlain
  MembersBox:paste MembersBox:pasteOther MembersBox:pasteNoSecret
  MembersBox:pasteZerook MembersBox:pasteZerokept MembersBox:pasteZerodropped
  MembersBox:retryok MembersBox:retrykept MembersBox:retrydropped
  MembersBox:pasteOff MembersBox:pasteFailed
  MembersBox:seatOff MembersBox:seatLocked
  MembersOwnersOff:seatOff MembersOwnersOff:releaseNoCall MembersOwnersOff:on
  MembersOwnersOff:offPlain MembersOwnersOff:seatLocked
  MembersLegacy:claim MembersLegacy:bootstrap MembersLegacy:bootstrapRefused
  MembersLegacy:seatOff MembersLegacy:seatOk
)

# <label>:<bugs put back>:<base cfg>:<property>
mutants=(
  'acceptConsumed:"acceptConsumed":MembersLinks:NoDeadLinkAdmits'
  'acceptExpired:"acceptExpired":MembersLinks:NoDeadLinkAdmits'
  'restoreKeepsLinks:"restoreKeepsLinks":MembersDelete:DeletedLinkDead'
  'restoreLinksFailOpen:"restoreLinksFailOpen":MembersDelete:DeletedLinkDead'
  'revokeKeepsRow:"revokeKeepsRow":MembersLinks:NoDeadLinkAdmits'
  'noRoleCheck:"noRoleCheck":MembersLinks:NoDeadLinkAdmits'
  'acceptGone:"acceptGone":MembersDelete:NoDeadLinkAdmits'
  'readAtEnqueue:"readAtEnqueue":MembersSeats:NoAddPastSeats'
  'noRelease:"noRelease":MembersSeats:CountedOnce'
  'proxyOwner:"proxyOwner":MembersOwners:OwnerByRules'
  'agentPromotes:"agentPromotes":MembersOwners:OwnerByRules'
  'claimWithOwner:"claimWithOwner":MembersLegacy:OwnerByRules'
  'boxNoOwner:"boxNoOwner":MembersLegacy:BoxOnHasOwner'
  'uncheckDrops:"uncheckDrops":MembersBox:CountedOnceOff'
  'pasteNoZero:"pasteNoZero":MembersBox:CountedOnceOff'
  'pasteKeepsLeaving:"pasteKeepsLeaving":MembersBox:LeavingOnlyOld'
  'staleAdd:"staleCaller":MembersOwners:AddByLiveCaller'
  'staleOwner:"staleCaller":MembersOwners:OwnerByRules'
  'staleRemove:"staleCaller":MembersOwners:RemoveByLiveCaller'
  'staleAddOff:"staleCaller":MembersOwnersOff:AddByLiveCaller'
  'staleRemoveOff:"staleCaller":MembersOwnersOff:RemoveByLiveCaller'
)

# <label>:<base cfg>:<property>:<the gaps still excused>. Each gap's own
# model breaks its property once its excuse goes.
ALLGAPS='"secretFileLost","oldSecretRefused"'
without() { echo "$ALLGAPS" | tr ',' '\n' | grep -v "\"$1\"" | paste -sd, -; }
gaps=(
  "secretFileLost:MembersBox:CountedOnceOff"
  "oldSecretRefused:MembersBox:CountedOnceOff"
)

if [ $# -gt 0 ]; then
  for name in "$@"; do check_model "$name"; done
  exit $failed
fi

for name in "${models[@]}"; do check_model "$name"; done
for entry in "${witnesses[@]}"; do
  IFS=: read -r base w <<<"$entry"
  derive "$base" "$work/$base-$w.cfg" W "" "$w" -
  expect "$base-W-$w" "$work/$base-$w.cfg" W
done
for entry in "${mutants[@]}"; do
  IFS=: read -r label bugs base prop <<<"$entry"
  derive "$base" "$work/$base-$label.cfg" "$prop" "$bugs" none -
  expect "$base-$label" "$work/$base-$label.cfg" "$prop"
done
# The box off: a create never adds for a caller that lost its rights, even
# with no check at the write (staleCaller put back): it has no window.
derive MembersOwnersOff "$work/OwnersOff-noGap.cfg" CreateByLiveCaller '"staleCaller"' none ""
check_cfg OwnersOff-noGap "$work/OwnersOff-noGap.cfg"
for entry in "${gaps[@]}"; do
  IFS=: read -r gap base prop <<<"$entry"
  derive "$base" "$work/$base-$gap-$prop.cfg" "$prop" "" none "$(without "$gap")"
  expect "$base-gap-$gap-$prop" "$work/$base-$gap-$prop.cfg" "$prop"
done
exit $failed
