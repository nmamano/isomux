// Task 3d7c839e (gap 5 of formal/asks): a server stop after an answer reached
// the agent and before its ask closed leaves the ask's mark on disk; the boot
// settles it from askAnswerReached, which finds the answer by its id
// (AskRef.answerId) in the agent's chat, queue, or a delivery the engine
// took and did not save. The boot asks once every agent's chat and queue
// are loaded, before any message moves (restoreAgents' beforeReplay).
// Seam: the DI manager with a FakeBackend. The store side is in
// server/asks-answering.test.ts, the handler side in
// server/routes/handlers/asks-answer-versions.test.ts.

import { describe, it, expect } from "bun:test";
import { FakeBackend } from "./fake-backend.ts";
import { OfficeState } from "../../shared/office-state.ts";
import type { AgentInfo, AskRef, RoomWire } from "../../shared/types.ts";
import { STATE_ROOT } from "../config.ts";
import { createAgentManager } from "../agent-manager.ts";
import { loadMessageQueuesRaw } from "../persistence.ts";

type Manager = ReturnType<typeof createAgentManager>;

function rooms(id: string): RoomWire[] {
  return [{ id, name: id, prompt: null, canCloseWhenEmpty: false }];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2000;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(5);
  }
}

// Every turn ends at once, except one whose text holds "hold", which runs
// until the test ends it.
function holdingBackend(
  opts: ConstructorParameters<typeof FakeBackend>[0] = {},
) {
  return new FakeBackend({
    ...opts,
    session: {
      onSend: (text, _a, s) => {
        if (!text.includes("hold")) s.completeTurn({ text: "ok" });
      },
    },
  });
}

function manager(fake: FakeBackend, room: string) {
  const mgr = createAgentManager({
    resolveBackend: () => fake,
    officeState: new OfficeState({ rooms: rooms(room) }),
    initialRooms: [],
  });
  mgr.configureAgentTurnDeps();
  return mgr;
}

// The manager a boot makes for the agent `before` ran.
function bootManager(
  fake: FakeBackend,
  room: string,
  agent: AgentInfo,
  sessionId: string,
) {
  const mgr = createAgentManager({
    resolveBackend: () => fake,
    officeState: new OfficeState({ rooms: rooms(room) }),
    initialRooms: [
      {
        id: room,
        name: room,
        prompt: null,
        agents: [
          {
            id: agent.id,
            name: agent.name,
            desk: 0,
            cwd: STATE_ROOT,
            outfit: agent.outfit,
            permissionMode: "default",
            modelFamily: "opencode/fake",
            agentType: "opencode",
            lastSessionId: sessionId,
            topic: null,
            customInstructions: null,
            userId: null,
          },
        ],
      },
    ],
  });
  mgr.configureAgentTurnDeps();
  return mgr;
}

async function spawn(mgr: Manager, room: string): Promise<string> {
  const info = await mgr.spawn(
    room,
    STATE_ROOT,
    "default",
    undefined,
    undefined,
    room,
    undefined,
    "opencode/fake",
    "high",
    undefined,
    "opencode",
  );
  if (!info) throw new Error("spawn returned null");
  return info.id;
}

const send = (mgr: Manager, id: string, text: string, ask?: AskRef) =>
  mgr.enqueueMessage(id, {
    sender: { kind: "user", username: "tester" },
    text,
    ...(ask ? { ask } : {}),
  });

const ANSWER: AskRef = {
  id: "k1",
  prompt: "Who gives the toast?",
  answerId: "A1",
};

// The three questions a boot asks for k1: its answer A1, another answer to
// k1, and A1's id on another ask.
const probe = (mgr: Manager, id: string) => ({
  answer: mgr.askAnswerReached(id, "k1", "A1"),
  otherAnswer: mgr.askAnswerReached(id, "k1", "A2"),
  otherAsk: mgr.askAnswerReached(id, "k2", "A1"),
});
const FOUND = { answer: true, otherAnswer: false, otherAsk: false };

const sentTexts = (fake: FakeBackend) =>
  fake.sessions.flatMap((s) => s.sent.map((m) => m.text));

describe("askAnswerReached", () => {
  // MUTANTS: a match on the ask id alone (dies on otherAnswer); no look at
  // the queue (dies on the queued row); no look at the chat (dies on the
  // read row).
  it("finds an answer by its id in the agent's queue and, once read, in its chat", async () => {
    const room = "room-reached-live";
    const fake = holdingBackend({ storedSessionState: "durable" });
    const mgr = manager(fake, room);
    const id = await spawn(mgr, room);
    // An answer from an older server, with no id: never a match.
    expect(send(mgr, id, "hold on", { id: "k3", prompt: "Old?" }).ok).toBe(
      true,
    );
    await waitUntil(() => fake.sessions[0]?.sent.length === 1, "busy");
    expect(send(mgr, id, "Dwight", ANSWER).ok).toBe(true);
    // The enabling state: the answer waits in the queue, unread.
    expect(sentTexts(fake).some((t) => t.includes("Dwight"))).toBe(false);
    const queued = probe(mgr, id);
    fake.sessions[0].completeTurn({ text: "ok" });
    await waitUntil(
      () =>
        mgr
          .getAgentLogs(id)
          .some((e) => e.kind === "user_message" && e.content === "Dwight"),
      "the answer is in the chat",
    );
    await waitUntil(
      () =>
        (loadMessageQueuesRaw()[id] as { queue?: unknown[] } | undefined)?.queue
          ?.length !== 1,
      "queue drained",
    );
    expect({
      queued,
      read: probe(mgr, id),
      older: mgr.askAnswerReached(id, "k3", "A1"),
      otherAgent: mgr.askAnswerReached("no-such-agent", "k1", "A1"),
    }).toEqual({ queued: FOUND, read: FOUND, older: false, otherAgent: false });
    fake.sessions.forEach((s) => s.close());
  });
});

describe("a boot and an answer the server stopped on", () => {
  // MUTANTS: beforeReplay never called (dies on calls); called before the
  // agents' queues are loaded (dies on the answer). A call after the kick
  // is not caught here: the flush awaits before it sends, and it logs and
  // drains an item in one step (onSendAccepted), so the answer is in the
  // queue or the chat at every await.
  it("asks about a queued answer before the replay sends anything, and the replay then sends it", async () => {
    const room = "room-reached-boot";
    const fake = holdingBackend({ storedSessionState: "durable" });
    const before = manager(fake, room);
    const id = await spawn(before, room);
    expect(send(before, id, "hold on").ok).toBe(true);
    await waitUntil(() => fake.sessions[0]?.sent.length === 1, "busy");
    expect(send(before, id, "Dwight", ANSWER).ok).toBe(true);
    await waitUntil(
      () =>
        ((loadMessageQueuesRaw()[id] as { queue?: unknown[] } | undefined)
          ?.queue?.length ?? 0) === 1,
      "the answer is stored in the queue",
    );
    const sessionId = fake.sessions[0].sessionId;
    const agent = before.getAgent(id)!;
    // The server stops here.

    const after = holdingBackend({ storedSessionState: "durable" });
    const mgr = bootManager(after, room, agent, sessionId);
    const calls: Array<ReturnType<typeof probe> & { sentBefore: number }> = [];
    await mgr.restoreAgents({
      beforeReplay: () =>
        calls.push({ ...probe(mgr, id), sentBefore: sentTexts(after).length }),
    });
    expect(calls).toEqual([{ ...FOUND, sentBefore: 0 }]);
    await waitUntil(
      () => sentTexts(after).some((t) => t.includes("Dwight")),
      "the replay sent the answer",
    );
    fake.sessions.forEach((s) => s.close());
    after.sessions.forEach((s) => s.close());
  });

  // The dead process took the answer and its engine never saved it: the
  // boot drops that session and puts the answer back at the head of the
  // queue before it asks. MUTANT: a reached that reads only the chat (dies
  // on the answer, which this session's chat does not hold).
  it("finds an answer the dead process took and the engine never saved", async () => {
    const room = "room-reached-unsaved";
    const fake = holdingBackend();
    const before = manager(fake, room);
    const id = await spawn(before, room);
    expect(send(before, id, "Dwight hold", ANSWER).ok).toBe(true);
    await waitUntil(() => fake.sessions[0]?.sent.length === 1, "taken");
    await waitUntil(
      () =>
        ((
          loadMessageQueuesRaw()[id] as
            { unsaved?: { items: unknown[] } } | undefined
        )?.unsaved?.items.length ?? 0) === 1,
      "the record is stored",
    );
    const sessionId = fake.sessions[0].sessionId;
    const agent = before.getAgent(id)!;

    const after = holdingBackend({
      storedSessionState: (sid) => (sid === sessionId ? "empty" : "durable"),
    });
    const mgr = bootManager(after, room, agent, sessionId);
    const calls: Array<ReturnType<typeof probe> & { sentBefore: number }> = [];
    await mgr.restoreAgents({
      beforeReplay: () =>
        calls.push({ ...probe(mgr, id), sentBefore: sentTexts(after).length }),
    });
    expect(calls).toEqual([{ ...FOUND, sentBefore: 0 }]);
    fake.sessions.forEach((s) => s.close());
    after.sessions.forEach((s) => s.close());
  });
});
