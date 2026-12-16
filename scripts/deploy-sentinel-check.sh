#!/usr/bin/env bash
# The deploy sentinel check: the fixes that must be in the tree the office
# serves from, and the ones a merge dropped once.
#
#   scripts/deploy-sentinel-check.sh [TREE]
#
# TREE is the checkout to check (default: this repo). A sentinel is a commit
# that must be an ancestor of the tree's HEAD, plus a witness: a marker that
# must be in the tree's files. Both matter, and the witness is what catches
# the silent drop. A merge can keep a commit in the history and take the other
# side's file, and a checkout can move the tree to a line that never carried
# the fix at all - on 2026-12-10 00:54 the tree was checked out to e13fb86b69
# and seven fixes from the deployed/2026-12-09 line were gone with it, with
# nothing saying so. The office then ran for days without them (6 turns died
# with ECONNRESET on 2026-12-15). Ancestry alone does not prove that a fix
# is live: the witness does.
#
# Exit codes:
#   0  every required sentinel is in the tree. The known-dropped fixes are
#      named with the ref each last lived on: a restore is pending for them.
#   1  a required sentinel is missing. Each is named with what it fixes and
#      the ref it last lived on, so the fix can be cherry-picked back.
#
# The manifest is in this file. Add a sentinel when a fix ships:
#   sha|what it fixes|witness file|witness needle
# A sentinel that goes missing is restored, never deleted from the list: that
# is the whole point of the check.

set -uo pipefail

usage() {
  echo "Usage: scripts/deploy-sentinel-check.sh [TREE]" >&2
  exit 2
}

[[ $# -le 1 ]] || usage

# The fixes that must be in the tree. The sha is the commit that carries the
# fix in the deployed history (ours, or upstream's when upstream took the fix
# over); the witness is the marker that proves the fix is in the files.
REQUIRED=(
  "336a313e8|a turn survives the office replacing its engine (both event-stream paths)|server/backends/opencode/transport.ts|awaitReplacement"
  "e0963f366|a torn log line costs one entry, not the agent's transcript|server/persistence.ts|logEntriesInLine"
  "8763b5947|the MCP ask step schema (28 kinds, loose object); dropped once as 42071af33|server/mcp-endpoint.ts|ASK_STEP"
  "37a4668fd|the backup counts folder generations, not archives; dropped once as 91be1adb4|server/backup.ts|kind === \"folder\""
  "49bc75d18|the backup's pre-run headroom scales with the last generation; dropped once as d45f596f3|server/backup.ts|HEADROOM_GROWTH"
  "49bc75d18|the flush's pre-session waits are bounded; dropped once as 2c5919d7c|server/agent-manager.ts|PRE_SESSION_WAIT_MS"
  "68e7936f9|one paid-lane move on a refused request; dropped once as 2c5919d7c|shared/opencode-model.ts|openCodePaidFallback"
)

# Fixes that were in a deploy and are not in the tree now. They are named
# with the ref each last lived on, and they do not fail the check: the house
# knows, and a restore is pending. A witness that is back means the fix was
# restored - move the entry to REQUIRED.
KNOWN_DROPPED=(
)

tree=${1:-}
if [[ -z $tree ]]; then
  tree=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
fi
[[ -d $tree ]] || {
  echo "no such tree: $tree" >&2
  exit 2
}
cd "$tree" || exit 2
git rev-parse --git-dir >/dev/null 2>&1 || {
  echo "not a git tree: $tree" >&2
  exit 2
}

# The refs that hold a commit: where a fix last lived.
refs_holding() {
  local sha=$1 refs
  refs=$(git for-each-ref --contains "$sha" --format='%(refname:short)' 2>/dev/null |
    paste -sd, -)
  if [[ -n $refs ]]; then
    echo "$refs"
    return
  fi
  if git reflog --all 2>/dev/null | grep -qF "$sha"; then
    echo "the reflog only (no ref holds it)"
    return
  fi
  echo "no ref holds it (it may live only in a dangling object)"
}

echo "deploy sentinel check: $tree @ $(git rev-parse --short HEAD 2>/dev/null)"

missing=0
echo "required sentinels:"
for entry in "${REQUIRED[@]}"; do
  IFS='|' read -r sha what file needle <<<"$entry"
  ancestry=yes
  witness=yes
  git merge-base --is-ancestor "$sha" HEAD 2>/dev/null || ancestry=no
  grep -qF -- "$needle" "$file" 2>/dev/null || witness=no
  if [[ $ancestry == yes && $witness == yes ]]; then
    printf '  ok       %s  %s\n' "$sha" "$what"
    continue
  fi
  missing=1
  printf '  MISSING  %s  %s\n' "$sha" "$what"
  printf '             commit an ancestor of HEAD: %s   witness in %s: %s\n' \
    "$ancestry" "$file" "$witness"
  printf '             last lived on: %s\n' "$(refs_holding "$sha")"
done

echo "known-dropped fixes (a restore is pending; a witness that is back means it was restored):"
if [[ ${#KNOWN_DROPPED[@]} -eq 0 ]]; then echo "  (none: every fix that was dropped once is back)"; fi
for entry in "${KNOWN_DROPPED[@]}"; do
  IFS='|' read -r sha what file needle <<<"$entry"
  if grep -qF -- "$needle" "$file" 2>/dev/null; then
    printf '  BACK     %s  %s  (the witness is back: move it to required)\n' \
      "$sha" "$what"
    continue
  fi
  printf '  dropped  %s  %s\n' "$sha" "$what"
  printf '             witness in %s: absent   last lived on: %s\n' \
    "$file" "$(refs_holding "$sha")"
done

if [[ $missing -ne 0 ]]; then
  echo "FAIL: a required sentinel is missing from the deployed tree."
  exit 1
fi
echo "PASS: every required sentinel is in the deployed tree."
exit 0
