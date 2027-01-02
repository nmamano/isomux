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
# 8 GB: each check gets the threads less 2 as TLC workers and a 5 GB heap,
# and Tamarin half the threads under a 7 GB heap cap.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(dirname "$here")

threads=${OMP_NUM_THREADS:-8}
export TLC_WORKERS=$((threads > 4 ? threads - 2 : 2)) TLC_HEAP=5g TLC_JOBS=1
export TAMARIN_RTS="-N$((threads / 2)) -M7g"

# Seconds per model; the default is 1 hour. sign-in took 41 min on 4 threads
# (Tamarin -N4, 4 TLC workers) on a busy desktop (2026-12-09). messaging
# took 1 h 44 min with 6 workers (2026-12-08). provisioning took 4 h 49 min
# on 8 threads (6 TLC workers) beside the nightly job (2026-12-10).
# push-gate took 57 min with 6 workers, 23 min of it frozen by CI runs
# (2026-12-31).
declare -A limit=(
  [provisioning]=36000 [companion]=7200 [authority]=7200 [turns]=5400
  [sign-in]=7200 [secret-proxy]=5400 [os-users]=5400 [messaging]=10800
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
    check=(bun "$here/server-code/run.ts" "$code_model" --jobs "$threads" --seconds 900)
  fi
  TLC_DISK_MB=${disk_mb[$model]:-20000} timeout --kill-after=60 "${limit[$model]:-3600}" "${check[@]}" \
    >"results/$model.log" 2>&1
  code=$?
  # timeout(1) exits 137 when it had to kill the check after its TERM.
  if [ "$code" = 137 ] && (($(date +%s) - start >= ${limit[$model]:-3600})); then code=124; fi
  echo "nightly-run: exit=$code seconds=$(($(date +%s) - start))" >>"results/$model.log"
  echo "$code" >"results/$model.exit"
done
