// A handoff closes the old process, and the background work that still runs
// in it ends (task bf027347). The handoff tells, it does not hold: the brief
// turn's prompt names each running task, so the brief can say what to start
// again; the member's chat and the fresh session's first prompt name each
// task the close ended. Every handoff path: the automatic one, a member's
// /handoff, an agent's own handoff call, and a setting change (engine,
// manager). A plain new conversation (/clear) stays silent.
//
// Seam: the DI manager (createAgentManager + FakeBackend), as in
// manual-handoff.test.ts. The fake session reports background work with a
// background_tasks event. Copy is not matched: the tests read the task
// labels, the catalog key of the member's line, and the wake-notice block's
// delimiter (a protocol of the prompt).

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { STATE_ROOT } from "../config.ts";
import { resetStateRoot } from "./temp-state.ts";
import { createAgentManager } from "../agent-manager.ts";
import { OfficeState } from "../../shared/office-state.ts";
import { translatorForLanguage } from "../i18n.ts";
import { FakeBackend, type FakeSession } from "./fake-backend.ts";
import { createMember } from "../users.ts";
import { autoHandoffBriefPrompt, handoffBriefPrompt } from "../auto-handoff.ts";
import type { ContextUsage } from "../backends/types.ts";
import type { EventHandler } from "../internal-types.ts";
import type {
  AgentInfo,
  BackgroundTask,
  LogEntry,
  ReportedBackgroundTask,
  RoomWire,
} from "../../shared/types.ts";

beforeEach(() => resetStateRoot(STATE_ROOT));
const activeFakes: FakeBackend[] = [];
afterEach(() => {
  for (const f of activeFakes) f.sessions.forEach((s) => s.close());
  activeFakes.length = 0;
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 3000;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(10);
  }
}

const en = translatorForLanguage("en");
const rooms: RoomWire[] = [
  { id: "room-a", name: "room-a", prompt: null, canCloseWhenEmpty: false },
];
const BRIEF = "BRIEF-TEXT: finish step 4, then report.";
const TASKS: ReportedBackgroundTask[] = [
  { id: "b1", kind: "command", label: "npm run dev -- --port 5177" },
  { id: "a1", kind: "agent", label: "Review the diff of slice 3" },
];
const LABELS = TASKS.map((t) => t.label);
const ENDED_KEY = "systemEntries.handoff.backgroundEnded";
const WAKE_BLOCK = "--- begin isomux: wake-notice ---";

// The brief prompts, as the sessions get them: the manual and automatic ones
// by their opening words, the setting one by the logs route it names.
const isManualBrief = (t: string) => t.includes("[handoff: the member asked");
const isAutoBrief = (t: string) =>
  t.includes("[automatic handoff: your context is at");
const isSettingBrief = (t: string) =>
  t.includes("/api/agents/") && t.includes("session=");
const isBrief = (t: string) =>
  isManualBrief(t) || isAutoBrief(t) || isSettingBrief(t);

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
}

function makeHarness(): Harness {
  const measure: Harness["measure"] = { now: null };
  const fake = new FakeBackend({
    session: {
      contextUsage: async () => measure.now,
      onSend: (text, _a, s) => {
        if (isBrief(text)) setTimeout(() => s.completeTurn({ text: BRIEF }), 0);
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
  });
  mgr.configureAgentTurnDeps();
  activeFakes.push(fake);
  return { mgr, fake, logs, measure };
}

async function spawn(
  h: Harness,
  opts: { autoHandoff?: boolean; agentType?: AgentInfo["agentType"] } = {},
): Promise<AgentInfo> {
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
    undefined,
    opts.agentType ?? "claude",
  );
  if (!info) throw new Error("spawn returned null");
  if (!opts.autoHandoff) await h.mgr.editAgent(info.id, { autoHandoff: false });
  return info;
}

const texts = (s: FakeSession | undefined) =>
  (s?.sent ?? []).map((m) => m.text);
const stateOf = (h: Harness, id: string) => h.mgr.getAgent(id)?.state;

// One finished member turn, then background work the session still runs.
async function turnWithWork(
  h: Harness,
  id: string,
  work: boolean,
  usage: ContextUsage | null = null,
): Promise<FakeSession> {
  void h.mgr.sendMessage(id, "work");
  await waitUntil(
    () =>
      stateOf(h, id) === "thinking" &&
      texts(h.fake.sessionForAgent(id)).length > 0,
    "work turn running",
  );
  const s = h.fake.sessionForAgent(id)!;
  h.measure.now = usage;
  s.completeTurn({ text: "done" });
  await waitUntil(
    () =>
      stateOf(h, id) === "waiting_for_response" &&
      (usage === null ||
        h.mgr.getAgent(id)?.contextUsage?.totalTokens === usage.totalTokens),
    "at rest after the turn",
  );
  if (work) {
    s.push({ kind: "background_tasks", tasks: TASKS });
    await waitUntil(
      () => (h.mgr.getAgent(id)?.backgroundTasks?.length ?? 0) === 2,
      "background work listed",
    );
  }
  return s;
}

// The session that opens after `old` and has had its first prompt.
async function nextSession(
  h: Harness,
  id: string,
  old: FakeSession,
): Promise<FakeSession> {
  await waitUntil(() => {
    const cur = h.fake.sessionForAgent(id);
    return !!cur && cur !== old && cur.sent.length > 0;
  }, "next session received its first prompt");
  return h.fake.sessionForAgent(id)!;
}

// The member's system entries that name the ended work.
const endedEntries = (h: Harness) =>
  h.logs.filter(
    (e) =>
      e.kind === "system" &&
      (e.message ?? []).some(
        (p) => typeof p === "object" && "key" in p && p.key === ENDED_KEY,
      ),
  );
const hasAll = (text: string) => LABELS.every((l) => text.includes(l));
const wakeBlock = (text: string) => {
  const at = text.indexOf(WAKE_BLOCK);
  return at < 0 ? null : text.slice(at);
};

// The member and the fresh session were told: one system entry names every
// task (with `line` before it in the same entry, when given), and the first
// prompt of `first` carries a wake-notice block that names every task.
function expectTold(h: Harness, first: FakeSession, line?: string) {
  const entries = endedEntries(h);
  expect(entries).toHaveLength(1);
  expect(hasAll(entries[0].content)).toBe(true);
  if (line !== undefined) {
    const at = entries[0].content.indexOf(line);
    expect(at).toBe(0);
  }
  const block = wakeBlock(first.sent[0].text);
  expect(block).not.toBeNull();
  expect(hasAll(block!)).toBe(true);
}

function expectSilent(h: Harness, first: FakeSession) {
  expect(endedEntries(h)).toEqual([]);
  expect(wakeBlock(first.sent[0].text)).toBeNull();
}

describe("the brief prompts name the running work", () => {
  const running = TASKS.map((t) => ({
    ...t,
    startedAt: 1,
  })) as BackgroundTask[];
  const sample = { totalTokens: 160_000, percentage: 80 };

  it("both prompts name every running task, and add nothing when none runs", () => {
    expect(hasAll(handoffBriefPrompt(undefined, running))).toBe(true);
    expect(hasAll(handoffBriefPrompt("keep the migration", running))).toBe(
      true,
    );
    expect(hasAll(autoHandoffBriefPrompt(sample, running))).toBe(true);
    // No work: the prompt is the one a handoff without work sends.
    expect(handoffBriefPrompt(undefined, [])).toBe(handoffBriefPrompt());
    expect(handoffBriefPrompt("n", [])).toBe(handoffBriefPrompt("n"));
    expect(autoHandoffBriefPrompt(sample, [])).toBe(
      autoHandoffBriefPrompt(sample),
    );
  });
});

describe("a handoff names the background work it ends", () => {
  for (const agentType of ["claude", "codex", "opencode"] as const)
    it(`${agentType}: a member's /handoff`, async () => {
      const h = makeHarness();
      const info = await spawn(h, { agentType });
      const old = await turnWithWork(h, info.id, true);
      void h.mgr.sendMessage(info.id, "/handoff");
      const fresh = await nextSession(h, info.id, old);
      // The brief turn knew what the handoff ends.
      const briefs = texts(old).filter(isManualBrief);
      expect(briefs).toHaveLength(1);
      expect(hasAll(briefs[0])).toBe(true);
      expectTold(h, fresh, en.t("systemEntries.handedOff"));
    });

  it("a member's /handoff with no background work says nothing of it", async () => {
    const h = makeHarness();
    const info = await spawn(h);
    const old = await turnWithWork(h, info.id, false);
    void h.mgr.sendMessage(info.id, "/handoff");
    const fresh = await nextSession(h, info.id, old);
    expectSilent(h, fresh);
  });

  it("the automatic handoff", async () => {
    const h = makeHarness();
    const info = await spawn(h, { autoHandoff: true });
    // Above the trigger: the automatic handoff arms and runs at the next
    // message.
    const old = await turnWithWork(h, info.id, true, ctx(190_000, 200_000));
    void h.mgr.sendMessage(info.id, "next");
    const fresh = await nextSession(h, info.id, old);
    const briefs = texts(old).filter(isAutoBrief);
    expect(briefs).toHaveLength(1);
    expect(hasAll(briefs[0])).toBe(true);
    expectTold(h, fresh);
  });

  it("an agent's own handoff call", async () => {
    const h = makeHarness();
    const info = await spawn(h);
    const old = await turnWithWork(h, info.id, true);
    const r = await h.mgr.handoff(info.id, BRIEF);
    expect(r.ok).toBe(true);
    const fresh = await nextSession(h, info.id, old);
    expect(fresh.sent[0].text).toContain(BRIEF);
    expectTold(h, fresh, en.t("systemEntries.handedOff"));
  });

  // The change closes the process at once; the brief turn runs in the new
  // conversation, and a second reset opens the fresh session. The member's
  // line must still be in the chat once the fresh session is open.
  for (const change of ["engine", "manager"] as const)
    it(`a setting change (${change}): the brief turn is told, and the line survives the second reset`, async () => {
      const h = makeHarness();
      const info = await spawn(h);
      const old = await turnWithWork(h, info.id, true);
      if (change === "engine")
        await h.mgr.editAgent(info.id, { agentType: "codex" });
      else {
        const blake = createMember("Blake", { role: "member" });
        if (!blake.ok) throw new Error("member");
        await h.mgr.setManager(info.id, blake.user.id, "Blake", "Owner");
      }
      const briefTurn = await nextSession(h, info.id, old);
      expect(isSettingBrief(briefTurn.sent[0].text)).toBe(true);
      const block = wakeBlock(briefTurn.sent[0].text);
      expect(block).not.toBeNull();
      expect(hasAll(block!)).toBe(true);
      const fresh = await nextSession(h, info.id, briefTurn);
      expect(fresh.sent[0].text).toContain(BRIEF);
      // The chat the member sees now.
      const chat = h.mgr
        .getAgentLogs(info.id)
        .filter((e) => e.kind === "system")
        .map((e) => e.content);
      expect(chat.filter(hasAll)).toHaveLength(1);
    });

  it("a plain new conversation (/clear) says nothing of the work", async () => {
    const h = makeHarness();
    const info = await spawn(h);
    const old = await turnWithWork(h, info.id, true);
    await h.mgr.newConversation(info.id);
    void h.mgr.sendMessage(info.id, "hello again");
    const fresh = await nextSession(h, info.id, old);
    expectSilent(h, fresh);
  });
});
