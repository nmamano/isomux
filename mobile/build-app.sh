#!/bin/sh
# From a clean checkout to a native project that holds the app's own page:
#   sh mobile/build-app.sh android|ios [--test]
# --test: the test build, which also opens http offices.
set -eu
cd "$(dirname "$0")/.."
bun install --frozen-lockfile
cd mobile
bun install --frozen-lockfile
bun build.ts ${2:+"$2"}
bun run cap sync "$1"
