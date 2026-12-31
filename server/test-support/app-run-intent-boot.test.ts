// An app's run intent (AppRecord.shouldRun, task e921f24d) through the real
// routes and the real boot path.
//
// The units live outside the state root (~/.config/systemd/user), so a
// backup has none. On the same box they survive a restore; on a new box
// they do not, and the boot passes wrote each one again with nothing
// started. The record now keeps whether a member or agent last asked the
// app to run, and the boot starts those apps when it finds no unit.
//
// systemd itself starts each enabled unit at a reboot, so the verbs that clear
// the intent also disable the unit (task 2eccccac).
//
// The supervisor is the harness's fake. A new box is a FRESH fake, with no
// unit, token or launcher. The fake's install is the verb that writes,
// enables and starts (app-supervisor.ts install); its regenerate writes the
// files and starts nothing.

import { afterEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { startTestServer, type TestServer } from "./harness.ts";
import { anAgentToken, registerApp } from "./app-host-test-kit.ts";
import {
  addEnabledBit,
  createFakeAppSupervisor,
} from "./fake-app-supervisor.ts";
import { appRegistry } from "../app-registry.ts";
import { AppSupervisorError } from "../app-supervisor.ts";
import { LOCKDOWN_DISABLED_APPS_FILE } from "../lockdown.ts";
import { runBackupOnceForTest } from "../backup.ts";
import { OFFICE_DATABASE } from "../audit-store.ts";

let server: TestServer | null = null;
const scratch: string[] = [];
afterEach(async () => {
  await server?.stop();
  server = null;
  for (const dir of scratch.splice(0)) {
    Bun.spawnSync(["chmod", "-R", "u+rwX", dir]);
    rmSync(dir, { recursive: true, force: true });
  }
});

const post = (srv: TestServer, token: string, path: string) =>
  srv.http(path, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });

const appsFile = (root: string) => join(root, "apps", "apps.json");

type Stored = { name: string; shouldRun?: unknown };

// What apps.json holds for each app: its shouldRun, or "absent".
function intent(root: string): Record<string, unknown> {
  const raw = JSON.parse(readFileSync(appsFile(root), "utf8")) as {
    apps: Stored[];
  };
  return Object.fromEntries(
    raw.apps.map((a) => [a.name, "shouldRun" in a ? a.shouldRun : "absent"]),
  );
}

async function states(
  srv: TestServer,
  token: string,
): Promise<Record<string, string>> {
  const res = await srv.http("/api/apps", {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(res.status).toBe(200);
  const apps = (await res.json()) as { name: string; state: string }[];
  return Object.fromEntries(apps.map((a) => [a.name, a.state]));
}

describe("the verbs that set the run intent", () => {
  // MUTANTS: stop does not write false (dies after the first stop); start or
  // restart do not write true (dies after them); reload writes either value
  // (dies on the two reload checks); a write keyed on the `unarchives` flag
  // (dies: reload true, or stop unchanged); archive leaves true (dies on
  // shelved false); the write before the verb (dies: the refused start).
  it("register, start and restart set it; stop and archive clear it; reload and a refused start leave it", async () => {
    const srv = await startTestServer();
    server = srv;
    const token = await anAgentToken(srv);
    await registerApp(srv, token, "hello");
    const root = srv.stateRoot;
    expect(intent(root).hello).toBe(true);

    expect((await post(srv, token, "/api/apps/hello/reload")).status).toBe(200);
    expect(intent(root).hello).toBe(true);

    expect((await post(srv, token, "/api/apps/hello/stop")).status).toBe(200);
    expect(intent(root).hello).toBe(false);
    const reload = await post(srv, token, "/api/apps/hello/reload");
    expect(reload.status).toBe(200);
    expect(intent(root).hello).toBe(false);

    expect((await post(srv, token, "/api/apps/hello/start")).status).toBe(200);
    expect(intent(root).hello).toBe(true);
    expect((await post(srv, token, "/api/apps/hello/stop")).status).toBe(200);
    expect((await post(srv, token, "/api/apps/hello/restart")).status).toBe(
      200,
    );
    expect(intent(root).hello).toBe(true);

    // A start the supervisor refuses changes nothing.
    expect((await post(srv, token, "/api/apps/hello/stop")).status).toBe(200);
    srv.appSupervisor.failAction = "systemd said no";
    const refused = await post(srv, token, "/api/apps/hello/start");
    expect(refused.status).not.toBe(200);
    srv.appSupervisor.failAction = null;
    expect(intent(root).hello).toBe(false);

    // A failed app can be archived (only a running one cannot); archiving
    // says "do not run", and unarchiving does not take it back.
    await registerApp(srv, token, "shelved");
    srv.appSupervisor.setRuntime("shelved", {
      state: "failed",
      restartCount: 3,
    });
    expect(intent(root).shelved).toBe(true);
    expect((await post(srv, token, "/api/apps/shelved/archive")).status).toBe(
      200,
    );
    expect(intent(root).shelved).toBe(false);
    expect((await post(srv, token, "/api/apps/shelved/unarchive")).status).toBe(
      200,
    );
    expect(intent(root).shelved).toBe(false);
  });

  // MUTANT: toWire passes the record through (dies on every check).
  it("is not on the wire", async () => {
    const srv = await startTestServer();
    server = srv;
    const token = await anAgentToken(srv);
    await registerApp(srv, token, "hello");
    expect(intent(srv.stateRoot).hello).toBe(true);
    // Nor is the note of a failed move (task 0e1af477).
    appRegistry.update("hello", { ranBeforeMove: true });
    expect(appRegistry.get("hello")?.ranBeforeMove).toBe(true);
    const auth = { headers: { Authorization: `Bearer ${token}` } };
    const list = (await (await srv.http("/api/apps", auth)).json()) as object[];
    expect(list.length).toBe(1);
    expect(list[0]).not.toHaveProperty("shouldRun");
    expect(list[0]).not.toHaveProperty("ranBeforeMove");
    const one = await (await srv.http("/api/apps/hello", auth)).json();
    expect(one).toHaveProperty("name", "hello");
    expect(one).not.toHaveProperty("shouldRun");
    expect(one).not.toHaveProperty("ranBeforeMove");
    const stopped = await (
      await post(srv, token, "/api/apps/hello/stop")
    ).json();
    expect(stopped).toHaveProperty("name", "hello");
    expect(stopped).not.toHaveProperty("shouldRun");
  });
});

describe("a restore onto a new box", () => {
  // MUTANTS: startWantedApps not wired (dies: wanted not installed); the
  // no-unit list read after the token pass wrote the units (dies the same
  // way); every no-unit app installed (dies: resting, shelved installed);
  // the start on every boot, units or not (dies on the second boot).
  it("starts the apps that were meant to run, with no member step, and only once", async () => {
    const first = await startTestServer();
    server = first;
    const token = await anAgentToken(first);
    for (const name of ["wanted", "resting", "shelved"])
      await registerApp(first, token, name);
    expect((await post(first, token, "/api/apps/resting/stop")).status).toBe(
      200,
    );
    first.appSupervisor.setRuntime("shelved", {
      state: "failed",
      restartCount: 5,
    });
    expect((await post(first, token, "/api/apps/shelved/archive")).status).toBe(
      200,
    );
    expect(intent(first.stateRoot)).toEqual({
      wanted: true,
      resting: false,
      shelved: false,
    });

    // The daily backup, as it runs in production.
    const backupDir = mkdtempSync(join(tmpdir(), "run-intent-backup-"));
    scratch.push(backupDir);
    const root = first.stateRoot;
    const copy = await runBackupOnceForTest(
      {
        backupDir,
        stateRootParent: dirname(root),
        stateRootName: basename(root),
        retention: 7,
        minHeadroomBytes: 0,
      },
      { now: () => Date.now(), availableBytes: () => 1e12, diskBytes: () => 0 },
    );
    const copyRoot = join(backupDir, copy, basename(root));
    expect(intent(copyRoot)).toEqual(intent(root));

    // A new box: no unit, token file or launcher for any app.
    const newBox = createFakeAppSupervisor();
    expect(newBox.unitFiles.size).toBe(0);
    // The runbook's restore with the service stopped: the state root is
    // replaced by the copy (cp -a). The office database is the one file kept
    // in place: the harness holds it open across boots, and no app state
    // lives in it.
    const kept = ["", "-wal", "-shm"].map((end) => OFFICE_DATABASE + end);
    const restore = () => {
      for (const entry of readdirSync(root))
        if (!kept.includes(entry))
          rmSync(join(root, entry), { recursive: true, force: true });
      for (const entry of readdirSync(copyRoot)) {
        if (kept.includes(entry)) continue;
        const cp = Bun.spawnSync(
          ["cp", "-a", join(copyRoot, entry), join(root, entry)],
          { stderr: "pipe" },
        );
        expect(cp.stderr.toString()).toBe("");
        expect(cp.exitCode).toBe(0);
      }
    };

    const srv = await first.restart({
      beforeBoot: restore,
      appSupervisor: newBox,
    });
    server = srv;
    expect(srv.appSupervisor).toBe(newBox);
    const installs = newBox.calls.filter((c) => c.startsWith("install:"));
    expect(installs).toEqual(["install:wanted"]);
    // Every app has its unit again; only the wanted one runs.
    for (const name of ["wanted", "resting", "shelved"])
      expect(newBox.unitFiles.has(name)).toBe(true);
    const after = await states(srv, await anAgentToken(srv));
    expect(after.wanted).toBe("running");
    expect(after.resting).not.toBe("running");
    expect(after.shelved).not.toBe("running");
    expect(
      newBox.calls.filter(
        (c) =>
          c === "start:resting" ||
          c === "restart:resting" ||
          c === "start:shelved" ||
          c === "restart:shelved",
      ),
    ).toEqual([]);
    expect(intent(root)).toEqual({
      wanted: true,
      resting: false,
      shelved: false,
    });

    // The next boot on this box finds the units: nothing more to start.
    newBox.calls.length = 0;
    const again = await srv.restart();
    server = again;
    expect(again.appSupervisor).toBe(newBox);
    expect(newBox.calls.filter((c) => c.startsWith("install:"))).toEqual([]);
  });
});

// Task 0e1af477. An app on the office's own host has no runner whose connect
// would put it back (member-apps-office.test.ts has the connect).
describe("a boot after a move that left the office's apps down", () => {
  // MUTANTS: the boot pass not wired (dies on ran); each app with the note
  // started (dies on ended).
  it("starts the app that ran, and leaves the one that did not", async () => {
    const first = await startTestServer();
    server = first;
    const token = await anAgentToken(first);
    const fake = first.appSupervisor;
    for (const [name, ran] of [
      ["ran", true],
      ["ended", false],
    ] as const) {
      await registerApp(first, token, name);
      fake.teardown(name);
      appRegistry.update(name, { ranBeforeMove: ran });
      expect(fake.unitFiles.has(name)).toBe(false);
    }
    expect(intent(first.stateRoot)).toEqual({ ran: true, ended: true });
    const srv = await first.restart();
    server = srv;
    const after = await states(srv, await anAgentToken(srv));
    expect(after.ran).toBe("running");
    expect(after.ended).not.toBe("running");
    expect(fake.unitFiles.has("ended")).toBe(true);
    for (const name of ["ran", "ended"])
      expect(appRegistry.get(name)).not.toHaveProperty("ranBeforeMove");
  });
});

describe("the first boot after the run intent existed", () => {
  // MUTANTS: seedRunIntent not wired (dies: every value absent); seeded from
  // something other than the state (dies on down or crashed); unknown
  // seeded (dies on lost); archived not read (dies on shelved).
  it("seeds each record from the app's state; an unknown state waits for a later boot", async () => {
    const first = await startTestServer();
    server = first;
    const token = await anAgentToken(first);
    for (const name of ["up", "down", "crashed", "lost", "shelved"])
      await registerApp(first, token, name);
    expect((await post(first, token, "/api/apps/down/stop")).status).toBe(200);
    const fake = first.appSupervisor;
    fake.setRuntime("crashed", { state: "failed", restartCount: 5 });
    fake.setRuntime("shelved", { state: "failed", restartCount: 5 });
    expect((await post(first, token, "/api/apps/shelved/archive")).status).toBe(
      200,
    );
    // systemd does not answer for this one.
    fake.setRuntime("lost", { state: "unknown", restartCount: 0 });

    // The records as a release before this change wrote them.
    const root = first.stateRoot;
    const strip = () => {
      const raw = JSON.parse(readFileSync(appsFile(root), "utf8")) as {
        apps: Stored[];
      };
      for (const app of raw.apps) delete app.shouldRun;
      writeFileSync(appsFile(root), JSON.stringify(raw));
    };
    fake.calls.length = 0;
    const srv = await first.restart({ beforeBoot: strip });
    server = srv;
    // The units are there (same box): nothing is installed.
    expect(fake.calls.filter((c) => c.startsWith("install:"))).toEqual([]);
    expect(intent(root)).toEqual({
      up: true,
      down: false,
      crashed: true,
      lost: "absent",
      shelved: false,
    });

    // A later boot that can read it seeds it.
    fake.setRuntime("lost", { state: "stopped", restartCount: 0 });
    const again = await srv.restart();
    server = again;
    expect(intent(root).lost).toBe(false);
    expect(intent(root).up).toBe(true);
  });
});

// Task 2eccccac.
describe("an app that a person stopped or archived, at a reboot of the server", () => {
  // MUTANTS: stop leaves the unit enabled (dies after the first stop); it
  // disables with no look at the unit (dies on the second stop: each disable
  // reloads systemd); start or restart leave it disabled; a stop that fails
  // disables (dies on the refused stop).
  it("a Stop keeps it off, and a Start or a Restart brings it back", async () => {
    const srv = (server = await startTestServer());
    const token = await anAgentToken(srv);
    const fake = srv.appSupervisor;
    const enabled = addEnabledBit(fake);
    await registerApp(srv, token, "hello");
    const act = async (verb: string) => {
      const res = await post(srv, token, `/api/apps/hello/${verb}`);
      return [res.status, enabled.has("hello")];
    };
    expect(enabled.has("hello")).toBe(true);
    fake.failAction = "systemd said no";
    const [refused, still] = await act("stop");
    expect([refused === 200, still]).toEqual([false, true]);
    fake.failAction = null;
    expect(await act("stop")).toEqual([200, false]);
    expect(await act("stop")).toEqual([200, false]);
    expect(fake.calls.filter((c) => c === "disable:hello")).toHaveLength(1);
    expect(await act("start")).toEqual([200, true]);
    expect(await act("stop")).toEqual([200, false]);
    expect(await act("restart")).toEqual([200, true]);
    // An app stopped under a release that left the unit enabled.
    expect(await act("stop")).toEqual([200, false]);
    enabled.add("hello");
    expect(await act("stop")).toEqual([200, false]);
  });

  // A failed app is archived with no Stop. MUTANTS: archive leaves the unit
  // enabled; only when the record changes (dies on the second archive);
  // unarchive enables it.
  it("an archive keeps it off, also after an unarchive", async () => {
    const srv = (server = await startTestServer());
    const token = await anAgentToken(srv);
    const enabled = addEnabledBit(srv.appSupervisor);
    await registerApp(srv, token, "hello");
    srv.appSupervisor.setRuntime("hello", { state: "failed", restartCount: 5 });
    const act = async (verb: string) => {
      const res = await post(srv, token, `/api/apps/hello/${verb}`);
      return [res.status, enabled.has("hello")];
    };
    expect(enabled.has("hello")).toBe(true);
    expect(await act("archive")).toEqual([200, false]);
    enabled.add("hello");
    expect(await act("archive")).toEqual([200, false]);
    expect(await act("unarchive")).toEqual([200, false]);
    expect(await act("start")).toEqual([200, true]);
  });

  // The app did stop. MUTANT: the failure reaches the member (dies on the
  // status, and on the intent: the record is written after the verb).
  it.each(["enabledApps", "disable"] as const)(
    "a Stop and an archive still work when systemd fails at %s",
    async (step) => {
      const srv = (server = await startTestServer());
      const token = await anAgentToken(srv);
      const fake = srv.appSupervisor;
      addEnabledBit(fake);
      await registerApp(srv, token, "hello");
      let failed = 0;
      fake[step] = () => {
        failed++;
        throw new AppSupervisorError("supervisor_failed", "no bus");
      };
      expect((await post(srv, token, "/api/apps/hello/stop")).status).toBe(200);
      expect(failed).toBe(1);
      expect((await states(srv, token)).hello).toBe("stopped");
      expect(intent(srv.stateRoot).hello).toBe(false);
      expect((await post(srv, token, "/api/apps/hello/archive")).status).toBe(
        200,
      );
      expect(failed).toBe(2);
    },
  );

  // The lock disabled the unit, and an earlier boot could not enable it again,
  // so its name is still in the lock's record. MUTANTS: every name enabled
  // (dies on stopped and filed); an absent intent read as stopped (dies on
  // old); a skipped name kept (dies on the file).
  it("the unlock enables the units of the other apps only", async () => {
    const first = (server = await startTestServer());
    const token = await anAgentToken(first);
    const enabled = addEnabledBit(first.appSupervisor);
    for (const name of ["wanted", "stopped", "filed", "old"])
      await registerApp(first, token, name);
    expect((await post(first, token, "/api/apps/stopped/stop")).status).toBe(
      200,
    );
    const record = join(first.stateRoot, LOCKDOWN_DISABLED_APPS_FILE);
    const beforeBoot = () => {
      const raw = JSON.parse(
        readFileSync(appsFile(first.stateRoot), "utf8"),
      ) as { apps: (Stored & { archived?: boolean })[] };
      for (const app of raw.apps) {
        if (app.name === "old") delete app.shouldRun;
        // Archived before the archive cleared the intent.
        if (app.name === "filed") app.archived = true;
      }
      writeFileSync(appsFile(first.stateRoot), JSON.stringify(raw));
      writeFileSync(
        record,
        JSON.stringify(["wanted", "stopped", "filed", "old"]),
      );
      enabled.clear();
    };
    server = await first.restart({ beforeBoot });
    expect([...enabled].sort()).toEqual(["old", "wanted"]);
    expect(existsSync(record)).toBe(false);
  });
});
