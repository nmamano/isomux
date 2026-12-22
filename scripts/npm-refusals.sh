#!/usr/bin/env bash
# Reads a log on stdin and prints one line when the npm registry refused
# bun's requests for 3 or more different packages: then the registry or the
# network is the cause, not a pin. Prints nothing otherwise. Used by
# scripts/install-smoke/run.sh and the container stage of scripts/ci.ts.
#
# bun prints a refusal as
#   error: GET https://registry.npmjs.org/@types/node/-/node-25.5.0.tgz - 403
# and as "warn:" for an optional package, which it survives: not counted. A
# refusal is a 403, 408, 429 or 5xx. Any other 4xx on such a line is a wrong
# pin, and then nothing is printed. Packages count, not lines: BuildKit prints
# the end of a failed step twice.
set -euo pipefail
awk '
  match($0, /error: GET https:\/\/registry\.npmjs\.org\/[^ ]+ - [0-9][0-9][0-9]/) {
    line = substr($0, RSTART, RLENGTH)
    status = substr(line, length(line) - 2)
    if (status !~ /^(403|408|429|5..)$/) {
      if (status ~ /^4/) pin = 1
      next
    }
    name = line
    sub(/^error: GET https:\/\/registry\.npmjs\.org\//, "", name)
    sub(/ - [0-9]+$/, "", name)
    sub(/\/-\/.*$/, "", name)
    gsub(/%2[fF]/, "/", name)
    if (!(name in seen)) { seen[name] = 1; count++ }
    if (first == "") first = status
  }
  END {
    if (count >= 3 && !pin) print "registry.npmjs.org refused many packages, HTTP " first
  }
'
