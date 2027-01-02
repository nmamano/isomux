// The messaging rule of permission packs (task 134b8f77, part 1) through the
// real HTTP server. A sender with a pack (an agent below Standard, a limited
// API token) writes only to agents whose access fits inside that pack; it
// replies (send, abort, queue cancel) to an agent that wrote to it first; what
// it spawns or revives must fit it too. An agent at Office, Folder or Web also
// writes first to each agent in the rooms that its manager reaches (task
// 29e18ebc; not for a manager with a pack: member-pack.test.ts). Every refusal
// carries the rule's code.
// Every agent below Standard holds one fixed grant (task 82da687b): agents,
// tasks and asks write, with no room limit.
// The fit table's coverage is routes-table-api-tokens.test.ts, the drop at a scheduled
// fire scheduled-messages.di.test.ts, the label of a fitting agent sender
// agent-sender-trust.test.ts.

import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startTestServer, type TestServer } from "./harness.ts";
import { FakeBackend } from "./fake-backend.ts";
import { getUserByName } from "../users.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import {
  AGENT_SENDER_LIMITED,
  API_TOKEN_REPLIES_ONLY,
} from "../../shared/identity.ts";
import { API_TOKEN_PRESETS } from "../../shared/api-token-limits.ts";
import type { AgentAccess } from "../../shared/agent-access.ts";
import type { AgentInfo, TaskItem } from "../../shared/types.ts";
import type { ApiTokenCreateRes } from "../../shared/contract-shapes.ts";

// The error code of a refusal by the rule (a protocol value).
const NOT_FIT = "agent_does_not_fit";

let server: TestServer | null = null;
const clients: Client[] = [];
const folders: string[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  await server?.stop();
  server = null;
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true });
});

// Each agent gets its own folder outside the office state: the folder rules
// refuse a folder that overlaps another agent's.
function freshFolder(): string {
  const dir = mkdtempSync(join(tmpdir(), "pack-fit-"));
  folders.push(dir);
  return dir;
}

interface Res {
  status: number;
  body: unknown;
}

const codeOf = (res: Res): string | undefined =>
  (res.body as { error?: { code?: string } } | null)?.error?.code;
const outcome = (res: Res) => ({ status: res.status, code: codeOf(res) });
const REFUSED = { status: 403, code: NOT_FIT };
const limitedOf = (task: unknown) =>
  (task as Record<string, unknown>).limited === true;

// Morgan owns the office and manages every agent. A turn ends at once, except
// for an agent in `parked`, whose turn runs until the test ends it.
async function office() {
  const parked = new Set<string>();
  const fakeBackend = new FakeBackend({
    storedSessionState: "durable",
    session: {
      onSend: (_t, _a, s) =>
        parked.has(s.opts.agentId ?? "")
          ? s.push({ kind: "assistant_text", text: "..." })
          : s.completeTurn({ text: "ok" }),
    },
  });
  const srv = await startTestServer({ fakeBackend });
  server = srv;
  const owner = await srv.seedOwner("Morgan");
  const o = {
    srv,
    parked,
    session: owner.rawSessionId,
    username: owner.username,
    userId: getUserByName(owner.username)!.id,
    room: srv.agentManager.getRooms()[0].id,
  };
  return o;
}
type Office = Awaited<ReturnType<typeof office>>;

interface Manager {
  username: string;
  userId: string;
}

async function spawn(
  o: Office,
  name: string,
  opts: { room?: string; cwd?: string; manager?: Manager } = {},
): Promise<AgentInfo> {
  const manager = opts.manager ?? o;
  const agent = await o.srv.agentManager.spawn(
    name,
    opts.cwd ?? freshFolder(),
    "default",
    undefined,
    undefined,
    opts.room ?? o.room,
    undefined,
    undefined,
    undefined,
    manager.username,
    "claude",
    undefined,
    manager.userId,
  );
  if (!agent) throw new Error(`spawn failed: ${name}`);
  return agent;
}

async function asMember(
  o: Office,
  method: string,
  path: string,
  body?: unknown,
): Promise<Res> {
  const res = await o.srv.http(path, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    rawSessionId: o.session,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function asBearer(
  o: Office,
  bearer: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<Res> {
  const res = await fetch(`${o.srv.baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${bearer}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

function tokenOf(agentId: string): string {
  const token = getAgentTokenRaw(agentId);
  if (!token) throw new Error(`no live token for ${agentId}`);
  return token;
}

// Mia, a member who reaches the first room, and not the room "other".
async function twoRooms(o: Office) {
  const { username } = await o.srv.seedMember("Mia");
  const mia = { username, userId: getUserByName(username)!.id };
  const other = o.srv.agentManager.createRoom("Other");
  const reaches = async (...allowedRooms: string[]): Promise<void> => {
    const res = await asMember(o, "PUT", `/api/users/${username}/access`, {
      allowedRooms,
    });
    expect(res.status).toBe(200);
  };
  await reaches(o.room);
  return { mia, other, reaches };
}

// An agent of Mia's at Office, and a Standard agent of Morgan's in a room that
// Mia does not reach: the first one writes to the other only as a reply.
async function replyOnlyPair(o: Office) {
  const { mia, other } = await twoRooms(o);
  const sender = await spawn(o, "Triage", { manager: mia });
  await lower(o, sender, "office");
  const writer = await spawn(o, "Lead", { room: other });
  return { sender, writer, mia, other };
}

// The areas a token needs to fit an agent at Office: the fixed grant, with
// the room chats at read (task 5b055cf3: the agent's posts are its own, but
// what it reads it can pass on).
const FIXED_AREAS = {
  agents: "write",
  tasks: "write",
  asks: "write",
  membersChat: "read",
} as const;

// Moves an agent with the member's slider.
async function lower(
  o: Office,
  agent: AgentInfo,
  access: AgentAccess,
): Promise<void> {
  const res = await asMember(o, "PUT", `/api/agents/${agent.id}/access`, {
    access,
  });
  expect({ agent: agent.name, status: res.status }).toEqual({
    agent: agent.name,
    status: 200,
  });
}

async function mint(
  o: Office,
  limits?: unknown,
): Promise<{ bearer: string; id: string }> {
  const res = await asMember(o, "POST", "/api/me/api-tokens", {
    name: "Script",
    expiresInDays: 30,
    ...(limits === undefined ? {} : { limits }),
  });
  expect(res.status).toBe(201);
  const created = res.body as ApiTokenCreateRes;
  return { bearer: created.token, id: created.apiToken.id };
}

const send = (o: Office, bearer: string, toId: string, text: string) =>
  asBearer(o, bearer, "POST", `/api/agents/${toId}/messages`, { text });

const sentTexts = (o: Office, agentId: string): string[] =>
  o.srv.fakeBackend.sessions
    .filter((s) => s.opts.agentId === agentId)
    .flatMap((s) => s.sent.map((m) => m.text));

const received = (o: Office, agentId: string, text: string) =>
  sentTexts(o, agentId).find((t) => t.includes(text));

async function waitUntil(pred: () => boolean, label: string) {
  const deadline = Date.now() + 3_000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await Bun.sleep(10);
  }
}

// The label of a message from an agent below Standard.
const limitedLabel = (senderId: string) =>
  `(agent id: ${senderId}, ${AGENT_SENDER_LIMITED})`;

// Sends `text` to each target and checks the outcome: a fit is delivered, a
// refusal carries the rule's code and leaves the target's chat empty.
async function sendEach(
  o: Office,
  bearer: string,
  cases: Array<[string, AgentInfo, boolean]>,
): Promise<void> {
  for (const [label, target, fits] of cases) {
    const res = await send(o, bearer, target.id, `to ${label}`);
    expect({ label, ...outcome(res) }).toEqual(
      fits ? { label, status: 200, code: undefined } : { label, ...REFUSED },
    );
  }
  for (const [label, target, fits] of cases) {
    if (fits)
      await waitUntil(
        () => received(o, target.id, `to ${label}`) !== undefined,
        `${label} received`,
      );
  }
  // A refused send reaches nothing, not even a later turn.
  for (const [label, target, fits] of cases) {
    if (!fits)
      expect({ label, sent: sentTexts(o, target.id) }).toEqual({
        label,
        sent: [],
      });
  }
}

describe("an agent below Standard as the sender", () => {
  for (const access of ["office", "folder", "web"] as const)
    it(`at ${access}, writes first to each agent in its manager's rooms, at any access, marked limited`, async () => {
      const o = await office();
      const { mia } = await twoRooms(o);
      const sender = await spawn(o, "Sender", { manager: mia });
      await lower(o, sender, access);
      const targets: Array<[string, AgentInfo, boolean]> = [];
      for (const stop of [
        "chat",
        "office",
        "folder",
        "web",
        "standard",
        "privileged",
      ] as const) {
        const target = await spawn(o, `At ${stop}`);
        await lower(o, target, stop);
        targets.push([stop, target, true]);
      }
      await sendEach(o, tokenOf(sender.id), targets);
      // The sender reads text from strangers, and the label is what tells the
      // receiver.
      for (const [stop, target] of targets)
        expect({
          stop,
          limited: received(o, target.id, `to ${stop}`)!.includes(
            limitedLabel(sender.id),
          ),
        }).toEqual({ stop, limited: true });
    });

  it("outside its manager's rooms, writes first only to an agent that fits, read live", async () => {
    const o = await office();
    const { mia, other, reaches } = await twoRooms(o);
    const sender = await spawn(o, "Triage", { manager: mia });
    await lower(o, sender, "office");
    const fits = await spawn(o, "Fits", { room: other });
    await lower(o, fits, "office");
    const folder = await spawn(o, "Folder", { room: other });
    await lower(o, folder, "folder");
    const standard = await spawn(o, "Standard", { room: other });
    await sendEach(o, tokenOf(sender.id), [
      ["office", fits, true],
      ["folder", folder, false],
      ["standard", standard, false],
    ]);

    await reaches(o.room, other);
    await sendEach(o, tokenOf(sender.id), [["standard", standard, true]]);
    await reaches(o.room);
    expect(
      outcome(await send(o, tokenOf(sender.id), standard.id, "again")),
    ).toEqual(REFUSED);
  });

  it("has only the message: it does not stop the agent that it writes to, and takes back its own waiting message, not another's", async () => {
    const o = await office();
    const sender = await spawn(o, "Triage");
    await lower(o, sender, "office");
    const peer = await spawn(o, "Peer");
    const target = await spawn(o, "Target");
    o.parked.add(target.id);
    const start = await asMember(
      o,
      "POST",
      `/api/agents/${target.id}/messages`,
      { text: "start a long job" },
    );
    expect(start.status).toBe(200);
    await waitUntil(
      () => sentTexts(o, target.id).length === 1,
      "the job started",
    );
    const waiting = async (from: AgentInfo, text: string) => {
      const res = await send(o, tokenOf(from.id), target.id, text);
      expect(res.body).toMatchObject({ queued: true });
      return (res.body as { messageId: string }).messageId;
    };
    const own = await waiting(sender, "mine");
    const others = await waiting(peer, "not mine");
    const queue = async () =>
      (
        (await asMember(o, "GET", `/api/agents/${target.id}/queue`)).body as {
          queue: Array<{ id: string }>;
        }
      ).queue.map((m) => m.id);
    expect(await queue()).toEqual([own, others]);

    const bearer = tokenOf(sender.id);
    expect(
      outcome(
        await asBearer(o, bearer, "POST", `/api/agents/${target.id}/abort`, {}),
      ),
    ).toEqual(REFUSED);
    const cancel = (id: string) =>
      asBearer(o, bearer, "DELETE", `/api/agents/${target.id}/queue/${id}`);
    expect(outcome(await cancel(others))).toEqual({
      status: 404,
      code: "not_queued",
    });
    expect((await cancel(own)).status).toBe(204);
    expect(await queue()).toEqual([others]);
  });

  it("gets the same answers through /mcp send_message", async () => {
    const o = await office();
    const { sender, writer: hidden } = await replyOnlyPair(o);
    const standard = await spawn(o, "Standard");

    const client = new Client({ name: "pack-fit-test", version: "0.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${o.srv.baseUrl}/mcp`), {
        requestInit: {
          headers: { Authorization: `Bearer ${tokenOf(sender.id)}` },
        },
      }),
    );
    clients.push(client);
    const tool = async (agentId: string, text: string) => {
      const result = (await client.callTool({
        name: "send_message",
        arguments: { agentId, text },
      })) as { isError?: boolean; content?: Array<{ text?: string }> };
      return {
        isError: !!result.isError,
        code: result.isError
          ? (result.content?.[0]?.text ?? "").split(":")[0]
          : undefined,
      };
    };

    expect(await tool(hidden.id, "to hidden")).toEqual({
      isError: true,
      code: NOT_FIT,
    });
    expect(await tool(standard.id, "to standard")).toEqual({
      isError: false,
      code: undefined,
    });
    await waitUntil(
      () => received(o, standard.id, "to standard") !== undefined,
      "standard received",
    );
    expect(sentTexts(o, hidden.id)).toEqual([]);
  });
});

describe("a reply to an agent that wrote first", () => {
  it("an agent below Standard sends and cancels outside its manager's rooms to the writer only, and its reply is marked limited", async () => {
    const o = await office();
    const { sender, writer, other } = await replyOnlyPair(o);
    const bystander = await spawn(o, "Bystander", { room: other });
    const bearer = tokenOf(sender.id);
    const cancel = (id: string) =>
      asBearer(o, bearer, "DELETE", `/api/agents/${id}/queue/no-such-message`);

    // Before the writer wrote: refused by the rule.
    expect(outcome(await send(o, bearer, writer.id, "early"))).toEqual(REFUSED);
    expect(outcome(await cancel(writer.id))).toEqual(REFUSED);

    expect(
      (await send(o, tokenOf(writer.id), sender.id, "please check")).status,
    ).toBe(200);
    await waitUntil(
      () => received(o, sender.id, "please check") !== undefined,
      "the question delivered",
    );

    expect((await send(o, bearer, writer.id, "checked")).status).toBe(200);
    await waitUntil(
      () => received(o, writer.id, "checked") !== undefined,
      "the reply delivered",
    );
    expect(received(o, writer.id, "checked")).toContain(
      limitedLabel(sender.id),
    );
    // No such message: the route's own answer, past the rule.
    expect(outcome(await cancel(writer.id))).toEqual({
      status: 404,
      code: "not_queued",
    });
    // Another agent did not write: still refused.
    expect(outcome(await send(o, bearer, bystander.id, "hi"))).toEqual(REFUSED);
  });

  it("an agent below Standard stops the writer only, in its manager's rooms", async () => {
    const o = await office();
    const sender = await spawn(o, "Triage");
    await lower(o, sender, "office");
    const writer = await spawn(o, "Lead");
    const bystander = await spawn(o, "Bystander");
    const abort = (id: string) =>
      asBearer(o, tokenOf(sender.id), "POST", `/api/agents/${id}/abort`, {});
    expect(outcome(await abort(writer.id))).toEqual(REFUSED);
    expect(
      (await send(o, tokenOf(writer.id), sender.id, "please check")).status,
    ).toBe(200);
    await waitUntil(
      () => received(o, sender.id, "please check") !== undefined,
      "the question delivered",
    );
    // An idle agent has no turn to stop: any answer but a refusal.
    expect({ refused: (await abort(writer.id)).status === 403 }).toEqual({
      refused: false,
    });
    expect(outcome(await abort(bystander.id))).toEqual(REFUSED);
  });

  it("comes at delivery: a message taken back before it reached the agent gives none", async () => {
    const o = await office();
    const { sender, writer } = await replyOnlyPair(o);

    // The member starts a long turn, so the writer's message waits.
    o.parked.add(sender.id);
    expect(
      (
        await asMember(o, "POST", `/api/agents/${sender.id}/messages`, {
          text: "start a long job",
        })
      ).status,
    ).toBe(200);
    await waitUntil(
      () => sentTexts(o, sender.id).length === 1,
      "the job started",
    );
    const queued = await send(o, tokenOf(writer.id), sender.id, "never mind");
    expect(queued.body).toMatchObject({ queued: true });
    const messageId = (queued.body as { messageId: string }).messageId;
    expect(
      (
        await asBearer(
          o,
          tokenOf(writer.id),
          "DELETE",
          `/api/agents/${sender.id}/queue/${messageId}`,
        )
      ).status,
    ).toBe(204);
    o.parked.delete(sender.id);
    o.srv.fakeBackend
      .sessionForAgent(sender.id)!
      .completeTurn({ text: "done" });

    expect(
      outcome(await send(o, tokenOf(sender.id), writer.id, "anything?")),
    ).toEqual(REFUSED);

    // The same message delivered does give the reply.
    expect(
      (await send(o, tokenOf(writer.id), sender.id, "now for real")).status,
    ).toBe(200);
    await waitUntil(
      () => received(o, sender.id, "now for real") !== undefined,
      "the message delivered",
    );
    expect(
      (await send(o, tokenOf(sender.id), writer.id, "answer")).status,
    ).toBe(200);
  });

  it("survives a restart, and ends when the writer is killed", async () => {
    const o = await office();
    const { sender, writer, other } = await replyOnlyPair(o);
    expect(
      (await send(o, tokenOf(writer.id), sender.id, "please check")).status,
    ).toBe(200);
    await waitUntil(
      () => received(o, sender.id, "please check") !== undefined,
      "the question delivered",
    );

    o.srv = await o.srv.restart();
    server = o.srv;
    expect(
      (await send(o, tokenOf(sender.id), writer.id, "after the restart"))
        .status,
    ).toBe(200);

    // The kill drops the pair, and a restart before the revive does not
    // bring it back.
    expect(
      (await asMember(o, "DELETE", `/api/agents/${writer.id}`)).status,
    ).toBe(204);
    o.srv = await o.srv.restart();
    server = o.srv;
    expect(
      (
        await asMember(o, "POST", `/api/agents/${writer.id}/revive`, {
          roomId: other,
        })
      ).status,
    ).toBe(200);
    expect(
      outcome(await send(o, tokenOf(sender.id), writer.id, "still there?")),
    ).toEqual(REFUSED);
  });

  it("ends when the agent that may reply is killed", async () => {
    const o = await office();
    const { sender, writer } = await replyOnlyPair(o);
    expect(
      (await send(o, tokenOf(writer.id), sender.id, "please check")).status,
    ).toBe(200);
    await waitUntil(
      () => received(o, sender.id, "please check") !== undefined,
      "the question delivered",
    );
    expect(
      (await asMember(o, "DELETE", `/api/agents/${sender.id}`)).status,
    ).toBe(204);
    expect(
      (
        await asMember(o, "POST", `/api/agents/${sender.id}/revive`, {
          roomId: o.room,
        })
      ).status,
    ).toBe(200);
    expect(
      outcome(await send(o, tokenOf(sender.id), writer.id, "back again")),
    ).toEqual(REFUSED);
  });
});

describe("a limited API token as the sender", () => {
  // An agent at Office holds agents, tasks and asks write: a token fits it
  // only with all three. The talk-to-agents preset has tasks read only.
  it("sends only to an agent at Chat or Office whose grant fits inside its areas, without a marker", async () => {
    const o = await office();
    const fixed = await mint(o, { areas: FIXED_AREAS });
    const talk = await mint(o, API_TOKEN_PRESETS.talkToAgents);
    const chat = await spawn(o, "Chat");
    await lower(o, chat, "chat");
    const atOffice = await spawn(o, "At office");
    await lower(o, atOffice, "office");
    // A token reaches no folder: Office is its highest stop.
    const folder = await spawn(o, "Folder");
    await lower(o, folder, "folder");
    const standard = await spawn(o, "Standard");

    await sendEach(o, fixed.bearer, [
      ["chat", chat, true],
      ["office", atOffice, true],
      ["folder", folder, false],
      ["standard", standard, false],
    ]);
    // A message that fits keeps the member's authority.
    const label = received(o, atOffice.id, "to office")!;
    expect(label).toContain(`(${fixed.id})`);
    expect(label).not.toContain(API_TOKEN_REPLIES_ONLY);

    // Tasks read is narrower than the agent's tasks write.
    expect(
      outcome(await send(o, talk.bearer, atOffice.id, "from talk")),
    ).toEqual(REFUSED);
    expect((await send(o, talk.bearer, chat.id, "from talk")).status).toBe(200);
  });

  // Task 5b055cf3: the fixed grant has the room chats at write. A sender
  // needs them at read: without them the agent would read room chats for
  // it; write is not needed, because the agent posts as itself.
  it("fits an agent at Office only with the room chats at read or more", async () => {
    const o = await office();
    const atOffice = await spawn(o, "At office");
    await lower(o, atOffice, "office");
    const { membersChat: _read, ...noChat } = FIXED_AREAS;
    const cases: Array<[string, Record<string, string>, boolean]> = [
      ["no room chats", noChat, false],
      ["room chats read", FIXED_AREAS, true],
      ["room chats write", { ...noChat, membersChat: "write" }, true],
    ];
    for (const [label, areas, fits] of cases) {
      const token = await mint(o, { areas });
      const res = await send(o, token.bearer, atOffice.id, `from ${label}`);
      expect({ label, ...outcome(res) }).toEqual(
        fits ? { label, status: 200, code: undefined } : { label, ...REFUSED },
      );
    }
  });

  it("is outside the rule when its pack already reaches everything", async () => {
    const o = await office();
    const standard = await spawn(o, "Standard");
    const talk = API_TOKEN_PRESETS.talkToAgents.areas;
    const cases: Array<[string, unknown, boolean]> = [
      ["no limits", undefined, true],
      ["rooms only", { rooms: [o.room] }, true],
      ["memory write", { areas: { ...talk, memory: "write" } }, true],
      ["files write", { areas: { ...talk, files: "write" } }, true],
      // Agents, agentManagement and asks write are what the rule bounds.
      [
        "agents, agentManagement and asks write",
        {
          areas: {
            ...talk,
            agentManagement: "write",
            asks: "write",
          },
        },
        false,
      ],
    ];
    for (const [label, limits, reaches] of cases) {
      const token = await mint(o, limits);
      const res = await send(o, token.bearer, standard.id, `from ${label}`);
      expect({ label, ...outcome(res) }).toEqual(
        reaches
          ? { label, status: 200, code: undefined }
          : { label, ...REFUSED },
      );
    }
  });

  it("replies to an agent that wrote to its inbox, marked replies only, and gives it no order", async () => {
    const o = await office();
    const talk = await mint(o, API_TOKEN_PRESETS.talkToAgents);
    const full = await mint(o);
    const writer = await spawn(o, "Lead");
    const spare = await spawn(o, "Spare");
    expect(
      (
        await asBearer(
          o,
          tokenOf(writer.id),
          "POST",
          `/api/api-token-inboxes/${talk.id}/messages`,
          { text: "result" },
        )
      ).status,
    ).toBe(200);

    expect((await send(o, talk.bearer, writer.id, "thanks")).status).toBe(200);
    await waitUntil(
      () => received(o, writer.id, "thanks") !== undefined,
      "the reply delivered",
    );
    expect(received(o, writer.id, "thanks")).toContain(
      `(${talk.id}, ${API_TOKEN_REPLIES_ONLY})`,
    );

    // Orders, not replies: refused by the rule even to the writer. A token
    // outside the rule passes the same route, so the rule is the reason.
    const orders: Array<[string, (id: string) => string, unknown]> = [
      ["POST", (id) => `/api/agents/${id}/new-conversation`, {}],
      ["POST", (id) => `/api/agents/${id}/handoff`, { text: "carry on" }],
      ["POST", (id) => `/api/agents/${id}/send-now`, {}],
      ["PATCH", (id) => `/api/agents/${id}/messages/no-such-entry`, {}],
      [
        "POST",
        (id) => `/api/agents/${id}/interactions/no-such-prompt/respond`,
        { value: "1" },
      ],
    ];
    for (const [method, path, body] of orders) {
      const refused = await asBearer(
        o,
        talk.bearer,
        method,
        path(writer.id),
        body,
      );
      expect({ path: path(writer.id), ...outcome(refused) }).toEqual({
        path: path(writer.id),
        ...REFUSED,
      });
      const open = await asBearer(o, full.bearer, method, path(spare.id), body);
      expect({ path: path(spare.id), refused: open.status === 403 }).toEqual({
        path: path(spare.id),
        refused: false,
      });
    }
  });
});

describe("the outbox of scheduled messages", () => {
  it("a limited token cancels only in the outbox of an agent that fits it; an agent at Folder still cancels in its own", async () => {
    const o = await office();
    const talk = await mint(o, { areas: FIXED_AREAS });
    const receiver = await spawn(o, "Receiver");
    await lower(o, receiver, "chat");
    const standard = await spawn(o, "Standard");
    const fitting = await spawn(o, "Fitting");
    await lower(o, fitting, "office");
    // An agent at Folder fits no agent at Folder, itself included: only its
    // own outbox lets it in.
    const folder = await spawn(o, "Folder");
    await lower(o, folder, "folder");
    const deliverAt = new Date(Date.now() + 3_600_000).toISOString();
    const schedule = async (from: AgentInfo): Promise<string> => {
      const res = await asBearer(
        o,
        tokenOf(from.id),
        "POST",
        `/api/agents/${receiver.id}/messages`,
        { text: `later from ${from.name}`, deliverAt },
      );
      expect({ from: from.name, status: res.status }).toEqual({
        from: from.name,
        status: 200,
      });
      return (res.body as { scheduledId: string }).scheduledId;
    };
    const outbox = async (agent: AgentInfo): Promise<string[]> => {
      const res = await asBearer(
        o,
        tokenOf(agent.id),
        "GET",
        `/api/agents/${agent.id}/scheduled-messages`,
      );
      expect(res.status).toBe(200);
      return (res.body as { scheduled: Array<{ id: string }> }).scheduled.map(
        (e) => e.id,
      );
    };
    const cancel = (bearer: string, agent: AgentInfo, id: string) =>
      asBearer(
        o,
        bearer,
        "DELETE",
        `/api/agents/${agent.id}/scheduled-messages/${id}`,
      );
    const fromStandard = [await schedule(standard), await schedule(standard)];
    const fromFitting = await schedule(fitting);
    const fromFolder = await schedule(folder);

    expect(
      outcome(await cancel(talk.bearer, standard, fromStandard[0])),
    ).toEqual(REFUSED);
    expect(outcome(await cancel(talk.bearer, folder, fromFolder))).toEqual(
      REFUSED,
    );
    expect(await outbox(standard)).toEqual(fromStandard);
    expect(await outbox(folder)).toEqual([fromFolder]);

    expect((await cancel(talk.bearer, fitting, fromFitting)).status).toBe(204);
    expect(await outbox(fitting)).toEqual([]);
    // Each agent still cancels in its own outbox.
    expect((await cancel(tokenOf(folder.id), folder, fromFolder)).status).toBe(
      204,
    );
    expect(
      (await cancel(tokenOf(standard.id), standard, fromStandard[0])).status,
    ).toBe(204);
    expect(await outbox(folder)).toEqual([]);
    expect(await outbox(standard)).toEqual([fromStandard[1]]);
  });
});

describe("what a sender with a pack spawns or revives", () => {
  it("a token spawns only an agent that fits it, and nothing is left of a refusal", async () => {
    const o = await office();
    const narrow = await mint(o, {
      areas: { agents: "write", agentManagement: "write" },
    });
    const wide = await mint(o, {
      areas: { ...FIXED_AREAS, agentManagement: "write" },
    });
    // The agent at Office gets the fixed grant: wider than the narrow token.
    const cases: Array<[string, string, Record<string, unknown>, boolean]> = [
      ["standard", narrow.bearer, {}, false],
      ["office narrow", narrow.bearer, { access: "office" }, false],
      ["office wide", wide.bearer, { access: "office" }, true],
      ["chat", narrow.bearer, { access: "chat" }, true],
    ];
    for (const [name, bearer, fields, fits] of cases) {
      const res = await asBearer(o, bearer, "POST", "/api/agents", {
        name,
        cwd: freshFolder(),
        roomId: o.room,
        agentType: "claude",
        ...fields,
      });
      expect({ name, ...outcome(res) }).toEqual(
        fits ? { name, status: 201, code: undefined } : { name, ...REFUSED },
      );
      expect({
        name,
        made: o.srv.agentManager.getAllAgents().some((a) => a.name === name),
      }).toEqual({ name, made: fits });
    }
  });

  // Task 1e0d0e5f: a replies-only token holds the full-access areas at read
  // at most, so such a write in its stored areas no longer takes it outside
  // the rule. Spawns and instructions it cannot write at all
  // (routes-api-token-replies.test.ts).
  it("a replies-only token stored with a full-access write opens files only of an agent that fits it, and still replies", async () => {
    const o = await office();
    const areas = {
      ...API_TOKEN_PRESETS.talkToAgents.areas,
      files: "read",
      office: "write",
    };
    const tokens: Array<[string, { bearer: string; id: string }]> = [
      ["custom", await mint(o, { areas, repliesOnly: true })],
      ["noAreas", await mint(o, { repliesOnly: true })],
    ];
    // The enabling condition: the same areas without the switch are outside
    // the rule, so they open a Standard agent's files.
    const control = await mint(o, { areas });
    const writer = await spawn(o, "Lead");
    const chat = await spawn(o, "Helper");
    await lower(o, chat, "chat");
    const readFile = (bearer: string, agent: AgentInfo) =>
      asBearer(
        o,
        bearer,
        "GET",
        `/api/agents/${agent.id}/file?path=missing.txt`,
      );
    expect({
      refused: (await readFile(control.bearer, writer)).status === 403,
    }).toEqual({ refused: false });

    const got: Record<string, unknown> = {};
    const want: Record<string, unknown> = {};
    for (const [label, token] of tokens) {
      // The writer wrote to the token first, so a send to it is a reply.
      expect(
        (
          await asBearer(
            o,
            tokenOf(writer.id),
            "POST",
            `/api/api-token-inboxes/${token.id}/messages`,
            { text: "result" },
          )
        ).status,
      ).toBe(200);
      const chatRead = await readFile(token.bearer, chat);
      got[label] = {
        standard: outcome(await readFile(token.bearer, writer)),
        chat: chatRead.status === 403 ? outcome(chatRead) : "passed",
        reply: outcome(await send(o, token.bearer, writer.id, "thanks")),
      };
      want[label] = {
        standard: REFUSED,
        chat: "passed",
        reply: { status: 200, code: undefined },
      };
    }
    expect(got).toEqual(want);
  });

  // The fixed grant has no agentManagement: an agent below Standard spawns
  // nothing, an agent at Chat included.
  it("an agent below Standard spawns no agent", async () => {
    const o = await office();
    const sender = await spawn(o, "Dispatcher");
    await lower(o, sender, "office");
    for (const [name, fields] of [
      ["standard child", {}],
      ["chat child", { access: "chat" }],
    ] as const) {
      const cwd = join(sender.cwd, name.replace(" ", "-"));
      mkdirSync(cwd);
      const res = await asBearer(o, tokenOf(sender.id), "POST", "/api/agents", {
        name,
        cwd,
        roomId: o.room,
        agentType: "claude",
        ...fields,
      });
      expect({ name, status: res.status }).toEqual({ name, status: 403 });
      expect({
        name,
        made: o.srv.agentManager.getAllAgents().some((a) => a.name === name),
      }).toEqual({ name, made: false });
    }
  });

  it("a token revives only an agent that fits it", async () => {
    const o = await office();
    const token = await mint(o, {
      areas: { ...FIXED_AREAS, agentManagement: "write" },
    });
    const standard = await spawn(o, "Standard");
    const fitting = await spawn(o, "Fitting");
    await lower(o, fitting, "office");
    for (const agent of [standard, fitting]) {
      expect(
        (await asMember(o, "DELETE", `/api/agents/${agent.id}`)).status,
      ).toBe(204);
    }
    const revive = (agent: AgentInfo) =>
      asBearer(o, token.bearer, "POST", `/api/agents/${agent.id}/revive`, {
        roomId: o.room,
      });
    expect(outcome(await revive(standard))).toEqual(REFUSED);
    expect(
      o.srv.agentManager.getAllAgents().some((a) => a.id === standard.id),
    ).toBe(false);
    expect((await revive(fitting)).status).toBe(200);
    expect(
      o.srv.agentManager.getAllAgents().some((a) => a.id === fitting.id),
    ).toBe(true);
  });
});

describe("a scheduled message from an agent below Standard", () => {
  // The fire enqueues the entry as the agent's message (scheduled-messages.ts
  // tick).
  const fire = (o: Office, sender: AgentInfo, toId: string, text: string) =>
    o.srv.agentManager.enqueueMessage(toId, {
      sender: {
        kind: "agent",
        agentId: sender.id,
        agentName: sender.name,
        roomName: "Room",
      },
      text,
      scheduledFor: Date.now() - 1_000,
    });

  it("is held to its manager's rooms at scheduling, and again at delivery", async () => {
    const o = await office();
    const { sender, writer: hidden, other } = await replyOnlyPair(o);
    const target = await spawn(o, "Target");
    const deliverAt = new Date(Date.now() + 3_600_000).toISOString();
    const schedule = (toId: string) =>
      asBearer(o, tokenOf(sender.id), "POST", `/api/agents/${toId}/messages`, {
        text: "later",
        deliverAt,
      });
    expect(outcome(await schedule(hidden.id))).toEqual(REFUSED);
    expect((await schedule(target.id)).status).toBe(200);

    expect(fire(o, sender, target.id, "in the room")).toMatchObject({
      ok: true,
    });
    await waitUntil(
      () => received(o, target.id, "in the room") !== undefined,
      "the first one delivered",
    );
    expect(
      (
        await asMember(o, "POST", `/api/agents/${target.id}/move`, {
          targetRoomId: other,
        })
      ).status,
    ).toBe(200);
    expect(fire(o, sender, target.id, "after the move")).toMatchObject({
      ok: false,
      status: 403,
      error: NOT_FIT,
    });
    await Bun.sleep(50);
    expect(received(o, target.id, "after the move")).toBeUndefined();
  });

  it("whose sender was killed: the same rooms, and the same limited mark", async () => {
    const o = await office();
    const { sender, writer: hidden } = await replyOnlyPair(o);
    const target = await spawn(o, "Target");
    expect(
      (await asMember(o, "DELETE", `/api/agents/${sender.id}`)).status,
    ).toBe(204);
    // The enabling state: no live token.
    expect(getAgentTokenRaw(sender.id) ?? null).toBeNull();
    expect(fire(o, sender, hidden.id, "to hidden")).toMatchObject({
      ok: false,
      status: 403,
      error: NOT_FIT,
    });
    expect(fire(o, sender, target.id, "after the kill")).toMatchObject({
      ok: true,
    });
    await waitUntil(
      () => received(o, target.id, "after the kill") !== undefined,
      "delivered",
    );
    expect(received(o, target.id, "after the kill")).toContain(
      limitedLabel(sender.id),
    );
  });
});

describe("tasks and asks from a limited API token", () => {
  it("a task it creates or edits is marked limited", async () => {
    const o = await office();
    const token = await mint(o, { areas: { tasks: "write" } });
    const full = await mint(o);
    const created = await asBearer(o, token.bearer, "POST", "/api/tasks", {
      title: "From the contractor",
    });
    expect(created.status).toBe(201);
    expect(limitedOf(created.body)).toBe(true);

    const memberTask = (
      await asMember(o, "POST", "/api/tasks", { title: "The member's task" })
    ).body as TaskItem;
    expect(limitedOf(memberTask)).toBe(false);
    const edited = await asBearer(
      o,
      token.bearer,
      "PATCH",
      `/api/tasks/${memberTask.id}`,
      { version: memberTask.version, description: "do it my way" },
    );
    expect(edited.status).toBe(200);
    expect(limitedOf(edited.body)).toBe(true);

    // A claim without an assignee and a completion carry no text: the task
    // keeps its mark as it was.
    const other = (
      await asMember(o, "POST", "/api/tasks", { title: "Another task" })
    ).body as TaskItem;
    expect(
      (
        await asBearer(
          o,
          token.bearer,
          "POST",
          `/api/tasks/${other.id}/claim`,
          {},
        )
      ).status,
    ).toBe(200);
    const done = await asBearer(
      o,
      token.bearer,
      "POST",
      `/api/tasks/${other.id}/done`,
    );
    expect(done.status).toBe(200);
    expect(limitedOf(done.body)).toBe(false);

    const fromFull = await asBearer(o, full.bearer, "POST", "/api/tasks", {
      title: "From a full token",
    });
    expect(fromFull.status).toBe(201);
    expect(limitedOf(fromFull.body)).toBe(false);
  });

  it("its answer to an ask is marked replies only when the asking agent does not fit it", async () => {
    const o = await office();
    const token = await mint(o, { areas: FIXED_AREAS });
    const standard = await spawn(o, "Standard");
    const fitting = await spawn(o, "Fitting");
    await lower(o, fitting, "office");
    const answer = async (agent: AgentInfo, text: string) => {
      const ask = await asBearer(
        o,
        tokenOf(agent.id),
        "POST",
        `/api/agents/${agent.id}/asks`,
        { prompt: `Question from ${agent.name}?` },
      );
      expect(ask.status).toBe(201);
      const reply = await asBearer(
        o,
        token.bearer,
        "POST",
        `/api/asks/${(ask.body as { id: string }).id}/reply`,
        { text },
      );
      expect(reply.status).toBe(204);
      await waitUntil(
        () => received(o, agent.id, text) !== undefined,
        `${agent.name} got the answer`,
      );
      return received(o, agent.id, text)!;
    };
    expect(await answer(standard, "yes from the token")).toContain(
      `, ${API_TOKEN_REPLIES_ONLY})`,
    );
    expect(await answer(fitting, "no from the token")).not.toContain(
      API_TOKEN_REPLIES_ONLY,
    );
  });
});
