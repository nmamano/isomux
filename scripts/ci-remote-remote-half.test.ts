// scripts/ci-remote.sh: the remote half of a CI run (--remote) and of a gate
// run (--remote-gate), run for real on a stub toolchain.

import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { spawnSync } from "child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "fs";
import { connect } from "net";
import { tmpdir } from "os";
import { dirname, join } from "path";
import {
  SCRIPT,
  REMOTE_ROOT,
  dirs,
  removeDirs,
  git,
  stub,
  read,
} from "./ci-remote-fixture.ts";
import { FILE_TIMES_ENV, STALL_MARK, stallLines } from "./test-shards.ts";

afterEach(removeDirs);
afterAll(() => {
  for (const { dir } of commits.values())
    rmSync(dir, { recursive: true, force: true });
});

// --- remote half --------------------------------------------------------

// A port nothing listens on, by construction, for the script's Postgres-port
// check: port 9 is below the ephemeral range, so no port-0 listener in the
// suite can get it, and below 1024, so a non-root test cannot bind it. A freed
// ephemeral port is not closed: another listener can take it before the
// script checks it (task f5c01a27).
const CLOSED_PORT = 9;

const GIB_IN_KB = 1024 ** 2;

/** How a TCP connect to 127.0.0.1:<port> ends: an error code, or neither. */
function connectOutcome(port: number): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect({ port, host: "127.0.0.1" });
    const done = (outcome: string) => {
      socket.destroy();
      resolve(outcome);
    };
    socket.setTimeout(1000, () => done("timeout"));
    socket.on("connect", () => done("answered"));
    socket.on("error", (err: NodeJS.ErrnoException) =>
      done(err.code ?? String(err)),
    );
  });
}

type Commit = { dir: string; bare: string; sha: string };
const commits = new Map<string, Commit>();

/** The commit under test, for one bun pin, and a bare repo with no ref. */
function commitUnderTest(pin: string): Commit {
  const known = commits.get(pin);
  if (known) return known;
  const dir = mkdtempSync(join(tmpdir(), "isomux-ci-remote-commit-"));
  const [src, bare] = [join(dir, "src"), join(dir, "repo.git")];
  // No template: each case copies the repo, and needs no sample hooks.
  git(dir, "init", "-q", "--template=", "-b", "main", src);
  git(src, "config", "user.email", "probe@probe");
  git(src, "config", "user.name", "Probe");
  writeFileSync(
    join(src, "package.json"),
    JSON.stringify({ packageManager: `bun@${pin}` }),
  );
  mkdirSync(join(src, "server"));
  writeFileSync(join(src, "server", "a.test.ts"), "// a\n");
  // The gate runs its tests through the commit's own runner.
  mkdirSync(join(src, "scripts"));
  for (const file of ["scripts/gate-bun-test.ts", "scripts/test-shards.ts"])
    copyFileSync(join(import.meta.dir, "..", file), join(src, file));
  git(src, "add", ".");
  git(src, "commit", "-qm", "commit under test");
  const sha = git(src, "rev-parse", "HEAD");
  git(dir, "init", "-q", "--template=", "--bare", bare);
  git(src, "push", "-q", bare, `${sha}:refs/seed/one`);
  git(bare, "update-ref", "-d", "refs/seed/one");
  const commit = { dir, bare, sha };
  commits.set(pin, commit);
  return commit;
}

type Remote = {
  home: string;
  root: string;
  sha: string;
  /** Runs the remote half for one run id. */
  run(id: string): { status: number | null; out: string; stderr: string };
  /** One line per bun call inside the sandbox. */
  bunCalls(): string[];
  /** The directory each bun call ran in, in call order. */
  bunDirs(): string[];
  /** Microsecond timestamps of the bun calls, in call order. */
  bunTimes(): bigint[];
  /**
   * The TMPDIR of each bun call that could write a file there, in call
   * order: [call, TMPDIR].
   */
  bunTmpdirs(): [string, string][];
  /** The data directory each initdb call created. */
  pgDataDirs(): string[];
  /**
   * Runs the gate half for one run id, with its test arguments and the
   * flags that go before them (--web).
   */
  gate(
    id: string,
    args: string[],
    flags?: string[],
  ): { status: number | null; out: string };
  /**
   * The same, without waiting: for runs that overlap. The output so far is in
   * gateOut(id).
   */
  gateAsync(
    id: string,
    args: string[],
    flags?: string[],
    /**
     * The caller reads one line and is gone, as after a dropped ssh. The file
     * gate-<id>.left shows that nobody reads the gate's output any more.
     */
    leaves?: boolean,
  ): Promise<{ status: number; out: string }>;
  gateOut(id: string): string;
  /** The fixture directory: block-tsc and unblock live here. */
  dir: string;
  systemctlCalls(): string[];
  /** The least available memory with which the third gate starts, in kB. */
  minAvailableKb: number;
  /**
   * Sets the available memory the script reads, in kB; null leaves nothing to
   * read. A new fixture has plenty.
   */
  setAvailable(kb: number | null): void;
  /** Docker's resources by kind ("containers/<name>") and their labels. */
  docker: string;
};

/**
 * The remote half against a remote home whose toolchain is stubs. `ci` is
 * the exit code of `bun run ci`; `docker` and `pg` fail the Docker check or
 * the Postgres start; `pin` is the bun version the commit names.
 */
async function remote(opts: {
  ci?: number;
  docker?: number;
  pg?: number;
  pin?: string;
  scopeStuck?: boolean;
  /** bun calls ("run typecheck", "run build:ui", ...) that exit 1. */
  fail?: readonly string[];
  /** `bun run shellcheck` exits 2: it could not check, as with no download. */
  shellcheckBroken?: boolean;
  /**
   * bun calls that die by SIGKILL, as `bun run` does when the OOM killer
   * stops its child: bun re-raises the child's signal on itself.
   */
  killed?: readonly string[];
  /** This bun call kills its process group: timeout and the gate's shell. */
  killsGroup?: string;
  /**
   * The clock of the process that waits for the gate's `bun test` jumps 2.5 s
   * while the tests run, as after a pause of the box. The file "stalled" shows
   * it. It needs realRunner.
   */
  stall?: boolean;
  /**
   * The gate's test runner (gate-bun-test.ts) runs for real. By default the
   * stub takes its call as the `bun test` that the runner would start.
   */
  realRunner?: boolean;
  /** `bun run typecheck` writes this to stderr and exits with this code. */
  tsc?: { stderr: string; exit: number };
  /** Replaces the script's GATE_NOTE_EVERY (seconds). */
  noteEvery?: number;
  /** Replaces the script's GATE_RUN_LIMIT (a timeout(1) duration). */
  runLimit?: string;
  /**
   * The control-plane step's sandbox: "stub" (the default) runs the command
   * in place, "refused" ends before it, and "real" is the host's bwrap.
   */
  bwrap?: "stub" | "refused" | "real";
  /** Postgres dies while the control-plane tests run. */
  pgDies?: boolean;
  /** Postgres logs that its disk is full, and lives on. */
  pgFull?: boolean;
  /** The control-plane tests leave a process behind. */
  leak?: boolean;
  /** pg_ctl writes this many lines to its -l log; by default it writes none. */
  pgLogLines?: number;
  /**
   * `bun run ci` leaves the file of its test times empty. By default it and
   * the gate's test steps write there, as the test preload does.
   */
  noTimes?: boolean;
  /** `bun run ci` sleeps this long (a sleep(1) argument) before it exits. */
  ciSleep?: string;
  /**
   * `bun run ci` leaves Docker resources labelled with its SMOKE_DOCKER_LABEL,
   * as an install smoke stage killed before run.sh's cleanup does.
   */
  ciLeavesSmoke?: boolean;
  /**
   * The Cedar CLI is not installed yet and `cargo install` exits with this
   * code (the policy proofs stage, task 00d83732).
   */
  cedarBuild?: number;
}): Promise<Remote> {
  const dir = mkdtempSync(join(tmpdir(), "isomux-ci-remote-half-"));
  dirs.push(dir);
  const home = join(dir, "home");
  const root = join(home, REMOTE_ROOT);
  const tools = join(root, "toolchain");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  // The toolchain versions come from the script, so a bump edits the script only.
  const text = readFileSync(SCRIPT, "utf8");
  const pinOf = (name: string) => {
    const m = new RegExp(`^${name}=(\\S+)$`, "m").exec(text);
    if (!m) throw new Error(`ci-remote.sh has no ${name}`);
    return m[1];
  };
  const bunVersion = pinOf("BUN_VERSION");

  const { bare: seed, sha } = commitUnderTest(opts.pin ?? bunVersion);
  const bare = join(root, "repo.git");
  cpSync(seed, bare, { recursive: true });
  // What the local half's push leaves. Renamed into place from outside refs/:
  // another gate can read the refs now.
  const writeRef = (ref: string) => {
    const path = join(bare, ref);
    const ready = join(bare, `new-ref-${ref.replaceAll("/", "-")}`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(ready, `${sha}\n`);
    renameSync(ready, path);
  };

  const nodeBin = join(tools, `node-${pinOf("NODE_VERSION")}-linux-x64`, "bin");
  const bunDir = join(tools, `bun-${bunVersion}`);
  const pgBin = join(
    tools,
    `pg-${pinOf("PG_VERSION")}/node_modules/@embedded-postgres/linux-x64/native/bin`,
  );
  for (const d of [nodeBin, bunDir, pgBin]) mkdirSync(d, { recursive: true });
  stub(join(nodeBin, "node"), "exit 0");
  // The steps run at the lowest priority. On a busy box that is most of a
  // test's time (4.6 of 5.0 s, task c009736a), so they keep the test's own.
  stub(
    join(nodeBin, "nice"),
    '[[ $1 == -n ]] || { echo "fixture: nice $*" >&2; exit 99; }; shift 2; exec "$@"',
  );
  // First on the steps' PATH: a stub that reaches for ps fails.
  stub(
    join(nodeBin, "ps"),
    'echo "fixture: ps reads every process on the box; read /proc" >&2; exit 1',
  );
  const caddyBin = join(tools, `caddy-${pinOf("CADDY_VERSION")}`, "bin");
  mkdirSync(caddyBin, { recursive: true });
  stub(join(caddyBin, "caddy"), "exit 0");
  // The policy proofs' tools: installed, or the Cedar CLI's build fails.
  const cvc5Bin = join(tools, `cvc5-${pinOf("CVC5_VERSION")}`, "bin");
  const cedarBin = join(tools, `cedar-${pinOf("CEDAR_VERSION")}`, "bin");
  mkdirSync(cvc5Bin, { recursive: true });
  stub(join(cvc5Bin, "cvc5"), "exit 0");
  if (opts.cedarBuild === undefined) {
    mkdirSync(cedarBin, { recursive: true });
    stub(join(cedarBin, "cedar"), "exit 0");
  } else
    stub(
      join(bin, "cargo"),
      `echo "$*" >> "${dir}/cargo.log"; exit ${opts.cedarBuild}`,
    );
  // Docker keeps its containers, volumes and images as files under
  // docker/<kind>/<name>, each holding the resource's labels, one per line.
  const dockerState = join(dir, "docker");
  for (const kind of ["containers", "volumes", "images"])
    mkdirSync(join(dockerState, kind), { recursive: true });
  const docker = `echo "$*" >> "${dir}/docker.log"
state="${dockerState}"
[[ $1 == version || "$1 $2" == "compose version" ]] && exit ${opts.docker ?? 0}
kind=""; action=""
case "$1 $2" in
  "ps "*|"container ls"|"container list"|"container ps") kind=containers; action=ls ;;
  "volume ls"|"volume list") kind=volumes; action=ls ;;
  "image ls"|"image list"|"images "*|"images") kind=images; action=ls ;;
  "rm "*|"container rm") kind=containers; action=rm ;;
  "volume rm") kind=volumes; action=rm ;;
  "image rm"|"rmi "*) kind=images; action=rm ;;
  "container prune") kind=containers; action=prune ;;
  "volume prune") kind=volumes; action=prune ;;
  "image prune") kind=images; action=prune ;;
esac
[[ -n $action ]] || exit 0
[[ $1 == ps || $1 == rm || $1 == rmi || $1 == images ]] && shift || shift 2
filters=(); names=()
while (($#)); do
  case $1 in
    --filter|-f) [[ $action == prune && $1 == -f ]] && { shift; continue; }; filters+=("$2"); shift 2 ;;
    --filter=*) filters+=("\${1#--filter=}"); shift ;;
    --format) shift 2 ;;
    -*) shift ;;
    *) names+=("$1"); shift ;;
  esac
done
matches() {
  local file=$1 f want
  for f in "\${filters[@]}"; do
    [[ $f == label=* ]] || continue
    want=\${f#label=}
    grep -qxF -- "$want" "$file" || grep -q -- "^$want=" "$file" || return 1
  done
}
case $action in
  ls) for file in "$state/$kind"/*; do [[ -e $file ]] && matches "$file" && basename "$file"; done; exit 0 ;;
  rm) for n in "\${names[@]}"; do rm -f "$state/$kind/$n"; done; exit 0 ;;
  prune) ((\${#filters[@]})) || exit 0
    for file in "$state/$kind"/*; do [[ -e $file ]] && matches "$file" && rm -f "$file"; done; exit 0 ;;
esac`;
  stub(join(nodeBin, "docker"), docker);
  stub(join(bin, "docker"), docker);
  // Moves the monotonic clock of the process that preloads it, once the tests
  // run: its next timer tick reads a gap, as after a pause of the box.
  const testStarted = join(dir, "test-started");
  const stalled = join(dir, "stalled");
  const preload = join(dir, "stall.ts");
  writeFileSync(
    preload,
    `import { existsSync, writeFileSync } from "node:fs";
const now = performance.now.bind(performance);
let jump = 0;
performance.now = () => now() + jump;
const poll = setInterval(() => {
  if (!existsSync(${JSON.stringify(testStarted)})) return;
  clearInterval(poll);
  jump = 2_500;
  writeFileSync(${JSON.stringify(stalled)}, "");
}, 20).unref();
`,
  );
  stub(
    join(bunDir, "bun"),
    `[[ $1 == --version ]] && { echo ${bunVersion}; exit 0; }
# The bun test that the real runner starts is this stub too.
if [[ $1 == scripts/gate-bun-test.ts ]]; then
  ${
    opts.realRunner
      ? `exec "${process.execPath}" ${opts.stall ? `--preload "${preload}" ` : ""}"$@"`
      : 'shift; set -- test "$@"'
  }
fi
echo "$* $PWD" >> "${dir}/bun.log"
if [[ $1 == scripts/test-cost.ts ]]; then
  printf '%s\\n' "$@" > "${dir}/cost-args"
  cp "$3" "${dir}/cost-run-times"
  echo "the cost line"
  exit 1
fi
if [[ $* == "run ci" || $1 == test ]] && [[ -n \${${FILE_TIMES_ENV}:-} ]]; then
  ${opts.noTimes ? `: >> "$${FILE_TIMES_ENV}"` : `echo "file time $* [1.00s]" >> "$${FILE_TIMES_ENV}"`}
fi
echo "\${EPOCHREALTIME//[.,]/}" >> "${dir}/bun-times"
# A suite writes temp files; record only a TMPDIR that took one.
: > "$TMPDIR/bun-was-here" && echo "$*|$TMPDIR" >> "${dir}/bun-tmpdirs"
# What CI is told to label its smoke resources with, and any labelled
# resource that is already there when CI starts.
# The Caddy of the tests, for CI and for a gate's test step.
[[ $* != "run ci" && $1 != test ]] ||
  printf '%s\n' "\${CADDY_REQUIRED-<unset>}" "$(command -v caddy)" > "${dir}/test-caddy"
if [[ $* == "run ci" ]]; then
  printf '%s' "\${SMOKE_DOCKER_LABEL-<unset>}" > "${dir}/ci-smoke-label"
  printf '%s\n' "\${POLICY_PROOFS_REQUIRED-<unset>}" "$(command -v cedar)" "$(command -v cvc5)" > "${dir}/ci-proof-tools"
  if [[ -n \${SMOKE_DOCKER_LABEL:-} ]]; then
    for file in "${dockerState}"/*/*; do
      [[ -e $file ]] && grep -qxF -- "$SMOKE_DOCKER_LABEL" "$file" && echo "$file" >> "${dir}/ci-saw-smoke"
    done
  fi
  ${
    opts.ciLeavesSmoke
      ? `for r in containers/isomux-smoke-installer-left volumes/isomux-smoke-installer-left-data images/isomux-smoke-installer-left-box; do
    printf '%s\\n' "$SMOKE_DOCKER_LABEL" > "${dockerState}/$r"
  done`
      : ":"
  }
fi
# Where the pinned ShellCheck is kept.
[[ $* == "run shellcheck" || $* == "run ci" ]] && printf '%s' "\${ISOMUX_SHELLCHECK_DIR-<unset>}" > "${dir}/shellcheck-dir"
[[ $* == "run ci" ]] && { ${opts.ciSleep ? `sleep ${opts.ciSleep}; ` : ""}echo "ci output"; exit ${opts.ci ?? 0}; }
[[ $* == "run typecheck" && -e "${dir}/tsc-stderr" ]] && cat "${dir}/tsc-stderr" >&2
# With block-tsc, tsc waits for unblock (at most 20 s).
if [[ $* == "run typecheck" && -e "${dir}/block-tsc" ]]; then
  for _ in {1..400}; do [[ -e "${dir}/unblock" ]] && break; sleep 0.05; done
fi
${
  opts.stall
    ? `# The tests outlast the stall (they wait at most 10 s for it).
if [[ $1 == test ]]; then
  : > "${testStarted}"
  for _ in {1..200}; do [[ -e "${stalled}" ]] && break; sleep 0.05; done
fi`
    : ""
}
if [[ $* == "test ./control-plane/"* ]]; then
  # The server the tests use runs, and its data is in this step's TMPDIR.
  for pid in "$TMPDIR"/*/postmaster.pid; do
    read -r server < "$pid" && [[ -d /proc/$server ]] && echo "$*" >> "${dir}/pg-was-up"
  done
  ${opts.pgDies ? `touch "${dir}/pg-die"; sleep 0.3` : ":"}
  ${
    opts.leak
      ? `readlink /proc/self/ns/net > "${dir}/cp-net"
  df -B1 --output=size "$TMPDIR" | tail -n1 > "${dir}/cp-tmp-size"
  (while [[ -d "${dir}" ]]; do touch "${dir}/leak-beat"; sleep 0.05; done) </dev/null >/dev/null 2>&1 &`
      : ":"
  }
fi
if [[ $* == "run ci:web" ]]; then
  ${
    opts.leak
      ? `df -B1 --output=size "$TMPDIR" | tail -n1 > "${dir}/web-tmp-size"
  rm -f "${dir}/leak-beat"; sleep 0.3
  [[ -e "${dir}/leak-beat" ]] && touch "${dir}/leaked"`
      : ":"
  }
  compgen -G "$TMPDIR/*/postmaster.pid" > "${dir}/web-saw-pg"
fi
${opts.shellcheckBroken ? '[[ $* == "run shellcheck" ]] && exit 2' : ""}
${(opts.fail ?? []).map((c) => `[[ $* == "${c}" ]] && exit 1`).join("\n")}
${(opts.killed ?? []).map((c) => `[[ $* == "${c}" ]] && kill -KILL $$`).join("\n")}
${
  opts.killsGroup
    ? `if [[ $* == "${opts.killsGroup}" ]]; then
  # Only timeout's own group: the test runner's must survive. Builtins read
  # only these two processes' /proc files; ps reads every process on the box.
  read -r stat </proc/$$/stat
  read -r _ _ pg _ <<<"\${stat##*) }"
  read -r comm </proc/$pg/comm
  [[ $comm == timeout ]] || { echo "fixture: the step is not in timeout's process group" >&2; exit 99; }
  kill -KILL -- "-$pg"
fi`
    : ""
}
${opts.tsc ? `[[ $* == "run typecheck" ]] && exit ${opts.tsc.exit}` : ""}
exit 0`,
  );
  if (opts.tsc) writeFileSync(join(dir, "tsc-stderr"), `${opts.tsc.stderr}\n`);
  // initdb creates its -D directory, as the real one does.
  stub(
    join(pgBin, "initdb"),
    `while (($#)); do [[ $1 == -D ]] && mkdir -p "$2" && touch "$2/PG_VERSION" && echo "$2" >> "${dir}/pg-datadirs"; shift; done
exit 0`,
  );
  stub(join(pgBin, "postgres"), "cat >/dev/null; exit 0");
  // pg_ctl start leaves a server that runs until it is stopped, its data
  // directory goes, or the file pg-die appears. As the real one, a server that
  // died leaves its postmaster.pid, and `pg_ctl status` tells it from a live one.
  stub(
    join(pgBin, "pg_ctl"),
    `action="" data="" log=""
while (($#)); do
  case $1 in
    -D) data=$2; shift ;;
    -l) log=$2; shift ;;
    -o | -m | -t) shift ;;
    start | stop | status) action=$1 ;;
  esac
  shift
done
echo "$action" >> "${dir}/pg-ctl.log"
alive() { local pid; [[ -e $data/postmaster.pid ]] && read -r pid < "$data/postmaster.pid" && [[ -d /proc/$pid ]]; }
case $action in
  start)
    ${opts.pgLogLines ? `printf 'pg log line %d\\n' {1..${opts.pgLogLines}} | tee "${dir}/pg-log-written" >"$log"` : ":"}
    ${opts.pgFull ? `echo "PANIC:  could not write: No space left on device" >>"$log"` : ":"}
    ((${opts.pg ?? 0})) && exit ${opts.pg ?? 0}
    (
      exec 7>&- 8>&- 9>&-
      for _ in {1..600}; do
        [[ -e $data/PG_VERSION && ! -e $data/stopped && ! -e "${dir}/pg-die" ]] || break
        sleep 0.05
      done
    ) </dev/null >/dev/null 2>&1 &
    echo $! > "$data/postmaster.pid"
    ;;
  stop)
    alive || exit 1
    : > "$data/stopped"
    for _ in {1..100}; do alive || break; sleep 0.05; done
    rm -f "$data/postmaster.pid"
    ;;
  status) alive || exit 3 ;;
esac
exit 0`,
  );
  // Isolated sessions cannot nest a sandbox, so the stub runs what follows --.
  if (opts.bwrap !== "real")
    stub(
      join(nodeBin, "bwrap"),
      opts.bwrap === "refused"
        ? 'echo "bwrap: setting up uid map: Permission denied" >&2; exit 1'
        : 'while [[ $1 != -- ]]; do shift; done; shift; exec "$@"',
    );
  // systemd: the scope runs its command in place; is-active answers for the
  // scope this test leaves running, or for none.
  stub(
    join(bin, "systemd-run"),
    'while [[ $1 != -- ]]; do shift; done; shift; exec "$@"',
  );
  stub(
    join(bin, "systemctl"),
    `echo "$*" >> "${dir}/systemctl.log"
[[ $2 == is-active ]] && exit ${opts.scopeStuck ? 0 : 3}
exit 0`,
  );
  // clear_dir gives up after a count of polls, not a time: skip its sleeps.
  if (opts.scopeStuck) stub(join(bin, "sleep"), "exit 0");

  // The suite's Postgres port is busy on a dev box; the check needs a closed
  // one. The script reads any failed connect as free, so require a refusal,
  // which a filtered port does not give.
  const refused = await connectOutcome(CLOSED_PORT);
  expect({ closedPort: CLOSED_PORT, refused }).toEqual({
    closedPort: CLOSED_PORT,
    refused: "ECONNREFUSED",
  });
  let patched = text.replace(/^PG_PORT=5433$/m, `PG_PORT=${CLOSED_PORT}`);
  expect(patched).not.toBe(text);
  for (const [name, value] of [
    ["GATE_NOTE_EVERY", opts.noteEvery],
    ["GATE_RUN_LIMIT", opts.runLimit],
    // No case waits for the real length of these two.
    ["GATE_POLL_EVERY", 0.05],
    ["GATE_WRITE_GAP", 0.05],
  ] as const) {
    if (value === undefined) continue;
    const before = patched;
    patched = patched.replace(
      new RegExp(`^${name}=\\S+$`, "m"),
      `${name}=${value}`,
    );
    if (patched === before) throw new Error(`ci-remote.sh has no ${name}=`);
  }
  // The memory of the box that runs this test must not decide it.
  const meminfo = join(dir, "meminfo");
  const setAvailable = (kb: number | null) => {
    if (kb === null) return rmSync(meminfo);
    // Renamed into place: a poll never reads a half-written file.
    writeFileSync(
      `${meminfo}.new`,
      `MemTotal:       99999999 kB\nMemFree:            1024 kB\nMemAvailable:   ${kb} kB\nBuffers:            1024 kB\n`,
    );
    renameSync(`${meminfo}.new`, meminfo);
  };
  setAvailable(64 * GIB_IN_KB);
  patched = patched.replaceAll("/proc/meminfo", meminfo);
  const script = join(dir, "ci-remote.sh");
  writeFileSync(script, patched);

  // TMPDIR keeps anything that ignores the script's own temp paths in the
  // fixture.
  mkdirSync(join(dir, "tmp"));
  const remoteEnv = {
    PATH: `${bin}:/usr/local/bin:/usr/bin:/bin`,
    HOME: home,
    USER: process.env.USER ?? "probe",
    TMPDIR: join(dir, "tmp"),
  };

  return {
    home,
    root,
    sha,
    run(id) {
      // The script's own cleanup removes this; a test whose cleanup is meant
      // to fail must not leave it behind.
      dirs.push(`/dev/shm/icr-${id.split("-")[1]}`);
      writeRef(`refs/ci/${id}`);
      const r = spawnSync("bash", ["-s", "--", "--remote", sha, id], {
        cwd: home,
        input: readFileSync(script),
        env: {
          PATH: `${bin}:/usr/local/bin:/usr/bin:/bin`,
          HOME: home,
          USER: process.env.USER ?? "probe",
        },
        encoding: "utf8",
        timeout: 30_000,
      });
      return {
        status: r.status,
        out: `${r.stdout}\n${r.stderr}`,
        stderr: r.stderr,
      };
    },
    bunCalls: () =>
      read(join(dir, "bun.log"))
        .split("\n")
        .filter(Boolean)
        .map((line) => line.split(" /")[0]),
    bunDirs: () =>
      read(join(dir, "bun.log"))
        .split("\n")
        .filter(Boolean)
        .map((line) => line.slice(line.indexOf(" /") + 1)),
    bunTimes: () =>
      read(join(dir, "bun-times"))
        .split("\n")
        .filter(Boolean)
        .map((t) => BigInt(t)),
    bunTmpdirs: () =>
      read(join(dir, "bun-tmpdirs"))
        .split("\n")
        .filter(Boolean)
        .map((line) => line.split("|") as [string, string]),
    pgDataDirs: () =>
      read(join(dir, "pg-datadirs")).split("\n").filter(Boolean),
    gate(id, args, flags = []) {
      dirs.push(`/dev/shm/igr-${id.split("-")[1]}`);
      writeRef(`refs/gate/${id}`);
      const r = spawnSync(
        "bash",
        [
          "-c",
          'exec bash "$@" 2>&1',
          "_",
          "-s",
          "--",
          "--remote-gate",
          sha,
          id,
          ...flags,
          "--",
          ...args,
        ],
        {
          cwd: home,
          input: readFileSync(script),
          env: remoteEnv,
          encoding: "utf8",
          timeout: 30_000,
        },
      );
      return { status: r.status, out: r.stdout };
    },
    async gateAsync(id, args, flags = [], leaves = false) {
      dirs.push(`/dev/shm/igr-${id.split("-")[1]}`);
      writeRef(`refs/gate/${id}`);
      const proc = Bun.spawn(
        [
          "bash",
          "-c",
          leaves
            ? `bash "$@" 2>&1 | { head -n1 >"${dir}/gate-${id}.out"; exec <&-; : >"${dir}/gate-${id}.left"; }; exit "\${PIPESTATUS[0]}"`
            : `exec bash "$@" >"${dir}/gate-${id}.out" 2>&1`,
          "_",
          "-s",
          "--",
          "--remote-gate",
          sha,
          id,
          ...flags,
          "--",
          ...args,
        ],
        {
          cwd: home,
          stdin: readFileSync(script),
          env: remoteEnv,
        },
      );
      const timer = setTimeout(() => proc.kill(), 30_000);
      const status = await proc.exited;
      clearTimeout(timer);
      return { status, out: read(join(dir, `gate-${id}.out`)) };
    },
    gateOut: (id) => read(join(dir, `gate-${id}.out`)),
    dir,
    systemctlCalls: () =>
      read(join(dir, "systemctl.log")).split("\n").filter(Boolean),
    get minAvailableKb() {
      return Number(pinOf("GATE_MIN_AVAILABLE_GIB")) * GIB_IN_KB;
    },
    setAvailable,
    docker: dockerState,
  };
}

function runId(): string {
  return `20261006T000000Z-${Math.random().toString(16).slice(2, 10).padEnd(8, "0")}`;
}

/** The test times of an earlier green CI run. */
const OLD_TIMES = "file time server/old.test.ts [9.00s]\n";

/** The pinned ShellCheck outlives the run: no run downloads it again. */
function expectSharedShellcheck(r: Remote): void {
  const dir = read(join(r.dir, "shellcheck-dir"));
  expect(dir).toStartWith(`${r.root}/`);
  expect(dir).not.toMatch(/\/(gate-)?runs\//);
}

/** The tests of the office-down page get the pinned Caddy, and fail with none. */
function expectPinnedCaddy(r: Remote): void {
  const [required, caddy] = read(join(r.dir, "test-caddy")).split("\n");
  expect(required).toBe("1");
  expect(caddy).toStartWith(join(r.root, "toolchain", "caddy-"));
}

describe("ci-remote, the remote half", () => {
  /**
   * The suite's temp files and the database are most of a run's writes: they
   * stay in memory, off the remote's disk, and go with the run.
   */
  function expectInMemory(r: Remote): void {
    const tmp = r
      .bunTmpdirs()
      .filter(([call]) => call === "run ci")
      .map(([, t]) => t);
    const pg = r.pgDataDirs();
    // bun run ci wrote to its TMPDIR, and initdb created its directory.
    expect({ tmp: tmp.length, pg: pg.length }).toEqual({ tmp: 1, pg: 1 });
    expect([...tmp, ...pg].filter((d) => !d.startsWith("/dev/shm/"))).toEqual(
      [],
    );
    expect([...tmp, ...pg].filter((d) => existsSync(d))).toEqual([]);
  }

  /** Each line of /proc/loadavg ("0.52 0.58 0.59 1/467 12345") and of pg.log. */
  const boxReport = (out: string) => ({
    loadavg: out.match(/\d+\.\d+ \d+\.\d+ \d+\.\d+ \d+\/\d+ \d+/g) ?? [],
    pgLines: out.match(/^pg log line \d+$/gm) ?? [],
  });

  /**
   * A red run on a loaded remote must say whether the box stalled: the load
   * and pressure before and after the run, and the end of the Postgres log,
   * which the run's cleanup deletes.
   */
  function expectBoxReport(out: string): void {
    const { loadavg, pgLines } = boxReport(out);
    expect(loadavg.length, out).toBe(2);
    // The end of the log, bounded: never the whole file.
    expect(pgLines).toContain("pg log line 1000");
    expect(pgLines).not.toContain("pg log line 1");
    // Whole pressure lines (total= included) in both snapshots, when the
    // kernel has them; this box's kernel decides which branch runs.
    const io = out.match(/\bio\b.*\bavg10=.*\btotal=\d+/g) ?? [];
    expect(io.length, out).toBe(existsSync("/proc/pressure/io") ? 4 : 0);
  }

  it("exits 0 for a green run, leaves only its cache and reports no load", async () => {
    const r = await remote({ ci: 0, pgLogLines: 1000 });
    writeFileSync(join(r.root, "file-times"), OLD_TIMES);
    const id = runId();
    const res = r.run(id);
    expect(res.status, res.out).toBe(0);
    // The gate compares a diff's tests with the times of this run.
    expect(read(join(r.root, "file-times"))).toBe("file time run ci [1.00s]\n");
    expect(res.out).toContain("ci output");
    expect(r.bunCalls()).toEqual([
      "install --frozen-lockfile",
      "install --cwd control-plane/web --frozen-lockfile",
      "run ci",
    ]);
    expect(readdirSync(join(r.root, "runs"))).toEqual([]);
    expect(existsSync(`/dev/shm/icr-${id.split("-")[1]}`)).toBe(false);
    const bare = join(r.root, "repo.git");
    expect(git(bare, "for-each-ref", "--format=%(refname)")).toBe(
      "refs/ci-base",
    );
    expectInMemory(r);
    // Postgres wrote a log, and a green run does not show it.
    expect(read(join(r.dir, "pg-log-written"))).toContain("pg log line 1000");
    expect(boxReport(res.out)).toEqual({ loadavg: [], pgLines: [] });
    // The policy proofs stage fails, not skips, on the remote: CI gets the
    // pinned tools on PATH and POLICY_PROOFS_REQUIRED=1 (task 00d83732).
    const [required, cedar, cvc5] = read(join(r.dir, "ci-proof-tools")).split(
      "\n",
    );
    expect(required).toBe("1");
    expect(cedar!.startsWith(join(r.root, "toolchain", "cedar-"))).toBe(true);
    expect(cvc5!.startsWith(join(r.root, "toolchain", "cvc5-"))).toBe(true);
    expectPinnedCaddy(r);
    expectSharedShellcheck(r);
  });

  // 3 from CI is red, not "no verdict"; 124 is red and names the time limit.
  it.each([3, 124])(
    "exits 1 and reports the load when bun run ci ran and exited %d",
    async (code) => {
      const r = await remote({ ci: code, pgLogLines: 1000 });
      writeFileSync(join(r.root, "file-times"), OLD_TIMES);
      const res = r.run(runId());
      expect(res.status, res.out).toBe(1);
      expect(read(join(r.root, "file-times"))).toBe(OLD_TIMES);
      const limit = /^RUN_LIMIT=(\S+)$/m.exec(readFileSync(SCRIPT, "utf8"));
      expect(limit).not.toBeNull();
      expect(res.out.includes(limit![1]!)).toBe(code === 124);
      expectBoxReport(res.out);
    },
    30_000,
  );

  // As for a commit that is too old to write the times.
  it("keeps the last test times when a green run wrote none", async () => {
    const r = await remote({ ci: 0, noTimes: true });
    writeFileSync(join(r.root, "file-times"), OLD_TIMES);
    const res = r.run(runId());
    expect(res.status, res.out).toBe(0);
    expect(read(join(r.root, "file-times"))).toBe(OLD_TIMES);
  });

  // A green: a failed cleanup, or test times that it cannot keep, must turn it
  // neither red nor into no verdict.
  it("keeps a green verdict when its cleanup fails, and says so", async () => {
    const r = await remote({ ci: 0, scopeStuck: true });
    stub(join(r.dir, "bin", "mv"), 'echo "mv $*" >> "${0%/*}/mv.log"; exit 1');
    writeFileSync(join(r.root, "file-times"), OLD_TIMES);
    const id = runId();
    const run = join(r.root, "runs", id);
    const res = r.run(id);
    // CI ran, and its processes outlived the cleanup.
    expect(r.bunCalls()).toContain("run ci");
    expect(existsSync(run)).toBe(true);
    expect(existsSync(`/dev/shm/icr-${id.split("-")[1]}`)).toBe(true);
    expect(res.stderr).toContain(run);
    expect(res.status, res.out).toBe(0);
    expect(read(join(r.dir, "bin", "mv.log"))).toContain("file-times");
    expect(read(join(r.root, "file-times"))).toBe(OLD_TIMES);
  }, 30_000);

  it.each([
    ["Docker is not running", { docker: 1 }],
    ["Postgres does not start", { pg: 1 }],
    ["the commit pins another bun", { pin: "1.3.12" }],
    ["the Cedar CLI does not build", { cedarBuild: 1 }],
  ])("exits 3 without running CI when %s", async (_, opts) => {
    const r = await remote(opts);
    const res = r.run(runId());
    expect(res.status, res.out).toBe(3);
    expect(r.bunCalls()).not.toContain("run ci");
    expect(readdirSync(join(r.root, "runs"))).toEqual([]);
  });

  // Task d5249443: CI's install smoke stage runs a systemd box in Docker. The
  // box belongs to the Docker daemon, so a CI run killed before run.sh's own
  // cleanup (the stage ceiling, RUN_LIMIT, a lost ssh session) leaves it
  // running. The remote half removes what carries CI's label, and never what
  // a run started by hand on the same machine made.
  describe("the install smoke's Docker resources", () => {
    const resources = (r: Remote) =>
      ["containers", "volumes", "images"]
        .flatMap((kind) =>
          readdirSync(join(r.docker, kind)).map((name) => `${kind}/${name}`),
        )
        .sort();
    const seed = (r: Remote, resource: string, label: string) =>
      writeFileSync(join(r.docker, resource), label ? `${label}\n` : "");
    // The label CI was given, which a first run reads back.
    const ciLabel = (r: Remote) => read(join(r.dir, "ci-smoke-label"));
    const hand = [
      "containers/isomux-smoke-installer-hand",
      "images/isomux-smoke-installer-hand-box",
      "volumes/isomux-smoke-container-hand-data",
    ];

    it("removes what a red run's own CI left, keeps a run by hand, and reports the load before and after", async () => {
      const r = await remote({
        ci: 1,
        ciLeavesSmoke: true,
        pgLogLines: 1000,
        ciSleep: "1.1",
      });
      for (const resource of hand) seed(r, resource, "");
      seed(r, "containers/isomux-smoke-other", "other.label=1");
      const res = r.run(runId());
      expect(res.status, res.out).toBe(1);
      expect(ciLabel(r)).not.toBe("<unset>");
      expect(ciLabel(r)).not.toBe("");
      expect(resources(r)).toEqual(
        [...hand, "containers/isomux-smoke-other"].sort(),
      );
      expectInMemory(r);
      expectBoxReport(res.out);
      // The start snapshot is taken before bun run ci, the end one after it.
      const stamps = res.out.match(/\b\d\d:\d\d:\d\d\b/g) ?? [];
      expect(stamps.length, res.out).toBe(2);
      // ciSleep puts more than a second between them, and the end stamp of
      // a run that crosses midnight wraps.
      expect(stamps[0]! < stamps[1]! || stamps[1]! < "00:00:02").toBe(true);
    }, 30_000);

    it("removes what a killed run left before CI starts", async () => {
      const r = await remote({ ci: 0 });
      const first = r.run(runId());
      expect(first.status, first.out).toBe(0);
      const label = ciLabel(r);
      expect(label).not.toBe("<unset>");
      expect(label).not.toBe("");
      for (const resource of [
        "containers/isomux-smoke-installer-dead",
        "volumes/isomux-smoke-installer-dead-data",
        "images/isomux-smoke-installer-dead-box",
      ])
        seed(r, resource, label);
      for (const resource of hand) seed(r, resource, "");
      // Its directories: it was killed before its own cleanup.
      const stale = runId();
      const staleTmp = `/dev/shm/icr-${stale.split("-")[1]}`;
      mkdirSync(join(r.root, "runs", stale, "src"), { recursive: true });
      mkdirSync(staleTmp);
      dirs.push(staleTmp);

      const res = r.run(runId());
      expect(res.status, res.out).toBe(0);
      expect(readdirSync(join(r.root, "runs"))).toEqual([]);
      expect(existsSync(staleTmp)).toBe(false);
      // CI itself found none of them: the sweep ran before it, not only at
      // the end.
      expect(existsSync(join(r.dir, "ci-saw-smoke"))).toBe(false);
      expect(resources(r)).toEqual([...hand].sort());
    });
  });
});

// --- gate mode, remote half ---------------------------------------------------

const INSTALLS = [
  "install --frozen-lockfile",
  "install --cwd control-plane/web --frozen-lockfile",
];
const TSC = "run typecheck";
// Both builds take under a second, so every gate runs them.
const BUILDS = ["run build:ui", "run build:demo"];
const TEST = "test ./server/a.test.ts";
const CP_TEST = "test ./control-plane/store.test.ts";
const CP_DOM = "test ./control-plane/web/page.dom.test.tsx";
/** Flags that ask for every optional step, and what each step calls. */
const BASE = "0123456789abcdef0123456789abcdef01234567";
const ALL_FLAGS = [
  "--web",
  "--shell",
  ...["--base", BASE],
  ...["--cp", "control-plane/web/page.dom.test.tsx"],
  ...["--cp", "control-plane/store.test.ts"],
  ...["--lint", "server/a.ts"],
  ...["--lint", "ui/a b.tsx"],
];
const LINT = "run lint ./server/a.ts ./ui/a b.tsx";
const SHELLCHECK = "run shellcheck";
const ALL_STEPS = [
  TSC,
  LINT,
  SHELLCHECK,
  ...BUILDS,
  TEST,
  CP_TEST,
  CP_DOM,
  "run ci:web",
];
const TEST_STEPS = [TEST, CP_TEST, CP_DOM];
const COST = `scripts/test-cost.ts ${BASE}`;

async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 1000; i++) {
    if (cond()) return;
    await Bun.sleep(10);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const count = (lines: string[], line: string) =>
  lines.filter((l) => l === line).length;

/**
 * A process that holds the CI lock until unblock appears (at most 20 s).
 * Wrapped, because an async function would await the returned promise.
 */
async function holdCiLock(r: Remote): Promise<{ exited: Promise<number> }> {
  const held = join(r.dir, "lock-held");
  const proc = Bun.spawn([
    "flock",
    join(r.root, "lock"),
    "bash",
    "-c",
    `touch "${held}"; for _ in {1..400}; do [[ -e "${r.dir}/unblock" ]] && break; sleep 0.05; done; echo "\${EPOCHREALTIME//[.,]/}" > "${r.dir}/lock-released"`,
  ]);
  await until(() => existsSync(held), "the CI lock");
  return { exited: proc.exited };
}

/** Gates that hold every slot, or `n` of them, in tsc until unblock appears. */
async function fillSlots(
  r: Remote,
  n = 3,
): Promise<Promise<{ status: number; out: string }>[]> {
  writeFileSync(join(r.dir, "block-tsc"), "");
  const gates = Array.from({ length: n }, () => r.gateAsync(runId(), []));
  await until(() => count(r.bunCalls(), TSC) === n, `${n} gates in tsc`);
  return gates;
}

describe("ci-remote --remote-gate, the remote half", () => {
  // Memory is the limit there: one step after the other, never two. Every step
  // is as real as the stubs allow: this is the one green gate that runs the
  // gate's own test runner, for the tests and for the control-plane tests.
  it("runs every step it is asked for, in order, the control-plane tests on a Postgres of their own", async () => {
    const r = await remote({ realRunner: true });
    const res = r.gate(runId(), ["server/a.test.ts"], ALL_FLAGS);
    // The cost line exits 1 here: it only informs.
    expect(res.status, res.out).toBe(0);
    expect(r.bunCalls()).toEqual([...INSTALLS, ...ALL_STEPS, COST]);
    // One server for both control-plane calls, and none after them.
    const lines = (name: string) => read(join(r.dir, name)).trim().split("\n");
    expect(lines("pg-was-up")).toEqual([CP_TEST, CP_DOM]);
    expect(r.pgDataDirs()).toHaveLength(1);
    expect(r.pgDataDirs()[0]).toStartWith("/dev/shm/");
    expect(lines("pg-ctl.log")).toContain("stop");
    expect(lines("web-saw-pg")).toEqual([""]);
    // The cost line gets the times of both test steps, and CI's.
    expect(res.out).toContain("the cost line");
    expect(lines("cost-run-times")).toEqual(
      TEST_STEPS.map((step) => `file time ${step} [1.00s]`),
    );
    expect(lines("cost-args").at(-1)).toBe(join(r.root, "file-times"));
    expectSharedShellcheck(r);
    expectPinnedCaddy(r);
  });

  it("installs, runs tsc, builds the UI and tests the given paths, then cleans up", async () => {
    const r = await remote({});
    const id = runId();
    const res = r.gate(id, ["server/a.test.ts"]);
    expect(res.status, res.out).toBe(0);
    expect(r.bunCalls()).toEqual([
      ...INSTALLS,
      TSC,
      ...BUILDS,
      // ./ makes bun read a path, not a substring filter.
      TEST,
    ]);
    // Every step ran in the checkout of slot 1.
    for (const d of r.bunDirs())
      expect(d).toBe(join(r.root, "gate-runs", "slot-1", "src"));
    const runs = join(r.root, "gate-runs");
    expect(existsSync(runs) ? readdirSync(runs) : []).toEqual([]);
    expect(existsSync(`/dev/shm/igr-${id.split("-")[1]}`)).toBe(false);
    // Every step wrote its temp files in memory, and they are gone.
    const tmp = r.bunTmpdirs();
    expect(tmp.map(([call]) => call)).toEqual(r.bunCalls());
    expect(tmp.filter(([, t]) => !t.startsWith("/dev/shm/"))).toEqual([]);
    expect(tmp.filter(([, t]) => existsSync(t))).toEqual([]);
    const bare = join(r.root, "repo.git");
    expect(git(bare, "for-each-ref", "--format=%(refname)")).toBe(
      "refs/gate-base",
    );
  });

  it.each([
    [["server/a.test.ts"], [TSC, ...BUILDS, TEST]],
    [[], [TSC, ...BUILDS]],
  ])("runs ci:web last with --web, given paths %p", async (args, steps) => {
    const r = await remote({});
    const res = r.gate(runId(), args, ["--web"]);
    expect(res.status, res.out).toBe(0);
    expect(r.bunCalls()).toEqual([...INSTALLS, ...steps, "run ci:web"]);
    // No control-plane tests, no Postgres.
    expect(r.pgDataDirs()).toEqual([]);
  });

  // Every step but build:ui, which the tests need (its rows are below): red is
  // red, a kill is no verdict, and neither stops a later step.
  const independent = ALL_STEPS.filter((step) => step !== "run build:ui");
  it.each([
    ...independent.map((step) => ({ killed: [], fail: [step], exit: 1 })),
    ...independent.map((step) => ({ killed: [step], fail: [], exit: 3 })),
    // The red one is the first of the step's two calls.
    { killed: [CP_DOM], fail: [CP_TEST], exit: 1 },
    { killed: [CP_TEST], fail: [CP_DOM], exit: 1 },
    // In two steps: a kill hides neither a later red nor an earlier one.
    { killed: [TSC], fail: [TEST], exit: 1 },
    { killed: ["run ci:web"], fail: [TSC], exit: 1 },
  ])(
    "exits $exit, after every step, when $killed is killed and $fail is red",
    async ({ killed, fail, exit }) => {
      const r = await remote({ killed, fail });
      const res = r.gate(runId(), ["server/a.test.ts"], ALL_FLAGS);
      expect(res.status, res.out).toBe(exit);
      // Without the times of every test, the cost line would mislead.
      const timed = !TEST_STEPS.some((step) =>
        [...killed, ...fail].includes(step),
      );
      expect(r.bunCalls()).toEqual([
        ...INSTALLS,
        ...ALL_STEPS,
        ...(timed ? [COST] : []),
      ]);
    },
  );

  // A download that failed is not the commit's fault, and is no pass.
  it.each([
    { fail: [], exit: 3 },
    { fail: [TSC], exit: 1 },
  ])(
    "exits $exit when ShellCheck could not check and $fail is red",
    async ({ fail, exit }) => {
      const r = await remote({ shellcheckBroken: true, fail });
      const res = r.gate(runId(), ["server/a.test.ts"], ["--shell"]);
      expect(res.status, res.out).toBe(exit);
      expect(r.bunCalls()).toEqual([
        ...INSTALLS,
        TSC,
        SHELLCHECK,
        ...BUILDS,
        TEST,
      ]);
    },
  );

  describe("the control-plane step", () => {
    const flags = ["--web", "--cp", "control-plane/store.test.ts"];
    const read1 = (r: Remote, name: string) => read(join(r.dir, name)).trim();

    // The box, not the commit: no verdict, unless another step is red. The
    // step says why, and the later steps still run.
    const NO_SANDBOX = "setting up uid map: Permission denied";
    it.each<[string, Parameters<typeof remote>[0], number, boolean, string]>([
      ["Postgres does not start", { pg: 1 }, 3, false, "pg log line 1000"],
      ["the sandbox is refused", { bwrap: "refused" }, 3, false, NO_SANDBOX],
      [
        "Postgres dies and the tests fail",
        { pgDies: true, fail: [CP_TEST] },
        3,
        true,
        "pg log line 1000",
      ],
      [
        "the step's disk is full and the tests fail",
        { pgFull: true, fail: [CP_TEST] },
        3,
        true,
        "No space left on device",
      ],
      [
        "Postgres does not start and tsc is red",
        { pg: 1, fail: [TSC] },
        1,
        false,
        "pg log line 1000",
      ],
      [
        "Postgres runs and the tests fail",
        { fail: [CP_TEST] },
        1,
        true,
        "pg log line 1000",
      ],
    ])("when %s", async (_, opts, exit, tested, shown) => {
      const r = await remote({ pgLogLines: 1000, ...opts });
      const res = r.gate(runId(), [], flags);
      expect(res.status, res.out).toBe(exit);
      expect(r.bunCalls().includes(CP_TEST)).toBe(tested);
      expect(r.bunCalls()).toContain("run ci:web");
      // The end of pg.log goes with the step's memory: it is in the output.
      const lines = res.out.split("\n");
      expect(
        lines.some((l) => l.includes(shown)),
        res.out,
      ).toBe(true);
      expect(lines).not.toContain("pg log line 1");
    });

    // With the host's bwrap, where one can run (not in an isolated session).
    const real = spawnSync("bwrap", [
      ...["--dev-bind", "/", "/", "--unshare-net", "--unshare-pid"],
      ...["--proc", "/proc", "--", "true"],
    ]);
    it.skipIf(real.status !== 0)(
      "has a network and a bounded memory disk of its own, and leaves no process",
      async () => {
        const r = await remote({ bwrap: "real", leak: true });
        const res = r.gate(runId(), [], flags);
        expect(res.status, res.out).toBe(0);
        expect(read1(r, "pg-was-up")).toBe(CP_TEST);
        // CI's Postgres and another gate's use the same port on the host.
        expect(read1(r, "cp-net")).toMatch(/^net:/);
        expect(read1(r, "cp-net")).not.toBe(readlinkSync("/proc/self/ns/net"));
        const [step, host] = ["cp-tmp-size", "web-tmp-size"].map((name) =>
          Number(read1(r, name)),
        );
        expect(step).toBeGreaterThan(0);
        expect(step).toBeLessThan(host!);
        // The leaked process wrote its file, and was gone by the next step.
        expect(r.bunCalls()).toContain("run ci:web");
        expect(existsSync(join(r.dir, "leaked"))).toBe(false);
      },
    );
  });

  // A limit that is too short for the box reads as red, so it names the step.
  it("names the step that ran when the run limit ends the gate", async () => {
    const r = await remote({ runLimit: "2s" });
    writeFileSync(join(r.dir, "block-tsc"), "");
    const res = r.gate(runId(), ["server/a.test.ts"]);
    expect(res.status, res.out).toBe(1);
    expect(r.bunCalls()).toEqual([...INSTALLS, TSC]);
    const verdict = res.out.split("\n").filter((l) => l.startsWith("✗"));
    expect(verdict, res.out).toHaveLength(1);
    expect(verdict[0]).toContain("2s");
    expect(verdict[0]).toContain("tsc");
  }, 20_000);

  it.each([
    { fail: ["run build:ui"], killed: [], exit: 1 },
    { fail: [], killed: ["run build:ui"], exit: 3 },
    { fail: ["run ci:web"], killed: ["run build:ui"], exit: 1 },
  ])(
    "exits $exit, without the tests that need the UI, when $killed is killed and $fail is red",
    async ({ fail, killed, exit }) => {
      const r = await remote({ fail, killed });
      const res = r.gate(
        runId(),
        ["server/a.test.ts"],
        ["--web", "--base", BASE],
      );
      expect(res.status, res.out).toBe(exit);
      expect(r.bunCalls()).toEqual([...INSTALLS, TSC, ...BUILDS, "run ci:web"]);
    },
  );

  // A test limit can end while the whole box is paused, so the log of a red run
  // names the pause. The verdict stays: the commit can still be at fault.
  it.each([
    { stall: true, fail: [TEST], exit: 1, marked: 1 },
    { stall: true, fail: [], exit: 0, marked: 0 },
    { stall: false, fail: [TEST], exit: 1, marked: 0 },
  ])(
    "reports a box stall during the tests (stall $stall, red $fail)",
    async ({ stall, fail, exit, marked }) => {
      const r = await remote({ realRunner: true, stall, fail });
      const res = r.gate(runId(), ["server/a.test.ts"]);
      const marks = res.out
        .split("\n")
        .filter((line) => line.startsWith("✗") && line.includes(STALL_MARK));
      expect(
        {
          status: res.status,
          stalled: existsSync(join(r.dir, "stalled")),
          marked: marks.length,
          stallLines: stallLines(res.out).length,
        },
        res.out,
      ).toEqual({
        status: exit,
        stalled: stall,
        marked,
        stallLines: stall ? 1 : 0,
      });
      expect(r.bunCalls()).toContain(TEST);
    },
    30_000,
  );

  // Bash's own report of the kill says "Killed".
  it("names the signal that stopped a step", async () => {
    const r = await remote({ realRunner: true, killed: [TEST] });
    const res = r.gate(runId(), ["server/a.test.ts"]);
    expect(res.status, res.out).toBe(3);
    expect(res.out).toMatch(/\bKILL\b/);
  });

  // Go's runtime ends with exit 2 and a goroutine dump.
  const goOom = (fatal: string) =>
    [
      "runtime: out of memory: cannot allocate 4194304-byte block (1543503872 in use)",
      fatal,
      "",
      "goroutine 1 gp=0xc000002380 m=0 mp=0x1abcde0 [running]:",
      "runtime.throw({0x1b2c3d4?, 0x0?})",
    ].join("\n");

  it.each([
    "fatal error: out of memory",
    "fatal error: runtime: out of memory",
  ])(
    "gives no verdict when tsc runs out of memory (%s), and shows its output",
    async (fatal) => {
      const r = await remote({ tsc: { stderr: goOom(fatal), exit: 2 } });
      const res = r.gate(runId(), ["server/a.test.ts"]);
      expect(res.status, res.out).toBe(3);
      expect(res.out).toContain(goOom(fatal));
      // The tests still run, and could still give a red.
      expect(r.bunCalls()).toContain(TEST);
    },
  );

  it("is red when a type error only quotes an out-of-memory line", async () => {
    const r = await remote({
      tsc: {
        stderr: `server/a.ts(1,7): error TS2322: Type '"fatal error: out of memory"' is not assignable to type 'number'.`,
        exit: 2,
      },
    });
    const res = r.gate(runId(), ["server/a.test.ts"]);
    expect(res.status, res.out).toBe(1);
  });

  it("gives no verdict when the gate's processes are killed together", async () => {
    // As the OOM killer does to a whole scope: the shell that runs the steps
    // gives no exit of its own.
    const r = await remote({ realRunner: true, killsGroup: TEST });
    const res = r.gate(runId(), ["server/a.test.ts"]);
    expect(res.status, res.out).toBe(3);
    expect(r.bunCalls()).toEqual([...INSTALLS, TSC, ...BUILDS, TEST]);
  });

  it("shows tsc's output while tsc still runs", async () => {
    // A tsc that hangs until the run limit must still leave its output.
    const r = await remote({ tsc: { stderr: "tsc progress line", exit: 0 } });
    writeFileSync(join(r.dir, "block-tsc"), "");
    const id = runId();
    const run = r.gateAsync(id, []);
    await until(
      () => r.gateOut(id).includes("tsc progress line"),
      "tsc's output in the gate's output",
    );
    expect(r.bunCalls()).toEqual([...INSTALLS, TSC]);
    writeFileSync(join(r.dir, "unblock"), "");
    const res = await run;
    expect(res.status, res.out).toBe(0);
  }, 20_000);

  it("gives no verdict when the install fails", async () => {
    const r = await remote({ fail: [INSTALLS[0]!] });
    const res = r.gate(runId(), ["server/a.test.ts"]);
    expect(res.status, res.out).toBe(3);
    expect(r.bunCalls()).not.toContain(TSC);
  });

  it("waits while CI holds its lock, and starts after it", async () => {
    const r = await remote({});
    const released = await holdCiLock(r);
    const id = runId();
    const run = r.gateAsync(id, []);
    // Its first line says it waits for the CI run.
    await until(() => r.gateOut(id) !== "", "the gate to wait");
    expect(r.bunCalls()).toEqual([]);
    writeFileSync(join(r.dir, "unblock"), "");
    expect(await released.exited).toBe(0);
    const res = await run;
    expect(res.status, res.out).toBe(0);
    const releasedAt = BigInt(read(join(r.dir, "lock-released")).trim());
    expect(r.bunTimes()[0]! > releasedAt).toBe(true);
  }, 20_000);

  it("does not hold up CI, and CI leaves the running gate alone", async () => {
    const r = await remote({ ci: 0 });
    writeFileSync(join(r.dir, "block-tsc"), "");
    const gate = r.gateAsync(runId(), ["server/a.test.ts"]);
    await until(() => r.bunCalls().includes(TSC), "the gate's tsc");
    const ci = r.run(runId());
    expect(ci.status, ci.out).toBe(0);
    // The gate is still in tsc while CI ran to its end.
    expect(r.bunCalls()).not.toContain("run build:ui");
    writeFileSync(join(r.dir, "unblock"), "");
    const res = await gate;
    expect(res.status, res.out).toBe(0);
    expect(r.bunCalls()).toContain(TEST);
  }, 20_000);

  // The lock frees long before its next waiting line, so only the slot's own
  // check can find that nobody reads.
  it("takes no slot for a caller that went while it waited", async () => {
    const r = await remote({});
    const released = await holdCiLock(r);
    const goneId = runId();
    const gone = r.gateAsync(goneId, [], [], true);
    const id = runId();
    const alive = r.gateAsync(id, []);
    await until(() => r.gateOut(id) !== "", "the other gate to wait");
    await until(
      () => existsSync(join(r.dir, `gate-${goneId}.left`)),
      "the caller to go",
    );
    expect(r.bunCalls()).toEqual([]);
    writeFileSync(join(r.dir, "unblock"), "");
    expect(await released.exited).toBe(0);
    const left = await gone;
    // It waited, and neither ran nor ended as a full queue.
    expect(left.out).not.toBe("");
    expect(left.status, left.out).toBe(3);
    const res = await alive;
    expect(res.status, res.out).toBe(0);
    // A gate that takes a slot clears it first and last, whatever stops it.
    const cleared = r.systemctlCalls().length;
    // Its slot is free for the next gate, and its commit's ref is gone.
    const next = r.gate(runId(), []);
    expect(next.status, next.out).toBe(0);
    // The other gate did as much as this one alone, so the gone one nothing.
    expect(r.systemctlCalls().length - cleared).toBe(cleared);
    expect(git(join(r.root, "repo.git"), "for-each-ref", "refs/gate/")).toBe(
      "",
    );
  }, 20_000);

  it("runs three gates at once and holds a fourth until a slot frees", async () => {
    const r = await remote({});
    const running = await fillSlots(r);
    const id = runId();
    const fourth = r.gateAsync(id, []);
    await until(() => r.gateOut(id) !== "", "the fourth gate to wait");
    // It waits, without a fourth slot: take_gate_slot opens a slot's lock
    // file before the gate prints anything.
    expect(existsSync(join(r.root, "gate-slot-3"))).toBe(true);
    expect(existsSync(join(r.root, "gate-slot-4"))).toBe(false);
    expect(count(r.bunCalls(), INSTALLS[0]!)).toBe(3);
    writeFileSync(join(r.dir, "unblock"), "");
    for (const res of await Promise.all([...running, fourth]))
      expect(res.status, res.out).toBe(0);
    expect(count(r.bunCalls(), TSC)).toBe(4);
  }, 20_000);

  // The first two start whatever the memory, so a short memory costs only the
  // third slot.
  it.each(["the memory is enough", "one of the two ends"])(
    "holds a third gate while the memory is too low, until %s",
    async (then) => {
      const r = await remote({});
      r.setAvailable(r.minAvailableKb - 1);
      const running = await fillSlots(r, 2);
      const id = runId();
      const third = r.gateAsync(id, []);
      await until(() => r.gateOut(id) !== "", "the third gate to wait");
      expect(existsSync(join(r.root, "gate-slot-3"))).toBe(false);
      expect(count(r.bunCalls(), INSTALLS[0]!)).toBe(2);
      if (then === "the memory is enough") {
        r.setAvailable(r.minAvailableKb);
        await until(() => count(r.bunCalls(), TSC) === 3, "the third in tsc");
      }
      writeFileSync(join(r.dir, "unblock"), "");
      for (const res of await Promise.all([...running, third]))
        expect(res.status, res.out).toBe(0);
      expect(count(r.bunCalls(), TSC)).toBe(3);
    },
    20_000,
  );

  it.each<[string, (r: Remote) => Promise<Promise<unknown>[]>]>([
    ["every slot is taken", (r) => fillSlots(r)],
    ["CI holds its lock", async (r) => [(await holdCiLock(r)).exited]],
    [
      "two gates run and the memory is too low",
      (r) => {
        r.setAvailable(r.minAvailableKb - 1);
        return fillSlots(r, 2);
      },
    ],
    [
      "two gates run and the memory cannot be read",
      (r) => {
        r.setAvailable(null);
        return fillSlots(r, 2);
      },
    ],
  ])(
    "exits 4, without running a step, when %s past its --wait",
    async (_, block) => {
      const r = await remote({});
      const held = await block(r);
      const before = r.bunCalls().length;
      const res = await r.gateAsync(runId(), [], ["--wait", "0"]);
      expect(res.status, res.out).toBe(4);
      expect(r.bunCalls()).toHaveLength(before);
      writeFileSync(join(r.dir, "unblock"), "");
      await Promise.all(held);
    },
    20_000,
  );

  // A caller that is gone (a tool's time limit, a stopped agent) reads nothing.
  // Its gate would take a slot later and run for nobody.
  it("stops waiting when its caller is gone, and only then", async () => {
    const r = await remote({ noteEvery: 0 });
    const released = await holdCiLock(r);
    const id = runId();
    const alive = r.gateAsync(id, []);
    const gone = await r.gateAsync(runId(), [], [], true);
    expect([0, 1]).not.toContain(gone.status);
    // It left while CI still ran, after it had said that it waits.
    expect(gone.out).not.toBe("");
    expect(existsSync(join(r.dir, "lock-released"))).toBe(false);
    // The other one goes on, and says so again.
    await until(
      () => r.gateOut(id).split("\n").filter(Boolean).length >= 3,
      "more waiting lines",
    );
    expect(r.bunCalls()).toEqual([]);
    writeFileSync(join(r.dir, "unblock"), "");
    expect(await released.exited).toBe(0);
    const res = await alive;
    expect(res.status, res.out).toBe(0);
    expect(count(r.bunCalls(), TSC)).toBe(1);
  }, 20_000);

  // The slot's note names the temp directory of the killed run.
  it("clears what a killed run left in its slot, its temp directory too, before it checks out", async () => {
    const r = await remote({});
    const slot = join(r.root, "gate-runs", "slot-1");
    const stale = join(slot, "src");
    mkdirSync(stale, { recursive: true });
    writeFileSync(join(stale, "left-behind"), "");
    const named = `/dev/shm/igr-${runId().split("-")[1]}`;
    mkdirSync(named);
    dirs.push(named);
    writeFileSync(join(slot, "tmpdir"), `${named}\n`);
    const res = r.gate(runId(), []);
    expect(res.status, res.out).toBe(0);
    expect(r.bunCalls()).toEqual([...INSTALLS, TSC, ...BUILDS]);
    expect(existsSync(join(stale, "left-behind"))).toBe(false);
    expect(existsSync(named)).toBe(false);
    expect(
      r
        .systemctlCalls()
        .some((c) => c.includes("kill") && c.includes("isomux-gate-slot-1")),
    ).toBe(true);
  });

  it("keeps a directory that the slot's note names outside the gate's own", async () => {
    const r = await remote({});
    const slot = join(r.root, "gate-runs", "slot-1");
    const named = join(r.dir, "igr-deadbeef");
    mkdirSync(named);
    mkdirSync(slot, { recursive: true });
    writeFileSync(join(slot, "tmpdir"), `${named}\n`);
    const res = r.gate(runId(), []);
    expect(res.status, res.out).toBe(0);
    expect(existsSync(named)).toBe(true);
  });

  it("gives no verdict and keeps the slot's files while a killed run's processes live", async () => {
    const r = await remote({ scopeStuck: true });
    const stale = join(r.root, "gate-runs", "slot-1", "src");
    mkdirSync(stale, { recursive: true });
    writeFileSync(join(stale, "left-behind"), "");
    const res = r.gate(runId(), []);
    expect(res.status, res.out).toBe(3);
    expect(r.bunCalls()).toEqual([]);
    expect(existsSync(join(stale, "left-behind"))).toBe(true);
  }, 30_000);
});
