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
//   office (task 0b07e33e); a Start or a Restart then installs it in the
//   office first, and an edit does not start it (task 98f28b60);
// - after a disable that fails on an app's stop, each app that ran runs again,
//   also when her runner was gone and the office started again in between, and
//   no other app starts (task 0e1af477);
// - they run again also when her runner stops and comes back with no new
//   connect, after the switch-off or the agent move has failed or while the
//   next one runs (task e0c9869b);
// - after an office move, one enable turns her on with her app, and before it
//   an owner can stop or delete the app (task 4b58a914);
// - an app that a person stops while a move has it down, or while her runner
//   does not answer, stays stopped (task 53b98a7d).
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { resetStateRoot } from "./temp-state.ts";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { isolationPrecheck } from "../app-isolation.ts";
import { officeIsolationHost } from "../app-isolation-host.ts";
import { createMember, getUserByName, updateUserById } from "../users.ts";
import { mintAgentToken } from "../identity/tokens.ts";
import { appRegistry } from "../app-registry.ts";
import { appSecretsDir, appSecretsPath } from "../app-secrets.ts";
import { appTokens } from "../app-tokens.ts";
import { STATE_ROOT } from "../config.ts";
import {
  LOCKDOWN_DISABLED_APPS_FILE,
  LOCKDOWN_WAITING_APPS_FILE,
  stopAppsForMove,
} from "../lockdown.ts";
import { moveLockApps } from "../lockdown-apps.ts";
import { appSupervisor } from "../office-managers.ts";
import {
  APP_STILL_STOPPING,
  AppSupervisorError,
  createAppSupervisor,
} from "../app-supervisor.ts";
import { connectMemberHost, forgetMemberHost } from "../member-hosts.ts";
import {
  hasMemberOsUser,
  memberOsUsersPath,
  memberOsUserState,
  reloadMemberOsUsers,
} from "../member-os-users.ts";
import { movedHomeDir, removeMovedHome } from "../office-move-members-in.ts";
import {
  handleMemberUserAdmin,
  memberPlaceRunning,
  setMemberUserAdminDeps,
} from "../member-user-admin.ts";
import { setAgentHostMoveDeps } from "../agent-host-move.ts";
import { lockOfficeNow, resetOfficeLockGate } from "../office-lock-gate.ts";
import { createMemberAppHost, type SyncCall } from "../member-app-host.ts";
import { startTestServer, type TestServer } from "./harness.ts";
import { isolateMember, type IsolatedMember } from "./member-host-fixture.ts";
import {
  createFakeMemberRunner,
  type FakeMemberRunner,
} from "./fake-member-runner.ts";
import {
  addEnabledBit,
  createFakeAppSupervisor,
  type FakeAppSupervisor,
} from "./fake-app-supervisor.ts";
import type { AgentInfo, AppRecord } from "../../shared/types.ts";

let server: TestServer | null = null;
let iso: IsolatedMember | null = null;
afterEach(async () => {
  resetOfficeLockGate();
  setAgentHostMoveDeps(null);
  setMemberUserAdminDeps(null);
  await server?.stop();
  server = null;
  iso?.dispose();
  iso = null;
});

// `calls`: what stands between the office and her fake runner. With it her
// supervisor is the production one, so hers.supervisor is not there.
async function office(calls?: (runner: FakeMemberRunner) => SyncCall) {
  const hers: {
    runner?: FakeMemberRunner;
    supervisor?: FakeAppSupervisor;
    unitName?: (appName: string) => string;
    // The one that the office uses now: a new one after each forget.
    host?: ReturnType<typeof createMemberAppHost>;
  } = {};
  const srv = (server = await startTestServer({
    startServer: {
      memberAppSupervisor: (userId, target) => {
        const runner = (hers.runner ??= createFakeMemberRunner({
          uid: target.uid,
          home: target.home,
          agentRoot: target.agentRoot,
        }));
        const host = (hers.host = createMemberAppHost({
          userId,
          memberName: "AppsAlice",
          uid: target.uid,
          socketPath: target.socketPath,
          home: target.home,
          agentRoot: target.agentRoot,
          call: calls?.(runner) ?? runner.call,
        }));
        if (calls) {
          const supervisor = createAppSupervisor({
            host,
            secretsDir: host.secretsDir,
            noBlock: true,
            ownsSecretsFile: true,
          });
          hers.unitName = supervisor.unitName;
          return { host, supervisor };
        }
        const supervisor = (hers.supervisor ??= createFakeAppSupervisor());
        return { host, supervisor };
      },
    },
  }));
  const { rawSessionId } = await srv.seedOwner("AppsMorgan");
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
  // As the office owner, on the server that runs now.
  const callAsOwner = (method: string, path: string, body?: unknown) =>
    server!.http(path, {
      method,
      rawSessionId,
      headers: { "Content-Type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  const morgan = getUserByName("AppsMorgan")!.id;
  return {
    srv,
    alice,
    morgan,
    agentId: agent.id,
    home,
    agentRoot,
    call,
    callAsOwner,
    hers,
  };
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

// Task 98f28b60: the disable that keeps the files installs nothing, so the
// first verb that needs the app's files in the office writes them.
describe("an office app with no unit", () => {
  const NAME = "alice-kept";
  const secretsFile = appSecretsPath(appSecretsDir(STATE_ROOT), NAME);
  const setApps = (
    alice: string,
    areas: { logs: "read" } | { apps: "write" },
  ) =>
    expect(
      updateUserById(alice, { pack: { areas, agentCeiling: "office" } }).ok,
    ).toBe(true);

  // What a start of the app finds, taken as the supervisor gets the start.
  function watch(sup: FakeAppSupervisor) {
    const enabled = addEnabledBit(sup);
    const found = () => {
      const token = sup.tokenFiles.get(NAME);
      return {
        unit: sup.unitFiles.has(NAME),
        enabled: enabled.has(NAME),
        token: token !== undefined && appTokens.matches(NAME, token),
        secrets: existsSync(secretsFile),
        data: existsSync(appRegistry.get(NAME)!.dataDir),
      };
    };
    const starts: ReturnType<typeof found>[] = [];
    for (const verb of ["start", "restart"] as const) {
      const run = sup[verb];
      sup[verb] = (name) => {
        starts.push(found());
        run(name);
      };
    }
    const state = () => sup.states([NAME]).get(NAME)?.state;
    return { enabled, found, starts, state };
  }
  const NOTHING = {
    unit: false,
    enabled: false,
    token: false,
    secrets: false,
    data: false,
  };
  const ALL = {
    unit: true,
    enabled: true,
    token: true,
    secrets: true,
    data: true,
  };

  // Her app after the disable: an office app, with nothing of it installed.
  async function switchedOff() {
    const o = await office();
    const sup = o.srv.appSupervisor;
    const watched = watch(sup);
    const reg = await o.call("POST", "/api/apps", {
      name: NAME,
      command: "bun run serve.ts",
      memoryMb: 256,
      cpus: 0.5,
      cwd: "~",
    });
    expect(reg.status).toBe(201);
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
    expect(watched.found()).toEqual(NOTHING);
    const post = (verb: string) =>
      o.callAsOwner("POST", `/api/apps/${NAME}/${verb}`);
    const edit = (body: unknown) =>
      o.callAsOwner("PATCH", `/api/apps/${NAME}`, body);
    return { ...o, ...watched, sup, post, edit };
  }

  // MUTANTS: no install (500: no unit); no enable, no secrets sync, no data
  // folder, or the token after the verb (each dies on its key).
  it.each(["start", "restart"] as const)(
    "a %s after the disable installs it in the office first, then runs it",
    async (verb) => {
      const o = await switchedOff();
      const res = await o.post(verb);
      expect([res.status, o.state()]).toEqual([200, "running"]);
      expect(o.starts).toEqual([ALL]);
      expect(appRegistry.get(NAME)?.shouldRun).toBe(true);
    },
  );

  // MUTANT: the files before the refusal.
  it("a Start writes nothing when its owner may not run apps", async () => {
    const o = await switchedOff();
    setApps(o.alice, { logs: "read" });
    const res = await o.post("start");
    const body = (await res.json()) as { error?: { code?: string } };
    expect([res.status, body.error?.code]).toEqual([403, "owner_pack_no_apps"]);
    expect([o.found(), o.starts]).toEqual([NOTHING, []]);
  });

  // MUTANTS: the edit starts it, as it does an app whose first install failed
  // (dies on the state); no secrets sync at the edit, which is lost for a
  // later Start too, because the app then has a unit (dies on secrets).
  it.each([
    "may run apps",
    "may not run apps at the time of the edit",
  ] as const)(
    "an edit after the disable leaves it stopped, and a Start then runs it, when its owner %s",
    async (who) => {
      const o = await switchedOff();
      if (who !== "may run apps") setApps(o.alice, { logs: "read" });
      const edited = await o.edit({ command: "bun run other.ts" });
      expect(edited.status).toBe(200);
      expect(o.sup.installed.get(NAME)?.command).toBe("bun run other.ts");
      expect([o.state() === "running", o.starts]).toEqual([false, []]);
      expect(appRegistry.get(NAME)?.shouldRun).toBe(false);
      // Nor does a reboot of the server start it (task 2eccccac).
      expect(o.enabled.has(NAME)).toBe(false);
      setApps(o.alice, { apps: "write" });
      const res = await o.post("start");
      expect([res.status, o.state()]).toEqual([200, "running"]);
      expect(o.starts).toEqual([ALL]);
    },
  );

  // MUTANT: no edit starts an app that has no unit.
  it("an edit still starts an app whose first install failed", async () => {
    const o = await office();
    const sup = o.srv.appSupervisor;
    const { state, found } = watch(sup);
    sup.failInstall = "bad command";
    const app = { name: NAME, memoryMb: 256, cpus: 0.5, cwd: "~" };
    const reg = await o.callAsOwner("POST", "/api/apps", {
      ...app,
      command: "bun run typo.ts",
    });
    expect(reg.status).toBe(201);
    expect([found().unit, state()]).toEqual([false, "unknown"]);
    const edited = await o.callAsOwner("PATCH", `/api/apps/${NAME}`, {
      command: "bun run serve.ts",
    });
    expect([edited.status, state()]).toEqual([200, "running"]);
    expect(found()).toMatchObject({ unit: true, token: true, secrets: true });
  });

  // An office start after the disable writes the unit, not enabled, so a
  // reboot of the box would lose the app that a member then starts. It makes
  // no data folder.
  // MUTANTS: no enable, or no data folder, for an app that has a unit (each
  // dies on its key); enable at
  // each Start (dies on the last calls: it reloads systemd); a failure of the
  // bit that stops the start (dies on the statuses).
  it("a Start enables a unit that is not enabled, once, and goes on when systemd cannot", async () => {
    const o = await switchedOff();
    server = await o.srv.restart();
    expect(o.found()).toMatchObject({ unit: true, enabled: false });
    const start = async () => {
      o.sup.calls.length = 0;
      const res = await o.post("start");
      return [res.status, o.state()];
    };
    const { enabledApps, enable } = o.sup;
    const fail = () => {
      throw new AppSupervisorError("supervisor_failed", "no bus");
    };
    o.sup.enabledApps = fail;
    expect(await start()).toEqual([200, "running"]);
    o.sup.enabledApps = enabledApps;
    o.sup.enable = fail;
    expect(await start()).toEqual([200, "running"]);
    expect(o.enabled.has(NAME)).toBe(false);
    o.sup.enable = enable;
    expect(await start()).toEqual([200, "running"]);
    expect(o.starts.at(-1)).toEqual(ALL);
    expect(await start()).toEqual([200, "running"]);
    expect(o.sup.calls.filter((c) => /^(?:enable|regenerate)/.test(c))).toEqual(
      [],
    );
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
    const waiting = join(STATE_ROOT, LOCKDOWN_WAITING_APPS_FILE);
    writeFileSync(waiting, JSON.stringify(["alice-wait"]));
    const supervisor = o.hers.supervisor!;
    // By the lock, which leaves the run intent.
    supervisor.stop("alice-wait");
    const before = supervisor.calls.length;
    expect(await connectMemberHost(o.alice)).toBe(true);
    expect([
      supervisor.calls.slice(before).filter((c) => c === "start:alice-wait"),
      existsSync(waiting),
    ]).toEqual([["start:alice-wait"], false]);
  });

  // Task e10bd17f. MUTANTS: the unlock's enable through the router's own bit,
  // which skips a member's app (dies on the last enabled); no run intent in
  // the enable (dies there too, on alice-off: the lock names her apps with no
  // read); the name dropped at a boot without her runner (dies on waits).
  it("enables her app that a move disabled, once her runner is there, and not the one she stopped", async () => {
    const o = await office();
    for (const name of ["alice-on", "alice-off"]) {
      const reg = await o.call("POST", "/api/apps", {
        name,
        command: "bun run serve.ts",
        memoryMb: 256,
        cpus: 0.5,
        cwd: "~",
      });
      expect(reg.status).toBe(201);
    }
    const supervisor = o.hers.supervisor!;
    const enabled = addEnabledBit(supervisor);
    for (const name of ["alice-on", "alice-off"]) enabled.add(name);
    expect((await o.call("POST", "/api/apps/alice-off/stop")).status).toBe(200);
    // An office on systemd: the router reads the bit when it is made.
    addEnabledBit(o.srv.appSupervisor);
    server = await o.srv.restart();
    expect(await connectMemberHost(o.alice)).toBe(true);
    const now = () => [
      [...enabled],
      ["alice-on", "alice-off"].map(
        (name) => supervisor.states([name]).get(name)?.state,
      ),
    ];
    // The enabling condition.
    expect(now()).toEqual([["alice-on"], ["running", "stopped"]]);

    stopAppsForMove(
      STATE_ROOT,
      moveLockApps(appSupervisor, appRegistry, (name) =>
        hasMemberOsUser(appRegistry.get(name)?.userId),
      ),
    );
    expect(now()).toEqual([[], ["stopped", "stopped"]]);

    // The normal boot after a cancel, before her runner connects.
    const record = join(STATE_ROOT, LOCKDOWN_DISABLED_APPS_FILE);
    forgetMemberHost(o.alice);
    server = await server.restart();
    expect(appSupervisor.ownerReady(o.alice)).toBe(false);
    const waits = existsSync(record)
      ? (JSON.parse(readFileSync(record, "utf8")) as string[])
      : [];
    expect([waits.includes("alice-on"), now()]).toEqual([
      true,
      [[], ["stopped", "stopped"]],
    ]);

    expect(await connectMemberHost(o.alice)).toBe(true);
    expect([now(), existsSync(record)]).toEqual([
      [["alice-on"], ["running", "stopped"]],
      false,
    ]);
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
    const waiting = join(STATE_ROOT, LOCKDOWN_WAITING_APPS_FILE);
    writeFileSync(waiting, JSON.stringify(["alice-locked"]));
    const supervisor = o.hers.supervisor!;
    supervisor.stop("alice-locked");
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

const startsOf = (sup: FakeAppSupervisor, name: string) =>
  sup.calls.filter((c) =>
    ["install", "reinstall", "start", "restart"].some(
      (verb) => c === `${verb}:${name}`,
    ),
  );

// Task 4b58a914. The office came to this machine with an office move, or as a
// copy. Her record names her OS user of the old machine, her home waits in the
// state, and nothing of hers ever ran here.
describe("a member who came with an office move", () => {
  const OLD_UID = process.getuid!() + 1;
  async function came(
    names: string[],
    over: { copied?: true; app?: Partial<AppRecord> } = {},
  ) {
    const o = await office();
    for (const name of names) {
      const reg = await o.call("POST", "/api/apps", {
        name,
        command: "bun run serve.ts",
        memoryMb: 256,
        cpus: 0.5,
        cwd: "~",
      });
      expect(reg.status).toBe(201);
    }
    const file = join(STATE_ROOT, "apps", "apps.json");
    const raw = JSON.parse(readFileSync(file, "utf8")) as {
      apps: Partial<AppRecord>[];
    };
    for (const app of raw.apps) Object.assign(app, over.app);
    writeFileSync(file, JSON.stringify(raw));
    // A new machine: her manager here has no unit of hers.
    o.hers.supervisor = undefined;
    const osUser = iso!.member.host.username();
    forgetMemberHost(o.alice);
    writeFileSync(
      memberOsUsersPath(),
      JSON.stringify({
        [o.alice]: {
          name: osUser,
          uid: OLD_UID,
          movedIn: over.copied ? { home: "", copied: true } : { home: o.home },
        },
      }),
    );
    reloadMemberOsUsers();
    const stage = movedHomeDir(STATE_ROOT, o.alice);
    const data = join(stage, ".isomux-agent", "apps", "data");
    const units = join(stage, ".config", "systemd", "user");
    if (!over.copied) {
      mkdirSync(units, { recursive: true });
      for (const name of names) {
        mkdirSync(join(data, name), { recursive: true });
        writeFileSync(join(data, name, "db"), name);
        writeFileSync(join(units, o.srv.appSupervisor.unitName(name)), "");
      }
    }
    // What the place of her moved home does.
    let placing: () => Promise<void> = async () => {};
    setMemberUserAdminDeps({
      support: { ok: true, shape: "installer" },
      officeUid: -1,
      lookupUser: () => ({ uid: process.getuid!(), gid: 4242, groups: [4242] }),
      movedIn: {
        stageDir: () => stage,
        passwdHome: () => o.home,
        place: () => placing(),
        removeStage: (userId) => removeMovedHome(STATE_ROOT, userId),
        restoreUnits: async () => [],
      },
    });
    const goOn = async () => {
      const res = await handleMemberUserAdmin("/admin/member-user/go-on", {
        member: o.alice,
        osUser,
        uid: process.getuid!(),
      });
      return (await res.json()) as Record<string, unknown>;
    };
    // As the root command: it asks again until the job has ended.
    const enable = async (during: () => Promise<void> = async () => {}) => {
      placing = during;
      const first = await goOn();
      if (first.running !== true) return first;
      for (let i = 0; i < 400 && memberPlaceRunning(o.alice); i++)
        await Bun.sleep(5);
      return goOn();
    };
    const diskFull = () =>
      enable(async () => {
        throw new Error("the disk is full");
      });
    const state = (name: string) =>
      o.hers.supervisor?.states([name]).get(name)?.state;
    return { ...o, data, units, enable, diskFull, state };
  }

  // The reported fault. MUTANTS: the teardown needs her runner (dies on
  // ready); no note for an app whose state nobody knows (dies on running); a
  // delete works while her files are placed (dies on during).
  it("is turned on by one enable, and her app that ran before the move runs", async () => {
    const o = await came(["shop"]);
    let during = 0;
    const answer = await o.enable(async () => {
      during = (await o.callAsOwner("DELETE", "/api/apps/shop")).status;
    });
    expect(answer).toMatchObject({ ok: true, ready: true });
    expect(during).toBe(409);
    expect(memberOsUserState(o.alice)).toEqual({
      kind: "isolated",
      osUser: { name: iso!.member.host.username(), uid: process.getuid!() },
    });
    expect(o.state("shop")).toBe("running");
    expect(
      appTokens.matches(
        "shop",
        o.hers.supervisor!.tokenFiles.get("shop") ?? "",
      ),
    ).toBe(true);
    expect(o.srv.appSupervisor.installed.has("shop")).toBe(false);
  });

  // The old office's lock stopped both apps, and its list came with the move.
  // MUTANTS: after a failed enable the stop waits for a runner that cannot
  // connect (dies on the stop); the lock's list starts an app that a person
  // stopped (dies on the last line).
  it("after an enable that failed, an owner stops one app, and the next enable starts only the other", async () => {
    const o = await came(["shop", "blog"]);
    const waiting = join(STATE_ROOT, LOCKDOWN_WAITING_APPS_FILE);
    writeFileSync(waiting, JSON.stringify(["shop", "blog"]));
    expect(await o.diskFull()).toMatchObject({ ok: false, kept: true });
    expect(startsOf(o.srv.appSupervisor, "shop")).toEqual([]);
    const stop = await o.callAsOwner("POST", "/api/apps/blog/stop");
    expect([
      stop.status,
      ((await stop.json()) as { state?: string }).state,
    ]).toEqual([200, "stopped"]);
    expect(await o.enable()).toMatchObject({ ok: true, ready: true });
    expect(o.state("shop")).toBe("running");
    expect(startsOf(o.hers.supervisor!, "blog")).toEqual([]);
    // Her runner connects again: the pass that takes the lock's list.
    expect(await connectMemberHost(o.alice)).toBe(true);
    expect([
      existsSync(waiting),
      o.state("shop"),
      startsOf(o.hers.supervisor!, "blog"),
    ]).toEqual([false, "running", []]);
  });

  // Task 53b98a7d: her files are on their way, so no runner can take the Stop.
  // MUTANT: a Stop that fails writes nothing (dies on the state).
  it("an owner stops her app while the enable runs: it arrives stopped, and a Start works", async () => {
    const o = await came(["shop", "blog"]);
    let during = 0;
    const answer = await o.enable(async () => {
      during = (await o.callAsOwner("POST", "/api/apps/shop/stop")).status;
    });
    expect(answer).toMatchObject({ ok: true, ready: true });
    expect(during).toBe(409);
    expect([o.state("shop") === "running", o.state("blog")]).toEqual([
      false,
      "running",
    ]);
    expect(appRegistry.get("shop")?.shouldRun).toBe(false);
    const start = await o.callAsOwner("POST", "/api/apps/shop/start");
    expect([start.status, o.state("shop")]).toEqual([200, "running"]);
  });

  // MUTANTS: the data set aside through her runner (dies on 204); nothing set
  // aside (dies on the folders: a new app of that name gets the old data).
  it("an owner deletes her app before the enable: its data is kept aside in her home, and the enable works", async () => {
    const o = await came(["shop", "blog"]);
    expect((await o.callAsOwner("DELETE", "/api/apps/shop")).status).toBe(204);
    expect(appRegistry.get("shop")).toBeNull();
    expect(readdirSync(o.data).sort()).toEqual([".retired", "blog"]);
    const retired = readdirSync(join(o.data, ".retired"));
    expect(retired).toEqual([expect.stringMatching(/^shop-\d+$/)]);
    expect(
      readFileSync(join(o.data, ".retired", retired[0]!, "db"), "utf8"),
    ).toBe("shop");
    expect(readdirSync(o.units)).toEqual([
      o.srv.appSupervisor.unitName("blog"),
    ]);
    expect(await o.enable()).toMatchObject({ ok: true, ready: true });
    expect([o.state("blog"), o.hers.supervisor!.installed.has("shop")]).toEqual(
      ["running", false],
    );
  });

  // The owner of a copy turned every app off (office-copy-pause.ts).
  it("in a copy of an office, the enable works too, and her app gets its files and stays stopped", async () => {
    const o = await came(["shop"], { copied: true, app: { shouldRun: false } });
    expect(await o.enable()).toMatchObject({ ok: true, ready: true });
    expect(startsOf(o.hers.supervisor!, "shop")).toEqual([]);
    expect(o.hers.supervisor!.unitFiles.has("shop")).toBe(true);
    const start = await o.callAsOwner("POST", "/api/apps/shop/start");
    expect([start.status, o.state("shop")]).toEqual([200, "running"]);
  });

  // After it she runs as the office user, and her data is gone with her home.
  // MUTANT: the note of the failed enable stays (dies on the office's calls:
  // her app starts at once as the office user).
  it("an owner gives up her moved home after an enable that failed: her app stays stopped, now and after a restart", async () => {
    const o = await came(["shop"]);
    expect(await o.diskFull()).toMatchObject({ ok: false, kept: true });
    // The enabling condition: the next enable starts it.
    expect(appRegistry.get("shop")).toMatchObject({ ranBeforeMove: true });
    const res = await handleMemberUserAdmin("/admin/member-user/disable", {
      member: o.alice,
      deleteMovedHome: true,
    });
    expect(await res.json()).toMatchObject({
      ok: true,
      movedHomeRemoved: true,
    });
    expect(memberOsUserState(o.alice).kind).toBe("none");
    server = await o.srv.restart();
    expect([
      appRegistry.get("shop")?.shouldRun,
      startsOf(o.srv.appSupervisor, "shop"),
      startsOf(server.appSupervisor, "shop"),
    ]).toEqual([false, [], []]);
  });
});

// Task 0e1af477. The stop of an app fails, so the switch fails and she keeps her
// OS user.
describe("a switch-off or an agent move that fails on an app's stop", () => {
  type Office = Awaited<ReturnType<typeof office>>;
  async function withApps(names: string[]) {
    const o = await office();
    for (const name of names) {
      const reg = await o.call("POST", "/api/apps", {
        name,
        command: "bun run serve.ts",
        memoryMb: 256,
        cpus: 0.5,
        cwd: "~",
      });
      expect(reg.status).toBe(201);
    }
    const supervisor = o.hers.supervisor!;
    // `fail` runs at each stop of the app `on`, before anything stops.
    const failOn = (on: string, fail: () => void) => {
      const teardown = supervisor.teardown;
      supervisor.teardown = (name) => {
        if (name === on) {
          supervisor.calls.push(`teardown:${name}`);
          fail();
        } else teardown(name);
      };
      return () => void (supervisor.teardown = teardown);
    };
    return { ...o, supervisor, failOn };
  }
  async function disable(
    o: Office,
    over: Parameters<typeof setMemberUserAdminDeps>[0] = {},
  ) {
    setMemberUserAdminDeps({
      support: { ok: true, shape: "installer" },
      ...over,
    });
    try {
      const res = await handleMemberUserAdmin("/admin/member-user/disable", {
        member: o.alice,
      });
      return (await res.json()) as { ok: boolean; reason?: string };
    } finally {
      setMemberUserAdminDeps(null);
    }
  }
  const endByItself = (sup: FakeAppSupervisor, name: string) =>
    sup.setRuntime(name, { state: "stopped", restartCount: 0 });
  const stateOf = (sup: FakeAppSupervisor, name: string) =>
    sup.states([name]).get(name)?.state;
  // Her runner stops while systemd has the stop of `on`.
  const runnerDies = (o: Awaited<ReturnType<typeof withApps>>, on: string) =>
    o.failOn(on, () => {
      endByItself(o.supervisor, on);
      forgetMemberHost(o.alice);
      throw new AppSupervisorError("member_os_user", "not ready");
    });

  // MUTANTS: the pass not run at the connect (dies on dies); the note only in
  // memory (dies there after the boot); the apps with no unit still started by
  // their run intent (dies on ended); the note kept after the put-back (dies
  // at the end: dies starts after it ended by itself).
  it.each([
    ["her runner connects again", false],
    ["the office starts again and then her runner connects", true],
  ] as const)(
    "runs again each app that ran, and no other, when %s",
    async (_when, boot) => {
      const o = await withApps(["a-ended", "a-off", "a-ran", "a-dies", "a-on"]);
      const { supervisor } = o;
      // Nobody stopped a-ended; a person stopped a-off.
      endByItself(supervisor, "a-ended");
      expect((await o.call("POST", "/api/apps/a-off/stop")).status).toBe(200);
      const heal = runnerDies(o, "a-dies");
      supervisor.calls.length = 0;
      const answer = await disable(o);
      expect(answer.ok).toBe(false);
      expect(answer.reason).toContain("a-dies");
      // It came as far as a-dies, and nothing could start.
      expect(supervisor.calls.filter((c) => c.startsWith("teardown:"))).toEqual(
        [
          "teardown:a-ended",
          "teardown:a-off",
          "teardown:a-ran",
          "teardown:a-dies",
        ],
      );
      expect([
        stateOf(supervisor, "a-ran"),
        stateOf(supervisor, "a-dies"),
      ]).not.toContain("running");
      expect(memberOsUserState(o.alice).kind).toBe("isolated");
      heal();
      if (boot) server = await o.srv.restart();
      supervisor.calls.length = 0;
      expect(await connectMemberHost(o.alice)).toBe(true);
      expect(
        ["a-ran", "a-dies", "a-on"].map((name) => stateOf(supervisor, name)),
      ).toEqual(["running", "running", "running"]);
      for (const name of ["a-ended", "a-off"]) {
        expect(stateOf(supervisor, name)).not.toBe("running");
        expect(startsOf(supervisor, name)).toEqual([]);
        // A Start finds its files.
        expect(supervisor.unitFiles.has(name)).toBe(true);
      }
      for (const name of ["a-ran", "a-dies"])
        expect(
          appTokens.matches(name, supervisor.tokenFiles.get(name) ?? ""),
        ).toBe(true);
      endByItself(supervisor, "a-dies");
      supervisor.calls.length = 0;
      expect(await connectMemberHost(o.alice)).toBe(true);
      expect(startsOf(supervisor, "a-dies")).toEqual([]);
    },
  );

  // Her runner answers, and a-halt waits behind a slow stop (one real pause of
  // the move, 1 s).
  // MUTANTS: the note written at each app's own turn, or the state from the
  // start of the move (each dies on a-halt); the failed app not put back (dies
  // on a-stuck).
  it("puts them back at once, and an app that a person stopped meanwhile stays stopped", async () => {
    const o = await withApps(["a-slow", "a-halt", "a-stuck"]);
    const { supervisor } = o;
    const slow = Promise.withResolvers<void>();
    let tries = 0;
    o.failOn("a-stuck", () => {
      throw new AppSupervisorError("supervisor_failed", "nope");
    });
    const teardown = supervisor.teardown;
    supervisor.teardown = (name) => {
      if (name === "a-slow" && ++tries === 1) {
        slow.resolve();
        throw new AppSupervisorError("supervisor_failed", APP_STILL_STOPPING);
      }
      teardown(name);
    };
    const answered = disable(o);
    await slow.promise;
    expect((await o.call("POST", "/api/apps/a-halt/stop")).status).toBe(200);
    supervisor.calls.length = 0;
    const answer = await answered;
    expect(answer.ok).toBe(false);
    expect(answer.reason).toContain("a-stuck");
    expect([
      stateOf(supervisor, "a-slow"),
      stateOf(supervisor, "a-stuck"),
    ]).toEqual(["running", "running"]);
    // Down, with the files that a Start needs.
    expect(supervisor.calls).toContain("teardown:a-halt");
    expect(startsOf(supervisor, "a-halt")).toEqual([]);
    expect(supervisor.unitFiles.has("a-halt")).toBe(true);
    expect(startsOf(supervisor, "a-stuck")).toEqual(["restart:a-stuck"]);
  });

  // The record says shouldRun already, so only the note is there to write.
  // MUTANT: the Start writes nothing when the run intent is the same (dies on
  // the last connect).
  it("a Start before the put-back works ends the wait for it", async () => {
    const o = await withApps(["a-stuck"]);
    const { supervisor } = o;
    const heal = o.failOn("a-stuck", () => {
      endByItself(supervisor, "a-stuck");
      supervisor.failAction = "systemd said no";
      throw new AppSupervisorError("supervisor_failed", "nope");
    });
    expect((await disable(o)).ok).toBe(false);
    heal();
    supervisor.failAction = null;
    // The enabling conditions: it is down and waits.
    expect(stateOf(supervisor, "a-stuck")).toBe("stopped");
    expect(appRegistry.get("a-stuck")).toMatchObject({
      shouldRun: true,
      ranBeforeMove: true,
    });
    expect((await o.call("POST", "/api/apps/a-stuck/start")).status).toBe(200);
    endByItself(supervisor, "a-stuck");
    supervisor.calls.length = 0;
    expect(await connectMemberHost(o.alice)).toBe(true);
    expect(startsOf(supervisor, "a-stuck")).toEqual([]);
  });

  // MUTANT: an app that may not run keeps its note (dies on the last connect).
  it("does not run an app when her pack gives no apps write any more, also after she gets it back", async () => {
    const o = await withApps(["a-dies"]);
    const { supervisor } = o;
    const heal = runnerDies(o, "a-dies");
    expect((await disable(o)).ok).toBe(false);
    heal();
    const setApps = (areas: { agents: "write" } | { apps: "write" }) =>
      expect(
        updateUserById(o.alice, { pack: { areas, agentCeiling: "office" } }).ok,
      ).toBe(true);
    setApps({ agents: "write" });
    supervisor.calls.length = 0;
    expect(await connectMemberHost(o.alice)).toBe(true);
    setApps({ apps: "write" });
    expect(await connectMemberHost(o.alice)).toBe(true);
    expect(startsOf(supervisor, "a-dies")).toEqual([]);
    expect(supervisor.unitFiles.has("a-dies")).toBe(true);
  });

  // MUTANT: the run intent seeded while the app waits (dies on the last state:
  // it reads as stopped, which removes the note).
  it("a put-back that fails is tried again at the next connect, also for a record with no run intent", async () => {
    const o = await withApps(["a-dies"]);
    const { supervisor } = o;
    const file = join(STATE_ROOT, "apps", "apps.json");
    const raw = JSON.parse(readFileSync(file, "utf8")) as {
      apps: { shouldRun?: boolean }[];
    };
    for (const app of raw.apps) delete app.shouldRun;
    writeFileSync(file, JSON.stringify(raw));
    const heal = runnerDies(o, "a-dies");
    expect((await disable(o)).ok).toBe(false);
    heal();
    supervisor.failAction = "systemd said no";
    supervisor.calls.length = 0;
    expect(await connectMemberHost(o.alice)).toBe(true);
    expect(supervisor.calls).toContain("restart:a-dies");
    expect(stateOf(supervisor, "a-dies")).toBe("stopped");
    supervisor.failAction = null;
    expect(await connectMemberHost(o.alice)).toBe(true);
    expect(stateOf(supervisor, "a-dies")).toBe("running");
  });

  // Task e0c9869b. The office keeps her as connected, so no connect comes: the
  // only news is the runner's answer (onMemberRunnerBack).
  describe("and her runner comes back with no new connect", () => {
    type WithApps = Awaited<ReturnType<typeof withApps>>;
    const gone = (o: WithApps) => {
      o.hers.runner!.hung = true;
      iso!.member.tellAnswers(false);
    };
    const back = (o: WithApps) => {
      o.hers.runner!.hung = false;
      iso!.member.tellAnswers(true);
    };
    // Her runner stops while systemd has the stop of `on`.
    const stopsAt = (o: WithApps, on: string) =>
      o.failOn(on, () => {
        endByItself(o.supervisor, on);
        gone(o);
        throw new AppSupervisorError("member_os_user", "not ready");
      });
    // A move that stops before the first app: what appsLeave throws for an app
    // that moves into its sandbox. The runner's answer comes just before.
    const refusedAtReturn =
      (o: WithApps, seen: (string | undefined)[]) => async () => {
        back(o);
        seen.push(stateOf(o.supervisor, "a-ran"));
        throw new Error("it moves into or out of its sandbox; try again");
      };
    // Her agent goes to the office owner, who has no OS user of their own.
    const moveAgent = async (o: WithApps) => {
      const res = await o.callAsOwner(
        "PUT",
        `/api/agents/${o.agentId}/manager`,
        { userId: o.morgan },
      );
      return {
        status: res.status,
        code: ((await res.json()) as { error?: { code?: string } }).error?.code,
      };
    };

    const MOVES = [
      [
        "a switch-off",
        async (o: WithApps) => {
          const answer = await disable(o);
          expect(answer.ok).toBe(false);
          expect(answer.reason).toContain("a-dies");
        },
        async (o: WithApps, seen: (string | undefined)[]) => {
          const answer = await disable(o, {
            appsLeave: refusedAtReturn(o, seen),
          });
          expect(answer.ok).toBe(false);
          expect(answer.reason).toContain("sandbox");
        },
      ],
      [
        "an agent move",
        async (o: WithApps) => {
          expect(await moveAgent(o)).toEqual({
            status: 500,
            code: "host_move_failed",
          });
        },
        async (o: WithApps, seen: (string | undefined)[]) => {
          setAgentHostMoveDeps({ appsLeave: refusedAtReturn(o, seen) });
          expect(await moveAgent(o)).toEqual({
            status: 500,
            code: "host_move_failed",
          });
        },
      ],
    ] as const;

    // MUTANTS: no listener for the return (dies on the states of a-ran and
    // a-dies); the pass starts each app with a note, not each that ran (dies on
    // a-ended).
    it.each(MOVES)(
      "after %s: each app that ran runs again, and no other",
      async (_what, fails) => {
        const o = await withApps(["a-ended", "a-off", "a-ran", "a-dies"]);
        const { supervisor } = o;
        endByItself(supervisor, "a-ended");
        expect((await o.call("POST", "/api/apps/a-off/stop")).status).toBe(200);
        const heal = stopsAt(o, "a-dies");
        supervisor.calls.length = 0;
        await fails(o);
        heal();
        // The move took a-ran down, and nothing could start.
        expect(supervisor.calls).toContain("teardown:a-ran");
        for (const name of ["a-ran", "a-dies"])
          expect([
            name,
            stateOf(supervisor, name),
            appRegistry.get(name)?.ranBeforeMove,
          ]).toEqual([name, expect.not.stringMatching(/^running$/), true]);
        expect(memberOsUserState(o.alice).kind).toBe("isolated");

        supervisor.calls.length = 0;
        back(o);
        expect(
          ["a-ran", "a-dies"].map((name) => [
            stateOf(supervisor, name),
            appTokens.matches(name, supervisor.tokenFiles.get(name) ?? ""),
          ]),
        ).toEqual([
          ["running", true],
          ["running", true],
        ]);
        for (const name of ["a-ended", "a-off"]) {
          expect(startsOf(supervisor, name)).toEqual([]);
          expect(supervisor.unitFiles.has(name)).toBe(true);
        }
      },
    );

    // The answer of the runner can be some seconds late, so the next move can
    // run by then. That move owns the apps, and it ends with none of them
    // stopped or started.
    // MUTANTS: no pass at the end of the call (dies on the last states); the
    // return's pass also for an app of a move that runs (dies on seen).
    it.each(MOVES)(
      "while the next try of %s runs: at the end of that try",
      async (_what, fails, refused) => {
        const o = await withApps(["a-ran", "a-dies"]);
        const heal = stopsAt(o, "a-dies");
        await fails(o);
        heal();
        // It answers already, and the office has not heard it.
        o.hers.runner!.hung = false;
        const seen: (string | undefined)[] = [];
        await refused(o, seen);
        expect(seen).toEqual([expect.not.stringMatching(/^running$/)]);
        expect(
          ["a-ran", "a-dies"].map((name) => stateOf(o.supervisor, name)),
        ).toEqual(["running", "running"]);
      },
    );

    // MUTANT: neither lock check of the pass (dies on the starts).
    it("starts nothing while the office is locked", async () => {
      const o = await withApps(["a-ran", "a-dies"]);
      const { supervisor } = o;
      const heal = stopsAt(o, "a-dies");
      expect((await disable(o)).ok).toBe(false);
      heal();
      supervisor.calls.length = 0;
      lockOfficeNow();
      back(o);
      expect([
        startsOf(supervisor, "a-ran"),
        startsOf(supervisor, "a-dies"),
        appRegistry.get("a-ran")?.ranBeforeMove,
      ]).toEqual([[], [], true]);
      // Only the lock held it.
      resetOfficeLockGate();
      gone(o);
      back(o);
      expect(stateOf(supervisor, "a-ran")).toBe("running");
    });

    // MUTANTS: the return leaves the 60 s wait of her apps (dies on the last
    // Start); the pass also with no app that waits for it (dies on the calls).
    it("a Start works at once after it, and nothing else touches apps that no move stopped", async () => {
      const o = await withApps(["a-rest"]);
      const { supervisor } = o;
      expect((await o.call("POST", "/api/apps/a-rest/stop")).status).toBe(200);
      const start = async () =>
        (await o.call("POST", "/api/apps/a-rest/start")).status;
      // systemctl goes through her runner, as in production.
      const startUnit = supervisor.start;
      supervisor.start = (name) => {
        o.hers.host!.run(["systemctl", "--user", "show-environment"]);
        startUnit(name);
      };
      gone(o);
      // The failed call begins the wait.
      expect(await start()).toBe(409);
      o.hers.runner!.hung = false;
      expect(await start()).toBe(409);
      supervisor.calls.length = 0;
      back(o);
      expect(supervisor.calls).toEqual([]);
      expect(await start()).toBe(200);
      expect(stateOf(supervisor, "a-rest")).toBe("running");
    });
  });
});

// Task 53b98a7d. Her supervisor is the real one here, on the fake systemd of
// her runner: a stop of a unit that is not there fails, as in production.
describe("a Stop while a move of her agent has the app down", () => {
  const A = "a-stop";
  const B = "b-goes-on";
  type Fault = (
    request: Parameters<SyncCall>[0],
  ) => ReturnType<SyncCall> | undefined;
  async function running() {
    let fault: Fault = () => undefined;
    const o = await office((runner) => (request, input, bound) => {
      const answer = fault(request);
      return answer === undefined ? runner.call(request, input, bound) : answer;
    });
    for (const name of [A, B])
      expect(
        (
          await o.call("POST", "/api/apps", {
            name,
            command: "bun run serve.ts",
            memoryMb: 256,
            cpus: 0.5,
            cwd: "~",
          })
        ).status,
      ).toBe(201);
    const runner = o.hers.runner!;
    const unitOf = (name: string) => o.hers.unitName!(name);
    const runs = (name: string) => runner.units.get(unitOf(name)) === "active";
    const hasUnit = (name: string) =>
      runner.appFiles(name).some((path) => path.endsWith(unitOf(name)));
    expect([runs(A), runs(B)]).toEqual([true, true]);
    const press = async (verb: "start" | "stop", name: string) =>
      (await o.call("POST", `/api/apps/${name}/${verb}`)).status;
    // The move to the office owner fails; `during` runs when both apps are down.
    const moveFails = async (during: () => Promise<void> = async () => {}) => {
      setAgentHostMoveDeps({
        planOut: () => ({}) as never,
        transferOut: async () => {
          await during();
          throw new Error("the disk is full");
        },
      });
      const res = await o.callAsOwner(
        "PUT",
        `/api/agents/${o.agentId}/manager`,
        { userId: o.morgan },
      );
      expect(res.status).toBe(500);
      setAgentHostMoveDeps(null);
    };
    // Her runner goes away and comes back.
    const gone = () => {
      runner.hung = true;
      iso!.member.tellAnswers(false);
    };
    const back = () => {
      runner.hung = false;
      iso!.member.tellAnswers(true);
    };
    const jobsOf = (name: string) =>
      runner.requests.flatMap((r) =>
        r.op === "spawn" && r.argv.includes(unitOf(name))
          ? r.argv.filter((arg) => ["start", "restart"].includes(arg))
          : [],
      );
    return {
      ...o,
      runner,
      unitOf,
      runs,
      hasUnit,
      press,
      moveFails,
      gone,
      back,
      jobsOf,
      setFault: (next: Fault) => void (fault = next),
    };
  }
  // No note, and the record of a person's Stop.
  const isOff = (name: string) => {
    const app = appRegistry.get(name);
    expect([app?.shouldRun, app?.ranBeforeMove]).toEqual([false, undefined]);
  };

  // MUTANT: a stop of a missing unit throws (dies on the answer).
  it("works, and the app is off after the move; a Start then works", async () => {
    const o = await running();
    let answer = 0;
    let down: boolean[] = [];
    await o.moveFails(async () => {
      down = [o.hasUnit(A), appRegistry.get(A)?.ranBeforeMove === true];
      answer = await o.press("stop", A);
    });
    // The enabling condition: no unit, and the note that starts it again.
    expect(down).toEqual([false, true]);
    expect(answer).toBe(200);
    expect([o.runs(A), o.runs(B)]).toEqual([false, true]);
    isOff(A);
    expect(await connectMemberHost(o.alice)).toBe(true);
    expect(o.runs(A)).toBe(false);
    expect([await o.press("start", A), o.runs(A)]).toEqual([200, true]);
  });

  // MUTANT: as above (dies on the answer).
  it("works also after the app could not be installed again, and no later pass starts it", async () => {
    const o = await running();
    o.setFault((request) =>
      request.op === "fs" &&
      request.call === "writeText" &&
      request.path.endsWith(o.unitOf(A))
        ? {
            control: { type: "error", code: "EIO", message: "EIO" },
            stdout: Buffer.alloc(0),
            stderr: Buffer.alloc(0),
          }
        : undefined,
    );
    await o.moveFails();
    // The enabling condition: no unit, and the app waits for a later pass.
    expect([o.hasUnit(A), appRegistry.get(A)?.ranBeforeMove]).toEqual([
      false,
      true,
    ]);
    expect(await o.press("stop", A)).toBe(200);
    isOff(A);
    o.setFault(() => undefined);
    expect(await connectMemberHost(o.alice)).toBe(true);
    expect([o.runs(A), o.runs(B)]).toEqual([false, true]);
    expect([await o.press("start", A), o.runs(A)]).toEqual([200, true]);
  });

  // Her runner stops with the stop of A on the way, so A's process goes on, and
  // B is down. A person then stops both.
  // MUTANTS: a Stop that fails writes nothing (dies on the records); the
  // put-back leaves the old process (dies on A's last state); it starts an app
  // whose note says that it did not run (dies on B's).
  it.each([
    ["when her runner is back", false],
    ["when the office started again in between", true],
  ] as const)(
    "that her silent runner does not take: both are off %s",
    async (_when, boot) => {
      const o = await running();
      // B's teardown comes first.
      const order = [B, A];
      const list = appRegistry.list;
      appRegistry.list = () =>
        list
          .call(appRegistry)
          .sort((x, y) => order.indexOf(x.name) - order.indexOf(y.name));
      try {
        o.setFault((request) => {
          if (
            request.op === "spawn" &&
            request.argv.includes("stop") &&
            request.argv.includes(o.unitOf(A))
          )
            o.gone();
          return undefined;
        });
        await o.moveFails();
      } finally {
        appRegistry.list = list;
      }
      o.setFault(() => undefined);
      // The enabling conditions.
      expect([o.runs(A), o.hasUnit(B)]).toEqual([true, false]);
      for (const name of [A, B]) {
        expect(appRegistry.get(name)?.ranBeforeMove).toBe(true);
        expect(await o.press("stop", name)).toBe(409);
        expect(appRegistry.get(name)).toMatchObject({
          shouldRun: false,
          ranBeforeMove: false,
        });
      }
      o.runner.requests.length = 0;
      o.runner.hung = false;
      if (boot) {
        server = await o.srv.restart();
        expect(await connectMemberHost(o.alice)).toBe(true);
      } else o.back();
      expect([o.runs(A), o.runs(B)]).toEqual([false, false]);
      expect([o.jobsOf(A), o.jobsOf(B)]).toEqual([[], []]);
      // The files that a Start needs.
      expect([o.hasUnit(A), o.hasUnit(B)]).toEqual([true, true]);
      isOff(A);
      isOff(B);
    },
  );

  // No move has the app down, so nothing starts it later: the answer says that
  // it did not stop, and the record stays true. Green before the task.
  // MUTANT: each Stop that fails writes the record (dies on the record).
  it("that fails with no move changes nothing", async () => {
    const o = await running();
    o.gone();
    expect(await o.press("stop", A)).toBe(409);
    expect(appRegistry.get(A)).toMatchObject({ shouldRun: true });
    expect(appRegistry.get(A)).not.toHaveProperty("ranBeforeMove");
    o.back();
    expect(o.runs(A)).toBe(true);
  });
});

// Later files in the same bun process: none of this file's members or their
// files on disk (task 3a93528c).
afterAll(() => resetStateRoot(STATE_ROOT));
