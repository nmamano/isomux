// The sandbox of scripts/update-sh*.test.ts, which drive scripts/update.sh,
// the customer-box updater, end-to-end: temp git repos (a bare "origin" and an
// installed checkout), a PATH-stubbed systemctl (records calls, keeps a fake
// active/inactive state, and can mutate the state root on start to simulate a
// migration), a stub bun (fails on demand via BREAK_INSTALL/BREAK_BUILD files
// committed in the target release), a temp state root, and a real loopback
// readiness server whose 200 is gated on a flag file the systemctl stub
// creates after the Nth start. No real systemd, no real bun installs, nothing
// outside the fixture dir. Zero LLM.
//
// The tests' failure-path coverage is the point of the design's explicit
// recovery ladders (internal-docs/release-design.md): failed install, failed
// build, failed readiness rolled back to the old code. The stubs also record
// the published progress file at each call, which is how the phase events
// are observed.

import { expect, afterAll, afterEach, setDefaultTimeout } from "bun:test";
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

export const UPDATE_SH = new URL("./update.sh", import.meta.url).pathname;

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

export let fx: Fixture;
let readyServer: ReturnType<typeof Bun.serve> | null = null;
// What /readyz answers once the office is up: "locked" for a locked office.
let readyBody = "ok\n";
export function setReadyBody(body: string): void {
  readyBody = body;
}
// How many more /readyz probes answer 503 although the office is up. A test
// may raise it between two runs (a busy office).
export let lateReady = 0;
export function setLateReady(probes: number): void {
  lateReady = probes;
}

// Mitigation: avoid a synchronous child-exit wait on the main thread.
// Bun 1.3.11 timed out a live sleep with BOTH helpers on 2026-09-10:
// /tmp/ci-hang/rev/m-h-async.log and /tmp/ci-hang/rev/m-h-sync.log.
// The sync control unblocked after SIGTERM; it did not reproduce the
// exited-child spin. The async form is not a fix for a Bun reaping bug.
export async function sh(cwd: string, cmd: string): Promise<string> {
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

const TAG = "v2026.7.20";

// The release: c2, tagged on origin only, and the checkout back at c1.
const release = (oldCommit: string) =>
  `git add . && git commit -qm c2 && git tag -a ${TAG} -m ${TAG} && git push -q origin main --tags && git checkout -q --detach ${oldCommit} && git tag -d ${TAG} >/dev/null && git rev-parse main`;

function writeRelease(repo: string): void {
  writeFileSync(join(repo, "app.txt"), "new\n");
  writeFileSync(join(repo, "scripts", "update.sh"), "# fake updater v-new\n");
}

// The repositories that each fixture copies: with c1 alone, and with the
// release too. No case may write here: useUpdateFixture checks it.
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
// release tag known only to origin (fetch must bring it). Sets fx.
export async function buildFixture(opts: {
  newFiles?: Record<string, string>;
  readyAfterStarts?: number;
  failStarts?: number;
  mutateStateOnStart?: boolean;
  stopStaysActive?: boolean;
  caddyActive?: boolean;
  caddyUnitPresent?: boolean;
  /** /readyz answers 503 this many times after the office is up. */
  lateReadyPolls?: number;
}): Promise<void> {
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
if [[ -n \${SIGNAL_AT:-} ]]; then signal-point "systemctl $*" || exit 1; fi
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
    [[ -z \${WORLD_LOG:-} ]] || rm -f "$READY_FLAG"
    ;;
  start)
    # The start of the resume is no start of the office. It gives up when the
    # updater still holds the lock.
    if [[ $* == *isomux-update-resume* ]]; then
      if flock -n "$LOCK_FILE" true; then echo free; else echo held; fi >> "$RESUME_LOG"
      exit 0
    fi
    if [[ -n \${WORLD_LOG:-} && $2 == isomux* && $2 != isomux-* ]]; then
      exec office-start
    fi
    starts=$(grep "systemctl.* start " "$STUB_LOG" | grep -vc isomux-update-resume)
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
    # A test's own office, which decides by itself whether it answers.
    if [[ -x $ON_START ]]; then "$ON_START"; fi
    ;;
  enable)
    for unit in "\${@:2}"; do
      [[ $unit == -* ]] || : > "$ENABLED_DIR/\${unit%.service}"
    done
    ;;
  is-system-running)
    # A shutdown that begins with a signal of signal-point.
    if [[ -e "$SIGNAL_DIR/shutdown" ]]; then SYSTEM_STATE=stopping; fi
    echo "\${SYSTEM_STATE:-running}"
    [[ \${SYSTEM_STATE:-running} == running ]] || exit 1
    ;;
  show)
    if [[ $* == *ActiveEnterTimestamp* && -e \${OFFICE_SINCE:-/nonexistent} ]]; then
      echo "@$(cat "$OFFICE_SINCE")"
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
if [[ -n \${SIGNAL_AT:-} ]]; then signal-point "bun $*" || exit 1; fi
case $1 in
  --version) echo "$V" ;;
  install)
    [[ -e BREAK_INSTALL ]] && { echo "install broken" >&2; exit 1; }
    if [[ -n \${WORLD_LOG:-} ]]; then
      if [[ -n \${BREAK_OLD_INSTALL:-} && $(cat app.txt) == old ]]; then
        echo "no space left on device" >&2; exit 1
      fi
      if [[ -n \${OFFICE_DIES_IN_OLD_INSTALL:-} && $(cat app.txt) == old ]]; then
        echo inactive > "$STUB_STATE"; rm -f "$READY_FLAG"
      fi
      # A second stop signal reaches the whole control group.
      if [[ -n \${TERM_IN_OLD_INSTALL:-} && $(cat app.txt) == old ]]; then
        kill -TERM $$
      fi
      mkdir -p node_modules && cat app.txt > node_modules/release
    fi
    ;;
  run)
    [[ $2 == build:ui && -e BREAK_BUILD ]] && { echo "build broken" >&2; exit 1; }
    if [[ $2 == build:ui && -n \${WORLD_LOG:-} ]]; then
      mkdir -p ui/dist && cat app.txt > ui/dist/release
    fi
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
  // records each signal sent. With CUT set, a call that sends KILL fails
  // without its effect, as for a power cut at that call.
  const signalDir = join(base, "signal");
  mkdirSync(signalDir);
  writeFileSync(
    join(bin, "signal-point"),
    `#!/usr/bin/env bash
call=$1 i=0 cut=0
while IFS='|' read -r sig nth glob; do
  i=$((i + 1))
  [[ -n $glob && $call == $glob ]] || continue
  n=$(($(cat "$SIGNAL_DIR/count-$i" 2>/dev/null || echo 0) + 1))
  echo "$n" > "$SIGNAL_DIR/count-$i"
  ((n == nth)) || continue
  for _ in $(seq 200); do [[ -s $SIGNAL_DIR/updater.pid ]] && break; sleep 0.025; done
  [[ -z \${SHUTDOWN_WITH_SIGNAL:-} ]] || : > "$SIGNAL_DIR/shutdown"
  kill -"$sig" "$(cat "$SIGNAL_DIR/updater.pid")"
  echo "$sig at $call" >> "$SIGNAL_DIR/sent.log"
  [[ -z \${CUT:-} || $sig != KILL ]] || cut=1
done <<<"$SIGNAL_AT"
exit "$cut"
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
    // The user kind writes its units and clears Bun's cache under these: never
    // the account's own.
    HOME: join(base, "home"),
    XDG_CONFIG_HOME: join(base, "config"),
    ENABLED_DIR: join(base, "enabled"),
    STUB_LOG: stubLog,
    PROGRESS_LOG: progressLog,
    PROGRESS_FILE: join(statusDir, "progress.json"),
    STUB_STATE: stubState,
    READY_FLAG: readyFlag,
    TEST_STATE_ROOT: stateRoot,
    SIGNAL_DIR: signalDir,
    RESUME_LOG: join(base, "resume-starts.log"),
    LOCK_FILE: join(statusDir, "lock"),
    ON_START: join(base, "on-start"),
    OFFICE_SINCE: join(base, "office-since"),
    READY_AFTER_STARTS: String(opts.readyAfterStarts ?? 1),
    FAIL_STARTS: String(opts.failStarts ?? 0),
    CADDY_ACTIVE: opts.caddyActive === false ? "0" : "1",
    CADDY_UNIT_PRESENT: opts.caddyUnitPresent === false ? "0" : "1",
  };
  for (const name of Object.keys(env))
    if (name.startsWith("BUN_INSTALL")) delete env[name];
  for (const dir of ["home", "config", "enabled"]) mkdirSync(join(base, dir));
  if (opts.mutateStateOnStart) env.MUTATE_STATE_ON_START = "1";
  if (opts.stopStaysActive) env.STOP_STAYS_ACTIVE = "1";

  fx = {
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
export async function runUpdate(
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
export function shortenSleeps(): void {
  writeFileSync(
    join(fx.base, "bin", "sleep"),
    "#!/bin/sh\nexec /usr/bin/sleep 0.2\n",
    { mode: 0o755 },
  );
}

// The commit of the detached checkout.
export function head(): string {
  const at = readFileSync(join(fx.repo, ".git", "HEAD"), "utf8").trim();
  if (!/^[0-9a-f]{40}$/.test(at))
    throw new Error(`the checkout is not at a commit: ${at}`);
  return at;
}

export function stubCalls(): string[] {
  return existsSync(fx.stubLog)
    ? readFileSync(fx.stubLog, "utf8").trim().split("\n")
    : [];
}

export function status(): Record<string, string> {
  return JSON.parse(readFileSync(join(fx.statusDir, "status.json"), "utf8"));
}

export interface Progress {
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
  restartSafe?: boolean;
  message?: string;
}

// The phases this run's log entered ("--- <phase>" lines), in order.
export function loggedPhases(out: string): string[] {
  return [...out.matchAll(/^\[isomux-update\] --- ([a-z-]+)$/gm)].map(
    (m) => m[1],
  );
}

export function progressPath(): string {
  return join(fx.statusDir, "progress.json");
}

export function progress(): Progress {
  return JSON.parse(readFileSync(progressPath(), "utf8"));
}

// [call, published progress] pairs recorded by the stubs, in call order.
export function progressAtCalls(): { call: string; progress: Progress }[] {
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

export function disposeFixture(): void {
  readyBody = "ok\n";
  readyServer?.stop(true);
  readyServer = null;
  rmSync(fx.base, { recursive: true, force: true });
}

// Each test file calls it once, at its top level.
export function useUpdateFixture(): void {
  // Failure-path tests wait out real readiness timeouts (a few seconds each).
  setDefaultTimeout(60_000);
  afterEach(disposeFixture);
  afterAll(async () => {
    if (!template) return;
    const { dir, refs } = await template;
    // The next test file of this process builds its own.
    template = null;
    const now = templateRefs(dir);
    rmSync(dir, { recursive: true, force: true });
    expect(now).toEqual(refs);
  });
}

// The root-owned record of the installed release. Its name is the protocol
// between the installer, the updater and these tests.
function recordPath(): string {
  return join(fx.statusDir, "installed-release");
}

export function writeRecord(content: string): void {
  mkdirSync(fx.statusDir, { recursive: true });
  writeFileSync(recordPath(), content);
}

export function readRecord(): string | null {
  return existsSync(recordPath())
    ? readFileSync(recordPath(), "utf8").trim()
    : null;
}

// Side-by-side Bun installs (task ffd70e4a). The target release carries a fake
// installer with the bun-mode marker that does what converge_bun does to the
// layout (adopt the current Bun into <dir>/<version>/bun, add the pinned one,
// swap $BUN), and logs how the updater ran it. converge_bun itself is covered
// in deploy/install-bun.test.ts.
export const PIN = "1.4.9";
export const OLD_BUN = "1.3.11";

export function bunModeInstaller(
  opts: { failAfterSwitch?: boolean } = {},
): string {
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

export function pinnedRelease(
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

export function bunPath(): string {
  return join(fx.base, "bin", "bun");
}

export function bunDir(): string {
  return join(fx.statusDir, "bun");
}

export function bunVersion(): string {
  const r = Bun.spawnSync([bunPath(), "--version"]);
  return r.stdout.toString().trim();
}

// The Bun version each target or rollback `bun install` / `bun run build:ui`
// ran on, in call order.
export function buildSteps(): string[] {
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

// A retry after a crash, a kill or a stop mid-update (task a3a335f7). Before
// its first change the update records the commit and Bun it came from in
// $STATUS_DIR/update-journal, with what it updates to and how far it came.
// A run that finds the record takes the full path with its rollback, and owns
// a dirty checkout as its own half checkout. Findings F1 and F8 of the TLA+
// model in formal/update.
export function journalPath(): string {
  return join(fx.statusDir, "update-journal");
}

export function readJournal(): string | null {
  return existsSync(journalPath()) ? readFileSync(journalPath(), "utf8") : null;
}

export async function porcelain(): Promise<string> {
  return await sh(fx.repo, "git status --porcelain");
}

// The stops and starts of the office.
export function serviceOps(): string[] {
  return stubCalls()
    .filter((l) => / (stop|start) /.test(l) && !/isomux-update-resume/.test(l))
    .map((l) => (l.includes(" stop ") ? "stop" : "start"));
}

// Each time a run started the resume of its own update, and whether the update
// lock was free then ("free" or "held").
export function resumeStarts(): string[] {
  const log = fx.env.RESUME_LOG!;
  return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
}

// ---- Stop signals (systemctl stop, Ctrl-C, a clean reboot) ----

// Runs the update with SIGNAL_AT set (see signal-point in buildFixture): each
// "SIG|nth|glob" line signals the updater's shell from inside the nth stub
// call that matches the glob.
export async function runSignaled(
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
export function signalStub(name: string): void {
  const real = Bun.which(name, { PATH: process.env.PATH ?? "" });
  if (!real) throw new Error(`no ${name} on PATH`);
  writeFileSync(
    join(fx.base, "bin", name),
    `#!/usr/bin/env bash
if [[ -n \${SIGNAL_AT:-} ]]; then signal-point "${name} $*" || exit 1; fi
exec ${real} "$@"
`,
    { mode: 0o755 },
  );
}

export function serviceState(): string {
  return readFileSync(join(fx.base, "service-state"), "utf8").trim();
}
