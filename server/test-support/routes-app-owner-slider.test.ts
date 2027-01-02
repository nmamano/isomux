// An app whose owner agent moves below Standard on the access slider (task
// 747764ec). The app has its owner agent's reach (task c0204eb6), so it gets
// no more than that agent at the agent's stop through what it inherits: the
// routes, the chosen target of /api/app/message, the data mark on the tasks
// it writes and the tasks it may change. Its own routes stay open at every
// stop, as for an app whose owner agent is gone.
//
// The first describe walks the whole route table with injected identities;
// the second runs a real office, where the production owner resolver
// (isomux-office.ts) reads the agent's live stop, a real slider move changes
// the app's next request, and the handler rules inside apps.sendMessage and
// the task routes decide. Zero LLM.

import { describe, it, expect, afterEach } from "bun:test";
import { startTestServer, type TestServer } from "./harness.ts";
import { mintAgentToken, resolveToken } from "../identity/tokens.ts";
import { getUserByName } from "../users.ts";
import {
  AGENT_ACCESS_STOPS,
  grantAt,
  type AgentAccess,
} from "../../shared/agent-access.ts";
import type { AgentInfo, TaskItem } from "../../shared/types.ts";
import type { GuardDeps } from "../identity/guards.ts";
import type { Identity } from "../identity/index.ts";
import { authorizeRoute } from "../routes/executor.ts";
import { API_ROUTES } from "../routes/table.ts";
import {
  appIdentityFromToken,
  type AppOwnerAgentResolver,
  type AppTokenStore,
} from "../app-tokens.ts";

// --- the whole table, at every stop -----------------------------------------

describe("the route table: an app reaches no more than its owner agent at the agent's stop", () => {
  // Every room reachable and every ownership lookup answering with the app's
  // owner, so a refusal comes from the stop and nothing else. The agent at
  // :id is either the owner itself or another agent at Standard; the pack
  // rule refuses an owner below Standard a write to the latter (fit.cedar),
  // so the walk compares that rule too.
  const deps = (ownerStop: AgentAccess): GuardDeps => ({
    hasRoomAccess: () => true,
    roomIdForAgent: () => "r1",
    userIdForUsername: () => "u-owner",
    cronjobCreatorUserId: () => "u-owner",
    cronjobCreatorAgentId: () => null,
    agentSpawnerAgentId: () => null,
    appOwnerUserId: () => "u-owner",
    webhookOwnerUserId: () => "u-owner",
    webhookCreatorAgentId: () => null,
    isOfficeOwnerUserId: () => true,
    agentManagerUserId: () => "u-owner",
    killedAgentManagerUserId: () => "u-owner",
    killedAgentLastRoomId: () => null,
    roomExists: () => false,
    cronRunVisibleTo: () => false,
    apiTokenHeardFrom: () => false,
    agentFitTarget: (agentId) =>
      agentId === "a-owner"
        ? { ...grantAt(ownerStop), roomId: "r1" }
        : { access: "standard", roomId: "r1" },
  });
  const paramsFor = (id: string) => ({
    id,
    name: "hello",
    username: "alice",
    roomId: "r1",
    sessionPrefix: "abc",
    cronjobId: "j1",
    runId: "run-1",
    taskId: "t1",
    scheduledId: "s1",
    askId: "k1",
    interactionId: "i1",
    logEntryId: "l1",
    messageId: "m1",
    tokenId: "tok1",
  });
  const body = { senderAgentId: "a-owner", roomId: "r1", role: "member" };
  const reach = (
    identity: Identity,
    id: string,
    ownerStop: AgentAccess,
  ): Set<string> =>
    new Set(
      API_ROUTES.filter(
        (r) =>
          r.auth.kind !== "public" &&
          authorizeRoute(r, identity, paramsFor(id), body, deps(ownerStop)) ===
            null,
      ).map((r) => r.opId),
    );
  const store = {
    lookup: () => ({ appName: "hello", userId: "u-owner" }),
  } as unknown as AppTokenStore;
  const ownerAt =
    (stop: AgentAccess): AppOwnerAgentResolver =>
    (agentId) =>
      agentId === "a-owner"
        ? {
            agentId,
            userId: "u-owner",
            access: stop,
          }
        : null;
  const appWith = (resolve: AppOwnerAgentResolver): Identity =>
    appIdentityFromToken(
      "raw",
      store,
      () => ({ userId: "u-owner", createdByAgentId: "a-owner" }),
      resolve,
    )!;
  // The owner agent's identity as auth builds it: the token the agent
  // manager mints at its stop.
  const agentAt = (stop: AgentAccess): Identity => {
    const identity = resolveToken(
      mintAgentToken("a-owner", "u-owner", grantAt(stop)),
    );
    if (!identity) throw new Error("the owner agent token does not resolve");
    return identity;
  };
  // The app's own routes, from the table's paths (not from the helper the
  // server decides with).
  const OWN = API_ROUTES.filter((r) => r.path.startsWith("/api/app/")).map(
    (r) => r.opId,
  );

  for (const stop of AGENT_ACCESS_STOPS)
    it(`an owner agent at ${stop}`, () => {
      const app = appWith(ownerAt(stop));
      // The enabling conditions: the resolver found the owner, and the
      // agent's token is at the stop.
      expect(app.ownerAgentId).toBe("a-owner");
      expect(agentAt(stop).agentAccess).toBe(stop);
      // The app with an unlimited owner of the same set (what the app gets
      // from the owner at all, pinned in routes-table-apps.test.ts), cut to what
      // the owner agent reaches at this stop, plus its own routes.
      const top: AgentAccess =
        stop === "privileged" ? "privileged" : "standard";
      for (const id of ["a-owner", "a-standard"]) {
        const full = reach(appWith(ownerAt(top)), id, top);
        const owner = reach(agentAt(stop), id, stop);
        const want = new Set([
          ...[...full].filter((op) => owner.has(op)),
          ...OWN,
        ]);
        expect({ id, reach: [...reach(app, id, stop)].sort() }).toEqual({
          id,
          reach: [...want].sort(),
        });
      }
    });

  // The stop is read when the token is resolved, on every request: a move
  // takes effect on the app's next call, in both directions.
  it("follows the owner agent's moves on the next request", () => {
    let stop: AgentAccess = "standard";
    const live: AppOwnerAgentResolver = (agentId) => ownerAt(stop)(agentId);
    const restart = API_ROUTES.find((r) => r.opId === "apps.restart")!;
    const allowed = (identity: Identity, at: AgentAccess) =>
      authorizeRoute(
        restart,
        identity,
        { name: "hello" },
        undefined,
        deps(at),
      ) === null;
    // The enabling condition: an owner at Office may not restart the app.
    expect(allowed(agentAt("office"), "office")).toBe(false);
    expect(allowed(appWith(live), stop)).toBe(true);
    stop = "office";
    expect(allowed(appWith(live), stop)).toBe(false);
    stop = "standard";
    expect(allowed(appWith(live), stop)).toBe(true);
  });
});

// --- a real office ----------------------------------------------------------

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

interface Res {
  status: number;
  body: unknown;
}

async function call(
  srv: TestServer,
  method: string,
  path: string,
  bearer: string,
  payload?: unknown,
): Promise<Res> {
  const res = await srv.http(path, {
    method,
    headers: {
      Authorization: `Bearer ${bearer}`,
      ...(payload !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
  });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

const errOf = (r: Res) =>
  (
    r.body as {
      // A refusal's detail is spread into the error (executor render).
      error?: { code?: string; area?: string };
    } | null
  )?.error;

// Claude: an engine that runs at every stop of the slider. Morgan manages
// every agent, as the app owner: an app has its owner agent's reach only when
// they share the manager.
async function spawn(srv: TestServer, name: string): Promise<AgentInfo> {
  const info = await srv.agentManager.spawn(
    name,
    srv.workDir,
    "default",
    undefined,
    undefined,
    srv.agentManager.getRooms()[0].id,
    undefined,
    "fake",
    "high",
    "Morgan",
    "claude",
    undefined,
    getUserByName("Morgan")!.id,
  );
  if (!info) throw new Error(`spawn ${name} returned null`);
  return info;
}

async function moveTo(
  srv: TestServer,
  agentId: string,
  access: AgentAccess,
): Promise<void> {
  const moved = await srv.agentManager.setAccess(agentId, { access });
  // The enabling condition of every row below: the move happened.
  expect(moved).toMatchObject({ access });
}

// An office, the owner agent, and an app it registered, with the app's REAL
// token from the environment file the (fake) supervisor wrote. agentToken is
// the owner agent's token at Standard (a move down re-mints it).
async function seed(srv: TestServer, appName: string) {
  await srv.seedOwner("Morgan");
  const owner = await spawn(srv, "AppBot");
  const agentToken = mintAgentToken(owner.id, getUserByName("Morgan")!.id);
  const reg = await call(srv, "POST", "/api/apps", agentToken, {
    name: appName,
    command: "bun run serve.ts",
    memoryMb: 256,
    cpus: 0.5,
    cwd: srv.workDir,
  });
  expect(reg.status).toBe(201);
  const appToken = srv.appSupervisor.tokenFiles.get(appName);
  if (!appToken) throw new Error(`no token file for ${appName}`);
  return { owner, agentToken, appToken };
}

const sendTo = (
  srv: TestServer,
  appToken: string,
  targetAgentId: string | undefined,
  text: string,
) =>
  call(srv, "POST", "/api/app/message", appToken, {
    text,
    ...(targetAgentId === undefined ? {} : { targetAgentId }),
  });

describe("over HTTP: an app whose owner agent moves below Standard", () => {
  it("loses the routes the owner agent loses, keeps the ones it keeps, and gets them back at Standard", async () => {
    const srv = await startTestServer();
    server = srv;
    const { owner, appToken } = await seed(srv, "slider");
    const roomId = srv.agentManager.getRooms()[0].id;
    const restart = () =>
      call(srv, "POST", "/api/apps/slider/restart", appToken);
    const createTask = (title: string) =>
      call(srv, "POST", "/api/tasks", appToken, { title, roomId });

    // The control row: at Standard the app restarts itself.
    expect((await restart()).status).toBe(200);

    // Office: no apps area in the office grant; tasks write is in it.
    await moveTo(srv, owner.id, "office");
    const refused = await restart();
    expect({
      status: refused.status,
      code: errOf(refused)?.code,
      area: errOf(refused)?.area,
    }).toEqual({ status: 403, code: "forbidden", area: "apps" });
    expect((await createTask("at office")).status).toBe(201);

    // Chat: no area at all. The app's own route still delivers to its
    // configured target.
    await moveTo(srv, owner.id, "chat");
    const noTask = await createTask("at chat");
    expect({ status: noTask.status, area: errOf(noTask)?.area }).toEqual({
      status: 403,
      area: "tasks",
    });
    expect((await sendTo(srv, appToken, undefined, "still here")).status).toBe(
      200,
    );

    // Back at Standard: the next request has the full reach again.
    await moveTo(srv, owner.id, "standard");
    expect((await restart()).status).toBe(200);
  });

  it("names a target only where the owner agent's access reaches, and has no right to write first", async () => {
    const srv = await startTestServer();
    server = srv;
    const { owner, appToken } = await seed(srv, "dispatch");
    const standardPeer = await spawn(srv, "StandardPeer");
    const officePeer = await spawn(srv, "OfficePeer");
    await moveTo(srv, officePeer.id, "office");

    // Owner at Office: the office grant has agents write, and the pack rule
    // lets the app write only to agents that fit inside it - an agent at
    // Office does, an agent at Standard (a shell) does not. The agent itself
    // may write to that one first (pack-fit-rule.test.ts).
    await moveTo(srv, owner.id, "office");
    expect((await sendTo(srv, appToken, officePeer.id, "fits")).status).toBe(
      200,
    );
    const outside = await sendTo(srv, appToken, standardPeer.id, "too high");
    expect({ status: outside.status, code: errOf(outside)?.code }).toEqual({
      status: 403,
      code: "agent_does_not_fit",
    });

    // Owner at Chat: no agents area, so no chosen target at all; the
    // configured target still gets the message.
    await moveTo(srv, owner.id, "chat");
    const none = await sendTo(srv, appToken, officePeer.id, "at chat");
    expect({
      status: none.status,
      code: errOf(none)?.code,
      area: errOf(none)?.area,
    }).toEqual({ status: 403, code: "forbidden", area: "agents" });
    expect((await sendTo(srv, appToken, undefined, "configured")).status).toBe(
      200,
    );

    // The control row: at Standard the same target is reachable again.
    await moveTo(srv, owner.id, "standard");
    expect(
      (await sendTo(srv, appToken, standardPeer.id, "standard")).status,
    ).toBe(200);
  });

  it("writes tasks with the data mark and changes only the owner agent's tasks", async () => {
    const srv = await startTestServer();
    server = srv;
    const { owner, agentToken, appToken } = await seed(srv, "board");
    const roomId = srv.agentManager.getRooms()[0].id;
    const create = async (bearer: string, title: string): Promise<TaskItem> => {
      const r = await call(srv, "POST", "/api/tasks", bearer, {
        title,
        roomId,
      });
      expect(r.status).toBe(201);
      return r.body as TaskItem;
    };
    // At Standard: the owner agent's task, a task of the app's own, and the
    // app's text unmarked (the control row).
    const ownersTask = await create(agentToken, "the owner agent's");
    const appsTask = await create(appToken, "the app's");
    expect(appsTask.limited).toBeUndefined();

    await moveTo(srv, owner.id, "office");
    // The owner agent's own text is marked at this stop, so the app's is.
    const marked = await create(appToken, "at office");
    expect(marked.limited).toBe(true);

    // An agent below Standard changes only the tasks it created: the app
    // changes the owner agent's task and no other.
    const done = (task: TaskItem) =>
      call(srv, "POST", `/api/tasks/${task.id}/done`, appToken);
    const refused = await done(appsTask);
    expect({ status: refused.status, code: errOf(refused)?.code }).toEqual({
      status: 403,
      code: "forbidden",
    });
    expect((await done(ownersTask)).status).toBe(200);
  });
});
