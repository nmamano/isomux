// A member-view ask for all the member's rooms at once, and the agent's read
// of its manager's room lists, GET /api/me/view (task dfe5e1a0), through the
// real server. The one-room form is in routes-action-asks.test.ts.

import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startTestServer, type TestServer } from "./harness.ts";
import { getAgentTokenRaw, mintRunToken } from "../identity/tokens.ts";
import { getUserById, getUserByName } from "../users.ts";
import { officeAuditStore } from "../audit-store.ts";
import type { AskEntry } from "../../shared/types.ts";

let server: TestServer | null = null;
const folders: string[] = [];
const clients: Client[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  await server?.stop();
  server = null;
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true });
});

interface Res {
  status: number;
  body: unknown;
}
type ListName = "shown" | "tucked" | "notif" | "push";
const LISTS: Record<ListName, [path: string, field: string]> = {
  shown: ["shown", "shown"],
  tucked: ["tucked", "tucked"],
  notif: ["notif-rooms", "notifRooms"],
  push: ["push-rooms", "pushRooms"],
};

// Morgan owns the office and reaches its rooms a, b and c; Casey is a member
// with a and b. Each has an agent in a. Nobody has sound, push, a hidden or a
// tucked room.
async function office() {
  const srv = await startTestServer();
  server = srv;
  const morgan = await srv.seedOwner("Morgan");
  const casey = await srv.seedMember("Casey");
  const a = srv.agentManager.getRooms()[0].id;
  const b = srv.agentManager.createRoom("Garden");
  const c = srv.agentManager.createRoom("Attic");
  const who = (user: { rawSessionId: string; username: string }) => ({
    session: user.rawSessionId,
    name: user.username,
    id: getUserByName(user.username)!.id,
  });
  const o = { srv, a, b, c, morgan: who(morgan), casey: who(casey) };
  const access = await asSession(
    o,
    o.morgan.session,
    "PUT",
    `/api/users/${o.casey.name}/access`,
    { allowedRooms: [a, b] },
  );
  expect(access.status).toBe(200);
  // A seeded owner has sound on in the first room.
  await setView(o, o.morgan, "notif", []);
  return {
    ...o,
    asker: await spawn(o, "Asker", o.morgan),
    caseysAgent: await spawn(o, "Helper", o.casey),
  };
}
type Member = { session: string; name: string; id: string };
type Base = { srv: TestServer };
type Office = Awaited<ReturnType<typeof office>>;

async function spawn(o: Base & { a: string }, name: string, manager: Member) {
  const cwd = mkdtempSync(join(tmpdir(), "room-lists-"));
  folders.push(cwd);
  const agent = await o.srv.agentManager.spawn(
    name,
    cwd,
    "default",
    undefined,
    undefined,
    o.a,
    undefined,
    undefined,
    undefined,
    manager.name,
    "claude",
    undefined,
    manager.id,
  );
  if (!agent) throw new Error(`spawn failed: ${name}`);
  return agent.id;
}

async function send(
  o: Base,
  auth: { rawSessionId: string } | { bearer: string },
  method: string,
  path: string,
  body?: unknown,
): Promise<Res> {
  const res = await o.srv.http(path, {
    method,
    headers: {
      ...("bearer" in auth ? { Authorization: `Bearer ${auth.bearer}` } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    ...("rawSessionId" in auth ? { rawSessionId: auth.rawSessionId } : {}),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const asSession = (
  o: Base,
  session: string,
  method: string,
  path: string,
  body?: unknown,
) => send(o, { rawSessionId: session }, method, path, body);
const asAgent = (
  o: Base,
  agentId: string,
  method: string,
  path: string,
  body?: unknown,
) => send(o, { bearer: getAgentTokenRaw(agentId)! }, method, path, body);

const outcome = (res: Res) => ({
  status: res.status,
  code: (res.body as { error?: { code?: string } } | null)?.error?.code,
});

// A member's own list, set by hand as the page does: the whole list.
async function setView(o: Base, m: Member, list: ListName, rooms: string[]) {
  const [path, field] = LISTS[list];
  const res = await asSession(o, m.session, "PUT", `/api/me/view/${path}`, {
    [field]: rooms,
  });
  expect(res.status).toBe(204);
}
// Hides exactly these rooms: every other room stays shown.
const hide = (o: Office, m: Member, rooms: string[]) =>
  setView(
    o,
    m,
    "shown",
    o.srv.agentManager
      .getRooms()
      .map((r) => r.id)
      .filter((id) => !rooms.includes(id)),
  );
const viewOf = (m: Member) => {
  const u = getUserById(m.id)!;
  return {
    hidden: [...u.hidden].sort(),
    tucked: [...u.tucked].sort(),
    notif: [...u.notifRooms].sort(),
    push: [...u.pushRooms].sort(),
  };
};
const ids = (...rooms: string[]) => rooms.sort();

const allStep = (list: ListName, on: boolean) => ({
  kind: "member-view",
  list,
  allRooms: true,
  on,
});
const ask = (o: Office, agentId: string, step: unknown, member?: string) =>
  asAgent(o, agentId, "POST", `/api/agents/${agentId}/asks`, {
    text: "Please set your rooms.",
    step,
    ...(member ? { member } : {}),
  });
async function opened(o: Office, agentId: string, step: unknown) {
  const res = await ask(o, agentId, step);
  expect(outcome(res)).toEqual({ status: 201, code: undefined });
  return res.body as AskEntry;
}
const run = (o: Office, m: Member, askId: string) =>
  asSession(o, m.session, "POST", `/api/asks/${askId}/action`);
async function askStatus(o: Office, agentId: string, askId: string) {
  const path = `/api/agents/${agentId}/asks/${askId}`;
  const res = await asAgent(o, agentId, "GET", path);
  if (res.status !== 200) return String(res.status);
  return (
    (res.body as { closed?: { outcome: string } }).closed?.outcome ?? "open"
  );
}
async function closesDone(o: Office, agentId: string, askId: string) {
  const deadline = Date.now() + 3000;
  while ((await askStatus(o, agentId, askId)) !== "done") {
    if (Date.now() > deadline) throw new Error("timed out: the ask closes");
    await Bun.sleep(10);
  }
}
async function applied(o: Office, m: Member, agentId: string, askId: string) {
  expect((await run(o, m, askId)).status).toBe(204);
  await closesDone(o, agentId, askId);
}

describe("a member-view ask for all rooms at create", () => {
  it("opens for the manager with allRooms and no room named, and nothing run", async () => {
    const o = await office();
    await setView(o, o.morgan, "push", [o.a, o.b]);
    const before = viewOf(o.morgan);
    const entry = await opened(o, o.asker, allStep("push", false));
    expect([entry.step as unknown, entry.link, entry.memberUserId]).toEqual([
      allStep("push", false),
      undefined,
      o.morgan.id,
    ]);
    expect(viewOf(o.morgan)).toEqual(before);
  });

  it("refuses both or neither of roomId and allRooms, allRooms not true, every room hidden, another member, and extra keys: 400", async () => {
    const o = await office();
    const step = allStep("notif", true);
    const bad: [string, unknown, string?][] = [
      ["both", { ...step, roomId: o.a }],
      ["neither", { kind: "member-view", list: "notif", on: true }],
      ["allRooms false", { ...step, allRooms: false }],
      ["allRooms false with a room", { ...step, allRooms: false, roomId: o.a }],
      ["allRooms a word", { ...step, allRooms: "yes" }],
      ["every room hidden", allStep("shown", false)],
      ["another member", step, o.casey.name],
      ["an extra key", { ...step, username: o.morgan.name }],
    ];
    for (const [label, body, member] of bad)
      expect({
        label,
        ...outcome(await ask(o, o.asker, body, member)),
      }).toEqual({ label, status: 400, code: "invalid_request" });
    await opened(o, o.asker, step);
  });

  it("refuses sound or push on when every room is hidden or tucked: 409 no_rooms", async () => {
    const o = await office();
    await hide(o, o.morgan, [o.a]);
    await setView(o, o.morgan, "tucked", [o.b, o.c]);
    for (const list of ["notif", "push"] as const)
      expect({
        list,
        ...outcome(await ask(o, o.asker, allStep(list, true))),
      }).toEqual({ list, status: 409, code: "no_rooms" });
  });

  it("refuses a list that is already as asked: 409 step_done, a hidden room not counted against push on", async () => {
    const o = await office();
    const done = async (list: ListName, on: boolean) =>
      expect({
        list,
        on,
        ...outcome(await ask(o, o.asker, allStep(list, on))),
      }).toEqual({ list, on, status: 409, code: "step_done" });
    await done("shown", true);
    await done("tucked", false);
    await done("notif", false);
    await done("push", false);
    await hide(o, o.morgan, [o.c]);
    await setView(o, o.morgan, "push", [o.a, o.b]);
    await done("push", true);
    await done("notif", true);
    await setView(o, o.morgan, "tucked", [o.a, o.b, o.c]);
    await done("tucked", true);
  });
});

describe("a member-view ask for all rooms run from the card", () => {
  it("push off empties the push list, leaves the sound list as it is, closes the ask as done with one line to the agent, and writes one audit row with the ask", async () => {
    const o = await office();
    await setView(o, o.morgan, "push", [o.a, o.c]);
    await setView(o, o.morgan, "notif", [o.a, o.b, o.c]);
    expect(viewOf(o.morgan)).toMatchObject({
      notif: ids(o.a, o.b, o.c),
      push: ids(o.a, o.c),
    });
    const entry = await opened(o, o.asker, allStep("push", false));
    await applied(o, o.morgan, o.asker, entry.id);
    expect(viewOf(o.morgan)).toEqual({
      hidden: [],
      tucked: [],
      notif: ids(o.a, o.b, o.c),
      push: [],
    });
    const lines = o.srv.agentManager
      .getAgentLogs(o.asker)
      .map((e) => JSON.stringify(e))
      .filter((line) => line.includes("systemEntries.stepAsk."));
    expect(lines).toHaveLength(1);
    // The line names no room: the member's lists stay their own.
    for (const name of ["Garden", "Attic", o.a, o.b, o.c])
      expect({ name, told: lines[0].includes(name) }).toEqual({
        name,
        told: false,
      });
    const rows = officeAuditStore()
      .list({ operation: "view.setPushRooms" })
      .items.filter((r) => r.targets.includes(entry.id));
    expect(rows.map((r) => [r.actor.kind, r.actor.id])).toEqual([
      ["member", o.morgan.id],
    ]);
  });

  it("push on turns sound on for the same rooms, leaves hidden and tucked rooms as they are, and still closes", async () => {
    const o = await office();
    await hide(o, o.morgan, [o.b]);
    await setView(o, o.morgan, "tucked", [o.c]);
    const entry = await opened(o, o.asker, allStep("push", true));
    await applied(o, o.morgan, o.asker, entry.id);
    expect(viewOf(o.morgan)).toEqual({
      hidden: [o.b],
      tucked: [o.c],
      notif: [o.a],
      push: [o.a],
    });
  });

  it("shown on shows every room and keeps a tucked flag; tucked on takes a hidden room too and stops sound and push", async () => {
    const o = await office();
    await setView(o, o.morgan, "push", [o.a]);
    await setView(o, o.morgan, "tucked", [o.b]);
    await hide(o, o.morgan, [o.b, o.c]);
    const tuck = await opened(o, o.asker, allStep("tucked", true));
    await applied(o, o.morgan, o.asker, tuck.id);
    expect(viewOf(o.morgan)).toEqual({
      hidden: ids(o.b, o.c),
      tucked: ids(o.a, o.b, o.c),
      notif: [],
      push: [],
    });
    const show = await opened(o, o.asker, allStep("shown", true));
    await applied(o, o.morgan, o.asker, show.id);
    expect(viewOf(o.morgan)).toMatchObject({
      hidden: [],
      tucked: ids(o.a, o.b, o.c),
    });
  });

  it("works for a member who reaches only some rooms, on those rooms", async () => {
    const o = await office();
    const entry = await opened(o, o.caseysAgent, allStep("push", true));
    await applied(o, o.casey, o.caseysAgent, entry.id);
    expect(viewOf(o.casey)).toMatchObject({
      notif: ids(o.a, o.b),
      push: ids(o.a, o.b),
    });
    expect(viewOf(o.morgan)).toMatchObject({ notif: [], push: [] });
  });

  it("works out the rooms at the Apply: a room added since is changed, a room closed, hidden or tucked since is not", async () => {
    const o = await office();
    const doomed = o.srv.agentManager.createRoom("Doomed");
    const entry = await opened(o, o.asker, allStep("push", true));
    const added = o.srv.agentManager.createRoom("Added");
    const closed = await asSession(
      o,
      o.morgan.session,
      "DELETE",
      `/api/rooms/${doomed}`,
    );
    expect(closed.status).toBe(204);
    await hide(o, o.morgan, [o.b]);
    await setView(o, o.morgan, "tucked", [o.c]);
    await applied(o, o.morgan, o.asker, entry.id);
    expect(viewOf(o.morgan)).toEqual({
      hidden: [o.b],
      tucked: [o.c],
      notif: ids(o.a, added),
      push: ids(o.a, added),
    });
  });

  it("push on when every room was tucked since the create: 409 no_rooms at the run, nothing changed, the ask stays open", async () => {
    const o = await office();
    const entry = await opened(o, o.asker, allStep("push", true));
    await setView(o, o.morgan, "tucked", [o.a, o.b, o.c]);
    const before = viewOf(o.morgan);
    expect(outcome(await run(o, o.morgan, entry.id))).toEqual({
      status: 409,
      code: "no_rooms",
    });
    expect(viewOf(o.morgan)).toEqual(before);
    await Bun.sleep(50);
    expect(await askStatus(o, o.asker, entry.id)).toBe("open");
  });

  it("closes when the last room it would change closes, for an owner, who has no room grant to lose", async () => {
    const o = await office();
    await setView(o, o.morgan, "push", [o.c]);
    const entry = await opened(o, o.asker, allStep("push", false));
    const closed = await asSession(
      o,
      o.morgan.session,
      "DELETE",
      `/api/rooms/${o.c}`,
    );
    expect(closed.status).toBe(204);
    await closesDone(o, o.asker, entry.id);
  });
});

describe("a member-view ask for all rooms from /mcp", () => {
  it("open_ask takes allRooms, and a call with a room too reaches the server's 400", async () => {
    const o = await office();
    await setView(o, o.morgan, "push", [o.a]);
    // /mcp takes an agent below Standard.
    const lowered = await asSession(
      o,
      o.morgan.session,
      "PUT",
      `/api/agents/${o.asker}/access`,
      { access: "office" },
    );
    expect(lowered.status).toBe(200);
    const client = new Client({ name: "room-lists-test", version: "0.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${o.srv.baseUrl}/mcp`), {
        requestInit: {
          headers: { Authorization: `Bearer ${getAgentTokenRaw(o.asker)}` },
        },
      }),
    );
    clients.push(client);
    const call = async (step: Record<string, unknown>) =>
      (await client.callTool({
        name: "open_ask",
        arguments: { prompt: "Turn push off?", step },
      })) as { isError?: boolean; content?: Array<{ text?: string }> };
    const both = await call({ ...allStep("push", false), roomId: o.a });
    expect(both.isError).toBe(true);
    expect(both.content?.[0]?.text).toContain("invalid_request");
    const good = await call(allStep("push", false));
    expect(good.isError ?? false).toBe(false);
    const entry = JSON.parse(good.content?.[0]?.text ?? "{}") as AskEntry;
    expect(entry.step as unknown).toEqual(allStep("push", false));
  });
});

describe("GET /api/me/view", () => {
  const PATH = "/api/me/view";
  const row = (id: string, name: string, on: ListName[]) => ({
    id,
    name,
    shown: on.includes("shown"),
    tucked: on.includes("tucked"),
    notif: on.includes("notif"),
    push: on.includes("push"),
  });

  it("gives an agent its own manager's rooms and lists, hidden rooms included, and never a room the manager cannot reach or another member's lists", async () => {
    const o = await office();
    const first = o.srv.agentManager.getRooms().find((r) => r.id === o.a)!.name;
    await setView(o, o.morgan, "push", [o.c]);
    await setView(o, o.morgan, "notif", [o.a, o.c]);
    await setView(o, o.casey, "tucked", [o.b]);
    await hide(o, o.casey, [o.b]);
    // Casey's agent: the hidden room keeps its tucked flag, no Attic.
    expect(await asAgent(o, o.caseysAgent, "GET", PATH)).toEqual({
      status: 200,
      body: {
        rooms: [row(o.a, first, ["shown"]), row(o.b, "Garden", ["tucked"])],
      },
    });
    // The owner's agent gets the owner's lists, not Casey's.
    expect(await asAgent(o, o.asker, "GET", PATH)).toEqual({
      status: 200,
      body: {
        rooms: [
          row(o.a, first, ["shown", "notif"]),
          row(o.b, "Garden", ["shown"]),
          row(o.c, "Attic", ["shown", "notif", "push"]),
        ],
      },
    });
  });

  // An app is refused with the whole route table (routes-table-apps.test.ts).
  it("is refused to a member's session, a schedule run, an API token and an agent below Standard: 403", async () => {
    const o = await office();
    const minted = await asSession(
      o,
      o.morgan.session,
      "POST",
      "/api/me/api-tokens",
      { name: "Phone", expiresInDays: 30 },
    );
    expect(minted.status).toBe(201);
    const low = await spawn(o, "Low", o.morgan);
    const lowered = await asSession(
      o,
      o.morgan.session,
      "PUT",
      `/api/agents/${low}/access`,
      { access: "office" },
    );
    expect(lowered.status).toBe(200);
    const callers: [string, Parameters<typeof send>[1]][] = [
      ["session", { rawSessionId: o.morgan.session }],
      ["run", { bearer: mintRunToken("job-1", "run-1", o.morgan.id) }],
      ["api token", { bearer: (minted.body as { token: string }).token }],
      ["agent below Standard", { bearer: getAgentTokenRaw(low)! }],
    ];
    for (const [caller, auth] of callers)
      expect({
        caller,
        status: (await send(o, auth, "GET", PATH)).status,
      }).toEqual({ caller, status: 403 });
    expect((await asAgent(o, o.asker, "GET", PATH)).status).toBe(200);
  });
});
