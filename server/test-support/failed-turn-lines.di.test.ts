// What the chat shows when a turn fails and the office tries it once more by
// itself (server/failed-turn-lines.ts, agent-manager recoverQueueAfterFailedTurn).
// Wanted: the first failure shows at once, under the message it is about. A
// second try that ends the same way adds nothing; one that ends in another way,
// or after something new came into the chat, writes its line.
//
// Seam: the DI manager (createAgentManager + FakeBackend) with an injected
// restart-wake clock; the chat is getAgentLogs. A `silent` engine takes a send
// and reports no session, as one that dies at its start: its message goes back
// in the queue, so the second try sends the same message.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync } from "node:fs";
import { OfficeState } from "../../shared/office-state.ts";
import type { LogEntry, RoomWire } from "../../shared/types.ts";
import { createAgentManager, type LimitResumeClock } from "../agent-manager.ts";
import { STATE_ROOT } from "../config.ts";
import { RESTART_WAKE_CLEAR_DELAY_MS } from "../restart-wake.ts";
import { FakeBackend, type FakeSession } from "./fake-backend.ts";
import { settle } from "./settle.ts";
import { removeStateDir } from "./temp-state.ts";

const ROOM = "room-failed-lines";
const rooms: RoomWire[] = [
  { id: ROOM, name: ROOM, prompt: null, canCloseWhenEmpty: false },
];
type InitialRooms = Parameters<typeof createAgentManager>[0]["initialRooms"];

const undo: (() => void)[] = [];
beforeEach(() => {
  removeStateDir(STATE_ROOT);
  mkdirSync(STATE_ROOT, { recursive: true });
});
afterEach(() => {
  for (const fn of undo.splice(0).reverse()) fn();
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
      now += ms;
      for (const t of timers.filter((t) => !t.done && t.at <= now)) {
        t.done = true;
        t.fn();
      }
      await settle();
    },
  };
  return clock;
}

// How an engine's turn ends in error. "report": a failed turn end that comes
// while the send is still open, as OpenCode's does when its server cannot
// start.
type How = "report" | "error event" | "broken stream" | "process exit";

function office(silent: boolean) {
  const fake = new FakeBackend({
    session: { autoSystemInit: !silent, manualSend: true },
  });
  const clock = fakeClock();
  const start = (initialRooms: InitialRooms) => {
    const mgr = createAgentManager({
      resolveBackend: () => fake,
      officeState: new OfficeState({ rooms }),
      initialRooms,
      restartWakeClock: clock,
    });
    mgr.configureAgentTurnDeps();
    return mgr;
  };
  undo.push(() => fake.sessions.forEach((s) => s.close()));
  return { fake, clock, start };
}

async function agent(opts: { silent: boolean }) {
  const { fake, clock, start } = office(opts.silent);
  const mgr = start([]);
  const info = await mgr.spawn(
    "Worker",
    STATE_ROOT,
    "default",
    undefined,
    undefined,
    ROOM,
    undefined,
    "opencode/fake",
    "high",
    undefined,
    "opencode",
  );
  if (!info) throw new Error("spawn returned null");
  const { id } = info;
  const state = () => mgr.getAgent(id)?.state;
  // The "ready" line of the spawn, which is not under test.
  const atSpawn = new Set(mgr.getAgentLogs(id).map((e) => e.id));

  // The nth send of the agent, over all its processes, still open.
  const nthSend = async (n: number): Promise<FakeSession> => {
    const sends = () => fake.sessions.flatMap((s) => s.sent.map(() => s));
    await waitUntil(() => sends().length >= n, `send ${n}`);
    expect(sends()).toHaveLength(n);
    return sends()[n - 1];
  };

  // Ends the turn of `session` in error, with its send taken by the engine.
  const fail = async (session: FakeSession, how: How, error = "boom") => {
    if (how === "report") {
      session.completeTurn({ status: "failed", error });
      await waitUntil(() => state() === "error", "the failed end arrived");
      session.releaseSends();
    } else {
      session.releaseSends();
      await settle();
      expect(state()).toBe("thinking");
      if (how === "error event")
        session.push({ kind: "error", message: error });
      else if (how === "broken stream") session.failStream(new Error(error));
      else session.endStream();
    }
    await waitUntil(() => state() === "error", "the turn failed");
    await settle();
  };

  return {
    mgr,
    id,
    fake,
    clock,
    start,
    state,
    nthSend,
    fail,
    // Past the wait of the recovery, and of a held death line.
    pastWait: () => clock.advance(RESTART_WAKE_CLEAR_DELAY_MS),
    queue: (text: string) =>
      expect(
        mgr.enqueueMessage(id, {
          sender: { kind: "user", username: "tester" },
          text,
        }).ok,
      ).toBe(true),
    chat: () => mgr.getAgentLogs(id).filter((e) => !atSpawn.has(e.id)),
  };
}
type Agent = Awaited<ReturnType<typeof agent>>;

// The chat as a list: a message or an answer by its text, any other entry by
// its kind.
const shape = (chat: LogEntry[]) =>
  chat.map((e) =>
    e.kind === "user_message" || e.kind === "text" ? e.content : e.kind,
  );
const errors = (a: Agent) => a.chat().filter((e) => e.kind === "error");

// A first try of "first" that failed, and the second try with its send open.
async function secondTryRuns(a: Agent, how: How, error?: string) {
  a.queue("first");
  await a.fail(await a.nthSend(1), how, error);
  await a.pastWait();
  const second = await a.nthSend(2);
  expect(second.sent[0].text).toContain("first");
  expect(a.state()).toBe("thinking");
  return second;
}

describe("a second try that ends as the first one did", () => {
  const cases: [How, "queued" | "direct"][] = [
    ["report", "queued"],
    ["error event", "queued"],
    ["broken stream", "queued"],
    ["process exit", "queued"],
    // A member's send that starts the turn itself, not through a flush.
    ["report", "direct"],
  ];
  for (const [how, path] of cases)
    it(`leaves one error line, under the message: ${how}, ${path}`, async () => {
      const a = await agent({ silent: true });
      if (path === "queued") a.queue("first");
      else void a.mgr.sendMessage(a.id, "first");
      await a.fail(await a.nthSend(1), how);
      // A process exit can be a server stop, so its line waits for the clock.
      if (how !== "process exit")
        expect(shape(a.chat())).toEqual(["first", "error"]);
      const firstFailure = a.mgr.getAgent(a.id)?.failure?.content;

      await a.pastWait();
      const second = await a.nthSend(2);
      expect(second.sent[0].text).toContain("first");
      // The line of the first try is there while the second one runs, however
      // long that takes.
      expect(shape(a.chat())).toEqual(["first", "error"]);
      for (let i = 0; i < 3; i++) await a.pastWait();
      expect(a.state()).toBe("thinking");

      await a.fail(second, how);
      for (let i = 0; i < 3; i++) await a.pastWait();
      expect(shape(a.chat())).toEqual(["first", "error"]);
      expect(a.state()).toBe("error");
      // The desk and its failure record still say why.
      const failure = a.mgr.getAgent(a.id)?.failure?.content;
      expect(failure).toBe(errors(a)[0].content);
      if (how !== "process exit") expect(failure).toBe(firstFailure!);
    });
});

describe("a second try writes its line when", () => {
  it("it ends in another way", async () => {
    const a = await agent({ silent: true });
    await a.fail(await secondTryRuns(a, "report"), "report", "other");
    expect(shape(a.chat())).toEqual(["first", "error", "error"]);
    expect(errors(a)[0].content).toContain("boom");
    expect(errors(a)[1].content).toContain("other");
  });

  it("the engine's words under Details differ", async () => {
    const a = await agent({ silent: true });
    // Both read as the same stop: the office words it, not the engine.
    const raw = (name: string) => `error_during_execution ${name}`;
    await a.fail(
      await secondTryRuns(a, "report", raw("One")),
      "report",
      raw("Two"),
    );
    const [one, two, ...more] = errors(a);
    expect(more).toEqual([]);
    // The enabling condition: the lines read the same.
    expect(two.content).toBe(one.content);
    expect(one.content).not.toContain("One");
    expect(one.metadata?.backendFailureRaw).toBe(raw("One"));
    expect(two.metadata?.backendFailureRaw).toBe(raw("Two"));
  });

  it("it had output first", async () => {
    const a = await agent({ silent: true });
    const second = await secondTryRuns(a, "report");
    second.push({ kind: "assistant_text", text: "half" });
    await a.fail(second, "report");
    expect(shape(a.chat())).toEqual(["first", "error", "half", "error"]);
  });

  it("a message that waited goes with it", async () => {
    const a = await agent({ silent: true });
    a.queue("first");
    const first = await a.nthSend(1);
    a.queue("late");
    await a.fail(first, "report");
    await a.pastWait();
    const second = await a.nthSend(2);
    expect(second.sent[0].text).toContain("late");
    await a.fail(second, "report");
    expect(shape(a.chat())).toEqual(["first", "error", "late", "error"]);
  });
});

it("a second try that works leaves the first line, and no line about itself", async () => {
  const a = await agent({ silent: true });
  const second = await secondTryRuns(a, "report");
  second.releaseSends();
  second.completeTurn({ text: "answer" });
  await waitUntil(() => a.state() === "waiting_for_response", "it worked");
  await settle();
  expect(shape(a.chat())).toEqual(["first", "error", "answer"]);
});

it("a new message that fails the same way gets its own line, once", async () => {
  const a = await agent({ silent: true });
  await a.fail(await secondTryRuns(a, "report"), "report");
  a.queue("second");
  await a.fail(await a.nthSend(3), "report");
  const want = ["first", "error", "second", "error"];
  expect(shape(a.chat())).toEqual(want);
  // A new failure streak has a second try of its own.
  await a.pastWait();
  await a.fail(await a.nthSend(4), "report");
  await a.pastWait();
  expect(shape(a.chat())).toEqual(want);
});

it("a failure after the second try ended writes its line, with no new message", async () => {
  const a = await agent({ silent: true });
  const second = await secondTryRuns(a, "report");
  await a.fail(second, "report");
  expect(shape(a.chat())).toEqual(["first", "error"]);
  second.push({ kind: "error", message: "boom" });
  await settle();
  expect(shape(a.chat())).toEqual(["first", "error", "error"]);
});

it("in a conversation that exists, each message has its own line", async () => {
  const a = await agent({ silent: false });
  a.queue("zero");
  const session = await a.nthSend(1);
  session.releaseSends();
  session.completeTurn({ text: "answer" });
  await waitUntil(() => a.state() === "waiting_for_response", "turn done");
  await settle();

  a.queue("second");
  const failing = await a.nthSend(2);
  a.queue("third");
  await a.fail(failing, "report");
  await a.pastWait();
  const next = await a.nthSend(3);
  expect(next.isResume).toBe(true);
  await a.fail(next, "report");
  await a.pastWait();
  const chat = shape(a.chat()).filter((e) => e !== "system");
  expect(chat).toEqual(["zero", "answer", "second", "error", "third", "error"]);
});

// The engine reports the failed end first and refuses the send after it. The
// message is then in the chat and in the queue at the same time.
describe("a message whose turn failed before its send was refused", () => {
  async function failedEndArrived(a: Agent) {
    a.queue("first");
    const session = await a.nthSend(1);
    session.completeTurn({ status: "failed", error: "boom" });
    await waitUntil(() => a.state() === "error", "the failed end arrived");
    await settle();
    expect(shape(a.chat())).toEqual(["first", "error"]);
    return session;
  }
  const messages = (chat: LogEntry[]) =>
    chat.filter((e) => e.kind === "user_message").map((e) => e.content);

  it("is in the chat once after its delivery", async () => {
    const a = await agent({ silent: true });
    (await failedEndArrived(a)).failSends(new Error("refused"));
    await settle();
    await a.pastWait();
    const second = await a.nthSend(2);
    expect(second.sent[0].text).toContain("first");
    second.releaseSends();
    second.completeTurn({ text: "answer" });
    await waitUntil(() => a.state() === "waiting_for_response", "delivered");
    await settle();
    // The refusal is an error of its own, in the same turn.
    expect(shape(a.chat())).toEqual(["first", "error", "error", "answer"]);
  });

  it("shows in the new conversation after a clear", async () => {
    const a = await agent({ silent: true });
    const session = await failedEndArrived(a);
    const cleared = a.mgr.newConversation(a.id);
    session.failSends(new Error("session is closed"));
    await cleared;
    await settle();
    await a.pastWait();
    const second = await a.nthSend(2);
    second.releaseSends();
    second.completeTurn({ text: "answer" });
    await waitUntil(() => a.state() === "waiting_for_response", "delivered");
    await settle();
    expect(messages(a.chat())).toEqual(["first"]);
    expect(shape(a.chat()).at(-1)).toBe("answer");
  });

  it("is in the chat once when the server restarts before the send ends", async () => {
    const a = await agent({ silent: true });
    await failedEndArrived(a);
    const { name, outfit } = a.mgr.getAgent(a.id)!;
    a.mgr.stop();
    const after = a.start([
      {
        id: ROOM,
        name: ROOM,
        prompt: null,
        agents: [
          {
            id: a.id,
            name,
            desk: 0,
            cwd: STATE_ROOT,
            outfit,
            permissionMode: "default",
            modelFamily: "opencode/fake",
            agentType: "opencode",
            lastSessionId: null,
            topic: null,
            customInstructions: null,
            userId: null,
          },
        ],
      },
    ]);
    await after.restoreAgents();
    const second = await a.nthSend(2);
    expect(second.sent[0].text).toContain("first");
    second.releaseSends();
    second.completeTurn({ text: "answer" });
    await waitUntil(
      () => after.getAgent(a.id)?.state === "waiting_for_response",
      "delivered after the boot",
    );
    await settle();
    expect(messages(after.getAgentLogs(a.id))).toEqual(["first"]);
  });
});
