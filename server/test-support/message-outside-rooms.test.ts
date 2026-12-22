// Agents and apps message agents in rooms their member cannot see (Nil,
// 2026-12-05, task 9d6ea9e9): the message still goes, and the server adds
// a notice after the sender label when the sender's member (an agent's
// manager, an app's owner) cannot reach the receiver's room, decided at
// delivery. A stop is not a message: an agent stops only agents in its
// manager's rooms, and a steer from outside them never cuts the turn.
//
// Morgan owns the office (an owner reaches every room). Mia is a member who
// reaches room r1 only. Each test reads what the receiver's model got (the
// fake backend's sent text) and checks the structure: the text between the
// sender label and the body is empty without the notice and not empty with
// it. The copy itself is Nil's at sign-off.
//
// Zero LLM: a turn ends at once, except for an agent in `parked`, whose
// turn runs until the test ends it.

import { afterEach, describe, expect, it } from "bun:test";
import { startTestServer, type TestServer } from "./harness.ts";
import { FakeBackend } from "./fake-backend.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { createMember, getUserByName, updateUserById } from "../users.ts";
import {
  AGENT_SENDER_LABEL_RE,
  formatAppSenderPrefix,
} from "../../shared/identity.ts";
import type { AgentInfo } from "../../shared/types.ts";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(
  pred: () => boolean,
  timeoutMs = 3000,
  label = "condition",
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(10);
  }
}

interface Res {
  status: number;
  body: unknown;
}

async function call(
  srv: TestServer,
  path: string,
  auth: { bearer?: string; rawSessionId?: string },
  payload: unknown = {},
): Promise<Res> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (auth.bearer) headers["Authorization"] = `Bearer ${auth.bearer}`;
  const res = await srv.http(path, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    rawSessionId: auth.rawSessionId,
  });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

const asAgent = (id: string) => ({ bearer: getAgentTokenRaw(id)! });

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
  const r1 = srv.agentManager.getRooms()[0].id;
  const r2 = srv.agentManager.createRoom("Elsewhere");
  const mia = createMember("Mia", { role: "member", allowedRooms: [r1] });
  if (!mia.ok) throw new Error(mia.error);
  return {
    srv,
    parked,
    r1,
    r2,
    ownerSession: owner.rawSessionId,
    miaId: mia.user.id,
  };
}
type Office = Awaited<ReturnType<typeof office>>;

async function spawn(
  o: Office,
  name: string,
  manager: "Morgan" | "Mia",
  roomId: string,
): Promise<AgentInfo> {
  const info = await o.srv.agentManager.spawn(
    name,
    o.srv.workDir,
    "default",
    undefined,
    undefined,
    roomId,
    undefined,
    undefined,
    undefined,
    manager,
    "claude",
  );
  if (!info) throw new Error(`spawn ${name} returned null`);
  // The enabling condition of every case: the manager the test relies on.
  expect(info.userId).toBe(getUserByName(manager)!.id);
  return info;
}

function agentOf(srv: TestServer, id: string): AgentInfo {
  const a = srv.agentManager.getAllAgents().find((x) => x.id === id);
  if (!a) throw new Error(`agent ${id} not found`);
  return a;
}

function promptsFor(srv: TestServer, agentId: string): string[] {
  return srv.fakeBackend.sessions
    .filter((s) => s.opts.agentId === agentId)
    .flatMap((s) => s.sent.map((m) => m.text));
}

async function deliveredText(
  srv: TestServer,
  receiverId: string,
  payload: string,
): Promise<string> {
  await waitUntil(
    () => promptsFor(srv, receiverId).some((t) => t.includes(payload)),
    3000,
    `"${payload}" delivered`,
  );
  return promptsFor(srv, receiverId).find((t) => t.includes(payload))!;
}

// What the server wrote between the agent sender's label and the body.
function gapAfterAgentLabel(
  text: string,
  senderId: string,
  payload: string,
): string {
  const at = text.indexOf(payload);
  const re = new RegExp(AGENT_SENDER_LABEL_RE.source, "gm");
  let end = -1;
  for (const m of text.matchAll(re)) {
    if (m[2] === senderId && m.index! < at) end = m.index! + m[0].length;
  }
  // The enabling condition: the sender's own label stands before the body.
  expect(end).toBeGreaterThan(-1);
  return text.slice(end, at).trim();
}

function gapAfterAppLabel(
  text: string,
  appName: string,
  payload: string,
): string {
  const at = text.indexOf(payload);
  const label = formatAppSenderPrefix(appName);
  const start = text.lastIndexOf(label, at);
  expect(start).toBeGreaterThan(-1);
  return text.slice(start + label.length, at).trim();
}

async function agentSays(
  o: Office,
  senderId: string,
  receiverId: string,
  payload: string,
): Promise<string> {
  const r = await call(
    o.srv,
    `/api/agents/${receiverId}/messages`,
    asAgent(senderId),
    { text: payload },
  );
  expect(r.status).toBe(200);
  const text = await deliveredText(o.srv, receiverId, payload);
  return gapAfterAgentLabel(text, senderId, payload);
}

// A parked turn on `targetId`, started by the owner, so no agent sender is
// involved in the kickoff.
async function holdBusy(o: Office, targetId: string): Promise<void> {
  o.parked.add(targetId);
  const r = await call(
    o.srv,
    `/api/agents/${targetId}/messages`,
    {
      rawSessionId: o.ownerSession,
    },
    { text: "kickoff" },
  );
  expect(r.status).toBeLessThan(400);
  await waitUntil(
    () => agentOf(o.srv, targetId).state === "thinking",
    3000,
    "target busy",
  );
}

function releaseTurn(o: Office, targetId: string): void {
  o.parked.delete(targetId);
  o.srv.fakeBackend.sessionForAgent(targetId)!.completeTurn({ text: "done" });
}

const reaches = (o: Office, roomId: string) =>
  getUserByName("Mia")!.allowedRooms.includes(roomId);

describe("an agent's message to an agent outside its manager's rooms", () => {
  it("carries the notice; one inside them, or from an owner's agent, does not", async () => {
    const o = await office();
    const miaBot = await spawn(o, "MiaBot", "Mia", o.r1);
    const near = await spawn(o, "Near", "Morgan", o.r1);
    const far = await spawn(o, "Far", "Morgan", o.r2);
    const ownerBot = await spawn(o, "OwnerBot", "Morgan", o.r1);
    expect(reaches(o, o.r1)).toBe(true);
    expect(reaches(o, o.r2)).toBe(false);

    expect(await agentSays(o, miaBot.id, far.id, "PAYLOAD-far")).not.toBe("");
    expect(await agentSays(o, miaBot.id, near.id, "PAYLOAD-near")).toBe("");
    expect(await agentSays(o, ownerBot.id, far.id, "PAYLOAD-owner")).toBe("");
  });

  it("carries the notice from a room-mate whose manager lost the room", async () => {
    const o = await office();
    const a = await spawn(o, "MiaA", "Mia", o.r1);
    const b = await spawn(o, "MiaB", "Mia", o.r1);
    expect(await agentSays(o, a.id, b.id, "PAYLOAD-before")).toBe("");

    expect(updateUserById(o.miaId, { allowedRooms: [] }).ok).toBe(true);
    expect(reaches(o, o.r1)).toBe(false);
    expect(agentOf(o.srv, a.id).roomId).toBe(agentOf(o.srv, b.id).roomId);
    expect(await agentSays(o, a.id, b.id, "PAYLOAD-after")).not.toBe("");
  });

  it("is decided at delivery: a grant lost while the message waits adds the notice", async () => {
    const o = await office();
    const miaBot = await spawn(o, "MiaBot", "Mia", o.r1);
    const target = await spawn(o, "Target", "Morgan", o.r1);
    await holdBusy(o, target.id);

    const r = await call(
      o.srv,
      `/api/agents/${target.id}/messages`,
      asAgent(miaBot.id),
      { text: "PAYLOAD-waited" },
    );
    expect(r.status).toBe(200);
    expect((r.body as { queued?: boolean }).queued).toBe(true);
    expect(reaches(o, o.r1)).toBe(true);

    expect(updateUserById(o.miaId, { allowedRooms: [] }).ok).toBe(true);
    expect(reaches(o, o.r1)).toBe(false);
    releaseTurn(o, target.id);

    const text = await deliveredText(o.srv, target.id, "PAYLOAD-waited");
    expect(gapAfterAgentLabel(text, miaBot.id, "PAYLOAD-waited")).not.toBe("");
  });
});

describe("a scheduled message whose sender was killed before it fired", () => {
  // The killed agent's manager decides: Mia reaches r1, not r2. The
  // scheduled note stands between the label and the body in both, so the
  // notice is what the far text has more.
  it("carries the notice only outside its last manager's rooms", async () => {
    const o = await office();
    const miaBot = await spawn(o, "MiaBot", "Mia", o.r1);
    const near = await spawn(o, "Near", "Morgan", o.r1);
    const far = await spawn(o, "Far", "Morgan", o.r2);
    await o.srv.agentManager.kill(miaBot.id);
    expect(
      o.srv.agentManager.getAllAgents().some((a) => a.id === miaBot.id),
    ).toBe(false);

    const scheduledFor = Date.now() - 1000;
    const gaps: string[] = [];
    for (const [target, payload] of [
      [near, "PAYLOAD-sched-near"],
      [far, "PAYLOAD-sched-far"],
    ] as const) {
      o.srv.agentManager.enqueueMessage(target.id, {
        sender: {
          kind: "agent",
          agentId: miaBot.id,
          agentName: "MiaBot",
          roomName: "Room 1",
        },
        text: payload,
        scheduledFor,
        scheduledSenderGone: true,
      });
      const text = await deliveredText(o.srv, target.id, payload);
      gaps.push(gapAfterAgentLabel(text, miaBot.id, payload));
    }
    const [nearGap, farGap] = gaps;
    expect(nearGap).not.toBe("");
    expect(farGap.length).toBeGreaterThan(nearGap.length);
    expect(farGap.endsWith(nearGap)).toBe(true);
  });
});

describe("an app's message to an agent outside its owner's rooms", () => {
  it("carries the notice; one inside them does not", async () => {
    const o = await office();
    const builder = await spawn(o, "MiaBuilder", "Mia", o.r1);
    const near = await spawn(o, "Near", "Morgan", o.r1);
    const far = await spawn(o, "Far", "Morgan", o.r2);
    const reg = await call(o.srv, "/api/apps", asAgent(builder.id), {
      name: "mia-app",
      command: "bun run serve.ts",
      memoryMb: 256,
      cpus: 0.5,
      cwd: o.srv.workDir,
    });
    expect(reg.status).toBe(201);
    const appToken = o.srv.appSupervisor.tokenFiles.get("mia-app")!;
    expect(typeof appToken).toBe("string");

    for (const [target, payload] of [
      [far, "PAYLOAD-app-far"],
      [near, "PAYLOAD-app-near"],
    ] as const) {
      const r = await call(
        o.srv,
        "/api/app/message",
        { bearer: appToken },
        {
          text: payload,
          targetAgentId: target.id,
        },
      );
      expect(r.status).toBe(200);
    }
    const farText = await deliveredText(o.srv, far.id, "PAYLOAD-app-far");
    const nearText = await deliveredText(o.srv, near.id, "PAYLOAD-app-near");
    expect(gapAfterAppLabel(farText, "mia-app", "PAYLOAD-app-far")).not.toBe(
      "",
    );
    expect(gapAfterAppLabel(nearText, "mia-app", "PAYLOAD-app-near")).toBe("");
  });
});

describe("an agent's stop (agents.abort)", () => {
  it("reaches a busy agent in its manager's rooms, of any manager", async () => {
    const o = await office();
    const miaBot = await spawn(o, "MiaBot", "Mia", o.r1);
    const near = await spawn(o, "Near", "Morgan", o.r1);
    await holdBusy(o, near.id);
    const r = await call(
      o.srv,
      `/api/agents/${near.id}/abort`,
      asAgent(miaBot.id),
    );
    expect(r.status).toBe(204);
    await waitUntil(
      () => agentOf(o.srv, near.id).state === "waiting_for_response",
      3000,
      "near stopped",
    );
  });

  it("is refused outside its manager's rooms exactly like an unknown id, and the turn runs on", async () => {
    const o = await office();
    const miaBot = await spawn(o, "MiaBot", "Mia", o.r1);
    const far = await spawn(o, "Far", "Morgan", o.r2);
    await holdBusy(o, far.id);

    const outside = await call(
      o.srv,
      `/api/agents/${far.id}/abort`,
      asAgent(miaBot.id),
    );
    const unknown = await call(
      o.srv,
      "/api/agents/no-such-agent/abort",
      asAgent(miaBot.id),
    );
    expect(outside.status).toBe(403);
    expect(unknown.status).toBe(outside.status);
    expect(unknown.body).toEqual(outside.body);
    await sleep(100);
    expect(agentOf(o.srv, far.id).state).toBe("thinking");
  });

  it("from an owner's agent reaches every room", async () => {
    const o = await office();
    const ownerBot = await spawn(o, "OwnerBot", "Morgan", o.r1);
    const far = await spawn(o, "Far", "Morgan", o.r2);
    await holdBusy(o, far.id);
    const r = await call(
      o.srv,
      `/api/agents/${far.id}/abort`,
      asAgent(ownerBot.id),
    );
    expect(r.status).toBe(204);
  });
});

describe("an agent's steer at a busy agent (no tool-boundary delivery)", () => {
  it("from outside its manager's rooms does not cut the turn; the message waits and carries the notice", async () => {
    const o = await office();
    expect(o.srv.fakeBackend.toolBoundaryDelivery).toBe(false);
    const miaBot = await spawn(o, "MiaBot", "Mia", o.r1);
    const far = await spawn(o, "Far", "Morgan", o.r2);
    await holdBusy(o, far.id);

    const r = await call(
      o.srv,
      `/api/agents/${far.id}/messages`,
      asAgent(miaBot.id),
      { text: "PAYLOAD-steer", steer: true },
    );
    expect(r.status).toBe(200);
    const ack = r.body as {
      queued?: boolean;
      steered?: boolean;
      steerDeclined?: string;
    };
    expect(ack.queued).toBe(true);
    expect(ack.steered).toBe(false);
    // A protocol value.
    expect(ack.steerDeclined).toBe("outside_rooms");
    await sleep(100);
    expect(agentOf(o.srv, far.id).state).toBe("thinking");
    expect(agentOf(o.srv, far.id).queue.length).toBe(1);

    releaseTurn(o, far.id);
    const text = await deliveredText(o.srv, far.id, "PAYLOAD-steer");
    expect(gapAfterAgentLabel(text, miaBot.id, "PAYLOAD-steer")).not.toBe("");
  });

  it("inside its manager's rooms, or from an owner's agent, still cuts the turn", async () => {
    const o = await office();
    const miaBot = await spawn(o, "MiaBot", "Mia", o.r1);
    const ownerBot = await spawn(o, "OwnerBot", "Morgan", o.r1);
    const near = await spawn(o, "Near", "Morgan", o.r1);
    const far = await spawn(o, "Far", "Morgan", o.r2);

    for (const [sender, target] of [
      [miaBot, near],
      [ownerBot, far],
    ] as const) {
      await holdBusy(o, target.id);
      const r = await call(
        o.srv,
        `/api/agents/${target.id}/messages`,
        asAgent(sender.id),
        { text: `PAYLOAD-steer-${target.name}`, steer: true },
      );
      expect(r.status).toBe(200);
      expect((r.body as { steered?: boolean }).steered).toBe(true);
    }
  });
});
