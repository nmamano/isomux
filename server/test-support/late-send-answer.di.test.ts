// The engine's process ends while a send still waits for its answer (task
// 41084243). A member's message to an agent whose old conversation was gone
// was lost: the office had released the session when the send answered, wrote
// no unsaved record, and took the message out of the queue.
//
// Seam: createAgentManager with a restored agent and a FakeBackend with
// manualSend, so the test plays the order of Claude: the failed turn, the end
// of the stream, then the send's answer. Claude's own answer is in
// backends/claude.session.test.ts. The Codex order (the send throws) and a
// send that answers before the turn ends are in member-gone-session.di.test.ts.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OfficeState } from "../../shared/office-state.ts";
import { createAgentManager, type LimitResumeClock } from "../agent-manager.ts";
import type { SendReceipt } from "../backends/types.ts";
import { STATE_ROOT } from "../config.ts";
import { loadMessageQueuesRaw, type PersistedAgent } from "../persistence.ts";
import { FakeBackend, type FakeSession } from "./fake-backend.ts";
import { settle } from "./settle.ts";
import { removeStateDir } from "./temp-state.ts";

const ROOM = "room-late-answer";
const MEMBER = "tester";
const SKILL = "late-answer-skill";
const SKILL_BODY = "LATE-ANSWER-SKILL-BODY";
const BUSY_NOTE = "queued while you were processing";
const SETTINGS_BLOCK = "--- begin isomux: settings-notice ---";

async function waitUntil(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

const skillDir = join(STATE_ROOT, "skills", SKILL);
beforeEach(() => {
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(join(skillDir, "SKILL.md"), SKILL_BODY);
});
const fakes: FakeBackend[] = [];
afterEach(() => {
  removeStateDir(skillDir);
  for (const fake of fakes.splice(0)) for (const s of fake.sessions) s.close();
});

// What the send answers once its process is gone. "not taken" is Claude's
// answer. "taken" is a process that ends right after it got the message.
const RECEIPTS = ["not taken", "taken"] as const;
type Answer = (typeof RECEIPTS)[number];

interface Script {
  // "gone": the engine has no conversation for the stored id, at every
  // resume. "dead": the first process dies and says nothing.
  why: "gone" | "dead";
  receipt?: Answer;
  // The process stays up: the send answers while its session is installed.
  stays?: boolean;
  // The agent has no conversation yet, and its process dies before it names
  // one.
  nameless?: boolean;
  // The engine's conversation holds the message.
  saved?: boolean;
  // While the turn runs, before anything of the process ends.
  inTurn?: (a: Agent) => void;
  // After the failed turn, before the stream ends (gone only).
  beforeEnd?: (a: Agent) => void;
  // After the stream's end, before the send answers.
  inGap?: (a: Agent) => void | Promise<unknown>;
}

interface View {
  released: boolean;
  state: string | undefined;
}

// `runAll`: the wait before the recovery of a failed turn is over.
function heldClock() {
  const waiting = new Set<() => void>();
  const clock: LimitResumeClock = {
    now: () => Date.now(),
    setTimeout: (fn) => {
      const entry = () => fn();
      waiting.add(entry);
      return entry;
    },
    clearTimeout: (handle) => void waiting.delete(handle as () => void),
  };
  const runAll = () => {
    for (const fn of [...waiting]) {
      waiting.delete(fn);
      fn();
    }
  };
  return { clock, runAll };
}

type Agent = Awaited<ReturnType<typeof agentWith>>;

async function agentWith(script: Script) {
  const stored = script.nameless ? null : crypto.randomUUID();
  const { clock, runAll } = heldClock();
  // The office's view right before each late answer.
  const seen: View[] = [];
  let ended = 0;

  const answer = (s: FakeSession, receipt?: SendReceipt) =>
    s.releaseSends({ inputId: s.receipts.at(-1), ...receipt });
  // Each step is a macrotask apart, so the office handled the one before.
  const step = (fn: () => void) => setTimeout(fn, 5);

  const lateEnd = (s: FakeSession) => {
    const first = ended++ === 0;
    step(() => {
      if (first) script.inTurn?.(agent);
      if (script.why === "gone")
        s.push({
          kind: "turn_completed",
          status: "failed",
          error: `No conversation found with session ID: ${stored}`,
          sessionNotFound: stored!,
        });
      step(() => {
        if (first) script.beforeEnd?.(agent);
        if (!script.stays) {
          // The real CLI's order (a probe, 2026-12-29): the failed turn, the
          // exit code as an error, the end of the stream, the send's answer.
          if (script.why === "gone")
            s.push({
              kind: "error",
              message: "Claude Code process exited with code 1",
            });
          s.endStream();
        }
        step(async () => {
          const info = agent.mgr.getAgent(agent.id);
          seen.push({ released: info?.dormant === true, state: info?.state });
          if (first) await script.inGap?.(agent);
          answer(s, script.receipt === "taken" ? {} : { taken: false });
        });
      });
    });
  };

  const fake: FakeBackend = new FakeBackend({
    storedSessionState: "durable",
    session: {
      manualSend: true,
      inputIds: true,
      autoSystemInit: false,
      settleInputs: async (ids) => new Set(script.saved ? ids : []),
      onSend: (_t, _a, s) => {
        const ends = script.why === "gone" ? s.isResume : ended === 0;
        if (ends) return lateEnd(s);
        s.push({
          kind: "system_init",
          sessionId: s.sessionId,
          slashCommands: [],
        });
        step(() => {
          answer(s);
          s.completeTurn({ text: "ok" });
        });
      },
    },
  });
  fakes.push(fake);

  const id = `late-answer-${crypto.randomUUID()}`;
  const persisted = {
    id,
    name: "Late",
    desk: 0,
    cwd: tmpdir(),
    outfit: {
      hat: "none",
      color: "#000000",
      hair: "#000000",
      hairStyle: "short",
      skin: "#ffffff",
      beard: "none",
      accessory: null,
    },
    permissionMode: "default",
    modelFamily: "opencode/fake",
    effort: "high",
    agentType: "opencode",
    lastSessionId: stored,
    topic: null,
    customInstructions: null,
    userId: null,
    username: null,
  } as unknown as PersistedAgent;
  const mgr = createAgentManager({
    resolveBackend: () => fake,
    officeState: new OfficeState({
      rooms: [{ id: ROOM, name: ROOM, prompt: null }],
    }),
    initialRooms: [{ id: ROOM, name: ROOM, prompt: null, agents: [persisted] }],
    restartWakeClock: clock,
  });
  mgr.configureAgentTurnDeps();
  await mgr.restoreAgents();

  const state = () => mgr.getAgent(id)?.state;
  const queue = () => mgr.getAllAgents().find((a) => a.id === id)?.queue ?? [];
  const enqueue = (text: string) =>
    expect(
      mgr.enqueueMessage(id, {
        sender: { kind: "user", username: MEMBER },
        text,
      }).ok,
    ).toBe(true);
  const send = (text: string) =>
    void mgr.sendMessage(id, text, MEMBER).catch(() => {});
  // Each prompt that a later process got, in order.
  const laterPrompts = () =>
    fake.sessions.slice(1).flatMap((s) => s.sent.map((m) => m.text));
  const fresh = () => fake.sessions.filter((s) => !s.isResume);
  const idle = () => state() === "waiting_for_response" && queue().length === 0;
  const reached = async (sessions: () => FakeSession[], text: string) => {
    await waitUntil(() => sendsOf(sessions(), text) > 0, `"${text}" arrived`);
    await waitUntil(idle, `the turn of "${text}" ended`);
    // A second send would start a turn: give it the time.
    await settle();
  };
  const shown = (text: string) =>
    mgr
      .getAgentLogs(id)
      .filter(
        (e) =>
          e.kind === "user_message" &&
          typeof e.content === "string" &&
          e.content.includes(text),
      ).length;
  const lines = (...keys: string[]) =>
    mgr
      .getAgentLogs(id)
      .filter((e) =>
        (e.message ?? []).some(
          (p) =>
            typeof p !== "string" && keys.some((key) => p.key.startsWith(key)),
        ),
      ).length;
  const unsaved = () =>
    (
      loadMessageQueuesRaw()[id] as
        { unsaved?: { items: unknown[] } } | undefined
    )?.unsaved?.items.length ?? 0;
  const agent = {
    mgr,
    id,
    fake,
    seen,
    state,
    queue,
    enqueue,
    send,
    laterPrompts,
    fresh,
    reached,
    shown,
    lines,
    unsaved,
    runAll,
  };
  return agent;
}

const sendsOf = (sessions: FakeSession[], text: string) =>
  sessions.reduce(
    (n, s) => n + s.sent.filter((m) => m.text.includes(text)).length,
    0,
  );

// One message of each kind: how it starts, what the engine reads, what the
// chat shows.
const VIAS = {
  queue: { text: "HELLO", shown: "HELLO" },
  send: { text: "HELLO", shown: "HELLO" },
  skill: { text: SKILL_BODY, shown: `/${SKILL}` },
} as const;
type Via = keyof typeof VIAS;
function start(a: Agent, via: Via) {
  if (via === "queue") a.enqueue(VIAS.queue.text);
  else a.send(VIAS[via].shown);
}

describe("the process of a gone conversation ends before the send answers", () => {
  // MUTANTS: no record for a released session (queue and send are lost); a
  // send with no record keeps beforeSend false (the skill is lost).
  for (const receipt of RECEIPTS)
    for (const via of Object.keys(VIAS) as Via[])
      it(`the new conversation gets the message once (${via}, ${receipt})`, async () => {
        const a = await agentWith({ why: "gone", receipt });
        start(a, via);
        const { text, shown } = VIAS[via];
        await a.reached(a.fresh, text);

        // The enabling condition: the office had released the session.
        expect(a.seen).toEqual([{ released: true, state: "error" }]);
        expect(a.fake.sessions.map((s) => s.isResume)).toEqual([true, false]);
        expect(sendsOf(a.fresh(), text)).toBe(1);
        expect(a.mgr.getCurrentSessionId(a.id)).toBe(a.fresh()[0].sessionId);
        expect(a.shown(shown)).toBe(1);
        expect(
          a.lines(
            "systemEntries.sessionNotResumable",
            "systemEntries.unsavedResent",
          ),
        ).toBe(1);
        expect(a.unsaved()).toBe(0);

        // Nothing is left for the recovery of the failed turn.
        // Nor does the new chat speak of the old process.
        a.runAll();
        await settle();
        expect(a.laterPrompts()).toHaveLength(1);
        expect(
          a.mgr.getAgentLogs(a.id).filter((e) => e.kind === "error"),
        ).toHaveLength(0);
      });

  // The later message finds the agent in error, so it starts a resume of the
  // gone conversation, which is refused in turn. MUTANT: the receipt's
  // `taken: false` ignored after a cancel (from the queue, the first message
  // is lost).
  for (const via of ["queue", "send"] as const)
    it(`a message that comes before the answer goes after the first one, each once (${via})`, async () => {
      const a = await agentWith({
        why: "gone",
        inGap: (agent) => agent.enqueue("LATER"),
      });
      start(a, via);
      await a.reached(a.fresh, "LATER");

      expect(a.seen[0]).toEqual({ released: true, state: "error" });
      expect(a.fresh()).toHaveLength(1);
      const all = a
        .fresh()[0]
        .sent.map((m) => m.text)
        .join("\n");
      expect(all.split("HELLO")).toHaveLength(2);
      expect(all.split("LATER")).toHaveLength(2);
      expect(all.indexOf("HELLO")).toBeLessThan(all.indexOf("LATER"));
      expect(a.shown("HELLO")).toBe(1);
      expect(a.shown("LATER")).toBe(1);
    });

  // A Stop ends a message for good, wherever it falls. The next message shows
  // that the agent works on.
  // MUTANTS: the record asks only for a cancel after the stream's end (the
  // Stop before that end); a send with no record goes back after a Stop too.
  for (const via of ["send", "skill"] as const)
    for (const c of [
      { at: "while the process runs", stays: true, receipt: "taken" },
      { at: "before the stream ends", beforeEnd: true, receipt: "not taken" },
      { at: "before the stream ends", beforeEnd: true, receipt: "taken" },
      { at: "after the stream ended", receipt: "not taken" },
      { at: "after the stream ended", receipt: "taken" },
    ] as const)
      it(`a Stop ${c.at} drops the message (${via}, ${c.receipt})`, async () => {
        const stop = (agent: Agent) => void agent.mgr.abort(agent.id);
        const a = await agentWith({
          why: "gone",
          receipt: c.receipt,
          stays: "stays" in c,
          ...("beforeEnd" in c ? { beforeEnd: stop } : { inGap: stop }),
        });
        start(a, via);
        await waitUntil(() => a.seen.length === 1, "the send answers");
        await settle();
        expect(a.seen[0].released).toBe(!("stays" in c));

        a.enqueue("SECOND");
        await a.reached(a.fresh, "SECOND");
        expect(sendsOf(a.fresh(), VIAS[via].text)).toBe(0);
        expect(sendsOf(a.fresh(), "SECOND")).toBe(1);
      });
});

describe("a process dies before the send answers", () => {
  // MUTANT: no record for a released session (the message is lost).
  for (const receipt of RECEIPTS)
    for (const via of ["queue", "send"] as const)
      it(`the recovery sends the message once (${via}, ${receipt})`, async () => {
        const a = await agentWith({ why: "dead", receipt });
        start(a, via);
        await waitUntil(() => a.seen.length === 1, "the send answers");
        await waitUntil(() => a.state() === "error", "the turn failed");
        await settle();
        expect(a.seen).toEqual([{ released: true, state: "thinking" }]);
        expect(a.fake.sessions).toHaveLength(1);

        a.runAll();
        await a.reached(() => a.fake.sessions.slice(1), "HELLO");
        expect(a.fake.sessions.map((s) => s.isResume)).toEqual([true, true]);
        // The engine was asked about the message that the dead process had.
        expect(a.fake.sessions[1].settleCalls).toEqual([
          a.fake.sessions[0].receipts,
        ]);
        expect(a.laterPrompts()).toHaveLength(1);
        expect(a.shown("HELLO")).toBe(1);
        expect(a.unsaved()).toBe(0);
      });

  // MUTANT: the message goes back in the queue without the question.
  it("the message is not sent again when the engine saved it", async () => {
    const a = await agentWith({ why: "dead", receipt: "taken", saved: true });
    a.send("HELLO");
    await waitUntil(() => a.seen.length === 1, "the send answers");
    await waitUntil(() => a.state() === "error", "the turn failed");
    await settle();
    a.runAll();
    await waitUntil(
      () => a.fake.sessions[1]?.settleCalls.length === 1,
      "the engine is asked",
    );
    await settle();
    expect(a.laterPrompts()).toEqual([]);
    expect(a.unsaved()).toBe(0);
    expect(a.state()).toBe("error");
  });

  // The process took the message, and the member then left the conversation:
  // the message ends with it, as when the process still ran.
  // MUTANT: the record does not ask for a cancel after the stream's end.
  for (const via of ["queue", "send"] as const)
    it(`a message the process took does not follow the member to a new conversation (${via})`, async () => {
      const a = await agentWith({
        why: "dead",
        receipt: "taken",
        inGap: (agent) => agent.mgr.newConversation(agent.id),
      });
      start(a, via);
      await waitUntil(() => a.seen.length === 1, "the send answers");
      await settle();
      expect(a.seen).toEqual([{ released: true, state: "thinking" }]);

      a.enqueue("SECOND");
      a.runAll();
      await a.reached(a.fresh, "SECOND");
      expect(a.fresh()).toHaveLength(1);
      expect(sendsOf(a.fresh(), "HELLO")).toBe(0);
      expect(sendsOf(a.fresh(), "SECOND")).toBe(1);
    });

  // Nothing can resume a conversation with no id, so no engine is asked.
  // MUTANT: the record only for a session with an id.
  it("the message goes to a new process when the first one never named its conversation", async () => {
    const a = await agentWith({ why: "dead", nameless: true });
    a.send("HELLO");
    await waitUntil(() => a.seen.length === 1, "the send answers");
    await waitUntil(() => a.state() === "error", "the turn failed");
    await settle();
    expect(a.seen).toEqual([{ released: true, state: "thinking" }]);
    expect(a.mgr.getCurrentSessionId(a.id)).toBeNull();

    a.runAll();
    await a.reached(() => a.fake.sessions.slice(1), "HELLO");
    expect(a.fake.sessions.map((s) => s.isResume)).toEqual([false, false]);
    expect(a.laterPrompts()).toHaveLength(1);
    expect(a.shown("HELLO")).toBe(1);
  });

  // MUTANT: `taken: false` uses up the notices of the prompt.
  it("a settings notice in the prompt goes out again when the engine did not take it", async () => {
    const a = await agentWith({ why: "dead" });
    await a.mgr.editAgent(a.id, { effort: "low" }, MEMBER);
    a.send("HELLO");
    await waitUntil(() => a.seen.length === 1, "the send answers");
    await waitUntil(() => a.state() === "error", "the turn failed");
    await settle();
    // The enabling condition: the lost prompt carried it.
    expect(a.fake.sessions[0].sent[0].text).toContain(SETTINGS_BLOCK);

    a.runAll();
    await a.reached(() => a.fake.sessions.slice(1), "HELLO");
    const [prompt] = a.laterPrompts();
    expect(prompt.split(SETTINGS_BLOCK)).toHaveLength(2);
  });

  // No turn ran. MUTANT: a send that answered `taken: false` settles as
  // taken (the later message keeps the mark of a busy turn).
  it("a message that came during the send has no note about a turn", async () => {
    const a = await agentWith({
      why: "dead",
      inTurn: (agent) => agent.enqueue("LATER"),
    });
    a.send("HELLO");
    await waitUntil(() => a.seen.length === 1, "the send answers");
    await waitUntil(() => a.state() === "error", "the turn failed");
    await settle();
    expect(a.queue().map((m) => m.text)).toEqual(["LATER"]);

    a.runAll();
    await a.reached(() => a.fake.sessions.slice(1), "LATER");
    const all = a.laterPrompts().join("\n");
    expect(all.split("HELLO")).toHaveLength(2);
    expect(all.split("LATER")).toHaveLength(2);
    expect(all.indexOf("HELLO")).toBeLessThan(all.indexOf("LATER"));
    expect(all).not.toContain(BUSY_NOTE);
  });
});
