#!/usr/bin/env bash
# The desktop side of the formal nightly (formal/nightly.ts): runs each named
# model's check.sh, its default set, one after the other, and writes
# results/<model>.exit (the exit code; 124 when the model ran over its time
# limit) and results/<model>.log in the current folder (the desktop-run job
# folder).
#
#   formal/nightly-run.sh <model>...
#
# The job has 4 to 8 threads (desktop-run sets OMP_NUM_THREADS to them) and
# FORMAL_MEM_GB of memory (4, 6 or 8; default 8). Each check gets the threads
# less 2 as TLC workers and a heap of 3, 4 or 5 GB. Tamarin gets half the
# threads and a heap cap of 1 GB less than the job.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(dirname "$here")

threads=${OMP_NUM_THREADS:-8}
mem=${FORMAL_MEM_GB:-8}
export TLC_WORKERS=$((threads > 4 ? threads - 2 : 2)) TLC_HEAP=$((mem / 2 + 1))g TLC_JOBS=1
export TAMARIN_RTS="-N$((threads / 2)) -M$((mem - 1))g"
# A run of a server-code model takes up to about 1 GB.
code_jobs=$((threads < mem ? threads : mem))

# Seconds per model; the default is 1 hour. sign-in took 41 min on 4 threads
# (Tamarin -N4, 4 TLC workers) on a busy desktop (2026-12-09). messaging's
# 214 checks add up to 5 h with 4 workers (2027-01-01). provisioning took 4 h 49 min
# on 8 threads (6 TLC workers) beside the nightly job (2026-12-10).
# push-gate took 57 min with 6 workers, 23 min of it frozen by CI runs
# (2026-12-31). With a 3 GB heap beside other jobs, apps took 62 min, authority
# 1 h 55 min and os-users 1 h 17 min (2027-01-02); os-users had passed 90 min
# the night before. CI pauses of the job count in the limit.
declare -A limit=(
  [provisioning]=36000 [companion]=7200 [authority]=10800 [apps]=7200 [turns]=5400
  [sign-in]=7200 [secret-proxy]=5400 [os-users]=10800 [messaging]=21600
  [push-gate]=7200
)

# The cap on TLC's state files in MB per model; the default is 20000.
# provisioning's M2-alone reached 20000 with no violation (2027-01-01).
declare -A disk_mb=([provisioning]=60000)

# The checks run with the bun that package.json pins, from the toolchain that
# scripts/ci-remote.sh keeps on the box: another bun can build other bytes
# (authority-bend compares core.mjs byte for byte).
version=$(sed -n 's/.*"packageManager": "bun@\([^"]*\)".*/\1/p' "$root/package.json")
bun_dir=$HOME/.cache/isomux-ci-remote/toolchain/bun-$version
if [ -n "$version" ] && [ -x "$bun_dir/bun" ]; then
  export PATH="$bun_dir:$PATH"
else
  echo "nightly-run: no bun ${version:-version} in the CI toolchain; the checks use $(command -v bun)"
fi

mkdir -p results
for model in "$@"; do
  # A model of server-code/ (formal/server-code/README.md).
  code_model=
  [[ "$model" = server-code-* ]] && code_model=${model#server-code-}
  if [ -z "$code_model" ] && [ ! -x "$here/$model/check.sh" ] && [ ! -f "$here/$model/check.sh" ]; then
    echo "nightly-run: no formal/$model/check.sh" >"results/$model.log"
    echo 2 >"results/$model.exit"
    continue
  fi
  # authority's Trace, company-sign-in and server-code call the server's code,
  # which needs the dependencies.
  if [[ "$model" = authority || "$model" = company-sign-in || -n "$code_model" ]] && [ ! -d "$root/node_modules" ]; then
    (cd "$root" && bun install --frozen-lockfile) >"results/bun-install.log" 2>&1
  fi
  start=$(date +%s)
  check=(bash "$here/$model/check.sh")
  if [ -n "$code_model" ]; then
    check=(bun "$here/server-code/run.ts" "$code_model" --jobs "$code_jobs" --seconds 900)
  fi
  TLC_DISK_MB=${disk_mb[$model]:-20000} timeout --kill-after=60 "${limit[$model]:-3600}" "${check[@]}" \
    >"results/$model.log" 2>&1
  code=$?
  # timeout(1) exits 137 when it had to kill the check after its TERM.
  if [ "$code" = 137 ] && (($(date +%s) - start >= ${limit[$model]:-3600})); then code=124; fi
  echo "nightly-run: exit=$code seconds=$(($(date +%s) - start))" >>"results/$model.log"
  echo "$code" >"results/$model.exit"
done
