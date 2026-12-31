#!/usr/bin/env bash
# Model-check the API tokens model (formal/api-tokens/README.md).
#
#   formal/api-tokens/check.sh                  every model, witness, mutant and gap
#   formal/api-tokens/check.sh ApiTokensReach   one model (a .cfg name in this folder)
#
# A cfg whose name starts with ApiTokens checks ApiTokens.tla, TokenLog checks
# TokenLog.tla.
#
# A model passes when TLC finds no violation. A witness, a mutant and a gap
# pass when TLC reports the one property they name as violated:
#   - witness: a step that must be reachable (a property that holds proves
#     nothing if its step never happens);
#   - mutant: a defect put back (Bugs); the property must catch it;
#   - gap: a known gap left out of KnownGaps; the property must still see it,
#     so the run flips red when a fix lands and the gap is still declared;
# A holds entry passes when TLC finds no violation of its properties with its
# bug put back and no gap declared (KnownGaps = {}).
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
    ApiTokens*) echo ApiTokens ;;
    TokenLog*) echo TokenLog ;;
    TokenRelay*) echo TokenRelay ;;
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
    cp "$log" "$logs/api-tokens-$name.log"
    echo "FAIL  $name (TLC exit $code); trace in $logs/api-tokens-$name.log"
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
    echo "ok    $label: $(grep -m1 -oE "Invariant $prop is violated" "$log"), as it must be"
  else
    cp "$log" "$logs/api-tokens-$label.log"
    echo "FAIL  $label: TLC exit $code, $prop was not violated; log in $logs/api-tokens-$label.log"
    grep -m1 "^Error:" "$log" || true
    failed=1
  fi
}

models=(ApiTokensReach ApiTokensPack ApiTokensLife ApiTokensReplies ApiTokensInbox ApiTokensDelete ApiTokensWriteFail TokenLog
  TokenRelayFull TokenRelayRoom)

# <base cfg>:<witness>
witnesses=(
  ApiTokensReach:W_SendPlain ApiTokensReach:W_SendData ApiTokensReach:W_Entry
  ApiTokensReach:W_AuthRefused ApiTokensReach:W_SendRefusedInLock
  ApiTokensReach:W_InboxSenderRefused ApiTokensPack:W_SendPlain
  ApiTokensPack:W_SendRefusedInLock
  ApiTokensLife:W_Owner ApiTokensLife:W_Drain ApiTokensLife:W_Push
  ApiTokensLife:W_Revoked ApiTokensLife:W_Expired ApiTokensLife:W_RevokeWaits
  ApiTokensLife:W_SendDead ApiTokensLife:W_DrainDead ApiTokensLife:W_SockClosed
  ApiTokensLife:W_InboxRefused ApiTokensLife:W_BodyRefused
  ApiTokensReplies:W_RepliesOnlyReply ApiTokensReplies:W_Entry
  ApiTokensReplies:W_AuthRefused
  ApiTokensDelete:W_Removed ApiTokensDelete:W_Restored ApiTokensDelete:W_Minted
  ApiTokensDelete:W_MintInGap ApiTokensDelete:W_MintAfterRemoval
  ApiTokensDelete:W_MintRefused ApiTokensDelete:W_MintBodyRefused
  ApiTokensInbox:W_Entry ApiTokensInbox:W_Push ApiTokensInbox:W_InboxRefused
  ApiTokensWriteFail:W_WriteFailed ApiTokensWriteFail:W_Entry
  TokenLog:W_SaveFailed TokenLog:W_SendNoLine TokenLog:W_SendUnreadable
  TokenLog:W_RetryOk TokenLog:W_EntryAfterSend TokenLog:W_Pruned
  TokenLog:W_HeardRepaired TokenLog:W_CounterRepaired
  TokenLog:W_WroteRepaired TokenLog:W_WroteLost
  TokenRelayFull:W_Reply TokenRelayFull:W_StandardWrite
  TokenRelayFull:W_PreRefused TokenRelayFull:W_LockRefused
  TokenRelayFull:W_SendRefused
  TokenRelayRoom:W_FirstWrite TokenRelayRoom:W_Reply
  TokenRelayRoom:W_TokenReplied TokenRelayRoom:W_LockRefused
)

# <label>:<bugs put back>:<base cfg>:<property>
mutants=(
  'noResolveExpiry:"noResolveExpiry":ApiTokensLife:NoDeadCall'
  'noResolveAfterBody:"noResolveAfterBody":ApiTokensLife:NoDeadCall'
  'noResolveAfterBodyReach:"noResolveAfterBody":ApiTokensPack:WithinReach'
  'noResolveAfterBodyMark:"noResolveAfterBody":ApiTokensPack:MarkedText'
  'noResolveAfterBodyMint:"noResolveAfterBody":ApiTokensDelete:NoRemovedToken'
  'noSendLiveCheck:"noSendLiveCheck":ApiTokensLife:NoDeadCall'
  'noEnqueueLiveCheck:"noEnqueueLiveCheck":ApiTokensLife:NoDeadInbox'
  'noSocketLiveCheck:"noSocketLiveCheck":ApiTokensLife:NoDeadInbox'
  'noDrainLiveCheck:"noDrainLiveCheck":ApiTokensLife:NoDeadInbox'
  'drainTimeAtCall:"drainTimeAtCall":ApiTokensLife:NoDeadCall'
  'drainTimeAtCallInbox:"drainTimeAtCall":ApiTokensLife:NoDeadInbox'
  'pushAll:"pushAll":ApiTokensLife:InboxToAddressee'
  'noRepliesOnlyCut:"noRepliesOnlyCut":ApiTokensReplies:RepliesOnlyReplies'
  'noHeardCheck:"noHeardCheck":ApiTokensReplies:RepliesOnlyReplies'
  'heardOnFailedWrite:"heardOnFailedWrite":ApiTokensWriteFail:HeardHonest'
  'noInboxRoomCheck:"noInboxRoomCheck":ApiTokensReach:InboxToAddressee'
  'noInboxOwnerCheck:"noInboxOwnerCheck":ApiTokensInbox:InboxToAddressee'
  'tokenRoomsNotCut:"tokenRoomsNotCut":ApiTokensReach:WithinReach'
  'packAtMint:"packAtMint":ApiTokensPack:WithinReach'
  'packAtMintMark:"packAtMint":ApiTokensPack:MarkedText'
  'keepTokensOnDelete:"keepTokensOnDelete":ApiTokensDelete:NoRemovedToken'
  'mintIgnoresClose:"mintIgnoresClose":ApiTokensDelete:NoRemovedToken'
  'mintIgnoresMember:"mintIgnoresMember":ApiTokensDelete:NoTokenOfRemoved'
  'noRevokeAtRestore:"noRevokeAtRestore":ApiTokensDelete:NoRemovedToken'
  'sendCheckBeforeLock:"sendCheckBeforeLock":ApiTokensReach:WithinReach'
  'sendCheckBeforeLockMark:"sendCheckBeforeLock":ApiTokensPack:MarkedText'
  'inboxCheckBeforeLock:"inboxCheckBeforeLock":ApiTokensReach:InboxToAddressee'
  'noInboxMemberReach:"noInboxMemberReach":ApiTokensReach:InboxWithinReach'
  'saveFailThrows:"saveFailThrows":TokenLog:ArrivesOnce'
  'appendFailThrowsAfterSend:"appendFailThrowsAfterSend":TokenLog:ArrivesOnce'
  'noLogCheckBeforeSend:"noLogCheckBeforeSend":TokenLog:ArrivesOnce'
  'heardUndoneOnSaveFail:"heardUndoneOnSaveFail":TokenLog:HeardFollowsEntry'
  'noHeardRepair:"noHeardRepair":TokenLog:HeardFollowsEntry'
  'heardFromLogOnly:"heardFromLogOnly":TokenLog:HeardFollowsEntry'
  'heardOnFailedAppend:"heardOnFailedAppend":TokenLog:HeardOnlyFromEntry'
  'noTailRepair:"noTailRepair":TokenLog:SequencesRise'
  'counterFromLogOnly:"counterFromLogOnly":TokenLog:SequencesRise'
  'reserveOnAppendFail:"reserveOnAppendFail":TokenLog:CursorSafe'
  'noWroteRecord:"noWroteRecord":TokenLog:WroteFollowsSend'
  'wroteUndoneOnFail:"wroteUndoneOnFail":TokenLog:WroteFollowsSend'
  'noWroteRepair:"noWroteRepair":TokenLog:WroteFollowsSend'
  'wroteFromLogOnly:"wroteFromLogOnly":TokenLog:WroteFollowsSend'
  'wroteBeforeSend:"wroteBeforeSend":TokenLog:WroteOnlyFromSend'
  'noStopRule:"noStopRule":TokenRelayFull:RelayRule'
  'wroteAtAsk:"wroteAtAsk":TokenRelayFull:RelayRule'
  'stopBeforeLock:"stopBeforeLock":TokenRelayFull:RelayRule'
  'stopBeforeLockMark:"stopBeforeLock":TokenRelayRoom:MarkHonest'
  'noMark:"noMark":TokenRelayRoom:MarkHonest'
  'preNoWait:"preNoWait":TokenRelayFull:NoLostReply'
  'noLiveInLock:"noLiveInLock":TokenRelayRoom:EndsBoth'
  'noSendLiveCheckRelay:"noSendLiveCheck":TokenRelayFull:EndsBoth'
)

# <gap>:<base cfg>:<property>, one run per property the gap excuses (none is
# open now).
gaps=(
)

# <label>:<bugs put back>:<base cfg>:<properties, comma separated>: runs
# that must stay green, with no gap declared. A guard the properties do not
# need: the base with the guard off.
holds=(
  'noTokenLock:"noTokenLock":ApiTokensLife:NoDeadInbox,RepliesOnlyReplies,HeardHonest,NoRemovedToken'
  'noTokenLockReplies:"noTokenLock":ApiTokensReplies:NoDeadInbox,RepliesOnlyReplies,HeardHonest,NoRemovedToken'
  'noPreOwnerCheck:"noPreOwnerCheck":ApiTokensInbox:InboxToAddressee,NoDeadInbox,HeardHonest'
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
  IFS=: read -r label bugs base props <<<"$entry"
  cfg="$work/$base-holds-$label.cfg"
  sed -e '/^INVARIANT/d' -e "s/^    Bugs = .*/    Bugs = {$bugs}/" \
    -e "s/^    KnownGaps = .*/    KnownGaps = {}/" "$here/$base.cfg" >"$cfg"
  printf 'INVARIANTS TypeOK %s\n' "${props//,/ }" >>"$cfg"
  log="$work/$base-holds-$label.log"
  code=$(tlc "$cfg" "$log")
  if [ "$code" = 0 ] && grep -q "No error has been found" "$log"; then
    echo "ok    $base-holds-$label: holds with $bugs, as it must"
  else
    cp "$log" "$logs/api-tokens-$base-holds-$label.log"
    echo "FAIL  $base-holds-$label (TLC exit $code); trace in $logs/api-tokens-$base-holds-$label.log"
    grep -m1 "^Error:" "$log" || true
    failed=1
  fi
done
exit $failed
