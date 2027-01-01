#!/usr/bin/env bash
# Model-check a change of host (formal/host-change/README.md).
#
#   formal/host-change/check.sh             every .cfg of this folder
#   formal/host-change/check.sh Move         one model (a .cfg name here)
#
# A model whose .cfg has a line `\* EXPECT <invariant>` passes only when TLC
# breaks that rule: a check of the code taken out (bug-), or a
# state that must be reached (W_). Any other model passes when TLC finds
# no violation. configs.py writes the .cfg files.
#
# Needs java 11 or newer. Fetches tla2tools.jar once into the cache folder and
# checks its sha256. Env: TLC_WORKERS (default 4), TLC_HEAP (default 2g),
# TLC_CACHE (default ~/.cache/isomux-tla). The log of each failed run stays in
# $TLC_CACHE/logs.
set -euo pipefail

TLA_VERSION=1.7.4
TLA_SHA256=936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88
here=$(cd "$(dirname "$0")" && pwd)
cache=${TLC_CACHE:-$HOME/.cache/isomux-tla}
jar=$cache/tla2tools-$TLA_VERSION.jar
workers=${TLC_WORKERS:-4}
heap=${TLC_HEAP:-2g}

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

# tlc <cfg file> <log file>: runs TLC, echoes its exit code. Deadlock
# checking is off: the model checks safety only, and a behaviour that has
# spent its root commands may stop.
tlc() {
  local code=0
  (cd "$work" && java -Xmx"$heap" -XX:+UseParallelGC -Djava.io.tmpdir="$work" \
    -cp "$jar" tlc2.TLC -deadlock -workers "$workers" -metadir "$work/states-$RANDOM" \
    -config "$1" MC.tla) >"$2" 2>&1 || code=$?
  rm -rf "$work"/states-*
  echo "$code"
}

logs=$cache/logs
mkdir -p "$logs"

summary() {
  grep -E "distinct states found|Finished in" "$1" | tail -2 | tr '\n' ' '
}

failed=0

# check <cfg name>
check() {
  local name=$1 log="$work/$1.log" code expect
  [ -f "$here/$name.cfg" ] || { echo "check.sh: no model $name" >&2; exit 2; }
  expect=$(sed -n 's/^\\\* EXPECT \([A-Za-z_]*\)$/\1/p' "$here/$name.cfg")
  code=$(tlc "$here/$name.cfg" "$log")
  if [ -z "$expect" ]; then
    if [ "$code" = 0 ] && grep -q "No error has been found" "$log"; then
      echo "ok    $name: $(summary "$log")"
      return
    fi
    echo "FAIL  $name (TLC exit $code); trace in $logs/$name.log"
    grep -m1 -E "^Error:" "$log" || true
  else
    if [ "$code" = 12 ] && grep -q "^Error: Invariant $expect is violated" "$log"; then
      echo "ok    $name: breaks $expect, as expected ($(grep -c '^State [0-9]*:' "$log") states)"
      cp "$log" "$logs/$name.log"
      return
    fi
    echo "FAIL  $name: expected TLC to break $expect, got exit $code; log in $logs/$name.log"
    grep -m1 -E "^Error:" "$log" || true
  fi
  cp "$log" "$logs/$name.log"
  failed=1
}

if [ $# -gt 0 ]; then
  for name in "$@"; do check "$name"; done
else
  for cfg in "$here"/*.cfg; do check "$(basename "$cfg" .cfg)"; done
fi
exit $failed
