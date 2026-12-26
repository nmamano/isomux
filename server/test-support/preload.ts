// bun test preload (wired in bunfig.toml). Runs ONCE per test process, before
// any test file imports server/config.ts, so STATE_ROOT resolves to a throwaway
// temp dir for the whole run. Two payoffs:
//   - T1 tests can boot the real server (server/test-support/harness.ts) against
//     temp state instead of the live ~/.isomux.
//   - The DI disk assertions no longer need to win an import-time race to set
//     ISOMUX_HOME (they were skipped in shared runs precisely because they lost
//     it); with ISOMUX_HOME preset, STATE_ROOT is already a temp dir.
//
// IMPORTANT: this file must NOT import server/config.ts. config.ts resolves
// STATE_ROOT once at import; importing it here (directly or transitively) before
// we set ISOMUX_HOME would freeze STATE_ROOT to the real home. temp-state.ts
// pulls in only os/fs/path, so it is safe to import.
import { afterAll, afterEach, beforeEach } from "bun:test";
import { AsyncLocalStorage } from "async_hooks";
import { mkdirSync, realpathSync } from "fs";
import { homedir, tmpdir } from "os";
import { join, sep } from "path";
import { canonicalize, removeStateDir } from "./temp-state.ts";
import {
  createTestTempRoot,
  removeTestTempRoot,
  stopRunProcesses,
  sweepStaleTestTempRoots,
  testTempBase,
} from "./temp-root.ts";
import { inheritedGitRepoEnv } from "./git-env.ts";
import { dropOwnProcessMarker } from "../process-guard.ts";
import { recordStartGlobals } from "../../ui/test-support/start-globals.ts";
import {
  _testClearAgentManagerStops,
  _testStopAgentManagers,
} from "../agent-manager-stops.ts";
import { _testResetStateCaches } from "../state-cache-resets.ts";
import { takePolicyEvents } from "../policy/policy-events.ts";
import {
  _testStateProbes,
  registerTestStateProbe,
} from "../test-state-probes.ts";
import {
  setVendorReach,
  vendorReach,
  type VendorReach,
} from "../backends/vendor-reach.ts";
import { watchTestFiles } from "./file-boundary.ts";

// No test sends a probe to an engine vendor's host (vendor-reach.ts): every
// host answers, which keeps each launch as it was. A test of the probe makes
// its own instance and puts this one back.
const testVendorReach: VendorReach = {
  reachNow: () => "answered",
  reach: async () => "answered",
};
setVendorReach(testVendorReach);
registerTestStateProbe("vendor reach", {
  read: vendorReach,
  baseline: testVendorReach,
  show: (reach) =>
    reach === testVendorReach ? "the preload's instance" : "another instance",
  restore: (reach) => setVendorReach(reach as VendorReach),
});

// Next builds its request store once, at load, from globalThis.AsyncLocalStorage,
// and falls back to a fake whose exit() throws. A Next server sets the global
// before anything else; a test process does not, so a file that loads
// next/navigation before another file loads Next's server environment (which
// wraps every console method in that store's exit()) made each later console
// call throw. Set the global here, as Next's node-environment-baseline does.
const globals = globalThis as { AsyncLocalStorage?: unknown };
if (typeof globals.AsyncLocalStorage !== "function") {
  globals.AsyncLocalStorage = AsyncLocalStorage;
}

// A git hook or `git rebase --exec` exports GIT_DIR to this process, and every
// git command a test runs in its temp repo would act on that repository
// instead. Deleting the variables here does not help: bun gives a child
// spawned without an explicit env the process's startup environment, not
// process.env. It exits instead of throwing: bun reports a preload throw
// against the first test file and runs the other files. See git-env.ts.
const inheritedGit = inheritedGitRepoEnv(process.env);
if (inheritedGit.length > 0) {
  console.error(
    `[test preload] ${inheritedGit.join(", ")} set: tests that run git would ` +
      `write into that repository. Unset them before bun test.`,
  );
  process.exit(1);
}

// A run from an agent's shell has the process marker of that agent's session.
// Drop it, as an office does at its start: the environments that tests build
// from process.env must not carry it.
dropOwnProcessMarker();

// Test processes must not race each other or the live office for app ports.
// Each process claims one block by holding its sentinel socket. The kernel
// releases the claim on every kind of process death, including SIGKILL. Bun's
// reusePort option is opt-in; omitting it makes a second bind fail.
const TEST_APP_PORT_FIRST = 23_000;
// 32_695 is the last usable port after 96 whole 101-port blocks below Linux's
// default ephemeral floor of 32_768.
const TEST_APP_PORT_LAST = 32_695;
const TEST_APP_PORTS_PER_BLOCK = 100;
const TEST_APP_BLOCK_SIZE = TEST_APP_PORTS_PER_BLOCK + 1;

function claimTestAppPortBlock(): {
  sentinel: Bun.TCPSocketListener<undefined>;
  min: number;
  max: number;
} {
  for (
    let sentinelPort = TEST_APP_PORT_FIRST;
    sentinelPort + TEST_APP_PORTS_PER_BLOCK <= TEST_APP_PORT_LAST;
    sentinelPort += TEST_APP_BLOCK_SIZE
  ) {
    try {
      const sentinel = Bun.listen({
        hostname: "127.0.0.1",
        port: sentinelPort,
        socket: { data() {} },
      });
      return {
        sentinel,
        min: sentinelPort + 1,
        max: sentinelPort + TEST_APP_PORTS_PER_BLOCK,
      };
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === "EADDRINUSE" || code === "EACCES") continue;
      throw err;
    }
  }
  throw new Error(
    `[test preload] no process-exclusive app port block is available in ${TEST_APP_PORT_FIRST}-${TEST_APP_PORT_LAST}`,
  );
}

if (
  process.env.ISOMUX_TEST_APP_PORT_MIN !== undefined ||
  process.env.ISOMUX_TEST_APP_PORT_MAX !== undefined
) {
  throw new Error(
    "[test preload] test app port range is owned by the preload and cannot be injected",
  );
}

// One temp folder per test process, under the OS temp dir (/tmp on macOS),
// so a run that is killed or times out leaves its temp files in one place:
// TMPDIR points into it, and every tmpdir() caller writes there. Each start
// first removes the folders of runs that are gone and stops the processes they
// left (see temp-root.ts). Bun.spawn without an env still gives a child the
// startup TMPDIR. A folder's owner record names the run's sentinel port, and
// a file next to it the sentinel socket, so a run that takes a gone run's
// port later does not keep the gone run's folder. The sweep runs before the
// claim: this run must not take a gone run's block before it judged that run.
const osTemp = realpathSync(tmpdir());
const tempBase = testTempBase(process.platform, tmpdir());
try {
  sweepStaleTestTempRoots(tempBase);
} catch (err) {
  console.error(`[test preload] could not sweep ${tempBase}: ${String(err)}`);
}
const testAppPortBlock = claimTestAppPortBlock();
process.env.ISOMUX_TEST_PRELOAD = "1";
process.env.ISOMUX_TEST_APP_PORT_MIN = String(testAppPortBlock.min);
process.env.ISOMUX_TEST_APP_PORT_MAX = String(testAppPortBlock.max);
const tempRoot = createTestTempRoot(tempBase, testAppPortBlock.sentinel.port);

// Symlink-aware safety check for an explicitly-set ISOMUX_HOME. Reuses
// temp-state's canonicalize (realpath of the nearest existing ancestor) so a
// symlink like /tmp/x -> ~/.isomux cannot slip a real-state path past a lexical
// check; then requires the resolved path to live strictly under the OS temp dir.
function assertSafeTestHome(home: string): void {
  const canonical = canonicalize(home);
  const realHome = canonicalize(join(homedir(), ".isomux"));
  if (canonical === realHome || canonical.startsWith(realHome + sep)) {
    throw new Error(
      `[test preload] ISOMUX_HOME (${home}) resolves to the real ~/.isomux ` +
        `(${realHome}); refusing to run the test suite against real user state.`,
    );
  }
  const realTmp = canonicalize(osTemp);
  if (!canonical.startsWith(realTmp + sep)) {
    throw new Error(
      `[test preload] ISOMUX_HOME (${home}) resolves to ${canonical}, which is ` +
        `not strictly under the OS temp dir (${realTmp}); test homes must be ` +
        `temp dirs.`,
    );
  }
}

// The end-of-run half of the process state guard (stateChanges, below) reads
// the probes before the afterAll hooks that remove the state home, as they run
// in this order, and fails the run in the last one: a throw would skip them.
let leftAtEnd: string[] = [];
afterAll(() => {
  leftAtEnd = stateChanges(
    (name) => _testStateProbes().get(name)!.baseline,
    false,
  );
});

// A process a test started and did not stop (a detached server) would outlive
// the run, which removes the folder it works in, and no sweep finds it then
// (task 3da9fe26). Before the removals below, which need the folder: the run
// stops what still holds a path in it, and names it, so the leak gets fixed.
// The run does not fail: a process asked to stop may still be exiting here.
afterAll(() => {
  try {
    const stopped = stopRunProcesses(tempBase, tempRoot);
    if (stopped.length > 0)
      console.error(
        `[test preload] stopped ${stopped.length} process(es) the run left running: ${stopped
          .map((p) => `${p.pid} ${p.command}`)
          .join(", ")}`,
      );
  } catch (err) {
    console.error(
      `[test preload] could not stop the processes in ${tempRoot}: ${String(err)}`,
    );
  }
});

const preset = process.env.ISOMUX_HOME?.trim();
if (preset) {
  // Honor an explicit override (e.g. a dedicated temp home for `test:live`),
  // but only if it is canonical-safe and strictly under the OS temp dir.
  assertSafeTestHome(preset);
  // Not ours to delete (we did not create it); leave cleanup to its owner.
} else {
  const home = join(tempRoot, "home");
  mkdirSync(home);
  process.env.ISOMUX_HOME = home;
  // Best-effort guarded cleanup after the whole suite. Bun's test runner does
  // NOT fire preload-registered process "exit"/"beforeExit" handlers (verified:
  // they silently never run), so the prior process.on("exit") cleanup leaked one
  // temp home per `bun test` invocation. A preload-level afterAll runs once after
  // all tests, on the runner's own lifecycle. removeStateDir refuses any target
  // not strictly under the OS temp dir (and the real ~/.isomux), so a misconfig
  // fails loudly rather than wiping user state.
  afterAll(() => {
    try {
      removeStateDir(home);
    } catch (err) {
      // Name the leftover: it can hold credential copies (a live test's
      // auth.json), and nothing else removes it.
      const code = (err as NodeJS.ErrnoException).code ?? String(err);
      console.error(`[test preload] could not remove ${home}: ${code}`);
    }
  });
}

// The process that runs the tests may name its own Claude and Codex homes (an
// office agent runs in its member's), and the engine falls back to the box
// ~/.claude and ~/.codex. Each run gets empty homes of its own, so no test
// reads or writes real skills, plugins or sign-ins. A live test that needs the
// real sign-in reads the inherited value from ISOMUX_TEST_INHERITED_*.
for (const [name, dir] of [
  ["CLAUDE_CONFIG_DIR", "claude-config"],
  ["CODEX_HOME", "codex-home"],
] as const) {
  const inherited = process.env[name];
  if (inherited === undefined)
    delete process.env[`ISOMUX_TEST_INHERITED_${name}`];
  else process.env[`ISOMUX_TEST_INHERITED_${name}`] = inherited;
  const home = join(tempRoot, dir);
  mkdirSync(home);
  process.env[name] = home;
}

// The OpenCode config folder too: a server start makes a missing one, so
// without this a test makes or reads ~/.config/opencode.
process.env.OPENCODE_CONFIG_DIR = join(tempRoot, "opencode-config");

process.env.TMPDIR = tempRoot;

// bun test starts with TZ unset. A file that restored an unset TZ by deleting
// it moved the rest of the process to the system zone, while Intl formatters
// cached before kept the old one. Pinned, every restore puts back this zone.
process.env.TZ ??= Intl.DateTimeFormat().resolvedOptions().timeZone;
// removeStateDir would refuse the folder itself: by then tmpdir() is the
// folder. The sentinel stops only after the folder is gone: a closed sentinel
// tells other runs' sweeps that this run is over.
afterAll(() => {
  try {
    removeTestTempRoot(tempBase, tempRoot);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? String(err);
    console.error(`[test preload] could not remove ${tempRoot}: ${code}`);
  } finally {
    testAppPortBlock.sentinel.stop(true);
  }
});

// Last, so that the DOM harness's baseline holds what this preload set.
recordStartGlobals();

// After every environment change of this preload: the baseline of the
// files that share a process (file-boundary.ts).
const testFiles = watchTestFiles();

// A test's agent managers stop after it: a backend session it left open can
// end later, and that manager's chat line would land in the next test's state
// (task 7a54c6a3). These hooks wrap every file's own: a manager made at a
// file's top level or in beforeAll is cleared here, not stopped, so the tests
// that share it keep it.
// The caches that load from STATE_ROOT (the users store) are dropped before
// and after each test, so a member that a test or an earlier file wiped from
// disk is gone for the next one (task 3a93528c). The reset after the stops: a
// stopping manager may still read them.
beforeEach(() => {
  _testClearAgentManagerStops();
  _testResetStateCaches();
});
afterEach(() => {
  _testStopAgentManagers();
  _testResetStateCaches();
});

// The policy core (server/policy/core.ts) decides with Cedar: a test in
// which Cedar failed, or the loader gave facts no office holds, fails here. A
// test that plants such an event on purpose takes it itself.
afterEach(() => {
  const events = takePolicyEvents();
  if (events.length > 0)
    throw new Error(
      `policy core (server/policy/core.ts): ${events.length} event(s):\n${events
        .slice(0, 5)
        .map((e) => `${e.kind} ${e.action}: ${e.detail}`)
        .join("\n")}`,
    );
});

// The office host, the member OS user record and the member hosts are one
// per process (server/test-state-probes.ts): a test that leaves one changed
// fails here, after its file's own afterEach (task 49f72b72). The office host
// is put back first, so one leak gives one red test, not red runs in every
// later file. A file that changes one in beforeAll and never puts it back
// fails the run at its end (the last afterAll); bun names no file there.
let stateBefore = new Map<string, unknown>();
function stateChanges(
  before: (name: string) => unknown,
  restoring: boolean,
): string[] {
  const changes: string[] = [];
  for (const [name, probe] of _testStateProbes()) {
    const was = before(name);
    const now = probe.read();
    if (Object.is(was, now)) continue;
    changes.push(
      `${name}: ${probe.show(was)} before, ${probe.show(now)} after${restoring && probe.restore ? " (put back)" : ""}`,
    );
  }
  return changes;
}
beforeEach(() => {
  stateBefore = new Map(
    [..._testStateProbes()].map(([name, probe]) => [name, probe.read()]),
  );
});
afterEach(() => {
  // A probe that registered during the test (its module loaded then) has
  // its baseline as the value before.
  const before = (name: string) =>
    stateBefore.has(name)
      ? stateBefore.get(name)
      : _testStateProbes().get(name)!.baseline;
  const changes = stateChanges(before, true);
  if (changes.length === 0) return;
  for (const [name, probe] of _testStateProbes())
    if (probe.restore && !Object.is(before(name), probe.read()))
      probe.restore(before(name));
  throw new Error(
    `the test left process state changed:\n${changes.join("\n")}`,
  );
});
afterAll(() => {
  testFiles.finish();
  const failures: string[] = [];
  if (testFiles.leaks.length > 0)
    failures.push(
      `a test file left state that the next file in its process would get (put back):\n${testFiles.leaks.join("\n")}`,
    );
  if (leftAtEnd.length > 0)
    failures.push(
      `the run ended with process state changed (for example a beforeAll with no afterAll):\n${leftAtEnd.join("\n")}`,
    );
  if (failures.length > 0) throw new Error(failures.join("\n"));
});
