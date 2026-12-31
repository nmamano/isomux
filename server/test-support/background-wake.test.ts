// The wake of an agent whose background work a server restart ended while it
// had no turn (server/restart-wake.ts, task 222b47f7). Same seam as
// restart-wake.test.ts, which owns the wake of a cut turn: a restart is a
// second manager on the same state root, built from agents.json as the office
// boots, and the timers run on an injected clock.
//
// Most cases let a first office run the work and then boot a second one. The
// cases that need many agents, or a record a running office takes long to
// make (a usage limit, a failure), start from an agents.json of their own.

import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { OfficeState } from "../../shared/office-state.ts";
import type {
  AgentInfo,
  BackgroundTask,
  LogEntry,
  RoomWire,
} from "../../shared/types.ts";
import { createAgentManager, type LimitResumeClock } from "../agent-manager.ts";
import { settingHandoffBriefPrompt } from "../auto-handoff.ts";
import { STATE_ROOT } from "../config.ts";
import { claudeProjectDir } from "../cwd-utils.ts";
import { translatorForLanguage } from "../i18n.ts";
import type { EventHandler } from "../internal-types.ts";
import { loadAgents, type PersistedAgent } from "../persistence.ts";
import {
  RESTART_BACKGROUND_WAKE_TEXT,
  RESTART_WAKE_AGAIN_MS,
  RESTART_WAKE_BATCH,
  RESTART_WAKE_BOOT_DELAY_MS,
  RESTART_WAKE_CLEAR_DELAY_MS,
  RESTART_WAKE_INTERVAL_MS,
  RESTART_WAKE_TEXT,
} from "../restart-wake.ts";
import { FakeBackend, type FakeSessionConfig } from "./fake-backend.ts";
import {
  clearTestManagedOfficeEnv,
  setTestManagedOfficeEnv,
} from "./managed-office-env.ts";
import { settle } from "./settle.ts";
import { removeStateDir } from "./temp-state.ts";

const RECORD_FILE = join(STATE_ROOT, "background-wake", "turns-in-flight.json");
const CLAUDE_HOME = join(STATE_ROOT, "claude-home-background-wake");
const HOUR = 60 * 60_000;
const en = translatorForLanguage("en");
const RESUMED = en.t("systemEntries.restartWake.resumed");
const AFTER_RESTART = en.t("systemEntries.wake.afterRestart");
const rooms: RoomWire[] = [
  { id: "room-a", name: "room-a", prompt: null, canCloseWhenEmpty: false },
];
type Engine = AgentInfo["agentType"];

const WORK = [
  { id: "b1", kind: "command" as const, label: "bun run safe-push" },
  { id: "a1", kind: "agent" as const, label: "Review the diff" },
];
const namesWork = (text: string) =>
  WORK.filter((w) => text.includes(w.label)).length;

const activeFakes: FakeBackend[] = [];
beforeEach(() => {
  removeStateDir(STATE_ROOT);
  mkdirSync(STATE_ROOT, { recursive: true });
});
afterEach(() => {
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

function fakeClock(start: number) {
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
        await new Promise((r) => setTimeout(r, 0));
      }
      now = end;
    },
  };
  return clock;
}

interface OfficeOpts {
  session?: FakeSessionConfig;
  // The office's time at its boot. Defaults to the real time.
  bootAt?: number;
  // How the run before ended (server/stop-mark.ts). Defaults to a crash.
  afterCleanStop?: boolean;
}

function office(
  initialRooms: Parameters<typeof createAgentManager>[0]["initialRooms"] = [],
  opts: OfficeOpts = {},
) {
  const signedOut = { value: false };
  const fake = new FakeBackend({ session: opts.session });
  // OpenCode is the engine that can be signed out.
  const openCode = new FakeBackend({
    session: opts.session,
    signedOut: () => signedOut.value,
  });
  activeFakes.push(fake, openCode);
  const clock = fakeClock(opts.bootAt ?? Date.now());
  const logs: LogEntry[] = [];
  const stopping = { value: false };
  const sink: EventHandler = (e) => {
    const ev = e as { type?: string; entry?: LogEntry };
    if (ev.type === "log_entry" && ev.entry) logs.push(ev.entry);
  };
  const mgr = createAgentManager({
    resolveBackend: (engine) => (engine === "opencode" ? openCode : fake),
    officeState: new OfficeState({ rooms }),
    initialRooms,
    eventSink: sink,
    restartWakeClock: clock,
    // Never moved: a pending resume stays pending.
    limitResumeClock: fakeClock(Date.now()),
    turnsInFlightFile: RECORD_FILE,
    serverStopping: () => stopping.value,
    takeCleanStop: () => opts.afterCleanStop ?? false,
  });
  mgr.configureAgentTurnDeps();
  const sessions = (id: string) =>
    [...fake.sessions, ...openCode.sessions].filter(
      (s) => s.opts.agentId === id,
    );
  const session = (id: string) => sessions(id).at(-1)!;
  const sent = (id: string) =>
    sessions(id).flatMap((s) => s.sent.map((m) => m.text));
  const count = (id: string, text: string) =>
    sent(id).filter((t) => t.split("\n").includes(text)).length;
  return {
    mgr,
    clock,
    stopping,
    signedOut,
    sessions,
    session,
    sent,
    wakes: (id: string) => count(id, RESTART_BACKGROUND_WAKE_TEXT),
    cutTurnWakes: (id: string) => count(id, RESTART_WAKE_TEXT),
    lines: (id: string) =>
      logs
        .filter((e) => e.agentId === id)
        .map((e) => `${e.kind}: ${e.content}`),
    busy: (id: string) => {
      const state = mgr.getAgent(id)?.state;
      return state === "thinking" || state === "tool_executing";
    },
  };
}
type Office = ReturnType<typeof office>;

async function spawn(
  h: Office,
  engine: Engine = "claude",
  name = "Receiver",
): Promise<string> {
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

async function startTurn(h: Office, id: string, text: string) {
  void h.mgr.sendMessage(id, text);
  await waitUntil(
    () => h.busy(id) && h.sent(id).some((t) => t.includes(text)),
    `turn "${text}" running`,
  );
}
async function endTurn(h: Office, id: string) {
  h.session(id).completeTurn({ text: "done" });
  await waitUntil(() => !h.busy(id), "turn ended");
}
// What the agent reads with the member's next message.
async function nextTurn(h: Office, id: string, text = "a member's message") {
  await startTurn(h, id, text);
  await endTurn(h, id);
  return h.sent(id).find((t) => t.includes(text))!;
}
async function startWork(h: Office, id: string) {
  h.session(id).push({ kind: "background_tasks", tasks: WORK });
  await waitUntil(
    () => h.mgr.getAgent(id)?.backgroundTasks?.length === WORK.length,
    "work running",
  );
}
// Past the delay after which an ended turn leaves its record.
async function pastClearDelay(h: Office) {
  await h.clock.advance(RESTART_WAKE_CLEAR_DELAY_MS);
  await settle();
}
// An idle agent whose session runs WORK.
async function idleWithWork(h: Office, engine?: Engine, name?: string) {
  const id = await spawn(h, engine, name);
  await startTurn(h, id, "start");
  await startWork(h, id);
  await endTurn(h, id);
  await h.clock.advance(RESTART_WAKE_CLEAR_DELAY_MS);
  await waitUntil(() => turnRecord(id) === undefined, "turn record gone");
  return id;
}

const turnRecord = (id: string): { restartWake?: true } | undefined =>
  existsSync(RECORD_FILE)
    ? (
        JSON.parse(readFileSync(RECORD_FILE, "utf-8")) as Record<
          string,
          { restartWake?: true }
        >
      )[id]
    : undefined;

// The service manager's stop: the signal, then each engine dies with its work.
async function stop(h: Office, ...ids: string[]) {
  h.stopping.value = true;
  for (const id of ids) {
    const s = h.session(id);
    s.push({ kind: "background_tasks", tasks: [] });
    s.failStream(new Error("process exited with code 143"));
    await waitUntil(
      () => !h.busy(id) && !h.mgr.getAgent(id)?.backgroundTasks,
      "engine died",
    );
  }
}

type Rooms = ReturnType<typeof loadAgents>;
// The next boot on the same state root. The office before it is left as it is.
async function boot(
  opts: OfficeOpts & {
    from?: Rooms;
    signedOut?: boolean;
    beforeReplay?: () => void;
  } = {},
): Promise<Office> {
  const loaded = opts.from ?? loadAgents();
  // A Claude agent resumes the session file on disk.
  setTestManagedOfficeEnv({ CLAUDE_CONFIG_DIR: CLAUDE_HOME });
  const dir = claudeProjectDir(STATE_ROOT, { CLAUDE_CONFIG_DIR: CLAUDE_HOME });
  mkdirSync(dir, { recursive: true });
  for (const a of loaded.flatMap((r) => r.agents))
    if (a.agentType === "claude" && a.lastSessionId)
      writeFileSync(join(dir, `${a.lastSessionId}.jsonl`), "");
  const h = office(loaded, opts);
  h.signedOut.value = opts.signedOut ?? false;
  await h.mgr.restoreAgents({ beforeReplay: opts.beforeReplay });
  return h;
}
// The enabling state of the cases below that end with no wake.
function expectOwed(id: string) {
  const agent = loadAgents()
    .flatMap((r) => r.agents)
    .find((a) => a.id === id);
  expect(agent?.backgroundWakeOwed).toBe(true);
}
async function toFirstWakes(h: Office) {
  await h.clock.advance(RESTART_WAKE_BOOT_DELAY_MS);
}
// All the time a wake could come in, and its effects.
async function muchLater(h: Office) {
  await h.clock.advance(10 * HOUR);
  await settle();
}

// An agents.json of the test's own. Every agent ran WORK until the restart
// and is owed a wake for it, less what `over` changes.
function saved(id: string, over: Partial<PersistedAgent> = {}): PersistedAgent {
  return {
    id,
    name: id,
    desk: 0,
    cwd: STATE_ROOT,
    outfit: {
      hat: "none",
      color: "#ffffff",
      hair: "#000000",
      hairStyle: "short",
      skin: "#ffffff",
      beard: "none",
      accessory: null,
    },
    permissionMode: "default",
    modelFamily: "opus",
    agentType: "codex",
    topic: null,
    customInstructions: null,
    userId: null,
    lastSessionId: `s-${id}`,
    backgroundTasks: workFrom(Date.now() - HOUR),
    backgroundWakeOwed: true,
    ...over,
  };
}
const workFrom = (startedAt: number): BackgroundTask[] =>
  WORK.map((w) => ({ ...w, startedAt }));
const roomOf = (...agents: PersistedAgent[]): Rooms => [
  { id: "room-a", name: "room-a", prompt: null, agents },
];

describe("an idle agent whose background work a restart ended", () => {
  for (const engine of ["claude", "codex", "opencode"] as const) {
    it(`${engine}: one wake that names the work, and one line for the member; the next message names nothing`, async () => {
      const h1 = office();
      const id = await idleWithWork(h1, engine);
      const quiet = await spawn(h1, engine, "Quiet");
      await nextTurn(h1, quiet);
      await pastClearDelay(h1);
      await stop(h1, id, quiet);

      const h2 = await boot();
      await h2.clock.advance(RESTART_WAKE_BOOT_DELAY_MS - 1);
      await settle();
      expect(h2.sessions(id).length).toBe(0);
      await h2.clock.advance(1);
      await waitUntil(() => h2.wakes(id) === 1, "woken");
      await waitUntil(() => h2.busy(id), "woken turn running");

      expect(h2.session(id).isResume).toBe(true);
      const [text] = h2.sent(id);
      expect(text).toContain(AFTER_RESTART);
      expect(namesWork(text)).toBe(WORK.length);
      expect(text).not.toContain(RESTART_WAKE_TEXT);
      // No turn was cut, and the member reads neither that nor the agent's
      // own notice.
      expect(h2.lines(id)).toHaveLength(1);
      expect(h2.lines(id)[0]).toStartWith("system: ");
      expect(namesWork(h2.lines(id)[0])).toBe(WORK.length);
      expect(h2.lines(id)[0]).not.toContain(AFTER_RESTART);
      expect(h2.lines(id)[0]).not.toContain(RESUMED);
      // The next boot does not wake this turn again.
      expect(turnRecord(id)?.restartWake).toBe(true);

      await endTurn(h2, id);
      await pastClearDelay(h2);
      expect(turnRecord(id)).toBeUndefined();
      expect(namesWork(await nextTurn(h2, id))).toBe(0);
      await muchLater(h2);
      expect(h2.wakes(id)).toBe(1);
      expect(h2.sessions(quiet).length).toBe(0);
    });
  }

  it("a crash, with no stop signal: the agent is woken too", async () => {
    const h1 = office();
    const id = await idleWithWork(h1);
    const h2 = await boot();
    await toFirstWakes(h2);
    await waitUntil(() => h2.wakes(id) === 1, "woken");
    expect(namesWork(h2.sent(id)[0])).toBe(WORK.length);
  });

  it("a turn cut with work running: the one wake of a cut turn, which names the work", async () => {
    const h1 = office();
    const id = await idleWithWork(h1);
    await startTurn(h1, id, "more work");
    await stop(h1, id);

    const h2 = await boot();
    await toFirstWakes(h2);
    await waitUntil(() => h2.cutTurnWakes(id) === 1, "woken");
    expect(namesWork(h2.sent(id)[0])).toBe(WORK.length);
    await endTurn(h2, id);
    await muchLater(h2);
    expect(h2.sent(id)).toHaveLength(1);
  });

  it("messages that wait at the boot: the wake goes at once, with them", async () => {
    const h1 = office();
    const id = await idleWithWork(h1);
    h1.mgr._testHoldQueue(id);
    expect(
      h1.mgr.enqueueMessage(id, { sender: { kind: "user" }, text: "a note" })
        .ok,
    ).toBe(true);
    await stop(h1);

    const h2 = await boot();
    await waitUntil(() => h2.sent(id).length === 1, "queue replayed");
    expect(h2.wakes(id)).toBe(1);
    expect(h2.sent(id)[0]).toContain("a note");
    await endTurn(h2, id);
    await muchLater(h2);
    expect(h2.sent(id)).toHaveLength(1);
  });

  it("cut turns go first, then the background wakes, oldest work first, a few at a time in one count", async () => {
    const t = Date.now() - HOUR;
    mkdirSync(dirname(RECORD_FILE), { recursive: true });
    writeFileSync(RECORD_FILE, JSON.stringify({ cut: { since: t + 9 } }));
    const work = (n: number) => ({ backgroundTasks: workFrom(t + n) });
    const h = await boot({
      from: roomOf(
        saved("d", work(4)),
        saved("a", work(1)),
        saved("c", work(3)),
        saved("b", work(2)),
        saved("cut", {
          backgroundTasks: undefined,
          backgroundWakeOwed: undefined,
        }),
      ),
    });
    const woken = () =>
      ["cut", "a", "b", "c", "d"].filter((id) => h.sent(id).length > 0);
    expect(RESTART_WAKE_BATCH).toBe(3);
    await toFirstWakes(h);
    await waitUntil(() => woken().length >= 3, "first batch");
    await settle();
    expect(woken()).toEqual(["cut", "a", "b"]);
    await h.clock.advance(RESTART_WAKE_INTERVAL_MS);
    await waitUntil(() => woken().length === 5, "second batch");
  });
});

describe("a background wake that is still owed", () => {
  it("a boot that ends before the wake goes out leaves it to the next boot", async () => {
    const h1 = office();
    const id = await idleWithWork(h1);
    await stop(h1, id);
    const h2 = await boot();
    expect(h2.sessions(id).length).toBe(0);

    const h3 = await boot();
    await toFirstWakes(h3);
    await waitUntil(() => h3.wakes(id) === 1, "woken by the third office");
    expect(namesWork(h3.sent(id)[0])).toBe(WORK.length);
  });

  // The boot writes agents.json before it plans the wakes.
  it("a boot that dies between its first save and its plan leaves it too", async () => {
    const h1 = office();
    const id = await idleWithWork(h1);
    await stop(h1, id);
    let left: Rooms | undefined;
    await boot({ beforeReplay: () => (left = loadAgents()) });
    rmSync(RECORD_FILE, { force: true });

    const h3 = await boot({ from: left! });
    await toFirstWakes(h3);
    await waitUntil(() => h3.wakes(id) === 1, "woken");
  });

  it("a member's message before it: the agent reads of the work with it, and no wake follows, also not after a restart", async () => {
    const h1 = office();
    const id = await idleWithWork(h1);
    await stop(h1, id);
    const h2 = await boot();
    expectOwed(id);
    expect(namesWork(await nextTurn(h2, id))).toBe(WORK.length);
    await muchLater(h2);
    expect(h2.wakes(id)).toBe(0);
    // Work that a release ends owes no wake, so only a wake still owed from
    // the first restart could come now.
    await startWork(h2, id);
    expect(await h2.mgr.demoteToLazy(id)).toBe(true);
    await pastClearDelay(h2);

    const h3 = await boot();
    await muchLater(h3);
    expect(h3.sessions(id).length).toBe(0);
  });

  it("a new conversation before it: no wake, also not after a restart", async () => {
    const h1 = office();
    const id = await idleWithWork(h1);
    await stop(h1, id);
    const h2 = await boot();
    expectOwed(id);
    await h2.mgr.newConversation(id);
    await muchLater(h2);
    expect(h2.sessions(id).length).toBe(0);

    const h3 = await boot();
    await muchLater(h3);
    expect(h3.sessions(id).length).toBe(0);
  });

  it("a member's pick of another conversation before it: no wake reaches that one, also not after a restart", async () => {
    const h1 = office();
    const id = await spawn(h1, "codex");
    await nextTurn(h1, id, "older work");
    const older = h1.session(id).sessionId;
    await h1.mgr.newConversation(id);
    await startTurn(h1, id, "current work");
    await startWork(h1, id);
    await endTurn(h1, id);
    await pastClearDelay(h1);
    await stop(h1, id);

    const h2 = await boot();
    expectOwed(id);
    void h2.mgr.sendMessage(id, "/resume");
    await waitUntil(
      () => h2.mgr.getAgent(id)?.pendingPrompt === "resume",
      "picker open",
    );
    const choices = h2.mgr
      .getPendingInteractions()
      .find((i) => i.agentId === id)!
      .choices.map((c) => c.value);
    expect(choices).toContain(older);
    await h2.mgr.sendMessage(id, String(choices.indexOf(older) + 1));
    expect(h2.mgr.getCurrentSessionId(id)).toBe(older);
    await muchLater(h2);
    expect(h2.sent(id)).toEqual([]);

    const h3 = await boot();
    await muchLater(h3);
    expect(h3.sent(id)).toEqual([]);
    expect(namesWork(await nextTurn(h3, id))).toBe(0);
  });

  // The change starts the process, so the wake finds one that runs.
  it("a member's change of a setting before it: the wake still names the work, and the member still reads one line of it", async () => {
    const h1 = office();
    const id = await idleWithWork(h1);
    await stop(h1, id);
    const h2 = await boot();
    expectOwed(id);
    await h2.mgr.editAgent(id, { effort: "low" });
    await waitUntil(() => h2.sessions(id).length === 1, "process started");
    expect(h2.sent(id)).toEqual([]);

    await toFirstWakes(h2);
    await waitUntil(() => h2.wakes(id) === 1, "woken");
    expect(namesWork(h2.sent(id)[0])).toBe(WORK.length);
    const lines = h2.lines(id).filter((l) => namesWork(l) > 0);
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain(AFTER_RESTART);
    await endTurn(h2, id);
    expect(namesWork(await nextTurn(h2, id))).toBe(0);
  });

  // The change hands off, and its brief turn must not read that a restart cut
  // a turn: the agent had none.
  it("a change of engine before it: the brief turn hears of no cut turn, and no wake follows", async () => {
    const BRIEF = "BRIEF-TEXT: finish step 4.";
    const h1 = office();
    const id = await idleWithWork(h1, "claude");
    const from = h1.session(id).sessionId;
    await stop(h1, id);
    const h2 = await boot({
      session: {
        onSend: (text, _a, s) => {
          if (text.includes("[settings handoff: ") && !text.includes(BRIEF))
            setTimeout(() => s.completeTurn({ text: BRIEF }), 0);
        },
      },
    });
    expectOwed(id);
    await h2.mgr.editAgent(id, { agentType: "codex" });
    await waitUntil(
      () => h2.sent(id).some((t) => t.includes(BRIEF)),
      "handed off",
    );
    const prompt = (cutTurn: boolean) =>
      settingHandoffBriefPrompt(
        {
          change: { kind: "engine", from: "claude", to: "codex" },
          previousSessionId: from,
          cutTurn,
        },
        id,
      );
    expect(prompt(true)).not.toContain(prompt(false));
    expect(h2.sent(id).filter((t) => t.includes(prompt(false)))).toHaveLength(
      1,
    );
    await endTurn(h2, id);
    await muchLater(h2);
    expect(h2.wakes(id)).toBe(0);
  });
});

// No wake comes, so the member's message is the first to find the process
// that the change started. A second change replaces a live process.
describe("work that ended with its process, then two changes of a setting", () => {
  const ENDS = {
    "an idle release": {
      end: async (h: Office, id: string) =>
        expect(await h.mgr.demoteToLazy(id)).toBe(true),
      cause: en.t("systemEntries.wake.idle"),
    },
    "a failed stream": {
      end: async (h: Office, id: string) => {
        h.session(id).failStream(new Error("ECONNRESET"));
        await waitUntil(() => !h.mgr.getAgent(id)?.backgroundTasks, "failed");
      },
      cause: en.t("systemEntries.wake.afterBackendEnded"),
    },
  };
  for (const [what, { end, cause }] of Object.entries(ENDS)) {
    it(`${what}: the next message names the work and the cause, once, and the member reads one line`, async () => {
      const h = office();
      const id = await idleWithWork(h);
      await end(h, id);
      for (const effort of ["low", "medium"] as const)
        await h.mgr.editAgent(id, { effort });
      expect(h.sessions(id).length).toBe(3);

      const text = await nextTurn(h, id);
      expect(namesWork(text)).toBe(WORK.length);
      expect(text).toContain(cause);
      const lines = h.lines(id).filter((l) => namesWork(l) > 0);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(cause);
      expect(namesWork(await nextTurn(h, id, "another message"))).toBe(0);
    });
  }
});

describe("no background wake", () => {
  // The work ended with the process long before the restart.
  const EARLIER_ENDS = {
    "an idle release": async (h: Office, id: string) =>
      expect(await h.mgr.demoteToLazy(id)).toBe(true),
    "an engine that died": async (h: Office, id: string) => {
      h.session(id).endStream();
      await waitUntil(() => h.mgr.getAgent(id)?.dormant === true, "released");
    },
  };
  for (const [what, end] of Object.entries(EARLIER_ENDS)) {
    it(`for work that ${what} ended before the restart: the next message names it`, async () => {
      const h1 = office();
      const id = await idleWithWork(h1);
      const control = await idleWithWork(h1, "claude", "Control");
      await end(h1, id);
      await pastClearDelay(h1);
      await stop(h1, control);

      const h2 = await boot();
      await muchLater(h2);
      expect(h2.wakes(control)).toBe(1);
      expect(h2.sessions(id).length).toBe(0);
      expect(namesWork(await nextTurn(h2, id))).toBe(WORK.length);
    });
  }

  // On an engine that stops a turn in place, the work goes on after the Stop.
  it("for an agent whose last turn a member stopped; a later turn makes it owed again", async () => {
    const h1 = office([], { session: { abortInPlace: true } });
    const stopTurn = async (id: string) => {
      await startTurn(h1, id, "a turn to stop");
      const stopped = h1.mgr.abort(id);
      h1.session(id).completeTurn({ status: "interrupted" });
      expect(await stopped).toEqual({ ok: true });
      await pastClearDelay(h1);
      expect(h1.sessions(id).length).toBe(1);
      expect(h1.mgr.getAgent(id)?.backgroundTasks).toHaveLength(WORK.length);
    };
    const stopped = await idleWithWork(h1, "codex", "Stopped");
    const again = await idleWithWork(h1, "codex", "Again");
    await stopTurn(stopped);
    await stopTurn(again);
    await nextTurn(h1, again, "go on");
    await pastClearDelay(h1);
    await stop(h1, stopped, again);

    const h2 = await boot();
    await muchLater(h2);
    expect(h2.wakes(again)).toBe(1);
    expect(h2.sessions(stopped).length).toBe(0);
    expect(namesWork(await nextTurn(h2, stopped))).toBe(WORK.length);
  });

  it("for an agent that waits for a usage limit, failed, is signed out, has no conversation, or has an older server's record; the list stays for the next message", async () => {
    const h = await boot({
      signedOut: true,
      from: roomOf(
        saved("control"),
        saved("limit", { limitResumeAt: Date.now() + 5 * HOUR }),
        saved("failed", {
          failure: { since: Date.now(), content: "it broke", memberIds: [] },
        }),
        saved("signedOut", { agentType: "opencode" }),
        saved("blank", { lastSessionId: null }),
        saved("older", { backgroundWakeOwed: undefined }),
      ),
    });
    await muchLater(h);
    expect(h.wakes("control")).toBe(1);
    const held = ["limit", "failed", "signedOut", "blank", "older"];
    expect(held.filter((id) => h.sessions(id).length > 0)).toEqual([]);

    h.signedOut.value = false;
    for (const id of held.filter((id) => id !== "blank"))
      expect({ id, names: namesWork(await nextTurn(h, id)) }).toEqual({
        id,
        names: WORK.length,
      });
  });

  // A woken agent starts the work again and ends its turn. If that work takes
  // the server down, the next boot must not wake the agent into a loop.
  describe("for an agent that a restart wake started lately", () => {
    // An office that woke `id` after a restart. The agent started its work
    // again in that turn, and the server went down with it.
    async function wokenAndDownAgain(kind: "background" | "cut turn") {
      const h1 = office();
      const id = await idleWithWork(h1);
      if (kind === "cut turn") await startTurn(h1, id, "more work");
      await stop(h1, id);
      const h2 = await boot();
      await toFirstWakes(h2);
      await waitUntil(() => h2.busy(id), "woken");
      expect(kind === "cut turn" ? h2.cutTurnWakes(id) : h2.wakes(id)).toBe(1);
      const wokenAt = h2.clock.now();
      await startWork(h2, id);
      await endTurn(h2, id);
      await pastClearDelay(h2);
      expect(turnRecord(id)).toBeUndefined();
      return { id, wokenAt, office: h2 };
    }

    for (const kind of ["background", "cut turn"] as const) {
      it(`${kind} wake: none within the hour, and the list stays`, async () => {
        const { id, wokenAt } = await wokenAndDownAgain(kind);
        const h3 = await boot({ bootAt: wokenAt + RESTART_WAKE_AGAIN_MS - 1 });
        await muchLater(h3);
        expect(h3.sessions(id).length).toBe(0);
        expect(namesWork(await nextTurn(h3, id))).toBe(WORK.length);
      });

      it(`${kind} wake, then a clean stop within the hour: one more wake; then a crash: none`, async () => {
        const { id, wokenAt, office: h2 } = await wokenAndDownAgain(kind);
        await stop(h2, id);
        const h3 = await boot({ bootAt: wokenAt + 1, afterCleanStop: true });
        await toFirstWakes(h3);
        await waitUntil(() => h3.wakes(id) === 1, "woken again");
        await waitUntil(() => h3.busy(id), "woken turn running");
        expect(namesWork(h3.sent(id)[0])).toBe(WORK.length);
        const wokenAgainAt = h3.clock.now();
        await startWork(h3, id);
        await endTurn(h3, id);
        await muchLater(h3);
        expect(h3.sent(id)).toHaveLength(1);

        expectOwed(id);
        const h4 = await boot({
          bootAt: wokenAgainAt + RESTART_WAKE_AGAIN_MS - 1,
        });
        await muchLater(h4);
        expect(h4.sessions(id).length).toBe(0);
      });
    }

    it("a clean stop, then a crash before the wake goes out: the wake goes once", async () => {
      const { id, wokenAt, office: h2 } = await wokenAndDownAgain("background");
      await stop(h2, id);
      const h3 = await boot({ bootAt: wokenAt + 1, afterCleanStop: true });
      expect(h3.sessions(id).length).toBe(0);

      const h4 = await boot({ bootAt: wokenAt + 2 });
      await toFirstWakes(h4);
      await waitUntil(() => h4.wakes(id) === 1, "woken");
      await endTurn(h4, id);
      await muchLater(h4);
      expect(h4.sent(id)).toHaveLength(1);
    });

    it("a restart after that time wakes it again", async () => {
      const { id, wokenAt } = await wokenAndDownAgain("background");
      const h3 = await boot({ bootAt: wokenAt + RESTART_WAKE_AGAIN_MS });
      await toFirstWakes(h3);
      await waitUntil(() => h3.wakes(id) === 1, "woken again");
    });
  });
});

// The record of a woken turn says "already woken" when a restart cuts it. The
// background list beside it must not bring a wake back, however late the boot.
describe("a woken turn that a restart cuts with work running", () => {
  // `cut`: its woken turn was cut. `control`: its woken turn had ended.
  async function wokenTurnCut() {
    const h1 = office();
    const cut = await idleWithWork(h1);
    const control = await idleWithWork(h1, "claude", "Control");
    await stop(h1, cut, control);
    const h2 = await boot();
    await toFirstWakes(h2);
    await waitUntil(() => h2.busy(cut) && h2.busy(control), "woken");
    await startWork(h2, cut);
    await startWork(h2, control);
    await endTurn(h2, control);
    await pastClearDelay(h2);
    await stop(h2, cut, control);
    expect(turnRecord(cut)?.restartWake).toBe(true);
    const bootAt = h2.clock.now() + 2 * RESTART_WAKE_AGAIN_MS;
    return { cut, control, bootAt };
  }

  it("gets no wake at all", async () => {
    const { cut, control, bootAt } = await wokenTurnCut();
    const h3 = await boot({ bootAt });
    await muchLater(h3);
    expect(h3.wakes(control)).toBe(1);
    expect(h3.sessions(cut).length).toBe(0);
  });

  it("gets one wake after a clean stop, that of a cut turn; none when a crash cuts that one", async () => {
    const { cut, bootAt } = await wokenTurnCut();
    const h3 = await boot({ bootAt, afterCleanStop: true });
    await toFirstWakes(h3);
    await waitUntil(() => h3.cutTurnWakes(cut) === 1, "woken");
    await waitUntil(() => h3.busy(cut), "woken turn running");
    expect(namesWork(h3.sent(cut)[0])).toBe(WORK.length);
    await muchLater(h3);
    expect(h3.sent(cut)).toHaveLength(1);
    expect(h3.wakes(cut)).toBe(0);
    expect(turnRecord(cut)?.restartWake).toBe(true);

    const h4 = await boot({ bootAt: h3.clock.now() });
    await muchLater(h4);
    expect(h4.sessions(cut).length).toBe(0);
  });
});
