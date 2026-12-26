// An isolated member's apps through the office's routes (slice 3b of task
// b94dfd25). The member host is the recording stand-in of
// member-host-fixture.ts; her app supervisor is the production host on a
// fake runner (fake-member-runner.ts), captured here. The properties:
// - her app's folder is checked and stored on her host (`~` is her home),
//   at register and at a cwd change; a folder that is not there is refused;
// - her app's data folder is made in her agent space, through her host, and
//   a delete sets it aside there;
// - the folder check of a sandboxed app asks her runner once, for her own
//   paths, and for another person's app never;
// - a start whose host holds no token that matches gets a new one first;
// - at her runner's connect, her app the lock stopped starts, and her app
//   her pack does not allow stops;
// - a disable that keeps the files stops her app, and no boot starts it in the
//   office (task 0b07e33e).
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { resetStateRoot } from "./temp-state.ts";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { isolationPrecheck } from "../app-isolation.ts";
import { officeIsolationHost } from "../app-isolation-host.ts";
import { createMember, getUserByName, updateUserById } from "../users.ts";
import { mintAgentToken } from "../identity/tokens.ts";
import { appRegistry } from "../app-registry.ts";
import { appTokens } from "../app-tokens.ts";
import { STATE_ROOT } from "../config.ts";
import { LOCKDOWN_WAITING_APPS_FILE } from "../lockdown.ts";
import { connectMemberHost } from "../member-hosts.ts";
import { memberOsUserState } from "../member-os-users.ts";
import {
  handleMemberUserAdmin,
  setMemberUserAdminDeps,
} from "../member-user-admin.ts";
import { lockOfficeNow, resetOfficeLockGate } from "../office-lock-gate.ts";
import { createMemberAppHost } from "../member-app-host.ts";
import { startTestServer, type TestServer } from "./harness.ts";
import { isolateMember, type IsolatedMember } from "./member-host-fixture.ts";
import {
  createFakeMemberRunner,
  type FakeMemberRunner,
} from "./fake-member-runner.ts";
import {
  createFakeAppSupervisor,
  type FakeAppSupervisor,
} from "./fake-app-supervisor.ts";
import type { AgentInfo, AppRecord } from "../../shared/types.ts";

let server: TestServer | null = null;
let iso: IsolatedMember | null = null;
afterEach(async () => {
  resetOfficeLockGate();
  await server?.stop();
  server = null;
  iso?.dispose();
  iso = null;
});

async function office() {
  const hers: { runner?: FakeMemberRunner; supervisor?: FakeAppSupervisor } =
    {};
  const srv = (server = await startTestServer({
    startServer: {
      memberAppSupervisor: (userId, target) => {
        const runner = (hers.runner ??= createFakeMemberRunner({
          uid: target.uid,
          home: target.home,
          agentRoot: target.agentRoot,
        }));
        const supervisor = (hers.supervisor ??= createFakeAppSupervisor());
        const host = createMemberAppHost({
          userId,
          memberName: "AppsAlice",
          uid: target.uid,
          socketPath: target.socketPath,
          home: target.home,
          agentRoot: target.agentRoot,
          call: runner.call,
        });
        return { host, supervisor };
      },
    },
  }));
  await srv.seedOwner("AppsMorgan");
  const room = srv.agentManager.getRooms()[0]!.id;
  const made = createMember("AppsAlice", { role: "member" });
  if (!made.ok) throw new Error(made.error);
  const alice = made.user.id;
  if (!updateUserById(alice, { allowedRooms: [room] }).ok)
    throw new Error("allowedRooms");
  iso = await isolateMember(alice);
  const home = iso.member.host.home();
  const agentRoot = iso.member.host.agentRoot();
  mkdirSync(join(home, "app-sub"), { recursive: true });
  mkdirSync(join(home, "app-other"), { recursive: true });
  const agent = (await srv.agentManager.spawn(
    "Alice apps bot",
    home,
    "default",
    undefined,
    undefined,
    room,
    undefined,
    undefined,
    undefined,
    "AppsAlice",
    "claude",
    undefined,
    alice,
  )) as AgentInfo;
  const token = mintAgentToken(agent.id, alice);
  const call = (method: string, path: string, body?: unknown) =>
    srv.http(path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  return { srv, alice, home, agentRoot, call, hers };
}

describe("an isolated member's app", () => {
  // MUTANT: register validates the folder as the office (dies on the
  // stored folder: the office's `~` is not her home).
  it("stores `~/sub` in her home at register and at a cwd change, and refuses a folder that is not there", async () => {
    const o = await office();
    const reg = await o.call("POST", "/api/apps", {
      name: "alice-app",
      command: "bun run serve.ts",
      memoryMb: 256,
      cpus: 0.5,
      cwd: "~/app-sub",
    });
    expect(reg.status).toBe(201);
    expect(appRegistry.get("alice-app")?.cwd).toBe(join(o.home, "app-sub"));
    const moved = await o.call("PATCH", "/api/apps/alice-app", {
      cwd: "~/app-other",
    });
    expect([moved.status, appRegistry.get("alice-app")?.cwd]).toEqual([
      200,
      join(o.home, "app-other"),
    ]);
    const missing = await o.call("PATCH", "/api/apps/alice-app", {
      cwd: "~/not-there",
    });
    expect([
      missing.status,
      ((await missing.json()) as { error?: { code?: string } }).error?.code,
      appRegistry.get("alice-app")?.cwd,
    ]).toEqual([400, "invalid_cwd", join(o.home, "app-other")]);
  });

  // MUTANT: register makes the data folder with the office's fs (dies on
  // the runner's folder).
  it("gets its data folder in her agent space through her host, and the delete sets it aside there", async () => {
    const o = await office();
    const reg = await o.call("POST", "/api/apps", {
      name: "alice-data",
      command: "bun run serve.ts",
      memoryMb: 256,
      cpus: 0.5,
      cwd: "~",
    });
    expect(reg.status).toBe(201);
    const data = join(o.agentRoot, "apps", "data", "alice-data");
    expect([
      appRegistry.get("alice-data")?.dataDir,
      o.hers.runner?.fs.get(data)?.kind,
    ]).toEqual([data, "dir"]);
    const gone = await o.call("DELETE", "/api/apps/alice-data");
    expect(gone.status).toBe(204);
    const retired = [...(o.hers.runner?.fs.keys() ?? [])].filter((p) =>
      p.startsWith(
        join(o.agentRoot, "apps", "data", ".retired", "alice-data-"),
      ),
    );
    expect([retired.length, o.hers.runner?.fs.has(data)]).toEqual([1, false]);
  });

  // B5a. MUTANT: start without ensureAppToken (dies on the match).
  it("gets a new token at a start when her host holds none that matches", async () => {
    const o = await office();
    const reg = await o.call("POST", "/api/apps", {
      name: "alice-tok",
      command: "bun run serve.ts",
      memoryMb: 256,
      cpus: 0.5,
      cwd: "~",
    });
    expect(reg.status).toBe(201);
    const supervisor = o.hers.supervisor!;
    // The enabling condition: register delivered a token that matches.
    const first = supervisor.tokenFiles.get("alice-tok") ?? "";
    expect(appTokens.matches("alice-tok", first)).toBe(true);
    // A move whose install failed: no token file on her host.
    supervisor.tokenFiles.delete("alice-tok");
    await o.call("POST", "/api/apps/alice-tok/stop");
    const started = await o.call("POST", "/api/apps/alice-tok/start");
    expect(started.status).toBe(200);
    const now = supervisor.tokenFiles.get("alice-tok") ?? "";
    expect([
      now !== "" && now !== first,
      appTokens.matches("alice-tok", now),
    ]).toEqual([true, true]);
  });
});

// Task 0b07e33e: the production wiring of the stop (member-app-move.ts has the
// rules, member-disable.test.ts the verb).
describe("a disable that keeps the files", () => {
  // MUTANTS: her app still runs on her host; its record still wants to run,
  // so the next boot installs it in the office, where its data is not.
  it("stops her app on her host, revokes its token, and leaves it an office app that nobody wants to run", async () => {
    const o = await office();
    const reg = await o.call("POST", "/api/apps", {
      name: "alice-kept",
      command: "bun run serve.ts",
      memoryMb: 256,
      cpus: 0.5,
      cwd: "~",
    });
    expect(reg.status).toBe(201);
    const supervisor = o.hers.supervisor!;
    const token = supervisor.tokenFiles.get("alice-kept") ?? "";
    // The enabling conditions.
    expect([
      supervisor.states(["alice-kept"]).get("alice-kept")?.state,
      appTokens.matches("alice-kept", token),
      appRegistry.get("alice-kept")?.shouldRun,
    ]).toEqual(["running", true, true]);
    setMemberUserAdminDeps({ support: { ok: true, shape: "installer" } });
    try {
      const res = await handleMemberUserAdmin("/admin/member-user/disable", {
        member: o.alice,
        keepFiles: true,
      });
      expect(await res.json()).toEqual({ ok: true, kept: true });
    } finally {
      setMemberUserAdminDeps(null);
    }
    expect(memberOsUserState(o.alice).kind).toBe("none");
    expect(supervisor.calls).toContain("teardown:alice-kept");
    expect([
      appTokens.matches("alice-kept", token),
      appRegistry.get("alice-kept")?.shouldRun,
      o.srv.appSupervisor.calls.filter((c) => c === "install:alice-kept"),
    ]).toEqual([false, false, []]);
  });
});

// Task b7fb422c: the folder of a sandboxed app is judged by real paths, and
// each host resolves its own.
describe("the folder check of a sandboxed app", () => {
  // The office's own check, on a server that has every program.
  const refusal = (app: AppRecord) =>
    isolationPrecheck(app, {
      ...officeIsolationHost()!,
      platform: "linux",
      inContainer: false,
      program: (name) => `/usr/bin/${name}`,
      bwrapVersion: () => "0.9.0",
    });
  const of = (userId: string, cwd: string, dataDir: string): AppRecord =>
    ({
      ...{ name: "shop", hostLabel: "shop", hostGen: 1, port: 21000 },
      ...{ command: "x", username: null, createdBy: "x", createdAt: 1 },
      ...{ userId, cwd, dataDir },
    }) as AppRecord;
  // Reaches her host once, so that her fake runner is there.
  async function withRunner() {
    const o = await office();
    const reg = await o.call("POST", "/api/apps", {
      name: "alice-app",
      command: "bun run serve.ts",
      memoryMb: 256,
      cpus: 0.5,
      cwd: "~/app-sub",
    });
    expect(reg.status).toBe(201);
    const runner = o.hers.runner!;
    const asked = () =>
      runner.requests.flatMap((r) =>
        r.op === "fs" && r.call === "realpaths" ? [r.paths] : [],
      );
    return { ...o, runner, asked };
  }

  it("asks her runner once for her app, for her own paths only, and finds a folder behind her link", async () => {
    const o = await withRunner();
    const site = join(o.home, "site");
    const app = of(o.alice, site, join(o.agentRoot, "apps", "data", "shop"));
    // Not there on her host.
    expect(refusal(app)).toBeString();
    o.runner.fs.set(site, { kind: "dir" });
    const before = o.asked().length;
    expect(refusal(app)).toBeNull();
    const calls = o.asked().slice(before);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain(site);
    expect(calls[0]).toContain(join(o.home, "app-sub"));
    expect(calls[0]!.filter((path) => !path.startsWith(o.home))).toEqual([]);
    // Her other app's folder leads into this one.
    o.runner.links.set(join(o.home, "app-sub"), join(site, "admin"));
    expect(refusal(app)).toContain("alice-app");
  });

  // An enable moves no code folder, so this is what an owner meets first.
  it("a folder in the office's home is refused with the home that it must be in", async () => {
    const o = await withRunner();
    o.runner.fs.set(o.srv.workDir, { kind: "dir" });
    const app = of(
      o.alice,
      o.srv.workDir,
      join(o.agentRoot, "apps", "data", "shop"),
    );
    expect(refusal(app)).toContain(o.home);
  });

  it("a runner that does not answer refuses her app", async () => {
    const o = await withRunner();
    const site = join(o.home, "site");
    o.runner.fs.set(site, { kind: "dir" });
    const app = of(o.alice, site, join(o.agentRoot, "apps", "data", "shop"));
    expect(refusal(app)).toBeNull();
    o.runner.hung = true;
    expect(refusal(app)).toBeString();
  });

  // MUTANT: every host is asked for its own paths. Her runner that hangs would
  // hold the office at each start of another person's app.
  it("asks her runner nothing for an app of the office's OS user", async () => {
    const o = await withRunner();
    const site = join(homedir(), "isomux-folder-check");
    const before = o.runner.requests.length;
    // The enabling condition: her agent and her app are in the office.
    expect(appRegistry.list().map((a) => a.userId)).toContain(o.alice);
    refusal(of(getUserByName("AppsMorgan")!.id, site, "/data/shop"));
    expect(o.runner.requests.length).toBe(before);
  });
});

describe("at her runner's connect", () => {
  // MUTANT: reconcileMemberApps without the lock start (dies on the start).
  it("starts her app that a lock stopped and that waited for her runner, and the waiting file goes", async () => {
    const o = await office();
    const reg = await o.call("POST", "/api/apps", {
      name: "alice-wait",
      command: "bun run serve.ts",
      memoryMb: 256,
      cpus: 0.5,
      cwd: "~",
    });
    expect(reg.status).toBe(201);
    await o.call("POST", "/api/apps/alice-wait/stop");
    const waiting = join(STATE_ROOT, LOCKDOWN_WAITING_APPS_FILE);
    writeFileSync(waiting, JSON.stringify(["alice-wait"]));
    const supervisor = o.hers.supervisor!;
    const before = supervisor.calls.length;
    expect(await connectMemberHost(o.alice)).toBe(true);
    expect([
      supervisor.calls.slice(before).filter((c) => c === "start:alice-wait"),
      existsSync(waiting),
    ]).toEqual([["start:alice-wait"], false]);
  });

  // R2-F1: a runner that connects between the lockdown route's lock and the
  // process's stop starts nothing.
  it("starts nothing while the office is locked, and keeps the waiting file", async () => {
    const o = await office();
    const reg = await o.call("POST", "/api/apps", {
      name: "alice-locked",
      command: "bun run serve.ts",
      memoryMb: 256,
      cpus: 0.5,
      cwd: "~",
    });
    expect(reg.status).toBe(201);
    await o.call("POST", "/api/apps/alice-locked/stop");
    const waiting = join(STATE_ROOT, LOCKDOWN_WAITING_APPS_FILE);
    writeFileSync(waiting, JSON.stringify(["alice-locked"]));
    const supervisor = o.hers.supervisor!;
    const before = supervisor.calls.length;
    lockOfficeNow();
    await connectMemberHost(o.alice);
    expect([
      supervisor.calls.slice(before).filter((c) => c.startsWith("start:")),
      existsSync(waiting),
    ]).toEqual([[], true]);
  });

  // MUTANT: reconcileMemberApps without stopAppsThatMayNotRun (dies on the
  // stop).
  it("stops her app when her pack gives no apps write", async () => {
    const o = await office();
    const reg = await o.call("POST", "/api/apps", {
      name: "alice-pack",
      command: "bun run serve.ts",
      memoryMb: 256,
      cpus: 0.5,
      cwd: "~",
    });
    expect(reg.status).toBe(201);
    // Set without the pack save's own stops: the case of a boot while her
    // runner was away.
    expect(
      updateUserById(o.alice, {
        pack: { areas: { agents: "write" }, agentCeiling: "office" },
      }).ok,
    ).toBe(true);
    const supervisor = o.hers.supervisor!;
    const before = supervisor.calls.length;
    expect(await connectMemberHost(o.alice)).toBe(true);
    expect(
      supervisor.calls.slice(before).filter((c) => c === "stop:alice-pack"),
    ).toEqual(["stop:alice-pack"]);
  });

  // Task e921f24d. Her units live in her own systemd folder, so a restore
  // onto a new box finds none; her apps meant to run start at her runner's
  // connect, and a record from before the run intent gets one there.
  // MUTANTS: reconcileMemberApps without the start (dies: no install); the
  // no-unit list read after the token pass (dies the same way); without the
  // seed (dies: absent); without the secrets sync (dies: alice-old's unit,
  // from before app secrets, is not written again).
  it("starts her app meant to run that has no unit, and seeds her record with none", async () => {
    const o = await office();
    for (const name of ["alice-new", "alice-rest", "alice-old"]) {
      const reg = await o.call("POST", "/api/apps", {
        name,
        command: "bun run serve.ts",
        memoryMb: 256,
        cpus: 0.5,
        cwd: "~",
      });
      expect(reg.status).toBe(201);
    }
    expect((await o.call("POST", "/api/apps/alice-rest/stop")).status).toBe(
      200,
    );
    const supervisor = o.hers.supervisor!;
    // A new box: none of her units, tokens or launchers.
    for (const name of ["alice-new", "alice-rest"]) {
      supervisor.unitFiles.delete(name);
      supervisor.installed.delete(name);
      supervisor.tokenFiles.delete(name);
      supervisor.unitsInjectingToken.delete(name);
      supervisor.unitsInjectingSecrets.delete(name);
      supervisor.setRuntime(name, { state: "unknown", restartCount: 0 });
    }
    // alice-old keeps its unit and runs; its record is from before, and its
    // unit does not read the secrets file.
    supervisor.unitsInjectingSecrets.delete("alice-old");
    const file = join(STATE_ROOT, "apps", "apps.json");
    const raw = JSON.parse(readFileSync(file, "utf8")) as {
      apps: { name: string; shouldRun?: boolean }[];
    };
    for (const app of raw.apps)
      if (app.name === "alice-old") delete app.shouldRun;
    writeFileSync(file, JSON.stringify(raw));
    expect(appRegistry.get("alice-old")).not.toHaveProperty("shouldRun");
    expect(appRegistry.get("alice-new")?.shouldRun).toBe(true);
    expect(appRegistry.get("alice-rest")?.shouldRun).toBe(false);

    const before = supervisor.calls.length;
    expect(await connectMemberHost(o.alice)).toBe(true);
    expect(
      supervisor.calls.slice(before).filter((c) => c.startsWith("install:")),
    ).toEqual(["install:alice-new"]);
    expect(supervisor.unitFiles.has("alice-rest")).toBe(true);
    expect(appRegistry.get("alice-old")?.shouldRun).toBe(true);
    expect(supervisor.calls.slice(before)).toContain(
      "regenerateFiles:alice-old",
    );
  });
});

// Later files in the same bun process: none of this file's members or their
// files on disk (task 3a93528c).
afterAll(() => resetStateRoot(STATE_ROOT));
