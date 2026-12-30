// The move from OpenCode 1: its running server, its database and its import,
// and the record of the running server.

import { afterEach, describe, expect, it } from "bun:test";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { Database } from "bun:sqlite";
import { dirname, join, resolve } from "node:path";
import { localAgentHost, setOfficeAgentHost } from "../../agent-host.ts";
import { OpenCodeSupervisor } from "./supervisor.ts";
import {
  openCodeDatabasePath,
  openCodeLogPath,
  openCodeSafetyPluginDir,
} from "./profile-paths.ts";
import { expectRejection } from "../../test-support/expect-rejection.ts";
import {
  processDescendants,
  readProcessStartTicks,
} from "./process-identity.ts";
import { makeHealthOnlyBinary } from "../../test-support/opencode-fake-binary.ts";
import {
  alive,
  childEnvironment,
  writeStopPreload,
} from "../../test-support/opencode-server-process.ts";
import {
  failedStart,
  makeSupervisor,
  root,
  stopSupervisors,
} from "./supervisor-fixture.ts";

afterEach(stopSupervisors);

// The stop's wait after the SIGTERM in the kill cases, which are not about
// its length (3 s in the office).
const STOP_GRACE_MS = 700;

// Task 75904a56: the cut-over from OpenCode 1 to 2.1.4 on a profile, and
// the server record and stop it relies on (gate M1-M5).
describe("OpenCode 2 migration and the server record", () => {
  const strays: number[] = [];
  afterEach(() => {
    for (const pid of strays.splice(0))
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
  });

  // A long-lived process that is not an OpenCode server.
  function bystander(): number {
    const child = spawn(
      process.execPath,
      ["-e", "setInterval(() => {}, 1000)"],
      {
        stdio: "ignore",
      },
    );
    strays.push(child.pid!);
    return child.pid!;
  }

  async function writeRecord(
    supervisor: OpenCodeSupervisor,
    record: Record<string, unknown>,
  ): Promise<void> {
    await mkdir(dirname(supervisor.recordPath), { recursive: true });
    await writeFile(
      supervisor.recordPath,
      `${JSON.stringify({
        port: 1,
        password: "old-password",
        binary: "/old/node_modules/opencode-linux-x64/bin/opencode",
        profileDir: supervisor.profileDir,
        environmentRevision: "old",
        configRevision: "old",
        ...record,
      })}\n`,
    );
  }

  const launches = async (marker: string) =>
    (await readFile(marker, "utf8").catch(() => ""))
      .trim()
      .split("\n")
      .filter(Boolean);

  // M4: the previous release reads this record, refuses to adopt the server
  // (another binary) and stops it through its start ticks.
  it("records the server as one JSON object with its pid, start ticks and binary", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const supervisor = makeSupervisor(path, undefined, 1000, {}, binary);
    const lease = await supervisor.acquire();
    const record = JSON.parse(await readFile(supervisor.recordPath, "utf8"));
    expect(record.pid).toBe(lease.pid);
    expect(record.startTicks).toBe(readProcessStartTicks(lease.pid)!);
    expect(record.binary).toBe(binary);
    expect(typeof record.port).toBe("number");
    lease.release();
  });

  // M1: 2.1.4 migrates the database under a live 1.18.35, and both then
  // serve with split histories.
  it("stops a live OpenCode 1 server before the new one starts", async () => {
    const path = await root();
    const old = bystander();
    const oldTicks = readProcessStartTicks(old)!;
    const seen = join(path, "old-server-at-launch");
    const { binary } = await makeHealthOnlyBinary(
      path,
      0,
      // Gone, or a zombie that only waits for its parent (this test).
      `let state = "gone"; try { const stat = (await import("node:fs")).readFileSync("/proc/${old}/stat", "utf8"); if (stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0] !== "Z") state = "running"; } catch {} appendFileSync(${JSON.stringify(seen)}, state);`,
    );
    const supervisor = makeSupervisor(path, undefined, 1000, {}, binary);
    await writeRecord(supervisor, { pid: old, startTicks: oldTicks });
    const lease = await supervisor.acquire();
    expect(lease.pid).not.toBe(old);
    expect(alive(old)).toBe(false);
    expect(
      await readFile(seen, "utf8"),
      "the old server at the new one's launch",
    ).toBe("gone");
    lease.release();
  }, 20_000);

  // M2: a record Isomux cannot verify may name a live server, and a second
  // server beside it splits the history.
  it("refuses to start beside a running process the record names without start ticks", async () => {
    const path = await root();
    const old = bystander();
    const { binary, launchMarker } = await makeHealthOnlyBinary(path);
    const supervisor = makeSupervisor(path, undefined, 1000, {}, binary);
    await writeRecord(supervisor, { pid: old });
    // One line: what to do, and no stack around it.
    await expectRejection(
      supervisor.acquire(),
      new RegExp(`^.*\\bStop process ${old}\\b.*$`),
    );
    expect(await launches(launchMarker), "no server started").toEqual([]);
    expect(alive(old), "and the process was not signalled").toBe(true);
  }, 20_000);

  it("starts when the recorded pid now belongs to another process", async () => {
    const path = await root();
    const old = bystander();
    const { binary, launchMarker } = await makeHealthOnlyBinary(path);
    const supervisor = makeSupervisor(path, undefined, 1000, {}, binary);
    await writeRecord(supervisor, {
      pid: old,
      startTicks: `${readProcessStartTicks(old)}1`,
    });
    const lease = await supervisor.acquire();
    expect(await launches(launchMarker)).toEqual([String(lease.pid)]);
    expect(alive(old), "a reused pid is never signalled").toBe(true);
    lease.release();
  }, 20_000);

  // M3: 2.1.4 starts each shell tool as the leader of its own process group
  // (core/src/shell.ts:315). A server that does not exit on SIGTERM is
  // killed with every process it started, wherever its group, and the stop
  // returns only when they are all gone, before the record is cleared
  // (writeStopPreload reads the tools at that moment).
  it("kills a server that ignores SIGTERM and its children in their own groups, then waits for them", async () => {
    const path = await root();
    const children = join(path, "children");
    const clears = join(path, "clears");
    const preload = join(path, "stop-preload.ts");
    const { binary } = await makeHealthOnlyBinary(
      path,
      0,
      `process.on("SIGTERM", () => {});
const { spawn } = await import("node:child_process");
const tool = spawn("sh", ["-c", "sleep 30 | sleep 30"], { stdio: "ignore", detached: true });
appendFileSync(${JSON.stringify(children)}, tool.pid + "\\n");`,
    );
    const supervisor = makeSupervisor(
      path,
      undefined,
      1000,
      {},
      binary,
      STOP_GRACE_MS,
    );
    const lease = await supervisor.acquire();
    const [shell] = (await launches(children)).map(Number);
    strays.push(shell);
    let tools = [shell];
    const deadline = Date.now() + 5_000;
    while (tools.length < 3 && Date.now() < deadline) {
      await Bun.sleep(25);
      tools = [shell, ...processDescendants(shell).map((hop) => hop.pid)];
    }
    strays.push(...tools.slice(1));
    expect(tools, "the shell tool and its two sleeps").toHaveLength(3);
    expect(tools.every(alive), "the tool before the stop").toBe(true);
    await writeStopPreload(preload, { server: lease.pid, tools, clears });
    lease.release();
    setOfficeAgentHost({
      ...localAgentHost,
      openCodeHelperArgv: () => [
        process.execPath,
        "--preload",
        preload,
        "run",
        join(import.meta.dir, "start-server.ts"),
      ],
    });
    try {
      await supervisor.shutdown();
    } finally {
      setOfficeAgentHost(localAgentHost);
    }
    expect(alive(lease.pid), "the server, once stop returns").toBe(false);
    expect(existsSync(clears), "the preload saw a clear").toBe(true);
    expect(
      (await launches(clears)).map((line) => JSON.parse(line)),
      "the tools alive at each clear of the record",
    ).toEqual([[]]);
    expect(tools.filter(alive), "the tools, once stop returns").toEqual([]);
  }, 20_000);

  // Between the read of the server's processes and their kill, a live server
  // or shell tool can start another process in its own group: no group kill
  // reaches it, and it outlives the stop (task 4ee5ccba). Here one of them
  // starts tools without pause from just before the kill, each with the
  // marker in its arguments. A member's box runs hundreds of processes, so
  // the read of the process table takes some ms; an agent in its own PID
  // namespace sees a handful. Idle processes give the read its usual length.
  it.each(["the server", "a shell tool"])(
    "leaves no process that %s started while it was being killed",
    async (starter) => {
      const path = await root();
      const started = join(path, "started");
      const padded = join(path, "padded");
      const padding = 200;
      const marker = `0.000${process.pid}${Date.now() % 1_000_000}`;
      // From 0.2 s on: about 0.5 s before the kill, which follows the
      // SIGTERM by STOP_GRACE_MS.
      const churn = `setTimeout(() => {
  const live = [];
  (function next() {
    const tool = spawn("sleep", ["30", ${JSON.stringify(marker)}], { stdio: "ignore", detached: true });
    appendFileSync(${JSON.stringify(started)}, tool.pid + "\\n");
    live.push(tool);
    if (live.length > 3) live.shift().kill("SIGKILL");
    setImmediate(next);
  })();
}, 200);`;
      const tool = `const { spawn } = require("node:child_process");
const { appendFileSync } = require("node:fs");
process.on("SIGTERM", () => {});
${churn}
setInterval(() => {}, 1000);`;
      const { binary } = await makeHealthOnlyBinary(
        path,
        0,
        starter === "the server"
          ? `const { spawn } = await import("node:child_process");
process.on("SIGTERM", () => { ${churn} });`
          : `const { spawn } = await import("node:child_process");
process.on("SIGTERM", () => {});
spawn(process.execPath, ["-e", ${JSON.stringify(tool)}], { stdio: "ignore", detached: true });`,
      );
      const marked = () =>
        readdirSync("/proc").flatMap((name) => {
          if (!/^\d+$/.test(name)) return [];
          try {
            const argv = readFileSync(`/proc/${name}/cmdline`, "utf8").split(
              "\0",
            );
            return argv.includes(marker) && alive(Number(name))
              ? [Number(name)]
              : [];
          } catch {
            return [];
          }
        });
      const pad = spawn(
        "sh",
        [
          "-c",
          `i=0; while [ $i -lt ${padding} ]; do sleep 60 & i=$((i+1)); done; echo > "$1"; wait`,
          "sh",
          padded,
        ],
        { stdio: "ignore", detached: true },
      );
      try {
        const supervisor = makeSupervisor(
          path,
          undefined,
          1000,
          {},
          binary,
          STOP_GRACE_MS,
        );
        const lease = await supervisor.acquire();
        const deadline = Date.now() + 5_000;
        while (!existsSync(padded) && Date.now() < deadline)
          await Bun.sleep(25);
        expect(
          readdirSync("/proc").filter((name) => /^\d+$/.test(name)).length,
          "the process table holds the padding",
        ).toBeGreaterThan(padding);
        lease.release();
        await supervisor.shutdown();
        expect(alive(lease.pid), "the server, once stop returns").toBe(false);
        expect(
          (await launches(started)).length,
          "tools started before the kill",
        ).toBeGreaterThan(20);
        expect(marked(), "processes alive after the stop").toEqual([]);
      } finally {
        strays.push(...marked());
        try {
          process.kill(-pad.pid!, "SIGKILL");
        } catch {}
      }
    },
    20_000,
  );

  // 2.1.4 took up to 1.14 s to exit on SIGTERM with 16 turns (gate P7b), and
  // it stops its own shell tools on the way out.
  it("gives a server time to exit on SIGTERM before any SIGKILL", async () => {
    const path = await root();
    const exited = join(path, "exited");
    const { binary } = await makeHealthOnlyBinary(
      path,
      0,
      `process.on("SIGTERM", () => setTimeout(() => { appendFileSync(${JSON.stringify(exited)}, "clean"); process.exit(0); }, 1500));`,
    );
    const supervisor = makeSupervisor(path, undefined, 1000, {}, binary);
    const lease = await supervisor.acquire();
    lease.release();
    await supervisor.shutdown();
    expect(alive(lease.pid)).toBe(false);
    expect(await readFile(exited, "utf8").catch(() => "")).toBe("clean");
  }, 20_000);

  describe("the version 1 database", () => {
    const dataDir = (supervisor: OpenCodeSupervisor) =>
      join(supervisor.profileDir, "data", "opencode");

    // A version 1 database whose last row is only in the -wal file: the
    // connection stays open, so nothing checkpoints it.
    async function versionOneDatabase(supervisor: OpenCodeSupervisor) {
      await mkdir(join(dataDir(supervisor), "log"), { recursive: true });
      const file = openCodeDatabasePath(supervisor.profileDir, "v1");
      expect(file).toBe(join(dataDir(supervisor), "opencode.db"));
      const database = new Database(file);
      database.exec("PRAGMA journal_mode = WAL");
      database.exec("PRAGMA wal_autocheckpoint = 0");
      database.exec("CREATE TABLE session (id TEXT)");
      database.query("INSERT INTO session (id) VALUES (?)").run("ses_in_wal");
      return { file, database };
    }

    const v2Ids = (file: string): string[] => {
      const database = new Database(file, { readonly: true });
      try {
        return (
          database.query("SELECT id FROM session ORDER BY id").all() as {
            id: string;
          }[]
        ).map((row) => row.id);
      } finally {
        database.close();
      }
    };

    // The ready marker (the OpenCode 1 import completed) is not a copy.
    const v2Files = async (supervisor: OpenCodeSupervisor) =>
      (await readdir(dataDir(supervisor))).filter(
        (name) =>
          name.startsWith("opencode-v2") && name !== "opencode-v2.db.ready",
      );

    // M5: 2.1.4 rewrites the database it opens. It opens a copy, and the
    // version 1 files stay as OpenCode 1 left them: a rollback to the
    // previous release runs on them.
    it("starts 2.1.4 on a copy and leaves the version 1 database and log as they were", async () => {
      const path = await root();
      const { binary } = await makeHealthOnlyBinary(path);
      const supervisor = makeSupervisor(path, undefined, 1000, {}, binary);
      const { file, database } = await versionOneDatabase(supervisor);
      try {
        const log = openCodeLogPath(supervisor.profileDir);
        await writeFile(log, "version 1 log line\n");
        const before = {
          db: await readFile(file),
          wal: await readFile(`${file}-wal`),
        };
        expect(before.wal.length, "the row is in the -wal").toBeGreaterThan(0);
        const lease = await supervisor.acquire();
        const copy = openCodeDatabasePath(supervisor.profileDir, "v2");
        expect(copy).toBe(join(dataDir(supervisor), "opencode-v2.db"));
        expect(v2Ids(copy)).toEqual(["ses_in_wal"]);
        expect((await stat(copy)).mode & 0o777).toBe(0o600);
        expect(await v2Files(supervisor), "no temp file").toEqual([
          "opencode-v2.db",
        ]);
        expect((await readFile(file)).equals(before.db), "opencode.db").toBe(
          true,
        );
        expect(
          (await readFile(`${file}-wal`)).equals(before.wal),
          "opencode.db-wal",
        ).toBe(true);
        const v1Log = join(dirname(log), "opencode-v1.log");
        expect(await readFile(v1Log, "utf8")).toBe("version 1 log line\n");
        expect((await stat(v1Log)).mode & 0o777).toBe(0o600);
        const db = (await childEnvironment(lease.pid)).get("OPENCODE_DB");
        expect(
          db !== undefined && resolve(dataDir(supervisor), db) === copy,
          "OPENCODE_DB names the copy",
        ).toBe(true);
        lease.release();
      } finally {
        database.close();
      }
    }, 20_000);

    it("copies once: a later start keeps the version 2 database and log copy", async () => {
      const path = await root();
      const { binary, launchMarker } = await makeHealthOnlyBinary(path);
      const supervisor = makeSupervisor(path, undefined, 1000, {}, binary);
      const { file, database } = await versionOneDatabase(supervisor);
      const log = openCodeLogPath(supervisor.profileDir);
      await writeFile(log, "version 1 log line\n");
      const first = await supervisor.acquire();
      first.release();
      await supervisor.shutdown();
      // Version 1 writes after the copy (a rollback period) stay there.
      database.query("INSERT INTO session (id) VALUES (?)").run("ses_later");
      database.close();
      await writeFile(log, "a later line\n", { flag: "a" });
      const second = await supervisor.acquire();
      expect(await launches(launchMarker)).toHaveLength(2);
      expect(v2Ids(openCodeDatabasePath(supervisor.profileDir, "v2"))).toEqual([
        "ses_in_wal",
      ]);
      expect(
        await readFile(join(dirname(log), "opencode-v1.log"), "utf8"),
      ).toBe("version 1 log line\n");
      expect(v2Ids(file)).toEqual(["ses_in_wal", "ses_later"]);
      second.release();
    }, 20_000);

    it("makes no copy for a profile without a version 1 database", async () => {
      const path = await root();
      const { binary } = await makeHealthOnlyBinary(path);
      const supervisor = makeSupervisor(path, undefined, 1000, {}, binary);
      const lease = await supervisor.acquire();
      expect(await v2Files(supervisor)).toEqual([]);
      const db = (await childEnvironment(lease.pid)).get("OPENCODE_DB");
      expect(
        db !== undefined &&
          resolve(dataDir(supervisor), db) ===
            openCodeDatabasePath(supervisor.profileDir, "v2"),
        "2.1.4 creates its database under the version 2 name",
      ).toBe(true);
      lease.release();
    });

    // A-a: 2.1.4 on an empty database would mark the profile migrated, and
    // the version 1 history would never be copied.
    it("fails the start when the copy fails, and leaves no version 2 file", async () => {
      const path = await root();
      const { binary, launchMarker } = await makeHealthOnlyBinary(path);
      const supervisor = makeSupervisor(path, undefined, 1000, {}, binary);
      await mkdir(dataDir(supervisor), { recursive: true });
      await writeFile(
        openCodeDatabasePath(supervisor.profileDir, "v1"),
        "this is not a database, and it is long enough to have a header".repeat(
          20,
        ),
      );
      // SQLite's own words go to the log: some of them name a path.
      const { message, logged } = await failedStart(() => supervisor.acquire());
      expect(message).toMatch(/^.*\bSQLITE_NOTADB\b.*$/);
      expect(message).not.toMatch(/not a database/);
      expect(logged).toHaveLength(1);
      expect(logged[0].stderr).toMatch(/not a database/);
      expect(await launches(launchMarker), "no server started").toEqual([]);
      expect(await v2Files(supervisor)).toEqual([]);
    });

    it("replaces a half copy a crash left", async () => {
      const path = await root();
      const { binary } = await makeHealthOnlyBinary(path);
      const supervisor = makeSupervisor(path, undefined, 1000, {}, binary);
      const { database } = await versionOneDatabase(supervisor);
      try {
        await writeFile(
          join(dataDir(supervisor), "opencode-v2.db.tmp"),
          "half a copy",
        );
        const lease = await supervisor.acquire();
        expect(
          v2Ids(openCodeDatabasePath(supervisor.profileDir, "v2")),
        ).toEqual(["ses_in_wal"]);
        expect(await v2Files(supervisor)).toEqual(["opencode-v2.db"]);
        lease.release();
      } finally {
        database.close();
      }
    }, 20_000);
  });

  // The OpenCode 1 import runs in the server after health answers
  // (v1-migration.bun.ts:512-526): 2.3-3.3 s for 28 sessions on a 241 MB
  // database (2026-10-25). A turn or a resume check before it ends finds
  // no imported session.
  describe("the OpenCode 1 import", () => {
    const ready = (supervisor: OpenCodeSupervisor) =>
      `${openCodeDatabasePath(supervisor.profileDir, "v2")}.ready`;
    const record = async (supervisor: OpenCodeSupervisor) => {
      const text = (
        await readFile(supervisor.recordPath, "utf8").catch(() => "")
      ).trim();
      try {
        return text ? (JSON.parse(text) as Record<string, unknown>) : null;
      } catch {
        return null; // read during a write
      }
    };

    // The import answers "running" until the test writes the release file.
    async function slowImport(path: string) {
      const release = join(path, "import-done");
      const polls = join(path, "import-polls");
      const made = await makeHealthOnlyBinary(
        path,
        0,
        `const { existsSync } = await import("node:fs");
globalThis.migrationStatus = () => {
  appendFileSync(${JSON.stringify(polls)}, "poll\\n");
  return existsSync(${JSON.stringify(release)})
    ? { status: "completed" }
    : { status: "running", progress: { label: "Sessions", numerator: 3, denominator: 28 } };
};`,
      );
      return { ...made, release, polls };
    }

    it("holds the start until the import completes, with the record marked meanwhile", async () => {
      const path = await root();
      const { binary, release, polls } = await slowImport(path);
      const supervisor = makeSupervisor(path, undefined, 600_000, {}, binary);
      let settled = false;
      const acquiring = supervisor.acquire().finally(() => {
        settled = true;
      });
      // A failed body must not fail the next case with this start's rejection.
      acquiring.catch(() => {});
      const pollCount = async () =>
        (await readFile(polls, "utf8").catch(() => ""))
          .split("\n")
          .filter(Boolean).length;
      try {
        let pending: Record<string, unknown> | null = null;
        for (let i = 0; i < 200 && !pending?.v1Import; i++) {
          pending = await record(supervisor);
          if (!pending?.v1Import) await Bun.sleep(25);
        }
        // M1: the server has a record while it imports, so a helper that dies
        // here leaves no unrecorded server.
        expect(pending?.v1Import).toBe("running");
        expect(typeof pending?.pid).toBe("number");
        expect(typeof pending?.startTicks).toBe("string");
        // The record is written before the first poll. A second poll shows
        // that the helper got "running" and did not stop there.
        const deadline = Date.now() + 5_000;
        let count = await pollCount();
        while (count < 2 && Date.now() < deadline) {
          await Bun.sleep(25);
          count = await pollCount();
        }
        expect(count, "the helper polls the import").toBeGreaterThanOrEqual(2);
        expect(settled, "no lease while the import runs").toBe(false);
        expect(existsSync(ready(supervisor)), "no ready marker yet").toBe(
          false,
        );
      } finally {
        // Lets the start helper end, so the file's afterEach can stop it.
        await writeFile(release, "");
      }
      const lease = await acquiring;
      const done = await record(supervisor);
      expect(done?.pid).toBe(lease.pid);
      expect(Object.hasOwn(done ?? {}, "v1Import")).toBe(false);
      expect((await stat(ready(supervisor))).mode & 0o777).toBe(0o600);
      lease.release();
    }, 20_000);

    for (const [label, status] of [
      ["error", `{ status: "error", error: "import broke" }`],
      // The import ended without completing: no later poll changes it.
      ["required", `{ status: "required" }`],
    ] as const)
      it(`fails the start on "${label}", stops the server and leaves no record of it`, async () => {
        const path = await root();
        const { binary, launchMarker } = await makeHealthOnlyBinary(
          path,
          0,
          `globalThis.migrationStatus = () => (${status});`,
        );
        const supervisor = makeSupervisor(path, undefined, 1000, {}, binary);
        const started = Date.now();
        const { message, logged } = await failedStart(() =>
          supervisor.acquire(),
        );
        expect(message).toMatch(/^.+$/);
        // The server's own words can hold a secret.
        expect(logged).toHaveLength(1);
        expect(message + JSON.stringify(logged)).not.toContain("import broke");
        expect(Date.now() - started, "no wait for the bound").toBeLessThan(
          10_000,
        );
        const [pid] = (await readFile(launchMarker, "utf8"))
          .split("\n")
          .filter(Boolean)
          .map(Number);
        expect(alive(pid), "the server is stopped").toBe(false);
        expect(await record(supervisor)).toBeNull();
        expect(existsSync(ready(supervisor))).toBe(false);
      }, 20_000);

    // A2: a server whose record still says it imports was left by a helper
    // that died; the next start replaces it, and its import resumes.
    it("does not adopt a server whose record still marks the import", async () => {
      const path = await root();
      const { binary } = await makeHealthOnlyBinary(path);
      const first = makeSupervisor(path, undefined, 600_000, {}, binary);
      const lease = await first.acquire();
      const firstPid = lease.pid;
      lease.release();
      // Control: the same record without the mark is adopted.
      const adopter = makeSupervisor(path, undefined, 600_000, {}, binary);
      const adopted = await adopter.acquire();
      expect(adopted.pid).toBe(firstPid);
      adopted.release();
      const marked = { ...(await record(first)), v1Import: "running" };
      await writeFile(first.recordPath, `${JSON.stringify(marked)}\n`);
      const next = makeSupervisor(path, undefined, 600_000, {}, binary);
      const replaced = await next.acquire();
      expect(replaced.pid).not.toBe(firstPid);
      expect(alive(firstPid)).toBe(false);
      replaced.release();
    }, 20_000);

    it("writes the ready marker once, for a new profile too, and keeps it", async () => {
      const path = await root();
      const { binary } = await makeHealthOnlyBinary(path);
      const supervisor = makeSupervisor(path, undefined, 1000, {}, binary);
      const first = await supervisor.acquire();
      const firstPid = first.pid;
      first.release();
      expect(existsSync(ready(supervisor))).toBe(true);
      await supervisor.shutdown();
      await writeFile(ready(supervisor), "kept");
      const second = await supervisor.acquire();
      expect(second.pid, "a new server, not an adoption").not.toBe(firstPid);
      expect(await readFile(ready(supervisor), "utf8")).toBe("kept");
      second.release();
    }, 20_000);
  });

  // E (from task 6018743c): the plugin's temp file is never left in the
  // plugin folder or the profile, even when the rename fails.
  it("leaves no temp plugin file when the plugin cannot be renamed into place", async () => {
    const path = await root();
    const { binary, launchMarker } = await makeHealthOnlyBinary(path);
    const supervisor = makeSupervisor(path, undefined, 1000, {}, binary);
    const dir = openCodeSafetyPluginDir(supervisor.profileDir);
    // A folder in the way: rename() of a file onto it fails.
    await mkdir(join(dir, "index.js", "in-the-way"), { recursive: true });
    await expectRejection(supervisor.acquire(), /./);
    expect(await launches(launchMarker)).toEqual([]);
    expect(await readdir(dir)).toEqual(["index.js"]);
    expect(
      (await readdir(supervisor.profileDir)).filter((name) =>
        /index\.js\.\d+$/.test(name),
      ),
    ).toEqual([]);
  });
});
