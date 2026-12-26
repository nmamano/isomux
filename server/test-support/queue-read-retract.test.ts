// Agents see message queues and take back their own queued messages
// (task e17989e0; Nil, 2026-10-20).
//
//   - READ   GET /api/agents/:id/queue has the reach of the session list: an
//            agent reads its own queue and the queue of any agent in a room its
//            member can reach. It shows what the chip row shows (no item already
//            delivered inside a running turn) without the expanded skill body.
//   - RETRACT DELETE /api/agents/:id/queue/:messageId lets an agent sender take
//            back its own item while it waits, from any queue. An agent that is
//            not privileged, or is privileged but cannot reach the queue, cancels
//            nothing else. Members and privileged agents with reach still cancel
//            any item.
//   - HONEST A miss (no such item, already delivered, not the caller's) answers
//            404 not_queued, the same body for every miss. A cancel that
//            cannot be saved answers 500 persist_failed, and the item waits.
//
// Seam: startTestServer() - real auth, the /api executor and the real queue.
// A parking FakeBackend holds the receiver busy so messages queue. Zero LLM calls.

import { describe, it, expect, afterEach } from "bun:test";
import { join } from "node:path";
import {
  startTestServer,
  type TestServer,
  type TestSocket,
} from "./harness.ts";
import { FakeBackend } from "./fake-backend.ts";
import { blockAtomicFileReplacement, removeStateDir } from "./temp-state.ts";
import {
  mintAgentToken,
  mintRunToken,
  _testResetTokens,
} from "../identity/tokens.ts";
import { getUserByName } from "../users.ts";
import type { AgentInfo, Attachment } from "../../shared/types.ts";

let server: TestServer | null = null;

afterEach(async () => {
  await server?.stop();
  server = null;
  _testResetTokens();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(
  pred: () => boolean,
  label: string,
  timeoutMs = 2000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(10);
  }
}

// Each turn parks in "thinking" (no turn_completed), so later sends queue.
function parkingBackend(toolBoundaryDelivery = false): FakeBackend {
  return new FakeBackend({
    storedSessionState: "missing",
    toolBoundaryDelivery,
    session: {
      onSend: (_t, _a, s) => s.push({ kind: "assistant_text", text: "..." }),
    },
  });
}

async function spawnIn(
  srv: TestServer,
  name: string,
  roomId: string,
  manager: { username: string },
): Promise<AgentInfo> {
  const a = await srv.agentManager.spawn(
    name,
    srv.workDir,
    "default",
    undefined,
    undefined,
    roomId,
    undefined,
    undefined,
    undefined,
    manager.username,
    "claude",
    undefined,
    userIdOf(manager),
  );
  if (!a) throw new Error(`spawn failed: ${name}`);
  return a;
}

function userIdOf(who: { username: string }): string {
  const u = getUserByName(who.username);
  if (!u) throw new Error(`no user ${who.username}`);
  return u.id;
}

// Live queue (getAllAgents splices messageQueue in).
function queueOf(srv: TestServer, id: string): NonNullable<AgentInfo["queue"]> {
  const a = srv.agentManager.getAllAgents().find((x) => x.id === id);
  if (!a) throw new Error(`agent ${id} not found`);
  return a.queue ?? [];
}

type Caller = { bearer: string } | { rawSessionId: string };

function authOf(caller: Caller): {
  headers: Record<string, string>;
  rawSessionId?: string;
} {
  return "bearer" in caller
    ? { headers: { Authorization: `Bearer ${caller.bearer}` } }
    : { headers: {}, rawSessionId: caller.rawSessionId };
}

interface Res {
  status: number;
  body: unknown;
}

async function call(
  srv: TestServer,
  caller: Caller,
  method: string,
  path: string,
  body?: unknown,
): Promise<Res> {
  const { headers, rawSessionId } = authOf(caller);
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await srv.http(path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    rawSessionId,
  });
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: res.status, body: parsed };
}

const errCode = (body: unknown): string | undefined =>
  (body as { error?: { code?: string } } | null)?.error?.code;

// An agent-to-agent send; returns the ack's messageId (the queued item's id).
async function send(
  srv: TestServer,
  from: Caller,
  to: string,
  text: string,
  extra: Record<string, unknown> = {},
): Promise<{ messageId: string; queued?: boolean }> {
  const r = await call(srv, from, "POST", `/api/agents/${to}/messages`, {
    text,
    ...extra,
  });
  if (r.status !== 200)
    throw new Error(`send -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as { messageId: string; queued?: boolean };
}

async function busy(
  srv: TestServer,
  from: Caller,
  receiverId: string,
): Promise<void> {
  await send(srv, from, receiverId, "kickoff");
  await waitUntil(
    () =>
      srv.agentManager.getAllAgents().find((a) => a.id === receiverId)
        ?.state === "thinking",
    "receiver busy",
  );
}

const readQueue = (srv: TestServer, caller: Caller, id: string) =>
  call(srv, caller, "GET", `/api/agents/${id}/queue`);

const cancel = (srv: TestServer, caller: Caller, id: string, mid: string) =>
  call(srv, caller, "DELETE", `/api/agents/${id}/queue/${mid}`);

type ReadItem = Record<string, unknown> & { id: string; text: string };
const itemsOf = (r: Res): ReadItem[] => (r.body as { queue: ReadItem[] }).queue;

// True if the socket saw an agent_updated whose queue is exactly these ids.
function sawQueueIds(sock: TestSocket, agentId: string, ids: string[]) {
  return sock.messages.some((m) => {
    const u = m as {
      type?: string;
      agentId?: string;
      changes?: { queue?: { id: string }[] };
    };
    const q = u.changes?.queue;
    return (
      u.type === "agent_updated" &&
      u.agentId === agentId &&
      Array.isArray(q) &&
      q.length === ids.length &&
      q.every((item, i) => item.id === ids[i])
    );
  });
}

const SKILL_BODY = "SKILL-BODY-MARKER expanded instructions";
const ATTACHMENT: Attachment = {
  filename: "c0ffee12.txt",
  originalName: "notes.txt",
  mediaType: "text/plain",
  size: 12,
};

describe("agents.readQueue: reach", () => {
  it("has exactly the session list's reach for every caller", async () => {
    const srv = await startTestServer({ fakeBackend: parkingBackend() });
    server = srv;
    const r1 = srv.agentManager.getRooms()[0].id;
    const r2 = srv.agentManager.createRoom("R2");
    const owner = await srv.seedOwner("Morgan");
    const mia = await srv.seedMember("Mia");
    const ownerSock = await srv.connectWs(owner.rawSessionId);
    await ownerSock.waitFor("full_state");
    const access = await call(
      srv,
      owner,
      "PUT",
      `/api/users/${encodeURIComponent(mia.username)}/access`,
      { allowedRooms: [r1] },
    );
    expect(access.status).toBeLessThan(300);

    const self = await spawnIn(srv, "Self", r1, owner);
    const peer = await spawnIn(srv, "Peer", r1, owner);
    const hidden = await spawnIn(srv, "Hidden", r2, owner);
    const miaAgent = await spawnIn(srv, "MiaAgent", r1, mia);
    const miaOperator = await spawnIn(srv, "MiaOperator", r1, mia);
    const ownerId = userIdOf(owner);
    const selfTok = { bearer: mintAgentToken(self.id, ownerId) };
    const miaTok = { bearer: mintAgentToken(miaAgent.id, userIdOf(mia)) };
    // A separate agent: minting rotates the agent's previous token.
    const miaPriv = {
      bearer: mintAgentToken(miaOperator.id, userIdOf(mia), true),
    };
    const run = { bearer: mintRunToken("job-1", "run-1", ownerId) };
    const miaUser = { rawSessionId: mia.rawSessionId };
    const ownerUser = { rawSessionId: owner.rawSessionId };

    // [label, caller, target, may read]
    const cases: Array<[string, Caller, AgentInfo, boolean]> = [
      ["agent reads itself", selfTok, self, true],
      ["agent reads a room-mate", selfTok, peer, true],
      [
        "agent reads an agent in its member's other room",
        selfTok,
        hidden,
        true,
      ],
      ["owner reads any agent", ownerUser, hidden, true],
      ["restricted member reads a reachable agent", miaUser, peer, true],
      ["restricted member is denied a hidden room", miaUser, hidden, false],
      ["restricted member's agent reads itself", miaTok, miaAgent, true],
      ["restricted member's agent reads a reachable agent", miaTok, peer, true],
      [
        "restricted member's agent is denied a hidden room",
        miaTok,
        hidden,
        false,
      ],
      ["privileged agent is denied a hidden room", miaPriv, hidden, false],
      ["a cron run is denied", run, self, false],
    ];
    for (const [label, caller, target, allowed] of cases) {
      const q = await readQueue(srv, caller, target.id);
      const s = await call(
        srv,
        caller,
        "GET",
        `/api/agents/${target.id}/sessions`,
      );
      // Same reach, same refusal: the two reads can never drift apart.
      expect({ label, status: q.status }).toEqual({ label, status: s.status });
      if (allowed) {
        expect({ label, status: q.status }).toEqual({ label, status: 200 });
        expect(Array.isArray(itemsOf(q))).toBe(true);
      } else {
        expect({ label, denied: q.status >= 400 }).toEqual({
          label,
          denied: true,
        });
        expect(JSON.stringify(q.body)).not.toContain('"queue"');
      }
    }
  });
});

describe("agents.readQueue: content", () => {
  it("lists the waiting items in queue order, without the skill body or internal flags", async () => {
    const srv = await startTestServer({ fakeBackend: parkingBackend() });
    server = srv;
    const r1 = srv.agentManager.getRooms()[0].id;
    const owner = await srv.seedOwner("Morgan");
    const ownerId = userIdOf(owner);
    const recv = await spawnIn(srv, "Receiver", r1, owner);
    const sender = await spawnIn(srv, "Sender", r1, owner);
    const peer = await spawnIn(srv, "Peer", r1, owner);
    const senderTok = { bearer: mintAgentToken(sender.id, ownerId) };
    const peerTok = { bearer: mintAgentToken(peer.id, ownerId) };
    const recvTok = { bearer: mintAgentToken(recv.id, ownerId) };

    await busy(srv, senderTok, recv.id);
    const first = await send(srv, senderTok, recv.id, "first");
    expect(first.queued).toBe(true);
    const skill = srv.agentManager.enqueueMessage(recv.id, {
      sender: { kind: "user", username: owner.username },
      text: "/some-skill",
      sdkText: SKILL_BODY,
      attachments: [ATTACHMENT],
    });
    expect(skill.ok).toBe(true);
    const last = await send(srv, peerTok, recv.id, "last");
    const live = queueOf(srv, recv.id);
    expect(live.map((m) => m.text)).toEqual(["first", "/some-skill", "last"]);
    // The enabling condition for the flag check below: the live items carry
    // the internal busy flag.
    expect(live.every((m) => m.queuedDuringBusyTurn === true)).toBe(true);

    for (const reader of [recvTok, peerTok]) {
      const r = await readQueue(srv, reader, recv.id);
      expect(r.status).toBe(200);
      const items = itemsOf(r);
      expect(items.map((i) => i.id)).toEqual(live.map((m) => m.id));
      expect(items.map((i) => i.text)).toEqual([
        "first",
        "/some-skill",
        "last",
      ]);
      expect(items[0].id).toBe(first.messageId);
      expect(items[2].id).toBe(last.messageId);
      // Who sent each one.
      expect(items[0].sender).toMatchObject({
        kind: "agent",
        agentId: sender.id,
      });
      expect(items[1].sender).toMatchObject({ kind: "user" });
      expect(items[2].sender).toMatchObject({
        kind: "agent",
        agentId: peer.id,
      });
      expect(typeof items[0].queuedAt).toBe("number");
      // No pre-expanded skill body: an agent pays for it in context.
      expect(JSON.stringify(r.body)).not.toContain("SKILL-BODY-MARKER");
      // Attachments by name only.
      const att = JSON.stringify(items[1].attachments);
      expect(att).toContain(ATTACHMENT.originalName);
      expect(att).not.toContain(ATTACHMENT.mediaType);
      // Internal flags stay internal.
      for (const item of items) {
        for (const key of [
          "sdkText",
          "queuedDuringBusyTurn",
          "native",
          "echoed",
          "limitResume",
          "interruptCause",
        ]) {
          expect({ key, present: key in item }).toEqual({
            key,
            present: false,
          });
        }
      }
    }
  });

  it("leaves out an item already delivered inside the running turn, and it can no longer be taken back", async () => {
    const srv = await startTestServer({ fakeBackend: parkingBackend(true) });
    server = srv;
    const r1 = srv.agentManager.getRooms()[0].id;
    const owner = await srv.seedOwner("Morgan");
    const ownerId = userIdOf(owner);
    const recv = await spawnIn(srv, "Receiver", r1, owner);
    const sender = await spawnIn(srv, "Sender", r1, owner);
    const senderTok = { bearer: mintAgentToken(sender.id, ownerId) };
    const ownerUser = { rawSessionId: owner.rawSessionId };

    await busy(srv, senderTok, recv.id);
    const steer = await send(srv, senderTok, recv.id, "urgent", {
      steer: true,
    });
    const before = await readQueue(srv, senderTok, recv.id);
    expect(itemsOf(before).map((i) => i.id)).toEqual([steer.messageId]);

    // The tool boundary takes the item into the running turn; it stays in the
    // stored queue until the turn ends.
    const delivered = srv.fakeBackend.sessionForAgent(recv.id)!.toolBoundary();
    expect(delivered).toContain("urgent");

    const after = await readQueue(srv, senderTok, recv.id);
    expect(after.status).toBe(200);
    expect(itemsOf(after)).toEqual([]);

    const bySender = await cancel(srv, senderTok, recv.id, steer.messageId);
    expect(bySender.status).toBe(404);
    expect(errCode(bySender.body)).toBe("not_queued");
    const byOwner = await cancel(srv, ownerUser, recv.id, steer.messageId);
    expect(byOwner.status).toBe(404);
    expect(errCode(byOwner.body)).toBe("not_queued");
  });
});

describe("agents.cancelQueued: sender retract", () => {
  it("a sender takes back its own waiting message; the chip row updates", async () => {
    const srv = await startTestServer({ fakeBackend: parkingBackend() });
    server = srv;
    const r1 = srv.agentManager.getRooms()[0].id;
    const owner = await srv.seedOwner("Morgan");
    const ownerId = userIdOf(owner);
    const recv = await spawnIn(srv, "Receiver", r1, owner);
    const sender = await spawnIn(srv, "Sender", r1, owner);
    const senderTok = { bearer: mintAgentToken(sender.id, ownerId) };
    const sock = await srv.connectWs(owner.rawSessionId);
    await sock.waitFor("full_state");

    await busy(srv, senderTok, recv.id);
    const keep = await send(srv, senderTok, recv.id, "keep");
    const drop = await send(srv, senderTok, recv.id, "drop");
    expect(queueOf(srv, recv.id).map((m) => m.id)).toEqual([
      keep.messageId,
      drop.messageId,
    ]);

    const r = await cancel(srv, senderTok, recv.id, drop.messageId);
    expect(r.status).toBe(204);
    expect(queueOf(srv, recv.id).map((m) => m.id)).toEqual([keep.messageId]);
    await waitUntil(
      () => sawQueueIds(sock, recv.id, [keep.messageId]),
      "queue re-emitted without the taken-back item",
    );

    // Gone is gone: the second try is an honest miss.
    const again = await cancel(srv, senderTok, recv.id, drop.messageId);
    expect(again.status).toBe(404);
    expect(errCode(again.body)).toBe("not_queued");
  });

  // Task bb1adfc9: a restart would deliver a message whose removal is not on
  // disk. MUTANTS: the queue update sent before the save (dies on the
  // updates); the refusal answered as a miss (dies on the status).
  it("a take-back that cannot be saved answers 500 persist_failed, and the message waits in its place", async () => {
    const srv = await startTestServer({ fakeBackend: parkingBackend() });
    server = srv;
    const r1 = srv.agentManager.getRooms()[0].id;
    const owner = await srv.seedOwner("Morgan");
    const recv = await spawnIn(srv, "Receiver", r1, owner);
    const sender = await spawnIn(srv, "Sender", r1, owner);
    const senderTok = {
      bearer: mintAgentToken(sender.id, userIdOf(owner)),
    };
    const sock = await srv.connectWs(owner.rawSessionId);
    await sock.waitFor("full_state");
    await busy(srv, senderTok, recv.id);
    const a = await send(srv, senderTok, recv.id, "a");
    const b = await send(srv, senderTok, recv.id, "b");
    const c = await send(srv, senderTok, recv.id, "c");
    const all = [a, b, c].map((m) => m.messageId);
    await waitUntil(() => sawQueueIds(sock, recv.id, all), "three chips");
    const seen = sock.messages.length;

    const store = join(srv.stateRoot, "message-queues.json");
    blockAtomicFileReplacement(store);
    try {
      const r = await cancel(srv, senderTok, recv.id, b.messageId);
      expect([r.status, errCode(r.body)]).toEqual([500, "persist_failed"]);
    } finally {
      removeStateDir(store);
    }
    expect(queueOf(srv, recv.id).map((m) => m.id)).toEqual(all);

    // The disk works again: another take-back is the first change of the
    // queue that a browser sees, and the refused one can be done now.
    for (const id of [c.messageId, b.messageId])
      expect((await cancel(srv, senderTok, recv.id, id)).status).toBe(204);
    // Only the updates since the refusal: `a` alone was a queue before too.
    const updates = () =>
      sock.messages.slice(seen).flatMap((m) => {
        const u = m as {
          type?: string;
          agentId?: string;
          changes?: { queue?: { id: string }[] };
        };
        return u.type === "agent_updated" &&
          u.agentId === recv.id &&
          u.changes?.queue
          ? [u.changes.queue.map((q) => q.id)]
          : [];
      });
    await waitUntil(
      () => updates().at(-1)?.join() === a.messageId,
      "one chip left",
    );
    expect(updates()).toEqual([[a.messageId, b.messageId], [a.messageId]]);
  });

  it("an agent that is not privileged cancels no other sender's item, and learns nothing from the miss", async () => {
    const srv = await startTestServer({ fakeBackend: parkingBackend() });
    server = srv;
    const r1 = srv.agentManager.getRooms()[0].id;
    const owner = await srv.seedOwner("Morgan");
    const ownerId = userIdOf(owner);
    const recv = await spawnIn(srv, "Receiver", r1, owner);
    const sender = await spawnIn(srv, "Sender", r1, owner);
    const peer = await spawnIn(srv, "Peer", r1, owner);
    const senderTok = { bearer: mintAgentToken(sender.id, ownerId) };
    const peerTok = { bearer: mintAgentToken(peer.id, ownerId) };
    const recvTok = { bearer: mintAgentToken(recv.id, ownerId) };

    await busy(srv, senderTok, recv.id);
    const theirs = await send(srv, senderTok, recv.id, "theirs");
    const member = srv.agentManager.enqueueMessage(recv.id, {
      sender: { kind: "user", username: owner.username },
      text: "from the member",
    });
    expect(member.ok).toBe(true);
    const memberId = queueOf(srv, recv.id)[1].id;

    const missing = await cancel(srv, peerTok, recv.id, "deadbeef");
    expect(missing.status).toBe(404);
    expect(errCode(missing.body)).toBe("not_queued");

    // A room-mate (it can READ this queue) and the receiver itself.
    for (const caller of [peerTok, recvTok]) {
      for (const id of [theirs.messageId, memberId]) {
        const r = await cancel(srv, caller, recv.id, id);
        // The same answer as for an id that does not exist.
        expect({ status: r.status, body: r.body }).toEqual({
          status: missing.status,
          body: missing.body,
        });
      }
    }
    expect(queueOf(srv, recv.id).map((m) => m.text)).toEqual([
      "theirs",
      "from the member",
    ]);
  });

  it("a sender takes back its message from a queue it cannot read, privileged or not, and cancels nothing else there", async () => {
    const srv = await startTestServer({ fakeBackend: parkingBackend() });
    server = srv;
    const r1 = srv.agentManager.getRooms()[0].id;
    const r2 = srv.agentManager.createRoom("R2");
    const owner = await srv.seedOwner("Morgan");
    const mia = await srv.seedMember("Mia");
    const ownerSock = await srv.connectWs(owner.rawSessionId);
    await ownerSock.waitFor("full_state");
    const access = await call(
      srv,
      owner,
      "PUT",
      `/api/users/${encodeURIComponent(mia.username)}/access`,
      { allowedRooms: [r1] },
    );
    expect(access.status).toBeLessThan(300);
    const ownerId = userIdOf(owner);
    const hidden = await spawnIn(srv, "Hidden", r2, owner);
    const local = await spawnIn(srv, "Local", r2, owner);
    const miaAgent = await spawnIn(srv, "MiaAgent", r1, mia);
    const localTok = { bearer: mintAgentToken(local.id, ownerId) };

    await busy(srv, localTok, hidden.id);
    const other = await send(srv, localTok, hidden.id, "local's");

    for (const privileged of [false, true]) {
      const tok = {
        bearer: mintAgentToken(miaAgent.id, userIdOf(mia), privileged),
      };
      // The enabling condition: this caller cannot read the target's queue.
      const read = await readQueue(srv, tok, hidden.id);
      expect({ privileged, denied: read.status >= 400 }).toEqual({
        privileged,
        denied: true,
      });

      const mine = await send(srv, tok, hidden.id, `mine ${privileged}`);
      expect(mine.queued).toBe(true);
      const r = await cancel(srv, tok, hidden.id, mine.messageId);
      expect({ privileged, status: r.status }).toEqual({
        privileged,
        status: 204,
      });

      const theirs = await cancel(srv, tok, hidden.id, other.messageId);
      expect({ privileged, status: theirs.status }).toEqual({
        privileged,
        status: 404,
      });
      expect(errCode(theirs.body)).toBe("not_queued");
    }
    expect(queueOf(srv, hidden.id).map((m) => m.text)).toEqual(["local's"]);
  });
});

describe("agents.cancelQueued: members and privileged agents", () => {
  it("a privileged agent with reach cancels another sender's item", async () => {
    const srv = await startTestServer({ fakeBackend: parkingBackend() });
    server = srv;
    const r1 = srv.agentManager.getRooms()[0].id;
    const owner = await srv.seedOwner("Morgan");
    const ownerId = userIdOf(owner);
    const recv = await spawnIn(srv, "Receiver", r1, owner);
    const sender = await spawnIn(srv, "Sender", r1, owner);
    const operator = await spawnIn(srv, "Operator", r1, owner);
    const senderTok = { bearer: mintAgentToken(sender.id, ownerId) };
    const opTok = { bearer: mintAgentToken(operator.id, ownerId, true) };

    await busy(srv, senderTok, recv.id);
    const a = await send(srv, senderTok, recv.id, "agent's");
    srv.agentManager.enqueueMessage(recv.id, {
      sender: { kind: "user", username: owner.username },
      text: "member's",
    });
    const memberId = queueOf(srv, recv.id)[1].id;

    expect((await cancel(srv, opTok, recv.id, a.messageId)).status).toBe(204);
    expect((await cancel(srv, opTok, recv.id, memberId)).status).toBe(204);
    expect(queueOf(srv, recv.id)).toEqual([]);

    const gone = await cancel(srv, opTok, recv.id, a.messageId);
    expect(gone.status).toBe(404);
    expect(errCode(gone.body)).toBe("not_queued");
  });

  it("a member cancels any item, and a gone item answers 404 not_queued", async () => {
    const srv = await startTestServer({ fakeBackend: parkingBackend() });
    server = srv;
    const r1 = srv.agentManager.getRooms()[0].id;
    const owner = await srv.seedOwner("Morgan");
    const ownerId = userIdOf(owner);
    const recv = await spawnIn(srv, "Receiver", r1, owner);
    const sender = await spawnIn(srv, "Sender", r1, owner);
    const senderTok = { bearer: mintAgentToken(sender.id, ownerId) };
    const ownerUser = { rawSessionId: owner.rawSessionId };

    await busy(srv, senderTok, recv.id);
    const a = await send(srv, senderTok, recv.id, "agent's");
    expect((await cancel(srv, ownerUser, recv.id, a.messageId)).status).toBe(
      204,
    );
    expect(queueOf(srv, recv.id)).toEqual([]);

    for (const id of [a.messageId, "deadbeef"]) {
      const r = await cancel(srv, ownerUser, recv.id, id);
      expect(r.status).toBe(404);
      expect(errCode(r.body)).toBe("not_queued");
    }
  });

  it("a cron run cancels nothing", async () => {
    const srv = await startTestServer({ fakeBackend: parkingBackend() });
    server = srv;
    const r1 = srv.agentManager.getRooms()[0].id;
    const owner = await srv.seedOwner("Morgan");
    const ownerId = userIdOf(owner);
    const recv = await spawnIn(srv, "Receiver", r1, owner);
    const sender = await spawnIn(srv, "Sender", r1, owner);
    const senderTok = { bearer: mintAgentToken(sender.id, ownerId) };

    await busy(srv, senderTok, recv.id);
    const a = await send(srv, senderTok, recv.id, "agent's");
    const run = { bearer: mintRunToken("job-1", "run-1", ownerId) };
    const r = await cancel(srv, run, recv.id, a.messageId);
    expect(r.status).toBe(403);
    expect(queueOf(srv, recv.id).map((m) => m.id)).toEqual([a.messageId]);
  });
});

// Task b6cdff80 (found by the queue model, formal/turns gap cancelInFlight).
// A flush takes a snapshot of the queue (its batch) and then awaits - the
// context sample wait and session.send - before the backend takes it and the
// items leave the queue. A take-back in that window must not answer 204 while
// the prompt built from the snapshot still reaches the agent: an item of the
// batch answers 404 not_queued and is delivered once, and every item outside
// the batch (behind a native command, queued after the snapshot) can still be
// taken back and is never sent.
describe("agents.cancelQueued: the batch a flush is sending (task b6cdff80)", () => {
  // Each send parks until releaseSends()/failSends(); each turn parks in
  // "thinking" until completeTurn().
  function heldSendBackend(
    contextUsage?: () => Promise<null>,
    storedSessionState: "missing" | "durable" = "missing",
  ): FakeBackend {
    return new FakeBackend({
      storedSessionState,
      session: {
        manualSend: true,
        contextUsage,
        onSend: (_t, _a, s) => s.push({ kind: "assistant_text", text: "..." }),
      },
    });
  }

  async function world(backend: FakeBackend) {
    const srv = await startTestServer({ fakeBackend: backend });
    server = srv;
    const r1 = srv.agentManager.getRooms()[0].id;
    const owner = await srv.seedOwner("Morgan");
    const ownerId = userIdOf(owner);
    const recv = await spawnIn(srv, "Receiver", r1, owner);
    // Off: an automatic handoff would hold the flush for the context sample
    // before its snapshot, and the windows below are after it.
    await srv.agentManager.editAgent(recv.id, { autoHandoff: false });
    const sender = await spawnIn(srv, "Sender", r1, owner);
    const senderTok = { bearer: mintAgentToken(sender.id, ownerId) };
    const ownerUser = { rawSessionId: owner.rawSessionId };
    const session = () => srv.fakeBackend.sessionForAgent(recv.id)!;
    const sentTexts = () =>
      srv.fakeBackend.sessions
        .filter((s) => s.opts.agentId === recv.id)
        .flatMap((s) => s.sent.map((m) => m.text));
    const timesSent = (marker: string) =>
      sentTexts().filter((t) => t.includes(marker)).length;
    const stateOf = () =>
      srv.agentManager.getAllAgents().find((a) => a.id === recv.id)?.state;
    // The receiver runs a turn the backend has taken, so later sends queue.
    const busyAccepted = async () => {
      await send(srv, senderTok, recv.id, "kickoff");
      await waitUntil(() => sentTexts().length === 1, "kickoff sent");
      session().releaseSends();
      await waitUntil(() => stateOf() === "thinking", "receiver busy");
    };
    return {
      srv,
      owner,
      recv,
      senderTok,
      ownerUser,
      session,
      sentTexts,
      timesSent,
      stateOf,
      busyAccepted,
    };
  }

  it("while session.send runs: the batch's item answers 404 and arrives once; an item behind a native command, the native command and an item queued during the send are taken back and never sent", async () => {
    const w = await world(heldSendBackend());
    await w.busyAccepted();
    const inBatch = await send(w.srv, w.senderTok, w.recv.id, "IN-BATCH");
    const native = w.srv.agentManager.enqueueMessage(w.recv.id, {
      sender: { kind: "user", username: w.owner.username },
      text: "/compact",
      native: true,
    });
    expect(native.ok).toBe(true);
    const afterNative = await send(
      w.srv,
      w.senderTok,
      w.recv.id,
      "AFTER-NATIVE",
    );
    const queued = queueOf(w.srv, w.recv.id);
    expect(queued.map((m) => m.text)).toEqual([
      "IN-BATCH",
      "/compact",
      "AFTER-NATIVE",
    ]);
    const nativeId = queued[1].id;

    // The turn ends: the flush sends a batch of the one item before the
    // native command, and the send stays in flight.
    w.session().completeTurn();
    await waitUntil(() => w.sentTexts().length === 2, "batch sent");
    // The enabling state: the backend has the batch's prompt, the send has
    // not returned, and the item is still in the queue.
    const prompt = w.sentTexts()[1];
    expect(prompt).toContain("IN-BATCH");
    expect(prompt).not.toContain("AFTER-NATIVE");
    expect(prompt).not.toContain("/compact");
    expect(queueOf(w.srv, w.recv.id).map((m) => m.id)).toContain(
      inBatch.messageId,
    );

    const late = await send(w.srv, w.senderTok, w.recv.id, "LATE");
    expect(queueOf(w.srv, w.recv.id).map((m) => m.id)).toContain(
      late.messageId,
    );

    // The batch's item: the sender and a member both get the honest miss,
    // and the item stays where it is.
    for (const caller of [w.senderTok, w.ownerUser]) {
      const r = await cancel(w.srv, caller, w.recv.id, inBatch.messageId);
      expect(r.status).toBe(404);
      expect(errCode(r.body)).toBe("not_queued");
    }
    expect(queueOf(w.srv, w.recv.id).map((m) => m.id)).toContain(
      inBatch.messageId,
    );

    // Items outside the batch are still waiting, so they can be taken back.
    const outside: Array<[string, Caller, string]> = [
      ["after the native command", w.senderTok, afterNative.messageId],
      ["the native command", w.ownerUser, nativeId],
      ["queued during the send", w.senderTok, late.messageId],
    ];
    for (const [label, caller, id] of outside) {
      const r = await cancel(w.srv, caller, w.recv.id, id);
      expect({ label, status: r.status }).toEqual({ label, status: 204 });
    }

    // The backend takes the send: the batch leaves the queue, and nothing
    // else is left to flush.
    w.session().releaseSends();
    await waitUntil(
      () => queueOf(w.srv, w.recv.id).length === 0,
      "batch drained",
    );
    w.session().completeTurn();
    await waitUntil(
      () => w.stateOf() === "waiting_for_response",
      "receiver idle",
    );
    expect(w.timesSent("IN-BATCH")).toBe(1);
    for (const marker of ["AFTER-NATIVE", "/compact", "LATE"])
      expect({ marker, sent: w.timesSent(marker) }).toEqual({
        marker,
        sent: 0,
      });
  });

  it("while the flush waits for the context sample before its send: the batch's item answers 404 and arrives once", async () => {
    let entered!: () => void;
    let openGate!: () => void;
    const enteredP = new Promise<void>((r) => (entered = r));
    const gate = new Promise<void>((r) => (openGate = r));
    let armed = true;
    // The first sample (the kickoff turn's end) parks until the gate opens.
    const sample = async () => {
      if (!armed) return null;
      armed = false;
      entered();
      await gate;
      return null;
    };
    const w = await world(heldSendBackend(sample, "durable"));
    w.srv.agentManager.configureAgentTurnDeps(1_500);
    try {
      await w.busyAccepted();
      const item = await send(w.srv, w.senderTok, w.recv.id, "IN-WAIT");
      expect(item.queued).toBe(true);
      w.session().completeTurn();
      await enteredP;
      await waitUntil(() => w.stateOf() === "thinking", "flush took the turn");
      // The enabling state: the flush took the turn but has not called
      // session.send, and the item is still queued.
      expect(w.sentTexts().length).toBe(1);
      expect(queueOf(w.srv, w.recv.id).map((m) => m.id)).toEqual([
        item.messageId,
      ]);

      const r = await cancel(w.srv, w.senderTok, w.recv.id, item.messageId);
      expect(r.status).toBe(404);
      expect(errCode(r.body)).toBe("not_queued");

      openGate();
      await waitUntil(() => w.sentTexts().length === 2, "batch sent");
      w.session().releaseSends();
      await waitUntil(
        () => queueOf(w.srv, w.recv.id).length === 0,
        "batch drained",
      );
      expect(w.timesSent("IN-WAIT")).toBe(1);
    } finally {
      openGate();
    }
  });

  it("a send that fails leaves the item queued, and it can be taken back again", async () => {
    const w = await world(heldSendBackend());
    await w.busyAccepted();
    const item = await send(w.srv, w.senderTok, w.recv.id, "FAILS");
    w.session().completeTurn();
    await waitUntil(() => w.sentTexts().length === 2, "batch sent");
    // In flight: refused.
    const during = await cancel(w.srv, w.senderTok, w.recv.id, item.messageId);
    expect(during.status).toBe(404);

    w.session().failSends(new Error("backend refused the send"));
    await waitUntil(() => w.stateOf() !== "thinking", "failed turn settled");
    // The enabling state: the item was not drained and no flush sends it.
    expect(queueOf(w.srv, w.recv.id).map((m) => m.id)).toEqual([
      item.messageId,
    ]);
    expect(w.sentTexts().length).toBe(2);

    const after = await cancel(w.srv, w.senderTok, w.recv.id, item.messageId);
    expect(after.status).toBe(204);
    expect(queueOf(w.srv, w.recv.id)).toEqual([]);
  });
});
