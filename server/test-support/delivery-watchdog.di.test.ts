// The queue watchdog on a delivery that hangs (sweepStuckFlushes, GitHub #134,
// task 20832b49): new sessions, then a new shared server when the engine has
// one, then it stops and says so. The messages stay queued, and what it let go
// of never comes back.
//
// Seam: createAgentManager with a FakeBackend whose send() waits for the test,
// also after close(): the engine that nothing in the office can end. The date
// moves a minute at a time with one sweep each, as the office sweeps. The wait
// for a server with a new key is in delivery-account-wait.di.test.ts.

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  setSystemTime,
  spyOn,
} from "bun:test";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { OfficeState } from "../../shared/office-state.ts";
import type { AgentInfo, LogEntry } from "../../shared/types.ts";
import { createAgentManager, type LimitResumeClock } from "../agent-manager.ts";
import { STATE_ROOT } from "../config.ts";
import {
  SERVER_REPLACE_LIMIT_MS,
  UNTAKEN_SEND_STUCK_MS,
} from "../delivery-attempt.ts";
import { drivenClock } from "../backends/opencode/fake-opencode-v2.ts";
import {
  FakeBackend,
  FakeSharedServer,
  type FakeSession,
} from "./fake-backend.ts";
import { recordGoneSender } from "./gone-sender.ts";
import { settle } from "./settle.ts";
import { resetStateRoot } from "./temp-state.ts";

const ROOM = "room-watchdog";
const MEMBER = "tester";
const STALLED = "systemEntries.deliveryStalled";
const GAVE_UP = "systemEntries.deliveryGaveUp";
const SERVER_WAIT = "systemEntries.serverWait";
const SETTINGS_BLOCK = "--- begin isomux: settings-notice ---";
const MINUTE = 60_000;
// How long the office waits for a closed session to end.
const DRAIN_MS = 10;

const undo: (() => void)[] = [];
beforeEach(() => {
  resetStateRoot(STATE_ROOT);
  recordGoneSender("agent-other");
});
afterEach(() => {
  setSystemTime();
  for (const fn of undo.splice(0).reverse()) fn();
});

// Counts polls: the date stands still in these cases.
async function until(pred: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 1_000; i++) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 3));
  }
  throw new Error(`timed out: ${label}`);
}

// The recovery of a failed turn waits on this clock: runAll ends the wait.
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

type Office = ReturnType<typeof office>;

function office(server?: FakeSharedServer) {
  const engine = {
    // Whether the engine takes what it gets and answers it.
    answers: false,
    // For a session at its send.
    onSend: (_s: FakeSession, _text: string) => {},
  };
  const fake = new FakeBackend({
    ...(server ? { sharedServer: server } : {}),
    newSessionId: () => crypto.randomUUID(),
    forkResult: {
      kind: "fork",
      sessionId: crypto.randomUUID(),
      forkedFromSessionId: "first",
    },
    sessionMessages: [
      { uuid: "u-1", role: "user", text: `[${MEMBER}] first` },
      { uuid: "a-1", role: "assistant", text: "ok" },
    ],
    session: {
      manualSend: true,
      reportsSend: true,
      onSend: (text, _a, s) => {
        engine.onSend(s, text);
        if (engine.answers)
          setTimeout(() => {
            s.releaseSends();
            s.completeTurn({ text: "ok" });
          }, 0);
      },
    },
  });
  const deathClock = heldClock();
  const deliveryClock = drivenClock();
  const mgr = createAgentManager({
    resolveBackend: () => fake,
    officeState: new OfficeState({
      rooms: [{ id: ROOM, name: ROOM, prompt: null }],
    }),
    initialRooms: [],
    restartWakeClock: deathClock.clock,
    deliveryClock: deliveryClock.scheduler,
  });
  mgr.configureAgentTurnDeps();
  mgr._testSetConsumerDrainTimeout(DRAIN_MS);
  undo.push(() => {
    for (const s of fake.sessions) {
      s.close();
      s.releaseSends();
    }
  });
  setSystemTime(new Date());

  // Each minute one sweep, until one acts. Returns the minutes.
  const untilItActs = async (limit = 60): Promise<number> => {
    for (let minute = 1; minute <= limit; minute++) {
      setSystemTime(new Date(Date.now() + MINUTE));
      if (await mgr.sweepStuckFlushes()) {
        await settle();
        return minute;
      }
    }
    throw new Error(`the watchdog did nothing for ${limit} minutes`);
  };
  const quietFor = async (minutes: number) => {
    for (let minute = 0; minute < minutes; minute++) {
      setSystemTime(new Date(Date.now() + MINUTE));
      expect(await mgr.sweepStuckFlushes()).toBe(0);
    }
    await settle();
  };
  return {
    mgr,
    fake,
    engine,
    deliveryClock,
    untilItActs,
    quietFor,
    failedTurnRecoveries: deathClock.runAll,
  };
}

async function agent(
  o: Office,
  type: AgentInfo["agentType"] = "codex",
  name = "Receiver",
) {
  const info = await o.mgr.spawn(
    name,
    STATE_ROOT,
    "default",
    undefined,
    undefined,
    ROOM,
    undefined,
    type === "opencode" ? "gate/gate-model" : undefined,
    undefined,
    undefined,
    type,
  );
  if (!info) throw new Error("spawn returned null");
  const { id } = info;
  const sessions = () => o.fake.sessions.filter((s) => s.opts.agentId === id);
  const logs = (): LogEntry[] => o.mgr.getAgentLogs(id);
  const a = {
    id,
    sessions,
    last: () => sessions().at(-1)!,
    logs,
    state: () => o.mgr.getAgent(id)?.state,
    stall: () => o.mgr._testStall(id),
    attempts: () => o.mgr._testAttempts(id),
    queue: () => o.mgr.getAllAgents().find((x) => x.id === id)!.queue,
    // A message from another agent: machine traffic, by the queue.
    machine: (text: string) =>
      o.mgr.enqueueMessage(id, {
        sender: {
          kind: "agent",
          agentId: "agent-other",
          agentName: "Other",
          roomName: ROOM,
        },
        text,
      }),
    member: (text: string) => void o.mgr.sendMessage(id, text, MEMBER),
    sends: (text: string) =>
      sessions().flatMap((s) => s.sent.filter((m) => m.text.includes(text)))
        .length,
    shown: (text: string) =>
      logs().filter(
        (e) => e.kind === "user_message" && e.content.includes(text),
      ).length,
    lines: (key: string) =>
      logs().filter((e) =>
        (e.message ?? []).some(
          (part) => typeof part !== "string" && part.key.startsWith(key),
        ),
      ),
    // A message is on its way and the engine does not answer.
    stuckOn: (text: string) =>
      until(
        () => a.last()?.sent.some((m) => m.text.includes(text)) === true,
        `"${text}" at the engine`,
      ),
    idle: () =>
      until(
        () => a.state() === "waiting_for_response" && a.queue().length === 0,
        "idle with an empty queue",
      ),
  };
  return a;
}

type Agent = Awaited<ReturnType<typeof agent>>;

function expectGaveUp(a: Agent, waiting: string[]) {
  expect(a.stall()).toEqual({ kind: "gave_up" });
  expect(a.state(), "the Inbox shows a failed agent").toBe("error");
  expect(a.queue().map((m) => m.text)).toEqual(waiting);
  expect(a.attempts()).toEqual([]);
  expect(a.lines(GAVE_UP)).toHaveLength(1);
}

const busy = { owner: { kind: "agent", id: "agent-busy" }, progressing: true };

describe("a delivery that hangs in every session", () => {
  // `replaces`: the third step is a new server, or finds one, so there is one
  // more try.
  const ladders: {
    name: string;
    type: AgentInfo["agentType"];
    server?: (s: FakeSharedServer) => void;
    replaces: boolean;
    // The replacement never answers: its limit ends it.
    hangs?: boolean;
  }[] = [
    { name: "claude", type: "claude", replaces: false },
    { name: "codex", type: "codex", replaces: false },
    {
      name: "opencode, on a server where nothing works",
      type: "opencode",
      server: () => {},
      replaces: true,
    },
    {
      name: "opencode, whose server another agent's recovery replaced",
      type: "opencode",
      server: (s) => (s.onReplace = async () => "newer"),
      replaces: true,
    },
    {
      name: "opencode, while another agent works on the server",
      type: "opencode",
      server: (s) => (s.state.turns = [structuredClone(busy) as never]),
      replaces: false,
    },
    {
      name: "opencode, when the new server does not start",
      type: "opencode",
      server: (s) => (s.onReplace = async () => "failed"),
      replaces: false,
    },
    {
      name: "opencode, when the replacement hangs",
      type: "opencode",
      server: (s) => (s.onReplace = () => new Promise(() => {})),
      replaces: false,
      hangs: true,
    },
  ];
  for (const { name, type, server: given, replaces, hangs } of ladders)
    it(`${name}: ${replaces ? "two new sessions, one on the new server" : "two new sessions"}, then it stops and says so, with the message kept`, async () => {
      const server = given && new FakeSharedServer();
      if (server) given(server);
      const o = office(server);
      const a = await agent(o, type);
      a.machine("hello");
      await a.stuckOn("hello");

      for (const tries of [1, 2]) {
        await o.untilItActs();
        await a.stuckOn("hello");
        expect(a.sessions()).toHaveLength(1 + tries);
        expect(a.stall()).toEqual({
          kind: "recovering",
          tries,
          serverReplaced: false,
        });
        expect(a.queue()).toHaveLength(1);
      }
      expect(server?.replaceCalls ?? [], "sessions first").toEqual([]);
      if (replaces) {
        await o.untilItActs();
        await a.stuckOn("hello");
        expect(server!.replaceCalls).toHaveLength(1);
        expect(a.sessions(), "a full try on the new server").toHaveLength(4);
        expect(a.stall()).toMatchObject({ serverReplaced: true });
      }
      if (hangs) {
        const last = o.untilItActs();
        await until(() => server!.replaceCalls.length === 1, "replacing");
        expect(a.stall()).toMatchObject({ kind: "recovering" });
        o.deliveryClock.advance(SERVER_REPLACE_LIMIT_MS);
        await last;
      } else await o.untilItActs();

      const tries = replaces ? 3 : 2;
      expect(a.sessions().length).toBeLessThanOrEqual(1 + tries + 1);
      expect(a.sends("hello")).toBe(1 + tries);
      expectGaveUp(a, ["hello"]);
      expect(a.lines(STALLED)).toHaveLength(tries);

      // And that is the end: no later sweep and no recovery of a failed turn
      // starts it again.
      o.failedTurnRecoveries();
      await o.quietFor(30);
      expect(a.sends("hello")).toBe(1 + tries);
      expect(server?.replaceCalls.length ?? 0).toBeLessThanOrEqual(1);
      expectGaveUp(a, ["hello"]);
    }, 15_000);

  it("replaces one server once for two agents, and gives each a try on it", async () => {
    const server = new FakeSharedServer();
    const o = office(server);
    const both = [
      await agent(o, "opencode", "One"),
      await agent(o, "opencode", "Two"),
    ];
    for (const a of both) {
      a.machine("hello");
      await a.stuckOn("hello");
    }
    const all = (n: number) => () => both.every((a) => a.sends("hello") === n);
    for (const sends of [2, 3, 4]) {
      while (!all(sends)()) await o.untilItActs();
      for (const a of both) await a.stuckOn("hello");
    }
    const started = server.state.startedAt;
    expect(started).toBeGreaterThan(0);
    for (const a of both)
      expect(a.stall()).toMatchObject({ serverReplaced: true });
    while (both.some((a) => a.stall()?.kind !== "gave_up"))
      await o.untilItActs();
    expect(server.state.startedAt, "the server of the first one").toBe(started);
    for (const a of both) expect(a.sends("hello")).toBe(4);
  }, 15_000);

  it("names in the log what the send waits on", async () => {
    const o = office();
    const a = await agent(o);
    o.engine.onSend = (s) => (s.step = "begin_turn");
    a.machine("hello");
    await a.stuckOn("hello");
    expect(a.attempts()).toEqual([
      { kind: "flush", waitsOn: "send", state: "open" },
    ]);
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      await o.untilItActs();
      expect(
        errors.mock.calls.some(
          ([line]) =>
            String(line).includes("[queue-watchdog]") &&
            String(line).includes("begin_turn"),
        ),
      ).toBe(true);
    } finally {
      errors.mockRestore();
    }
  });
});

describe("the count of tries", () => {
  it("starts again after the engine took a message", async () => {
    const o = office();
    const a = await agent(o);
    a.machine("hello");
    await a.stuckOn("hello");
    await o.untilItActs();
    await o.untilItActs();
    await a.stuckOn("hello");
    expect(a.stall()).toMatchObject({ tries: 2 });
    a.last().releaseSends();
    a.last().completeTurn();
    await a.idle();
    expect(a.stall()).toEqual({ kind: "none" });
    expect(a.shown("hello")).toBe(1);

    a.machine("again");
    await a.stuckOn("again");
    await o.untilItActs();
    expect(a.stall()).toMatchObject({ kind: "recovering", tries: 1 });
  });

  // A member who writes to an agent that does not answer must not keep the
  // recovery at its first step.
  it("does not start again at a member's message while it recovers", async () => {
    const o = office();
    const a = await agent(o);
    a.machine("hello");
    await a.stuckOn("hello");
    for (const n of [1, 2, 3]) {
      a.member(`are you there ${n}`);
      await until(() => a.queue().length === 1 + n, "queued");
      await o.untilItActs();
    }
    expectGaveUp(a, [
      "hello",
      "are you there 1",
      "are you there 2",
      "are you there 3",
    ]);
  });

  it("does not run for a send that goes on from step to step, and runs from its last step", async () => {
    const o = office();
    const a = await agent(o);
    o.engine.onSend = (s) => (s.step = "acquire");
    a.machine("hello");
    await a.stuckOn("hello");
    const limit = UNTAKEN_SEND_STUCK_MS / MINUTE;
    for (const step of ["session", "event_stream", "mcp"]) {
      await o.quietFor(limit - 2);
      a.last().step = step;
    }
    expect(a.stall()).toEqual({ kind: "none" });
    expect(await o.untilItActs()).toBeGreaterThanOrEqual(limit);
    expect(a.sessions()).toHaveLength(2);
  });
});

describe("a send that waits for the shared server", () => {
  const waits = (o: Office) => {
    o.engine.onSend = (s) => {
      s.step = "begin_turn";
      s.serverWaitState = { waiting: true, waitedMs: 0 };
    };
  };
  const turn = (id: string, progressing: boolean) => ({
    owner: { kind: "agent" as const, id },
    progressing,
  });

  it("is no stall while another agent's turn works there: one line that names the agent, and the message goes out after it", async () => {
    const server = new FakeSharedServer();
    const o = office(server);
    const other = await agent(o, "opencode", "Busybee");
    const a = await agent(o, "opencode");
    waits(o);
    server.state.turns = [turn(other.id, true)];
    a.machine("hello");
    await a.stuckOn("hello");
    await o.quietFor(45);
    expect(a.sessions()).toHaveLength(1);
    expect(a.stall()).toEqual({ kind: "none" });
    expect(a.lines(STALLED)).toEqual([]);
    const [line, ...more] = a.lines(SERVER_WAIT);
    expect(more).toEqual([]);
    expect(line.content).toContain("Busybee");

    a.last().releaseSends();
    a.last().completeTurn();
    await a.idle();
    expect(a.sends("hello")).toBe(1);
  });

  for (const [name, turns] of [
    ["the other turn stands still", () => [turn("agent-busy", false)]],
    ["no turn runs there", () => []],
    ["only its own turn runs there", (own: string) => [turn(own, true)]],
  ] as const)
    it(`is a stall when ${name}`, async () => {
      const server = new FakeSharedServer();
      const o = office(server);
      const a = await agent(o, "opencode");
      waits(o);
      server.state.turns = turns(a.id);
      a.machine("hello");
      await a.stuckOn("hello");
      await o.untilItActs();
      expect(a.stall()).toMatchObject({ kind: "recovering", tries: 1 });
      expect(a.lines(SERVER_WAIT)).toEqual([]);
    });
});

describe("what the watchdog let go of", () => {
  // The old send answers after the message went out again: as taken, as
  // refused, or with an error.
  for (const how of ["taken", "not taken", "an error"] as const)
    for (const from of ["a member's direct message", "the queue"] as const)
      it(`does nothing when it ends late with ${how} (${from})`, async () => {
        const o = office();
        const a = await agent(o);
        o.engine.answers = true;
        a.machine("first");
        await a.idle();
        o.engine.answers = false;
        // A notice for the next turn: the late answer must not use it up.
        await o.mgr.editAgent(a.id, { effort: "low" }, MEMBER);
        if (from === "the queue") a.machine("hello");
        else a.member("hello");
        await a.stuckOn("hello");
        const old = a.last();
        expect(a.attempts()).toMatchObject([
          { kind: from === "the queue" ? "flush" : "direct" },
        ]);
        await o.untilItActs();
        await a.stuckOn("hello");
        expect(a.last()).not.toBe(old);
        expect(a.queue().map((m) => m.text)).toEqual(["hello"]);
        const before = {
          state: a.state(),
          stall: a.stall(),
          log: a.logs().map((e) => e.id),
        };

        if (how === "taken") old.releaseSends();
        else if (how === "not taken") old.releaseSends({ taken: false });
        else old.failSends(new Error("late failure"));
        await settle();
        expect({
          state: a.state(),
          stall: a.stall(),
          log: a.logs().map((e) => e.id),
        }).toEqual(before);
        expect(a.queue().map((m) => m.text)).toEqual(["hello"]);
        expect(a.attempts()).toHaveLength(1);

        // The next session hangs too, and the one after it answers: it still
        // reads the notice.
        o.engine.answers = true;
        await o.untilItActs();
        await a.idle();
        expect(a.last().sent.at(-1)!.text).toContain(SETTINGS_BLOCK);
        expect(a.shown("hello"), "one message in the chat").toBe(1);
        expect(a.sends("hello")).toBe(3);
        await settle();
        expect(a.sends("hello")).toBe(3);
      });

  // Each of these starts its turn at a place of its own.
  for (const [name, start, sent] of [
    ["a skill", (_o, a) => a.member("/hangskill"), "HANG-SKILL-BODY"],
    [
      "an edited message",
      (o, a) =>
        void o.mgr.editMessage(
          a.id,
          a.logs().find((e) => e.kind === "user_message")!.id,
          "first, edited",
          MEMBER,
        ),
      "first, edited",
    ],
  ] as [string, (o: Office, a: Agent) => void, string][])
    it(`goes out again once, and shows once in the chat: ${name}`, async () => {
      const dir = join(STATE_ROOT, "skills", "hangskill");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "SKILL.md"), "HANG-SKILL-BODY");
      const o = office();
      const a = await agent(o, "opencode");
      o.engine.answers = true;
      a.member("first");
      await a.idle();
      o.engine.answers = false;
      start(o, a);
      await a.stuckOn(sent);
      const old = a.last();
      expect(a.attempts()).toMatchObject([{ kind: "direct", waitsOn: "send" }]);
      await o.untilItActs();
      await a.stuckOn(sent);
      expect(a.last()).not.toBe(old);
      const log = a.logs().map((e) => e.id);
      old.failSends(new Error("late failure"));
      await settle();
      expect(a.logs().map((e) => e.id)).toEqual(log);
      expect(a.queue()).toHaveLength(1);

      a.last().releaseSends();
      a.last().completeTurn();
      await a.idle();
      await settle();
      expect(a.sends(sent)).toBe(2);
      const typed = name === "a skill" ? "/hangskill" : sent;
      expect(a.shown(typed)).toBe(1);
      expect(a.state()).toBe("waiting_for_response");
    });

  // The engine can have the message: a second send would double it.
  it("is not a send that answers while its closed session ends", async () => {
    const o = office();
    // Far from the answer, also on a slow machine.
    o.mgr._testSetConsumerDrainTimeout(5_000);
    const a = await agent(o);
    o.engine.onSend = (s) => {
      const close = s.close.bind(s);
      s.close = () => {
        close();
        setTimeout(() => s.releaseSends(), 5);
      };
    };
    a.machine("hello");
    await a.stuckOn("hello");
    await o.untilItActs();
    await a.idle();
    await settle();
    expect(a.sends("hello")).toBe(1);
    expect(a.shown("hello")).toBe(1);
  });

  it("frees a handoff whose note never gets an answer: the messages behind it go out", async () => {
    const o = office();
    const a = await agent(o);
    o.engine.answers = true;
    a.machine("first");
    await a.idle();
    o.engine.answers = false;
    a.member("/handoff");
    await until(() => a.attempts()[0]?.kind === "brief", "the note's turn");
    a.machine("behind");
    expect(a.sends("behind")).toBe(0);
    o.engine.answers = true;
    await o.untilItActs();
    await a.idle();
    expect(a.sends("behind")).toBe(1);
    expect(a.lines("systemEntries.handoff.failed")).toHaveLength(1);
  });
});

describe("after it gave up", () => {
  async function gaveUp() {
    const o = office();
    const a = await agent(o);
    a.machine("hello");
    await a.stuckOn("hello");
    for (let i = 0; i < 3; i++) await o.untilItActs();
    expectGaveUp(a, ["hello"]);
    return { o, a };
  }

  // Each try would write lines and take the agent out of the Inbox and back:
  // with agents that write often, the endless loop again.
  it("messages of agents only queue", async () => {
    const { o, a } = await gaveUp();
    const log = a.logs().length;
    const sessions = a.sessions().length;
    a.machine("one");
    a.machine("two");
    await settle();
    o.failedTurnRecoveries();
    await o.quietFor(20);
    expectGaveUp(a, ["hello", "one", "two"]);
    expect(a.sessions()).toHaveLength(sessions);
    expect(a.logs()).toHaveLength(log);
  });

  const ways: [string, (o: Office, a: Agent) => unknown, string[]][] = [
    ["a member's message", (_o, a) => a.member("wake up"), ["wake up"]],
    ["a new conversation", (o, a) => o.mgr.newConversation(a.id), []],
    [
      "a settings change",
      (o, a) => o.mgr.editAgent(a.id, { effort: "low" }, MEMBER),
      [],
    ],
  ];
  for (const [name, act, extra] of ways) {
    it(`${name} delivers what waits, once the engine works again`, async () => {
      const { o, a } = await gaveUp();
      const tries = a.sends("hello");
      o.engine.answers = true;
      await act(o, a);
      await a.idle();
      for (const text of extra) expect(a.sends(text)).toBe(1);
      expect(a.sends("hello")).toBe(tries + 1);
      expect(a.stall()).toEqual({ kind: "none" });
    });
  }

  it("a new round is a full one, which can end the same way", async () => {
    const { o, a } = await gaveUp();
    const tries = a.sends("hello");
    a.member("wake up");
    await until(() => a.attempts().length > 0, "a new try");
    expect(a.stall()?.kind).not.toBe("gave_up");
    for (let i = 0; i < 3; i++) await o.untilItActs();
    expect(a.stall()).toEqual({ kind: "gave_up" });
    expect(a.state()).toBe("error");
    expect(a.attempts()).toEqual([]);
    expect(
      a
        .queue()
        .map((m) => m.text)
        .sort(),
    ).toEqual(["hello", "wake up"]);
    expect(a.sends("hello"), "a full round").toBeGreaterThanOrEqual(tries + 2);
  });
});
