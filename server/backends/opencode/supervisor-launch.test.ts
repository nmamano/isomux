// A failed or refused start of the OpenCode server, its startup output, and a
// model listing that stops the server it started.

import { afterEach, describe, expect, it } from "bun:test";
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { OpenCodeSupervisor } from "./supervisor.ts";
import { openCodeStartupOutputDir } from "./profile-paths.ts";
import { openCodeServerTmpDir } from "./config-layers.ts";
import { createOpenCodeBackend } from "./adapter.ts";
import { OPENCODE_CLI_VERSION } from "./runtime.ts";
import { makeHealthOnlyBinary } from "../../test-support/opencode-fake-binary.ts";
import {
  alive,
  manualIdleScheduler,
} from "../../test-support/opencode-server-process.ts";
import {
  makeSupervisor,
  root,
  stopSupervisors,
  supervisors,
  within,
} from "./supervisor-fixture.ts";

afterEach(stopSupervisors);
// The start's own error line. The message also holds the source lines that
// Bun prints around it, with their line numbers.
function startupError(failure: unknown): string {
  const message = failure instanceof Error ? failure.message : "";
  const line = /^error: .*$/m.exec(message)?.[0];
  expect(line, `an error line in: ${message}`).toBeDefined();
  return line!;
}

describe("OpenCode shared server supervisor", () => {
  // The end is a number or a code from the system, never the child's output,
  // which can hold a secret: the message reaches members and logs.
  it.each([
    ["exit 37", "37"],
    ["kill -KILL $$", "SIGKILL"],
  ])(
    "fails once without signaling an exited child, and says how it ended: %s",
    async (exit, end) => {
      const path = await root();
      const marker = join(path, "starts");
      const binary = join(path, "broken-opencode");
      await writeFile(
        binary,
        `#!/bin/sh\nprintf x >> ${JSON.stringify(marker)}\nprintf 'wrong architecture'\nprintf 'wrong architecture' >&2\n${exit}\n`,
      );
      await chmod(binary, 0o700);
      const supervisor = new OpenCodeSupervisor({
        profileDir: join(path, "profile"),
        serverCwd: path,
        binary,
        idleShutdownMs: 1000,
      });
      supervisors.push(supervisor);
      const failure = await supervisor.acquire().then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toMatch(/ISOMUX_OPENCODE_DEBUG=1/);
      expect((failure as Error).message).not.toContain("Refusing to signal");
      expect(startupError(failure)).toMatch(new RegExp(`\\b${end}\\b`));
      expect((failure as Error).message).not.toContain("wrong architecture");
      expect(await readFile(marker, "utf8")).toBe("x");
    },
    10_000,
  );

  it("says why a child never ran", async () => {
    const path = await root();
    const binary = join(path, "no-interpreter-opencode");
    await writeFile(binary, "#!/nonexistent/interpreter\n");
    await chmod(binary, 0o700);
    const supervisor = makeSupervisor(path, undefined, 1000, {}, binary);
    const failure = await supervisor.acquire().then(
      () => null,
      (error: unknown) => error,
    );
    expect(startupError(failure)).toMatch(/\bENOENT\b/);
  }, 10_000);

  // The start stops this child itself: its own signal is not how the child
  // ended.
  it("does not report its own stop as the end of a child that answers with another version", async () => {
    const path = await root();
    const answered = join(path, "answered-pid");
    const binary = join(path, "other-version-opencode");
    await writeFile(
      binary,
      `#!/usr/bin/env bun
import { writeFileSync } from "node:fs";
const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
Bun.serve({ hostname: "127.0.0.1", port, fetch() {
  writeFileSync(${JSON.stringify(answered)}, String(process.pid));
  return Response.json({ version: "0.0.0", pid: process.pid });
}});
await new Promise(() => {});
`,
    );
    await chmod(binary, 0o700);
    const supervisor = makeSupervisor(path, undefined, 1000, {}, binary);
    const failure = await supervisor.acquire().then(
      () => null,
      (error: unknown) => error,
    );
    const pid = Number(await readFile(answered, "utf8"));
    expect(pid, "the child answered").toBeGreaterThan(0);
    expect(alive(pid), "the start stopped it").toBe(false);
    expect(startupError(failure)).not.toMatch(/SIG[A-Z]+|exit code/);
  }, 10_000);

  // R5: plain 2.1.4 serve has no port retry of its own; when another process
  // takes the port start-server picked, the child exits 1 with this line on
  // stderr (probe p11, 2026-10-25).
  async function portTakenBinary(
    path: string,
    taken: number,
    loss: "bind" | "other port's line" | "foreign answer" = "bind",
  ) {
    const marker = join(path, "port-attempts");
    // What each attempt did, for the failure message (task 0e6ed4bd).
    const events = join(path, "port-events");
    const binary = join(path, "port-taken-opencode");
    await writeFile(
      binary,
      `#!/usr/bin/env bun
import { appendFileSync, existsSync, readFileSync } from "node:fs";
const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
const marker = ${JSON.stringify(marker)};
const events = ${JSON.stringify(events)};
process.on("exit", (code) => appendFileSync(events, \`exit \${port} \${code}\\n\`));
const before = existsSync(marker) ? readFileSync(marker, "utf8").split("\\n").filter(Boolean).length : 0;
appendFileSync(marker, port + "\\n");
const foreignAnswer = ${loss === "foreign answer"};
if (foreignAnswer && !(existsSync(events) && readFileSync(events, "utf8").includes("foreign "))) {
  // The process that took the port answers every path with JSON. It has
  // answered the start in full once the start asks again; then this child
  // binds the same port and fails as 2.1.4 does.
  let requests = 0;
  const askedAgain = Promise.withResolvers();
  Bun.serve({ hostname: "127.0.0.1", port, fetch() {
    if (++requests === 2) askedAgain.resolve();
    return Response.json({ ok: true });
  }});
  appendFileSync(events, \`foreign \${port}\\n\`);
  await askedAgain.promise;
} else if (before < ${taken}) {
  appendFileSync(events, \`taken \${port}\\n\`);
  const named = ${loss === "other port's line" ? "port + 1" : "port"};
  process.stderr.write(\`timestamp=2026-10-25T00:00:00.000Z level=ERROR message="cli process failed" cause="Cause([Fail(ServeError (cause: Error: Failed to start server. Is port \${named} in use?))])"\\n\`);
  process.exit(1);
}
try {
  Bun.serve({ hostname: "127.0.0.1", port, fetch(request) {
    if (new URL(request.url).pathname === "/api/experimental/migration/v1") return Response.json({ status: "completed" });
    return Response.json({ version: ${JSON.stringify(OPENCODE_CLI_VERSION)}, pid: process.pid });
  }});
} catch (error) {
  appendFileSync(events, \`bind-failed \${port} \${error?.code ?? error}\\n\`);
  throw error;
}
await new Promise(() => {});
`,
    );
    await chmod(binary, 0o700);
    const supervisor = new OpenCodeSupervisor({
      profileDir: join(path, "profile"),
      serverCwd: path,
      binary,
      idleShutdownMs: 1000,
    });
    supervisors.push(supervisor);
    const attempts = async () =>
      (await readFile(marker, "utf8")).split("\n").filter(Boolean).map(Number);
    // The error with what each attempt did: a real bind failure, a child that
    // never ran, or an exit for another reason.
    const explain = async (error: unknown) => {
      const read = (file: string) => readFile(file, "utf8").catch(() => "");
      return new Error(
        `${String(error)}\nattempts:\n${await read(marker)}events:\n${await read(events)}`,
      );
    };
    const eventLog = () => readFile(events, "utf8");
    return { supervisor, attempts, eventLog, explain };
  }

  // One planted loss: the other retries stay free for a port that another
  // process really takes during the test. The next test pins the count.
  it("starts on a new port when another process took the one it picked", async () => {
    const { supervisor, attempts, explain } = await portTakenBinary(
      await root(),
      1,
    );
    const lease = await supervisor.acquire().catch(async (error: unknown) => {
      throw await explain(error);
    });
    const ports = await attempts();
    // MUTANT: no retry, so a lost race fails the turn.
    expect(ports.length).toBeGreaterThanOrEqual(2);
    for (const port of ports) expect(port).toBeGreaterThan(0);
    expect(new URL(lease.baseUrl).port).toBe(String(ports.at(-1)));
    lease.release();
  }, 20_000);

  // The start reads the taker's answer before the child has tried to bind.
  it("starts on a new port when the process that took the port answers with JSON", async () => {
    const { supervisor, attempts, eventLog, explain } = await portTakenBinary(
      await root(),
      0,
      "foreign answer",
    );
    const lease = await supervisor.acquire().catch(async (error: unknown) => {
      throw await explain(error);
    });
    const events = await eventLog();
    const foreign = /^foreign (\d+)$/m.exec(events)?.[1];
    expect(foreign, events).toBeDefined();
    // MUTANT: the taker's answer ends the start, so the child never binds.
    expect(events).toContain(`bind-failed ${foreign} EADDRINUSE`);
    expect(new URL(lease.baseUrl).port).toBe(String((await attempts()).at(-1)));
    lease.release();
  }, 20_000);

  it("fails after the fourth lost port, and does not take another process's port line as its own", async () => {
    const lost = await portTakenBinary(await root(), 4);
    const failure = await lost.supervisor.acquire().then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(Error);
    // MUTANT: an unbounded retry.
    expect(await lost.attempts()).toHaveLength(4);
    const other = await portTakenBinary(await root(), 1, "other port's line");
    expect(
      await other.supervisor.acquire().then(
        () => null,
        (error: unknown) => error,
      ),
    ).toBeInstanceOf(Error);
    // MUTANT: any "in use" line retries, whatever port it names.
    expect(await other.attempts()).toHaveLength(1);
  }, 20_000);

  it("retries when a fresh healthy child exits before identity capture", async () => {
    const path = await root();
    const marker = join(path, "identity-loss-attempts");
    const binary = join(path, "identity-loss-opencode");
    await writeFile(
      binary,
      `#!/usr/bin/env bun
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
const marker = ${JSON.stringify(marker)};
if (!existsSync(marker)) {
  const parentPid = process.pid;
  const child = spawn(process.execPath, ["-e", \`
    import { appendFileSync, readFileSync } from "node:fs";
    const parentPid = \${parentPid};
    const server = Bun.serve({ hostname: "127.0.0.1", port: \${port}, async fetch() {
      process.kill(parentPid, "SIGKILL");
      while (true) {
        try { readFileSync("/proc/" + parentPid + "/stat"); await Bun.sleep(5); }
        catch { break; }
      }
      const response = Response.json({ version: ${JSON.stringify(OPENCODE_CLI_VERSION)}, pid: parentPid });
      void server.stop().then(() => process.exit(0));
      return response;
    }});
    // Only a server that has the port counts as the first launch.
    appendFileSync(${JSON.stringify(marker)}, "first:" + parentPid + "\\\\n");
    await new Promise(() => {});
  \`], { detached: true, stdio: ["ignore", "inherit", "inherit"] });
  child.unref();
  // It exits before this process only when another process took the port: its
  // stderr names the port, and the start retries.
  child.on("exit", () => process.exit(1));
  // Alive until the grandchild's SIGKILL: a pending await alone is not (bun 1.5).
  setInterval(() => {}, 1 << 30);
  await new Promise(() => {});
}
appendFileSync(marker, \`second:\${process.pid}\\n\`);
Bun.serve({ hostname: "127.0.0.1", port, fetch(request) {
  if (new URL(request.url).pathname === "/api/experimental/migration/v1") return Response.json({ status: "completed" });
  return Response.json({ version: ${JSON.stringify(OPENCODE_CLI_VERSION)}, pid: process.pid });
}});
await new Promise(() => {});
`,
    );
    await chmod(binary, 0o700);
    const supervisor = new OpenCodeSupervisor({
      profileDir: join(path, "profile"),
      serverCwd: path,
      binary,
      idleShutdownMs: 1000,
    });
    supervisors.push(supervisor);
    const lease = await supervisor.acquire();
    const attempts = (await readFile(marker, "utf8")).trim().split("\n");
    expect(attempts.length).toBeGreaterThanOrEqual(2);
    expect(attempts[0]).toStartWith("first:");
    expect(attempts.at(-1)).toBe(`second:${lease.pid}`);
    lease.release();
  }, 20_000);
});

// start-server.ts keeps each start's stdout and stderr in its own
// <start time ms>-<pid> folder under the profile's startup-output. Without
// ISOMUX_OPENCODE_DEBUG=1 a start removes every earlier folder and its own
// once it is done with it; with it, a start keeps the four newest earlier
// folders by start time, so an automatic restart does not remove the
// output a failed start's error names.
describe("the startup output of an OpenCode server start", () => {
  async function withDebug<T>(
    value: "1" | undefined,
    run: () => Promise<T>,
  ): Promise<T> {
    const prior = process.env.ISOMUX_OPENCODE_DEBUG;
    if (value === undefined) delete process.env.ISOMUX_OPENCODE_DEBUG;
    else process.env.ISOMUX_OPENCODE_DEBUG = value;
    try {
      return await run();
    } finally {
      if (prior === undefined) delete process.env.ISOMUX_OPENCODE_DEBUG;
      else process.env.ISOMUX_OPENCODE_DEBUG = prior;
    }
  }

  // Folders of earlier starts, and a stray file. The modification times run
  // against the start times in the names, so an order by mtime keeps the
  // wrong ones.
  async function plant(outputs: string, names: string[], files: string[]) {
    await mkdir(outputs, { recursive: true, mode: 0o755 });
    await chmod(outputs, 0o755);
    const base = Date.now() / 1000;
    for (const [index, name] of names.entries()) {
      await mkdir(join(outputs, name));
      await writeFile(join(outputs, name, "stderr.log"), "earlier start\n");
      const time = base - index;
      await utimes(join(outputs, name), time, time);
    }
    for (const name of files) await writeFile(join(outputs, name), "x");
    expect((await readdir(outputs)).length, "planted").toBe(
      names.length + files.length,
    );
  }

  const startFolder = /^\d+-\d+$/;

  it("removes every earlier start's output and its own once the server is healthy, and writes nothing to the temp folder", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const tmp = join(path, "tmp");
    await mkdir(tmp);
    const supervisor = makeSupervisor(
      path,
      undefined,
      1000,
      { TMPDIR: tmp },
      binary,
    );
    const outputs = openCodeStartupOutputDir(supervisor.profileDir);
    await plant(outputs, ["1000-1", "2000-2", "abc-3"], ["junk"]);
    const lease = await withDebug(undefined, () => supervisor.acquire());
    expect(await readdir(outputs)).toEqual([]);
    expect((await stat(outputs)).mode & 0o777).toBe(0o700);
    // Only the server's own folder for this profile, which it keeps.
    expect(await readdir(tmp)).toEqual([
      basename(openCodeServerTmpDir(supervisor.profileDir, { TMPDIR: tmp })),
    ]);
    lease.release();
  }, 20_000);

  it("keeps the four newest earlier starts by start time in debug mode, and removes the rest", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const supervisor = makeSupervisor(path, undefined, 1000, {}, binary);
    const outputs = openCodeStartupOutputDir(supervisor.profileDir);
    // As text, "900-1" sorts after "20000-6"; by number it is the oldest.
    const wellFormed = [
      "900-1",
      "1000-2",
      "2000-3",
      "10000-4",
      "3000-5",
      "20000-6",
    ];
    const malformed = ["abc-1", "5000", "1e3-7", "-8"];
    await plant(outputs, [...wellFormed, ...malformed], ["junk"]);
    const lease = await withDebug("1", () => supervisor.acquire());
    const after = await readdir(outputs);
    const kept = after.filter((name) => wellFormed.includes(name)).sort();
    expect(kept).toEqual(["10000-4", "20000-6", "2000-3", "3000-5"].sort());
    const own = after.filter((name) => !wellFormed.includes(name));
    expect(own, "only this start's folder besides the kept ones").toHaveLength(
      1,
    );
    expect(own[0]).toMatch(startFolder);
    expect(Number(own[0].split("-")[0])).toBeGreaterThan(20000);
    expect((await stat(outputs)).mode & 0o777).toBe(0o700);
    expect((await stat(join(outputs, own[0]))).mode & 0o777).toBe(0o700);
    lease.release();
  }, 20_000);

  it("names a failed start's own folder in debug mode, and keeps it through the next start", async () => {
    const path = await root();
    const binary = join(path, "broken-opencode");
    await writeFile(
      binary,
      "#!/bin/sh\nprintf 'wrong architecture' >&2\nexit 1\n",
    );
    await chmod(binary, 0o700);
    const supervisor = makeSupervisor(path, undefined, 1000, {}, binary);
    const outputs = openCodeStartupOutputDir(supervisor.profileDir);
    const failure = () =>
      supervisor.acquire().then(
        () => "started",
        (error: unknown) => (error instanceof Error ? error.message : "?"),
      );
    // Without debug, a failed start leaves no output behind.
    expect(await withDebug(undefined, failure)).not.toBe("started");
    expect(await readdir(outputs)).toEqual([]);

    const escaped = outputs.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");
    const named = (message: string) =>
      new RegExp(`${escaped}/(\\d+-\\d+)`).exec(message)?.[1];
    const first = await withDebug("1", failure);
    const firstFolder = named(first);
    expect(firstFolder, first).toBeDefined();
    expect(
      await readFile(join(outputs, firstFolder!, "stderr.log"), "utf8"),
    ).toContain("wrong architecture");
    const second = await withDebug("1", failure);
    const secondFolder = named(second);
    expect(secondFolder, second).toBeDefined();
    expect(secondFolder).not.toBe(firstFolder);
    expect((await readdir(outputs)).sort()).toEqual(
      [firstFolder!, secondFolder!].sort(),
    );
  }, 20_000);

  it("leaves the startup output alone when it adopts a running server", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const first = makeSupervisor(path, undefined, 60_000, {}, binary);
    const initial = await withDebug(undefined, () => first.acquire());
    initial.release();
    const outputs = openCodeStartupOutputDir(first.profileDir);
    await plant(outputs, ["4000-9"], []);
    const second = makeSupervisor(path, undefined, 60_000, {}, binary);
    const adopted = await withDebug(undefined, () => second.acquire());
    expect(adopted.pid, "the second supervisor adopted").toBe(initial.pid);
    expect(await readdir(outputs)).toEqual(["4000-9"]);
    adopted.release();
  }, 20_000);
});

// Task 256e3cee: a listing no member waits on (the daily model check) stops
// a server it started as soon as it ends, not after the idle wait. A server
// that any other acquire used keeps the idle wait, so a member's next turn
// finds it running.
describe("a listing that stops the server it started", () => {
  async function coldSupervisor() {
    const path = await root();
    const { binary, launchMarker } = await makeHealthOnlyBinary(path);
    const idle = manualIdleScheduler();
    const supervisor = new OpenCodeSupervisor({
      profileDir: join(path, "profile"),
      serverCwd: path,
      config: { share: "disabled" },
      idleShutdownMs: 60_000,
      binary,
      idleScheduler: idle.scheduler,
      launchEnv: { OPENCODE_CONFIG_DIR: join(path, "member-opencode") },
    });
    supervisors.push(supervisor);
    // The pid of each server start, in order.
    const launched = async (): Promise<number[]> =>
      existsSync(launchMarker)
        ? (await readFile(launchMarker, "utf8"))
            .split("\n")
            .filter(Boolean)
            .map(Number)
        : [];
    return { path, supervisor, idle, launched };
  }

  async function stopsWithin(pid: number, ms: number): Promise<boolean> {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (!alive(pid)) return true;
      await Bun.sleep(20);
    }
    return !alive(pid);
  }

  it("stops the server a flagged listing started, and only a flagged one", async () => {
    const { path, supervisor, idle, launched } = await coldSupervisor();
    const backend = createOpenCodeBackend({ supervisor });
    const checked = await backend.listModels({
      cwd: path,
      stopIfStarted: true,
    });
    expect(checked.map((model) => model.id)).toEqual(["fake/m"]);
    const [checkPid] = await launched();
    expect(checkPid).toBeGreaterThan(0);
    // The idle wait never fires here: only the listing can stop it.
    expect(
      await stopsWithin(checkPid, 5000),
      "the server outlived the listing that started it",
    ).toBe(true);

    // The model picker's listing: the server waits for the member's turn.
    const picked = await backend.listModels({ cwd: path });
    expect(picked.map((model) => model.id)).toEqual(["fake/m"]);
    const starts = await launched();
    expect(starts).toHaveLength(2);
    expect(idle.isScheduled()).toBe(true);
    const turn = await supervisor.acquire();
    expect(turn.pid, "the picker's server was stopped").toBe(starts[1]);
    expect(await launched()).toHaveLength(2);
    turn.release();
  }, 20_000);

  it("gives an acquire right after the stop a new, healthy server", async () => {
    const { supervisor, launched } = await coldSupervisor();
    const check = await supervisor.acquire();
    const checkPid = check.pid;
    check.releaseAndStopIfStarted();
    const next = await within(supervisor.acquire(), 10_000);
    if (typeof next === "string") throw new Error(`acquire ${next}`);
    expect(next.pid, "the listing did not stop its server").not.toBe(checkPid);
    expect(await launched()).toEqual([checkPid, next.pid]);
    expect(alive(next.pid)).toBe(true);
    const response = await fetch(`${next.baseUrl}/api/info`, {
      headers: { authorization: next.authHeader },
    });
    expect(response.ok).toBe(true);
    next.release();
  }, 20_000);

  it("leaves a server that was up before the listing on its idle wait", async () => {
    const { supervisor, idle, launched } = await coldSupervisor();
    const member = await supervisor.acquire();
    const pid = member.pid;
    member.release();
    expect(idle.isScheduled()).toBe(true);
    const check = await supervisor.acquire();
    check.releaseAndStopIfStarted();
    expect(idle.isScheduled(), "the idle wait was cancelled").toBe(true);
    const next = await supervisor.acquire();
    expect(next.pid).toBe(pid);
    expect(await launched()).toEqual([pid]);
    next.release();
  }, 20_000);

  // Both acquires start in the same tick on a cold supervisor, so neither
  // can tell from the supervisor's state at its call who will start it.
  for (const checkFirst of [true, false])
    it(`keeps a server another acquire joined at its start (${checkFirst ? "the listing" : "the other acquire"} first)`, async () => {
      const { supervisor, launched } = await coldSupervisor();
      const [first, second] = await Promise.all([
        supervisor.acquire(),
        supervisor.acquire(),
      ]);
      const [check, member] = checkFirst ? [first, second] : [second, first];
      const pid = check.pid;
      expect(member.pid).toBe(pid);
      expect(await launched()).toEqual([pid]);
      member.release();
      check.releaseAndStopIfStarted();
      const next = await supervisor.acquire();
      expect(next.pid, "the listing stopped a server a member used").toBe(pid);
      expect(await launched()).toEqual([pid]);
      next.release();
    }, 20_000);

  it("keeps the server for an acquire that is still on its way", async () => {
    const { supervisor, launched } = await coldSupervisor();
    const check = await supervisor.acquire();
    const pid = check.pid;
    const joining = supervisor.acquire();
    check.releaseAndStopIfStarted();
    const member = await joining;
    expect(member.pid, "the listing stopped the server under an acquire").toBe(
      pid,
    );
    expect(await launched()).toEqual([pid]);
    member.release();
  }, 20_000);
});
