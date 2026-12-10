// A handoff carries the last reply into the fresh chat (task d45313eb): the
// trailing replies of the latest turn open the fresh chat as one system entry
// (metadata.carriedReply), above the handoff's line, and the fresh session's
// first prompt quotes them once. Per kind: automatic, a member's /handoff
// (idle and busy), the agent route (busy and idle), a setting change (its two
// resets, and a change that cuts a turn). /clear and a new conversation
// carry nothing. The log readers do not give the entry as the fresh
// session's own.
//
// Seam: the DI manager (createAgentManager + FakeBackend), as in
// manual-handoff.test.ts. Copy is never matched: the carried entry is found by
// its metadata, the fresh line by its catalog key, the prompt block by its
// `isomux:` delimiter (a protocol value).

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { randomUUID } from "crypto";
import { join } from "path";
import { STATE_ROOT } from "../config.ts";
import { resetStateRoot } from "./temp-state.ts";
import { recordGoneSender } from "./gone-sender.ts";
import { createAgentManager } from "../agent-manager.ts";
import { OfficeState } from "../../shared/office-state.ts";
import { FakeBackend, type FakeSession } from "./fake-backend.ts";
import { createMember } from "../users.ts";
import { fileLogSource } from "../log-source.ts";
import {
  parseLogQuery,
  retrieveSession,
  searchLogs,
  type LogQuery,
} from "../log-search.ts";
import type { ContextUsage } from "../backends/types.ts";
import type { EventHandler } from "../internal-types.ts";
import type { AgentInfo, LogEntry, RoomWire } from "../../shared/types.ts";

beforeEach(() => {
  resetStateRoot(STATE_ROOT);
  recordGoneSender("agent-sender");
});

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

const rooms: RoomWire[] = [
  { id: "room-a", name: "room-a", prompt: null, canCloseWhenEmpty: false },
];
// Every member message here ends in -MSG and every fresh first prompt holds
// BRIEF, so a prompt with neither is a brief prompt (any kind).
const MSG = "-MSG";
const BRIEF = "BRIEF-TEXT: finish step 4.";
const EARLY = "EARLY-TEXT before the tool";
const R1 = "REPLY-ONE: the plan has three steps.";
const R2 = "REPLY-TWO: step two needs a review.";
const REPLY = `${R1}\n\n${R2}`;
const BEGIN = "--- begin isomux: last-reply ---";
const END = "--- end isomux: last-reply ---";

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
  measure: { now: ContextUsage | null };
  // How a session answers a brief prompt. Default: completes with BRIEF.
  brief: { answer: (s: FakeSession) => void };
}

function makeHarness(): Harness {
  const measure: Harness["measure"] = { now: null };
  const brief: Harness["brief"] = {
    answer: (s) => s.completeTurn({ text: BRIEF }),
  };
  const fake = new FakeBackend({
    session: {
      abortInPlace: false,
      contextUsage: async () => measure.now,
      onSend: (text, _a, s) => {
        if (!text.includes(MSG) && !text.includes(BRIEF))
          setTimeout(() => brief.answer(s), 0);
      },
    },
    newSessionId: () => randomUUID(),
  });
  const sink: EventHandler = () => {};
  const mgr = createAgentManager({
    resolveBackend: () => fake,
    officeState: new OfficeState({ rooms }),
    initialRooms: [],
    eventSink: sink,
  });
  mgr.configureAgentTurnDeps();
  activeFakes.push(fake);
  return { mgr, fake, measure, brief };
}

async function spawn(
  h: Harness,
  autoHandoff = false,
  agentType: AgentInfo["agentType"] = "claude",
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
    agentType,
  );
  if (!info) throw new Error("spawn returned null");
  // On by default; off unless a test asks, so no automatic attempt starts.
  if (!autoHandoff) {
    await h.mgr.editAgent(info.id, { autoHandoff: false });
    expect(h.mgr.getAgent(info.id)?.autoHandoff).toBe(false);
  }
  return info;
}

const stateOf = (h: Harness, id: string) => h.mgr.getAgent(id)?.state;
const texts = (s: FakeSession | undefined) =>
  (s?.sent ?? []).map((m) => m.text);
const sent = (s: FakeSession | undefined, needle: string) =>
  texts(s).some((t) => t.includes(needle));
const chat = (h: Harness, id: string) => h.mgr.getAgentLogs(id);
const chatHas = (h: Harness, id: string, content: string) =>
  chat(h, id).some((e) => e.content === content);
const isCarried = (e: LogEntry) =>
  e.kind === "system" && e.metadata?.carriedReply === true;
const keysOf = (e: LogEntry) =>
  (e.message ?? []).flatMap((p) =>
    typeof p === "object" && "key" in p ? [p.key] : [],
  );
// The fresh chat's handoff line: the manual one or the automatic one.
const isFreshLine = (e: LogEntry) =>
  e.kind === "system" &&
  keysOf(e).some(
    (k) =>
      k === "systemEntries.handedOff" ||
      k.startsWith("systemEntries.autoHandoff.done"),
  );

// The block the fresh session's prompt quotes, or null.
function lastReplyBlock(text: string): string | null {
  const at = text.indexOf(BEGIN);
  if (at === -1) return null;
  const end = text.indexOf(END, at);
  expect(end).toBeGreaterThan(at);
  return text.slice(at + BEGIN.length, end);
}

// The fresh chat opens with the carried reply, then the handoff's line; the
// reply is there once.
function expectFreshChatCarries(h: Harness, id: string, reply: string) {
  const entries = chat(h, id);
  expect(entries.filter(isCarried)).toHaveLength(1);
  expect(isCarried(entries[0])).toBe(true);
  expect(entries[0].content).toBe(reply);
  const line = entries.findIndex(isFreshLine);
  expect(line).toBeGreaterThan(0);
}

// The handoff happened (the fresh line is in the chat) and carried nothing.
function expectFreshChatCarriesNothing(h: Harness, id: string) {
  const entries = chat(h, id);
  expect(entries.some(isFreshLine)).toBe(true);
  expect(entries.some(isCarried)).toBe(false);
}

// A member turn with EARLY, a tool step, then the two replies; the turn
// ends unless `end` is false. Returns its session.
async function replyTurn(
  h: Harness,
  id: string,
  opts: { end?: boolean } = {},
): Promise<FakeSession> {
  void h.mgr.sendMessage(id, `work${MSG}`);
  await waitUntil(
    () =>
      stateOf(h, id) === "thinking" &&
      sent(h.fake.sessionForAgent(id), `work${MSG}`),
    "member turn running",
  );
  const s = h.fake.sessionForAgent(id)!;
  s.push({ kind: "assistant_text", text: EARLY });
  s.push({ kind: "tool_call", toolUseId: "t-early", name: "Bash", input: {} });
  s.push({ kind: "tool_result", toolUseId: "t-early", content: "ok" });
  s.push({ kind: "assistant_text", text: R1 });
  s.push({ kind: "assistant_text", text: R2 });
  await waitUntil(() => chatHas(h, id, R2), "replies in the chat");
  if (opts.end ?? true) {
    s.completeTurn();
    await waitUntil(
      () => stateOf(h, id) === "waiting_for_response",
      "at rest after the turn",
    );
  }
  return s;
}

// A tool call that runs until the session closes.
async function runningTool(h: Harness, id: string, s: FakeSession) {
  s.push({
    kind: "tool_call",
    toolUseId: `t-${randomUUID()}`,
    name: "Bash",
    input: { command: "curl -X POST .../handoff" },
  });
  await waitUntil(
    () => stateOf(h, id) === "tool_executing",
    "tool call in flight",
  );
}

// The session opened on the brief (its first prompt holds BRIEF).
async function freshSession(h: Harness, id: string): Promise<FakeSession> {
  const opened = () =>
    h.fake.sessions.find(
      (s) => s.opts.agentId === id && s.sent.length > 0 && sent(s, BRIEF),
    );
  await waitUntil(() => !!opened(), "a session opened on the brief");
  return opened()!;
}

describe("the fresh chat opens with the last reply, and the fresh session's first prompt quotes it", () => {
  it("automatic handoff: carried once, and only in the first prompt", async () => {
    const h = makeHarness();
    const info = await spawn(h, true);
    h.measure.now = ctx(190_000, 200_000);
    const old = await replyTurn(h, info.id);
    await waitUntil(
      () => h.mgr.getAgent(info.id)?.contextUsage?.totalTokens === 190_000,
      "the turn's sample committed",
    );
    h.measure.now = null;
    void h.mgr.sendMessage(info.id, `NEXT${MSG}`);
    const fresh = await freshSession(h, info.id);
    expect(fresh).not.toBe(old);

    expectFreshChatCarries(h, info.id, REPLY);
    const first = fresh.sent[0].text;
    expect(lastReplyBlock(first)).toContain(REPLY);
    expect(lastReplyBlock(first)).not.toContain(EARLY);
    // The block is in the envelope, ahead of the brief and the message.
    expect(first.indexOf(END)).toBeLessThan(first.indexOf(BRIEF));
    expect(first.indexOf(BRIEF)).toBeLessThan(first.indexOf(`NEXT${MSG}`));

    // One shot: the next prompt has no block.
    fresh.completeTurn({ text: "ok" });
    await waitUntil(
      () => stateOf(h, info.id) === "waiting_for_response",
      "fresh turn done",
    );
    void h.mgr.sendMessage(info.id, `AGAIN${MSG}`);
    await waitUntil(() => sent(fresh, `AGAIN${MSG}`), "second prompt sent");
    const again = texts(fresh).find((t) => t.includes(`AGAIN${MSG}`))!;
    expect(lastReplyBlock(again)).toBeNull();
  });

  for (const agentType of ["claude", "codex", "opencode"] as const) {
    it(`${agentType}: /handoff on an idle agent: the member's echo does not hide the reply`, async () => {
      const h = makeHarness();
      const info = await spawn(h, false, agentType);
      await replyTurn(h, info.id);
      void h.mgr.sendMessage(info.id, "/handoff");
      const fresh = await freshSession(h, info.id);
      expectFreshChatCarries(h, info.id, REPLY);
      expect(lastReplyBlock(fresh.sent[0].text)).toContain(REPLY);
    });
  }

  it("/handoff on a busy agent: the turn's replies around the echo, after its last tool step", async () => {
    const h = makeHarness();
    const info = await spawn(h);
    const s = await replyTurn(h, info.id, { end: false });
    void h.mgr.sendMessage(info.id, "/handoff");
    await waitUntil(
      () =>
        chat(h, info.id).some(
          (e) => e.kind === "user_message" && e.content === "/handoff",
        ),
      "the echo in the chat",
    );
    const R3 = "REPLY-THREE: written after the /handoff.";
    s.push({ kind: "assistant_text", text: R3 });
    s.completeTurn();
    await freshSession(h, info.id);
    expectFreshChatCarries(h, info.id, `${REPLY}\n\n${R3}`);
  });

  it("agent route, from the agent's own tool call: the reply above the call", async () => {
    const h = makeHarness();
    const info = await spawn(h);
    const s = await replyTurn(h, info.id, { end: false });
    await runningTool(h, info.id, s);
    const r = await h.mgr.handoff(info.id, BRIEF);
    expect(r).toMatchObject({ ok: true });
    const fresh = await freshSession(h, info.id);
    expectFreshChatCarries(h, info.id, REPLY);
    const first = fresh.sent[0].text;
    expect(lastReplyBlock(first)).toContain(REPLY);
    expect(first.indexOf(END)).toBeLessThan(first.indexOf(BRIEF));
  });

  it("agent route on an idle agent whose turn ended on a tool step: nothing to carry", async () => {
    const h = makeHarness();
    const info = await spawn(h);
    const s = await replyTurn(h, info.id, { end: false });
    s.push({ kind: "tool_call", toolUseId: "t-last", name: "Bash", input: {} });
    s.push({ kind: "tool_result", toolUseId: "t-last", content: "ok" });
    s.completeTurn();
    await waitUntil(
      () => stateOf(h, info.id) === "waiting_for_response",
      "at rest after the turn",
    );
    expect(await h.mgr.handoff(info.id, BRIEF)).toMatchObject({ ok: true });
    const fresh = await freshSession(h, info.id);
    expectFreshChatCarriesNothing(h, info.id);
    expect(lastReplyBlock(fresh.sent[0].text)).toBeNull();
  });
});

describe("a setting change carries the reply through both of its resets", () => {
  function memberId(name: string): string {
    const created = createMember(name, { role: "member" });
    if (!created.ok) throw new Error(created.error);
    return created.user.id;
  }

  it("manager: the chat the change opens and the handed-off chat both open with the reply, not the brief", async () => {
    const blake = memberId("Blake");
    const h = makeHarness();
    const info = await spawn(h);
    const old = await replyTurn(h, info.id);
    let parked: FakeSession | null = null;
    h.brief.answer = (s) => {
      parked = s;
    };
    await h.mgr.setManager(info.id, blake, "Blake", "Owner");
    await waitUntil(() => parked !== null, "brief turn running");
    const briefSession = parked as unknown as FakeSession;
    expect(briefSession).not.toBe(old);
    // First reset: the chat the change opened.
    const opened = chat(h, info.id);
    expect(opened.filter(isCarried)).toHaveLength(1);
    expect(isCarried(opened[0])).toBe(true);
    expect(opened[0].content).toBe(REPLY);

    briefSession.completeTurn({ text: BRIEF });
    const fresh = await freshSession(h, info.id);
    expect(fresh).not.toBe(briefSession);
    // Second reset: the reply again, never the brief turn's text.
    expectFreshChatCarries(h, info.id, REPLY);
    expect(lastReplyBlock(fresh.sent[0].text)).toContain(REPLY);
  });

  it("a change that cuts a running tool call carries the reply above it", async () => {
    const blake = memberId("Blake");
    const h = makeHarness();
    const info = await spawn(h);
    const s = await replyTurn(h, info.id, { end: false });
    await runningTool(h, info.id, s);
    await h.mgr.setManager(info.id, blake, "Blake", "Owner");
    const fresh = await freshSession(h, info.id);
    expectFreshChatCarries(h, info.id, REPLY);
    expect(lastReplyBlock(fresh.sent[0].text)).toContain(REPLY);
  });
});

describe("a conversation change that is no handoff carries nothing", () => {
  for (const [name, change] of [
    ["/clear", (h: Harness, id: string) => h.mgr.sendMessage(id, "/clear")],
    [
      "a new conversation",
      (h: Harness, id: string) => h.mgr.newConversation(id),
    ],
  ] as const) {
    it(name, async () => {
      const h = makeHarness();
      const info = await spawn(h);
      const old = await replyTurn(h, info.id);
      await change(h, info.id);
      await waitUntil(() => !chatHas(h, info.id, R1), "the chat was reset");
      void h.mgr.sendMessage(info.id, `NEXT${MSG}`);
      await waitUntil(() => {
        const cur = h.fake.sessionForAgent(info.id);
        return !!cur && cur !== old && sent(cur, `NEXT${MSG}`);
      }, "the next session got the message");
      const next = h.fake.sessionForAgent(info.id)!;
      expect(chat(h, info.id).some(isCarried)).toBe(false);
      expect(lastReplyBlock(next.sent[0].text)).toBeNull();
    });
  }
});

describe("the log readers", () => {
  // The route's query parser, as the logs route builds a LogQuery.
  function q(qs: string): LogQuery {
    const parsed = parseLogQuery(new URLSearchParams(qs));
    if ("code" in parsed) throw new Error(`bad query: ${parsed.code}`);
    return parsed;
  }

  it("the carried entry is saved in the fresh session, and tier=full and search never give it as that session's", async () => {
    const h = makeHarness();
    const info = await spawn(h);
    const old = await replyTurn(h, info.id);
    void h.mgr.sendMessage(info.id, "/handoff");
    const fresh = await freshSession(h, info.id);
    expectFreshChatCarries(h, info.id, REPLY);

    // Saved with the fresh session (the system_init backfill), so a reload
    // of that conversation shows it.
    const source = fileLogSource(join(STATE_ROOT, "logs"));
    let saved: LogEntry[] = [];
    const deadline = Date.now() + 3000;
    for (;;) {
      saved = await source.readEntries(info.id, fresh.sessionId);
      if (saved.some(isCarried) || Date.now() > deadline) break;
      await sleep(10);
    }
    expect(saved.filter(isCarried).map((e) => e.content)).toEqual([REPLY]);

    const full = await retrieveSession(
      source,
      info.id,
      fresh.sessionId,
      q(`session=${fresh.sessionId}&tier=full`),
    );
    // The handoff's line is there, so the tier reads the fresh session.
    expect(full.entries.some((e) => e.kind === "system")).toBe(true);
    expect(full.entries.some((e) => e.content.includes(R1))).toBe(false);

    const hits = await searchLogs(source, info.id, q(`q=REPLY-ONE&tier=full`), {
      budgetMs: 10_000,
    });
    expect(hits.results.map((r) => r.sessionId)).toEqual([old.sessionId]);
  });
});
