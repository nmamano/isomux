// The OpenCode shared server: when it is replaced, reloaded or stopped at
// idle, and what each lease and turn keeps meanwhile.

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  spyOn,
} from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { localAgentHost, setOfficeAgentHost } from "../../agent-host.ts";
import {
  OpenCodeSupervisor,
  openCodeSupervisorForEnvironment,
  reloadOpenCodeServer,
} from "./supervisor.ts";
import { openCodeProfilePaths } from "./profile-paths.ts";
import { discoverOpenCodeModels } from "./transport.ts";
import type { OpenCodeServerHealth } from "./server-health.ts";
import { expectRejection } from "../../test-support/expect-rejection.ts";
import { makeHealthOnlyBinary } from "../../test-support/opencode-fake-binary.ts";
import {
  alive,
  childEnvironment,
  expectChildEnvironment,
  manualIdleScheduler,
} from "../../test-support/opencode-server-process.ts";
import {
  gateConfig,
  gateServerRuns,
  makeSupervisor,
  mockProvider,
  pendingReplacement,
  root,
  stopSupervisors,
  supervisors,
  within,
} from "./supervisor-fixture.ts";

afterEach(stopSupervisors);
describe("OpenCode shared server supervisor", () => {
  it("replaces changed environment contents and refreshes retained leases", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const supervisor = new OpenCodeSupervisor({
      profileDir: join(path, "profile"),
      serverCwd: path,
      config: gateConfig(mockProvider()),
      launchEnv: { S4_ENV_CANARY: "before" },
      environmentRevision: "revision-before",
      idleShutdownMs: 1000,
      binary,
    });
    supervisors.push(supervisor);
    const retained = await supervisor.acquire();
    // An idle transport has settled its acquire.
    retained.settle();
    const priorPid = retained.pid;
    const priorKey = retained.serverKey;
    await expectChildEnvironment(priorPid, { S4_ENV_CANARY: "before" });
    supervisor.updateLaunchEnvironment(
      { S4_ENV_CANARY: "after" },
      "revision-after",
    );
    const replacement = await supervisor.acquire();
    expect(replacement.pid).not.toBe(priorPid);
    expect(retained.pid).toBe(replacement.pid);
    expect(replacement.serverKey, "a replacement gets a new key").not.toBe(
      priorKey,
    );
    await expectChildEnvironment(replacement.pid, { S4_ENV_CANARY: "after" });
    const response = await fetch(`${retained.baseUrl}/api/info`, {
      headers: { authorization: retained.authHeader },
    });
    expect(response.ok).toBe(true);
    retained.release();
    replacement.release();
  }, 20_000);

  // The helper's own revision check: no in-process replacement runs here,
  // because the second supervisor has no record of its own.
  it("refuses cross-process adoption when the environment revision changed", async () => {
    const path = await root();
    const config = gateConfig(mockProvider());
    const { binary } = await makeHealthOnlyBinary(path);
    const first = new OpenCodeSupervisor({
      profileDir: join(path, "profile"),
      serverCwd: path,
      config,
      environmentRevision: "revision-before",
      binary,
    });
    const second = new OpenCodeSupervisor({
      profileDir: join(path, "profile"),
      serverCwd: path,
      config,
      environmentRevision: "revision-after",
      binary,
    });
    supervisors.push(first, second);
    const oldLease = await first.acquire();
    const oldPid = oldLease.pid;
    const newLease = await second.acquire();
    expect(newLease.pid).not.toBe(oldPid);
    expect(alive(oldPid)).toBe(false);
    oldLease.release();
    newLease.release();
  }, 20_000);

  // Adoption and record upgrades do not depend on elapsed idle time.
  // Each owner releases its lease, but the fixture controls all idle reapers.
  it("adopts an unchanged config but replaces a pre-revision config record", async () => {
    const path = await root();
    const oldConfig = gateConfig(mockProvider());
    const { binary, healthMarker } = await makeHealthOnlyBinary(path);
    const owners: ReturnType<typeof manualIdleScheduler>[] = [];
    const owner = (config: Record<string, unknown>) => {
      const idle = manualIdleScheduler();
      owners.push(idle);
      const supervisor = new OpenCodeSupervisor({
        profileDir: join(path, "profile"),
        serverCwd: path,
        config,
        binary,
        idleScheduler: idle.scheduler,
      });
      supervisors.push(supervisor);
      return supervisor;
    };
    const first = owner(oldConfig);
    const initial = await first.acquire();
    const firstPid = initial.pid;
    initial.release();
    expect(owners[0].isScheduled()).toBe(true);

    const unchanged = owner(oldConfig);
    const adopted = await unchanged.acquire();
    expect(adopted.pid).toBe(firstPid);
    adopted.release();

    const legacyRecord = JSON.parse(
      await readFile(first.recordPath, "utf8"),
    ) as Record<string, unknown>;
    delete legacyRecord.startTicks;
    await writeFile(first.recordPath, `${JSON.stringify(legacyRecord)}\n`);
    const legacyUpgrade = owner(oldConfig);
    const legacyLease = await legacyUpgrade.acquire();
    expect(legacyLease.pid).toBe(firstPid);
    expect(
      typeof JSON.parse(await readFile(first.recordPath, "utf8")).startTicks,
    ).toBe("string");
    legacyLease.release();

    const record = JSON.parse(
      await readFile(first.recordPath, "utf8"),
    ) as Record<string, unknown>;
    delete record.configRevision;
    await writeFile(first.recordPath, `${JSON.stringify(record)}\n`);
    const changedConfig = {
      ...oldConfig,
      agent: {
        "isomux-cron": {
          mode: "primary",
          permission: { bash: "allow", edit: "allow" },
        },
      },
    };
    const upgraded = owner(changedConfig);
    const replaced = await upgraded.acquire();
    expect(replaced.pid).not.toBe(firstPid);
    expect(alive(firstPid)).toBe(false);
    expect((await readFile(healthMarker, "utf8")).length).toBeGreaterThan(0);
    replaced.release();
  }, 20_000);

  // Task 8d9561a5: a member's env edit while another agent ran a long turn
  // held every new turn and model list for two minutes, then failed them.
  it("keeps the current server for new turns and model lists while a turn runs, and replaces it when the last turn ends", async () => {
    const path = await root();
    const { binary, launchMarker } = await makeHealthOnlyBinary(path);
    const memberDir = join(path, "member-opencode");
    const supervisor = makeSupervisor(
      path,
      { share: "disabled" },
      1000,
      // An empty value is no key (task 10a09ec8).
      { S4_ENV_CANARY: "before", OPENCODE_API_KEY: "" },
      binary,
    );
    const long = await supervisor.acquire();
    await long.beginTurn();
    const priorPid = long.pid;
    await expectChildEnvironment(priorPid, { S4_ENV_CANARY: "before" });
    expect(long.replacementPending).toBe(false);
    expect(long.hasLaunchVariable("S4_ENV_CANARY")).toBe(true);
    expect(long.hasLaunchVariable("OPENCODE_API_KEY")).toBe(false);
    supervisor.updateLaunchEnvironment(
      {
        OPENCODE_CONFIG_DIR: memberDir,
        S4_ENV_CANARY: "after",
        OPENCODE_API_KEY: "zen-test-key",
      },
      "revision-after",
    );
    const launches = async () =>
      (await readFile(launchMarker, "utf8")).trim().split("\n").length;
    expect(await launches()).toBe(1);

    const next = await within(
      (async () => {
        const lease = await supervisor.acquire();
        await lease.beginTurn();
        return lease;
      })(),
      5000,
    );
    if (typeof next === "string") throw new Error(`new turn ${next}`);
    expect(next.pid).toBe(priorPid);
    expect(next.replacementPending, "the new turn uses the old settings").toBe(
      true,
    );
    expect(
      next.hasLaunchVariable("OPENCODE_API_KEY"),
      "a saved key is not on the running server",
    ).toBe(false);
    const models = await within(discoverOpenCodeModels(supervisor, path), 5000);
    expect(models).toEqual([expect.objectContaining({ id: "fake/m" })]);
    expect(alive(priorPid)).toBe(true);
    expect(await launches()).toBe(1);

    // The long turn still runs: another turn ending keeps the server.
    next.endTurn();
    next.release();
    await Bun.sleep(100);
    expect(alive(priorPid)).toBe(true);

    long.endTurn();
    const deadline = Date.now() + 5000;
    while (alive(priorPid) && Date.now() < deadline) await Bun.sleep(25);
    expect(alive(priorPid), "the last turn's end replaces the server").toBe(
      false,
    );
    const after = await supervisor.acquire();
    await after.beginTurn();
    expect(after.pid).not.toBe(priorPid);
    expect(long.pid, "a retained lease follows the replacement").toBe(
      after.pid,
    );
    expect(after.replacementPending).toBe(false);
    await expectChildEnvironment(after.pid, { S4_ENV_CANARY: "after" });
    expect(
      [after, long].map((lease) => lease.hasLaunchVariable("OPENCODE_API_KEY")),
      "the replacement and a retained lease have the key",
    ).toStrictEqual([true, true]);
    after.endTurn();
    after.release();
    long.release();
  }, 20_000);

  // Task f92287b8: a container or a VPN changes the box's addresses while a
  // turn runs, and another agent starts. The helper reads the addresses of
  // the box, so its own preload (a bunfig.toml in its folder) gives them.
  it("keeps the server and its turn when the box's addresses changed before another acquire", async () => {
    const path = await root();
    const { binary, launchMarker } = await makeHealthOnlyBinary(path);
    const addresses = join(path, "addresses.json");
    const reads = join(path, "helper-addresses");
    const setAddresses = (...list: string[]) =>
      writeFile(addresses, JSON.stringify(list));
    await writeFile(
      join(path, "bunfig.toml"),
      'preload = ["./addresses.ts"]\n',
    );
    await writeFile(
      join(path, "addresses.ts"),
      `import { appendFileSync, readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
const list = JSON.parse(readFileSync(${JSON.stringify(addresses)}, "utf8"));
os.networkInterfaces = () => ({
  test0: list.map((address) => ({ family: "IPv4", address })),
});
syncBuiltinESMExports();
if (process.env.OPENCODE_SERVER_RECORD && process.env.OPENCODE_SAFETY_ROOTS)
  appendFileSync(${JSON.stringify(reads)}, list.length + "\\n");
`,
    );
    await setAddresses("192.0.2.1");
    const supervisor = makeSupervisor(
      path,
      { share: "disabled" },
      1000,
      {},
      binary,
    );
    const running = await supervisor.acquire();
    await running.beginTurn();
    const { pid } = running;

    await setAddresses("192.0.2.1", "192.0.2.7");
    const other = await supervisor.acquire();
    const helperSaw = (await readFile(reads, "utf8")).trim().split("\n");
    expect(helperSaw[0], "the first start's address list").toBe("1");
    expect(helperSaw.at(-1), "the acquire asked the helper again").toBe("2");
    expect(other.pid).toBe(pid);
    expect(alive(pid)).toBe(true);
    expect((await readFile(launchMarker, "utf8")).trim().split("\n")).toEqual([
      String(pid),
    ]);
    running.endTurn();
    running.release();
    other.release();
  }, 20_000);

  // Task d4a7031e: a save reaches a running server at once. Its replacement
  // waits for a running turn and runs at once on an idle server; the next
  // session start, with the same inputs, requests no second one.
  it("takes saved settings: waits for a running turn, then needs no second replacement", async () => {
    const path = await root();
    const { binary, launchMarker } = await makeHealthOnlyBinary(path);
    const memberDir = join(path, "member-opencode");
    const supervisor = makeSupervisor(
      path,
      { share: "disabled" },
      1000,
      { S4_ENV_CANARY: "before" },
      binary,
    );
    const launches = async () =>
      (await readFile(launchMarker, "utf8")).trim().split("\n").length;
    const turn = await supervisor.acquire();
    await turn.beginTurn();
    const priorPid = turn.pid;
    const env = { OPENCODE_CONFIG_DIR: memberDir, S4_ENV_CANARY: "after" };
    supervisor.updateSettings(env, "revision-after", []);
    expect(turn.replacementPending).toBe(true);
    await Bun.sleep(100);
    expect(alive(priorPid), "the running turn keeps its server").toBe(true);

    turn.endTurn();
    const deadline = Date.now() + 5000;
    while (alive(priorPid) && Date.now() < deadline) await Bun.sleep(25);
    expect(alive(priorPid), "the last turn's end replaces the server").toBe(
      false,
    );
    // The session start's own update, with the same inputs.
    expect(supervisor.updateLaunchEnvironment(env, "revision-after")).toBe(
      false,
    );
    const after = await supervisor.acquire();
    await after.beginTurn();
    expect(after.replacementPending).toBe(false);
    await expectChildEnvironment(after.pid, { S4_ENV_CANARY: "after" });
    const launched = await launches();
    after.endTurn();
    turn.release();

    // A save with the same inputs on an idle server replaces nothing.
    const samePid = after.pid;
    supervisor.updateSettings(env, "revision-after", []);
    expect(after.replacementPending).toBe(false);
    await Bun.sleep(200);
    expect(alive(samePid), "the same settings keep the server").toBe(true);
    expect(await launches()).toBe(launched);

    // Idle: the next save replaces the server at once.
    const idlePid = after.pid;
    supervisor.updateSettings(
      { ...env, S4_ENV_CANARY: "idle" },
      "revision-idle",
      [],
    );
    const idleDeadline = Date.now() + 5000;
    while (alive(idlePid) && Date.now() < idleDeadline) await Bun.sleep(25);
    expect(alive(idlePid), "an idle server is replaced at once").toBe(false);
    // A held lease gets the new server, which starts after the stop.
    while (after.pid === idlePid && Date.now() < idleDeadline)
      await Bun.sleep(25);
    expect(after.pid, "a held lease follows the replacement").not.toBe(idlePid);
    expect(await launches()).toBe(launched + 1);
    after.release();
  }, 20_000);

  // Task 2008c993: the office sign-in fallback changes the key the member's
  // shared server starts with, and the agent's turn must not start before the
  // server runs with it. The wait lasts while another agent's turn runs on
  // the old server, and ends with the replacement.
  it("waits until the server runs with new settings: through a running turn, and at once with none running", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const memberDir = join(path, "member-opencode");
    const supervisor = makeSupervisor(
      path,
      { share: "disabled" },
      1000,
      { S4_ENV_CANARY: "member-key" },
      binary,
    );
    // Nothing runs: no wait.
    await supervisor.waitUntilCurrent();

    const other = await supervisor.acquire();
    await other.beginTurn();
    const priorPid = other.pid;
    supervisor.updateSettings(
      { OPENCODE_CONFIG_DIR: memberDir, S4_ENV_CANARY: "office-key" },
      "revision-office",
      [],
    );
    let current = false;
    const waiting = supervisor.waitUntilCurrent().then(() => {
      current = true;
    });
    await Bun.sleep(200);
    expect(current, "the wait lasts while the other turn runs").toBe(false);
    expect(alive(priorPid)).toBe(true);

    other.endTurn();
    await waiting;
    expect(alive(priorPid), "the wait ends after the replacement").toBe(false);
    const next = await supervisor.acquire();
    await next.beginTurn();
    expect(next.replacementPending).toBe(false);
    await expectChildEnvironment(next.pid, { S4_ENV_CANARY: "office-key" });
    next.endTurn();
    next.release();
    other.release();
  }, 20_000);

  it("takes saved settings with no server running: nothing is pending, and the next start uses them", async () => {
    const path = await root();
    const { binary, launchMarker } = await makeHealthOnlyBinary(path);
    const supervisor = makeSupervisor(
      path,
      { share: "disabled" },
      1000,
      { S4_ENV_CANARY: "before" },
      binary,
    );
    supervisor.updateSettings(
      {
        OPENCODE_CONFIG_DIR: join(path, "member-opencode"),
        S4_ENV_CANARY: "saved",
      },
      "revision-saved",
      [],
    );
    const lease = await supervisor.acquire();
    await lease.beginTurn();
    expect(lease.replacementPending).toBe(false);
    await expectChildEnvironment(lease.pid, { S4_ENV_CANARY: "saved" });
    expect(
      (await readFile(launchMarker, "utf8")).trim().split("\n"),
      "one start",
    ).toHaveLength(1);
    lease.endTurn();
    lease.release();
  }, 20_000);

  it("replaces a stale cross-process record before starting", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const supervisor = makeSupervisor(
      path,
      gateConfig(mockProvider()),
      1000,
      {},
      binary,
    );
    await mkdir(supervisor.profileDir, { recursive: true });
    await writeFile(
      supervisor.recordPath,
      `${JSON.stringify({
        pid: 999_999_999,
        port: 43100,
        password: "stale",
        binary,
        profileDir: supervisor.profileDir,
      })}\n`,
    );
    const lease = await supervisor.acquire();
    expect(lease.pid).not.toBe(999_999_999);
    expect(alive(lease.pid)).toBe(true);
    lease.release();
  }, 20_000);

  it("does not replace an identity-matching server after a false health result while another turn is active", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    let health: OpenCodeServerHealth = "healthy";
    let ensures = 0;
    const idle = manualIdleScheduler();
    const supervisor = new OpenCodeSupervisor({
      profileDir: join(path, "profile"),
      serverCwd: path,
      config: gateConfig(mockProvider()),
      binary,
      ensureServerSink: () => ensures++,
      turnHealthCheck: async () => health,
      idleScheduler: idle.scheduler,
    });
    supervisors.push(supervisor);
    const active = await supervisor.acquire();
    const entering = await supervisor.acquire();
    await active.beginTurn();
    const retainedPid = active.pid;
    health = "unreachable";

    await expectRejection(entering.beginTurn(), /health check failed/);

    expect(ensures).toBe(2);
    expect(active.pid).toBe(retainedPid);
    expect(entering.pid).toBe(retainedPid);
    expect(alive(retainedPid)).toBe(true);
    active.endTurn();
    active.release();
    entering.release();
    expect(idle.isScheduled()).toBe(true);
  }, 20_000);

  it("recovers a lone active turn before its prompt when health fails", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    let health: OpenCodeServerHealth = "healthy";
    let ensures = 0;
    const supervisor = new OpenCodeSupervisor({
      profileDir: join(path, "profile"),
      serverCwd: path,
      config: gateConfig(mockProvider()),
      binary,
      ensureServerSink: () => ensures++,
      turnHealthCheck: async () => health,
    });
    supervisors.push(supervisor);
    const lease = await supervisor.acquire();
    await lease.beginTurn();
    health = "unreachable";

    await lease.recoverBeforePrompt();

    expect(ensures).toBe(2);
    lease.endTurn();
    lease.release();
  }, 20_000);

  it("does not recover before a prompt when another lease has an active turn", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    let health: OpenCodeServerHealth = "healthy";
    let ensures = 0;
    const supervisor = new OpenCodeSupervisor({
      profileDir: join(path, "profile"),
      serverCwd: path,
      config: gateConfig(mockProvider()),
      binary,
      ensureServerSink: () => ensures++,
      turnHealthCheck: async () => health,
    });
    supervisors.push(supervisor);
    const recovering = await supervisor.acquire();
    const active = await supervisor.acquire();
    await recovering.beginTurn();
    await active.beginTurn();
    health = "unreachable";

    await expectRejection(
      recovering.recoverBeforePrompt(),
      /health check failed/,
    );

    expect(ensures).toBe(2);
    recovering.endTurn();
    active.endTurn();
    recovering.release();
    active.release();
  }, 20_000);

  it("binds two retained leases to one replacement after their shared process dies", async () => {
    const path = await root();
    const { binary, launchMarker } = await makeHealthOnlyBinary(path);
    const supervisor = makeSupervisor(
      path,
      gateConfig(mockProvider()),
      1000,
      {},
      binary,
    );
    const first = await supervisor.acquire();
    const second = await supervisor.acquire();
    const deadPid = first.pid;
    process.kill(deadPid, "SIGKILL");

    await Promise.all([first.beginTurn(), second.beginTurn()]);

    expect(first.pid).not.toBe(deadPid);
    expect(second.pid).toBe(first.pid);
    expect(
      (await readFile(launchMarker, "utf8")).trim().split("\n"),
    ).toHaveLength(2);
    first.endTurn();
    second.endTurn();
    first.release();
    second.release();
  }, 20_000);

  it("reaps only after idle and never during an active turn", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const idle = manualIdleScheduler();
    const supervisor = new OpenCodeSupervisor({
      profileDir: join(path, "profile"),
      serverCwd: path,
      config: gateConfig(mockProvider()),
      idleShutdownMs: 80,
      binary,
      idleScheduler: idle.scheduler,
    });
    supervisors.push(supervisor);
    const lease = await supervisor.acquire();
    await lease.beginTurn();
    lease.release();
    expect(idle.isScheduled()).toBe(false);
    expect(alive(lease.pid)).toBe(true);
    lease.endTurn();
    expect(idle.isScheduled()).toBe(true);
    await idle.fire();
    expect(alive(lease.pid)).toBe(false);
  }, 20_000);

  // Task 6619a97a: an acquire on its way holds the server like a lease. The
  // last release before it counts must not leave an idle stop armed under it.
  it("arms no idle stop while an acquire is on its way, and arms it once the last lease is released", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const idle = manualIdleScheduler();
    const supervisor = new OpenCodeSupervisor({
      profileDir: join(path, "profile"),
      serverCwd: path,
      config: gateConfig(mockProvider()),
      binary,
      idleScheduler: idle.scheduler,
    });
    supervisors.push(supervisor);
    const first = await supervisor.acquire();
    const pid = first.pid;
    const acquiring = supervisor.acquire();
    first.release();
    const armedOnItsWay = idle.isScheduled();
    const next = await acquiring;
    expect(armedOnItsWay, "armed under an acquire on its way").toBe(false);
    expect(next.pid).toBe(pid);
    expect(idle.isScheduled(), "armed under a counted lease").toBe(false);
    const response = await fetch(`${next.baseUrl}/api/info`, {
      headers: { authorization: next.authHeader },
    });
    expect(response.ok).toBe(true);
    next.release();
    expect(idle.isScheduled(), "not armed after the last release").toBe(true);
    await idle.fire();
    expect(alive(pid)).toBe(false);
  }, 20_000);

  it("waits for an idle shutdown before granting a new healthy lease", async () => {
    const path = await root();
    const { binary, healthMarker } = await makeHealthOnlyBinary(path);
    const idle = manualIdleScheduler();
    const supervisor = new OpenCodeSupervisor({
      profileDir: join(path, "profile"),
      serverCwd: path,
      config: gateConfig(mockProvider()),
      idleShutdownMs: 20,
      binary,
      idleScheduler: idle.scheduler,
    });
    supervisors.push(supervisor);
    const first = await supervisor.acquire();
    first.release();
    const shutdown = idle.fire();
    const next = await supervisor.acquire();
    await shutdown;
    expect(alive(next.pid)).toBe(true);
    const response = await fetch(`${next.baseUrl}/api/info`, {
      headers: { authorization: next.authHeader },
    });
    expect(response.ok).toBe(true);
    expect((await readFile(healthMarker, "utf8")).length).toBeGreaterThan(0);
    next.release();
  }, 20_000);

  // Holds every server start (not a stop) at the agent host until the test
  // releases it. The caller restores localAgentHost.
  function holdServerStarts() {
    const held: { run: () => void; done: Promise<void> }[] = [];
    let holding = true;
    setOfficeAgentHost({
      ...localAgentHost,
      run: async (argv, options) => {
        if (!holding || options?.env?.OPENCODE_SERVER_ACTION === "stop")
          return localAgentHost.run(argv, options);
        let run = () => {};
        const gate = new Promise<void>((resolve) => (run = resolve));
        let finish = () => {};
        const done = new Promise<void>((resolve) => (finish = resolve));
        held.push({ run, done });
        await gate;
        try {
          return await localAgentHost.run(argv, options);
        } finally {
          finish();
        }
      },
    });
    return {
      held,
      // Waits until `calls` reports a second caller in ensureServer, then
      // gives a second start time to reach the host.
      async secondCaller(calls: () => number, count: number) {
        while (calls() < count) await Bun.sleep(5);
        const deadline = Date.now() + 200;
        while (held.length < 2 && Date.now() < deadline) await Bun.sleep(5);
      },
      // Runs the held starts one at a time, the last one first: a later start
      // completes before the start in flight, the order in which the start
      // in flight finds a server it cannot adopt and stops it. Starts after
      // this run at once.
      async releaseLastFirst() {
        holding = false;
        for (const start of [...held].reverse()) {
          start.run();
          await start.done;
        }
      },
    };
  }

  async function launches(marker: string): Promise<number> {
    return (await readFile(marker, "utf8")).split("\n").filter(Boolean).length;
  }

  async function dies(pid: number): Promise<boolean> {
    const deadline = Date.now() + 5000;
    while (alive(pid) && Date.now() < deadline) await Bun.sleep(25);
    return !alive(pid);
  }

  // The server stops of this describe that are under way at the agent host.
  let stopsRunning = 0;
  let restoreRun = () => {};
  beforeAll(() => {
    const run = localAgentHost.run;
    const spy = spyOn(localAgentHost, "run").mockImplementation(
      async (argv, options) => {
        const stop = options?.env?.OPENCODE_SERVER_ACTION === "stop";
        if (stop) stopsRunning++;
        try {
          return await run(argv, options);
        } finally {
          if (stop) stopsRunning--;
        }
      },
    );
    restoreRun = () => spy.mockRestore();
  });
  afterAll(() => restoreRun());

  // Whether what just happened leaves the server up. A wrong stop reaches the
  // host a few file calls after the event and takes much longer than this
  // wait to end, so there is no need to wait for a process to die.
  async function staysUp(pid: number): Promise<boolean> {
    await Bun.sleep(100);
    return stopsRunning === 0 && alive(pid);
  }

  // Task 6619a97a: a failed acquire after the last release keeps the idle
  // stop of the server that still runs.
  it("keeps the idle stop armed after an acquire fails on a server nothing uses", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const idle = manualIdleScheduler();
    const supervisor = new OpenCodeSupervisor({
      profileDir: join(path, "profile"),
      serverCwd: path,
      config: { share: "disabled" },
      launchEnv: { OPENCODE_CONFIG_DIR: join(path, "member-opencode") },
      binary,
      idleScheduler: idle.scheduler,
    });
    supervisors.push(supervisor);
    const first = await supervisor.acquire();
    const pid = first.pid;
    // The next acquire must replace this server, and its start fails.
    first.markUnresponsive(pid, true);
    first.release();
    expect(idle.isScheduled()).toBe(true);
    const runs = gateServerRuns();
    try {
      runs.failStarts();
      await expectRejection(supervisor.acquire(), /test start failure/);
    } finally {
      setOfficeAgentHost(localAgentHost);
    }
    expect(alive(pid)).toBe(true);
    expect(
      idle.isScheduled(),
      "the failed acquire disarmed the idle stop",
    ).toBe(true);
    await idle.fire();
    expect(alive(pid)).toBe(false);
  }, 20_000);

  // Task 6619a97a: the idle stop runs from a timer, where a rejection would
  // end the office process. A failed stop keeps the server, and its idle
  // stop is armed again.
  it("keeps the server and arms its idle stop again when the idle stop fails", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const idle = manualIdleScheduler();
    const supervisor = new OpenCodeSupervisor({
      profileDir: join(path, "profile"),
      serverCwd: path,
      config: { share: "disabled" },
      launchEnv: { OPENCODE_CONFIG_DIR: join(path, "member-opencode") },
      binary,
      idleScheduler: idle.scheduler,
    });
    supervisors.push(supervisor);
    const first = await supervisor.acquire();
    const pid = first.pid;
    first.release();
    const runs = gateServerRuns();
    let fired: unknown = null;
    try {
      runs.failStops();
      await idle.fire().catch((error: unknown) => (fired = error));
    } finally {
      setOfficeAgentHost(localAgentHost);
    }
    expect(fired, "the idle stop rejected from its timer").toBeNull();
    expect(alive(pid)).toBe(true);
    expect(idle.isScheduled(), "the failed stop left no idle stop").toBe(true);
    const next = await supervisor.acquire();
    expect(next.pid).toBe(pid);
    next.release();
    await idle.fire();
    expect(alive(pid)).toBe(false);
  }, 20_000);

  it("keeps the server for a model list in flight when the last turn ends, and replaces it after", async () => {
    const path = await root();
    const { supervisor, long, priorPid } = await pendingReplacement(path, {
      providerDelayMs: 800,
    });
    const list = discoverOpenCodeModels(supervisor, path).then(
      (models) => models,
      (error: unknown) => String(error),
    );
    await Bun.sleep(300);
    long.endTurn();
    expect(await list).toEqual([expect.objectContaining({ id: "fake/m" })]);
    expect(await dies(priorPid), "replaced once the list settled").toBe(true);
    long.release();
  }, 20_000);

  it("keeps the server for an acquired lease until its turn begins", async () => {
    const path = await root();
    const { supervisor, long, priorPid } = await pendingReplacement(path);
    // A new session: acquire, then POST /session, then beginTurn.
    const next = await supervisor.acquire();
    long.endTurn();
    expect(await staysUp(priorPid), "the acquire's hold keeps it").toBe(true);
    // The server is idle now: the turn replaces it before it counts.
    await next.beginTurn();
    expect(next.pid).not.toBe(priorPid);
    expect(alive(priorPid)).toBe(false);
    next.endTurn();
    next.release();
    long.release();
  }, 20_000);

  it("runs a turn that enters as the last turn ends on the new server", async () => {
    const path = await root();
    const { supervisor, long, priorPid } = await pendingReplacement(path);
    const next = await supervisor.acquire();
    next.settle();
    // Order A: the replacement starts first, the entry waits for it.
    long.endTurn();
    await next.beginTurn();
    expect(next.pid).not.toBe(priorPid);
    expect(alive(priorPid)).toBe(false);
    expect(alive(next.pid)).toBe(true);
    await expectChildEnvironment(next.pid, { S4_ENV_CANARY: "after" });
    next.endTurn();
    next.release();
    long.release();
  }, 20_000);

  // Task 935e795e: once the other turn has ended, nothing else holds the
  // server, so the entering turn replaces it and runs with the current env.
  it("keeps the server for a turn still entering when the last turn ends, and that turn's entry replaces it", async () => {
    const path = await root();
    let gate: Promise<void> | null = null;
    let open = () => {};
    let gated = false;
    const { supervisor, long, priorPid } = await pendingReplacement(path, {
      turnHealthCheck: async () => {
        if (gate) {
          gated = true;
          await gate;
        }
        return "healthy";
      },
    });
    const next = await supervisor.acquire();
    next.settle();
    gate = new Promise<void>((resolve) => (open = resolve));
    // Order B: the entry is inside its health check when the turn ends.
    const entered = next.beginTurn();
    while (!gated) await Bun.sleep(5);
    long.endTurn();
    expect(await staysUp(priorPid), "the entry's hold keeps it").toBe(true);
    open();
    await entered;
    expect(next.pid).not.toBe(priorPid);
    expect(alive(priorPid)).toBe(false);
    await expectChildEnvironment(next.pid, { S4_ENV_CANARY: "after" });
    next.endTurn();
    next.release();
    long.release();
  }, 20_000);

  it("ends an acquire's hold when its turn counts, with no settle", async () => {
    const path = await root();
    const { supervisor, long, priorPid } = await pendingReplacement(path);
    const next = await supervisor.acquire();
    await next.beginTurn();
    expect(next.pid).toBe(priorPid);
    next.endTurn();
    long.endTurn();
    // Neither lease is settled or released: only the turns held the server.
    expect(await dies(priorPid), "replaced at the last turn's end").toBe(true);
    next.release();
    long.release();
  }, 20_000);

  // Task a93c05af: a member's /reload-plugins. OpenCode loads an edited plugin
  // again only in a new server process, so a reload is a replacement, under
  // the same rule as saved settings: never under a turn or held work.
  it("reloads an idle server at once, and a retained lease gets the new server", async () => {
    const path = await root();
    const { binary, launchMarker } = await makeHealthOnlyBinary(path);
    const supervisor = makeSupervisor(
      path,
      { share: "disabled" },
      1000,
      {},
      binary,
    );
    const retained = await supervisor.acquire();
    // An idle transport has settled its acquire: nothing holds the server.
    retained.settle();
    const priorPid = retained.pid;
    const priorKey = retained.serverKey;
    expect(alive(priorPid)).toBe(true);
    expect(await launches(launchMarker)).toBe(1);

    expect(await supervisor.requestReload()).toBe("reloaded");
    // Done when the call returns, not at some later turn.
    expect(alive(priorPid), "the reload stops the server").toBe(false);
    expect(retained.pid, "a retained lease follows the reload").not.toBe(
      priorPid,
    );
    expect(alive(retained.pid)).toBe(true);
    expect(retained.serverKey, "a new process gets a new key").not.toBe(
      priorKey,
    );
    expect(retained.replacementPending).toBe(false);
    expect(await launches(launchMarker)).toBe(2);
    // The new server is final: the next turn starts no third one.
    const next = await supervisor.acquire();
    await next.beginTurn();
    expect(next.pid).toBe(retained.pid);
    next.endTurn();
    expect(await launches(launchMarker)).toBe(2);
    next.release();
    retained.release();
  }, 20_000);

  it("defers a reload while a turn runs, runs new turns on the current server meanwhile, and replaces it when the last turn ends", async () => {
    const path = await root();
    const { binary, launchMarker } = await makeHealthOnlyBinary(path);
    const supervisor = makeSupervisor(
      path,
      { share: "disabled" },
      1000,
      {},
      binary,
    );
    const long = await supervisor.acquire();
    await long.beginTurn();
    const priorPid = long.pid;
    expect(long.replacementPending).toBe(false);

    expect(await supervisor.requestReload()).toBe("pending");
    // No "previous settings" notice: the member's settings did not change,
    // and the /reload-plugins reply already says the reload waits.
    expect(long.replacementPending).toBe(false);
    expect(await staysUp(priorPid), "the running turn keeps its server").toBe(
      true,
    );
    const during = await supervisor.acquire();
    await during.beginTurn();
    expect(during.pid, "a turn meanwhile runs on the current server").toBe(
      priorPid,
    );
    expect(during.replacementPending).toBe(false);
    expect(await launches(launchMarker)).toBe(1);

    during.endTurn();
    expect(await staysUp(priorPid), "another turn still runs").toBe(true);
    long.endTurn();
    expect(await dies(priorPid), "the last turn's end replaces it").toBe(true);
    const after = await supervisor.acquire();
    await after.beginTurn();
    expect(after.pid).not.toBe(priorPid);
    after.endTurn();
    // The reload is done: its turn started no third server.
    expect(await launches(launchMarker)).toBe(2);
    after.release();
    during.release();
    long.release();
  }, 20_000);

  it("defers a reload while an acquired lease holds the server, and replaces it when the hold ends", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const supervisor = makeSupervisor(
      path,
      { share: "disabled" },
      1000,
      {},
      binary,
    );
    // A session start: acquire, then POST /session before its turn counts.
    const held = await supervisor.acquire();
    const priorPid = held.pid;
    expect(await supervisor.requestReload()).toBe("pending");
    expect(held.replacementPending).toBe(false);
    expect(await staysUp(priorPid), "the hold keeps the server").toBe(true);
    held.settle();
    expect(await dies(priorPid), "the hold's end replaces it").toBe(true);
    held.release();
  }, 20_000);

  // A server another Isomux process left running (a crash) is adopted by
  // the next supervisor of its profile. A reload with no supervisor in this
  // process must stop that adoption, or the edited plugin stays stale.
  it("reloads with no supervisor in this process: the next supervisor of the profile replaces a leftover server instead of adopting it", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const environmentKey = `reload-leftover-${crypto.randomUUID()}`;
    const leftoverOptions = {
      profileDir: openCodeProfilePaths(environmentKey).profileDir,
      serverCwd: path,
      config: { share: "disabled" },
      // Longer than the test: the leftover outlives its supervisor's leases.
      idleShutdownMs: 60_000,
      launchEnv: { OPENCODE_CONFIG_DIR: join(path, "member-opencode") },
      binary,
    };
    const fresh = () => {
      const supervisor = new OpenCodeSupervisor(leftoverOptions);
      supervisors.push(supervisor);
      return supervisor;
    };
    const crashed = await fresh().acquire();
    crashed.settle();
    crashed.release();
    const leftoverPid = crashed.pid;
    // Enabling condition: without a reload, a new supervisor adopts it.
    const adopting = await fresh().acquire();
    expect(adopting.pid, "an unchanged leftover is adopted").toBe(leftoverPid);
    adopting.settle();
    adopting.release();

    expect(await reloadOpenCodeServer(environmentKey)).toBe("reloaded");
    const next = await fresh().acquire();
    expect(next.pid).not.toBe(leftoverPid);
    expect(alive(leftoverPid), "the leftover is stopped").toBe(false);
    next.settle();
    next.release();
  }, 20_000);

  it("reloads with no supervisor and no profile: nothing runs, and no profile is created", async () => {
    const environmentKey = `reload-none-${crypto.randomUUID()}`;
    const { profileDir } = openCodeProfilePaths(environmentKey);
    expect(existsSync(profileDir)).toBe(false);
    expect(await reloadOpenCodeServer(environmentKey)).toBe("reloaded");
    expect(existsSync(profileDir)).toBe(false);
  });

  // The supervisor this process keeps for the key does the reload, so its
  // turns, holds and "previous settings" notice apply. A reload that only
  // left a request for the next supervisor would leave it on disk.
  it("reloads through the supervisor this process has for the key", async () => {
    const environmentKey = `reload-existing-${crypto.randomUUID()}`;
    const supervisor = openCodeSupervisorForEnvironment(
      environmentKey,
      {},
      "rev",
    );
    supervisors.push(supervisor);
    await mkdir(supervisor.profileDir, { recursive: true });
    expect(await reloadOpenCodeServer(environmentKey)).toBe("reloaded");
    // The request a supervisor reads at its next acquire (server.replace).
    expect(existsSync(join(supervisor.profileDir, "server.replace"))).toBe(
      false,
    );
  }, 20_000);

  it("defers a requested replacement while a turn runs instead of failing", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const supervisor = makeSupervisor(
      path,
      gateConfig(mockProvider()),
      1000,
      {},
      binary,
    );
    const lease = await supervisor.acquire();
    await lease.beginTurn();
    const priorPid = lease.pid;
    const marker = join(supervisor.profileDir, "server.replace");
    await writeFile(marker, "authentication changed\n");
    const other = await within(supervisor.acquire(), 5000);
    if (typeof other === "string") throw new Error(`acquire ${other}`);
    expect(other.pid).toBe(priorPid);
    expect(existsSync(marker)).toBe(true);
    other.release();
    lease.endTurn();
    const deadline = Date.now() + 5000;
    while (existsSync(marker) && Date.now() < deadline) await Bun.sleep(25);
    expect(existsSync(marker)).toBe(false);
    expect(alive(priorPid)).toBe(false);
    lease.release();
  }, 20_000);

  // Task 63efb5b1: the server that an unresponsive mark starts under a
  // pending replacement already has the new environment.
  it("restarts no server at idle after a mark under a pending replacement started one", async () => {
    const path = await root();
    const { supervisor, long, priorPid } = await pendingReplacement(path);
    const entering = await supervisor.acquire();
    entering.markUnresponsive(priorPid, true);
    await entering.beginTurn();
    const startedPid = entering.pid;
    expect(startedPid).not.toBe(priorPid);
    await expectChildEnvironment(startedPid, { S4_ENV_CANARY: "after" });
    entering.endTurn();
    long.endTurn();
    expect(await staysUp(startedPid), "no second replacement").toBe(true);
    expect(long.pid).toBe(startedPid);
    entering.release();
    long.release();
  }, 20_000);

  // Task 63efb5b1: a config change is pending only by the record's config
  // revision.
  it("keeps the server for a config change while a turn runs, and replaces it with the new config when the turn ends", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const supervisor = makeSupervisor(
      path,
      { share: "disabled" },
      1000,
      {},
      binary,
    );
    const long = await supervisor.acquire();
    await long.beginTurn();
    const priorPid = long.pid;
    const revision = async () =>
      (
        JSON.parse(await readFile(supervisor.recordPath, "utf8")) as {
          configRevision: string;
        }
      ).configRevision;
    const priorRevision = await revision();
    const permissions = [{ action: "shell", resource: "*", effect: "deny" }];
    supervisor.updateConfiguration({ permissions });
    const next = await within(supervisor.acquire(), 5000);
    if (typeof next === "string") throw new Error(`acquire ${next}`);
    expect(next.pid, "the busy server stays").toBe(priorPid);
    expect(alive(priorPid)).toBe(true);
    next.release();
    long.endTurn();
    expect(await dies(priorPid), "replaced at the turn's end").toBe(true);
    const after = await supervisor.acquire();
    expect(after.pid).not.toBe(priorPid);
    expect(await revision()).not.toBe(priorRevision);
    const written = JSON.parse(
      await readFile(join(supervisor.profileDir, "opencode.json"), "utf8"),
    ) as { permissions?: unknown };
    expect(written.permissions).toEqual(permissions);
    after.release();
    long.release();
  }, 20_000);

  // Task 30dd196e: the skill folders an OpenCode agent's own skill tool
  // reads are part of the Isomux config. The same list keeps the server; a
  // new list replaces it, so the new folders reach OpenCode.
  it("writes the skill folders into the Isomux config, and replaces the server only when the list changes", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const first = [join(path, "user", "skills"), join(path, "bundled")];
    const supervisor = new OpenCodeSupervisor({
      profileDir: join(path, "profile"),
      serverCwd: path,
      idleShutdownMs: 1000,
      launchEnv: { OPENCODE_CONFIG_DIR: join(path, "member-opencode") },
      skillPaths: first,
      binary,
    });
    supervisors.push(supervisor);
    const written = async () =>
      (
        JSON.parse(
          await readFile(join(supervisor.profileDir, "opencode.json"), "utf8"),
        ) as { skills?: unknown }
      ).skills;
    const lease = await supervisor.acquire();
    const pid = lease.pid;
    expect(await written()).toEqual(first);
    const top = JSON.parse(
      (await childEnvironment(pid)).get("OPENCODE_CONFIG_CONTENT") ?? "{}",
    ) as { skills?: unknown };
    expect(top.skills).toEqual(first);
    lease.release();

    // A session start passes the list again: a copy is no change.
    expect(supervisor.updateSkillPaths([...first])).toBe(false);
    const same = await supervisor.acquire();
    expect(same.pid, "the same list keeps the server").toBe(pid);
    same.release();

    const next = [join(path, "other", "skills"), join(path, "bundled")];
    expect(supervisor.updateSkillPaths(next)).toBe(true);
    const after = await supervisor.acquire();
    expect(after.pid, "a new list replaces the server").not.toBe(pid);
    expect(await dies(pid)).toBe(true);
    expect(await written()).toEqual(next);
    after.release();
  }, 20_000);

  // Task 935e795e: a lease that acquires while the start of replaceOnceIdle
  // is in flight takes the server that start brings up, even when it has an
  // older environment, and that server stays while the lease holds it. Its
  // turn entry replaces it (task 63efb5b1: with the current environment).
  it("keeps the server a lease took from a start in flight while it holds it, and its turn gets the current environment", async () => {
    const path = await root();
    let ensures = 0;
    const { supervisor, long, priorPid } = await pendingReplacement(path, {
      ensureServerSink: () => ensures++,
    });
    const starts = holdServerStarts();
    try {
      ensures = 0;
      // The last turn's end replaces the server; the start for the retained
      // lease is held with the second environment.
      long.endTurn();
      while (starts.held.length < 1) await Bun.sleep(5);
      expect(await dies(priorPid), "the replacement stopped it").toBe(true);
      supervisor.updateLaunchEnvironment(
        {
          OPENCODE_CONFIG_DIR: join(path, "member-opencode"),
          S4_ENV_CANARY: "third",
        },
        "revision-third",
      );
      const acquiring = supervisor.acquire();
      let heldPid = 0;
      void acquiring.then(
        (lease) => (heldPid = lease.pid),
        () => {},
      );
      await starts.secondCaller(() => ensures, 2);
      await starts.releaseLastFirst();
      const next = await acquiring;
      expect(await staysUp(heldPid), "the held server stays").toBe(true);
      expect(next.pid).toBe(heldPid);
      await expectChildEnvironment(heldPid, { S4_ENV_CANARY: "after" });
      expect(next.replacementPending).toBe(true);
      await next.beginTurn();
      expect(next.pid).not.toBe(heldPid);
      await expectChildEnvironment(next.pid, { S4_ENV_CANARY: "third" });
      expect(alive(heldPid)).toBe(false);
      next.endTurn();
      next.release();
    } finally {
      setOfficeAgentHost(localAgentHost);
      long.release();
    }
  }, 20_000);

  // Task 935e795e: a retained lease's turn entry that joins that start gets
  // the current environment, since nothing else holds the server.
  it("gives the current environment to a turn that enters while a start with an older one is in flight", async () => {
    const path = await root();
    let ensures = 0;
    const { supervisor, long, priorPid } = await pendingReplacement(path, {
      ensureServerSink: () => ensures++,
    });
    const starts = holdServerStarts();
    try {
      ensures = 0;
      long.endTurn();
      while (starts.held.length < 1) await Bun.sleep(5);
      expect(await dies(priorPid), "the replacement stopped it").toBe(true);
      supervisor.updateLaunchEnvironment(
        {
          OPENCODE_CONFIG_DIR: join(path, "member-opencode"),
          S4_ENV_CANARY: "third",
        },
        "revision-third",
      );
      const entering = long.beginTurn();
      await starts.secondCaller(() => ensures, 2);
      await starts.releaseLastFirst();
      await entering;
      const turnPid = long.pid;
      expect(await staysUp(turnPid), "the turn's server stays").toBe(true);
      await expectChildEnvironment(turnPid, { S4_ENV_CANARY: "third" });
      expect(long.replacementPending).toBe(false);
      long.endTurn();
    } finally {
      setOfficeAgentHost(localAgentHost);
      long.release();
    }
  }, 20_000);

  // Task 935e795e: two acquires start a server with different environments;
  // the second takes the first's server instead of starting one that the
  // first's start then stops.
  it("keeps the server of each lease when two acquires start with different environments", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    let ensures = 0;
    const memberDir = join(path, "member-opencode");
    const supervisor = new OpenCodeSupervisor({
      profileDir: join(path, "profile"),
      serverCwd: path,
      config: { share: "disabled" },
      idleShutdownMs: 1000,
      launchEnv: { OPENCODE_CONFIG_DIR: memberDir, S4_ENV_CANARY: "first" },
      environmentRevision: "revision-first",
      binary,
      ensureServerSink: () => ensures++,
    });
    supervisors.push(supervisor);
    const starts = holdServerStarts();
    try {
      const acquiringFirst = supervisor.acquire();
      while (starts.held.length < 1) await Bun.sleep(5);
      supervisor.updateLaunchEnvironment(
        { OPENCODE_CONFIG_DIR: memberDir, S4_ENV_CANARY: "second" },
        "revision-second",
      );
      const acquiringSecond = supervisor.acquire();
      let secondPid = 0;
      void acquiringSecond.then(
        (lease) => (secondPid = lease.pid),
        () => {},
      );
      await starts.secondCaller(() => ensures, 2);
      await starts.releaseLastFirst();
      const first = await acquiringFirst;
      const second = await acquiringSecond;
      expect(alive(secondPid), "the second lease's server stays").toBe(true);
      expect(second.pid).toBe(secondPid);
      expect(first.pid).toBe(secondPid);
      await expectChildEnvironment(secondPid, { S4_ENV_CANARY: "first" });
      expect(second.replacementPending).toBe(true);
      // The pending replacement runs once both holds end.
      first.settle();
      expect(await staysUp(secondPid), "the first hold keeps it").toBe(true);
      second.settle();
      expect(await dies(secondPid), "replaced once no hold is left").toBe(true);
      const deadline = Date.now() + 5000;
      while (
        (first.pid === secondPid || !alive(first.pid)) &&
        Date.now() < deadline
      )
        await Bun.sleep(25);
      await expectChildEnvironment(first.pid, { S4_ENV_CANARY: "second" });
      first.release();
      second.release();
    } finally {
      setOfficeAgentHost(localAgentHost);
    }
  }, 20_000);

  // Task 935e795e: an acquire that must replace an unresponsive server and
  // joins a start that adopted that server still replaces it.
  it("replaces an unresponsive server for an acquire that joined a start which adopted it", async () => {
    const path = await root();
    const { binary, launchMarker } = await makeHealthOnlyBinary(path);
    let ensures = 0;
    const supervisor = new OpenCodeSupervisor({
      profileDir: join(path, "profile"),
      serverCwd: path,
      config: { share: "disabled" },
      idleShutdownMs: 1000,
      launchEnv: { OPENCODE_CONFIG_DIR: join(path, "member-opencode") },
      binary,
      ensureServerSink: () => ensures++,
    });
    supervisors.push(supervisor);
    const active = await supervisor.acquire();
    await active.beginTurn();
    const markedPid = active.pid;
    const starts = holdServerStarts();
    try {
      ensures = 0;
      // An unmarked start, which adopts the server.
      const acquiringAdopter = supervisor.acquire();
      while (starts.held.length < 1) await Bun.sleep(5);
      active.markUnresponsive(markedPid, true);
      const acquiringReplacer = supervisor.acquire();
      await starts.secondCaller(() => ensures, 2);
      await starts.releaseLastFirst();
      const adopter = await acquiringAdopter;
      const replacer = await acquiringReplacer;
      expect(replacer.pid).not.toBe(markedPid);
      expect(alive(markedPid)).toBe(false);
      expect(alive(replacer.pid)).toBe(true);
      expect(adopter.pid).toBe(replacer.pid);
      expect(await launches(launchMarker), "one launch replaced it").toBe(2);
      adopter.release();
      replacer.release();
    } finally {
      setOfficeAgentHost(localAgentHost);
      active.endTurn();
      active.release();
    }
  }, 20_000);
});
