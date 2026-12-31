#!/usr/bin/env bash
# Checks the sign-in model (README.md): proves every Tamarin lemma and
# model-checks the TLA+ specs.
#
#   formal/sign-in/check.sh                every theory, TLC model, witness and mutant
#   formal/sign-in/check.sh core.spthy     one Tamarin theory
#   formal/sign-in/check.sh SignInLinks    one TLC model (a .cfg name in this folder)
#   formal/sign-in/check.sh tlc            every TLC model, witness and mutant
#
# Tamarin: each lemma needs a comment line "// expect: verified" or
# "// expect: falsified" right above it, in Tamarin's words: for an
# exists-trace lemma, verified means a trace was found. A lemma with no
# expect comment, no verdict (time-out, memory, a Tamarin error) or a
# wellformedness warning fails the run. "// expect: verified (stored trace)"
# marks an exists-trace lemma whose trace is stored as a proof under it: the
# prover's own search does not find it. Tamarin checks the stored steps on a
# plain load (no --prove, which would try to close the other cases and not
# end).
#
# TLC: a model passes when TLC finds no violation. A witness and a mutant
# pass when TLC reports the one property they name as violated:
#   - witness: a step that must be reachable (a property that holds proves
#     nothing if its step never happens);
#   - mutant: a defect put back or a guard left out (Bugs); the property must
#     catch it.
# Exit 0 only when every lemma and every TLC run matches.
#
# Tamarin environment: TAMARIN (default tamarin-prover on PATH, with
# maude), LEMMA_TIMEOUT seconds per lemma (default 1500), TAMARIN_RTS
# (default "-N8 -M6g": threads and a heap cap; the prover can take all
# memory). On Linux x86-64 with no TAMARIN and no tamarin-prover on PATH, it
# fetches the pinned Tamarin and Maude releases once into TAMARIN_CACHE
# (default ~/.cache/isomux-tamarin) and checks their sha256.
#
# TLC environment: java 11 or newer. Fetches tla2tools.jar once into the
# cache folder and checks its sha256. TLC_WORKERS (default 4), TLC_HEAP
# (default 2g), TLC_CACHE (default ~/.cache/isomux-tla), TLC_DISK_MB
# (default 20000: a run whose state files pass it is stopped and fails). The
# log of each failed run stays in $TLC_CACHE/logs.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
trap 'exit 130' INT TERM
timeout_s=${LEMMA_TIMEOUT:-1500}
rts=${TAMARIN_RTS:--N8 -M6g}

TAMARIN_VERSION=1.12.0
TAMARIN_SHA256=201be06f469e47cff554df6ca93db8366fc2c69d70c61fcbd1370a1074b469c6
MAUDE_VERSION=3.5
MAUDE_SHA256=e74cb8cf91b2d8b45440b54ef037180b581279358facf49f656e5b126eb7d1d3

# fetch_tamarin: puts tamarin-prover and maude into the cache folder.
fetch_tamarin() {
  local dir=$1 part="$1.part"
  rm -rf "$part" && mkdir -p "$part" || return 1
  curl -sSfL -o "$part/tamarin.tar.gz" \
    "https://github.com/tamarin-prover/tamarin-prover/releases/download/$TAMARIN_VERSION/tamarin-prover-$TAMARIN_VERSION-linux64-ubuntu.tar.gz" &&
    curl -sSfL -o "$part/maude.zip" \
      "https://github.com/maude-lang/Maude/releases/download/Maude$MAUDE_VERSION/Maude-$MAUDE_VERSION-linux-x86_64.zip" &&
    echo "$TAMARIN_SHA256  $part/tamarin.tar.gz" | sha256sum -c --status &&
    echo "$MAUDE_SHA256  $part/maude.zip" | sha256sum -c --status &&
    tar -xzf "$part/tamarin.tar.gz" -C "$part" tamarin-prover &&
    unzip -q -o "$part/maude.zip" -d "$part" &&
    chmod +x "$part/tamarin-prover" "$part/maude" &&
    rm "$part/tamarin.tar.gz" "$part/maude.zip" &&
    mv "$part" "$dir"
}

# run_tamarin <theory>...: proves each lemma alone; sets bad=1 on a mismatch.
run_tamarin() {
  tamarin=${TAMARIN:-tamarin-prover}
  if [ -z "${TAMARIN:-}" ] && ! command -v tamarin-prover >/dev/null &&
    [ "$(uname -sm)" = "Linux x86_64" ]; then
    dir=${TAMARIN_CACHE:-$HOME/.cache/isomux-tamarin}/tamarin-$TAMARIN_VERSION-maude-$MAUDE_VERSION
    if [ ! -x "$dir/tamarin-prover" ] && ! fetch_tamarin "$dir"; then
      echo "check.sh: could not fetch Tamarin $TAMARIN_VERSION and Maude $MAUDE_VERSION (or a sha256 did not match); put both on the PATH, or set TAMARIN" >&2
      exit 2
    fi
    PATH=$dir:$PATH
  fi

  if ! command -v "$tamarin" >/dev/null; then
    echo "check.sh: $tamarin not found (Tamarin 1.12 or later, with Maude 3.5)" >&2
    exit 2
  fi
  version=$("$tamarin" --version 2>&1)
  grep -m1 -oE 'tamarin-prover [0-9][0-9.]*' <<<"$version" || true

  for theory in "$@"; do
    name=$(basename "$theory")
    # "<lemma> <expect> <kind>" per lemma; expect is "-" when the comment is
    # missing, kind is exists-trace or all-traces (from the lemma header, up
    # to the formula's opening quote).
    awk '
      function done_header() {
        sub(/".*/, "", hdr)
        print l, (want == "" ? "-" : want), (hdr ~ /exists-trace/ ? "exists-trace" : "all-traces")
        inhdr = 0; want = ""
      }
      inhdr { hdr = hdr " " $0; if ($0 ~ /"/) done_header(); next }
      /^\/\/ expect: (verified|falsified)[[:space:]]*$/ { want = $3; next }
      /^\/\/ expect: verified \(stored trace\)[[:space:]]*$/ { want = "stored"; next }
      /^lemma [A-Za-z0-9_]+/ {
        l = $2; sub(/[^A-Za-z0-9_].*/, "", l)
        hdr = $0; inhdr = 1
        if ($0 ~ /"/) done_header()
        next
      }
      /^[[:space:]]*$/ { next }
      { want = "" }
    ' "$theory" > "$scratch/lemmas"
    if [ ! -s "$scratch/lemmas" ]; then
      echo "FAIL $name: no lemmas"
      bad=1
      continue
    fi
    while read -r lemma want kind; do
      out="$scratch/$lemma.out"
      start=$(date +%s)
      # A stored trace is a witness, so only an exists-trace lemma may have one.
      # The plain load checks every stored proof; only this lemma's verdict is
      # read, and every other lemma still runs with --prove.
      prove=--prove="$lemma"
      if [ "$want" = stored ]; then
        if [ "$kind" != exists-trace ]; then
          echo "FAIL $name $lemma: a stored trace needs an exists-trace lemma"
          bad=1
          continue
        fi
        prove=; want=verified
      fi
      # shellcheck disable=SC2086 # the options are words
      timeout "$timeout_s" "$tamarin" --derivcheck-timeout=0 $prove \
        "$theory" +RTS $rts -RTS > "$out" 2>&1
      code=$?
      secs=$(( $(date +%s) - start ))
      line=$(grep -E "^  $lemma \((all-traces|exists-trace)\): " "$out" | tail -1)
      got=-
      case "$line" in
        *": verified "*) got=verified ;;
        *": falsified "*) got=falsified ;;
      esac
      if grep -q "wellformedness check failed" "$out"; then got="$got+wellformedness-warning"; fi
      if [ "$want" = "-" ]; then
        echo "FAIL $name $lemma: no expect comment (got $got, ${secs}s)"
        bad=1
      elif [ "$got" != "$want" ]; then
        echo "FAIL $name $lemma: expected $want, got $got (exit $code, ${secs}s)"
        [ "$got" = "-" ] && tail -3 "$out" | sed 's/^/     /'
        bad=1
      else
        echo "ok   $name $lemma: $got $(grep -oE '[0-9]+ steps' <<<"$line"), ${secs}s"
      fi
    done < "$scratch/lemmas"
  done
}

TLA_VERSION=1.7.4
TLA_SHA256=936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88
tla_cache=${TLC_CACHE:-$HOME/.cache/isomux-tla}
jar=$tla_cache/tla2tools-$TLA_VERSION.jar
workers=${TLC_WORKERS:-4}
heap=${TLC_HEAP:-2g}
disk_mb=${TLC_DISK_MB:-20000}
logs=$tla_cache/logs

# The module of a cfg: SignInEmail*.cfg checks SignInEmail.tla,
# MadeByOwner.cfg MadeByOwner.tla, RestoredSessions.cfg RestoredSessions.tla,
# AfterSignOut.cfg AfterSignOut.tla, every other cfg SignInCore.tla.
module_of() {
  case "$1" in
    SignInEmail*) echo SignInEmail ;;
    MadeByOwner*) echo MadeByOwner ;;
    RestoredSessions*) echo RestoredSessions ;;
    AfterSignOut*) echo AfterSignOut ;;
    *) echo SignInCore ;;
  esac
}

setup_tlc() {
  command -v java >/dev/null || { echo "check.sh: java is not installed" >&2; exit 2; }
  if [ ! -f "$jar" ]; then
    mkdir -p "$tla_cache"
    curl -sSfL -o "$jar.part" \
      "https://github.com/tlaplus/tlaplus/releases/download/v$TLA_VERSION/tla2tools.jar"
    mv "$jar.part" "$jar"
  fi
  if ! echo "$TLA_SHA256  $jar" | sha256sum -c --status; then
    echo "check.sh: $jar does not match its sha256; delete it and run again" >&2
    exit 2
  fi
  mkdir -p "$logs" "$scratch/tlc"
  cp "$here"/*.tla "$scratch/tlc"/
}

# tlc <module> <cfg file> <log file>: runs TLC, echoes its exit code. A run
# whose state files pass TLC_DISK_MB is stopped.
tlc() {
  local code=0 meta="$scratch/tlc/states-$RANDOM" pid used
  (cd "$scratch/tlc" && exec java -Xmx"$heap" -XX:+UseParallelGC -Djava.io.tmpdir="$scratch/tlc" \
    -cp "$jar" tlc2.TLC -workers "$workers" -metadir "$meta" \
    -deadlock -config "$2" "$1".tla) >"$3" 2>&1 &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    used=$(du -sm "$meta" 2>/dev/null | cut -f1)
    if [ "${used:-0}" -gt "$disk_mb" ]; then
      kill "$pid" 2>/dev/null || true
      echo "check.sh: stopped, the state files passed $disk_mb MB" >>"$3"
    fi
    sleep 2
  done
  wait "$pid" || code=$?
  rm -rf "$meta"
  echo "$code"
}

summary() {
  grep -E "distinct states found|Finished in" "$1" | tail -2 | tr '\n' ' '
}

# check_model <name>: TLC must find no violation in <name>.cfg.
check_model() {
  local name=$1 log="$scratch/tlc/$1.log" code
  code=$(tlc "$(module_of "$name")" "$here/$name.cfg" "$log")
  if [ "$code" = 0 ] && grep -q "No error has been found" "$log"; then
    echo "ok    $name: $(summary "$log")"
  else
    cp "$log" "$logs/sign-in-$name.log"
    echo "FAIL  $name (TLC exit $code); trace in $logs/sign-in-$name.log"
    grep -m1 "^Error:" "$log" || true
    bad=1
  fi
}

# derive <base> <out> <property> <bugs> <watch> [<constant>=<body>...]: a cfg
# that checks only <property>, with Bugs and Watch set. <bugs> is a TLA+ set
# body ('"a","b"'); <watch> is the witness tags, space-separated. Each
# <constant>=<body> sets one more set constant of the base cfg. A claim that
# the base cfg lists as a PROPERTY stays one.
derive() {
  local set="" tag n=0 kind=INVARIANT constant
  for tag in $5; do n=$((n + 1)); set="${set:+$set, }\"$n#$tag\""; done
  grep -qE "^PROPERTY (.* )?$3( |\$)" "$here/$1.cfg" && kind=PROPERTY
  sed -e '/^INVARIANT/d' -e '/^PROPERTY/d' \
    -e "s/^    Bugs = .*/    Bugs = {$4}/" \
    -e "s/^    Watch = .*/    Watch = {$set}/" \
    "$here/$1.cfg" >"$2"
  for constant in "${@:6}"; do
    sed -i.bak "s/^    ${constant%%=*} = .*/    ${constant%%=*} = {${constant#*=}}/" "$2"
  done
  printf '%s %s\n' "$kind" "$3" >>"$2"
}

# expect <label> <module> <cfg> <property>: TLC must report <property>
# violated.
expect() {
  local label=$1 log="$scratch/tlc/$1.log" code
  code=$(tlc "$2" "$3" "$log")
  if grep -qE "(Invariant|Action property) $4 is violated" "$log"; then
    echo "ok    $label: $(grep -m1 -oE "(Invariant|Action property) $4 is violated" "$log"), as it must be"
  else
    cp "$log" "$logs/sign-in-$label.log"
    echo "FAIL  $label: TLC exit $code, $4 was not violated; log in $logs/sign-in-$label.log"
    grep -m1 "^Error:" "$log" || true
    bad=1
  fi
}

# The TLC models that hold every property (README "The TLA+ specs").
models=(SignInLinks SignInDevices SignInEmail MadeByOwner RestoredSessions
  AfterSignOut)

# <label>|<base cfg>|<tags>: a run of that model meets the tags in order
# (the witness W; grep MarkAny and Mark( in the .tla for the tags). A
# branch witness has one tag: the branch must run. An exec witness is a
# core.spthy or email.spthy exec_* lemma that moved here, with the
# conditions its tags can carry.
witnesses=(
  # Every branch of each model.
  'b-claim|SignInLinks|claim' 'b-emailSignIn|SignInLinks|emailSignIn'
  'b-mailboxSignIn|SignInLinks|mailboxSignIn' 'b-useSession|SignInLinks|useSession'
  'b-deleteUser|SignInLinks|deleteUser' 'b-evict|SignInLinks|evict'
  'b-restore|SignInLinks|restore' 'b-revoke|SignInLinks|revoke'
  'b-revokeSession|SignInLinks|revokeSession' 'b-mintOwner|SignInLinks|mintOwner'
  'b-mintSelf|SignInLinks|mintSelf' 'b-expire|SignInLinks|expire'
  'b-extend|SignInLinks|extend' 'b-acceptAnon|SignInLinks|acceptAnon'
  'b-acceptNew|SignInLinks|acceptNew' 'b-acceptSame|SignInLinks|acceptSame'
  'b-emailSignIn|SignInDevices|emailSignIn' 'b-mailboxSignIn|SignInDevices|mailboxSignIn'
  'b-useSession|SignInDevices|useSession' 'b-deleteUser|SignInDevices|deleteUser'
  'b-evict|SignInDevices|evict' 'b-restore|SignInDevices|restore'
  'b-revoke|SignInDevices|revoke' 'b-revokeSession|SignInDevices|revokeSession'
  'b-createAgent|SignInDevices|createAgent'
  'b-mintCodeSession|SignInDevices|mintCodeSession'
  'b-mintCodeAgent|SignInDevices|mintCodeAgent' 'b-expireCode|SignInDevices|expireCode'
  'b-redeemDevice|SignInDevices|redeemDevice' 'b-redeemAnon|SignInDevices|redeemAnon'
  'b-useCred|SignInDevices|useCred' 'b-revokeCred|SignInDevices|revokeCred'
  'b-setEmailFirst|SignInEmail|setEmailFirst'
  'b-setEmailSignedIn|SignInEmail|setEmailSignedIn'
  'b-removeEmail|SignInEmail|removeEmail' 'b-claim|SignInEmail|claim'
  'b-revokeSession|SignInEmail|revokeSession' 'b-mintOwner|SignInEmail|mintOwner'
  'b-wallRequest|SignInEmail|wallRequest' 'b-wallFirst|SignInEmail|wallFirst'
  'b-wallConfirmed|SignInEmail|wallConfirmed' 'b-acceptAnon|SignInEmail|acceptAnon'
  'b-acceptNew|SignInEmail|acceptNew' 'b-acceptSame|SignInEmail|acceptSame'
  'b-confirmOnly|SignInEmail|confirmOnly'
  'b-acceptCode|SignInEmail|acceptCode' 'b-restart|SignInEmail|restart'
  # core.spthy exec_* (o1 is the owner, m1 the member).
  'exec_claim|SignInLinks|useSession:claim'
  'exec_owner_link|SignInLinks|acceptBrowser:owner@m1'
  'exec_self_link|SignInLinks|mintSelf@o1:claim acceptBrowser:self@o1'
  'exec_extend_then_accept|SignInLinks|mintOwner@m1:claim expire extend:claim accept:owner@m1'
  'exec_links_per_kind|SignInLinks|mintOwner@o1:claim mintSelf@o1:claim acceptOwnerWithLaterSelf'
  'exec_restore_then_sign_in|SignInLinks|deleteUser@m1 evict@m1 restore@m1 mintOwner@m1:claim accept:owner@m1 useSession@m1'
  'exec_pair_session|SignInDevices|mintCodeSession:dev redeemDevice'
  'exec_pair_agent|SignInDevices|mintCodeAgent:dev redeemDevice'
  'exec_codes_per_store|SignInDevices|redeem:browserAfterComputer'
  # email.spthy exec_*.
  'exec_confirm_signed_out|SignInEmail|acceptBrowser:confirm'
  'exec_confirm_only|SignInEmail|confirmOnly'
  'exec_address_back_and_forth|SignInEmail|setEmail@m1:a1 setEmail@m1:a2 setEmail@m1:a1 acceptCode'
  'exec_wall_code_sign_in|SignInEmail|wallFirst acceptCode:first'
  'exec_wall_code_confirmed|SignInEmail|wallConfirmed acceptCode:signedIn'
)

# <label>:<bugs put back>:<base cfg>:<property>. Each moved claim dies by a
# defect of the server state in the model that ships.
mutants=(
  'acceptKeepsRow:"acceptKeepsRow":SignInLinks:LinkSingleUse'
  'mintKeepsOlder:"mintKeepsOlder":SignInLinks:ReplacedLinkDead'
  'mintKeepsExpired:"mintKeepsExpired":SignInLinks:ReplacedLinkDead'
  'evictKeepsSessions:"evictKeepsSessions":SignInLinks:DeletedSessionsDead'
  'restoreRevives:"restoreRevives":SignInLinks:DeletedSessionsDead'
  'evictKeepsLinks:"evictKeepsLinks":SignInLinks:DeletedLinksDead'
  'noConflictCheck:"noConflictCheck":SignInLinks:NoSessionSwap'
  'redeemKeepsCode:"redeemKeepsCode":SignInDevices:CodeSingleUse'
  'issueKeepsOlder:"issueKeepsOlder":SignInDevices:ReplacedCodeDead'
  'deleteKeepsCodes:"deleteKeepsCodes":SignInDevices:DeletedCodesDead'
  'deleteKeepsCreds:"deleteKeepsCreds":SignInDevices:DeletedDevicesDead'
  'redeemBindsOther:"redeemBindsOther":SignInDevices:PairingBindsMinter'
  'deviceBindsOther:"redeemBindsOther":SignInDevices:HonestDevicePaired'
  'agentMintsAny:"agentMintsAny":SignInDevices:AgentMintsForManager'
  'acceptKeepsRow:"acceptKeepsRow":SignInEmail:LinkSingleUse'
  'confirmOnlyKeepsRow:"confirmOnlyKeepsRow":SignInEmail:ConfirmSingleUse'
  'mintKeepsOlder:"mintKeepsOlder":SignInEmail:ReplacedLinkDead'
  'changeKeepsRows:"changeKeepsRows":SignInEmail:AddressChangeKillsLinks'
  'acceptIgnoresAddress:"changeKeepsRows","acceptIgnoresAddress":SignInEmail:AddressBound'
  'confirmOtherAddress:"changeKeepsRows","confirmOnlyIgnoresAddress":SignInEmail:ConfirmCurrentAddress'
  'setEmailKeepsConfirmed:"setEmailKeepsConfirmed":SignInEmail:EmailLinkMatchable'
  'codeIgnoresUsable:"codeIgnoresUsable":SignInEmail:EmailLinkMatchable'
  'linkAcceptsWallRow:"linkAcceptsWallRow":SignInEmail:WallRowCodeOnly'
  'ownerLinkBound:"ownerLinkBound":SignInEmail:ConfirmNeedsMailbox'
  'noConflictCheck:"noConflictCheck":SignInEmail:NoSessionSwap'
  'confirmMakesSession:"confirmMakesSession":SignInEmail:ConfirmOnlyInSignedIn'
  'codeKeepsRow:"codeKeepsRow":SignInEmail:LinkSingleUse'
  'codeIgnoresAddress:"changeKeepsRows","codeIgnoresAddress":SignInEmail:AddressBound'
  'codeNoConflictCheck:"codeNoConflictCheck":SignInEmail:NoSessionSwap'
  'codeIgnoresPending:"codeIgnoresPending":SignInEmail:CodeInAskingBrowser'
  'restartKeepsBinding:"restartKeepsBinding":SignInEmail:CodeEndsAtRestart'
  # In MadeByOwner a tag names the guard that is left out (dropAll: an event
  # drops the links of everyone). The rule at the use hides mintRole alone.
  'dropAll:"dropAll":MadeByOwner:OthersStay'
  'dropLinks:"dropLinks":MadeByOwner:LinksEnded'
  'endMove:"endMove":MadeByOwner:MoveEnded'
  'makerRule:"makerRule":MadeByOwner:LinksEnded'
  'moveRule:"moveRule":MadeByOwner:MoveEnded'
  'mintSession:"mintSession":MadeByOwner:LinksEnded'
  'mintRole:"mintRole","makerRule":MadeByOwner:LinksEnded'
  'codeAgain:"codeAgain":MadeByOwner:MoveEnded'
  'reportLinks:"report":MadeByOwner:LinksEnded'
  'reportMove:"report":MadeByOwner:MoveEnded'
  'promoteEndsLinks:"promoteEnds":MadeByOwner:LinksEnded'
  'promoteEndsMove:"promoteEnds":MadeByOwner:MoveEnded'
  'restoreDrops:"restoreDrops":MadeByOwner:LinksEnded'
  'removeThrows:"removeThrows":MadeByOwner:MoveEnded'
  'extendMaker:"extendMaker":MadeByOwner:LinksEnded'
  # In RestoredSessions too. always: the restore writes the file only when it
  # ended a session or saveEnds has its mark.
  'ends:"ends":RestoredSessions:OldSessionsDead'
  'always:"always":RestoredSessions:OldSessionsDead'
  'refuses:"refuses":RestoredSessions:OldSessionsDead'
  # In AfterSignOut too. The second end of the runs hides offToo alone. The
  # guards that each way has are in way_mutants.
  'filesFirst:"filesFirst":AfterSignOut:WaysEnded'
  'cleanupGen:"cleanupGen":AfterSignOut:NewStays'
  'endRun:"endRun":AfterSignOut:RunEnded'
  'endAtPass:"endAtPass":AfterSignOut:RunEnded'
  'offToo:"offToo","endAtPass":AfterSignOut:RunEnded'
)

# AfterSignOut with one guard left out, for each way alone: the sign-out ends
# the way, a connect from before it does not land, a failed write is reported.
way_mutants=(end inFlight report)

# The witnesses of MadeByOwner, RestoredSessions and AfterSignOut: states that
# the shipped model must reach, each an invariant W_* that TLC must report as
# violated.
owner_witnesses=(W_OtherAfterEvent W_StaleRow W_StaleMove W_NewLinkAfterReturn
  W_NewMoveAfterReturn W_RestoreBeforeTail)
restored_witnesses=(W_BackInMemory W_NoMark W_Refused W_NewSession
  W_RestoreFirst)
sign_out_witnesses=(W_NewConnection W_StaleConnect W_LinkWhileEnding
  W_FailedWrite W_RunAtClose)

# MadeByOwner with every guard left out: each event alone, for the links and
# for the move, must reach the violation.
no_guards='"dropLinks","endMove","makerRule","moveRule","mintSession","mintRole","codeAgain","report","promoteEnds","restoreDrops","removeThrows","extendMaker"'

run_tlc_all() {
  local entry base w label bugs prop event part way
  for name in "${models[@]}"; do check_model "$name"; done
  for entry in "${witnesses[@]}"; do
    IFS='|' read -r label base w <<<"$entry"
    derive "$base" "$scratch/tlc/$base-W-$label.cfg" W "" "$w"
    expect "$base-W-$label" "$(module_of "$base")" "$scratch/tlc/$base-W-$label.cfg" W
  done
  for entry in "${mutants[@]}"; do
    IFS=: read -r label bugs base prop <<<"$entry"
    derive "$base" "$scratch/tlc/$base-$label.cfg" "$prop" "$bugs" ""
    expect "$base-$label" "$(module_of "$base")" "$scratch/tlc/$base-$label.cfg" "$prop"
  done
  base=RestoredSessions
  for w in "${restored_witnesses[@]}"; do
    derive "$base" "$scratch/tlc/$base-$w.cfg" "$w" "" ""
    expect "$base-$w" "$base" "$scratch/tlc/$base-$w.cfg" "$w"
  done
  base=AfterSignOut
  for w in "${sign_out_witnesses[@]}"; do
    derive "$base" "$scratch/tlc/$base-$w.cfg" "$w" "" ""
    expect "$base-$w" "$base" "$scratch/tlc/$base-$w.cfg" "$w"
  done
  for bugs in "${way_mutants[@]}"; do
    for way in push bot wa; do
      label=$base-$bugs-$way
      derive "$base" "$scratch/tlc/$label.cfg" WaysEnded "\"$bugs\"" "" "Ways=\"$way\""
      expect "$label" "$base" "$scratch/tlc/$label.cfg" WaysEnded
    done
  done
  base=MadeByOwner
  for w in "${owner_witnesses[@]}"; do
    derive "$base" "$scratch/tlc/$base-$w.cfg" "$w" "" ""
    expect "$base-$w" "$base" "$scratch/tlc/$base-$w.cfg" "$w"
  done
  for event in remove demote revoke; do
    for part in links move; do
      prop=LinksEnded
      [ "$part" = move ] && prop=MoveEnded
      label=$base-noGuards-$event-$part
      derive "$base" "$scratch/tlc/$label.cfg" "$prop" "$no_guards" "" "Events=\"$event\"" "Parts=\"$part\""
      expect "$label" "$base" "$scratch/tlc/$label.cfg" "$prop"
    done
  done
}

bad=0
theories=() names=()
for arg in "$@"; do
  case "$arg" in *.spthy) theories+=("$arg") ;; tlc) ;; *) names+=("$arg") ;; esac
done
if [ $# -eq 0 ]; then
  run_tamarin "$here"/*.spthy
  setup_tlc
  run_tlc_all
else
  [ ${#theories[@]} -gt 0 ] && run_tamarin "${theories[@]}"
  if [[ " $* " == *" tlc "* ]]; then
    setup_tlc
    run_tlc_all
  elif [ ${#names[@]} -gt 0 ]; then
    setup_tlc
    for name in "${names[@]}"; do check_model "$name"; done
  fi
fi
exit $bad
