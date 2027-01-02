#!/usr/bin/env bash
# Clean-install smoke test: install one committed revision the way a hosting
# guide tells a new owner to, in a fresh container, and then run check.ts
# against the office it produces. Exit 0 is a pass. A failure names the path
# and the step, prints the end of that step's log and a "cause:" line, and
# exits 75 when the cause is outside isomux (network or vm: CI runs it once
# more), or 1.
#
#   scripts/install-smoke/run.sh manual|installer|installer-gate|hosted|container|kubernetes [REVISION]
#
#   manual     docs/hosting/blocks/install.md on a fresh Ubuntu 24.04, as a
#              normal user: apt packages, Bun, git clone,
#              bun install, bun run dev, then the printed setup link.
#   installer  deploy/install.sh as root on a fresh Ubuntu 24.04 server with
#              systemd, as the VPS guide runs it, then
#              the saved owner invite link.
#   installer-gate
#              the installer path on a box image that already holds the
#              installer's apt packages (read from deploy/install.sh), so the
#              package step adds almost nothing. CI's install smoke stage runs
#              it (scripts/ci.ts); the GitHub workflow runs the fresh path.
#   hosted     the same installer with a staged enrollment, through owner
#              claim, first public address enable and invite. Excludes
#              configure_caddy (renewal helper, hosted Caddyfile),
#              write_loopback_bind_if_proxied and report.
#   container  the release image (deploy/container/Dockerfile) as Render runs
#              it: a data volume, ISOMUX_PUBLIC_URL and a setup key.
#   kubernetes the release image in a local k3d cluster with the owner overlay
#              of the Kubernetes guide (deploy/kubernetes-verify/run.sh), the
#              checks going through its HTTPS ingress. Needs k3d and kubectl,
#              and one such run at a time per machine (one cluster name).
#
# The revision is served from this checkout, so it need not be pushed. Needs
# Docker and git. No provider credentials are used: every agent stays signed
# out. SMOKE_LOG_DIR keeps the step logs (default: a temporary directory).
# SMOKE_FREE_AGENT=1 runs the weekly set, which also requires an answer from
# the Free Welcome Agent and so depends on OpenCode's service.
# SMOKE_DOCKER_LABEL (KEY=VALUE) labels the containers and volumes this run
# makes and the installer's box image, so that whoever started it can remove
# them when this script is killed before its own cleanup (scripts/ci-remote.sh
# does). SMOKE_HEARTBEAT_SECONDS sets how often a running step reports its
# progress (default 20). SMOKE_DEADLINE_SECONDS (CI sets it below its own
# wall-clock limit) stops the step that runs when that many seconds have passed
# since the start, and gives it a cause like any failed step: network when its
# log ends in an apt fetch line, else vm or product as below. The commands that
# run outside a step (docker cp, git show) have no deadline.
set -Eeuo pipefail
cd "$(dirname "$0")/../.."

# The time in whole seconds since the epoch.
now() { printf '%(%s)T\n' -1; }

usage() {
  echo "usage: scripts/install-smoke/run.sh manual|installer|installer-gate|hosted|container|kubernetes [REVISION]" >&2
  exit 2
}
[[ $# == 1 || $# == 2 ]] || usage
path=$1
case $path in manual | installer | installer-gate | hosted | container | kubernetes) ;; *) usage ;; esac
sha=$(git rev-parse --verify "${2:-HEAD}^{commit}")

deadline_at=""
if [[ -n ${SMOKE_DEADLINE_SECONDS:-} ]]; then
  [[ $SMOKE_DEADLINE_SECONDS =~ ^[1-9][0-9]*$ ]] || {
    echo "SMOKE_DEADLINE_SECONDS must be a whole number of seconds, not: $SMOKE_DEADLINE_SECONDS" >&2
    exit 2
  }
  deadline_at=$(($(now) + SMOKE_DEADLINE_SECONDS))
fi

suffix=$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')
name=isomux-smoke-$path-$suffix
work=$(mktemp -d)
logs=${SMOKE_LOG_DIR:-$work/logs}
mkdir -p "$logs"
# Each heartbeat writes its ready line here (stop_heartbeat says why). Open for
# both read and write, so that neither side waits for the other to open it.
mkfifo "$work/beat-ready"
exec {beat_ready}<>"$work/beat-ready"
domain=office.example.com
[[ $path != hosted ]] || domain=smoke.isomux.app
images=()
check_set=()
labels=()
beat=""
step_pid=""
[[ -z ${SMOKE_DOCKER_LABEL:-} ]] || labels=(--label "$SMOKE_DOCKER_LABEL")
[[ ${SMOKE_FREE_AGENT:-} != 1 ]] || check_set=(--free-agent)
# A tag other than latest: Kubernetes would try to pull a :latest image.
k8s_image=$name-image:smoke
# The k3d cluster has a fixed name (isomux-verify). This run keeps its
# kubeconfig private, and k3d writes the cluster's context there only when
# this run's own create succeeds; cleanup deletes the cluster only then, so a
# cluster that someone else made is never touched.
export KUBECONFIG=$work/kubeconfig
k8s=(env ISOMUX_VERIFY_DIR="$work/k8s" ISOMUX_VERIFY_IMAGE="$k8s_image" bash deploy/kubernetes-verify/run.sh)
k8s_cluster=isomux-verify
created_cluster() { grep -qs "k3d-$k8s_cluster" "$KUBECONFIG"; }

log() { printf '[smoke:%s] %s\n' "$path" "$*"; }

cleanup() {
  stop_heartbeat
  # A signal ends this script while a step runs in the background: stop it.
  [[ -z $step_pid ]] || kill_tree "$step_pid"
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker volume rm "$name-data" >/dev/null 2>&1 || true
  if [[ $path == kubernetes ]] && created_cluster; then "${k8s[@]}" down >/dev/null 2>&1 || true; fi
  local image
  for image in "${images[@]}"; do docker image rm "$image" >/dev/null 2>&1 || true; done
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 143' TERM INT

# What the office logged, for a failure report.
office_log() {
  case $path in
    manual) docker exec "$name" tail -n 60 /home/smoke/dev.log ;;
    installer | installer-gate | hosted) docker exec "$name" journalctl -u isomux -n 60 --no-pager ;;
    container) docker logs --tail 60 "$name" 2>&1 ;;
    kubernetes)
      kubectl -n isomux get pods
      kubectl -n isomux logs deployment/isomux --all-containers --tail 60
      ;;
  esac
}

# kill_tree PID: SIGKILL PID and all its descendants. The walk stops each
# process as it reaches it, so that none can fork, or lose its children to
# init, before the walk has listed them.
kill_tree() {
  local todo=("$1") frozen=() pid child
  while ((${#todo[@]} > 0)); do
    pid=${todo[0]}
    todo=("${todo[@]:1}")
    kill -STOP "$pid" 2>/dev/null || continue
    frozen+=("$pid")
    for child in $(pgrep -P "$pid"); do todo+=("$child"); done
  done
  ((${#frozen[@]} == 0)) || kill -KILL "${frozen[@]}" 2>/dev/null || true
}

# heartbeat STEP STARTED PID END: while a step runs, every
# SMOKE_HEARTBEAT_SECONDS (default 20) its time so far and the last line of
# its log. At END (epoch seconds; empty for no deadline) it marks the step as
# stopped at the deadline and kills PID, the step's command, with its
# descendants. CI's wall-clock limit kills this script with SIGKILL, so no
# trap can report the step's log; the last of these lines is then what CI
# shows.
# The sleep runs in the background and gets no stdout: an orphaned sleep would
# hold the caller's pipe open after this script exits.
# No nap may outlive the heartbeat. stop_heartbeat's TERM comes after the
# ready line, so it always meets the trap below, but it can come before $nap
# holds the new nap's pid: the trap sets a flag, which the loop reads after
# each start of a nap. A nap gets SIGKILL: a TERM can reach the forked
# child before it runs sleep, while it still holds this shell's trap, and be
# lost. The loop runs no command substitution: in bash 5.2, a trap that fires
# while one is parsed fails with a syntax error, and the TERM is lost.
heartbeat() {
  local step=$1 started=$2 pid=$3 end=$4 last nap="" seconds stop="" t
  trap 'stop=1; [[ -z $nap ]] || kill -KILL "$nap" 2>/dev/null || true' TERM
  echo >&"$beat_ready"
  while :; do
    [[ -z $stop ]] || exit 0
    seconds=${SMOKE_HEARTBEAT_SECONDS:-20}
    if [[ -n $end ]]; then
      printf -v t '%(%s)T' -1
      if ((t >= end)); then
        # stop_heartbeat waits for the kill to end, not cut it short.
        trap '' TERM
        : >"$work/deadline"
        kill_tree "$pid"
        exit 0
      fi
      ((end - t >= seconds)) || seconds=$((end - t))
    fi
    sleep "$seconds" >/dev/null 2>&1 &
    nap=$!
    if [[ -n $stop ]]; then
      kill -KILL "$nap" 2>/dev/null || true
      exit 0
    fi
    wait "$nap" || true
    nap=""
    [[ -z $stop ]] || exit 0
    printf -v t '%(%s)T' -1
    [[ -z $end ]] || ((t < end)) || continue
    { tail -n 1 "$logs/$step.log" | tr -d '\r' | cut -c1-200; } >"$work/beat-line" 2>/dev/null || true
    IFS= read -r last <"$work/beat-line" || last=""
    log "step $step still running ($((SECONDS - started))s); last log line: ${last:-(none)}"
  done
}

# The TERM waits for the heartbeat's ready line, written once it has its own
# TERM trap. In a child that bash has just forked, before it resets this
# script's traps, a TERM runs this script's EXIT trap: cleanup then deletes
# $work in the middle of the run (task 01edf40e). It can also be lost, and the
# wait would not end. A heartbeat with no ready line after 10 s has no nap yet:
# SIGKILL ends it.
stop_heartbeat() {
  [[ -n $beat ]] || return 0
  if read -r -t 10 -u "$beat_ready" _; then
    kill "$beat" 2>/dev/null || true
  else
    kill -KILL "$beat" 2>/dev/null || true
  fi
  wait "$beat" 2>/dev/null || true
  beat=""
}

# step NAME COMMAND...: run COMMAND with its output in $logs/NAME.log.
# COMMAND runs in a background subshell, so that the heartbeat can stop it at
# the deadline: a step function cannot set this script's variables (hand a
# value back in a file under $work). In it, errexit is off as in any `||`
# list, and stdin stays this script's (bash gives a background job
# /dev/null).
step() {
  local step=$1 started=$SECONDS rc=0 stopped=""
  shift
  log "step $step"
  : >"$logs/$step.log"
  rm -f "$work/deadline"
  { "$@" || exit $?; } >"$logs/$step.log" 2>&1 0<&0 &
  step_pid=$!
  heartbeat "$step" "$started" "$step_pid" "$deadline_at" &
  beat=$!
  wait "$step_pid" || rc=$?
  step_pid=""
  stop_heartbeat
  if ((rc == 0)); then
    log "PASS $step ($((SECONDS - started))s)"
    return 0
  fi
  [[ ! -e $work/deadline ]] || stopped=deadline
  if [[ -n $stopped ]]; then
    log "FAIL at step $step (stopped at the ${SMOKE_DEADLINE_SECONDS}s deadline). End of $logs/$step.log:"
  else
    log "FAIL at step $step (exit $rc). End of $logs/$step.log:"
  fi
  tail -n 40 "$logs/$step.log" | sed 's/^/    /'
  if [[ $step == office-checks || $step == cluster ]]; then
    log "End of the office log:"
    office_log 2>&1 | tail -n 60 | sed 's/^/    /' || true
  fi
  local cause
  cause=$(failure_cause "$step" "$logs/$step.log" $stopped)
  log "cause: $cause"
  [[ $cause == product* ]] || exit 75
  exit 1
}

# failure_cause STEP LOG [deadline]: the cause class of a failed step and its sign, as
# "<class> (<sign>)". CI runs the stage once more for network and vm (exit
# 75), never for product (exit 1). The command's own exit code plays no part.
#   vm       a step that runs before any isomux code (the box, the local
#            git), or Docker's daemon gone or the disk full, or the image
#            import into the k3d node failed.
#   network  a final message that blames an outside host: install.sh's
#            GitHub and apt messages, or apt-mirrors.sh's last one. Or a
#            failed DNS lookup: Go's resolver error (Docker's image pull) or
#            Bun's DNSResolveFailed. Or the npm registry refusing several
#            packages (scripts/npm-refusals.sh). Raw apt errors are not
#            signs: the second mirror may have repaired them.
#   product  everything else, and any HTTP 4xx but 408 and 429 (install.sh
#            counts those two as GitHub being down): a wrong URL or pin. The
#            npm registry refusing one package is product too.
# Network signs and the 4xx count only at the failure point: after the last
# "--- step:" line of install.sh, and never on a "warning:" line, because
# install.sh prints its advice also for a failure it survives. A survived
# network failure and a product failure in the same installer step still
# read as network.
# A step stopped at the deadline (third argument) is vm by the vm rules,
# else network when its last line is an apt fetch line (apt still working on
# a mirror), else product.
failure_cause() {
  local step=$1 file=$2 at_deadline=${3:-} sign section last
  case $step in
    machine | boot | ssh | serve-revision)
      echo "vm (step $step runs before any isomux code)"
      return
      ;;
  esac
  sign=$(grep -m1 -E 'Cannot connect to the Docker daemon|[Nn]o space left on device|^image import failed:' "$file") || sign=""
  if [[ -n $sign ]]; then
    echo "vm (${sign:0:200})"
    return
  fi
  if [[ -n $at_deadline ]]; then
    last=$(tr -d '\r' <"$file" | grep -v '^[[:space:]]*$' | tail -n 1) || last=""
    if grep -qE '(Get|Hit|Ign|Err):[0-9]+ https?://' <<<"$last"; then
      echo "network (an apt download still running at the deadline: ${last:0:200})"
    else
      echo "product (step $step still running at the deadline; last log line: ${last:0:200})"
    fi
    return
  fi
  section=$(awk '/\[isomux-install\] --- step:/ { n = 0; next } { line[++n] = $0 }
    END { for (i = 1; i <= n; i++) print line[i] }' "$file" | grep -v 'warning:') || section=""
  sign=$(grep -oE 'returned error: 4[0-9][0-9]|\(HTTP 4[0-9][0-9]\)|  4[0-9][0-9]  [A-Z][A-Za-z ]*' <<<"$section" |
    grep -vE '(^|[^0-9])(408|429)([^0-9]|$)' | head -n 1) || sign=""
  if [[ -n $sign ]]; then
    echo "product (HTTP ${sign//[!0-9]/} at the failure point: a wrong URL or pin)"
    return
  fi
  sign=$(grep -m1 -E 'GitHub did not answer|The cause is the network or the package mirror, not Isomux|did not get every index with either mirror first|lookup [^ ]+( on [^ ]+)?: .*(network is unreachable|no such host|server misbehaving|i/o timeout)|DNSResolveFailed' <<<"$section") || sign=""
  [[ -n $sign ]] || sign=$(bash scripts/npm-refusals.sh 2>/dev/null <<<"$section") || sign=""
  if [[ -n $sign ]]; then
    echo "network (${sign:0:200})"
    return
  fi
  echo "product (no network or vm sign at the failure point)"
}

# A bare repository holding only $sha, as branch `smoke`, for the installs to
# clone in place of the GitHub repository. The fetch is local, but it once got
# a corrupt pack while the stored objects were intact (task cc5c205b). A
# failed first try gets one more, into a fresh repository; index-pack still
# verifies every object it keeps. Before the second try, fsck checks the
# source and the load is recorded, and a pass leaves a note for
# serve_revision_step. step runs this with errexit off: each command is
# checked.
serve_revision() {
  local repo=$work/isomux.git try rc first_error fsck_rc verdict load
  rm -f "$work/serve-revision.note" || return
  for try in 1 2; do
    rm -rf "$repo" || return
    git init --quiet --bare "$repo" || return
    rc=0
    git -C "$repo" fetch --quiet --depth 1 \
      --upload-pack='git -c uploadpack.allowAnySHA1InWant=true upload-pack' \
      "file://$PWD" "$sha:refs/heads/smoke" 2>"$work/fetch.err" || rc=$?
    cat "$work/fetch.err" >&2
    if ((rc == 0)); then
      if ((try == 2)); then
        printf 'serve-revision passed on the second try; first try: %s; fsck: %s; load1 %s\n' \
          "$first_error" "$verdict" "${load%% *}" >"$work/serve-revision.note" || return
      fi
      return 0
    fi
    ((try == 1)) || return "$rc"
    first_error=$(grep -m1 . "$work/fetch.err") || first_error="exit $rc, no output"
    # The verdict is evidence only: it never changes the result.
    fsck_rc=0
    timeout 60 git fsck --no-dangling --no-progress >&2 || fsck_rc=$?
    case $fsck_rc in
      0) verdict=ok ;;
      124) verdict="timeout" ;;
      *) verdict=failed ;;
    esac
    load=$(cut -d' ' -f1-3 /proc/loadavg 2>/dev/null) || load=unknown
    echo "serve-revision: try 1 failed (exit $rc); source fsck: $verdict; loadavg: $load; $(grep -s MemAvailable /proc/meminfo)" >&2
  done
}

# The serve-revision step. A pass on the second try is printed in run.sh's
# own output: CI keeps that output, and the step log goes with $work.
serve_revision_step() {
  step serve-revision serve_revision
  [[ ! -s $work/serve-revision.note ]] || log "$(cat "$work/serve-revision.note")"
}

check_node_free() {
  local bun=$1 user=$2 repo=$3
  shift 3
  docker cp scripts/install-smoke/node-free.ts "$name:/tmp/isomux-node-free.ts"
  docker exec "$name" chmod a+r /tmp/isomux-node-free.ts
  if [[ $path == installer || $path == installer-gate || $path == hosted ]]; then
    # Read the running service environment as its user without printing it.
    # Container root lacks ptrace access to another user's /proc environment.
    # A Docker exec environment would prove a different PATH from the service.
    docker exec -u "$user" -w "$repo" "$name" bash -ec '
      pid=$(systemctl show -p MainPID --value isomux)
      [[ $pid =~ ^[1-9][0-9]*$ ]]
      mapfile -d "" -t service_env < "/proc/$pid/environ"
      exec env -i "${service_env[@]}" "$1" /tmp/isomux-node-free.ts "$2"
    ' bash "$bun" "$repo"
  else
    docker exec -u "$user" -w "$repo" "$name" "$bun" /tmp/isomux-node-free.ts "$repo" "$@"
  fi
}

run_checks() {
  local bun=$1 user=$2
  shift 2
  docker cp scripts/install-smoke "$name:/opt/install-smoke"
  docker exec "$name" chmod -R a+rX /opt/install-smoke
  docker exec -u "$user" "$name" "$bun" /opt/install-smoke/check.ts --path "$path" "${check_set[@]}" "$@"
}

manual() {
  as_user() { docker exec -u smoke -w /home/smoke "$name" bash -ic "$*"; }
  ubuntu_archive_step
  step machine docker run -d --name "$name" "${labels[@]}" --memory 6g ubuntu:24.04 sleep infinity
  docker cp scripts/install-smoke/apt-mirrors.sh "$name:/usr/local/sbin/isomux-smoke-apt-mirrors"
  step apt-mirrors docker exec "$name" isomux-smoke-apt-mirrors "$apt_order"
  # The guide's reader: a normal account with sudo on an Ubuntu machine that
  # already has curl.
  step account docker exec "$name" bash -c '
    isomux-smoke-apt-mirrors update && DEBIAN_FRONTEND=noninteractive apt-get install -y sudo curl ca-certificates &&
    useradd -m -s /bin/bash smoke &&
    echo "smoke ALL=(ALL) NOPASSWD:ALL" > /etc/sudoers.d/smoke'
  docker cp scripts/install-smoke/manual-steps.sh "$name:/usr/local/bin/manual-steps"
  serve_revision_step
  docker cp "$work/isomux.git" "$name:/srv/isomux.git"
  docker exec "$name" chown -R smoke:smoke /srv/isomux.git
  step packages as_user manual-steps packages
  step bun as_user manual-steps bun
  step runtimes as_user manual-steps runtimes
  step clone as_user "manual-steps clone /srv/isomux.git && git -C isomux checkout --quiet --detach origin/smoke"
  step bun-install as_user manual-steps install
  step node-free check_node_free /home/smoke/.bun/bin/bun smoke /home/smoke/isomux
  # `bun run dev` stays in the reader's terminal; here it runs detached.
  docker exec -d -u smoke -w /home/smoke/isomux "$name" bash -ic 'bun run dev > /home/smoke/dev.log 2>&1'
  step office-checks run_checks /home/smoke/.bun/bin/bun smoke \
    --base http://127.0.0.1:4000 --origin http://localhost:4000 \
    --claim setup-link --office-log /home/smoke/dev.log
}

# Keep the original failure even if the diagnostic replay succeeds.
run_hosted_install() {
  local rc=0 marker=""
  "$@" || rc=$?
  marker=$(docker exec "$name" cat /etc/isomux/install-kind) || true
  printf 'install-kind=%s\n' "$marker"
  if ((rc != 0)); then
    docker exec -e DOMAIN="$domain" "$name" bash -c '
      echo "replayed PUT /api/office/access after install failure:"
      if [[ ! -s /var/lib/isomux-install/session.cookies ]]; then
        echo "no installer cookie jar; replay unavailable"
        exit 0
      fi
      curl -sS --max-time 15 -b /var/lib/isomux-install/session.cookies \
        -X PUT http://127.0.0.1:4000/api/office/access \
        -H "Content-Type: application/json" \
        --data "$(jq -n --arg origin "https://$DOMAIN" "{externalAccess: true, publicOrigin: \$origin}")" \
        -w "\nreplay HTTP %{http_code}\n"' || true
    return "$rc"
  fi
  [[ $marker == hosted ]]
}

# The base apt packages that every install puts on the box: the one
# top-level APT_PACKAGES=(...) line of plain package names in the revision's
# installer (its other apt_install calls take variables or run in other
# functions). A package missed here costs time only: install.sh runs unchanged
# and installs it.
installer_packages() {
  local list
  list=$(git show "$sha:deploy/install.sh" |
    sed -n 's/^APT_PACKAGES=(\([a-z0-9][a-z0-9 .+-]*\))$/\1/p')
  if [[ -z $list || $list == *$'\n'* ]]; then
    echo "expected one APT_PACKAGES=(...) line of package names in deploy/install.sh, found: ${list:-none}" >&2
    return 1
  fi
  printf '%s\n' "$list"
}

# The box's apt reads the Ubuntu archive with a fallback mirror
# (apt-mirrors.sh). An archive that answers too slowly once stalled apt in the
# install step until CI's wall-clock limit killed the run (2026-11-10: from
# two networks, most IPv4 addresses of archive.ubuntu.com and
# security.ubuntu.com sent nothing in 20 s and the others about 15 KB/s, while
# IPv6 worked). This probe fetches one index file from each, about 2 MB, which
# a working mirror sends in a second, over IPv4, as Docker's default bridge
# network gives the box no IPv6. A stalled archive is a warning, not a
# failure: the box then puts the fallback mirror first (apt_order).
apt_order=archive
# The order goes to $work/apt-order: a step cannot set apt_order itself.
ubuntu_archive() {
  local url order=archive
  for url in http://archive.ubuntu.com/ubuntu/dists/noble-updates/main/binary-amd64/Packages.gz \
    http://security.ubuntu.com/ubuntu/dists/noble-security/main/binary-amd64/Packages.gz; do
    if ! curl -4 -fsS -o /dev/null --max-time 15 \
      -w "%{size_download} bytes in %{time_total}s from %{remote_ip}: $url\n" "$url"; then
      echo "warning: the Ubuntu archive did not send $url within 15 s, so the box's apt puts its fallback mirror first. This is outside isomux."
      order=fallback
    fi
  done
  printf '%s\n' "$order" >"$work/apt-order"
}

# The probe's step. Its warnings go to run.sh's own output, which CI keeps.
ubuntu_archive_step() {
  step ubuntu-archive ubuntu_archive
  apt_order=$(cat "$work/apt-order")
  if [[ $apt_order != archive ]]; then
    grep -F 'warning:' "$logs/ubuntu-archive.log" | sed "s/^/[smoke:$path] /" || true
  fi
}

installer() {
  images+=("$name-box")
  ubuntu_archive_step
  # The mirror order (in $work/apt-order) goes in as a build secret, which is
  # not part of the layer cache key (box.Dockerfile says why).
  local packages=(--secret "id=apt-order,src=$work/apt-order")
  if [[ $path == installer-gate ]]; then
    step packages-list installer_packages
    packages+=(--build-arg "PACKAGES=$(cat "$logs/packages-list.log")")
  fi
  # Plain progress, so that a stalled apt names its download in the log.
  step box-image docker build --progress=plain -t "$name-box" "${labels[@]}" "${packages[@]}" -f scripts/install-smoke/box.Dockerfile scripts/install-smoke
  # systemd needs SYS_ADMIN for its mounts and the firewall step needs
  # NET_ADMIN. Both stay inside the container's own namespaces. Kernel-wide
  # settings (sysctl, swap, AppArmor) remain the host's: the installer warns
  # about them and carries on.
  step machine docker run -d --name "$name" "${labels[@]}" --hostname smoke-box --memory 6g \
    --cap-add SYS_ADMIN --cap-add NET_ADMIN --security-opt apparmor=unconfined \
    --cgroupns=private --tmpfs /run --tmpfs /run/lock "$name-box"
  # Until systemd reports the boot finished. Early on it may not answer at
  # all (no bus yet), which counts as not finished.
  step boot docker exec "$name" bash -c '
    for _ in $(seq 240); do
      state=$(systemctl is-system-running 2>&1)
      case $state in running | degraded) echo "$state"; exit 0 ;; esac
      sleep 0.5
    done
    echo "systemd did not finish booting within 120s: $state"
    exit 1'
  # The image layers keep the order of the build that made them: this run's
  # order goes into the box before the installer's own apt runs.
  step apt-mirrors docker exec "$name" isomux-smoke-apt-mirrors "$apt_order"
  # Hosted runs the installer over SSH, so sshd runs there. The other paths
  # keep the state of a server that nobody has connected to since its boot (a
  # web console, first-boot user data): sshd is not started, and /run/sshd does
  # not exist.
  if [[ $path == hosted ]]; then
    step ssh docker exec "$name" systemctl start ssh.service
  fi
  serve_revision_step
  # A root-owned repository served over git://, so that root and the service
  # account can both fetch it.
  docker cp "$work/isomux.git" "$name:/srv/isomux.git"
  docker exec "$name" bash -c 'chown -R root:root /srv/isomux.git &&
    git daemon --reuseaddr --base-path=/srv --export-all --listen=127.0.0.1 --detach'
  git show "$sha:deploy/install.sh" > "$work/install.sh"
  docker cp "$work/install.sh" "$name:/root/install.sh"
  local install_command=(bash /root/install.sh) install_runner=()
  if [[ $path == hosted ]]; then
    step enrollment docker exec "$name" bash -ec '
      install -d -m 0700 /etc/isomux/renewal
      printf "%s\n" "{\"endpoint\":\"http://127.0.0.1:9/unused\",\"token\":\"smoke-only\"}" > /etc/isomux/renewal/enrollment.json
      chmod 0600 /etc/isomux/renewal/enrollment.json'
    docker cp scripts/install-smoke/hosted-install.sh "$name:/root/hosted-install.sh"
    install_command=(bash /root/hosted-install.sh /root/install.sh)
    install_runner=(run_hosted_install)
  fi
  step install "${install_runner[@]}" docker exec -e DOMAIN="$domain" -e ISOMUX_REPO=git://127.0.0.1/isomux.git \
    -e ISOMUX_REF=smoke "$name" "${install_command[@]}"
  if [[ $path == hosted ]]; then
    sed -n "/^install-kind=/p" "$logs/install.log"
    step hosted-boundary grep -Fxq HOSTED_SMOKE_TLS_BOUNDARY "$logs/install.log"
    step hosted-state docker exec -e DOMAIN="$domain" "$name" bash -ec '
      [[ -s /var/lib/isomux-install/invite-url ]]
      jq -e --arg origin "https://$DOMAIN" \
        ".externalAccess == true and .publicOrigin == \$origin" \
        /home/isomux/.isomux/office-config.json'
  fi
  step node-free check_node_free /usr/local/bin/bun isomux /opt/isomux
  step office-checks run_checks /usr/local/bin/bun root \
    --base http://127.0.0.1:4000 --origin "https://$domain" \
    --claim invite --invite-file /var/lib/isomux-install/invite-url
}

installer-gate() { installer; }

hosted() { installer; }

container() {
  images+=("$name-image")
  step image bash deploy/container/build.sh "$sha" "$name-image"
  openssl rand -hex 32 > "$work/setup-key"
  # Created here, not by -v, so that it carries the label.
  step volume docker volume create "${labels[@]}" "$name-data"
  step machine docker run -d --name "$name" "${labels[@]}" --memory 4g --cpus 2 \
    -v "$name-data:/var/data" -e ISOMUX_PUBLIC_URL="https://$domain" \
    -e ISOMUX_SETUP_KEY="$(cat "$work/setup-key")" "$name-image"
  docker cp "$work/setup-key" "$name:/tmp/setup-key"
  docker exec "$name" chmod 644 /tmp/setup-key
  step node-free check_node_free /usr/local/bin/bun node /opt/isomux
  step office-checks run_checks bun node \
    --base http://127.0.0.1:10000 --origin "https://$domain" \
    --claim setup-key --setup-key-file /tmp/setup-key
}

cluster_free() {
  if k3d cluster get "$k8s_cluster" >/dev/null 2>&1; then
    echo "a k3d cluster named $k8s_cluster already exists; this run does not use or delete it"
    return 1
  fi
}

kubernetes() {
  images+=("$k8s_image")
  step image bash deploy/container/build.sh "$sha" "$k8s_image"
  # Creates the cluster, imports the image, applies the overlay and waits for
  # the rollout; the setup key is in $work/k8s/setup-key.
  step cluster-free cluster_free
  step cluster "${k8s[@]}" up
  mkdir -p "$work/k8s/install-smoke"
  cp scripts/install-smoke/*.ts "$work/k8s/install-smoke/"
  # A client container on the cluster network that resolves the office host
  # and trusts the test CA.
  step office-checks "${k8s[@]}" client env NODE_EXTRA_CA_CERTS=/work/ca.pem \
    bun /work/install-smoke/check.ts --path "$path" "${check_set[@]}" \
    --base https://office.k8s.test --origin https://office.k8s.test \
    --claim setup-key --setup-key-file /work/setup-key
}

started=$SECONDS
log "testing $sha"
"$path"
cat "$logs/office-checks.log"
# The checks run in the container or the cluster, which have no job summary:
# a check that did not run (check.ts FREE_LIMIT_NOT_CHECKED) goes there from
# here.
if [[ -n ${GITHUB_STEP_SUMMARY:-} ]]; then
  grep -F 'NOT CHECKED' "$logs/office-checks.log" >>"$GITHUB_STEP_SUMMARY" || true
fi
log "PASS in $((SECONDS - started))s"
