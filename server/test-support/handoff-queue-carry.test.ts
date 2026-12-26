// Task 6f6e8ed7: a handoff carries the receiver's queue to the fresh session,
// behind the brief. Task df2c820b: every other conversation change carries it
// too, and the next chat says how many messages it moved.
//
// Seam: the DI manager (createAgentManager + FakeBackend), as in
// steer-boundary.test.ts. Every send parks its turn until the test calls
// completeTurn(), so the receiver is held mid-turn while messages queue.

import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { recordGoneSender } from "./gone-sender.ts";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { STATE_ROOT } from "../config.ts";
import { blockAtomicFileReplacement, removeStateDir } from "./temp-state.ts";
import { loadLog, loadMessageQueuesRaw } from "../persistence.ts";
import {
  CARRIED_NOTE_ONE,
  CARRIED_NOTE_OTHER,
  createAgentManager,
} from "../agent-manager.ts";
import { OfficeState } from "../../shared/office-state.ts";
import { translatorForLanguage } from "../i18n.ts";
import { expectWorded } from "./worded.ts";
import { stripOutboundEnvelope } from "../agent-turn.ts";
import {
  FakeBackend,
  FakeSession,
  type FakeBackendConfig,
} from "./fake-backend.ts";
import type {
  AttachmentSpec,
  BackendSession,
  CreateSessionOptions,
} from "../backends/types.ts";
import {
  BackendNotConfiguredError,
  type EventHandler,
} from "../internal-types.ts";
import type {
  AgentInfo,
  Attachment,
  LogEntry,
  QueuedMessage,
  RoomWire,
} from "../../shared/types.ts";
import { requireSafeId } from "../safe-id.ts";

beforeEach(() => {
  removeStateDir(STATE_ROOT);
  mkdirSync(STATE_ROOT, { recursive: true });
  recordGoneSender("agent-sender");
});

const activeFakes: FakeBackend[] = [];

afterEach(() => {
  for (const f of activeFakes) f.sessions.forEach((s) => s.close());
  activeFakes.length = 0;
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2000;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(2);
  }
}

const rooms: RoomWire[] = [
  { id: "room-a", name: "room-a", prompt: null, canCloseWhenEmpty: false },
];

const SENDER: QueuedMessage["sender"] = {
  kind: "agent",
  agentId: "agent-sender",
  agentName: "Sender",
  roomName: "room-a",
};

const ATTACHMENT: Attachment = {
  filename: "notes_1.txt",
  originalName: "notes.txt",
  mediaType: "text/plain",
  size: 12,
};

const en = translatorForLanguage("en");

function fakeBackend(cfg: FakeBackendConfig = {}): FakeBackend {
  return new FakeBackend({
    session: {
      onSend: (_t, _a, s) => s.push({ kind: "assistant_text", text: "..." }),
    },
    ...cfg,
  });
}

interface QueueEvent {
  ids: string[];
  persistedIds: string[];
}

function makeManager(fake: FakeBackend) {
  const logs: LogEntry[] = [];
  // Every queue the manager announces, with what disk held at that moment.
  const queueEvents: QueueEvent[] = [];
  // Set to an event type to make the sink throw once on it: a synchronous
  // throw inside the manager's emit.
  const fault: { throwOnce: string | null } = { throwOnce: null };
  const sink: EventHandler = (e) => {
    const ev = e as {
      type?: string;
      agentId?: string;
      entry?: LogEntry;
      changes?: { queue?: QueuedMessage[] };
    };
    if (fault.throwOnce !== null && ev.type === fault.throwOnce) {
      fault.throwOnce = null;
      throw new Error("injected sink fault");
    }
    if (ev.type === "log_entry" && ev.entry) logs.push(ev.entry);
    if (ev.type === "agent_updated" && ev.changes?.queue && ev.agentId) {
      queueEvents.push({
        ids: ev.changes.queue.map((m) => m.id),
        persistedIds: persistedQueue(ev.agentId).map((m) => m.id),
      });
    }
  };
  const mgr = createAgentManager({
    resolveBackend: () => fake,
    officeState: new OfficeState({ rooms }),
    initialRooms: [],
    eventSink: sink,
  });
  mgr.configureAgentTurnDeps();
  activeFakes.push(fake);
  return { mgr, logs, queueEvents, fault };
}

type Manager = ReturnType<typeof makeManager>["mgr"];

async function spawn(mgr: Manager): Promise<AgentInfo> {
  const info = await mgr.spawn(
    "Receiver",
    STATE_ROOT,
    "default",
    undefined,
    undefined,
    "room-a",
  );
  if (!info) throw new Error("spawn returned null");
  return info;
}

const stateOf = (mgr: Manager, id: string) => mgr.getAgent(id)?.state;

function visibleQueue(mgr: Manager, id: string): QueuedMessage[] {
  return mgr.getAllAgents().find((a) => a.id === id)?.queue ?? [];
}

function persistedQueue(id: string): QueuedMessage[] {
  const rec = loadMessageQueuesRaw()[id] as
    { queue?: QueuedMessage[] } | undefined;
  return rec?.queue ?? [];
}

// Start a turn and wait until the receiver is running it.
async function startTurn(
  mgr: Manager,
  fake: FakeBackend,
  id: string,
): Promise<FakeSession> {
  void mgr.sendMessage(id, "kickoff");
  await waitUntil(
    () =>
      stateOf(mgr, id) === "thinking" &&
      !!fake.sessionForAgent(id)?.sent.some((m) => m.text === "kickoff"),
    "kickoff turn running",
  );
  return fake.sessionForAgent(id)!;
}

function queueWhileBusy(mgr: Manager, id: string, text: string, extra = {}) {
  const r = mgr.enqueueMessage(id, { sender: SENDER, text, ...extra });
  expect(r).toMatchObject({ ok: true, queued: true });
  return r.ok ? r.messageId! : "";
}

// The fresh session that the handoff woke, once it has received its first
// prompt. Fails fast when no other session appears.
async function freshSession(
  fake: FakeBackend,
  id: string,
  old: FakeSession,
): Promise<FakeSession> {
  await waitUntil(() => {
    const cur = fake.sessionForAgent(id);
    return !!cur && cur !== old && cur.sent.length > 0;
  }, "fresh session received its first prompt");
  return fake.sessionForAgent(id)!;
}

function expectInOrder(text: string, needles: string[]) {
  const at = needles.map((n) => text.indexOf(n));
  for (const i of at) expect(i).toBeGreaterThanOrEqual(0);
  expect([...at].sort((x, y) => x - y)).toEqual(at);
}

const BRIEF = "HANDOFF-BRIEF: carry on from step 3.";

describe("handoff carries the queue to the fresh session", () => {
  it("one prompt holds the brief first, then each carried message with its sender and attachment; ids and disk copy are kept", async () => {
    const fake = fakeBackend();
    const { mgr, queueEvents } = makeManager(fake);
    const info = await spawn(mgr);
    const dir = join(STATE_ROOT, "logs", info.id, "files");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ATTACHMENT.filename), "hello notes\n");
    const old = await startTurn(mgr, fake, info.id);
    const firstId = queueWhileBusy(mgr, info.id, "CARRIED-ONE", {
      attachments: [ATTACHMENT],
    });
    const secondId = queueWhileBusy(mgr, info.id, "CARRIED-TWO");
    const eventsBefore = queueEvents.length;

    const r = await mgr.handoff(info.id, BRIEF);
    expect(r.ok).toBe(true);
    const briefId = r.ok ? r.messageId! : "";

    const fresh = await freshSession(fake, info.id, old);
    expect(fresh.sent).toHaveLength(1);
    const prompt = fresh.sent[0].text;
    // The brief leads the prompt: nothing (no busy-turn note) comes before it
    // but the envelope, which holds only the reply the turn had shown (task
    // d45313eb; the fake's "..." here).
    const payload = stripOutboundEnvelope(prompt);
    expect(payload.split("\n\n")[0]).toContain(BRIEF);
    expect(prompt.slice(0, prompt.length - payload.length)).toMatch(
      /^--- begin isomux: last-reply ---\n(?:(?!--- begin isomux: )[\s\S])*\n--- end isomux: last-reply ---\n\nUser message:\n$/,
    );
    expectInOrder(prompt, [BRIEF, "CARRIED-ONE", "CARRIED-TWO"]);
    expect(prompt).toContain("agent-sender");
    expect(fresh.sent[0].attachments).toEqual([ATTACHMENT]);
    // The old session never saw the carried messages.
    expect(old.sent.map((m) => m.text).join("\n")).not.toContain("CARRIED");

    // Same ids throughout. Each announced queue during the handoff holds the
    // carried items, on disk too, until the fresh session's send drains it.
    const during = queueEvents.slice(eventsBefore);
    expect(during[0].ids).toEqual([briefId, firstId, secondId]);
    expect(during[0].persistedIds).toEqual([briefId, firstId, secondId]);
    for (const ev of during.slice(0, -1)) {
      expect(ev.ids).toContain(firstId);
      expect(ev.persistedIds).toContain(firstId);
    }
    expect(during.at(-1)!.ids).toEqual([]);
  });

  it("an agent at rest after a turn: the brief goes to a fresh session, not the old one", async () => {
    const fake = fakeBackend();
    const { mgr } = makeManager(fake);
    const info = await spawn(mgr);
    const old = await startTurn(mgr, fake, info.id);
    old.completeTurn();
    await waitUntil(
      () => stateOf(mgr, info.id) === "waiting_for_response",
      "at rest after the turn",
    );

    expect((await mgr.handoff(info.id, BRIEF)).ok).toBe(true);
    const fresh = await freshSession(fake, info.id, old);
    expect(fresh.sent[0].text).toContain(BRIEF);
    expect(old.sent.some((m) => m.text.includes(BRIEF))).toBe(false);
  });

  // Task 985261de: the fresh chat says it was handed off, as the automatic
  // handoff's does, not that a new conversation started.
  it("the fresh chat's one system line says the session was handed off", async () => {
    const fake = fakeBackend();
    const { mgr } = makeManager(fake);
    const info = await spawn(mgr);
    // The skill posts from inside the agent's turn, with a message queued.
    const old = await startTurn(mgr, fake, info.id);
    queueWhileBusy(mgr, info.id, "CARRIED-ONE");

    expect((await mgr.handoff(info.id, BRIEF)).ok).toBe(true);
    await freshSession(fake, info.id, old);
    // The reply the turn had shown comes first (task d45313eb); it is no line.
    const system = mgr
      .getAgentLogs(info.id)
      .filter((e) => e.kind === "system" && e.metadata?.carriedReply !== true);
    expect(system).toHaveLength(1);
    expectWorded(system[0], "systemEntries.handedOff");
  });

  it("a tool-boundary item the old session claimed but did not finish is carried too", async () => {
    const fake = fakeBackend({ toolBoundaryDelivery: true });
    const { mgr } = makeManager(fake);
    const info = await spawn(mgr);
    const old = await startTurn(mgr, fake, info.id);
    const r = mgr.enqueueMessage(
      info.id,
      { sender: SENDER, text: "STEERED" },
      { steer: true },
    );
    expect(r).toMatchObject({ ok: true, steered: true });
    expect(old.toolBoundary()).toContain("STEERED");
    // Claimed: off the visible queue, still on disk.
    expect(visibleQueue(mgr, info.id)).toHaveLength(0);
    expect(persistedQueue(info.id).map((m) => m.text)).toEqual(["STEERED"]);

    expect((await mgr.handoff(info.id, BRIEF)).ok).toBe(true);
    const fresh = await freshSession(fake, info.id, old);
    expectInOrder(fresh.sent[0].text, [BRIEF, "STEERED"]);
  });

  it("the old turn's flush ends with no flush-interrupted notice in the fresh chat", async () => {
    const fake = fakeBackend();
    const { mgr, logs } = makeManager(fake);
    const info = await spawn(mgr);
    // An agent message starts the turn, so the handing-off turn is a flush turn.
    mgr.enqueueMessage(info.id, { sender: SENDER, text: "FLUSHED-KICKOFF" });
    await waitUntil(
      () =>
        stateOf(mgr, info.id) === "thinking" &&
        !!fake.sessionForAgent(info.id)?.sent.length,
      "flush turn running",
    );
    const old = fake.sessionForAgent(info.id)!;
    queueWhileBusy(mgr, info.id, "CARRIED-ONE");

    expect((await mgr.handoff(info.id, BRIEF)).ok).toBe(true);
    const fresh = await freshSession(fake, info.id, old);
    expectInOrder(fresh.sent[0].text, [BRIEF, "CARRIED-ONE"]);
    const interrupted = en.t("systemEntries.flushInterrupted");
    expect(logs.some((e) => e.content === interrupted)).toBe(false);
  });

  it("a throw inside the reset leaves the held queue in memory, and the next write keeps it on disk", async () => {
    const fake = fakeBackend();
    const { mgr, fault } = makeManager(fake);
    const info = await spawn(mgr);
    await startTurn(mgr, fake, info.id);
    queueWhileBusy(mgr, info.id, "CARRIED-ONE");
    expect(visibleQueue(mgr, info.id).map((m) => m.text)).toEqual([
      "CARRIED-ONE",
    ]);
    expect(persistedQueue(info.id).map((m) => m.text)).toEqual(["CARRIED-ONE"]);

    // clear_logs is emitted while the queue is held aside.
    fault.throwOnce = "clear_logs";
    const thrown = await mgr.handoff(info.id, BRIEF).then(
      () => null,
      (err: unknown) => err,
    );
    expect(String(thrown)).toContain("injected sink fault");
    expect(fault.throwOnce).toBeNull();
    expect(visibleQueue(mgr, info.id).map((m) => m.text)).toEqual([
      BRIEF,
      "CARRIED-ONE",
    ]);

    queueWhileBusy(mgr, info.id, "LATER");
    expect(persistedQueue(info.id).map((m) => m.text)).toEqual([
      BRIEF,
      "CARRIED-ONE",
      "LATER",
    ]);
  });

  it("a full queue does not block the handoff: every queued message follows the brief", async () => {
    const fake = fakeBackend();
    const { mgr } = makeManager(fake);
    const info = await spawn(mgr);
    const old = await startTurn(mgr, fake, info.id);
    const texts: string[] = [];
    for (;;) {
      const text = `FILL-${String(texts.length).padStart(3, "0")}`;
      const r = mgr.enqueueMessage(info.id, { sender: SENDER, text });
      if (!r.ok) {
        expect(r.error).toBe("queue_full");
        break;
      }
      texts.push(text);
    }

    expect((await mgr.handoff(info.id, BRIEF)).ok).toBe(true);
    const fresh = await freshSession(fake, info.id, old);
    expectInOrder(fresh.sent[0].text, [BRIEF, ...texts]);
  });

  it("a failed durable write refuses the handoff and leaves the session and queue as they were", async () => {
    const fake = fakeBackend();
    const { mgr } = makeManager(fake);
    const info = await spawn(mgr);
    const old = await startTurn(mgr, fake, info.id);
    const queuedId = queueWhileBusy(mgr, info.id, "CARRIED-ONE");

    const storePath = join(STATE_ROOT, "message-queues.json");
    blockAtomicFileReplacement(storePath);
    const r = await mgr.handoff(info.id, BRIEF);
    removeStateDir(storePath);
    expect(r).toMatchObject({ ok: false, error: "persist_failed" });

    // Not reset: same live session, still mid-turn, queue unchanged.
    expect(fake.sessionForAgent(info.id)).toBe(old);
    expect(old.closed).toBe(false);
    expect(stateOf(mgr, info.id)).toBe("thinking");
    expect(visibleQueue(mgr, info.id).map((m) => m.id)).toEqual([queuedId]);

    // The turn ends; the queued message goes to the same session, no brief.
    old.completeTurn();
    await waitUntil(
      () => old.sent.some((m) => m.text.includes("CARRIED-ONE")),
      "queued message delivered after the refused handoff",
    );
    expect(old.sent.some((m) => m.text.includes(BRIEF))).toBe(false);
  });
});

describe("conversation changes carry the queue to the next session (df2c820b)", () => {
  const moved = (n: number) => en.tn("systemEntries.queueCarried", n);

  async function busyWithTwoQueued(cfg: FakeBackendConfig = {}) {
    const fake = fakeBackend(cfg);
    const made = makeManager(fake);
    const info = await spawn(made.mgr);
    const old = await startTurn(made.mgr, fake, info.id);
    queueWhileBusy(made.mgr, info.id, "CARRIED-ONE");
    queueWhileBusy(made.mgr, info.id, "CARRIED-TWO");
    return { ...made, fake, info, old };
  }

  // The next session's first prompt: the carried note, then both messages,
  // and not the note for messages queued during a turn.
  function expectCarriedPrompt(text: string) {
    expectInOrder(text, [CARRIED_NOTE_OTHER, "CARRIED-ONE", "CARRIED-TWO"]);
    expect(text).not.toContain("queued while you were processing");
  }

  it("new conversation", async () => {
    const { mgr, logs, info, fake, old } = await busyWithTwoQueued();
    await mgr.newConversation(info.id);
    const fresh = await freshSession(fake, info.id, old);
    expectCarriedPrompt(fresh.sent[0].text);
    expect(old.sent.some((m) => m.text.includes("CARRIED"))).toBe(false);
    expect(logs.filter((e) => e.content === moved(2))).toHaveLength(1);
    await waitUntil(
      () => persistedQueue(info.id).length === 0,
      "delivered queue leaves the disk copy",
    );
  });

  it("carried items keep their place on disk until delivered, marked carried", async () => {
    const { mgr, info, old } = await busyWithTwoQueued({
      session: { manualSend: true },
    });
    await mgr.newConversation(info.id);
    // The fresh session's send is parked: nothing is drained yet.
    await waitUntil(
      () => persistedQueue(info.id).every((m) => m.carried === true),
      "carried mark persisted",
    );
    expect(persistedQueue(info.id).map((m) => m.text)).toEqual([
      "CARRIED-ONE",
      "CARRIED-TWO",
    ]);
    expect(
      persistedQueue(info.id).some((m) => m.queuedDuringBusyTurn === true),
    ).toBe(false);
    expect(old.closed).toBe(true);
  });

  it("typed /clear runs the same reset: dormant, no line of its own, the queue carried", async () => {
    const { mgr, logs, info, fake, old } = await busyWithTwoQueued({
      session: { manualSend: true },
    });
    // The engine took the message whose turn the /clear cuts.
    old.releaseSends();
    await sleep(20);
    const from = logs.length;
    await mgr.sendMessage(info.id, "/clear");
    expect(old.closed).toBe(true);
    const fresh = await freshSession(fake, info.id, old);
    expectCarriedPrompt(fresh.sent[0].text);
    expect(old.sent.some((m) => m.text.includes("CARRIED"))).toBe(false);
    // The empty chat is the confirmation: the carried-queue line only.
    expect(
      logs
        .slice(from)
        .filter((e) => e.kind === "system")
        .map((e) => e.content),
    ).toEqual([moved(2)]);
  });

  it("a typed /clear that fails shows the error to the member", async () => {
    const fake = fakeBackend();
    const { mgr, logs, fault } = makeManager(fake);
    const info = await spawn(mgr);
    await startTurn(mgr, fake, info.id);
    fault.throwOnce = "clear_logs";
    await mgr.sendMessage(info.id, "/clear");
    const errors = logs.filter((e) => e.kind === "error").map((e) => e.content);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBe(
      en.t("commands.clear.failed", { error: "injected sink fault" }),
    );
    expect(stateOf(mgr, info.id)).toBe("error");
  });

  // An engine change in the settings hands off first; its queue goes to
  // the handed-off conversation after the brief (setting-handoff.test.ts).
  it("a new conversation on another engine", async () => {
    const { mgr, logs, info, fake, old } = await busyWithTwoQueued();
    await mgr.newConversation(info.id, "codex");
    const fresh = await freshSession(fake, info.id, old);
    expect(mgr.getAgent(info.id)?.agentType).toBe("codex");
    expectCarriedPrompt(fresh.sent[0].text);
    expect(logs.filter((e) => e.content === moved(2))).toHaveLength(1);
  });

  it("an empty queue writes no line", async () => {
    const fake = fakeBackend();
    const { mgr, logs } = makeManager(fake);
    const info = await spawn(mgr);
    await startTurn(mgr, fake, info.id);
    const from = logs.length;
    await mgr.newConversation(info.id);
    // The conversation ended, and the reset wrote no line at all (task
    // 1054a5a3: the empty chat offers to resume a past one).
    expect(mgr.getCurrentSessionId(info.id)).toBeNull();
    expect(
      logs
        .slice(from)
        .filter((e) => e.kind === "system")
        .map((e) => e.content),
    ).toStrictEqual([]);
  });

  // A first conversation that ended, and a second one busy with two queued
  // messages.
  async function secondConversationBusy() {
    const fake = fakeBackend();
    const made = makeManager(fake);
    const info = await spawn(made.mgr);
    const first = await startTurn(made.mgr, fake, info.id);
    first.completeTurn();
    await waitUntil(
      () => stateOf(made.mgr, info.id) === "waiting_for_response",
      "first conversation at rest",
    );
    await made.mgr.newConversation(info.id);
    const second = await startTurn(made.mgr, fake, info.id);
    queueWhileBusy(made.mgr, info.id, "CARRIED-ONE");
    queueWhileBusy(made.mgr, info.id, "CARRIED-TWO");
    return { ...made, fake, info, first, second };
  }

  it("resume to another session, with the line after the replayed chat", async () => {
    const { mgr, logs, info, fake, first, second } =
      await secondConversationBusy();
    await mgr.resume(info.id, requireSafeId(first.sessionId));
    const resumed = await freshSession(fake, info.id, second);
    expect(resumed.isResume).toBe(true);
    expect(resumed.sessionId).toBe(first.sessionId);
    expectCarriedPrompt(resumed.sent[0].text);
    expect(second.sent.some((m) => m.text.includes("CARRIED"))).toBe(false);
    // The line survives the replay: it follows the resumed-session line in
    // the chat the member sees.
    const chat = mgr.getAgentLogs(info.id).map((e) => e.content);
    const movedAt = chat.indexOf(moved(2));
    expect(movedAt).toBeGreaterThan(
      chat.findIndex((c) =>
        c.startsWith(
          en.t("systemEntries.resumedSession", { label: "" }).slice(0, 8),
        ),
      ),
    );
    expect(logs.filter((e) => e.content === moved(2))).toHaveLength(1);
    // ...and comes before the carried messages it announces.
    await waitUntil(
      () => mgr.getAgentLogs(info.id).some((e) => e.content === "CARRIED-ONE"),
      "carried message logged",
    );
    const after = mgr.getAgentLogs(info.id).map((e) => e.content);
    expect(after.indexOf(moved(2))).toBeLessThan(after.indexOf("CARRIED-ONE"));
    // Written to the resumed conversation's file, not only shown.
    expect(
      loadLog(info.id, first.sessionId).some((e) => e.content === moved(2)),
    ).toBe(true);
  });

  it("resume of the current session keeps the queue as it is", async () => {
    const fake = fakeBackend();
    const { mgr, logs } = makeManager(fake);
    const info = await spawn(mgr);
    const old = await startTurn(mgr, fake, info.id);
    queueWhileBusy(mgr, info.id, "KEPT-ONE");
    await mgr.resume(info.id, requireSafeId(old.sessionId));
    const resumed = await freshSession(fake, info.id, old);
    const prompt = resumed.sent.find((m) => m.text.includes("KEPT-ONE"))!;
    expect(prompt.text).not.toContain(CARRIED_NOTE_ONE);
    expect(logs.some((e) => e.content === moved(1))).toBe(false);
    expect(visibleQueue(mgr, info.id).some((m) => m.carried)).toBe(false);
  });

  it("a message that arrives during the change waits for it and goes to the next session", async () => {
    const { mgr, info, fake, first, second } = await secondConversationBusy();
    const resuming = mgr.resume(info.id, requireSafeId(first.sessionId));
    // During the swap: no send-now abort, no steer, no delivery.
    expect(mgr.sendNow(info.id, "member_send_now")).toMatchObject({ ok: true });
    expect(
      mgr.enqueueMessage(
        info.id,
        { sender: SENDER, text: "DURING-CHANGE" },
        { steer: true },
      ),
    ).toMatchObject({ ok: true, steered: false });
    await resuming;
    const resumed = await freshSession(fake, info.id, second);
    expect(second.abortCount).toBe(0);
    expectInOrder(resumed.sent[0].text, [
      "CARRIED-ONE",
      "CARRIED-TWO",
      "DURING-CHANGE",
    ]);
    expect(second.sent.some((m) => m.text.includes("DURING-CHANGE"))).toBe(
      false,
    );
  });

  it("a release clears only its own hold", async () => {
    const { mgr, info, fake, first, second } = await secondConversationBusy();
    const releaseOther = mgr._testHoldQueue(info.id);
    await mgr.resume(info.id, requireSafeId(first.sessionId));
    await sleep(100);
    const resumed = fake.sessionForAgent(info.id)!;
    expect(resumed).not.toBe(second);
    // The resume released its hold; the other one still holds the queue.
    expect(resumed.sent).toHaveLength(0);
    expect(visibleQueue(mgr, info.id)).toHaveLength(2);
    releaseOther();
    await waitUntil(() => resumed.sent.length > 0, "flushed on last release");
    expectCarriedPrompt(resumed.sent[0].text);
  });
});

describe("edit-fork carries the queue to the fork (df2c820b)", () => {
  const PARENT_SID = "fake-session-1";
  const FORK_SID = "forked-1";

  async function editable(cfg: Partial<FakeBackendConfig> = {}) {
    const fake = new FakeBackend({
      session: {
        onSend: (text, _a, s) => {
          if (!text.includes("PARKED")) s.completeTurn({ text: "reply" });
        },
      },
      forkResult: {
        kind: "fork",
        sessionId: FORK_SID,
        forkedFromSessionId: PARENT_SID,
      },
      sessionMessages: [
        { uuid: "u-1", role: "user", text: "first ask" },
        { uuid: "a-1", role: "assistant", text: "reply" },
      ],
      ...cfg,
    });
    const made = makeManager(fake);
    const info = await spawn(made.mgr);
    await made.mgr.sendMessage(info.id, "first ask");
    await waitUntil(
      () => stateOf(made.mgr, info.id) === "waiting_for_response",
      "first turn done",
    );
    const entry = made.mgr
      .getAgentLogs(info.id)
      .find((e) => e.kind === "user_message" && e.content === "first ask")!;
    return { ...made, fake, info, entryId: entry.id };
  }

  it("a message that arrives during the edit goes to the fork after the edited message", async () => {
    const { mgr, logs, fake, info, entryId } = await editable();
    const parent = fake.sessionForAgent(info.id)!;
    const editing = mgr.editMessage(info.id, entryId, "first ask, edited");
    mgr.enqueueMessage(info.id, { sender: SENDER, text: "DURING-EDIT" });
    await editing;
    const fork = fake.sessionForAgent(info.id)!;
    expect(fork.sessionId).toBe(FORK_SID);
    await waitUntil(
      () => fork.sent.some((m) => m.text.includes("DURING-EDIT")),
      "queue flushed into the fork",
    );
    const sentTexts = fork.sent.map((m) => m.text);
    expect(sentTexts.findIndex((t) => t.includes("first ask, edited"))).toBe(0);
    expect(sentTexts.find((t) => t.includes("DURING-EDIT"))).toContain(
      CARRIED_NOTE_ONE,
    );
    expect(parent.sent.some((m) => m.text.includes("DURING-EDIT"))).toBe(false);
    expect(
      logs.filter((e) => e.content === en.tn("systemEntries.queueCarried", 1)),
    ).toHaveLength(1);
  });

  it("a fork that fails releases the hold and keeps the queue for the same conversation", async () => {
    const { mgr, fake, info, entryId } = await editable({
      forkError: new Error("fork refused"),
    });
    const parent = fake.sessionForAgent(info.id)!;
    const editing = mgr.editMessage(info.id, entryId, "first ask, edited");
    mgr.enqueueMessage(info.id, { sender: SENDER, text: "DURING-EDIT" });
    await editing;
    // A failed fork leaves the agent in error, as before, with the message
    // still queued and not marked carried.
    expect(stateOf(mgr, info.id)).toBe("error");
    expect(visibleQueue(mgr, info.id).map((m) => m.text)).toEqual([
      "DURING-EDIT",
    ]);
    expect(visibleQueue(mgr, info.id).some((m) => m.carried)).toBe(false);
    // The next message resumes the same conversation, and the released queue
    // flushes into it with that message.
    mgr.enqueueMessage(info.id, { sender: SENDER, text: "AFTER-FAIL" });
    await waitUntil(() => {
      const cur = fake.sessionForAgent(info.id)!;
      return cur.sent.some((m) => m.text.includes("AFTER-FAIL"));
    }, "queue flushed after the failed fork");
    const cur = fake.sessionForAgent(info.id)!;
    expect(cur.sessionId).toBe(parent.sessionId);
    const prompt = cur.sent.find((m) => m.text.includes("AFTER-FAIL"))!;
    expectInOrder(prompt.text, ["DURING-EDIT", "AFTER-FAIL"]);
    expect(prompt.text).not.toContain(CARRIED_NOTE_ONE);
  });
});

// A backend whose sends fail as not configured while `broken` is set. The
// refusal comes after a timer, as a real backend's does, so a retry loop
// leaves the test's own timers able to fire and report it.
function refusingBackend() {
  const backend = { broken: false };
  class RefusingSession extends FakeSession {
    override async send(text: string, a?: AttachmentSpec[]): Promise<void> {
      await super.send(text, a);
      if (!backend.broken) return;
      await sleep(0);
      throw new BackendNotConfiguredError("Sign in to the backend.");
    }
  }
  class RefusingBackend extends FakeBackend {
    override createSession(opts: CreateSessionOptions): BackendSession {
      const s = new RefusingSession(opts, "fake-session-1", false);
      this.sessions.push(s);
      return s;
    }
  }
  return { backend, fake: new RefusingBackend() };
}

describe("a backend that is not configured keeps the queue (df2c820b)", () => {
  it("keeps the queue and its disk copy, does not retry in a loop, and delivers it with the next message once the backend works", async () => {
    const { backend, fake } = refusingBackend();
    const { mgr, logs } = makeManager(fake);
    const info = await spawn(mgr);
    const session = await startTurn(mgr, fake, info.id);
    const ids = [
      queueWhileBusy(mgr, info.id, "KEPT-ONE"),
      queueWhileBusy(mgr, info.id, "KEPT-TWO"),
    ];
    const diskBefore = persistedQueue(info.id);
    backend.broken = true;
    session.completeTurn();
    const kept = en.tn("systemEntries.queueKept.notConfigured", 2);
    await waitUntil(() => logs.some((e) => e.content === kept), "kept line");
    await sleep(150);
    // One failed attempt, not a loop; the queue and its disk copy as before.
    const attempts = () =>
      session.sent.filter((m) => m.text.includes("KEPT-ONE")).length;
    expect(attempts()).toBe(1);
    expect(stateOf(mgr, info.id)).toBe("waiting_for_response");
    expect(visibleQueue(mgr, info.id).map((m) => m.id)).toEqual(ids);
    expect(persistedQueue(info.id)).toEqual(diskBefore);

    // Fixed: the next message sends the kept queue first, then itself.
    backend.broken = false;
    void mgr.sendMessage(info.id, "AFTER-FIX");
    await waitUntil(() => attempts() === 2, "kept queue delivered");
    const delivered = session.sent.filter((m) => m.text.includes("KEPT-ONE"));
    expectInOrder(delivered[1].text, ["KEPT-ONE", "KEPT-TWO"]);
    await waitUntil(
      () => persistedQueue(info.id).every((m) => !ids.includes(m.id)),
      "delivered items leave the disk copy",
    );
    session.completeTurn();
    await waitUntil(
      () => session.sent.some((m) => m.text.includes("AFTER-FIX")),
      "the new message follows",
    );
  });

  it("send-now retries the kept queue", async () => {
    const { backend, fake } = refusingBackend();
    const { mgr, logs } = makeManager(fake);
    const info = await spawn(mgr);
    const session = await startTurn(mgr, fake, info.id);
    queueWhileBusy(mgr, info.id, "KEPT-ONE");
    backend.broken = true;
    session.completeTurn();
    const kept = en.tn("systemEntries.queueKept.notConfigured", 1);
    await waitUntil(() => logs.some((e) => e.content === kept), "kept line");
    const attempts = () =>
      session.sent.filter((m) => m.text.includes("KEPT-ONE")).length;
    expect(attempts()).toBe(1);
    backend.broken = false;
    expect(mgr.sendNow(info.id, "member_send_now")).toMatchObject({ ok: true });
    await waitUntil(() => attempts() === 2, "kept queue sent again");
    await waitUntil(
      () => visibleQueue(mgr, info.id).length === 0,
      "delivered and drained",
    );
  });
});

// GitHub #57/#58: a native command (CommandConfig.native) queued while the
// agent was busy is carried like any item, and still goes alone and as typed.
describe("a native command in the carried queue", () => {
  const NATIVE = "/code-review low --max-findings 3";

  async function busyWithNativeBetween() {
    const fake = fakeBackend();
    const made = makeManager(fake);
    const info = await spawn(made.mgr);
    const old = await startTurn(made.mgr, fake, info.id);
    queueWhileBusy(made.mgr, info.id, "CARRIED-ONE");
    await made.mgr.sendMessage(info.id, NATIVE);
    queueWhileBusy(made.mgr, info.id, "CARRIED-TWO");
    // Enabling condition: the command waits in the queue, marked native.
    expect(visibleQueue(made.mgr, info.id).map((m) => !!m.native)).toEqual([
      false,
      true,
      false,
    ]);
    expect(old.sent.map((m) => m.text)).toEqual(["kickoff"]);
    return { ...made, fake, info, old };
  }

  async function expectNativeAloneInOrder(
    fake: FakeBackend,
    id: string,
    old: FakeSession,
  ) {
    const fresh = await freshSession(fake, id, old);
    expect(fresh.sent[0].text).toContain("CARRIED-ONE");
    expect(fresh.sent[0].text).not.toContain("code-review");
    fresh.completeTurn({ text: "ok" });
    await waitUntil(() => fresh.sent.length >= 2, "native send");
    expect(fresh.sent[1].text).toBe(NATIVE);
    fresh.completeTurn({ text: "ok" });
    await waitUntil(() => fresh.sent.length >= 3, "last batch");
    expect(fresh.sent[2].text).toContain("CARRIED-TWO");
  }

  // Typed /clear runs the same reset ("typed /clear runs the same reset"
  // above), so one conversation change covers both.
  it("new conversation", async () => {
    const { mgr, info, fake, old } = await busyWithNativeBetween();
    await mgr.newConversation(info.id);
    await expectNativeAloneInOrder(fake, info.id, old);
  });
});
