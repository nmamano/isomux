// The access slider (task e77304b1) through the real HTTP server: the member's
// agents.setAccess route, the fixed grant as limits on the agent's token
// (task 82da687b: one grant at office, folder and web, no per-agent pack), the tasks
// an agent below Standard may change, and /mcp for its token. The agent below
// Standard has no shell, so /mcp is its only way into the office; REST with
// its token shows what the executor enforces under every tool.

import { afterEach, describe, expect, it } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { homedir, tmpdir } from "os";
import { join } from "path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startTestServer, type TestServer } from "./harness.ts";
import { FakeBackend } from "./fake-backend.ts";
import { getUserByName } from "../users.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { takeOfficeCalls } from "../usage-split.ts";
import { officeAuditStore } from "../audit-store.ts";
import { createMessageLog } from "../messaging/message-log.ts";
import { CHAT, note } from "./message-log-fixture.ts";
import { writeRoutes } from "../whatsapp/routes-store.ts";
import { openChatLog } from "../whatsapp/chat-log.ts";
import { API_ROUTES } from "../routes/table.ts";
import { decide } from "../policy/core.ts";
import { routeRequest } from "../policy/facts.ts";
import {
  ATTACHMENT_NOT_ALLOWED,
  FOLDER_NOT_ALLOWED,
} from "../../shared/agent-access.ts";
import type { MessageLogPage } from "../../shared/message-log.ts";
import { AGENT_SENDER_LIMITED } from "../../shared/identity.ts";
import type { AgentInfo, TaskItem } from "../../shared/types.ts";
import { SpawnAccessRefusedError, type SpawnAccess } from "../agent-manager.ts";
import {
  FOLDER_FILES_MCP_PATH,
  FOLDER_FILES_MCP_SERVER,
} from "../folder-mcp-endpoint.ts";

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
// refuse a folder that holds the state or another agent's folder.
function freshFolder(): string {
  const dir = mkdtempSync(join(tmpdir(), "agent-access-"));
  folders.push(dir);
  return dir;
}

interface Office {
  srv: TestServer;
  session: string;
  username: string;
  userId: string;
  room: string;
}

async function office(fakeBackend?: FakeBackend): Promise<Office> {
  const srv = await startTestServer(fakeBackend ? { fakeBackend } : {});
  server = srv;
  const owner = await srv.seedOwner("Morgan");
  return {
    srv,
    session: owner.rawSessionId,
    username: owner.username,
    userId: getUserByName(owner.username)!.id,
    room: srv.agentManager.getRooms()[0].id,
  };
}

async function spawn(
  o: Office,
  name: string,
  agentType: AgentInfo["agentType"] = "claude",
  roomId = o.room,
  modelFamily?: string,
): Promise<AgentInfo> {
  const agent = await o.srv.agentManager.spawn(
    name,
    freshFolder(),
    "default",
    undefined,
    undefined,
    roomId,
    undefined,
    modelFamily,
    undefined,
    o.username,
    agentType,
    undefined,
    o.userId,
  );
  if (!agent) throw new Error(`spawn failed: ${name}`);
  return agent;
}

interface Res {
  status: number;
  body: unknown;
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

async function asToken(
  o: Office,
  token: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<Res> {
  const res = await fetch(`${o.srv.baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

const errCode = (body: unknown): string | undefined =>
  (body as { error?: { code?: string } } | null)?.error?.code;

const errMessage = (body: unknown): string =>
  (body as { error?: { message?: string } } | null)?.error?.message ?? "";

function setAccess(o: Office, agentId: string, body: unknown): Promise<Res> {
  return asMember(o, "PUT", `/api/agents/${agentId}/access`, body);
}

function tokenOf(agentId: string): string {
  const token = getAgentTokenRaw(agentId);
  if (!token) throw new Error(`no live token for ${agentId}`);
  return token;
}

function agentOf(srv: TestServer, id: string): AgentInfo {
  const agent = srv.agentManager.getAllAgents().find((a) => a.id === id);
  if (!agent) throw new Error(`agent ${id} not found`);
  return agent;
}

// The slider fields of an agent as the wire shows them. The record carries
// no pack (task 82da687b): `pack` reads true when the key is there at all.
function sliderOf(agent: AgentInfo) {
  return {
    access: agent.access,
    pack: "pack" in agent,
    privileged: agent.privileged ?? false,
  };
}

async function waitUntil(pred: () => boolean, label: string) {
  const deadline = Date.now() + 3_000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await Bun.sleep(10);
  }
}

const TASKS_READ = { areas: { tasks: "read" } } as const;

// The one grant of an agent at office, folder and web (task 82da687b).
const FIXED_GRANT = {
  areas: {
    agents: "write",
    tasks: "write",
    asks: "write",
    // The room chats (task 5b055cf3).
    membersChat: "write",
  },
} as const;

// The stored agent records, as an older release or a hand edit left them.
function editPersistedAgent(
  srv: TestServer,
  id: string,
  edit: (agent: Record<string, unknown>) => void,
): void {
  const path = join(srv.stateRoot, "agents.json");
  const rooms = JSON.parse(readFileSync(path, "utf-8")) as {
    agents: Record<string, unknown>[];
  }[];
  const agent = rooms.flatMap((room) => room.agents).find((a) => a.id === id);
  if (!agent) throw new Error(`agent ${id} not in agents.json`);
  edit(agent);
  writeFileSync(path, JSON.stringify(rooms, null, 2));
}

// What the token of an agent at a stop with the fixed grant opens: tasks
// write and agents, never logs (its own system prompt is a logs read).
async function expectFixedGrant(o: Office, agentId: string, label: string) {
  const token = tokenOf(agentId);
  const write = await asToken(o, token, "POST", "/api/tasks", {
    title: `fixed grant ${label}`,
  });
  const agents = await asToken(o, token, "GET", "/agents");
  const logs = await asToken(
    o,
    token,
    "GET",
    `/api/agents/${agentId}/system-prompt`,
  );
  expect({
    label,
    taskWrite: write.status,
    agents: agents.status,
    logs: logs.status,
  }).toEqual({ label, taskWrite: 201, agents: 200, logs: 403 });
}

describe("agents.setAccess", () => {
  it("moves an agent to a stop with the fixed grant: the wire, the token and a restart follow", async () => {
    const o = await office();
    const agent = await spawn(o, "Triage");
    const before = tokenOf(agent.id);

    const moved = await setAccess(o, agent.id, { access: "folder" });
    expect(moved.status).toBe(200);
    const wire = (moved.body as { agent: AgentInfo }).agent;
    expect(sliderOf(wire)).toEqual({
      access: "folder",
      pack: false,
      privileged: false,
    });
    expect(sliderOf(agentOf(o.srv, agent.id))).toEqual(sliderOf(wire));

    // The move rotates the token: the old one no longer opens anything.
    expect((await asToken(o, before, "GET", "/api/tasks")).status).toBe(401);
    const after = tokenOf(agent.id);
    expect(after).not.toBe(before);
    await expectFixedGrant(o, agent.id, "after the move");

    // A cold boot reads the stop back and mints the boot token with the
    // fixed grant.
    const srv2 = await o.srv.restart();
    server = srv2;
    const o2 = { ...o, srv: srv2 };
    expect(sliderOf(agentOf(srv2, agent.id))).toEqual({
      access: "folder",
      pack: false,
      privileged: false,
    });
    await expectFixedGrant(o2, agent.id, "after a restart");
  });

  // State saved before task 82da687b: an agent record with a pack, narrow or
  // wide. Old state stays readable, and the stored pack decides nothing.
  it("an agent saved with a pack boots with the fixed grant and saves no pack", async () => {
    const o = await office();
    const narrow = await spawn(o, "Narrow");
    const wide = await spawn(o, "Wide");
    expect((await setAccess(o, narrow.id, { access: "office" })).status).toBe(
      200,
    );
    expect((await setAccess(o, wide.id, { access: "web" })).status).toBe(200);
    editPersistedAgent(o.srv, narrow.id, (agent) => {
      agent.pack = { areas: { asks: "write" } };
    });
    editPersistedAgent(o.srv, wide.id, (agent) => {
      agent.pack = { areas: { logs: "read", tasks: "read" }, rooms: ["r-x"] };
    });
    // The enabling condition: the file holds both packs at the restart.
    const stored = readFileSync(join(o.srv.stateRoot, "agents.json"), "utf-8");
    expect(stored.includes('"asks": "write"')).toBe(true);
    expect(stored.includes('"r-x"')).toBe(true);
    const srv2 = await o.srv.restart();
    server = srv2;
    const o2 = { ...o, srv: srv2 };
    for (const [agent, access] of [
      [narrow, "office"],
      [wide, "web"],
    ] as const) {
      expect(sliderOf(agentOf(srv2, agent.id))).toEqual({
        access,
        pack: false,
        privileged: false,
      });
      await expectFixedGrant(o2, agent.id, agent.name);
    }
  });

  it("kill and revive keep the stop and the fixed grant", async () => {
    const o = await office();
    const agent = await spawn(o, "Triage");
    expect((await setAccess(o, agent.id, { access: "office" })).status).toBe(
      200,
    );
    expect(
      (await asMember(o, "DELETE", `/api/agents/${agent.id}`)).status,
    ).toBe(204);
    const revived = await asMember(
      o,
      "POST",
      `/api/agents/${agent.id}/revive`,
      {
        roomId: o.room,
      },
    );
    expect(revived.status).toBe(200);
    expect(sliderOf(agentOf(o.srv, agent.id))).toEqual({
      access: "office",
      pack: false,
      privileged: false,
    });
    await expectFixedGrant(o, agent.id, "after a revive");
  });

  // A caller that asks for a pack must not get a wider grant than it asked
  // for without being told: any pack is refused, the fixed grant's own areas
  // included, and the error names the field.
  it("refuses a body with a pack or an unknown stop, and changes nothing", async () => {
    const o = await office();
    const agent = await spawn(o, "Triage");
    const before = tokenOf(agent.id);
    const packBodies = [
      { access: "office", pack: TASKS_READ },
      {
        access: "folder",
        pack: { areas: { agents: "write", tasks: "write", asks: "write" } },
      },
      { access: "web", pack: { rooms: [o.room] } },
      { access: "standard", pack: TASKS_READ },
      { access: "chat", pack: TASKS_READ },
    ];
    for (const body of [
      ...packBodies,
      { access: "root" },
      { privileged: true },
    ]) {
      const res = await setAccess(o, agent.id, body);
      expect({ body, status: res.status, code: errCode(res.body) }).toEqual({
        body,
        status: 422,
        code: "invalid_request",
      });
      if ("pack" in body)
        expect({
          body,
          namesPack: errMessage(res.body).includes("pack"),
        }).toEqual({ body, namesPack: true });
    }
    expect(sliderOf(agentOf(o.srv, agent.id)).access ?? "standard").toBe(
      "standard",
    );
    expect(tokenOf(agent.id)).toBe(before);
  });

  it("setPrivileged on an agent below Standard is a 409 either way; the slider moves it up", async () => {
    const o = await office();
    const agent = await spawn(o, "Triage");
    expect((await setAccess(o, agent.id, { access: "folder" })).status).toBe(
      200,
    );
    const token = tokenOf(agent.id);
    for (const privileged of [false, true]) {
      const res = await asMember(
        o,
        "PUT",
        `/api/agents/${agent.id}/privileged`,
        {
          privileged,
        },
      );
      expect({ privileged, status: res.status }).toEqual({
        privileged,
        status: 409,
      });
    }
    expect(sliderOf(agentOf(o.srv, agent.id)).access).toBe("folder");
    expect(tokenOf(agent.id)).toBe(token);

    const up = await setAccess(o, agent.id, { access: "privileged" });
    expect(up.status).toBe(200);
    expect(sliderOf((up.body as { agent: AgentInfo }).agent)).toEqual({
      access: "privileged",
      pack: false,
      privileged: true,
    });
    // At Privileged, setPrivileged is the switch it always was.
    const down = await asMember(
      o,
      "PUT",
      `/api/agents/${agent.id}/privileged`,
      {
        privileged: false,
      },
    );
    expect(down.status).toBe(200);
    expect(sliderOf(agentOf(o.srv, agent.id))).toEqual({
      access: "standard",
      pack: false,
      privileged: false,
    });
  });

  // OpenCode runs every stop (merge C2), Codex only with a proven model. The
  // rule is engineRunsAccess with the RESOLVED model: an agent that named none
  // is judged on Codex's default, which is proven.
  it("Claude and OpenCode go below Standard, and Codex at every stop with a proven model", async () => {
    const o = await office();
    const OFFICE = { access: "office" };
    const cases: [
      string,
      AgentInfo["agentType"],
      string | undefined,
      Record<string, unknown>,
      number,
    ][] = [
      // OpenCode runs every stop, whatever the model (merge C2).
      ["opencode at office", "opencode", undefined, OFFICE, 200],
      ["opencode at chat", "opencode", undefined, { access: "chat" }, 200],
      ["opencode at folder", "opencode", undefined, { access: "folder" }, 200],
      ["codex on its default model at office", "codex", undefined, OFFICE, 200],
      [
        "codex on gpt-5.6-sol at chat",
        "codex",
        "gpt-5.6-sol",
        { access: "chat" },
        422,
      ],
      [
        "codex on gpt-5.5 at folder",
        "codex",
        "gpt-5.5",
        { access: "folder" },
        200,
      ],
      [
        "codex on gpt-5.6-sol at folder",
        "codex",
        "gpt-5.6-sol",
        { access: "folder" },
        422,
      ],
      ["codex on gpt-5.5 at web", "codex", "gpt-5.5", { access: "web" }, 200],
      [
        "codex on gpt-5.6-sol at web",
        "codex",
        "gpt-5.6-sol",
        { access: "web" },
        422,
      ],
      ["codex on gpt-5.5 at office", "codex", "gpt-5.5", OFFICE, 200],
      ["codex on gpt-5.5 at chat", "codex", "gpt-5.5", { access: "chat" }, 200],
    ];
    for (const [label, agentType, model, grant, status] of cases) {
      const agent = await spawn(o, label, agentType, o.room, model);
      const before = tokenOf(agent.id);
      const res = await setAccess(o, agent.id, grant);
      expect({ label, ...outcome(res) }).toMatchObject({
        label,
        status,
        ...(status === 422 ? { code: "engine_below_standard" } : {}),
      });
      const after = agentOf(o.srv, agent.id);
      expect({ label, access: after.access ?? "standard" } as {
        label: string;
        access: unknown;
      }).toEqual({
        label,
        access: status === 200 ? grant.access : "standard",
      });
      if (status === 422) expect(tokenOf(agent.id)).toBe(before);
    }
  });

  it("an agent below Standard changes engine or model only to one that runs its stop", async () => {
    const o = await office();
    const claude = await spawn(o, "On claude");
    expect((await setAccess(o, claude.id, { access: "office" })).status).toBe(
      200,
    );
    const refused: [string, string, Record<string, unknown>][] = [
      // No model named, and this office cannot read the login's list.
      ["codex", "PATCH", { agentType: "codex" }],
      [
        "codex on gpt-5.6-sol",
        "PATCH",
        { agentType: "codex", modelFamily: "gpt-5.6-sol" },
      ],
      ["codex at a new conversation", "POST", { agentType: "codex" }],
    ];
    for (const [label, method, body] of refused) {
      const path =
        method === "PATCH"
          ? `/api/agents/${claude.id}`
          : `/api/agents/${claude.id}/new-conversation`;
      const res = await asMember(o, method, path, body);
      expect({ label, ...outcome(res) }).toMatchObject({
        label,
        status: 422,
        code: "engine_below_standard",
      });
      expect({ label, agentType: agentOf(o.srv, claude.id).agentType }).toEqual(
        { label, agentType: "claude" },
      );
    }

    const switched = await asMember(o, "PATCH", `/api/agents/${claude.id}`, {
      agentType: "codex",
      modelFamily: "gpt-5.5",
    });
    expect(switched.status).toBe(200);
    expect({
      agentType: agentOf(o.srv, claude.id).agentType,
      modelFamily: agentOf(o.srv, claude.id).modelFamily,
      access: agentOf(o.srv, claude.id).access,
    }).toEqual({
      agentType: "codex",
      modelFamily: "gpt-5.5",
      access: "office",
    });

    // On Codex at office, another model is refused and the model stays.
    const model = await asMember(o, "PATCH", `/api/agents/${claude.id}`, {
      modelFamily: "gpt-5.6-sol",
    });
    expect(outcome(model)).toMatchObject({
      status: 422,
      code: "engine_below_standard",
    });
    expect(agentOf(o.srv, claude.id).modelFamily).toBe("gpt-5.5");

    // Back at Standard, the same switches go through.
    expect((await setAccess(o, claude.id, { access: "standard" })).status).toBe(
      200,
    );
    const free = await asMember(o, "PATCH", `/api/agents/${claude.id}`, {
      modelFamily: "gpt-5.6-sol",
    });
    expect(free.status).toBe(200);
    expect(agentOf(o.srv, claude.id).modelFamily).toBe("gpt-5.6-sol");
  });

  it("a move down ends the running turn and rebuilds the session on the new token; a move up rebuilds it too", async () => {
    const o = await office(new FakeBackend({ session: { manualSend: true } }));
    const agent = await spawn(o, "Worker");
    const sessions = () =>
      o.srv.fakeBackend.sessions.filter((s) => s.opts.agentId === agent.id);

    void o.srv.agentManager
      .sendMessage(agent.id, "long job", "tester")
      .catch(() => {});
    await waitUntil(
      () =>
        sessions().length === 1 &&
        sessions()[0].sent.some((m) => m.text.includes("long job")) &&
        agentOf(o.srv, agent.id).state === "thinking",
      "turn running",
    );
    const running = sessions()[0];

    const down = await setAccess(o, agent.id, { access: "folder" });
    expect(down.status).toBe(200);
    // By the time the route answers, the Standard session is gone and its
    // turn is over.
    expect(running.closed || running.abortCount > 0).toBe(true);
    expect(sessions()).toHaveLength(2);
    expect(sessions()[1].opts.env?.ISOMUX_AGENT_TOKEN).toBe(tokenOf(agent.id));
    await waitUntil(
      () => agentOf(o.srv, agent.id).state !== "thinking",
      "the turn ended",
    );

    // Up: no turn to end, but the session is rebuilt for the new tools.
    const up = await setAccess(o, agent.id, { access: "standard" });
    expect(up.status).toBe(200);
    expect(sessions()).toHaveLength(3);
    expect(sessions()[1].closed).toBe(true);
    expect(sessions()[2].opts.env?.ISOMUX_AGENT_TOKEN).toBe(tokenOf(agent.id));
  });
});

describe("the fixed grant limits the agent's token", () => {
  it("at Chat the token opens no area", async () => {
    const o = await office();
    const agent = await spawn(o, "Chatter");
    expect((await setAccess(o, agent.id, { access: "chat" })).status).toBe(200);
    expect(sliderOf(agentOf(o.srv, agent.id))).toEqual({
      access: "chat",
      pack: false,
      privileged: false,
    });
    const token = tokenOf(agent.id);
    for (const path of ["/api/tasks", "/agents", "/api/asks"]) {
      const res = await asToken(o, token, "GET", path);
      expect({ path, status: res.status }).toEqual({ path, status: 403 });
    }
    // The agent reference is "always": the refusals above are the stop's.
    expect(
      (await asToken(o, token, "GET", "/api/agent-reference")).status,
    ).toBe(200);
  });

  // No room limit: the token reaches every room its manager can access.
  it("the token sees the agents of every room of its manager", async () => {
    const o = await office();
    const other = o.srv.agentManager.createRoom("Other");
    const inHome = await spawn(o, "Home peer");
    const inOther = await spawn(o, "Other peer", "claude", other);
    const agent = await spawn(o, "Triage");
    expect((await setAccess(o, agent.id, { access: "office" })).status).toBe(
      200,
    );
    const listed = await asToken(o, tokenOf(agent.id), "GET", "/agents");
    expect(listed.status).toBe(200);
    const ids = (listed.body as AgentInfo[]).map((a) => a.id);
    expect(ids).toContain(inOther.id);
    expect(ids).toContain(inHome.id);
  });

  it("asks write opens the agent's own asks, never a member's answer", async () => {
    const o = await office();
    const agent = await spawn(o, "Triage");
    expect((await setAccess(o, agent.id, { access: "office" })).status).toBe(
      200,
    );
    const token = tokenOf(agent.id);
    const opened = await asToken(
      o,
      token,
      "POST",
      `/api/agents/${agent.id}/asks`,
      {
        prompt: "Archive this email?",
        options: ["Yes", "No"],
      },
    );
    expect(opened.status).toBe(201);
    const askId = (opened.body as { id: string }).id;

    // The fixed grant has asks write, so a refusal of the reply is the
    // member-only guard, not the grant.
    const reply = API_ROUTES.find((r) => r.opId === "asks.reply")!;
    expect(
      decide(routeRequest("route.area", FIXED_GRANT, reply.tokenArea)).allow,
    ).toBe(true);
    const answered = await asToken(
      o,
      token,
      "POST",
      `/api/asks/${askId}/reply`,
      {
        text: "Yes",
      },
    );
    expect(answered.status).toBe(403);
    // The ask is still open for the member.
    const open = await asMember(o, "GET", "/api/asks");
    expect((open.body as Array<{ id: string }>).map((a) => a.id)).toContain(
      askId,
    );
  });
});

// The task wire carries the marker as `limited: true`.
const limitedOf = (task: TaskItem) =>
  (task as unknown as Record<string, unknown>).limited === true;

describe("tasks of an agent below Standard", () => {
  it("are marked, and it updates, claims and completes only the tasks it created", async () => {
    const o = await office();
    const agent = await spawn(o, "Triage");
    const standard = await spawn(o, "Peer");
    expect((await setAccess(o, agent.id, { access: "office" })).status).toBe(
      200,
    );
    const token = tokenOf(agent.id);

    const mine = await asToken(o, token, "POST", "/api/tasks", {
      title: "Sort the inbox",
    });
    expect(mine.status).toBe(201);
    const task = mine.body as TaskItem;
    expect(limitedOf(task)).toBe(true);
    // The list and a read show the marker too.
    const listed = (await asMember(o, "GET", "/api/tasks")).body as TaskItem[];
    expect(limitedOf(listed.find((t) => t.id === task.id)!)).toBe(true);
    expect(
      limitedOf(
        (await asMember(o, "GET", `/api/tasks/${task.id}`)).body as TaskItem,
      ),
    ).toBe(true);

    // A body cannot set or clear the marker.
    const peerTask = await asToken(
      o,
      tokenOf(standard.id),
      "POST",
      "/api/tasks",
      {
        title: "A peer's task",
        limited: true,
      },
    );
    expect(peerTask.status).toBe(201);
    expect(limitedOf(peerTask.body as TaskItem)).toBe(false);
    const memberTask = await asMember(o, "POST", "/api/tasks", {
      title: "The member's task",
    });
    expect(memberTask.status).toBe(201);

    // Its own task: update, claim, complete.
    const updated = await asToken(o, token, "PATCH", `/api/tasks/${task.id}`, {
      version: task.version,
      description: "by sender",
    });
    expect(updated.status).toBe(200);
    expect(limitedOf(updated.body as TaskItem)).toBe(true);
    expect(
      (await asToken(o, token, "POST", `/api/tasks/${task.id}/claim`, {}))
        .status,
    ).toBe(200);
    expect(
      (await asToken(o, token, "POST", `/api/tasks/${task.id}/done`)).status,
    ).toBe(200);

    // Anyone else's task: refused, and unchanged.
    for (const other of [peerTask.body, memberTask.body] as TaskItem[]) {
      const attempts = [
        await asToken(o, token, "PATCH", `/api/tasks/${other.id}`, {
          version: other.version,
          title: "taken over",
        }),
        await asToken(o, token, "POST", `/api/tasks/${other.id}/claim`, {}),
        await asToken(o, token, "POST", `/api/tasks/${other.id}/done`),
      ];
      expect(attempts.map((r) => r.status)).toEqual([403, 403, 403]);
      const now = (await asMember(o, "GET", `/api/tasks/${other.id}`))
        .body as TaskItem;
      expect(now.version).toBe(other.version);
    }
  });
});

interface ToolResult {
  isError?: boolean;
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: unknown;
}

async function connect(o: Office, token: string): Promise<Client> {
  const client = new Client({ name: "agent-access-test", version: "0.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${o.srv.baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  clients.push(client);
  return client;
}

async function mcpStatus(o: Office, token: string): Promise<number> {
  const res = await fetch(`${o.srv.baseUrl}/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "raw", version: "0" },
      },
    }),
  });
  await res.body?.cancel();
  return res.status;
}

function toolJson<T>(result: ToolResult): T {
  const text = (result.content ?? [])
    .filter((part) => part.type === "text")
    .map((part) => part.text ?? "")
    .join("\n");
  expect({ isError: !!result.isError, text }).toMatchObject({ isError: false });
  if (result.structuredContent !== undefined)
    return result.structuredContent as T;
  return JSON.parse(text) as T;
}

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  return (await client.callTool({ name, arguments: args })) as ToolResult;
}

// The office tools of the fixed grant. messaging_reply drafts an ask (task
// d03a61d8): the asks area, for every agent; the route refuses one with no
// row. read_replies is an API token's inbox: never an agent's.
const FIXED_TOOLS = [
  "list_agents",
  "send_message",
  // An API token of its manager (task 4e85b97d): no shell for the route.
  "message_api_token",
  // Its own voice call (task c34d333c): these agents have no shell for the route.
  "end_call",
  "get_task",
  "list_tasks",
  "claim_task",
  "complete_task",
  "create_task",
  "update_task",
  "delete_ask",
  "edit_ask",
  "list_my_asks",
  "open_ask",
  "messaging_reply",
  "messaging_edit",
  "messaging_delete",
  // An email of its Gmail route, to an agent that the member listed (task
  // 1afcdfba): the only way from such an agent to one with a shell.
  "messaging_pass_on",
  "messaging_read",
  "messaging_routes",
  // The message log (task eea114cc): these agents have no shell for the route.
  "messaging_log",
  // The room chats (task 5b055cf3): no pin, upload, file or read-marker tool.
  "room_chat_read",
  "room_chat_post",
  "room_chat_edit",
  "room_chat_delete",
  "room_chat_thumbs_up",
].sort();

describe("/mcp for an agent below Standard", () => {
  // The fixed grant (task 82da687b): agents, tasks and asks write, no logs,
  // so never read_conversation.
  it("takes the token at office, folder and web only, and lists the tools of the fixed grant", async () => {
    const o = await office();
    const agent = await spawn(o, "Triage");

    // The API tokens it may write to are listed at the same stops: Standard
    // and Privileged get a token's id from its label or from the member.
    const tokenList = () =>
      asToken(o, tokenOf(agent.id), "GET", "/api/api-token-inboxes");

    // Standard, Privileged and Chat tokens are refused.
    expect(await mcpStatus(o, tokenOf(agent.id))).toBe(403);
    expect((await tokenList()).status).toBe(403);
    expect(
      (await setAccess(o, agent.id, { access: "privileged" })).status,
    ).toBe(200);
    expect(await mcpStatus(o, tokenOf(agent.id))).toBe(403);
    expect((await tokenList()).status).toBe(403);
    expect((await setAccess(o, agent.id, { access: "chat" })).status).toBe(200);
    expect(await mcpStatus(o, tokenOf(agent.id))).toBe(403);
    expect((await tokenList()).status).toBe(403);

    for (const access of ["office", "folder", "web"] as const) {
      const res = await setAccess(o, agent.id, { access });
      expect({ access, status: res.status }).toEqual({ access, status: 200 });
      const { tools } = await (await connect(o, tokenOf(agent.id))).listTools();
      expect({ access, tools: tools.map((t) => t.name).sort() }).toEqual({
        access,
        tools: FIXED_TOOLS,
      });
      expect(await tokenList()).toEqual({ status: 200, body: { tokens: [] } });
    }
  });

  it("drafts a WhatsApp reply to its own row as an ask the member sees; a row it does not have is an error", async () => {
    const o = await office();
    const agent = await spawn(o, "Replier");
    expect((await setAccess(o, agent.id, { access: "office" })).status).toBe(
      200,
    );
    writeRoutes(o.srv.stateRoot, o.userId, {
      phone: "447700900111",
      routes: [
        {
          id: "r1",
          chat: "447700900123@s.whatsapp.net",
          group: false,
          name: "Mom",
          agentId: agent.id,
          createdAt: 1,
        },
      ],
    });
    const client = await connect(o, tokenOf(agent.id));
    const drafted = toolJson<{ askId: string }>(
      await call(client, "messaging_reply", {
        routeId: "r1",
        text: "see you at 5",
      }),
    );
    const memberAsks = (await asMember(o, "GET", "/api/asks")).body as Array<{
      id: string;
      agentId: string;
    }>;
    expect(memberAsks.find((a) => a.id === drafted.askId)?.agentId).toBe(
      agent.id,
    );
    const refused = await call(client, "messaging_reply", {
      routeId: "r2",
      text: "hi",
    });
    expect(refused.isError).toBe(true);
    expect((await asMember(o, "GET", "/api/asks")).body).toHaveLength(1);

    // Discord's fields (task 7fd44c30, slice 2): optional in the tool, and
    // passed on, so the WhatsApp row refuses them and nothing opens.
    const tool = (await client.listTools()).tools.find(
      (t) => t.name === "messaging_reply",
    );
    const schema = tool?.inputSchema as {
      properties?: Record<string, unknown>;
      required?: string[];
    };
    expect(Object.keys(schema.properties ?? {}).sort()).toEqual([
      "channelId",
      "files",
      "replyTo",
      "routeId",
      "text",
    ]);
    expect([...(schema.required ?? [])].sort()).toEqual(["routeId", "text"]);
    // Files too (task cf48e9d0): a tool that dropped them would draft.
    for (const extra of [
      { channelId: "1300000000000000002" },
      { replyTo: "1700000000000000001" },
      { files: ["shot.png"] },
    ]) {
      const res = await call(client, "messaging_reply", {
        routeId: "r1",
        text: "see you at 6",
        ...extra,
      });
      expect({ extra, isError: res.isError }).toEqual({ extra, isError: true });
    }
    // An edit and a delete reach the row too, which has neither (task
    // bf6e1771).
    for (const [name, args] of [
      ["messaging_edit", { routeId: "r1", messageId: "m1", text: "at 6" }],
      ["messaging_delete", { routeId: "r1", messageId: "m1" }],
    ] as const) {
      const res = await call(client, name, args);
      expect({ name, isError: res.isError }).toEqual({ name, isError: true });
      expect(JSON.stringify(res.content)).toContain(
        "messaging_edit_unsupported",
      );
    }
    expect((await asMember(o, "GET", "/api/asks")).body).toHaveLength(1);
  });

  it("ends a member's voice call with it, and gets the route's refusal when there is none", async () => {
    const o = await office();
    const agent = await spawn(o, "Triage");
    expect((await setAccess(o, agent.id, { access: "office" })).status).toBe(
      200,
    );
    const client = await connect(o, tokenOf(agent.id));
    const none = await call(client, "end_call", {});
    expect(none.isError).toBe(true);
    expect(JSON.stringify(none.content)).toContain("no_call");
    const said = await asMember(o, "POST", `/api/agents/${agent.id}/messages`, {
      text: "Okay, end the call",
      call: true,
    });
    expect(said.status).toBe(200);
    expect(
      toolJson<{ ok: boolean }>(await call(client, "end_call", {})),
    ).toMatchObject({ ok: true });
  });

  // A contact's agent is usually below Standard: it reads its own row's chat
  // (task 682fd65a).
  it("reads its own WhatsApp row's chat; a row it does not have is an error", async () => {
    const o = await office();
    const agent = await spawn(o, "Reader");
    expect((await setAccess(o, agent.id, { access: "office" })).status).toBe(
      200,
    );
    const chat = "447700900123@s.whatsapp.net";
    writeRoutes(o.srv.stateRoot, o.userId, {
      phone: "447700900111",
      routes: [
        {
          id: "r1",
          chat,
          group: false,
          name: "Mom",
          agentId: agent.id,
          createdAt: 1,
        },
      ],
    });
    const log = openChatLog(o.srv.stateRoot, o.userId, chat);
    for (const i of [0, 1, 2])
      log.append({
        id: `m${i}`,
        ts: 1_800_000_000_000 + i,
        from: "Mom",
        fromMe: false,
        text: `text ${i}`,
      });
    const client = await connect(o, tokenOf(agent.id));
    const read = toolJson<{ messages: { text: string }[] }>(
      await call(client, "messaging_read", { routeId: "r1", limit: 2 }),
    );
    expect(read.messages.map((m) => m.text)).toEqual(["text 1", "text 2"]);
    const whole = toolJson<{ messages: { text: string }[] }>(
      await call(client, "messaging_read", { routeId: "r1" }),
    );
    expect(whole.messages).toHaveLength(3);
    const refused = await call(client, "messaging_read", { routeId: "r2" });
    expect(refused.isError).toBe(true);
    // A fresh session finds the route id here.
    expect(
      toolJson<{ routes: unknown[] }>(
        await call(client, "messaging_routes", {}),
      ),
    ).toEqual({ routes: [{ id: "r1", app: "whatsapp", name: "Mom" }] });
    // What happened to each message, of its own row only.
    const messages = createMessageLog({
      db: () => officeAuditStore().db,
      run: "earlier",
      queueWait: () => ({ reason: "busy" }),
    });
    const at = (routeId: string) => ({
      ...CHAT,
      userId: o.userId,
      source: "whatsapp",
      routeId,
      agentId: agent.id,
    });
    messages.skipped(at("r1"), [note("1")]);
    messages.refused(at("r1"), [note("2")], "queue_full");
    messages.refused(at("r1"), [note("3")], "queue_full");
    messages.refused(at("r2"), [note("4")], "queue_full");
    const seen = async (args: Record<string, unknown>) => {
      const page = toolJson<MessageLogPage>(
        await call(client, "messaging_log", args),
      );
      return { ids: page.items.map((i) => i.messageId), next: page.nextBefore };
    };
    expect(await seen({})).toEqual({ ids: ["3", "2", "1"], next: null });
    expect((await seen({ problems: true, source: "whatsapp" })).ids).toEqual([
      "3",
      "2",
    ]);
    const first = await seen({ limit: 2 });
    expect(first.ids).toEqual(["3", "2"]);
    expect(await seen({ limit: 2, before: first.next })).toEqual({
      ids: ["1"],
      next: null,
    });
  });

  it("creates a marked task, refuses another's, opens an ask the member sees, and sends a message as itself", async () => {
    const o = await office();
    const agent = await spawn(o, "Triage");
    // The peer fits inside the agent's grant, so the agent may write to it
    // (task 134b8f77).
    const peer = await spawn(o, "Peer");
    expect((await setAccess(o, peer.id, { access: "office" })).status).toBe(
      200,
    );
    expect((await setAccess(o, agent.id, { access: "office" })).status).toBe(
      200,
    );
    const client = await connect(o, tokenOf(agent.id));
    takeOfficeCalls(agent.id);

    const created = toolJson<TaskItem>(
      await call(client, "create_task", { title: "Reply to the vendor" }),
    );
    expect(limitedOf(created)).toBe(true);
    expect(created.createdByAgentId).toBe(agent.id);
    const listed = toolJson<TaskItem[]>(await call(client, "list_tasks", {}));
    expect(listed.map((t) => t.id)).toContain(created.id);
    const done = toolJson<TaskItem>(
      await call(client, "complete_task", { id: created.id }),
    );
    expect(done.status).not.toBe(created.status);

    const memberTask = (
      await asMember(o, "POST", "/api/tasks", { title: "The member's task" })
    ).body as TaskItem;
    const refused = await call(client, "update_task", {
      id: memberTask.id,
      version: memberTask.version,
      title: "taken over",
    });
    expect(refused.isError).toBe(true);
    expect(
      (
        (await asMember(o, "GET", `/api/tasks/${memberTask.id}`))
          .body as TaskItem
      ).title,
    ).toBe("The member's task");

    const ask = toolJson<{ id: string }>(
      await call(client, "open_ask", {
        prompt: "Archive this email?",
        options: ["Yes", "No"],
      }),
    );
    const memberAsks = (await asMember(o, "GET", "/api/asks")).body as Array<{
      id: string;
      agentId: string;
    }>;
    expect(memberAsks.find((a) => a.id === ask.id)?.agentId).toBe(agent.id);
    const mine = toolJson<Array<{ id: string }>>(
      await call(client, "list_my_asks", {}),
    );
    expect(mine.map((a) => a.id)).toEqual([ask.id]);
    const deleted = await call(client, "delete_ask", { askId: ask.id });
    expect(deleted.isError ?? false).toBe(false);
    expect(
      (
        (await asMember(o, "GET", "/api/asks")).body as Array<{ id: string }>
      ).some((a) => a.id === ask.id),
    ).toBe(false);

    // A message goes out as the agent, so the peer replies to its chat.
    toolJson(
      await call(client, "send_message", { agentId: peer.id, text: "ping" }),
    );
    await waitUntil(
      () =>
        o.srv.fakeBackend.sessions
          .filter((s) => s.opts.agentId === peer.id)
          .some((s) => s.sent.some((m) => m.text.includes("ping"))),
      "the peer received the message",
    );
    const received = o.srv.fakeBackend.sessions
      .filter((s) => s.opts.agentId === peer.id)
      .flatMap((s) => s.sent.map((m) => m.text))
      .find((text) => text.includes("ping"))!;
    expect(received).toContain(`(agent id: ${agent.id}`);

    // Task fd6aaeff: each tool call above is an office call of the agent for
    // the usage split, and send_message a message, though no request of the
    // agent reached the front door.
    const calls = takeOfficeCalls(agent.id);
    expect(calls.agentMessageCalls).toBe(1);
    expect(calls.officeCalls).toBeGreaterThanOrEqual(8);
  });
});

const FOLDER_REFUSED = { status: 422, code: FOLDER_NOT_ALLOWED };
const outcome = (res: Res) => ({ status: res.status, code: errCode(res.body) });
const messageOf = (res: Res) =>
  (res.body as { error?: { message?: string } } | null)?.error?.message ?? "";

function subdir(parent: string, name: string): string {
  const dir = join(parent, name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

async function spawnIn(
  o: Office,
  name: string,
  cwd: string,
): Promise<AgentInfo> {
  const agent = await o.srv.agentManager.spawn(
    name,
    cwd,
    "default",
    undefined,
    undefined,
    o.room,
    undefined,
    undefined,
    undefined,
    o.username,
    "claude",
    undefined,
    o.userId,
  );
  if (!agent) throw new Error(`spawn failed: ${name}`);
  return agent;
}

describe("the folder rules at Folder and Web", () => {
  it("refuse a folder that holds or sits in the office state, is the home, or overlaps another agent's folder", async () => {
    const o = await office();
    const shared = freshFolder();
    const peer = await spawnIn(o, "Peer", subdir(shared, "peer"));
    const cases: Array<[string, string]> = [
      ["the state root", o.srv.stateRoot],
      ["inside the state root", subdir(o.srv.stateRoot, "inside-state")],
      ["the home", homedir()],
      ["another agent's folder", peer.cwd],
      ["a folder that holds another agent's", shared],
      ["inside another agent's folder", subdir(peer.cwd, "deeper")],
    ];
    for (const [label, cwd] of cases) {
      const agent = await spawnIn(o, `Triage ${label}`, cwd);
      for (const access of ["folder", "web"] as const) {
        const res = await setAccess(o, agent.id, { access });
        expect({ label, access, ...outcome(res) }).toEqual({
          label,
          access,
          ...FOLDER_REFUSED,
        });
        // The refusal names the agent it is about.
        expect(messageOf(res)).toContain(agent.name);
      }
      expect(sliderOf(agentOf(o.srv, agent.id)).access ?? "standard").toBe(
        "standard",
      );
      // Office has no file tools, so the rules do not apply there.
      expect((await setAccess(o, agent.id, { access: "office" })).status).toBe(
        200,
      );
    }
    // A provider home: a folder agent could read the engine's sign-in there.
    const codexHome = subdir(freshFolder(), "codex-home");
    const inCodexHome = await spawnIn(
      o,
      "In a Codex home",
      subdir(codexHome, "x"),
    );
    const saved = process.env.CODEX_HOME;
    process.env.CODEX_HOME = codexHome;
    try {
      const res = await setAccess(o, inCodexHome.id, {
        access: "folder",
      });
      expect(outcome(res)).toEqual(FOLDER_REFUSED);
    } finally {
      if (saved === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = saved;
    }
    // A folder of its own passes.
    const own = await spawn(o, "Own folder");
    expect((await setAccess(o, own.id, { access: "web" })).status).toBe(200);
  });

  it("hold after the move: no agent, spawn or schedule may overlap the folder, and the agent may not move its folder onto one", async () => {
    const o = await office();
    const triage = await spawn(o, "Triage");
    expect((await setAccess(o, triage.id, { access: "folder" })).status).toBe(
      200,
    );
    const inside = subdir(triage.cwd, "sub");

    // A new agent in or around the folder.
    for (const cwd of [triage.cwd, inside]) {
      const res = await asMember(o, "POST", "/api/agents", {
        name: "Newcomer",
        cwd,
        roomId: o.room,
        agentType: "claude",
      });
      expect({ cwd, ...outcome(res) }).toEqual({ cwd, ...FOLDER_REFUSED });
      expect(messageOf(res)).toContain(triage.name);
    }
    // Another agent moved into it.
    const other = await spawn(o, "Other");
    const moved = await asMember(o, "PATCH", `/api/agents/${other.id}`, {
      cwd: inside,
    });
    expect(outcome(moved)).toEqual(FOLDER_REFUSED);
    expect(agentOf(o.srv, other.id).cwd).toBe(other.cwd);
    // A schedule in it.
    const job = await asMember(o, "POST", "/api/cronjobs", {
      name: "Nightly",
      schedule: { type: "interval", minutes: 60 },
      prompt: "do the thing",
      cwd: inside,
      agentType: "claude",
      modelFamily: "opus",
      effort: "medium",
      permissionMode: "bypassPermissions",
    });
    expect(outcome(job)).toEqual(FOLDER_REFUSED);
    // The agent's own folder moved onto the state root, or onto another
    // agent's folder.
    for (const cwd of [o.srv.stateRoot, other.cwd]) {
      const res = await asMember(o, "PATCH", `/api/agents/${triage.id}`, {
        cwd,
      });
      expect({ cwd, ...outcome(res) }).toEqual({ cwd, ...FOLDER_REFUSED });
    }
    expect(agentOf(o.srv, triage.id).cwd).toBe(triage.cwd);

    // An app: it runs code with a shell in its folder.
    const app = await asMember(o, "POST", "/api/apps", {
      name: "inside-app",
      command: "bun run serve.ts",
      memoryMb: 256,
      cpus: 0.5,
      cwd: inside,
    });
    expect(outcome(app)).toEqual(FOLDER_REFUSED);
    const okApp = await asMember(o, "POST", "/api/apps", {
      name: "outside-app",
      command: "bun run serve.ts",
      memoryMb: 256,
      cpus: 0.5,
      cwd: freshFolder(),
    });
    expect(okApp.status).toBe(201);
    const movedApp = await asMember(o, "PATCH", "/api/apps/outside-app", {
      cwd: inside,
    });
    expect(outcome(movedApp)).toEqual(FOLDER_REFUSED);
    // Nor may the agent take a folder an app works in.
    const appFolder = freshFolder();
    expect(
      (
        await asMember(o, "POST", "/api/apps", {
          name: "kept-app",
          command: "bun run serve.ts",
          memoryMb: 256,
          cpus: 0.5,
          cwd: appFolder,
        })
      ).status,
    ).toBe(201);
    const nextToApp = await spawnIn(o, "Next to the app", appFolder);
    expect(
      outcome(
        await setAccess(o, nextToApp.id, {
          access: "folder",
        }),
      ),
    ).toEqual(FOLDER_REFUSED);

    // Controls: the same requests elsewhere pass.
    const elsewhere = freshFolder();
    const fine = await asMember(o, "POST", "/api/agents", {
      name: "Elsewhere",
      cwd: elsewhere,
      roomId: o.room,
      agentType: "claude",
    });
    expect(fine.status).toBeLessThan(300);
    expect(
      (
        await asMember(o, "PATCH", `/api/agents/${triage.id}`, {
          cwd: freshFolder(),
        })
      ).status,
    ).toBe(200);
  });
});

describe("attachments for an agent below Standard", () => {
  const spec = (originalName: string, mediaType: string) => ({
    filename: `a1b2c3-${originalName}`,
    originalName,
    mediaType,
    size: 3,
  });

  it("at Chat and Office a file other than an image is refused, from a member and from an agent", async () => {
    const o = await office();
    const peer = await spawn(o, "Peer");
    for (const access of ["chat", "office"] as const) {
      const agent = await spawn(o, `At ${access}`);
      expect(
        (
          await setAccess(
            o,
            agent.id,
            access === "chat" ? { access } : { access },
          )
        ).status,
      ).toBe(200);
      const path = `/api/agents/${agent.id}/messages`;
      const md = {
        text: "read this",
        attachments: [spec("notes.md", "text/markdown")],
      };
      const fromMember = await asMember(o, "POST", path, md);
      expect({ access, ...outcome(fromMember) }).toEqual({
        access,
        status: 422,
        code: ATTACHMENT_NOT_ALLOWED,
      });
      const fromAgent = await asToken(o, tokenOf(peer.id), "POST", path, md);
      expect({ access, ...outcome(fromAgent) }).toEqual({
        access,
        status: 422,
        code: ATTACHMENT_NOT_ALLOWED,
      });
      // An image goes through.
      const png = await asMember(o, "POST", path, {
        text: "look",
        attachments: [spec("shot.png", "image/png")],
      });
      expect({ access, status: png.status }).toEqual({ access, status: 200 });
    }
    // At Folder any file goes through (it is copied into the folder).
    const folderAgent = await spawn(o, "At folder");
    expect(
      (
        await setAccess(o, folderAgent.id, {
          access: "folder",
        })
      ).status,
    ).toBe(200);
    const res = await asMember(
      o,
      "POST",
      `/api/agents/${folderAgent.id}/messages`,
      {
        text: "read this",
        attachments: [spec("notes.md", "text/markdown")],
      },
    );
    expect(res.status).toBe(200);
  });
});

describe("the prompt of an agent below Standard", () => {
  it("leaves out the token and the reference pages, and keeps the trust rules", async () => {
    const o = await office();
    const standard = await spawn(o, "Standard");
    const limited = await spawn(o, "Limited");
    expect((await setAccess(o, limited.id, { access: "folder" })).status).toBe(
      200,
    );
    const promptOf = async (agentId: string) => {
      const res = await asMember(
        o,
        "GET",
        `/api/agents/${agentId}/system-prompt`,
      );
      expect(res.status).toBe(200);
      return (res.body as { prompt: string }).prompt;
    };
    const below = await promptOf(limited.id);
    const above = await promptOf(standard.id);
    // The control: a Standard prompt teaches the token and the pages.
    expect(above).toContain("ISOMUX_AGENT_TOKEN");
    expect(above).toContain("/api/agent-reference");
    expect(below).not.toContain("ISOMUX_AGENT_TOKEN");
    expect(below).not.toContain("/api/agent-reference");
    expect(below).not.toContain("curl");
    // The label markers a receiver must read stay.
    expect(below).toContain(`\`${AGENT_SENDER_LIMITED}\``);

    // The preview takes the stop of the form.
    const preview = async (body: Record<string, unknown>) => {
      const res = await asMember(
        o,
        "POST",
        "/api/agents/system-prompt-preview",
        {
          roomId: o.room,
          name: "Draft",
          agentType: "claude",
          instructions: "",
          privileged: false,
          ...body,
        },
      );
      expect(res.status).toBe(200);
      return (res.body as { prompt: string }).prompt;
    };
    expect(await preview({})).toContain("ISOMUX_AGENT_TOKEN");
    expect(await preview({ access: "office" })).not.toContain(
      "ISOMUX_AGENT_TOKEN",
    );
    expect(await preview({ access: "standard" })).toContain(
      "ISOMUX_AGENT_TOKEN",
    );
  });
});

describe("a spawn below Standard", () => {
  const ASKS_ONLY = { areas: { asks: "write" } } as const;

  it("is refused before the agent exists", async () => {
    const o = await office();
    const before = o.srv.agentManager.getAllAgents().length;
    const cases: Array<[string, Record<string, unknown>, number, string?]> = [
      [
        "the home folder at folder",
        { cwd: "~", access: "folder" },
        422,
        FOLDER_NOT_ALLOWED,
      ],
      [
        "the office state at web",
        { cwd: o.srv.stateRoot, access: "web" },
        422,
        FOLDER_NOT_ALLOWED,
      ],
      [
        "codex on gpt-5.6-sol at office",
        {
          cwd: freshFolder(),
          agentType: "codex",
          modelFamily: "gpt-5.6-sol",
          access: "office",
        },
        422,
        "engine_below_standard",
      ],
      // No model named, and this office cannot read the login's list.
      [
        "codex with no model at chat",
        { cwd: freshFolder(), agentType: "codex", access: "chat" },
        422,
        "engine_below_standard",
      ],
      [
        "codex on gpt-5.6-sol at folder",
        {
          cwd: freshFolder(),
          agentType: "codex",
          modelFamily: "gpt-5.6-sol",
          access: "folder",
        },
        422,
        "engine_below_standard",
      ],

      // Privileged keeps its own user-only route.
      ["privileged", { cwd: freshFolder(), access: "privileged" }, 400],
      // Any pack is refused (task 82da687b), at every stop.
      [
        "a pack at office",
        { cwd: freshFolder(), access: "office", pack: ASKS_ONLY },
        400,
      ],
      [
        "the fixed grant as a pack at web",
        {
          cwd: freshFolder(),
          access: "web",
          pack: { areas: { agents: "write", tasks: "write", asks: "write" } },
        },
        400,
      ],
      [
        "a pack at chat",
        { cwd: freshFolder(), access: "chat", pack: ASKS_ONLY },
        400,
      ],
      ["a pack with no stop", { cwd: freshFolder(), pack: ASKS_ONLY }, 400],
      ["an unknown stop", { cwd: freshFolder(), access: "admin" }, 400],
    ];
    for (const [label, fields, status, code] of cases) {
      const res = await asMember(o, "POST", "/api/agents", {
        name: label,
        roomId: o.room,
        agentType: "claude",
        ...fields,
      });
      expect({ label, ...outcome(res) }).toMatchObject({
        label,
        status,
        ...(code ? { code } : {}),
      });
      if ("pack" in fields)
        expect({
          label,
          namesPack: errMessage(res.body).includes("pack"),
        }).toEqual({ label, namesPack: true });
      expect({
        label,
        made: o.srv.agentManager.getAllAgents().some((a) => a.name === label),
      }).toEqual({ label, made: false });
    }
    expect(o.srv.agentManager.getAllAgents().length).toBe(before);
    // Nothing was left in the office either: each name is still free.
    for (const [label] of cases) {
      const res = await asMember(o, "POST", "/api/agents", {
        name: label,
        cwd: freshFolder(),
        roomId: o.room,
        agentType: "claude",
      });
      expect({ label, status: res.status }).toEqual({ label, status: 201 });
    }
  });

  it("starts the agent at its stop: the first token carries the fixed grant, and the first session the stop", async () => {
    const o = await office();
    const res = await asMember(o, "POST", "/api/agents", {
      name: "Inbox",
      cwd: freshFolder(),
      roomId: o.room,
      agentType: "claude",
      access: "office",
    });
    expect(res.status).toBe(201);
    const inbox = (res.body as { agent: AgentInfo }).agent;
    expect(sliderOf(agentOf(o.srv, inbox.id))).toEqual({
      access: "office",
      pack: false,
      privileged: false,
    });
    const { tools } = await (await connect(o, tokenOf(inbox.id))).listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(FIXED_TOOLS);

    const filed = await asMember(o, "POST", "/api/agents", {
      name: "Filer",
      cwd: freshFolder(),
      roomId: o.room,
      agentType: "claude",
      access: "folder",
    });
    expect(filed.status).toBe(201);
    const filer = (filed.body as { agent: AgentInfo }).agent;
    void o.srv.agentManager.sendMessage(filer.id, "hello", o.username);
    await waitUntil(
      () => o.srv.fakeBackend.sessionForAgent(filer.id) !== undefined,
      "the first session of the folder agent",
    );
    expect(o.srv.fakeBackend.sessionForAgent(filer.id)!.opts.access).toBe(
      "folder",
    );

    // Codex on gpt-5.5 starts at office, and its first session gets the stop.
    const codexRes = await asMember(o, "POST", "/api/agents", {
      name: "Codex inbox",
      cwd: freshFolder(),
      roomId: o.room,
      agentType: "codex",
      modelFamily: "gpt-5.5",
      access: "office",
    });
    expect(codexRes.status).toBe(201);
    const codexAgent = (codexRes.body as { agent: AgentInfo }).agent;
    expect(sliderOf(agentOf(o.srv, codexAgent.id))).toEqual({
      access: "office",
      pack: false,
      privileged: false,
    });
    expect(agentOf(o.srv, codexAgent.id).modelFamily).toBe("gpt-5.5");

    // Standard by name is the default.
    const plain = await asMember(o, "POST", "/api/agents", {
      name: "Plain",
      cwd: freshFolder(),
      roomId: o.room,
      agentType: "claude",
      access: "standard",
    });
    expect(plain.status).toBe(201);
    const plainId = (plain.body as { agent: AgentInfo }).agent.id;
    expect(await mcpStatus(o, tokenOf(plainId))).toBe(403);
  });

  // OpenCode allows the office tools by exact name (merge C2, P5): the
  // session gets the names the agent's token lists at /mcp, and a new stop
  // gives the next session the new list.
  it("gives an OpenCode session the office tools its token lists, and none at chat", async () => {
    const o = await office();
    const agent = await spawn(o, "Oc", "opencode");
    const sessionsBefore = () =>
      o.srv.fakeBackend.sessions.filter((s) => s.opts.agentId === agent.id)
        .length;
    for (const [grant, label] of [
      [{ access: "office" }, "office"],
      [{ access: "chat" }, "chat"],
      [{ access: "office" }, "office again"],
    ] as const) {
      // Before the grant: with a session, the grant builds the next one.
      const before = sessionsBefore();
      expect((await setAccess(o, agent.id, grant)).status).toBe(200);
      void o.srv.agentManager.sendMessage(agent.id, "hello", o.username);
      await waitUntil(
        () => sessionsBefore() > before,
        `a session after ${label}`,
      );
      const tools = [
        ...(o.srv.fakeBackend.sessionForAgent(agent.id)!.opts.officeTools ??
          []),
      ].sort();
      const listed =
        grant.access === "chat"
          ? []
          : (await (await connect(o, tokenOf(agent.id))).listTools()).tools
              .map((t) => t.name)
              .sort();
      expect({ label, tools }).toEqual({ label, tools: listed });
      if (grant.access === "office")
        expect({ label, some: listed.length > 0 }).toEqual({
          label,
          some: true,
        });
    }
  });

  // spawn checks the new agent and adds it to the office with no await in
  // between: two spawns started together see each other.
  it("checks and joins in one step, so two spawns into one folder cannot both pass", async () => {
    const o = await office();
    const dir = freshFolder();
    let checks = 0;
    let sawItself = false;
    const access = (): SpawnAccess => ({
      grant: { access: "folder" },
      refusal: (name, cwd) => {
        checks++;
        const agents = o.srv.agentManager.getAllAgents();
        if (agents.some((a) => a.name === name)) sawItself = true;
        return agents.some((a) => a.cwd === cwd)
          ? { refused: "folder_not_allowed", message: `${name} overlaps` }
          : null;
      },
    });
    const start = (name: string) =>
      o.srv.agentManager.spawn(
        name,
        dir,
        "default",
        undefined,
        undefined,
        o.room,
        undefined,
        undefined,
        undefined,
        o.username,
        "claude",
        undefined,
        o.userId,
        undefined,
        access(),
      );
    const results = await Promise.allSettled([start("First"), start("Second")]);
    expect(checks).toBe(2);
    expect(sawItself).toBe(false);
    expect(
      results.map((r) =>
        r.status === "fulfilled"
          ? `made ${r.value?.name}`
          : r.reason instanceof SpawnAccessRefusedError
            ? `refused ${r.reason.refusal.refused}`
            : `threw ${String(r.reason)}`,
      ),
    ).toEqual(["made First", "refused folder_not_allowed"]);
    expect(
      o.srv.agentManager.getAllAgents().filter((a) => a.cwd === dir).length,
    ).toBe(1);
  });
});

// Codex at folder and web (task 25015e41): Codex has no file reading tool
// without its shell, so the session gets Isomux's isomux_files MCP server on
// the agent's own token, beside the office one. /mcp/files takes only that
// token, and only while the agent is at folder or web.
describe("the isomux_files server of a Codex agent", () => {
  async function connectFiles(o: Office, token: string): Promise<Client> {
    const client = new Client({ name: "files-test", version: "0.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(
        new URL(`${o.srv.baseUrl}${FOLDER_FILES_MCP_PATH}`),
        { requestInit: { headers: { Authorization: `Bearer ${token}` } } },
      ),
    );
    clients.push(client);
    return client;
  }
  async function filesStatus(o: Office, token: string | null) {
    const res = await fetch(`${o.srv.baseUrl}${FOLDER_FILES_MCP_PATH}`, {
      method: "POST",
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "raw", version: "0" },
        },
      }),
    });
    await res.body?.cancel();
    return res.status;
  }

  it("the session at folder and web gets it on the agent's token; office and Standard do not", async () => {
    const o = await office();
    // The fake server makes a session on a message: each grant is followed
    // by one, and the newest session is the stop's.
    const grant = async (agentId: string, body: Record<string, unknown>) => {
      const count = () =>
        o.srv.fakeBackend.sessions.filter((s) => s.opts.agentId === agentId)
          .length;
      const before = count();
      expect({
        body,
        status: (await setAccess(o, agentId, body)).status,
      }).toEqual({ body, status: 200 });
      void o.srv.agentManager.sendMessage(agentId, "hello", o.username);
      await waitUntil(
        () => count() > before,
        `a session after ${JSON.stringify(body)}`,
      );
      return Object.fromEntries(
        (
          o.srv.fakeBackend.sessions
            .filter((s) => s.opts.agentId === agentId)
            .at(-1)!.opts.mcpServers ?? []
        ).map((m) => [m.name, m]),
      );
    };
    const agent = await spawn(o, "Reader", "codex", o.room, "gpt-5.5");
    for (const access of ["folder", "web"] as const) {
      const servers = await grant(agent.id, { access });
      const files = servers[FOLDER_FILES_MCP_SERVER];
      expect({ access, names: Object.keys(servers).sort() }).toEqual({
        access,
        names: ["isomux", FOLDER_FILES_MCP_SERVER].sort(),
      });
      expect(new URL(files.url).pathname).toBe(FOLDER_FILES_MCP_PATH);
      expect(files.headers).toEqual({
        Authorization: `Bearer ${tokenOf(agent.id)}`,
      });
    }
    expect(Object.keys(await grant(agent.id, { access: "office" }))).toEqual([
      "isomux",
    ]);
    expect(
      (await grant(agent.id, { access: "standard" }))[FOLDER_FILES_MCP_SERVER],
    ).toBeUndefined();

    // Claude and OpenCode have their own file tools.
    for (const engine of ["claude", "opencode"] as const) {
      const other = await spawn(o, `Other ${engine}`, engine);
      const servers = await grant(other.id, {
        access: "folder",
      });
      expect({ engine, files: FOLDER_FILES_MCP_SERVER in servers }).toEqual({
        engine,
        files: false,
      });
    }
  });

  it("takes the Codex agent's token at folder and web only, and reads its folder", async () => {
    const o = await office();
    const agent = await spawn(o, "Reader", "codex", o.room, "gpt-5.5");
    const claude = await spawn(o, "Claude reader");
    expect(await filesStatus(o, null)).toBe(401);
    expect(await filesStatus(o, tokenOf(agent.id))).toBe(403);
    expect((await setAccess(o, claude.id, { access: "folder" })).status).toBe(
      200,
    );
    expect(await filesStatus(o, tokenOf(claude.id))).toBe(403);
    expect((await setAccess(o, agent.id, { access: "office" })).status).toBe(
      200,
    );
    expect(await filesStatus(o, tokenOf(agent.id))).toBe(403);

    expect((await setAccess(o, agent.id, { access: "folder" })).status).toBe(
      200,
    );
    const folder = agentOf(o.srv, agent.id).cwd;
    writeFileSync(join(folder, "readme.txt"), "files-25015e41\n");
    const client = await connectFiles(o, tokenOf(agent.id));
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual([
      "grep_files",
      "list_dir",
      "read_file",
    ]);
    const read = (await client.callTool({
      name: "read_file",
      arguments: { file_path: "readme.txt" },
    })) as ToolResult;
    expect(read.isError ?? false).toBe(false);
    expect(JSON.stringify(read.content)).toContain("files-25015e41");
    const outside = (await client.callTool({
      name: "read_file",
      arguments: { file_path: "/etc/hostname" },
    })) as ToolResult;
    expect(outside.isError).toBe(true);
  }, 30_000);
});
