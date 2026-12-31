#!/usr/bin/env bash
# isomux-oom-protect - keep a memory spike from taking the whole box down.
#
# When an isomux box runs out of memory, the kernel's own last-resort killer
# arrives too late: by then the machine is already swapping so hard that
# nothing responds, including the SSH and VPN daemons you would need to fix it.
# The box looks dead and only a console reboot brings it back.
#
# This sets up the cheap version of the fix:
#   - earlyoom kills ONE process while there is still memory left to act with,
#   - the kill order is tiered so the things that keep the box reachable and
#     usable go last and agent processes go first,
#   - swap is sized not to run out mid-spike, and the kernel is told to prefer
#     dropping file caches over swapping live memory.
#
# Losing one agent is a papercut; losing the box is an outage.
#
# deploy/install.sh installs this at /usr/local/sbin/isomux-oom-protect and
# runs it during an install. It is re-runnable, and runs straight from a
# checkout on a box that was set up before it existed:
#
#   sudo bash deploy/oom-protect.sh --dry-run   # show what would change
#   sudo bash deploy/oom-protect.sh
#
# Nothing here restarts a service other than earlyoom, and the only unit it
# starts is a small re-stamp timer of its own: the new kill order is written to
# the already-running processes directly, so applying it does not interrupt SSH,
# the VPN, or the office.
#
# NOTE FOR MAINTAINERS: this file is embedded verbatim in deploy/install.sh,
# which is downloaded and run on its own and so cannot read repo files. The
# two copies are pinned equal by deploy/install-sh.test.ts - edit here, then
# run `bun run scripts/embed-deploy-scripts.ts` to update the copy there.
#
# Usage (as root):
#   isomux-oom-protect             apply
#   isomux-oom-protect --dry-run   print what it would do, change nothing
#   isomux-oom-protect --restamp   re-apply a user-level office's kill order
#   isomux-oom-protect --fit-box   fit the memory caps and the root disk to
#                                  this box's current RAM and disk
#   isomux-oom-protect --help

set -Eeuo pipefail

TAG=isomux-oom-protect
DRY_RUN=""
RESTAMP=""
FIT_BOX=""
UPDATE_CONVERGE=""
APT_LOCK_TIMEOUT_SECONDS=120
APT_LOCK_POLL_SECONDS=2
SWAPFILE=/swapfile
SWAP_SIZE_MIB=8192
SYSCTL_CONF=/etc/sysctl.d/60-isomux-memory.conf
OFFICE_MEMORY_DROPIN=/etc/systemd/system/isomux.service.d/20-memory.conf
# The same cap for an office that runs as a user unit (systemctl --user). The
# admin directory every user manager reads, so nothing is written into a home.
OFFICE_USER_MEMORY_DROPIN=/etc/systemd/user/isomux.service.d/20-memory.conf
# The cap of each member's agent runner. The drop-in is the template unit's, so
# it holds for the runners that are up and for those of later members.
RUNNER_MEMORY_DROPIN=/etc/systemd/system/isomux-member-runner@.service.d/20-memory.conf
MEMINFO_PATH=/proc/meminfo
CGROUP_ROOT=/sys/fs/cgroup
OFFICE_MEMORY_MIN_MIB=4096
OFFICE_MEMORY_RESERVE_MIB=1024
OFFICE_SWAP_MAX_MIB=6144
# What the office's cap leaves for the server at most (SERVER_MOST_BYTES in
# server/office-groups.ts).
OFFICE_SERVER_MOST_MIB=1536
# For the unit's drop-in, so with systemd's $$ and %%. It runs in the unit's
# .control group, as the office's user. ExecStartPre would come too late:
# systemd starts it in the unit's own folder.
# shellcheck disable=SC2016
OFFICE_UNSPLIT_LINE='ExecStopPost=-/bin/sh -c '\''IFS= read -r g </proc/self/cgroup; g="/sys/fs/cgroup$${g#0::}"; g="$${g%%/.control}"; [ -d "$$g/agents" ] && echo -memory >"$$g/cgroup.subtree_control"'\'
# Where deploy/install.sh puts this tool, and what the re-stamp timer runs.
OOM_TOOL_PATH=/usr/local/sbin/isomux-oom-protect
RESTAMP_UNIT=isomux-oom-restamp
# The boot unit that runs --fit-box.
FIT_BOX_UNIT=isomux-fit-box
# Present only on a Hosted box (the same test as the installer's
# sync_install_kind). The root disk is grown only there.
HOSTED_ENROLLMENT=/etc/isomux/renewal/enrollment.json
# Where the kernel lists block devices. A seam for deploy/oom-protect.test.ts.
SYS_CLASS_BLOCK=/sys/class/block
# How long a restarted office can go unprotected. Short, because the window is
# the whole point of the timer; the run itself is a scan of /proc.
RESTAMP_INTERVAL=1min
# What the office server is tiered at, on either install shape.
OFFICE_SCORE=-500
# How long a unit this tool protects waits before restarting. Paired with the
# StartLimitIntervalSec=0 in the same drop-in: with the rate limit gone, a unit
# that cannot start at all would otherwise retry as fast as the machine allows.
RESTART_BACKOFF=5s
# Where to read and write process state. A seam for deploy/oom-protect.test.ts,
# which points it at a fake tree so the kill-order logic can be tested without
# real pids to race against. Never changed in production.
PROC_ROOT=/proc

log() { printf '[%s] %s\n' "$TAG" "$*"; }
warn() { log "warning: $*"; }

package_manager_locked() {
  local path
  while IFS= read -r path; do
    case $path in
      /var/lib/dpkg/lock | /var/lib/dpkg/lock-frontend | /var/lib/apt/lists/lock | /var/cache/apt/archives/lock)
        return 0
        ;;
    esac
  done < <(lslocks --noheadings --output PATH 2>/dev/null)
  return 1
}

wait_for_package_manager() {
  local remaining=$APT_LOCK_TIMEOUT_SECONDS announced=""
  while package_manager_locked; do
    if [[ -z $announced ]]; then
      log "Ubuntu's package manager is busy; waiting up to ${APT_LOCK_TIMEOUT_SECONDS} seconds for it to finish"
      announced=1
    fi
    ((remaining > 0)) || return 100
    sleep "$APT_LOCK_POLL_SECONDS"
    remaining=$((remaining - APT_LOCK_POLL_SECONDS))
  done
}

run() {
  if [[ -n $DRY_RUN ]]; then
    log "DRY-RUN: $*"
  else
    "$@"
  fi
}

write_file() {
  local path=$1 mode=$2
  if [[ -n $DRY_RUN ]]; then
    log "DRY-RUN: would write $path (mode $mode) with:"
    sed 's/^/    /'
  else
    # Into a sibling, then renamed: a power loss mid-write must not leave an
    # empty file in place of a working one. This matters most for the boot
    # unit (--fit-box), which rewrites the office memory drop-in at boot.
    local staged="$path.new.$$"
    install -d -m 755 "$(dirname "$path")"
    if ! { install -m "$mode" /dev/null "$staged" && cat >"$staged" && mv -f "$staged" "$path"; }; then
      rm -f "$staged"
      return 1
    fi
  fi
}

usage() {
  cat <<EOF
Usage: isomux-oom-protect [--dry-run] [--restamp] [--fit-box] [--update-converge]

  (no option)  install and configure earlyoom, tier the OOM kill order, set
               swap and swappiness
  --restamp    only re-apply the kill order to a running user-level office,
               and stay quiet when it is already right. This is what the
               $RESTAMP_UNIT timer runs every $RESTAMP_INTERVAL.
  --fit-box    fit the memory caps this tool wrote to this box's RAM, and on
               a Hosted box grow the root partition to fill the disk.
               This is what the $FIT_BOX_UNIT unit runs at each boot.
  --update-converge
               repair the installed memory policy, the memory caps this tool
               wrote included, without creating swap or capping an office that
               has no cap
  --dry-run    print what would change, change nothing
EOF
}

# --- earlyoom ---------------------------------------------------------------

install_earlyoom() {
  if command -v earlyoom >/dev/null; then
    log "earlyoom already installed"
    return 0
  fi
  if [[ -n $DRY_RUN ]]; then
    log "DRY-RUN: would wait up to 120s, download earlyoom with a 600s limit, and apt-get -o DPkg::Lock::Timeout=120 install -y --no-download -o Dpkg::Options::=--force-confold earlyoom"
    return 0
  fi
  # --force-confold for the same reason as the installer's apt_install: a
  # noninteractive frontend does not answer dpkg's conffile prompt, and a run
  # with nothing on stdin dies at it. Keep whatever the operator has; this
  # script drives earlyoom through a drop-in and never reads
  # /etc/default/earlyoom anyway.
  wait_for_package_manager || {
    warn "Ubuntu's package manager stayed busy for ${APT_LOCK_TIMEOUT_SECONDS} seconds; earlyoom was not installed"
    return 1
  }
  # The download runs under a limit, so a package mirror that stops sending
  # cannot hold this step forever; the install from the cache has none, so the
  # limit never stops dpkg.
  local apt_opts=(-o DPkg::Lock::Timeout=120 -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30)
  # --foreground keeps apt-get in this script's process group, so Ctrl-C still
  # reaches it.
  timeout --foreground --kill-after=30 600 apt-get "${apt_opts[@]}" install -y --download-only earlyoom >/dev/null 2>&1 || {
    warn "could not download earlyoom: the package mirror did not answer, or earlyoom is not in your apt sources (it lives in Ubuntu's universe component). The kill order and swap settings below still apply, but nothing will step in early under memory pressure. Install it later with: apt-get install earlyoom"
    return 1
  }
  DEBIAN_FRONTEND=noninteractive apt-get "${apt_opts[@]}" install -y --no-download -o Dpkg::Options::=--force-confold earlyoom >/dev/null 2>&1 || {
    warn "could not install earlyoom (it lives in Ubuntu's universe component). The kill order and swap settings below still apply, but nothing will step in early under memory pressure. Install it later with: apt-get install earlyoom"
    return 1
  }
  log "installed earlyoom"
}

# Thresholds and the shield list, as a drop-in rather than /etc/default/earlyoom:
# the packaged command line is replaced outright, so there is exactly one place
# that decides how the daemon runs.
#
# -m 5,5       SIGKILL at 5% memory left, with no SIGTERM first. With a lower
#              second value a program that ignores SIGTERM can hold the memory
#              between the two for as long as it runs (task 61268af1). Under the
#              office's own guard (server/memory-guard.ts), which acts from 10%
#              on and says in the chat what it ended.
# -s 100,100   ignore swap entirely. The default only kills once BOTH memory
#              and swap are nearly full, which on a box with a large swap file
#              means the kill never arrives: the machine spends the whole
#              descent thrashing instead.
# --avoid      the daemons that keep the box reachable and the office alive
#
# There is no --prefer. The office already raises every process it starts to
# one score (server/oom-stamp.ts), so among them size decides and the biggest
# goes first - usually the build that caused the spike. A name bonus for
# `claude`, `node` or `chrome` overrode that: earlyoom killed a 300 MB agent
# before the multi-GB `bun` build it had started (task 416a473f).
#
# --avoid matches a process NAME, which is why the office server is shielded as
# `isomux` and not as `bun`. It runs under bun, so its name used to be `bun` - 
# and so is every `bun install` and `bun run build` an agent starts. Shielding
# that name shielded the multi-GB build spike this whole setup exists to kill,
# while the server gained nothing its own workload did not also get. The server
# now names itself `isomux` at startup (server/process-name.ts) so the two can
# be told apart. A build keeps the name `bun` and is a candidate again.
#
# An office older than that rename is still called `bun` and so is not matched
# here. What it falls back on is the OOMScoreAdjust tier, the stronger of the
# two shields - either the one its system unit already carries, or the one this
# tool stamps onto it below. Note that an old USER-level office that this tool
# has never been run against has neither, since its configured tier is the
# ineffective one. Keeping `bun` in the list to cover that case is what caused
# the bug, so it stays out.
configure_earlyoom() {
  write_file /etc/systemd/system/earlyoom.service.d/isomux.conf 644 <<'EOF'
# Written by isomux-oom-protect. Replaces the packaged command line, so
# /etc/default/earlyoom is not consulted.
[Service]
ExecStart=
ExecStart=/usr/bin/earlyoom -m 5,5 -s 100,100 -r 3600 --avoid '^(systemd|systemd-.+|sshd|tailscaled|caddy|earlyoom|isomux)$'
# The process that decides who dies must never be a candidate itself.
OOMScoreAdjust=-1000
Nice=-20
EOF
  run systemctl daemon-reload
  run systemctl enable earlyoom
  run systemctl restart earlyoom
}

# --- office memory bounds --------------------------------------------------

# Keep the office inside the box instead of letting its build and agent
# processes consume the operator's last login shell. The cap is 85% of the RAM
# less 1 GiB. That leaves 15% or more of the machine available at the cap, above
# the lines where the office's guard and earlyoom end processes for the whole
# machine: an honest load at the cap swaps, and loses nothing. It is not
# sensible on a small self-hosted box: below 4 GiB it would remove too much of
# the RAM that made the office usable before this tool ran, so those boxes keep
# their existing uncapped behavior.
#
# MemoryHigh is written as infinity, so that a reload takes an older version's
# brake off a running office. Over MemoryHigh the kernel slows every process of
# the unit, the server too, and ends none: with the swap full, one program held
# an office still for 32 minutes (task 61268af1). At MemoryMax with the swap
# full it ends the largest one.
#
# MemorySwapMax stays at 6 GiB even when the box has less swap. In that case the
# global swap supply binds first, so scaling this cgroup value down would only
# make the measured exhaustion cliff arrive sooner.
#
# The cap goes to both install shapes: the system unit deploy/install.sh makes,
# and the user unit of docs/hosting/blocks/service.md. On a hosted box the user
# drop-in is inert, since the isomux account has no user unit of that name. It
# is written even when no office runs, so a box set up before its office
# starts still gets the cap. Of a user manager only isomux.service is capped,
# never the whole user@.service: that slice also holds the office's apps, which
# the system shape leaves outside the cap too.
#
# The agents of a member with their own OS user run outside the office's unit,
# in an isomux-member-runner@ unit. Each of those gets what the office gives its
# own agents (server/office-groups.ts). The caps are not divided by the number
# of members: that would end honest work while the box has free memory. When
# several units use much at once, the guard's lines for the whole machine and
# earlyoom act.
#
# A drop-in applies to a running unit when its manager reloads, without a
# restart (measured on systemd 255 for a user unit, 2026-10-21). This reloads
# the system manager and the user manager of a running user-level office, then
# reads the cap back from each running office's cgroup. A user manager whose
# office is loaded but stopped keeps its old config until it reloads; the
# service.md setup reloads it.
configure_office_memory_cap() {
  local mem_total_kib mem_total_mib memory_max_mib
  mem_total_kib=$(awk '$1 == "MemTotal:" { print $2; exit }' "$MEMINFO_PATH" 2>/dev/null || true)
  if [[ ! $mem_total_kib =~ ^[0-9]+$ ]]; then
    warn "could not read MemTotal from $MEMINFO_PATH, so the office memory cap was not written"
    return 0
  fi
  mem_total_mib=$((mem_total_kib / 1024))
  if ((mem_total_mib < OFFICE_MEMORY_MIN_MIB)); then
    warn "this box has ${mem_total_mib} MiB RAM; leaving the office uncapped because the measured 1 GiB reserve is not suitable below ${OFFICE_MEMORY_MIN_MIB} MiB"
    return 0
  fi
  memory_max_mib=$(((mem_total_mib - OFFICE_MEMORY_RESERVE_MIB) * 85 / 100))

  office_memory_dropin_text "$memory_max_mib" | write_file "$OFFICE_MEMORY_DROPIN" 644
  office_memory_dropin_text "$memory_max_mib" | write_file "$OFFICE_USER_MEMORY_DROPIN" 644
  local runner_changed=""
  if runner_memory_dropin_due "$memory_max_mib" may-create && write_runner_memory_dropin "$memory_max_mib"; then
    runner_changed=1
  fi
  run systemctl daemon-reload

  local cgroup user_pid running=""
  user_pid=$(find_user_isomux_pid) || user_pid=""
  if [[ -n $user_pid ]]; then
    running=1
    # An unconfirmed readback is a warning here, not a failed install: only
    # --fit-box, which systemd watches, turns it into a failed run.
    apply_user_office_memory_cap "$user_pid" "$memory_max_mib" || true
  fi
  [[ -n $DRY_RUN ]] && return 0
  cgroup=$(systemctl show isomux.service --property=ControlGroup --value 2>/dev/null || true)
  if [[ -n $cgroup && -d $CGROUP_ROOT$cgroup ]]; then
    running=1
    confirm_office_memory_cap "office" "$cgroup" "$memory_max_mib" || true
  fi
  [[ -n $running ]] || log "office memory cap written; it takes effect when the office starts"
  [[ -z $runner_changed ]] || confirm_runner_memory_caps "$memory_max_mib" || true
}

# Reload the user manager that runs the office at this pid, as its user, so the
# drop-in reaches the running unit. Through the manager's private socket, with
# a clean environment: there is no user D-Bus session to reach from root.
apply_user_office_memory_cap() {
  local pid=$1 memory_max_mib=$2 cgroup uid user
  cgroup=$(sed -n 's/^0:://p' "$PROC_ROOT/$pid/cgroup" 2>/dev/null | head -n 1) || cgroup=""
  # The cap is the unit's, and the server can be in a group below it.
  case $cgroup in
    *.service/office | *.service/agents) cgroup=${cgroup%/*} ;;
  esac
  uid=$(sed -n 's|.*/user@\([0-9][0-9]*\)\.service/.*|\1|p' <<<"$cgroup")
  if [[ -z $uid ]] || ! user=$(id -nu "$uid" 2>/dev/null); then
    warn "office memory cap written but not applied: user id ${uid:-unknown} of the user-level office (pid $pid) has no user name. It applies after a reboot."
    return 0
  fi
  if ! run runuser -u "$user" -- env -i "XDG_RUNTIME_DIR=/run/user/$uid" systemctl --user daemon-reload; then
    warn "office memory cap written but not applied: could not reload the user manager of $user. To apply it, run 'systemctl --user daemon-reload' as $user."
    return 0
  fi
  [[ -n $DRY_RUN ]] && return 0
  confirm_office_memory_cap "user-level office" "$cgroup" "$memory_max_mib"
}

# Read the cap back from the kernel: what systemd reports is what was asked for.
# Returns 1 when the kernel holds something else.
confirm_office_memory_cap() {
  local what=$1 cgroup=$2 memory_max_mib=$3
  local expected_max expected_high expected_swap actual_max actual_high actual_swap
  expected_max=$((memory_max_mib * 1024 * 1024))
  expected_high=max
  expected_swap=$((OFFICE_SWAP_MAX_MIB * 1024 * 1024))
  actual_max=$(cat "$CGROUP_ROOT$cgroup/memory.max" 2>/dev/null || true)
  actual_high=$(cat "$CGROUP_ROOT$cgroup/memory.high" 2>/dev/null || true)
  actual_swap=$(cat "$CGROUP_ROOT$cgroup/memory.swap.max" 2>/dev/null || true)
  if [[ $actual_max == "$expected_max" && $actual_high == "$expected_high" && $actual_swap == "$expected_swap" ]]; then
    log "$what memory cap confirmed in the running cgroup: MemoryMax=${memory_max_mib}M, MemorySwapMax=${OFFICE_SWAP_MAX_MIB}M"
  else
    warn "$what memory cap NOT confirmed in the running cgroup: asked for $expected_max/$expected_high/$expected_swap bytes, kernel reports ${actual_max:-unreadable}/${actual_high:-unreadable}/${actual_swap:-unreadable}"
    return 1
  fi
}

# --- fitting a resized box -------------------------------------------------

# A provider plan change (Hosted: Entry to Poweruser) gives a box more RAM and
# a bigger disk, and nobody is meant to log in to it afterwards. The cap above
# is written in absolute values from the RAM at install time, so without this
# the office would gain none of the new RAM, silently. And the root partition
# keeps its old size unless something grows it.
#
# The $FIT_BOX_UNIT unit runs --fit-box at each boot, before the office and
# before any user manager starts, so both pick up the new cap at their start.
# When nothing changed it writes nothing and prints nothing.

# The text of the office memory drop-in for the given limits, in MiB. The one
# source of that text, for an install and for --fit-box.
office_memory_dropin_text() {
  local memory_max_mib=$1
  printf '%s\n' \
    "# Written by isomux-oom-protect from this box's RAM at the time the tool ran." \
    "[Service]" \
    "MemoryMax=${memory_max_mib}M" \
    "MemoryHigh=infinity" \
    "MemorySwapMax=${OFFICE_SWAP_MAX_MIB}M" \
    "# The office splits its unit, so that this memory limit reaches its agents" \
    "# and not the server (server/office-groups.ts). The variable tells it that" \
    "# this start may do that." \
    "Delegate=memory" \
    "Environment=ISOMUX_MEMORY_GROUPS=1" \
    "# Takes the split back after a stop. Else one process that outlived the stop" \
    "# makes systemd refuse each later start. Here and not in a file of the" \
    "# release, so that an older release has it too." \
    "$OFFICE_UNSPLIT_LINE"
}

# What the office gives its agents of a unit with this cap: all but 20%, or all
# but OFFICE_SERVER_MOST_MIB when that is more.
agents_memory_max_mib() {
  local most=$(($1 * 4 / 5)) rest=$(($1 - OFFICE_SERVER_MOST_MIB))
  printf '%s\n' $((rest > most ? rest : most))
}

# The text of the runners' memory drop-in for the given cap of the office. No
# split: at its cap a runner still answers for the member's other agents.
runner_memory_dropin_text() {
  printf '%s\n' \
    "# Written by isomux-oom-protect from this box's RAM at the time the tool ran." \
    "# The limit of the office's own agents, for each member's agent runner." \
    "[Service]" \
    "MemoryMax=$(agents_memory_max_mib "$1")M" \
    "MemoryHigh=infinity" \
    "MemorySwapMax=${OFFICE_SWAP_MAX_MIB}M"
}

# Whether the runners' drop-in has to be written. One without the marker is the
# operator's. A missing one is due only with may-create as the second argument.
runner_memory_dropin_due() {
  local memory_max_mib=$1 create=${2:-}
  if [[ ! -e $RUNNER_MEMORY_DROPIN ]]; then
    [[ $create == may-create ]]
    return
  fi
  grep -qs '^# Written by isomux-oom-protect' "$RUNNER_MEMORY_DROPIN" || return 1
  ! runner_memory_dropin_text "$memory_max_mib" | cmp -s - "$RUNNER_MEMORY_DROPIN"
}

write_runner_memory_dropin() {
  if ! runner_memory_dropin_text "$1" | write_file "$RUNNER_MEMORY_DROPIN" 644; then
    warn "could not write $RUNNER_MEMORY_DROPIN; the agent runners of members keep the memory cap they have"
    return 1
  fi
}

# Read the cap back from each running runner. Returns 1 when one lacks it.
confirm_runner_memory_caps() {
  local max cgroup name rc=0
  [[ -z $DRY_RUN ]] || return 0
  max=$(agents_memory_max_mib "$1")
  # One line for each loaded instance, empty for a stopped one. The paths hold
  # backslashes.
  while IFS= read -r cgroup; do
    [[ -n $cgroup && -d $CGROUP_ROOT$cgroup ]] || continue
    name=${cgroup##*/isomux-member-runner@}
    confirm_office_memory_cap "agent runner of OS user ${name%.service}:" "$cgroup" "$max" || rc=1
  done < <(systemctl show 'isomux-member-runner@*.service' --property=ControlGroup --value 2>/dev/null)
  return "$rc"
}

# Bring each office memory drop-in THIS tool wrote (it carries the marker) to
# the text an install on this RAM writes. The comparison is the whole text,
# byte for byte, so a drop-in in an older wording is also brought to today's.
# A drop-in without the marker is the operator's, and a box without one was
# installed uncapped: both are left as they are, as an update leaves them.
#
# The runners' drop-in is fitted in the same way. It is also added when it is
# missing and the office's system unit has this tool's cap: offices from before
# it existed get it so.
fit_office_memory_cap() {
  local mem_total_kib mem_total_mib memory_max_mib
  mem_total_kib=$(awk '$1 == "MemTotal:" { print $2; exit }' "$MEMINFO_PATH" 2>/dev/null || true)
  if [[ ! $mem_total_kib =~ ^[0-9]+$ ]]; then
    warn "could not read MemTotal from $MEMINFO_PATH, so the office memory cap was not fitted"
    return 1
  fi
  mem_total_mib=$((mem_total_kib / 1024))
  memory_max_mib=$(((mem_total_mib - OFFICE_MEMORY_RESERVE_MIB) * 85 / 100))

  local rc=0 file system_changed="" user_changed="" runner_changed="" create=""
  for file in "$OFFICE_MEMORY_DROPIN" "$OFFICE_USER_MEMORY_DROPIN"; do
    [[ -f $file ]] || continue
    grep -qs '^# Written by isomux-oom-protect' "$file" || continue
    office_memory_dropin_text "$memory_max_mib" | cmp -s - "$file" && continue
    if ((mem_total_mib < OFFICE_MEMORY_MIN_MIB)); then
      warn "this box has ${mem_total_mib} MiB RAM, under ${OFFICE_MEMORY_MIN_MIB} MiB; leaving the office memory cap in $file as it is"
      continue
    fi
    if ! office_memory_dropin_text "$memory_max_mib" | write_file "$file" 644; then
      warn "could not rewrite $file; the office keeps its old memory cap"
      rc=1
      continue
    fi
    log "office memory cap in $file fitted to this box's RAM: MemoryMax=${memory_max_mib}M"
    if [[ $file == "$OFFICE_MEMORY_DROPIN" ]]; then system_changed=1; else user_changed=1; fi
  done
  if ((mem_total_mib >= OFFICE_MEMORY_MIN_MIB)); then
    grep -qs '^# Written by isomux-oom-protect' "$OFFICE_MEMORY_DROPIN" && create=may-create
    if runner_memory_dropin_due "$memory_max_mib" "$create"; then
      if write_runner_memory_dropin "$memory_max_mib"; then runner_changed=1; else rc=1; fi
    fi
  fi
  [[ -n $system_changed || -n $user_changed || -n $runner_changed ]] || return "$rc"

  if ! run systemctl daemon-reload; then
    warn "could not reload systemd; the new memory caps apply after the next reboot"
    return 1
  fi
  if [[ -n $runner_changed ]]; then
    confirm_runner_memory_caps "$memory_max_mib" || rc=1
  fi
  [[ -n $system_changed || -n $user_changed ]] || return "$rc"
  local user_pid cgroup running=""
  if [[ -n $user_changed ]]; then
    user_pid=$(find_user_isomux_pid) || user_pid=""
    if [[ -n $user_pid ]]; then
      running=1
      apply_user_office_memory_cap "$user_pid" "$memory_max_mib" || rc=1
    fi
  fi
  [[ -n $DRY_RUN ]] && return "$rc"
  if [[ -n $system_changed ]]; then
    cgroup=$(systemctl show isomux.service --property=ControlGroup --value 2>/dev/null || true)
    if [[ -n $cgroup && -d $CGROUP_ROOT$cgroup ]]; then
      running=1
      confirm_office_memory_cap "office" "$cgroup" "$memory_max_mib" || rc=1
    fi
  fi
  [[ -n $running ]] || log "the new office memory cap takes effect when the office starts"
  return "$rc"
}

# Grow the root partition and its ext4 filesystem to the size of the disk.
# Hosted boxes only: on a self-hosted box the operator owns the partition
# table, and space past the root partition may be theirs on purpose.
#
# Both steps are idempotent. growpart answers NOCHANGE when the partition
# already fills the disk, and resize2fs then has nothing to do. resize2fs runs
# after a NOCHANGE too: a boot can end between the two steps. Only a plain
# partition with ext4 is grown; anything else (LVM, xfs) is left alone.
grow_root_filesystem() {
  if [[ ! -f $HOSTED_ENROLLMENT ]]; then
    log "root disk: skipped: not a Hosted box"
    return 0
  fi
  if ! command -v growpart >/dev/null; then
    log "root disk: skipped: growpart is not installed"
    return 0
  fi
  local source fstype name number disk out rc
  read -r source fstype < <(findmnt -n -o SOURCE,FSTYPE / 2>/dev/null) || true
  if [[ -z ${source:-} ]]; then
    warn "root disk: could not read the root mount"
    return 1
  fi
  if [[ ${fstype:-} != ext4 ]]; then
    log "root disk: skipped: the root filesystem is ${fstype:-unknown}, not ext4"
    return 0
  fi
  name=${source#/dev/}
  if [[ $source != /dev/* || ! -r $SYS_CLASS_BLOCK/$name/partition ]]; then
    log "root disk: skipped: $source is not a plain disk partition"
    return 0
  fi
  number=$(<"$SYS_CLASS_BLOCK/$name/partition")
  # The partition's sysfs entry sits below its disk's entry: sda1 below sda,
  # nvme0n1p2 below nvme0n1. Not derived from the name, which differs by driver.
  disk=$(basename "$(dirname "$(readlink -f "$SYS_CLASS_BLOCK/$name")")")
  if [[ ! $number =~ ^[0-9]+$ || -z $disk || ! -e $SYS_CLASS_BLOCK/$disk ]]; then
    warn "root disk: could not find the disk of $source"
    return 1
  fi
  if [[ -n $DRY_RUN ]]; then
    log "DRY-RUN: would run growpart /dev/$disk $number, then resize2fs $source"
    return 0
  fi
  rc=0
  out=$(growpart "/dev/$disk" "$number" 2>&1) || rc=$?
  if ((rc == 0)); then
    log "root disk: partition $source grown to the size of /dev/$disk"
  elif ((rc == 1)) && [[ $out == *NOCHANGE* ]]; then
    :
  else
    warn "root disk: growpart /dev/$disk $number failed: $out"
    return 1
  fi
  if ! out=$(resize2fs "$source" 2>&1); then
    warn "root disk: resize2fs $source failed: $out"
    return 1
  fi
  ((rc != 0)) || log "root disk: filesystem on $source grown"
  return 0
}

# Written and enabled by an install and by an update, never started by them:
# a start would grow the disk in the middle of an update. It runs at the next
# boot, which is what a provider plan change ends with.
install_fit_box_unit() {
  write_file "/etc/systemd/system/$FIT_BOX_UNIT.service" 644 <<EOF || return 1
# Written by isomux-oom-protect.
[Unit]
Description=Fit the Isomux memory caps and root disk to this box
After=local-fs.target
# Before any user manager too: user@.service runs after
# systemd-user-sessions.service, and a manager that loads the user drop-in
# before this rewrites it would start a user-level office with the old cap.
Before=isomux.service systemd-user-sessions.service

[Service]
Type=oneshot
ExecStart=$OOM_TOOL_PATH --fit-box
# A oneshot has no start timeout by default, and the office waits for it.
TimeoutStartSec=5min

[Install]
WantedBy=multi-user.target
EOF
  run systemctl daemon-reload || return 1
  if ! run systemctl enable "$FIT_BOX_UNIT.service"; then
    warn "could not enable $FIT_BOX_UNIT.service, so a resized box keeps its old office memory cap"
    return 1
  fi
}

# --- kill order -------------------------------------------------------------

# Lower score = killed later. A best-effort bias, not a guarantee: the kernel
# combines it with its own "roughly biggest" heuristic.
#
#   -900  ssh, tailscaled                    keep the box reachable
#   -900  resolved, networkd, logind         keep it usable once reached
#   -500  isomux, caddy                      keep the office up
#
# The second row is there because of a measured incident, not a theory. During
# the capacity benchmark a box under global memory pressure had earlyoom kill
# its way down the process table at about four kills a second - apparmor_parser,
# rsyslogd, three agettys, systemd-resolved, systemd-timesyncd, systemd-logind -
# and resolved never came back (see the restart note below). The box then
# answered ssh and every liveness probe for three hours while no process on it
# could resolve a hostname.
#
# Two things made that possible, and both are worth knowing before touching this
# table. earlyoom ranks by the kernel's oom_score, which is (1000 + adj) * 2/3
# for anything small: every idle daemon on the box sits at exactly 666,
# regardless of how little memory it holds. So the ordering among small processes
# is arbitrary, and the gap between a 5 MiB daemon and a 300 MB agent is only
# about 20 points. On top of that, the earlyoom drop-in of the day had `bun` in
# its --avoid list, which took 300 off every agent process and left the system
# daemons as the highest-scoring candidates on the box. That part is already
# fixed above; this table fixes the rest, by putting the daemons that must
# survive far below the 666 floor rather than a nudge below it.
#
# --avoid alone would not do it: it is a 300-point bias applied by earlyoom, and
# it does not exist for the kernel's own killer. A negative score is both.
#
# Two are left alone because Ubuntu 24.04 already ships them below the floor,
# measured on a box: `systemd-journald.service` at -250, and `dbus.service` at
# -900, which is exactly what this table would have written anyway. That says
# nothing about `dbus-broker.service`, a different unit that some distributions
# ship instead; it is not tiered here because no box isomux supports runs it.
#
# What this table does NOT fix, and what actually turned that incident into a
# three-hour outage: a daemon that does get killed may not come back. resolved
# was SIGKILLed five times in two seconds, hit systemd's default start limit of
# five starts per ten seconds, logged "Start request repeated too quickly" and
# stayed failed until someone noticed. Surviving the spike and recovering from
# it are separate problems; this is the first one.
#
# Two facts worth remembering. A score is inherited at fork, so these tiers
# would hand the office's own agents and builds the same protection as the
# office - the office undoes that from inside the server by raising its
# descendants back above itself (server/oom-stamp.ts). That is not this
# table's job. And on a user-level
# office (systemctl --user) the -500 from the unit file does not apply: Ubuntu's
# user manager lacks the privilege to lower scores, the write fails silently,
# and everything runs at 100. This script repairs the running office from root
# instead, and installs a timer that repeats the repair after every office
# restart. `systemctl show` echoes the configured value either way; only
# /proc/PID/oom_score_adj tells the truth, which is why every write below is
# read back.

# A process's start time; together with its pid it identifies it uniquely
# (a pid on its own can be recycled). Field 22 of PROC_ROOT/PID/stat,
# reached by dropping everything up to the last ')' because the process
# name in field 2 may contain spaces.
proc_starttime() {
  sed 's/.*) //' "$PROC_ROOT/$1/stat" 2>/dev/null | awk '{ print $20 }'
}

# Set the kill order on a running process and read it back from /proc. The
# readback is the point: a refused write is silent and `systemctl show`
# reports what was ASKED for, not what took (task c5b4e89e).
stamp_pid() {
  local pid=$1 score=$2 what=$3
  [[ -n $pid && $pid != 0 && -r $PROC_ROOT/$pid/stat ]] || return 1
  if [[ -n $DRY_RUN ]]; then
    log "DRY-RUN: would set oom_score_adj=$score on the running $what (pid $pid)"
    return 0
  fi
  # Start time is read before the write and re-read only AFTER the readback,
  # so one identity check covers both; a recycled pid cannot fake a success.
  local before after actual
  before=$(proc_starttime "$pid")
  printf '%s\n' "$score" >"$PROC_ROOT/$pid/oom_score_adj" 2>/dev/null || true
  actual=$(cat "$PROC_ROOT/$pid/oom_score_adj" 2>/dev/null) || actual=""
  after=$(proc_starttime "$pid")
  if [[ -z $before || -z $after || $after != "$before" ]]; then
    warn "$what (pid $pid) exited mid-write; nothing verified. Re-run this tool."
    return 1
  fi
  if [[ $actual != "$score" ]]; then
    warn "kill order NOT applied to $what (pid $pid): asked for $score, the kernel reports $actual."
    return 1
  fi
  log "  $what (pid $pid): oom_score_adj=$actual confirmed"
  return 0
}

oom_tier() {
  local unit=$1 score=$2 restart=${3:-} restart_line="" restart_note=""
  if [[ -n $restart ]]; then
    printf -v restart_line 'Restart=%s\n' "$restart"
    printf -v restart_note '%s\n' \
      "# The Caddy package ships no Restart= policy, so this drop-in adds" \
      "# Restart=$restart with RestartSec=$RESTART_BACKOFF and no start limit." \
      "# This deliberate crash loop is better than a dark front door."
  fi
  write_file "/etc/systemd/system/$unit.d/isomux-oom.conf" 644 <<EOF
# Written by isomux-oom-protect.
[Unit]
# Being killed under memory pressure must not be permanent. systemd gives up
# after 5 starts in 10 seconds and leaves the unit failed, and these daemons
# restart at RestartSec=0 out of the box - measured, systemd-resolved spent all
# five inside two seconds during an earlyoom cascade and then stayed dead for
# three hours while the box went on answering ssh and every liveness probe.
# Retry forever instead, with the backoff below so forever is not a spin.
${restart_note}StartLimitIntervalSec=0

[Service]
OOMScoreAdjust=$score
${restart_line}RestartSec=$RESTART_BACKOFF
EOF
  # A unit file only takes effect at the next start, and restarting sshd or
  # tailscaled to pick it up is exactly the disruption this script exists to
  # avoid. Write it to the running process too.
  local pid
  pid=$(systemctl show -p MainPID --value "$unit" 2>/dev/null) || pid=0
  stamp_pid "$pid" "$score" "$unit" || true
}

# The office on a `systemctl --user` install ----------------------------------
#
# The tier above writes a drop-in for a SYSTEM unit. An office installed the
# self-hosted way (docs/self-hosted.md) has no isomux.service on the system bus,
# so that drop-in is inert - and the obvious repair, a matching drop-in under
# the user's own systemd, does not work either.
#
# Measured on a live office box, 2026-07-31. Ubuntu starts every user manager at
# OOMScoreAdjust=100 (/usr/lib/systemd/system/user@.service) and its services
# inherit that. Lowering a score needs CAP_SYS_RESOURCE, which a user manager
# does not have, so its request for -500 is refused by the kernel - while
# `systemctl --user show` still cheerfully reports -500 and the service starts
# clean. The server reads 100.
#
# Root is not subject to that limit and can write the score straight onto the
# running processes, which is what this does: the server, and what started it
# in the unit. The unit of docs/hosting/blocks/service.md runs "bun run dev", so
# the server is a child of the unit's first process. When that one is killed,
# systemd stops the unit and the server with it, so both need the score.
#
# Because the score is written to a process rather than to a config, it dies
# with it: an office that restarts comes back at 100 again. The re-stamp timer
# further down is what puts it back, so nobody has to re-run this tool by hand
# after every restart.
#
# The other half of the problem - ordering the office's own agents against the
# office - is not solved here at all. The office does that for itself, on every
# install shape, by raising its descendants' scores from inside the server
# (server/oom-stamp.ts): raising a score needs no privilege, only lowering one
# does.
#
# Making the value survive natively would mean lowering the whole user manager,
# putting every process in that operator's login session under the same
# protection - a policy decision this script does not get to make on its own.

# Print the pid of the first process of a running user-level isomux service, if
# there is one. That is the server only when the unit starts it directly.
#
# Found by cgroup rather than by asking systemd: there is no user D-Bus session
# to reach into from here, and this works the same whether the operator happens
# to be logged in or not. The first process is the one whose parent is outside
# the unit.
find_user_isomux_pid() {
  local proc pid ppid
  for proc in "$PROC_ROOT"/[0-9]*; do
    pid=${proc##*/}
    grep -qs '/user@[0-9]*\.service/.*/isomux\.service' "$proc/cgroup" || continue
    # In a split unit, never the server: an orphan of an agent, for example.
    grep -qs '/isomux\.service/agents$' "$proc/cgroup" && continue
    ppid=$(awk '/^PPid:/ { print $2 }' "$proc/status" 2>/dev/null) || continue
    grep -qs '/user@[0-9]*\.service/.*/isomux\.service' \
      "$PROC_ROOT/$ppid/cgroup" && continue
    printf '%s\n' "$pid"
    return 0
  done
  return 1
}

# Print the pid of the office server in a running user-level isomux service.
#
# By its name (server/process-name.ts). An agent can run an office of its own,
# and in a unit that is not split it is in the same group, also as an orphan.
# The unit's server is older than all it starts, so the oldest one counts.
find_user_office_server() {
  local file pid comm start best="" best_start=""
  while IFS= read -r file; do
    pid=${file%/cgroup}
    pid=${pid##*/}
    read -r comm 2>/dev/null <"$PROC_ROOT/$pid/comm" || continue
    [[ $comm == isomux ]] || continue
    grep -qs '/isomux\.service/agents$' "$file" && continue
    start=$(proc_starttime "$pid") || continue
    [[ $start =~ ^[0-9]+$ ]] || continue
    if [[ -z $best ]] || ((start < best_start)); then
      best=$pid
      best_start=$start
    fi
  done < <(grep -ls '/user@[0-9]*\.service/.*/isomux\.service' "$PROC_ROOT"/[0-9]*/cgroup)
  [[ -n $best ]] || return 1
  printf '%s\n' "$best"
}

# Print the pid of each process between this one and the unit's edge, from this
# one up. The user manager is outside the unit and keeps its score.
user_office_ancestors() {
  local pid=$1
  while pid=$(awk '/^PPid:/ { print $2 }' "$PROC_ROOT/$pid/status" 2>/dev/null) &&
    grep -qs '/user@[0-9]*\.service/.*/isomux\.service' "$PROC_ROOT/$pid/cgroup"; do
    printf '%s\n' "$pid"
  done
}

configure_user_level_office() {
  local server first="" pid what rc=0
  local -a pids=() todo=()
  if server=$(find_user_office_server); then
    mapfile -t pids < <(user_office_ancestors "$server")
    pids=("$server" "${pids[@]}")
  else
    # "bun run dev" builds the UI before it starts the server. The process that
    # becomes the server can exist by now and keeps its old score: the next
    # --restamp finds it by its new name.
    server=""
    first=$(find_user_isomux_pid) || return 0
    pids=("$first")
  fi
  # The timer below runs this every $RESTAMP_INTERVAL. When the office has not
  # restarted there is nothing to do, and nothing worth a line in the journal.
  for pid in "${pids[@]}"; do
    [[ -n $RESTAMP && $(cat "$PROC_ROOT/$pid/oom_score_adj" 2>/dev/null) == "$OFFICE_SCORE" ]] ||
      todo+=("$pid")
  done
  ((${#todo[@]})) || return 0
  if [[ -n $server ]]; then
    log "found a user-level office (pid $server); setting its kill order from root"
  else
    log "found a user-level Isomux service (pid $first), but no running office server in it yet; setting the kill order of its first process"
  fi
  for pid in "${todo[@]}"; do
    what="process that starts the user-level office"
    [[ $pid != "$server" ]] || what="user-level office"
    stamp_pid "$pid" "$OFFICE_SCORE" "$what" || rc=1
  done
  # In the timer's mode systemd is the only thing watching, so an attempted but
  # unverified stamp has to come back as a failed run. Exiting 0 here would
  # record a minute-by-minute history of success for protection that is not
  # there, which is the exact shape of the bug this whole tool came from.
  # The full install path stays best-effort: it has other work to finish, and
  # stamp_pid has already said what went wrong either way.
  [[ -z $RESTAMP ]] || return "$rc"
}

# Keeping that stamp applied --------------------------------------------------
#
# Polling, once every $RESTAMP_INTERVAL, rather than reacting to the restart: a
# path unit would need one fixed file to watch, and this tool deliberately does
# not know which user runs the office - it scans /proc for it precisely because
# of that.
#
# Installed on every box, including a hosted one whose office is a system unit
# and already carries the score in its unit file. There the timer finds no
# user-level office and says nothing. The alternative, installing it only when an
# office happens to be running at the moment this tool runs, silently skips the
# operator who sets a box up before starting the office.
#
# One thing to know on a box with more than one login: whoever can create their
# own systemd user unit named isomux.service gets this -500 on it. That is
# already true of running this tool by hand, and an isomux box is a
# single-operator box - everyone with an office account effectively has a shell
# on it (docs/self-hosted.md).
install_restamp_timer() {
  # The unit runs the copy at $OOM_TOOL_PATH, so that copy has to be THIS
  # version of the tool: one installed before --restamp existed would answer
  # every single run with a usage error.
  local self
  self=$(readlink -f "${BASH_SOURCE[0]}" 2>/dev/null) || self=""
  if [[ -z $self || ! -r $self ]]; then
    warn "could not find this script on disk, so the automatic re-stamp was not set up. A user-level office loses its kill order at the next restart until this tool is run again."
    return 0
  fi
  if [[ $self != "$OOM_TOOL_PATH" ]]; then
    # Into a sibling and then renamed, never written in place: the timer may be
    # starting a run from that exact path at this moment, and truncating the
    # file underneath it would feed the shell half a script. A rename swaps the
    # name atomically and the running copy keeps the old inode. Sibling so it is
    # the same filesystem, which is what makes the rename atomic.
    #
    # -D so a box without /usr/local/sbin gets it made rather than aborting the
    # run here, after the kill order has been applied but before the swap steps.
    local staged="$OOM_TOOL_PATH.new.$$"
    if run install -D -m 755 "$self" "$staged" && run mv -f "$staged" "$OOM_TOOL_PATH"; then
      [[ -n $DRY_RUN ]] || log "installed this tool at $OOM_TOOL_PATH, which is where the re-stamp timer runs it from"
    else
      run rm -f "$staged"
      warn "could not install this tool at $OOM_TOOL_PATH, so the automatic re-stamp was not set up. A user-level office will lose its kill order at its next restart until this tool is run again."
      return 0
    fi
  fi
  write_file "/etc/systemd/system/$RESTAMP_UNIT.service" 644 <<EOF
# Written by isomux-oom-protect.
[Unit]
Description=Re-apply the Isomux office kill order

[Service]
Type=oneshot
ExecStart=$OOM_TOOL_PATH --restamp
# This runs on a $RESTAMP_INTERVAL timer and normally has nothing to say, but
# each run still costs systemd a "Starting"/"Finished" pair. LogLevelMax drops
# those. Measured on systemd 255 with throwaway units rather than taken from the
# manual: it filters what the manager writes ABOUT a unit, leaves the unit's own
# output alone, and a failed run still records at warning. SyslogLevel then puts
# this tool's own lines at that same ceiling instead of below it, so they keep
# surviving if the filter is ever applied to them as well, which is what the
# documentation says it already does.
SyslogLevel=notice
LogLevelMax=notice
EOF
  write_file "/etc/systemd/system/$RESTAMP_UNIT.timer" 644 <<EOF
# Written by isomux-oom-protect.
[Unit]
Description=Re-apply the Isomux office kill order after an office restart

[Timer]
OnBootSec=$RESTAMP_INTERVAL
OnUnitActiveSec=$RESTAMP_INTERVAL
# Without this systemd may batch the wakeup up to a minute late, which would
# double the window this timer exists to close.
AccuracySec=10s

[Install]
WantedBy=timers.target
EOF
  run systemctl daemon-reload
  # Not fatal if it will not start: everything above this point has already been
  # applied to the running box, and losing the automatic repeat is worth saying
  # out loud rather than aborting the rest of the run over.
  if run systemctl enable --now "$RESTAMP_UNIT.timer"; then
    log "$RESTAMP_UNIT.timer will re-apply a user-level office's kill order within $RESTAMP_INTERVAL of a restart"
  else
    warn "could not start $RESTAMP_UNIT.timer. A user-level office will lose its kill order at its next restart until this tool is run again."
  fi
}

configure_kill_order() {
  # Written whether or not the unit exists yet: tailscale is often installed
  # after the office, and the drop-in is inert until there is a unit to attach
  # to.
  oom_tier ssh.service -900
  oom_tier tailscaled.service -900
  # A box that answers ssh but cannot resolve a hostname, configure its network,
  # or start a user service is broken in a way nothing reports. Measured on an
  # Ubuntu 24.04 box, all three of these run at 0 and are killed as readily as
  # anything else. Inert where the unit does not exist, same as tailscaled above.
  oom_tier systemd-resolved.service -900  # DNS. The one that actually went down.
  oom_tier systemd-networkd.service -900  # addresses and routes
  oom_tier systemd-logind.service -900    # ssh sessions, and `systemctl --user`
  oom_tier caddy.service -500 on-failure
  oom_tier isomux.service "$OFFICE_SCORE"
  run systemctl daemon-reload
  configure_user_level_office
  install_restamp_timer
}

# --- swap and swappiness ----------------------------------------------------

configure_swappiness() {
  write_file "$SYSCTL_CONF" 644 <<'EOF'
# Written by isomux-oom-protect.
# Prefer dropping cached file pages over swapping out memory that is in use.
# At the default of 60, a memory spike on a box with a large swap file turns
# into minutes of disk grinding rather than one process being killed.
vm.swappiness = 10
EOF
  run sysctl -q -p "$SYSCTL_CONF"
}

# Swap is a safety net, not capacity. An office that is swapping is already
# degraded - measured, an entry-tier box swapping under load runs about 12x its
# unloaded turn latency whatever the file size - so none of this buys headroom.
# What the size decides is how the bad case ends.
#
# It used to be 2 GiB here, on the reasoning that a large swap file lets a box
# keep allocating past the point where it can still respond. Measured, that is
# not what happens: at one load, a 2 GiB file used to the last megabyte gave a
# p95 of 30.7 s where 8 GiB under the identical load gave 3.4 s, with 2.2x the
# throughput. The cliff is swap EXHAUSTION, not swap size - a file that runs out
# mid-spike is worse than either a bigger one or none at all. Hence 8 GiB.
# (internal-docs/sizing-tiers-benchmark-results.md, "Swap: decision 4".)
SWAP_HEADROOM_MIB=4096
# What a small disk falls back to: the size every box got before the measurement
# above, so this change can only ever leave a box with more swap than it had.
SWAP_MIN_SIZE_MIB=2048
# How far under the target still counts as "already that size". mkswap spends a
# page on its header and SwapTotal is reported in kB, so an 8192 MiB file comes
# back as 8191 MiB - without this the tool would decide, on every single run,
# that the swap file it made last time is too small and rebuild it.
SWAP_SIZE_SLACK_MIB=64

# How much swap the kernel currently has, in MiB, and where. Read through the
# seam so deploy/oom-protect.test.ts can drive the decisions below against a box
# it invents rather than the one it runs on.
swap_total_mib() { awk '/^SwapTotal:/ { print int($2 / 1024) }' "$PROC_ROOT/meminfo"; }
# Every swap device the kernel has on, one path per line.
swap_devices() { awk 'NR > 1 { print $1 }' "$PROC_ROOT/swaps"; }

# Free space on the filesystem holding the swapfile, in MiB.
swap_fs_avail_mib() { df --output=avail -m "$(dirname "$SWAPFILE")" | tail -1 | tr -d ' '; }

configure_swap() {
  local total_mib
  total_mib=$(swap_total_mib)
  if [[ ${total_mib:-0} -gt 0 ]]; then
    report_existing_swap "$total_mib"
    return 0
  fi
  swap_size_for_disk || return 0
  local size_mib=$SWAP_SIZE_CHOSEN
  if [[ -e $SWAPFILE ]]; then
    warn "$SWAPFILE already exists but is not in use; leaving it alone"
    return 0
  fi
  if [[ -n $DRY_RUN ]]; then
    log "DRY-RUN: would create a ${size_mib} MiB swap file at $SWAPFILE and add it to /etc/fstab"
    return 0
  fi
  if ! make_swapfile "$size_mib"; then
    warn "could not create $SWAPFILE; continuing without swap"
    return 0
  fi
  grep -qs "^$SWAPFILE " /etc/fstab || printf '%s none swap sw 0 0\n' "$SWAPFILE" >>/etc/fstab
  log "created a ${size_mib} MiB swap file at $SWAPFILE"
}

# Sets SWAP_SIZE_CHOSEN to the biggest swap file this disk can take; non-zero
# when the answer is "none". A global rather than stdout because this function
# also has something to say to the operator, and a $(...) around it would
# capture the explanation as part of the number.
#
# The full size plus its headroom asks for 12 GiB of disk where the old 2 GiB
# default asked for 6, so on a small disk this change would otherwise turn a box
# that used to get swap into one that gets none - the worst of the three
# outcomes. Rather than that, take what fits, down to the size boxes used to get.
SWAP_SIZE_CHOSEN=""
swap_size_for_disk() {
  local avail_mib fits
  avail_mib=$(swap_fs_avail_mib)
  fits=$(((${avail_mib:-0} - SWAP_HEADROOM_MIB) / 1024 * 1024)) # whole GiB
  if [[ $fits -ge $SWAP_SIZE_MIB ]]; then
    SWAP_SIZE_CHOSEN=$SWAP_SIZE_MIB
    return 0
  fi
  if [[ $fits -lt $SWAP_MIN_SIZE_MIB ]]; then
    warn "not creating a swap file: ${avail_mib:-0} MiB free on $(dirname "$SWAPFILE") leaves no room for one once ${SWAP_HEADROOM_MIB} MiB is kept back for the box itself"
    return 1
  fi
  warn "only ${avail_mib} MiB free on $(dirname "$SWAPFILE"): making a ${fits} MiB swap file instead of ${SWAP_SIZE_MIB} MiB. A swap file that runs out mid-spike is the worst case measured, so give this box more disk if you can."
  SWAP_SIZE_CHOSEN=$fits
}

# Allocate, format and enable $SWAPFILE at the given size in MiB. fallocate can
# leave a hole-punched file behind on a filesystem that took the call but cannot
# back it, so a failure removes the file rather than leaving a half-made one for
# the next run to find and skip.
make_swapfile() {
  local size_mib=$1
  if ! fallocate -l "${size_mib}M" "$SWAPFILE" 2>/dev/null; then
    dd if=/dev/zero of="$SWAPFILE" bs=1M count="$size_mib" status=none || {
      rm -f "$SWAPFILE"
      return 1
    }
  fi
  chmod 600 "$SWAPFILE"
  mkswap "$SWAPFILE" >/dev/null || { rm -f "$SWAPFILE"; return 1; }
  swapon "$SWAPFILE" || { rm -f "$SWAPFILE"; return 1; }
  return 0
}

# A box installed before the size went up already has swap, so the branch above
# never runs on the boxes that would most benefit from it. This tool does not
# resize it for them, and the reason is worth writing down, because an earlier
# draft did and it was wrong on two counts.
#
# Replacing live swap means `swapoff` first, which reads every swapped-out page
# back into RAM, and then a window where the old file is gone and the new one is
# not yet proven. fallocate, mkswap or swapon failing anywhere in that window
# leaves a running box with no swap at all - a worse state than the small
# swapfile it started with, arrived at unattended, during what is often an
# installer run. Disk and memory prechecks narrow that window; they do not close
# it.
#
# And "only resize the file we made" is not something this tool can actually
# establish. /swapfile is the conventional path on Ubuntu and most cloud images:
# finding swap there says nothing about who put it there or what they expect of
# it. There is no ownership marker to check.
#
# So: existing swap is reported and left exactly as it is, with the command to
# change it if the operator wants to, on their own timing and with the box in a
# state they can see. Anything more needs an ownership marker and a rollback
# that re-enables the old file on every failure path, which is a bigger change
# than the size constant this task is about.
report_existing_swap() {
  local total_mib=$1
  local devices
  devices=$(swap_devices)
  log "swap already set up: ${total_mib} MiB on $(printf '%s' "${devices:-an unreadable device list}" | tr '\n' ' ')"
  if [[ $total_mib -ge $((SWAP_SIZE_MIB - SWAP_SIZE_SLACK_MIB)) ]]; then
    return 0
  fi
  log "  that is under the ${SWAP_SIZE_MIB} MiB this tool makes on a box with no swap, and a swap"
  log "  file that runs out mid-spike is the worst case measured. Resizing swap under a running"
  log "  office is not something to do behind your back, so it is left as it is."
  # The recipe below is only right for a box whose swap is exactly the file this
  # tool would have made. Printing it anyway would tell someone running on a
  # partition or a zram device to swapoff a path that is not their swap, and
  # then to fallocate over whatever happens to be sitting there - the same
  # unfounded assumption about /swapfile that kept the automatic version of this
  # out of the tree, just aimed at the operator instead of the box.
  if [[ $devices != "$SWAPFILE" ]]; then
    log "  How to change that depends on how this box's swap is set up; the devices named above"
    log "  are the ones to look at."
    return 0
  fi
  log "  To do it yourself, on a quiet box:"
  log "    swapoff $SWAPFILE && fallocate -l ${SWAP_SIZE_MIB}M $SWAPFILE &&"
  log "      chmod 600 $SWAPFILE && mkswap $SWAPFILE && swapon $SWAPFILE"
}

# --- main -------------------------------------------------------------------

main() {
  while [[ $# -gt 0 ]]; do
    case $1 in
      --dry-run) DRY_RUN=1 ;;
      --restamp) RESTAMP=1 ;;
      --fit-box) FIT_BOX=1 ;;
      --update-converge) UPDATE_CONVERGE=1 ;;
      -h | --help)
        usage
        exit 0
        ;;
      *)
        usage
        exit 3
        ;;
    esac
    shift
  done
  [[ $EUID -eq 0 ]] || {
    log "ERROR: must run as root (try: sudo isomux-oom-protect)"
    exit 3
  }
  # The timer's job, and only that: everything else here is either already in a
  # unit file that survives a restart on its own, or a one-time provisioning
  # step. Doing it every minute would restart earlyoom every minute.
  if [[ -n $RESTAMP ]]; then
    configure_user_level_office || exit 1
    exit 0
  fi
  if [[ -n $FIT_BOX ]]; then
    local fit_rc=0
    fit_office_memory_cap || fit_rc=1
    grow_root_filesystem || fit_rc=1
    exit "$fit_rc"
  fi
  local have_earlyoom=1
  install_earlyoom || have_earlyoom=""
  [[ -z $have_earlyoom ]] || configure_earlyoom
  # The office memory cap is an install-time decision. An update never adds
  # a cap to a box installed without one (Nil, 2026-09-03); one this tool wrote
  # gets today's values, and the members' runners follow it. A cap the kernel
  # did not take has warned already, and must not keep the box from the steps
  # below.
  if [[ -n $UPDATE_CONVERGE ]]; then
    fit_office_memory_cap || true
  else
    configure_office_memory_cap
  fi
  configure_kill_order
  install_fit_box_unit || true
  configure_swappiness
  [[ -n $UPDATE_CONVERGE ]] || configure_swap
  log ""
  if [[ -n $UPDATE_CONVERGE ]]; then
    log "Memory-pressure policy converged without changing swap."
  elif [[ -n $have_earlyoom ]]; then
    log "Out-of-memory protection is on: when memory runs out, the largest command"
    log "of an agent ends, instead of the whole box becoming unresponsive. SSH, DNS,"
    log "networking and the office server end last (and Tailscale, if this box uses"
    log "it). Message an agent that ended to bring it back."
  else
    log "Kill order and swap settings applied, but earlyoom is not installed, so"
    log "nothing steps in early under memory pressure."
  fi
}

main "$@"
