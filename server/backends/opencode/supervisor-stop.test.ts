// The OpenCode shared server: stop, close, member move and office stop, also
// against a start, an acquire or a turn in flight.

import { afterEach, describe, expect, it } from "bun:test";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { localAgentHost, setOfficeAgentHost } from "../../agent-host.ts";
import {
  OpenCodeSupervisor,
  OpenCodeSupervisorClosedError,
  openCodeSupervisorForEnvironment,
  stopOpenCodeServers,
} from "./supervisor.ts";
import { makeHealthOnlyBinary } from "../../test-support/opencode-fake-binary.ts";
import { alive } from "../../test-support/opencode-server-process.ts";
import {
  gateServerRuns,
  makeSupervisor,
  pendingReplacement,
  root,
  stopSupervisors,
  supervisors,
} from "./supervisor-fixture.ts";

afterEach(stopSupervisors);
describe("OpenCode shared server supervisor", () => {
  // The pid of each server start, in order.
  async function launchedPids(marker: string): Promise<number[]> {
    return existsSync(marker)
      ? (await readFile(marker, "utf8")).split("\n").filter(Boolean).map(Number)
      : [];
  }

  // Task 6619a97a: a stop asked while a start is in flight waits for that
  // start and stops its server; the acquire that started it then gets a new
  // server instead of one the stop takes away.
  it("stops the server of a start in flight when a stop is asked during it", async () => {
    const path = await root();
    const { binary, launchMarker } = await makeHealthOnlyBinary(path);
    const supervisor = makeSupervisor(
      path,
      { share: "disabled" },
      1000,
      {},
      binary,
    );
    const runs = gateServerRuns();
    try {
      runs.hold("start");
      const acquiring = supervisor.acquire();
      await runs.waiting("start");
      const stopping = supervisor.shutdown();
      // A stop beside the start finishes in this time; one after it waits.
      const deadline = Date.now() + 500;
      while (runs.finished("stop") === 0 && Date.now() < deadline)
        await Bun.sleep(5);
      runs.open("start");
      const [lease] = await Promise.all([acquiring, stopping]);
      const [startedPid] = await launchedPids(launchMarker);
      expect(startedPid).toBeGreaterThan(0);
      expect(
        alive(startedPid),
        "the stop left the server of the start in flight running",
      ).toBe(false);
      expect(lease.pid, "the lease got the stopped server").not.toBe(
        startedPid,
      );
      expect(alive(lease.pid)).toBe(true);
      lease.release();
    } finally {
      setOfficeAgentHost(localAgentHost);
    }
  }, 20_000);

  // Task 6619a97a: a turn entry that finds its server unreachable while a
  // stop is in flight starts the new server after that stop, not beside it.
  it("starts the server for a turn entry only after a stop in flight", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    let ensures = 0;
    let gate: Promise<void> | null = null;
    let openGate = () => {};
    let gated = false;
    const supervisor = new OpenCodeSupervisor({
      profileDir: join(path, "profile"),
      serverCwd: path,
      config: { share: "disabled" },
      idleShutdownMs: 1000,
      launchEnv: { OPENCODE_CONFIG_DIR: join(path, "member-opencode") },
      binary,
      ensureServerSink: () => ensures++,
      turnHealthCheck: async () => {
        if (!gate) return "healthy";
        gated = true;
        await gate;
        return "unreachable";
      },
    });
    supervisors.push(supervisor);
    const lease = await supervisor.acquire();
    const priorPid = lease.pid;
    const runs = gateServerRuns();
    try {
      gate = new Promise<void>((resolve) => (openGate = resolve));
      const entering = lease.beginTurn();
      while (!gated) await Bun.sleep(5);
      runs.hold("stop");
      const stopping = supervisor.shutdown();
      await runs.waiting("stop");
      const ensuresBefore = ensures;
      openGate();
      while (ensures === ensuresBefore) await Bun.sleep(5);
      // A start beside the stop finishes in this time; one after it waits.
      const deadline = Date.now() + 500;
      while (runs.finished("start") === 0 && Date.now() < deadline)
        await Bun.sleep(5);
      runs.open("stop");
      await Promise.all([entering, stopping]);
      expect(alive(priorPid)).toBe(false);
      expect(alive(lease.pid), "the stop took the turn's new server").toBe(
        true,
      );
      const response = await fetch(`${lease.baseUrl}/api/info`, {
        headers: { authorization: lease.authHeader },
      });
      expect(response.ok).toBe(true);
      lease.endTurn();
      lease.release();
    } finally {
      setOfficeAgentHost(localAgentHost);
    }
  }, 20_000);

  // Task 86cb07ee: a supervisor closed for good (office stop, member move)
  // starts no server again. A plain shutdown(), as the idle stop runs, stays
  // a stop the next acquire starts a server after.
  async function settle<T>(work: Promise<T>): Promise<unknown> {
    return work.then(
      (value) => {
        // A lease the refusal should not have given: let the teardown stop
        // its server.
        (value as { release?: () => void } | undefined)?.release?.();
        return null;
      },
      (error: unknown) => error,
    );
  }

  it("starts a server again after a shutdown, and never after a close", async () => {
    const path = await root();
    const { binary, launchMarker } = await makeHealthOnlyBinary(path);
    const supervisor = makeSupervisor(
      path,
      { share: "disabled" },
      1000,
      {},
      binary,
    );
    const first = await supervisor.acquire();
    const firstPid = first.pid;
    first.release();
    await supervisor.shutdown();
    expect(alive(firstPid)).toBe(false);
    const second = await supervisor.acquire();
    const secondPid = second.pid;
    expect(
      secondPid,
      "the acquire after a shutdown got no new server",
    ).not.toBe(firstPid);
    expect(alive(secondPid)).toBe(true);
    second.release();
    await supervisor.close();
    expect(alive(secondPid)).toBe(false);
    const refused = await settle(supervisor.acquire());
    expect(refused).toBeInstanceOf(OpenCodeSupervisorClosedError);
    expect(await launchedPids(launchMarker)).toEqual([firstPid, secondPid]);
  }, 20_000);

  it("refuses an acquire whose start is in flight at the close, and leaves no server", async () => {
    const path = await root();
    const { binary, launchMarker } = await makeHealthOnlyBinary(path);
    const supervisor = makeSupervisor(
      path,
      { share: "disabled" },
      1000,
      {},
      binary,
    );
    const runs = gateServerRuns();
    try {
      runs.hold("start");
      const acquiring = settle(supervisor.acquire());
      await runs.waiting("start");
      const closing = supervisor.close();
      runs.open("start");
      const [refused] = await Promise.all([acquiring, closing]);
      expect(refused).toBeInstanceOf(OpenCodeSupervisorClosedError);
      // The case's condition: the held start ran and gave a server.
      const pids = await launchedPids(launchMarker);
      expect(pids).toHaveLength(1);
      expect(alive(pids[0]!), "the started server outlived the close").toBe(
        false,
      );
      expect(runs.finished("start")).toBe(1);
    } finally {
      setOfficeAgentHost(localAgentHost);
    }
  }, 20_000);

  it("refuses the next turn of a lease held across the close, and starts nothing", async () => {
    const path = await root();
    const { binary, launchMarker } = await makeHealthOnlyBinary(path);
    const supervisor = makeSupervisor(
      path,
      { share: "disabled" },
      1000,
      {},
      binary,
    );
    const lease = await supervisor.acquire();
    const pid = lease.pid;
    await supervisor.close();
    expect(alive(pid)).toBe(false);
    const refused = await settle(lease.beginTurn());
    expect(refused).toBeInstanceOf(OpenCodeSupervisorClosedError);
    expect(await launchedPids(launchMarker)).toEqual([pid]);
    lease.endTurn();
    lease.release();
  }, 20_000);

  it("refuses a turn whose health check is in flight at the close", async () => {
    const path = await root();
    const { binary, launchMarker } = await makeHealthOnlyBinary(path);
    let gate: Promise<void> | null = null;
    let openGate = () => {};
    let gated = false;
    const supervisor = new OpenCodeSupervisor({
      profileDir: join(path, "profile"),
      serverCwd: path,
      config: { share: "disabled" },
      idleShutdownMs: 1000,
      launchEnv: { OPENCODE_CONFIG_DIR: join(path, "member-opencode") },
      binary,
      turnHealthCheck: async () => {
        if (!gate) return "healthy";
        gated = true;
        await gate;
        return "healthy";
      },
    });
    supervisors.push(supervisor);
    const lease = await supervisor.acquire();
    const pid = lease.pid;
    gate = new Promise<void>((resolve) => (openGate = resolve));
    const entering = settle(lease.beginTurn());
    while (!gated) await Bun.sleep(5);
    const closing = supervisor.close();
    openGate();
    const [refused] = await Promise.all([entering, closing]);
    // The case's condition: the check ran, and said healthy, during the close.
    expect(gated as boolean).toBe(true);
    expect(refused).toBeInstanceOf(OpenCodeSupervisorClosedError);
    expect(alive(pid)).toBe(false);
    expect(await launchedPids(launchMarker)).toEqual([pid]);
    lease.endTurn();
    lease.release();
  }, 20_000);

  it("refuses an acquire that a close overtakes while a replacement waits for a turn", async () => {
    const path = await root();
    let ensures = 0;
    const { supervisor, long, priorPid } = await pendingReplacement(path, {
      ensureServerSink: () => ensures++,
    });
    const ensuresBefore = ensures;
    // In one tick: the close lands at the acquire's first wait.
    const acquiring = settle(supervisor.acquire());
    const closing = supervisor.close();
    const [refused] = await Promise.all([acquiring, closing]);
    // The case's condition: the pending replacement kept the acquire on the
    // running server, so it asked for no start.
    expect(ensures).toBe(ensuresBefore);
    expect(refused).toBeInstanceOf(OpenCodeSupervisorClosedError);
    expect(alive(priorPid)).toBe(false);
    long.endTurn();
    long.release();
  }, 20_000);

  it("closes the supervisor of a member move, and gives the next caller an open one", async () => {
    const key = "source-move-close";
    const old = openCodeSupervisorForEnvironment(key, {}, "rev");
    let starts = 0;
    setOfficeAgentHost({
      ...localAgentHost,
      openCodeBin: () => "/nonexistent/opencode",
      run: async (argv, options) => {
        if (options?.env?.OPENCODE_SERVER_ACTION === "stop")
          return localAgentHost.run(argv, options);
        // A start the test counts and fails: no server runs.
        starts++;
        return { exitCode: 1, stdout: "", stderr: "test start refused" };
      },
    });
    try {
      await stopOpenCodeServers([key]);
      const refused = await settle(old.acquire());
      expect(refused).toBeInstanceOf(OpenCodeSupervisorClosedError);
      expect(starts).toBe(0);
      const fresh = openCodeSupervisorForEnvironment(key, {}, "rev");
      expect(fresh === old, "the next caller got the closed supervisor").toBe(
        false,
      );
      const failed = await settle(fresh.acquire());
      // The case's condition: the fresh supervisor reached a start.
      expect(starts).toBe(1);
      expect(failed).toBeInstanceOf(Error);
      expect(failed).not.toBeInstanceOf(OpenCodeSupervisorClosedError);
    } finally {
      setOfficeAgentHost(localAgentHost);
    }
  });

  // A test office stops in process, where the stop hook above never runs
  // (task 3da9fe26). A fresh process: the shared supervisor keeps the binary
  // it resolved first.
  it("stops every server at a test office stop, and the next acquire starts a new one", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const out = join(path, "pids.json");
    const code = `
      const { readdirSync, readFileSync, writeFileSync } = await import("node:fs");
      const { localAgentHost, setOfficeAgentHost } = await import(${JSON.stringify(join(import.meta.dir, "..", "..", "agent-host.ts"))});
      const supervisorModule = await import(${JSON.stringify(join(import.meta.dir, "supervisor.ts"))});
      setOfficeAgentHost({ ...localAgentHost, openCodeBin: () => ${JSON.stringify(binary)} });
      // Live while any thread is: see alive() in the test file.
      const live = (pid) => {
        try {
          return readdirSync("/proc/" + pid + "/task").some((tid) => {
            try {
              const stat = readFileSync("/proc/" + pid + "/task/" + tid + "/stat", "utf8");
              const state = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0];
              return state !== "Z" && state !== "X";
            } catch { return false; }
          });
        } catch { return false; }
      };
      const env = { OPENCODE_CONFIG_DIR: ${JSON.stringify(join(path, "member-opencode"))}, GEMINI_API_KEY: "", GOOGLE_GENERATIVE_AI_API_KEY: "" };
      const both = () => [
        supervisorModule.openCodeSupervisorForEnvironment("source-test-stop", env, "rev"),
        supervisorModule.openCodeSupervisor,
      ];
      const pids = async () => Promise.all(both().map(async (supervisor) => {
        const lease = await supervisor.acquire();
        const pid = lease.pid;
        lease.release();
        return pid;
      }));
      const record = (value) => writeFileSync(${JSON.stringify(out)}, JSON.stringify(value));
      const before = await pids();
      record({ before });
      await supervisorModule._testStopOpenCodeServers();
      record({ before, stopped: before.map(live) });
      const after = await pids().catch((error) => error instanceof supervisorModule.OpenCodeSupervisorClosedError ? "closed" : String(error));
      record({ before, stopped: before.map(live), after });
      await supervisorModule.stopOpenCodeServers(["source-test-stop"]);
      await supervisorModule.openCodeSupervisor.close();
    `;
    const read = async (): Promise<{
      before?: number[];
      // Whether each server of before still ran when the stop returned.
      stopped?: boolean[];
      after?: number[] | string;
    }> => {
      try {
        return JSON.parse(await readFile(out, "utf8"));
      } catch {
        return {};
      }
    };
    const office = spawn(process.execPath, ["-e", code], {
      cwd: path,
      env: { ...process.env, ISOMUX_HOME: join(path, "state") },
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    office.stderr!.on("data", (chunk: Buffer) => (stderr += String(chunk)));
    const exited = new Promise<number | null>((resolve) =>
      office.once("exit", (exitCode) => resolve(exitCode)),
    );
    try {
      expect(await exited, stderr).toBe(0);
      const result = await read();
      // The case's condition: both supervisors ran a server of their own.
      expect(result.before?.length).toBe(2);
      expect(result.before![0]).not.toBe(result.before![1]);
      expect(result.stopped, stderr).toEqual([false, false]);
      expect(Array.isArray(result.after), String(result.after)).toBe(true);
      const after = result.after as number[];
      expect(after.length).toBe(2);
      for (const [i, pid] of after.entries())
        expect(pid, `server ${i} was not replaced`).not.toBe(result.before![i]);
    } finally {
      office.kill("SIGKILL");
      // A failed stop leaves the servers: they are detached.
      const { before = [], after } = await read();
      for (const pid of [...before, ...(Array.isArray(after) ? after : [])])
        if (alive(pid))
          try {
            process.kill(pid, "SIGKILL");
          } catch {
            // gone
          }
    }
  }, 20_000);

  it("closes every supervisor at the office stop", async () => {
    const path = await root();
    const marker = join(path, "acquires");
    // A fresh office process with the supervisor module's stop hook. A hook
    // registered after it acquires once the stop began; no start may run.
    const code = `
      const { writeFileSync } = await import("node:fs");
      const { runAtServerStop } = await import(${JSON.stringify(join(import.meta.dir, "..", "..", "server-stop.ts"))});
      const { localAgentHost, setOfficeAgentHost } = await import(${JSON.stringify(join(import.meta.dir, "..", "..", "agent-host.ts"))});
      const supervisorModule = await import(${JSON.stringify(join(import.meta.dir, "supervisor.ts"))});
      let starts = 0;
      setOfficeAgentHost({
        ...localAgentHost,
        openCodeBin: () => "/nonexistent/opencode",
        run: async (argv, options) => {
          if (options?.env?.OPENCODE_SERVER_ACTION === "stop")
            return { exitCode: 0, stdout: "", stderr: "" };
          starts++;
          return { exitCode: 1, stdout: "", stderr: "test start refused" };
        },
      });
      const environment = supervisorModule.openCodeSupervisorForEnvironment("source-office-stop", {}, "rev");
      runAtServerStop(async () => {
        const results = await Promise.all(
          [supervisorModule.openCodeSupervisor, environment].map((supervisor) =>
            supervisor.acquire().then(
              () => "lease",
              (error) => error instanceof supervisorModule.OpenCodeSupervisorClosedError ? "closed" : "other",
            ),
          ),
        );
        writeFileSync(${JSON.stringify(marker)}, JSON.stringify({ results, starts }));
      });
      process.stdout.write("ready\\n");
      setInterval(() => {}, 1000);
    `;
    const office = spawn(process.execPath, ["-e", code], {
      cwd: path,
      env: { ...process.env, ISOMUX_HOME: join(path, "state") },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    office.stderr!.on("data", (chunk: Buffer) => (stderr += String(chunk)));
    const ready = new Promise<void>((resolve) =>
      office.stdout!.on("data", (chunk: Buffer) => {
        if (String(chunk).includes("ready")) resolve();
      }),
    );
    const died = new Promise<string | null>((resolve) =>
      office.once("exit", (_code, signalCode) => resolve(signalCode)),
    );
    try {
      await ready;
      office.kill("SIGTERM");
      expect(await died, stderr).toBe("SIGTERM");
      expect(JSON.parse(await readFile(marker, "utf8"))).toEqual({
        results: ["closed", "closed"],
        starts: 0,
      });
    } finally {
      office.kill("SIGKILL");
    }
  }, 20_000);
});
