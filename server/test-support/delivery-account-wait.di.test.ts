// A delivery that waits for the move to another sign-in (GitHub #134, task
// 20832b49). One OpenCode server serves all of a member's agents, so the first
// turn with a new key waits for the turns on the old one. That wait is no
// stall while they work. When it never ends, no attempt may hang on the one
// before it. A move of a Claude or Codex conversation has a limit.
//
// Seam: the office-fallback harness (provider-fallback-fixture.ts) with the
// server, its wait and the file move played by the test. The date moves a
// minute at a time with one sweep each. The steps of the recovery are in
// delivery-watchdog.di.test.ts, the server's own wait in
// backends/opencode/supervisor-waits.test.ts.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  setSystemTime,
} from "bun:test";
import { getBackend } from "../backends/index.ts";
import { drivenClock } from "../backends/opencode/fake-opencode-v2.ts";
import { STATE_ROOT } from "../config.ts";
import { DELIVERY_STEP_LIMIT_MS } from "../delivery-attempt.ts";
import { getSessionClaudeConfigDir } from "../persistence.ts";
import {
  copySessionFiles,
  removeSessionSource,
  type SessionFileMover,
} from "../session-account-move.ts";
import { writeManagedUserEnv } from "../user-env.ts";
import { FakeSharedServer } from "./fake-backend.ts";
import {
  accountOf,
  aliceId,
  cleanUpMember,
  continuesTo,
  conversationAt,
  endTurn,
  HOUR,
  isContinue,
  lines,
  makeHarness,
  makeOffice,
  MEMBER_KEY,
  memberDir,
  memberTurn,
  OFFICE_KEY,
  officeDir,
  sentTo,
  sessionsOf,
  sessionWith,
  setUpMember,
  spawn,
  stateOf,
  stopTurn,
} from "./provider-fallback-fixture.ts";
import { settle } from "./settle.ts";
import { resetStateRoot } from "./temp-state.ts";

const MINUTE = 60_000;
const SERVER_WAIT = "systemEntries.serverWait";
const STALLED = "systemEntries.deliveryStalled";
const GAVE_UP = "systemEntries.deliveryGaveUp";

beforeEach(setUpMember);
afterEach(() => {
  setSystemTime();
  cleanUpMember();
});
afterAll(() => resetStateRoot(STATE_ROOT));

// Counts polls: the date stands still in these cases.
async function until(pred: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 1_000; i++) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 3));
  }
  throw new Error(`timed out: ${label}`);
}

// Alice's OpenCode agents after a refusal of her key moved her to the office
// key: `a` had the refused turn, `other` is idle. Each turn start of theirs
// waits for the server.
async function moving({ chatServer }: { chatServer?: FakeSharedServer } = {}) {
  writeManagedUserEnv(aliceId(), { OPENCODE_API_KEY: MEMBER_KEY });
  const server = new FakeSharedServer();
  const waits: { signal?: AbortSignal; done: () => void }[] = [];
  // The server runs with the new key: a wait ends at once.
  const current = { now: false };
  const h = makeHarness(makeOffice(), [], {
    capabilities: getBackend("opencode").capabilities,
    backend: {
      engineTurns: true,
      sharedServer: ({ access }) => (access === "chat" && chatServer) || server,
      awaitCurrentServer: ({ signal }) =>
        new Promise<void>((resolve) => {
          waits.push({ signal, done: resolve });
          signal?.addEventListener("abort", () => resolve());
          if (current.now) resolve();
        }),
    },
  });
  h.mgr._testSetConsumerDrainTimeout(40);
  const other = await spawn(h, "opencode", { name: "Busybee" });
  await endTurn(
    h,
    other.id,
    await memberTurn(h, other.id, "first", "claude", false),
  );
  const a = await spawn(h, "opencode");
  setSystemTime(new Date());
  const refused = await memberTurn(h, a.id, "work", "claude", false);
  refused.push({ kind: "usage_limit_stop" });
  refused.push({
    kind: "turn_completed",
    status: "failed",
    error: "Quota exceeded for this plan.",
  });
  await until(() => waits.length === 1, "the continue waits for the server");
  await settle();

  const sweep = () => {
    setSystemTime(new Date(Date.now() + MINUTE));
    return h.mgr.sweepStuckFlushes();
  };
  const minutes = async (n: number) => {
    let acted = 0;
    for (let minute = 0; minute < n; minute++) acted += await sweep();
    await settle();
    return acted;
  };
  const untilItActs = async () => {
    for (let minute = 0; minute < 60; minute++)
      if (await sweep()) return settle();
    throw new Error("the watchdog did nothing for an hour");
  };
  const queueOf = (id: string) =>
    h.mgr.getAllAgents().find((x) => x.id === id)!.queue;
  const systemLines = (id: string, prefix: string) =>
    h.logs.filter(
      (e) =>
        e.agentId === id &&
        (e.message ?? []).some(
          (p) => typeof p !== "string" && p.key.startsWith(prefix),
        ),
    );
  const works = (id: string) =>
    (server.state.turns = [
      { owner: { kind: "agent", id }, progressing: true },
    ]);
  return {
    h,
    server,
    waits,
    current,
    other: other.id,
    a: a.id,
    minutes,
    untilItActs,
    queueOf,
    systemLines,
    works,
  };
}

const got = (m: Awaited<ReturnType<typeof moving>>, id: string, text: string) =>
  sentTo(m.h, id).filter((t) => t.includes(text)).length;

describe("the wait for the OpenCode server with the new key", () => {
  it("is no stall while another agent works on the old one: no new session, one line, and the messages go out after it", async () => {
    const m = await moving();
    m.works(m.other);
    void m.h.mgr.sendMessage(m.a, "hello", "Alice");
    await until(
      () => m.queueOf(m.a).some((q) => q.text === "hello"),
      "the message waits behind the continue",
    );
    expect(m.h.mgr._testAttempts(m.a)).toEqual([
      { kind: "flush", waitsOn: "account_server", state: "open" },
    ]);
    const sessions = sessionsOf(m.h, m.a).length;
    expect(await m.minutes(45)).toBe(0);
    expect(sessionsOf(m.h, m.a)).toHaveLength(sessions);
    expect(m.waits).toHaveLength(1);
    expect(m.systemLines(m.a, STALLED)).toEqual([]);
    const said = m.systemLines(m.a, SERVER_WAIT);
    expect(said).toHaveLength(1);
    expect(said[0].content).toContain("Busybee");

    m.current.now = true;
    m.waits[0].done();
    await until(() => got(m, m.a, "hello") > 0, "delivered");
    await settle();
    expect(got(m, m.a, "hello")).toBe(1);
    expect(
      accountOf(
        sessionWith(m.h, m.a, (t) => t.includes("hello")),
        "opencode",
      ),
    ).toBe(OFFICE_KEY);
  });

  // The first agent's message goes by the queue; this one is a direct send
  // with an empty queue behind it.
  it("tells the member of an idle agent why their message waits", async () => {
    const m = await moving();
    m.works(m.a);
    void m.h.mgr.sendMessage(m.other, "hello", "Alice");
    await until(() => m.waits.length === 2, "its own wait");
    expect(m.h.mgr._testAttempts(m.other)).toEqual([
      { kind: "direct", waitsOn: "account_server", state: "open" },
    ]);
    expect(m.queueOf(m.other)).toEqual([]);
    await m.minutes(45);
    expect(m.systemLines(m.other, SERVER_WAIT)).toHaveLength(1);
    expect(got(m, m.other, "hello")).toBe(0);

    // The turn there stands still now: the message moves to the queue and
    // goes out with the next attempt, once.
    m.server.state.turns = [];
    m.current.now = true;
    await m.untilItActs();
    await until(() => got(m, m.other, "hello") > 0, "delivered");
    await settle();
    expect(got(m, m.other, "hello")).toBe(1);
    expect(
      m.h.logs.filter(
        (e) =>
          e.agentId === m.other &&
          e.kind === "user_message" &&
          e.content === "hello",
      ),
    ).toHaveLength(1);
  });

  it("that never ends is started again by each try, and a new conversation gets out of it", async () => {
    const m = await moving();
    void m.h.mgr.sendMessage(m.a, "hello", "Alice");
    await until(() => m.queueOf(m.a).length === 2, "queued");
    while (m.h.mgr._testStall(m.a)?.kind !== "gave_up") {
      const before = m.waits.length;
      await m.untilItActs();
      expect(m.waits[before - 1].signal?.aborted, "the old wait ended").toBe(
        true,
      );
    }
    // The first attempt, two new sessions, one new server.
    expect(m.waits).toHaveLength(4);
    expect(m.server.replaceCalls).toHaveLength(1);
    expect(stateOf(m.h, m.a)).toBe("error");
    expect(m.systemLines(m.a, GAVE_UP)).toHaveLength(1);
    expect(m.queueOf(m.a).some((q) => q.text === "hello")).toBe(true);

    void m.h.mgr.newConversation(m.a);
    await until(() => m.waits.length === 5, "the new conversation waits too");
    await settle();
    expect(got(m, m.a, "hello"), "not on the server with the old key").toBe(0);
    m.waits[4].done();
    await until(() => got(m, m.a, "hello") > 0, "delivered");
    await settle();
    expect(got(m, m.a, "hello")).toBe(1);
  });

  // The member's agents below standard access share a server of their own. It
  // takes the new key too, and only it is left on the old one here.
  it("replaces the server that still has the old key, also the one of the other side", async () => {
    const chatServer = new FakeSharedServer();
    const m = await moving({ chatServer });
    chatServer.state.stale = true;
    for (let step = 0; step < 3; step++) await m.untilItActs();
    expect(m.server.replaceCalls).toEqual([]);
    expect(chatServer.replaceCalls).toHaveLength(1);
    expect(m.h.mgr._testStall(m.a)).toMatchObject({ serverReplaced: true });
  });

  it("does not cut a turn that the engine runs on its own meanwhile", async () => {
    const m = await moving();
    const live = sessionsOf(m.h, m.a).at(-1)!;
    const sessions = sessionsOf(m.h, m.a).length;
    live.push({ kind: "turn_started" });
    await until(() => stateOf(m.h, m.a) === "thinking", "the engine's turn");
    expect(m.h.mgr._testAttempts(m.a)).toMatchObject([
      { waitsOn: "account_server" },
    ]);
    expect(await m.minutes(8)).toBe(0);

    // Its end is no stall of the delivery either: that gets its full time.
    live.completeTurn();
    await until(
      () => stateOf(m.h, m.a) === "waiting_for_response",
      "the end of the engine's turn",
    );
    expect(m.h.mgr._testAttempts(m.a)).toMatchObject([
      { waitsOn: "account_server" },
    ]);
    setSystemTime(new Date(Date.now() + MINUTE / 2));
    expect(await m.h.mgr.sweepStuckFlushes()).toBe(0);
    expect(sessionsOf(m.h, m.a)).toHaveLength(sessions);
    expect(m.systemLines(m.a, STALLED)).toEqual([]);
    expect(await m.minutes(1)).toBe(1);
  });

  it("ends with its agent, so that no other agent's turn waits behind it", async () => {
    const m = await moving();
    expect(m.waits[0].signal?.aborted).toBe(false);
    await m.h.mgr.kill(m.a);
    expect(m.waits[0].signal?.aborted).toBe(true);
  });

  it("starts the count again when the queue is empty and nothing is on its way", async () => {
    const m = await moving();
    await m.untilItActs();
    expect(m.h.mgr._testStall(m.a)).toMatchObject({ tries: 1 });
    for (const q of m.queueOf(m.a))
      expect(m.h.mgr.cancelQueued(m.a, q.id)).toMatchObject({ ok: true });
    await m.minutes(1);
    expect(m.h.mgr._testStall(m.a), "an attempt is still open").toMatchObject({
      kind: "recovering",
    });
    m.waits.at(-1)!.done();
    await settle();
    await m.minutes(1);
    expect(m.h.mgr._testStall(m.a)).toEqual({ kind: "none" });
  });
});

describe("a conversation's move that hangs", () => {
  for (const engine of ["claude", "codex"] as const)
    it(`${engine}: the conversation stays, the messages go out, and the late copy leaves nothing behind`, async () => {
      const gate = Promise.withResolvers<void>();
      let copies = 0;
      const mover: SessionFileMover = {
        copy: async (move) => {
          if (++copies === 1) await gate.promise;
          copySessionFiles(move);
        },
        remove: async (move) => removeSessionSource(move),
      };
      const clock = drivenClock();
      const h = makeHarness(makeOffice(), [], {
        deps: { sessionFileMover: mover, deliveryClock: clock.scheduler },
      });
      const info = await spawn(h, engine);
      const s = await memberTurn(h, info.id, "work", engine);
      const sid = s.sessionId;
      stopTurn(s, engine, { resetsAtMs: h.office.clock.now() + 5 * HOUR });
      await until(() => copies === 1, "the copy runs");
      void h.mgr.sendMessage(info.id, "next", "Alice");
      clock.advance(DELIVERY_STEP_LIMIT_MS - 1);
      await settle();
      expect(h.mgr._testAttempts(info.id)).toMatchObject([
        { waitsOn: "account_move" },
      ]);
      expect(sentTo(h, info.id).some((t) => t.endsWith("next"))).toBe(false);

      clock.advance(1);
      await until(
        () => !!sessionWith(h, info.id, (t) => t.endsWith("next")),
        "the message at the engine",
      );
      const next = sessionWith(h, info.id, (t) => t.endsWith("next"))!;
      expect(accountOf(next, engine)).toBe(memberDir(engine));
      expect(next.sessionId).toBe(sid);
      await endTurn(h, info.id, next);

      // No second copy beside the one that runs.
      const more = await memberTurn(h, info.id, "more", engine, false);
      expect(accountOf(more, engine)).toBe(memberDir(engine));
      expect(copies).toBe(1);

      gate.resolve();
      await settle();
      expect(conversationAt(engine, officeDir(engine), sid)).toBeNull();
      expect(conversationAt(engine, memberDir(engine), sid)).not.toBeNull();
      if (engine === "claude")
        expect(getSessionClaudeConfigDir(info.id, sid)).not.toBe(
          officeDir("claude"),
        );
      await endTurn(h, info.id, more);

      // The way is free again.
      const last = await memberTurn(h, info.id, "last", engine, false);
      expect(copies).toBe(2);
      expect(accountOf(last, engine)).toBe(officeDir(engine));
      expect(last.sessionId).toBe(sid);
      expect(
        lines(h, info.id, "systemEntries.providerFallback.toOffice"),
      ).toHaveLength(1);
    });
});

// The conversation is at the office already: only its old files stay a while.
it("a removal of the old files that hangs holds up no message, and no move back runs beside it", async () => {
  const gate = Promise.withResolvers<void>();
  let copies = 0;
  let removals = 0;
  const mover: SessionFileMover = {
    copy: async (move) => {
      copies++;
      copySessionFiles(move);
    },
    remove: async (move) => {
      if (++removals === 1) await gate.promise;
      removeSessionSource(move);
    },
  };
  const clock = drivenClock();
  const h = makeHarness(makeOffice(), [], {
    deps: { sessionFileMover: mover, deliveryClock: clock.scheduler },
  });
  const info = await spawn(h, "claude");
  const s = await memberTurn(h, info.id, "work", "claude");
  const sid = s.sessionId;
  stopTurn(s, "claude", { resetsAtMs: h.office.clock.now() + 5 * HOUR });
  await until(() => removals === 1, "the removal runs");
  // The flush that moved it stops here, and the next one has the turn that the
  // limit stopped. Nothing is left to move for it, so it goes on there.
  const release = h.mgr._testHoldQueue(info.id);
  clock.advance(DELIVERY_STEP_LIMIT_MS);
  await until(() => h.mgr._testAttempts(info.id).length === 0, "no flush");
  expect(continuesTo(h, info.id)).toBe(0);
  release();
  await until(() => continuesTo(h, info.id) === 1, "the continue");
  const after = sessionWith(h, info.id, isContinue)!;
  expect(accountOf(after, "claude")).toBe(officeDir("claude"));
  await endTurn(h, info.id, after);

  // Her limit is over. A copy now could lose its files to the late removal.
  await h.office.clock.advance(6 * HOUR);
  const stays = await memberTurn(h, info.id, "early", "claude", false);
  expect(accountOf(stays, "claude")).toBe(officeDir("claude"));
  expect(copies).toBe(1);
  await endTurn(h, info.id, stays);
  gate.resolve();
  await settle();
  const back = await memberTurn(h, info.id, "later", "claude", false);
  expect(accountOf(back, "claude")).toBe(memberDir("claude"));
  expect(back.sessionId).toBe(sid);
  expect(conversationAt("claude", memberDir("claude"), sid)).not.toBeNull();
});
