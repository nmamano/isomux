// When a wake warns that a command may have run in part (task f02ae966): only
// when the end of the process cut a turn or a tool call, or when the office
// cannot know. Same seam as restart-wake.test.ts, which owns the wake itself: a
// restart is a second manager on the same state root, built from agents.json as
// the office boots, and the timers run on an injected clock. Every case reads
// both surfaces, the member's chat and the agent's prompt.

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  setSystemTime,
} from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { grantAt } from "../../shared/agent-access.ts";
import { OfficeState } from "../../shared/office-state.ts";
import type { AgentInfo, LogEntry, RoomWire } from "../../shared/types.ts";
import { createAgentManager, type LimitResumeClock } from "../agent-manager.ts";
import {
  OPENCODE_EVENT_STREAM_LOST_FAILURE,
  OPENCODE_SERVER_STOPPED_FAILURE,
} from "../backends/opencode/failure-texts.ts";
import type { NormalizedEvent } from "../backends/types.ts";
import { STATE_ROOT } from "../config.ts";
import { claudeProjectDir } from "../cwd-utils.ts";
import { translatorForLanguage } from "../i18n.ts";
import { BACKGROUND_HOLD_MS } from "../idle-release.ts";
import type { EventHandler } from "../internal-types.ts";
import { loadAgents } from "../persistence.ts";
import { RESTART_WAKE_CLEAR_DELAY_MS } from "../restart-wake.ts";
import {
  FakeBackend,
  type FakeSession,
  type FakeSessionConfig,
} from "./fake-backend.ts";
import {
  clearTestManagedOfficeEnv,
  setTestManagedOfficeEnv,
} from "./managed-office-env.ts";
import { settle } from "./settle.ts";
import { removeStateDir } from "./temp-state.ts";

const RECORD_FILE = join(STATE_ROOT, "cut-warning", "turns-in-flight.json");
// A folder in the place of a state file's temp file: each write of it fails.
const blockWrites = (file: string) => mkdirSync(`${file}.tmp`);
const allowWrites = (file: string) =>
  rmSync(`${file}.tmp`, { recursive: true });
const CLAUDE_HOME = join(STATE_ROOT, "claude-home-cut-warning");
const en = translatorForLanguage("en");
const WARNING = en.t("systemEntries.wake.inFlightWarning");
const AFTER_RESTART = en.t("systemEntries.wake.afterRestart");
const AFTER_IDLE = en.t("systemEntries.wake.idle");
const AFTER_DEATH = en.t("systemEntries.wake.afterBackendEnded");
const rooms: RoomWire[] = [
  { id: "room-a", name: "room-a", prompt: null, canCloseWhenEmpty: false },
];
type Engine = AgentInfo["agentType"];
const ENGINES: Engine[] = ["claude", "codex", "opencode"];

const activeFakes: FakeBackend[] = [];
beforeEach(() => {
  removeStateDir(STATE_ROOT);
  mkdirSync(STATE_ROOT, { recursive: true });
  // A Claude agent resumes the session file on disk.
  setTestManagedOfficeEnv({ CLAUDE_CONFIG_DIR: CLAUDE_HOME });
});
afterEach(() => {
  setSystemTime();
  for (const f of activeFakes) f.sessions.forEach((s) => s.close());
  activeFakes.length = 0;
  clearTestManagedOfficeEnv();
});

async function waitUntil(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await new Promise((r) => setTimeout(r, 2));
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
    },
  };
  return clock;
}

type Rooms = ReturnType<typeof loadAgents>;

function office(initialRooms: Rooms = [], session?: FakeSessionConfig) {
  // As the real engines declare it: Codex starts no turn of its own.
  const own = new FakeBackend({ engineTurns: true, session });
  const codex = new FakeBackend({ session });
  activeFakes.push(own, codex);
  const clock = fakeClock();
  const logs: LogEntry[] = [];
  const stopping = { value: false };
  const sink: EventHandler = (e) => {
    const ev = e as { type?: string; entry?: LogEntry };
    if (ev.type === "log_entry" && ev.entry) logs.push(ev.entry);
  };
  const mgr = createAgentManager({
    resolveBackend: (engine) => (engine === "codex" ? codex : own),
    officeState: new OfficeState({ rooms }),
    initialRooms,
    eventSink: sink,
    restartWakeClock: clock,
    turnsInFlightFile: RECORD_FILE,
    serverStopping: () => stopping.value,
    takeCleanStop: () => false,
  });
  // A send waits this long for a context reading that is on its way.
  mgr.configureAgentTurnDeps(10_000);
  const sessions = (id: string) =>
    [...own.sessions, ...codex.sessions].filter((s) => s.opts.agentId === id);
  return {
    mgr,
    clock,
    stopping,
    session: (id: string) => sessions(id).at(-1)!,
    backend: (engine: Engine) => (engine === "codex" ? codex : own),
    sent: (id: string) =>
      sessions(id).flatMap((s) => s.sent.map((m) => m.text)),
    lines: (id: string) =>
      logs
        .filter((e) => e.agentId === id && e.kind === "system")
        .map((e) => String(e.content)),
    state: (id: string) => mgr.getAgent(id)?.state,
    awake: (id: string) => mgr.getAgent(id)?.dormant !== true,
    busy: (id: string) =>
      ["thinking", "tool_executing"].includes(mgr.getAgent(id)?.state ?? ""),
  };
}
type Office = ReturnType<typeof office>;

async function startTurn(h: Office, id: string, text: string) {
  void h.mgr.sendMessage(id, text);
  await waitUntil(
    () => h.busy(id) && h.sent(id).some((t) => t.includes(text)),
    `turn "${text}" running`,
  );
}
// Past the delay after which an ended turn leaves the record.
async function pastClearDelay(h: Office) {
  await h.clock.advance(RESTART_WAKE_CLEAR_DELAY_MS);
  await settle();
}
async function endTurn(h: Office, id: string) {
  h.session(id).completeTurn({ text: "done" });
  await waitUntil(() => !h.busy(id), "turn ended");
  await pastClearDelay(h);
}

async function spawn(h: Office, engine: Engine, name: string) {
  const info = await h.mgr.spawn(
    name,
    STATE_ROOT,
    "default",
    undefined,
    undefined,
    "room-a",
    undefined,
    undefined,
    undefined,
    undefined,
    engine,
  );
  if (!info) throw new Error("spawn returned null");
  return info.id;
}
// An agent with a running turn, and one at rest after that turn.
async function working(h: Office, engine: Engine = "codex") {
  const id = await spawn(h, engine, "Receiver");
  await startTurn(h, id, "first work");
  return id;
}
async function atRest(h: Office, engine?: Engine) {
  const id = await working(h, engine);
  await endTurn(h, id);
  expect(id in record()).toBe(false);
  return id;
}

const record = (): Record<string, unknown> =>
  existsSync(RECORD_FILE)
    ? (JSON.parse(readFileSync(RECORD_FILE, "utf-8")) as Record<
        string,
        unknown
      >)
    : {};
function seedRecord(content: string) {
  mkdirSync(dirname(RECORD_FILE), { recursive: true });
  writeFileSync(RECORD_FILE, content);
}
// The turn a restart wake started was cut: the next boot wakes nobody, so
// nothing but the warning tells of it.
const wokenAndCut = (id: string) =>
  seedRecord(JSON.stringify({ [id]: { since: 1, restartWake: true } }));

// The next boot on the same state root. The office before it is left as it is,
// as a crash leaves it.
async function restart(session?: FakeSessionConfig): Promise<Office> {
  saveTranscripts();
  const h = office(loadAgents(), session);
  await h.mgr.restoreAgents();
  return h;
}
// The session files that Claude keeps, which a resume looks for.
function saveTranscripts() {
  const dir = claudeProjectDir(STATE_ROOT, { CLAUDE_CONFIG_DIR: CLAUDE_HOME });
  mkdirSync(dir, { recursive: true });
  for (const a of loadAgents().flatMap((r) => r.agents))
    if (a.agentType === "claude" && a.lastSessionId)
      writeFileSync(join(dir, `${a.lastSessionId}.jsonl`), "");
}

// The member's next message: how many lines of the chat since the boot warn,
// and whether the agent's prompt does. `cause` is the wake's first sentence,
// which shows that the case woke the stored conversation.
let messages = 0;
async function nextWake(h: Office, id: string, cause = AFTER_RESTART) {
  const text = `next message ${++messages}`;
  await startTurn(h, id, text);
  const prompt = h.sent(id).find((t) => t.includes(text))!;
  await endTurn(h, id);
  expect(prompt).toContain(cause);
  return {
    member: h.lines(id).filter((l) => l.includes(WARNING)).length,
    agent: prompt.includes(WARNING),
  };
}
const CALM = { member: 0, agent: false };
const WARNED = { member: 1, agent: true };

// A member's call starts the released agent, with no turn.
async function callStarts(h: Office, id: string) {
  h.mgr.wakeForCall(id);
  await waitUntil(() => h.awake(id), "started for the call");
  await settle();
}

const toolCall: NormalizedEvent = {
  kind: "tool_call",
  toolUseId: "late-1",
  name: "Bash",
  input: { command: "bun run build" },
};
const toolResult: NormalizedEvent = {
  kind: "tool_result",
  toolUseId: "late-1",
  content: "done",
};
// Sends engine events with no owned turn, and waits until the office took them.
async function engineSends(
  h: Office,
  id: string,
  ...events: NormalizedEvent[]
) {
  const marker = `marker ${++messages}`;
  h.session(id).pushAll([...events, { kind: "system_text", text: marker }]);
  await waitUntil(() => h.lines(id).includes(marker), "events taken");
}

describe("after a restart", () => {
  for (const engine of ENGINES) {
    it(`${engine}: an agent at rest gets no warning`, async () => {
      const id = await atRest(office(), engine);
      expect(await nextWake(await restart(), id)).toEqual(CALM);
    });

    it(`${engine}: a cut turn gets it once, also when the member writes before the wake`, async () => {
      const id = await working(office(), engine);
      const h = await restart();
      expect(await nextWake(h, id)).toEqual(WARNED);
      expect(await nextWake(await restart(), id)).toEqual(CALM);
    });
  }

  const WORK = [
    { id: "b1", kind: "command" as const, label: "bun run safe-push" },
  ];
  // Each of an agent at rest, except the write that failed. MUTANTS: the flag
  // from planRestartWakes' wakes (the first two), from the records alone (the
  // next three), from the turns alone (the last).
  const KEPT: [string, (h: Office, id: string) => void | Promise<void>][] = [
    ["a cut turn that a wake had started", (_h, id) => wokenAndCut(id)],
    [
      "an entry it cannot read",
      (_h, id) => seedRecord(JSON.stringify({ [id]: "?" })),
    ],
    ["a damaged record", () => seedRecord('{"a":')],
    ["no record", () => rmSync(RECORD_FILE)],
    [
      "a record that missed the turn, because its write failed",
      async (h, id) => {
        blockWrites(RECORD_FILE);
        await startTurn(h, id, "on a full disk");
        allowWrites(RECORD_FILE);
        expect(id in record()).toBe(false);
      },
    ],
    [
      "background work that ran",
      async (h, id) => {
        h.session(id).push({ kind: "background_tasks", tasks: WORK });
        await waitUntil(
          () => h.mgr.getAgent(id)?.backgroundTasks?.length === 1,
          "work running",
        );
      },
    ],
  ];
  for (const [what, leave] of KEPT)
    it(`${what}: the warning holds over a second restart, and shows once`, async () => {
      const first = office();
      const id = await atRest(first);
      await leave(first, id);
      await restart();
      expect(await nextWake(await restart(), id)).toEqual(WARNED);
      expect(await nextWake(await restart(), id)).toEqual(CALM);
    });

  it("a failed write of the record is forgotten at the next good one", async () => {
    const h = office();
    const id = await atRest(h);
    blockWrites(RECORD_FILE);
    await startTurn(h, id, "on a full disk");
    allowWrites(RECORD_FILE);
    await endTurn(h, id);
    expect(await nextWake(await restart(), id)).toEqual(CALM);
  });

  it("a boot that cannot save the agents leaves the record to the next boot", async () => {
    const id = await atRest(office());
    wokenAndCut(id);
    const agentsFile = join(STATE_ROOT, "agents.json");
    blockWrites(agentsFile);
    await restart();
    expect(id in record()).toBe(true);
    allowWrites(agentsFile);
    expect(await nextWake(await restart(), id)).toEqual(WARNED);
  });
});

// A call's early start writes the wake text with no turn. Only a turn that
// carries the note to the agent ends the warning.
describe("a wake text that no turn carried", () => {
  async function calledAfterCut(
    engine: Engine,
    session?: FakeSessionConfig,
  ): Promise<{ h: Office; id: string }> {
    const id = await atRest(office(), engine);
    wokenAndCut(id);
    const h = await restart(session);
    await callStarts(h, id);
    expect(h.lines(id).filter((l) => l.includes(WARNING))).toHaveLength(1);
    return { h, id };
  }

  it("a restart before the first words: the next wake warns again", async () => {
    const { id } = await calledAfterCut("codex");
    expect(await nextWake(await restart(), id)).toEqual(WARNED);
  });

  it("the first words end it, with no second line", async () => {
    const { h, id } = await calledAfterCut("codex");
    expect(await nextWake(h, id)).toEqual(WARNED);
    expect(await nextWake(await restart(), id)).toEqual(CALM);
  });

  it("a message stopped before its send: the next wake warns again", async () => {
    // The send waits for the context reading.
    const reading = Promise.withResolvers<null>();
    const { h, id } = await calledAfterCut("claude", {
      contextUsage: () => reading.promise,
    });
    await h.mgr.editAgent(id, { autoHandoff: false });
    const tokenUsage = {
      inputTokens: 1,
      outputTokens: 1,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
    };
    await engineSends(h, id, { kind: "usage_update", tokenUsage });
    void h.mgr.sendMessage(id, "stopped words");
    await waitUntil(() => h.busy(id), "turn claimed");
    await settle();
    await h.mgr.abort(id);
    await waitUntil(() => !h.busy(id), "stopped");
    reading.resolve(null);
    await pastClearDelay(h);
    expect(h.sent(id)).toEqual([]);
    expect(id in record()).toBe(false);
    expect(await nextWake(await restart(), id)).toEqual(WARNED);
  });

  for (const engine of ENGINES)
    it(`${engine}: a prompt that the engine refused: the next wake warns again`, async () => {
      const id = await atRest(office(), engine);
      wokenAndCut(id);
      const h = await restart({ manualSend: true });
      h.mgr.sendMessage(id, "refused words").catch(() => {});
      await waitUntil(() => h.sent(id).length === 1, "send out");
      expect(h.sent(id)[0]).toContain(WARNING);
      h.session(id).failSends(new Error("refused"));
      await waitUntil(() => h.state(id) === "error", "refused");
      await pastClearDelay(h);
      expect(id in record()).toBe(false);
      expect(await nextWake(await restart(), id)).toEqual(WARNED);
      expect(await nextWake(await restart(), id)).toEqual(CALM);
    });

  it("opencode: a turn that fails before its prompt goes out: the next wake warns again", async () => {
    const id = await atRest(office(), "opencode");
    wokenAndCut(id);
    const h = await restart({ manualSend: true });
    h.mgr.sendMessage(id, "unsent words").catch(() => {});
    await waitUntil(() => h.sent(id).length === 1, "send out");
    expect(h.sent(id)[0]).toContain(WARNING);
    // The server lives on, so the engine's end reports no death.
    h.session(id).push({
      kind: "turn_completed",
      status: "failed",
      error: "could not start the turn",
    });
    h.session(id).releaseSends({ taken: false });
    await waitUntil(() => h.state(id) === "error", "failed");
    await pastClearDelay(h);
    expect(id in record()).toBe(false);
    expect(await nextWake(await restart(), id)).toEqual(WARNED);
  });

  it("the process dies in the send, and the engine took the prompt: the wake warns of that turn", async () => {
    const id = await atRest(office());
    wokenAndCut(id);
    const h = await restart({ manualSend: true });
    h.mgr.sendMessage(id, "last words").catch(() => {});
    await waitUntil(() => h.sent(id).length === 1, "send out");
    h.session(id).endStream();
    await waitUntil(() => !h.awake(id), "released");
    h.session(id).releaseSends();
    await waitUntil(() => h.state(id) === "error", "the death");
    await pastClearDelay(h);
    expect(id in record()).toBe(false);
    expect(await nextWake(await restart(), id)).toEqual(WARNED);
  });

  it("a command that the engine runs itself, stopped: the next wake warns again", async () => {
    const { h, id } = await calledAfterCut("claude");
    await startTurn(h, id, "/simplify");
    await h.mgr.abort(id);
    await waitUntil(() => !h.busy(id), "stopped");
    await pastClearDelay(h);
    expect(await nextWake(await restart(), id)).toEqual(WARNED);
  });

  it("an edit starts the process with no wake: the next turn warns, once", async () => {
    const id = await atRest(office());
    wokenAndCut(id);
    const h = await restart();
    await h.mgr.editAgent(id, { effort: "low" }, "Morgan");
    expect(h.awake(id)).toBe(true);
    expect(h.sent(id)).toEqual([]);
    expect(await nextWake(h, id)).toEqual(WARNED);
    expect(await nextWake(await restart(), id)).toEqual(CALM);
  });

  // The line of the restart wake is the member's one line for the restart.
  it("an edit before the restart wake adds no second line for the restart", async () => {
    const id = await working(office());
    const h = await restart();
    await h.mgr.editAgent(id, { effort: "low" }, "Morgan");
    await h.clock.advance(60_000);
    await waitUntil(() => h.sent(id).length === 1, "the wake is sent");
    expect(h.sent(id)[0]!.split(WARNING)).toHaveLength(2);
    expect(h.lines(id).filter((l) => l.includes(AFTER_RESTART))).toEqual([]);
  });

  it("a command that the engine runs itself carries no note: the next wake warns again", async () => {
    const { h, id } = await calledAfterCut("claude");
    await startTurn(h, id, "/simplify");
    expect(h.sent(id)).toEqual(["/simplify"]);
    await endTurn(h, id);
    expect(await nextWake(await restart(), id)).toEqual(WARNED);
  });
});

// The office closes the process in a tool call, and the same conversation goes
// on. The notice of the cut is in memory only, so a restart before the next
// turn must not lose the fact.
describe("a close that cuts a tool call", () => {
  async function cutBy(
    engine: Engine,
    close: (h: Office, id: string) => Promise<unknown>,
    session?: FakeSessionConfig,
  ) {
    const h = office([], session);
    const id = await working(h, engine);
    const old = h.session(id);
    old.push(toolCall);
    await waitUntil(() => h.state(id) === "tool_executing", "tool runs");
    await close(h, id);
    await waitUntil(() => !h.busy(id) && h.awake(id), "at rest");
    await pastClearDelay(h);
    expect(id in record()).toBe(false);
    return { h, id, replaced: h.session(id) !== old };
  }
  const lowEffort = (h: Office, id: string) =>
    h.mgr.editAgent(id, { effort: "low" }, "Morgan");

  for (const engine of ENGINES)
    it(`${engine}: a settings edit, then a restart: the wake warns, once`, async () => {
      const { id, replaced } = await cutBy(engine, lowEffort);
      expect(replaced).toBe(true);
      expect(await nextWake(await restart(), id)).toEqual(WARNED);
      expect(await nextWake(await restart(), id)).toEqual(CALM);
    });

  it("an access change, then a restart: the wake warns", async () => {
    const { id, replaced } = await cutBy("claude", (h, id) =>
      h.mgr.setAccess(id, grantAt("office")),
    );
    expect(replaced).toBe(true);
    expect(await nextWake(await restart(), id)).toEqual(WARNED);
  });

  it("the turn after the edit tells of it: no warning after a restart", async () => {
    const { h, id } = await cutBy("codex", lowEffort);
    await startTurn(h, id, "after the edit");
    expect(h.sent(id).at(-1)!.split(WARNING)).toHaveLength(2);
    await endTurn(h, id);
    expect(await nextWake(await restart(), id)).toEqual(CALM);
  });

  it("an edit in a turn of the engine's own, then a restart: the wake warns", async () => {
    const h = office();
    const id = await atRest(h, "claude");
    h.session(id).push({ kind: "assistant_text", text: "on its own" });
    await waitUntil(() => h.busy(id), "its own turn runs");
    await lowEffort(h, id);
    await waitUntil(() => !h.busy(id) && h.awake(id), "at rest");
    await pastClearDelay(h);
    expect(id in record()).toBe(false);
    expect(await nextWake(await restart(), id)).toEqual(WARNED);
  });

  it("an idle release after the edit: the next prompt tells of it one time", async () => {
    const { h, id } = await cutBy("codex", lowEffort);
    expect(await h.mgr.demoteToLazy(id)).toBe(true);
    await startTurn(h, id, "after the release");
    expect(h.sent(id).at(-1)!.split(WARNING)).toHaveLength(2);
  });

  it("an edit that cannot keep the conversation leaves the cut behind", async () => {
    const h = office();
    const id = await working(h);
    h.session(id).push(toolCall);
    await waitUntil(() => h.state(id) === "tool_executing", "tool runs");
    const before = h.mgr.getCurrentSessionId(id)!;
    h.backend("codex").setStoredSessionState(before, "missing");
    await lowEffort(h, id);
    // The fresh conversation gets the cut message again.
    await waitUntil(() => h.session(id).sent.length === 1, "sent again");
    expect(h.mgr.getCurrentSessionId(id)).not.toBe(before);
    expect(h.sent(id).at(-1)).toContain("first work");
    expect(h.sent(id).at(-1)).not.toContain(WARNING);
    await endTurn(h, id);
    expect(await nextWake(await restart(), id)).toEqual(CALM);
  });

  // The engine's own history tells of a Stop, as it does with no restart.
  for (const [how, engine, inPlace] of [
    ["replaces the process", "claude", false],
    ["ends the turn in place", "codex", true],
  ] as const)
    it(`a Stop that ${how}, then a restart: no warning`, async () => {
      const { id, replaced } = await cutBy(
        engine,
        async (h, id) => {
          const stop = h.mgr.abort(id);
          if (inPlace) {
            await settle();
            h.session(id).completeTurn({ status: "interrupted" });
          }
          expect((await stop).ok).toBe(true);
        },
        { abortInPlace: inPlace },
      );
      expect(replaced).toBe(!inPlace);
      expect(await nextWake(await restart(), id)).toEqual(CALM);
    });

  it("an edit whose new process cannot start cuts nothing: no warning", async () => {
    const h = office();
    const id = await working(h);
    const old = h.session(id);
    old.push(toolCall);
    await waitUntil(() => h.state(id) === "tool_executing", "tool runs");
    const backend = h.backend("codex");
    backend.resumeSession = () => {
      throw new Error("no process");
    };
    await expect(lowEffort(h, id)).rejects.toThrow("no process");
    expect(h.session(id)).toBe(old);
    expect(old.closed).toBe(false);
    old.push(toolResult);
    await endTurn(h, id);
    expect(await nextWake(await restart(), id)).toEqual(CALM);
  });

  it("a new conversation leaves the cut behind", async () => {
    const h = office();
    const id = await working(h);
    h.session(id).push(toolCall);
    await waitUntil(() => h.state(id) === "tool_executing", "tool runs");
    const before = h.mgr.getCurrentSessionId(id);
    await h.mgr.newConversation(id);
    await startTurn(h, id, "fresh start");
    expect(h.mgr.getCurrentSessionId(id)).not.toBe(before);
    await endTurn(h, id);
    expect(await nextWake(await restart(), id)).toEqual(CALM);
  });
});

describe("an engine that ends while the server runs", () => {
  for (const engine of ENGINES)
    it(`${engine}: at rest, the next wake gives no warning`, async () => {
      const h = office();
      const id = await atRest(h, engine);
      h.session(id).endStream();
      await waitUntil(() => !h.awake(id), "released");
      saveTranscripts();
      expect(await nextWake(h, id, AFTER_DEATH)).toEqual(CALM);
    });

  it("in a tool call of a turn of its own, the next wake warns", async () => {
    const h = office();
    const id = await atRest(h, "opencode");
    h.session(id).push(toolCall);
    await waitUntil(() => h.busy(id), "its own turn runs");
    h.session(id).endStream();
    await waitUntil(() => !h.awake(id), "released");
    expect(await nextWake(h, id, AFTER_DEATH)).toEqual(WARNED);
  });

  // Each engine's death in a turn, as its adapter reports it, and the two ends
  // of a stream that no adapter reported. The record of the turn is gone by
  // the restart, so only the saved fact can tell.
  const failed = (error: string): NormalizedEvent => ({
    kind: "turn_completed",
    status: "failed",
    error,
    engineDied: true,
  });
  const DEATHS: [string, Engine, (s: FakeSession) => void][] = [
    [
      "claude's process exits",
      "claude",
      (s) => {
        s.push({
          kind: "error",
          message: "Claude Code process exited with code 1",
          engineDied: true,
        });
        s.endStream();
      },
    ],
    // The desk then waits for the member, with no failure on its record, so no
    // other save takes the fact along.
    [
      "claude's process exits over its sign-in",
      "claude",
      (s) => {
        s.push({ kind: "auth_needed" });
        s.push({
          kind: "error",
          message: "401 Unauthorized",
          engineDied: true,
        });
        s.endStream();
      },
    ],
    [
      "codex's process exits",
      "codex",
      (s) => {
        s.push(failed("codex subprocess exited (code 1) mid-turn"));
        s.endStream();
      },
    ],
    [
      "opencode's server stops",
      "opencode",
      (s) => s.push(failed(OPENCODE_SERVER_STOPPED_FAILURE)),
    ],
    [
      "opencode's stream is lost",
      "opencode",
      (s) => s.push(failed(OPENCODE_EVENT_STREAM_LOST_FAILURE)),
    ],
    ["the stream ends", "claude", (s) => s.endStream()],
    ["the stream throws", "claude", (s) => s.failStream(new Error("cut"))],
  ];
  for (const [what, engine, die] of DEATHS)
    it(`in a turn, ${what}: the wake after a later restart warns`, async () => {
      const h = office();
      const id = await working(h, engine);
      die(h.session(id));
      await waitUntil(() => !h.busy(id), "the death");
      await pastClearDelay(h);
      expect(id in record()).toBe(false);
      expect(await nextWake(await restart(), id)).toEqual(WARNED);
    });

  // With no restart, the next turn tells of it, also when the slot stays live.
  // Not the last one: its fake keeps the slot and takes no further turn.
  for (const [what, engine, die] of DEATHS.slice(0, -1))
    it(`in a turn, ${what}: the next message warns, once`, async () => {
      const h = office();
      const id = await working(h, engine);
      saveTranscripts();
      die(h.session(id));
      await waitUntil(() => !h.busy(id), "the death");
      await pastClearDelay(h);
      expect(await nextWake(h, id, AFTER_DEATH)).toEqual(WARNED);
      expect(await nextWake(await restart(), id)).toEqual(CALM);
    });

  // The edit takes the agent out of error, so the idle sweep can release it.
  it("opencode's server stops in a turn, then an edit and an idle release: the next wake warns, once", async () => {
    const h = office();
    const id = await working(h, "opencode");
    h.session(id).push(failed(OPENCODE_SERVER_STOPPED_FAILURE));
    await waitUntil(() => h.state(id) === "error", "the death");
    await pastClearDelay(h);
    await h.mgr.editAgent(id, { effort: "low" }, "Morgan");
    expect(await h.mgr.demoteToLazy(id)).toBe(true);
    expect(await nextWake(h, id, AFTER_IDLE)).toEqual(WARNED);
    expect(await nextWake(await restart(), id)).toEqual(CALM);
  });

  // The engines die before the office sees its own stop signal.
  for (const engine of ENGINES)
    it(`${engine}: an agent in error after a turn the engine refused is at rest when a stop ends it`, async () => {
      const h = office();
      const id = await working(h, engine);
      h.session(id).completeTurn({ status: "failed", error: "refused" });
      await waitUntil(() => h.state(id) === "error", "refused");
      await pastClearDelay(h);
      expect(id in record()).toBe(false);
      if (engine === "claude")
        h.session(id).push({
          kind: "error",
          message: "Claude Code process terminated by signal SIGTERM",
          engineDied: true,
        });
      h.session(id).endStream();
      await settle();
      // A save for another agent takes along what the death left in memory.
      await spawn(h, engine, "Other");
      h.stopping.value = true;
      await pastClearDelay(h);
      expect(await nextWake(await restart(), id)).toEqual(CALM);
    });
});

// Codex can run a tool call with no turn: turns-in-flight.json does not name it.
describe("a tool call outside a turn", () => {
  it("open at the restart: the wake warns", async () => {
    const h = office();
    const id = await atRest(h);
    await engineSends(h, id, toolCall);
    expect(id in record()).toBe(false);
    expect(await nextWake(await restart(), id)).toEqual(WARNED);
  });

  it("ended before the restart: no warning", async () => {
    const h = office();
    const id = await atRest(h);
    await engineSends(h, id, toolCall);
    await engineSends(h, id, toolResult);
    expect(await nextWake(await restart(), id)).toEqual(CALM);
  });

  it("ended in the next turn: no warning", async () => {
    const h = office();
    const id = await atRest(h);
    await engineSends(h, id, toolCall);
    await startTurn(h, id, "second work");
    await engineSends(h, id, toolResult);
    await endTurn(h, id);
    expect(await nextWake(await restart(), id)).toEqual(CALM);
  });

  it("the server's stop ends it: the wake warns", async () => {
    const h = office();
    const id = await atRest(h);
    await engineSends(h, id, toolCall);
    h.stopping.value = true;
    await engineSends(h, id, toolResult);
    expect(await nextWake(await restart(), id)).toEqual(WARNED);
  });

  it("the process dies in it: the next wake warns", async () => {
    const h = office();
    const id = await atRest(h);
    await engineSends(h, id, toolCall);
    expect(h.busy(id)).toBe(false);
    h.session(id).endStream();
    await waitUntil(() => !h.awake(id), "released");
    expect(await nextWake(h, id, AFTER_DEATH)).toEqual(WARNED);
  });

  it("its end does not hide an earlier cut that no turn told of", async () => {
    const id = await atRest(office());
    wokenAndCut(id);
    const h = await restart();
    await callStarts(h, id);
    await engineSends(h, id, toolCall);
    await engineSends(h, id, toolResult);
    expect(await nextWake(await restart(), id)).toEqual(WARNED);
  });

  for (const called of [false, true])
    it(`cut by the idle release${called ? ", then a call with no words" : ""}: the wake after a restart warns`, async () => {
      const h = office();
      const id = await atRest(h);
      await engineSends(h, id, toolCall);
      setSystemTime(new Date(Date.now() + BACKGROUND_HOLD_MS + 60_000));
      expect(await h.mgr.demoteToLazy(id)).toBe(true);
      setSystemTime();
      // A save for another agent writes this one's record again.
      await spawn(h, "codex", "Other");
      if (called) await callStarts(h, id);
      expect(await nextWake(await restart(), id)).toEqual(WARNED);
    });
});

it("a pick of another conversation leaves the warning behind", async () => {
  const first = office();
  const id = await atRest(first);
  const older = first.session(id).sessionId;
  await first.mgr.newConversation(id);
  await startTurn(first, id, "current work");

  const h = await restart();
  void h.mgr.sendMessage(id, "/resume");
  await waitUntil(
    () => h.mgr.getAgent(id)?.pendingPrompt === "resume",
    "picker open",
  );
  const choices = h.mgr
    .getPendingInteractions()
    .find((i) => i.agentId === id)!
    .choices.map((c) => c.value);
  expect(choices).toContain(older);
  await h.mgr.sendMessage(id, String(choices.indexOf(older) + 1));
  expect(h.mgr.getCurrentSessionId(id)).toBe(older);
  expect(await nextWake(await restart(), id)).toEqual(CALM);
});
