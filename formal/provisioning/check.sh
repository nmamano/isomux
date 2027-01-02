#!/usr/bin/env bash
# Model-check the Hosted provisioning model (formal/provisioning/README.md).
#
#   formal/provisioning/check.sh             every check below
#   formal/provisioning/check.sh <label>...  only the checks with these labels
#
# The invariant "holds" checks of one base config run as one TLC run, so the
# state space is explored once. The group passes when TLC finds no error. When
# it fails, TLC names the invariant: that check fails with the group's log,
# and the rest of the group runs again as a group. Any other group failure (a
# crash, a parse error, the disk cap) runs each check of the group alone.
# Every other check runs TLC on one base config with exactly one property. A
# temporal "holds" check checks liveness once, at the end of the run (-lncheck
# final): the periodic checks re-read a growing graph and cost more than they
# save when no violation is expected. A witness, a known gap and a mutant pass
# only when TLC reports their property violated: a change that fixes a gap or
# hides one fails here until the spec, the README and this list change with
# it. A parse error or a TLC crash never counts as a violation.
#
# Needs java 11 or newer. Fetches tla2tools.jar once into the cache folder and
# checks its sha256. Env: TLC_WORKERS (default 4), TLC_HEAP (default 4g),
# TLC_CACHE (default ~/.cache/isomux-tla), TLC_DISK_MB (default 60000: a run
# whose state files pass it is stopped and fails), TLC_KEEP (1 keeps every
# log, so a reader can check that a violation tells the intended story). The
# log of each failed run stays in $TLC_CACHE/logs.
set -euo pipefail

TLA_VERSION=1.7.4
TLA_SHA256=936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88
here=$(cd "$(dirname "$0")" && pwd)
cache=${TLC_CACHE:-$HOME/.cache/isomux-tla}
jar=$cache/tla2tools-$TLA_VERSION.jar
workers=${TLC_WORKERS:-4}
heap=${TLC_HEAP:-4g}
disk_mb=${TLC_DISK_MB:-60000}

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

# tlc <cfg file> <log file> [<TLC option>...]: runs TLC with deadlock
# checking off (a finished order is a state with nothing left to do), echoes
# its exit code. Stops the run when its state files pass $disk_mb. TLC appends
# to the log: with its own offset it could write over the "stopped" line.
tlc() {
  local cfg=$1 log=$2 meta code=0 pid stopped=0
  shift 2
  : >"$log"
  meta=$(mktemp -d "$work/states-XXXX")
  (cd "$work" && exec java -Xmx"$heap" -XX:+UseParallelGC -Djava.io.tmpdir="$meta" \
    -cp "$jar" tlc2.TLC -workers "$workers" -deadlock -metadir "$meta/s" "$@" \
    -config "$cfg" MC.tla) >>"$log" 2>&1 &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    if [ "$(du -sm "$meta" 2>/dev/null | cut -f1)" -gt "$disk_mb" ]; then
      kill "$pid" 2>/dev/null || true
      if [ "$stopped" = 0 ]; then
        echo "check.sh: stopped, state files over $disk_mb MB" >>"$log"
        stopped=1
      fi
    fi
    sleep 5
  done
  wait "$pid" || code=$?
  rm -rf "$meta"
  echo "$code"
}

# capped <exit code> <log file>: the disk cap stopped this TLC run. Exit 143
# alone can be a TERM from outside, and the line alone a run that ended by
# itself just before the kill.
capped() { [ "$1" = 143 ] && grep -q '^check\.sh: stopped, ' "$2"; }
cap_text="stopped at the disk cap of $disk_mb MB (TLC_DISK_MB)"

# The spec's temporal properties; every other name is an invariant.
temporal() {
  case $1 in
    PaidGetsBox | EndedStops | NoOrphanBox | NoOrphanCharge | PaidComesBack) return 0 ;;
    *) return 1 ;;
  esac
}

# derive <base> <out> <mutants> <property>...: <base>.cfg checking only the
# properties (all invariants or all temporal), with Mutants = {<mutants>}.
derive() {
  local base=$1 out=$2 mutants=$3 spec=Spec kind=INVARIANT prop
  shift 3
  if temporal "$1"; then spec=LiveSpec kind=PROPERTY; fi
  sed -e '/^INVARIANT/d' -e '/^PROPERTY/d' -e '/^SPECIFICATION/d' \
    -e "s/^    Mutants = .*/    Mutants = {$mutants}/" \
    "$here/$base.cfg" >"$out"
  printf 'SPECIFICATION %s\n%s %s\n' "$spec" "$kind" "$*" >>"$out"
  # A base cfg whose Mutants line the sed missed would run unmutated.
  grep -qx "    Mutants = {$mutants}" "$out" || return 1
  # A property missing from the cfg would pass without being checked.
  for prop in "$@"; do
    grep -qE "^$kind( .*)? $prop( .*)?\$" "$out" || return 1
  done
}

summary() {
  grep -E "distinct states found|Finished in" "$1" | tail -2 | tr '\n' ' '
}

failed=0

# run <label> <base> <property> <mutants> <want: holds|violated>
run() {
  local label=$1 base=$2 prop=$3 mutants=$4 want=$5
  local cfg="$work/$label.cfg" log="$work/$label.log" code pattern end
  if ! derive "$base" "$cfg" "$mutants" "$prop"; then
    echo "FAIL  $label: $label.cfg lacks its Mutants line or $prop"
    failed=1
    return
  fi
  local opts=()
  if temporal "$prop" && [ "$want" = holds ]; then opts=(-lncheck final); fi
  code=$(tlc "$cfg" "$log" "${opts[@]}")
  if [ "${TLC_KEEP:-0}" = 1 ]; then cp "$log" "$logs/provisioning-$label.log"; fi
  end="TLC exit $code"
  if capped "$code" "$log"; then end+=", $cap_text"; fi
  if temporal "$prop"; then
    pattern="^Error: Temporal properties were violated"
  else
    pattern="^Error: Invariant $prop is violated"
  fi
  if [ "$want" = holds ]; then
    if [ "$code" = 0 ] && grep -q "No error has been found" "$log"; then
      echo "ok    $label: $prop holds; $(summary "$log")"
      return
    fi
    echo "FAIL  $label: $prop should hold, $end; log in $logs/provisioning-$label.log"
  else
    if [ "$code" != 0 ] && grep -q "$pattern" "$log"; then
      echo "ok    $label: $prop violated, as expected"
      return
    fi
    echo "FAIL  $label: expected $prop violated, $end; log in $logs/provisioning-$label.log"
  fi
  grep -m1 -E "^Error:" "$log" || true
  cp "$log" "$logs/provisioning-$label.log"
  failed=1
}

# group <base> <label>:<invariant>...: the invariant "holds" checks of one
# base config as one TLC run (see the header).
group() {
  local base=$1 cfg log code entry label prop bad="" name
  shift
  if [ $# -eq 1 ]; then
    IFS=: read -r label prop <<<"$1"
    run "$label" "$base" "$prop" "" holds
    return
  fi
  local labels=() props=() rest=()
  for entry in "$@"; do
    IFS=: read -r label prop <<<"$entry"
    labels+=("$label")
    props+=("$prop")
  done
  name="group-${labels[0]}"
  cfg="$work/$name.cfg" log="$work/$name.log"
  if derive "$base" "$cfg" "" "${props[@]}"; then
    code=$(tlc "$cfg" "$log")
    if [ "${TLC_KEEP:-0}" = 1 ]; then cp "$log" "$logs/provisioning-$name.log"; fi
    if [ "$code" = 0 ] && grep -q "No error has been found" "$log"; then
      for entry in "$@"; do
        IFS=: read -r label prop <<<"$entry"
        echo "ok    $label: $prop holds; $(summary "$log")"
      done
      return
    fi
    bad=$(sed -nE 's/^Error: Invariant (\S+) is violated.*/\1/p' "$log" | head -1)
    if [ -z "$bad" ] && capped "$code" "$log"; then
      echo "check.sh: $name $cap_text; each of its checks runs alone"
    fi
  fi
  for entry in "$@"; do
    IFS=: read -r label prop <<<"$entry"
    if [ -n "$bad" ] && [ "$prop" = "$bad" ]; then
      echo "FAIL  $label: $prop should hold, TLC exit $code; log in $logs/provisioning-$label.log"
      grep -m1 -E "^Error:" "$log" || true
      cp "$log" "$logs/provisioning-$label.log"
      failed=1
    else
      rest+=("$entry")
    fi
  done
  if [ -n "$bad" ] && [ ${#rest[@]} -lt $# ]; then
    if [ ${#rest[@]} -gt 0 ]; then group "$base" "${rest[@]}"; fi
    return
  fi
  for entry in "$@"; do
    IFS=: read -r label prop <<<"$entry"
    run "$label" "$base" "$prop" "" holds
  done
}

# <label>:<base cfg>:<property> that must hold.
holds=(
  safe-type:MCSafe:TypeOK
  iso-type:MCIsolation:TypeOK
  safe-one-box:MCSafe:AtMostOneBox
  safe-paid:MCSafe:NoBoxWithoutCharge
  safe-keys:MCSafe:KeysOnlyToOwnBox
  safe-one-charge:MCSafe:OneChargePerOffice
  iso-one-box:MCIsolation:AtMostOneBox
  iso-keys:MCIsolation:KeysOnlyToOwnBox
  live-paid-box:MCLive:PaidGetsBox
  live-ended:MCLive:EndedStops
  crash-orphan-charge:MCLiveCrash:NoOrphanCharge
  crash-orphan-box:MCLiveCrash:NoOrphanBox
  reject-crash-orphan-charge:MCRejectCrash:NoOrphanCharge
  drops-paid-box:MCLiveDrops:PaidGetsBox
  drops-orphan-charge:MCLiveDrops:NoOrphanCharge
  faulty-ended:MCLiveFaulty:EndedStops
  faulty-orphan-box:MCLiveFaulty:NoOrphanBox
  faulty-orphan-charge:MCLiveFaulty:NoOrphanCharge
  dispute-ended:MCDispute:EndedStops
  stale-dunning-ended:MCStaleDunning:EndedStops
  dropped-end:MCDropEnd:EndedStops
  poll-race:MCPollRace:EndedStops
  two-procs:MCTwoProcs:EndedStops
  dunning-type:MCDunning:TypeOK
  dunning-only-paid:MCDunning:ResumeOnlyPaid
  dunning-comes-back:MCDunning:PaidComesBack
  dunning-ended:MCDunning:EndedStops
  dunning-early-type:MCDunningEarly:TypeOK
  again-type:MCOrderAgain:TypeOK
  again-one-box:MCOrderAgain:AtMostOneBox
  again-paid:MCOrderAgain:NoBoxWithoutCharge
  again-keys:MCOrderAgain:KeysOnlyToOwnBox
  again-orphan-charge:MCOrderAgain:NoOrphanCharge
  again-orphan-box:MCOrderAgain:NoOrphanBox
)

# <base cfg>:<witness> that TLC must reach.
witnesses=(
  MCLive:W_Adopted
  MCLiveFaulty:W_AdoptedAfterAmbiguous
  MCLiveFaulty:W_AmbiguousRaised
  MCLive:W_PoweredOffAfterCancel
  MCLive:W_EndedWithBox
  MCDispute:W_EndedStripeOff
  MCDispute:W_PowerOffFatal
  MCSafe:W_PolledStart
  MCSafe:W_Swept
  MCSafe:W_SecondGeneration
  MCDunning:W_OffCancelled
  MCDunningEarly:W_DunNoBox
  MCDunning:W_CameBack
  MCDunning:W_FailedAgain
  MCOrderAgain:W_OrderedAgain
  MCOrderAgain:W_OldWorkerWakes
)

# <label>:<base cfg>:<property>: known gaps (README "Known gaps by design").
gaps=(
  gap-crash-before-call:MCLiveCrash:PaidGetsBox
)

# <label>:<mutants>:<base cfg>:<property> (README "Mutants").
mutants=(
  'M1M2:"M1", "M2":MCSafe:AtMostOneBox'
  'M1M13:"M1", "M13":MCSafe:AtMostOneBox'
  'M5:"M5":MCSafe:NoBoxWithoutCharge'
  'M7:"M7":MCLiveDrops:NoOrphanCharge'
  'M8:"M8":MCLive:EndedStops'
  'M9:"M9":MCSafe:AtMostOneBox'
  'M10:"M10":MCLiveDrops:PaidGetsBox'
  'M11:"M11":MCIsolation:KeysOnlyToOwnBox'
  'M12:"M12":MCSafe:OneChargePerOffice'
  'M14:"M14":MCDropEnd:EndedStops'
  'M16:"M16":MCRejectCrash:NoOrphanCharge'
  'M14M15-poll:"M14", "M15":MCPollRace:EndedStops'
  'M14M15-procs:"M14", "M15":MCTwoProcs:EndedStops'
  'M17M18:"M17", "M18":MCDunning:PaidComesBack'
  'M18:"M18":MCDunning:PaidComesBack'
  'M19:"M19":MCDunning:ResumeOnlyPaid'
  'M20:"M20":MCOrderAgain:AtMostOneBox'
)

# <label>:<mutants>:<base cfg>:<property>:<witness>: the property still
# holds with the mutant, because the code has a second guard (README
# "Mutants"). The witness, a state only the mutated branch makes, must be
# reached under the same mutant, or the hold proves nothing.
survivors=(
  'M1-alone:"M1":MCSafe:AtMostOneBox:W_FiredM1'
  'M2-alone:"M2":MCSafe:AtMostOneBox:W_FiredM2'
  'M3-alone:"M3":MCIsolation:KeysOnlyToOwnBox:W_FiredM3'
  'M4-alone:"M4":MCSafe:AtMostOneBox:W_FiredM4'
  'M6-alone:"M6":MCSafe:AtMostOneBox:W_FiredM6'
  'M13-alone:"M13":MCSafe:AtMostOneBox:W_FiredM13'
  'M14-poll:"M14":MCPollRace:EndedStops:W_FiredM14'
  'M14-procs:"M14":MCTwoProcs:EndedStops:W_FiredM14'
  'M15-poll:"M15":MCPollRace:EndedStops:W_FiredM15'
  'M15-procs:"M15":MCTwoProcs:EndedStops:W_FiredM15'
  'M17-alone:"M17":MCDunning:PaidComesBack:W_FiredM17'
)

selected() { [ $# -eq 0 ] || [[ " $* " == *" $label "* ]]; }

# The selected "holds" checks: a temporal property alone (TLC builds one
# liveness graph per property, so a group saves no time), the invariants
# grouped by base config in the order of their first entry.
keys=()
declare -A members=()
for entry in "${holds[@]}"; do
  IFS=: read -r label base prop <<<"$entry"
  if ! selected "$@"; then continue; fi
  if temporal "$prop"; then
    run "$label" "$base" "$prop" "" holds
    continue
  fi
  if [ -z "${members[$base]+set}" ]; then keys+=("$base"); fi
  members[$base]+="$label:$prop "
done
for base in "${keys[@]}"; do
  read -ra entries <<<"${members[$base]}"
  group "$base" "${entries[@]}"
done
for entry in "${witnesses[@]}"; do
  IFS=: read -r base prop <<<"$entry"
  label=$prop
  if selected "$@"; then run "$label" "$base" "$prop" "" violated; fi
done
for entry in "${gaps[@]}"; do
  IFS=: read -r label base prop <<<"$entry"
  if selected "$@"; then run "$label" "$base" "$prop" "" violated; fi
done
for entry in "${mutants[@]}"; do
  IFS=: read -r label muts base prop <<<"$entry"
  if selected "$@"; then run "$label" "$base" "$prop" "$muts" violated; fi
done
for entry in "${survivors[@]}"; do
  IFS=: read -r label muts base prop witness <<<"$entry"
  if selected "$@"; then
    run "$label-fires" "$base" "$witness" "$muts" violated
    run "$label" "$base" "$prop" "$muts" holds
  fi
done
exit $failed
