// The app-public action ask (task 505d8d4f): an agent asks an office owner to
// make an app public, and the owner runs it from the card. The create refuses
// what could not run, with the reason, so the agent can repair the app before
// it asks. The switch and the door are in public-apps.test.ts. Zero LLM.

import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import {
  anAgentToken,
  anySandbox,
  deleteApp,
  registerApp,
  secondOwner,
  startFlatOffice,
} from "./app-host-test-kit.ts";
import { startTestServer, type TestServer } from "./harness.ts";
import { api, body, errCode } from "./routes-apps-fixture.ts";
import {
  officeIsolationHost,
  setIsolationHost,
} from "../app-isolation-host.ts";
import { appRegistry } from "../app-registry.ts";
import { officeAuditStore } from "../audit-store.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { mintApiToken } from "../api-tokens.ts";
import { forgetMemberOsUser, recordMemberOsUser } from "../member-os-users.ts";
import { getUserByName, setUserRoleById, updateUserById } from "../users.ts";
import type {
  AppListWire,
  AskEntry,
  AskMemberWire,
} from "../../shared/types.ts";

// The first boot of a process loads what every later one shares, and that took
// over half of the first case's 5 s.
beforeAll(async () => {
  await (await startFlatOffice(() => {})).stop();
}, 30_000);

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

const APP = "hello";
const STEP = { kind: "app-public", name: APP };

async function spawnFor(
  srv: TestServer,
  name: string,
  user: { username: string; userId: string },
): Promise<string> {
  const agent = await srv.agentManager.spawn(
    name,
    srv.workDir,
    "default",
    undefined,
    undefined,
    srv.agentManager.getRooms()[0].id,
    undefined,
    undefined,
    undefined,
    user.username,
    "claude",
    undefined,
    user.userId,
  );
  if (!agent) throw new Error(`spawn failed: ${name}`);
  return agent.id;
}

// An https office with a running app that could be made public at once, an
// owner and an agent of theirs.
async function office() {
  const srv = await startFlatOffice((s) => (server = s));
  const token = await anAgentToken(srv);
  await registerApp(srv, token, APP);
  anySandbox(srv);
  appRegistry.update(APP, { isolated: true });
  const owner = await secondOwner();
  return { srv, token, owner, asker: await spawnFor(srv, "Asker", owner) };
}

const ask = (srv: TestServer, agentId: string, step: unknown = STEP) =>
  api(srv, `/api/agents/${agentId}/asks`, {
    method: "POST",
    bearer: getAgentTokenRaw(agentId)!,
    body: { text: "Please make it public.", step },
  });
const answer = (res: Awaited<ReturnType<typeof ask>>) => [
  res.status,
  errCode(res),
];
const run = (srv: TestServer, rawSessionId: string, askId: string) =>
  api(srv, `/api/asks/${askId}/action`, { method: "POST", rawSessionId });

// What the ask with this id says a break-out reaches, in an answer that is one
// ask or a list. "no ask": it is not there, so its field was not judged.
type Row = Pick<AskMemberWire, "id" | "appOsUser">;
function reachIn(body: unknown, askId: string) {
  const row = ([body].flat() as Row[]).find((one) => one.id === askId);
  return row ? (row.appOsUser ?? "-") : "no ask";
}
const reachAt = async (
  srv: TestServer,
  path: string,
  askId: string,
  who: { rawSessionId?: string; bearer?: string },
) => reachIn((await api(srv, path, who)).body, askId);

async function askStatus(srv: TestServer, agentId: string, askId: string) {
  const res = await api(srv, `/api/agents/${agentId}/asks/${askId}`, {
    bearer: getAgentTokenRaw(agentId)!,
  });
  return (
    (res.body as { closed?: { outcome: string } }).closed?.outcome ?? "open"
  );
}
async function closesAsDone(srv: TestServer, agentId: string, askId: string) {
  const deadline = Date.now() + 3_000;
  while ((await askStatus(srv, agentId, askId)) === "open") {
    if (Date.now() > deadline) break;
    await Bun.sleep(10);
  }
  expect(await askStatus(srv, agentId, askId)).toBe("done");
}

describe("an app-public ask", () => {
  it("opens with the app's registration, changes nothing, and runs publish as the owner", async () => {
    const { srv, owner, asker } = await office();
    const opened = await ask(srv, asker);
    expect(answer(opened)).toEqual([201, undefined]);
    const entry = opened.body as AskEntry;
    const { createdAt } = appRegistry.get(APP)!;
    expect(entry.step).toEqual({
      kind: "app-public",
      name: APP,
      appCreatedAt: createdAt,
    });
    expect(appRegistry.get(APP)).not.toHaveProperty("public");

    const done = await run(srv, owner.rawSessionId, entry.id);
    expect(done.status).toBe(200);
    expect(appRegistry.get(APP)?.public).toBe(true);
    await closesAsDone(srv, asker, entry.id);
    expect(
      officeAuditStore()
        .list({ operation: "apps.publish", limit: 100 })
        .items.filter((r) => r.targets.includes(entry.id))
        .map((r) => [r.actor.kind, r.actor.id]),
    ).toEqual([["member", owner.userId]]);
    // Public now: there is nothing to ask for.
    expect(answer(await ask(srv, asker))).toEqual([409, "step_done"]);
  });

  it("closes when an owner makes the app public on the page", async () => {
    const { srv, owner, asker } = await office();
    const entry = (await ask(srv, asker)).body as AskEntry;
    const page = await api(srv, `/api/apps/${APP}/publish`, {
      method: "POST",
      rawSessionId: owner.rawSessionId,
      body: { createdAt: appRegistry.get(APP)!.createdAt },
    });
    expect(page.status).toBe(200);
    await closesAsDone(srv, asker, entry.id);
  });

  // The owner agreed to the app they read about, not to the next one.
  it("does not open an app registered again under the name", async () => {
    const { srv, token, owner, asker } = await office();
    const opened = await ask(srv, asker);
    expect(answer(opened)).toEqual([201, undefined]);
    const entry = opened.body as AskEntry;
    const first = appRegistry.get(APP)!.createdAt;
    await deleteApp(srv, token, APP);
    await Bun.sleep(2);
    await registerApp(srv, token, APP);
    expect(appRegistry.get(APP)!.createdAt).not.toBe(first);
    appRegistry.update(APP, { isolated: true });
    const morgan = getUserByName("Morgan")!.id;
    try {
      recordMemberOsUser(morgan, { name: "morgan-os", uid: 4242 });
      // Enabling: the app that has the name now has a reach to tell.
      const apps = (await api(srv, "/api/apps", owner)).body as AppListWire[];
      expect(apps.map((app) => "osUser" in app && app.osUser)).toEqual(["own"]);
      expect(await reachAt(srv, "/api/asks", entry.id, owner)).toBe("-");
    } finally {
      forgetMemberOsUser(morgan);
    }
    const refused = await run(srv, owner.rawSessionId, entry.id);
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.status).toBeLessThan(500);
    expect(appRegistry.get(APP)).not.toHaveProperty("public");
  });

  // The card draws its whole warning from the ask (task 1c8c1934). As in the
  // apps list, only an office owner learns that members share an OS user. The
  // app is Morgan's, the ask is for Olive, and Pia is one more owner.
  it("tells an office owner what a break-out reaches in every row and push, and nobody else", async () => {
    const { srv, owner, asker } = await office();
    const morgan = getUserByName("Morgan")!.id;
    const pia = await secondOwner("Pia");
    const room = srv.agentManager.getRooms()[0].id;
    const agent = { bearer: getAgentTokenRaw(asker)! };
    const { token } = await mintApiToken({
      userId: owner.userId,
      name: "Script",
      expiresInDays: 30,
      limits: { rooms: [room] },
    });
    const opened = await api(srv, `/api/agents/${asker}/asks`, {
      method: "POST",
      ...agent,
      body: { text: "Please make it public.", step: STEP, page: true },
    });
    expect(answer(opened)).toEqual([201, undefined]);
    const { id } = opened.body as AskEntry;
    // The app runs as the office's OS user: there is nothing to tell.
    expect(await reachAt(srv, "/api/asks", id, owner)).toBe("-");
    const post = async (path: string, body: unknown) =>
      reachIn(
        (await api(srv, path, { method: "POST", body, ...owner })).body,
        id,
      );
    const olive = await srv.connectWs(owner.rawSessionId);
    const other = await srv.connectWs(pia.rawSessionId);
    const pushed = async (ws: typeof olive, type: string) =>
      reachIn((await ws.waitFor(type)).entry, id);
    try {
      recordMemberOsUser(morgan, { name: "morgan-os", uid: 4242 });
      expect({
        list: await reachAt(srv, "/api/asks", id, owner),
        others: await reachAt(srv, "/api/asks/others", id, pia),
        ack: await post(`/api/asks/${id}/ack`, {}),
        priority: await post(`/api/asks/${id}/priority`, { priority: "P1" }),
        push: await pushed(olive, "ask_upserted"),
        othersPush: await pushed(other, "others_ask_upserted"),
      }).toEqual({
        list: "own",
        others: "own",
        ack: "own",
        priority: "own",
        push: "own",
        othersPush: "own",
      });
      const readBy = async (who: { rawSessionId?: string; bearer?: string }) =>
        reachAt(srv, "/api/asks", id, who);
      expect({
        agentList: await reachAt(srv, `/api/agents/${asker}/asks`, id, agent),
        agentGet: await reachAt(srv, `/api/asks/${id}`, id, agent),
        roomToken: await readBy({ bearer: token }),
      }).toEqual({ agentList: "-", agentGet: "-", roomToken: "-" });
      // Olive is no owner any more, and still reads the ask.
      setUserRoleById(owner.userId, "member");
      updateUserById(owner.userId, { allowedRooms: [room] });
      expect(await readBy(owner)).toBe("-");
      expect(await post(`/api/asks/${id}/priority`, { priority: "P2" })).toBe(
        "-",
      );
    } finally {
      forgetMemberOsUser(morgan);
    }
  });

  it("is refused at the create, with the reason, when it could not run", async () => {
    const { srv, asker } = await office();
    for (const step of [
      { kind: "app-public" },
      { ...STEP, name: 7 },
      { ...STEP, on: false },
      { ...STEP, appCreatedAt: 1 },
    ])
      expect(answer(await ask(srv, asker, step))).toEqual([
        400,
        "invalid_request",
      ]);
    expect(answer(await ask(srv, asker, { ...STEP, name: "nope" }))).toEqual([
      422,
      "unknown_app",
    ]);
    // The checks of the sandbox that take no time. Its record is not isolated
    // here, as for every app that is asked for the first time.
    appRegistry.update(APP, { isolated: false });
    expect(answer(await ask(srv, asker))).toEqual([201, undefined]);
    setIsolationHost({ ...officeIsolationHost()!, program: () => null });
    const noSandbox = await ask(srv, asker);
    expect(answer(noSandbox)).toEqual([409, "sandbox_failed"]);
    expect(JSON.stringify(noSandbox.body)).toContain("apt-get install");
    anySandbox(srv);
    srv.appSupervisor.setRuntime(APP, { state: "stopped", restartCount: 0 });
    expect(answer(await ask(srv, asker))).toEqual([409, "app_not_running"]);
  });

  it("is refused for a member who is no owner, and an app the agent cannot see is unknown", async () => {
    const { srv } = await office();
    const casey = await srv.seedMember("Casey");
    const userId = getUserByName(casey.username)!.id;
    const room = srv.agentManager.getRooms()[0].id;
    updateUserById(userId, { allowedRooms: [room] });
    const agent = await spawnFor(srv, "Helper", {
      username: casey.username,
      userId,
    });
    expect(answer(await ask(srv, agent))).toEqual([403, "member_not_allowed"]);
    // The app's creator moves to a room that Casey does not have.
    const creator = appRegistry.get(APP)!.createdByAgentId!;
    expect(
      srv.agentManager.moveAgent(creator, srv.agentManager.createRoom("Other")),
    ).toBe(true);
    const hidden = await ask(srv, agent);
    const missing = await ask(srv, agent, { ...STEP, name: "nope" });
    expect(answer(hidden)).toEqual([422, "unknown_app"]);
    const text = (r: typeof hidden) =>
      (r.body as { error: { message: string } }).error.message;
    expect(text(hidden).replaceAll(APP, "")).toBe(
      text(missing).replaceAll("nope", ""),
    );
  });

  it("is refused in an office with no public address", async () => {
    const srv = (server = await startTestServer());
    const token = await anAgentToken(srv);
    const made = await api(srv, "/api/apps", {
      method: "POST",
      bearer: token,
      body: body(srv, APP),
    });
    expect(made.status).toBe(201);
    anySandbox(srv);
    const asker = await spawnFor(srv, "Asker", await secondOwner());
    expect(answer(await ask(srv, asker))).toEqual([409, "no_public_address"]);
  });
});
