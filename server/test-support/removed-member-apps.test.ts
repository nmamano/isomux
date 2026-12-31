// A removed member's apps that no live agent of theirs made (task cfcb76f8):
// an app of an agent killed before, and an app the member registered in the
// browser. They pass to the heir stopped, as schedules and webhooks pass off;
// a restore moves back those the heir still owns. An app whose owner has no
// user record does not run: a start is refused and the boot stops it.
// The rest of the removal and restore is in routes-removed-members.test.ts.
import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { startTestServer, type TestServer } from "./harness.ts";
import { getUserByName } from "../users.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { addEnabledBit } from "./fake-app-supervisor.ts";
import { appRegistry } from "../app-registry.ts";
import { reopenMember } from "../member-removal.ts";
import { createSecretStore } from "../secret-store.ts";
import type {
  MemberRestoreRes,
  RemovedMemberWire,
} from "../../shared/contract-shapes.ts";
import type { AgentInfo } from "../../shared/types.ts";

let server: TestServer | null = null;
const restores: (() => void)[] = [];
afterEach(async () => {
  try {
    await server?.stop();
  } finally {
    server = null;
    for (const restore of restores.splice(0)) restore();
  }
});

interface Res {
  status: number;
  body: unknown;
}
async function api(
  srv: TestServer,
  path: string,
  init: {
    method?: string;
    body?: unknown;
    rawSessionId?: string;
    bearer?: string;
  } = {},
): Promise<Res> {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  if (init.bearer) headers["Authorization"] = `Bearer ${init.bearer}`;
  const res = await srv.http(path, {
    method: init.method ?? "GET",
    headers,
    rawSessionId: init.rawSessionId,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

const errCode = (r: Res) =>
  (r.body as { error?: { code?: string } })?.error?.code;

const idOf = (name: string): string => {
  const user = getUserByName(name);
  if (!user) throw new Error(`no member ${name}`);
  return user.id;
};

async function spawn(
  srv: TestServer,
  name: string,
  manager: string,
): Promise<AgentInfo> {
  const info = await srv.agentManager.spawn(
    name,
    srv.workDir,
    "default",
    undefined,
    undefined,
    srv.agentManager.getRooms()[0].id,
    undefined,
    undefined,
    undefined,
    manager,
    "codex",
  );
  if (!info) throw new Error(`spawn ${name} returned null`);
  return info;
}

// Registers app `name` with the given caller: a browser session or an
// agent's token.
async function register(
  srv: TestServer,
  name: string,
  as: { rawSessionId: string } | { bearer: string },
): Promise<void> {
  const r = await api(srv, "/api/apps", {
    method: "POST",
    ...as,
    body: {
      name,
      command: "bun run serve.ts",
      memoryMb: 256,
      cpus: 0.5,
      cwd: srv.workDir,
    },
  });
  expect({ name, status: r.status }).toEqual({ name, status: 201 });
}

const stateOf = (srv: TestServer, name: string) =>
  srv.appSupervisor.states([name]).get(name)?.state;

const ownerOf = (name: string) => {
  const app = appRegistry.get(name);
  return app ? { userId: app.userId, username: app.username } : null;
};

async function removeMember(
  srv: TestServer,
  name: string,
  rawSessionId: string,
): Promise<void> {
  const r = await api(srv, `/api/users/${name}`, {
    method: "DELETE",
    rawSessionId,
  });
  expect(r.status).toBe(204);
}

async function restore(
  srv: TestServer,
  id: string,
  rawSessionId: string,
  body: unknown = {},
): Promise<MemberRestoreRes> {
  const r = await api(srv, `/api/removed-members/${id}/restore`, {
    method: "POST",
    rawSessionId,
    body,
  });
  expect(r.status).toBe(200);
  return r.body as MemberRestoreRes;
}

async function listRemoved(
  srv: TestServer,
  rawSessionId: string,
): Promise<RemovedMemberWire[]> {
  const r = await api(srv, "/api/removed-members", { rawSessionId });
  expect(r.status).toBe(200);
  return (r.body as { members: RemovedMemberWire[] }).members;
}

const start = (srv: TestServer, name: string, rawSessionId: string) =>
  api(srv, `/api/apps/${name}/start`, {
    method: "POST",
    rawSessionId,
    body: {},
  });

describe("removing a member: their apps", () => {
  it("an app of a killed agent and a browser app pass to the heir stopped; an app of a live agent passes running; the heir's own app is untouched", async () => {
    const srv = (server = await startTestServer());
    const owner = await srv.seedOwner("Morgan");
    const mia = await srv.seedMember("Mia");
    const morganId = idOf("Morgan");
    const enabled = addEnabledBit(srv.appSupervisor);
    const live = await spawn(srv, "LiveMaker", "Mia");
    const gone = await spawn(srv, "GoneMaker", "Mia");
    await register(srv, "live-app", { bearer: getAgentTokenRaw(live.id)! });
    await register(srv, "killed-app", { bearer: getAgentTokenRaw(gone.id)! });
    await register(srv, "browser-app", { rawSessionId: mia.rawSessionId });
    await register(srv, "morgan-app", { rawSessionId: owner.rawSessionId });
    // Mia stopped this one under a release that left its unit enabled.
    await register(srv, "rest-app", { rawSessionId: mia.rawSessionId });
    const rested = await api(srv, "/api/apps/rest-app/stop", {
      method: "POST",
      rawSessionId: mia.rawSessionId,
      body: {},
    });
    expect(rested.status).toBe(200);
    enabled.add("rest-app");
    await srv.agentManager.kill(gone.id);
    // The condition: every other app runs, and the three are Mia's.
    for (const name of ["live-app", "killed-app", "browser-app", "morgan-app"])
      expect({ name, state: stateOf(srv, name) }).toEqual({
        name,
        state: "running",
      });
    expect(ownerOf("killed-app")?.userId).toBe(idOf("Mia"));
    expect(ownerOf("browser-app")?.userId).toBe(idOf("Mia"));
    const calls = srv.appSupervisor.calls;
    const mark = calls.length;

    await removeMember(srv, "Mia", owner.rawSessionId);

    const heir = { userId: morganId, username: "Morgan" };
    expect({
      live: { owner: ownerOf("live-app"), state: stateOf(srv, "live-app") },
      killed: {
        owner: ownerOf("killed-app"),
        state: stateOf(srv, "killed-app"),
      },
      browser: {
        owner: ownerOf("browser-app"),
        state: stateOf(srv, "browser-app"),
      },
      morgan: {
        owner: ownerOf("morgan-app"),
        state: stateOf(srv, "morgan-app"),
      },
    }).toEqual({
      live: { owner: heir, state: "running" },
      killed: { owner: heir, state: "stopped" },
      browser: { owner: heir, state: "stopped" },
      morgan: { owner: heir, state: "running" },
    });
    const stops = calls.slice(mark).filter((c) => c.startsWith("stop:"));
    expect(stops.sort()).toEqual(["stop:browser-app", "stop:killed-app"]);
    // The heir did not ask for the stopped ones to run: a restore onto a new
    // box does not start them (task e921f24d). The live agent's app still
    // runs, and keeps its run intent.
    expect({
      live: appRegistry.get("live-app")?.shouldRun,
      killed: appRegistry.get("killed-app")?.shouldRun,
      browser: appRegistry.get("browser-app")?.shouldRun,
    }).toEqual({ live: true, killed: false, browser: false });
    // Nor does a reboot of this box (task 2eccccac). MUTANTS: the unit left
    // enabled (dies on killed-app and browser-app); disabled only when the
    // record still says run (dies on rest-app).
    expect([...enabled].sort()).toEqual(["live-app", "morgan-app"]);
    expect(ownerOf("rest-app")).toEqual(heir);
    // Removed members counts the three apps that passed without an agent.
    const [entry] = await listRemoved(srv, owner.rawSessionId);
    expect(entry.passed.apps).toBe(3);
    // The heir can start a passed app.
    expect((await start(srv, "browser-app", owner.rawSessionId)).status).toBe(
      200,
    );
    expect(stateOf(srv, "browser-app")).toBe("running");
  });

  it("an app whose pass throws ends stopped and refused, and the next app still passes", async () => {
    const srv = (server = await startTestServer());
    const owner = await srv.seedOwner("Morgan");
    const mia = await srv.seedMember("Mia");
    const miaId = idOf("Mia");
    await register(srv, "a-app", { rawSessionId: mia.rawSessionId });
    await register(srv, "b-app", { rawSessionId: mia.rawSessionId });
    // The first stop of a-app throws, once.
    const fake = srv.appSupervisor;
    const realStop = fake.stop.bind(fake);
    let thrown = 0;
    fake.stop = (name: string) => {
      if (name === "a-app" && thrown === 0) {
        thrown++;
        throw new Error("fake stop failure");
      }
      realStop(name);
    };
    restores.push(() => {
      fake.stop = realStop;
    });

    await removeMember(srv, "Mia", owner.rawSessionId);

    // The condition: the pass of a-app threw.
    expect(thrown).toBe(1);
    expect({
      a: { owner: ownerOf("a-app")?.userId, state: stateOf(srv, "a-app") },
      b: { owner: ownerOf("b-app")?.userId, state: stateOf(srv, "b-app") },
    }).toEqual({
      // The pass of a-app did not happen: it keeps the removed id, and the
      // stop after the record went ended it.
      a: { owner: miaId, state: "stopped" },
      b: { owner: idOf("Morgan"), state: "stopped" },
    });
    const refused = await start(srv, "a-app", owner.rawSessionId);
    expect({ status: refused.status, code: errCode(refused) }).toEqual({
      status: 409,
      code: "owner_gone",
    });
    expect(stateOf(srv, "a-app")).toBe("stopped");
  });
});

describe("restoring a member: their apps", () => {
  it("moves back the apps the heir still owns, as they are now, without the heir's grants; a same-name app made again stays", async () => {
    const srv = (server = await startTestServer());
    const owner = await srv.seedOwner("Morgan");
    const mia = await srv.seedMember("Mia");
    const miaId = idOf("Mia");
    const morganId = idOf("Morgan");
    const gone = await spawn(srv, "GoneMaker", "Mia");
    await register(srv, "kept-app", { rawSessionId: mia.rawSessionId });
    await register(srv, "killed-app", { bearer: getAgentTokenRaw(gone.id)! });
    await register(srv, "again-app", { rawSessionId: mia.rawSessionId });
    await srv.agentManager.kill(gone.id);
    await removeMember(srv, "Mia", owner.rawSessionId);
    expect(ownerOf("kept-app")?.userId).toBe(morganId);

    // In the 30 days the heir starts kept-app and gives it a secret of his,
    // and deletes again-app and registers a new one with its name.
    expect((await start(srv, "kept-app", owner.rawSessionId)).status).toBe(200);
    const grant = await api(srv, "/api/users/Morgan/secrets", {
      method: "POST",
      rawSessionId: owner.rawSessionId,
      body: {
        name: "MORGAN_KEY",
        value: "fake-morgan-value-cfcb-0001",
        hosts: [],
        form: { kind: "authorization" },
        apps: ["kept-app"],
      },
    });
    expect(grant.status).toBe(201);
    const grantsOfMorgan = () =>
      createSecretStore(srv.stateRoot)
        .readForProxy({ kind: "user", userId: morganId })
        .flatMap((s) => (s.apps ?? []).map((a) => a.name));
    expect(grantsOfMorgan()).toEqual(["kept-app"]);
    const oldAgain = appRegistry.get("again-app")!.createdAt;
    expect(
      (
        await api(srv, "/api/apps/again-app", {
          method: "DELETE",
          rawSessionId: owner.rawSessionId,
        })
      ).status,
    ).toBeLessThan(300);
    await Bun.sleep(2);
    await register(srv, "again-app", { rawSessionId: owner.rawSessionId });
    expect(appRegistry.get("again-app")!.createdAt).not.toBe(oldAgain);
    const calls = srv.appSupervisor.calls;
    const mark = calls.length;

    const res = await restore(srv, miaId, owner.rawSessionId);

    expect({
      movedBack: [...res.movedBack.appNames].sort(),
      stayed: res.stayed.appNames,
    }).toEqual({
      movedBack: ["kept-app", "killed-app"],
      stayed: ["again-app"],
    });
    const member = { userId: miaId, username: "Mia" };
    expect({
      kept: { owner: ownerOf("kept-app"), state: stateOf(srv, "kept-app") },
      killed: {
        owner: ownerOf("killed-app"),
        state: stateOf(srv, "killed-app"),
      },
      again: ownerOf("again-app"),
    }).toEqual({
      // As it is now: the heir started it, and no restore stops it.
      kept: { owner: member, state: "running" },
      killed: { owner: member, state: "stopped" },
      again: { userId: morganId, username: "Morgan" },
    });
    expect(calls.slice(mark)).not.toContain("start:killed-app");
    expect(calls.slice(mark)).not.toContain("stop:kept-app");
    // The heir's secret no longer names the app that left him.
    expect(grantsOfMorgan()).toEqual([]);
  });

  it("an app that came back with its revived agent counts as moved back", async () => {
    const srv = (server = await startTestServer());
    const owner = await srv.seedOwner("Morgan");
    await srv.seedMember("Mia");
    const miaId = idOf("Mia");
    const gone = await spawn(srv, "GoneMaker", "Mia");
    await register(srv, "revived-app", { bearer: getAgentTokenRaw(gone.id)! });
    await srv.agentManager.kill(gone.id);
    await removeMember(srv, "Mia", owner.rawSessionId);
    // The heir revives the agent: it is his, live, with its app.
    const back = await srv.agentManager.revive(
      gone.id,
      srv.agentManager.getRooms()[0].id,
    );
    expect(back.ok).toBe(true);
    expect(srv.agentManager.getAgent(gone.id)?.userId).toBe(idOf("Morgan"));

    const res = await restore(srv, miaId, owner.rawSessionId);

    // The condition: the agent came back, and its app with it.
    expect(res.movedBack.agentIds).toEqual([gone.id]);
    expect(ownerOf("revived-app")?.userId).toBe(miaId);
    expect({
      movedBack: res.movedBack.appNames,
      stayed: res.stayed.appNames,
    }).toEqual({ movedBack: ["revived-app"], stayed: [] });
  });

  it("an app that comes back running stops when the restored member's pack has no apps write", async () => {
    const srv = (server = await startTestServer());
    const owner = await srv.seedOwner("Morgan");
    const mia = await srv.seedMember("Mia");
    const miaId = idOf("Mia");
    await register(srv, "kept-app", { rawSessionId: mia.rawSessionId });
    await removeMember(srv, "Mia", owner.rawSessionId);
    expect((await start(srv, "kept-app", owner.rawSessionId)).status).toBe(200);
    // A pack in the archived record: the restore brings it back.
    const file = join(srv.stateRoot, "removed-members.json");
    const index = JSON.parse(readFileSync(file, "utf8")) as Record<
      string,
      { user: Record<string, unknown> }
    >;
    index[miaId].user.pack = {
      areas: { agents: "read" },
      agentCeiling: "chat",
    };
    writeFileSync(file, JSON.stringify(index, null, 2));

    const res = await restore(srv, miaId, owner.rawSessionId);

    // The condition: the app came back to a member whose pack has no apps.
    expect(res.movedBack.appNames).toEqual(["kept-app"]);
    expect(getUserByName("Mia")?.pack).toBeDefined();
    expect(getUserByName("Mia")?.pack?.areas.apps).toBeUndefined();
    expect(stateOf(srv, "kept-app")).toBe("stopped");
  });

  it("with agents off, every passed app stays with the heir", async () => {
    const srv = (server = await startTestServer());
    const owner = await srv.seedOwner("Morgan");
    const mia = await srv.seedMember("Mia");
    const miaId = idOf("Mia");
    await register(srv, "kept-app", { rawSessionId: mia.rawSessionId });
    await removeMember(srv, "Mia", owner.rawSessionId);

    const res = await restore(srv, miaId, owner.rawSessionId, {
      agents: false,
    });

    expect({
      movedBack: res.movedBack.appNames,
      stayed: res.stayed.appNames,
    }).toEqual({ movedBack: [], stayed: ["kept-app"] });
    expect(ownerOf("kept-app")?.userId).toBe(idOf("Morgan"));
  });

  it("an entry written before apps passed restores, and the heir keeps the app", async () => {
    const srv = (server = await startTestServer());
    const owner = await srv.seedOwner("Morgan");
    const mia = await srv.seedMember("Mia");
    const miaId = idOf("Mia");
    await register(srv, "kept-app", { rawSessionId: mia.rawSessionId });
    await removeMember(srv, "Mia", owner.rawSessionId);
    const file = join(srv.stateRoot, "removed-members.json");
    const index = JSON.parse(readFileSync(file, "utf8")) as Record<
      string,
      { passed: Record<string, unknown> }
    >;
    // The condition: the entry named the app before the edit.
    expect(index[miaId].passed.apps).toHaveLength(1);
    delete index[miaId].passed.apps;
    writeFileSync(file, JSON.stringify(index, null, 2));
    const [entry] = await listRemoved(srv, owner.rawSessionId);
    expect(entry.passed.apps).toBe(0);

    const res = await restore(srv, miaId, owner.rawSessionId);

    expect({
      movedBack: res.movedBack.appNames,
      stayed: res.stayed.appNames,
    }).toEqual({ movedBack: [], stayed: [] });
    expect(ownerOf("kept-app")?.userId).toBe(idOf("Morgan"));
    expect(getUserByName("Mia")?.id).toBe(miaId);
  });
});

describe("an app registry that does not read", () => {
  it("blocks neither the removal nor the restore", async () => {
    const srv = (server = await startTestServer());
    const owner = await srv.seedOwner("Morgan");
    await srv.seedMember("Mia");
    const miaId = idOf("Mia");
    const agent = await spawn(srv, "Kept", "Mia");
    mkdirSync(join(srv.stateRoot, "apps"), { recursive: true });
    writeFileSync(join(srv.stateRoot, "apps", "apps.json"), "{oops");
    // The condition: the registry does not read.
    expect(() => appRegistry.list()).toThrow();

    await removeMember(srv, "Mia", owner.rawSessionId);
    expect(getUserByName("Mia")).toBeUndefined();
    expect(srv.agentManager.getAgent(agent.id)?.userId).toBe(idOf("Morgan"));

    const res = await restore(srv, miaId, owner.rawSessionId);
    expect(getUserByName("Mia")?.id).toBe(miaId);
    expect(res.movedBack.agentIds).toEqual([agent.id]);
  });
});

describe("an app whose owner has no user record", () => {
  // The state a removal before this task left: the app kept the removed id
  // and ran on.
  async function orphan(srv: TestServer, ownerSession: string) {
    const mia = await srv.seedMember("Mia");
    const miaId = idOf("Mia");
    await register(srv, "orphan-app", { rawSessionId: mia.rawSessionId });
    // The condition: while Mia is live, the owner can start it.
    srv.appSupervisor.stop("orphan-app");
    expect((await start(srv, "orphan-app", ownerSession)).status).toBe(200);
    await removeMember(srv, "Mia", ownerSession);
    // A record from before the removal closed the member (member-removal.ts).
    reopenMember(miaId);
    appRegistry.update("orphan-app", {
      owner: { userId: miaId, username: "Mia" },
    });
    srv.appSupervisor.start("orphan-app");
    expect(getUserByName("Mia")).toBeUndefined();
    expect(stateOf(srv, "orphan-app")).toBe("running");
    return miaId;
  }

  it("does not start or restart, and a restored owner's app starts again", async () => {
    const srv = (server = await startTestServer());
    const owner = await srv.seedOwner("Morgan");
    const miaId = await orphan(srv, owner.rawSessionId);
    srv.appSupervisor.stop("orphan-app");
    const calls = srv.appSupervisor.calls;
    const mark = calls.length;

    for (const verb of ["start", "restart"] as const) {
      const r = await api(srv, `/api/apps/orphan-app/${verb}`, {
        method: "POST",
        rawSessionId: owner.rawSessionId,
        body: {},
      });
      expect({ verb, status: r.status, code: errCode(r) }).toEqual({
        verb,
        status: 409,
        code: "owner_gone",
      });
    }
    expect(
      calls
        .slice(mark)
        .filter((c) => c === "start:orphan-app" || c === "restart:orphan-app"),
    ).toEqual([]);

    await restore(srv, miaId, owner.rawSessionId);
    expect(ownerOf("orphan-app")?.userId).toBe(miaId);
    expect((await start(srv, "orphan-app", owner.rawSessionId)).status).toBe(
      200,
    );
    expect(stateOf(srv, "orphan-app")).toBe("running");
  });

  it("stops at boot, and an owned app runs on", async () => {
    const srv = (server = await startTestServer());
    const owner = await srv.seedOwner("Morgan");
    await register(srv, "morgan-app", { rawSessionId: owner.rawSessionId });
    await orphan(srv, owner.rawSessionId);
    const calls = srv.appSupervisor.calls;
    const mark = calls.length;

    const again = (server = await srv.restart());

    expect(stateOf(again, "orphan-app")).toBe("stopped");
    expect(calls.slice(mark)).toContain("stop:orphan-app");
    expect(calls.slice(mark)).not.toContain("stop:morgan-app");
    expect(stateOf(again, "morgan-app")).toBe("running");
  });

  it("a users file that does not read at boot stops no app", async () => {
    const srv = (server = await startTestServer());
    const owner = await srv.seedOwner("Morgan");
    await register(srv, "morgan-app", { rawSessionId: owner.rawSessionId });
    const calls = srv.appSupervisor.calls;
    const file = join(srv.stateRoot, "users.json");
    writeFileSync(file, "{ not json");
    const mark = calls.length;

    const again = (server = await srv.restart());

    // The condition: the boot read no user.
    expect(getUserByName("Morgan")).toBeUndefined();
    expect(calls.slice(mark)).not.toContain("stop:morgan-app");
    expect(stateOf(again, "morgan-app")).toBe("running");
  });
});
