// A handoff does not close the old process while a turn the engine runs on
// its own is open or due (task 563d9f4d). The brief turn has ended, so the
// engine may start such a turn before the close: background work that ends
// while the handoff waits on the member usage cap's read, or, on an engine
// that reports a background end of an owned turn in a turn of its own after
// it (Claude), background work that ended during the brief turn. The
// handoff then waits for that turn and writes a new brief after it, with no
// failure line. Seam: the DI manager (createAgentManager + FakeBackend), as
// in auto-handoff.test.ts.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { join } from "path";
import { STATE_ROOT } from "../config.ts";
import { resetStateRoot } from "./temp-state.ts";
import { createAgentManager } from "../agent-manager.ts";
import { OfficeState } from "../../shared/office-state.ts";
import { createMember, getUserByName } from "../users.ts";
import { FakeBackend, type FakeSession } from "./fake-backend.ts";
import { handoffBriefPrompt } from "../auto-handoff.ts";
import {
  createMemberUsageCap,
  setMemberUsageCapForTests,
} from "../member-usage-cap.ts";
import { WEEK_MS } from "../office-usage.ts";
import {
  clearTestManagedOfficeEnv,
  setTestManagedOfficeEnv,
} from "./managed-office-env.ts";
import type { ContextUsage, NormalizedEvent } from "../backends/types.ts";
import type { EventHandler } from "../internal-types.ts";
import type { AgentInfo, LogEntry, RoomWire } from "../../shared/types.ts";
import { settle } from "./settle.ts";

beforeEach(() => {
  resetStateRoot(STATE_ROOT);
});

const activeFakes: FakeBackend[] = [];
afterEach(() => {
  for (const f of activeFakes) f.sessions.forEach((s) => s.close());
  activeFakes.length = 0;
  clearTestManagedOfficeEnv();
  setMemberUsageCapForTests(null);
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 3000;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(2);
  }
}

const rooms: RoomWire[] = [
  { id: "room-a", name: "room-a", prompt: null, canCloseWhenEmpty: false },
];
const BRIEF = "BRIEF-TEXT: finish step 4, then report.";
const NEXT = "NEXT-MESSAGE";
const isAutoBrief = (text: string) =>
  text.includes("[automatic handoff: your context is at");
const isManualBrief = (text: string) => text.includes(handoffBriefPrompt());
const isBrief = (text: string) => isAutoBrief(text) || isManualBrief(text);

function ctx(totalTokens: number, maxTokens: number): ContextUsage {
  return {
    model: "fake-model",
    totalTokens,
    maxTokens,
    percentage: (totalTokens / maxTokens) * 100,
  };
}

interface Harness {
  mgr: ReturnType<typeof createAgentManager>;
  fake: FakeBackend;
  logs: LogEntry[];
  measure: { now: ContextUsage | null };
  // How the fake session answers the brief prompt number `n` (1-based).
  brief: { answer: (s: FakeSession, n: number) => void };
}

function makeHarness(opts: {
  // Backend.inTurnBackgroundEndGetsOwnTurn (Claude sets it, OpenCode not).
  ownTurnAfter: boolean;
  graceMs: number;
}): Harness {
  const measure: Harness["measure"] = { now: null };
  const brief: Harness["brief"] = {
    answer: (s) => s.completeTurn({ text: BRIEF }),
  };
  let briefs = 0;
  const fake = new FakeBackend({
    engineTurns: true,
    inTurnBackgroundEndGetsOwnTurn: opts.ownTurnAfter,
    session: {
      contextUsage: async () => measure.now,
      onSend: (text, _a, s) => {
        if (!isBrief(text)) return;
        const n = ++briefs;
        setTimeout(() => brief.answer(s, n), 0);
      },
    },
  });
  const logs: LogEntry[] = [];
  const sink: EventHandler = (e) => {
    const ev = e as { type?: string; entry?: LogEntry };
    if (ev.type === "log_entry" && ev.entry) logs.push(ev.entry);
  };
  const mgr = createAgentManager({
    resolveBackend: () => fake,
    officeState: new OfficeState({ rooms }),
    initialRooms: [],
    eventSink: sink,
    engineTurnGraceMs: opts.graceMs,
  });
  mgr.configureAgentTurnDeps();
  activeFakes.push(fake);
  return { mgr, fake, logs, measure, brief };
}

// The member usage cap on the office account, with a read the test can hold
// open: after hold(), the next read waits until release().
function capWithHeldRead(): {
  hold: () => void;
  held: () => boolean;
  release: () => void;
} {
  const claudeHome = join(STATE_ROOT, "claude-home");
  setTestManagedOfficeEnv({ CLAUDE_CONFIG_DIR: claudeHome });
  const gate: { hold: boolean; release: (() => void) | null } = {
    hold: false,
    release: null,
  };
  setMemberUsageCapForTests(
    createMemberUsageCap({
      reader: {
        async read() {
          if (gate.hold) {
            gate.hold = false;
            await new Promise<void>((res) => {
              gate.release = res;
            });
          }
          return {
            kind: "weekly",
            usedPercent: 1,
            resetsAtMs: Date.now() + WEEK_MS / 2,
            observedAtMs: Date.now(),
          };
        },
        invalidate() {},
        close() {},
      },
      officeDir: () => claudeHome,
      load: () => true,
    }),
  );
  return {
    hold: () => {
      gate.hold = true;
    },
    held: () => gate.release !== null,
    release: () => gate.release!(),
  };
}

// An agent whose manager the cap covers (a member).
async function spawn(
  h: Harness,
  agentType: AgentInfo["agentType"],
): Promise<string> {
  const name = "Cap Member";
  const userId =
    getUserByName(name)?.id ??
    (() => {
      const created = createMember(name, { role: "member" });
      if (!created.ok) throw new Error(created.error);
      return created.user.id;
    })();
  const info = await h.mgr.spawn(
    "Receiver",
    STATE_ROOT,
    "default",
    undefined,
    undefined,
    "room-a",
    undefined,
    undefined,
    undefined,
    name,
    agentType,
    undefined,
    userId,
  );
  if (!info) throw new Error("spawn returned null");
  return info.id;
}

const stateOf = (h: Harness, id: string) => h.mgr.getAgent(id)?.state;
const texts = (s: FakeSession | undefined) =>
  (s?.sent ?? []).map((m) => m.text);
const briefCount = (s: FakeSession) => texts(s).filter(isBrief).length;
const queueIdle = (h: Harness, id: string) => {
  const s = stateOf(h, id);
  return s === "idle" || s === "waiting_for_response";
};
// No failed attempt: no system line of the handoff families says it failed,
// retries or backs off.
function expectNoFailureLine(h: Harness): void {
  const keys = h.logs
    .filter((e) => e.kind === "system")
    .flatMap((e) => e.message ?? [])
    .flatMap((p) => (typeof p === "object" && "key" in p ? [p.key] : []));
  expect(
    keys.filter(
      (k) =>
        /^systemEntries\.(autoHandoff|handoff|settingHandoff)\./.test(k) &&
        /(failed|retry|backoff)/i.test(k),
    ),
  ).toEqual([]);
}

// A crossing turn at 95% arms the automatic handoff; the next message starts
// the brief turn.
async function armAndSendNext(h: Harness, id: string): Promise<FakeSession> {
  void h.mgr.sendMessage(id, "work");
  await waitUntil(
    () => stateOf(h, id) === "thinking" && !!h.fake.sessionForAgent(id),
    "work turn running",
  );
  const old = h.fake.sessionForAgent(id)!;
  h.measure.now = ctx(190_000, 200_000);
  old.completeTurn({ text: "done" });
  await waitUntil(
    () =>
      stateOf(h, id) === "waiting_for_response" &&
      h.mgr.getAgent(id)?.contextUsage?.totalTokens === 190_000,
    "at rest with the crossing sample committed",
  );
  void h.mgr.sendMessage(id, NEXT);
  return old;
}

// Pushes events with no owned turn, then waits until the manager processed
// them: a system_text marker (not turn activity) comes after them.
let markers = 0;
async function engine(
  h: Harness,
  id: string,
  s: FakeSession,
  events: NormalizedEvent[],
): Promise<void> {
  const marker = `engine-marker-${++markers}`;
  s.pushAll([...events, { kind: "system_text", text: marker }]);
  await waitUntil(
    () =>
      h.mgr
        .getAgentLogs(id)
        .some((e) => String(e.content ?? "").includes(marker)),
    "engine events processed",
  );
}

const toolCall: NormalizedEvent = {
  kind: "tool_call",
  toolUseId: "eng-1",
  name: "Bash",
  input: { command: "ffmpeg -i in.mp4 out.mp4" },
};
const toolResult: NormalizedEvent = {
  kind: "tool_result",
  toolUseId: "eng-1",
  content: "done",
};
// Claude marks the end of a turn it started itself.
const turnEnd: NormalizedEvent = {
  kind: "turn_completed",
  status: "completed",
  engineInput: true,
};
const bgRuns: NormalizedEvent = {
  kind: "background_tasks",
  tasks: [{ id: "b1", kind: "command", label: "render" }],
};
const bgEnds: NormalizedEvent = { kind: "background_tasks", tasks: [] };

// The fresh session, once it has its first prompt.
async function freshSession(
  h: Harness,
  id: string,
  old: FakeSession,
): Promise<FakeSession> {
  await waitUntil(() => {
    const cur = h.fake.sessionForAgent(id);
    return !!cur && cur !== old && cur.sent.length > 0;
  }, "fresh session received its first prompt");
  return h.fake.sessionForAgent(id)!;
}

function expectInOrder(text: string, needles: string[]) {
  const at = needles.map((n) => text.indexOf(n));
  for (const i of at) expect(i).toBeGreaterThanOrEqual(0);
  expect([...at].sort((x, y) => x - y)).toEqual(at);
}

describe("an engine turn after the brief turn, while the handoff reads the usage cap", () => {
  it("one that opened holds the close until its end, and a second brief turn hands off", async () => {
    const cap = capWithHeldRead();
    const h = makeHarness({ ownTurnAfter: true, graceMs: 30_000 });
    h.brief.answer = (s, n) => {
      if (n === 1) cap.hold();
      s.completeTurn({ text: BRIEF });
    };
    const id = await spawn(h, "claude");
    const old = await armAndSendNext(h, id);
    await waitUntil(cap.held, "the handoff waits on the cap's read");
    expect(briefCount(old)).toBe(1);

    await engine(h, id, old, [toolCall]);
    // The condition under test: a tool call open when the read returns.
    expect(stateOf(h, id)).toBe("tool_executing");
    cap.release();
    await settle();
    expect(old.closed).toBe(false);
    expect(h.fake.sessions).toHaveLength(1);
    expect(stateOf(h, id)).toBe("tool_executing");
    expect(texts(old).some((t) => t.includes(NEXT))).toBe(false);
    expectNoFailureLine(h);

    // No marker: the handoff that follows the end wipes the old chat.
    old.pushAll([toolResult, turnEnd]);
    const fresh = await freshSession(h, id, old);
    expect(briefCount(old)).toBe(2);
    expect(old.closed).toBe(true);
    expectInOrder(fresh.sent[0].text, [BRIEF, NEXT]);
    expectNoFailureLine(h);
  });

  it("background work that ends in it makes the handoff wait for the engine's turn; with none, a second brief turn hands off after the grace", async () => {
    const cap = capWithHeldRead();
    const h = makeHarness({ ownTurnAfter: true, graceMs: 800 });
    h.brief.answer = (s, n) => {
      if (n === 1) cap.hold();
      s.completeTurn({ text: BRIEF });
    };
    const id = await spawn(h, "claude");
    const old = await armAndSendNext(h, id);
    await waitUntil(cap.held, "the handoff waits on the cap's read");

    old.push(bgRuns);
    await waitUntil(
      () => (h.mgr.getAgent(id)?.backgroundTasks?.length ?? 0) === 1,
      "background work runs",
    );
    old.push(bgEnds);
    await waitUntil(
      () => (h.mgr.getAgent(id)?.backgroundTasks ?? null) === null,
      "background work ended",
    );
    // The condition under test: the end came with no owned turn and no
    // engine turn open, so the engine's turn is due, not running.
    expect(queueIdle(h, id)).toBe(true);
    expect(h.mgr.inFlightTurnForLogs(id)).toBeNull();
    cap.release();
    await settle();
    expect(old.closed).toBe(false);
    expect(h.fake.sessions).toHaveLength(1);
    expect(briefCount(old)).toBe(1);
    expectNoFailureLine(h);

    // No engine turn opens: the grace ends and the handoff goes.
    const fresh = await freshSession(h, id, old);
    expect(briefCount(old)).toBe(2);
    expectInOrder(fresh.sent[0].text, [BRIEF, NEXT]);
    expectNoFailureLine(h);
  });
});

describe("background work that ends during the brief turn", () => {
  // The brief turn's own background end, then its completion.
  const briefWithBackgroundEnd = (s: FakeSession, n: number) => {
    if (n === 1) s.pushAll([bgRuns, bgEnds]);
    s.completeTurn({ text: BRIEF });
  };

  it("Claude: the handoff waits for the turn the engine starts after it, then a second brief turn hands off", async () => {
    const h = makeHarness({ ownTurnAfter: true, graceMs: 30_000 });
    h.brief.answer = briefWithBackgroundEnd;
    const id = await spawn(h, "claude");
    const old = await armAndSendNext(h, id);
    await waitUntil(
      () => briefCount(old) === 1 && (queueIdle(h, id) || old.closed),
      "brief turn ended",
    );
    // The condition under test: the end came inside the brief turn.
    expect(h.mgr.getAgent(id)?.backgroundTasks ?? null).toBeNull();
    await settle();
    expect(old.closed).toBe(false);
    expect(h.fake.sessions).toHaveLength(1);
    expectNoFailureLine(h);

    await engine(h, id, old, [
      { kind: "assistant_text", text: "The render finished." },
      toolCall,
    ]);
    expect(stateOf(h, id)).toBe("tool_executing");
    await settle();
    expect(old.closed).toBe(false);
    // No marker: the handoff that follows the end wipes the old chat.
    old.pushAll([toolResult, turnEnd]);
    const fresh = await freshSession(h, id, old);
    expect(briefCount(old)).toBe(2);
    expectInOrder(fresh.sent[0].text, [BRIEF, NEXT]);
    expectNoFailureLine(h);
    // The fresh chat carries the work turn's reply, taken as the first brief
    // turn started (task d45313eb): the second brief turn takes none.
    expect(
      h.mgr
        .getAgentLogs(id)
        .filter((e) => e.kind === "system" && e.metadata?.carriedReply === true)
        .map((e) => e.content),
    ).toEqual(["done"]);
  });

  it("Claude: when no turn follows, a second brief turn hands off after the grace", async () => {
    const h = makeHarness({ ownTurnAfter: true, graceMs: 800 });
    h.brief.answer = briefWithBackgroundEnd;
    const id = await spawn(h, "claude");
    const old = await armAndSendNext(h, id);
    await waitUntil(
      () => briefCount(old) === 1 && (queueIdle(h, id) || old.closed),
      "brief turn ended",
    );
    await settle();
    expect(old.closed).toBe(false);
    const fresh = await freshSession(h, id, old);
    expect(briefCount(old)).toBe(2);
    expectInOrder(fresh.sent[0].text, [BRIEF, NEXT]);
    expectNoFailureLine(h);
  });

  it("OpenCode (takes the end inside the turn): the handoff goes at once, with one brief turn", async () => {
    const h = makeHarness({ ownTurnAfter: false, graceMs: 30_000 });
    h.brief.answer = briefWithBackgroundEnd;
    const id = await spawn(h, "opencode");
    const old = await armAndSendNext(h, id);
    const fresh = await freshSession(h, id, old);
    expect(briefCount(old)).toBe(1);
    expectInOrder(fresh.sent[0].text, [BRIEF, NEXT]);
  });

  it("a member's /handoff waits the same way, and its second brief turn starts with no message queued", async () => {
    const h = makeHarness({ ownTurnAfter: true, graceMs: 30_000 });
    h.brief.answer = briefWithBackgroundEnd;
    const id = await spawn(h, "claude");
    void h.mgr.sendMessage(id, "work");
    await waitUntil(
      () => stateOf(h, id) === "thinking" && !!h.fake.sessionForAgent(id),
      "work turn running",
    );
    const old = h.fake.sessionForAgent(id)!;
    old.completeTurn({ text: "done" });
    await waitUntil(() => queueIdle(h, id), "at rest");
    void h.mgr.sendMessage(id, "/handoff");
    await waitUntil(
      () =>
        texts(old).filter(isManualBrief).length === 1 &&
        (queueIdle(h, id) || old.closed),
      "brief turn ended",
    );
    await settle();
    expect(old.closed).toBe(false);
    expect(h.fake.sessions).toHaveLength(1);
    expectNoFailureLine(h);

    await engine(h, id, old, [toolCall]);
    expect(stateOf(h, id)).toBe("tool_executing");
    // No marker: the handoff that follows the end wipes the old chat.
    old.pushAll([toolResult, turnEnd]);
    const fresh = await freshSession(h, id, old);
    expect(texts(old).filter(isManualBrief)).toHaveLength(2);
    expect(fresh.sent[0].text).toContain(BRIEF);
    expectNoFailureLine(h);
  });
});

// Task ed291ac9: a resumed process ends the cut turn, or a turn about
// background work ends, after the brief prompt went out. The end is not the
// brief turn's. MUTANT: the marked end ends the owned turn (no brief: a retry
// line, and no fresh session).
it("an end of the engine's own input during the brief turn: the brief that follows hands off, with one brief turn", async () => {
  const h = makeHarness({ ownTurnAfter: true, graceMs: 30_000 });
  h.brief.answer = (s) => {
    s.push(turnEnd);
    s.completeTurn({ text: BRIEF });
  };
  const id = await spawn(h, "claude");
  const old = await armAndSendNext(h, id);
  const fresh = await freshSession(h, id, old);
  expect(briefCount(old)).toBe(1);
  expectInOrder(fresh.sent[0].text, [BRIEF, NEXT]);
  expectNoFailureLine(h);
});
