// scripts/ci-remote.sh: the remote half of a CI run (--remote) and of a gate
// run (--remote-gate), run for real on a stub toolchain.

import { afterEach, describe, expect, it } from "bun:test";
import { spawnSync } from "child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "fs";
import { connect } from "net";
import { tmpdir } from "os";
import { join } from "path";
import {
  SCRIPT,
  REMOTE_ROOT,
  dirs,
  removeDirs,
  git,
  stub,
  read,
} from "./ci-remote-fixture.ts";
import { STALL_MARK, stallLines } from "./test-shards.ts";

afterEach(removeDirs);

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
  /** Nanosecond timestamps of the bun calls, in call order. */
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
  /**
   * bun calls that die by SIGKILL, as `bun run` does when the OOM killer
   * stops its child: bun re-raises the child's signal on itself.
   */
  killed?: readonly string[];
  /** This bun call kills its process group: timeout and the gate's shell. */
  killsGroup?: string;
  /**
   * The process that waits for the gate's `bun test` stops for 2.5 s while
   * the tests run, as a paused box stops it. The file "stalled" shows it.
   */
  stall?: boolean;
  /** `bun run typecheck` writes this to stderr and exits with this code. */
  tsc?: { stderr: string; exit: number };
  /** Replaces the script's GATE_WAIT (seconds). */
  gateWait?: number;
  /** pg_ctl writes this many lines to its -l log; by default it writes none. */
  pgLogLines?: number;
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
  const src = join(dir, "src");
  for (const d of [bin, src]) mkdirSync(d, { recursive: true });
  // The toolchain versions come from the script, so a bump edits the script only.
  const text = readFileSync(SCRIPT, "utf8");
  const pinOf = (name: string) => {
    const m = new RegExp(`^${name}=(\\S+)$`, "m").exec(text);
    if (!m) throw new Error(`ci-remote.sh has no ${name}`);
    return m[1];
  };
  const bunVersion = pinOf("BUN_VERSION");

  // The commit under test.
  git(dir, "init", "-q", "-b", "main", src);
  git(src, "config", "user.email", "probe@probe");
  git(src, "config", "user.name", "Probe");
  writeFileSync(
    join(src, "package.json"),
    JSON.stringify({ packageManager: `bun@${opts.pin ?? bunVersion}` }),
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
  const bare = join(root, "repo.git");
  git(dir, "init", "-q", "--bare", bare);

  const nodeBin = join(tools, `node-${pinOf("NODE_VERSION")}-linux-x64`, "bin");
  const bunDir = join(tools, `bun-${bunVersion}`);
  const pgBin = join(
    tools,
    `pg-${pinOf("PG_VERSION")}/node_modules/@embedded-postgres/linux-x64/native/bin`,
  );
  for (const d of [nodeBin, bunDir, pgBin]) mkdirSync(d, { recursive: true });
  stub(join(nodeBin, "node"), "exit 0");
  // First on the steps' PATH: a stub that reaches for ps fails.
  stub(
    join(nodeBin, "ps"),
    'echo "fixture: ps reads every process on the box; read /proc" >&2; exit 1',
  );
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
  // Blocks the event loop of the process that preloads it, once the tests run:
  // its timers come late, as after a pause of the box, with no real signal.
  const testStarted = join(dir, "test-started");
  const stalled = join(dir, "stalled");
  const preload = join(dir, "stall.ts");
  writeFileSync(
    preload,
    `import { existsSync, writeFileSync } from "node:fs";
const poll = setInterval(() => {
  if (!existsSync(${JSON.stringify(testStarted)})) return;
  clearInterval(poll);
  Bun.sleepSync(2_500);
  writeFileSync(${JSON.stringify(stalled)}, "");
}, 20).unref();
`,
  );
  stub(
    join(bunDir, "bun"),
    `[[ $1 == --version ]] && { echo ${bunVersion}; exit 0; }
# The gate's test runner is real; the bun test it starts is this stub.
[[ $1 == scripts/gate-bun-test.ts ]] && exec "${process.execPath}" ${opts.stall ? `--preload "${preload}" ` : ""}"$@"
echo "$* $(pwd)" >> "${dir}/bun.log"
date +%s%N >> "${dir}/bun-times"
# A suite writes temp files; record only a TMPDIR that took one.
touch "$TMPDIR/bun-was-here" && echo "$*|$TMPDIR" >> "${dir}/bun-tmpdirs"
# What CI is told to label its smoke resources with, and any labelled
# resource that is already there when CI starts.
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
[[ $* == "run ci" ]] && { ${opts.ciSleep ? `sleep ${opts.ciSleep}; ` : ""}echo "ci output"; exit ${opts.ci ?? 0}; }
[[ $* == "run typecheck" && -e "${dir}/tsc-stderr" ]] && cat "${dir}/tsc-stderr" >&2
# With block-tsc, tsc waits for unblock (at most 20 s).
if [[ $* == "run typecheck" && -e "${dir}/block-tsc" ]]; then
  for _ in $(seq 200); do [[ -e "${dir}/unblock" ]] && break; sleep 0.1; done
fi
${
  opts.stall
    ? `# The tests outlast the stall (they wait at most 10 s for it).
if [[ $1 == test ]]; then
  touch "${testStarted}"
  for _ in $(seq 100); do [[ -e "${stalled}" ]] && break; sleep 0.1; done
fi`
    : ""
}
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
  stub(
    join(pgBin, "pg_ctl"),
    `${opts.pgLogLines ? `while (($#)); do [[ $1 == -l ]] && seq -f "pg log line %g" ${opts.pgLogLines} | tee "${dir}/pg-log-written" >"$2"; shift; done\n` : ""}exit ${opts.pg ?? 0}`,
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
  if (opts.gateWait !== undefined) {
    const before = patched;
    patched = patched.replace(/^GATE_WAIT=\d+$/m, `GATE_WAIT=${opts.gateWait}`);
    if (patched === before)
      throw new Error("ci-remote.sh has no GATE_WAIT=<seconds>");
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
      git(src, "push", "-q", bare, `${sha}:refs/ci/${id}`);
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
      git(src, "push", "-q", bare, `${sha}:refs/gate/${id}`);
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
    async gateAsync(id, args) {
      dirs.push(`/dev/shm/igr-${id.split("-")[1]}`);
      git(src, "push", "-q", bare, `${sha}:refs/gate/${id}`);
      const proc = Bun.spawn(
        [
          "bash",
          "-c",
          `exec bash "$@" >"${dir}/gate-${id}.out" 2>&1`,
          "_",
          "-s",
          "--",
          "--remote-gate",
          sha,
          id,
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

describe("ci-remote, the remote half", () => {
  it("exits 0 for a green run and leaves only its cache", async () => {
    const r = await remote({ ci: 0 });
    const id = runId();
    const res = r.run(id);
    expect(res.status, res.out).toBe(0);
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
  });

  // The policy proofs stage fails, not skips, on the remote: CI gets the
  // pinned tools on PATH and POLICY_PROOFS_REQUIRED=1 (task 00d83732).
  it("gives CI the pinned Cedar CLI and cvc5, and requires the policy proofs", async () => {
    const r = await remote({ ci: 0 });
    const res = r.run(runId());
    expect(res.status, res.out).toBe(0);
    const [required, cedar, cvc5] = read(join(r.dir, "ci-proof-tools")).split(
      "\n",
    );
    expect(required).toBe("1");
    expect(cedar!.startsWith(join(r.root, "toolchain", "cedar-"))).toBe(true);
    expect(cvc5!.startsWith(join(r.root, "toolchain", "cvc5-"))).toBe(true);
  });

  // The suite's temp files and the database are most of a run's writes:
  // they stay in memory, off the remote's disk.
  it.each([0, 1])(
    "keeps the suite's TMPDIR and the database in memory, and deletes both after a run (ci exit %d)",
    async (code) => {
      const r = await remote({ ci: code });
      const res = r.run(runId());
      expect(res.status, res.out).toBe(code);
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
    },
  );

  // 3 from CI is red, not "no verdict"; 124 is red and names the time limit.
  it.each([3, 124])(
    "exits 1 when bun run ci ran and exited %d",
    async (code) => {
      const r = await remote({ ci: code });
      const res = r.run(runId());
      expect(res.status, res.out).toBe(1);
      const limit = /^RUN_LIMIT=(\S+)$/m.exec(readFileSync(SCRIPT, "utf8"));
      expect(limit).not.toBeNull();
      expect(res.out.includes(limit![1]!)).toBe(code === 124);
    },
  );

  // A green: a failed cleanup must turn it neither red nor into no verdict.
  it("keeps a green verdict when its cleanup fails, and says so", async () => {
    const r = await remote({ ci: 0, scopeStuck: true });
    const id = runId();
    const run = join(r.root, "runs", id);
    const res = r.run(id);
    // CI ran, and its processes outlived the cleanup.
    expect(r.bunCalls()).toContain("run ci");
    expect(existsSync(run)).toBe(true);
    expect(existsSync(`/dev/shm/icr-${id.split("-")[1]}`)).toBe(true);
    expect(res.stderr).toContain(run);
    expect(res.status, res.out).toBe(0);
  }, 30_000);

  // A red run on a loaded remote must say whether the box stalled: the load
  // and pressure before and after the run, and the end of the Postgres log,
  // which the run's cleanup deletes.
  it.each([0, 1, 124])(
    "prints load, pressure and the end of pg.log only for a red run (ci exit %d)",
    async (code) => {
      const r = await remote({ ci: code, pgLogLines: 1000, ciSleep: "1.2" });
      const res = r.run(runId());
      expect(res.status, res.out).toBe(code === 0 ? 0 : 1);
      // Each line of /proc/loadavg: "0.52 0.58 0.59 1/467 12345".
      const loadavg = res.out.match(/\d+\.\d+ \d+\.\d+ \d+\.\d+ \d+\/\d+ \d+/g);
      const pgLines = res.out.match(/^pg log line \d+$/gm) ?? [];
      // Postgres wrote its log in every case, green included.
      expect(read(join(r.dir, "pg-log-written"))).toContain("pg log line 1000");
      if (code === 0) {
        expect({ loadavg, pgLines }).toEqual({ loadavg: null, pgLines: [] });
        return;
      }
      expect(loadavg?.length, res.out).toBe(2);
      // The end of the log, bounded: never the whole file.
      expect(pgLines).toContain("pg log line 1000");
      expect(pgLines).not.toContain("pg log line 1");
      // The start snapshot is taken before bun run ci, the end one after it:
      const stamps = res.out.match(/\b\d\d:\d\d:\d\d\b/g) ?? [];
      expect(stamps.length, res.out).toBe(2);
      // ciSleep puts more than a second between them, and the end stamp of
      // a run that crosses midnight wraps.
      expect(stamps[0]! < stamps[1]! || stamps[1]! < "00:00:02").toBe(true);
      // Whole pressure lines (total= included) in both snapshots, when the
      // kernel has them; this box's kernel decides which branch runs.
      const io = res.out.match(/\bio\b.*\bavg10=.*\btotal=\d+/g) ?? [];
      expect(io.length, res.out).toBe(existsSync("/proc/pressure/io") ? 4 : 0);
    },
    30_000,
  );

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

    it("removes what the run's own CI left, and keeps a run by hand", async () => {
      const r = await remote({ ci: 1, ciLeavesSmoke: true });
      for (const resource of hand) seed(r, resource, "");
      seed(r, "containers/isomux-smoke-other", "other.label=1");
      const res = r.run(runId());
      expect(res.status, res.out).toBe(1);
      expect(ciLabel(r)).not.toBe("<unset>");
      expect(ciLabel(r)).not.toBe("");
      expect(resources(r)).toEqual(
        [...hand, "containers/isomux-smoke-other"].sort(),
      );
    });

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

      const res = r.run(runId());
      expect(res.status, res.out).toBe(0);
      // CI itself found none of them: the sweep ran before it, not only at
      // the end.
      expect(existsSync(join(r.dir, "ci-saw-smoke"))).toBe(false);
      expect(resources(r)).toEqual([...hand].sort());
    });
  });

  it("removes a run that was killed before its own cleanup", async () => {
    const r = await remote({ ci: 0 });
    const stale = runId();
    const staleTmp = `/dev/shm/icr-${stale.split("-")[1]}`;
    mkdirSync(join(r.root, "runs", stale, "src"), { recursive: true });
    mkdirSync(staleTmp);
    dirs.push(staleTmp);
    const res = r.run(runId());
    expect(res.status, res.out).toBe(0);
    expect(readdirSync(join(r.root, "runs"))).toEqual([]);
    expect(existsSync(staleTmp)).toBe(false);
  });
});

// --- gate mode, remote half ---------------------------------------------------

const INSTALLS = [
  "install --frozen-lockfile",
  "install --cwd control-plane/web --frozen-lockfile",
];
const TSC = "run typecheck";

async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (cond()) return;
    await Bun.sleep(50);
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
    `touch "${held}"; for _ in $(seq 200); do [[ -e "${r.dir}/unblock" ]] && break; sleep 0.1; done; date +%s%N > "${r.dir}/lock-released"`,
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
  it("installs, runs tsc, builds the UI and tests the given paths, then cleans up", async () => {
    const r = await remote({});
    const id = runId();
    const res = r.gate(id, ["server/a.test.ts"]);
    expect(res.status, res.out).toBe(0);
    expect(r.bunCalls()).toEqual([
      ...INSTALLS,
      TSC,
      "run build:ui",
      // ./ makes bun read a path, not a substring filter.
      "test ./server/a.test.ts",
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
    [["server/a.test.ts"], [TSC, "run build:ui", "test ./server/a.test.ts"]],
    [[], [TSC]],
  ])("runs ci:web last with --web, given paths %p", async (args, steps) => {
    const r = await remote({});
    const res = r.gate(runId(), args, ["--web"]);
    expect(res.status, res.out).toBe(0);
    expect(r.bunCalls()).toEqual([...INSTALLS, ...steps, "run ci:web"]);
  });

  // ci:web is a step as the others: red is red, and a kill is no verdict
  // (a red step winning over a kill is the killed rows below).
  it.each([
    { killed: [], fail: ["run ci:web"], exit: 1 },
    { killed: ["run ci:web"], fail: [], exit: 3 },
  ])(
    "exits $exit with --web when $killed is killed and $fail is red",
    async ({ killed, fail, exit }) => {
      const r = await remote({ killed, fail });
      const res = r.gate(runId(), ["server/a.test.ts"], ["--web"]);
      expect(res.status, res.out).toBe(exit);
      expect(r.bunCalls()).toEqual([
        ...INSTALLS,
        TSC,
        "run build:ui",
        "test ./server/a.test.ts",
        "run ci:web",
      ]);
    },
  );

  it.each([
    [TSC, [TSC, "run build:ui", "test ./server/a.test.ts"]],
    [
      "test ./server/a.test.ts",
      [TSC, "run build:ui", "test ./server/a.test.ts"],
    ],
    ["run build:ui", [TSC, "run build:ui"]],
  ])("is red when %s fails", async (failing, reached) => {
    // tsc and the tests are independent: either runs when the other fails.
    // The tests need the built UI, so they may be skipped when the build fails.
    const r = await remote({ fail: [failing] });
    const res = r.gate(runId(), ["server/a.test.ts"]);
    expect(res.status, res.out).toBe(1);
    for (const step of reached) expect(r.bunCalls()).toContain(step);
  });

  // A test limit can end while the whole box is paused, so the log of a red run
  // names the pause. The verdict stays: the commit can still be at fault.
  it.each([
    { stall: true, fail: ["test ./server/a.test.ts"], exit: 1, marked: 1 },
    { stall: true, fail: [], exit: 0, marked: 0 },
    { stall: false, fail: ["test ./server/a.test.ts"], exit: 1, marked: 0 },
  ])(
    "reports a box stall during the tests (stall $stall, red $fail)",
    async ({ stall, fail, exit, marked }) => {
      const r = await remote({ stall, fail });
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
      expect(r.bunCalls()).toContain("test ./server/a.test.ts");
    },
    30_000,
  );

  // A step stopped by a signal ran no check: it is no verdict, unless another
  // step is red, which is a verdict about the commit.
  it.each([
    {
      killed: [TSC],
      fail: [],
      exit: 3,
      reached: [TSC, "run build:ui", "test ./server/a.test.ts"],
    },
    {
      killed: ["test ./server/a.test.ts"],
      fail: [],
      exit: 3,
      reached: [TSC, "run build:ui", "test ./server/a.test.ts"],
    },
    // The tests need the built UI.
    {
      killed: ["run build:ui"],
      fail: [],
      exit: 3,
      reached: [TSC, "run build:ui"],
    },
    {
      killed: [TSC],
      fail: ["test ./server/a.test.ts"],
      exit: 1,
      reached: [TSC, "run build:ui", "test ./server/a.test.ts"],
    },
  ])(
    "exits $exit when $killed is killed and $fail is red",
    async ({ killed, fail, exit, reached }) => {
      const r = await remote({ killed, fail });
      const res = r.gate(runId(), ["server/a.test.ts"]);
      expect(res.status, res.out).toBe(exit);
      expect(r.bunCalls()).toEqual([...INSTALLS, ...reached]);
      // It names the signal (bash's own report of the kill says "Killed").
      if (exit === 3) expect(res.out).toMatch(/\bKILL\b/);
    },
  );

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
      expect(r.bunCalls()).toContain("test ./server/a.test.ts");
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
    const r = await remote({ killsGroup: "test ./server/a.test.ts" });
    const res = r.gate(runId(), ["server/a.test.ts"]);
    expect(res.status, res.out).toBe(3);
    expect(r.bunCalls()).toEqual([
      ...INSTALLS,
      TSC,
      "run build:ui",
      "test ./server/a.test.ts",
    ]);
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
    expect(r.bunCalls()).toContain("test ./server/a.test.ts");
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
    "gives no verdict, without running a step, when %s past GATE_WAIT",
    async (_, block) => {
      const r = await remote({ gateWait: 0 });
      const held = await block(r);
      const before = r.bunCalls().length;
      const res = await r.gateAsync(runId(), []);
      expect(res.status, res.out).toBe(3);
      expect(r.bunCalls()).toHaveLength(before);
      writeFileSync(join(r.dir, "unblock"), "");
      await Promise.all(held);
    },
    20_000,
  );

  // With no paths, tsc is the only step.
  it("clears what a killed run left in its slot before it checks out", async () => {
    const r = await remote({});
    const stale = join(r.root, "gate-runs", "slot-1", "src");
    mkdirSync(stale, { recursive: true });
    writeFileSync(join(stale, "left-behind"), "");
    const res = r.gate(runId(), []);
    expect(res.status, res.out).toBe(0);
    expect(r.bunCalls()).toEqual([...INSTALLS, TSC]);
    expect(existsSync(join(stale, "left-behind"))).toBe(false);
    expect(
      r
        .systemctlCalls()
        .some((c) => c.includes("kill") && c.includes("isomux-gate-slot-1")),
    ).toBe(true);
  });

  // The slot's note names the temp directory of a killed run. The next holder
  // deletes it, and deletes nothing the note names outside the gate's own.
  it.each([
    ["deletes the killed run's temp directory that its note names", true],
    ["keeps a directory the note names outside the gate's own", false],
  ])("the next holder of a slot %s", async (_, own) => {
    const r = await remote({});
    const slot = join(r.root, "gate-runs", "slot-1");
    const named = own
      ? `/dev/shm/igr-${runId().split("-")[1]}`
      : join(r.dir, "igr-deadbeef");
    mkdirSync(named);
    dirs.push(named);
    writeFileSync(join(named, "left-behind"), "");
    mkdirSync(slot, { recursive: true });
    writeFileSync(join(slot, "tmpdir"), `${named}\n`);
    const res = r.gate(runId(), []);
    expect(res.status, res.out).toBe(0);
    expect(existsSync(join(named, "left-behind"))).toBe(!own);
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
