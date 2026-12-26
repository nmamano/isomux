#!/usr/bin/env bash
# The whole check of this folder, the same tests that CI runs: every
# configuration, planted bug and reachable state (README.md).
#
# Needs bun and the repository's dependencies.
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
command -v bun >/dev/null || { echo "check.sh: bun is not installed" >&2; exit 2; }
[ -d "$root/node_modules" ] || { echo "check.sh: run bun install first" >&2; exit 2; }
cd "$root"
bun test ./formal/company-sign-in ./server/company-sign-in/rules.test.ts
