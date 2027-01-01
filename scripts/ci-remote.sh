#!/usr/bin/env bash
# Runs the CI gate (`bun run ci`) for one commit on a remote Linux machine, so
# a busy dev box does not run it. Exit 0 is green; any other code is red.
#
#   bun run ci:remote [<rev>]       one commit (default HEAD)
#   scripts/ci-remote.sh --pre-push  what .githooks/pre-push runs
#   bash scripts/ci-remote.sh --gate [--wait <minutes>] [<path>...]  a lane's gates
#
# The target is the clone's git config key isomux.ciRemote (user@host), set
# with `git config isomux.ciRemote user@host`: never committed, and shared by
# every worktree of the clone. Unset, both CI entry points run `bun run ci`
# here, in place, except that the hook skips it off Linux: the suite passes
# only on Linux, and GitHub runs it on every pull request.
#
# Set, the commit goes to the remote by `git push` over ssh, and this file is
# piped to the remote shell to run it there (--remote below). The remote half
# exits 0 for a green run and 1 for a red one. Any other code, ssh's own 255
# included, means the remote could not run the suite: the script says why and
# tries again every CI_RETRY_EVERY seconds, for CI_RETRY_FOR seconds from that
# first failure, and then runs the suite here. A red from the remote is never
# retried and never falls back. A push that fails gets one repair of the
# remote's cache (--repair below) and one more try.
#
# Each run tees its output to a log under ${TMPDIR:-/tmp} and prints the path
# first. A green run deletes its log; a red run keeps it.
#
# Each CI run (not --gate) also appends one JSON line to the clone's CI run
# history, <git common dir>/isomux-ci-history.jsonl, through the
# scripts/ci-history.ts next to this file: the sha, start, wall time, where
# it ran, the verdict and cause, and ci.ts's per-stage record. Lines older
# than 60 days are pruned. `bun scripts/ci-history.ts report` sums it up.
#
# --gate runs these steps for the committed HEAD of this checkout on the same
# remote, one after the other: `bun run typecheck`, ESLint on the source files
# the diff since main touches, `bun run shellcheck` when it touches a shell
# script, `bun run build:ui`, `bun run build:demo`, `bun test` on the tests
# that scripts/gate-tests.ts selects from the diff plus the paths given, the
# control-plane tests among them on a Postgres of their own, and `bun run
# ci:web` when the diff can break control-plane/web. A red step stops no other
# step, except that a red build:ui stops `bun test`. Before it sends anything,
# it runs scripts/reference-headroom.ts and scripts/prompt-headroom.ts here:
# an agent reference page or a rendered system prompt over 90% of its cap that
# the diff makes grow gives exit 1, whatever the remote says. So does a hit of
# scripts/private-names.ts. It also runs scripts/file-size-headroom.ts, which
# only prints a ⚠ line for each code file the diff makes grow to 80% of
# ESLint's max-lines limit or more. Both entry points run these checks here on
# the commit, never in the remote half (the deny list is a gitignored file of
# this clone); a CI run measures the headroom from the merge base with main,
# or with origin/main for a commit already on main, and is red before the
# remote on a hit.
# A gate also names each formal model that copies code the diff changed
# (formal/sources.ts since), in ⚠ lines near the end of the log. No line means
# none; a check that could not run says so. It changes no verdict.
# When no test step was red, the remote half ends with scripts/test-cost.ts: the
# test time that the diff's own test files add to CI's bun test stage, against
# the times that the last green CI run left there. It changes no verdict.
# It writes no file here: the caller redirects its output. The first line is
# the commit's sha and the last is exit=<n>: 0 green, 1 red, 2 refused (nothing
# was sent), 3 no verdict. A step stopped by a signal or out of memory gives 3,
# unless another step is red. A red bun test marked "ran during a box stall"
# (scripts/gate-bun-test.ts) can be the box's fault or the commit's: run the
# gate once more, and the second verdict counts.
#
# A gate waits for one of the remote's slots, and for a CI run there to end, up
# to GATE_WAIT seconds; --wait <minutes> (0 to 120) changes that. The run
# itself, at most GATE_RUN_LIMIT, comes on top: give the caller's own time
# limit room for both. With no slot in that time it exits 3 and says to run the
# gate again: a busy remote is no reason to run the steps here. A waiting gate
# whose caller is gone leaves the line. With no target, or when the remote
# cannot run it, it exits 3 and the steps run here by hand. When its ssh
# session ends with no exit status (a dropped connection), it waits up to
# CI_RETRY_FOR seconds for the remote to answer and runs the gates there once
# more, with a new wait for a slot. Each path must be tracked at HEAD. A path
# under control-plane/ stands for the test files in it; a path that holds
# control-plane/ and more is refused. A selector that fails refuses.
#
# The remote needs git, curl, unzip, flock, jq, a working `docker compose`,
# a user systemd manager, a writable /dev/shm, for CI cargo (Rust) in PATH or
# ~/.cargo/bin, and for a gate's control-plane tests bwrap (bubblewrap) that may
# make a user namespace; it needs no sudo. It keeps
# ~/.cache/isomux-ci-remote: a bare repo, the pinned node, bun, Caddy, Postgres,
# Cedar CLI and cvc5, the bun package cache, and the test times of the last
# green CI run (file-times). A run's checkout and HOME live in runs/<id>
# there, and its TMPDIR and database in /dev/shm, in memory; all are deleted
# when the run ends. The container stage removes its image but leaves Docker
# build cache in the daemon, which BuildKit's garbage collection bounds.
set -uo pipefail

NODE_VERSION=v24.22.1
NODE_SHA256=eb6728e77c576a35162c122c45ccadf224d89ff00abc8dae46cc2897c6002d7c
BUN_VERSION=1.5.0
BUN_SHA256=a88270d43012c3dd0bf41f1977af753851c383b179c889ae1dba822c43533b8e
PG_VERSION=18.4.0-beta.17
# The Caddy that deploy/install.sh installs (its CADDY_VERSION), for the tests
# of the page it shows while the office is down. The checksum is SHA-512, from
# the release's checksums file. .github/workflows/build.yml has the same pins.
CADDY_VERSION=2.11.7
CADDY_SHA512=a7a433a1b133efc3c8d10eb0b99d52a24b5ef5c322dc77f5282182b1c0402139ab83f3a99f0c52409df77d20123fb0b523edad8a66d8f5e49136197bf61ef0e7
# The policy proofs stage (scripts/policy-proofs.ts, task 00d83732): the Cedar
# CLI with its analysis, built from crates.io with the remote's cargo (cargo
# checks each crate against the registry's checksum), and cvc5.
CEDAR_VERSION=4.16.0
CVC5_VERSION=1.4.2
CVC5_SHA256=7eb18f8c814c36a46c5a7d003983e9cfbc4b0a9828d6dd596239291bd4cc61d8
# The control-plane suite's Postgres port, a constant in control-plane/testing/pg.ts.
PG_PORT=5433
RUN_LIMIT=30m
# CI's install smoke stage labels its Docker containers, volumes and box image
# with this (SMOKE_DOCKER_LABEL in scripts/install-smoke/run.sh). They belong
# to the Docker daemon, so a run killed before run.sh's own cleanup leaves
# them running; the remote half removes what carries the label at the start
# and the end of each run. One CI run holds the lock at a time, and a run of
# run.sh started by hand carries no label.
SMOKE_LABEL=isomux-ci-remote=1
# Seconds to keep trying the remote after its first no-verdict (for a gate,
# after a lost connection), and the pause between tries: long enough for a
# remote that crashed to come back (the WSL remote used here restarts within
# one 5-minute keepalive cycle plus its boot, 2026-10-23).
CI_RETRY_FOR=360
CI_RETRY_EVERY=30
REMOTE_ROOT=.cache/isomux-ci-remote
SSH_OPTS=(-o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=4)
# Gate runs at once on the remote. One peaks at about 4 GiB, in its bun test
# step (task 2f5db5ea).
GATE_SLOTS=3
# The slots after this many start only with GATE_MIN_AVAILABLE_GIB of memory
# available (MemAvailable): the gate's 4 GiB and room for a CI run beside it.
# A CI run whose lint has no threads peaks at about 8 GiB (task 2f5db5ea); lint
# takes threads only when they fit (scripts/lint.ts). Gates that start together,
# as after a CI run that held them all, read the memory before any uses it.
GATE_FREE_SLOTS=2
GATE_MIN_AVAILABLE_GIB=13
# Seconds a gate run waits for a slot and for a CI run to end, together.
# --gate --wait <minutes> changes it.
GATE_WAIT=1800
# A waiting gate prints a line this often (seconds). When the line cannot be
# written, its caller is gone, and it stops waiting.
GATE_NOTE_EVERY=60
# A waiting gate looks for a free slot this often (seconds).
GATE_POLL_EVERY=2
# Seconds between a waited gate's last two lines: time for ssh to see that the
# caller is gone.
GATE_WRITE_GAP=1
# More than twice the longest run seen: 1,000 test files, all control-plane tests
# and ci:web took 13 minutes beside two other such gates and CI runs.
GATE_RUN_LIMIT=30m
# The size of the control-plane step's TMPDIR, a tmpfs of its own that holds
# its database.
GATE_CP_TMP_MIB=1024
# The longest remote command. ssh sends it as one argument, and Linux limits
# one argument to 128 KiB.
GATE_COMMAND_MAX=120000
# Bun's rule for a test file, as TEST_FILE in scripts/test-shards.ts.
TEST_FILE_RE='(\.test|_test|\.spec|_spec)\.(ts|tsx|js|jsx|mjs|cjs|mts|cts)$'
NULL_SHA=0000000000000000000000000000000000000000

# --- local half ------------------------------------------------------------

run_here() {
  local log=$1 status from
  echo "→ bun run ci (the exact GitHub gate)"
  echo "  full output: $log"
  from=$(wc -c 2>/dev/null <"$log" || echo 0)
  bun run ci 2>&1 | tee -a "$log"
  status=${PIPESTATUS[0]}
  record_run "$log" "$from" here "$status" "$(tests_exactly "$REC_SHA")"
  if [[ $status -eq 0 ]]; then
    rm -f -- "$log"
  else
    echo "✗ bun run ci failed (exit $status). Full output: $log"
  fi
  return "$status"
}

# The CI run history (scripts/ci-history.ts): what record_run needs besides
# its arguments. REC_ENTRY is set once per invocation; one_commit and the
# no-target run set the rest.
REC_ENTRY=ci:remote
REC_SHA=""
REC_T0=0
REC_RETRIES=()

# 1 when the checkout runs exactly <sha>: HEAD is <sha> and no tracked file
# differs from it. A run here tests the working tree, not the commit.
tests_exactly() {
  [[ $(git rev-parse --verify --quiet HEAD 2>/dev/null) == "$1" ]] &&
    git diff --quiet "$1" -- 2>/dev/null && echo 1 || echo 0
}

# Appends one line to the CI run history: the log from byte <from> on is
# the final attempt. Best effort: a failure prints one line on stderr and
# never changes the run's exit code or stdout. The writer is the one next to
# this script, so the two always match.
record_run() {
  local log=$1 from=$2 host=$3 status=$4 exact=$5 writer retry out
  writer="$(dirname "${BASH_SOURCE[0]}")/ci-history.ts"
  local args=(append --sha "$REC_SHA" --entry "$REC_ENTRY" --host "$host"
    --start "$REC_T0" --exit "$status" --log "$log" --from "$from" --exact "$exact")
  for retry in ${REC_RETRIES[@]+"${REC_RETRIES[@]}"}; do args+=(--retry "$retry"); done
  if [[ ! -f $writer ]]; then
    echo "! CI history not written: $writer is missing" >&2
    return 0
  fi
  out=$(bun "$writer" "${args[@]}" 2>&1) ||
    echo "! CI history not written: $(last_line "$out")" >&2
  return 0
}

# The checkout's private-names check (scripts/private-names.ts, at <checker>) on <sha>,
# run here: the deny list is a gitignored file of this clone, and the remote
# has none. Returns the check's exit code: 0 clean or no list, 1 a hit, 2 git
# failed. A checkout without the checker passes.
private_names() {
  local checker=$1 sha=$2
  [[ -f $checker ]] || return 0
  bun "$checker" "$sha"
}

# The checkout's headroom checks (scripts/reference-headroom.ts, task
# f3858003, and scripts/prompt-headroom.ts, task 3886eae4) from <base> to
# <head>, run here: an agent reference page or a rendered system prompt over
# 90% of its cap must not grow. Both run, so the worker sees every cut to
# make. scripts/file-size-headroom.ts (task 7c822650) runs with them and only
# warns: it exits 0 with its ⚠ lines. Returns 0 green, 1 a check is red, 2 a
# check could not run (a missing script included).
headroom_checks() {
  local top=$1 base=$2 head=$3 check script out status red=0
  for check in reference-headroom prompt-headroom file-size-headroom; do
    script=$top/scripts/$check.ts
    if [[ ! -f $script ]]; then
      echo "✗ $script is missing: the headroom cannot be checked"
      return 2
    fi
    out=$(cd "$top" && bun "$script" "$base" "$head" 2>&1)
    status=$?
    [[ -z $out ]] || echo "$out"
    case $status in
      0) ;;
      1) red=1 ;;
      *)
        echo "✗ the $check check failed (exit $status)"
        return 2
        ;;
    esac
  done
  return "$red"
}

# The headroom checks for one CI commit (task f0a2e8c3), so a merge holds the
# gate's headroom whatever its worker ran. The base is the merge base with
# main; for a commit already on main (a push), the merge base with
# origin/main. Returns as headroom_checks, or 0 when there is no base to
# compare with.
ci_headroom() {
  local sha=$1 top ref base=""
  top=$(git rev-parse --show-toplevel) || return 2
  for ref in main origin/main; do
    base=$(git merge-base "$ref" "$sha" 2>/dev/null) || base=""
    [[ -n $base && $base != "$sha" ]] && break
    base=""
  done
  if [[ -z $base ]]; then
    echo "→ headroom: no main or origin/main to compare ${sha:0:8} with, not checked"
    return 0
  fi
  echo "→ headroom from ${base:0:8} to ${sha:0:8}"
  headroom_checks "$top" "$base" "$sha"
}

# Sends one commit to the remote's bare repo as <ref>. Transport output goes
# to stdout. A failed push gets one repair of the remote's cache and one more
# try: a crash of the remote can leave empty object files and refs to them,
# and every later push then fails. Returns 0, or 255 when the commit is not
# there. When the second push fails, PUSH_ERROR holds git's first error line.
push_commit() {
  local sha=$1 ref=$2 out
  local push=(git push -q --no-verify "$TARGET:$REMOTE_ROOT/repo.git" "$sha:$ref")
  PUSH_ERROR=""
  # --no-verify: this push is the transport, and the pre-push hook may be
  # what called us.
  # git init on an existing repo rewrites its config under config.lock, so
  # two pushes at once collide there: init only a missing (or half-made) repo,
  # under a lock of its own. Not root/lock, which a CI run holds for its whole
  # run, and not toolchain.lock, which an install holds for minutes.
  # shellcheck disable=SC2029 # expanded here on purpose
  ssh "${SSH_OPTS[@]}" "$TARGET" "mkdir -p $REMOTE_ROOT && flock -w 60 $REMOTE_ROOT/repo.lock sh -c 'git --git-dir=$REMOTE_ROOT/repo.git rev-parse --git-dir >/dev/null 2>&1 || git init -q --bare $REMOTE_ROOT/repo.git'" 2>&1 || return 255
  GIT_SSH_COMMAND="ssh ${SSH_OPTS[*]}" "${push[@]}" 2>&1 && return 0
  echo "→ the push to $TARGET failed; repairing its cache"
  ssh "${SSH_OPTS[@]}" "$TARGET" bash -s -- --repair <"${BASH_SOURCE[0]}" 2>&1 || return 255
  out=$(GIT_SSH_COMMAND="ssh ${SSH_OPTS[*]}" "${push[@]}" 2>&1) && return 0
  [[ -z $out ]] || printf '%s\n' "$out"
  # git's last line only says that some refs failed.
  PUSH_ERROR=$(grep -m1 -E 'fatal:|error:' <<<"$out" || last_line "$out")
  PUSH_ERROR=${PUSH_ERROR:-no output}
  return 255
}

# The last non-empty line of its argument.
last_line() {
  grep -v '^[[:space:]]*$' <<<"$1" | tail -n1 | tr -d '\r'
}

new_id() {
  echo "$(date -u +%Y%m%dT%H%M%SZ)-$(od -An -N4 -tx4 /dev/urandom | tr -d ' ')"
}

# Returns the remote half's exit code: 0 green, 1 red, anything else no verdict.
run_remote() {
  local sha=$1 log=$2 id=$3 host=$TARGET status
  echo "→ bun run ci on $host at $sha"
  echo "  full output: $log"
  push_commit "$sha" "refs/ci/$id" >>"$log" || return 255
  ssh "${SSH_OPTS[@]}" "$host" bash -s -- --remote "$sha" "$id" <"${BASH_SOURCE[0]}" 2>&1 | tee -a "$log"
  status=${PIPESTATUS[0]}
  # The remote half deletes its ref; this covers a run that never started.
  # shellcheck disable=SC2029 # expanded here on purpose
  ssh "${SSH_OPTS[@]}" "$host" "git -C $REMOTE_ROOT/repo.git update-ref -d refs/ci/$id" >/dev/null 2>&1
  return "$status"
}

# Why an attempt gave no verdict, from its exit code and its output.
attempt_cause() {
  local status=$1 out=$2 line
  if [[ -n $PUSH_ERROR ]]; then
    echo "the push failed: $PUSH_ERROR"
    return
  fi
  case $status in
    255)
      # ssh prints its own error last, also when a running connection drops.
      line=$(last_line "$out")
      echo "ssh exit 255${line:+: $line}"
      ;;
    3)
      # The remote half's setup_failed line.
      line=$(grep -o 'could not run CI: .*' <<<"$out" | tail -n1 | tr -d '\r')
      line=${line#could not run CI: }
      echo "${line:-exit 3}"
      ;;
    *) echo "exit $status" ;;
  esac
}

one_commit() {
  local rev=$1 sha id log status start cause deadline=""
  sha=$(git rev-parse --verify --quiet "$rev^{commit}") || {
    echo "✗ not a commit: $rev" >&2
    return 2
  }
  id=$(new_id)
  log="${TMPDIR:-/tmp}/isomux-ci-$id.log"
  REC_SHA=$sha
  REC_T0=$(date +%s)
  REC_RETRIES=()
  # Before the remote or the fallback here, so both are covered; the remote
  # half never runs it.
  private_names "$(git rev-parse --show-toplevel)/scripts/private-names.ts" "$sha" 2>&1 | tee -a "$log"
  status=${PIPESTATUS[0]}
  if [[ $status -ne 0 ]]; then
    echo "✗ CI failed here before the remote: the private-names check is red (exit $status). Full output: $log" | tee -a "$log"
    return 1
  fi
  ci_headroom "$sha" 2>&1 | tee -a "$log"
  status=${PIPESTATUS[0]}
  if [[ $status -ne 0 ]]; then
    echo "✗ CI failed here before the remote: a headroom check is red (exit $status). Full output: $log" | tee -a "$log"
    return 1
  fi
  while :; do
    start=$(wc -c 2>/dev/null <"$log" || echo 0)
    run_remote "$sha" "$log" "$id"
    status=$?
    case $status in
      0 | 1) record_run "$log" "$start" "$TARGET" "$status" 1 ;;
    esac
    case $status in
      0)
        rm -f -- "$log"
        echo "✓ CI passed on $TARGET."
        return 0
        ;;
      1)
        echo "✗ CI failed on $TARGET. Full output: $log"
        return 1
        ;;
    esac
    cause=$(attempt_cause "$status" "$(tail -c +$((start + 1)) "$log" 2>/dev/null)")
    REC_RETRIES+=("$cause")
    # The window counts from the first failure, which can come late in a run.
    [[ -n $deadline ]] || deadline=$((SECONDS + CI_RETRY_FOR))
    ((SECONDS + CI_RETRY_EVERY <= deadline)) || break
    echo "→ $TARGET could not run CI: $cause; trying again in ${CI_RETRY_EVERY}s" | tee -a "$log"
    sleep "$CI_RETRY_EVERY"
    id=$(new_id)
  done
  echo "→ $TARGET could not run CI: $cause; running it here" | tee -a "$log"
  run_here "$log"
}

# The gate's local half. Every outcome prints the sha first and exit=<n> last.
gate_main() {
  local sha status
  sha=$(git rev-parse --verify --quiet "HEAD^{commit}") || sha=$NULL_SHA
  echo "$sha"
  GATE_HEADROOM=0
  GATE_PRIVATE=0
  GATE_FORMAL=""
  gate_run "$sha" "$@"
  status=$?
  # The headroom and private-names verdicts are local: they hold whatever the
  # remote said.
  ((status != 2 && (GATE_HEADROOM == 1 || GATE_PRIVATE == 1))) && status=1
  # Repeated last, where a reader of the log looks (task f0a2e8c3).
  if ((status != 2)); then
    [[ -z $GATE_FORMAL ]] || echo "$GATE_FORMAL"
    ((GATE_HEADROOM == 0)) || echo "✗ a headroom check is red: see its ✗ lines above"
    ((GATE_PRIVATE == 0)) || echo "✗ the private-names check is red: see its lines above"
  fi
  echo "exit=$status"
  return "$status"
}

# Sets GATE_FORMAL to the lines that name the formal models the diff from
# <base> to <sha> leaves behind (task f1907f2d). A note, never red. Empty means
# none, so a check that did not run gives a line too.
formal_note() {
  local top=$1 base=$2 sha=$3 script=$1/formal/sources.ts status
  if [[ -z $base || $base == none ]]; then
    GATE_FORMAL="⚠ formal: not checked (no main branch to diff against)"
    return
  fi
  if [[ ! -f $script ]]; then
    GATE_FORMAL="⚠ formal: not checked ($script is missing)"
    return
  fi
  GATE_FORMAL=$(cd "$top" && bun "$script" since "$base" "$sha" 2>&1)
  status=$?
  ((status == 0)) && return
  echo "→ the check of the formal models failed (exit $status):"
  echo "$GATE_FORMAL"
  GATE_FORMAL="⚠ formal: not checked (the check failed with exit $status: see its output above)"
}

# One gate run on the remote with GATE_ARGS: returns the remote half's 0, 1,
# 3 or 4, ssh's 255, or 3 when the push fails.
gate_attempt() {
  local sha=$1 id=$2 status
  push_commit "$sha" "refs/gate/$id" || {
    echo "✗ $TARGET could not take the commit"
    return 3
  }
  ssh "${SSH_OPTS[@]}" "$TARGET" bash -s -- --remote-gate "$sha" "$id" "${GATE_ARGS[@]}" <"${BASH_SOURCE[0]}" 2>&1
  status=$?
  drop_gate_ref "$id"
  return "$status"
}

# The remote half deletes its ref; this covers a run that never started.
drop_gate_ref() {
  # shellcheck disable=SC2029 # expanded here on purpose
  ssh "${SSH_OPTS[@]}" "$TARGET" "git -C $REMOTE_ROOT/repo.git update-ref -d refs/gate/$1" >/dev/null 2>&1
}

# Asks the remote at once, then every CI_RETRY_EVERY seconds, for up to
# CI_RETRY_FOR seconds. Returns 1 when it never answers.
wait_for_target() {
  local deadline=$((SECONDS + CI_RETRY_FOR))
  while :; do
    ssh "${SSH_OPTS[@]}" "$TARGET" true >/dev/null 2>&1 && return 0
    ((SECONDS + CI_RETRY_EVERY <= deadline)) || return 1
    sleep "$CI_RETRY_EVERY"
  done
}

gate_run() {
  local sha=$1 top arg path files id status
  shift
  if [[ $sha == "$NULL_SHA" ]]; then
    echo "✗ not in a git checkout with a commit"
    return 2
  fi
  top=$(git rev-parse --show-toplevel) || return 2
  local dirty
  dirty=$(git -C "$top" status --porcelain --untracked-files=no)
  if [[ -n $dirty ]]; then
    echo "✗ the working tree differs from HEAD, and the gate tests commits only:"
    echo "$dirty"
    return 2
  fi
  # bun test reads a bare argument as a name filter, so each one must be a
  # tracked path; the remote hands it to bun as ./<path>.
  local paths=() cps=() lints=() wait_s=$GATE_WAIT tests
  local -A named=()
  while (($# > 0)); do
    arg=$1
    shift
    if [[ $arg == --wait ]]; then
      if [[ ! ${1:-} =~ ^[0-9]{1,3}$ ]] || ((10#$1 > 120)); then
        echo "✗ --wait takes whole minutes from 0 to 120, not \"${1:-}\""
        return 2
      fi
      wait_s=$((10#$1 * 60))
      shift
      continue
    fi
    if [[ $arg == -* ]]; then
      echo "✗ $arg: give paths only, no bun test options"
      return 2
    fi
    path=${arg#./}
    path=${path%/}
    files=""
    [[ -z $path ]] || files=$(git -C "$top" ls-tree -r --name-only "$sha" -- "$path" 2>/dev/null)
    if [[ -z $files ]]; then
      echo "✗ $arg: not a path tracked at $sha (paths are relative to the repo root)"
      return 2
    fi
    if [[ $path == control-plane || $path == control-plane/* ]]; then
      # Each test file by name: the step runs the DOM tests apart.
      tests=$(grep -E "$TEST_FILE_RE" <<<"$files")
      if [[ -z $tests ]]; then
        echo "✗ $arg: holds no test file"
        return 2
      fi
      while IFS= read -r path; do
        [[ -n ${named[$path]:-} ]] && continue
        named[$path]=1
        cps+=("$path")
      done <<<"$tests"
      continue
    fi
    if grep -q '^control-plane/' <<<"$files"; then
      echo "✗ $arg: holds control-plane/, whose tests run in a step of their own; name the folders"
      return 2
    fi
    paths+=("$(printf '%q' "$path")")
    named[$path]=1
  done
  # The tests the diff selects. The checkout's own selector: it belongs to
  # the commit under test.
  local selector=$top/scripts/gate-tests.ts out line base="" selected=()
  GATE_WEB="" GATE_SHELL=""
  if [[ ! -f $selector ]]; then
    echo "✗ $selector is missing: the gate cannot select the tests"
    return 2
  fi
  if ! out=$(cd "$top" && bun "$selector" 2>&1); then
    echo "✗ the test selector failed:"
    echo "$out"
    return 2
  fi
  while IFS= read -r line; do
    case $line in
      "base "*) base=${line#base } ;;
      web) GATE_WEB=1 ;;
      shell) GATE_SHELL=1 ;;
      "cp "*)
        selected+=("${line#cp }")
        [[ -n ${named[${line#cp }]:-} ]] && continue
        named[${line#cp }]=1
        cps+=("${line#cp }")
        ;;
      "lint "*) lints+=("${line#lint }") ;;
      ?*)
        selected+=("$line")
        [[ -n ${named[$line]:-} ]] && continue
        named[$line]=1
        paths+=("$(printf '%q' "$line")")
        ;;
    esac
  done <<<"$out"
  if [[ -z $base || $base == none ]]; then
    echo "→ no main branch to diff against: no tests selected"
  else
    echo "→ the diff from $base selects ${#selected[@]} test files${GATE_WEB:+ and bun run ci:web}"
    for line in "${selected[@]}"; do echo "  $line"; done
    # The checks run before the remote, so no remote still fails them.
    headroom_checks "$top" "$base" HEAD
    case $? in
      0) ;;
      1) GATE_HEADROOM=1 ;;
      *) return 2 ;;
    esac
  fi
  # Our own box and host names must not reach a tracked file.
  out=$(cd "$top" && private_names "$top/scripts/private-names.ts" "$sha" 2>&1)
  status=$?
  [[ -z $out ]] || echo "$out"
  case $status in
    0) ;;
    1) GATE_PRIVATE=1 ;;
    *)
      echo "✗ the private-names check failed (exit $status)"
      return 2
      ;;
  esac
  formal_note "$top" "$base" "$sha"
  TARGET=$(git config --get isomux.ciRemote)
  if [[ -z $TARGET ]]; then
    echo "✗ git config isomux.ciRemote is not set; run the gates here"
    return 3
  fi
  gate_args() {
    GATE_ARGS=(${GATE_WEB:+--web} ${GATE_SHELL:+--shell} --wait "$wait_s")
    [[ -z $base || $base == none ]] || GATE_ARGS+=(--base "$base")
    for arg in "${cps[@]}"; do GATE_ARGS+=(--cp "$(printf '%q' "$arg")"); done
    for arg in "${lints[@]}"; do GATE_ARGS+=(--lint "$(printf '%q' "$arg")"); done
    GATE_ARGS+=(-- "${paths[@]}")
    arg="${GATE_ARGS[*]}"
    ((${#arg} <= GATE_COMMAND_MAX))
  }
  if ! gate_args; then
    echo "→ too many changed files to name: ESLint runs on the whole repo"
    lints=(.)
    if ! gate_args; then
      echo "✗ too many test files for one gate (${#paths[@]} and ${#cps[@]} of control-plane): split the change, or run bun run ci:remote"
      return 2
    fi
  fi
  id=$(new_id)
  echo "→ tsc${lints[*]:+, eslint}${GATE_SHELL:+, shellcheck}, build:ui, build:demo${paths[*]:+, bun test}${cps[*]:+, control-plane tests}${GATE_WEB:+, ci:web} on $TARGET"
  gate_attempt "$sha" "$id"
  status=$?
  # 255 is ssh's own: the session ended with no exit status, mostly because
  # the connection dropped (a crash of the remote). One more attempt once the
  # remote answers. It takes a new id: after a network drop with no crash,
  # the lost run can keep its slot and its temp directory until it ends.
  if ((status == 255)); then
    echo "→ the ssh session to $TARGET ended with no exit status (ssh exit 255); waiting up to ${CI_RETRY_FOR}s for $TARGET to answer"
    if wait_for_target; then
      # The lost attempt's own cleanup ran while the remote was down.
      drop_gate_ref "$id"
      echo "→ $TARGET answers again; running the gates once more"
      id=$(new_id)
      gate_attempt "$sha" "$id"
      status=$?
    else
      echo "✗ $TARGET did not answer for ${CI_RETRY_FOR}s"
      status=3
    fi
  fi
  case $status in
    0 | 1) return "$status" ;;
    3) ;;
    4)
      echo "  no verdict: $TARGET is busy. Run the gate again (--wait <minutes>, up to 120, waits longer); do not run its steps here"
      return 3
      ;;
    *) echo "✗ $TARGET could not run the gates (exit $status)" ;;
  esac
  echo "  no verdict: run the gates here"
  return 3
}

local_main() {
  # git exports GIT_DIR to hooks; from a linked worktree it is an absolute path
  # into the shared repo. CI must not inherit it: a test that runs `git init` in
  # a temp dir would otherwise write into the shared repo config and refs.
  # shellcheck disable=SC2046 # one name per word
  unset $(git rev-parse --local-env-vars)

  if [[ ${1:-} == --gate ]]; then
    shift
    gate_main "$@"
    return
  fi
  [[ ${1:-} == --pre-push ]] && REC_ENTRY=pre-push
  TARGET=$(git config --get isomux.ciRemote)
  if [[ -z $TARGET ]]; then
    # uname by PATH, so a test can stub it.
    if [[ ${1:-} == --pre-push && $(uname -s) != Linux ]]; then
      echo "→ Skipped the full CI gate: it passes only on Linux, and GitHub runs it on your pull request. Checks to run by hand: CONTRIBUTING.md"
      return 0
    fi
    REC_SHA=$(git rev-parse --verify --quiet HEAD) || REC_SHA=$NULL_SHA
    REC_T0=$(date +%s)
    run_here "${TMPDIR:-/tmp}/isomux-pre-push-$(date +%Y%m%dT%H%M%S).log"
    return
  fi
  if [[ ${1:-} != --pre-push ]]; then
    one_commit "${1:-HEAD}"
    return
  fi
  # Hook input: one "<local ref> <local sha> <remote ref> <remote sha>" line per
  # pushed ref. An all-zero local sha is a deletion and has nothing to test.
  local _ sha="" seen=" " status
  while read -r _ sha _ _ || [[ -n $sha ]]; do
    [[ $sha =~ ^0+$ || $seen == *" $sha "* ]] && continue
    seen+="$sha "
  done
  for sha in $seen; do
    one_commit "$sha" </dev/null
    status=$?
    [[ $status -eq 0 ]] || return "$status"
  done
}

# --- remote half -------------------------------------------------------------
# Exit 0: the run passed. Exit 1: it ran and failed. Exit 3: it could not run
# here. Nothing else, so ssh's 255 stays unambiguous.

say() { printf '%s\n' "$*"; }

# The pinned toolchain, checksummed. The system node and ~/.bun are not used.
# CI and gate runs share it, so installs take a lock. <with>: base is node,
# bun and Caddy, pg adds Postgres, ci adds the policy proofs' tools too.
install_toolchain() {
  local root=$1 tmp=$2 with=$3 tools pg_dir
  tools=$root/toolchain
  pg_dir=$tools/pg-$PG_VERSION
  exec 7>"$root/toolchain.lock"
  flock 7
  if [[ ! -x $tools/node-$NODE_VERSION-linux-x64/bin/node ]]; then
    say "  installing node $NODE_VERSION"
    { curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/node-$NODE_VERSION-linux-x64.tar.gz" -o "$tmp/node.tgz" &&
      echo "$NODE_SHA256  $tmp/node.tgz" | sha256sum -c --quiet &&
      tar -xzf "$tmp/node.tgz" -C "$tools"; } || setup_failed "node $NODE_VERSION download"
  fi
  if [[ ! -x $tools/bun-$BUN_VERSION/bun ]]; then
    say "  installing bun $BUN_VERSION"
    { curl -fsSL "https://github.com/oven-sh/bun/releases/download/bun-v$BUN_VERSION/bun-linux-x64.zip" -o "$tmp/bun.zip" &&
      echo "$BUN_SHA256  $tmp/bun.zip" | sha256sum -c --quiet &&
      unzip -q "$tmp/bun.zip" -d "$tmp" &&
      mkdir -p "$tools/bun-$BUN_VERSION" &&
      mv "$tmp/bun-linux-x64/bun" "$tools/bun-$BUN_VERSION/bun"; } || setup_failed "bun $BUN_VERSION download"
  fi
  if [[ ! -x $tools/caddy-$CADDY_VERSION/bin/caddy ]]; then
    say "  installing Caddy $CADDY_VERSION"
    { curl -fsSL "https://github.com/caddyserver/caddy/releases/download/v$CADDY_VERSION/caddy_${CADDY_VERSION}_linux_amd64.tar.gz" -o "$tmp/caddy.tgz" &&
      echo "$CADDY_SHA512  $tmp/caddy.tgz" | sha512sum -c --quiet &&
      mkdir -p "$tmp/caddy" "$tools/caddy-$CADDY_VERSION/bin" &&
      tar -xzf "$tmp/caddy.tgz" -C "$tmp/caddy" caddy &&
      mv "$tmp/caddy/caddy" "$tools/caddy-$CADDY_VERSION/bin/caddy"; } || setup_failed "Caddy $CADDY_VERSION download"
  fi
  if [[ $with != base && ! -x $pg_dir/node_modules/@embedded-postgres/linux-x64/native/bin/pg_ctl ]]; then
    say "  installing Postgres $PG_VERSION"
    { mkdir -p "$pg_dir" &&
      printf '{"dependencies":{"@embedded-postgres/linux-x64":"%s"},"trustedDependencies":["@embedded-postgres/linux-x64"]}\n' \
        "$PG_VERSION" >"$pg_dir/package.json" &&
      "${sandbox[@]}" bun install --cwd "$pg_dir" >/dev/null; } || setup_failed "Postgres $PG_VERSION install"
  fi
  # The policy proofs run in CI only.
  if [[ $with == ci && ! -x $tools/cvc5-$CVC5_VERSION/bin/cvc5 ]]; then
    say "  installing cvc5 $CVC5_VERSION"
    { curl -fsSL "https://github.com/cvc5/cvc5/releases/download/cvc5-$CVC5_VERSION/cvc5-Linux-x86_64-static.zip" -o "$tmp/cvc5.zip" &&
      echo "$CVC5_SHA256  $tmp/cvc5.zip" | sha256sum -c --quiet &&
      unzip -q "$tmp/cvc5.zip" -d "$tmp" &&
      mkdir -p "$tools/cvc5-$CVC5_VERSION/bin" &&
      mv "$tmp/cvc5-Linux-x86_64-static/bin/cvc5" "$tools/cvc5-$CVC5_VERSION/bin/cvc5"; } || setup_failed "cvc5 $CVC5_VERSION download"
  fi
  if [[ $with == ci && ! -x $tools/cedar-$CEDAR_VERSION/bin/cedar ]]; then
    local cargo
    cargo=$(command -v cargo || echo "$HOME/.cargo/bin/cargo")
    [[ -x $cargo ]] || setup_failed "cargo is missing (the Cedar CLI is built with it)"
    say "  building the Cedar CLI $CEDAR_VERSION (once)"
    "$cargo" install --quiet --locked --features analyze --root "$tools/cedar-$CEDAR_VERSION" \
      "cedar-policy-cli@$CEDAR_VERSION" >"$tmp/cedar-build.log" 2>&1 || {
      tail -20 "$tmp/cedar-build.log"
      setup_failed "Cedar CLI $CEDAR_VERSION build"
    }
  fi
  exec 7>&-
}

# Checks out <sha> from the bare repo into <dir>/src. --shared is CI's: its
# clone borrows the bare repo's objects. A gate clone hardlinks them, so a
# repair cannot break it.
check_out() {
  local root=$1 sha=$2 dir=$3 clone_opt=$4
  say "  checking out $sha"
  # shellcheck disable=SC2086 # an empty option is no option
  { git clone -q $clone_opt --no-checkout "$root/repo.git" "$dir/src" &&
    git -C "$dir/src" checkout -q --detach "$sha" &&
    [[ $(git -C "$dir/src" rev-parse HEAD) == "$sha" ]]; } || setup_failed "checkout of $sha"
}

# Checks the commit's bun pin and installs its dependencies.
install_deps() {
  local dir=$1 pinned
  pinned=$(jq -r .packageManager "$dir/src/package.json")
  [[ $pinned == "bun@$("${sandbox[@]}" bun --version)" ]] ||
    setup_failed "the commit pins $pinned and this script pins bun@$BUN_VERSION"
  say "  installing dependencies"
  (cd "$dir/src" && "${sandbox[@]}" bun install --frozen-lockfile &&
    "${sandbox[@]}" bun install --cwd control-plane/web --frozen-lockfile) >"$dir/install.log" 2>&1 || {
    cat "$dir/install.log"
    setup_failed "bun install"
  }
}

# What the remote half runs, for its messages.
RUN_NAME=CI
setup_failed() {
  say "✗ $(hostname) could not run $RUN_NAME: $1"
  exit 3
}

# Stops every process of a run's scope and deletes its directories. Touches
# only what this script named after the run.
clear_dir() {
  local scope=$1 tries=0
  shift
  systemctl --user kill --signal=SIGKILL "$scope" >/dev/null 2>&1
  while systemctl --user is-active --quiet "$scope"; do
    ((tries++ < 50)) || {
      say "✗ $scope still has processes; left $1 in place" >&2
      return 1
    }
    sleep 0.2
  done
  rm -rf "$@"
}

remote_main() {
  local sha=$1 id=$2
  local root=$HOME/$REMOTE_ROOT
  local run=$root/runs/$id
  # TMPDIR is in memory: the suite's temp files and the database were most
  # of a run's disk writes (about 2.5 of 3 GB, 2026-11-04). It stays short and
  # world-traversable: a long one pushes the suite's unix socket paths over
  # the kernel's 108-byte limit, and a test checks that its temp files sit in
  # world-traversable directories.
  local tmp=/dev/shm/icr-${id##*-}
  local tools=$root/toolchain
  local pg_bin=$tools/pg-$PG_VERSION/node_modules/@embedded-postgres/linux-x64/native/bin

  # A closed ssh connection must not kill this shell before cleanup. Children
  # get the default disposition back through `env --default-signal`.
  trap '' PIPE

  # Every command below runs in this scrubbed environment, so no install,
  # build or test writes outside $run or $root/cache.
  local sandbox=(env -i --default-signal=PIPE
    PATH="$tools/node-$NODE_VERSION-linux-x64/bin:$tools/bun-$BUN_VERSION:$tools/caddy-$CADDY_VERSION/bin:$tools/cedar-$CEDAR_VERSION/bin:$tools/cvc5-$CVC5_VERSION/bin:/usr/local/bin:/usr/bin:/bin"
    HOME="$run/home" TMPDIR="$tmp" BUN_INSTALL_CACHE_DIR="$root/cache/bun"
    ISOMUX_SHELLCHECK_DIR="$root/cache/shellcheck"
    SMOKE_DOCKER_LABEL="$SMOKE_LABEL" POLICY_PROOFS_REQUIRED=1 CADDY_REQUIRED=1
    NEXT_TELEMETRY_DISABLED=1 LANG=C.UTF-8 USER="$USER" LOGNAME="$USER" SHELL=/bin/bash)
  clear_run() {
    local dir=$1 id=${1##*/}
    clear_dir "isomux-ci-$id.scope" "$dir" "/dev/shm/icr-${id##*-}"
  }
  # Removes the Docker resources that carry SMOKE_LABEL, containers first. An
  # error is reported and changes nothing else: the verdict is about the
  # commit.
  local swept=""
  sweep_smoke() {
    local kind ids all
    for kind in container volume image; do
      all=()
      # A stopped container is listed only with -a.
      [[ $kind != container ]] || all=(-a)
      ids=$("${sandbox[@]}" docker "$kind" ls "${all[@]}" -q --filter "label=$SMOKE_LABEL" 2>/dev/null) || {
        say "⚠ could not list the install smoke's Docker ${kind}s"
        continue
      }
      # An image with two tags is listed twice.
      ids=$(sort -u <<<"$ids")
      [[ -z $ids ]] && continue
      # shellcheck disable=SC2086 # one id per line
      "${sandbox[@]}" docker "$kind" rm --force $ids >/dev/null 2>&1 ||
        say "⚠ could not remove the install smoke's Docker ${kind}s: ${ids//$'\n'/ }"
    done
    swept=1
  }
  # The load and the stall totals at both ends of a red run tell a box that
  # stalled from a commit that failed.
  load_now() {
    local p
    say "$(date -u +%T) loadavg $(cat /proc/loadavg 2>&1)"
    for p in cpu io memory; do
      sed "s/^/$p /" "/proc/pressure/$p" 2>/dev/null || say "$p pressure: not available"
    done
  }

  mkdir -p "$root/runs" "$root/cache" "$tools" || setup_failed "cannot create $root"
  exec 9>"$root/lock"
  if ! flock -n 9; then
    say "  waiting for another CI run on $(hostname)"
    flock 9
  fi

  # A run killed before its own cleanup leaves its directory behind.
  local stale
  for stale in "$root"/runs/*; do
    [[ ! -d $stale ]] || clear_run "$stale" || setup_failed "a previous run still has processes"
  done
  # The temp directory comes first: a run directory exists only with its own.
  mkdir "$tmp" || setup_failed "cannot create $tmp"
  # A failed cleanup is reported but does not change the verdict: the exit
  # code is about the commit, and the next run refuses while the processes
  # live.
  trap 'clear_run "$run"; [[ -z $swept ]] || sweep_smoke; git -C "$root/repo.git" update-ref -d "refs/ci/$id" 2>/dev/null' EXIT
  trap 'exit 3' HUP INT TERM
  mkdir -p "$run/home" || setup_failed "cannot create $run"

  install_toolchain "$root" "$tmp" ci

  # The Docker test returns early when no docker is on PATH, so a missing or
  # stopped Docker would pass it without running it.
  "${sandbox[@]}" docker version >/dev/null 2>&1 || setup_failed "Docker is not running"
  "${sandbox[@]}" docker compose version >/dev/null 2>&1 || setup_failed "docker compose is missing"
  "${sandbox[@]}" jq --version >/dev/null 2>&1 || setup_failed "jq is missing"
  if (exec 3<>"/dev/tcp/127.0.0.1/$PG_PORT") 2>/dev/null; then
    setup_failed "port $PG_PORT is in use"
  fi
  # What a run killed before its own cleanup left.
  sweep_smoke

  check_out "$root" "$sha" "$run" --shared
  # The run ref goes; one base ref stays so the next push sends only new objects.
  git -C "$root/repo.git" update-ref refs/ci-base "$sha"
  git -C "$root/repo.git" update-ref -d "refs/ci/$id"
  install_deps "$run"

  # Postgres and CI run in one scope, so killing the scope stops every
  # process of the run, detached CI stages included. The database is in
  # TMPDIR; its logs stay in the run directory for the red-run report. The
  # started file marks that the setup inside the scope passed and `bun run ci`
  # began.
  say "  running bun run ci"
  local load_start
  load_start=$(load_now)
  : >"$run/ci.log"
  (cd "$run/src" && exec systemd-run --user --scope --collect --quiet --unit="isomux-ci-$id" -- \
    "${sandbox[@]}" bash -c '
      "$1/initdb" -D "$TMPDIR/pg" -U isomux --auth=trust >"$2/pg-setup.log" 2>&1 &&
        echo "CREATE DATABASE control_plane_test;" | "$1/postgres" --single -D "$TMPDIR/pg" postgres >>"$2/pg-setup.log" 2>&1 &&
        "$1/pg_ctl" -D "$TMPDIR/pg" -o "-p $3 -h 127.0.0.1 -k $TMPDIR" -l "$2/pg.log" -w start >>"$2/pg-setup.log" 2>&1 ||
        exit 3
      : >"$2/started"
      ISOMUX_FILE_TIMES=$2/file-times nice -n 10 timeout -k 30s "$4" bun run ci >"$2/ci.log" 2>&1
    ' _ "$pg_bin" "$run" "$PG_PORT" "$RUN_LIMIT" 9>&-) &
  local ci_pid=$!
  # -s: tail checks the pid at this interval (1 s by default).
  tail -s 0.2 -n +1 -f --pid="$ci_pid" "$run/ci.log" 2>/dev/null
  wait "$ci_pid"
  local ci_status=$?
  if [[ ! -e $run/started ]]; then
    cat "$run/pg-setup.log" 2>/dev/null
    setup_failed "Postgres did not start"
  fi
  if ((ci_status != 0)); then
    say "  load at the start and the end of the run:"
    say "$load_start"
    load_now
    say "  end of pg.log:"
    tail -n 50 "$run/pg.log" 2>/dev/null
  fi
  [[ $ci_status -eq 124 ]] && say "✗ bun run ci passed the $RUN_LIMIT limit"
  if ((ci_status == 0)); then
    # A gate compares a diff's tests with these times (scripts/test-cost.ts). A
    # commit that is too old to write them leaves the last ones.
    [[ ! -s $run/file-times ]] || mv -f "$run/file-times" "$root/file-times" ||
      say "⚠ could not keep this run's test times"
    exit 0
  fi
  exit 1
}

# Whether the remote has the memory for one more gate run. No number read is
# no memory.
gate_memory_free() {
  local kb
  kb=$(awk '$1 == "MemAvailable:" { print $2 }' /proc/meminfo 2>/dev/null)
  ((${kb:-0} >= GATE_MIN_AVAILABLE_GIB * 1024 * 1024))
}

# Takes a free gate slot, after any CI run ends: sets GATE_SLOT and keeps the
# slot's lock on fd 8. Returns 4 when the wait passes GATE_WAIT seconds, and 3
# when the caller is gone: nothing but a failed write shows that here.
take_gate_slot() {
  local root=$1 start now deadline noted n said_ci="" said_slot=""
  start=$(date +%s)
  noted=$start
  deadline=$((start + GATE_WAIT))
  while :; do
    # CI keeps priority: no gate run starts while a CI run holds its lock.
    if ! flock -n "$root/lock" true; then
      [[ -n $said_ci ]] || say "  waiting for a CI run on $(hostname) to end"
      said_ci=1
    else
      for ((n = 1; n <= GATE_SLOTS; n++)); do
        ((n <= GATE_FREE_SLOTS)) || gate_memory_free || break
        exec 8>"$root/gate-slot-$n"
        if flock -n 8; then
          GATE_SLOT=$n
          # The caller can go between two notes, and the ssh server can still
          # take the first write after that: only the second one fails.
          [[ -z $said_ci$said_slot ]] || {
            say "  waited $(($(date +%s) - start))s" && sleep "$GATE_WRITE_GAP" &&
              say "  runs in gate slot $n"
          } 2>/dev/null || return 3
          return 0
        fi
        exec 8>&-
      done
      [[ -n $said_slot ]] || say "  waiting for one of $GATE_SLOTS gate slots on $(hostname); slots after $GATE_FREE_SLOTS need $GATE_MIN_AVAILABLE_GIB GiB of available memory"
      said_slot=1
    fi
    now=$(date +%s)
    if ((now >= deadline)); then
      say "✗ waited ${GATE_WAIT}s for ${said_slot:+a gate slot}${said_slot:+${said_ci:+ and }}${said_ci:+a CI run to end}"
      return 4
    fi
    if ((now - noted >= GATE_NOTE_EVERY)); then
      noted=$now
      say "  still waiting, $((now - start))s of ${GATE_WAIT}s" 2>/dev/null || return 3
    fi
    sleep "$GATE_POLL_EVERY"
  done
}

# --remote-gate <sha> <id> [--web] [--shell] [--base <sha>] [--wait <seconds>]
#   [--cp <path>]... [--lint <path>]... -- [<test path>]...
# Exits 0 green, 1 red, 3 no verdict, 4 no slot within the wait.
remote_gate_main() {
  local sha=$1 id=$2 web="" shell="" base="" cps=() lints=()
  shift 2
  while (($# > 0)); do
    case $1 in
      --web) web=1 && shift ;;
      --shell) shell=1 && shift ;;
      --base) base=$2 && shift 2 ;;
      --wait) GATE_WAIT=$2 && shift 2 ;;
      --cp) cps+=("./$2") && shift 2 ;;
      --lint) lints+=("./$2") && shift 2 ;;
      --) shift && break ;;
      *) setup_failed "unknown argument $1" ;;
    esac
  done
  # ./ makes bun test read a path, not a name filter.
  local paths=() arg
  for arg in "$@"; do paths+=("./$arg"); done
  local root=$HOME/$REMOTE_ROOT
  local tools=$root/toolchain
  local pg_bin=$tools/pg-$PG_VERSION/node_modules/@embedded-postgres/linux-x64/native/bin
  local slot run tmp scope stale_tmp
  RUN_NAME="the gates"
  trap '' PIPE
  mkdir -p "$root/gate-runs" "$root/cache" "$tools" || setup_failed "cannot create $root"
  take_gate_slot "$root" || {
    slot=$?
    # A caller that is gone cannot delete it.
    git -C "$root/repo.git" update-ref -d "refs/gate/$id" 2>/dev/null
    exit "$slot"
  }
  slot=$GATE_SLOT
  run=$root/gate-runs/slot-$slot
  # In memory and short, for the same reasons as CI's. The run directory
  # notes it, so the slot's next holder can delete it after a kill.
  tmp=/dev/shm/igr-${id##*-}
  scope=isomux-gate-slot-$slot.scope
  local sandbox=(env -i --default-signal=PIPE
    PATH="$tools/node-$NODE_VERSION-linux-x64/bin:$tools/bun-$BUN_VERSION:$tools/caddy-$CADDY_VERSION/bin:/usr/local/bin:/usr/bin:/bin"
    HOME="$run/home" TMPDIR="$tmp" BUN_INSTALL_CACHE_DIR="$root/cache/bun"
    ISOMUX_SHELLCHECK_DIR="$root/cache/shellcheck"
    CADDY_REQUIRED=1 NEXT_TELEMETRY_DISABLED=1 LANG=C.UTF-8 USER="$USER" LOGNAME="$USER" SHELL=/bin/bash)

  # What an earlier holder of this slot left when it was killed.
  stale_tmp=$(cat "$run/tmpdir" 2>/dev/null)
  [[ $stale_tmp =~ ^/dev/shm/igr-[0-9a-f]+$ ]] || stale_tmp=""
  # shellcheck disable=SC2086 # an empty path is no argument
  clear_dir "$scope" "$run" $stale_tmp || setup_failed "gate slot $slot still has processes"
  # The run directory comes first: it names its temp directory.
  mkdir -p "$run/home" && echo "$tmp" >"$run/tmpdir" || setup_failed "cannot create $run"
  trap 'clear_dir "$scope" "$tmp" "$run"; git -C "$root/repo.git" update-ref -d "refs/gate/$id" 2>/dev/null' EXIT
  trap 'exit 3' HUP INT TERM
  mkdir "$tmp" || setup_failed "cannot create $tmp"

  local with=base
  ((${#cps[@]} == 0)) || with=pg
  install_toolchain "$root" "$tmp" "$with"
  "${sandbox[@]}" jq --version >/dev/null 2>&1 || setup_failed "jq is missing"
  check_out "$root" "$sha" "$run" ""
  git -C "$root/repo.git" update-ref refs/gate-base "$sha"
  git -C "$root/repo.git" update-ref -d "refs/gate/$id"
  install_deps "$run"

  [[ -z $shell ]] || : >"$run/shellcheck"
  # The lists of the eslint and control-plane steps, one path per line.
  : >"$run/lint"
  : >"$run/cp"
  ((${#lints[@]} == 0)) || printf '%s\n' "${lints[@]}" >"$run/lint"
  ((${#cps[@]} == 0)) || printf '%s\n' "${cps[@]}" >"$run/cp"

  # The steps, one at a time to keep the slot's memory low. A step stopped by
  # a signal, or a tsc out of memory, ran no check: no verdict, unless another
  # step is red. The started file marks that the scope ran, and the step file
  # names the step that runs.
  (cd "$run/src" && exec systemd-run --user --scope --collect --quiet --unit="${scope%.scope}" -- \
    "${sandbox[@]}" nice -n 19 timeout -k 30s "$GATE_RUN_LIMIT" bash -c '
      : >"$1/started"
      export RUN=$1 PG_BIN=$3 PG_PORT=$4
      web=$2 cp_tmp=$(($5 * 1024 * 1024)) base=$6 ci_times=$7
      shift 7
      # timed: every test the gate was asked for ran and passed.
      red=0 none=0 timed=1
      step() {
        echo "$1" >"$RUN/step"
        echo "→ $1"
      }
      stopped() {
        (($1 >= 128)) || return 1
        echo "✗ $2 was stopped by signal $(kill -l "$1" 2>/dev/null || echo "$1")"
        none=1
      }
      # A build whose output shows only when it is red.
      build() {
        step "$1"
        bun run "$1" >"$TMPDIR/build.log" 2>&1
        rc=$?
        ((rc == 0)) && return 0
        cat "$TMPDIR/build.log"
        stopped "$rc" "$1" || { echo "✗ $1 failed"; red=1; }
        return 1
      }
      # The control-plane tests on a Postgres of their own, inside the step
      # sandbox. Exits 0 green, 10 red, and anything else for no verdict.
      cp_tests() {
        local data=$TMPDIR/pg red="" killed="" all=() plain=() dom=() file
        run_tests() {
          (($# > 0)) || return 0
          echo "  bun test $*"
          ISOMUX_FILE_TIMES=$RUN/file-times bun scripts/gate-bun-test.ts "$@"
          local rc=$?
          if ((rc >= 128)); then
            killed=$rc
          elif ((rc != 0)); then
            red=1
          fi
        }
        if ! { "$PG_BIN/initdb" -D "$data" -U isomux --auth=trust &&
          echo "CREATE DATABASE control_plane_test;" | "$PG_BIN/postgres" --single -D "$data" postgres &&
          "$PG_BIN/pg_ctl" -D "$data" -o "-p $PG_PORT -h 127.0.0.1 -k $TMPDIR" -l "$TMPDIR/pg.log" -w start; } >"$TMPDIR/pg-setup.log" 2>&1; then
          tail -n 50 "$TMPDIR/pg-setup.log" "$TMPDIR/pg.log" 2>/dev/null
          echo "✗ Postgres did not start"
          exit 3
        fi
        mapfile -t all <"$RUN/cp"
        for file in "${all[@]}"; do
          if [[ $file == *.dom.test.* ]]; then dom+=("$file"); else plain+=("$file"); fi
        done
        # Two processes: a test that loads Next leaves globals changed, and the
        # DOM harness then refuses to run.
        run_tests "${plain[@]}"
        run_tests "${dom[@]}"
        if [[ -n $red ]]; then
          echo "  end of pg.log:"
          tail -n 50 "$TMPDIR/pg.log" 2>/dev/null
        fi
        if ! "$PG_BIN/pg_ctl" -D "$data" status >/dev/null 2>&1 ||
          grep -q "No space left on device" "$TMPDIR/pg.log" 2>/dev/null; then
          [[ -n $red ]] || tail -n 50 "$TMPDIR/pg.log" 2>/dev/null
          echo "✗ Postgres stopped, or its disk was full, during the tests"
          exit 3
        fi
        "$PG_BIN/pg_ctl" -D "$data" -m immediate stop >/dev/null 2>&1
        [[ -z $red ]] || exit 10
        exit "${killed:-0}"
      }

      step tsc
      # tee keeps the output streaming; Go writes its out-of-memory error to stderr.
      bun run typecheck 2>&1 | tee "$TMPDIR/tsc.log"
      rc=${PIPESTATUS[0]}
      if ((rc != 0)) && ! stopped "$rc" tsc; then
        if grep -qE "^fatal error: (runtime: )?out of memory" "$TMPDIR/tsc.log"; then
          echo "✗ tsc ran out of memory"
          none=1
        else
          red=1
        fi
      fi

      if [[ -s $RUN/lint ]]; then
        step eslint
        mapfile -t files <"$RUN/lint"
        bun run lint "${files[@]}"
        rc=$?
        ((rc == 0)) || stopped "$rc" eslint || { echo "✗ eslint failed"; red=1; }
      fi

      if [[ -e $RUN/shellcheck ]]; then
        step shellcheck
        bun run shellcheck
        rc=$?
        # 2: a script could not be checked, for example with no download.
        case $rc in
          0) ;;
          2) none=1 ;;
          *) stopped "$rc" shellcheck || red=1 ;;
        esac
      fi

      built=""
      build build:ui && built=1
      build build:demo
      if (($# > 0)); then
        if [[ -n $built ]]; then
          step "bun test"
          echo "  bun test $*"
          ISOMUX_FILE_TIMES=$RUN/file-times bun scripts/gate-bun-test.ts "$@"
          rc=$?
          ((rc == 0)) || timed=""
          ((rc == 0)) || stopped "$rc" "bun test" || red=1
        else
          timed=""
          echo "✗ bun test did not run: it needs build:ui"
        fi
      fi

      if [[ -s $RUN/cp ]]; then
        step "control-plane tests"
        export -f cp_tests
        # A network of its own, so the Postgres port is free whatever runs on
        # the machine; and processes and a TMPDIR that end with the step.
        bwrap --dev-bind / / --unshare-net --unshare-pid --proc /proc --die-with-parent \
          --size "$cp_tmp" --tmpfs "$TMPDIR" -- bash -c cp_tests
        rc=$?
        ((rc == 0)) || timed=""
        case $rc in
          0) ;;
          10) red=1 ;;
          *)
            stopped "$rc" "the control-plane step" ||
              echo "✗ the control-plane tests have no verdict (exit $rc)"
            none=1
            ;;
        esac
      fi

      if [[ -n $web ]]; then
        step ci:web
        bun run ci:web
        rc=$?
        ((rc == 0)) || stopped "$rc" ci:web || { echo "✗ ci:web failed"; red=1; }
      fi

      # Last, where a reader of the log looks. It only informs.
      [[ -z $base || -z $timed ]] ||
        bun scripts/test-cost.ts "$base" "$RUN/file-times" "$ci_times"
      ((red)) && exit 1
      ((none)) && exit 3
      exit 0
    ' _ "$run" "$web" "$pg_bin" "$PG_PORT" "$GATE_CP_TMP_MIB" "$base" "$root/file-times" "${paths[@]}" 8>&-)
  local status=$?
  [[ -e $run/started ]] || setup_failed "the gate scope did not start"
  # The shell above gives 0, 1 or 3; any other code is not a verdict.
  case $status in
    0 | 1 | 3) exit "$status" ;;
    124)
      say "✗ the gates passed the $GATE_RUN_LIMIT limit during $(cat "$run/step" 2>/dev/null || echo "the first step")"
      exit 1
      ;;
    *)
      if ((status > 128)); then
        say "✗ the gates were stopped by signal $(kill -l "$status")"
      else
        say "✗ the gates stopped with exit $status"
      fi
      exit 3
      ;;
  esac
}

# Deletes what a crash can leave in the bare repo that makes every push fail:
# empty loose objects and refs whose history is not all there. Only a file at a
# final object name counts: git renames a whole object into place, so an empty
# one there is never valid. Temp files (tmp_obj_*, packs in progress, a push's
# incoming-* quarantine) can be empty while another push writes them.
repair_main() {
  # Relative, as the push's own `git init`: ssh starts in the remote's home.
  local repo=$REMOTE_ROOT/repo.git ref file
  [[ -d $repo ]] || exit 0
  while IFS= read -r file; do
    rm -f -- "$file" && say "  deleted empty object file ${file#"$repo"/}"
  done < <(find "$repo/objects" -mindepth 2 -maxdepth 2 -type f -empty \
    -regextype posix-extended -regex '.*/objects/[0-9a-f]{2}/[0-9a-f]{38}')
  while IFS= read -r ref; do
    git -C "$repo" rev-list --quiet --objects "$ref" >/dev/null 2>&1 && continue
    git -C "$repo" update-ref --no-deref -d "$ref" 2>/dev/null ||
      rm -f -- "$repo/$ref"
    say "  deleted ref $ref"
  done < <(git -C "$repo" for-each-ref --format='%(refname)' 2>/dev/null)
  exit 0
}

case ${1:-} in
  --remote)
    shift
    remote_main "$@" </dev/null
    ;;
  --remote-gate)
    shift
    remote_gate_main "$@" </dev/null
    ;;
  --repair) repair_main </dev/null ;;
  *) local_main "$@" ;;
esac
