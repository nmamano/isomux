#!/usr/bin/env bash
# The whole check of this folder (README.md): the tests that CI runs, then TLC
# on the same models in TLA+.
#
# Needs bun, the repository's dependencies, and java 11 or newer.
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
command -v bun >/dev/null || { echo "check.sh: bun is not installed" >&2; exit 2; }
[ -d "$root/node_modules" ] || { echo "check.sh: run bun install first" >&2; exit 2; }
cd "$root"
bun test ./formal/company-sign-in ./server/company-sign-in/rules.test.ts
bash formal/company-sign-in/tla/check.sh
