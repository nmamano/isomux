#!/usr/bin/env bash
# Proves every lemma of the sign-in model (README.md) with Tamarin and
# compares each verdict with the one its "// expect:" comment names.
#
#   formal/sign-in/check.sh [<theory.spthy>...]   default: every .spthy here
#
# Each lemma needs a comment line "// expect: verified" or "// expect:
# falsified" right above it, in Tamarin's words: for an exists-trace lemma,
# verified means a trace was found. A lemma with no expect comment, no verdict
# (time-out, memory, a Tamarin error) or a wellformedness warning fails the
# run. Exit 0 only when every lemma matches.
#
# "// expect: verified (stored trace)" marks an exists-trace lemma whose
# trace is stored as a proof under it: the prover's own search does not
# find it. Tamarin checks the stored steps on a plain load (no --prove,
# which would try to close the other cases and not end).
#
# "// expect: open (timeout)" marks a lemma Tamarin does not decide within
# LEMMA_TIMEOUT: the run passes only when it times out with no verdict
# (exit 124). A verdict fails the run, so the comment and README.md change
# with it. Lemmas that reuse an open lemma are proved only under it
# (README.md, "Not proved").
#
# Environment: TAMARIN (default tamarin-prover on PATH, with maude),
# LEMMA_TIMEOUT seconds per lemma (default 600), TAMARIN_RTS (default
# "-N8 -M6g": threads and a heap cap; the prover can take all memory).
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
tamarin=${TAMARIN:-tamarin-prover}
timeout_s=${LEMMA_TIMEOUT:-600}
rts=${TAMARIN_RTS:--N8 -M6g}

if ! command -v "$tamarin" >/dev/null; then
  echo "check.sh: $tamarin not found (Tamarin 1.12 or later, with Maude 3.5)" >&2
  exit 2
fi
version=$("$tamarin" --version 2>&1)
grep -m1 -oE 'tamarin-prover [0-9][0-9.]*' <<<"$version" || true

if [ $# -eq 0 ]; then set -- "$here"/*.spthy; fi
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT

bad=0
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
    /^\/\/ expect: open \(timeout\)[[:space:]]*$/ { want = "open"; next }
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
    # shellcheck disable=SC2086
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
    if [ "$want" = open ]; then
      if [ "$code" -eq 124 ] && [ "$got" = "-" ]; then
        echo "ok   $name $lemma: open (no verdict in ${timeout_s}s, as expected)"
      else
        echo "FAIL $name $lemma: expected open (a time-out), got $got (exit $code, ${secs}s)"
        bad=1
      fi
    elif [ "$want" = "-" ]; then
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
exit $bad
