#!/usr/bin/env bash
# Model-check the messaging routes model (formal/messaging/README.md).
#
#   formal/messaging/check.sh            every model, witness, mutant, gap and limit
#   formal/messaging/check.sh MRDraftsWa   one model (a .cfg name in this folder)
#
# A cfg whose name starts with TP checks TelegramPoll.tla, MC checks
# MessageChange.tla, DS checks DiscordServers.tla, MR checks
# MessagingRoutes.tla.
#
# A model passes when TLC finds no violation. A witness, a mutant, a gap and
# a limit pass when TLC reports the one property they name as violated:
#   - witness: a step that must be reachable (a property that holds proves
#     nothing if its step never happens);
#   - mutant: a defect put back (Bugs); the property must catch it;
#   - gap: a known gap left out of KnownGaps; the property must still see it,
#     so the run flips red when a fix lands and the gap is still declared;
#   - limit: a documented limit switched on (Limits); the property shows it;
#   - design: another reading of a property, which must break.
# A holds entry passes when TLC finds no violation with its bug put back.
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
    MR*) echo MessagingRoutes ;;
    TP*) echo TelegramPoll ;;
    MC*) echo MessageChange ;;
    DS*) echo DiscordServers ;;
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
    if [ -d "$meta" ] && [ "$(du -sm "$meta" 2>/dev/null | cut -f1)" -gt "$disk_mb" ]; then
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
    cp "$log" "$logs/messaging-$name.log"
    echo "FAIL  $name (TLC exit $code); trace in $logs/messaging-$name.log"
    grep -m1 "^Error:" "$log" || true
    failed=1
  fi
}

# derive <base> <out> <property> <bugs> <drop gap> <limits>: a cfg that
# checks only <property>, with Bugs set, one gap taken out of KnownGaps and,
# when given, Limits set.
derive() {
  local base=$1 out=$2 prop=$3 bugs=$4 gap=$5 limits=${6-}
  sed -e '/^INVARIANT/d' -e '/^PROPERTY/d' \
    -e "s/^    Bugs = .*/    Bugs = {$bugs}/" \
    "$here/$base.cfg" >"$out"
  if [ -n "$limits" ]; then
    sed -i -e "s/^    Limits = .*/    Limits = {$limits}/" "$out"
  fi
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
    cp "$log" "$logs/messaging-$label.log"
    echo "FAIL  $label: TLC exit $code, $prop was not violated; log in $logs/messaging-$label.log"
    grep -m1 "^Error:" "$log" || true
    failed=1
  fi
}

models=(MRInboundWa MRInboundDc MRCatchUpDc MRCatchUpRoutesDc MRCatchUpMembersDc
  MRDraftsWa MRDraftsDc MRDelegateDc MRRaceWa
  MRRaceDc MRMembersWa MRMembersDc MRMembersOwnerWa
  MRInboundTg MRDraftsTg MRDelegateTg MRRaceTg MRMembersTg
  TPChange TPBatch TPPause MCCards MCNow DSSend)

# <base cfg>:<witness>
witnesses=(
  MRInboundWa:W_Flush MRInboundDc:W_Flush
  MRCatchUpDc:W_CatchUp MRCatchUpDc:W_HeldLive MRCatchUpDc:W_Noted
  MRCatchUpDc:W_StopHeld MRCatchUpDc:W_ReadyAgain
  MRCatchUpRoutesDc:W_CatchUp MRCatchUpMembersDc:W_CatchUp MRCatchUpMembersDc:W_Restored
  MRInboundWa:W_Direct MRInboundDc:W_Direct MRInboundWa:W_StaysDead MRInboundWa:W_MarkedAtChange MRInboundDc:W_MarkedAtChange
  MRDraftsWa:W_Sent MRDraftsWa:W_Postpone MRDraftsWa:W_Rewrite
  MRDraftsWa:W_Unknown MRDraftsWa:W_Step MRDraftsWa:W_Maybe MRDraftsDc:W_Maybe MRDraftsWa:W_Went MRDraftsDc:W_Went
  MRDraftsWa:W_DeliverRefused
  MRDraftsWa:W_RefusedRead MRDraftsWa:W_RefusedRemoved MRDraftsWa:W_RefusedMoved
  MRDraftsDc:W_Sent MRDraftsDc:W_RefusedRead MRDraftsDc:W_RefusedUncovered
  MRDelegateDc:W_Sent
  MRRaceWa:W_RingAgain MRRaceWa:W_Restart
  MRRaceDc:W_RingAgain
  MRMembersWa:W_Restored MRMembersWa:W_RefusedRemoved MRMembersWa:W_Flush
  MRMembersOwnerWa:W_Flush MRMembersDc:W_Flush MRMembersDc:W_Restored
  MRInboundTg:W_Flush MRInboundTg:W_Direct MRInboundTg:W_StaysDead MRInboundTg:W_MarkedAtChange
  MRDraftsTg:W_Sent MRDraftsTg:W_Unknown MRDraftsTg:W_Maybe MRDraftsTg:W_Went
  MRDraftsTg:W_RefusedRead MRDraftsTg:W_RefusedRemoved MRDraftsTg:W_RefusedMoved
  MRDelegateTg:W_Sent
  MRRaceTg:W_RingAgain MRRaceTg:W_Restart
  MRRaceWa:W_OnlyInMemory MRRaceDc:W_OnlyInMemory MRRaceTg:W_OnlyInMemory
  MRRaceWa:W_MemoryAgain MRRaceDc:W_MemoryAgain MRRaceTg:W_MemoryAgain
  MRMembersTg:W_Flush MRMembersTg:W_Restored MRMembersTg:W_RefusedRemoved
  TPChange:W_HandOver TPChange:W_OldBatch TPChange:W_LeftToNewLoop
  TPChange:W_SeenSince TPChange:W_SameBot TPChange:W_NewBotHeard
  TPChange:W_Restart TPChange:W_RestartInConnect
  TPPause:W_KeptOver TPPause:W_KeptResumed
  MCNow:W_Now MCCards:W_Pressed MCCards:W_Again MCCards:W_Edited MCCards:W_Deleted
  MCCards:W_CardWithPending MCCards:W_MayHave MCCards:W_RefusedRoute
  MCCards:W_RefusedPlace MCCards:W_RefusedText MCCards:W_AppRefused
  MCCards:W_NotSaved MCCards:W_Restart
  DSSend:W_Waited DSSend:W_SentAfterWait DSSend:W_Refused DSSend:W_LeftAwaited
  DSSend:W_ReadyAgain DSSend:W_ChangedInLookup
)

# <label>:<bugs put back>:<base cfg>:<property>
# A term out of ProblemIn takes it out of the mark at a change (d6e8b37e) and
# out of check() both, as in the code: one function. The flush's own check is
# a backstop behind the mark, so its mutants take the mark away too
# ("lazyMark").
mutants=(
  'bareText:"bareText":MRInboundWa:OutsideMarked'
  'noFlushCheck:"noFlushCheck", "lazyMark":MRInboundWa:OnlyRoutedAgent'
  'noFlushCheckDc:"noFlushCheck", "lazyMark":MRInboundDc:OnlyRoutedAgent'
  'catchupNoCheck:"catchupNoCheck":MRCatchUpDc:OnlyRoutedAgent'
  'catchupAtReady:"catchupAtReady":MRCatchUpDc:NoSilentSkip'
  'noHold:"noHold":MRCatchUpDc:NoSilentSkip'
  'forceFlush:"forceFlush":MRCatchUpDc:NoSilentSkip'
  'silentFail:"silentFail":MRCatchUpDc:NoSilentSkip'
  'noteLost:"noteLost":MRCatchUpDc:NoSilentSkip'
  'seenHeld:"seenHeld":MRCatchUpDc:NoSilentSkip'
  'seenNoted:"seenNoted":MRCatchUpDc:NoSilentSkip'
  'oldReleases:"oldReleases":MRCatchUpDc:NoSilentSkip'
  'noKillCheck:"noKillCheck":MRInboundWa:OnlyRoutedAgent'
  'ownerNotChecked:"ownerNotChecked":MRInboundWa:OnlyRoutedAgent'
  'chatStopIgnored:"chatStopIgnored":MRInboundWa:OnlyRoutedAgent'
  'ownerNotCheckedSend:"ownerNotChecked":MRDraftsWa:SendOnLiveRoute'
  'chatStopIgnoredSend:"chatStopIgnored":MRDraftsWa:SendOnLiveRoute'
  'directIgnoresMode:"directIgnoresMode":MRInboundWa:DirectOnlyWhenOff'
  'anyAnswerer:"anyAnswerer":MRDraftsWa:OnlyMemberAnswers'
  'anyAnswererSend:"anyAnswerer":MRDraftsWa:SendAfterPress'
  'tagAfterSend:"tagAfterSend":MRDraftsWa:SendAfterPress'
  'editDraft:"editDraft":MRDraftsWa:ExactText'
  'noSendRecheck:"noSendRecheck":MRDraftsWa:SendOnLiveRoute'
  'noSendRecheckDc:"noSendRecheck":MRDraftsDc:SendOnLiveRoute'
  'noRouteIdCheck:"noRouteIdCheck":MRDraftsWa:SendOnLiveRoute'
  'updateAnyone:"updateAnyone":MRDraftsWa:OnlyMemberChanges'
  'stepAnyone:"stepAnyone":MRDraftsWa:OnlyMemberChanges'
  'tokenUpdates:"tokenUpdates":MRDelegateDc:OnlyMemberChanges'
  'noRingKey:"noRingKey":MRRaceWa:SendOnce'
  'noRingKeyDc:"noRingKey":MRRaceDc:SendOnce'
  'failedWriteThrows:"failedWriteThrows":MRRaceWa:SendOnce'
  'failedWriteThrowsDc:"failedWriteThrows":MRRaceDc:SendOnce'
  'keepRoutes:"keepRoutes":MRMembersOwnerWa:OnlyRoutedAgent'
  'lazyMark:"lazyMark":MRInboundWa:NoSilentRevive'
  'lazyMarkDc:"lazyMark":MRInboundDc:NoSilentRevive'
  'noEarlyMarkRestart:"noEarlyMark":MRRaceWa:AgentToldTruth'
  'noEarlyMarkRestartDc:"noEarlyMark":MRRaceDc:AgentToldTruth'
  'clearNotMine:"clearNotMine":MRDraftsWa:AgentToldTruth'
  'clearNotMineDc:"clearNotMine":MRDraftsDc:AgentToldTruth'
  'wentWithoutRing:"wentWithoutRing":MRDraftsWa:WentToldTruth'
  'wentWithoutRingDc:"wentWithoutRing":MRDraftsDc:WentToldTruth'
  'withdrawNoLock:"noDeliveringLock":MRRaceWa:WithdrawnSendsNothing'
  'withdrawNoLockDc:"noDeliveringLock":MRRaceDc:WithdrawnSendsNothing'
  'staleRoute:"staleRoute":MRInboundTg:OnlyRoutedAgent'
  'staleRouteMembers:"staleRoute":MRMembersTg:OnlyRoutedAgent'
  'noFlushCheckTg:"noFlushCheck", "lazyMark":MRInboundTg:OnlyRoutedAgent'
  'lazyMarkTg:"lazyMark":MRInboundTg:NoSilentRevive'
  'bareTextTg:"bareText":MRInboundTg:OutsideMarked'
  'noSendRecheckTg:"noSendRecheck":MRDraftsTg:SendOnLiveRoute'
  'tokenUpdatesTg:"tokenUpdates":MRDelegateTg:OnlyMemberChanges'
  'noRingKeyTg:"noRingKey":MRRaceTg:SendOnce'
  'failedWriteThrowsTg:"failedWriteThrows":MRRaceTg:SendOnce'
  'unsavedForgottenTg:"unsavedForgotten":MRRaceTg:SendOnce'
  'noEarlyMarkRestartTg:"noEarlyMark":MRRaceTg:AgentToldTruth'
  'clearNotMineTg:"clearNotMine":MRDraftsTg:AgentToldTruth'
  'wentWithoutRingTg:"wentWithoutRing":MRDraftsTg:WentToldTruth'
  'withdrawNoLockTg:"noDeliveringLock":MRRaceTg:WithdrawnSendsNothing'
  'noDeliveringLockTg:"noDeliveringLock":MRRaceTg:SendOnce'
  'retiredWrites:"retiredWrites":TPChange:NoneForgotten'
  'keyNoBot:"keyNoBot":TPChange:NoneForgotten'
  'botFirst:"botFirst":TPChange:NoneForgotten'
  'botInSharedKey:"botInSharedKey":TPChange:HeardOnce'
  'noSecondLook:"noSecondLook":TPChange:HeardOnce'
  'noDisconnectCheck:"noDisconnectCheck":TPChange:NothingAfterDisconnect'
  'retiredPolls:"retiredPolls":TPChange:OnePoll'
  'pauseSkips:"pauseSkips":TPPause:NoneForgotten'
  'noPauseCheck:"noPauseCheck":TPPause:NothingWhilePaused'
  'resumeStarts:"resumeStarts":TPPause:OnePoll'
  'noAuthor:"noAuthor":MCNow:OnlyOwn'
  'noAsk:"noAsk":MCNow:AfterYes'
  'noCheckAtPress:"noCheckAtPress":MCCards:OnLiveRoute'
  'noPlaceCheck:"noPlaceCheck":MCCards:OnLiveRoute'
  'noWriteAhead:"noWriteAhead":MCNow:ListIsTrue'
  'noWriteAheadCard:"noWriteAhead":MCCards:AsShown'
  'noTextCheck:"noTextCheck":MCCards:AsShown'
  'noLock:"noLock":MCNow:ListIsTrue'
  'noMark:"noMark":MCCards:NotIsTrue'
  'refusedDropsAll:"refusedDropsAll":MCNow:ListIsTrue'
  'emptyList:"emptyList":DSSend:ClosedOnlyWhenOut'
  'noSecondLook:"noSecondLook":DSSend:ClosedOnlyWhenOut'
  'awaitAll:"awaitAll":DSSend:OutIsRefused'
  'goneStaysAwaited:"goneStaysAwaited":DSSend:OutIsRefused'
  'keptOverReady:"keptOverReady":DSSend:PostedOnlyListed'
)

# <gap>:<base cfg>:<property>, one run per property the gap excuses.
gaps=()

# <label>:<limits>:<base cfg>:<property>
limits=(
  'inFlight:"inFlight":MRDraftsWa:NoWireAfterChange'
  'inFlightDc:"inFlight":MRDraftsDc:NoWireAfterChange'
  'restart:"inFlight", "restart":MRRaceWa:SendOnceStrict'
  'nonceWindow:"inFlight", "nonceWindow":MRRaceDc:SendOnceStrict'
  'delegate:"delegate":MRDraftsDc:NoDelegatedSend'
  'inFlightTg:"inFlight":MRDraftsTg:NoWireAfterChange'
  'delegateTg:"delegate":MRDraftsTg:NoDelegatedSend'
  # noDedup: Telegram remembers no send, so it has no switch; the base runs.
  'noDedupTg::MRDraftsTg:SendOnceStrict'
)

# <base cfg>:<property>: a model of another reading of a property, which
# must break (README).
designs=()

# <label>:<bugs put back>:<base cfg>:<property, or ALL for the base's>[:<limits>]:
# runs that must stay green. An ablation: a weaker property that cannot see
# the defect. A guard the properties do not need: the base with the guard off.
holds=(
  'flushCheckBehindMark:"noFlushCheck":MRInboundWa:ALL'
  'noDeliveringLock:"noDeliveringLock":MRRaceWa:SendOnce'
  'noDeliveringLockDc:"noDeliveringLock":MRRaceDc:SendOnce'
  'earlyMarkOnlyForRestart:"noEarlyMark":MRDraftsWa:AgentToldTruth'
  'restartDc::MRRaceDc:SendOnceStrict:"inFlight", "restart"'
  'oldLoopKeeps:"oldLoopKeeps":TPChange:ALL'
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
for entry in "${gaps[@]+"${gaps[@]}"}"; do
  IFS=: read -r gap base prop <<<"$entry"
  derive "$base" "$work/$base-gap-$gap-$prop.cfg" "$prop" "" "$gap"
  expect "$base-gap-$gap-$prop" "$work/$base-gap-$gap-$prop.cfg" "$prop"
done
for entry in "${limits[@]}"; do
  IFS=: read -r label lims base prop <<<"$entry"
  derive "$base" "$work/$base-limit-$label.cfg" "$prop" "" "" "$lims"
  expect "$base-limit-$label" "$work/$base-limit-$label.cfg" "$prop"
done
for entry in "${holds[@]}"; do
  IFS=: read -r label bugs base prop lims <<<"$entry"
  if [ "$prop" = ALL ]; then
    sed -e "s/^    Bugs = .*/    Bugs = {$bugs}/" "$here/$base.cfg" >"$work/$base-holds-$label.cfg"
  else
    derive "$base" "$work/$base-holds-$label.cfg" "$prop" "$bugs" "" "$lims"
  fi
  log="$work/$base-holds-$label.log"
  code=$(tlc "$work/$base-holds-$label.cfg" "$log")
  if [ "$code" = 0 ] && grep -q "No error has been found" "$log"; then
    echo "ok    $base-holds-$label: holds with $bugs, as it must"
  else
    cp "$log" "$logs/messaging-$base-holds-$label.log"
    echo "FAIL  $base-holds-$label (TLC exit $code); trace in $logs/messaging-$base-holds-$label.log"
    grep -m1 "^Error:" "$log" || true
    failed=1
  fi
done
for entry in "${designs[@]+"${designs[@]}"}"; do
  base=${entry%%:*} prop=${entry#*:}
  derive "$base" "$work/$base-design-$prop.cfg" "$prop" "" ""
  expect "$base-design-$prop" "$work/$base-design-$prop.cfg" "$prop"
done
exit $failed
