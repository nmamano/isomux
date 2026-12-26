// scripts/update.sh - the customer-box updater, driven end-to-end in a
// sandbox: temp git repos (a bare "origin" and an installed checkout), a
// PATH-stubbed systemctl (records calls, keeps a fake active/inactive state,
// and can mutate the state root on start to simulate a migration), a stub
// bun (fails on demand via BREAK_INSTALL/BREAK_BUILD files committed in the
// target release), a temp state root, and a real loopback readiness server
// whose 200 is gated on a flag file the systemctl stub creates after the
// Nth start. No real systemd, no real bun installs, nothing outside the
// fixture dir. Zero LLM.
//
// The failure-path coverage here is the point of the design's explicit
// recovery ladders (internal-docs/release-design.md): failed install, failed
// build, failed readiness rolled back to the old code. The stubs also record
// the published progress file at each call, which is how the phase events
// are observed.

import {
  describe,
  it,
  expect,
  beforeEach,
  afterAll,
  afterEach,
  setDefaultTimeout,
} from "bun:test";

// Failure-path tests wait out real readiness timeouts (a few seconds each).
setDefaultTimeout(60_000);
import {
  cpSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  readFileSync,
  chmodSync,
  readdirSync,
  statSync,
  renameSync,
} from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { parseProgress } from "../server/update-progress.ts";

const UPDATE_SH = new URL("./update.sh", import.meta.url).pathname;

interface Fixture {
  base: string;
  repo: string;
  stateRoot: string;
  snapshotDir: string;
  statusDir: string;
  stubLog: string;
  progressLog: string;
  readyFlag: string;
  conf: string;
  port: number;
  oldCommit: string;
  newCommit: string;
  env: Record<string, string>;
}

let fx: Fixture;
let readyServer: ReturnType<typeof Bun.serve> | null = null;
// What /readyz answers once the office is up: "locked" for a locked office.
let readyBody = "ok\n";
// How many more /readyz probes answer 503 although the office is up. A test
// may raise it between two runs (a busy office).
let lateReady = 0;

// Mitigation: avoid a synchronous child-exit wait on the main thread.
// Bun 1.3.11 timed out a live sleep with BOTH helpers on 2026-09-10:
// /tmp/ci-hang/rev/m-h-async.log and /tmp/ci-hang/rev/m-h-sync.log.
// The sync control unblocked after SIGTERM; it did not reproduce the
// exited-child spin. The async form is not a fix for a Bun reaping bug.
async function sh(cwd: string, cmd: string): Promise<string> {
  const proc = Bun.spawn(["sh", "-c", cmd], {
    cwd,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`Command failed (${code}): ${cmd}\n${err}`);
  return out.trim();
}

function statMode(path: string): number {
  return statSync(path).mode & 0o777;
}

const TAG = "v2026.7.20";

// The release: c2, tagged on origin only, and the checkout back at c1.
const release = (oldCommit: string) =>
  `git add . && git commit -qm c2 && git tag -a ${TAG} -m ${TAG} && git push -q origin main --tags && git checkout -q --detach ${oldCommit} && git tag -d ${TAG} >/dev/null && git rev-parse main`;

function writeRelease(repo: string): void {
  writeFileSync(join(repo, "app.txt"), "new\n");
  writeFileSync(join(repo, "scripts", "update.sh"), "# fake updater v-new\n");
}

// The repositories that each fixture copies: with c1 alone, and with the
// release too. No case may write here: the end of the file checks it.
interface Template {
  dir: string;
  oldCommit: string;
  newCommit: string;
  refs: Record<string, string>;
}
let template: Promise<Template> | null = null;

// HEAD and every ref of the template's four repositories.
function templateRefs(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const git of [
    "c1/repo/.git",
    "c1/origin.git",
    "c2/repo/.git",
    "c2/origin.git",
  ]) {
    for (const name of ["HEAD", "packed-refs"])
      if (existsSync(join(dir, git, name)))
        out[`${git} ${name}`] = readFileSync(join(dir, git, name), "utf8");
    for (const ref of readdirSync(join(dir, git, "refs"), {
      recursive: true,
    })) {
      const path = join(dir, git, "refs", String(ref));
      if (statSync(path).isFile())
        out[`${git} ${ref}`] = readFileSync(path, "utf8");
    }
  }
  return out;
}

async function buildTemplate(): Promise<Template> {
  const dir = mkdtempSync(join(tmpdir(), "isomux-update-template-"));
  const c1 = join(dir, "c1");
  const repo = join(c1, "repo");
  mkdirSync(join(repo, "scripts"), { recursive: true });
  writeFileSync(
    join(repo, "package.json"),
    JSON.stringify({ name: "fake", packageManager: "bun@1.3.11" }),
  );
  writeFileSync(join(repo, "app.txt"), "old\n");
  writeFileSync(join(repo, "scripts", "update.sh"), "# fake updater v-old\n");
  await sh(
    repo,
    "git init -q -b main && git config user.email t@t && git config user.name T && git add . && git commit -qm c1",
  );
  const oldCommit = await sh(repo, "git rev-parse HEAD");
  await sh(c1, "git clone -q --bare repo origin.git");
  await sh(repo, `git remote add origin ${join(c1, "origin.git")}`);
  const c2 = join(dir, "c2");
  copyRepos(c1, c2);
  writeRelease(join(c2, "repo"));
  const newCommit = await sh(join(c2, "repo"), release(oldCommit));
  return { dir, oldCommit, newCommit, refs: templateRefs(dir) };
}

// Copies the checkout and its origin, and points the copy at its own origin.
function copyRepos(from: string, to: string): void {
  for (const name of ["repo", "origin.git"])
    cpSync(join(from, name), join(to, name), { recursive: true });
  const config = join(to, "repo", ".git", "config");
  const before = readFileSync(config, "utf8");
  const url = `url = ${join(from, "origin.git")}\n`;
  if (before.split(url).length !== 2)
    throw new Error(`the origin of ${from} is not in its config once`);
  writeFileSync(
    config,
    before.replace(url, () => `url = ${join(to, "origin.git")}\n`),
  );
}

// Build: origin bare repo with commit c1 (current install) and commit c2
// tagged as a release; the installed checkout sits detached at c1 with the
// release tag known only to origin (fetch must bring it).
async function buildFixture(opts: {
  newFiles?: Record<string, string>;
  readyAfterStarts?: number;
  failStarts?: number;
  mutateStateOnStart?: boolean;
  stopStaysActive?: boolean;
  caddyActive?: boolean;
  caddyUnitPresent?: boolean;
  /** /readyz answers 503 this many times after the office is up. */
  lateReadyPolls?: number;
}): Promise<Fixture> {
  const base = mkdtempSync(join(tmpdir(), "isomux-update-test-"));
  const repo = join(base, "repo");
  const shared = await (template ??= buildTemplate());
  const { oldCommit } = shared;
  let { newCommit } = shared;
  copyRepos(join(shared.dir, opts.newFiles ? "c1" : "c2"), base);
  if (opts.newFiles) {
    writeRelease(repo);
    // @BASE@ in a file stands for the fixture directory, for a fake target
    // installer the updater runs with `env -i` (it inherits no paths).
    for (const [name, content] of Object.entries(opts.newFiles)) {
      mkdirSync(dirname(join(repo, name)), { recursive: true });
      writeFileSync(join(repo, name), content.replaceAll("@BASE@", base));
    }
    newCommit = await sh(repo, release(oldCommit));
  }

  const stateRoot = join(base, "state", ".isomux");
  mkdirSync(stateRoot, { recursive: true });
  writeFileSync(join(stateRoot, "users.json"), '{"u1":{"name":"Morgan"}}\n');
  const profile = join(
    stateRoot,
    "opencode",
    "profiles",
    "shared",
    "data",
    "opencode",
  );
  mkdirSync(profile, { recursive: true });
  writeFileSync(join(profile, "auth.json"), "PROFILE_AUTH_CANARY_BEFORE\n", {
    mode: 0o600,
  });

  const snapshotDir = join(base, "snapshots");
  const statusDir = join(base, "status");
  const stubLog = join(base, "stub-calls.log");
  const progressLog = join(base, "progress-calls.log");
  const stubState = join(base, "service-state");
  const readyFlag = join(base, "ready-ok");
  writeFileSync(stubState, "active\n");

  const bin = join(base, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "systemctl"),
    `#!/usr/bin/env bash
echo "systemctl $*" >> "$STUB_LOG"
if [[ -f $PROGRESS_FILE ]]; then echo "systemctl $* $(cat "$PROGRESS_FILE")" >> "$PROGRESS_LOG"; fi
if [[ -n \${SIGNAL_AT:-} ]]; then signal-point "systemctl $*"; fi
[[ $1 == --user ]] && shift
case $1 in
  cat)
    if [[ $2 == caddy && "$CADDY_UNIT_PRESENT" != 1 ]]; then exit 4; fi
    ;;
  stop)
    [[ -n \${STOP_STAYS_ACTIVE:-} ]] || echo inactive > "$STUB_STATE"
    stops=$(grep -c "systemctl.* stop " "$STUB_LOG")
    if [[ -n \${FAIL_RECOVERY_STOP:-} ]] && ((stops >= 2)); then
      exit 1
    fi
    if [[ -n \${FAIL_STOPS:-} ]] && ((stops <= FAIL_STOPS)); then
      exit 1
    fi
    ;;
  start)
    starts=$(grep -c "systemctl.* start " "$STUB_LOG")
    if [[ -n \${FAIL_STARTS:-} ]] && ((starts <= FAIL_STARTS)); then
      echo inactive > "$STUB_STATE"
      exit 1
    fi
    echo active > "$STUB_STATE"
    if [[ -n \${READY_AFTER_STARTS:-} ]] && ((starts >= READY_AFTER_STARTS)); then
      touch "$READY_FLAG"
    fi
    # Only the FIRST start simulates the new version migrating state; the
    # rollback's start runs the old version, which must not re-pollute the
    # restored state root.
    if [[ -n \${MUTATE_STATE_ON_START:-} ]] && ((starts == 1)); then
      echo migrated > "$TEST_STATE_ROOT/migrated-marker"
      echo PROFILE_AUTH_CANARY_MIGRATED > "$TEST_STATE_ROOT/opencode/profiles/shared/data/opencode/auth.json"
    fi
    ;;
  is-enabled)
    if [[ -n \${STUB_DISABLED:-} ]]; then echo disabled; exit 1; fi
    echo enabled
    ;;
  is-active)
    if [[ $* == 'is-active --quiet caddy' ]]; then
      [[ "$CADDY_ACTIVE" == 1 ]]
      exit
    fi
    cat "$STUB_STATE"
    [[ $(cat "$STUB_STATE") == active ]] || exit 3
    ;;
esac
exit 0
`,
  );
  chmodSync(join(bin, "systemctl"), 0o755);
  writeFileSync(
    join(bin, "bun"),
    `#!/usr/bin/env bash
# The version this stub reports; a fake target installer switches Bun by
# writing a copy with another V.
V=1.3.11
[[ -n \${STUB_LOG:-} ]] && echo "bun $* (cwd=$PWD) v=$V" >> "$STUB_LOG"
if [[ -f \${PROGRESS_FILE:-} ]]; then echo "bun $* $(cat "$PROGRESS_FILE")" >> "$PROGRESS_LOG"; fi
if [[ -n \${SIGNAL_AT:-} ]]; then signal-point "bun $*"; fi
case $1 in
  --version) echo "$V" ;;
  install) [[ -e BREAK_INSTALL ]] && { echo "install broken" >&2; exit 1; } ;;
  run)
    [[ $2 == build:ui && -e BREAK_BUILD ]] && { echo "build broken" >&2; exit 1; }
    if [[ $2 == build:ui && -n \${BUILD_SLEEP:-} ]]; then sleep "$BUILD_SLEEP"; fi
    if [[ $2 == build:ui && -n \${BUILD_GATE:-} ]]; then
      until [[ -e $BUILD_GATE ]]; do sleep 0.05; done
    fi
    ;;
esac
exit 0
`,
  );
  chmodSync(join(bin, "bun"), 0o755);
  // Signals the updater from inside a stub call, so the signal lands in a
  // known step: bash runs the trap when that call, its foreground child,
  // ends. SIGNAL_AT holds one "SIG|nth|glob" line per signal: the nth call
  // that matches the glob sends SIG to the pid in updater.pid. sent.log
  // records each signal sent.
  const signalDir = join(base, "signal");
  mkdirSync(signalDir);
  writeFileSync(
    join(bin, "signal-point"),
    `#!/usr/bin/env bash
call=$1 i=0
while IFS='|' read -r sig nth glob; do
  i=$((i + 1))
  [[ -n $glob && $call == $glob ]] || continue
  n=$(($(cat "$SIGNAL_DIR/count-$i" 2>/dev/null || echo 0) + 1))
  echo "$n" > "$SIGNAL_DIR/count-$i"
  ((n == nth)) || continue
  for _ in $(seq 200); do [[ -s $SIGNAL_DIR/updater.pid ]] && break; sleep 0.025; done
  kill -"$sig" "$(cat "$SIGNAL_DIR/updater.pid")"
  echo "$sig at $call" >> "$SIGNAL_DIR/sent.log"
done <<<"$SIGNAL_AT"
exit 0
`,
  );
  chmodSync(join(bin, "signal-point"), 0o755);

  lateReady = opts.lateReadyPolls ?? 0;
  readyServer = Bun.serve({
    port: 0,
    fetch(req) {
      if (new URL(req.url).pathname === "/readyz" && existsSync(readyFlag)) {
        if (lateReady-- <= 0) return new Response(readyBody);
      }
      return new Response("not ready", { status: 503 });
    },
  });
  const port = readyServer.port!;

  const conf = join(base, "update.conf");
  writeFileSync(
    conf,
    `REPO_DIR=${repo}
REPO_URL=${join(base, "origin.git")}
SERVICE_NAME=isomux
SERVICE_KIND=user
STATE_ROOT=${stateRoot}
SNAPSHOT_DIR=${snapshotDir}
STATUS_DIR=${statusDir}
BUN=${join(bin, "bun")}
BASE_URL=http://127.0.0.1:${port}
UPDATER_PATH=${join(base, "installed-updater")}
READY_TIMEOUT_S=${opts.lateReadyPolls ? 3 : 0}
`,
  );

  const env: Record<string, string> = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    ISOMUX_UPDATE_CONF: conf,
    STUB_LOG: stubLog,
    PROGRESS_LOG: progressLog,
    PROGRESS_FILE: join(statusDir, "progress.json"),
    STUB_STATE: stubState,
    READY_FLAG: readyFlag,
    TEST_STATE_ROOT: stateRoot,
    SIGNAL_DIR: signalDir,
    READY_AFTER_STARTS: String(opts.readyAfterStarts ?? 1),
    FAIL_STARTS: String(opts.failStarts ?? 0),
    CADDY_ACTIVE: opts.caddyActive === false ? "0" : "1",
    CADDY_UNIT_PRESENT: opts.caddyUnitPresent === false ? "0" : "1",
  };
  if (opts.mutateStateOnStart) env.MUTATE_STATE_ON_START = "1";
  if (opts.stopStaysActive) env.STOP_STAYS_ACTIVE = "1";

  return {
    base,
    repo,
    stateRoot,
    snapshotDir,
    statusDir,
    stubLog,
    progressLog,
    readyFlag,
    conf,
    port,
    oldCommit,
    newCommit,
    env,
  };
}

// Async on purpose: the readiness server lives in THIS process, and a
// blocking spawnSync would freeze the event loop so its fetch handler could
// never answer update.sh's curl polls (verified: curl times out against an
// in-process Bun.serve while spawnSync blocks).
async function runUpdate(
  args: string[],
  updateSh = UPDATE_SH,
): Promise<{
  code: number;
  out: string;
}> {
  const proc = Bun.spawn(["bash", updateSh, ...args], {
    env: fx.env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, out: `${out}\n${err}` };
}

// Makes update.sh's 2 s between two readiness polls short.
function shortenSleeps(): void {
  writeFileSync(
    join(fx.base, "bin", "sleep"),
    "#!/bin/sh\nexec /usr/bin/sleep 0.2\n",
    { mode: 0o755 },
  );
}

// The commit of the detached checkout.
function head(): string {
  const at = readFileSync(join(fx.repo, ".git", "HEAD"), "utf8").trim();
  if (!/^[0-9a-f]{40}$/.test(at))
    throw new Error(`the checkout is not at a commit: ${at}`);
  return at;
}

function stubCalls(): string[] {
  return existsSync(fx.stubLog)
    ? readFileSync(fx.stubLog, "utf8").trim().split("\n")
    : [];
}

function status(): Record<string, string> {
  return JSON.parse(readFileSync(join(fx.statusDir, "status.json"), "utf8"));
}

interface Progress {
  attempt: string;
  phase: string;
  result: string;
  pid: number;
  pidStart: string;
  boot: string;
  target?: string;
  started?: number;
  phases?: [string, number][];
  ended?: number;
  message?: string;
}

// The phases this run's log entered ("--- <phase>" lines), in order.
function loggedPhases(out: string): string[] {
  return [...out.matchAll(/^\[isomux-update\] --- ([a-z-]+)$/gm)].map(
    (m) => m[1],
  );
}

function progressPath(): string {
  return join(fx.statusDir, "progress.json");
}

function progress(): Progress {
  return JSON.parse(readFileSync(progressPath(), "utf8"));
}

// [call, published progress] pairs recorded by the stubs, in call order.
function progressAtCalls(): { call: string; progress: Progress }[] {
  if (!existsSync(fx.progressLog)) return [];
  return readFileSync(fx.progressLog, "utf8")
    .trim()
    .split("\n")
    .map((line) => {
      const at = line.indexOf("{");
      return {
        call: line.slice(0, at).trim(),
        progress: JSON.parse(line.slice(at)) as Progress,
      };
    });
}

function disposeFixture(): void {
  readyBody = "ok\n";
  readyServer?.stop(true);
  readyServer = null;
  rmSync(fx.base, { recursive: true, force: true });
}

afterEach(disposeFixture);

afterAll(async () => {
  if (!template) return;
  const { dir, refs } = await template;
  const now = templateRefs(dir);
  rmSync(dir, { recursive: true, force: true });
  expect(now).toEqual(refs);
});

describe("update.sh happy path", () => {
  beforeEach(async () => {
    fx = await buildFixture({});
  });

  it("fetches the tag, builds, restarts without a state snapshot, reports ok", async () => {
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.out).toContain("updated");
    expect(r.code).toBe(0);
    expect(head()).toBe(fx.newCommit);

    // stop strictly before start; exactly one of each.
    const svcOps = stubCalls().filter((l) => / (stop|start) /.test(l));
    expect(svcOps).toEqual([
      "systemctl --user stop isomux",
      "systemctl --user start isomux",
    ]);

    // No state snapshot: nothing is written to the snapshot directory, and
    // the state root stays in place untouched.
    expect(existsSync(fx.snapshotDir)).toBe(false);
    expect(r.out).not.toContain("--- snapshot");
    expect(readFileSync(join(fx.stateRoot, "users.json"), "utf8")).toBe(
      '{"u1":{"name":"Morgan"}}\n',
    );
    expect(
      readFileSync(
        join(fx.stateRoot, "opencode/profiles/shared/data/opencode/auth.json"),
        "utf8",
      ),
    ).toBe("PROFILE_AUTH_CANARY_BEFORE\n");

    // Install + build ran for the target.
    const bunOps = stubCalls().filter((l) => l.startsWith("bun"));
    expect(bunOps.some((l) => l.includes("install --frozen-lockfile"))).toBe(
      true,
    );
    expect(bunOps.some((l) => l.includes("run build:ui"))).toBe(true);

    expect(status().result).toBe("ok");
    // The tag lands in the checkout, not just in FETCH_HEAD: server/version.ts
    // identifies the running release with `git tag --points-at HEAD`, so
    // without it the updated box reports a bare sha and the release banner
    // never stops offering the release it is already running.
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("v2026.7.20");
    // The fixture is a user-kind box, so the system-dependency sync stays out
    // of the way (it needs root); sync_system_deps itself is covered in
    // update-deps-sync.test.ts.
    expect(r.out).toContain("SERVICE_KIND=user: skipping");
    // The installed updater copy was refreshed from the NEW checkout.
    expect(readFileSync(join(fx.base, "installed-updater"), "utf8")).toContain(
      "v-new",
    );
    // A finished update leaves no record of an update in flight.
    expect(readJournal()).toBeNull();
  });

  it("publishes each phase of one attempt to the progress file, ending ok", async () => {
    // The build takes over a second, so its phase and the next one start in
    // different seconds.
    fx.env.BUILD_SLEEP = "1.2";
    const t0 = Math.floor(Date.now() / 1000);
    const r = await runUpdate(["v2026.7.20"]);
    const t1 = Math.ceil(Date.now() / 1000);
    expect(r.code).toBe(0);
    const seen = progressAtCalls();
    const at = (call: string) => seen.find((s) => s.call.startsWith(call));
    expect(at("bun install")?.progress.phase).toBe("install");
    expect(at("bun run build:ui")?.progress.phase).toBe("build");
    expect(at("systemctl --user stop")?.progress.phase).toBe("stop");
    expect(at("systemctl --user start")?.progress.phase).toBe("start");
    for (const s of seen) expect(s.progress.result).toBe("running");
    // Only a failed record carries the updater's message.
    for (const s of seen) expect(s.progress).not.toHaveProperty("message");
    const attempts = new Set(seen.map((s) => s.progress.attempt));
    expect(attempts.size).toBe(1);

    const last = progress();
    expect([...attempts]).toEqual([last.attempt]);
    expect(last.attempt).toMatch(/^[a-f0-9]{32}$/);
    expect(last.phase).toBe("finalize");
    expect(last.result).toBe("ok");
    expect(statMode(progressPath())).toBe(0o644);
    // The process identity the server checks names this run's shell.
    expect(Number.isInteger(last.pid)).toBe(true);
    expect(last.pidStart).toMatch(/^[0-9]+$/);
    expect(last.boot).toBe(
      readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim(),
    );
    // Only generated fields: no message, path or free text. The target is
    // the validated CalVer tag.
    expect(Object.keys(last).sort()).toEqual(
      [
        "attempt",
        "boot",
        "phase",
        "pid",
        "pidStart",
        "result",
        "target",
        "started",
        "phases",
        "ended",
      ].sort(),
    );
    expect(last.target).toBe("v2026.7.20");

    // The times, in epoch seconds: the start, each phase as it was entered,
    // and the end.
    const started = last.started!;
    expect(Number.isInteger(started)).toBe(true);
    expect(started).toBeGreaterThanOrEqual(t0);
    expect(started).toBeLessThanOrEqual(t1);
    const phases = last.phases!;
    expect(phases.map(([p]) => p)).toEqual(loggedPhases(r.out));
    expect(phases.map(([p]) => p)).toContain("build");
    let prev = started;
    for (const [p, at] of phases) {
      expect([p, Number.isInteger(at)]).toEqual([p, true]);
      expect([p, at >= prev]).toEqual([p, true]);
      prev = at;
    }
    const ended = last.ended!;
    expect(Number.isInteger(ended)).toBe(true);
    expect(ended).toBeGreaterThanOrEqual(prev);
    expect(ended).toBeLessThanOrEqual(t1);
    const phaseAt = (p: string) => phases.find(([q]) => q === p)![1];
    expect(phaseAt("stop") - phaseAt("build")).toBeGreaterThanOrEqual(1);
    // While it runs, the record carries the same start and the phases so
    // far, and no end.
    const atStop = seen.find((s) =>
      s.call.startsWith("systemctl --user stop"),
    )!.progress;
    expect(atStop.started).toBe(started);
    expect(atStop.phases?.at(-1)?.[0]).toBe("stop");
    expect(atStop).not.toHaveProperty("ended");
    // A no-dot temp file is all that may remain.
    expect(
      readdirSync(fx.statusDir).filter((f) => f.startsWith(".progress.")),
    ).toEqual([]);
  });

  it("waits for an office that answers after its first readiness poll", async () => {
    disposeFixture();
    fx = await buildFixture({ lateReadyPolls: 1 });
    shortenSleeps();
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(status().result).toBe("ok");
    expect(head()).toBe(fx.newCommit);
  });

  it("runs on a conf with no snapshot or state keys", async () => {
    writeFileSync(
      fx.conf,
      readFileSync(fx.conf, "utf8")
        .replace(/^STATE_ROOT=.*\n/m, "")
        .replace(/^SNAPSHOT_DIR=.*\n/m, ""),
    );
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(status().result).toBe("ok");
  });

  it("a progress publication failure never changes the update", async () => {
    // mktemp fails for the progress file only.
    const bin = join(fx.base, "bin");
    writeFileSync(
      join(bin, "mktemp"),
      `#!/usr/bin/env bash
[[ $* == *.progress.* ]] && exit 1
exec /usr/bin/mktemp "$@"
`,
      { mode: 0o755 },
    );
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(head()).toBe(fx.newCommit);
    expect(status().result).toBe("ok");
    expect(existsSync(progressPath())).toBe(false);
  });

  it("an updater that loses the lock never overwrites the live attempt", async () => {
    mkdirSync(fx.statusDir, { recursive: true });
    const live =
      '{"attempt":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","phase":"build","result":"running","pid":1,"pidStart":"1","boot":"x"}\n';
    writeFileSync(progressPath(), live);
    const holder = Bun.spawn(
      ["flock", join(fx.statusDir, "lock"), "sleep", "30"],
      { stdout: "ignore", stderr: "ignore" },
    );
    try {
      // Wait until the holder has the lock.
      for (let i = 0; i < 50; i++) {
        const probe = Bun.spawnSync([
          "flock",
          "-n",
          join(fx.statusDir, "lock"),
          "true",
        ]);
        if (probe.exitCode !== 0) break;
        await Bun.sleep(20);
      }
      const r = await runUpdate(["v2026.7.20"]);
      expect(r.code).not.toBe(0);
      expect(r.out).toContain("another update is already running");
      expect(readFileSync(progressPath(), "utf8")).toBe(live);
    } finally {
      holder.kill();
      await holder.exited;
    }
  });

  it("a stopped updater reports a failed attempt", async () => {
    // The build waits for this file, so the stop lands inside it.
    fx.env.BUILD_GATE = join(fx.base, "build-gate");
    const proc = Bun.spawn(["bash", UPDATE_SH, "v2026.7.20"], {
      env: fx.env,
      stdout: "pipe",
      stderr: "pipe",
    });
    // Signal while the build runs, the long step a stop lands in. (Bash can
    // fail to run a trap that lands inside a command substitution; the
    // server's process-identity check covers that case.)
    for (let i = 0; i < 200; i++) {
      if (stubCalls().some((l) => l.startsWith("bun run build:ui"))) break;
      await Bun.sleep(25);
    }
    expect(progress().phase).toBe("build");
    proc.kill("SIGTERM");
    // Bash runs the trap when the build, its foreground child, ends.
    writeFileSync(fx.env.BUILD_GATE, "");
    const code = await proc.exited;
    expect(code).not.toBe(0);
    expect(progress().result).toBe("failed");
    expect(status().result).toBe("failed");
    expect(status().message).toContain("stopped during build");
    // The stop runs the build phase's recovery: the old code is back on
    // disk, built, and the office that kept running it was never touched.
    expect(head()).toBe(fx.oldCommit);
    expect(buildSteps()).toEqual([
      "install 1.3.11",
      "build 1.3.11",
      "install 1.3.11",
      "build 1.3.11",
    ]);
    expect(readJournal()).toBeNull();
    // A stopped attempt still ends, in the phase it stopped in.
    const last = progress();
    expect(last.phases?.at(-1)?.[0]).toBe("build");
    expect(last.ended).toBeGreaterThanOrEqual(last.phases!.at(-1)![1]);
  });

  it("no-op when already on the target tag, as a new attempt", async () => {
    expect((await runUpdate(["v2026.7.20"])).code).toBe(0);
    const first = progress().attempt;
    rmSync(fx.stubLog);
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(progress().attempt).not.toBe(first);
    expect(r.out).toContain("already on");
    expect(r.out).not.toContain("--- deps");
    // Nothing lags, so no record is written again.
    expect(loggedPhases(r.out)).not.toContain("finalize");
    expect(stubCalls().filter((l) => / stop /.test(l))).toEqual([]);
    // A terminal result, so no screen waits on a run that already ended.
    expect(progress().result).toBe("ok");
  });

  it("a tagged box with no dependency record syncs once, then no-ops", async () => {
    // An older updater moved this box to the target and recorded the tag,
    // but never ran the target's dependency sync. The tag must not stand in
    // for the sync.
    await sh(fx.repo, "git fetch -q --tags origin");
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("--- deps");
    expect(r.out).toContain("SERVICE_KIND=user: skipping");
    // A missing record is the expected first state, not an error to print.
    expect(r.out).not.toContain("deps-synced");
    expect(stubCalls().filter((l) => / stop /.test(l)).length).toBe(1);
    expect(stubCalls().filter((l) => / start /.test(l)).length).toBe(1);
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("v2026.7.20");
    expect(status().result).toBe("ok");

    rmSync(fx.stubLog);
    const again = await runUpdate(["v2026.7.20"]);
    expect(again.code).toBe(0);
    expect(again.out).not.toContain("--- deps");
    expect(stubCalls().filter((l) => / stop /.test(l))).toEqual([]);
  });

  it("a failed sync on a tagged box is not recorded, so the next run syncs", async () => {
    await sh(fx.repo, "git fetch -q --tags origin");
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    const failingUpdater = join(fx.base, "failing-updater");
    const source = readFileSync(UPDATE_SH, "utf8");
    const changed = source.replace(
      "sync_system_deps() {\n",
      "sync_system_deps() {\n  return 42\n",
    );
    expect(changed).not.toBe(source);
    writeFileSync(failingUpdater, changed, { mode: 0o700 });

    const first = await runUpdate(["v2026.7.20"], failingUpdater);
    expect(first.code).not.toBe(0);
    expect(first.out).toContain("--- deps");
    expect(stubCalls().filter((l) => / stop /.test(l))).toEqual([]);
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("v2026.7.20");

    const retry = await runUpdate(["v2026.7.20"]);
    expect(retry.code).toBe(0);
    expect(retry.out).toContain("--- deps");
    expect(status().result).toBe("ok");
  });

  it("a failed restart after the sync is not recorded, so the next run syncs", async () => {
    fx.env.FAIL_STARTS = "1";
    await sh(fx.repo, "git fetch -q --tags origin");
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);

    const first = await runUpdate(["v2026.7.20"]);
    expect(first.code).not.toBe(0);
    expect(first.out).toContain("--- deps");
    expect(status().result).toBe("failed");
    // The tag was already there, so the failure leaves it in place.
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("v2026.7.20");

    // The stub fails only the first start of the fixture.
    const retry = await runUpdate(["v2026.7.20"]);
    expect(retry.code).toBe(0);
    expect(retry.out).toContain("--- deps");
    expect(status().result).toBe("ok");
  });

  it("a recorded sync is not redone when only the tag is missing", async () => {
    expect((await runUpdate(["v2026.7.20"])).code).toBe(0);
    await sh(fx.repo, "git tag -d v2026.7.20");
    rmSync(fx.stubLog);

    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("--- deps");
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("v2026.7.20");
    expect(stubCalls().filter((l) => / stop /.test(l)).length).toBe(1);
    expect(stubCalls().filter((l) => / start /.test(l)).length).toBe(1);
  });

  it("re-running on the target repairs a checkout with no local tag", async () => {
    // The repair path for boxes updated before the tag was recorded: they sit
    // on the right commit with no tag, so they report a bare sha and keep
    // being offered the release they run. Writing the tag ahead of the
    // already-on-target exit is what makes a plain re-run fix them.
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("");
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("recorded the release tag");
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("v2026.7.20");
    // A pre-deps-sync updater leaves exactly this shape after its first update:
    // current code and updater, but no tag and none of the target's new system
    // dependencies. The repair run must attempt target deps sync before it
    // restarts. This user-kind fixture skips the root-only body, which has its
    // own focused coverage in update-deps-sync.test.ts.
    expect(r.out).toContain("--- deps");
    expect(r.out).toContain("SERVICE_KIND=user: skipping");
    // The office reads its version once per process, so the tag alone changes
    // nothing a user can see: the repair is only finished after a restart, and
    // one is enough.
    expect(stubCalls().filter((l) => / stop /.test(l)).length).toBe(1);
    expect(stubCalls().filter((l) => / start /.test(l)).length).toBe(1);
  });

  it("a failed repair restores the absent tag so the next run retries deps", async () => {
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("");

    // Force only the target-dependency seam to fail in a temp copy of the
    // real updater. No product-only test switch reaches the root-running
    // updater, and the unchanged remainder is the branch under test.
    const failingUpdater = join(fx.base, "failing-updater");
    const source = readFileSync(UPDATE_SH, "utf8");
    const changed = source.replace(
      "sync_system_deps() {\n",
      "sync_system_deps() {\n  return 42\n",
    );
    expect(changed).not.toBe(source);
    writeFileSync(failingUpdater, changed, { mode: 0o700 });

    const first = await runUpdate(["v2026.7.20"], failingUpdater);
    expect(first.code).not.toBe(0);
    expect(first.out).toContain("--- deps");
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("");

    const retry = await runUpdate(["v2026.7.20"], failingUpdater);
    expect(retry.code).not.toBe(0);
    expect(retry.out).toContain("--- deps");
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("");
  });

  it("a stop timeout restores the absent tag so retries cannot report a no-op", async () => {
    disposeFixture();
    fx = await buildFixture({ stopStaysActive: true });
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("");

    // Keep the production timeout fixed while making this sandbox failure
    // quick. The full source line is unique, so this cannot also shorten the
    // separate rollback stop-wait deadline.
    const timeoutLine = "  local deadline=$((SECONDS + 60)) state";
    const source = readFileSync(UPDATE_SH, "utf8");
    expect(source.split(timeoutLine)).toHaveLength(2);
    const timedUpdater = join(fx.base, "timed-updater");
    writeFileSync(
      timedUpdater,
      source.replace(timeoutLine, "  local deadline=$((SECONDS + 0)) state"),
      { mode: 0o700 },
    );

    const first = await runUpdate(["v2026.7.20"], timedUpdater);
    expect(first.code).not.toBe(0);
    expect(first.out).toContain(
      "service did not stop within 60s (state: active)",
    );
    expect(first.out).not.toContain("already on v2026.7.20; nothing to do");
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("");
    expect(status().result).toBe("failed");

    const retry = await runUpdate(["v2026.7.20"], timedUpdater);
    expect(retry.code).not.toBe(0);
    expect(retry.out).toContain("--- deps");
    expect(retry.out).not.toContain("already on v2026.7.20; nothing to do");
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("");
    expect(status().result).toBe("failed");
  });

  it("a failed first start restores the tag and recovers the office", async () => {
    fx.env.FAIL_STARTS = "1";
    // The recovery stop also reports failure. Its guard must keep `set -e`
    // from skipping the second start and the honest final message.
    fx.env.FAIL_RECOVERY_STOP = "1";
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);

    const r = await runUpdate(["v2026.7.20"]);

    expect(r.code).not.toBe(0);
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("");
    expect(stubCalls().filter((line) => / start /.test(line))).toHaveLength(2);
    expect(r.out).toContain("a second start brought isomux back up");
    expect(r.out).toContain("re-run the update to finish the repair");
    expect(status().result).toBe("failed");
  });

  it("reports the office down when the recovery start also fails", async () => {
    fx.env.FAIL_STARTS = "2";
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);

    const r = await runUpdate(["v2026.7.20"]);

    expect(r.code).not.toBe(0);
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("");
    expect(stubCalls().filter((line) => / start /.test(line))).toHaveLength(2);
    expect(r.out).toContain("the office is still down");
    expect(status().result).toBe("failed");
  });

  it("does not claim recovery until the office answers", async () => {
    fx.env.FAIL_STARTS = "1";
    fx.env.READY_AFTER_STARTS = "3";
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);

    const r = await runUpdate(["v2026.7.20"]);

    expect(r.code).not.toBe(0);
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("");
    expect(stubCalls().filter((line) => / start /.test(line))).toHaveLength(2);
    expect(r.out).toContain("the office is still down");
    expect(r.out).not.toContain("a second start brought isomux back up");
    expect(status().result).toBe("failed");
  });

  // The repair's restart fails and its provisional tag cannot be put back:
  // a git shim refuses the restore's update-ref (the only one that names the
  // provisional commit as the old value, or deletes). The final message must
  // name a command that puts the tag back, and with that command run, the
  // next update must finish the repair. `oldTag` is the commit the checkout's
  // tag pointed at before the run, or null for no tag.
  async function unrestorableTagRepair(oldTag: string | null): Promise<void> {
    const tagRef = "refs/tags/v2026.7.20";
    const tagCommit = async () =>
      (await sh(
        fx.repo,
        `git rev-parse -q --verify '${tagRef}^{commit}' || true`,
      )) || null;
    if (oldTag) await sh(fx.repo, `git tag -f v2026.7.20 ${oldTag}`);
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    expect(await tagCommit()).toBe(oldTag);

    const realGit = Bun.which("git");
    expect(realGit).not.toBeNull();
    writeFileSync(
      join(fx.base, "bin", "git"),
      `#!/usr/bin/env bash
if [[ -n \${BREAK_TAG_RESTORE:-} ]]; then
  for ((i = 1; i <= $#; i++)); do
    [[ \${!i} == update-ref ]] || continue
    rest=("\${@:i+1}")
    if [[ \${rest[0]} == -d || \${#rest[@]} -ge 3 ]]; then
      echo "fatal: cannot lock ref" >&2
      exit 128
    fi
  done
fi
exec "$REAL_GIT" "$@"
`,
      { mode: 0o755 },
    );
    fx.env.REAL_GIT = realGit!;
    fx.env.BREAK_TAG_RESTORE = "1";
    fx.env.FAIL_STARTS = "1";

    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(status().phase).toBe("recovery-failed");
    expect(
      progress()
        .phases?.map(([p]) => p)
        .slice(-2),
    ).toEqual(["restart", "recovery-failed"]);
    // The condition: the restore failed, so the provisional tag is left.
    expect(await tagCommit()).toBe(fx.newCommit);

    // The member runs the one command the message quotes, with the cause of
    // the failed restore gone (no shim on the member's PATH).
    const named = [...status().message.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect(named).toHaveLength(1);
    await sh(fx.base, named[0]);
    expect(await tagCommit()).toBe(oldTag);

    // Then the update again: the repair arm runs and lands.
    delete fx.env.BREAK_TAG_RESTORE;
    fx.env.FAIL_STARTS = "0";
    const retry = await runUpdate(["v2026.7.20"]);
    expect(retry.code).toBe(0);
    expect(status().result).toBe("ok");
    expect(loggedPhases(retry.out)).toContain("restart");
    expect(head()).toBe(fx.newCommit);
    expect(await tagCommit()).toBe(fx.newCommit);
    expect(readFileSync(join(fx.base, "service-state"), "utf8").trim()).toBe(
      "active",
    );
  }

  it("a repair whose tag cannot be restored names the command that deletes the tag it created", async () => {
    await unrestorableTagRepair(null);
  });

  it("a repair whose tag cannot be restored names the command that puts the old tag back", async () => {
    await unrestorableTagRepair(fx.oldCommit);
  });
});

describe("update.sh validation", () => {
  beforeEach(async () => {
    fx = await buildFixture({});
  });

  it("refuses a non-CalVer target", async () => {
    const r = await runUpdate(["main"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("CalVer");
    expect(stubCalls()).toEqual([]);
    expect(head()).toBe(fx.oldCommit);
  });

  it("refuses an unknown tag, service untouched", async () => {
    const r = await runUpdate(["v2099.1.1"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("not found at");
    expect(head()).toBe(fx.oldCommit);
    expect(stubCalls().filter((l) => / (stop|start) /.test(l))).toEqual([]);
  });

  it("refuses a dirty checkout", async () => {
    writeFileSync(join(fx.repo, "app.txt"), "local edit\n");
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("dirty");
  });

  it("a local-only tag in the service checkout is never accepted", async () => {
    // Reviewer regression (finding 2): a CalVer tag planted in the
    // service-user-writable checkout, absent upstream, must be refused -
    // the configured upstream is the only tag authority.
    await sh(fx.repo, `git tag -a v2026.7.30 -m planted ${fx.oldCommit}`);
    const r = await runUpdate(["v2026.7.30"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("not found at");
    expect(head()).toBe(fx.oldCommit);
    expect(stubCalls().filter((l) => / (stop|start) /.test(l))).toEqual([]);
  });

  it("a tag that moved upstream is refused", async () => {
    // First update pins v2026.7.20 into the trust repo; then the tag is
    // force-moved upstream. The non-forced trust fetch must refuse it.
    expect((await runUpdate(["v2026.7.20"])).code).toBe(0);
    await sh(
      fx.base,
      `git -C origin.git tag -f v2026.7.20 ${fx.oldCommit} 2>/dev/null || git -C origin.git update-ref refs/tags/v2026.7.20 ${fx.oldCommit}`,
    );
    const r = await runUpdate(["v2026.7.20", "--allow-downgrade"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("not found at");
    expect(head()).toBe(fx.newCommit);
  });

  it("conf values are data, never code: an injection in REPO_URL is inert and refused", async () => {
    // Reviewer regression (config injection): the conf used to be sourced;
    // a value with shell syntax would have executed as the updater's user
    // (root on VPS boxes). The literal parser stores it as a string and the
    // REPO_URL charset validation refuses it.
    writeFileSync(
      fx.conf,
      readFileSync(fx.conf, "utf8").replace(
        /REPO_URL=.*/,
        `REPO_URL=$(touch ${join(fx.base, "pwned")})`,
      ),
    );
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("not a plain git URL/path");
    expect(existsSync(join(fx.base, "pwned"))).toBe(false);
  });

  it("a multi-line conf value fails closed as an unknown key", async () => {
    writeFileSync(
      fx.conf,
      readFileSync(fx.conf, "utf8").replace(
        /SERVICE_NAME=.*/,
        `SERVICE_NAME=isomux\nEVIL_KEY=1`,
      ),
    );
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("unknown key");
  });
});

// The failure message on the progress file (task 0cee48c9): the office
// reads it and shows it on the failed update screen, so a member can report
// the failure without a shell. The file goes to every session of the office,
// so the updater cleans the message here: it is the boundary.
describe("update.sh failure message on the progress file", () => {
  beforeEach(async () => {
    fx = await buildFixture({});
  });

  function useRepoDir(dir: string): void {
    const conf = readFileSync(fx.conf, "utf8");
    expect(conf).toContain(`REPO_DIR=${fx.repo}\n`);
    renameSync(fx.repo, dir);
    writeFileSync(
      fx.conf,
      conf.replace(`REPO_DIR=${fx.repo}\n`, `REPO_DIR=${dir}\n`),
    );
    fx.repo = dir;
  }

  it("a dirty checkout fails in validate with a message that names the first changed files", async () => {
    // Letters, not digits, so the count of the rest is the only number. The
    // non-ASCII letter must stay readable (no octal quoting).
    const names = [..."abcdefgh"].map((c) => `zz-local-${c}é.txt`);
    for (const n of names) writeFileSync(join(fx.repo, n), "x\n");
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    const p = progress();
    expect([p.result, p.phase]).toEqual(["failed", "validate"]);
    const m = p.message ?? "";
    // The updater's own message, as the root-only status.json keeps it
    // (nothing in it needs cleaning).
    expect(m).toBe(status().message);
    expect(m).toContain(fx.repo);
    // git lists untracked files sorted: the first five by name, then how
    // many more.
    expect(names.filter((n) => m.includes(n))).toEqual(names.slice(0, 5));
    expect(m.replaceAll(fx.repo, "").match(/\d+/g)).toEqual(["3"]);
  });

  it("control characters in the message never break the progress file", async () => {
    // ESC, DEL, CR, a quote and a backslash in the checkout's path reach the
    // message through REPO_DIR. A raw control character in a JSON string
    // makes the whole file unreadable, which would hide the failure.
    useRepoDir(join(fx.base, 're\x1bpo\x7f\rq"x\\y'));
    writeFileSync(join(fx.repo, "app.txt"), "local edit\n");
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    const raw = readFileSync(progressPath(), "utf8");
    const p = JSON.parse(raw) as Progress;
    expect([p.result, p.phase]).toEqual(["failed", "validate"]);
    const m = p.message ?? "";
    expect(m).toContain("app.txt");
    expect(m).toContain(join(fx.base, "re"));
    const unsafe = [...m].filter((c) => {
      const code = c.charCodeAt(0);
      return code < 0x20 || code === 0x7f || c === '"' || c === "\\";
    });
    expect(unsafe).toEqual([]);
    // The office reads the same record, message included.
    expect(parseProgress(raw)?.message).toBe(m);
  });

  it("a URL's credentials never reach the progress file", async () => {
    // A token that holds an @ itself: everything up to the last @ before the
    // host goes.
    const secretUrl = "https://isomux-user:s3cr3t@part2@127.0.0.1:9/isomux.git";
    const conf = readFileSync(fx.conf, "utf8");
    expect(conf).toMatch(/^REPO_URL=/m);
    writeFileSync(
      fx.conf,
      conf.replace(/^REPO_URL=.*$/m, `REPO_URL=${secretUrl}`),
    );
    fx.env.GIT_TERMINAL_PROMPT = "0";
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    const p = progress();
    expect([p.result, p.phase]).toEqual(["failed", "fetch"]);
    expect(p.message ?? "").toContain("https://127.0.0.1:9/isomux.git");
    const raw = readFileSync(progressPath(), "utf8");
    for (const secret of ["isomux-user", "s3cr3t", "part2"]) {
      expect([secret, raw.includes(secret)]).toEqual([secret, false]);
    }
  });

  it("a long message is cut to 1000 bytes, and the office keeps it", async () => {
    // In a UTF-8 locale a cut by characters keeps this message whole (about
    // 350 characters, 1300 bytes); the cut must count bytes.
    fx.env.LC_ALL = "C.UTF-8";
    for (const c of "abcde") {
      writeFileSync(join(fx.repo, `${c}${"😀".repeat(60)}.txt`), "x\n");
    }
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    const bytes = readFileSync(progressPath());
    const key = Buffer.from('"message":"');
    const at = bytes.indexOf(key);
    expect(at).toBeGreaterThan(-1);
    const start = at + key.length;
    const length = bytes.indexOf('"', start) - start;
    expect(length).toBeLessThanOrEqual(1000);
    // Cut, not dropped.
    expect(length).toBeGreaterThan(900);
    const raw = bytes.toString("utf8");
    const p = JSON.parse(raw) as Progress;
    expect(p.result).toBe("failed");
    expect(p.message ?? "").toContain(fx.repo);
    // A cut inside a character still leaves a message the office keeps.
    expect(parseProgress(raw)?.message).toBe(p.message!);
  });
});

describe("update.sh downgrade guard", () => {
  beforeEach(async () => {
    fx = await buildFixture({ readyAfterStarts: 1 });
    // Make the CURRENT checkout the newer commit and target the older tag:
    // tag c1 as an older release on origin, sit at c2.
    await sh(fx.repo, `git tag -a v2026.7.18 -m old ${fx.oldCommit}`);
    await sh(fx.repo, "git push -q origin --tags");
    await sh(fx.repo, "git tag -d v2026.7.18");
    await sh(fx.repo, "git fetch -q --tags origin");
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
  });

  it("refuses without --allow-downgrade, proceeds with it", async () => {
    const refused = await runUpdate(["v2026.7.18"]);
    expect(refused.code).not.toBe(0);
    expect(refused.out).toContain("--allow-downgrade");
    expect(head()).toBe(fx.newCommit);

    const r = await runUpdate(["v2026.7.18", "--allow-downgrade"]);
    expect(r.code).toBe(0);
    expect(head()).toBe(fx.oldCommit);
  });
});

// The root-owned record of the installed release. Its name is the protocol
// between the installer, the updater and these tests.
function recordPath(): string {
  return join(fx.statusDir, "installed-release");
}

function writeRecord(content: string): void {
  mkdirSync(fx.statusDir, { recursive: true });
  writeFileSync(recordPath(), content);
}

function readRecord(): string | null {
  return existsSync(recordPath())
    ? readFileSync(recordPath(), "utf8").trim()
    : null;
}

// What an update before the fix leaves behind: the root-owned trust repo
// holds the tag it installed, and no record exists.
async function seedTrust(tag: string): Promise<void> {
  const trust = join(fx.statusDir, "trust.git");
  mkdirSync(fx.statusDir, { recursive: true });
  await sh(fx.base, `git init -q --bare ${trust}`);
  await sh(
    fx.base,
    `git -C ${trust} fetch -q --depth 1 ${join(fx.base, "origin.git")} refs/tags/${tag}:refs/tags/${tag}`,
  );
}

async function ancestry(older: string): Promise<string> {
  return await sh(
    fx.repo,
    `git merge-base --is-ancestor ${older} HEAD && echo ancestor || echo not-ancestor`,
  );
}

// Each leaves the service checkout clean, and each hides the older release
// from the ancestry walk in the checkout. Run as the service user, which
// owns the checkout.
const TAMPERS: Record<string, string> = {
  graft: "git replace --graft HEAD",
  shallow: "git rev-parse HEAD > .git/shallow",
  orphan: "git checkout -q --orphan tamper && git commit -qm orphan",
};

const INSTALLED_UPDATER = "# installed updater marker\n";

describe("update.sh root-side downgrade basis", () => {
  beforeEach(async () => {
    // Same layout as the downgrade guard: v2026.7.18 at c1, v2026.7.20 at
    // c2, the checkout at c2 with both tags.
    fx = await buildFixture({ readyAfterStarts: 1 });
    await sh(fx.repo, `git tag -a v2026.7.18 -m old ${fx.oldCommit}`);
    await sh(fx.repo, "git push -q origin --tags");
    await sh(fx.repo, "git tag -d v2026.7.18");
    await sh(fx.repo, "git fetch -q --tags origin");
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    writeFileSync(join(fx.base, "installed-updater"), INSTALLED_UPDATER);
    expect(await ancestry(fx.oldCommit)).toBe("ancestor");
  });

  // A tamper can leave the checkout on a branch, so git says its commit.
  const atCommit = () => sh(fx.repo, "git rev-parse HEAD");

  async function tamper(name: string): Promise<string> {
    await sh(fx.repo, TAMPERS[name]!);
    // The enabling condition: the checkout passes the clean check, and its
    // history no longer shows the older release.
    expect(await sh(fx.repo, "git status --porcelain")).toBe("");
    expect(await ancestry(fx.oldCommit)).toBe("not-ancestor");
    return await atCommit();
  }

  async function expectRefused(
    r: { code: number; out: string },
    headBefore: string,
  ): Promise<void> {
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("--allow-downgrade");
    expect(status().result).toBe("failed");
    expect(await atCommit()).toBe(headBefore);
    expect(readFileSync(join(fx.base, "installed-updater"), "utf8")).toBe(
      INSTALLED_UPDATER,
    );
    expect(stubCalls().filter((l) => / (stop|start) /.test(l))).toEqual([]);
  }

  for (const name of Object.keys(TAMPERS)) {
    it(`the ${name} tamper does not let an older release pass the record`, async () => {
      writeRecord("v2026.7.20\n");
      const before = await tamper(name);
      await expectRefused(await runUpdate(["v2026.7.18"]), before);
      expect(readRecord()).toBe("v2026.7.20");
    });
  }

  it("a checkout moved to the older release gets no root-side repair of it", async () => {
    writeRecord("v2026.7.20\n");
    // Clean, and the target is now the checkout's own HEAD and tag.
    await sh(fx.repo, "git checkout -q --detach v2026.7.18");
    expect(await sh(fx.repo, "git status --porcelain")).toBe("");
    const r = await runUpdate(["v2026.7.18"]);
    await expectRefused(r, fx.oldCommit);
    // Refused before the target's dependency sync and Bun switch.
    expect(r.out).not.toContain("--- deps");
    expect(readRecord()).toBe("v2026.7.20");
  });

  it("with no record, the trust repo's newest release is the basis, and it is recorded", async () => {
    await seedTrust("v2026.7.20");
    expect(readRecord()).toBeNull();
    const before = await tamper("graft");
    await expectRefused(await runUpdate(["v2026.7.18"]), before);
    expect(readRecord()).toBe("v2026.7.20");
  });

  it("a malformed record is not a basis; the trust repo is", async () => {
    writeRecord("not-a-release\n");
    await seedTrust("v2026.7.20");
    const before = await tamper("graft");
    await expectRefused(await runUpdate(["v2026.7.18"]), before);
  });

  it("an allowed downgrade records the older release", async () => {
    writeRecord("v2026.7.20\n");
    await tamper("graft");
    const r = await runUpdate(["v2026.7.18", "--allow-downgrade"]);
    expect(r.code).toBe(0);
    expect(head()).toBe(fx.oldCommit);
    expect(readRecord()).toBe("v2026.7.18");
  });

  it("a failed update to a newer release does not raise the basis", async () => {
    // v2026.7.21 at c3 and a broken v2026.7.22 at c4, both after c2.
    const scratch = join(fx.base, "scratch");
    await sh(fx.base, `git clone -q ${join(fx.base, "origin.git")} scratch`);
    await sh(scratch, "git config user.email t@t && git config user.name T");
    await sh(scratch, `git checkout -q --detach ${fx.newCommit}`);
    writeFileSync(join(scratch, "app.txt"), "newer\n");
    await sh(scratch, "git commit -qam c3 && git tag -a v2026.7.21 -m c3");
    const c3 = await sh(scratch, "git rev-parse HEAD");
    writeFileSync(join(scratch, "BREAK_BUILD"), "");
    await sh(scratch, "git add . && git commit -qm c4");
    await sh(scratch, "git tag -a v2026.7.22 -m c4");
    await sh(scratch, "git push -q origin --tags");
    await seedTrust("v2026.7.20");

    const failed = await runUpdate(["v2026.7.22"]);
    expect(failed.code).not.toBe(0);
    expect(head()).toBe(fx.newCommit);
    expect(
      await sh(fx.base, `git -C ${join(fx.statusDir, "trust.git")} tag -l`),
    ).toContain("v2026.7.22");

    const r = await runUpdate(["v2026.7.21"]);
    expect(r.code).toBe(0);
    expect(head()).toBe(c3);
    expect(readRecord()).toBe("v2026.7.21");
  });
});

describe("update.sh installed-release record", () => {
  beforeEach(async () => {
    fx = await buildFixture({ readyAfterStarts: 1 });
  });

  it("an update records the release it installed", async () => {
    expect(readRecord()).toBeNull();
    expect((await runUpdate(["v2026.7.20"])).code).toBe(0);
    expect(readRecord()).toBe("v2026.7.20");
  });

  it("a repair of the release the checkout is on records it", async () => {
    await sh(fx.repo, "git fetch -q --tags origin");
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("--- deps");
    expect(readRecord()).toBe("v2026.7.20");
  });

  it("a failed update does not record the release", async () => {
    fx.env.FAIL_STARTS = "99";
    expect((await runUpdate(["v2026.7.20"])).code).not.toBe(0);
    expect(readRecord()).toBeNull();
  });
});

describe("update.sh failure ladders", () => {
  it("failed install: restores old deps+UI, never touches the service", async () => {
    fx = await buildFixture({ newFiles: { BREAK_INSTALL: "1" } });
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(head()).toBe(fx.oldCommit);
    expect(stubCalls().filter((l) => / (stop|start) /.test(l))).toEqual([]);
    // Recovery reinstalled AND rebuilt for the old commit (reviewer point:
    // ui/dist may already be dirty by then).
    const bunOps = stubCalls().filter((l) => l.startsWith("bun"));
    const lastInstall = bunOps.lastIndexOf(
      bunOps.filter((l) => l.includes("install")).at(-1)!,
    );
    const lastBuild = bunOps.lastIndexOf(
      bunOps.filter((l) => l.includes("build:ui")).at(-1)!,
    );
    expect(lastBuild).toBeGreaterThan(lastInstall);
    expect(status().result).toBe("failed");
  });

  it("failed build: same recovery, service untouched", async () => {
    fx = await buildFixture({ newFiles: { BREAK_BUILD: "1" } });
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(head()).toBe(fx.oldCommit);
    expect(stubCalls().filter((l) => / (stop|start) /.test(l))).toEqual([]);
    expect(status().result).toBe("failed");
    // The old code is back: no update is in flight.
    expect(readJournal()).toBeNull();
    // The failed attempt ends, with every phase it entered.
    const last = progress();
    expect(last.result).toBe("failed");
    expect(last.phases?.map(([p]) => p)).toEqual(loggedPhases(r.out));
    expect(last.phases?.map(([p]) => p)).toContain("build");
    expect(last.ended).toBeGreaterThanOrEqual(last.phases!.at(-1)![1]);
  });

  it("failed readiness: rolls back the code only and starts it", async () => {
    // The new version "migrates" state on start (the stub writes a marker
    // into the state root) and never becomes ready; readiness succeeds only
    // from the second start (the rolled-back old version).
    fx = await buildFixture({ readyAfterStarts: 2, mutateStateOnStart: true });
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("rolled the code back");
    expect(head()).toBe(fx.oldCommit);
    // The old code was reinstalled and rebuilt before its start.
    const ops = stubCalls().filter(
      (l) => / (stop|start) /.test(l) || l.startsWith("bun"),
    );
    const lastStart = ops.findLastIndex((l) => / start /.test(l));
    const lastBuild = ops.findLastIndex((l) => l.includes("build:ui"));
    expect(lastBuild).toBeGreaterThan(-1);
    expect(lastBuild).toBeLessThan(lastStart);

    // No snapshot to restore: the state root stays as the new version left
    // it, and nothing is moved aside.
    expect(existsSync(join(fx.stateRoot, "users.json"))).toBe(true);
    expect(existsSync(join(fx.stateRoot, "migrated-marker"))).toBe(true);
    expect(existsSync(fx.snapshotDir)).toBe(false);
    expect(status().result).toBe("failed");
    expect(progress().result).toBe("failed");
    // Rolled-back service is up: stop, start (fails ready), stop, start.
    const svcOps = stubCalls().filter((l) => / (stop|start) /.test(l));
    expect(svcOps).toEqual([
      "systemctl --user stop isomux",
      "systemctl --user start isomux",
      "systemctl --user stop isomux",
      "systemctl --user start isomux",
    ]);
    expect(readJournal()).toBeNull();
  });

  it("failed readiness with a rollback that never answers ends in recovery-failed", async () => {
    fx = await buildFixture({ readyAfterStarts: 99 });
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("rollback did not come up");
    expect(status().phase).toBe("recovery-failed");
    expect(progress().result).toBe("failed");
    // The failed rollback is a phase of its own, after the one that failed.
    const names = progress().phases?.map(([p]) => p) ?? [];
    expect(names.slice(-2)).toEqual(["readiness", "recovery-failed"]);
    // The box is not the old world: the record stays for the retry.
    expect(readJournal()).toBe(`commit=${fx.oldCommit}\nbun=1.3.11\n`);
  });
});

// Network convergence lives in the target release's deps-only installer. The
// installed updater does not mutate the terminator's config, but it must not
// report an unqualified success when the public front door is down.
describe("update.sh public-front-door result", () => {
  const SRC = readFileSync(new URL("./update.sh", import.meta.url), "utf8");
  // The warning names the unit to check.
  const CADDY_WARNING = /warning:.*systemctl status caddy/;

  function updaterWithSystemFrontDoorProbe(): string {
    const path = join(fx.base, "system-front-door-updater");
    const changed = SRC.replaceAll(
      "check_public_front_door\n",
      "SERVICE_KIND=system check_public_front_door\n",
    );
    expect(changed).not.toBe(SRC);
    writeFileSync(path, changed, { mode: 0o700 });
    return path;
  }

  it("warns in both output and status when loopback is ready but Caddy is down", async () => {
    fx = await buildFixture({ caddyActive: false });
    const result = await runUpdate(
      ["v2026.7.20"],
      updaterWithSystemFrontDoorProbe(),
    );
    expect(result.code).toBe(0);
    // A qualified ok, with the warning in both places.
    expect(result.out).toMatch(CADDY_WARNING);
    expect(status().result).toBe("ok");
    expect(status().message).toMatch(CADDY_WARNING);
  });

  it("does not warn on a system office with no Caddy unit", async () => {
    fx = await buildFixture({
      caddyActive: false,
      caddyUnitPresent: false,
    });
    const result = await runUpdate(
      ["v2026.7.20"],
      updaterWithSystemFrontDoorProbe(),
    );
    expect(result.code).toBe(0);
    expect(result.out).not.toMatch(CADDY_WARNING);
    expect(status().message).not.toMatch(CADDY_WARNING);
  });
});

// Side-by-side Bun installs (task ffd70e4a). The target release carries a fake
// installer with the bun-mode marker that does what converge_bun does to the
// layout (adopt the current Bun into <dir>/<version>/bun, add the pinned one,
// swap $BUN), and logs how the updater ran it. converge_bun itself is covered
// in deploy/install-bun.test.ts.
const PIN = "1.4.9";
const OLD_BUN = "1.3.11";

function bunModeInstaller(opts: { failAfterSwitch?: boolean } = {}): string {
  return `#!/usr/bin/env bash
ISOMUX_INSTALL_BUN_MODE_VERSION=1
ISOMUX_INSTALL_DEPS_MODE_VERSION=1
set -e
{
  printf 'ISOMUX_BUN_ONLY=%s\\n' "\${ISOMUX_BUN_ONLY:-unset}"
  printf 'ISOMUX_DEPS_ONLY=%s\\n' "\${ISOMUX_DEPS_ONLY:-unset}"
  printf 'LINK=%s\\n' "\${ISOMUX_BUN_LINK:-unset}"
  printf 'DIR=%s\\n' "\${ISOMUX_BUN_DIR:-unset}"
  printf 'DRY_RUN=%s\\n' "\${DRY_RUN:-unset}"
} >> "@BASE@/bun-mode.log"
[[ \${ISOMUX_BUN_ONLY:-} == 1 ]] || exit 0
cur=$("$ISOMUX_BUN_LINK" --version)
mkdir -p "$ISOMUX_BUN_DIR/$cur" "$ISOMUX_BUN_DIR/${PIN}"
[[ -e $ISOMUX_BUN_DIR/$cur/bun ]] || cp "$ISOMUX_BUN_LINK" "$ISOMUX_BUN_DIR/$cur/bun"
sed "s/^V=.*/V=${PIN}/" "$ISOMUX_BUN_LINK" > "$ISOMUX_BUN_DIR/${PIN}/bun"
chmod 755 "$ISOMUX_BUN_DIR/${PIN}/bun"
cp "$ISOMUX_BUN_DIR/${PIN}/bun" "$ISOMUX_BUN_LINK.new"
mv -f "$ISOMUX_BUN_LINK.new" "$ISOMUX_BUN_LINK"
${opts.failAfterSwitch ? 'echo "bun switch broke" >&2; exit 1' : "exit 0"}
`;
}

function pinnedRelease(
  extra: Record<string, string> = {},
  installer = bunModeInstaller(),
): Record<string, string> {
  return {
    "package.json": JSON.stringify({
      name: "fake",
      packageManager: `bun@${PIN}`,
    }),
    "deploy/install.sh": installer,
    ...extra,
  };
}

function bunPath(): string {
  return join(fx.base, "bin", "bun");
}

function bunDir(): string {
  return join(fx.statusDir, "bun");
}

function bunVersion(): string {
  const r = Bun.spawnSync([bunPath(), "--version"]);
  return r.stdout.toString().trim();
}

function bunModeLog(): string | null {
  const path = join(fx.base, "bun-mode.log");
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

// The Bun version each target or rollback `bun install` / `bun run build:ui`
// ran on, in call order.
function buildSteps(): string[] {
  return stubCalls()
    .filter(
      (l) => / (stop|start) /.test(l) || /^bun (install|run build:ui)/.test(l),
    )
    .map((l) =>
      l.startsWith("bun")
        ? `${l.split(" ")[1] === "install" ? "install" : "build"} ${l.slice(l.lastIndexOf("v=") + 2)}`
        : l.includes(" stop ")
          ? "stop"
          : "start",
    );
}

describe("update.sh side-by-side Bun", () => {
  it("switches to the target's pinned Bun through the target's installer before building it", async () => {
    fx = await buildFixture({ newFiles: pinnedRelease() });
    // An unrelated old version and a file that is not a version: the prune
    // removes the first and never touches the second.
    mkdirSync(join(bunDir(), "0.0.9"), { recursive: true });
    writeFileSync(join(bunDir(), "0.0.9", "bun"), "#!/bin/sh\necho 0.0.9\n");
    writeFileSync(join(bunDir(), "notes.txt"), "kept\n");
    fx.env.DRY_RUN = "1";

    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(status().result).toBe("ok");
    expect(bunVersion()).toBe(PIN);
    // Built and started on the new Bun only.
    expect(buildSteps()).toEqual([
      `install ${PIN}`,
      `build ${PIN}`,
      "stop",
      "start",
    ]);
    // The mode, its paths, and a fixed environment (an inherited DRY_RUN
    // would turn the switch into a reported success that did nothing).
    const log = bunModeLog();
    expect(log).toContain("ISOMUX_BUN_ONLY=1\n");
    expect(log).toContain(`LINK=${bunPath()}\n`);
    expect(log).toContain(`DIR=${bunDir()}\n`);
    expect(log).toContain("DRY_RUN=unset\n");
    // The old Bun stays for the next rollback; nothing else of the past does.
    expect(readdirSync(bunDir()).sort()).toEqual([OLD_BUN, PIN, "notes.txt"]);
  });

  it("a failed build switches Bun back before the old code is rebuilt", async () => {
    fx = await buildFixture({ newFiles: pinnedRelease({ BREAK_BUILD: "1" }) });
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(status().result).toBe("failed");
    expect(head()).toBe(fx.oldCommit);
    expect(bunVersion()).toBe(OLD_BUN);
    // The target was built on the new Bun (the switch happened), and the
    // old code was reinstalled and rebuilt on its own Bun.
    expect(buildSteps()).toEqual([
      `install ${PIN}`,
      `build ${PIN}`,
      `install ${OLD_BUN}`,
      `build ${OLD_BUN}`,
    ]);
  });

  it("a failed readiness switches Bun back before the old code restarts", async () => {
    fx = await buildFixture({
      newFiles: pinnedRelease(),
      readyAfterStarts: 2,
    });
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("rolled the code back");
    expect(head()).toBe(fx.oldCommit);
    expect(bunVersion()).toBe(OLD_BUN);
    expect(buildSteps()).toEqual([
      `install ${PIN}`,
      `build ${PIN}`,
      "stop",
      "start",
      "stop",
      `install ${OLD_BUN}`,
      `build ${OLD_BUN}`,
      "start",
    ]);
  });

  it("a failed Bun switch fails the update before the checkout and puts Bun back", async () => {
    // The installer swaps $BUN and then fails, so the updater's own restore
    // is what puts the old Bun back.
    fx = await buildFixture({
      newFiles: pinnedRelease({}, bunModeInstaller({ failAfterSwitch: true })),
    });
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(status().result).toBe("failed");
    expect(bunModeLog()).toContain("ISOMUX_BUN_ONLY=1\n");
    expect(head()).toBe(fx.oldCommit);
    expect(bunVersion()).toBe(OLD_BUN);
    expect(buildSteps()).toEqual([]);
    expect(readJournal()).toBeNull();
  });

  it("never runs a target installer that only mentions the Bun mode", async () => {
    // Running an installer without the mode would run a FULL install on a
    // live box. The update itself goes on, on the installed Bun.
    fx = await buildFixture({
      newFiles: pinnedRelease(
        {},
        `#!/usr/bin/env bash
# ISOMUX_BUN_ONLY=1 installs only the pinned Bun.
# ISOMUX_INSTALL_BUN_MODE_VERSION=1 is the marker the updater looks for.
echo "  ISOMUX_INSTALL_BUN_MODE_VERSION=1"
touch "@BASE@/bun-mode.log"
`,
      ),
    });
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(bunModeLog()).toBeNull();
    expect(bunVersion()).toBe(OLD_BUN);
    // It warns about the mismatch before it touches the checkout.
    const warn = r.out.indexOf(`bun@${PIN}`);
    const checkout = r.out.indexOf("--- checkout");
    expect(warn).toBeGreaterThan(-1);
    expect(checkout).toBeGreaterThan(-1);
    expect(warn).toBeLessThan(checkout);
  });

  it("a box already on the target but on another Bun switches and restarts", async () => {
    // A box an older updater moved to this release, or a member's
    // `bun upgrade`: the release and its dependency record are in place, so
    // only the Bun check can tell this from a no-op.
    fx = await buildFixture({ newFiles: pinnedRelease() });
    expect((await runUpdate(["v2026.7.20"])).code).toBe(0);
    expect(bunVersion()).toBe(PIN);
    // On the target and on its Bun: a no-op.
    const switched = buildSteps().length;
    const noop = await runUpdate(["v2026.7.20"]);
    expect(noop.code).toBe(0);
    expect(status().result).toBe("ok");
    expect(buildSteps()).toHaveLength(switched);
    // Replaced by rename, as `bun upgrade` does, so the file in the Bun
    // directory keeps its bytes.
    writeFileSync(
      `${bunPath()}.upgrade`,
      readFileSync(bunPath(), "utf8").replace(/^V=.*$/m, `V=${OLD_BUN}`),
      { mode: 0o755 },
    );
    renameSync(`${bunPath()}.upgrade`, bunPath());
    expect(bunVersion()).toBe(OLD_BUN);
    const before = buildSteps().length;

    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(status().result).toBe("ok");
    expect(head()).toBe(fx.newCommit);
    expect(bunVersion()).toBe(PIN);
    expect(buildSteps().slice(before)).toEqual(["stop", "start"]);
  });
});

// $STATUS_DIR/previous-release names the release the last successful update
// replaced, for `isomux-rescue rollback`. A release this box ran: never one
// the trust repo only fetched.
function previousPath(): string {
  return join(fx.statusDir, "previous-release");
}

function readPrevious(): string | null {
  return existsSync(previousPath())
    ? readFileSync(previousPath(), "utf8").trim()
    : null;
}

describe("update.sh previous-release record", () => {
  beforeEach(async () => {
    fx = await buildFixture({ readyAfterStarts: 1 });
  });

  it("an update from a recorded release records that release", async () => {
    writeRecord("v2026.7.18\n");
    expect((await runUpdate(["v2026.7.20"])).code).toBe(0);
    expect({ installed: readRecord(), previous: readPrevious() }).toEqual({
      installed: "v2026.7.20",
      previous: "v2026.7.18",
    });
  });

  it("an allowed downgrade records the newer release it left, so a rollback can go back up", async () => {
    await sh(fx.repo, `git tag -a v2026.7.18 -m old ${fx.oldCommit}`);
    await sh(fx.repo, "git push -q origin --tags");
    await sh(fx.repo, "git tag -d v2026.7.18");
    await sh(fx.repo, "git fetch -q --tags origin");
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    writeRecord("v2026.7.20\n");
    const r = await runUpdate(["v2026.7.18", "--allow-downgrade"]);
    expect(r.code).toBe(0);
    expect({ installed: readRecord(), previous: readPrevious() }).toEqual({
      installed: "v2026.7.18",
      previous: "v2026.7.20",
    });
  });

  it("without the record, the trust repo's guess is not recorded as a release this box ran", async () => {
    await sh(fx.repo, `git tag -a v2026.7.18 -m old ${fx.oldCommit}`);
    await sh(fx.repo, "git push -q origin --tags");
    await sh(fx.repo, "git tag -d v2026.7.18");
    await seedTrust("v2026.7.18");
    expect(readRecord()).toBeNull();
    expect((await runUpdate(["v2026.7.20"])).code).toBe(0);
    expect({ installed: readRecord(), previous: readPrevious() }).toEqual({
      installed: "v2026.7.20",
      previous: null,
    });
  });

  it("a repair of the release the checkout is on records none", async () => {
    writeRecord("v2026.7.20\n");
    await sh(fx.repo, "git fetch -q --tags origin");
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    expect((await runUpdate(["v2026.7.20"])).code).toBe(0);
    expect(readPrevious()).toBeNull();
  });

  it("a failed update records none", async () => {
    writeRecord("v2026.7.18\n");
    fx.env.FAIL_STARTS = "99";
    expect((await runUpdate(["v2026.7.20"])).code).not.toBe(0);
    expect(readPrevious()).toBeNull();
  });
});

// A release from before locked mode reads neither marker: on a locked office
// it would start every agent, schedule, webhook and app again. A rollback is
// an update, so the gate is in the updater.
describe("update.sh on a locked office", () => {
  const LOCKED_MODE = { "server/lockdown.ts": "// locked mode\n" };
  const locks: [string, () => void, () => void][] = [
    [
      "the state marker",
      () => writeFileSync(join(fx.stateRoot, "LOCKDOWN"), "{}\n"),
      () => rmSync(join(fx.stateRoot, "LOCKDOWN")),
    ],
    [
      "the root marker next to the updater's config",
      () => writeFileSync(join(dirname(fx.conf), "lockdown"), "{}\n"),
      () => rmSync(join(dirname(fx.conf), "lockdown")),
    ],
    [
      "a /readyz that answers locked",
      () => {
        readyBody = "locked\n";
        writeFileSync(fx.readyFlag, "");
      },
      () => {
        readyBody = "ok\n";
      },
    ],
  ];

  function serviceCalls(): string[] {
    return stubCalls().filter((l) => / (stop|start|restart) /.test(l));
  }

  for (const [name, lock, unlock] of locks) {
    it(`locked by ${name}: refuses a release without locked mode before the stop, and takes it once unlocked`, async () => {
      fx = await buildFixture({ readyAfterStarts: 1 });
      lock();
      const refused = await runUpdate(["v2026.7.20"]);
      expect({
        refused: refused.code !== 0,
        head: head(),
        service: serviceCalls(),
        result: status().result,
      }).toEqual({
        refused: true,
        head: fx.oldCommit,
        service: [],
        result: "failed",
      });
      // The condition: the same update on the unlocked office lands.
      unlock();
      expect((await runUpdate(["v2026.7.20"])).code).toBe(0);
      expect(head()).toBe(fx.newCommit);
    });

    it(`locked by ${name}: takes a release that has locked mode`, async () => {
      fx = await buildFixture({ readyAfterStarts: 1, newFiles: LOCKED_MODE });
      lock();
      const r = await runUpdate(["v2026.7.20"]);
      expect(r.code).toBe(0);
      expect(head()).toBe(fx.newCommit);
    });
  }

  // lockdown --stop disables the unit because its HTTP surface is the hole;
  // the update's restart would start it again.
  it("refuses an office that lockdown --stop disabled, even for a release with locked mode, and starts nothing", async () => {
    fx = await buildFixture({ readyAfterStarts: 1, newFiles: LOCKED_MODE });
    writeFileSync(join(fx.stateRoot, "LOCKDOWN"), "{}\n");
    writeFileSync(join(fx.base, "service-state"), "inactive\n");
    fx.env.STUB_DISABLED = "1";
    const refused = await runUpdate(["v2026.7.20"]);
    expect({
      refused: refused.code !== 0,
      head: head(),
      service: serviceCalls(),
    }).toEqual({ refused: true, head: fx.oldCommit, service: [] });
    // The condition: enabled, the same update lands.
    delete fx.env.STUB_DISABLED;
    expect((await runUpdate(["v2026.7.20"])).code).toBe(0);
  });
});

// A retry after a crash, a kill or a stop mid-update (task a3a335f7). Before
// its first change the update records the commit and Bun it came from in
// $STATUS_DIR/update-journal (`commit=<40 hex>` and `bun=<version or empty>`).
// A run that finds the record takes the full path with its rollback, and owns
// a dirty checkout as its own half checkout. Findings F1 and F8 of the TLA+
// model in formal/update.
function journalPath(): string {
  return join(fx.statusDir, "update-journal");
}

function readJournal(): string | null {
  return existsSync(journalPath()) ? readFileSync(journalPath(), "utf8") : null;
}

function writeJournal(content: string): void {
  mkdirSync(fx.statusDir, { recursive: true });
  writeFileSync(journalPath(), content);
}

async function porcelain(): Promise<string> {
  return await sh(fx.repo, "git status --porcelain");
}

function serviceOps(): string[] {
  return stubCalls()
    .filter((l) => / (stop|start) /.test(l))
    .map((l) => (l.includes(" stop ") ? "stop" : "start"));
}

// Runs the update and kills it with SIGKILL (no trap runs, as for a crash or
// a power loss) once `reached` holds, while a child waits on `gate`. The
// orphaned child holds the inherited lock descriptor, so it is let go and the
// lock is waited for.
async function killAt(
  tag: string,
  reached: () => boolean,
  gate: string,
  env: Record<string, string> = {},
): Promise<void> {
  const proc = Bun.spawn(["bash", UPDATE_SH, tag], {
    env: { ...fx.env, ...env },
    stdout: "ignore",
    stderr: "ignore",
  });
  const deadline = Date.now() + 20_000;
  while (!reached()) {
    if (Date.now() > deadline) {
      proc.kill(9);
      writeFileSync(gate, "");
      throw new Error("the update never reached the kill point");
    }
    await Bun.sleep(20);
  }
  proc.kill(9);
  await proc.exited;
  writeFileSync(gate, "");
  await sh(fx.base, `flock -w 10 ${join(fx.statusDir, "lock")} true`);
}

// The kill while the target's UI build runs: after the checkout and the
// install.
async function killDuringBuild(tag: string): Promise<void> {
  const gate = join(fx.base, "build-gate");
  await killAt(
    tag,
    () => stubCalls().some((l) => l.startsWith("bun run build:ui")),
    gate,
    { BUILD_GATE: gate },
  );
}

// What a kill inside `git checkout --detach <target>` leaves: some files of
// the target written (a changed tracked file, a new untracked one), the index
// and HEAD still on the old commit, and the index.lock git held for the whole
// write.
function halfCheckout(): void {
  writeFileSync(join(fx.repo, "app.txt"), "new\n");
  writeFileSync(join(fx.repo, "added.txt"), "added\n");
  writeFileSync(
    join(fx.repo, ".git", "index.lock"),
    readFileSync(join(fx.repo, ".git", "index")),
  );
}

describe("update.sh retry after a crash", () => {
  it("records the commit and Bun it came from before its first change, the Bun switch", async () => {
    // The target's installer switches $BUN, then waits: the kill comes
    // right after the first change.
    fx = await buildFixture({
      newFiles: pinnedRelease(
        {},
        bunModeInstaller().replace(
          /exit 0\n$/,
          'touch "@BASE@/bun-switched"\nuntil [[ -e "@BASE@/bun-gate" ]]; do sleep 0.05; done\nexit 0\n',
        ),
      ),
    });
    await killAt(
      "v2026.7.20",
      () => existsSync(join(fx.base, "bun-switched")),
      join(fx.base, "bun-gate"),
    );
    expect(bunVersion()).toBe(PIN);
    expect(head()).toBe(fx.oldCommit);
    expect(readJournal()).toBe(`commit=${fx.oldCommit}\nbun=${OLD_BUN}\n`);
  });

  it("keeps the record while it runs", async () => {
    fx = await buildFixture({ newFiles: pinnedRelease() });
    await killDuringBuild("v2026.7.20");
    expect(head()).toBe(fx.newCommit);
    expect(bunVersion()).toBe(PIN);
    expect(readJournal()).toBe(`commit=${fx.oldCommit}\nbun=${OLD_BUN}\n`);
  });

  it("a retry of a bad release killed after its checkout builds it and rolls back to the recorded commit and Bun", async () => {
    // F1, new release bad: the retry must not take the already-on-target
    // repair (start the new code on the old node_modules, no rollback).
    fx = await buildFixture({ newFiles: pinnedRelease(), readyAfterStarts: 2 });
    await killDuringBuild("v2026.7.20");
    expect(head()).toBe(fx.newCommit);
    expect(bunVersion()).toBe(PIN);
    const before = buildSteps().length;

    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(head()).toBe(fx.oldCommit);
    expect(bunVersion()).toBe(OLD_BUN);
    expect(buildSteps().slice(before)).toEqual([
      `install ${PIN}`,
      `build ${PIN}`,
      "stop",
      "start",
      "stop",
      `install ${OLD_BUN}`,
      `build ${OLD_BUN}`,
      "start",
    ]);
    expect(status().result).toBe("failed");
    expect(status().phase).toBe("readiness");
    expect(await porcelain()).toBe("");
    // The box is the old world again: the record is gone.
    expect(readJournal()).toBeNull();
  });

  it("a retry of a good release killed after its checkout installs and builds it, and reports where it came from", async () => {
    // F1, new release good: the repair arm would report ok on a half install.
    fx = await buildFixture({ newFiles: pinnedRelease() });
    await killDuringBuild("v2026.7.20");
    expect(head()).toBe(fx.newCommit);
    const before = buildSteps().length;

    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(status().result).toBe("ok");
    expect(head()).toBe(fx.newCommit);
    expect(buildSteps().slice(before)).toEqual([
      `install ${PIN}`,
      `build ${PIN}`,
      "stop",
      "start",
    ]);
    expect(status().from).toBe(
      await sh(
        fx.repo,
        `git describe --tags --always --match 'v*' ${fx.oldCommit}`,
      ),
    );
    // The prune keeps the recorded Bun for the next rollback.
    expect(readdirSync(bunDir())).toContain(OLD_BUN);
    expect(readJournal()).toBeNull();
  });

  it("a retry finishes its own half checkout instead of refusing it as dirty", async () => {
    // F8: a kill during `git checkout`.
    fx = await buildFixture({ newFiles: { "added.txt": "added\n" } });
    writeJournal(`commit=${fx.oldCommit}\nbun=${OLD_BUN}\n`);
    halfCheckout();

    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(status().result).toBe("ok");
    expect(head()).toBe(fx.newCommit);
    expect(await porcelain()).toBe("");
    expect(existsSync(join(fx.repo, ".git", "index.lock"))).toBe(false);
    expect(buildSteps()).toEqual([
      `install ${OLD_BUN}`,
      `build ${OLD_BUN}`,
      "stop",
      "start",
    ]);
    expect(readJournal()).toBeNull();
  });

  it("a retry finishes a checkout killed after the index was written but before HEAD moved", async () => {
    fx = await buildFixture({});
    writeJournal(`commit=${fx.oldCommit}\nbun=${OLD_BUN}\n`);
    // A copied file has another inode and ctime than the copied index holds.
    await sh(fx.repo, "git update-index -q --refresh");
    await sh(fx.repo, `git read-tree -m -u ${fx.oldCommit} ${fx.newCommit}`);
    writeFileSync(join(fx.repo, ".git", "HEAD.lock"), `${fx.newCommit}\n`);
    expect(head()).toBe(fx.oldCommit);

    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(status().result).toBe("ok");
    expect(head()).toBe(fx.newCommit);
    expect(await porcelain()).toBe("");
    expect(existsSync(join(fx.repo, ".git", "HEAD.lock"))).toBe(false);
    expect(readJournal()).toBeNull();
  });

  it("a retry finishes the update over a rollback checkout that was killed half way", async () => {
    // A killed rollback checkout (new -> old) leaves the index on the target
    // and files of the old commit in the tree, untracked when the target
    // deleted them. Forcing the target alone would keep those files.
    fx = await buildFixture({});
    await killDuringBuild("v2026.7.20");
    expect(head()).toBe(fx.newCommit);
    writeFileSync(join(fx.repo, "app.txt"), "old\n");
    writeFileSync(join(fx.repo, "removed-by-target.txt"), "old only\n");
    writeFileSync(
      join(fx.repo, ".git", "index.lock"),
      readFileSync(join(fx.repo, ".git", "index")),
    );

    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(status().result).toBe("ok");
    expect(head()).toBe(fx.newCommit);
    expect(readFileSync(join(fx.repo, "app.txt"), "utf8")).toBe("new\n");
    expect(await porcelain()).toBe("");
    expect(readJournal()).toBeNull();
  });

  it("a record with no Bun is a record", async () => {
    // bun_running is empty when $BUN does not answer.
    fx = await buildFixture({ newFiles: { "added.txt": "added\n" } });
    writeJournal(`commit=${fx.oldCommit}\nbun=\n`);
    halfCheckout();
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(head()).toBe(fx.newCommit);
    expect(await porcelain()).toBe("");
  });

  it("without a record, the same half checkout is the operator's and is refused untouched", async () => {
    fx = await buildFixture({ newFiles: { "added.txt": "added\n" } });
    halfCheckout();
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(status().phase).toBe("validate");
    expect(status().result).toBe("failed");
    expect(head()).toBe(fx.oldCommit);
    expect(readFileSync(join(fx.repo, "app.txt"), "utf8")).toBe("new\n");
    expect(existsSync(join(fx.repo, "added.txt"))).toBe(true);
    expect(existsSync(join(fx.repo, ".git", "index.lock"))).toBe(true);
  });

  // A record that is not well formed is no record: the run acts as if none
  // existed, so a dirty checkout is still refused (never fail open).
  const MALFORMED: Record<string, (old: string) => string> = {
    "an empty file (a power cut before the data reached the disk)": () => "",
    "a commit that is not 40 hex": (old) =>
      `commit=${old.slice(0, 39)}g\nbun=${OLD_BUN}\n`,
    "a commit given by a name, not a hash": () =>
      `commit=HEAD\nbun=${OLD_BUN}\n`,
    "a commit the checkout does not have": () =>
      `commit=${"a".repeat(40)}\nbun=${OLD_BUN}\n`,
    "a Bun that is not a version (it becomes a root path)": (old) =>
      `commit=${old}\nbun=../../../tmp/x\n`,
    "no Bun line": (old) => `commit=${old}\n`,
  };
  for (const [name, content] of Object.entries(MALFORMED)) {
    it(`a record with ${name} is ignored and the half checkout is refused untouched`, async () => {
      fx = await buildFixture({ newFiles: { "added.txt": "added\n" } });
      writeJournal(content(fx.oldCommit));
      halfCheckout();
      const r = await runUpdate(["v2026.7.20"]);
      expect(r.code).not.toBe(0);
      expect(status().phase).toBe("validate");
      expect(head()).toBe(fx.oldCommit);
      expect(readFileSync(join(fx.repo, "app.txt"), "utf8")).toBe("new\n");
      expect(existsSync(join(fx.repo, "added.txt"))).toBe(true);
      expect(existsSync(join(fx.repo, ".git", "index.lock"))).toBe(true);
    });
  }

  it("a retry that fails before its own checkout rolls the half checkout back to the recorded commit, leaving a clean checkout", async () => {
    // The record is inherited, so the box is not the old world: the deps
    // failure takes the full rollback (stop, old code, start), and the half
    // checkout's new file does not stay behind as an untracked file.
    fx = await buildFixture({
      newFiles: pinnedRelease(
        { "added.txt": "added\n" },
        bunModeInstaller({ failAfterSwitch: true }),
      ),
    });
    writeJournal(`commit=${fx.oldCommit}\nbun=${OLD_BUN}\n`);
    halfCheckout();

    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(status().result).toBe("failed");
    expect(status().phase).toBe("deps");
    expect(status().message).not.toContain("readiness");
    expect(head()).toBe(fx.oldCommit);
    expect(readFileSync(join(fx.repo, "app.txt"), "utf8")).toBe("old\n");
    expect(await porcelain()).toBe("");
    expect(bunVersion()).toBe(OLD_BUN);
    expect(buildSteps()).toEqual([
      "stop",
      `install ${OLD_BUN}`,
      `build ${OLD_BUN}`,
      "start",
    ]);
    expect(readJournal()).toBeNull();

    // The next run starts from the old world: it passes validation, and its
    // own deps failure leaves the running service alone.
    const again = await runUpdate(["v2026.7.20"]);
    expect(again.code).not.toBe(0);
    expect(status().phase).toBe("deps");
    expect(serviceOps()).toEqual(["stop", "start"]);
    expect(readJournal()).toBeNull();
  });

  it("an update back to the recorded commit is not refused as a downgrade", async () => {
    // v2026.7.19 -> v2026.7.20 killed after the checkout; the operator goes
    // back to the release the box ran.
    fx = await buildFixture({});
    await sh(fx.base, `git -C origin.git tag v2026.7.19 ${fx.oldCommit}`);
    writeRecord("v2026.7.19\n");
    await killDuringBuild("v2026.7.20");
    expect(head()).toBe(fx.newCommit);

    const r = await runUpdate(["v2026.7.19"]);
    expect(r.code).toBe(0);
    expect(status().result).toBe("ok");
    expect(head()).toBe(fx.oldCommit);
    expect(await porcelain()).toBe("");
    expect(serviceOps()).toEqual(["stop", "start"]);
    expect(readJournal()).toBeNull();
  });

  it("a first run's Bun switch that fails before switching clears the record and leaves the service alone", async () => {
    fx = await buildFixture({
      newFiles: pinnedRelease(
        {},
        `#!/usr/bin/env bash
ISOMUX_INSTALL_BUN_MODE_VERSION=1
echo "no download" >&2
exit 1
`,
      ),
    });
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(status().phase).toBe("deps");
    expect(bunVersion()).toBe(OLD_BUN);
    expect(head()).toBe(fx.oldCommit);
    expect(serviceOps()).toEqual([]);
    expect(readJournal()).toBeNull();
  });

  it("a first run's failed build on a stopped office rolls back and starts the old code", async () => {
    // The service is not running, so the box is not the old world as it
    // ran: the full rollback, not the rebuild that leaves the service alone.
    fx = await buildFixture({ newFiles: { BREAK_BUILD: "1" } });
    writeFileSync(join(fx.base, "service-state"), "inactive\n");
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(status().result).toBe("failed");
    expect(status().phase).toBe("build");
    expect(head()).toBe(fx.oldCommit);
    expect(serviceOps()).toEqual(["stop", "start"]);
    expect(readJournal()).toBeNull();
  });
});

// ---- Stop signals (systemctl stop, Ctrl-C, a clean reboot) ----

// Runs the update with SIGNAL_AT set (see signal-point in buildFixture): each
// "SIG|nth|glob" line signals the updater's shell from inside the nth stub
// call that matches the glob.
async function runSignaled(
  at: string[],
  updateSh = UPDATE_SH,
): Promise<{
  code: number;
  signal: ReturnType<typeof Bun.spawn>["signalCode"];
  out: string;
  sent: string[];
}> {
  fx.env.SIGNAL_AT = at.join("\n");
  const proc = Bun.spawn(["bash", updateSh, "v2026.7.20"], {
    env: fx.env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const pidFile = join(fx.base, "signal", "updater.pid");
  writeFileSync(`${pidFile}.tmp`, String(proc.pid));
  renameSync(`${pidFile}.tmp`, pidFile);
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const sentLog = join(fx.base, "signal", "sent.log");
  return {
    code,
    signal: proc.signalCode,
    out: `${out}\n${err}`,
    sent: existsSync(sentLog)
      ? readFileSync(sentLog, "utf8").trim().split("\n")
      : [],
  };
}

// Puts a PATH stub in front of a real command: it passes the call to
// signal-point, then runs the real command.
function signalStub(name: string): void {
  const real = Bun.which(name, { PATH: process.env.PATH ?? "" });
  if (!real) throw new Error(`no ${name} on PATH`);
  writeFileSync(
    join(fx.base, "bin", name),
    `#!/usr/bin/env bash
if [[ -n \${SIGNAL_AT:-} ]]; then signal-point "${name} $*"; fi
exec ${real} "$@"
`,
    { mode: 0o755 },
  );
}

// The final message reports a stop, not a failure. Only for runs whose
// recovery worked.
function expectStopMessage(): void {
  expect(status().result).toBe("failed");
  expect(status().message).toMatch(/stopped/);
  expect(status().message).not.toMatch(/fail/);
}

function serviceState(): string {
  return readFileSync(join(fx.base, "service-state"), "utf8").trim();
}

describe("update.sh stop signal", () => {
  it("a stop in deps after the Bun switch points $BUN back and touches nothing else", async () => {
    // The target's installer switches Bun, then the stop lands: the
    // installer is the updater's foreground child at that moment.
    const signalAfterSwitch = bunModeInstaller().replace(
      /\nexit 0\n$/,
      `
for _ in $(seq 200); do [[ -s @BASE@/signal/updater.pid ]] && break; sleep 0.025; done
kill -TERM "$(cat @BASE@/signal/updater.pid)"
echo "TERM at the Bun switch" >> @BASE@/signal/sent.log
exit 0
`,
    );
    expect(signalAfterSwitch).not.toBe(bunModeInstaller());
    fx = await buildFixture({
      newFiles: pinnedRelease({}, signalAfterSwitch),
    });
    const r = await runSignaled([]);
    expect(r.sent).toEqual(["TERM at the Bun switch"]);
    expect(r.code).not.toBe(0);
    expect(progress().phases?.at(-1)?.[0]).toBe("deps");
    expect(bunVersion()).toBe(OLD_BUN);
    expect(head()).toBe(fx.oldCommit);
    expect(buildSteps()).toEqual([]);
    expect(readJournal()).toBeNull();
    expectStopMessage();
  });

  for (const [phase, at] of [
    ["start", "TERM|1|systemctl --user start *"],
    // ready_poll writes to /dev/null; lock_gate reads the body.
    ["readiness", "TERM|1|curl -fsS -o /dev/null *readyz"],
  ] as const) {
    it(`a stop in ${phase} stops the new code, rolls the code back and starts it`, async () => {
      fx = await buildFixture({ newFiles: pinnedRelease() });
      signalStub("curl");
      const r = await runSignaled([at]);
      expect(r.sent).toHaveLength(1);
      expect(r.code).not.toBe(0);
      expect(progress().phases?.at(-1)?.[0]).toBe(phase);
      expect(head()).toBe(fx.oldCommit);
      expect(bunVersion()).toBe(OLD_BUN);
      expect(buildSteps()).toEqual([
        `install ${PIN}`,
        `build ${PIN}`,
        "stop",
        "start",
        "stop",
        `install ${OLD_BUN}`,
        `build ${OLD_BUN}`,
        "start",
      ]);
      expect(serviceState()).toBe("active");
      expect(readJournal()).toBeNull();
      expectStopMessage();
    });
  }

  it("a failed stop after the build rolls the code back and starts it", async () => {
    // systemctl stop gives up (TimeoutStopSec) while the office does stop.
    fx = await buildFixture({});
    fx.env.FAIL_STOPS = "1";
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(progress().phases?.at(-1)?.[0]).toBe("stop");
    expect(head()).toBe(fx.oldCommit);
    expect(buildSteps()).toEqual([
      "install 1.3.11",
      "build 1.3.11",
      "stop",
      "stop",
      "install 1.3.11",
      "build 1.3.11",
      "start",
    ]);
    expect(serviceState()).toBe("active");
    expect(readJournal()).toBeNull();
    expect(status().result).toBe("failed");
    // The message names the step that failed, not a later one.
    expect(status().message).not.toMatch(/readiness/);
  });

  // The second signal lands in the rollback's `bun install`: the updater's
  // shell goes on, the rollback finishes and the run reports. The recovery
  // started from a fault (a broken build) or from the first signal.
  for (const [name, breakBuild, at] of [
    ["TERM after a fault", true, ["TERM|2|bun install *"]],
    ["INT after a fault", true, ["INT|2|bun install *"]],
    ["HUP after a fault", true, ["HUP|2|bun install *"]],
    [
      "TERM after a TERM",
      false,
      ["TERM|1|bun run build:ui*", "TERM|2|bun install *"],
    ],
  ] as const) {
    it(`a ${name} does not stop the rollback`, async () => {
      fx = await buildFixture({
        newFiles: breakBuild ? { BREAK_BUILD: "1" } : {},
      });
      const r = await runSignaled([...at]);
      expect(r.sent).toHaveLength(at.length);
      expect(r.sent.at(-1)).toMatch(/^[A-Z]+ at bun install /);
      expect(r.signal).toBeNull();
      expect(r.code).toBe(1);
      expect(head()).toBe(fx.oldCommit);
      expect(buildSteps()).toEqual([
        "install 1.3.11",
        "build 1.3.11",
        "install 1.3.11",
        "build 1.3.11",
      ]);
      expect(serviceOps()).toEqual([]);
      expect(readJournal()).toBeNull();
      expect(status().result).toBe("failed");
      expect(status().phase).toBe("build");
    });
  }

  // git_ready calls fail_ready directly, not through the ERR trap.
  it("a TERM does not stop the rollback after a failed readiness", async () => {
    fx = await buildFixture({ readyAfterStarts: 2 });
    const r = await runSignaled(["TERM|2|bun install *"]);
    expect(r.sent).toHaveLength(1);
    expect(r.signal).toBeNull();
    expect(r.code).toBe(1);
    expect(head()).toBe(fx.oldCommit);
    expect(buildSteps()).toEqual([
      "install 1.3.11",
      "build 1.3.11",
      "stop",
      "start",
      "stop",
      "install 1.3.11",
      "build 1.3.11",
      "start",
    ]);
    expect(serviceState()).toBe("active");
    expect(readJournal()).toBeNull();
    expect(progress().phases?.at(-1)?.[0]).toBe("readiness");
  });

  it("a TERM does not stop the repair arm's recovery start", async () => {
    fx = await buildFixture({ failStarts: 1 });
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    const r = await runSignaled(["TERM|2|systemctl --user start *"]);
    expect(r.sent).toHaveLength(1);
    expect(r.signal).toBeNull();
    expect(r.code).toBe(1);
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("");
    expect(serviceOps()).toEqual(["stop", "start", "stop", "start"]);
    expect(serviceState()).toBe("active");
    // The repair's recovery ran once: a second run would find the tag
    // already restored and report a failed restore.
    expect(progress().phases?.at(-1)?.[0]).toBe("restart");
  });

  it("a stop in finalize lets the update finish", async () => {
    fx = await buildFixture({});
    signalStub("install");
    const r = await runSignaled(["TERM|1|install -m 755 *"]);
    expect(r.sent).toHaveLength(1);
    expect(r.code).toBe(0);
    expect(status().result).toBe("ok");
    expect(progress().result).toBe("ok");
    expect(head()).toBe(fx.newCommit);
    expect(readFileSync(join(fx.base, "installed-updater"), "utf8")).toContain(
      "v-new",
    );
    expect(readJournal()).toBeNull();
  });

  it("a stop in the repair arm's restart restores the tag and starts the office", async () => {
    fx = await buildFixture({});
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    const r = await runSignaled(["TERM|1|systemctl --user stop *"]);
    expect(r.sent).toHaveLength(1);
    expect(r.code).not.toBe(0);
    expect(progress().phases?.at(-1)?.[0]).toBe("restart");
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("");
    expect(serviceOps().at(-1)).toBe("start");
    expect(serviceState()).toBe("active");
    expect(status().result).toBe("failed");
    expect(status().message).toMatch(/stopped/);
  });

  it("a stop in the repair arm before its first phase restores the tag", async () => {
    // No command runs between the repair arm's ERR trap and its first
    // phase, so a probe call there carries the signal. The rest is the real
    // updater.
    fx = await buildFixture({});
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    const trapLine = "    trap repair_error ERR\n";
    const source = readFileSync(UPDATE_SH, "utf8");
    expect(source.split(trapLine)).toHaveLength(2);
    const probed = join(fx.base, "probed-updater");
    writeFileSync(
      probed,
      source.replace(trapLine, `${trapLine}    signal-point probe\n`),
      { mode: 0o700 },
    );
    const r = await runSignaled(["TERM|1|probe"], probed);
    expect(r.sent).toHaveLength(1);
    expect(r.code).not.toBe(0);
    expect(progress().phases?.at(-1)?.[0]).toBe("fetch");
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("");
    expect(serviceOps()).toEqual([]);
    expect(status().result).toBe("failed");
  });
});

// ---- The status and the records after a crash (formal/update F3, F5, F6,
// F10) ----

function installedUpdater(): string | null {
  const path = join(fx.base, "installed-updater");
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

function depsSynced(): string | null {
  const path = join(fx.statusDir, "deps-synced");
  return existsSync(path) ? readFileSync(path, "utf8").trim() : null;
}

// Sets (or, with null, removes) one key of the fixture's update.conf.
function setConf(key: string, value: string | null): void {
  const lines = readFileSync(fx.conf, "utf8")
    .split("\n")
    .filter((l) => l !== "" && !l.startsWith(`${key}=`));
  if (value !== null) lines.push(`${key}=${value}`);
  writeFileSync(fx.conf, `${lines.join("\n")}\n`);
}

// A PATH stub in front of a real command: it exits 1 when the bash test
// `failWhen` holds (with the call's arguments in "$@"), else runs the real
// command.
function failStub(name: string, failWhen: string): void {
  const real = Bun.which(name, { PATH: process.env.PATH ?? "" });
  if (!real) throw new Error(`no ${name} on PATH`);
  writeFileSync(
    join(fx.base, "bin", name),
    `#!/usr/bin/env bash
if ${failWhen}; then echo "${name} $* (failed by the test)" >> "$STUB_LOG"; exit 1; fi
exec ${real} "$@"
`,
    { mode: 0o755 },
  );
}

// The repair arm on a tagged box with no dependency record, with the
// dependency sync failing (the seam the tests above use).
function depsFailingUpdater(): string {
  const path = join(fx.base, "failing-updater");
  const source = readFileSync(UPDATE_SH, "utf8");
  const changed = source.replace(
    "sync_system_deps() {\n",
    "sync_system_deps() {\n  return 42\n",
  );
  expect(changed).not.toBe(source);
  writeFileSync(path, changed, { mode: 0o700 });
  return path;
}

describe("update.sh status and records after a crash", () => {
  beforeEach(async () => {
    fx = await buildFixture({});
  });

  // F10: finalize runs with no ERR trap under set -e, so an unguarded step
  // there ended the run with the status still "running".
  it("a failed step in finalize still ends with a final ok status that warns about it", async () => {
    // Every mktemp in finalize fails but the progress file's own.
    failStub(
      "mktemp",
      `grep -q '"phase":"finalize"' "$PROGRESS_FILE" 2>/dev/null && [[ $* != */.progress.* ]]`,
    );
    const r = await runUpdate(["v2026.7.20"]);
    // The condition: the run reached finalize and a mktemp failed there.
    expect(stubCalls().some((l) => l.endsWith("(failed by the test)"))).toBe(
      true,
    );
    expect(r.code).toBe(0);
    expect(head()).toBe(fx.newCommit);
    expect(status().result).toBe("ok");
    expect(progress().result).toBe("ok");
    // The final status names what was not refreshed.
    expect(status().message).toContain(join(fx.base, "installed-updater"));
    // The steps after the failed one ran.
    expect(depsSynced()).toBe(fx.newCommit);
    expect(readJournal()).toBeNull();
  });

  // F10's middle step (install after a good mktemp) and F3/F6: the next run
  // on the same release catches up the installed updater, with no restart.
  it("a failed refresh of the installed updater warns, and the next run installs it without a restart", async () => {
    const updater = join(fx.base, "installed-updater");
    failStub("install", `[[ \${*: -1} == "$FAIL_INSTALL_TO" ]]`);
    fx.env.FAIL_INSTALL_TO = updater;
    const first = await runUpdate(["v2026.7.20"]);
    expect(stubCalls().some((l) => l.endsWith("(failed by the test)"))).toBe(
      true,
    );
    expect(first.code).toBe(0);
    expect(status().result).toBe("ok");
    expect(status().message).toContain(updater);
    expect(installedUpdater()).toBeNull();

    delete fx.env.FAIL_INSTALL_TO;
    rmSync(fx.stubLog);
    const again = await runUpdate(["v2026.7.20"]);
    expect(again.code).toBe(0);
    expect(installedUpdater() ?? "").toContain("v-new");
    expect(serviceOps()).toEqual([]);
    expect(status().result).toBe("ok");
  });

  // The catch-up run's message names what it did, not what it set out to
  // do: a refresh that fails again is only in the warning.
  it("a catch-up run whose refresh fails again does not claim the install", async () => {
    const updater = join(fx.base, "installed-updater");
    failStub("install", `[[ \${*: -1} == "$FAIL_INSTALL_TO" ]]`);
    fx.env.FAIL_INSTALL_TO = updater;
    expect((await runUpdate(["v2026.7.20"])).code).toBe(0);
    rmSync(fx.stubLog);
    const again = await runUpdate(["v2026.7.20"]);
    // The condition: the catch-up run tried the refresh, and it failed.
    expect(stubCalls().some((l) => l.endsWith("(failed by the test)"))).toBe(
      true,
    );
    expect(again.code).toBe(0);
    expect(status().result).toBe("ok");
    expect(installedUpdater()).toBeNull();
    expect(serviceOps()).toEqual([]);
    // The path is in the warning, and nowhere else.
    expect(status().message!.split(updater)).toHaveLength(2);
  });

  // F3: deps-synced is the last record, so a crash before it sends the
  // retry down a path that writes the records again.
  it("a kill in finalize before the last record leaves deps-synced unwritten, and the retry writes every record", async () => {
    signalStub("install");
    const r = await runSignaled(["KILL|1|install -m 755 *"]);
    expect(r.signal).toBe("SIGKILL");
    // The condition: the kill came in the updater refresh, in finalize.
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]!.endsWith(` ${join(fx.base, "installed-updater")}`)).toBe(
      true,
    );
    expect(progress().phase).toBe("finalize");
    expect(progress().result).toBe("running");
    expect(depsSynced()).toBeNull();
    await sh(fx.base, `flock -w 10 ${join(fx.statusDir, "lock")} true`);

    delete fx.env.SIGNAL_AT;
    const retry = await runUpdate(["v2026.7.20"]);
    expect(retry.code).toBe(0);
    expect(status().result).toBe("ok");
    expect(head()).toBe(fx.newCommit);
    expect(readRecord()).toBe("v2026.7.20");
    expect(depsSynced()).toBe(fx.newCommit);
    expect(installedUpdater() ?? "").toContain("v-new");
    expect(readJournal()).toBeNull();
  });

  // F3: the repair arm refreshes the installed updater too.
  it("a repair of the release the checkout is on refreshes the installed updater", async () => {
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    expect(installedUpdater()).toBeNull();
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("--- restart");
    expect(status().result).toBe("ok");
    expect(installedUpdater() ?? "").toContain("v-new");
    expect(depsSynced()).toBe(fx.newCommit);
  });

  // F6, the model's trace: the repair arm's provisional tag survives a kill
  // between its stop and its start, and the retry found tag + record.
  it("after a kill between the repair arm's stop and start, the retry starts the office", async () => {
    expect((await runUpdate(["v2026.7.20"])).code).toBe(0);
    await sh(fx.repo, "git tag -d v2026.7.20");
    rmSync(fx.stubLog);
    const killed = await runSignaled(["KILL|1|systemctl --user stop *"]);
    expect(killed.signal).toBe("SIGKILL");
    // The office went down with the stop; the fixture's /readyz follows a
    // flag, not the stub's service state.
    rmSync(fx.readyFlag);
    expect(serviceState()).toBe("inactive");
    // The condition: the provisional tag is still there, and the record.
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("v2026.7.20");
    expect(depsSynced()).toBe(fx.newCommit);
    await sh(fx.base, `flock -w 10 ${join(fx.statusDir, "lock")} true`);

    delete fx.env.SIGNAL_AT;
    rmSync(fx.stubLog);
    const retry = await runUpdate(["v2026.7.20"]);
    expect(retry.code).toBe(0);
    expect(status().result).toBe("ok");
    expect(serviceOps()).toContain("start");
    expect(serviceState()).toBe("active");
    expect(existsSync(fx.readyFlag)).toBe(true);
  });

  // The already-on-target check waits for an office whose unit runs, so a
  // busy office is not restarted.
  it("an already-current office that answers late is waited for, not restarted", async () => {
    expect((await runUpdate(["v2026.7.20"])).code).toBe(0);
    setConf("READY_TIMEOUT_S", "8");
    shortenSleeps();
    // lock_gate's probe takes one 503, the check's first probe the other.
    lateReady = 2;
    rmSync(fx.stubLog);
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    // The condition: the check probed again after both late answers.
    expect(lateReady).toBeLessThan(0);
    expect(serviceOps()).toEqual([]);
    expect(status().result).toBe("ok");
  });

  // F6: a lagging record is written with no restart.
  it("an already-current office with a lagging installed-release record gets the record, with no restart", async () => {
    expect((await runUpdate(["v2026.7.20"])).code).toBe(0);
    writeRecord("v2026.7.1\n");
    rmSync(fx.stubLog);
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(readRecord()).toBe("v2026.7.20");
    expect(serviceOps()).toEqual([]);
    expect(status().result).toBe("ok");
  });

  // No installed updater to compare: nothing lags, so no finalize loop.
  it("with no installed updater configured, an already-current box stays a true no-op", async () => {
    setConf("UPDATER_PATH", null);
    expect((await runUpdate(["v2026.7.20"])).code).toBe(0);
    rmSync(fx.stubLog);
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(loggedPhases(r.out)).not.toContain("finalize");
    expect(serviceOps()).toEqual([]);
    expect(status().result).toBe("ok");
  });

  // F5: the deps failure's message said "the service is still running"
  // without looking. It must depend on what the service is doing.
  it("a failed dependency sync says what it found of the service", async () => {
    await sh(fx.repo, "git fetch -q --tags origin");
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    const failing = depsFailingUpdater();
    const messages: Record<string, string> = {};
    for (const office of ["answering", "busy", "stopped"] as const) {
      if (office === "answering") writeFileSync(fx.readyFlag, "");
      else rmSync(fx.readyFlag, { force: true });
      writeFileSync(
        join(fx.base, "service-state"),
        office === "stopped" ? "inactive\n" : "active\n",
      );
      rmSync(fx.stubLog, { force: true });
      const r = await runUpdate(["v2026.7.20"], failing);
      expect(r.code).not.toBe(0);
      // The condition: the repair arm failed in deps, before it touched
      // the service.
      expect(loggedPhases(r.out).at(-1)).toBe("deps");
      expect(serviceOps()).toEqual([]);
      expect(status().result).toBe("failed");
      messages[office] = status().message!;
    }
    expect(new Set(Object.values(messages)).size).toBe(3);
  });
});
