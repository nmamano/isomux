// Task 48109646: a member sends a message to an agent whose engine still
// starts, then a later message with Send now. The office sent the later one
// first and the older one after it, or never. Both go in one turn, in the
// order they were written; a Stop still drops the message the engine did not
// take.
//
// Seam: createAgentManager + FakeBackend with manualSend, so the test decides
// when and how each send ends. The two ways an engine reports a send its close
// or stop came before are SendReceipt.taken === false (Claude, OpenCode) and a
// throw (Codex). The usage cap's wait is direct-send-cut.di.test.ts; the
// engines' own receipts are in their backend tests.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OfficeState } from "../../shared/office-state.ts";
import {
  AGENT_STOP_NOTE,
  createAgentManager,
  MEMBER_INTERRUPT_NOTE,
} from "../agent-manager.ts";
import { STATE_ROOT } from "../config.ts";
import { loadMessageQueuesRaw } from "../persistence.ts";
import {
  FakeBackend,
  type FakeSession,
  type FakeSessionConfig,
} from "./fake-backend.ts";
import { removeStateDir } from "./temp-state.ts";

const MEMBER = "tester";
const SKILL_BODY = "UNTAKEN-SKILL-BODY";
const BUSY_NOTE = "queued while you were processing";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(5);
  }
}

const fakes: FakeBackend[] = [];
beforeEach(() => {
  removeStateDir(STATE_ROOT);
  const skillDir = join(STATE_ROOT, "skills", "untakenskill");
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(join(skillDir, "SKILL.md"), SKILL_BODY);
});
afterEach(() => {
  for (const fake of fakes.splice(0))
    for (const s of fake.sessions) {
      s.close();
      s.endStream();
    }
});

// How an engine ends a send that a close or a stop came before.
const untakenForms: { name: string; end: (s: FakeSession) => void }[] = [
  {
    name: "a receipt that says not taken",
    end: (s) => s.releaseSends({ taken: false }),
  },
  {
    name: "a throw",
    end: (s) => s.failSends(new Error("session is closed")),
  },
];
const cutSend = untakenForms[1]!.end;

async function setup(session: FakeSessionConfig = {}) {
  // The inputs the engine's conversation holds.
  const saved = new Set<string>();
  const fake = new FakeBackend({
    storedSessionState: "durable",
    session: {
      manualSend: true,
      inputIds: true,
      settleInputs: async (ids) => new Set(ids.filter((i) => saved.has(i))),
      ...session,
    },
  });
  fakes.push(fake);
  const mgr = createAgentManager({
    resolveBackend: () => fake,
    officeState: new OfficeState({
      rooms: [{ id: "room-a", name: "room-a", prompt: null }],
    }),
    initialRooms: [],
  });
  mgr.configureAgentTurnDeps();
  const info = await mgr.spawn(
    "Worker",
    STATE_ROOT,
    "default",
    undefined,
    undefined,
    "room-a",
    undefined,
    "opencode/fake",
    "high",
    undefined,
    "opencode",
  );
  if (!info) throw new Error("spawn returned null");
  const id = info.id;

  const state = () => mgr.getAgent(id)?.state;
  const queue = () => mgr.getAllAgents().find((a) => a.id === id)?.queue ?? [];
  // The nth session's first send reached the engine's wait.
  const sendWaits = async (n: number, count = 1): Promise<FakeSession> => {
    await waitUntil(
      () => (fake.sessions[n]?.sent.length ?? 0) >= count,
      `send ${count} of session ${n}`,
    );
    return fake.sessions[n]!;
  };
  const send = (text: string, sendNow = false) => {
    void mgr.sendMessage(id, text, MEMBER, undefined, undefined, { sendNow });
  };
  // The engine takes the waiting send and runs its turn to the end.
  const answer = async (s: FakeSession) => {
    s.releaseSends();
    await sleep(20);
    s.completeTurn({ text: "ok" });
    await waitUntil(() => state() !== "thinking", "the turn ends");
  };
  const idle = () => state() === "waiting_for_response" && queue().length === 0;
  const lines = (key: string) =>
    mgr
      .getAgentLogs(id)
      .filter((e) =>
        (e.message ?? []).some((p) => typeof p !== "string" && p.key === key),
      ).length;
  const shown = (text: string) =>
    mgr
      .getAgentLogs(id)
      .filter((e) => e.kind === "user_message" && e.content === text).length;
  const errors = () => mgr.getAgentLogs(id).filter((e) => e.kind === "error");
  return {
    fake,
    saved,
    mgr,
    id,
    state,
    queue,
    sendWaits,
    send,
    answer,
    idle,
    lines,
    shown,
    errors,
  };
}
type Ctx = Awaited<ReturnType<typeof setup>>;

// The positions of the texts in the prompt; -1 for one it lacks.
const order = (prompt: string, ...texts: string[]) => {
  const at = texts.map((t) => prompt.indexOf(t));
  expect(at).not.toContain(-1);
  expect(at).toEqual([...at].sort((a, b) => a - b));
  for (const t of texts) expect(prompt.split(t)).toHaveLength(2);
};

// Nothing waits any more: the next message goes out alone, as a direct send.
async function nothingElseComes(ctx: Ctx, s: FakeSession): Promise<void> {
  await waitUntil(ctx.idle, "the agent waits with an empty queue");
  await sleep(20);
  const before = s.sent.length;
  ctx.send("MARKER");
  await ctx.sendWaits(ctx.fake.sessions.indexOf(s), before + 1);
  expect(s.sent).toHaveLength(before + 1);
  expect(s.sent.at(-1)!.text).toEndWith("MARKER");
  expect(s.sent.at(-1)!.text).not.toMatch(/DIRECT|LATER|THIRD/);
}

describe("a direct send cut before the engine takes it", () => {
  for (const { name, end } of untakenForms) {
    // MUTANTS: the flush not waiting for the send (dies on the order, or on
    // the second send); taken:false read as taken (dies on the order).
    it(`by Send now: goes in one turn ahead of the later message, with no note of a cut turn (${name})`, async () => {
      const ctx = await setup();
      ctx.send("DIRECT");
      const cold = await ctx.sendWaits(0);
      ctx.send("LATER", true);
      await waitUntil(() => cold.closed, "the starting engine is closed");
      await sleep(20);
      end(cold);
      const next = await ctx.sendWaits(1);
      const prompt = next.sent[0].text;
      order(prompt, "DIRECT", "LATER");
      // No turn ran: nothing was interrupted, and there was no last reply.
      expect(prompt).not.toContain(MEMBER_INTERRUPT_NOTE);
      expect(prompt).not.toContain(BUSY_NOTE);
      await ctx.answer(next);
      await nothingElseComes(ctx, next);
      expect(ctx.shown("DIRECT")).toBe(1);
      expect(ctx.shown("LATER")).toBe(1);
      expect(ctx.errors()).toEqual([]);
    });

    it(`by a Stop: is dropped (${name})`, async () => {
      const ctx = await setup();
      ctx.send("DIRECT");
      const cold = await ctx.sendWaits(0);
      const stopped = ctx.mgr.abort(ctx.id);
      await waitUntil(() => cold.closed, "the starting engine is closed");
      end(cold);
      expect(await stopped).toEqual({ ok: true });
      ctx.send("MARKER");
      const next = await ctx.sendWaits(1);
      expect(next.sent[0].text).toEndWith("MARKER");
      expect(next.sent[0].text).not.toContain("DIRECT");
      expect(ctx.errors()).toEqual([]);
    });
  }

  // OpenCode stops a turn in place: no session swap, and the turn's end comes
  // before the send returns.
  for (const sendNow of [true, false]) {
    it(`in place by ${sendNow ? "Send now: goes ahead of the later message" : "a Stop: is dropped"}, on the same session, with no error`, async () => {
      const ctx = await setup({ abortInPlace: true });
      ctx.send("DIRECT");
      const s = await ctx.sendWaits(0);
      if (sendNow) ctx.send("LATER", true);
      else void ctx.mgr.abort(ctx.id);
      await waitUntil(() => s.abortCount === 1, "stopped in place");
      s.completeTurn({ status: "interrupted" });
      await sleep(20);
      s.releaseSends({ taken: false });
      if (sendNow) {
        await ctx.sendWaits(0, 2);
        order(s.sent[1].text, "DIRECT", "LATER");
        expect(s.sent[1].text).not.toContain(MEMBER_INTERRUPT_NOTE);
        await ctx.answer(s);
      }
      await nothingElseComes(ctx, s);
      expect(ctx.fake.sessions).toHaveLength(1);
      expect(ctx.errors()).toEqual([]);
    });
  }

  // The turn's end goes through the event stream, so it can come after the send
  // returned. MUTANT: the cut send thrown at once (the late end then ends the
  // next turn, and the desk is idle while the engine works).
  it("in place, with the turn's end after the send's: the end does not end the next turn", async () => {
    const ctx = await setup({ abortInPlace: true });
    ctx.send("DIRECT");
    const s = await ctx.sendWaits(0);
    ctx.send("LATER", true);
    await waitUntil(() => s.abortCount === 1, "stopped in place");
    s.releaseSends({ taken: false });
    await sleep(20);
    s.completeTurn({ status: "interrupted" });
    await ctx.sendWaits(0, 2);
    order(s.sent[1].text, "DIRECT", "LATER");
    s.releaseSends();
    await sleep(20);
    expect(ctx.state()).toBe("thinking");
    s.completeTurn({ text: "ok" });
    await nothingElseComes(ctx, s);
  });

  // The Stop finds no accepted input to forget: the engine takes it only
  // after, and its turn never ends. A setting then replaces the engine, as the
  // Stop's own time limit does. MUTANT: runAgentTurn records the input as sent
  // and not saved (the next session gets it again).
  it("in place by a Stop, and the engine takes the send after it: is dropped", async () => {
    const ctx = await setup({ abortInPlace: true });
    ctx.send("DIRECT");
    const s = await ctx.sendWaits(0);
    const stopped = ctx.mgr.abort(ctx.id);
    await waitUntil(() => s.abortCount === 1, "stopped in place");
    s.releaseSends();
    await sleep(20);
    await ctx.mgr.editAgent(ctx.id, { effort: "low" }, MEMBER);
    expect(await stopped).toEqual({ ok: true });
    ctx.send("MARKER");
    const next = await ctx.sendWaits(1);
    expect(next.sent[0].text).toContain("MARKER");
    expect(next.sent[0].text).not.toContain("DIRECT");
    await ctx.answer(next);
    await nothingElseComes(ctx, next);
  });

  // MUTANT: a Stop leaves the record open (the next message waits for the
  // drain bound).
  it("by a Stop, and its send never ends: a new message goes out at once", async () => {
    const ctx = await setup();
    ctx.send("DIRECT");
    await ctx.sendWaits(0);
    expect(await ctx.mgr.abort(ctx.id)).toEqual({ ok: true });
    ctx.send("MARKER");
    expect(ctx.queue()).toEqual([]);
    const next = await ctx.sendWaits(1);
    expect(next.sent[0].text).toEndWith("MARKER");
    expect(next.sent[0].text).not.toContain("DIRECT");
  });

  // MUTANT: the close writes the queue of an agent that is gone.
  it("by a kill, and its send ends after it: no queue record comes back", async () => {
    const ctx = await setup();
    ctx.send("DIRECT");
    const cold = await ctx.sendWaits(0);
    ctx.send("LATER");
    await waitUntil(
      () => loadMessageQueuesRaw()[ctx.id] !== undefined,
      "the queue is stored",
    );
    await ctx.mgr.kill(ctx.id);
    expect(loadMessageQueuesRaw()[ctx.id]).toBeUndefined();
    cutSend(cold);
    await sleep(20);
    expect(loadMessageQueuesRaw()[ctx.id]).toBeUndefined();
  });

  // MUTANT: only the member's plain message asks the queue-first question
  // (the skill dies on the order).
  it("a message and a skill sent while its send is still open wait behind both", async () => {
    const ctx = await setup();
    ctx.send("DIRECT");
    const cold = await ctx.sendWaits(0);
    ctx.send("LATER", true);
    await waitUntil(() => cold.closed, "the starting engine is closed");
    await sleep(20);
    // The desk is idle while the send is open, so only the open send can
    // hold the messages below.
    expect(ctx.state()).toBe("waiting_for_response");
    ctx.send("THIRD");
    ctx.send("/untakenskill");
    await sleep(20);
    cutSend(cold);
    const next = await ctx.sendWaits(1);
    order(next.sent[0].text, "DIRECT", "LATER", "THIRD", SKILL_BODY);
    await ctx.answer(next);
    await nothingElseComes(ctx, next);
  });

  // A send that never ends holds the queue for the drain bound only, and does
  // not make the agent look busy after it. MUTANT: no bound (dies on the
  // first wait); the record kept after the bound (dies on the empty queue).
  it("a send that never ends does not hold the queue for good, and is not lost when it ends late", async () => {
    const ctx = await setup();
    ctx.mgr._testSetConsumerDrainTimeout(60);
    ctx.send("DIRECT");
    const cold = await ctx.sendWaits(0);
    ctx.send("LATER", true);
    const next = await ctx.sendWaits(1);
    expect(next.sent[0].text).toContain("LATER");
    expect(next.sent[0].text).not.toContain("DIRECT");
    await ctx.answer(next);
    await waitUntil(ctx.idle, "idle again");
    ctx.send("NEXT");
    expect(ctx.queue()).toEqual([]);
    await ctx.sendWaits(1, 2);
    cutSend(cold);
    await waitUntil(() => ctx.queue().length === 1, "back in the queue");
    // Its own turn starts as soon as this one ends.
    next.releaseSends();
    await sleep(20);
    next.completeTurn({ text: "ok" });
    await ctx.sendWaits(1, 3);
    expect(next.sent[2].text).toContain("DIRECT");
  });

  // carryQueue clears the marks of the old turn, which the order used.
  // MUTANT: the closing send puts back a cause the /clear deleted.
  for (const sendNow of [false, true]) {
    it(`by a new conversation${sendNow ? " after a Send now" : ""}: goes ahead of the later message, with no interrupt note`, async () => {
      const ctx = await setup();
      ctx.send("DIRECT");
      const cold = await ctx.sendWaits(0);
      ctx.send("LATER", sendNow);
      await waitUntil(
        () => ctx.queue().length === 1 && cold.closed === sendNow,
        "the later message waits",
      );
      await ctx.mgr.newConversation(ctx.id);
      cutSend(cold);
      const last = () => ctx.fake.sessions.at(-1)!;
      await waitUntil(
        () => last() !== cold && last().sent.length > 0,
        "the next turn",
      );
      order(last().sent[0].text, "DIRECT", "LATER");
      expect(last().sent[0].text).not.toContain(MEMBER_INTERRUPT_NOTE);
    });
  }

  // No Send now and nothing in the queue: only the open send says that an
  // older message is on its way, and only its end clears the busy mark.
  // MUTANTS: the open send not in queueGoesFirst (THIRD goes first); the busy
  // mark left on LATER.
  for (const later of [false, true]) {
    it(`by a settings change${later ? ", with a later message queued" : ""}: a message sent while the send is open goes behind it, with no note`, async () => {
      const ctx = await setup();
      ctx.send("DIRECT");
      const cold = await ctx.sendWaits(0);
      if (later) ctx.send("LATER");
      await ctx.mgr.editAgent(ctx.id, { effort: "low" }, MEMBER);
      expect(ctx.state()).toBe("waiting_for_response");
      ctx.send("THIRD");
      await sleep(20);
      cutSend(cold);
      const next = await ctx.sendWaits(1);
      order(next.sent[0].text, "DIRECT", ...(later ? ["LATER"] : []), "THIRD");
      expect(next.sent[0].text).not.toContain(BUSY_NOTE);
      await ctx.answer(next);
      await nothingElseComes(ctx, next);
    });
  }

  // MUTANT: the stop note settles when the abort returns.
  it("by an agent's stop: the next turn gets no note about a stopped turn", async () => {
    const ctx = await setup();
    ctx.send("DIRECT");
    const cold = await ctx.sendWaits(0);
    const stopped = ctx.mgr.abortByAgent(ctx.id);
    await waitUntil(() => cold.closed, "closed");
    cutSend(cold);
    expect(await stopped).toEqual({ ok: true });
    ctx.send("MARKER");
    const next = await ctx.sendWaits(1);
    expect(next.sent[0].text).toContain("MARKER");
    expect(next.sent[0].text).not.toContain(AGENT_STOP_NOTE);
  });
});

describe("a queued batch cut before the engine takes it", () => {
  // The batch was drained on a send that reached no engine.
  // MUTANT: onSendAccepted on taken:false.
  it("stays in the queue for the next session", async () => {
    const ctx = await setup();
    expect(
      ctx.mgr.enqueueMessage(ctx.id, {
        sender: { kind: "user", username: MEMBER },
        text: "BATCH",
      }),
    ).toMatchObject({ ok: true });
    const cold = await ctx.sendWaits(0);
    const edited = ctx.mgr.editAgent(ctx.id, { effort: "low" }, MEMBER);
    await waitUntil(() => cold.closed, "the setting closes the engine");
    cold.releaseSends({ taken: false });
    await edited;
    const next = await ctx.sendWaits(1);
    order(next.sent[0].text, "BATCH");
    await ctx.answer(next);
    await nothingElseComes(ctx, next);
    expect(ctx.shown("BATCH")).toBe(1);
  });
});

// FIRST's turn runs and the engine holds it.
async function runFirst(ctx: Ctx): Promise<FakeSession> {
  ctx.send("FIRST");
  const s = await ctx.sendWaits(0);
  s.releaseSends();
  ctx.saved.add(s.receipts[0]);
  await sleep(20);
  expect(ctx.state()).toBe("thinking");
  return s;
}

describe("a turn that ran, then two cuts", () => {
  // The turn of FIRST was really cut. MUTANT: the undo of the second Send now
  // clears the first one's cause too.
  it("the note about it stays when the second Send now cuts a send the engine did not take", async () => {
    const ctx = await setup();
    await runFirst(ctx);
    ctx.send("LATER-A", true);
    const second = await ctx.sendWaits(1);
    expect(second.sent[0].text).toContain(MEMBER_INTERRUPT_NOTE);
    ctx.send("LATER-B", true);
    await waitUntil(() => second.closed, "the second engine is closed");
    cutSend(second);
    const third = await ctx.sendWaits(2);
    order(third.sent[0].text, MEMBER_INTERRUPT_NOTE, "LATER-A", "LATER-B");
    expect(third.sent[0].text).not.toContain("FIRST");
  });

  // A voice call: the agent is cut, the first half of a sentence comes while
  // that stop still runs, then the second half cuts again.
  // MUTANT: the cancel token read at runAgentTurn's entry only (DIRECT goes
  // alone).
  it("a message sent during a stop, then Send now: one turn has both, in order", async () => {
    const ctx = await setup({ hangOnClose: true });
    const s = await runFirst(ctx);
    const stopped = ctx.mgr.abort(ctx.id);
    await waitUntil(() => s.closed, "the stop waits for the engine's end");
    ctx.send("DIRECT");
    expect(ctx.state()).toBe("thinking");
    ctx.send("LATER", true);
    await sleep(20);
    s.endStream();
    await stopped;
    const next = await ctx.sendWaits(1);
    order(next.sent[0].text, "DIRECT", "LATER");
    await ctx.answer(next);
    await nothingElseComes(ctx, next);
  });

  it("a message sent during a stop, then a second Stop: it is dropped, the desk is idle, and the chat says so", async () => {
    const ctx = await setup({ hangOnClose: true });
    const s = await runFirst(ctx);
    const stopped = ctx.mgr.abort(ctx.id);
    await waitUntil(() => s.closed, "the stop waits for the engine's end");
    ctx.send("DIRECT");
    expect(ctx.state()).toBe("thinking");
    const before = ctx.lines("systemEntries.interrupted");
    const again = ctx.mgr.abort(ctx.id);
    await sleep(20);
    expect(ctx.state()).toBe("waiting_for_response");
    expect(ctx.lines("systemEntries.interrupted")).toBe(before + 1);
    s.endStream();
    await Promise.all([stopped, again]);
    ctx.send("MARKER");
    const next = await ctx.sendWaits(1);
    expect(next.sent[0].text).toEndWith("MARKER");
    expect(next.sent[0].text).not.toContain("DIRECT");
    await ctx.answer(next);
    expect(next.sent).toHaveLength(1);
  });
});

// The engine took the message, and its process ended before it saved it.
describe("a message the engine took and never saved", () => {
  const cases: { name: string; session: FakeSessionConfig }[] = [
    { name: "the next session's answer", session: {} },
    { name: "no session was reported", session: { autoSystemInit: false } },
  ];
  // MUTANT: abort() removes the record for a Send now too.
  for (const { name, session } of cases) {
    it(`goes ahead of the message that Send now delivers, with no note of a cut turn (${name})`, async () => {
      const ctx = await setup(session);
      ctx.send("DIRECT");
      (await ctx.sendWaits(0)).releaseSends();
      await sleep(20);
      ctx.send("LATER", true);
      const next = await ctx.sendWaits(1);
      const prompt = next.sent[0].text;
      order(prompt, "DIRECT", "LATER");
      expect(prompt).not.toContain(MEMBER_INTERRUPT_NOTE);
      expect(prompt).not.toContain(BUSY_NOTE);
      await ctx.answer(next);
      expect(ctx.shown("DIRECT")).toBe(1);
      expect(ctx.shown("LATER")).toBe(1);
    });
  }

  // MUTANT: every cut turn's input sent again, saved or not.
  it("is not sent again when the engine saved it, and the note stays", async () => {
    const ctx = await setup();
    await runFirst(ctx);
    ctx.send("LATER", true);
    const next = await ctx.sendWaits(1);
    order(next.sent[0].text, MEMBER_INTERRUPT_NOTE, "LATER");
    expect(next.sent[0].text).not.toContain("FIRST");
  });

  // Codex answers turn/start before it writes the input, so a stop in place can
  // end the turn first.
  for (const held of [false, true])
    it(`in place: ${held ? "is not sent again when the engine saved it" : "goes ahead of the message that Send now delivers"}`, async () => {
      const ctx = await setup({ abortInPlace: true });
      ctx.send("DIRECT");
      const s = await ctx.sendWaits(0);
      s.releaseSends();
      await sleep(20);
      if (held) ctx.saved.add(s.receipts[0]);
      ctx.send("LATER", true);
      await waitUntil(() => s.abortCount === 1, "stopped in place");
      s.completeTurn({ status: "interrupted" });
      await ctx.sendWaits(0, 2);
      if (held) expect(s.sent[1].text).not.toContain("DIRECT");
      else order(s.sent[1].text, "DIRECT", "LATER");
      expect(ctx.fake.sessions).toHaveLength(1);
      await ctx.answer(s);
      await nothingElseComes(ctx, s);
    });

  it("is dropped by a Stop", async () => {
    const ctx = await setup();
    ctx.send("DIRECT");
    (await ctx.sendWaits(0)).releaseSends();
    await sleep(20);
    expect(await ctx.mgr.abort(ctx.id)).toEqual({ ok: true });
    ctx.send("MARKER");
    const next = await ctx.sendWaits(1);
    expect(next.sent[0].text).toEndWith("MARKER");
    expect(next.sent[0].text).not.toContain("DIRECT");
  });
});

// The agent's files move: its queue is held, and no process may start.
describe("a message sent while a move holds the queue", () => {
  // MUTANT: the hold not in queueGoesFirst (the message starts a process
  // during the move, ahead of the older one).
  it("waits behind the older one, and no process starts before the release", async () => {
    const ctx = await setup();
    const s = await runFirst(ctx);
    s.completeTurn({ text: "ok" });
    await waitUntil(ctx.idle, "idle");
    await ctx.mgr.holdAgentForMove(ctx.id);
    ctx.mgr.enqueueMessage(ctx.id, {
      sender: { kind: "user", username: MEMBER },
      text: "HELD",
    });
    ctx.send("DIRECT");
    await sleep(20);
    expect(ctx.fake.sessions).toHaveLength(1);
    expect(ctx.queue()).toHaveLength(2);
    ctx.mgr.releaseAgentMove(ctx.id);
    const next = await ctx.sendWaits(1);
    order(next.sent[0].text, "HELD", "DIRECT");
  });
});
