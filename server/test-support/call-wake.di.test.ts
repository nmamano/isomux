// A member's call starts the agent's released session before the first words
// (server/session-wake.ts, task b8ae3a53). Seam: agentManager.wakeForCall over
// the DI manager, as agents.call uses it; the route's part is in
// server/routes/handlers/voice-call.test.ts, and a restart's wake that is still
// due is in restart-wake.test.ts.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  spyOn,
} from "bun:test";
import { rmSync } from "fs";
import { join } from "path";
import { STATE_ROOT } from "../config.ts";
import { english } from "../i18n.ts";
import { loadAgents } from "../persistence.ts";
import type { OfficeLoginSync } from "../office-login-sync.ts";
import { RESTART_WAKE_CLEAR_DELAY_MS } from "../restart-wake.ts";
import { resetStateRoot } from "./temp-state.ts";
import { isolateMember } from "./member-host-fixture.ts";
import { settle } from "./settle.ts";
import {
  BACK,
  HOUR,
  type Harness,
  accountOf,
  aliceId,
  cleanUpMember,
  endTurn,
  lines,
  makeHarness,
  makeOffice,
  memberDir,
  memberTurn,
  officeDir,
  personal,
  sentTo,
  sessionsOf,
  setUpMember,
  spawn,
  stateOf,
  toOffice,
  waitUntil,
} from "./provider-fallback-fixture.ts";

beforeEach(setUpMember);
afterEach(cleanUpMember);
afterAll(() => resetStateRoot(STATE_ROOT));

const IDLE = "systemEntries.wake.idle";
const RESTART = "systemEntries.wake.afterRestart";
const ENV = "systemEntries.wake.env";
const FRESH = "systemEntries.freshSessionBeforeFlush";

// An agent of Alice that answered once.
async function answered(h: Harness, write = true) {
  const info = await spawn(h);
  const session = await memberTurn(h, info.id, "first", "claude", write);
  await endTurn(h, info.id, session);
  return { id: info.id, sid: session.sessionId };
}

// The same, released by the idle sweep.
async function asleep(h: Harness, write = true) {
  const agent = await answered(h, write);
  expect(await h.mgr.demoteToLazy(agent.id)).toBe(true);
  return agent;
}

const awake = (h: Harness, id: string) => h.mgr.getAgent(id)?.dormant !== true;
const count = (text: string, part: string) => text.split(part).length - 1;
const newLines = (h: Harness, from: number) =>
  h.logs.slice(from).map((e) => `${e.kind}: ${e.content}`);

describe("a call to a released agent", () => {
  it("starts its session on the same conversation, with one line and no turn, and the first words use that session", async () => {
    const h = makeHarness();
    const { id, sid } = await asleep(h);
    const before = { state: stateOf(h, id), sent: sentTo(h, id).length };

    h.mgr.wakeForCall(id);
    await waitUntil(() => awake(h, id), "started");
    await settle();
    expect(sessionsOf(h, id).map((s) => [s.sessionId, s.isResume])).toEqual([
      [sid, false],
      [sid, true],
    ]);
    expect(lines(h, id, IDLE)).toHaveLength(1);
    expect({ state: stateOf(h, id), sent: sentTo(h, id).length }).toEqual(
      before,
    );

    // The next session of the same call asks again.
    h.mgr.wakeForCall(id);
    await settle();
    const session = await memberTurn(h, id, "hello");
    expect(session).toBe(sessionsOf(h, id)[1]);
    expect(sessionsOf(h, id)).toHaveLength(2);
    expect(lines(h, id, IDLE)).toHaveLength(1);
  });

  it("with no words, is released again when it stays quiet", async () => {
    const h = makeHarness();
    const { id } = await asleep(h);
    h.mgr.wakeForCall(id);
    await waitUntil(() => awake(h, id), "started");
    await settle();
    expect(await h.mgr.sweepIdleAgents(0)).toBe(1);
    expect(sessionsOf(h, id).map((s) => s.closed)).toEqual([true, true]);
    expect(awake(h, id)).toBe(false);
  });
});

// The backend's own part of a start, which it otherwise leaves to the first
// send (OpenCode: opencode/early-start.test.ts).
describe("the backend's early start work", () => {
  it("runs once, on the session that the call started", async () => {
    const h = makeHarness(undefined, [], {
      backend: { session: { startsEarly: true } },
    });
    const { id } = await answered(h);
    const early = () => sessionsOf(h, id).map((s) => s.startEarlyCount);
    // The session runs: there is nothing to start.
    h.mgr.wakeForCall(id);
    await settle();
    expect(early()).toEqual([0]);

    expect(await h.mgr.demoteToLazy(id)).toBe(true);
    h.mgr.wakeForCall(id);
    await waitUntil(() => awake(h, id), "started");
    await settle();
    expect(early()).toEqual([0, 1]);
    h.mgr.wakeForCall(id);
    await settle();
    expect(early()).toEqual([0, 1]);
  });
});

describe("a call to an agent that has nothing to start", () => {
  it("leaves a blank conversation blank", async () => {
    const h = makeHarness();
    const { id, sid } = await answered(h);
    await h.mgr.newConversation(id);
    const from = h.logs.length;
    h.mgr.wakeForCall(id);
    await settle();
    expect(sessionsOf(h, id)).toHaveLength(1);
    const session = await memberTurn(h, id, "hello");
    expect([session.isResume, session.sessionId === sid]).toEqual([
      false,
      false,
    ]);
    // A blank start is silent.
    expect(newLines(h, from).filter((l) => !l.startsWith("user"))).toEqual([]);
  });

  // The message path clears the chat and says why. A call must not.
  it("leaves the chat of a conversation that cannot resume to the first message", async () => {
    const h = makeHarness();
    const { id, sid } = await asleep(h);
    h.fake.setStoredSessionState(sid, "missing");
    const chat = h.mgr.getAgentLogs(id).length;
    h.mgr.wakeForCall(id);
    await settle();
    expect(sessionsOf(h, id)).toHaveLength(1);
    expect(h.mgr.getAgentLogs(id)).toHaveLength(chat);
    expect((await memberTurn(h, id, "hello")).isResume).toBe(false);
  });

  // Its next message tells the agent what the death cut.
  it("leaves an agent whose engine died to the first message", async () => {
    const h = makeHarness();
    const { id, sid } = await answered(h);
    sessionsOf(h, id)[0].endStream();
    await waitUntil(() => !awake(h, id), "the engine is gone");
    h.mgr.wakeForCall(id);
    await settle();
    expect(sessionsOf(h, id)).toHaveLength(1);
    const session = await memberTurn(h, id, "hello");
    expect([session.isResume, session.sessionId]).toEqual([true, sid]);
  });

  it("starts nothing for a signed-out member, and starts once they are signed in", async () => {
    let signedOut = false;
    const h = makeHarness(undefined, [], {
      backend: {
        newSessionId: () => crypto.randomUUID(),
        signedOut: () => signedOut,
      },
    });
    const { id } = await asleep(h);
    signedOut = true;
    h.mgr.wakeForCall(id);
    await settle();
    expect(sessionsOf(h, id)).toHaveLength(1);
    signedOut = false;
    h.mgr.wakeForCall(id);
    await waitUntil(() => awake(h, id), "started");
  });

  it("starts nothing while the agent's queue is held, and starts after the hold", async () => {
    const h = makeHarness();
    const { id } = await asleep(h);
    await h.mgr.holdMember(aliceId());
    const from = h.logs.length;
    h.mgr.wakeForCall(id);
    await settle();
    expect(sessionsOf(h, id)).toHaveLength(1);
    expect(newLines(h, from)).toEqual([]);
    h.mgr.releaseMember(aliceId());
    h.mgr.wakeForCall(id);
    await waitUntil(() => awake(h, id), "started");
    expect(lines(h, id, IDLE)).toHaveLength(1);
  });
});

describe("the account of an early start", () => {
  it("is the one of the agent's next turn: back on the member's own sign-in when the fallback is over", async () => {
    const h = makeHarness();
    const info = await spawn(h);
    const reset = h.office.clock.now() + HOUR;
    const { after } = await toOffice(h, info.id, "claude", reset);
    expect(accountOf(after)).toBe(officeDir("claude"));
    await endTurn(h, info.id, after);
    expect(await h.mgr.demoteToLazy(info.id)).toBe(true);
    await h.office.clock.advance(2 * HOUR);
    const before = sessionsOf(h, info.id).length;

    h.mgr.wakeForCall(info.id);
    await waitUntil(() => awake(h, info.id), "started");
    const started = sessionsOf(h, info.id).at(-1)!;
    expect(accountOf(started)).toBe(memberDir("claude"));
    // The first words do not move it again.
    expect(await memberTurn(h, info.id, "hello")).toBe(started);
    expect(sessionsOf(h, info.id)).toHaveLength(before + 1);
    expect(lines(h, info.id, BACK)).toHaveLength(1);
  });

  // The check found no way to move the conversation: the message path handles
  // that, with the member's message in hand.
  it("starts nothing when the move fails, and the first message still runs", async () => {
    const h = makeHarness();
    const info = await spawn(h);
    const reset = h.office.clock.now() + HOUR;
    const { after } = await toOffice(h, info.id, "claude", reset);
    await endTurn(h, info.id, after);
    expect(await h.mgr.demoteToLazy(info.id)).toBe(true);
    await h.office.clock.advance(2 * HOUR);
    rmSync(join(officeDir("claude"), "projects"), {
      recursive: true,
      force: true,
    });
    const before = sessionsOf(h, info.id).length;
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      h.mgr.wakeForCall(info.id);
      // The enabling condition: the move was tried.
      await waitUntil(() => errors.mock.calls.length > 0, "the move failed");
      await settle();
      expect(sessionsOf(h, info.id)).toHaveLength(before);
      await memberTurn(h, info.id, "hello", "claude", false);
      expect(sessionsOf(h, info.id)).toHaveLength(before + 1);
    } finally {
      errors.mockRestore();
    }
  });

  // A member with their own OS user, on the office sign-in: each start waits
  // for the sign-in in their folder. The test holds that wait.
  async function waiting(test: (w: Waiting) => Promise<void>): Promise<void> {
    personal.claude = false;
    const iso = await isolateMember(aliceId());
    let holds = false;
    let waits = 0;
    let gate = Promise.withResolvers<void>();
    const sync: OfficeLoginSync = {
      syncClaude: async () => {
        if (!holds) return;
        waits++;
        await gate.promise;
      },
      prepareCodex: async () => {},
      codexOfficeAuth: () => null,
      start: () => {},
      close: () => {},
    };
    try {
      const h = makeHarness(undefined, [], { officeLoginSync: sync });
      const { id, sid } = await asleep(h, false);
      holds = true;
      h.mgr.wakeForCall(id);
      await waitUntil(() => waits > 0, "the start waits for the sign-in");
      await settle();
      expect(sessionsOf(h, id)).toHaveLength(1);
      await test({
        h,
        id,
        sid,
        ready: async () => {
          holds = false;
          gate.resolve();
          gate = Promise.withResolvers();
          await settle();
        },
      });
    } finally {
      gate.resolve();
      iso.dispose();
    }
  }
  interface Waiting {
    h: Harness;
    id: string;
    sid: string;
    ready(): Promise<void>;
  }

  it("is ready before the start, and a second call and the first words that come meanwhile share one session", () =>
    waiting(async ({ h, id, sid, ready }) => {
      h.mgr.wakeForCall(id);
      void h.mgr.sendMessage(id, "hello", "Alice");
      await settle();
      expect(sessionsOf(h, id)).toHaveLength(1);
      await ready();
      await waitUntil(
        () => sentTo(h, id).some((t) => t.endsWith("hello")),
        "the first words are sent",
      );
      await settle();
      expect(sessionsOf(h, id).map((s) => s.sessionId)).toEqual([sid, sid]);
      expect(sentTo(h, id).filter((t) => t.endsWith("hello"))).toHaveLength(1);
      expect(lines(h, id, IDLE)).toHaveLength(1);
    }));

  it("no longer matters when the member starts a new conversation meanwhile", () =>
    waiting(async ({ h, id, ready }) => {
      await h.mgr.newConversation(id);
      await ready();
      expect(sessionsOf(h, id)).toHaveLength(1);
      expect(h.mgr.getCurrentSessionId(id)).toBeNull();
      const session = await memberTurn(h, id, "hello", "claude", false);
      expect(session.isResume).toBe(false);
      expect(lines(h, id, FRESH)).toEqual([]);
    }));
});

describe("an early start that fails", () => {
  it("shows nothing when the session cannot be created, and the first message starts it", async () => {
    const h = makeHarness();
    const { id, sid } = await asleep(h);
    const before = { state: stateOf(h, id), chat: h.logs.length };
    h.fake.setSessionResumableError(sid, "no transcript");
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      h.mgr.wakeForCall(id);
      await waitUntil(() => warn.mock.calls.length > 0, "the start failed");
      await settle();
    } finally {
      warn.mockRestore();
    }
    expect({ state: stateOf(h, id), chat: h.logs.length }).toEqual(before);
    expect(awake(h, id)).toBe(false);

    h.fake.setSessionResumableError(sid, null);
    const session = await memberTurn(h, id, "hello");
    expect([session.isResume, session.sessionId]).toEqual([true, sid]);
    expect(lines(h, id, IDLE)).toHaveLength(1);
  });

  // The process starts, and dies before any words. As the engines do it: an
  // error, if there is one, and then the end of the stream.
  for (const error of ["an error", "no error"] as const)
    it(`answers the first words when the engine dies with ${error}`, async () => {
      const h = makeHarness();
      const { id, sid } = await asleep(h);
      h.mgr.wakeForCall(id);
      await waitUntil(() => awake(h, id), "started");
      await settle();
      const dead = sessionsOf(h, id).at(-1)!;
      if (error === "an error") dead.push({ kind: "error", message: "boom" });
      dead.endStream();
      await waitUntil(() => !awake(h, id), "the engine is gone");
      expect(stateOf(h, id) === "error").toBe(error === "an error");

      const session = await memberTurn(h, id, "hello");
      expect([session === dead, session.sessionId]).toEqual([false, sid]);
      await endTurn(h, id, session);
      expect(sentTo(h, id).filter((t) => t.endsWith("hello"))).toHaveLength(1);
    });
});

describe("what a wake tells the agent", () => {
  // Before this, a released agent woke only for a message, so no note waited.
  it("stays until a turn carries it, also over a second release for another reason", async () => {
    const office = makeOffice();
    const first = makeHarness(office);
    const { id } = await answered(first);
    // The turn is off the record of cut ones, so no restart wake is due.
    await office.clock.advance(RESTART_WAKE_CLEAR_DELAY_MS);
    await settle();
    const h = makeHarness(office, loadAgents());
    await h.mgr.restoreAgents();

    h.mgr.wakeForCall(id);
    await waitUntil(() => awake(h, id), "started after the restart");
    await settle();
    // An idle release has no note of its own.
    expect(await h.mgr.demoteToLazy(id)).toBe(true);
    h.mgr.wakeForCall(id);
    await waitUntil(() => awake(h, id), "started after the idle release");
    await settle();
    h.mgr.envChanged("all");
    await waitUntil(() => !awake(h, id), "released for the environment");
    // The same reason a second time: its line comes once.
    h.mgr.wakeForCall(id);
    await waitUntil(() => awake(h, id), "started on the environment");
    await settle();
    h.mgr.envChanged("all");
    await waitUntil(() => !awake(h, id), "released for the environment again");

    const session = await memberTurn(h, id, "hello");
    const [sent] = session.sent.map((m) => m.text);
    const said = (key: typeof RESTART | typeof ENV) =>
      count(sent, english.t(key));
    expect({
      restart: said(RESTART),
      env: said(ENV),
      blocks: count(sent, "--- begin isomux: wake-notice ---"),
    }).toEqual({ restart: 1, env: 1, blocks: 1 });
    await endTurn(h, id, session);
    // Once.
    await memberTurn(h, id, "again");
    expect(session.sent.at(-1)!.text).not.toContain("wake-notice");
  });
});
