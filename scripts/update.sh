#!/usr/bin/env bash
# Update an installed isomux to a pinned release tag.
# A failed update goes back to the old release: a git install to its code, a
# container install to its files and image, on the same data. Git installs also
# switch to the release's pinned Bun and back (sync_bun); a container image
# carries its own.
# (Release-channel slice C1, internal-docs/release-design.md.)
#
# Usage:  isomux-update vYYYY.M.D[.N] [--allow-downgrade]
#
# CONTRACT
# - Run the INSTALLED copy (deploy/install.sh puts one at
#   /usr/local/sbin/isomux-update), not scripts/update.sh inside the repo:
#   the checkout step replaces the script under a running in-repo shell,
#   which reads it incrementally and can splice old and new updater logic.
#   Defense-in-depth: an in-repo invocation re-execs a temp copy of itself.
#   On success the installed copy is refreshed from the new checkout, so
#   each release ships updater fixes that take effect on the NEXT update.
# - Configuration comes only from the root-of-trust config file the
#   installer wrote (default /etc/isomux/update.conf; ISOMUX_UPDATE_CONF
#   overrides it for sandbox testing) - never from the caller beyond the
#   target tag and flags. The file is parsed as literal key=value lines,
#   never sourced: a hostile value is data, not code.
# - TRUST BOUNDARY (system deployments): the service checkout ($REPO_DIR)
#   and everything in it are writable by the unprivileged service user, and
#   isomux agents intentionally run shell as that user. Nothing root
#   executes or installs may come from there. Tag resolution and the
#   installed-updater refresh therefore go through $STATUS_DIR/trust.git, a
#   root-owned bare repo that fetches refs/tags/<target> straight from the
#   configured REPO_URL: the remote is the only tag authority (a local tag
#   in the service checkout is never consulted), the non-forced tag fetch
#   refuses a moved tag (release tags are immutable), and the service
#   checkout is then pinned to the trust-resolved commit hash.
# - The target must be an exact CalVer tag. A downgrade needs
#   --allow-downgrade. Git installs decide it first against the root-owned
#   $STATUS_DIR/installed-release (the tag of the last successful update),
#   never against the service checkout's history, which that user can
#   rewrite; the ancestry check in the checkout can only add a refusal.
# - A flock on $STATUS_DIR/lock makes concurrent invocations fail fast.
# - A locked office (lock_gate) takes only a release that has locked mode,
#   and only while its unit is enabled: an older release reads no lock
#   marker and would start every agent again.
# - $STATUS_DIR/previous-release names the release the last successful
#   update replaced, for `isomux-rescue rollback`: a release this box ran.
#
# SEQUENCE and per-phase recovery (the design doc has the rationale):
#   fetch/validate     -> nothing to undo. The last step before "deps" keeps
#                         replaced commits in a branch (keep_replaced_commits)
#   deps: Bun          -> point $BUN back at the old Bun (see sync_bun); every
#                         later failure below does the same before it
#                         rebuilds the old code
#   deps               -> nothing of isomux's to undo; installed system
#                         packages stay (see sync_system_deps). Finalize
#                         records the synced commit in $STATUS_DIR/deps-synced;
#                         an already-on-target run without that record syncs
#                         and restarts instead of exiting as a no-op.
#   checkout+install+build     [fail: check out the old commit, reinstall its
#                               deps, rebuild its UI - node_modules and the
#                               live-served ui/dist are already dirty]
#   stop service, wait inactive
#   start, poll /readyz        [fail: stop; old code (reinstall+rebuild);
#                               start]
#
# The journal ($STATUS_DIR/update-journal) names the commit and the Bun the box
# ran before the update. It is written before the first change and removed
# when the update lands or rolls back. A run that finds one (an earlier run
# was killed, stopped or failed its recovery) takes the old release from it,
# owns the changes in the checkout, and takes the full path with its
# rollback. The deps and build failures above touch only what the run changed
# when the run wrote the journal and the office runs; otherwise they roll
# back in full, like a failed start.
#
# The office is down only between the stop and the readiness poll. There is
# no state snapshot: a rollback restores the code and leaves the state root
# as the new version left it. Releases keep state readable by older versions,
# back to v2026.10.11; for an older one the rollback also puts back the files
# at the top of the state root (see "Small state copy"). Migrations copy the
# files they touch, and the daily backup covers the rest.
#
# Progress and the final result are written to $STATUS_DIR/status.json. The
# lock holder also publishes a safe-fields-only copy (attempt, phase, result,
# the updater's process identity, the target tag and the times) for the
# office server to read: see publish_progress.
#
# update.conf keys (Git deployment keys below; container keys follow):
#   DEPLOYMENT_KIND (optional, default git): git | container
#   REPO_DIR       the isomux git checkout the service runs from
#   REPO_URL       upstream repo the trust fetches pull from (the tag
#                  authority; never the service checkout's own remote config)
#   SERVICE_NAME   systemd unit name (isomux)
#   SERVICE_KIND   system | user - which systemctl manages the unit
#   SERVICE_USER   system kind only: run git/bun as this user
#   STATE_ROOT     the office state dir: its LOCKDOWN marker locks the
#                  office (lock_gate); older updaters snapshot it and
#                  require it
#   SNAPSHOT_DIR   (accepted, unused) where older updaters put pre-update
#                  state tarballs; they require it
#   STATUS_DIR     lock, status.json, deps-synced, installed-release,
#                  previous-release, update-journal (outside STATE_ROOT)
#   BUN            bun binary the service uses
#   BASE_URL       loopback base for the readiness poll
#   UPDATER_PATH   (optional) installed copy to refresh on success
#   READY_TIMEOUT_S (optional, default 90)
# Container mode requires REPO_URL, SERVICE_KIND=system,
# SERVICE_NAME=isomux-container, STATUS_DIR and BASE_URL. It uses the fixed
# /opt/isomux-container installation and official image repository.

set -Eeuo pipefail

log() { printf '[isomux-update] %s\n' "$*"; }

CONF="${ISOMUX_UPDATE_CONF:-/etc/isomux/update.conf}"
PHASE=init
TARGET_TAG=""
ALLOW_DOWNGRADE=""
OLD_COMMIT=""
OLD_DESC=""
# The installed release the update replaces, from the root-owned record only.
PREV_RELEASE=""
# The Bun the target release pins, and the one this box ran before the update.
TARGET_BUN=""
OLD_BUN_VERSION=""
BUN_SWITCH_FAILED=""
JOURNAL_FAILED=""
# Set when a journal from an earlier run names the old release (git_validate).
JOURNALED=""
# The journal's phase and start time (write_update_journal).
JOURNAL_PHASE=""
JOURNAL_STARTED=""
JOURNAL_PREV=""
JOURNAL_TARGET=""
JOURNAL_TARGET_COMMIT=""
# The branch that holds the commits this update replaces, when they are in no
# release (keep_replaced_commits).
KEPT_BRANCH=""
# Set in --resume, and in every recovery (begin_recovery).
RESUMING=""
RECOVERING=""
RESUME_SERVICE=isomux-update-resume.service
# Set when the resume can run (arm_resume), and when this run holds the lock.
RESUME_ARMED=""
UPDATE_LOCKED=""
# Set in the already-on-target arm, which has nothing to roll back.
REPAIR_ARM=""
# Set when a stop signal started the recovery, so the final message names the
# stop instead of a failure.
SIGNALED=""
CALVER_RE='^v[0-9]{4}\.[0-9]{1,2}\.[0-9]{1,2}(\.[0-9]+)?$'
BUN_VERSION_RE='^[0-9]+\.[0-9]+\.[0-9]+([-+.][0-9A-Za-z.+-]*)?$'
DEPS_WARNING=""
SMALL_STATE_COPY=""
SMALL_STATE_MARK=""
SMALL_STATE_REPLACED=""
# Set once a restore ran, for the final message.
SMALL_STATE_RESTORED=""
# System kind: the office service user can read this directory but not write
# it. install.sh publishes outcome.json in the same directory.
PROGRESS_PUBLIC_DIR=/var/lib/isomux-update-public
# Container kind: the host directory the office container mounts read only at
# the same path (root:root 0755, beside the update socket).
CONTAINER_PROGRESS_DIR=/run/isomux-update
PROGRESS_FILE=""
# Epoch seconds of the attempt's start, and the phases entered so far as JSON
# [name, epoch seconds] pairs. Kept in this shell: publish_progress runs in a
# subshell, which cannot add to them.
PROGRESS_STARTED=""
PROGRESS_PHASES=""
PROGRESS_PHASE_COUNT=0
ATTEMPT=""
PROC_START=""
BOOT_ID=""

add_deps_warning() {
  local warning=$1
  if [[ -n $DEPS_WARNING ]]; then
    DEPS_WARNING+="; $warning"
  else
    DEPS_WARNING=$warning
  fi
}

# --- Status file ------------------------------------------------------------

# JSON without jq: every value is either a fixed identifier or sanitized to a
# quote/backslash/control-free string, so plain printf cannot produce broken
# JSON.
json_sanitize() {
  # shellcheck disable=SC1003 # it ends in a backslash, not in a quote
  printf '%s' "$1" | tr '\n\t' '  ' | LC_ALL=C tr -d '\000-\037\177"\\'
}

# The failure message as the office may show it: every session of the office
# gets the progress file's message, so this is the boundary. URL userinfo
# goes first (greedy to the last @ before the host, so a token holding an @
# goes whole), then the JSON cleanup, then a cut to 1000 bytes. Bytes, not
# characters: the office drops a message over 1000 UTF-16 units, and 1000
# bytes are never more. A cut inside a character is a replacement character
# to the office, never an unreadable file.
public_message() {
  local m
  m=$(printf '%s' "$1" | LC_ALL=C sed -E 's#([A-Za-z][A-Za-z0-9+.-]*://)[^/[:space:]]*@#\1#g')
  json_sanitize "$m" | LC_ALL=C head -c 1000
}

write_status() {
  local result=$1 message=$2
  publish_progress "$result" "$message"
  [[ -d ${STATUS_DIR:-} ]] || return 0
  printf '{"phase":"%s","result":"%s","target":"%s","from":"%s","message":"%s","at":"%s"}\n' \
    "$PHASE" "$result" "$(json_sanitize "$TARGET_TAG")" \
    "$(json_sanitize "$OLD_DESC")" "$(json_sanitize "$message")" \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$STATUS_DIR/status.json.tmp" &&
    mv -f "$STATUS_DIR/status.json.tmp" "$STATUS_DIR/status.json"
}

# The progress file the office server reads (server/update-progress.ts) to
# show every open tab what the update is doing. Only the lock holder writes
# it, so a second invocation that loses the flock cannot overwrite the live
# attempt. Every field is generated here: the attempt id, a phase name from
# this script, the result, pid + start ticks + boot id so the server can tell
# a dead updater from a running one, the validated target tag, and the times
# (start, each phase's start, and the end once the result is ok or failed). A
# running record also says when a restart of the server is safe (restart_safe).
# Publication is best effort: it runs in a subshell with no ERR trap, so no
# failure in it changes the update.
progress_path() {
  if [[ ${DEPLOYMENT_KIND:-git} == container ]]; then
    printf '%s/progress.json' "$CONTAINER_PROGRESS_DIR"
  elif [[ $SERVICE_KIND == system ]]; then
    printf '%s/progress.json' "$PROGRESS_PUBLIC_DIR"
  else
    printf '%s/progress.json' "$STATUS_DIR"
  fi
}

init_progress() {
  local line uuid
  read -r uuid </proc/sys/kernel/random/uuid || return 0
  read -r BOOT_ID </proc/sys/kernel/random/boot_id || return 0
  # Field 22 (start time in clock ticks). The command name in field 2 can
  # hold spaces, so split after its closing parenthesis.
  read -r line </proc/$$/stat || return 0
  line=${line##*) }
  local -a fields
  read -r -a fields <<<"$line"
  PROC_START=${fields[19]:-}
  ATTEMPT=${uuid//-/}
  printf -v PROGRESS_STARTED '%(%s)T' -1
  [[ $ATTEMPT =~ ^[a-f0-9]{32}$ && $PROC_START =~ ^[0-9]+$ && $BOOT_ID =~ ^[a-f0-9-]{36}$ ]] || return 0
  [[ $PROGRESS_STARTED =~ ^[0-9]+$ && $TARGET_TAG =~ $CALVER_RE ]] || return 0
  PROGRESS_FILE=$(progress_path)
}

# A restart of the server ends in a working office now: nothing is changed yet, or
# the boot unit ends this update. When it takes long, the office's screen and the
# page of a stopped office offer one then. A run that finds the journal of an earlier
# one says so only once it armed the resume itself.
restart_safe() { [[ -n $RESUME_ARMED || ! -e $JOURNAL ]]; }

publish_progress() {
  local result=$1 message=${2:-}
  [[ -n $PROGRESS_FILE ]] || return 0
  (
    trap - ERR
    set +e
    dir=${PROGRESS_FILE%/*}
    if [[ $SERVICE_KIND == system ]]; then
      install -d -m 755 "$dir" || exit 0
      # Publish only into a root-owned directory nobody else can write.
      [[ -d $dir && ! -L $dir && $(stat -c %u "$dir") == 0 ]] || exit 0
      (((8#$(stat -c %a "$dir") & 8#022) == 0)) || exit 0
    fi
    extra=""
    if [[ $result != running ]]; then
      printf -v extra ',"ended":%(%s)T' -1
    elif restart_safe; then
      extra=',"restartSafe":true'
    fi
    # Only a failed record carries the message, and says that the journal is
    # still there: the next run goes on with this update, and the checkout's
    # changes are the updater's.
    if [[ $result == failed ]]; then
      if [[ -e $JOURNAL ]]; then extra+=',"unfinished":true'; fi
      if [[ -n $message ]]; then extra+=",\"message\":\"$(public_message "$message")\""; fi
    fi
    tmp=$(mktemp "$dir/.progress.XXXXXXXXXX") || exit 0
    if printf '{"attempt":"%s","phase":"%s","result":"%s","pid":%s,"pidStart":"%s","boot":"%s","target":"%s","started":%s,"phases":[%s]%s}\n' \
      "$ATTEMPT" "$PHASE" "$result" "$$" "$PROC_START" "$BOOT_ID" \
      "$TARGET_TAG" "$PROGRESS_STARTED" "$PROGRESS_PHASES" "$extra" >"$tmp" &&
      chmod 644 "$tmp" && mv -f "$tmp" "$PROGRESS_FILE"; then
      exit 0
    fi
    rm -f "$tmp"
  ) 2>/dev/null || true
}

# Sets PHASE and notes when it started. A rollback enters no phase of its
# own: its time counts in the phase that failed, until recovery-failed.
enter_phase() {
  PHASE=$1
  # The server reads at most 64 phases; an attempt enters about a dozen.
  if ((PROGRESS_PHASE_COUNT < 64)); then
    local now
    printf -v now '%(%s)T' -1
    PROGRESS_PHASES+="${PROGRESS_PHASES:+,}[\"$1\",$now]"
    PROGRESS_PHASE_COUNT=$((PROGRESS_PHASE_COUNT + 1))
  fi
}

phase() {
  enter_phase "$1"
  log "--- $1"
  write_status running ""
}

die() {
  trap - ERR
  log "ERROR: $*"
  write_status failed "$*"
  hand_to_resume
  exit 1
}

# A failed run that leaves its journal starts the resume itself: only the update
# unit has an OnFailure=, not a run in a shell or by isomux-rescue rollback. The
# lock goes first, because the resume gives up without it.
hand_to_resume() {
  [[ -n $UPDATE_LOCKED && -e $JOURNAL ]] || return 0
  ! shutting_down || return 0
  exec 9>&-
  svc start --no-block "$RESUME_SERVICE" 2>/dev/null || true
}

# The end of a message about a recovery that failed. $1: what a person can do.
goes_on() {
  if [[ -n $RESUME_ARMED && -e $JOURNAL ]]; then
    printf 'The server tries again by itself. If that keeps failing, %s' "$1"
  else
    printf 'To finish or roll back the update, %s, then run it again' "$1"
  fi
}

# --- Config -----------------------------------------------------------------

load_config() {
  [[ -r $CONF ]] || die "config not readable: $CONF (is Isomux installed with the updater?)"
  # Literal key=value parser - the file is NEVER sourced. In system mode this
  # runs as root and the config carries installer-parameter-derived values
  # (REPO_URL), so a value must stay data under all circumstances: shell
  # metacharacters are inert here, an embedded newline turns into an
  # unknown-key refusal, and unknown keys fail closed.
  local line key value
  while IFS= read -r line || [[ -n $line ]]; do
    [[ -z $line || $line == \#* ]] && continue
    [[ $line == *=* ]] || die "malformed line in $CONF: $line"
    key=${line%%=*}
    value=${line#*=}
    case $key in
      DEPLOYMENT_KIND | REPO_DIR | REPO_URL | SERVICE_NAME | SERVICE_KIND | SERVICE_USER | STATE_ROOT | SNAPSHOT_DIR | STATUS_DIR | BUN | BASE_URL | UPDATER_PATH | READY_TIMEOUT_S | RESUME_READY_TIMEOUT_S)
        printf -v "$key" '%s' "$value"
        ;;
      *) die "unknown key in $CONF: $key" ;;
    esac
  done <"$CONF"
  local k
  DEPLOYMENT_KIND=${DEPLOYMENT_KIND:-git}
  local required="REPO_URL SERVICE_NAME SERVICE_KIND STATUS_DIR BASE_URL"
  case $DEPLOYMENT_KIND in
    git) required+=" REPO_DIR BUN" ;;
    container) [[ $EUID -eq 0 && ${SERVICE_KIND:-} == system && ${SERVICE_NAME:-} == isomux-container ]] || die "container updates need the root container service" ;;
    *) die "unknown DEPLOYMENT_KIND" ;;
  esac
  for k in $required; do
    [[ -n ${!k:-} ]] || die "config is missing $k: $CONF"
  done
  # Defense in depth on the one externally-influenced value: a git URL or
  # path from this conservative charset can be passed to git safely and
  # cannot smuggle options (no leading dash) or shell syntax.
  [[ $REPO_URL =~ ^[A-Za-z0-9@:/._+~][A-Za-z0-9@:/._+~-]*$ ]] ||
    die "REPO_URL is not a plain git URL/path: $REPO_URL"
  case $SERVICE_KIND in
    system)
      [[ $EUID -eq 0 ]] || die "SERVICE_KIND=system needs root (systemctl + runuser)"
      if [[ $DEPLOYMENT_KIND == git ]]; then
      [[ -n ${SERVICE_USER:-} ]] || die "config is missing SERVICE_USER"
      SERVICE_USER_HOME=$(getent passwd "$SERVICE_USER" | cut -d: -f6)
      [[ -n $SERVICE_USER_HOME ]] || die "no such user: $SERVICE_USER"
      fi
      ;;
    user) ;;
    *) die "SERVICE_KIND must be system or user: $SERVICE_KIND" ;;
  esac
  READY_TIMEOUT_S=${READY_TIMEOUT_S:-90}
  UPDATER_PATH=${UPDATER_PATH:-}
  TRUST_REPO=$STATUS_DIR/trust.git
  INSTALLED_RELEASE=$STATUS_DIR/installed-release
  JOURNAL=$STATUS_DIR/update-journal
  RESUME_COPY=$STATUS_DIR/resume-updater
  CONTAINER_PREVIOUS=$STATUS_DIR/container-previous
  # A machine that boots starts everything at once.
  RESUME_READY_TIMEOUT_S=${RESUME_READY_TIMEOUT_S:-$((READY_TIMEOUT_S > 300 ? READY_TIMEOUT_S : 300))}
  # Beside the state root, the service user's own: the small state copy, the
  # mark of its restore, and the prefix of what a restore replaced.
  if [[ $DEPLOYMENT_KIND == git && -n ${STATE_ROOT:-} ]]; then
    SMALL_STATE_COPY=$STATE_ROOT-before-update
    SMALL_STATE_MARK=$STATE_ROOT-before-update.restoring
    SMALL_STATE_REPLACED=$STATE_ROOT-replaced-by-rollback
  fi
}

# git/bun act on the checkout as the service user in system mode (the repo is
# owned by it), directly otherwise. Same HOME pinning and folder as the installer.
as_repo_user() {
  if [[ $SERVICE_KIND == system ]]; then
    shielded runuser -u "$SERVICE_USER" -- env -C / "HOME=$SERVICE_USER_HOME" "$@"
  else
    shielded "$@"
  fi
}

# git in the checkout. fsync: a power cut must not leave empty objects or refs.
repo_git() { as_repo_user git -c core.fsync=all -C "$REPO_DIR" "$@"; }

svc() {
  if [[ $SERVICE_KIND == system ]]; then
    shielded systemctl "$@"
  else
    shielded systemctl --user "$@"
  fi
}

# In a recovery, a command that ignores stop signals: a second signal goes to
# the whole control group and must not end the step it is in.
shielded() {
  if [[ -n $RECOVERING ]]; then
    (
      trap '' TERM INT HUP
      exec "$@"
    )
  else
    "$@"
  fi
}

# The machine (or the user's manager) is going down: nothing can be started,
# and the power can go at any time.
shutting_down() {
  [[ $(systemctl is-system-running 2>/dev/null) == stopping ]] ||
    { [[ $SERVICE_KIND == user ]] && [[ $(systemctl --user is-system-running 2>/dev/null) == stopping ]]; }
}

# Writes what the update changed to the disk. A journal phase that calls a
# release whole comes after it.
sync_disk() {
  # The images are in docker's folder, wherever that is.
  [[ $DEPLOYMENT_KIND == git ]] || { sync; return; }
  local path paths=()
  for path in "$REPO_DIR" "$(dirname "$BUN")" "$(bun_dir)" "$STATUS_DIR"; do
    [[ ! -e $path ]] || paths+=("$path")
  done
  sync -f "${paths[@]}"
}

# systemctl stop already blocks, but "inactive before touching state" is the
# safety property rollback rests on, so verify it rather than trust it.
wait_inactive() {
  local deadline=$((SECONDS + 60)) state
  while :; do
    state=$(svc is-active "$SERVICE_NAME" 2>/dev/null) || true
    [[ $state != active && $state != deactivating ]] && return 0
    if ((SECONDS >= deadline)); then
      log "ERROR: service did not stop within 60s (state: $state)"
      return 1
    fi
    sleep 1
  done
}

# Install the system dependencies the TARGET release needs (apt packages,
# the headless browser) by running THAT release's own installer in its
# deps-only mode. The release's installer is the single declaration of what the
# release requires, so nothing here keeps a second copy of the list. Without
# this the updater only ever moves the checkout, and a box installed before a
# new dependency landed stays broken through every update.
#
# Trust: the bytes come from the ROOT-OWNED trust repo at the resolved commit,
# exactly like the installed-updater refresh - never from $REPO_DIR, which the
# service user (the one agents run shell as) can write.
#
# Runs BEFORE the checkout, so a failure leaves nothing of isomux's to undo:
# the service is still up on the old code, and node_modules and ui/dist are
# untouched. (Host packages are a different matter - a failed apt run can leave
# them partly changed, and that is not rolled back.)
#
# Skipped with a note where the box cannot or should not do this: a user-kind
# (dev) box has no root, a box without apt manages its own packages, and a
# target release from before this mode existed has no deps-only entry point.
#
# Dependencies are NOT undone by a later rollback. They are additive, and the
# old version runs fine with newer packages installed.
sync_system_deps() {
  local target=$1
  if [[ $SERVICE_KIND != system ]]; then
    log "SERVICE_KIND=$SERVICE_KIND: skipping the system-dependency sync (it needs root)"
    return 0
  fi
  if ! command -v apt-get >/dev/null; then
    # A system-kind box is expected to have apt (the installer requires it), so
    # this skip can leave the office degraded in ways /readyz cannot see. The
    # update still succeeds, but the success is qualified: the warning is
    # carried into the final status.json so it stays visible, not a log line
    # that scrolls away.
    add_deps_warning "system dependencies were not synced (no apt-get on this box); if $TARGET_TAG needs new system packages, install them yourself"
    log "warning: $DEPS_WARNING"
    return 0
  fi
  local installer rc=0
  installer=$(mktemp /tmp/isomux-deps.XXXXXXXXXX)
  chmod 700 "$installer"
  if ! git -C "$TRUST_REPO" cat-file -p "$target:deploy/install.sh" >"$installer" 2>/dev/null; then
    rm -f "$installer"
    log "note: $TARGET_TAG carries no deploy/install.sh; skipping the system-dependency sync"
    return 0
  fi
  # Capability probe. The exact protocol assignment, anchored - not a mention
  # of the flag: header docs mention it, and running an installer that only
  # TALKS about the mode would run a FULL install, as root, on a live box.
  if ! grep -qx 'ISOMUX_INSTALL_DEPS_MODE_VERSION=1' "$installer"; then
    rm -f "$installer"
    log "note: $TARGET_TAG's installer has no deps-only mode; skipping the system-dependency sync"
    return 0
  fi
  log "installing $TARGET_TAG's system dependencies"
  # ISOMUX_KEPT_BRANCH goes also when it is empty: an installer that finds it
  # unset runs under an updater that keeps no commits, and does it itself.
  # Fixed environment, deliberately: this script's contract is that
  # configuration comes from the root-of-trust conf and nothing else, and the
  # installer reads env vars that would quietly change what it does - an
  # inherited DRY_RUN would turn the sync into a no-op that reports success,
  # and an inherited INSTALL_CALLBACK_URL would post about an install nobody
  # ran. Constants rather than "$PATH"/"$HOME": this runs as root, so nothing
  # caller-controlled should reach it at all.
  local output warning
  output=$(mktemp /tmp/isomux-deps-output.XXXXXXXXXX)
  env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    HOME=/root ISOMUX_DEPS_ONLY=1 ISOMUX_KEPT_BRANCH="$KEPT_BRANCH" \
    /bin/bash "$installer" >"$output" 2>&1 || rc=$?
  grep -v 'ISOMUX_UPDATE_WARNING=' "$output" || true
  while IFS= read -r warning; do
    warning=${warning#*ISOMUX_UPDATE_WARNING=}
    add_deps_warning "$warning"
  done < <(grep 'ISOMUX_UPDATE_WARNING=' "$output" || true)
  rm -f "$output"
  rm -f "$installer"
  return "$rc"
}

# --- Side-by-side Bun ---------------------------------------------------------
#
# Each Bun version lives in $(bun_dir)/<version>/bun, and $BUN (the path the
# service runs) is a hardlink of one of them. A release whose package.json pins
# another Bun gets it through ITS OWN installer (ISOMUX_BUN_ONLY=1), read from
# the root-owned trust repo like the dependency sync: the installer carries the
# pin and the download checksums, and keeps the old Bun beside the new one.
# restore_bun points $BUN back at the old one on a rollback.
#
# The first update that carries this runs an older installed updater, which
# has none of it: the target's deps-only mode switches Bun on that update (on a
# system box with apt), and that update's rollback runs the old code on the new
# Bun. A user-kind or no-apt box switches on the update after.
#
# Container installs never come here: the image carries its own Bun.

# Where the versions live: root-owned on a system box, the user's own on a
# user-kind box.
bun_dir() {
  if [[ $SERVICE_KIND == system ]]; then
    printf '%s\n' /usr/local/lib/isomux/bun
  else
    printf '%s\n' "$STATUS_DIR/bun"
  fi
}

bun_running() { "$BUN" --version 2>/dev/null || true; }

# The target's installer, extracted from the trust objects into a new temp file
# whose path is printed, or nothing when it has no Bun mode. The exact protocol
# assignment, anchored, as for the deps-only mode: an installer that only
# mentions the mode would run a FULL install.
bun_mode_installer() {
  local installer
  installer=$(mktemp /tmp/isomux-bun.XXXXXXXXXX) || return 0
  chmod 700 "$installer"
  if git -C "$TRUST_REPO" cat-file -p "$target_commit:deploy/install.sh" >"$installer" 2>/dev/null &&
    grep -qx 'ISOMUX_INSTALL_BUN_MODE_VERSION=1' "$installer"; then
    printf '%s\n' "$installer"
  else
    rm -f "$installer"
  fi
}

# True when the target pins a Bun this box does not run and its installer can
# switch to it.
bun_switch_needed() {
  [[ -n $TARGET_BUN && $TARGET_BUN != "$(bun_running)" ]] || return 1
  local installer
  installer=$(bun_mode_installer)
  [[ -n $installer ]] || return 1
  rm -f "$installer"
}

# Install the target release's pinned Bun beside the current one and switch
# $BUN to it, through the target's own installer (ISOMUX_BUN_ONLY=1). A failure
# returns through the ERR trap, whose deps arm points $BUN back and fails the
# update before the checkout.
sync_bun() {
  local have
  have=$(bun_running)
  [[ -n $TARGET_BUN && $TARGET_BUN != "$have" ]] || return 0
  local installer
  installer=$(bun_mode_installer)
  if [[ -z $installer ]]; then
    log "warning: $TARGET_TAG pins bun@$TARGET_BUN but $BUN is ${have:-unknown}, and its installer cannot install that Bun; if the new version fails to start, that mismatch is the first suspect"
    return 0
  fi
  log "installing bun@$TARGET_BUN beside bun ${have:-unknown}"
  # Fixed environment, as for the dependency sync: nothing caller-controlled
  # reaches the installer (an inherited DRY_RUN would report a switch that
  # never happened).
  local home=/root rc=0
  [[ $SERVICE_KIND == system ]] || home=$HOME
  env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    HOME="$home" ISOMUX_BUN_ONLY=1 ISOMUX_BUN_LINK="$BUN" ISOMUX_BUN_DIR="$(bun_dir)" \
    /bin/bash "$installer" || rc=$?
  rm -f "$installer"
  if ((rc != 0)) || [[ $(bun_running) != "$TARGET_BUN" ]]; then
    BUN_SWITCH_FAILED=1
    return 1
  fi
}

# Point $BUN back at the Bun the box ran before this update, by rename, so a
# process that runs the current file keeps it.
restore_bun() {
  [[ -n $OLD_BUN_VERSION && $(bun_running) != "$OLD_BUN_VERSION" ]] || return 0
  local kept tmp
  kept=$(bun_dir)/$OLD_BUN_VERSION/bun
  if [[ ! -x $kept ]]; then
    log "warning: bun $OLD_BUN_VERSION is not in $(bun_dir); $BUN stays on bun $(bun_running)"
    return 1
  fi
  tmp="$(dirname "$BUN")/.bun-restore.$$"
  rm -f "$tmp"
  if { ln "$kept" "$tmp" 2>/dev/null || cp -p "$kept" "$tmp"; } && mv -fT "$tmp" "$BUN"; then
    log "switched $BUN back to bun $OLD_BUN_VERSION"
  else
    rm -f "$tmp"
    log "warning: could not switch $BUN back to bun $OLD_BUN_VERSION; it stays on bun $(bun_running)"
    return 1
  fi
}

# Keep only the Bun $BUN runs and the one before it (for the next rollback).
# Only directory names that look like versions are touched.
prune_bun() {
  local dir cur entry name
  dir=$(bun_dir)
  [[ -d $dir ]] || return 0
  cur=$(bun_running)
  [[ -n $cur ]] || return 0
  for entry in "$dir"/*; do
    name=${entry##*/}
    [[ -d $entry && ! -L $entry && $name =~ $BUN_VERSION_RE ]] || continue
    [[ $name == "$cur" || $name == "$OLD_BUN_VERSION" ]] && continue
    rm -rf -- "$entry" || log "warning: could not remove the old bun $name from $dir"
  done
}

# $STATUS_DIR/deps-synced holds the commit of the last update that synced its
# system dependencies and then completed. The already-on-target arm reads it:
# a box can run the target code with the tag recorded and still never have had
# that release's dependencies (an older updater moved its checkout). A box with
# no record syncs once. Written only at finalize, so a failed run syncs again
# on its retry.
deps_synced_for() {
  local recorded=""
  read -r recorded 2>/dev/null <"$STATUS_DIR/deps-synced" || true
  [[ $recorded == "$1" ]]
}

record_deps_synced() {
  { printf '%s\n' "$1" >"$STATUS_DIR/deps-synced.tmp" &&
    mv -f "$STATUS_DIR/deps-synced.tmp" "$STATUS_DIR/deps-synced"; } 2>/dev/null ||
    log "warning: could not record the dependency sync for $TARGET_TAG; the next update to it syncs again"
}

# Strictly older in CalVer order.
calver_older() {
  [[ $1 != "$2" && $(printf '%s\n' "$1" "$2" | sort -V | head -1) == "$1" ]]
}

# The root-owned record of the release a git install runs. A missing or
# malformed record reads as empty.
read_installed_release() {
  local recorded=""
  read -r recorded 2>/dev/null <"$INSTALLED_RELEASE" || true
  [[ $recorded =~ $CALVER_RE ]] || recorded=""
  printf '%s' "$recorded"
}

# Writes $1 into the record file $2 in $STATUS_DIR, atomically.
write_release_record() {
  local tmp
  tmp=$(mktemp "$STATUS_DIR/.release-record.XXXXXXXXXX" 2>/dev/null) || return 1
  if { printf '%s\n' "$1" >"$tmp" && mv -fT "$tmp" "$2"; } 2>/dev/null; then
    return 0
  fi
  rm -f "$tmp"
  return 1
}

write_installed_release() { write_release_record "$1" "$INSTALLED_RELEASE"; }

# The journal: where this update came from, what it updates to, and what is on
# the disk now (phase), for a run or a boot after this one was cut:
#   deps      the old release; only Bun, packages and Caddy can have changed
#   mixed     can be parts of two releases, on the way to the target
#   whole     the target, not yet seen answering
#   landed    the target, which answered; only the records are missing
#   back      can be parts of two releases, on the way back
#   restored  the old release, not yet seen answering
# The gate on the office's unit refuses a start in mixed and back. fsync before
# the rename, so a power loss leaves the old journal or the whole new one.
# target_commit is a local of the callers (main, resume_update).
write_update_journal() {
  local tmp
  tmp=$(mktemp "$STATUS_DIR/.update-journal.XXXXXXXXXX" 2>/dev/null) || return 1
  if { printf 'commit=%s\nbun=%s\ntarget=%s\ntarget_commit=%s\nprev=%s\nstarted=%s\nphase=%s\n' \
    "$OLD_COMMIT" "$OLD_BUN_VERSION" "$TARGET_TAG" "$target_commit" \
    "$PREV_RELEASE" "$JOURNAL_STARTED" "$1" >"$tmp" &&
    sync "$tmp" && mv -fT "$tmp" "$JOURNAL"; } 2>/dev/null; then
    sync "$STATUS_DIR" 2>/dev/null || true
    JOURNAL_PHASE=$1
    return 0
  fi
  rm -f "$tmp"
  return 1
}

# A journal from an earlier run sets JOURNALED, OLD_COMMIT, OLD_BUN_VERSION and
# JOURNAL_*, and in a resume also TARGET_TAG and target_commit. Only a whole
# journal counts: the seven lines of write_update_journal, or the two lines of
# an updater from before the phases (commit and bun), which can stand for any
# disk and reads as "back". Any other is ignored, so the run acts as if there
# were none; one that cannot be read or checked now ends the run and stays. The
# Bun version becomes a path in restore_bun.
read_update_journal() {
  [[ -e $JOURNAL ]] || return 0
  local -a lines=()
  local -A field=()
  local line keys="" whole="" found
  mapfile -t lines 2>/dev/null <"$JOURNAL" || journal_unchecked
  for line in "${lines[@]}"; do
    keys+="${line%%=*} "
    field[${line%%=*}.]=${line#*=}
  done
  local commit=${field[commit.]:-} bun=${field[bun.]:-}
  if [[ $commit =~ ^[0-9a-f]{40}$ && (-z $bun || $bun =~ $BUN_VERSION_RE) ]]; then
    case $keys in
      "commit bun ") whole=1 ;;
      "commit bun target target_commit prev started phase ")
        # An empty target: the resume of a two-line journal could not tell it.
        [[ (-z ${field[target.]} || ${field[target.]} =~ $CALVER_RE) &&
          ${field[target_commit.]} =~ ^([0-9a-f]{40})?$ &&
          (-z ${field[prev.]} || ${field[prev.]} =~ $CALVER_RE) &&
          ${field[started.]} =~ ^[0-9]{1,12}$ &&
          ${field[phase.]} =~ ^(deps|mixed|whole|landed|back|restored)$ ]] && whole=1
        ;;
    esac
  fi
  if [[ $DEPLOYMENT_KIND == container ]]; then
    # The way back is the copy, which is on the disk before the journal.
    [[ -f $CONTAINER_PREVIOUS$CONTAINER_DIR/release ]] || whole=""
  elif [[ -n $whole ]]; then
    # Its answer names the object: an exit code can be that of runuser, or of a
    # git that could not run.
    found=$(repair_head "$commit" && repo_git cat-file --batch-check <<<"$commit" 2>/dev/null) || found=""
    case $found in
      "$commit commit "*) ;;
      "$commit "*) whole="" ;;
      *) journal_unchecked ;;
    esac
  fi
  if [[ -n $whole ]]; then
    JOURNALED=1
    OLD_COMMIT=$commit
    OLD_BUN_VERSION=$bun
    JOURNAL_PHASE=${field[phase.]:-back}
    JOURNAL_STARTED=${field[started.]:-}
    JOURNAL_PREV=${field[prev.]:-}
    JOURNAL_TARGET=${field[target.]:-}
    JOURNAL_TARGET_COMMIT=${field[target_commit.]:-}
    # An older updater wrote its journal once, when it started.
    [[ -n $JOURNAL_STARTED ]] || JOURNAL_STARTED=$(stat -c %Y "$JOURNAL" 2>/dev/null) || JOURNAL_STARTED=0
    [[ -n $RESUMING ]] || return 0
    TARGET_TAG=$JOURNAL_TARGET
    target_commit=$JOURNAL_TARGET_COMMIT
    if [[ ${#lines[@]} -eq 2 ]]; then
      # The older updater fetched its target last.
      target_commit=$(git -C "$TRUST_REPO" rev-parse -q --verify 'FETCH_HEAD^{commit}' 2>/dev/null) || target_commit=""
      [[ -z $target_commit ]] ||
        TARGET_TAG=$(git -C "$TRUST_REPO" tag --points-at "$target_commit" 2>/dev/null | grep -E "$CALVER_RE" | sort -V | tail -1) || TARGET_TAG=""
      PREV_RELEASE=$(read_installed_release)
    else
      PREV_RELEASE=$JOURNAL_PREV
    fi
  else
    log "warning: ignoring $JOURNAL: it does not name what this update replaced"
  fi
}

journal_unchecked() {
  local message="an earlier update did not finish, and git could not check its record in $REPO_DIR"
  [[ -z $RESUMING ]] || resume_failed "$message. $(goes_on "look at the log of $RESUME_SERVICE")"
  die "$message. Try again in a few minutes"
}

# A power cut can leave an empty HEAD, with which git finds no repository. HEAD
# is the checkout's record of where it is; the take-back sets it again.
repair_head() {
  local head_file=$REPO_DIR/.git/HEAD content
  content=$(tr -d '\0' <"$head_file" 2>/dev/null) || content=""
  # shellcheck disable=SC2016 # the shell of the service user expands them
  [[ $content =~ ^(ref:\ refs/.+|[0-9a-f]{40,64})$ ]] ||
    as_repo_user sh -c 'printf "%s\n" "$1" >"$2.new" && mv -f "$2.new" "$2"' _ "$1" "$head_file"
}

# Epoch seconds of this boot.
boot_time() { sed -n 's/^btime //p' /proc/stat; }

# git's lock files that a cut left. In the updater's own repository every one
# is stale: this run holds the update lock. In the checkout they are stale when
# the journal is there, and else when they are older than this boot.
clear_git_locks() {
  local lock boot
  if [[ -d $TRUST_REPO ]]; then
    find "$TRUST_REPO" -maxdepth 1 -name '*.lock' -type f -delete 2>/dev/null || true
    find "$TRUST_REPO/refs" -name '*.lock' -type f -delete 2>/dev/null || true
  fi
  boot=$(boot_time) || boot=0
  for lock in index.lock HEAD.lock packed-refs.lock shallow.lock "refs/tags/$TARGET_TAG.lock"; do
    lock=$REPO_DIR/.git/$lock
    [[ -f $lock ]] || continue
    [[ -n $JOURNALED || $(stat -c %Y "$lock" 2>/dev/null || echo 9999999999) -lt ${boot:-0} ]] || continue
    as_repo_user rm -f "$lock"
    log "removed $lock, which an interrupted update left"
  done
}

# After a hard cut a file can be empty or torn while git's index, or bun install,
# takes it for whole: drop the index, node_modules and what the update put in
# Bun's cache. By the time of the change of a package's folder: its files carry
# the times of the archive.
distrust_packages() {
  # shellcheck disable=SC2016 # the shell of the service user expands them
  as_repo_user bash -c '
    cd "$1" && rm -f .git/index && rm -rf node_modules || exit 1
    cache=${BUN_INSTALL_CACHE_DIR:-${BUN_INSTALL:-$HOME/.bun}/install/cache}
    [[ -d $cache ]] || exit 0
    find "$cache" -mindepth 1 -maxdepth 1 ! -name "@*" -newerct "@$2" -exec rm -rf {} +
    find "$cache" -mindepth 2 -maxdepth 2 -path "$cache/@*" -newerct "@$2" -exec rm -rf {} +
  ' _ "$REPO_DIR" "$JOURNAL_STARTED"
}

clear_update_journal() {
  if rm -f "$JOURNAL" 2>/dev/null; then
    sync "$STATUS_DIR" 2>/dev/null || true
    return 0
  fi
  add_deps_warning "could not remove $JOURNAL; remove it before the next update"
  log "warning: could not remove $JOURNAL; remove it before the next update"
}

# The end of an update that landed or was taken back. A sync that was cut can
# leave dpkg half configured and Caddy masked: the target's own installer
# repairs both, and a failure is a warning.
settle_update() {
  if [[ $DEPLOYMENT_KIND == git && (-n $JOURNALED || -e $STATUS_DIR/caddy-snapshot) ]]; then
    repair_system_deps || {
      add_deps_warning "the system packages or Caddy may still be as the interrupted update left them. Check: systemctl status caddy"
      log "warning: could not repair the interrupted dependency sync"
    }
  fi
  clear_update_journal
  [[ ! -e $JOURNAL ]] || return 0
  drop_small_state
  if [[ $DEPLOYMENT_KIND == container ]]; then
    # A run that a cut ended also leaves its stage.
    rm -rf -- "$CONTAINER_PREVIOUS" "$STATUS_DIR"/release.* || log "warning: could not remove $CONTAINER_PREVIOUS"
  fi
}

repair_system_deps() {
  [[ $SERVICE_KIND == system ]] && command -v apt-get >/dev/null || return 0
  local installer rc=0
  [[ -n $target_commit ]] || return 1
  installer=$(mktemp /tmp/isomux-deps.XXXXXXXXXX) || return 1
  if ! git -C "$TRUST_REPO" cat-file -p "$target_commit:deploy/install.sh" >"$installer" 2>/dev/null; then
    rc=1
  elif grep -qx 'ISOMUX_INSTALL_DEPS_RECOVER_VERSION=1' "$installer"; then
    # Fixed environment, as for the dependency sync.
    env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
      HOME=/root ISOMUX_DEPS_RECOVER=1 /bin/bash "$installer" || rc=$?
  fi
  rm -f "$installer"
  return "$rc"
}

record_installed_release() {
  write_installed_release "$TARGET_TAG" ||
    add_deps_warning "could not record $TARGET_TAG as the installed release in $INSTALLED_RELEASE, so a later update may be refused as a downgrade"
}

# The release this update replaced, when this box ran it and it is not the
# target (a repair of the same release keeps the old record).
record_previous_release() {
  [[ $1 =~ $CALVER_RE && $1 != "$TARGET_TAG" ]] || return 0
  write_release_record "$1" "$STATUS_DIR/previous-release" ||
    add_deps_warning "could not record $1 as the previous release in $STATUS_DIR/previous-release, so name the release when you run isomux-rescue rollback"
}

# The target's scripts/update.sh in the ROOT-OWNED trust objects. The
# service checkout must never be the source: the service user (which agents
# run as) could have replaced scripts/update.sh there while the new server
# was already running.
target_has_updater() {
  git -C "$TRUST_REPO" cat-file -e "$target_commit:scripts/update.sh" 2>/dev/null
}

# Installs the target's updater at $UPDATER_PATH. Guarded: a failure is a
# warning in the final status, and a run of the same update installs it then
# (updater_lags).
refresh_installed_updater() {
  [[ -n $UPDATER_PATH ]] || return 0
  if ! target_has_updater; then
    log "note: $TARGET_TAG carries no scripts/update.sh; leaving the installed updater as is"
    return 0
  fi
  local newupd
  if newupd=$(mktemp /tmp/isomux-update-new.XXXXXXXXXX 2>/dev/null) &&
    git -C "$TRUST_REPO" cat-file -p "$target_commit:scripts/update.sh" >"$newupd" 2>/dev/null &&
    install -m 755 "$newupd" "$UPDATER_PATH.new" 2>/dev/null &&
    sync "$UPDATER_PATH.new" 2>/dev/null &&
    mv -fT "$UPDATER_PATH.new" "$UPDATER_PATH" 2>/dev/null; then
    rm -f "$newupd" 2>/dev/null || true
    return 0
  fi
  [[ -z ${newupd:-} ]] || rm -f "$newupd" 2>/dev/null || true
  rm -f "$UPDATER_PATH.new" 2>/dev/null || true
  add_deps_warning "could not install $TARGET_TAG's updater at $UPDATER_PATH; run the update to $TARGET_TAG again to install it"
  log "warning: could not install $TARGET_TAG's updater at $UPDATER_PATH"
}

# True when the installed updater is not the target's: a refresh failed, or
# an earlier run ended before it. With no installed updater configured, or a
# target that ships none, there is nothing to catch up.
updater_lags() {
  [[ -n $UPDATER_PATH ]] && target_has_updater || return 1
  ! git -C "$TRUST_REPO" cat-file -p "$target_commit:scripts/update.sh" 2>/dev/null |
    cmp -s - "$UPDATER_PATH" 2>/dev/null
}

# The already-on-target arm's finalize, after its restart or for a record
# that lags. deps-synced last, as in git_finalize. A repair of the same
# release keeps the previous-release record.
repair_finalize() {
  record_installed_release
  refresh_installed_updater
  record_deps_synced "$target_commit"
  settle_update
}

# A locked office (a marker, or a /readyz that says so) takes only a release
# that has locked mode: an older one reads no marker and would start every
# agent, schedule, webhook and app again. And only while its unit is enabled:
# lockdown --stop disables it because its HTTP surface is the hole, and the
# update would start it. Before any change.
lock_gate() {
  local body
  # A container stopped by lockdown --stop shows root no marker (the state
  # marker is in its volume) and answers no ready check: its lock cannot be
  # seen, so a disabled unit is refused before the detection.
  if [[ $DEPLOYMENT_KIND == container ]] && ! svc is-enabled "$SERVICE_NAME" >/dev/null 2>&1; then
    die "the office's service is disabled, as lockdown --stop leaves it, and the update would start it. Start it first: systemctl enable --now $SERVICE_NAME (a locked office starts locked)"
  fi
  if [[ ! -e $(dirname "$CONF")/lockdown ]] &&
    ! [[ $DEPLOYMENT_KIND == git && -n ${STATE_ROOT:-} && -e $STATE_ROOT/LOCKDOWN ]] &&
    ! { body=$(curl -fsS --max-time 5 "$BASE_URL/readyz" 2>/dev/null) && [[ $body == locked ]]; }; then
    return 0
  fi
  git -C "$TRUST_REPO" cat-file -e "$target_commit:server/lockdown.ts" 2>/dev/null ||
    die "the office is locked, and $TARGET_TAG has no locked mode: it would start the office unlocked. Unlock first (isomux-rescue unlock), or pick a release that has locked mode"
  svc is-enabled "$SERVICE_NAME" >/dev/null 2>&1 ||
    die "the office is locked and its service is disabled (lockdown --stop), and the update would start it. Start it first: systemctl enable --now $SERVICE_NAME (it starts locked)"
  log "the office is locked; $TARGET_TAG has locked mode, so it stays locked"
}

# The downgrade gate on root-owned state only: the service user can rewrite
# the checkout's history (a graft, a shallow entry, an orphan commit) or move
# it to an older release, so nothing from the checkout decides here. Without a
# record (boxes from before it existed), the newest release the trust repo
# fetched for an earlier update is the basis, recorded at once so a later
# failed update cannot raise it.
git_release_gate() {
  local basis
  basis=$(read_installed_release)
  if [[ -z $basis ]]; then
    basis=$(git -C "$TRUST_REPO" tag -l 'v*' | grep -E "$CALVER_RE" | grep -vxF "$TARGET_TAG" | sort -V | tail -1) || basis=""
    if [[ -z $basis ]]; then
      log "no record of the installed release; only the checkout's history can refuse a downgrade"
      return 0
    fi
    log "no record of the installed release; recording $basis, the newest release an earlier update fetched"
    write_installed_release "$basis" || log "warning: could not record $basis in $INSTALLED_RELEASE"
  else
    PREV_RELEASE=$basis
  fi
  if calver_older "$TARGET_TAG" "$basis"; then
    [[ -n $ALLOW_DOWNGRADE ]] ||
      die "$TARGET_TAG is older than the installed $basis; pass --allow-downgrade to do this anyway"
    log "downgrading $basis -> $TARGET_TAG (--allow-downgrade)"
  fi
}

ready_poll() {
  local deadline=$((SECONDS + $1))
  until curl -fsS -o /dev/null --max-time 5 "$BASE_URL/readyz" 2>/dev/null; do
    ((SECONDS < deadline)) || return 1
    sleep 2
  done
}

# The office's unit runs and its /readyz answers within $1 seconds (0: one
# probe). A unit that does not run fails at once, with no poll.
office_answers() {
  svc is-active --quiet "$SERVICE_NAME" 2>/dev/null && ready_poll "$1"
}

# What a failure that never touched the service says of it: what this run
# sees now, not what the run found at its start.
office_seen() {
  if ! svc is-active --quiet "$SERVICE_NAME" 2>/dev/null; then
    printf 'the service is stopped'
  elif ready_poll 0; then
    printf 'the service is still running %s' "$OLD_DESC"
  else
    printf 'the service is running but does not answer'
  fi
}

check_public_front_door() {
  [[ $SERVICE_KIND == system ]] || return 0
  systemctl cat caddy >/dev/null 2>&1 || return 0
  if ! systemctl is-active --quiet caddy; then
    local warning="Caddy is down; the office's public URL may be down. Check: systemctl status caddy"
    log "warning: $warning"
    add_deps_warning "$warning"
  fi
}

# --- Small state copy ---------------------------------------------------------
#
# A release from before v2026.10.11 cannot use the state a newer one leaves: its
# task board is a file the newer one deletes, and the oldest do not start. So
# the newer release copies the files at the top of the state root at its first
# boot, before it writes (server/state-before-update.ts), and a rollback puts
# them back. A copy means that newer code has started on this state. Logs and
# the other folders stay as they are.
#
# Order, so that a cut at any moment leaves a run that can go on: a restore
# holds a mark from before its first file to after its last, and starts again
# from the first file; the journal goes (or names the running release) before
# the copy goes, and the copy goes in one step (a rename), because a half copy
# must never go back. What a restore replaces is kept, each time in a new
# folder, which has its name only when it is whole.
#
# The service user owns all of it and does all the work on it.

small_state_there() {
  [[ -n $SMALL_STATE_COPY ]] && as_repo_user test -d "$SMALL_STATE_COPY"
}
small_state_restoring() {
  [[ -n $SMALL_STATE_COPY ]] && as_repo_user test -e "$SMALL_STATE_MARK"
}

# Puts the copy back, with the office stopped. The copy stays. A release that
# makes the copy itself reads its own state: a copy beside it is a leftover.
restore_small_state() {
  small_state_restoring || { small_state_there && ! makes_state_copy "$OLD_COMMIT"; } || return 0
  log "putting back the settings and tasks from before the update"
  # shellcheck disable=SC2016 # it runs in the service user's shell
  as_repo_user bash -c '
    set -euo pipefail
    shopt -s nullglob dotglob
    umask 077
    root=$1 copy=$2 mark=$3 kept=$4 tmp=$5 again=$6 n=2
    if [[ ! -d $copy ]]; then
      rm -f -- "$mark"
      exit 0
    fi
    # A resume tries again for as long as it takes, and no office ran since the
    # first try: the folder of that try holds what the restore replaces. With no
    # journal an office can have run.
    first=""
    [[ -z $again ]] || first=$(cat -- "$mark" 2>/dev/null) || first=""
    if [[ -z $first || ! -d $first ]]; then
      # Two restores can come in one second.
      while [[ -e $kept ]]; do kept=$4-$n n=$((n + 1)); done
      rm -rf -- "$tmp"
      mkdir -- "$tmp"
      for f in "$root"/*; do
        [[ -f $f && ! -L $f ]] || continue
        cp -p -- "$f" "$tmp/"
        sync -- "$tmp/${f##*/}"
      done
      sync -- "$tmp"
      mv -T -- "$tmp" "$kept"
      printf "%s\n" "$kept" >"$mark"
    fi
    sync -- "$mark" "$(dirname -- "$mark")"
    for f in "$copy"/*; do
      [[ -f $f && ! -L $f ]] || continue
      cp -p -- "$f" "$root/.isomux-restore.tmp"
      sync -- "$root/.isomux-restore.tmp"
      mv -fT -- "$root/.isomux-restore.tmp" "$root/${f##*/}"
    done
    # The write-ahead files first: a new database must never meet an old one.
    for f in "$root"/*-wal "$root"/*-shm "$root"/*; do
      [[ -f $f && ! -L $f && ! -e $copy/${f##*/} ]] || continue
      rm -f -- "$f"
    done
    sync -- "$root"
    rm -f -- "$mark"
    sync -- "$(dirname -- "$mark")"
  ' restore "$STATE_ROOT" "$SMALL_STATE_COPY" "$SMALL_STATE_MARK" \
    "$SMALL_STATE_REPLACED-$(date +%Y%m%d-%H%M%S)" "$SMALL_STATE_REPLACED.tmp" "$JOURNALED" || return 1
  SMALL_STATE_RESTORED=1
}

# Never while the journal names the release the copy belongs to.
remove_small_state() {
  [[ -n $SMALL_STATE_COPY ]] || return 0
  # shellcheck disable=SC2016 # it runs in the service user's shell
  as_repo_user bash -c '
    rm -rf -- "$1.tmp" "$1.removed" || exit 1
    [[ -d $1 ]] || exit 0
    mv -T -- "$1" "$1.removed" && rm -rf -- "$1.removed"
  ' remove "$SMALL_STATE_COPY"
}
# At the end of a run, where a copy that stays changes nothing yet.
drop_small_state() {
  remove_small_state && return 0
  add_deps_warning "could not remove $SMALL_STATE_COPY*; remove it before the next update"
  log "warning: could not remove $SMALL_STATE_COPY*; remove it before the next update"
}

# After an update that landed: the three newest folders of a restore stay. One
# that a cut left half filled goes.
prune_replaced_state() {
  [[ -n $SMALL_STATE_REPLACED ]] || return 0
  # shellcheck disable=SC2016 # it runs in the service user's shell
  as_repo_user bash -c '
    shopt -s nullglob
    rm -rf -- "$1.tmp"
    folders=("$1"-[0-9]*)
    for ((i = 0; i < ${#folders[@]} - 3; i++)); do rm -rf -- "${folders[i]}"; done
  ' prune "$SMALL_STATE_REPLACED" || log "warning: could not remove old $SMALL_STATE_REPLACED folders"
}

# A run that finds a copy no restore is using. Without a journal the copy is a
# leftover: the office went on without it. With one that names a release that
# makes the copy itself, an earlier run took that release over and was cut
# before the copy went; the copy is of the release before, so it must not go
# back. With any other journal, an office that answers, on a clean checkout and
# with the Bun it pins, has been used since the copy, and this update goes back
# to that office: to the old release, whose own state the earlier run put back,
# or to a newer one that the earlier run installed and built whole. An office
# can also answer on new code with the old packages, and the old release can
# answer on the newer one's state (office.sqlite is there) with an empty task
# board: neither is an office to go back to. $1: the changes in the checkout.
makes_state_copy() { repo_git cat-file -e "$1:server/state-before-update.ts" 2>/dev/null; }
pinned_bun() {
  as_repo_user git -C "$REPO_DIR" cat-file -p "$1:package.json" 2>/dev/null |
    sed -n 's/.*"packageManager": *"bun@\([^"]*\)".*/\1/p' | head -1
}
settle_small_state() {
  ! small_state_restoring || return 0
  if [[ -n $JOURNALED ]] && small_state_there && ! makes_state_copy "$OLD_COMMIT"; then
    local head
    head=$(repo_git rev-parse HEAD)
    [[ $head != "$OLD_COMMIT" ]] || ! as_repo_user test -e "$STATE_ROOT/office.sqlite" || return 0
    [[ -z $1 && $(pinned_bun HEAD) == "$(bun_running)" ]] && release_in_use "$head" &&
      office_answers "$READY_TIMEOUT_S" || return 0
    [[ $head == "$OLD_COMMIT" ]] || JOURNAL_PREV=$JOURNAL_TARGET
    OLD_COMMIT=$head
    OLD_BUN_VERSION=$(bun_running)
    TARGET_TAG=$JOURNAL_TARGET target_commit=$JOURNAL_TARGET_COMMIT PREV_RELEASE=$JOURNAL_PREV write_update_journal restored ||
      die "could not record the release this update replaces in $JOURNAL; nothing was changed"
  fi
  # Not a warning here: this update could put the leftover back when it fails.
  remove_small_state ||
    die "could not remove $SMALL_STATE_COPY*, a leftover of an earlier update; remove it, then update again"
}

# git_state puts the copy back before the target starts.
state_restore_waits() {
  small_state_restoring || { small_state_there && ! makes_state_copy "$target_commit"; }
}

# The running office is the release at HEAD ($1), and the journal calls that
# release whole or old. One that started before the journal's last write can run
# what was on the disk before. "landed" and "restored" for an office that runs
# are written after its start.
release_in_use() {
  if [[ $1 == "$JOURNAL_TARGET_COMMIT" ]]; then
    [[ $JOURNAL_PHASE != landed ]] || return 0
    [[ $JOURNAL_PHASE == whole ]] || return 1
  else
    [[ $1 == "$OLD_COMMIT" ]] || return 1
    [[ $JOURNAL_PHASE != restored ]] || return 0
  fi
  office_started_since "$(stat -c %Y "$JOURNAL")"
}

# In a resume that leaves the checkout alone: no office starts on half a
# restore.
finish_small_state() {
  small_state_restoring || return 0
  resume_stop_office
  restore_small_state || state_not_back
}

state_not_back() {
  resume_failed "an update to ${TARGET_TAG:-a newer release} did not finish, and the settings and tasks from before it could not be put back. $(goes_on "look at the log of $RESUME_SERVICE")"
}

# For the message of a rollback that put the copy back.
state_note() {
  [[ -z $SMALL_STATE_RESTORED ]] ||
    printf '; settings and tasks are as they were before the update (the files of %s are in %s-*)' "$TARGET_TAG" "$SMALL_STATE_REPLACED"
}

# --- Recovery ladders -------------------------------------------------------

# Re-point the checkout at the old commit and rebuild its world. Used by every
# recovery path; node_modules and ui/dist are dirty from the moment the target
# install/build started, so recovery must redo both for the OLD commit.
# --force and git clean (untracked files that are not ignored; never
# node_modules or ui/dist): the run refused a dirty checkout, or owns its
# changes by the journal, so every change in it is the updater's. A half
# checkout writes new files without recording them in the index, and an old
# .gitignore does not know every output of a newer build: left there, the next
# update refuses the checkout as dirty.
# A resume shows its steps; the rollback of a run enters no phase of its own.
restore_old_code() {
  restore_bun || true
  if [[ -n $RESUMING ]]; then
    phase checkout
    distrust_packages || return 1
  fi
  repo_git checkout -q --detach --force "$OLD_COMMIT" &&
    repo_git clean -fdq &&
    { [[ -z $RESUMING ]] || phase install; } &&
    as_repo_user bash -c "cd '$REPO_DIR' && '$BUN' install --frozen-lockfile" &&
    { [[ -z $RESUMING ]] || phase build; } &&
    as_repo_user bash -c "cd '$REPO_DIR' && '$BUN' run build:ui"
}

# The old release is whole again: on the disk first, then in the journal, which
# lets the office start.
mark_restored() { sync_disk && write_update_journal restored; }

# True when the box is the world this update started from: this run wrote the
# journal (no earlier run left one) and the office runs. Then a deps or build
# failure undoes only what this run changed; otherwise it rolls back in full.
# An office that crashed and started again since then can run on the target's Bun.
old_world_known() {
  [[ -z $JOURNALED ]] && svc is-active --quiet "$SERVICE_NAME" 2>/dev/null && ! office_started_since "$JOURNAL_STARTED"
}

# True when the running office started at $1 or later (epoch seconds).
office_started_since() {
  local at
  at=$(svc show "$SERVICE_NAME" -p ActiveEnterTimestamp --value --timestamp=unix 2>/dev/null) || at=""
  at=${at#@}
  [[ $at =~ ^[0-9]+$ && -n $1 ]] && ((at >= $1))
}

# The first command of every recovery (on_error, fail_build, fail_ready,
# fail_deps, repair_error): no ERR trap inside it, and it goes on through
# further stop signals, so a recovery always ends with its final status. Only a
# shutdown of the machine ends it: the next boot resumes.
begin_recovery() {
  trap - ERR
  RECOVERING=1
  trap 'shutting_down && stop_for_shutdown' TERM INT HUP
  ! shutting_down || stop_for_shutdown
}

stop_for_shutdown() {
  [[ -n $RESUME_ARMED && -e $JOURNAL ]] ||
    die "the server stopped during the update to $TARGET_TAG"
  die "the server stopped during the update to $TARGET_TAG. When it starts again, the update finishes or goes back to $OLD_DESC by itself"
}

# What failed, or that a stop signal came, for the final message.
failed_step() {
  if [[ -n $SIGNALED ]]; then
    printf 'was stopped during %s' "$PHASE"
    return 0
  fi
  case $PHASE in
    deps) printf 'failed during the dependency sync' ;;
    image | assets) printf 'failed during the download' ;;
    publish) printf 'failed while its files were put in place' ;;
    checkout | install | build) printf 'failed during install/build' ;;
    stop) printf 'failed to stop %s' "$SERVICE_NAME" ;;
    *) printf 'failed readiness' ;;
  esac
}

fail_build() {
  begin_recovery
  old_world_known || fail_ready
  local failed
  failed=$(failed_step)
  log "update to $TARGET_TAG $failed; restoring $OLD_DESC (service was never touched)"
  write_update_journal back || fail_journal "$failed"
  if ! restore_old_code || ! mark_restored; then
    enter_phase recovery-failed
    die "update to $TARGET_TAG $failed and going back to $OLD_DESC failed. $(goes_on "check the free disk space")"
  fi
  # An office that crashed meanwhile stays down: systemd does not try again
  # after a start the gate refused.
  if ! svc is-active --quiet "$SERVICE_NAME" 2>/dev/null; then
    start_restored "$failed"
  fi
  settle_update
  die "update to $TARGET_TAG $failed; old version restored, service untouched"
}

# The journal does not take the next step (a full disk): change nothing more,
# because a cut would then start a disk the journal calls whole.
fail_journal() {
  enter_phase recovery-failed
  die "update to $TARGET_TAG $1, and $JOURNAL could not be written, so nothing was rolled back yet. $(goes_on "free some disk space")"
}

# Start the restored old release and end the run.
start_restored() {
  if svc start "$SERVICE_NAME" && ready_poll "$READY_TIMEOUT_S"; then
    settle_update
    die "update to $TARGET_TAG $1; rolled the code back to $OLD_DESC and it is running$(state_note)"
  fi
  enter_phase recovery-failed
  die "update to $TARGET_TAG $1. $OLD_DESC is back but does not answer. $(goes_on "look at the service log")"
}

fail_ready() {
  begin_recovery
  local failed
  failed=$(failed_step)
  log "update to $TARGET_TAG $failed; rolling back the code"
  write_update_journal back || fail_journal "$failed"
  svc stop "$SERVICE_NAME" || true
  if ! wait_inactive; then
    enter_phase recovery-failed
    die "update to $TARGET_TAG $failed, and the service would not stop for the rollback. $(goes_on "stop the service")"
  fi
  if ! restore_small_state; then
    enter_phase recovery-failed
    die "update to $TARGET_TAG $failed, and the settings and tasks from before the update could not be put back. $(goes_on "look at the updater's log")"
  fi
  if ! restore_old_code || ! mark_restored; then
    enter_phase recovery-failed
    die "update to $TARGET_TAG $failed and going back to $OLD_DESC failed. $(goes_on "check the free disk space")"
  fi
  start_restored "$failed"
}

# The deps failure: put Bun back and die. Nothing else changed: the repair arm
# has nothing to roll back, and the move arm comes here only on the box it
# started from. When Bun is back (or never moved) the box is the old world,
# so the journal goes: a stale one would let a later run take an operator's
# edit for its own.
fail_deps() {
  begin_recovery
  [[ -n $REPAIR_ARM ]] || old_world_known || fail_ready
  # A stopped office keeps the journal, for the resume.
  if restore_bun && svc is-active --quiet "$SERVICE_NAME" 2>/dev/null; then
    settle_update
  fi
  # The repair arm comes here also after an earlier run was killed between
  # its stop and its start, so the service may be down.
  local seen
  seen=$(office_seen)
  [[ -z $SIGNALED ]] ||
    die "update to $TARGET_TAG was stopped during the dependency sync; $BUN is bun $(bun_running); the checkout, its dependencies, the built UI and the office state are unchanged, and $seen, but system package changes may be partial"
  [[ -z $JOURNAL_FAILED ]] ||
    die "could not write $JOURNAL (is the disk full?); the checkout is unchanged and $seen"
  [[ -z $BUN_SWITCH_FAILED ]] ||
    die "could not switch to bun@$TARGET_BUN, which $TARGET_TAG pins; $BUN is bun $(bun_running), the checkout is unchanged and $seen"
  die "could not install $TARGET_TAG's system dependencies; the checkout, its dependencies, the built UI and the office state are unchanged and $seen, but system package changes may be partial"
}

# A stop signal (systemctl stop of the unit, Ctrl-C, a clean reboot) runs the
# recovery a failure in the same phase runs, so the office is not left on a
# mix of two releases or down. In finalize the update has landed: the run
# goes on and writes its records and its final status.
on_signal() {
  trap '' TERM INT HUP
  if [[ $PHASE == finalize ]]; then
    log "a stop signal came during finalize; the update finishes first"
    return 0
  fi
  SIGNALED=1
  log "the updater was stopped during $PHASE; running the recovery of that phase"
  # The repair arm's own recovery puts its provisional tag back first.
  if [[ -n $REPAIR_ARM ]] && declare -F repair_error >/dev/null; then
    repair_error
  fi
  case $PHASE in
    init | validate | fetch) die "the updater was stopped during $PHASE" ;;
  esac
  on_error
}

on_error() {
  local failed_phase=$PHASE
  begin_recovery
  [[ $DEPLOYMENT_KIND == git ]] || container_roll_back
  case $failed_phase in
    deps) fail_deps ;;
    checkout | install | build) fail_build ;;
    stop | start | readiness) fail_ready ;;
    *) die "unexpected failure during $failed_phase" ;;
  esac
}

git_validate() {
  [[ -d $REPO_DIR/.git ]] || die "not a git checkout: $REPO_DIR"
  read_update_journal
  # Every later checkout and fetch fails on them.
  clear_git_locks
  local changes line shown="" count=0
  # Unquoted non-ASCII names, so the message shows them as they are.
  changes=$(as_repo_user git -c core.quotePath=false -C "$REPO_DIR" status --porcelain) || changes=""
  if [[ -n $changes && -n $JOURNALED ]]; then
    log "the checkout holds changes the interrupted update made; this run finishes or rolls back that update"
  elif [[ -n $changes ]]; then
    # The first five paths ("XY path" lines), then how many more.
    while IFS= read -r line; do
      count=$((count + 1))
      if ((count <= 5)); then shown+="${shown:+, }${line:3}"; fi
    done <<<"$changes"
    if ((count > 5)); then shown+=" and $((count - 5)) more"; fi
    die "checkout is dirty: $REPO_DIR has changes that are not committed ($shown). Commit them, then update again: the update replaces your commits and keeps them in a branch"
  fi
  settle_small_state "$changes"
  [[ -n $JOURNALED ]] || OLD_COMMIT=$(as_repo_user git -C "$REPO_DIR" rev-parse HEAD)
  OLD_DESC=$(as_repo_user git -C "$REPO_DIR" describe --tags --always --match 'v*' "$OLD_COMMIT")
  [[ -z $JOURNALED ]] || log "an earlier update did not finish; it started from $OLD_DESC"

 }

# Whether the branch of OLD_COMMIT is there and holds it, also below later
# commits of the owner.
kept_branch_holds() {
  repo_git merge-base --is-ancestor "$OLD_COMMIT" "refs/heads/$(kept_branch_name)" 2>/dev/null
}

# The same name as in deploy/install.sh and server/own-changes.ts.
kept_branch_name() { printf 'before-update-%s' "${OLD_COMMIT:0:7}"; }

# An owner may change the code of the office. The update replaces it, so the
# commits that are in neither the target nor a release stay in a branch. No
# branch, no update: made without one, they would be only in git's reflog. Only
# CalVer tags count as releases, and no remote does: the owner can push to one.
keep_replaced_commits() {
  local branch count words
  branch=$(kept_branch_name)
  count=$({
    printf '%s\n^%s\n' "$OLD_COMMIT" "$target_commit"
    repo_git for-each-ref --format='%(refname:lstrip=2)' refs/tags |
      { grep -E "$CALVER_RE" || true; } | sed 's#^#^refs/tags/#'
  } | repo_git rev-list --count --stdin 2>/dev/null) || count=""
  [[ $count != 0 ]] || return 0
  if ! kept_branch_holds; then
    if ! repo_git rev-parse -q --verify "refs/heads/$branch" >/dev/null 2>&1; then
      # With no branch, only a run that was cut can have left it.
      as_repo_user rm -f "$REPO_DIR/.git/refs/heads/$branch.lock" || true
    fi
    # The empty old value: never move a branch that is there.
    repo_git update-ref "refs/heads/$branch" "$OLD_COMMIT" "" ||
      die "the update to $TARGET_TAG replaces commits that are in no release, and git could not keep them in the branch $branch. Nothing was changed. If you have a branch with that name, rename it, then update again"
  fi
  KEPT_BRANCH=$branch
  case $count in
    "") words="the code of $OLD_DESC" ;;
    1) words="1 commit that is in no release" ;;
    *) words="$count commits that are in no release" ;;
  esac
  log "this update replaces $words. The branch $branch keeps them"
}

# The final message of an update that landed.
updated_message() {
  printf 'updated %s -> %s' "$OLD_DESC" "$TARGET_TAG"
  [[ -z $KEPT_BRANCH ]] || printf '. The commits it replaced are in the branch %s' "$KEPT_BRANCH"
}

git_prepare() {
  git_release_gate
  lock_gate
  # The Bun the target pins, from the trusted objects, and the one to point
  # $BUN back at on a rollback. Read BEFORE any mutation.
  TARGET_BUN=$(git -C "$TRUST_REPO" cat-file -p "$target_commit:package.json" 2>/dev/null |
    sed -n 's/.*"packageManager": *"bun@\([^"]*\)".*/\1/p' | head -1) || TARGET_BUN=""
  # A journal already holds the Bun the update started from.
  [[ -n $JOURNALED ]] || OLD_BUN_VERSION=$(bun_running)
  # Bring the objects into the service checkout from the same upstream
  # (bypassing its tamperable remote config) and hold it to the
  # trust-resolved commit.
  repo_git fetch -q "$REPO_URL" "refs/tags/$TARGET_TAG"
  local fetched
  # The journal knows the release an earlier run replaced; the record may
  # name its target already.
  [[ -z $JOURNALED || -z $JOURNAL_PREV ]] || PREV_RELEASE=$JOURNAL_PREV
  fetched=$(as_repo_user git -C "$REPO_DIR" rev-parse -q --verify 'FETCH_HEAD^{commit}') || fetched=""
  [[ $fetched == "$target_commit" ]] ||
    die "the service checkout fetched a different commit for $TARGET_TAG ($fetched) than the trusted upstream resolution ($target_commit)"
  # Record the tag in the checkout too. A bare `git fetch <url> refs/tags/<tag>`
  # only moves FETCH_HEAD, and server/version.ts identifies the running release
  # with `git tag --points-at HEAD` - so without this the box reports a bare
  # sha with release: null after every update, and the release banner keeps
  # offering the release it is already running. Written from the TRUST-resolved
  # commit verified just above, never from whatever the fetch left behind. Ahead
  # of the already-on-target exit on purpose: re-running the updater with the
  # tag a box is already on then repairs a checkout updated before this fix.
  local had_tag
  had_tag=$(as_repo_user git -C "$REPO_DIR" rev-parse -q --verify "refs/tags/$TARGET_TAG^{commit}") || had_tag=""
  repo_git update-ref "refs/tags/$TARGET_TAG" "$target_commit"

  # With a journal, the box may be anywhere between the old release and the
  # target, so the full path below runs even when the target is the old commit.
  if [[ $target_commit == "$OLD_COMMIT" && -z $JOURNALED ]]; then
    REPAIR_ARM=1
    local need_deps="" need_bun=""
    deps_synced_for "$target_commit" || need_deps=1
    # A box an older updater moved to this release, or whose Bun a member
    # upgraded, runs the release with a Bun it does not pin.
    bun_switch_needed && need_bun=1
    # The tag alone does not show the box is whole: the arm writes it before
    # its restart, so a kill between the stop and the start leaves the tag
    # with the office down. A tagged, synced box takes the restart when the
    # office does not answer, and only the finalize when a record lags.
    local need_restart=1 office_down="" lag_release="" lag_updater=""
    if [[ $had_tag == "$target_commit" && -z $need_deps && -z $need_bun ]]; then
      if ! office_answers "$READY_TIMEOUT_S"; then
        office_down=1
      else
        [[ $(read_installed_release) == "$TARGET_TAG" ]] || lag_release=1
        if updater_lags; then lag_updater=1; fi
        if [[ -z $lag_release && -z $lag_updater ]]; then
          log "already on $TARGET_TAG; nothing to do"
          write_status ok "already on $TARGET_TAG"
          exit 0
        fi
        need_restart=""
      fi
    fi
    # The box runs this release, but the checkout was not recording its tag,
    # or no completed update recorded syncing its system dependencies (or
    # both). Updaters from before target dependency sync leave that shape:
    # their first update refreshes the installed updater, but cannot deliver
    # this release's system dependencies. Run the target's narrow deps-only
    # installer now so the next invocation converges that box. A tagged,
    # synced box whose office answers and whose records name the release
    # stays a true no-op.
    # update-ref ran before this branch so the running server can identify the
    # release after its restart. Until every repair step succeeds, however,
    # that ref is provisional: leaving it behind on one transient failure
    # would make the retry take the tagged no-op arm and skip the repair
    # forever. The dependency record is provisional the same way: it is
    # written only at finalize.
    local repaired="recorded the release tag for $TARGET_TAG"
    local undone="the tag repair was rolled back and the code is unchanged from before this run"
    local retry="the tag repair was rolled back so a retry can finish it"
    local unrecorded=" but is still not recording the release"
    if [[ $had_tag == "$target_commit" ]]; then
      repaired="synced $TARGET_TAG's system dependencies"
      [[ -n $need_deps ]] || repaired="switched to bun@$TARGET_BUN, which $TARGET_TAG pins"
      undone="the code is unchanged from before this run"
      retry="a retry can finish it"
      unrecorded=""
      if [[ -n $office_down ]]; then
        repaired="found $SERVICE_NAME not answering on $TARGET_TAG"
      elif [[ -z $need_restart ]]; then
        # Named after repair_finalize, from what it got done.
        repaired="already on $TARGET_TAG"
      fi
    fi
    # The final message of a repair that lands.
    local landed=$repaired
    [[ -z $office_down ]] || landed="$repaired and restarted it"
    restore_repair_tag() {
      if [[ -n $had_tag ]]; then
        as_repo_user git -C "$REPO_DIR" update-ref \
          "refs/tags/$TARGET_TAG" "$had_tag" "$target_commit"
      else
        as_repo_user git -C "$REPO_DIR" update-ref -d \
          "refs/tags/$TARGET_TAG" "$target_commit"
      fi
    }
    repair_error() {
      local failed_phase=$PHASE
      begin_recovery
      local ended="failed during $failed_phase"
      [[ -z $SIGNALED ]] || ended="was stopped during $failed_phase"
      if ! restore_repair_tag; then
        enter_phase recovery-failed
        # Name the command that puts the tag back to its state before this run:
        # a retry with the provisional tag left behind can skip the repair.
        local fix
        if [[ -n $had_tag ]]; then
          printf -v fix 'git -C %q tag -f %q %q' "$REPO_DIR" "$TARGET_TAG" "$had_tag"
        else
          printf -v fix 'git -C %q tag -d %q' "$REPO_DIR" "$TARGET_TAG"
        fi
        [[ $SERVICE_KIND != system ]] || printf -v fix 'sudo -u %q %s' "$SERVICE_USER" "$fix"
        die "the $TARGET_TAG repair $ended AND its provisional tag could not be restored; run '$fix', then run the update again"
      fi
      PHASE=$failed_phase
      # The resume starts an office that does not answer.
      [[ $failed_phase == deps || $failed_phase == restart ]] || ! office_answers 0 || settle_update
      case $failed_phase in
        deps) on_error ;;
        restart)
          # Restore the tag before starting. server/version.ts reads it once at
          # process start, so the running process must see the same state as the
          # checkout. Every command is guarded because the ERR trap is gone but
          # `set -e` is still active, and the final message must always be told.
          local first="$SERVICE_NAME did not come back up on the first attempt"
          local down="$SERVICE_NAME could not be restarted"
          if [[ -n $SIGNALED ]]; then
            first="the updater was stopped during the restart"
            down="$first and $SERVICE_NAME could not be started again"
          fi
          log "the restart did not take; trying once to bring $SERVICE_NAME back up"
          svc stop "$SERVICE_NAME" || true
          if svc start "$SERVICE_NAME" && ready_poll "$READY_TIMEOUT_S"; then
            settle_update
            die "$repaired, but $first; $undone; a second start brought $SERVICE_NAME back up, so the office is serving$unrecorded - re-run the update to finish the repair"
          else
            die "$repaired, but $down; $undone, but the office is still down. $(goes_on "look at the service log")"
          fi
          ;;
        readiness)
          [[ -z $SIGNALED ]] ||
            die "$repaired and restarted $SERVICE_NAME, but the updater was stopped before $SERVICE_NAME answered; $undone. $(goes_on "look at the service log")"
          die "$repaired and restarted $SERVICE_NAME, but it did not answer within ${READY_TIMEOUT_S}s; $undone. $(goes_on "look at the service log")"
          ;;
        finalize) die "repaired $TARGET_TAG, but could not record the successful result; $retry" ;;
        *) die "the $TARGET_TAG repair $ended; $retry" ;;
      esac
    }
    trap repair_error ERR
    # A cut in this arm can leave the office stopped, another Bun, or a half
    # dependency sync. "deps": the checkout itself does not change.
    if [[ -n $need_restart ]]; then
      begin_journal deps || {
        restore_repair_tag || true
        die "could not write $JOURNAL (is the disk full?); nothing was changed"
      }
    fi
    if [[ -n $need_bun ]]; then
      phase deps
      sync_bun
    fi
    if [[ -n $need_deps ]]; then
      phase deps
      sync_system_deps "$target_commit"
    fi
    # Nothing was built and nothing can be rolled back, so the ordinary code
    # recovery ladder does not apply. server/version.ts reads the tag once per
    # process, and configure_user_manager's drop-in also takes effect on the
    # restart below.
    if [[ -n $need_restart ]]; then
      if [[ -n $office_down ]]; then
        log "already on $TARGET_TAG, but $SERVICE_NAME does not answer; restarting it"
      elif [[ $had_tag == "$target_commit" && -z $need_deps ]]; then
        log "already on $TARGET_TAG, but on bun $OLD_BUN_VERSION; restarting on bun@$TARGET_BUN, which it pins"
      elif [[ $had_tag == "$target_commit" ]]; then
        log "already on $TARGET_TAG, but its system dependencies were never recorded as synced; restarting so the office runs with them"
      else
        log "already on $TARGET_TAG, which the checkout was not recording; restarting so the office reports it"
      fi
      phase restart
      svc stop "$SERVICE_NAME"
      wait_inactive
      svc start "$SERVICE_NAME"
      phase readiness
      ready_poll "$READY_TIMEOUT_S"
      check_public_front_door
    fi
    phase finalize
    repair_finalize
    if [[ -z $need_restart ]]; then
      local did=()
      [[ -z $lag_release || $(read_installed_release) != "$TARGET_TAG" ]] ||
        did+=("recorded $TARGET_TAG as the installed release")
      [[ -z $lag_updater ]] || updater_lags ||
        did+=("installed $TARGET_TAG's updater at $UPDATER_PATH")
      if ((${#did[@]} > 0)); then
        landed+="; ${did[0]}"
        ((${#did[@]} < 2)) || landed+=" and ${did[1]}"
      fi
    fi
    if [[ -n $DEPS_WARNING ]]; then
      write_status ok "$landed; warning: $DEPS_WARNING"
    else
      write_status ok "$landed"
    fi
    trap - ERR
    log "$landed"
    exit 0
  fi
  # A second, service-user-side check: it can only add a refusal, and it is
  # the only one on a box with no root-side basis (git_release_gate). A retry
  # whose target is the journal's own commit goes back, not down.
  if [[ $target_commit != "$OLD_COMMIT" ]] &&
    as_repo_user git -C "$REPO_DIR" merge-base --is-ancestor "$target_commit" "$OLD_COMMIT"; then
    [[ -n $ALLOW_DOWNGRADE ]] ||
      die "$TARGET_TAG is older than the current $OLD_DESC; pass --allow-downgrade to do this anyway"
    log "downgrading $OLD_DESC -> $TARGET_TAG (--allow-downgrade)"
  fi
  keep_replaced_commits

  # Bun first, so a dependency failure after it can point $BUN back. It
  # publishes as the deps phase: a running office knows no other name for it.
  phase deps
  # What an earlier run left on the disk is the old release only in "deps".
  if [[ -z $JOURNALED || $JOURNAL_PHASE == deps ]]; then
    JOURNAL_PHASE=deps
  else
    JOURNAL_PHASE=back
  fi
  begin_journal "$JOURNAL_PHASE" ||
    die "could not record the release this update replaces in $JOURNAL; nothing was changed"
  # A sync that is cut leaves its work half done, so the record of an earlier
  # one for this release goes first.
  if deps_synced_for "$target_commit"; then rm -f "$STATUS_DIR/deps-synced"; fi
  sync_bun
  sync_system_deps "$target_commit"
  write_update_journal mixed || {
    JOURNAL_FAILED=1
    fail_deps
  }

  phase checkout
  if [[ -n $JOURNALED ]]; then
    # Finish the interrupted update's checkout, whatever half it left.
    if ((JOURNAL_STARTED < $(boot_time))); then
      distrust_packages
    fi
    repo_git checkout -q --detach --force "$target_commit"
    repo_git clean -fdq
  else
    repo_git checkout --detach "$target_commit"
  fi

  phase install
  as_repo_user bash -c "cd '$REPO_DIR' && '$BUN' install --frozen-lockfile"

  phase build
  as_repo_user bash -c "cd '$REPO_DIR' && '$BUN' run build:ui"
  sync_disk
  state_restore_waits || write_update_journal whole
}

# The checkout can be at the target of an earlier run. The resume leaves a
# checkout alone that is at neither commit of the journal, so HEAD goes back to
# the old one before the journal names a new target.
own_head() {
  TARGET_TAG=$JOURNAL_TARGET target_commit=$JOURNAL_TARGET_COMMIT write_update_journal back &&
    repo_git update-ref --no-deref HEAD "$OLD_COMMIT"
}

# Before the first change of a run: the boot unit, the gate and the copy of
# this updater, then the journal.
begin_journal() {
  # A retry keeps the start of the first run: what a cut tore is newer.
  [[ -n $JOURNAL_STARTED ]] || printf -v JOURNAL_STARTED '%(%s)T' -1
  if arm_resume; then
    RESUME_ARMED=1
  else
    # A second run ends a git update. A container's is refused until a resume ran.
    [[ $DEPLOYMENT_KIND == git ]] ||
      die "could not install $RESUME_SERVICE; the office was not changed. Check the free disk space, then update again"
    add_deps_warning "could not install $RESUME_SERVICE, so a restart of the server during an update can leave the office down until the update runs again"
    log "warning: could not install $RESUME_SERVICE; if the server restarts during this update, run the update again"
  fi
  [[ $1 != back ]] || own_head || return 1
  write_update_journal "$1" || return 1
  # The record on the disk is from before the journal: restart_safe can differ.
  publish_progress running
}

# Git installs keep the state root in place. Only a restore that a cut stopped
# has work here: the target is not whole before it, so nothing starts on half
# of it.
#
# A person can also go back by hand after a cut: a target from before the copy
# gets its own state, or it would show an empty task board.
git_state() {
  state_restore_waits || return 0
  if ! small_state_restoring; then
    add_deps_warning "settings and tasks are as they were before the newer release ran; its files are in $SMALL_STATE_REPLACED-*"
  fi
  restore_small_state
  write_update_journal whole
}

git_ready() {
  ready_poll "$READY_TIMEOUT_S" || fail_ready
  # Without the mark a resume only looks at the office once more.
  write_update_journal landed || log "warning: could not write $JOURNAL"
}

# Every finalize step is guarded (a warning in the final status): finalize
# runs with no ERR trap under set -e, so an unguarded failure would end the
# run with its status still "running" while the office runs the target.
# A crash before the journal goes sends the retry down the full path, which
# writes the records again; the already-on-target exit also writes a record
# that lags. deps-synced is the last record as defense in depth.
git_finalize() {
  record_previous_release "$PREV_RELEASE"
  record_installed_release
  prune_bun || log "warning: could not remove old Bun versions from $(bun_dir)"
  refresh_installed_updater
  record_deps_synced "$target_commit"
  # On the disk before the journal goes: after that, no resume corrects a
  # record that still says "running", and the server shows it as failed.
  write_status ok "$(updated_message)" || true
  sync "$STATUS_DIR/status.json" "$PROGRESS_FILE" 2>/dev/null || true
  settle_update
  prune_replaced_state
}

# Container operations use only installer-owned paths and trusted release files.
CONTAINER_DIR=/opt/isomux-container
CONTAINER_IMAGE=ghcr.io/nmamano/isomux

container_compose() {
  (cd "$CONTAINER_DIR" && env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin HOME=/root \
    docker compose --env-file office.env -f compose.yaml "$@")
}

# Every file on the server that container_state and container_finalize replace.
container_files() {
  local name
  for name in compose.yaml isomux-container.service mount-check.sh seccomp/chromium.json seccomp/LICENSE office.env update.sh update-helper.py isomux-container-update.socket isomux-container-update@.service install-update-support.sh release revision image installer.sha256; do
    printf '%s\n' "$CONTAINER_DIR/$name"
  done
  # install-update-support.sh
  printf '%s\n' /etc/systemd/system/{isomux-container.service,isomux-container-update.socket,isomux-container-update@.service,isomux-update@.service} \
    /usr/local/sbin/isomux-{update,rescue} /usr/local/lib/isomux/container-update-helper.py
}

# The way back: a copy of those files, whole and on the disk before the journal.
# The old image stays until the update landed.
container_keep_previous() {
  local file
  rm -rf -- "$CONTAINER_PREVIOUS" "$CONTAINER_PREVIOUS.tmp"
  install -d -m 700 "$CONTAINER_PREVIOUS.tmp"
  while IFS= read -r file; do
    [[ -e $file ]] || continue
    install -d -m 700 "$CONTAINER_PREVIOUS.tmp${file%/*}"
    cp -p -- "$file" "$CONTAINER_PREVIOUS.tmp$file"
  done < <(container_files)
  mv -T -- "$CONTAINER_PREVIOUS.tmp" "$CONTAINER_PREVIOUS"
  sync_disk
}

# With the office stopped. It can run again from any point.
container_put_back() {
  local file
  while IFS= read -r file; do
    if [[ -e $CONTAINER_PREVIOUS$file ]]; then
      cp -p -- "$CONTAINER_PREVIOUS$file" "$file.previous" && mv -fT -- "$file.previous" "$file" || return 1
    else
      rm -f -- "$file" || return 1
    fi
  done < <(container_files)
  systemctl daemon-reload && sync && write_update_journal restored
}

# The recovery of a container run, after begin_recovery.
container_roll_back() {
  local failed
  failed=$(failed_step)
  [[ -n $JOURNAL_PHASE ]] || die "update to $TARGET_TAG $failed; the office was not changed"
  if [[ $JOURNAL_PHASE != deps ]]; then
    log "update to $TARGET_TAG $failed; going back to $OLD_DESC"
    write_update_journal back || fail_journal "$failed"
    svc stop "$SERVICE_NAME" || true
    if ! wait_inactive; then
      enter_phase recovery-failed
      die "update to $TARGET_TAG $failed, and the service would not stop for the rollback. $(goes_on "stop the service")"
    fi
    if ! container_put_back; then
      enter_phase recovery-failed
      die "update to $TARGET_TAG $failed and going back to $OLD_DESC failed. $(goes_on "check the free disk space")"
    fi
  fi
  start_restored "$failed"
}

container_validate() {
  [[ -d $CONTAINER_DIR && ! -L $CONTAINER_DIR ]] || die "container installation is absent"
  if [[ -e $JOURNAL ]]; then
    read_update_journal
    # In these two the old release is whole on the disk, so this run can start
    # from it, also when that release does not answer. die starts the resume.
    [[ $JOURNAL_PHASE == deps || $JOURNAL_PHASE == restored ]] ||
      die "an earlier update did not finish. The server ends it by itself; try again in a few minutes"
    # container_roll_back: this run has changed nothing yet.
    JOURNAL_PHASE=""
  fi
  OLD_DESC=$(cat "$CONTAINER_DIR/release")
  OLD_COMMIT=$(cat "$CONTAINER_DIR/revision")
  [[ $OLD_DESC =~ $CALVER_RE && $OLD_COMMIT =~ ^[a-f0-9]{40}$ ]] || die "invalid container installation record"
  "$CONTAINER_DIR/mount-check.sh"
}

# A network fault during the image download is tried again for about as long as
# a GitHub download. Any other failure stops at once: a missing version, a
# refused sign-in, a full disk. The list holds the words of docker and of Go's
# network code. deploy/install.sh and scripts/update.sh hold the same copy.
IMAGE_PULL_TRIES=6
IMAGE_PULL_DELAY_S=20
IMAGE_PULL_NETWORK_FAULTS='connection (reset|refused)|timed out|broken pipe|EOF|i/o timeout|TLS handshake timeout|deadline exceeded|Client\.Timeout|request canceled|no such host|server misbehaving|Temporary failure in name resolution|network is unreachable|no route to host|stream error|client connection lost|GOAWAY|toomanyrequests|: (408|429|5[0-9][0-9]) [A-Z]'

container_pull_image() {
  local try rc err last
  for ((try = 1; ; try++)); do
    rc=0
    # Docker's progress stays live on stdout; its errors are read, then shown.
    { err=$(docker pull "$1" 2>&1 1>&3 3>&-) || rc=$?; } 3>&1
    [[ -z $err ]] || printf '%s\n' "$err" >&2
    ((rc != 0)) || return 0
    last=${err##*$'\n'}
    # "dial unix" is the docker daemon on this machine, not the network.
    [[ $err =~ $IMAGE_PULL_NETWORK_FAULTS && $err != *"dial unix"* ]] ||
      die "could not download $1: ${last:-docker gave no reason}"
    ((try < IMAGE_PULL_TRIES)) ||
      die "could not download $1 after $IMAGE_PULL_TRIES tries: $last. Try again in a few minutes."
    log "the image download failed; trying again in $IMAGE_PULL_DELAY_S seconds (try $((try + 1)) of $IMAGE_PULL_TRIES)"
    sleep "$IMAGE_PULL_DELAY_S"
  done
}

container_prepare() {
  if [[ $TARGET_TAG == "$OLD_DESC" && $target_commit == "$OLD_COMMIT" ]]; then
    write_status ok "already on $TARGET_TAG"
    exit 0
  fi
  # An equal tag with another commit is refused too.
  if [[ -z $ALLOW_DOWNGRADE ]] && { [[ $TARGET_TAG == "$OLD_DESC" ]] || calver_older "$TARGET_TAG" "$OLD_DESC"; }; then
    die "$TARGET_TAG is older than $OLD_DESC; pass --allow-downgrade to continue"
  fi
  lock_gate
  phase image
  container_pull_image "$CONTAINER_IMAGE:$TARGET_TAG"
  local revision
  CONTAINER_DIGEST=$(docker image inspect "$CONTAINER_IMAGE:$TARGET_TAG" --format '{{json .RepoDigests}}' |
    jq -er --arg prefix "$CONTAINER_IMAGE@sha256:" '[.[] | select(startswith($prefix))] | if length == 1 then .[0] else error("ambiguous digest") end')
  [[ $CONTAINER_DIGEST == "$CONTAINER_IMAGE@sha256:"* && ${CONTAINER_DIGEST##*@sha256:} =~ ^[a-f0-9]{64}$ ]] || die "invalid image digest"
  container_pull_image "$CONTAINER_DIGEST"
  revision=$(docker image inspect "$CONTAINER_DIGEST" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')
  [[ $revision == "$target_commit" ]] || die "image source revision does not match the release"
  phase assets
  CONTAINER_STAGE=$(mktemp -d "$STATUS_DIR/release.XXXXXXXX")
  trap 'rm -rf -- "$CONTAINER_STAGE"' EXIT
  mkdir "$CONTAINER_STAGE/seccomp"
  local name
  for name in compose.yaml isomux-container.service mount-check.sh seccomp/chromium.json seccomp/LICENSE update-helper.py isomux-container-update.socket isomux-container-update@.service install-update-support.sh; do
    git -C "$TRUST_REPO" cat-file -p "$target_commit:deploy/container/$name" > "$CONTAINER_STAGE/$name"
  done
  git -C "$TRUST_REPO" cat-file -p "$target_commit:scripts/update.sh" > "$CONTAINER_STAGE/update.sh"
  git -C "$TRUST_REPO" cat-file -p "$target_commit:deploy/install.sh" | sha256sum | cut -d ' ' -f 1 > "$CONTAINER_STAGE/installer.sha256"
  # Keep the existing root-owned settings; replace only the image assignment.
  sed "s|^ISOMUX_IMAGE=.*$|ISOMUX_IMAGE=$CONTAINER_DIGEST|" "$CONTAINER_DIR/office.env" > "$CONTAINER_STAGE/office.env"
  grep -qx "ISOMUX_IMAGE=$CONTAINER_DIGEST" "$CONTAINER_STAGE/office.env" || die "image setting is absent"
  chmod 600 "$CONTAINER_STAGE/office.env"
  cp "$CONTAINER_DIR/client-update.conf" "$CONTAINER_STAGE/client-update.conf"
  (cd "$CONTAINER_STAGE" && env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin HOME=/root \
    docker compose --env-file office.env -f compose.yaml config --quiet)
  container_keep_previous
  begin_journal deps ||
    die "could not record the release this update replaces in $JOURNAL; nothing was changed"
}

container_state() {
  phase publish
  write_update_journal mixed
  local name
  for name in compose.yaml isomux-container.service seccomp/chromium.json seccomp/LICENSE office.env update.sh update-helper.py isomux-container-update.socket isomux-container-update@.service install-update-support.sh; do
    install -m 600 "$CONTAINER_STAGE/$name" "$CONTAINER_DIR/$name"
  done
  install -m 755 "$CONTAINER_STAGE/mount-check.sh" "$CONTAINER_DIR/mount-check.sh"
  install -m 644 "$CONTAINER_STAGE/isomux-container.service" /etc/systemd/system/isomux-container.service
  bash "$CONTAINER_STAGE/install-update-support.sh" "$CONTAINER_STAGE"
  sync
  write_update_journal whole
}

container_answers() {
  ready_poll "$1" || { log "ERROR: container did not become ready"; return 1; }
  local identity
  identity=$(container_compose exec -T office bun -e 'import {getVersionInfo} from "./server/version.ts"; console.log(JSON.stringify(getVersionInfo()))') &&
    jq -e --arg commit "$target_commit" --arg release "$TARGET_TAG" '.commit == $commit and .release == $release' <<<"$identity" >/dev/null ||
    { log "ERROR: running container version does not match the release"; return 1; }
}

container_ready() {
  container_answers "$READY_TIMEOUT_S"
  # Without the mark a resume only looks at the office once more.
  write_update_journal landed || log "warning: could not write $JOURNAL"
}

container_finalize() {
  local release image from=$CONTAINER_DIR
  # A resume can find the new release in the records already.
  [[ ! -d ${CONTAINER_PREVIOUS:-} ]] || from=$CONTAINER_PREVIOUS$CONTAINER_DIR
  release=$(cat "$from/release")
  image=$(cat "$from/image")
  # The release this update replaced, for isomux-rescue rollback. Written
  # here without the updater's helpers: the installer runs this function on
  # its own (deploy/install-container.test.ts).
  if [[ -n ${STATUS_DIR:-} && $release != "$TARGET_TAG" ]]; then
    { printf '%s\n' "$release" >"$STATUS_DIR/previous-release.tmp" &&
      mv -f "$STATUS_DIR/previous-release.tmp" "$STATUS_DIR/previous-release"; } 2>/dev/null ||
      log "warning: could not record $release as the previous release; name the release when you run isomux-rescue rollback"
  fi
  container_record release "$TARGET_TAG"
  container_record revision "$target_commit"
  container_record image "$CONTAINER_DIGEST"
  container_record installer.sha256 "$(cat "$CONTAINER_STAGE/installer.sha256")"
  container_remove_previous "$CONTAINER_IMAGE:$release" "$image"
  # The records and the final status, before the journal goes (git_finalize).
  write_status ok "updated $OLD_DESC -> $TARGET_TAG" || true
  sync
  settle_update
}

# By a rename: an empty record would refuse every later update.
container_record() {
  printf '%s\n' "$2" >"$CONTAINER_DIR/$1.new" && mv -fT "$CONTAINER_DIR/$1.new" "$CONTAINER_DIR/$1" ||
    die "$TARGET_TAG runs, but its records could not be written. $(goes_on "check the free disk space")"
}

# Remove the two references the installer or the last update pulled for the
# replaced release, so the host does not keep one image per release. Docker
# keeps the image while a container or another reference still uses it.
container_remove_previous() {
  local current ref id
  current=$(docker image inspect --format '{{.Id}}' "$CONTAINER_DIGEST") ||
    { log "warning: could not inspect $CONTAINER_DIGEST; the previous image stays"; return 0; }
  for ref in "$@"; do
    [[ $ref == "$CONTAINER_IMAGE"[:@]* ]] || continue
    # An absent reference was already removed; never remove the new image.
    id=$(docker image inspect --format '{{.Id}}' "$ref" 2>/dev/null) || continue
    [[ $id != "$current" ]] || continue
    docker image rm "$ref" >/dev/null || log "warning: could not remove the previous image $ref"
  done
}

# --- Interrupted updates ----------------------------------------------------
#
# A power cut, a restart of the server or a kill ends an update at any step.
# Nobody has to run it again: isomux-update-resume.service runs
# `<copy of this updater> --resume` at boot, before the office, and after an
# update unit that failed. It finishes an update whose new release is whole on
# the disk, and takes back every other. It never runs the update again: if the
# update itself stops the machine, that would loop.

# A path or a value in quotes, as a unit file reads it. $2: also an Exec line,
# where systemd expands $.
unit_quote() {
  local v=${1//\\/\\\\}
  v=${v//\"/\\\"}
  v=${v//%/%%}
  [[ -z ${2:-} ]] || v=${v//\$/\$\$}
  printf '"%s"' "$v"
}

# Writes stdin to the file $1 by a rename. Returns 0 when it changed it, 1 when
# it was the same, 2 on a failure.
write_unit() {
  local tmp
  install -d -m 755 "${1%/*}" && tmp=$(mktemp "${1%/*}/.isomux-unit.XXXXXXXXXX") || return 2
  if cat >"$tmp" && chmod 644 "$tmp"; then
    if cmp -s "$tmp" "$1"; then
      rm -f "$tmp"
      return 1
    fi
    if sync "$tmp" && mv -fT "$tmp" "$1"; then
      return 0
    fi
  fi
  rm -f "$tmp"
  return 2
}

# Installs what a boot needs to end this update: a copy of this updater (the
# code that began the update ends it), the resume unit, and the gate on the
# office's unit. The gate refuses a start while the disk can hold parts of two
# releases; Before= alone does not, because a resume that dies frees the
# office's start. A journal of an older updater has no phase and passes: that
# updater starts the office with its journal in place.
arm_resume() {
  local units wanted_by prefix="" tmp rc changed="" office=${SERVICE_NAME%.service}.service
  local code=${REPO_DIR:-} after=""
  if [[ $DEPLOYMENT_KIND == container ]]; then
    # It starts the office, and asks docker which release runs.
    code=$CONTAINER_DIR after=$'\nAfter=docker.service'
  fi
  if [[ $SERVICE_KIND == system ]]; then
    units=/etc/systemd/system wanted_by=multi-user.target
    # STATUS_DIR is root's; the office's unit runs as the service user.
    prefix=+
  else
    units=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user wanted_by=default.target
  fi
  install -d -m 700 "$STATUS_DIR" || return 1
  # An older updater that hands its update over did not sync what it fetched,
  # and the resume needs it: the target's tag and its installer.
  sync_disk || return 1
  tmp=$(mktemp "$STATUS_DIR/.resume-updater.XXXXXXXXXX") || return 1
  if ! { cat "$(readlink -f "$0")" >"$tmp" && chmod 700 "$tmp" && sync "$tmp" && mv -fT "$tmp" "$RESUME_COPY"; }; then
    rm -f "$tmp"
    return 1
  fi

  rc=0
  write_unit "$units/$RESUME_SERVICE" <<EOF || rc=$?
# Written by isomux-update. It ends an update that a restart of the server cut.
[Unit]
Description=Finish or take back an interrupted Isomux update
ConditionPathExists=${JOURNAL//%/%%}
Before=$office$after
RequiresMountsFor=$(unit_quote "$code") $(unit_quote "$STATUS_DIR")
StartLimitIntervalSec=0

[Service]
# READY=1 lets the office start.
Type=notify
NotifyAccess=all
Environment=$(unit_quote "ISOMUX_UPDATE_CONF=$CONF")
ExecStart=/bin/bash $(unit_quote "$RESUME_COPY" exec) --resume
TimeoutStartSec=infinity
Restart=on-failure
RestartSec=30
RestartSteps=6
RestartMaxDelaySec=600

[Install]
WantedBy=$wanted_by
EOF
  ((rc != 2)) || return 1
  ((rc != 0)) || changed=1

  rc=0
  write_unit "$units/$office.d/isomux-update-gate.conf" <<EOF || rc=$?
# Written by isomux-update. No start while an interrupted update left parts of
# two releases on the disk; $RESUME_SERVICE repairs that first.
[Service]
ExecCondition=$prefix/bin/sh -c '! grep -qsxE "phase=(mixed|back)" "\$\$1"' sh $(unit_quote "$JOURNAL" exec)
EOF
  ((rc != 2)) || return 1
  ((rc != 0)) || changed=1

  sync "$units" "$units/$office.d" "$STATUS_DIR" 2>/dev/null || true
  [[ -z $changed ]] || svc daemon-reload || return 1
  svc is-enabled --quiet "$RESUME_SERVICE" 2>/dev/null && [[ -z $changed ]] ||
    svc enable --quiet "$RESUME_SERVICE" || return 1
  # The link that enable made.
  sync "$units/$wanted_by.wants" 2>/dev/null || true
}

# Tells systemd that the office may start (Before= in the unit).
resume_ready() {
  [[ -z ${NOTIFY_SOCKET:-} ]] || systemd-notify --ready || true
}

# A resume that could not end the update: systemd runs it again after a while.
resume_failed() {
  trap - ERR
  enter_phase recovery-failed
  log "ERROR: $*"
  write_status failed "$*"
  exit 1
}

# The office is locked and commit $1 has no locked mode, so it would start
# unlocked (lock_gate).
starts_unlocked() {
  [[ -e $(dirname "$CONF")/lockdown || (-n ${STATE_ROOT:-} && -e $STATE_ROOT/LOCKDOWN) ]] &&
    ! repo_git cat-file -e "$1:server/lockdown.ts" 2>/dev/null
}

# Never a disabled one: lockdown --stop disables it.
resume_start_office() {
  svc is-enabled --quiet "$SERVICE_NAME" 2>/dev/null || return 0
  svc is-active --quiet "$SERVICE_NAME" 2>/dev/null || svc start "$SERVICE_NAME" || true
}

resume_stop_office() {
  svc stop "$SERVICE_NAME" || true
  wait_inactive || resume_failed "the interrupted update to ${TARGET_TAG:-a newer release} could not be ended, because the office did not stop. $(goes_on "stop the service")"
}

# Exit 0: the update is ended, or trying again does not help. Exit 1: systemd
# tries again.
resume_update() {
  RESUMING=1 RESUME_ARMED=1
  # Without a journal it does nothing and never takes the lock: an updater can
  # be about to start.
  [[ -e $JOURNAL ]] || return 0
  exec 9>"$STATUS_DIR/lock"
  flock -n 9 || {
    log "an update is running; trying again later"
    exit 1
  }
  [[ -e $JOURNAL ]] || return 0
  # The journal is right at each step, so a stop only ends the run.
  trap 'log "stopped; the next start goes on"; exit 1' TERM INT HUP
  trap 'resume_failed "the interrupted update to ${TARGET_TAG:-a newer release} could not be ended ($PHASE). $(goes_on "check the free disk space")"' ERR

  local target_commit="" at
  read_update_journal
  if [[ -z $JOURNALED ]]; then
    # It can never be ended, and the gate could keep the office down for good.
    finish_small_state
    rm -f "$JOURNAL"
    resume_ready
    resume_start_office
    write_status failed "an update did not finish, and its record does not name the release it replaced, so the installed files were left as they are"
    return 0
  fi
  if [[ $DEPLOYMENT_KIND == container ]]; then
    container_resume
    return
  fi
  clear_git_locks
  at=$(repo_git rev-parse -q --verify HEAD 2>/dev/null) || at=""
  OLD_DESC=$(repo_git describe --tags --always --match 'v*' "$OLD_COMMIT" 2>/dev/null) || OLD_DESC=${OLD_COMMIT:0:12}
  init_progress || true
  phase validate
  if [[ -n $at && $at != "$OLD_COMMIT" && -n $target_commit && $at != "$target_commit" ]]; then
    # A person took the checkout over: nothing in it is the update's to change.
    finish_small_state
    clear_update_journal
    resume_ready
    resume_start_office
    write_status failed "an update to ${TARGET_TAG:-a newer release} did not finish. The checkout is at another commit now, so it was left as it is"
    return 0
  fi

  resume_claim
  resume_ready
  if [[ -n $BUN_STALE ]]; then
    resume_stop_office
    write_update_journal restored
  fi
  if [[ $JOURNAL_PHASE == whole ]]; then
    resume_whole
  fi
  if [[ $JOURNAL_PHASE == landed ]]; then
    resume_start_office
    phase finalize
    trap - ERR
    git_finalize
    write_status ok "updated $OLD_DESC -> $TARGET_TAG after a restart${DEPS_WARNING:+; warning: $DEPS_WARNING}"
    return 0
  fi
  resume_take_back
}

# Before the office may start: the journal says what the disk holds, and Bun is
# the one that release needs.
resume_claim() {
  WAS_ACTIVE="" BUN_STALE=""
  ! svc is-active --quiet "$SERVICE_NAME" 2>/dev/null || WAS_ACTIVE=1
  if [[ $JOURNAL_PHASE == deps ]]; then
    restore_bun || true
    if [[ -n $WAS_ACTIVE ]] && office_started_since "$JOURNAL_STARTED"; then
      BUN_STALE=1
    else
      write_update_journal restored
    fi
  fi
  if [[ $JOURNAL_PHASE == whole || $JOURNAL_PHASE == landed ]] && starts_unlocked "$target_commit"; then
    write_update_journal back
  fi
  if [[ $JOURNAL_PHASE != whole && $JOURNAL_PHASE != landed ]] && starts_unlocked "$OLD_COMMIT"; then
    write_update_journal back
    resume_ready
    enter_phase recovery-failed
    write_status failed "an update to ${TARGET_TAG:-a newer release} did not finish. The office is locked and stays down, because $OLD_DESC has no locked mode and would start unlocked. Run sudo isomux-rescue unlock to start it"
    exit 0
  fi
  # Also the two-line journal of an older updater, which reads as back: from
  # here on the gate knows it. "mixed" stays while the office runs: it is the
  # old release then, and needs no restart.
  if [[ $JOURNAL_PHASE == back || ($JOURNAL_PHASE == mixed && -z $WAS_ACTIVE) ]]; then
    # On a full disk it goes on when the gate refuses the phase that is there:
    # the take-back frees space first.
    write_update_journal back || extend_old_journal || grep -qsxE 'phase=(mixed|back)' "$JOURNAL"
    JOURNAL_PHASE=back
  fi
}

# On a full disk: the other five lines, behind the two of an older updater's
# journal. They fit in the block that the file has.
extend_old_journal() {
  [[ $(wc -l <"$JOURNAL") -eq 2 ]] &&
    printf 'target=%s\ntarget_commit=%s\nprev=%s\nstarted=%s\nphase=back\n' \
      "$TARGET_TAG" "$target_commit" "$PREV_RELEASE" "$JOURNAL_STARTED" >>"$JOURNAL" &&
    sync "$JOURNAL"
}

# The target is whole on the disk and nobody has seen it answer. It lands, or
# JOURNAL_PHASE is "back" after this.
resume_whole() {
  if ! svc is-enabled --quiet "$SERVICE_NAME" 2>/dev/null; then
    write_status failed "$TARGET_TAG is installed. It was not started, because the office's service is disabled"
    exit 0
  fi
  # A running office can be the old release.
  [[ -z $WAS_ACTIVE ]] || resume_stop_office
  phase start
  resume_start_office
  phase readiness
  if ready_poll "$RESUME_READY_TIMEOUT_S"; then
    write_update_journal landed
    return 0
  fi
  log "$TARGET_TAG does not answer; going back to $OLD_DESC"
  write_update_journal back
  resume_stop_office
}

# What resume_claim, resume_whole and resume_take_back do, for a container. In
# "whole" the office is stopped or the target: the run stopped it before.
container_resume() {
  OLD_DESC=$(cat "$CONTAINER_PREVIOUS$CONTAINER_DIR/release")
  init_progress || true
  phase validate
  [[ $JOURNAL_PHASE != mixed ]] || write_update_journal back
  resume_ready
  if [[ $JOURNAL_PHASE == whole ]]; then
    if ! svc is-enabled --quiet "$SERVICE_NAME" 2>/dev/null; then
      write_status failed "$TARGET_TAG is installed. It was not started, because the office's service is disabled"
      exit 0
    fi
    phase start
    resume_start_office
    phase readiness
    if container_answers "$RESUME_READY_TIMEOUT_S"; then
      write_update_journal landed
    else
      log "$TARGET_TAG does not answer; going back to $OLD_DESC"
      write_update_journal back
    fi
  fi
  if [[ $JOURNAL_PHASE == landed ]]; then
    resume_start_office
    phase finalize
    CONTAINER_DIGEST=$(sed -n 's/^ISOMUX_IMAGE=//p' "$CONTAINER_DIR/office.env")
    CONTAINER_STAGE=$(mktemp -d "$STATUS_DIR/release.XXXXXXXX")
    trap 'rm -rf -- "$CONTAINER_STAGE"' EXIT
    git -C "$TRUST_REPO" cat-file -p "$target_commit:deploy/install.sh" | sha256sum | cut -d ' ' -f 1 >"$CONTAINER_STAGE/installer.sha256"
    trap - ERR
    container_finalize
    write_status ok "updated $OLD_DESC -> $TARGET_TAG after a restart${DEPS_WARNING:+; warning: $DEPS_WARNING}"
    return 0
  fi
  if [[ $JOURNAL_PHASE == back ]]; then
    resume_stop_office
    container_put_back ||
      resume_failed "an update to $TARGET_TAG did not finish, and going back to $OLD_DESC failed. $(goes_on "check the free disk space")"
  elif svc is-active --quiet "$SERVICE_NAME" 2>/dev/null && ! office_answers "$READY_TIMEOUT_S"; then
    resume_stop_office
  fi
  resume_start_restored
}

resume_take_back() {
  if [[ $JOURNAL_PHASE != restored ]]; then
    restore_old_code ||
      resume_failed "an update to ${TARGET_TAG:-a newer release} did not finish, and going back to $OLD_DESC failed; $(office_seen). $(goes_on "check the free disk space")"
    # In "mixed" a running office is the old release: the update never got to
    # its stop, and the gate refuses every start since. One that started in the
    # deps phase can run on the target's Bun.
    if svc is-active --quiet "$SERVICE_NAME" 2>/dev/null &&
      { [[ $JOURNAL_PHASE == back ]] || office_started_since "$JOURNAL_STARTED"; }; then
      resume_stop_office
    fi
    restore_small_state || state_not_back
    mark_restored
  elif [[ -n $WAS_ACTIVE ]] && ! office_answers "$READY_TIMEOUT_S"; then
    # Only a new start can help it.
    resume_stop_office
  fi
  resume_start_restored
}

# The old release is whole on the disk: start it and end the update.
resume_start_restored() {
  if ! svc is-enabled --quiet "$SERVICE_NAME" 2>/dev/null; then
    write_status failed "an update to ${TARGET_TAG:-a newer release} did not finish; $OLD_DESC is back, and it was not started, because the office's service is disabled"
    exit 0
  fi
  phase start
  resume_start_office
  phase readiness
  ready_poll "$RESUME_READY_TIMEOUT_S" ||
    resume_failed "an update to ${TARGET_TAG:-a newer release} did not finish; $OLD_DESC is back but does not answer. $(goes_on "look at the service log")"
  settle_update
  write_status failed "the update to ${TARGET_TAG:-a newer release} did not finish. The office runs $OLD_DESC again. You can update again$(state_note)${DEPS_WARNING:+; warning: $DEPS_WARNING}"
}

# --- Main -------------------------------------------------------------------

main() {
  local arg
  case ${1:-} in
    --arm-resume)
      load_config
      arm_resume
      return
      ;;
    --resume)
      load_config
      resume_update
      return
      ;;
  esac
  for arg in "$@"; do
    case $arg in
      --allow-downgrade) ALLOW_DOWNGRADE=1 ;;
      -*) die "unknown flag: $arg" ;;
      *)
        [[ -z $TARGET_TAG ]] || die "exactly one target tag expected"
        TARGET_TAG=$arg
        ;;
    esac
  done
  [[ -n $TARGET_TAG ]] || die "usage: isomux-update vYYYY.M.D[.N] [--allow-downgrade]"
  [[ $TARGET_TAG =~ $CALVER_RE ]] || die "not a CalVer release tag (vYYYY.M.D[.N]): $TARGET_TAG"

  load_config

  # Never run the copy inside the repo the update is about to rewrite.
  local self
  self=$(readlink -f "$0")
  if [[ $DEPLOYMENT_KIND == git && $self == "${REPO_DIR:-}"/* && -z ${ISOMUX_UPDATE_REEXEC:-} ]]; then
    local tmp
    tmp=$(mktemp /tmp/isomux-update.XXXXXXXXXX)
    cat "$self" >"$tmp"
    chmod 700 "$tmp"
    log "running from inside $REPO_DIR; re-executing a temp copy"
    ISOMUX_UPDATE_REEXEC=1 exec bash "$tmp" "$@"
  fi
  # The re-exec temp copy deletes itself when done (bash holds it open).
  [[ -n ${ISOMUX_UPDATE_REEXEC:-} && $self == /tmp/* ]] && trap 'rm -f "$self"' EXIT

  install -d -m 700 "$STATUS_DIR"
  exec 9>"$STATUS_DIR/lock"
  flock -n 9 || die "another update is already running (lock: $STATUS_DIR/lock)"
  UPDATE_LOCKED=1
  init_progress || true
  trap 'on_signal' TERM INT HUP

  trap on_error ERR

  phase validate
  "${DEPLOYMENT_KIND}_validate"

  phase fetch
  # Resolve the tag in root-owned space, against the configured upstream
  # only. The non-forced refspec makes a moved tag an error, not an update.
  [[ -d $TRUST_REPO ]] || git init -q --bare "$TRUST_REPO"
  git -C "$TRUST_REPO" -c core.fsync=all fetch -q --depth 1 "$REPO_URL" "refs/tags/$TARGET_TAG:refs/tags/$TARGET_TAG" ||
    die "release tag $TARGET_TAG not found at $REPO_URL (or the tag moved upstream - release tags are immutable)"
  local target_commit
  target_commit=$(git -C "$TRUST_REPO" rev-parse -q --verify "refs/tags/$TARGET_TAG^{commit}") ||
    die "could not resolve $TARGET_TAG to a commit in the trust repo"
  "${DEPLOYMENT_KIND}_prepare"

  phase stop
  svc stop "$SERVICE_NAME"
  wait_inactive

  "${DEPLOYMENT_KIND}_state"

  phase start
  svc start "$SERVICE_NAME"

  phase readiness
  "${DEPLOYMENT_KIND}_ready"
  check_public_front_door

  phase finalize
  trap - ERR
  "${DEPLOYMENT_KIND}_finalize"
  if [[ -n $DEPS_WARNING ]]; then
    write_status ok "$(updated_message); warning: $DEPS_WARNING"
  else
    write_status ok "$(updated_message)"
  fi
  log "$(updated_message)"
}

main "$@"
