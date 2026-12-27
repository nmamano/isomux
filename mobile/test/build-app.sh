#!/bin/sh
# From a clean checkout to a native project that holds the app's own page, in
# the test build, which also opens http offices:
#   sh mobile/test/build-app.sh android|ios
set -eu
cd "$(dirname "$0")/../.."
bun install --frozen-lockfile
cd mobile
bun install --frozen-lockfile
bun build.ts --test
bun run cap sync "$1"
