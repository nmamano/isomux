#!/usr/bin/env bash
# Model-check the TLA+ version of the company sign-in models
# (formal/company-sign-in/README.md).
#
#   formal/company-sign-in/tla/check.sh           every model, bug and reached state
#   formal/company-sign-in/tla/check.sh address   these configurations, with
#                                                 their bugs and reached states
#
# The same three checks as the TypeScript models:
#   - a configuration (configs.ts) passes when TLC finds no violation and the
#     number of distinct states is the one below;
#   - a planted bug (bugs.ts) passes when TLC reports the rule that it names;
#   - a reached state (REACHED in models.ts) passes when TLC reports the
#     Never... invariant that denies it.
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
logs=$cache/logs
mkdir -p "$logs"
failed=0

# <configuration>:<module>:<distinct states>. The number equals the one of
# formal/company-sign-in/search.ts, where two states that differ only in the
# order of a set or of a map's keys count as one.
models=(
  links:Callback:16362
  restart:Callback:32355
  shared:Callback:15805
  connect:Callback:16377
  connectChanges:Callback:12754
  newcomer:Callback:5042
  second:Callback:10463
  address:People:15411
  issuer:People:19517
  marks:People:23913
  removals:People:22999
  removedNames:People:4495
  seats:People:4536
  roles:People:5039
  addedAgain:People:6504
  writes:Check:62073
  check:Check:27920
  switch:Check:36290
  groupRules:Check:14680
  owners:Check:16928
  ownerWrites:Check:21698
  requests:Check:13882
  onlyCompany:Check:7488
  damage:Check:32686
  groups:Groups:51360
  lastOwner:Groups:12256
)

# <planted bug>:<configuration>:<the rule that must break>
bugs=(
  stateIgnored:links:ownBrowser
  neverExpires:restart:inTime
  asksOldProvider:restart:noCallAfterChange
  answerOfOldProvider:restart:sameSettings
  connectsOldProvider:connectChanges:sameSettings
  otherSession:shared:sameSession
  noConflict:shared:noSwap
  newcomerTakesSession:newcomer:noSwap
  anyAccountOpens:links:holderOnly
  takesAnAccount:connectChanges:oneHolder
  replacesInSilence:second:neverReplaced
  emailMakesOwner:address:emailNeverOwner
  emailReplacesAccount:address:emailNeverReplaces
  emailReplacesMark:address:emailNeverReplaces
  emailOfRefused:address:emailNeverRefused
  addressTwice:address:oneAddress
  cardConnectsOwner:address:cardConnectsOnly
  cardReplacesAccount:address:cardConnectsOnly
  cardConnectsRemoved:removals:cardConnectsOnly
  cardEndsPause:address:refusedStaysOut
  unverifiedAddress:address:emailOnlyTheirs
  forgetsRemoved:removals:removedStaysOut
  forgetsPurged:removals:removedStaysOut
  connectOpensPurged:addedAgain:purgedIsNobodys
  cardKeepsPurged:addedAgain:purgedIsNobodys
  purgeTakesHeldAccount:removals:purgedIsNobodys
  cardConnectsAlikeOwner:addedAgain:cardConnectsOnly
  forgetsDisconnected:removedNames:removedStaysOut
  disconnectForgets:removals:removedStaysOut
  markForgets:removals:removedStaysOut
  purgeForgetsDisconnected:removals:removedStaysOut
  removedKeepsAccount:removals:recordsAreRight
  forgetsRemovedName:removedNames:namesakeAsks
  secondAnna:address:namesakeAsks
  alwaysMakes:seats:autoOnly
  seatDecidedOnce:address:oneHolder
  seatOfEarlierProvider:issuer:presentProvider
  cardRestoresNamesake:removedNames:cardRestoresOnly
  restoreForgetsAccount:removals:recordsAreRight
  disconnectEndsPause:address:refusedStaysOut
  opensWithoutToken:removals:holdUntilSignIn
  signInKeepsOldAccount:issuer:recordsAreRight
  readsDamageAsEmpty:damage:damageCloses
  refusedIgnored:writes:refusedIsOut
  offEndsRefusal:switch:refusedIsOut
  neverHolds:check:goneInADay
  backupOpens:damage:heldAfterADay
  offKeepsHold:switch:openWhenGood
  adminOpensRefused:writes:refusedIsOut
  adminLinkShut:owners:adminLinkWorks
  startKeepsSessions:ownerWrites:endedStaysEnded
  linksBesideAccount:check:linksWithoutAccount
  secondSwitchIgnored:onlyCompany:linksWithoutAccount
  guestsShutOut:onlyCompany:linksWithoutAccount
  markForgetsRefusal:onlyCompany:refusedIsOut
  markForgetsRefusalOfMember:marks:refusedStaysOut
  markDoesNotCover:onlyCompany:openWhenGood
  secondSwitchWaitsForNobody:onlyCompany:secondSwitchWaits
  secondSwitchAsksGuests:onlyCompany:secondSwitchWaits
  signInIgnoresGroups:check:signInNeedsGroup
  signInRefusesNobody:check:refusedIsOut
  lateRefusal:check:openWhenGood
  refusalOfOldClient:switch:openWhenGood
  checksWhenOff:switch:openWhenGood
  refusalIgnored:check:refusedIsOut
  groupsNeverRefuse:check:refusedIsOut
  judgesUnreadGroups:groupRules:openWhenGood
  asksOnlyWhetherRead:groupRules:openWhenGood
  noAnswerRefuses:check:openWhenGood
  newTokenLost:check:refusedForAReason
  refusedTokenStays:writes:refusalStays
  goodAnswerNotNoted:check:openWhenGood
  writesWithoutAsking:requests:nothingMadeWhileClosed
  sessionsNotEnded:owners:endedStaysEnded
  ownersGroupLetsIn:groups:groupsDecide
  tooManyIsNone:groups:groupsDecide
  tooManyAlwaysCounts:groups:groupsDecide
  lastOwnerDemoted:lastOwner:ownersGroupDecides
  pausedOwnerCounts:groups:ownersGroupDecides
  shutOutOwnerCounts:lastOwner:ownersGroupDecides
  signedOutOwnerIsGone:groups:ownersGroupDecides
  nobodyIsTold:lastOwner:keptOwnerIsTold
  claimChangesRole:groups:noClaimWithoutGroup
)

# <invariant that must break>:<configuration>:<the name in REACHED>
reached=(
  "NeverConnects:connect:Anna connects their account"
  "NeverMakes:newcomer:a new person becomes a member"
  "NeverLinksByAddress:address:an address links a member"
  "NeverLinksOfEarlierProvider:issuer:an address links a member of the earlier provider"
  "NeverEndsRefusal:address:a sign-in ends a refusal"
  "NeverCardConnectsRefused:address:an owner connects a refused member to a new person"
  "NeverCardRestores:removals:an owner brings a removed member back from the card"
  "NeverCardRestoresLost:removals:and connects the account that they lost before"
  "NeverConnectsAfterStop:seats:a stop leaves a member whom the card connects"
  "NeverConnectsPurged:addedAgain:an owner connects a purged account to the member they added again"
  "NeverOwnerOnCard:addedAgain:a purged person is an owner now, whom the card does not connect"
  "NeverTwoWait:address:two first sign-ins of one person wait"
  "NeverInOnSecondDay:check:a good answer keeps Anna in on the second day"
  "NeverInAfterRefusal:writes:Anna signs in again after a saved refusal"
  "NeverPausedByNewList:groupRules:a list chosen during a check pauses Anna at the next one"
  "NeverLosesRefusal:writes:a restart before a refusal is saved lets Anna in"
  "NeverHeldAfterLostRefusal:writes:a refusal without its record is a hold after a restart"
  "NeverCoveredKeepsLinks:onlyCompany:a guest who was refused before keeps their links"
  "NeverSecondSwitchWaits:onlyCompany:the second switch waits for a member"
  "NeverInWhileDamaged:damage:the admin socket gets in while the records are damaged"
  "NeverTakesOwnerRole:groups:a group takes the owner role away"
  "NeverKeepsLastOwner:lastOwner:the last owner stays an owner"
  "NeverKeepsBesideShutOut:lastOwner:an owner stays because the other one has no way in"
)

# tlc <module> <cfg file> <log file>: runs TLC, echoes its exit code. A run
# whose state files pass TLC_DISK_MB is stopped.
tlc() {
  local code=0 meta="$work/states-$RANDOM" pid
  (cd "$work" && exec java -Xmx"$heap" -XX:+UseParallelGC -Djava.io.tmpdir="$work" \
    -cp "$jar" tlc2.TLC -workers "$workers" -metadir "$meta" \
    -deadlock -config "$2" "$1".tla) >"$3" 2>&1 &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    if [ -d "$meta" ] && [ "$(du -sm "$meta" | cut -f1)" -gt "$disk_mb" ]; then
      kill "$pid" 2>/dev/null || true
      echo "check.sh: stopped, the state files passed $disk_mb MB" >>"$3"
    fi
    sleep 0.5
  done
  wait "$pid" || code=$?
  rm -rf "$meta"
  echo "$code"
}

fail() {
  local label=$1 log=$2 why=$3
  cp "$log" "$logs/company-sign-in-$label.log"
  echo "FAIL  $label: $why; log in $logs/company-sign-in-$label.log"
  grep -m1 "^Error:" "$log" || true
  failed=1
}

# check_config <configuration> <module> <distinct states>
check_config() {
  local name=$1 log="$work/$1.log" code states
  code=$(tlc "$2" "$here/$name.cfg" "$log")
  states=$(sed -n 's/.* generated, \([0-9]*\) distinct states found, 0 states left.*/\1/p' "$log" | tail -1)
  if [ "$code" != 0 ] || ! grep -q "No error has been found" "$log"; then
    fail "$name" "$log" "TLC exit $code"
  elif [ "$states" != "$3" ]; then
    fail "$name" "$log" "$states distinct states, not $3"
  else
    echo "ok    $name: $states distinct states, $(grep -m1 "Finished in" "$log")"
  fi
}

# expect <label> <configuration> <module> <invariant> <bugs>: TLC must report
# the invariant, the only one of the run.
expect() {
  local label=$1 cfg="$work/$1.cfg" log="$work/$1.log" code
  sed -e "s/^INVARIANT .*/INVARIANT $4/" -e "s/^    Bugs = .*/    Bugs = {$5}/" \
    "$here/$2.cfg" >"$cfg"
  code=$(tlc "$3" "$cfg" "$log")
  if grep -q "Invariant $4 is violated" "$log"; then
    echo "ok    $label ($2): $4 is violated, as it must be"
  else
    fail "$label" "$log" "TLC exit $code, $4 was not violated"
  fi
}

declare -A module
for entry in "${models[@]}"; do
  IFS=: read -r name of _ <<<"$entry"
  module[$name]=$of
done
for name in "$@"; do
  [ -n "${module[$name]:-}" ] || { echo "check.sh: no configuration $name" >&2; exit 2; }
done
wanted() { [ -z "$only" ] || [[ " $only " == *" $1 "* ]]; }
only="$*"

for entry in "${models[@]}"; do
  IFS=: read -r name of states <<<"$entry"
  if wanted "$name"; then check_config "$name" "$of" "$states"; fi
done
for entry in "${bugs[@]}"; do
  IFS=: read -r bug name rule <<<"$entry"
  if wanted "$name"; then expect "$bug" "$name" "${module[$name]}" "$rule" "\"$bug\""; fi
done
for entry in "${reached[@]}"; do
  IFS=: read -r never name _ <<<"$entry"
  if wanted "$name"; then expect "$never" "$name" "${module[$name]}" "$never" ""; fi
done
exit $failed
