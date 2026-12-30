#!/usr/bin/env bash
# isomux-member-user - run one member's agents as an OS user of their own,
# or as one that other members run as too (internal-docs/member-os-user-design.md,
# section 2; task 12c796b2). Installed root-owned
# as /usr/local/sbin/isomux-member-user by deploy/install.sh. Root acts only
# on the account and on new places it makes; the office does the rest over
# admin.sock (server/member-user-admin.ts). It reads its settings from
# /etc/isomux/update.conf without sourcing it. In the container image it
# reads /etc/isomux/member-user-container.conf (DEPLOYMENT_KIND=inside-container)
# and leaves every change under /var/data/members to
# deploy/container/member-users.py. Every external command is called by name
# through PATH. ISOMUX_MEMBER_USER_CONF, ISOMUX_MEMBER_USER_SHARE_ROOT,
# ISOMUX_MEMBER_USER_ETC, ISOMUX_MEMBER_USER_SYSTEMD_DIR,
# ISOMUX_MEMBER_USER_HELPER, ISOMUX_MEMBER_USER_USERADD_DEFAULTS,
# ISOMUX_MEMBER_USER_LOGIN_DEFS and ISOMUX_MEMBER_USER_LINGER_DIR override
# the paths for tests.
#
#   isomux-member-user enable <member> [--user <osuser> | --existing-user <osuser>]
#   isomux-member-user disable <member> [--delete-user] [--keep-files] [--delete-moved-home]
# shellcheck disable=SC1007 # `A= B=` sets each one to nothing, in the whole file
set -euo pipefail

# Only the image has the container conf. Its update.conf (the host's
# client-update.conf, mounted) says DEPLOYMENT_KIND=container, as the host's
# own does, so it cannot tell the two apart.
CONF=${ISOMUX_MEMBER_USER_CONF:-}
if [[ -z $CONF ]]; then
  CONF=/etc/isomux/update.conf
  [[ ! -e /etc/isomux/member-user-container.conf ]] ||
    CONF=/etc/isomux/member-user-container.conf
fi
SHARE_ROOT=${ISOMUX_MEMBER_USER_SHARE_ROOT:-/var/lib/isomux-share}
ETC_DIR=${ISOMUX_MEMBER_USER_ETC:-/etc/isomux/member-runner}
SYSTEMD_DIR=${ISOMUX_MEMBER_USER_SYSTEMD_DIR:-/run/systemd/system}
HELPER=${ISOMUX_MEMBER_USER_HELPER:-/opt/isomux/deploy/container/member-users.py}
# useradd's defaults: HOME= is the base of the homes it makes.
USERADD_DEFAULTS=${ISOMUX_MEMBER_USER_USERADD_DEFAULTS:-/etc/default/useradd}
# The uid range of login users (UID_MIN, UID_MAX).
LOGIN_DEFS=${ISOMUX_MEMBER_USER_LOGIN_DEFS:-/etc/login.defs}
# A user lingers when systemd-logind has a file of its name here.
LINGER_DIR=${ISOMUX_MEMBER_USER_LINGER_DIR:-/var/lib/systemd/linger}
# Homes in the container: on the data volume (member-users.py, ROOT).
CONTAINER_HOMES=/var/data/members/home
UNIT=isomux-member-runner
NAME_RE='^[a-z_][a-z0-9_-]{0,31}$'
PRIVILEGED_GROUPS=(sudo wheel admin adm docker)

die() {
  echo "isomux-member-user: $*" >&2
  exit 1
}

usage() {
  cat >&2 <<'EOF'
usage: isomux-member-user <command>
  enable <member> [--user <osuser>]   run the member's agents as a new OS user,
                                      or as one this command made for a member
  enable <member> --existing-user <osuser>
                                      run them as an existing OS user; disable
                                      never deletes or locks that user
  disable <member> [--delete-user] [--keep-files] [--delete-moved-home]
                                      run them as the office's user again
      --keep-files: when the member's runner cannot run, leave their files
      in their home and do not move them back to the office; their apps stop
      --delete-moved-home: for a member who came with an office move,
      delete the home that came with it
EOF
  exit 2
}

# KEY=VALUE lines, never sourced: a value is text, whatever it holds.
SERVICE_USER= STATE_ROOT= SERVICE_KIND=system DEPLOYMENT_KIND=git
read_conf() {
  [[ -r $CONF ]] || die "$CONF is missing: this is not a root install."
  local line key value
  while IFS= read -r line || [[ -n $line ]]; do
    [[ $line =~ ^([A-Z_][A-Z0-9_]*)=(.*)$ ]] || continue
    key=${BASH_REMATCH[1]} value=${BASH_REMATCH[2]}
    case $key in
      SERVICE_USER | STATE_ROOT | SERVICE_KIND | DEPLOYMENT_KIND)
        printf -v "$key" '%s' "$value"
        ;;
    esac
  done <"$CONF"
  [[ $SERVICE_KIND == system ]] || die "SERVICE_KIND=$SERVICE_KIND: member OS users need a system install."
  [[ $DEPLOYMENT_KIND != container ]] || die "in the container, run this command inside it (docker exec -u 0)."
  [[ -n $SERVICE_USER && -n $STATE_ROOT ]] || die "$CONF is missing SERVICE_USER or STATE_ROOT"
  IN_CONTAINER=
  [[ $DEPLOYMENT_KIND != inside-container ]] || IN_CONTAINER=1
  ADMIN_SOCK=$STATE_ROOT/admin.sock
  OFFICE_UID=$(id -u "$SERVICE_USER") || die "no such user: $SERVICE_USER"
}

# POST one verb to the office: the answer in ADMIN_BODY and its HTTP status
# in ADMIN_STATUS (globals: a command substitution would lose them). Dies
# when the office does not answer.
ADMIN_STATUS= ADMIN_BODY=
# go-on and disable move the member's files, so they wait for the office's
# worst path (server/member-move.ts): the connect (30 s), MOVE_IN_TIMEOUT_MS
# (3600 s), then MOVE_STEP_TIMEOUT_MS twice (place 1800 s, undo 1800 s) =
# 7230 s, plus a margin.
MOVE_VERB_LIMIT_S=10800
admin() {
  admin_call "$@" || die "the office did not answer $1"
}
# As admin, but returns 1 when the office does not answer.
admin_call() {
  local verb=$1 body=$2 out limit=120
  [[ $verb != go-on && $verb != disable ]] || limit=$MOVE_VERB_LIMIT_S
  [[ -S $ADMIN_SOCK ]] || die "$ADMIN_SOCK is missing; is the office running?"
  out=$(curl -sS --max-time "$limit" --unix-socket "$ADMIN_SOCK" -X POST \
    -H 'Content-Type: application/json' --data "$body" \
    -w '\n%{http_code}' "http://localhost/admin/member-user/$verb") ||
    return 1
  ADMIN_STATUS=${out##*$'\n'}
  ADMIN_BODY=${out%$'\n'*}
}

# The field of a JSON answer, or "" (jq -r prints null as "null").
field() { jq -r "$1 // empty" <<<"$2"; }

# The number of other members the office records on the OS user that the
# info answer $1 was asked about (onUser).
on_user_count() { jq -r '(.onUser // []) | length' <<<"$1"; }

# One enable or disable per OS user at a time (task 12c796b2): members on
# one user share it, and a join must not meet the last member's teardown.
# The lock is a file in the root-only ETC_DIR, opened only after the name
# check, and held on fd 9 until the command exits. A second command refuses
# at once: a go-on or a disable can take hours.
lock_os_user() {
  local os_user=$1
  [[ $os_user =~ $NAME_RE ]] || die "$os_user is not a user name."
  [[ -d $ETC_DIR ]] || install -d -m 755 "$ETC_DIR" || die "cannot make $ETC_DIR"
  exec 9>"$ETC_DIR/$os_user.lock" || die "cannot open $ETC_DIR/$os_user.lock"
  flock -n 9 || die "another enable or disable of $os_user runs; run this again when it ends."
}

# The container's helper, for every change under /var/data/members.
helper() { python3 -I "$HELPER" "$@"; }

# The steps done so far, undone in reverse on a failure.
UNDO=()
undo_all() {
  local i
  for ((i = ${#UNDO[@]} - 1; i >= 0; i--)); do
    eval "${UNDO[i]}" || echo "isomux-member-user: undo failed: ${UNDO[i]}" >&2
  done
  UNDO=()
}
fail() {
  echo "isomux-member-user: $*" >&2
  exit 1
}
# Every exit with steps left to undo (fail, die, a set -e failure, a
# signal) undoes them, except while go-on is out: the office may have
# recorded the user, so the user stays and a rerun of enable finishes.
GO_ON_OUT=
on_exit() {
  local status=$?
  # A second stop signal (a restart sends TERM to sudo and to this command,
  # and sudo relays it; or a second Ctrl-C) must not cut the undo short.
  # systemd's SIGKILL after TimeoutStopSec still bounds it.
  trap '' INT TERM
  if [[ -n $GO_ON_OUT ]]; then
    echo "isomux-member-user: the office may have taken the OS user; it stays. Run the same enable command again when the office runs." >&2
  elif ((${#UNDO[@]})); then
    undo_all
    echo "isomux-member-user: nothing was changed" >&2
  fi
  exit "$status"
}
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# A folder only root can change: owned by root, no group or other write,
# not a link.
root_only_dir() {
  local path=$1 owner mode
  [[ -d $path && ! -L $path ]] || return 1
  read -r owner mode < <(stat -c '%u %a' "$path")
  [[ $owner == 0 ]] || return 1
  (((8#$mode & 8#022) == 0))
}

# The user can become root: in a privileged group, or sudo lists a rule
# for it. Both are read, also when the first one answers.
can_become_root() {
  local user=$1 group privileged out found=
  for group in $(id -Gn "$user"); do
    for privileged in "${PRIVILEGED_GROUPS[@]}"; do
      [[ $group != "$privileged" ]] || found=1
    done
  done
  if command -v sudo >/dev/null; then
    out=$(LC_ALL=C sudo -n -l -U "$user" 2>&1 || true)
    grep -q "is not allowed to run sudo" <<<"$out" || found=1
  fi
  [[ -n $found ]]
}

cannot_become_root() { ! can_become_root "$1"; }

# The uid and gid of the user, for a command that root runs as it. Fails on
# the uid of root or of the office.
ITS_UID= ITS_GID=
ids_of() {
  local os_user=$1
  ITS_UID=$(id -u "$os_user" 2>/dev/null) && ITS_GID=$(id -g "$os_user" 2>/dev/null) &&
    [[ $ITS_UID =~ ^[0-9]{1,10}$ && $ITS_GID =~ ^[0-9]{1,10}$ ]] || return 1
  ITS_UID=$((10#$ITS_UID)) ITS_GID=$((10#$ITS_GID))
  ((ITS_UID != 0 && ITS_UID != OFFICE_UID))
}

# End every process of the user at once: kill -1 from a process of its uid
# signals every process of that uid, with no fork in between (pkill reads
# the list, then signals, so a process that forks every time outlives it).
# Never as root or the office's uid: kill -1 would end every process of the
# box, or the office.
kill_all_of() {
  local os_user=$1
  if ! ids_of "$os_user"; then
    echo "isomux-member-user: $os_user has no uid, or the uid of root or of $SERVICE_USER: its processes are not ended." >&2
    return 0
  fi
  setpriv --reuid="$ITS_UID" --regid="$ITS_GID" --clear-groups kill -KILL -- -1 2>/dev/null || true
  wait_until_gone "$os_user"
}

# Wait up to 5 s for the processes of the user to go (a kill is not
# immediate); warn about any left. pgrep -u sees the effective uid only.
wait_until_gone() {
  local os_user=$1 tries
  for ((tries = 0; tries < 20; tries++)); do
    pgrep -u "$os_user" >/dev/null || return 0
    sleep 0.25
  done
  echo "isomux-member-user: some processes of $os_user are still running" >&2
}

# Task 0b07e33e: the apps that the office could not stop (appsMayRun in its
# answer), as JSON strings: a name or a unit that is no plain word shows as
# one. stop_apps sorts them into the two lists of the messages.
APP_NAMES=() APP_UNITS=() APPS_STOPPED= APPS_MAY_RUN=
# The unit names of server/office-units.ts.
APP_UNIT_RE='^"(isomux-app-(test-\.[0-9a-f]{64}-)?[a-z0-9][a-z0-9-]*\.service)"$'
# Above the app units' TimeoutStopSec (server/app-supervisor.ts).
APP_STOP_LIMIT_S=30

# Run a command as the user of ids_of with the home $1. The user's processes
# can take what a process of their uid holds: so none of root's descriptors,
# no terminal, and a time limit that root keeps.
as_user() {
  local home=$1
  shift
  setsid -w timeout -k 5 "$APP_STOP_LIMIT_S" \
    setpriv --reuid="$ITS_UID" --regid="$ITS_GID" --clear-groups \
    env -i "HOME=$home" PATH=/usr/local/bin:/usr/bin:/bin \
    "XDG_RUNTIME_DIR=/run/user/$ITS_UID" \
    "DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$ITS_UID/bus" \
    "$@" </dev/null 2>/dev/null 9>&-
}

# Whether the systemd user manager of the user of ids_of runs.
manager_runs() {
  local tries
  if [[ -n $IN_CONTAINER ]]; then
    [[ -e /run/user/$ITS_UID/systemd ]]
    return
  fi
  for ((tries = 0; tries < 20; tries++)); do
    case $(systemctl is-active "user@$ITS_UID.service" 2>/dev/null) in
      inactive | failed) return 1 ;;
      activating | deactivating) sleep 0.5 ;;
      *) return 0 ;;
    esac
  done
}

# Whether the manager says that the unit is stopped: any other answer, or
# none, is an app that may run. At most 20 lines: the user can write them.
unit_stopped() {
  local home=$1 unit=$2 line tries=0
  while ((tries++ < 20)) && IFS= read -r -n 200 -t "$((APP_STOP_LIMIT_S + 10))" line; do
    [[ $line =~ ^ActiveState=(.*)$ ]] || continue
    [[ ${BASH_REMATCH[1]} == inactive || ${BASH_REMATCH[1]} == failed ]]
    return
  done < <(exec 9>&-; as_user "$home" systemctl --user show -p ActiveState "$unit")
  return 1
}

# Stop the apps as the user, and remove their units, so that no manager
# starts them later. Only the units that the office named: the user may have
# apps of other members. Fails when one may still run. $2: the uid that the
# office records.
stop_apps() {
  local os_user=$1 recorded_uid=$2 home i unit manager= out
  APPS_STOPPED= APPS_MAY_RUN=
  ((${#APP_NAMES[@]})) || return 0
  if ! getent passwd "$os_user" >/dev/null && [[ $recorded_uid =~ ^[0-9]{1,10}$ ]]; then
    # No such user here: no manager can start its units. If another account
    # has the uid (a restored machine gives it anew), its processes are not
    # the member's.
    ! getent passwd "$recorded_uid" >/dev/null || return 0
    pgrep -u "$recorded_uid" >/dev/null && out=0 || out=$?
    ((out != 1)) || return 0
  fi
  home=$(getent passwd "$os_user" | cut -d: -f6) || home=
  if [[ $home != /* ]] || ! ids_of "$os_user"; then
    home=
  elif manager_runs; then
    manager=1
  fi
  for i in "${!APP_NAMES[@]}"; do
    if [[ -n $home && ${APP_UNITS[i]} =~ $APP_UNIT_RE ]]; then
      unit=${BASH_REMATCH[1]}
      if [[ -n $manager ]]; then
        as_user "$home" systemctl --user disable --now "$unit" >/dev/null ||
          as_user "$home" systemctl --user stop "$unit" >/dev/null || true
      fi
      if { [[ -z $manager ]] || unit_stopped "$home" "$unit"; } &&
        as_user "$home" rm -f -- "$home/.config/systemd/user/$unit" \
          "$home/.config/systemd/user/default.target.wants/$unit" >/dev/null; then
        APPS_STOPPED+="${APPS_STOPPED:+, }${APP_NAMES[i]//\"/}"
        continue
      fi
    fi
    APPS_MAY_RUN+="${APPS_MAY_RUN:+, }${APP_NAMES[i]//\"/} (${APP_UNITS[i]//\"/})"
  done
  [[ -z $manager ]] || as_user "$home" systemctl --user daemon-reload >/dev/null || true
  [[ -z $APPS_MAY_RUN ]]
}

# The second stop, once the office starts nothing for the member: their
# runner may have started an app after the first one. A failure lets the rest
# of the disable run; the command then exits 1.
APPS_LEFT=
stop_apps_again() {
  stop_apps "$@" && return
  APPS_LEFT=1
  echo "isomux-member-user: these apps may still run as $1: $APPS_MAY_RUN. Stop each unit as $1 with systemctl --user disable --now, and delete its file in ~/.config/systemd/user." >&2
}

# The undo of a reopen: what the open account let start (a login with a
# planted key, a planted user unit) ends, and its crontab and at jobs go.
# The account is expired before this runs (it is undone after the expiry).
close_reopened() {
  local os_user=$1 job
  kill_all_of "$os_user"
  crontab -r -u "$os_user" 2>/dev/null || true
  if command -v atq >/dev/null; then
    for job in $(atq 2>/dev/null | awk -v u="$os_user" '$NF == u {print $1}'); do
      atrm "$job" || true
    done
  fi
}

# The base of the homes useradd makes: HOME= of its defaults, else /home.
useradd_home_base() {
  local line base=/home
  if [[ -r $USERADD_DEFAULTS ]]; then
    while IFS= read -r line || [[ -n $line ]]; do
      [[ $line =~ ^[[:space:]]*HOME=(/[^[:space:]]*)[[:space:]]*$ ]] && base=${BASH_REMATCH[1]}
    done <"$USERADD_DEFAULTS"
  fi
  [[ $base == / ]] || base=${base%/}
  printf '%s\n' "$base"
}

# The uid range of login users: UID_MIN and UID_MAX of login.defs, else
# 1000 and 60000 (also for a value that is not a number). The owner's page
# lists the users of this range (server/member-os-user-view.ts).
login_uid_range() {
  local line min=1000 max=60000
  if [[ -r $LOGIN_DEFS ]]; then
    while IFS= read -r line || [[ -n $line ]]; do
      if [[ $line =~ ^[[:space:]]*UID_MIN[[:space:]]+([0-9]{1,10})[[:space:]]*$ ]]; then
        min=$((10#${BASH_REMATCH[1]}))
      elif [[ $line =~ ^[[:space:]]*UID_MAX[[:space:]]+([0-9]{1,10})[[:space:]]*$ ]]; then
        max=$((10#${BASH_REMATCH[1]}))
      fi
    done <"$LOGIN_DEFS"
  fi
  printf '%s %s\n' "$min" "$max"
}

# Whether the path $1 is the path $2 or inside it.
path_inside() {
  [[ $1 == "$2" || $1 == "${2%/}/"* ]]
}

# The user that enable --existing-user takes for this member: the uid in
# EXISTING_UID. Dies, before any change, when the user cannot be taken.
EXISTING_UID=
check_existing_user() {
  local os_user=$1 user_id=$2 entry uid home shell min max office_home
  local owner mode space gid group_entry group_name group_members users others
  [[ $os_user =~ $NAME_RE ]] || die "$os_user is not a user name."
  entry=$(getent passwd "$os_user") || die "no OS user named $os_user."
  IFS=: read -r _ _ uid gid _ home shell <<<"$entry"
  [[ $uid =~ ^[0-9]{1,10}$ ]] || die "$os_user has no uid."
  ((10#$uid != 0)) || die "$os_user is root."
  [[ $os_user != "$SERVICE_USER" ]] && ((10#$uid != OFFICE_UID)) ||
    die "$os_user is the office's own user."
  read -r min max < <(login_uid_range)
  ((10#$uid >= min && 10#$uid <= max)) ||
    die "$os_user has uid $uid, outside the range of login users ($min to $max)."
  case ${shell##*/} in
    nologin | false) die "$os_user cannot log in (its shell is $shell)." ;;
  esac
  [[ ! -e $ETC_DIR/$os_user.made ]] ||
    die "this command made $os_user for a member; --existing-user takes only a user it did not make."
  # The share takes the user's primary group, so the group must be its own:
  # named after the user (a common group such as users fails here, also
  # where the user database does not list every user), and no other user
  # has it as theirs or is listed in it. Root is left out.
  [[ $gid =~ ^[0-9]{1,10}$ ]] || die "$os_user has no primary group."
  gid=$((10#$gid))
  group_entry=$(getent group "$gid") || die "cannot read the primary group of $os_user (gid $gid)."
  IFS=: read -r group_name _ _ group_members <<<"$group_entry"
  [[ $group_name == "$os_user" ]] ||
    die "the primary group of $os_user is $group_name, not a group of its own; give $os_user a group named $os_user."
  users=$(getent passwd) || die "cannot read the list of OS users."
  others=$(awk -F: -v g="$gid" -v u="$os_user" -v m="$group_members" '
    BEGIN { n = split(m, list, ","); for (i = 1; i <= n; i++) if (list[i] != "") seen[list[i]] = 1 }
    $4 == g { seen[$1] = 1 }
    END {
      delete seen["root"]; delete seen[u]
      for (name in seen) out = out (out == "" ? "" : ", ") name
      print out
    }' <<<"$users")
  [[ -z $others ]] ||
    die "other OS users are in the primary group of $os_user ($group_name): $others. They could read the member's files; give $os_user a group of its own."
  # The home: the rule of an office move's check (server/office-move-members.ts
  # moveMemberHomeRefusal).
  office_home=$(getent passwd "$SERVICE_USER" | cut -d: -f6) && [[ -n $office_home ]] ||
    die "cannot read the home of $SERVICE_USER."
  [[ $home == /* ]] || die "the home of $os_user ($home) is not an absolute path."
  [[ $home != / ]] || die "the home of $os_user is the root folder."
  [[ $home != */ && $home != *//* && $home != */./* && $home != */../* &&
    $home != */. && $home != */.. ]] ||
    die "the home of $os_user ($home) is not a normalised path."
  if path_inside "$home" "$STATE_ROOT" || path_inside "$STATE_ROOT" "$home"; then
    die "the home of $os_user ($home) holds or is inside the office's state folder."
  fi
  if path_inside "$home" "$office_home" || path_inside "$office_home" "$home"; then
    die "the home of $os_user ($home) holds or is inside the home of $SERVICE_USER."
  fi
  [[ ! -L $home ]] || die "the home of $os_user ($home) is a link."
  [[ -d $home ]] || die "the home of $os_user ($home) is not a folder."
  owner=$(stat -c %u "$home") || die "cannot read $home."
  [[ $owner == "$((10#$uid))" ]] || die "the home $home belongs to uid $owner, not $uid."
  # The member's agent space: the runner makes it 0700, and a folder that
  # is already there keeps its mode.
  space=$home/.isomux-agent
  if [[ -L $space ]]; then
    die "$space is a link."
  elif [[ -e $space ]]; then
    [[ -d $space ]] || die "$space is not a folder."
    read -r owner mode < <(stat -c '%u %a' "$space")
    [[ $owner == "$((10#$uid))" && $mode == 700 ]] ||
      die "$space must be a folder of $os_user that only $os_user can open (mode 700)."
  fi
  EXISTING_UID=$((10#$uid))
}

# The mark that enable --existing-user took the user: its first line is the
# id of the first member on it, its second whether the user lingered before
# (linger=0 or linger=1). Task 12c796b2: several members may run as the
# user, so the mark is the user's, whoever's id it holds; a join never
# rewrites it.
adopted_by_command() {
  local os_user=$1
  [[ -z $IN_CONTAINER ]] || return 1
  [[ -f $ETC_DIR/$os_user.adopted && ! -L $ETC_DIR/$os_user.adopted ]]
}

# go-on hears that the user is a person's existing account (ADOPTED), and
# whether it can become root (ROOT_CAPABLE, only with ADOPTED).
ADOPTED= ROOT_CAPABLE=

# enable --existing-user: the member's agents run as a person's existing OS
# user. Root adds only Isomux's parts (the .adopted mark first, the linger,
# the share, the env file, the unit). It never makes, changes, locks or
# deletes the user or its home, and an undo never ends its processes.
enable_existing() {
  local member=$1 os_user=$2 info user_id current uid gid linger=0
  [[ -z $IN_CONTAINER ]] || die "--existing-user is not supported in the container."
  [[ -d $SYSTEMD_DIR ]] || die "this box does not run systemd."
  [[ $os_user =~ $NAME_RE ]] || die "$os_user is not a user name."
  admin info "$(jq -n --arg m "$member" '{member: $m}')"
  info=$ADMIN_BODY
  [[ $ADMIN_STATUS == 200 ]] || die "$(field .message "$info")"
  user_id=$(field .userId "$info")
  current=$(field .osUser.name "$info")
  # As in enable: the record of a copied office names no user here.
  [[ $(field .copied "$info") != true ]] || current=
  [[ -z $current || $current == "$os_user" ]] || die "$member already runs as $current."
  lock_os_user "$os_user"
  ADOPTED=1
  # An earlier enable --existing-user that did not finish, or a user that
  # another member's enable took (a join): finish it, with no undo.
  if [[ -n $current ]] || adopted_by_command "$os_user"; then
    adopted_by_command "$os_user" ||
      die "$member already runs as $os_user, which this command made; run enable without --existing-user."
    check_existing_user "$os_user" "$user_id"
    resume "$user_id" "$os_user" "$(field .osUser.uid "$info")"
    echo "$member runs as $os_user."
    return
  fi
  check_existing_user "$os_user" "$user_id"
  uid=$EXISTING_UID
  gid=$(id -g "$os_user") || die "cannot look up $os_user"
  [[ ! -e $LINGER_DIR/$os_user ]] || linger=1
  install -d -m 755 "$ETC_DIR" || fail "cannot make $ETC_DIR"
  # First, and removed last by an undo: disable and a rerun read it.
  printf '%s\nlinger=%s\n' "$user_id" "$linger" >"$ETC_DIR/$os_user.adopted" &&
    chmod 600 "$ETC_DIR/$os_user.adopted" || fail "cannot write $ETC_DIR/$os_user.adopted"
  UNDO+=("rm -f $(printf '%q' "$ETC_DIR/$os_user.adopted")")
  # Next to the mark that keeps its state before: an undo puts it back.
  loginctl enable-linger "$os_user" || fail "cannot enable the linger of $os_user"
  [[ $linger == 1 ]] || UNDO+=("loginctl disable-linger $(printf '%q' "$os_user")")
  make_share "$os_user" "$gid"
  prepare "$user_id" "$os_user" "$uid"
  printf 'ISOMUX_OFFICE_UID=%s\n' "$OFFICE_UID" >"$ETC_DIR/$os_user.env" &&
    chmod 644 "$ETC_DIR/$os_user.env" || fail "cannot write $ETC_DIR/$os_user.env"
  UNDO+=("rm -f $(printf '%q' "$ETC_DIR/$os_user.env")")
  UNDO+=("systemctl disable --now $(printf '%q' "$UNIT@$os_user.service")")
  systemctl enable --now "$UNIT@$os_user.service" || fail "cannot start $UNIT@$os_user"
  MEMBER_UID=$uid
  ! can_become_root "$os_user" || ROOT_CAPABLE=1
  go_on "$user_id" "$os_user"
  UNDO=()
  echo "$member runs as $os_user."
  [[ -z $ROOT_CAPABLE ]] ||
    echo "$os_user can become root, so the agents of $member can read the office's files."
}

enable() {
  local member=$1 os_user=$2 info user_id user_name current current_uid moved_in home
  local others
  [[ -n $IN_CONTAINER || -d $SYSTEMD_DIR ]] || die "this box does not run systemd."
  admin info "$(jq -n --arg m "$member" '{member: $m}')"
  info=$ADMIN_BODY
  [[ $ADMIN_STATUS == 200 ]] || die "$(field .message "$info")"
  user_id=$(field .userId "$info")
  user_name=$(field .userName "$info")
  current=$(field .osUser.name "$info")
  current_uid=$(field .osUser.uid "$info")
  # A member who came with an office move: the record names her user and
  # the old machine's uid, and this machine has no such user yet.
  moved_in=$(field .movedIn "$info")
  # A member of a copied office (task 63490736): the record's user is the old
  # machine's, and no home waits. Any user is right here, a new one of that
  # name by default.
  if [[ $(field .copied "$info") == true ]]; then
    [[ -n $os_user ]] || os_user=$current
    current= current_uid= moved_in=
  fi
  if [[ -n $current ]]; then
    [[ -z $os_user || $os_user == "$current" ]] || die "$member already runs as $current."
    os_user=$current
  fi
  [[ -n $os_user ]] || os_user=$user_name
  lock_os_user "$os_user"
  # Under the lock: the other members the office records on the user.
  admin info "$(jq -n --arg m "$member" --arg u "$os_user" '{member: $m, osUser: $u}')"
  [[ $ADMIN_STATUS == 200 ]] || die "$(field .message "$ADMIN_BODY")"
  others=$(on_user_count "$ADMIN_BODY")
  # A user that enable --existing-user took, for this member (a rerun) or
  # for another one (a join): finish it as adopted, with no undo.
  if { [[ -n $current && $os_user == "$current" ]] || ((others > 0)); } &&
    getent passwd "$os_user" >/dev/null && adopted_by_command "$os_user"; then
    ADOPTED=1
    check_existing_user "$os_user" "$user_id"
    resume "$user_id" "$os_user" "$current_uid" "$others"
    echo "$member runs as $os_user."
    return
  fi
  # A user that this command made: for this member, from an enable that did
  # not finish (the office stopped during go-on), or for another member that
  # still runs as it (a join): finish it, with no undo. A made user that no
  # member runs as any more (its last member's disable locked it): reopen it.
  if getent passwd "$os_user" >/dev/null && made_by_command "$os_user"; then
    # Task 7db754d2: the home holds the files and code of the members that
    # ran on the user. A member who came with an office move gets her home
    # placed in it, and a reopen gives it to the member: only for one of them.
    [[ $moved_in != true ]] || ran_on "$os_user" "$user_id" ||
      die "the OS user $current exists here; $member came with an office move and needs a new user of that name."
    if [[ -z $current ]] && ((others == 0)); then
      ran_on "$os_user" "$user_id" ||
        die "the OS user $os_user was made for another member; choose a new user with --user."
      reopen "$user_id" "$os_user"
      echo "$member runs as $os_user."
      return
    fi
    # The uid of a moved-in record is the old machine's until go-on
    # records the new one.
    [[ $moved_in != true ]] || current_uid=
    resume "$user_id" "$os_user" "$current_uid" "$others"
    echo "$member runs as $os_user."
    return
  fi
  if [[ -n $current && $moved_in == true ]]; then
    getent passwd "$current" >/dev/null &&
      die "the OS user $current exists here; $member came with an office move and needs a new user of that name."
    # The home must be new: the move places her old home over it.
    if [[ -n $IN_CONTAINER ]]; then
      home=$CONTAINER_HOMES/$os_user
    else
      home=$(useradd_home_base)/$os_user
    fi
    [[ ! -e $home && ! -L $home ]] ||
      die "$home exists here; move it away, then run enable again."
  elif [[ -n $current ]]; then
    getent passwd "$current" >/dev/null ||
      die "$member is recorded as $current, which is no OS user here: run disable $member --keep-files, then enable again."
    die "$member already runs as $current, and this command did not make that user."
  fi
  # Only a user that this command makes: disable --delete-user removes it.
  ! getent passwd "$os_user" >/dev/null || die "the OS user $os_user exists; choose another with --user, or take it with --existing-user."

  if [[ -n $IN_CONTAINER ]]; then
    enable_container "$user_id" "$os_user"
  else
    enable_systemd "$user_id" "$os_user"
  fi
  cannot_become_root "$os_user" || fail "$os_user can become root (a privileged group or a sudo rule)"
  go_on "$user_id" "$os_user"
  UNDO=()
  echo "$member runs as $os_user."
}

# The second run of an enable that did not finish, or a join of a user that
# other members run as: the user, its home and its share are there. Nothing
# here is undone: the office may hold the record, and the other members use
# the user. Start the runner where it may be down and send go-on. $4: the
# number of other members on the user; in the container their runner runs,
# and the helper's start would end every process of the uid.
resume() {
  local user_id=$1 os_user=$2 recorded_uid=$3 others=${4:-0} uid
  uid=$(id -u "$os_user") || fail "cannot look up $os_user"
  [[ -z $recorded_uid || $recorded_uid == "$uid" ]] ||
    fail "the office records uid $recorded_uid for $os_user, which has uid $uid"
  # Before anything of the user starts: it may have become root-capable
  # since its last run.
  if can_become_root "$os_user"; then
    [[ -n $ADOPTED ]] || fail "$os_user can become root (a privileged group or a sudo rule)"
    ROOT_CAPABLE=1
  fi
  prepare "$user_id" "$os_user" "$uid"
  if [[ -n $IN_CONTAINER ]]; then
    ((others > 0)) || helper start "$os_user" || fail "cannot start the runner of $os_user"
  else
    [[ -e $ETC_DIR/$os_user.env ]] || {
      printf 'ISOMUX_OFFICE_UID=%s\n' "$OFFICE_UID" >"$ETC_DIR/$os_user.env" &&
        chmod 644 "$ETC_DIR/$os_user.env"
    } || fail "cannot write $ETC_DIR/$os_user.env"
    loginctl enable-linger "$os_user" || fail "cannot enable the linger of $os_user"
    systemctl enable --now "$UNIT@$os_user.service" || fail "cannot start $UNIT@$os_user"
  fi
  MEMBER_UID=$uid
  go_on "$user_id" "$os_user"
  # Task 7db754d2: once the member runs as the user, a later reopen is
  # theirs too.
  [[ -n $ADOPTED ]] || ran_add "$os_user" "$user_id" ||
    echo "isomux-member-user: cannot add $user_id to $ETC_DIR/$os_user.members; once no member runs as $os_user, enable refuses to open it for this member." >&2
}

# A user that this command made, that no member runs as any more: its last
# member's disable expired the account (container: locked the record) and
# removed the share. Open it again, then go-on, with an undo of each step:
# no member uses the user under the lock. Its files stay as they were,
# also those a disable --keep-files left in its home.
reopen() {
  local user_id=$1 os_user=$2 uid gid
  uid=$(id -u "$os_user") && gid=$(id -g "$os_user") ||
    fail "cannot look up $os_user"
  # Before the account opens or anything of the user starts: it may have
  # become root-capable while no member ran as it.
  cannot_become_root "$os_user" || fail "$os_user can become root (a privileged group or a sudo rule)"
  # Each undo below the first runs before it: the account is closed again
  # first, then what it let start ends.
  if [[ -n $IN_CONTAINER ]]; then
    UNDO+=("helper stop $(printf '%q' "$os_user")")
    helper unlock "$os_user" || fail "cannot open the record of $os_user again"
    UNDO+=("helper lock $(printf '%q' "$os_user")")
    prepare "$user_id" "$os_user" "$uid"
    UNDO+=("helper stop $(printf '%q' "$os_user")")
    helper start "$os_user" || fail "cannot start the runner of $os_user"
  else
    UNDO+=("close_reopened $(printf '%q' "$os_user")")
    usermod --expiredate '' "$os_user" || fail "cannot open the account of $os_user again"
    UNDO+=("usermod --expiredate 1 $(printf '%q' "$os_user")")
    [[ -e $SHARE_ROOT/$os_user || -L $SHARE_ROOT/$os_user ]] ||
      make_share "$os_user" "$gid"
    prepare "$user_id" "$os_user" "$uid"
    if [[ ! -e $ETC_DIR/$os_user.env ]]; then
      printf 'ISOMUX_OFFICE_UID=%s\n' "$OFFICE_UID" >"$ETC_DIR/$os_user.env" &&
        chmod 644 "$ETC_DIR/$os_user.env" || fail "cannot write $ETC_DIR/$os_user.env"
      UNDO+=("rm -f $(printf '%q' "$ETC_DIR/$os_user.env")")
    fi
    loginctl enable-linger "$os_user" || fail "cannot enable the linger of $os_user"
    UNDO+=("loginctl disable-linger $(printf '%q' "$os_user")")
    UNDO+=("systemctl disable --now $(printf '%q' "$UNIT@$os_user.service")")
    systemctl enable --now "$UNIT@$os_user.service" || fail "cannot start $UNIT@$os_user"
  fi
  MEMBER_UID=$uid
  go_on "$user_id" "$os_user"
  UNDO=()
  echo "$os_user is open again, with the files that were in its home."
}

# The office installs the runtime in the share; root writes no code.
prepare() {
  local user_id=$1 os_user=$2 uid=$3
  admin prepare "$(jq -n --arg m "$user_id" --arg u "$os_user" \
    --argjson uid "$uid" '{member: $m, osUser: $u, uid: $uid}')"
  [[ $ADMIN_STATUS == 200 ]] || fail "the office could not prepare the share: $(field .message "$ADMIN_BODY")"
}

# The uid of the user that enable made (set by enable_container or
# enable_systemd).
MEMBER_UID=
go_on() {
  local user_id=$1 os_user=$2
  GO_ON_OUT=1
  while :; do
    admin_call go-on "$(jq -n --arg m "$user_id" --arg u "$os_user" \
      --argjson uid "$MEMBER_UID" --arg a "$ADOPTED" --arg r "$ROOT_CAPABLE" \
      '{member: $m, osUser: $u, uid: $uid}
        + (if $a == "1" then {adopted: true} else {} end)
        + (if $r == "1" then {rootCapable: true} else {} end)')" ||
      die "the office did not answer go-on"
    [[ $ADMIN_STATUS == 200 && $(field .ready "$ADMIN_BODY") == true ]] && {
      GO_ON_OUT=
      jq -r '.warnings[]? | "isomux-member-user: \(.)"' <<<"$ADMIN_BODY" >&2
      return 0
    }
    # A home that came with an office move is placed as a job: ask again
    # until it ends.
    [[ $ADMIN_STATUS == 200 && $(field .running "$ADMIN_BODY") == true ]] || break
    echo "Placing the home of $os_user: $(field .placed "$ADMIN_BODY") of $(field .total "$ADMIN_BODY") entries."
    sleep 5
  done
  # kept: the office still records the user, so it stays (GO_ON_OUT) and
  # the same enable finishes. Else the refusal removed what this call
  # recorded, and the steps are undone.
  [[ $ADMIN_STATUS == 200 && $(field .kept "$ADMIN_BODY") == true ]] ||
    GO_ON_OUT=
  fail "the office did not take the OS user: $(field .reason "$ADMIN_BODY")$(field .message "$ADMIN_BODY")"
}

# In the container: ids above every recorded one, the home and the share on
# the data volume through the helper, and the member's restart loop in place
# of the unit.
enable_container() {
  local user_id=$1 os_user=$2 id
  id=$(helper next-id) || fail "cannot choose a uid for $os_user"
  [[ $id =~ ^[0-9]+$ ]] || fail "cannot choose a uid for $os_user"
  groupadd -g "$id" "$os_user" || fail "could not make the group $os_user"
  UNDO+=("groupdel $(printf '%q' "$os_user") 2>/dev/null || true")
  useradd -M -u "$id" -g "$id" -d "$CONTAINER_HOMES/$os_user" -s /bin/bash "$os_user" ||
    fail "could not make the OS user $os_user"
  UNDO+=("userdel $(printf '%q' "$os_user")")
  helper add "$os_user" "$id" "$id" "$user_id" || fail "cannot record $os_user"
  UNDO+=("helper delete $(printf '%q' "$os_user") $(printf '%q' "$user_id")")
  prepare "$user_id" "$os_user" "$id"
  UNDO+=("helper stop $(printf '%q' "$os_user")")
  helper start "$os_user" || fail "cannot start the runner of $os_user"
  MEMBER_UID=$id
}

# The share: under a root-only parent, the office's, the member's group.
make_share() {
  local os_user=$1 gid=$2 share=$SHARE_ROOT/$1
  if [[ ! -e $SHARE_ROOT ]]; then
    install -d -o root -g root -m 755 "$SHARE_ROOT" || fail "cannot make $SHARE_ROOT"
  fi
  root_only_dir "$SHARE_ROOT" ||
    fail "$SHARE_ROOT must be a folder that only root can change"
  [[ ! -e $share && ! -L $share ]] || fail "$share exists"
  install -d -o "$SERVICE_USER" -g "$gid" -m 2750 "$share" || fail "cannot make $share"
  UNDO+=("rm -rf --one-file-system $(printf '%q' "$share")")
}

enable_systemd() {
  local user_id=$1 os_user=$2
  useradd --create-home --user-group --shell /bin/bash "$os_user" ||
    fail "could not make the OS user $os_user"
  UNDO+=("userdel --remove $(printf '%q' "$os_user")")
  local uid gid home
  uid=$(id -u "$os_user") && gid=$(id -g "$os_user") ||
    fail "cannot look up $os_user"
  home=$(getent passwd "$os_user" | cut -d: -f6)
  chmod 700 "$home" || fail "cannot close $home"
  install -d -m 755 "$ETC_DIR" || fail "cannot make $ETC_DIR"
  # The mark that this command made the user (disable --delete-user).
  printf '%s\n' "$user_id" >"$ETC_DIR/$os_user.made" &&
    chmod 600 "$ETC_DIR/$os_user.made" || fail "cannot write $ETC_DIR/$os_user.made"
  UNDO+=("rm -f $(printf '%q' "$ETC_DIR/$os_user.made")")
  printf '%s\n' "$user_id" >"$ETC_DIR/$os_user.members" &&
    chmod 644 "$ETC_DIR/$os_user.members" || fail "cannot write $ETC_DIR/$os_user.members"
  UNDO+=("rm -f $(printf '%q' "$ETC_DIR/$os_user.members")")

  make_share "$os_user" "$gid"

  prepare "$user_id" "$os_user" "$uid"

  printf 'ISOMUX_OFFICE_UID=%s\n' "$OFFICE_UID" >"$ETC_DIR/$os_user.env" &&
    chmod 644 "$ETC_DIR/$os_user.env" || fail "cannot write $ETC_DIR/$os_user.env"
  UNDO+=("rm -f $(printf '%q' "$ETC_DIR/$os_user.env")")
  loginctl enable-linger "$os_user" || fail "cannot enable the linger of $os_user"
  UNDO+=("loginctl disable-linger $(printf '%q' "$os_user")")
  # Undone in reverse: the unit stops first (Restart=always), then what is
  # left of the user's processes, then userdel.
  UNDO+=("kill_all_of $(printf '%q' "$os_user")")
  # enable links the unit before it starts it: a failed start leaves a link.
  UNDO+=("systemctl disable --now $(printf '%q' "$UNIT@$os_user.service")")
  systemctl enable --now "$UNIT@$os_user.service" || fail "cannot start $UNIT@$os_user"
  MEMBER_UID=$uid
}

office_disable() {
  admin disable "$1"
  [[ $ADMIN_STATUS == 200 ]] || die "the office refused: $(field .message "$ADMIN_BODY")"
}

disable() {
  local member=$1 delete_user=$2 keep_files=$3 delete_moved_home=$4
  local info user_id os_user os_uid answer request closes=
  admin info "$(jq -n --arg m "$member" '{member: $m}')"
  info=$ADMIN_BODY
  [[ $ADMIN_STATUS == 200 ]] || die "$(field .message "$info")"
  user_id=$(field .userId "$info")
  os_user=$(field .osUser.name "$info")
  os_uid=$(field .osUser.uid "$info")
  [[ $(field .state "$info") != broken ]] ||
    die "the record of $member's OS user is broken: $(field .reason "$info"). Repair it in $STATE_ROOT/member-os-users.json, restart the office, then run this command again."
  [[ -n $os_user ]] || die "$member has no OS user of their own."
  lock_os_user "$os_user"
  # Task 12c796b2: other members still run as the user, so it stays.
  if [[ -n $delete_user ]] && (($(on_user_count "$info") > 0)); then
    die "other members run as $os_user, so this command does not delete it; run disable without --delete-user."
  fi
  # A user that enable --existing-user took: disable removes only Isomux's
  # parts, and never deletes or locks the user. Only a user with this
  # member's .made mark gets its processes ended and its account locked: a
  # user with no mark (a lost .adopted mark, a restored /etc) is treated as a
  # person's account.
  local adopted= made=
  ! adopted_by_command "$os_user" || adopted=1
  # (The container keeps its own record: disable_container.)
  [[ -n $adopted || -n $IN_CONTAINER ]] || ! made_by_command "$os_user" || made=1
  if [[ -n $delete_user ]]; then
    [[ -z $adopted ]] ||
      die "$os_user is an existing user that enable --existing-user took, so this command does not delete it; run disable without --delete-user."
    made_by_command "$os_user" ||
      die "this command did not make $os_user, so it does not delete it; run disable without --delete-user."
  fi
  # Task 7db754d2: the member ran on the user, whatever the office answers.
  # Also writes the file of a user made before it.
  if [[ -n $made || -n $IN_CONTAINER ]]; then
    ran_add "$os_user" "$user_id" ||
      echo "isomux-member-user: cannot add $user_id to $ETC_DIR/$os_user.members; once no member runs as $os_user, enable refuses to open it for this member." >&2
  fi
  # The office moves the member's files back and stops using their host
  # first. With --keep-files it only stops using the host. With
  # --delete-moved-home it deletes the home of a member who came with a move.
  request=$(jq -n --arg m "$user_id" --arg k "$keep_files" \
    --arg d "$delete_moved_home" \
    '{member: $m} + (if $k == "1" then {keepFiles: true} else {} end)
      + (if $d == "1" then {deleteMovedHome: true} else {} end)')
  office_disable "$request"
  answer=$ADMIN_BODY
  # Task 0b07e33e: the office keeps the member's record while an app of
  # theirs may run. Root stops the apps that it names, then asks again.
  mapfile -t APP_NAMES < <(jq '.appsMayRun[]?.name' <<<"$answer")
  mapfile -t APP_UNITS < <(jq '.appsMayRun[]?.unit' <<<"$answer")
  if ((${#APP_NAMES[@]})); then
    jq -r '.warnings[]? | "isomux-member-user: \(.)"' <<<"$answer" >&2
    # This command then ends every process of the user, so a stop that fails
    # does not hold it. Only the office's answer, under the lock, says that
    # no other member runs as the user.
    [[ -z $made && -z $IN_CONTAINER || $(field .userStays "$answer") == true ]] || closes=1
    stop_apps "$os_user" "$os_uid" || [[ -n $closes ]] ||
      die "could not stop these apps of $member: $APPS_MAY_RUN.${APPS_STOPPED:+ Stopped: $APPS_STOPPED.} $member still runs as $os_user. Stop the apps, then run this command again."
    office_disable "$(jq --argjson a "$answer" \
      '. + {appsStopped: [$a.appsMayRun[].name]}' <<<"$request")"
    answer=$ADMIN_BODY
    [[ $(jq '.appsMayRun // [] | length' <<<"$answer") == 0 ]] ||
      die "$(field .reason "$answer"). $member still runs as $os_user, and these apps are stopped: ${APPS_STOPPED:-none}. Run this command again."
  fi
  [[ $(field .ok "$answer") == true ]] ||
    die "the office could not move the files back: $(field .reason "$answer")"
  jq -r '.warnings[]? | "isomux-member-user: \(.)"' <<<"$answer" >&2
  # Task 0410d3d9: a conversation that did not move back is in the home of
  # the user, so --delete-user keeps the user, locked.
  if [[ -n $delete_user && $(field .conversationsStay "$answer") == true ]]; then
    echo "isomux-member-user: $os_user is not deleted: its home still has conversations that did not move. Copy what you need as root before you delete it." >&2
    delete_user=
  fi
  # Task 12c796b2: other members still run as the user; nothing on it
  # changes (its unit, processes, share, linger and account are theirs).
  if [[ $(field .userStays "$answer") == true ]]; then
    stop_apps_again "$os_user" "$os_uid"
    [[ -z $keep_files ]] ||
      echo "The files of $member stay in the home of $os_user."
    [[ -z $delete_user ]] ||
      echo "isomux-member-user: other members run as $os_user, so it is not deleted." >&2
    echo "$member runs as the office's user again; $os_user stays as it is for the other members on it."
    return 0
  fi
  if [[ $(field .movedHomeRemoved "$answer") == true ]]; then
    echo "The home of $member that came with the office move is deleted."
    getent passwd "$os_user" >/dev/null || {
      echo "$member runs as the office's user again."
      return 0
    }
  elif [[ -n $keep_files && -n $adopted ]]; then
    echo "The files of $member stay in the home of $os_user."
  elif [[ -n $keep_files ]]; then
    echo "The files of $member stay in the home of $os_user: copy what you need as root before --delete-user deletes them."
  fi
  if [[ -n $IN_CONTAINER ]]; then
    disable_container "$member" "$user_id" "$os_user" "$delete_user" "$os_uid"
  elif [[ -n $adopted ]]; then
    disable_adopted "$member" "$os_user" "$os_uid"
  elif [[ -z $made ]]; then
    disable_unmarked "$member" "$os_user" "$os_uid"
  else
    disable_systemd "$member" "$os_user" "$delete_user" "$os_uid"
  fi
}

# The mark that this command made the user. Its first line is the id of the
# member it was made for; task 12c796b2: other members may join it, so it
# is the user's mark, whoever's id it holds.
# In the container, MADE_ID gets the id in the helper's mark.
MADE_ID=
made_by_command() {
  local os_user=$1
  if [[ -n $IN_CONTAINER ]]; then
    MADE_ID=$(helper made-id "$os_user") && [[ -n $MADE_ID ]]
  else
    [[ -f $ETC_DIR/$os_user.made && ! -L $ETC_DIR/$os_user.made ]]
  fi
}

# Task 7db754d2: the members that ran on a user this command made, one id
# per line in <user>.members, 0644: the office reads it for the owner's page
# (a member id is no secret). The user's files and the code its members'
# agents left stay in its home, so only these members open it again. A user
# made before the file has only the id in its .made mark. In the container
# the helper keeps the file in its etc folder.
ran_on() {
  local os_user=$1 user_id=$2 file=$ETC_DIR/$1.members
  if [[ -n $IN_CONTAINER ]]; then
    helper ran-on "$os_user" "$user_id"
    return
  fi
  if [[ -f $file && ! -L $file ]]; then
    grep -qxF -- "$user_id" "$file"
  else
    made_by_command "$os_user" &&
      [[ $(head -n 1 "$ETC_DIR/$os_user.made") == "$user_id" ]]
  fi
}

# Add the member to <user>.members; a new file starts with the id of the
# .made mark. Fails on a file that is not a regular file.
ran_add() {
  local os_user=$1 user_id=$2 file=$ETC_DIR/$1.members first
  if [[ -n $IN_CONTAINER ]]; then
    helper ran-add "$os_user" "$user_id"
    return
  fi
  made_by_command "$os_user" || return 1
  if [[ ! -f $file || -L $file ]]; then
    [[ ! -e $file && ! -L $file ]] || return 1
    first=$(head -n 1 "$ETC_DIR/$os_user.made") || return 1
    printf '%s\n' "$first" >"$file" || return 1
  fi
  grep -qxF -- "$user_id" "$file" || printf '%s\n' "$user_id" >>"$file" || return 1
  chmod 644 "$file"
}

# In the container the record stays, locked, unless the user is deleted, so
# its uid is never given to a new user. A later enable onto it reopens it
# (helper unlock) for whichever member (task 12c796b2).
disable_container() {
  local member=$1 user_id=$2 os_user=$3 delete_user=$4 os_uid=$5 expired=1
  # First, as on a host install: nothing of the user starts from here on.
  usermod --lock --expiredate 1 "$os_user" || expired=
  helper stop "$os_user" || echo "isomux-member-user: some processes of $os_user are still running" >&2
  stop_apps_again "$os_user" "$os_uid"
  if command -v crontab >/dev/null; then crontab -r -u "$os_user" 2>/dev/null || true; fi
  if [[ -n $delete_user ]]; then
    helper delete "$os_user" "$MADE_ID" || die "cannot delete the home and the share of $os_user"
    userdel "$os_user"
    groupdel "$os_user" 2>/dev/null || true
    echo "$member runs as the office's user again; $os_user is deleted."
  else
    helper lock "$os_user" || die "cannot lock the record of $os_user"
    [[ -n $expired ]] || die "cannot lock the account of $os_user; run usermod --lock --expiredate 1 $os_user as root."
    echo "$member runs as the office's user again; $os_user is locked."
  fi
}

# A user that enable --existing-user took: stop the unit, put the linger
# back as it was, and remove the share, the env file and the mark. The user,
# its home and its processes stay: processes that the member's agents
# started outside the unit can still run.
disable_adopted() {
  local member=$1 os_user=$2 os_uid=$3 mark=$ETC_DIR/$2.adopted
  systemctl disable --now "$UNIT@$os_user.service" 2>/dev/null || true
  stop_apps_again "$os_user" "$os_uid"
  grep -qx 'linger=1' "$mark" 2>/dev/null ||
    loginctl disable-linger "$os_user" 2>/dev/null || true
  rm -rf --one-file-system "${SHARE_ROOT:?}/$os_user"
  rm -f "$ETC_DIR/$os_user.env" "$mark"
  echo "$member runs as the office's user again; $os_user is not changed."
}

# A user with no mark of this command for the member: stop the unit and
# remove the share and the env file. Its processes, crontab, linger and
# account stay: this command cannot tell whether a person uses it.
disable_unmarked() {
  local member=$1 os_user=$2 os_uid=$3
  systemctl disable --now "$UNIT@$os_user.service" 2>/dev/null || true
  stop_apps_again "$os_user" "$os_uid"
  rm -rf --one-file-system "${SHARE_ROOT:?}/$os_user"
  rm -f "$ETC_DIR/$os_user.env"
  echo "isomux-member-user: no mark of this command names $os_user for $member, so its processes, crontab, linger and account are not changed." >&2
  echo "$member runs as the office's user again; $os_user is not changed."
}

disable_systemd() {
  local member=$1 os_user=$2 delete_user=$3 os_uid=$4 expired=1
  # The account expires first, so cron, atd, sshd and user@ start nothing
  # for it (their PAM account check) while the rest runs. Then the unit, the
  # session and the linger stop, and every process left ends at once. The
  # crontab and at jobs go only then: a process still alive could plant
  # them again.
  usermod --lock --expiredate 1 "$os_user" || expired=
  systemctl disable --now "$UNIT@$os_user.service" 2>/dev/null || true
  loginctl terminate-user "$os_user" 2>/dev/null || true
  loginctl disable-linger "$os_user" 2>/dev/null || true
  kill_all_of "$os_user"
  stop_apps_again "$os_user" "$os_uid"
  crontab -r -u "$os_user" 2>/dev/null || true
  if command -v atq >/dev/null; then
    local job
    for job in $(atq 2>/dev/null | awk -v u="$os_user" '$NF == u {print $1}'); do
      atrm "$job" || true
    done
  fi
  rm -rf --one-file-system "${SHARE_ROOT:?}/$os_user"
  rm -f "$ETC_DIR/$os_user.env"
  if [[ -n $delete_user ]]; then
    userdel --remove "$os_user"
    rm -f "$ETC_DIR/$os_user.made" "$ETC_DIR/$os_user.members"
    echo "$member runs as the office's user again; $os_user is deleted."
  else
    [[ -n $expired ]] || die "cannot lock the account of $os_user; run usermod --lock --expiredate 1 $os_user as root."
    echo "$member runs as the office's user again; $os_user is locked."
  fi
}

main() {
  [[ $# -ge 2 ]] || usage
  [[ $(id -u) == 0 ]] || die "run this as root."
  local command=$1 member=$2 os_user= existing_user= delete_user= keep_files=
  local delete_moved_home=
  shift 2
  while [[ $# -gt 0 ]]; do
    case $command:$1 in
      enable:--user)
        [[ $# -ge 2 && -z $existing_user ]] || usage
        os_user=$2
        shift 2
        ;;
      enable:--existing-user)
        [[ $# -ge 2 && -z $os_user ]] || usage
        existing_user=$2
        shift 2
        ;;
      disable:--delete-user)
        delete_user=1
        shift
        ;;
      disable:--keep-files)
        keep_files=1
        shift
        ;;
      disable:--delete-moved-home)
        delete_moved_home=1
        shift
        ;;
      *) usage ;;
    esac
  done
  read_conf
  case $command in
    enable)
      # Task 12c796b2: a user this command made is joined or reopened, with
      # either flag (the owner's page offers it as an existing user).
      if [[ -n $existing_user && $existing_user =~ $NAME_RE &&
        -f $ETC_DIR/$existing_user.made && ! -L $ETC_DIR/$existing_user.made ]]; then
        enable "$member" "$existing_user"
      elif [[ -n $existing_user ]]; then
        enable_existing "$member" "$existing_user"
      else
        enable "$member" "$os_user"
      fi
      ;;
    disable)
      disable "$member" "$delete_user" "$keep_files" "$delete_moved_home"
      [[ -z $APPS_LEFT ]] || exit 1
      ;;
    *) usage ;;
  esac
}

main "$@"
