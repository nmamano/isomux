// Steer delivery without a phantom rejection (tasks 0a248523, 7529b23b;
// internal-docs/steer-delivery-design.md).
//
// Before: an agent's "steer":true at a busy receiver aborted the turn. The
// Claude CLI then reported the cut tool call as "rejected by the user", and the
// receiver stopped and asked the member for instructions.
//
// Now, on a backend with tool-boundary delivery (Claude), the steer waits for
// the running tool batch and the PostToolBatch hook hands the queue to the
// model inside the turn. On every path that still aborts, the flush names the
// cause of the interruption.
//
// Seam: the DI manager (createAgentManager + FakeBackend), as in
// edit-attachments.test.ts. FakeSession.toolBoundary() plays the SDK hook by
// calling the callback the manager put in the session options. Zero LLM calls.

import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { recordGoneSender } from "./gone-sender.ts";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { STATE_ROOT } from "../config.ts";
import { createMember } from "../users.ts";
import { removeStateDir } from "./temp-state.ts";
import {
  loadLog,
  loadMessageQueuesRaw,
  loadSessionsMap,
} from "../persistence.ts";
import {
  AGENT_INTERRUPT_NOTE,
  MEMBER_INTERRUPT_NOTE,
  TOOL_BOUNDARY_NOTE,
  createAgentManager,
} from "../agent-manager.ts";
import { OfficeState } from "../../shared/office-state.ts";
import { msg } from "../../shared/i18n/log-message.ts";
import { claudeProjectDir } from "../cwd-utils.ts";
import {
  clearTestManagedOfficeEnv,
  setTestManagedOfficeEnv,
} from "./managed-office-env.ts";
import {
  formatAttachmentLines,
  resolveAttachmentNotices,
} from "../attachment-prompt.ts";
import {
  FakeBackend,
  type FakeBackendConfig,
  type FakeSession,
} from "./fake-backend.ts";
import type { EventHandler } from "../internal-types.ts";
import type {
  AgentInfo,
  Attachment,
  LogEntry,
  QueuedMessage,
  RoomWire,
} from "../../shared/types.ts";

beforeEach(() => {
  removeStateDir(STATE_ROOT);
  mkdirSync(STATE_ROOT, { recursive: true });
  recordGoneSender("agent-sender");
});

const activeFakes: FakeBackend[] = [];

afterEach(() => {
  for (const f of activeFakes) f.sessions.forEach((s) => s.close());
  activeFakes.length = 0;
  clearTestManagedOfficeEnv();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(
  pred: () => boolean,
  timeoutMs = 2000,
  label = "condition",
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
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

// Every send parks its turn (busy, no turn_completed) until the test calls
// completeTurn(), so a test holds the receiver mid-turn as long as it needs.
function fakeBackend(cfg: FakeBackendConfig = {}): FakeBackend {
  return new FakeBackend({
    session: {
      onSend: (_t, _a, s) => s.push({ kind: "assistant_text", text: "..." }),
    },
    ...cfg,
  });
}

function makeManager(fake: FakeBackend) {
  const logs: LogEntry[] = [];
  // Every state an agent entered, in order.
  const states: { agentId: string; state: string }[] = [];
  const sink: EventHandler = (e) => {
    const ev = e as {
      type?: string;
      entry?: LogEntry;
      agentId?: string;
      changes?: { state?: string };
    };
    if (ev.type === "log_entry" && ev.entry) logs.push(ev.entry);
    if (ev.type === "agent_updated" && ev.agentId && ev.changes?.state)
      states.push({ agentId: ev.agentId, state: ev.changes.state });
  };
  const mgr = createAgentManager({
    resolveBackend: () => fake,
    officeState: new OfficeState({ rooms }),
    initialRooms: [],
    eventSink: sink,
    // The office's room rule (isomux-office.ts canAccess): a steer from a
    // sender whose manager reaches no room never cuts a turn (task 9d6ea9e9).
    canAccess: (user, roomId) =>
      user.role === "owner" || user.allowedRooms.includes(roomId),
  });
  mgr.configureAgentTurnDeps();
  activeFakes.push(fake);
  return { mgr, logs, states };
}

type Manager = ReturnType<typeof makeManager>["mgr"];

async function spawn(
  mgr: Manager,
  agentType: AgentInfo["agentType"] = "claude",
): Promise<AgentInfo> {
  const info = await mgr.spawn(
    "Receiver",
    STATE_ROOT,
    "default",
    undefined,
    undefined,
    "room-a",
    undefined,
    undefined,
    undefined,
    undefined,
    agentType,
  );
  if (!info) throw new Error("spawn returned null");
  return info;
}

function stateOf(mgr: Manager, id: string): string | undefined {
  return mgr.getAgent(id)?.state;
}

function visibleQueue(mgr: Manager, id: string): QueuedMessage[] {
  return mgr.getAllAgents().find((a) => a.id === id)?.queue ?? [];
}

function persistedQueue(id: string): unknown[] {
  const rec = loadMessageQueuesRaw()[id] as { queue?: unknown[] } | undefined;
  return rec?.queue ?? [];
}

// Start a turn and wait until the receiver is running it.
async function startTurn(
  mgr: Manager,
  fake: FakeBackend,
  id: string,
  text = "kickoff",
): Promise<FakeSession> {
  void mgr.sendMessage(id, text);
  await waitUntil(
    () =>
      stateOf(mgr, id) === "thinking" &&
      !!fake.sessionForAgent(id)?.sent.some((m) => m.text.includes(text)),
    2000,
    `turn "${text}" running`,
  );
  return fake.sessionForAgent(id)!;
}

function steer(mgr: Manager, id: string, text: string, extra = {}) {
  return mgr.enqueueMessage(
    id,
    { sender: SENDER, text, ...extra },
    {
      steer: true,
    },
  );
}

// Everything any session of this agent received, in order.
function allSent(fake: FakeBackend, id: string): string[] {
  return fake.sessions
    .filter((s) => s.opts.agentId === id)
    .flatMap((s) => s.sent.map((m) => m.text));
}

describe("steer at a backend with tool-boundary delivery", () => {
  it("waits for the tool batch, then delivers inside the turn without aborting", async () => {
    const fake = fakeBackend({ toolBoundaryDelivery: true });
    const { mgr, logs } = makeManager(fake);
    const info = await spawn(mgr);
    const session = await startTurn(mgr, fake, info.id);

    const r = steer(mgr, info.id, "urgent");
    expect(r).toMatchObject({ ok: true, queued: false, steered: true });
    expect("steerDeclined" in r).toBe(false);
    // Nothing was cut: same session, no abort, no interruption line.
    expect(session.abortCount).toBe(0);
    expect(session.closed).toBe(false);
    expect(fake.createSessionCount).toBe(1);
    expect(
      logs.some((e) => e.kind === "system" && /interrupt/i.test(e.content)),
    ).toBe(false);
    expect(visibleQueue(mgr, info.id).map((m) => m.text)).toEqual(["urgent"]);

    const text = session.toolBoundary();
    expect(text).not.toBeNull();
    expect(text!.startsWith(TOOL_BOUNDARY_NOTE)).toBe(true);
    expect(text).toContain("urgent");
    expect(text).toContain("agent-sender");

    // Logged at delivery, gone from the visible queue, still durable on disk
    // until the turn completes.
    const delivered = logs.filter(
      (e) => e.kind === "user_message" && e.content === "urgent",
    );
    expect(delivered).toHaveLength(1);
    expect(delivered[0].metadata?.delivery).toBe("tool_boundary");
    expect(delivered[0].metadata?.sender_agent_id).toBe("agent-sender");
    expect(visibleQueue(mgr, info.id)).toEqual([]);
    expect(persistedQueue(info.id)).toHaveLength(1);

    // A second boundary in the same turn has nothing new to deliver.
    expect(session.toolBoundary()).toBeNull();

    session.completeTurn();
    await waitUntil(
      () => stateOf(mgr, info.id) === "waiting_for_response",
      2000,
      "idle",
    );
    await sleep(100);
    // Drained at turn_completed: no second delivery through the flush.
    expect(allSent(fake, info.id).filter((t) => t.includes("urgent"))).toEqual(
      [],
    );
    expect(persistedQueue(info.id)).toEqual([]);
  });

  it("delivers through the turn-end flush when no tool boundary comes", async () => {
    const fake = fakeBackend({ toolBoundaryDelivery: true });
    const { mgr, logs } = makeManager(fake);
    const info = await spawn(mgr);
    const session = await startTurn(mgr, fake, info.id);

    expect(steer(mgr, info.id, "urgent")).toMatchObject({ steered: true });
    session.completeTurn();
    await waitUntil(
      () => session.sent.some((m) => m.text.includes("urgent")),
      2000,
      "flushed",
    );
    const entry = logs.find(
      (e) => e.kind === "user_message" && e.content === "urgent",
    );
    expect(entry?.metadata?.delivery).toBeUndefined();
  });

  it("leaves a queue holding a member message to the turn-end flush", async () => {
    const fake = fakeBackend({ toolBoundaryDelivery: true });
    const { mgr } = makeManager(fake);
    const info = await spawn(mgr);
    const session = await startTurn(mgr, fake, info.id);

    void mgr.sendMessage(info.id, "from the member");
    await waitUntil(
      () => visibleQueue(mgr, info.id).length === 1,
      2000,
      "member message queued",
    );
    expect(steer(mgr, info.id, "urgent")).toMatchObject({ steered: true });
    expect(session.toolBoundary()).toBeNull();
    expect(visibleQueue(mgr, info.id)).toHaveLength(2);

    session.completeTurn();
    await waitUntil(
      () =>
        session.sent.some(
          (m) =>
            m.text.includes("from the member") && m.text.includes("urgent"),
        ),
      2000,
      "both flushed together",
    );
  });

  it("carries attachments as the same path notices a backend send adds", async () => {
    const fake = fakeBackend({ toolBoundaryDelivery: true });
    const { mgr } = makeManager(fake);
    const info = await spawn(mgr);
    const dir = join(STATE_ROOT, "logs", info.id, "files");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ATTACHMENT.filename), "hello notes\n");
    const session = await startTurn(mgr, fake, info.id);

    steer(mgr, info.id, "see attached", { attachments: [ATTACHMENT] });
    const text = session.toolBoundary();
    const [notice] = formatAttachmentLines(
      resolveAttachmentNotices(info.id, [ATTACHMENT]),
    );
    expect(notice).toBeDefined();
    expect(text).toContain(notice);
  });

  it("a cancelled steer leaves no steer behind for a later plain message", async () => {
    const fake = fakeBackend({ toolBoundaryDelivery: true });
    const { mgr } = makeManager(fake);
    const info = await spawn(mgr);
    const session = await startTurn(mgr, fake, info.id);

    const r = steer(mgr, info.id, "never mind");
    expect(r.ok && r.messageId).toBeTruthy();
    expect(
      mgr.cancelQueued(info.id, (r as { messageId: string }).messageId).ok,
    ).toBe(true);
    mgr.enqueueMessage(info.id, { sender: SENDER, text: "plain" });
    expect(session.toolBoundary()).toBeNull();
  });

  it("a hook still firing in a replaced session claims nothing", async () => {
    // Codex agent type: the slow-path abort reinstalls a session, and Codex
    // fresh-starts instead of resuming the fake session id.
    const fake = fakeBackend({ toolBoundaryDelivery: true });
    const { mgr } = makeManager(fake);
    const info = await spawn(mgr, "codex");
    const oldSession = await startTurn(mgr, fake, info.id);
    await mgr.abort(info.id);
    await waitUntil(
      () =>
        fake.sessionForAgent(info.id) !== oldSession &&
        stateOf(mgr, info.id) === "waiting_for_response",
      3000,
      "replaced",
    );
    const newSession = await startTurn(mgr, fake, info.id, "second turn");

    steer(mgr, info.id, "urgent");
    expect(oldSession.toolBoundary()).toBeNull();
    expect(visibleQueue(mgr, info.id)).toHaveLength(1);
    expect(newSession.toolBoundary()).toContain("urgent");
  });

  it("a claim whose session ends before turn_completed is delivered again", async () => {
    const fake = fakeBackend({ toolBoundaryDelivery: true });
    const { mgr } = makeManager(fake);
    const info = await spawn(mgr, "codex");
    const session = await startTurn(mgr, fake, info.id);

    steer(mgr, info.id, "urgent");
    expect(session.toolBoundary()).toContain("urgent");
    // A member Stop replaces the session before this turn completes.
    await mgr.abort(info.id);
    // At-least-once: the replacement session receives it through the flush.
    await waitUntil(
      () =>
        fake.sessionForAgent(info.id) !== session &&
        fake
          .sessionForAgent(info.id)!
          .sent.some((m) => m.text.includes("urgent")),
      3000,
      "redelivered",
    );
  });

  it("boundary steers interrupt nothing, so the rate limit neither counts nor refuses them", async () => {
    const fake = fakeBackend({ toolBoundaryDelivery: true });
    const { mgr } = makeManager(fake);
    const info = await spawn(mgr);
    await startTurn(mgr, fake, info.id);

    const outcomes = [1, 2, 3, 4, 5].map((i) => steer(mgr, info.id, `s${i}`));
    for (const r of outcomes) expect(r).toMatchObject({ steered: true });
  });
});

// Codex has no hook to pull from: the manager pushes the eligible queue into
// the running turn (BackendSession.steer -> turn/steer) and logs it only when
// the engine reports that it recorded it (steer_delivered). Acceptance is not
// delivery: a turn that ends first drops the text, and the turn-end flush
// sends it instead (probe, 2026-10-19).
describe("steer at a push session (Codex turn/steer)", () => {
  // steerAnswer unset: each steer() call waits for the test to answer it.
  function pushBackend(
    session: FakeBackendConfig["session"] = {},
  ): FakeBackend {
    return new FakeBackend({
      toolBoundaryDelivery: true,
      session: {
        onSend: (_t, _a, s) => s.push({ kind: "assistant_text", text: "..." }),
        steerPush: true,
        ...session,
      },
    });
  }

  async function steerCall(session: FakeSession, n: number) {
    await waitUntil(
      () => session.steerCalls.length >= n,
      2000,
      `steer call ${n}`,
    );
    return session.steerCalls[n - 1];
  }

  function userEntries(logs: LogEntry[], text: string): LogEntry[] {
    return logs.filter((e) => e.kind === "user_message" && e.content === text);
  }

  function sentCount(fake: FakeBackend, id: string, text: string): number {
    return allSent(fake, id).filter((t) => t.includes(text)).length;
  }

  async function settle(mgr: Manager, session: FakeSession, id: string) {
    session.completeTurn();
    await waitUntil(
      () => stateOf(mgr, id) === "waiting_for_response",
      2000,
      "idle",
    );
    await sleep(100);
  }

  it("pushes the steer into the running turn and logs it when the engine records it", async () => {
    const fake = pushBackend();
    const { mgr, logs } = makeManager(fake);
    const info = await spawn(mgr, "codex");
    const session = await startTurn(mgr, fake, info.id);

    const r = steer(mgr, info.id, "urgent") as { messageId: string };
    expect(r).toMatchObject({ ok: true, queued: false, steered: true });
    const call = await steerCall(session, 1);
    expect(call.text.startsWith(TOOL_BOUNDARY_NOTE)).toBe(true);
    expect(call.text).toContain("urgent");
    expect(call.text).toContain("agent-sender");
    // Nothing was cut.
    expect(session.abortCount).toBe(0);
    expect(session.closed).toBe(false);
    expect(fake.createSessionCount).toBe(1);

    // Pending: hidden from the queue, not cancellable, still on disk.
    expect(visibleQueue(mgr, info.id)).toEqual([]);
    expect(mgr.cancelQueued(info.id, r.messageId)).toEqual({
      ok: false,
      reason: "not_queued",
    });
    expect(persistedQueue(info.id)).toHaveLength(1);

    // Accepted is not delivered: no chat entry yet.
    call.resolve(true);
    await sleep(50);
    expect(userEntries(logs, "urgent")).toEqual([]);

    session.push({ kind: "steer_delivered", steerId: call.steerId });
    await waitUntil(
      () => userEntries(logs, "urgent").length === 1,
      2000,
      "logged at the record",
    );
    const [entry] = userEntries(logs, "urgent");
    expect(entry.metadata?.delivery).toBe("tool_boundary");
    expect(entry.metadata?.sender_agent_id).toBe("agent-sender");
    // A repeated record logs nothing more.
    session.push({ kind: "steer_delivered", steerId: call.steerId });

    await settle(mgr, session, info.id);
    expect(userEntries(logs, "urgent")).toHaveLength(1);
    expect(sentCount(fake, info.id, "urgent")).toBe(0);
    expect(persistedQueue(info.id)).toEqual([]);
  });

  it("a refused steer goes back to the queue and the turn-end flush sends it", async () => {
    const fake = pushBackend({ steerAnswer: false });
    const { mgr, logs } = makeManager(fake);
    const info = await spawn(mgr, "codex");
    const session = await startTurn(mgr, fake, info.id);

    expect(steer(mgr, info.id, "urgent")).toMatchObject({ steered: true });
    await steerCall(session, 1);
    await waitUntil(
      () => visibleQueue(mgr, info.id).length === 1,
      2000,
      "released to the queue",
    );
    expect(session.abortCount).toBe(0);

    session.completeTurn();
    await waitUntil(
      () => sentCount(fake, info.id, "urgent") === 1,
      2000,
      "flushed",
    );
    const entries = userEntries(logs, "urgent");
    expect(entries).toHaveLength(1);
    expect(entries[0].metadata?.delivery).toBeUndefined();
  });

  it("an accepted steer that the turn's end drops is sent once by the flush; a late record logs nothing", async () => {
    const fake = pushBackend();
    const { mgr, logs } = makeManager(fake);
    const info = await spawn(mgr, "codex");
    const session = await startTurn(mgr, fake, info.id);

    steer(mgr, info.id, "urgent");
    const call = await steerCall(session, 1);
    call.resolve(true);
    await sleep(20);

    session.completeTurn();
    await waitUntil(
      () => sentCount(fake, info.id, "urgent") === 1,
      2000,
      "flushed",
    );
    // Codex can send items after turn/completed.
    session.push({ kind: "steer_delivered", steerId: call.steerId });
    await sleep(100);
    const entries = userEntries(logs, "urgent");
    expect(entries).toHaveLength(1);
    expect(entries[0].metadata?.delivery).toBeUndefined();
    expect(sentCount(fake, info.id, "urgent")).toBe(1);
  });

  // Task 95802f3b: the engine stopped a turn the provider never answered.
  // The session is healthy, so the steer the stopped turn never recorded is
  // sent once by the flush, and the agent never enters error.
  it("a turn stopped for no provider answer: the pending steer is sent once by the flush, and the agent never enters error", async () => {
    const fake = pushBackend();
    const { mgr, logs, states } = makeManager(fake);
    const info = await spawn(mgr, "codex");
    const session = await startTurn(mgr, fake, info.id);

    expect(steer(mgr, info.id, "urgent")).toMatchObject({ steered: true });
    const call = await steerCall(session, 1);
    call.resolve(true);
    await sleep(20);

    const mark = states.length;
    const errorsBefore = logs.filter((e) => e.kind === "error").length;
    const line = msg("systemEntries.backendFailure.providerNoAnswer", {
      minutes: 10,
    });
    session.push({
      kind: "turn_completed",
      status: "failed",
      error: line,
      providerNoAnswer: true,
    });
    await waitUntil(
      () =>
        sentCount(fake, info.id, "urgent") > 0 ||
        stateOf(mgr, info.id) === "error",
      2000,
      "flushed or failed",
    );
    await sleep(100);
    const mine = states
      .slice(mark)
      .filter((s) => s.agentId === info.id)
      .map((s) => s.state);
    expect(mine).toContain("waiting_for_response");
    expect(mine).not.toContain("error");
    expect(mgr.getAgent(info.id)?.failure ?? null).toBeNull();
    expect(sentCount(fake, info.id, "urgent")).toBe(1);
    // One line, the engine's own: no second line from the turn's caller.
    const errors = logs.filter((e) => e.kind === "error").slice(errorsBefore);
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toEqual([line]);
  });

  it("an answer that comes after the turn ended touches nothing, not even a later steer", async () => {
    const fake = pushBackend();
    const { mgr, logs } = makeManager(fake);
    const info = await spawn(mgr, "codex");
    const session = await startTurn(mgr, fake, info.id);

    steer(mgr, info.id, "urgent");
    const first = await steerCall(session, 1);
    // The turn ends before codex answers; the flush starts the next turn.
    session.completeTurn();
    await waitUntil(
      () =>
        sentCount(fake, info.id, "urgent") === 1 &&
        stateOf(mgr, info.id) === "thinking",
      2000,
      "flushed into a new turn",
    );

    const r2 = steer(mgr, info.id, "second") as { messageId: string };
    const second = await steerCall(session, 2);
    expect(second.steerId).not.toBe(first.steerId);
    expect(second.text).toContain("second");
    expect(second.text).not.toContain("urgent");

    // The stale refusal arrives now. The pending second steer stays pending.
    first.resolve(false);
    await sleep(50);
    expect(visibleQueue(mgr, info.id)).toEqual([]);
    expect(mgr.cancelQueued(info.id, r2.messageId)).toEqual({
      ok: false,
      reason: "not_queued",
    });

    second.resolve(true);
    session.push({ kind: "steer_delivered", steerId: second.steerId });
    await waitUntil(
      () => userEntries(logs, "second").length === 1,
      2000,
      "second logged",
    );
    await settle(mgr, session, info.id);
    expect(sentCount(fake, info.id, "urgent")).toBe(1);
    expect(sentCount(fake, info.id, "second")).toBe(0);
    expect(userEntries(logs, "urgent")).toHaveLength(1);
    expect(userEntries(logs, "second")).toHaveLength(1);
  });

  it("two steers in one turn are two pushes; the second does not resend the first", async () => {
    const fake = pushBackend();
    const { mgr, logs } = makeManager(fake);
    const info = await spawn(mgr, "codex");
    const session = await startTurn(mgr, fake, info.id);

    steer(mgr, info.id, "one");
    const a = await steerCall(session, 1);
    steer(mgr, info.id, "two");
    const b = await steerCall(session, 2);
    expect(b.steerId).not.toBe(a.steerId);
    expect(b.text).toContain("two");
    expect(b.text).not.toContain("one");

    a.resolve(true);
    b.resolve(true);
    session.push({ kind: "steer_delivered", steerId: a.steerId });
    session.push({ kind: "steer_delivered", steerId: b.steerId });
    await waitUntil(
      () =>
        userEntries(logs, "one").length === 1 &&
        userEntries(logs, "two").length === 1,
      2000,
      "both logged",
    );
    await settle(mgr, session, info.id);
    expect(sentCount(fake, info.id, "one")).toBe(0);
    expect(sentCount(fake, info.id, "two")).toBe(0);
  });

  it("a refused steer is offered again at the next tool call", async () => {
    const fake = pushBackend();
    const { mgr, logs } = makeManager(fake);
    const info = await spawn(mgr, "codex");
    const session = await startTurn(mgr, fake, info.id);

    steer(mgr, info.id, "urgent");
    // For example: codex has not started the turn yet, so there is no turn id.
    (await steerCall(session, 1)).resolve(false);
    await waitUntil(
      () => visibleQueue(mgr, info.id).length === 1,
      2000,
      "released",
    );

    session.push({
      kind: "tool_call",
      toolUseId: "call-1",
      name: "Bash",
      input: { command: "ls" },
    });
    const retry = await steerCall(session, 2);
    expect(retry.text).toContain("urgent");
    retry.resolve(true);
    session.push({ kind: "steer_delivered", steerId: retry.steerId });
    await waitUntil(
      () => userEntries(logs, "urgent").length === 1,
      2000,
      "logged",
    );
    expect(userEntries(logs, "urgent")[0].metadata?.delivery).toBe(
      "tool_boundary",
    );
    await settle(mgr, session, info.id);
    expect(sentCount(fake, info.id, "urgent")).toBe(0);
  });

  it("a queue holding a member message is not pushed; both go in the turn-end flush", async () => {
    const fake = pushBackend();
    const { mgr } = makeManager(fake);
    const info = await spawn(mgr, "codex");
    const session = await startTurn(mgr, fake, info.id);

    void mgr.sendMessage(info.id, "from the member");
    await waitUntil(
      () => visibleQueue(mgr, info.id).length === 1,
      2000,
      "member message queued",
    );
    expect(steer(mgr, info.id, "urgent")).toMatchObject({ steered: true });
    await sleep(50);
    expect(session.steerCalls).toEqual([]);
    expect(session.abortCount).toBe(0);

    session.completeTurn();
    await waitUntil(
      () =>
        session.sent.some(
          (m) =>
            m.text.includes("from the member") && m.text.includes("urgent"),
        ),
      2000,
      "both flushed together",
    );
  });

  describe("a member's Send now while a steer is pending", () => {
    // Codex interrupts in place: the session stays, and the interrupted
    // turn_completed ends the turn.
    async function sendNowAndInterrupt(
      mgr: Manager,
      session: FakeSession,
      id: string,
      beforeTurnEnd: () => void,
    ) {
      void mgr.sendMessage(
        id,
        "change of plan",
        "Morgan",
        undefined,
        undefined,
        {
          sendNow: true,
        },
      );
      await waitUntil(() => session.abortCount === 1, 2000, "interrupt sent");
      beforeTurnEnd();
      session.completeTurn({ status: "interrupted" });
      await waitUntil(
        () => session.sent.some((m) => m.text.includes("change of plan")),
        3000,
        "member message delivered",
      );
      await sleep(100);
    }

    it("recorded before the interrupt ended the turn: logged once, not sent again", async () => {
      const fake = pushBackend({ abortInPlace: true });
      const { mgr, logs } = makeManager(fake);
      const info = await spawn(mgr, "codex");
      const session = await startTurn(mgr, fake, info.id);

      steer(mgr, info.id, "urgent");
      const call = await steerCall(session, 1);
      call.resolve(true);
      await sendNowAndInterrupt(mgr, session, info.id, () =>
        session.push({ kind: "steer_delivered", steerId: call.steerId }),
      );

      expect(fake.sessionForAgent(info.id)).toBe(session);
      const entries = userEntries(logs, "urgent");
      expect(entries).toHaveLength(1);
      expect(entries[0].metadata?.delivery).toBe("tool_boundary");
      expect(sentCount(fake, info.id, "urgent")).toBe(0);
    });

    it("dropped by the interrupt: the flush sends it once, with the member's message", async () => {
      const fake = pushBackend({ abortInPlace: true });
      const { mgr, logs } = makeManager(fake);
      const info = await spawn(mgr, "codex");
      const session = await startTurn(mgr, fake, info.id);

      steer(mgr, info.id, "urgent");
      (await steerCall(session, 1)).resolve(true);
      await sendNowAndInterrupt(mgr, session, info.id, () => {});

      expect(fake.sessionForAgent(info.id)).toBe(session);
      const flushed = session.sent.find((m) =>
        m.text.includes("change of plan"),
      )!.text;
      expect(flushed).toContain("urgent");
      expect(sentCount(fake, info.id, "urgent")).toBe(1);
      expect(userEntries(logs, "urgent")).toHaveLength(1);
    });
  });

  it("a pending steer whose session is replaced is delivered by the next session", async () => {
    const fake = pushBackend();
    const { mgr } = makeManager(fake);
    const info = await spawn(mgr, "codex");
    const session = await startTurn(mgr, fake, info.id);

    steer(mgr, info.id, "urgent");
    (await steerCall(session, 1)).resolve(true);
    await sleep(20);
    // A member Stop that replaces the session (no in-place interrupt).
    await mgr.abort(info.id);
    await waitUntil(
      () =>
        fake.sessionForAgent(info.id) !== session &&
        fake
          .sessionForAgent(info.id)!
          .sent.some((m) => m.text.includes("urgent")),
      3000,
      "redelivered",
    );
  });
});

describe("paths that still abort name the cause", () => {
  // A member's send-now gets the member note: queue.test.ts, "busy agent: a
  // sendNow send lands in the queue and immediately drains to the backend".
  it("an agent steer at a backend without boundary delivery gets the agent note, once; a later plain queue gets none", async () => {
    const fake = fakeBackend();
    const { mgr } = makeManager(fake);
    const info = await spawn(mgr, "codex");
    // A live sender whose manager reaches the room: a steer from outside the
    // manager's rooms never aborts (task 9d6ea9e9).
    const morgan = createMember("Morgan", { role: "owner" });
    if (!morgan.ok) throw new Error(morgan.error);
    const peer = await mgr.spawn(
      "Sender",
      STATE_ROOT,
      "default",
      undefined,
      undefined,
      "room-a",
      undefined,
      undefined,
      undefined,
      undefined,
      "claude",
      undefined,
      morgan.user.id,
    );
    if (!peer) throw new Error("spawn returned null");
    const sender: QueuedMessage["sender"] = { ...SENDER, agentId: peer.id };
    const first = await startTurn(mgr, fake, info.id);
    expect(steer(mgr, info.id, "urgent", { sender })).toMatchObject({
      steered: true,
    });
    await waitUntil(
      () => allSent(fake, info.id).some((t) => t.includes("urgent")),
      3000,
      "delivered after the abort",
    );
    const delivered = allSent(fake, info.id).find((t) => t.includes("urgent"))!;
    expect(delivered.startsWith(AGENT_INTERRUPT_NOTE)).toBe(true);
    expect(fake.sessionForAgent(info.id)).not.toBe(first);
    // The steer's delivery is itself a parked turn; finish it.
    fake.sessionForAgent(info.id)!.completeTurn();
    await waitUntil(
      () => stateOf(mgr, info.id) === "waiting_for_response",
      2000,
      "idle",
    );

    const session = await startTurn(mgr, fake, info.id, "next job");
    // A plain agent message while busy (a real denial or refusal in this turn
    // stays the model's own business): no interruption, so no cause note.
    mgr.enqueueMessage(info.id, { sender: SENDER, text: "fyi" });
    session.completeTurn();
    await waitUntil(
      () => session.sent.some((m) => m.text.includes("fyi")),
      2000,
      "plain flush",
    );
    const plain = session.sent.find((m) => m.text.includes("fyi"))!.text;
    expect(plain.includes(AGENT_INTERRUPT_NOTE)).toBe(false);
    expect(plain.includes(MEMBER_INTERRUPT_NOTE)).toBe(false);
  });
});

describe("edit after a tool-boundary delivery", () => {
  const PARENT_SID = "fake-session-1";
  const FORK_SID = "forked-1";

  it("a boundary-delivered agent message with the same text does not shift the edit target", async () => {
    // Agent entries carry no username, so a member message sent without one
    // has the same edit text: the collision the exclusion guards against.
    const claudeHome = join(STATE_ROOT, "claude-home");
    setTestManagedOfficeEnv({ CLAUDE_CONFIG_DIR: claudeHome });
    const fake = fakeBackend({
      toolBoundaryDelivery: true,
      forkResult: {
        kind: "fork",
        sessionId: FORK_SID,
        forkedFromSessionId: PARENT_SID,
      },
      // The transcript: the hook context is not a user message, so the only
      // user messages are the two the member sent.
      sessionMessages: [
        { uuid: "u-0", role: "user", text: "kickoff" },
        { uuid: "a-0", role: "assistant", text: "..." },
        { uuid: "u-1", role: "user", text: "same words" },
        { uuid: "a-1", role: "assistant", text: "..." },
      ],
    });
    const { mgr } = makeManager(fake);
    const info = await spawn(mgr);
    const session = await startTurn(mgr, fake, info.id);
    steer(mgr, info.id, "same words");
    expect(session.toolBoundary()).not.toBeNull();
    session.completeTurn();
    await waitUntil(
      () => stateOf(mgr, info.id) === "waiting_for_response",
      2000,
      "idle",
    );
    void mgr.sendMessage(info.id, "same words");
    await waitUntil(
      () => session.sent.some((m) => m.text === "same words"),
      2000,
      "member message sent",
    );
    session.completeTurn();
    await waitUntil(
      () => stateOf(mgr, info.id) === "waiting_for_response",
      2000,
      "idle again",
    );

    const dir = claudeProjectDir(info.cwd, { CLAUDE_CONFIG_DIR: claudeHome });
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${FORK_SID}.jsonl`), "");
    const memberEntry = loadLog(info.id, PARENT_SID).find(
      (e) =>
        e.kind === "user_message" &&
        e.content === "same words" &&
        e.metadata?.delivery === undefined,
    )!;
    expect(memberEntry).toBeDefined();
    // The edited turn parks like every turn here; the fork is what counts.
    void mgr.editMessage(info.id, memberEntry.id, "other words");
    await waitUntil(
      () => !!loadSessionsMap(info.id)[FORK_SID],
      2000,
      "fork persisted",
    );
    // Forked right before the member's own message, not somewhere else.
    expect(fake.lastForkTarget).toBe("u-1");
  });
});
