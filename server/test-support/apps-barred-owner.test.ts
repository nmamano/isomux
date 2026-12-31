// An app whose owner may not run apps (a pack with no apps write, or no
// member record) is started by no path of the office (task 009f2031): not by
// a boot pass, a runner's connect, a register that waited, an agent's move to
// another host, or a PATCH. The verbs themselves are in
// app-supervisor-router.test.ts; here each path runs through the real office,
// with the harness's fake supervisor.
//
// Each boot and connect has a control: the same faults on an app whose owner
// may run apps do restart it, so the passes under test did run.
import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { setAgentHostMoveDeps } from "../agent-host-move.ts";
import { appRegistry } from "../app-registry.ts";
import { appTokens } from "../app-tokens.ts";
import { mintAgentToken } from "../identity/tokens.ts";
import { createMemberAppHost } from "../member-app-host.ts";
import { connectMemberHost, forgetMemberHost } from "../member-hosts.ts";
import type { MemberMovePlan } from "../member-move.ts";
import { deleteUserById, getUserByName, updateUserById } from "../users.ts";
import type { AgentInfo } from "../../shared/types.ts";
import { anySandbox } from "./app-host-test-kit.ts";
import {
  createFakeAppSupervisor,
  type FakeAppSupervisor,
} from "./fake-app-supervisor.ts";
import { createFakeMemberRunner } from "./fake-member-runner.ts";
import {
  startTestServer,
  type SeededIdentity,
  type TestServer,
} from "./harness.ts";
import { isolateMember, type IsolatedMember } from "./member-host-fixture.ts";

let server: TestServer | null = null;
let iso: IsolatedMember | null = null;
afterEach(async () => {
  setAgentHostMoveDeps(null);
  await server?.stop();
  server = null;
  iso?.dispose();
  iso = null;
});

const NO_APPS = { areas: { logs: "read" }, agentCeiling: "office" } as const;
const WITH_APPS = { areas: { apps: "write" }, agentCeiling: "office" } as const;

type Auth = { rawSessionId: string } | { bearer: string };

async function call(
  srv: TestServer,
  method: string,
  path: string,
  auth: Auth,
  body: unknown = {},
) {
  const res = await srv.http(path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...("bearer" in auth ? { Authorization: `Bearer ${auth.bearer}` } : {}),
    },
    ...("rawSessionId" in auth ? { rawSessionId: auth.rawSessionId } : {}),
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => null)) as {
    error?: { code?: string };
  } | null;
  return { status: res.status, code: json?.error?.code };
}

const register = (srv: TestServer, auth: Auth, name: string, cwd: string) =>
  call(srv, "POST", "/api/apps", auth, {
    name,
    command: "bun run serve.ts",
    memoryMb: 256,
    cpus: 0.5,
    cwd,
  });

const setPack = (srv: TestServer, owner: SeededIdentity, pack: unknown) =>
  call(
    srv,
    "PUT",
    "/api/users/Max/access",
    { rawSessionId: owner.rawSessionId },
    { allowedRooms: [srv.agentManager.getRooms()[0]!.id], pack },
  );

const maxId = () => getUserByName("Max")!.id;
const stateIn = (sup: FakeAppSupervisor, name: string) =>
  sup.states([name]).get(name)?.state;
// Every call that starts a process of an app whose name begins with `prefix`.
const startsOf = (sup: FakeAppSupervisor, prefix: string) =>
  sup.calls.filter(
    (c) =>
      /^(?:install|reinstall|start|restart):/.test(c) &&
      c.split(":")[1]!.startsWith(prefix),
  );

// Max with their own OS user, on the fake runner and a supervisor of their own.
async function withOsUser() {
  const theirs = createFakeAppSupervisor();
  let runner: ReturnType<typeof createFakeMemberRunner> | null = null;
  const srv = (server = await startTestServer({
    startServer: {
      memberAppSupervisor: (userId, target) => {
        runner ??= createFakeMemberRunner(target);
        const host = createMemberAppHost({
          ...target,
          userId,
          memberName: "Max",
          call: runner.call,
        });
        return { host, supervisor: theirs };
      },
    },
  }));
  const owner = await srv.seedOwner("Morgan");
  const max = await srv.seedMember("Max");
  expect((await setPack(srv, owner, WITH_APPS)).status).toBe(200);
  iso = await isolateMember(maxId());
  const work = join(iso.member.host.home(), "site");
  mkdirSync(work, { recursive: true });
  return { srv, owner, max, theirs, work };
}

describe("the office start", () => {
  // MUTANTS: no sweep at the boot (dies: max-runs goes on). The starts have
  // two layers, the gate and the sweep or mayRun before it: without both,
  // this dies on max-boxed (the sandbox pass), max-runs (the token pass) and
  // max-failed (the secrets pass).
  it.each(["a pack with no apps", "no member record"] as const)(
    "starts no app of an owner with %s, and gives the sandboxed one its new unit",
    async (why) => {
      const first = (server = await startTestServer());
      const owner = await first.seedOwner("Morgan");
      const max = await first.seedMember("Max");
      const morganId = getUserByName("Morgan")!.id;
      const kinds = ["boxed", "runs", "failed"] as const;
      for (const [auth, who] of [
        [owner, "morgan"],
        [max, "max"],
      ] as const)
        for (const kind of kinds)
          expect(
            (await register(first, auth, `${who}-${kind}`, first.workDir))
              .status,
          ).toBe(201);
      for (const who of ["morgan", "max"])
        appRegistry.update(`${who}-boxed`, { isolated: true, public: true });
      const sup = first.appSupervisor;
      if (why === "no member record") {
        for (const kind of kinds) sup.stop(`max-${kind}`);
        deleteUserById(maxId());
      } else expect((await setPack(first, owner, NO_APPS)).status).toBe(200);
      // The enabling condition: the stop left the run mark.
      expect([
        stateIn(sup, "max-boxed"),
        appRegistry.get("max-boxed")?.shouldRun,
      ]).toEqual(["stopped", true]);

      // The box started every enabled unit; one app failed. An update
      // changed the sandbox settings, the token files are gone wrong, and the
      // failed app's unit has the old PATH.
      const old = new Set(["morgan-boxed", "max-boxed"]);
      for (const who of ["morgan", "max"]) {
        sup.setRuntime(`${who}-runs`, { state: "running", restartCount: 0 });
        sup.setRuntime(`${who}-failed`, { state: "failed", restartCount: 5 });
        sup.tokenFiles.set(`${who}-runs`, "stale");
        sup.unitsMissingRuntimePath.add(`${who}-failed`);
      }
      sup.unitIsolationCurrent = (app) => !old.has(app.name);
      const regenerate = sup.regenerateFiles.bind(sup);
      sup.regenerateFiles = (app) => {
        regenerate(app);
        old.delete(app.name);
      };
      // The boot makes its own sandbox host: replaced before the first pass.
      const readUnitFile = sup.readUnitFile.bind(sup);
      sup.readUnitFile = (name) => {
        anySandbox(first);
        return readUnitFile(name);
      };
      sup.calls.length = 0;
      const srv = (server = await first.restart());
      expect(srv.appSupervisor).toBe(sup);

      expect(startsOf(sup, "morgan-").sort()).toEqual([
        "restart:morgan-boxed",
        "restart:morgan-failed",
        "restart:morgan-runs",
      ]);
      expect(startsOf(sup, "max-")).toEqual([]);
      expect(stateIn(sup, "max-runs")).toBe("stopped");
      // Each repair was still made.
      expect([...old]).toEqual([]);
      expect(
        appTokens.matches("max-runs", sup.tokenFiles.get("max-runs") ?? ""),
      ).toBe(true);
      expect(sup.unitsMissingRuntimePath.size).toBe(0);
      expect(appRegistry.get("morgan-boxed")?.userId).toBe(morganId);

      if (why === "no member record") return;
      // The right comes back: a Start runs it.
      const auth = { rawSessionId: owner.rawSessionId };
      const start = () => call(srv, "POST", "/api/apps/max-boxed/start", auth);
      expect((await start()).code).toBe("owner_pack_no_apps");
      expect((await setPack(srv, owner, null)).status).toBe(200);
      expect((await start()).status).toBe(200);
      expect(stateIn(sup, "max-boxed")).toBe("running");
    },
  );
});

describe("a member's runner connects", () => {
  // MUTANTS: no sweep at the connect (dies: the app goes on); the sweep at
  // the end, with no gate (dies: the token pass restarts the app).
  it.each([
    ["may not run apps", NO_APPS, [], "stopped"],
    ["may run apps", WITH_APPS, ["restart:max-app"], "running"],
  ] as const)(
    "their app with a wrong token, when they %s",
    async (_name, pack, starts, end) => {
      const o = await withOsUser();
      const auth = { rawSessionId: o.max.rawSessionId };
      expect((await register(o.srv, auth, "max-app", o.work)).status).toBe(201);
      expect(stateIn(o.theirs, "max-app")).toBe("running");
      // The pack changed while the runner was away, so no stop reached it.
      expect(updateUserById(maxId(), { pack }).ok).toBe(true);
      o.theirs.tokenFiles.set("max-app", "stale");
      o.theirs.calls.length = 0;
      expect(await connectMemberHost(maxId())).toBe(true);
      expect(startsOf(o.theirs, "max-")).toEqual([...starts]);
      expect(stateIn(o.theirs, "max-app")).toBe(end);
      expect(
        appTokens.matches("max-app", o.theirs.tokenFiles.get("max-app") ?? ""),
      ).toBe(true);
    },
  );
});

describe("a register that waits for the folder check", () => {
  const losses = {
    "their pack": () =>
      expect(updateUserById(maxId(), { pack: NO_APPS }).ok).toBe(true),
    "their membership": () => expect(deleteUserById(maxId())).toBe(true),
  };
  // Runs `change` inside the folder check of the office's own host.
  const during = (srv: TestServer, change: () => void) => {
    const manager = srv.agentManager;
    const real = manager.validateCwd.bind(manager);
    let ran = 0;
    manager.validateCwd = (cwd) => {
      const found = real(cwd);
      ran++;
      change();
      return found;
    };
    return () => ran;
  };
  const nothing = (sup: FakeAppSupervisor, name: string) => {
    expect(appRegistry.get(name)).toBeNull();
    expect(sup.calls.filter((c) => c.endsWith(`:${name}`))).toEqual([]);
    expect(appTokens.names()).not.toContain(name);
  };

  // MUTANT: only an agent is asked again after the wait (dies on both rows
  // of the member).
  it.each([
    ["member", "their pack", 403],
    ["member", "their membership", 401],
    ["agent", "their pack", 403],
  ] as const)(
    "refuses a %s whose manager lost %s meanwhile, and leaves no app",
    async (who, loss, status) => {
      const srv = (server = await startTestServer());
      const owner = await srv.seedOwner("Morgan");
      const max = await srv.seedMember("Max");
      expect((await setPack(srv, owner, WITH_APPS)).status).toBe(200);
      let auth: Auth = { rawSessionId: max.rawSessionId };
      if (who === "agent") {
        const bot = await spawnFor(srv, "Max", srv.workDir);
        auth = { bearer: mintAgentToken(bot.id, maxId()) };
      }
      // The control: with the right, the same caller registers and it runs.
      expect((await register(srv, auth, "before", srv.workDir)).status).toBe(
        201,
      );
      expect(stateIn(srv.appSupervisor, "before")).toBe("running");
      const ran = during(srv, losses[loss]);
      const late = await register(srv, auth, "late", srv.workDir);
      expect([ran(), late.status]).toEqual([1, status]);
      nothing(srv.appSupervisor, "late");
    },
  );

  it("refuses a member with their own OS user, whose runner answers the check", async () => {
    const o = await withOsUser();
    const fs = iso!.member.host.fs;
    const real = fs.realpath.bind(fs);
    let ran = 0;
    fs.realpath = async (path) => {
      const found = await real(path);
      if (ran++ === 0) losses["their pack"]();
      return found;
    };
    const auth = { rawSessionId: o.max.rawSessionId };
    const late = await register(o.srv, auth, "late", o.work);
    expect(ran).toBeGreaterThan(0);
    expect(late.status).toBe(403);
    nothing(o.theirs, "late");
  });
});

async function spawnFor(
  srv: TestServer,
  manager: string,
  cwd: string,
): Promise<AgentInfo> {
  const made = await srv.agentManager.spawn(
    `Bot of ${manager}`,
    cwd,
    "default",
    undefined,
    undefined,
    srv.agentManager.getRooms()[0]!.id,
    undefined,
    undefined,
    undefined,
    manager,
    "claude",
    undefined,
    getUserByName(manager)!.id,
  );
  if (!made) throw new Error("the agent did not spawn");
  return made;
}

describe("an agent moves to a manager on another host", () => {
  // The files of the move are stand-ins; the apps' steps are the real ones.
  // MUTANT: the gate left out of install (dies: the move starts the app that
  // the change of its owner had just stopped).
  it.each([
    ["may not run apps", NO_APPS, "stopped"],
    ["may run apps", WITH_APPS, "running"],
  ] as const)(
    "its app that ran, when the new manager %s",
    async (_name, pack, end) => {
      const o = await withOsUser();
      const bot = await spawnFor(o.srv, "Morgan", o.srv.workDir);
      const token = mintAgentToken(bot.id, getUserByName("Morgan")!.id);
      const reg = await register(
        o.srv,
        { bearer: token },
        "bot-app",
        o.srv.workDir,
      );
      expect(reg.status).toBe(201);
      expect(stateIn(o.srv.appSupervisor, "bot-app")).toBe("running");
      expect((await setPack(o.srv, o.owner, pack)).status).toBe(200);
      setAgentHostMoveDeps({
        officeFolder: () => "fits",
        cwdProblem: async () => null,
        planIn: () => ({}) as MemberMovePlan,
        stageIn: async () => ({
          pins: [],
          left: [],
          undo: async () => {},
          done: async () => {},
          deleteOfficeCopies: () => {},
        }),
        applyPins: () => {},
        removeShareFiles: () => {},
      });
      const moved = await call(
        o.srv,
        "PUT",
        `/api/agents/${bot.id}/manager`,
        { rawSessionId: o.owner.rawSessionId },
        { userId: maxId() },
      );
      expect(moved).toEqual({ status: 200, code: undefined });
      // The app went with the agent, and its unit is on the new host.
      expect(appRegistry.get("bot-app")?.userId).toBe(maxId());
      expect(o.srv.appSupervisor.installed.has("bot-app")).toBe(false);
      expect(o.theirs.unitFiles.has("bot-app")).toBe(true);
      expect(stateIn(o.theirs, "bot-app") === "running").toBe(
        end === "running",
      );
      expect(startsOf(o.theirs, "bot-app").length).toBe(
        end === "running" ? 1 : 0,
      );
    },
  );
});

describe("the runner of an agent's new manager is away when the apps arrive", () => {
  // Task 0e1af477. The runner connects while the move still ends, and that
  // connect leaves the apps of a move alone.
  // MUTANTS: no put-back after the move (dies on the state); one before the
  // agent is released (the same: the app is still part of the move); a start
  // with no new token (dies on the token: no pass gave it one on this host).
  it("its app runs when the move has ended", async () => {
    const o = await withOsUser();
    const bot = await spawnFor(o.srv, "Morgan", o.srv.workDir);
    const token = mintAgentToken(bot.id, getUserByName("Morgan")!.id);
    const reg = await register(
      o.srv,
      { bearer: token },
      "bot-app",
      o.srv.workDir,
    );
    expect(reg.status).toBe(201);
    // What the end of the move saw: the app's starts before and after
    // the connect.
    const seen: { connected?: boolean; starts: number[] } = { starts: [] };
    setAgentHostMoveDeps({
      officeFolder: () => "fits",
      cwdProblem: async () => null,
      planIn: () => ({}) as MemberMovePlan,
      stageIn: async () => ({
        pins: [],
        left: [],
        undo: async () => {},
        // After the apps' arrival.
        done: async () => {
          seen.starts.push(startsOf(o.theirs, "bot-app").length);
          seen.connected = await connectMemberHost(maxId());
          seen.starts.push(startsOf(o.theirs, "bot-app").length);
        },
        deleteOfficeCopies: () => {},
      }),
      // After the last step that needs the runner.
      applyPins: () => forgetMemberHost(maxId()),
      removeShareFiles: () => {},
    });
    const moved = await call(
      o.srv,
      "PUT",
      `/api/agents/${bot.id}/manager`,
      { rawSessionId: o.owner.rawSessionId },
      { userId: maxId() },
    );
    expect(moved).toEqual({ status: 200, code: undefined });
    expect(seen).toEqual({ connected: true, starts: [0, 0] });
    expect(appRegistry.get("bot-app")?.userId).toBe(maxId());
    expect(stateIn(o.theirs, "bot-app")).toBe("running");
    expect(
      appTokens.matches("bot-app", o.theirs.tokenFiles.get("bot-app") ?? ""),
    ).toBe(true);
    expect(appRegistry.get("bot-app")).not.toHaveProperty("ranBeforeMove");
  });
});

describe("a PATCH of an app whose owner may not run apps", () => {
  // MUTANT: the PATCH refused before the unit (dies on the limit: after the
  // right comes back, a Start would run the app with the old one).
  it("changes the record and the unit, and the app stays stopped", async () => {
    const srv = (server = await startTestServer());
    const owner = await srv.seedOwner("Morgan");
    const max = await srv.seedMember("Max");
    const sup = srv.appSupervisor;
    expect((await register(srv, max, "max-app", srv.workDir)).status).toBe(201);
    expect((await setPack(srv, owner, NO_APPS)).status).toBe(200);
    expect(stateIn(sup, "max-app")).toBe("stopped");
    sup.calls.length = 0;
    const auth = { rawSessionId: owner.rawSessionId };
    const patched = await call(srv, "PATCH", "/api/apps/max-app", auth, {
      memoryMb: 512,
    });
    expect(patched.status).toBe(200);
    expect([
      appRegistry.get("max-app")?.memoryMb,
      sup.installed.get("max-app")?.memoryMb,
    ]).toEqual([512, 512]);
    expect(startsOf(sup, "max-app")).toEqual([]);
    expect(stateIn(sup, "max-app")).toBe("stopped");
  });
});
