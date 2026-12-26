// Task 5d8e6cd4: a process killed during a turn its engine never saved leaves
// a session with no conversation in it. The office drops that session, starts
// a fresh one, and sends the messages the dead process had accepted again,
// first, with one chat line. Seam: the DI manager with a FakeBackend; the kill
// is endStream() with no turn_completed, and the engine's stored-session fact
// is FakeBackend.setStoredSessionState.
//
// What each test pins, and the mutant it was seen red on, is named above it.

import { describe, it, expect } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  FakeBackend,
  type FakeSession,
  type FakeSessionConfig,
} from "./fake-backend.ts";
import { OfficeState } from "../../shared/office-state.ts";
import type { AgentInfo, RoomWire } from "../../shared/types.ts";
import { STATE_ROOT } from "../config.ts";
import { createAgentManager, type LimitResumeClock } from "../agent-manager.ts";
import { loadMessageQueuesRaw, saveMessageQueues } from "../persistence.ts";
import { RESTART_WAKE_CLEAR_DELAY_MS } from "../restart-wake.ts";
import type { EventHandler } from "../internal-types.ts";
import { removeStateDir } from "./temp-state.ts";

type Manager = ReturnType<typeof createAgentManager>;

function rooms(...ids: string[]): RoomWire[] {
  return ids.map((id, i) => ({
    id,
    name: id,
    prompt: null,
    canCloseWhenEmpty: i > 0,
  }));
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

// A backend whose FIRST session never ends a turn (its process is killed in
// the test), and whose later sessions answer every send.
function backend(): { fake: FakeBackend; first: () => FakeSession } {
  const fake: FakeBackend = new FakeBackend({
    session: {
      onSend: (_t, _a, s) => {
        if (s !== fake.sessions[0]) s.completeTurn({ text: "ok" });
      },
    },
  });
  return { fake, first: () => fake.sessions[0] };
}

function manager(
  fake: FakeBackend,
  room: string,
  sink?: EventHandler,
  clock?: LimitResumeClock,
) {
  const mgr = createAgentManager({
    resolveBackend: () => fake,
    officeState: new OfficeState({ rooms: rooms(room) }),
    initialRooms: [],
    ...(sink ? { eventSink: sink } : {}),
    ...(clock ? { restartWakeClock: clock } : {}),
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

function send(
  mgr: Manager,
  id: string,
  text: string,
  clientMessageId?: string,
) {
  return mgr.enqueueMessage(id, {
    sender: { kind: "user", username: "tester" },
    text,
    ...(clientMessageId ? { clientMessageId } : {}),
  });
}

// FRESH_RESENT says a fresh session started in place of the stored one, so
// it belongs only where the session was dropped. A resend with no dropped
// session (a resumed session, or a process that never reported one) writes
// no line about the messages sent again (task 15cdecf4): the agent answers
// them as usual. ANY_RESEND is the base of every key for such a line.
const FRESH_RESENT = "systemEntries.unsavedResent";
const ANY_RESEND = "systemEntries.unsaved";

// The entries in the agent's chat written from one catalog key.
function entriesWithKey(mgr: Manager, id: string, key: string): number {
  return mgr
    .getAgentLogs(id)
    .filter((entry) =>
      (entry.message ?? []).some(
        (part) => typeof part !== "string" && part.key.startsWith(key),
      ),
    ).length;
}

// The agent's stored queue record, as the next boot reads it.
function stored(id: string): {
  queue?: unknown[];
  unsaved?: {
    sessionId: string | null;
    items: { text: string }[];
    groups?: { inputId: string | null }[];
  };
} {
  return (loadMessageQueuesRaw()[id] ?? {}) as ReturnType<typeof stored>;
}

const sentText = (s: FakeSession | undefined) =>
  (s?.sent ?? []).map((m) => m.text).join("\n");

// The first session accepted "first", then its process died before the
// engine ended the turn; the engine stored the session as `state`.
async function killFirstTurn(
  mgr: Manager,
  fake: FakeBackend,
  first: () => FakeSession,
  id: string,
  state: "empty" | "durable",
  clientMessageId?: string,
): Promise<void> {
  expect(send(mgr, id, "first", clientMessageId).ok).toBe(true);
  await waitUntil(() => (first()?.sent.length ?? 0) > 0, "first accepted");
  // Written with the drain: the record holds it, the queue does not.
  await waitUntil(
    () => (stored(id).unsaved?.items.length ?? 0) === 1,
    "record stored",
  );
  expect(stored(id).queue ?? []).toEqual([]);
  expect(stored(id).unsaved?.items[0].text).toBe("first");
  fake.setStoredSessionState(first().sessionId, state);
  first().endStream();
  await waitUntil(() => mgr.getAgent(id)?.state === "error", "process died");
}

describe("a session the engine never saved", () => {
  // MUTANTS: dropUnresumableSession without requeueUnsavedDelivery (dies on
  // the order check); no line for the requeue (dies on the line count); the
  // record never cleared at turn end (dies on the last line).
  it("is dropped, and a fresh session gets its messages again, first, with one line", async () => {
    const room = "room-unsaved-runtime";
    const { fake, first } = backend();
    const mgr = manager(fake, room);
    const id = await spawn(mgr, room);
    await killFirstTurn(mgr, fake, first, id, "empty");

    expect(send(mgr, id, "second").ok).toBe(true);
    await waitUntil(
      () => sentText(fake.sessions[1]).includes("second"),
      "fresh session got the new message",
    );
    expect(fake.resumeSessionCount).toBe(0);
    expect(fake.createSessionCount).toBe(2);
    const text = sentText(fake.sessions[1]);
    expect(text.indexOf("first")).toBeGreaterThanOrEqual(0);
    expect(text.indexOf("first")).toBeLessThan(text.indexOf("second"));
    expect(entriesWithKey(mgr, id, FRESH_RESENT)).toBe(1);
    expect(entriesWithKey(mgr, id, "systemEntries.sessionNotResumable")).toBe(
      0,
    );
    // The fresh session ended its turn: nothing is left to send again.
    await waitUntil(() => stored(id).unsaved === undefined, "record cleared");
    fake.sessions.forEach((s) => s.close());
  });

  // The control: a session the engine saved resumes, and the conversation
  // already holds what it accepted. MUTANT: resumeIdOrDrop requeueing the
  // record on a resume too dies here.
  it("is not what a saved session is: it resumes, and nothing is sent twice", async () => {
    const room = "room-unsaved-durable";
    const { fake, first } = backend();
    const mgr = manager(fake, room);
    const id = await spawn(mgr, room);
    await killFirstTurn(mgr, fake, first, id, "durable");

    expect(send(mgr, id, "second").ok).toBe(true);
    await waitUntil(
      () => sentText(fake.sessions[1]).includes("second"),
      "resumed session got the new message",
    );
    expect(fake.resumeSessionCount).toBe(1);
    expect(sentText(fake.sessions[1])).not.toContain("first");
    expect(entriesWithKey(mgr, id, FRESH_RESENT)).toBe(0);
    fake.sessions.forEach((s) => s.close());
  });

  // A Stop ends the turn on purpose. MUTANT: abort() without the record clear
  // dies here ("first" is sent again).
  it("after a Stop, is dropped without sending the stopped message again", async () => {
    const room = "room-unsaved-stop";
    const { fake, first } = backend();
    const mgr = manager(fake, room);
    const id = await spawn(mgr, room);
    expect(send(mgr, id, "first").ok).toBe(true);
    await waitUntil(() => (first()?.sent.length ?? 0) > 0, "first accepted");
    await waitUntil(() => stored(id).unsaved !== undefined, "record stored");
    fake.setStoredSessionState(first().sessionId, "empty");
    void mgr.abort(id);
    await waitUntil(() => stored(id).unsaved === undefined, "Stop cleared it");
    first().endStream();
    await waitUntil(
      () =>
        ["error", "idle", "waiting_for_response"].includes(
          mgr.getAgent(id)?.state ?? "",
        ),
      "turn over",
    );

    expect(send(mgr, id, "second").ok).toBe(true);
    const fresh = () => fake.sessions.at(-1);
    await waitUntil(
      () => fresh() !== first() && sentText(fresh()).includes("second"),
      "a later session got the new message",
    );
    expect(sentText(fresh())).not.toContain("first");
    expect(entriesWithKey(mgr, id, FRESH_RESENT)).toBe(0);
    fake.sessions.forEach((s) => s.close());
  });

  // A member's send takes sendMessage, not the queue (task b94dfd25 2b-ii).
  // The wake puts "first" back at the head of the queue, so "second" waits
  // behind it and both go in the fresh session's first turn, each once.
  // MUTANT: sendMessageInner's busy without resendWaits dies on the order
  // check ("second" went alone as the first turn, "first" in the next).
  it("a member's send goes after the messages sent again", async () => {
    const room = "room-unsaved-member";
    const { fake, first } = backend();
    const mgr = manager(fake, room);
    const id = await spawn(mgr, room);
    await killFirstTurn(mgr, fake, first, id, "empty");

    void mgr.sendMessage(id, "second", "tester").catch(() => {});
    await waitUntil(
      () =>
        sentText(fake.sessions[1]).includes("first") &&
        sentText(fake.sessions[1]).includes("second"),
      "fresh session got both messages",
    );
    const sends = (fake.sessions[1]?.sent ?? []).map((m) => m.text);
    const text = sends.join("\n");
    expect(text.indexOf("first")).toBeLessThan(text.indexOf("second"));
    expect(text.split("first").length - 1).toBe(1);
    expect(text.split("second").length - 1).toBe(1);
    // The chat shows "second" once.
    const chatSeconds = mgr
      .getAgentLogs(id)
      .filter(
        (e) => e.kind === "user_message" && e.content.includes("second"),
      ).length;
    expect(chatSeconds).toBe(1);
    fake.sessions.forEach((s) => s.close());
  });

  // The same for a skill the member types: it runs after the messages sent
  // again. MUTANT: runCommandTurn queueing on turnRunning only dies on the
  // chat check (the skill's turn starts beside the resend's and its line
  // comes first).
  it("a member's skill goes after the messages sent again", async () => {
    const room = "room-unsaved-skill";
    const skill = "unsavedresendskill";
    const skillDir = join(STATE_ROOT, "skills", skill);
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, "SKILL.md"), "Skill body marker.");
    try {
      const { fake, first } = backend();
      const mgr = manager(fake, room);
      const id = await spawn(mgr, room);
      await killFirstTurn(mgr, fake, first, id, "empty");

      void mgr.sendMessage(id, `/${skill}`, "tester").catch(() => {});
      await waitUntil(
        () =>
          sentText(fake.sessions[1]).includes("first") &&
          sentText(fake.sessions[1]).includes("Skill body marker"),
        "fresh session got the message and the skill",
      );
      // The member's chat shows them in the order they run.
      const asked = mgr
        .getAgentLogs(id)
        .filter((e) => e.kind === "user_message")
        .map((e) => e.content);
      expect(asked).toEqual(["first", `/${skill}`]);
      const text = sentText(fake.sessions[1]);
      expect(text.indexOf("first")).toBeLessThan(
        text.indexOf("Skill body marker"),
      );
      expect(text.split("first").length - 1).toBe(1);
      expect(text.split("Skill body marker").length - 1).toBe(1);
      fake.sessions.forEach((s) => s.close());
    } finally {
      removeStateDir(skillDir);
    }
  });

  // Review finding 1: a refused send to an errored agent changes nothing.
  // MUTANT: resumeIdOrDrop before the dedupe check (the round-1 code) dies on
  // the chat and queue checks.
  it("a deduped retry to the errored agent drops nothing; the next accepted send recovers", async () => {
    const room = "room-unsaved-dedupe";
    const events: Parameters<EventHandler>[0][] = [];
    const { fake, first } = backend();
    const mgr = manager(fake, room, (e) => events.push(e));
    const id = await spawn(mgr, room);
    await killFirstTurn(mgr, fake, first, id, "empty", "client-1");
    const chatBefore = mgr.getAgentLogs(id).length;
    const clearsBefore = events.filter((e) => e.type === "clear_logs").length;

    const retry = send(mgr, id, "first", "client-1");
    expect(retry).toMatchObject({ ok: true, deduped: true });
    await sleep(50);
    expect(events.filter((e) => e.type === "clear_logs").length).toBe(
      clearsBefore,
    );
    expect(mgr.getAgentLogs(id).length).toBe(chatBefore);
    expect(stored(id).unsaved?.items.map((m) => m.text)).toEqual(["first"]);
    expect(stored(id).queue ?? []).toEqual([]);
    expect(fake.createSessionCount).toBe(1);

    expect(send(mgr, id, "second").ok).toBe(true);
    await waitUntil(
      () => sentText(fake.sessions[1]).includes("second"),
      "fresh session got the new message",
    );
    const text = sentText(fake.sessions[1]);
    expect(text.indexOf("first")).toBeGreaterThanOrEqual(0);
    expect(text.indexOf("first")).toBeLessThan(text.indexOf("second"));
    fake.sessions.forEach((s) => s.close());
  });
});

// Task 4ada973c: a process that dies before it reports a session id leaves
// no conversation to drop. The next session (resumeIdOrDrop with no session
// id) sends its messages again with no chat line about it (task 15cdecf4).
// The fake clock holds the failed-turn recovery back, so the member's send
// installs the session. MUTANT: resumeIdOrDrop writing any resend line (dies
// on the ANY_RESEND count).
describe("a process that never reported a session", () => {
  it("has its messages sent again, first, with no line about it", async () => {
    const room = "room-unsaved-no-id";
    const first = new FakeBackend({
      session: { autoSystemInit: false, onSend: () => {} },
    });
    const next = new FakeBackend({
      session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
    });
    let current = first;
    const mgr = createAgentManager({
      resolveBackend: () => current,
      officeState: new OfficeState({ rooms: rooms(room) }),
      initialRooms: [],
      restartWakeClock: fakeClock(),
    });
    mgr.configureAgentTurnDeps();
    const id = await spawn(mgr, room);
    expect(send(mgr, id, "first").ok).toBe(true);
    await waitUntil(
      () => (stored(id).unsaved?.items.length ?? 0) === 1,
      "record stored",
    );
    // The enabling state: the record has no session id, and neither has the
    // agent.
    expect(stored(id).unsaved?.sessionId ?? null).toBe(null);
    expect(mgr.getCurrentSessionId(id)).toBe(null);
    current = next;
    first.sessions[0].endStream();
    await waitUntil(() => mgr.getAgent(id)?.state === "error", "process died");

    expect(send(mgr, id, "second").ok).toBe(true);
    await waitUntil(
      () => sentText(next.lastSession).includes("second"),
      "the next session got the new message",
    );
    const text = sentText(next.lastSession);
    expect(text.indexOf("first")).toBeGreaterThanOrEqual(0);
    expect(text.indexOf("first")).toBeLessThan(text.indexOf("second"));
    expect(entriesWithKey(mgr, id, ANY_RESEND)).toBe(0);
    first.sessions.forEach((s) => s.close());
    next.sessions.forEach((s) => s.close());
  });

  // Task bb1adfc9: the failed-turn recovery sends them, with no new message.
  // `silent` processes take a send and never report a session; after
  // engineWorks() each new process answers every send.
  async function silentAgent(room: string) {
    const silent = new FakeBackend({
      session: { autoSystemInit: false, onSend: () => {} },
    });
    const next = new FakeBackend({
      session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
    });
    let current = silent;
    const clock = fakeClock();
    const mgr = createAgentManager({
      resolveBackend: () => current,
      officeState: new OfficeState({ rooms: rooms(room) }),
      initialRooms: [],
      restartWakeClock: clock,
    });
    mgr.configureAgentTurnDeps();
    const id = await spawn(mgr, room);
    // The running process has the texts, reported no session, and dies.
    const dies = async (...texts: string[]) => {
      await waitUntil(
        () => storedTexts(id)?.join() === texts.join(),
        `record of ${texts.join()} stored`,
      );
      expect(stored(id).unsaved?.sessionId).toBe(null);
      expect(mgr.getCurrentSessionId(id)).toBe(null);
      expect(stored(id).queue ?? []).toEqual([]);
      silent.lastSession!.endStream();
      await waitUntil(
        () => mgr.getAgent(id)?.state === "error",
        "process died",
      );
    };
    return {
      silent,
      next,
      clock,
      mgr,
      id,
      dies,
      engineWorks: () => {
        current = next;
      },
      close: () => {
        for (const s of [...silent.sessions, ...next.sessions]) s.close();
      },
    };
  }

  // MUTANT: the recovery looks only at the queue and at named records, as
  // before this task (dies on the wait).
  it("has its messages sent again once by the recovery, with no new message", async () => {
    const a = await silentAgent("room-nameless-recovery");
    expect(send(a.mgr, a.id, "first").ok).toBe(true);
    await a.dies("first");
    a.engineWorks();
    await a.clock.advance(RESTART_WAKE_CLEAR_DELAY_MS - 1);
    await sleep(20);
    expect(a.next.sessions).toHaveLength(0);

    await a.clock.advance(1);
    await waitUntil(
      () => sentCount(a.next, "first") === 1 && !stored(a.id).unsaved,
      "the recovery sent it, and its turn ended",
    );
    await a.clock.advance(10 * RESTART_WAKE_CLEAR_DELAY_MS);
    await sleep(50);
    expect(a.next.sessions).toHaveLength(1);
    expect(sentCount(a.next, "first")).toBe(1);
    expect(a.mgr.getAgent(a.id)?.state).toBe("waiting_for_response");
    expect(chatCount(a.mgr, a.id, "first")).toBe(1);
    a.close();
  });

  // MUTANT: the recovery with no limit per failure streak (dies on the
  // process count).
  it("gets one more try per failure streak; then the next message sends both", async () => {
    const a = await silentAgent("room-nameless-twice");
    expect(send(a.mgr, a.id, "first").ok).toBe(true);
    await a.dies("first");
    await pastRecovery(a.clock);
    expect(a.silent.sessions).toHaveLength(2);
    await a.dies("first");
    for (let i = 0; i < 3; i++) await pastRecovery(a.clock);
    expect(a.silent.sessions).toHaveLength(2);
    expect(a.mgr.getAgent(a.id)?.state).toBe("error");
    expect(storedTexts(a.id)).toEqual(["first"]);

    a.engineWorks();
    expect(send(a.mgr, a.id, "second").ok).toBe(true);
    await waitUntil(() => sentCount(a.next, "second") === 1, "second sent");
    await pastRecovery(a.clock);
    expect(sentCount(a.next, "first")).toBe(1);
    expect(sentCount(a.next, "second")).toBe(1);
    const text = sentText(a.next.sessions[0]);
    expect(text.indexOf("first")).toBeGreaterThanOrEqual(0);
    expect(text.indexOf("first")).toBeLessThan(text.indexOf("second"));
    a.close();
  });

  // The recovery that the first death scheduled runs in the conversation
  // after the clear. MUTANT: a conversation change that keeps a record with
  // no session (dies on the wait for the second record).
  it("does not get a message back that was cleared before the recovery", async () => {
    const a = await silentAgent("room-nameless-clear");
    expect(send(a.mgr, a.id, "cleared").ok).toBe(true);
    await a.dies("cleared");
    await a.mgr.newConversation(a.id);
    expect(send(a.mgr, a.id, "second").ok).toBe(true);
    await a.dies("second");
    a.engineWorks();
    await pastRecovery(a.clock);
    await waitUntil(
      () => sentCount(a.next, "second") === 1,
      "the recovery sent the second message",
    );
    expect(sentCount(a.next, "cleared")).toBe(0);
    a.close();
  });

  // A continue of a conversation that never came to be has nothing to go on
  // with. MUTANT: a predicate that counts every item of the record (dies on
  // the state).
  it("stays in error when it took only a continue", async () => {
    const a = await silentAgent("room-nameless-continue");
    expect(
      a.mgr.enqueueMessage(a.id, {
        sender: {
          kind: "agent",
          agentId: a.id,
          agentName: "A",
          roomName: "room-nameless-continue",
        },
        text: "continue",
        limitResume: true,
      }).ok,
    ).toBe(true);
    await a.dies("continue");
    a.engineWorks();
    await pastRecovery(a.clock);
    expect(a.mgr.getAgent(a.id)?.state).toBe("error");
    expect(a.next.sessions).toHaveLength(0);
    a.close();
  });
});

describe("a send that a conversation change overtakes", () => {
  // Review finding 2: the send resolves after /clear installed the next
  // conversation; what it carried is not that conversation's. MUTANT:
  // runAgentTurn records without the sentTo check (dies on the last line).
  it("is not kept for the next conversation", async () => {
    const room = "room-unsaved-swap";
    const fake = new FakeBackend({ session: { manualSend: true } });
    const mgr = manager(fake, room);
    const id = await spawn(mgr, room);
    expect(send(mgr, id, "first").ok).toBe(true);
    const first = () => fake.sessions[0];
    await waitUntil(() => (first()?.sent.length ?? 0) > 0, "send in flight");
    expect(stored(id).unsaved).toBeUndefined();
    await mgr.newConversation(id);
    expect(mgr.getCurrentSessionId(id)).not.toBe(first().sessionId);
    first().releaseSends();
    await sleep(100);
    expect(stored(id).unsaved).toBeUndefined();
    fake.sessions.forEach((s) => s.close());
  });
});

describe("after a restart", () => {
  // The incident: the restart killed the first turn, the stored record and
  // the dropped session meet at boot. MUTANTS: agent-restore without the
  // requeue (dies on the sent check); the record not read back from disk
  // (readPersistedQueueRecord ignoring `unsaved`, same check); the items
  // pushed at the tail of the queue (dies on the order check).
  it("the boot drops the empty session and the replay sends its messages to a fresh one", async () => {
    const room = "room-unsaved-boot";
    const { fake, first } = backend();
    const before = manager(fake, room);
    const id = await spawn(before, room);
    expect(send(before, id, "the brief").ok).toBe(true);
    await waitUntil(() => (first()?.sent.length ?? 0) > 0, "brief accepted");
    await waitUntil(() => stored(id).unsaved !== undefined, "record stored");
    // A message that waits behind the running turn.
    expect(send(before, id, "later").ok).toBe(true);
    await waitUntil(() => (stored(id).queue ?? []).length === 1, "later waits");
    const sessionId = first().sessionId;
    const persisted = before.getAgent(id)!;
    // The process dies with the server; nothing ends the turn.

    const after = new FakeBackend({
      storedSessionState: (sid) => (sid === sessionId ? "empty" : "durable"),
      newSessionId: () => "fake-session-after-restart",
      session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
    });
    const mgr = createAgentManager({
      resolveBackend: () => after,
      officeState: new OfficeState({ rooms: rooms(room) }),
      initialRooms: [
        {
          id: room,
          name: room,
          prompt: null,
          agents: [
            {
              id,
              name: persisted.name,
              desk: 0,
              cwd: STATE_ROOT,
              outfit: persisted.outfit,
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
    await mgr.restoreAgents();
    await waitUntil(
      () =>
        sentText(after.lastSession).includes("the brief") &&
        sentText(after.lastSession).includes("later"),
      "the replay sent the brief and the waiting message",
    );
    const replayed = sentText(after.lastSession);
    expect(replayed.indexOf("the brief")).toBeLessThan(
      replayed.indexOf("later"),
    );
    expect(after.resumeSessionCount).toBe(0);
    expect(after.createSessionCount).toBe(1);
    expect(entriesWithKey(mgr, id, FRESH_RESENT)).toBe(1);
    await waitUntil(() => stored(id).unsaved === undefined, "record cleared");
    fake.sessions.forEach((s) => s.close());
    after.sessions.forEach((s) => s.close());
  });
});

// Task de7a5f14: the session is resumed (the engine holds earlier turns), so
// no drop sends the record again. The office asks the resumed session which
// of the record's inputs its conversation holds (BackendSession.settleInputs)
// at the first flush, and sends the others again. The test plays the engine:
// `saved` holds the input ids its conversation has.

// advance() runs every timer due by the new time, in order.
function fakeClock() {
  let now = Date.now();
  const timers: { at: number; fn: () => void; done: boolean }[] = [];
  const clock: LimitResumeClock & { advance(ms: number): Promise<void> } = {
    now: () => now,
    setTimeout(fn, ms) {
      const t = { at: now + ms, fn, done: false };
      timers.push(t);
      return t;
    },
    clearTimeout(handle) {
      if (handle) (handle as { done: boolean }).done = true;
    },
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        const next = timers
          .filter((t) => !t.done && t.at <= end)
          .sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        now = next.at;
        next.done = true;
        next.fn();
        await sleep(0);
      }
      now = end;
    },
  };
  return clock;
}

// Past the failed-turn recovery's wait, with its resume and flush settled.
async function pastRecovery(clock: ReturnType<typeof fakeClock>) {
  await clock.advance(RESTART_WAKE_CLEAR_DELAY_MS);
  await sleep(100);
}

// A backend that names its inputs. The FIRST session never ends a turn (its
// process is killed in the test); later sessions answer every send, unless
// `answer` is false. `settle`: the engine's answer; by default the ids in
// `saved`.
function namingBackend(
  opts: {
    answer?: boolean;
    settle?: FakeSessionConfig["settleInputs"];
  } = {},
) {
  const saved = new Set<string>();
  const fake: FakeBackend = new FakeBackend({
    session: {
      inputIds: true,
      settleInputs:
        opts.settle ??
        (async (ids) => new Set(ids.filter((i) => saved.has(i)))),
      onSend: (_t, _a, s) => {
        if (s !== fake.sessions[0] && opts.answer !== false)
          s.completeTurn({ text: "ok" });
      },
    },
  });
  return { fake, saved, first: () => fake.sessions[0] };
}

// How many times any session was sent `text`.
const sentCount = (fake: FakeBackend, text: string) =>
  fake.sessions
    .flatMap((s) => s.sent.map((m) => m.text))
    .filter((t) => t.includes(text)).length;
const chatCount = (mgr: Manager, id: string, text: string) =>
  mgr
    .getAgentLogs(id)
    .filter((e) => e.kind === "user_message" && e.content.includes(text))
    .length;
const storedTexts = (id: string) =>
  stored(id).unsaved?.items.map((m) => m.text) ?? null;

// A promise the test settles.
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe("a resumed session and the record of a dead process", () => {
  // MUTANT: claimUnsavedRecovery without the reconcile (dies on the resumed
  // session's send); the reconcile writing any resend line (task 15cdecf4:
  // nothing was dropped, dies on the ANY_RESEND count). The
  // reconcile appending at the tail dies in the ordering case below; a reused input id is the Claude backend's
  // (claude.session.test.ts).
  it("gets what the engine never saved, first and once, with no new message", async () => {
    const room = "room-reconcile-unsaved";
    const { fake, first } = namingBackend();
    const clock = fakeClock();
    const mgr = manager(fake, room, undefined, clock);
    const id = await spawn(mgr, room);
    await killFirstTurn(mgr, fake, first, id, "durable");
    // The enabling state: the send was named, nothing went out again yet.
    expect(first().receipts).toHaveLength(1);
    expect(fake.sessions).toHaveLength(1);

    await pastRecovery(clock);
    await waitUntil(
      () => sentText(fake.sessions[1]).includes("first"),
      "the resumed session got the message",
    );
    const resumed = fake.sessions[1];
    expect(resumed.isResume).toBe(true);
    expect(resumed.sessionId).toBe(first().sessionId);
    // The question was about the dead process's input.
    expect(resumed.settleCalls).toEqual([[first().receipts[0]]]);
    // A resend is a new input: Claude drops one with an id it already has.
    expect(resumed.receipts[0]).not.toBe(first().receipts[0]);
    expect(entriesWithKey(mgr, id, ANY_RESEND)).toBe(0);
    // The chat already shows it.
    expect(chatCount(mgr, id, "first")).toBe(1);
    await waitUntil(() => stored(id).unsaved === undefined, "record cleared");
    await clock.advance(10 * RESTART_WAKE_CLEAR_DELAY_MS);
    await sleep(50);
    expect(sentCount(fake, "first")).toBe(2);
    expect(fake.sessions).toHaveLength(2);
    fake.sessions.forEach((s) => s.close());
  });

  // The engine has it: nothing goes twice, and the agent still shows the
  // failed turn (the resume recovered nothing). MUTANT: resending every
  // group (dies on the count); the flush leaving the agent idle (dies on the
  // state).
  it("does not get what the engine saved, and the agent stays in error", async () => {
    const room = "room-reconcile-saved";
    const { fake, saved, first } = namingBackend();
    const clock = fakeClock();
    const mgr = manager(fake, room, undefined, clock);
    const id = await spawn(mgr, room);
    await killFirstTurn(mgr, fake, first, id, "durable");
    saved.add(first().receipts[0]);

    await pastRecovery(clock);
    await waitUntil(
      () => (fake.sessions[1]?.settleCalls.length ?? 0) === 1,
      "the resumed session was asked",
    );
    await waitUntil(() => stored(id).unsaved === undefined, "record cleared");
    await sleep(50);
    expect(sentCount(fake, "first")).toBe(1);
    expect(entriesWithKey(mgr, id, FRESH_RESENT)).toBe(0);
    expect(mgr.getAgent(id)?.state).toBe("error");

    expect(send(mgr, id, "second").ok).toBe(true);
    await waitUntil(
      () => sentCount(fake, "second") === 1,
      "a new message is delivered",
    );
    expect(sentCount(fake, "first")).toBe(1);
    fake.sessions.forEach((s) => s.close());
  });

  // A backend that cannot tell: no resend (a duplicate is worse than this
  // loss), and no wake or question again for the same record. MUTANT: a
  // null answer read as "nothing saved" (dies on the count); the group left
  // without a verdict (the next flush asks again: dies on the last settle
  // count).
  it("keeps what the engine cannot tell about, and asks only once", async () => {
    const room = "room-reconcile-null";
    const { fake, first } = namingBackend({ settle: async () => null });
    const clock = fakeClock();
    const mgr = manager(fake, room, undefined, clock);
    const id = await spawn(mgr, room);
    await killFirstTurn(mgr, fake, first, id, "durable");

    await pastRecovery(clock);
    await waitUntil(
      () => (fake.sessions[1]?.settleCalls.length ?? 0) === 1,
      "the resumed session was asked",
    );
    await clock.advance(10 * RESTART_WAKE_CLEAR_DELAY_MS);
    await sleep(100);
    expect(fake.sessions).toHaveLength(2);
    expect(fake.sessions[1].settleCalls).toHaveLength(1);
    expect(sentCount(fake, "first")).toBe(1);
    expect(storedTexts(id)).toEqual(["first"]);

    expect(send(mgr, id, "second").ok).toBe(true);
    await waitUntil(
      () => sentCount(fake, "second") === 1,
      "a new message is delivered",
    );
    expect(sentCount(fake, "first")).toBe(1);
    expect(fake.sessions.flatMap((s) => s.settleCalls)).toHaveLength(1);
    // That turn's end clears the record, as before.
    await waitUntil(() => stored(id).unsaved === undefined, "record cleared");
    fake.sessions.forEach((s) => s.close());
  });

  // The third path: a turn fails (error event) before the engine saved its
  // input, and nothing else is queued. MUTANT: the recovery counting only
  // the queue (dies on the delivery); the settle before the old process
  // closed (dies on the closed check).
  it("a turn that fails before the save: the recovery sends its input again, after the old process closed", async () => {
    const room = "room-reconcile-error-event";
    let closedAtSettle = null as boolean | null;
    const saved = new Set<string>();
    const { fake, first } = namingBackend({
      settle: async (ids) => {
        closedAtSettle = first().closed;
        return new Set(ids.filter((i) => saved.has(i)));
      },
    });
    const clock = fakeClock();
    const mgr = manager(fake, room, undefined, clock);
    const id = await spawn(mgr, room);
    expect(send(mgr, id, "first").ok).toBe(true);
    await waitUntil(() => (first()?.sent.length ?? 0) > 0, "first accepted");
    await waitUntil(() => storedTexts(id)?.length === 1, "record stored");
    first().push({ kind: "error", message: "kaput" });
    await waitUntil(() => mgr.getAgent(id)?.state === "error", "turn failed");
    expect(stored(id).queue ?? []).toEqual([]);

    await pastRecovery(clock);
    await waitUntil(
      () => sentCount(fake, "first") === 2,
      "the recovery sent it again",
    );
    expect(closedAtSettle).toBe(true);
    expect(fake.sessions[1].isResume).toBe(true);
    await clock.advance(10 * RESTART_WAKE_CLEAR_DELAY_MS);
    await sleep(50);
    expect(sentCount(fake, "first")).toBe(2);
    fake.sessions.forEach((s) => s.close());
  });

  // A new message while the engine is asked waits behind the resend.
  // MUTANT: the reconcile outside the flush's single run (dies on the order
  // or the settle count).
  it("a message that arrives during the question goes after the resend, each once", async () => {
    const room = "room-reconcile-overlap";
    const answer = deferred<Set<string> | null>();
    const { fake, first } = namingBackend({ settle: () => answer.promise });
    const clock = fakeClock();
    const mgr = manager(fake, room, undefined, clock);
    const id = await spawn(mgr, room);
    await killFirstTurn(mgr, fake, first, id, "durable");
    await pastRecovery(clock);
    await waitUntil(
      () => (fake.sessions[1]?.settleCalls.length ?? 0) === 1,
      "the question is open",
    );
    expect(send(mgr, id, "second").ok).toBe(true);
    await sleep(50);
    expect(sentCount(fake, "second")).toBe(0);

    answer.resolve(new Set());
    await waitUntil(
      () => sentCount(fake, "first") === 2 && sentCount(fake, "second") === 1,
      "both delivered",
    );
    const text = fake.sessions
      .slice(1)
      .flatMap((s) => s.sent.map((m) => m.text))
      .join("\n");
    expect(text.indexOf("first")).toBeLessThan(text.indexOf("second"));
    await sleep(50);
    expect(sentCount(fake, "first")).toBe(2);
    expect(sentCount(fake, "second")).toBe(1);
    expect(fake.sessions.flatMap((s) => s.settleCalls)).toHaveLength(1);
    fake.sessions.forEach((s) => s.close());
  });

  // A conversation change during the question: the answer is about the old
  // conversation, so nothing of it goes to the new one. MUTANT: the
  // reconcile writing without checking the record and session again after
  // the await (dies on the count).
  it("a /clear during the question: the stale answer sends nothing", async () => {
    const room = "room-reconcile-clear";
    const answer = deferred<Set<string> | null>();
    const { fake, first } = namingBackend({ settle: () => answer.promise });
    const clock = fakeClock();
    const mgr = manager(fake, room, undefined, clock);
    const id = await spawn(mgr, room);
    await killFirstTurn(mgr, fake, first, id, "durable");
    await pastRecovery(clock);
    await waitUntil(
      () => (fake.sessions[1]?.settleCalls.length ?? 0) === 1,
      "the question is open",
    );
    const oldSessionId = first().sessionId;
    const cleared = mgr.newConversation(id);
    await sleep(20);
    answer.resolve(new Set());
    await cleared;
    expect(mgr.getCurrentSessionId(id)).not.toBe(oldSessionId);

    expect(send(mgr, id, "after-clear").ok).toBe(true);
    await waitUntil(
      () => sentCount(fake, "after-clear") === 1,
      "the new conversation answers",
    );
    await sleep(50);
    expect(sentCount(fake, "first")).toBe(1);
    expect(entriesWithKey(mgr, id, FRESH_RESENT)).toBe(0);
    fake.sessions.forEach((s) => s.close());
  });

  // A question the engine never answers ends the flush: the queue moves on.
  // The wait runs on the restart-wake clock and is under a minute. MUTANT:
  // no bound on the wait (dies on the delivery).
  it("an engine that never answers: the flush goes on without a resend", async () => {
    const room = "room-reconcile-hang";
    const { fake, first } = namingBackend({
      settle: () => new Promise<Set<string> | null>(() => {}),
    });
    const clock = fakeClock();
    const mgr = manager(fake, room, undefined, clock);
    const id = await spawn(mgr, room);
    await killFirstTurn(mgr, fake, first, id, "durable");
    await pastRecovery(clock);
    await waitUntil(
      () => (fake.sessions[1]?.settleCalls.length ?? 0) === 1,
      "the question is open",
    );
    expect(send(mgr, id, "second").ok).toBe(true);
    await sleep(50);
    expect(sentCount(fake, "second")).toBe(0);

    await clock.advance(60_000);
    await waitUntil(
      () => sentCount(fake, "second") === 1,
      "the queue moved on",
    );
    expect(sentCount(fake, "first")).toBe(1);
    fake.sessions.forEach((s) => s.close());
  });
});

// Task ed291ac9: an end the engine reports for an input of its own says
// nothing about what it saved of the office's messages.
describe("an end of the engine's own input and the record", () => {
  const markedEnd = {
    kind: "turn_completed",
    status: "completed",
    engineInput: true,
  } as const;

  // MUTANT: the marked end clears the record, or ends the turn (dies on the
  // stored record, and then on the resend).
  it("during the turn that took a message: the message goes again when the process dies", async () => {
    const room = "room-engine-input-owned";
    const { fake, first } = namingBackend();
    const clock = fakeClock();
    const mgr = manager(fake, room, undefined, clock);
    const id = await spawn(mgr, room);
    expect(send(mgr, id, "first").ok).toBe(true);
    await waitUntil(() => storedTexts(id)?.length === 1, "record stored");
    first().push(markedEnd);
    first().push({ kind: "system_text", text: "after-the-marked-end" });
    await waitUntil(
      () =>
        mgr
          .getAgentLogs(id)
          .some((e) => e.content.includes("after-the-marked-end")),
      "marked end processed",
    );
    expect(storedTexts(id)).toEqual(["first"]);
    fake.setStoredSessionState(first().sessionId, "durable");
    first().endStream();
    await waitUntil(() => mgr.getAgent(id)?.state === "error", "process died");

    await pastRecovery(clock);
    await waitUntil(
      () => sentCount(fake, "first") === 2,
      "the message went again",
    );
    await waitUntil(() => stored(id).unsaved === undefined, "record cleared");
    fake.sessions.forEach((s) => s.close());
  });

  // The resumed process reports the cut turn's end while the office asks it
  // about the record, before any send. MUTANT: a marked end with no owned
  // turn clears the record (dies on the stored record, and then on the
  // resend).
  it("while the engine is asked about the record: what it did not save still goes again, once", async () => {
    const room = "room-engine-input-asked";
    const answer = deferred<Set<string> | null>();
    const { fake, first } = namingBackend({ settle: () => answer.promise });
    const clock = fakeClock();
    const mgr = manager(fake, room, undefined, clock);
    const id = await spawn(mgr, room);
    await killFirstTurn(mgr, fake, first, id, "durable");
    await pastRecovery(clock);
    await waitUntil(
      () => (fake.sessions[1]?.settleCalls.length ?? 0) === 1,
      "the question is open",
    );
    fake.sessions[1].push(markedEnd);
    await waitUntil(
      () => mgr.getAgent(id)?.state === "waiting_for_response",
      "marked end processed",
    );
    expect(storedTexts(id)).toEqual(["first"]);

    answer.resolve(new Set());
    await waitUntil(
      () => sentCount(fake, "first") === 2,
      "the message went again",
    );
    await waitUntil(() => stored(id).unsaved === undefined, "record cleared");
    await sleep(50);
    expect(sentCount(fake, "first")).toBe(2);
    fake.sessions.forEach((s) => s.close());
  });
});

describe("an input the engine renamed", () => {
  // An OpenCode turn retried on a new server sends the text again under a
  // new prompt id (task 824be3df). The record follows the rename, on disk
  // too, so the resumed session is asked about the input the conversation
  // may hold. MUTANTS: the event ignored (dies on the stored id); the rename
  // kept in memory only (dies on the stored id).
  it("is asked about under its new id, and a held one is not sent again", async () => {
    const room = "room-reconcile-renamed";
    const { fake, saved, first } = namingBackend();
    const clock = fakeClock();
    const mgr = manager(fake, room, undefined, clock);
    const id = await spawn(mgr, room);
    expect(send(mgr, id, "first").ok).toBe(true);
    await waitUntil(() => (first()?.sent.length ?? 0) > 0, "first accepted");
    await waitUntil(() => storedTexts(id)?.length === 1, "record stored");
    const renamed = `${first().receipts[0]}-retry`;
    first().push({
      kind: "input_renamed",
      from: first().receipts[0],
      to: renamed,
    });
    await waitUntil(
      () => stored(id).unsaved?.groups?.[0]?.inputId === renamed,
      "the stored record names the retry",
    );
    saved.add(renamed);
    fake.setStoredSessionState(first().sessionId, "durable");
    first().endStream();
    await waitUntil(() => mgr.getAgent(id)?.state === "error", "process died");

    await pastRecovery(clock);
    await waitUntil(
      () => (fake.sessions[1]?.settleCalls.length ?? 0) === 1,
      "the resumed session was asked",
    );
    expect(fake.sessions[1].settleCalls).toEqual([[renamed]]);
    await waitUntil(() => stored(id).unsaved === undefined, "record cleared");
    await sleep(50);
    expect(sentCount(fake, "first")).toBe(1);
    fake.sessions.forEach((s) => s.close());
  });
});

describe("an errored agent and the record", () => {
  // requeueInError: a backend that names no inputs. The failed turn's input
  // stays in the record and the recovery has nothing to send. An access
  // change (it swaps the session and, unlike a settings edit, leaves the
  // error state) then drops the never-saved session and puts the input back
  // in the queue of the errored agent. MUTANT: the requeue without the
  // recovery schedule (dies on the delivery).
  it("a drop that puts messages back schedules the recovery, which delivers them", async () => {
    const room = "room-requeue-in-error";
    const fake = new FakeBackend({
      session: {
        onSend: (_t, _a, s) => {
          if (s !== fake.sessions[0]) s.completeTurn({ text: "ok" });
        },
      },
    });
    const first = () => fake.sessions[0];
    const clock = fakeClock();
    const mgr = manager(fake, room, undefined, clock);
    const id = await spawn(mgr, room);
    expect(send(mgr, id, "first").ok).toBe(true);
    await waitUntil(() => (first()?.sent.length ?? 0) > 0, "first accepted");
    await waitUntil(() => storedTexts(id)?.length === 1, "record stored");
    first().push({ kind: "error", message: "kaput" });
    await waitUntil(() => mgr.getAgent(id)?.state === "error", "turn failed");
    await pastRecovery(clock);
    // Nothing to send: the recovery did not start a session.
    expect(fake.sessions).toHaveLength(1);
    expect(mgr.getAgent(id)?.state).toBe("error");

    fake.setStoredSessionState(first().sessionId, "empty");
    expect(await mgr.setPrivileged(id, true)).toMatchObject({ id });
    expect(fake.sessions).toHaveLength(2);
    await sleep(50);
    expect(mgr.getAgent(id)?.state).toBe("error");
    expect(stored(id).queue?.length ?? 0).toBe(1);
    expect(sentCount(fake, "first")).toBe(1);

    await pastRecovery(clock);
    await waitUntil(
      () => sentCount(fake, "first") === 2,
      "the recovery delivered it",
    );
    await clock.advance(10 * RESTART_WAKE_CLEAR_DELAY_MS);
    await sleep(50);
    expect(sentCount(fake, "first")).toBe(2);
    fake.sessions.forEach((s) => s.close());
  });

  // The recovery's own drop puts messages back while the agent is still in
  // error: that schedules nothing that claims a second time. A regression
  // guard for the schedule above (green before it).
  it("the recovery's own drop starts one session, not two", async () => {
    const room = "room-requeue-one-claim";
    const fake = new FakeBackend({
      session: {
        onSend: (_t, _a, s) => {
          if (s !== fake.sessions[0]) s.completeTurn({ text: "ok" });
        },
      },
    });
    const first = () => fake.sessions[0];
    const clock = fakeClock();
    const mgr = manager(fake, room, undefined, clock);
    const id = await spawn(mgr, room);
    expect(send(mgr, id, "kickoff").ok).toBe(true);
    await waitUntil(() => (first()?.sent.length ?? 0) > 0, "kickoff accepted");
    expect(send(mgr, id, "queued").ok).toBe(true);
    await waitUntil(() => (stored(id).queue ?? []).length === 1, "queued");
    fake.setStoredSessionState(first().sessionId, "empty");
    first().push({ kind: "error", message: "kaput" });
    await waitUntil(() => mgr.getAgent(id)?.state === "error", "turn failed");

    await pastRecovery(clock);
    await waitUntil(
      () => sentCount(fake, "queued") === 1,
      "the recovery delivered the queue",
    );
    await pastRecovery(clock);
    await pastRecovery(clock);
    expect(fake.sessions).toHaveLength(2);
    expect(fake.sessions[1].isResume).toBe(false);
    expect(sentCount(fake, "kickoff")).toBe(2);
    expect(sentCount(fake, "queued")).toBe(1);
    fake.sessions.forEach((s) => s.close());
  });

  // A backend that names no inputs: a failed turn with nothing queued
  // starts no recovery (the record cannot be settled). MUTANT: the recovery
  // claiming for a group with no input id (dies on the session count).
  it("a record the backend cannot settle wakes nothing", async () => {
    const room = "room-unnamed-no-wake";
    const { fake, first } = backend();
    const clock = fakeClock();
    const mgr = manager(fake, room, undefined, clock);
    const id = await spawn(mgr, room);
    expect(send(mgr, id, "first").ok).toBe(true);
    await waitUntil(() => (first()?.sent.length ?? 0) > 0, "first accepted");
    await waitUntil(() => storedTexts(id)?.length === 1, "record stored");
    first().push({ kind: "error", message: "kaput" });
    await waitUntil(() => mgr.getAgent(id)?.state === "error", "turn failed");
    await pastRecovery(clock);
    await pastRecovery(clock);
    expect(fake.sessions).toHaveLength(1);
    expect(mgr.getAgent(id)?.state).toBe("error");
    expect(storedTexts(id)).toEqual(["first"]);
    fake.sessions.forEach((s) => s.close());
  });
});

describe("a Stop and the record", () => {
  // stopClearsUnsaved: the record holds an earlier group the engine could
  // not tell about and the stopped turn's group. The Stop ends only its own
  // turn. MUTANT: the Stop clearing the whole record (dies on the stored
  // record).
  it("removes only the stopped turn's input; an earlier one stays", async () => {
    const room = "room-reconcile-stop";
    const { fake, first } = namingBackend({
      answer: false,
      settle: async () => null,
    });
    const clock = fakeClock();
    const mgr = manager(fake, room, undefined, clock);
    const id = await spawn(mgr, room);
    await killFirstTurn(mgr, fake, first, id, "durable");
    await pastRecovery(clock);
    await waitUntil(
      () => (fake.sessions[1]?.settleCalls.length ?? 0) === 1,
      "the resumed session was asked",
    );

    expect(send(mgr, id, "second").ok).toBe(true);
    await waitUntil(() => sentCount(fake, "second") === 1, "second running");
    await waitUntil(
      () => storedTexts(id)?.join(",") === "first,second",
      "both in the record",
    );
    void mgr.abort(id);
    await waitUntil(
      () => storedTexts(id)?.join(",") === "first",
      "the Stop removed its own turn's input",
    );
    await sleep(50);
    expect(storedTexts(id)).toEqual(["first"]);
    fake.sessions.forEach((s) => s.close());
  });
});

describe("a boot and the record", () => {
  function bootManager(
    fake: FakeBackend,
    room: string,
    id: string,
    sessionId: string,
    name: string,
    outfit: AgentInfo["outfit"],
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
              id,
              name,
              desk: 0,
              cwd: STATE_ROOT,
              outfit,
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

  // StrandedUnsaved at boot: the restart killed the turn after the send,
  // before the save; the session is durable. The boot asks and sends it
  // again with no new message. MUTANTS: the groups not persisted (dies on
  // the settle ids); no boot kick for a record alone (dies on the delivery);
  // any resend line on this resume (task 15cdecf4: dies on the ANY_RESEND
  // count).
  it("a stored record with input ids is settled and sent again with no new message", async () => {
    const room = "room-reconcile-boot";
    const { fake, first } = namingBackend();
    const before = manager(fake, room);
    const id = await spawn(before, room);
    expect(send(before, id, "the brief").ok).toBe(true);
    await waitUntil(() => (first()?.sent.length ?? 0) > 0, "brief accepted");
    await waitUntil(() => storedTexts(id)?.length === 1, "record stored");
    const sessionId = first().sessionId;
    const inputId = first().receipts[0];
    const persisted = before.getAgent(id)!;

    const after = new FakeBackend({
      storedSessionState: "durable",
      session: {
        inputIds: true,
        settleInputs: async () => new Set(),
        onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }),
      },
    });
    const mgr = bootManager(
      after,
      room,
      id,
      sessionId,
      persisted.name,
      persisted.outfit,
    );
    await mgr.restoreAgents();
    await waitUntil(
      () => sentText(after.lastSession).includes("the brief"),
      "the boot sent it again",
    );
    expect(after.lastSession!.isResume).toBe(true);
    expect(after.lastSession!.settleCalls).toEqual([[inputId]]);
    expect(entriesWithKey(mgr, id, ANY_RESEND)).toBe(0);
    await waitUntil(() => stored(id).unsaved === undefined, "record cleared");
    fake.sessions.forEach((s) => s.close());
    after.sessions.forEach((s) => s.close());
  });

  // A record an older server wrote (items, no groups): no input ids, so
  // nothing is asked or sent again. MUTANT: reading it as unsaved (dies on
  // the count).
  it("a stored record without groups is kept, not sent again", async () => {
    const room = "room-reconcile-boot-old";
    const { fake, first } = namingBackend();
    const before = manager(fake, room);
    const id = await spawn(before, room);
    expect(send(before, id, "the brief").ok).toBe(true);
    await waitUntil(() => (first()?.sent.length ?? 0) > 0, "brief accepted");
    await waitUntil(() => storedTexts(id)?.length === 1, "record stored");
    const sessionId = first().sessionId;
    const persisted = before.getAgent(id)!;
    const raw = loadMessageQueuesRaw();
    const rec = raw[id] as { unsaved: Record<string, unknown> };
    delete rec.unsaved.groups;
    saveMessageQueues(raw);

    const after = new FakeBackend({
      storedSessionState: "durable",
      session: {
        inputIds: true,
        settleInputs: async () => new Set(),
        onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }),
      },
    });
    const mgr = bootManager(
      after,
      room,
      id,
      sessionId,
      persisted.name,
      persisted.outfit,
    );
    await mgr.restoreAgents();
    expect(send(mgr, id, "second").ok).toBe(true);
    await waitUntil(
      () => sentText(after.lastSession).includes("second"),
      "a new message is delivered",
    );
    expect(sentText(after.lastSession)).not.toContain("the brief");
    expect(after.sessions.flatMap((s) => s.settleCalls)).toEqual([]);
    fake.sessions.forEach((s) => s.close());
    after.sessions.forEach((s) => s.close());
  });
});
