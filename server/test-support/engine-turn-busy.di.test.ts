// A turn the engine runs on its own shows busy (task bffe3153). Claude starts
// one when background work ends (Backend.engineTurns). Its activity moves the
// desk to busy, a message waits for its end, Stop stops it, the busy-turn
// watchdog covers it, a close of its process does not leave the desk busy,
// and the reports that name a turn in flight (GET /agents, the restart
// record) name it. After background work ends, a message waits a grace for
// the engine turn to open, and a turn_started opens it before any output
// (OpenCode shows a part only when it ends). An engine without the flag
// (Codex) keeps the desk idle: server/test-support/engine-turn-release.di.test.ts covers it.
// FakeBackend only.

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  setSystemTime,
} from "bun:test";
import { setClearDelayForTests } from "../restart-wake.ts";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { FakeBackend, type FakeSession } from "./fake-backend.ts";
import { OfficeState } from "../../shared/office-state.ts";
import type { AgentInfo, RoomWire } from "../../shared/types.ts";
import type { NormalizedEvent } from "../backends/types.ts";
import { STATE_ROOT } from "../config.ts";
import { createAgentManager } from "../agent-manager.ts";
import { claudeProjectDir } from "../cwd-utils.ts";
import {
  clearTestManagedOfficeEnv,
  setTestManagedOfficeEnv,
} from "./managed-office-env.ts";
import { settle } from "./settle.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(pred: () => boolean, label: string, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(5);
  }
}

const ROOMS: RoomWire[] = [
  { id: "room-a", name: "room-a", prompt: null, canCloseWhenEmpty: false },
];
const claudeHome = () => join(STATE_ROOT, "claude-home-engine-busy");
// agent-manager.ts BUSY_TURN_WATCHDOG_STUCK_MS is 10 minutes.
const PAST_BUSY_WATCHDOG_MS = 11 * 60_000;

let records = 0;
function makeManager(
  fake: FakeBackend,
  opts: { graceMs?: number; recordFile?: string } = {},
) {
  // engineTurnGraceMs is the ManagerDeps override of ENGINE_TURN_GRACE_MS
  // (the deadline timer's wait), so a test need not wait 30 s.
  const extra = {
    ...(opts.graceMs !== undefined ? { engineTurnGraceMs: opts.graceMs } : {}),
  };
  const mgr = createAgentManager({
    resolveBackend: () => fake,
    officeState: new OfficeState({ rooms: ROOMS }),
    initialRooms: [],
    turnsInFlightFile:
      opts.recordFile ??
      join(STATE_ROOT, "engine-busy", `turns-${process.pid}-${++records}.json`),
    ...extra,
  });
  mgr.configureAgentTurnDeps();
  return mgr;
}
type Manager = ReturnType<typeof makeManager>;

// Every owned turn completes at once; "fail <x>" ends it failed with <x>.
function makeFake(engineTurns = true): FakeBackend {
  return new FakeBackend({
    engineTurns,
    session: {
      onSend: (text, _a, s) => {
        const fail = /fail (\S+)/.exec(text);
        if (fail) s.completeTurn({ status: "failed", error: fail[1] });
        else s.completeTurn({ text: "ok" });
      },
    },
  });
}

const stateOf = (mgr: Manager, id: string) => mgr.getAgent(id)?.state;
// Queue-idle: the states a flush may start a turn from.
const queueIdle = (mgr: Manager, id: string) => {
  const s = stateOf(mgr, id);
  return s === "idle" || s === "waiting_for_response";
};
function live(mgr: Manager, id: string): boolean {
  return (
    mgr.getCurrentSessionId(id) !== null &&
    mgr.getAgent(id)?.dormant !== true &&
    queueIdle(mgr, id)
  );
}
const dormant = (mgr: Manager, id: string) =>
  mgr.getAgent(id)?.dormant === true;

function logText(mgr: Manager, id: string): string {
  return mgr
    .getAgentLogs(id)
    .map((e) => String(e.content ?? ""))
    .join("\n");
}

// Returns whether the reply told the sender the message waits.
function send(mgr: Manager, id: string, text: string): boolean {
  const r = mgr.enqueueMessage(id, {
    sender: { kind: "user", username: "tester" },
    text,
  });
  if (!r.ok) throw new Error("enqueue failed");
  return r.queued;
}
// How many sends of any session of the fake carried `text`.
const sendsOf = (fake: FakeBackend, text: string) =>
  fake.sessions.flatMap((s) => s.sent).filter((m) => m.text.includes(text))
    .length;
const sentTo = (s: FakeSession, text: string) =>
  s.sent.some((m) => m.text.includes(text));

async function spawnLive(mgr: Manager): Promise<string> {
  const info = await mgr.spawn(
    "A-claude",
    STATE_ROOT,
    "default",
    undefined,
    undefined,
    "room-a",
    undefined,
    undefined,
    undefined,
    undefined,
    "claude" satisfies AgentInfo["agentType"],
    undefined,
    "u-alice",
  );
  if (!info) throw new Error("spawn failed");
  send(mgr, info.id, "wake");
  await waitUntil(() => live(mgr, info.id), "live");
  const sid = mgr.getCurrentSessionId(info.id)!;
  const dir = claudeProjectDir(STATE_ROOT, { CLAUDE_CONFIG_DIR: claudeHome() });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${sid}.jsonl`), "");
  return info.id;
}

// Pushes engine events with no owned turn, then waits until the manager
// processed them: a system_text marker (not turn activity) comes after them.
let markers = 0;
async function engine(
  mgr: Manager,
  fake: FakeBackend,
  id: string,
  events: NormalizedEvent[],
): Promise<void> {
  const marker = `engine-marker-${++markers}`;
  fake
    .sessionForAgent(id)!
    .pushAll([...events, { kind: "system_text", text: marker }]);
  await waitUntil(() => logText(mgr, id).includes(marker), "events processed");
}

const text = (t: string): NormalizedEvent => ({
  kind: "assistant_text",
  text: t,
});
const toolCall = (toolUseId: string): NormalizedEvent => ({
  kind: "tool_call",
  toolUseId,
  name: "Bash",
  input: { command: "ffmpeg -i in.mp4 out.mp4" },
});
const toolResult = (toolUseId: string): NormalizedEvent => ({
  kind: "tool_result",
  toolUseId,
  content: "done",
});
const started: NormalizedEvent = { kind: "turn_started" };
// Claude marks the end of a turn it started itself.
const turnEnd: NormalizedEvent = {
  kind: "turn_completed",
  status: "completed",
  engineInput: true,
};

// Background work runs, then ends with no owned turn.
async function backgroundEnds(mgr: Manager, fake: FakeBackend, id: string) {
  const session = fake.sessionForAgent(id)!;
  session.push({
    kind: "background_tasks",
    tasks: [{ id: "b1", kind: "command", label: "render" }],
  });
  await waitUntil(
    () => (mgr.getAgent(id)?.backgroundTasks?.length ?? 0) === 1,
    "list set",
  );
  session.push({ kind: "background_tasks", tasks: [] });
  await waitUntil(
    () => (mgr.getAgent(id)?.backgroundTasks ?? null) === null,
    "list cleared",
  );
}

function setup(opts: Parameters<typeof makeManager>[1] = {}, flag = true) {
  setTestManagedOfficeEnv({ CLAUDE_CONFIG_DIR: claudeHome() });
  const fake = makeFake(flag);
  const mgr = makeManager(fake, opts);
  return { fake, mgr };
}

// The wait before a line or a recovery that a server stop would cancel.
const CLEAR_DELAY_MS = 100;
beforeAll(() => setClearDelayForTests(CLEAR_DELAY_MS));
afterAll(() => setClearDelayForTests(null));

afterEach(() => {
  setSystemTime();
  clearTestManagedOfficeEnv();
});

describe("the desk during a turn the engine runs on its own", () => {
  it("its own activity makes the agent busy, and its end makes it wait again", async () => {
    const { fake, mgr } = setup();
    const id = await spawnLive(mgr);
    await engine(mgr, fake, id, [text("The render finished.")]);
    expect(stateOf(mgr, id)).toBe("thinking");
    await engine(mgr, fake, id, [toolCall("eng-1")]);
    expect(stateOf(mgr, id)).toBe("tool_executing");
    await engine(mgr, fake, id, [toolResult("eng-1"), text("Muxed.")]);
    expect(stateOf(mgr, id)).toBe("tool_executing");
    await engine(mgr, fake, id, [turnEnd]);
    expect(stateOf(mgr, id)).toBe("waiting_for_response");
  });

  it("a background subagent's events and a lone tool result do not make it busy", async () => {
    const { fake, mgr } = setup();
    const id = await spawnLive(mgr);
    const subagent = { parentToolUseId: "agent-bg-1", type: "general" };
    await engine(mgr, fake, id, [
      { ...toolCall("sub-1"), subagent } as NormalizedEvent,
      { ...toolResult("sub-1"), subagent } as NormalizedEvent,
      toolResult("owned-late-1"),
    ]);
    expect(queueIdle(mgr, id)).toBe(true);
  });

  it("on an engine without the flag, the same activity leaves the agent idle", async () => {
    const { fake, mgr } = setup({}, false);
    expect(fake.engineTurns).toBe(false);
    const id = await spawnLive(mgr);
    await engine(mgr, fake, id, [started, text("late"), toolCall("eng-1")]);
    expect(queueIdle(mgr, id)).toBe(true);
    expect(mgr.inFlightTurnForLogs(id)).toBeNull();
  });
});

describe("a message during a turn the engine runs on its own", () => {
  it("waits for the turn's end, then goes once to the same process", async () => {
    const { fake, mgr } = setup();
    const id = await spawnLive(mgr);
    const session = fake.sessionForAgent(id)!;
    await engine(mgr, fake, id, [text("Checking the render."), toolCall("e1")]);
    send(mgr, id, "msg-during-engine");
    await settle();
    expect(sendsOf(fake, "msg-during-engine")).toBe(0);
    expect(mgr.readQueue(id)?.length).toBe(1);

    await engine(mgr, fake, id, [toolResult("e1"), turnEnd]);
    await waitUntil(
      () => sendsOf(fake, "msg-during-engine") === 1,
      "sent after the engine turn",
    );
    await settle();
    expect(sendsOf(fake, "msg-during-engine")).toBe(1);
    expect(sentTo(session, "msg-during-engine")).toBe(true);
  });

  it("after an environment change in it, the message's turn runs on a new process", async () => {
    const { fake, mgr } = setup();
    const id = await spawnLive(mgr);
    const old = fake.sessionForAgent(id)!;
    await engine(mgr, fake, id, [toolCall("e1")]);
    mgr.envChanged([{ kind: "office" }]);
    send(mgr, id, "msg-after-env");
    await settle();
    expect(old.closed).toBe(false);
    expect(sendsOf(fake, "msg-after-env")).toBe(0);

    // No marker: the release closes the old stream at the turn's end.
    old.pushAll([toolResult("e1"), turnEnd]);
    await waitUntil(() => sendsOf(fake, "msg-after-env") === 1, "sent");
    expect(old.closed).toBe(true);
    expect(sentTo(old, "msg-after-env")).toBe(false);
    expect(sentTo(fake.sessionForAgent(id)!, "msg-after-env")).toBe(true);
  });

  it("a failed end puts the agent in error, and the waiting message still goes", async () => {
    const { fake, mgr } = setup();
    const id = await spawnLive(mgr);
    await engine(mgr, fake, id, [text("Checking.")]);
    send(mgr, id, "msg-after-failure");
    await settle();
    expect(sendsOf(fake, "msg-after-failure")).toBe(0);
    await engine(mgr, fake, id, [
      { kind: "turn_completed", status: "failed", error: "boom" },
    ]);
    expect(stateOf(mgr, id)).toBe("error");
    await waitUntil(
      () => sendsOf(fake, "msg-after-failure") === 1,
      "queue recovered",
      4000,
    );
  });
});

describe("Stop during a turn the engine runs on its own", () => {
  it("replaces the process; a second Stop finds nothing to stop", async () => {
    const { fake, mgr } = setup();
    const id = await spawnLive(mgr);
    const old = fake.sessionForAgent(id)!;
    await engine(mgr, fake, id, [toolCall("e1")]);
    expect(stateOf(mgr, id)).toBe("tool_executing");

    const first = await mgr.abort(id);
    expect(first.ok).toBe(true);
    expect(old.closed).toBe(true);
    expect(queueIdle(mgr, id)).toBe(true);

    const second = await mgr.abort(id);
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.status).toBe(409);
  });
});

describe("the busy-turn watchdog and a turn the engine runs on its own", () => {
  it("replaces a quiet one with no open call and a waiting message, and the message goes", async () => {
    const { fake, mgr } = setup();
    const id = await spawnLive(mgr);
    const old = fake.sessionForAgent(id)!;
    await engine(mgr, fake, id, [toolCall("e1"), toolResult("e1")]);
    expect(stateOf(mgr, id)).toBe("tool_executing");
    send(mgr, id, "msg-stuck");
    await settle();
    expect(sendsOf(fake, "msg-stuck")).toBe(0);

    setSystemTime(new Date(Date.now() + PAST_BUSY_WATCHDOG_MS));
    let acted: number;
    try {
      acted = await mgr.sweepStuckFlushes();
    } finally {
      setSystemTime();
    }
    expect(acted).toBe(1);
    expect(old.closed).toBe(true);
    await waitUntil(() => sendsOf(fake, "msg-stuck") === 1, "sent after");
    expect(sentTo(old, "msg-stuck")).toBe(false);
  });

  it("an open call holds it", async () => {
    const { fake, mgr } = setup();
    const id = await spawnLive(mgr);
    const old = fake.sessionForAgent(id)!;
    await engine(mgr, fake, id, [toolCall("e1")]);
    send(mgr, id, "msg-open-call");
    setSystemTime(new Date(Date.now() + PAST_BUSY_WATCHDOG_MS));
    let acted: number;
    try {
      acted = await mgr.sweepStuckFlushes();
    } finally {
      setSystemTime();
    }
    expect(acted).toBe(0);
    expect(old.closed).toBe(false);
    expect(sendsOf(fake, "msg-open-call")).toBe(0);
  });
});

describe("a close of the process during a turn the engine runs on its own", () => {
  it("a new conversation leaves the agent waiting, not busy, and the next message goes", async () => {
    const { fake, mgr } = setup();
    const id = await spawnLive(mgr);
    const old = fake.sessionForAgent(id)!;
    await engine(mgr, fake, id, [toolCall("e1")]);
    expect(stateOf(mgr, id)).toBe("tool_executing");
    await mgr.newConversation(id);
    expect(old.closed).toBe(true);
    await waitUntil(() => queueIdle(mgr, id), "not busy after the close");
    send(mgr, id, "msg-after-clear");
    await waitUntil(() => sendsOf(fake, "msg-after-clear") === 1, "sent");
  });
});

describe("reports of a turn in flight", () => {
  it("the logs and GET /agents name the engine turn while it runs", async () => {
    const { fake, mgr } = setup();
    const id = await spawnLive(mgr);
    const before = Date.now();
    await engine(mgr, fake, id, [toolCall("e1")]);
    const logs = mgr.inFlightTurnForLogs(id);
    expect(logs).not.toBeNull();
    expect(logs!.startedAt).toBeGreaterThanOrEqual(before);
    expect(logs!.activeTool?.name).toBe("Bash");
    const row = () => mgr.getManifest().find((a) => a.id === id);
    expect(row()?.inFlightTurn?.startedAt).toBe(logs!.startedAt);

    await engine(mgr, fake, id, [toolResult("e1")]);
    expect(mgr.inFlightTurnForLogs(id)?.activeTool).toBeNull();
    await engine(mgr, fake, id, [turnEnd]);
    expect(mgr.inFlightTurnForLogs(id)).toBeNull();
    expect(row()?.inFlightTurn ?? null).toBeNull();
  });

  it("the restart record names the agent while the engine turn runs", async () => {
    const recordFile = join(
      STATE_ROOT,
      "engine-busy",
      `record-${process.pid}-${++records}.json`,
    );
    const { fake, mgr } = setup({ recordFile });
    const id = await spawnLive(mgr);
    const recorded = () =>
      existsSync(recordFile) &&
      Object.prototype.hasOwnProperty.call(
        JSON.parse(readFileSync(recordFile, "utf-8")),
        id,
      );
    // The owned wake turn's entry leaves after its clear delay.
    await waitUntil(() => !recorded(), "owned turn's record cleared", 4000);
    await engine(mgr, fake, id, [text("The render finished.")]);
    expect(recorded()).toBe(true);
  });
});

describe("the wait for the engine's turn after background work ends", () => {
  it("a message waits for the turn the engine starts, and goes at its end", async () => {
    const { fake, mgr } = setup();
    const id = await spawnLive(mgr);
    await backgroundEnds(mgr, fake, id);
    // The reply tells the sender it waits, though the desk is idle.
    expect(send(mgr, id, "msg-in-grace")).toBe(true);
    await settle();
    expect(sendsOf(fake, "msg-in-grace")).toBe(0);
    // The desk stays idle until the turn's first event.
    expect(queueIdle(mgr, id)).toBe(true);

    await engine(mgr, fake, id, [text("The render finished.")]);
    expect(stateOf(mgr, id)).toBe("thinking");
    await settle();
    expect(sendsOf(fake, "msg-in-grace")).toBe(0);
    await engine(mgr, fake, id, [turnEnd]);
    await waitUntil(() => sendsOf(fake, "msg-in-grace") === 1, "sent at end");
    await settle();
    expect(sendsOf(fake, "msg-in-grace")).toBe(1);
  });

  it("when no turn opens, the message goes when the grace ends", async () => {
    const { fake, mgr } = setup({ graceMs: 400 });
    const id = await spawnLive(mgr);
    await backgroundEnds(mgr, fake, id);
    send(mgr, id, "msg-grace-ends");
    await settle();
    expect(sendsOf(fake, "msg-grace-ends")).toBe(0);
    await waitUntil(
      () => sendsOf(fake, "msg-grace-ends") === 1,
      "sent at the deadline",
    );
  });

  it("an environment change in the grace does not release the process; the turn's end does", async () => {
    const { fake, mgr } = setup();
    const id = await spawnLive(mgr);
    const session = fake.sessionForAgent(id)!;
    await backgroundEnds(mgr, fake, id);
    mgr.envChanged([{ kind: "office" }]);
    await settle();
    expect(session.closed).toBe(false);
    await engine(mgr, fake, id, [toolCall("e1"), toolResult("e1")]);
    session.push(turnEnd);
    await waitUntil(() => dormant(mgr, id), "released at the turn's end");
  });

  it("on an engine without the flag, a message after background work goes at once", async () => {
    const { fake, mgr } = setup({}, false);
    const id = await spawnLive(mgr);
    await backgroundEnds(mgr, fake, id);
    expect(send(mgr, id, "msg-no-flag")).toBe(false);
    await waitUntil(() => sendsOf(fake, "msg-no-flag") === 1, "sent at once");
  });
});

describe("a turn the engine announces before its first output", () => {
  it("makes the agent busy at once, writes no log entry, and its end makes it wait again", async () => {
    const { fake, mgr } = setup();
    const id = await spawnLive(mgr);
    const entries = mgr.getAgentLogs(id).length;
    await engine(mgr, fake, id, [started]);
    expect(stateOf(mgr, id)).toBe("thinking");
    expect(mgr.inFlightTurnForLogs(id)).not.toBeNull();
    // The marker engine() pushes is the one new entry.
    expect(mgr.getAgentLogs(id).length).toBe(entries + 1);
    await engine(mgr, fake, id, [turnEnd]);
    expect(stateOf(mgr, id)).toBe("waiting_for_response");
  });

  it("a message after background work waits for its end, though the grace runs out before any output", async () => {
    const { fake, mgr } = setup({ graceMs: 200 });
    const id = await spawnLive(mgr);
    await backgroundEnds(mgr, fake, id);
    expect(send(mgr, id, "msg-before-output")).toBe(true);
    await engine(mgr, fake, id, [started]);
    await sleep(400);
    // The grace is over and the turn has no output yet: the message waits.
    expect(sendsOf(fake, "msg-before-output")).toBe(0);
    expect(stateOf(mgr, id)).toBe("thinking");
    await engine(mgr, fake, id, [text("The helper finished."), turnEnd]);
    await waitUntil(
      () => sendsOf(fake, "msg-before-output") === 1,
      "sent at the turn's end",
    );
    await settle();
    expect(sendsOf(fake, "msg-before-output")).toBe(1);
  });
});

describe("what a turn start resets, during a turn the engine runs on its own", () => {
  it("the failure record of an agent in error stays", async () => {
    const { fake, mgr } = setup();
    const id = await spawnLive(mgr);
    send(mgr, id, "fail broke");
    await waitUntil(() => stateOf(mgr, id) === "error", "error");
    const failure = () =>
      mgr.getAllAgents().find((a) => a.id === id)?.failure ?? null;
    const since = failure()?.since;
    expect(since).toBeDefined();

    await engine(mgr, fake, id, [text("The render finished.")]);
    expect(stateOf(mgr, id)).toBe("thinking");
    expect(failure()?.since).toBe(since);
    await engine(mgr, fake, id, [turnEnd]);
    expect(failure()?.since).toBe(since);
  });
});

describe("the turn a waiting message starts at the end of a turn the engine runs on its own", () => {
  // The end's idle transition starts the flush. The rest of the end's
  // handling (the live-turn clear, the unsaved delivery, the boundary claim)
  // belongs to the engine turn and must not touch the owned turn that the
  // flush started.
  it("keeps its own clock, so the reports name it", async () => {
    setTestManagedOfficeEnv({ CLAUDE_CONFIG_DIR: claudeHome() });
    // At the owned send, and once the engine turn's end was handled.
    const inFlightAtSend: boolean[] = [];
    let mgrRef: Manager | null = null;
    let idRef = "";
    const fake = new FakeBackend({
      engineTurns: true,
      session: {
        onSend: (t, _a, s) => {
          if (t.includes("msg-at-end") && mgrRef) {
            inFlightAtSend.push(mgrRef.inFlightTurnForLogs(idRef) !== null);
            return;
          }
          s.completeTurn({ text: "ok" });
        },
      },
    });
    const mgr = makeManager(fake);
    mgrRef = mgr;
    const id = await spawnLive(mgr);
    idRef = id;
    await engine(mgr, fake, id, [text("The render finished.")]);
    send(mgr, id, "msg-at-end");
    await settle();
    expect(sendsOf(fake, "msg-at-end")).toBe(0);
    await engine(mgr, fake, id, [turnEnd]);
    await waitUntil(() => inFlightAtSend.length === 1, "owned send");
    expect(stateOf(mgr, id)).toBe("thinking");
    const after = mgr.inFlightTurnForLogs(id);
    expect({ atSend: inFlightAtSend[0], after: after !== null }).toEqual({
      atSend: true,
      after: true,
    });
    // The owned turn's own end settles it.
    fake.sessionForAgent(id)!.completeTurn({ text: "done" });
    await waitUntil(() => queueIdle(mgr, id), "owned turn ended");
    expect(mgr.inFlightTurnForLogs(id)).toBeNull();
  });
});
