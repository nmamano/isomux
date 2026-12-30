// What the message log says of a messaging delivery from the agent's queue to
// the end of the turn that took it, and across a restart (task eea114cc). The
// rules of the outcomes are in server/messaging/delivery-tracker.test.ts; this
// file is about the office's events that lead to them.
//
// Seam: the DI manager with a FakeBackend, injected clocks, and the real
// message log on a database of its own. A delivery enters the queue as the
// office's wiring puts it there: with its log ref.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync } from "node:fs";
import { createAgentManager, type LimitResumeClock } from "../agent-manager.ts";
import { STATE_ROOT } from "../config.ts";
import { BackendNotConfiguredError } from "../internal-types.ts";
import { LIMIT_RESUME_DELAY_MS } from "../limit-resume.ts";
import { loadAgents } from "../persistence.ts";
import { RESTART_WAKE_CLEAR_DELAY_MS } from "../restart-wake.ts";
import { OfficeState } from "../../shared/office-state.ts";
import {
  DEFAULT_AGENT_CAPABILITIES,
  type AgentInfo,
  type QueuedMessage,
  type RoomWire,
} from "../../shared/types.ts";
import {
  FakeBackend,
  type FakeBackendConfig,
  type FakeSession,
} from "./fake-backend.ts";
import { recordGoneSender } from "./gone-sender.ts";
import {
  CHAT,
  note,
  removeMessageLogs,
  rowsOf,
  said,
  testMessageLog,
  type TestMessageLog,
} from "./message-log-fixture.ts";
import { settle } from "./settle.ts";
import { removeStateDir } from "./temp-state.ts";

const HOUR = 60 * 60 * 1000;
const rooms: RoomWire[] = [
  { id: "room-a", name: "room-a", prompt: null, canCloseWhenEmpty: false },
];
const OTHER: QueuedMessage["sender"] = {
  kind: "agent",
  agentId: "agent-other",
  agentName: "Other",
  roomName: "room-a",
};

type Manager = ReturnType<typeof createAgentManager>;
const fakes: FakeBackend[] = [];
const managers: Manager[] = [];
beforeEach(() => {
  removeStateDir(STATE_ROOT);
  mkdirSync(STATE_ROOT, { recursive: true });
  recordGoneSender("agent-other");
});
afterEach(() => {
  for (const m of managers.splice(0)) m.stop();
  for (const f of fakes.splice(0)) for (const s of f.sessions) s.close();
  removeMessageLogs();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(2);
  }
}

// advance() runs every timer due by the new time, in order.
function fakeClock(start = Date.now()) {
  let now = start;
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

function office(
  cfg: FakeBackendConfig = {},
  from?: { messages: TestMessageLog; now: number },
) {
  const fake = new FakeBackend(cfg);
  fakes.push(fake);
  const clock = fakeClock(from?.now);
  const messages = from?.messages ?? testMessageLog();
  const flags = { stopping: false, limitResume: true };
  const mgr = createAgentManager({
    resolveBackend: () => fake,
    officeState: new OfficeState({ rooms }),
    initialRooms: from ? loadAgents() : [],
    restartWakeClock: clock,
    limitResumeClock: clock,
    limitResumeEnabled: () => flags.limitResume,
    serverStopping: () => flags.stopping,
    messageLog: messages.log,
  });
  mgr.configureAgentTurnDeps();
  managers.push(mgr);
  return { mgr, fake, clock, messages, flags };
}
type Office = ReturnType<typeof office>;

async function spawn(
  o: Office,
  agentType: AgentInfo["agentType"] = "claude",
): Promise<string> {
  const info = await o.mgr.spawn(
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
  return info.id;
}

const stateOf = (o: Office, id: string) => o.mgr.getAgent(id)?.state;
const sentCount = (o: Office, text: string) =>
  o.fake.sessions
    .flatMap((s) => s.sent.map((m) => m.text))
    .filter((t) => t.includes(text)).length;
const rows = (o: Office) => said(o.messages.log, CHAT.userId);

// Message n of the chat goes to the agent's queue.
function deliver(o: Office, id: string, n: number): void {
  const logRef = o.messages.log.handOver({ ...CHAT, agentId: id }, [
    note(String(n)),
  ]);
  const message = {
    sender: {
      kind: "messaging" as const,
      app: "Telegram",
      routeId: CHAT.routeId,
      routeName: CHAT.chat,
    },
    text: `from the chat ${n}`,
    logRef,
  };
  expect(o.mgr.enqueueMessage(id, message)).toMatchObject({ ok: true });
}

async function taken(o: Office, id: string, text: string, times = 1) {
  await waitUntil(
    () => sentCount(o, text) === times && stateOf(o, id) === "thinking",
    `"${text}" is in a turn`,
  );
  await settle();
  return o.fake.sessionForAgent(id)!;
}

// The agent takes message n in a turn that runs on.
async function inTurn(o: Office, id: string, n: number): Promise<FakeSession> {
  deliver(o, id, n);
  return taken(o, id, `from the chat ${n}`);
}

async function memberTurn(o: Office, id: string, text: string) {
  void o.mgr.sendMessage(id, text);
  return taken(o, id, text);
}

async function ends(
  o: Office,
  id: string,
  state: AgentInfo["state"] = "waiting_for_response",
) {
  await waitUntil(() => stateOf(o, id) === state, `the agent is ${state}`);
  await settle();
}

const limitStop = (o: Office, s: FakeSession, inMs = HOUR) => {
  const resetsAtMs = o.clock.now() + inMs;
  s.push({ kind: "usage_limit_stop", resetsAtMs });
  s.completeTurn();
  return resetsAtMs;
};

describe("message log: from the queue to the end of the turn", () => {
  it("a message waits while the agent is busy, and is delivered when a turn takes it", async () => {
    const o = office();
    const id = await spawn(o);
    const s = await memberTurn(o, id, "work");
    deliver(o, id, 1);
    expect(rows(o)).toEqual(["1: waiting busy"]);
    expect(o.mgr.queueWait(id)).toEqual({ reason: "busy" });
    s.completeTurn({ text: "done" });
    const next = await taken(o, id, "from the chat 1");
    expect(rows(o)).toEqual(["1: delivered"]);
    next.completeTurn();
    await ends(o, id);
    expect(rows(o)).toEqual(["1: delivered"]);
  });

  it("a turn that fails with no text and no tool call refuses what it took; one that did some work does not", async () => {
    const cases = [
      ["no output", (s: FakeSession) => void s, "refused turn_failed"],
      [
        "a text",
        (s: FakeSession) => s.push({ kind: "assistant_text", text: "On it." }),
        "delivered",
      ],
      [
        "a tool call",
        (s: FakeSession) =>
          s.push({
            kind: "tool_call",
            toolUseId: "t1",
            name: "Bash",
            input: {},
          }),
        "delivered",
      ],
    ] as const;
    for (const [name, work, result] of cases) {
      const o = office();
      const id = await spawn(o);
      const s = await inTurn(o, id, 1);
      work(s);
      s.completeTurn({ status: "failed", error: "boom" });
      await ends(o, id, "error");
      expect([name, rows(o)]).toEqual([name, [`1: ${result}`]]);
    }
  });

  it("a message whose engine is signed out waits and says so", async () => {
    const o = office({
      session: {
        onSend: () => {
          throw new BackendNotConfiguredError("Sign in to the backend.");
        },
      },
    });
    const id = await spawn(o);
    deliver(o, id, 1);
    await waitUntil(
      () => o.mgr.queueWait(id).reason === "signed_out",
      "the queue waits for the sign-in",
    );
    await ends(o, id);
    expect(rows(o)[0].split(" ")[1]).toBe("waiting");
    expect(o.mgr.queueWait(id)).toEqual({ reason: "signed_out" });
  });

  it("a provider at capacity refuses what the turn took, though the agent goes on", async () => {
    const o = office();
    const id = await spawn(o, "codex");
    const s = await inTurn(o, id, 1);
    s.completeTurn({
      status: "failed",
      error: "at capacity",
      causedByProviderCapacity: true,
    });
    await ends(o, id);
    expect(rows(o)).toEqual(["1: refused turn_failed"]);
  });

  it("a stopped turn keeps its message delivered, also when the next turn fails", async () => {
    const o = office();
    const id = await spawn(o);
    await inTurn(o, id, 1);
    expect((await o.mgr.abort(id)).ok).toBe(true);
    await ends(o, id);
    expect(rows(o)).toEqual(["1: delivered"]);
    const s = await inTurn(o, id, 2);
    s.completeTurn({ status: "failed", error: "boom" });
    await ends(o, id, "error");
    expect(rows(o)).toEqual(["1: delivered", "2: refused turn_failed"]);
  });

  // The office can handle an engine's death before its own stop signal.
  it("an engine that dies refuses what its turn took, but not when the server's stop killed it, whichever the office sees first", async () => {
    for (const [stop, result] of [
      ["never", "refused turn_failed"],
      ["before the death", "delivered"],
      ["after the death", "delivered"],
    ] as const) {
      const o = office();
      const id = await spawn(o);
      const s = await inTurn(o, id, 1);
      o.flags.stopping = stop === "before the death";
      s.failStream(new Error("Claude Code process exited with code 143"));
      await ends(o, id, "error");
      expect([stop, rows(o)]).toEqual([stop, ["1: delivered"]]);
      o.flags.stopping = stop !== "never";
      await o.clock.advance(RESTART_WAKE_CLEAR_DELAY_MS);
      await settle();
      expect([stop, rows(o)]).toEqual([stop, [`1: ${result}`]]);
    }
  });

  it("a turn that ends before the engine confirms the send decides the message all the same", async () => {
    const cases: [string, (s: FakeSession) => void, string][] = [
      ["completed", (s) => s.completeTurn({ text: "done" }), "delivered"],
      [
        "failed",
        (s) => s.completeTurn({ status: "failed", error: "boom" }),
        "refused turn_failed",
      ],
      [
        "a usage limit with no reset",
        (s) => {
          s.push({ kind: "usage_limit_stop" });
          s.completeTurn();
        },
        "refused turn_failed",
      ],
    ];
    for (const [name, end, result] of cases) {
      const o = office({ session: { manualSend: true } });
      const id = await spawn(o);
      const s = await inTurn(o, id, 1);
      expect([name, rows(o)]).toEqual([name, ["1: waiting busy"]]);
      end(s);
      await settle();
      s.releaseSends();
      await settle();
      expect([name, rows(o)]).toEqual([name, [`1: ${result}`]]);
    }
  });

  it("a message that goes along at a tool boundary waits until that turn ends", async () => {
    const o = office({ toolBoundaryDelivery: true });
    const id = await spawn(o);
    const s = await memberTurn(o, id, "work");
    deliver(o, id, 1);
    expect(
      o.mgr.enqueueMessage(
        id,
        { sender: OTHER, text: "hurry" },
        { steer: true },
      ),
    ).toMatchObject({ ok: true });
    s.push({ kind: "tool_call", toolUseId: "t1", name: "Bash", input: {} });
    await settle();
    expect(s.toolBoundary()).toContain("from the chat 1");
    expect(rows(o)).toEqual(["1: waiting busy"]);
    s.completeTurn({ text: "done" });
    await ends(o, id);
    expect(rows(o)).toEqual(["1: delivered"]);
  });

  it("a message that a member takes out of the queue is refused as removed, and one whose agent is killed as killed", async () => {
    const o = office();
    const id = await spawn(o);
    await inTurn(o, id, 1);
    deliver(o, id, 2);
    deliver(o, id, 3);
    const [second] = o.mgr.readQueue(id)!;
    expect(o.mgr.cancelQueued(id, second.id).ok).toBe(true);
    expect(rows(o)).toEqual([
      "1: delivered",
      "2: refused removed",
      "3: waiting busy",
    ]);
    await o.mgr.kill(id);
    await settle();
    expect(rows(o)).toEqual([
      "1: delivered",
      "2: refused removed",
      "3: refused killed",
    ]);
  });

  // The engine's process dies and says that it did not save the message, or
  // dies before it reported a session: the office sends it again.
  it("a message that is sent again after its process died has its row with it", async () => {
    for (const named of [true, false]) {
      const o = office({
        session: {
          inputIds: true,
          autoSystemInit: named,
          settleInputs: async () => new Set(),
        },
      });
      const id = await spawn(o);
      const first = await inTurn(o, id, 1);
      first.failStream(new Error("the process is gone"));
      await ends(o, id, "error");
      await o.clock.advance(RESTART_WAKE_CLEAR_DELAY_MS);
      const second = await taken(o, id, "from the chat 1", 2);
      expect([named, second === first]).toEqual([named, false]);
      expect([named, rows(o)]).toEqual([named, ["1: delivered"]]);
      second.completeTurn({ status: "failed", error: "boom" });
      await waitUntil(
        () => rows(o)[0] !== "1: delivered",
        "the second turn's end reaches the row",
      );
      expect([named, rows(o)]).toEqual([named, ["1: refused turn_failed"]]);
    }
  });
});

describe("message log: a usage limit", () => {
  it("a message whose turn a limit stopped waits with the reset, and is delivered when the resume completes", async () => {
    const o = office();
    const id = await spawn(o);
    const s = await inTurn(o, id, 1);
    const resetsAtMs = limitStop(o, s);
    await ends(o, id);
    const [row] = rowsOf(o.messages.log, CHAT.userId);
    expect(row.result).toBe("waiting");
    const wait = o.mgr.queueWait(id);
    expect(wait.reason).toBe("usage_limit");
    expect(wait.until).toBeGreaterThanOrEqual(resetsAtMs);
    expect(wait.until).toBeLessThanOrEqual(resetsAtMs + LIMIT_RESUME_DELAY_MS);
    await o.clock.advance(HOUR + LIMIT_RESUME_DELAY_MS);
    await waitUntil(() => stateOf(o, id) === "thinking", "the resume runs");
    await settle();
    expect(rows(o)).toEqual(["1: waiting busy"]);
    o.fake.sessionForAgent(id)!.completeTurn({ text: "done" });
    await ends(o, id);
    expect(rows(o)).toEqual(["1: delivered"]);
  });

  it("a member's turn that takes the resume's place does not refuse the message while it runs, and its end delivers it", async () => {
    const o = office();
    const id = await spawn(o);
    limitStop(o, await inTurn(o, id, 1));
    await ends(o, id);
    const s = await memberTurn(o, id, "go on");
    expect(o.mgr.pendingLimitReset(id)).toBeNull();
    expect(rows(o)).toEqual(["1: waiting busy"]);
    s.completeTurn({ text: "done" });
    await ends(o, id);
    expect(rows(o)).toEqual(["1: delivered"]);
  });

  it("nothing that goes on any more refuses the message: a new conversation, the switch off, a limit with no reset, a kill", async () => {
    const cases: [string, (o: Office, id: string) => unknown, string][] = [
      ["/clear", (o, id) => o.mgr.newConversation(id), "turn_failed"],
      [
        "switch",
        (o) => {
          o.flags.limitResume = false;
          o.mgr.dropAllLimitResumes();
        },
        "turn_failed",
      ],
      ["kill", (o, id) => o.mgr.kill(id), "killed"],
    ];
    for (const [name, act, reason] of cases) {
      const o = office();
      const id = await spawn(o);
      limitStop(o, await inTurn(o, id, 1));
      await ends(o, id);
      expect([name, rows(o)[0].split(" ")[1]]).toEqual([name, "waiting"]);
      await act(o, id);
      await settle();
      expect([name, rows(o)]).toEqual([name, [`1: refused ${reason}`]]);
    }
    const o = office();
    const id = await spawn(o);
    const s = await inTurn(o, id, 1);
    s.push({ kind: "usage_limit_stop" });
    s.completeTurn();
    await ends(o, id);
    expect(rows(o)).toEqual(["1: refused turn_failed"]);
  });
});

describe("message log: a refused free model", () => {
  const SEEDED = "opencode/seeded-free";
  const NEXT = "opencode/next-free";
  async function refused(found: string | null, stop = false) {
    const o = office({
      storedSessionState: "durable",
      capabilities: { ...DEFAULT_AGENT_CAPABILITIES, topicGen: false },
      session: {
        onSend: (_t, _a, s) => {
          if (s.opts.modelFamily === SEEDED)
            s.push({
              kind: "turn_completed",
              status: "failed",
              error: "refused",
              pickModel: true,
              modelUnavailable: true,
            });
          else s.completeTurn({ text: "answered" });
        },
      },
    });
    const info = await o.mgr.spawn(
      "Free",
      STATE_ROOT,
      "default",
      undefined,
      undefined,
      "room-a",
      undefined,
      SEEDED,
      undefined,
      undefined,
      "opencode",
      undefined,
      "user-free",
    );
    const id = info!.id;
    o.mgr.setOfficeFreeModel(id, SEEDED);
    let answer!: (model: string | null) => void;
    let searching = false;
    o.mgr.setRefusedFreeModelReplacer(() => {
      searching = true;
      return new Promise((resolve) => (answer = resolve));
    });
    deliver(o, id, 1);
    await waitUntil(() => searching, "the search for a model");
    await settle();
    expect(rows(o)[0].split(" ")[1]).toBe("waiting");
    if (stop) expect((await o.mgr.abort(id)).ok).toBe(true);
    answer(found);
    await ends(o, id, found || stop ? "waiting_for_response" : "error");
    return o;
  }

  it("the message waits while the office looks for a model, and is delivered on the new one", async () => {
    const o = await refused(NEXT);
    expect(sentCount(o, "from the chat 1")).toBe(2);
    expect(rows(o)).toEqual(["1: delivered"]);
  });

  it("a Stop during the search leaves the message with the turn that took it", async () => {
    const o = await refused(NEXT, true);
    expect(sentCount(o, "from the chat 1")).toBe(1);
    expect(rows(o)).toEqual(["1: delivered"]);
  });

  it("the message is refused when there is no other model", async () => {
    const o = await refused(null);
    expect(rows(o)).toEqual(["1: refused turn_failed"]);
  });
});

describe("message log: a restart", () => {
  // The next run of the office on the same files, at rest before the replay.
  async function restart(o: Office): Promise<Office> {
    o.mgr.stop();
    for (const s of o.fake.sessions) s.close();
    const next = office(
      { storedSessionState: "durable" },
      { messages: o.messages.nextRun(), now: o.clock.now() },
    );
    await next.mgr.restoreAgents({
      beforeReplay: () => next.mgr.settleMessageLog(),
    });
    return next;
  }

  it("a message in a queue is delivered after it, one that a turn had is delivered, and one that reached no queue is refused", async () => {
    const o = office();
    const id = await spawn(o);
    await inTurn(o, id, 1);
    deliver(o, id, 2);
    o.messages.log.waiting({ ...CHAT, agentId: id }, [note("3")]);
    o.flags.stopping = true;
    const next = await restart(o);
    await taken(next, id, "from the chat 2");
    expect(rows(next)).toEqual([
      "1: delivered",
      "2: delivered",
      "3: refused restart",
    ]);
  });

  it("a message whose turn a usage limit stopped still waits for the resume, and is delivered when that completes", async () => {
    const o = office();
    const id = await spawn(o);
    limitStop(o, await inTurn(o, id, 1));
    await ends(o, id);
    const next = await restart(o);
    expect(rows(next)[0].split(" ")[1]).toBe("waiting");
    expect(next.mgr.queueWait(id).reason).toBe("usage_limit");
    await next.clock.advance(HOUR + LIMIT_RESUME_DELAY_MS);
    await waitUntil(() => stateOf(next, id) === "thinking", "the resume runs");
    next.fake.sessionForAgent(id)!.completeTurn({ text: "done" });
    await ends(next, id);
    expect(rows(next)).toEqual(["1: delivered"]);
  });
});
