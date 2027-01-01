// The waits of an OpenCode turn before its prompt (the event stream, the
// session, the folder setup) and the no-progress check (T9).
import { afterEach, expect, it } from "bun:test";
import {
  OPENCODE_EVENT_STREAM_LOST_FAILURE,
  OPENCODE_SERVER_STOPPED_FAILURE,
} from "./failure-texts.ts";
import {
  OPENCODE_FOLDER_SETUP_FAILURE,
  OPENCODE_FOLDER_SETUP_NOTICE,
  OPENCODE_SERVER_UNRESPONSIVE_FAILURE,
} from "./transport-failures.ts";
import { OPENCODE_FOLDER_SETUP_LIMIT_MS } from "./transport-session.ts";
import { OPENCODE_TURN_PROGRESS_CHECK_MS } from "./transport-turn-stream.ts";
import {
  FAKE_SESSION,
  framesOf,
  messageItems,
  settleUntil,
} from "./fake-opencode-v2.ts";
import {
  DEADLINE_MS,
  drivenTurn,
  missPreStreamDeadline,
  streamLost,
  type DrivenOptions,
  unresponsive,
} from "./driven-turn.ts";
import { OPENCODE_ADOPTION_HEALTH_TIMEOUT_MS as PROBE_MS } from "./server-health.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

// ---------------------------------------------------------------------------
// Turns on a driven clock: the stream deadline, recovery and the progress
// check.

const f = framesOf(FAKE_SESSION);

const driven = (options?: DrivenOptions) => drivenTurn(cleanups, options);

it("recovers once before the prompt when the event stream headers miss the deadline", async () => {
  const turn = driven({ fake: { hold: { event: "first" }, health: "silent" } });
  void turn.send();
  await settleUntil(() => turn.fake.count("event") > 0);
  expect(turn.completions).toEqual([]);
  await missPreStreamDeadline(turn);
  await settleUntil(() => turn.fake.prompts() > 0);
  expect(turn.lease.marked).toEqual([{ pid: 4242, afterPrompt: false }]);
  expect(turn.lease.recoveries()).toBe(1);
  expect(turn.fake.count("event")).toBe(2);
  expect(turn.fake.prompts(), "the message goes through once").toBe(1);
  turn.fake.emit(f.delivered(turn.fake.input(1)));
  turn.complete();
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toMatchObject([{ status: "completed" }]);
});

// Task 824be3df: the turn had no effect, so it goes once more to the
// server, which this fake never replaces; the retry misses the same way.
it("fails in member words when the recovered subscription also misses the deadline, after its one retry", async () => {
  const turn = driven({
    fake: { hold: { event: "always" }, health: "silent" },
  });
  void turn.send();
  for (let attempt = 1; attempt <= 2; attempt++) {
    await settleUntil(() => turn.fake.count("event") === 2 * attempt - 1);
    await missPreStreamDeadline(turn);
    await settleUntil(() => turn.fake.count("event") === 2 * attempt);
    expect(turn.completions, `attempt ${attempt} recovers`).toEqual([]);
    await missPreStreamDeadline(turn);
  }
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toEqual([unresponsive]);
  expect(turn.lease.recoveries()).toBe(2);
  expect(turn.lease.marked).toHaveLength(4);
  expect(turn.lease.marked).toContainEqual({ pid: 4242, afterPrompt: false });
  expect(turn.fake.prompts(), "no prompt").toBe(0);
});

// Task 824be3df: the failure goes to the journal in member words, and the
// turn goes once more through a new turn entry instead of the recovery.
it("journals the failure in member words when the guard blocks recovery after a missed subscription deadline, and retries the turn", async () => {
  const turn = driven({
    fake: { hold: { event: "first" }, health: "silent" },
    lease: { recoveryBlocked: true },
  });
  void turn.send();
  await settleUntil(() => turn.fake.count("event") > 0);
  await missPreStreamDeadline(turn);
  await settleUntil(() => turn.fake.prompts() > 0);
  expect(turn.lease.recoveries(), "recovery was attempted").toBe(1);
  expect(turn.contexts).toMatchObject([
    { failure: OPENCODE_SERVER_UNRESPONSIVE_FAILURE, step: "recovery" },
  ]);
  expect(turn.lease.marked).toEqual([{ pid: 4242, afterPrompt: false }]);
  expect(turn.lease.turnsBegun(), "the retry's turn entry").toBe(2);
  expect(turn.fake.count("event"), "the retry's own subscription").toBe(2);
  expect(turn.fake.prompts(), "the message goes out once").toBe(1);
  turn.fake.emit(f.delivered(turn.fake.input(1)));
  turn.complete();
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toMatchObject([{ status: "completed" }]);
});

it("fails a turn whose new session request never answers and marks its server", async () => {
  const turn = driven({
    fake: { hold: { "session.create": "always" }, health: "silent" },
    transport: { sessionId: undefined },
  });
  void turn.send();
  await settleUntil(() => turn.fake.count("session.create") > 0);
  expect(turn.completions).toEqual([]);
  turn.clock.advance(DEADLINE_MS);
  await settleUntil(() => turn.fake.count("info") > 0);
  expect(turn.fake.count("info"), "one health probe at the bound").toBe(1);
  turn.clock.advance(PROBE_MS - 1);
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions, "waits for the probe bound").toEqual([]);
  turn.clock.advance(1);
  // Task 824be3df: the one retry's request never answers either.
  await settleUntil(() => turn.fake.count("session.create") === 2);
  expect(turn.completions, "the turn is retried").toEqual([]);
  await missPreStreamDeadline(turn);
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toEqual([unresponsive]);
  expect(turn.lease.marked).toEqual([
    { pid: 4242, afterPrompt: false },
    { pid: 4242, afterPrompt: false },
  ]);
  expect(turn.notices, "no setup notice on a frozen server").toEqual([]);
  expect(turn.fake.count("event"), "no subscription").toBe(0);
});

// B1: GET /api/mcp goes through the pre-stream bound like the other requests
// before the prompt; a PUT answers before its MCP server connects (probe,
// 2026-10-25), so a slow MCP server does not reach this bound.
it("fails before the prompt when the MCP list never answers on a server that stopped answering", async () => {
  const turn = driven({
    fake: { hold: { "mcp.list": "always" }, health: "silent" },
  });
  void turn.send();
  await settleUntil(() => turn.fake.count("mcp.list") > 0);
  expect(turn.completions).toEqual([]);
  // Heartbeats keep the stream alive: only the request's bound runs out.
  // Task 824be3df: the one retry's request never answers either.
  await turn.beat(DEADLINE_MS + PROBE_MS);
  await settleUntil(() => turn.fake.count("mcp.list") === 2);
  expect(turn.completions, "the turn is retried").toEqual([]);
  await turn.beat(DEADLINE_MS + PROBE_MS);
  await settleUntil(() => turn.completions.length > 0);
  // MUTANT: the read outside the bound, so the turn waits for ever.
  expect(turn.completions).toEqual([unresponsive]);
  expect(turn.lease.marked).toEqual([
    { pid: 4242, afterPrompt: false },
    { pid: 4242, afterPrompt: false },
  ]);
  expect(turn.fake.prompts()).toBe(0);
});

it("keeps waiting on the same request past the deadline while the server answers health, and completes", async () => {
  const turn = driven({
    fake: { hold: { event: "first" }, health: "healthy" },
  });
  void turn.send();
  await settleUntil(() => turn.fake.count("event") > 0);
  turn.clock.advance(DEADLINE_MS);
  await settleUntil(() => turn.notices.length > 0);
  turn.clock.advance(60_000);
  await settleUntil(() => false);
  expect(turn.completions, "still waiting a minute later").toEqual([]);
  turn.fake.release("event");
  await settleUntil(() => turn.fake.prompts() > 0);
  turn.fake.emit(f.delivered(turn.fake.input(1)));
  turn.complete();
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toMatchObject([{ status: "completed" }]);
  expect(turn.lease.marked, "the server is not marked").toEqual([]);
  expect(turn.lease.recoveries(), "no recovery").toBe(0);
  expect(turn.fake.count("event"), "the request is never sent again").toBe(1);
  expect(turn.notices, "one notice").toEqual([OPENCODE_FOLDER_SETUP_NOTICE]);
});

it("fails at the folder setup bound without marking the server or recovering", async () => {
  const turn = driven({
    fake: { hold: { event: "always" }, health: "healthy" },
  });
  void turn.send();
  await settleUntil(() => turn.fake.count("event") > 0);
  turn.clock.advance(DEADLINE_MS);
  await settleUntil(() => turn.notices.length > 0);
  turn.clock.advance(OPENCODE_FOLDER_SETUP_LIMIT_MS - DEADLINE_MS - 1);
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions, "still waiting before the bound").toEqual([]);
  turn.clock.advance(1);
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toEqual([
    {
      kind: "turn_completed",
      status: "failed",
      error: OPENCODE_FOLDER_SETUP_FAILURE,
    },
  ]);
  expect(turn.lease.marked).toEqual([]);
  expect(turn.lease.recoveries()).toBe(0);
  expect(turn.fake.prompts(), "no prompt").toBe(0);
  expect(turn.notices).toEqual([OPENCODE_FOLDER_SETUP_NOTICE]);
});

it("ends the turn as stopped when the member stops it during a folder setup wait", async () => {
  const turn = driven({
    fake: { hold: { event: "always" }, health: "healthy" },
  });
  void turn.send();
  await settleUntil(() => turn.fake.count("event") > 0);
  turn.clock.advance(DEADLINE_MS);
  await settleUntil(() => turn.notices.length > 0);
  turn.clock.advance(60_000);
  await turn.transport.abort();
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toEqual([
    { kind: "turn_completed", status: "interrupted" },
  ]);
  expect(turn.lease.marked).toEqual([]);
  expect(turn.fake.interrupts(), "no interrupt request").toBe(0);
});

// A server too busy to answer health in time is not stopped: the lost stream
// fails in member words (task 69853093), and the reset stays in the journal.
it("fails a lost stream in member words, not as stopped, when the health probe times out", async () => {
  const turn = driven({
    fake: {
      health: "silent",
      override: (route) => {
        if (route === "prompt") queueMicrotask(() => turn.fake.failStreams());
        return undefined;
      },
    },
  });
  await turn.send();
  await settleUntil(() => turn.fake.count("info") > 0);
  expect(turn.completions, "waits for the probe").toEqual([]);
  turn.clock.advance(PROBE_MS);
  await settleUntil(() => turn.completions.length > 0);
  // MUTANT (a timed-out probe read as a stopped server): the stopped line.
  expect(turn.completions).toEqual([streamLost]);
  expect(turn.errors).toEqual([{ name: "Error", code: "ECONNRESET" }]);
});

// A dying server: its process is not reaped yet but refuses health, or its
// pid is already gone.
for (const [dying, health, serverStopped] of [
  ["refuses health", "refused", false],
  ["is stopped", undefined, true],
] as const)
  it(`reports a stream failure in member words when the server ${dying}`, async () => {
    const turn = driven({
      fake: {
        ...(health ? { health } : {}),
        override: (route) => {
          if (route === "prompt") queueMicrotask(() => turn.fake.failStreams());
          return undefined;
        },
      },
      lease: { serverStopped: () => serverStopped },
    });
    await turn.send();
    await settleUntil(() => turn.completions.length > 0);
    expect(turn.completions).toEqual([
      {
        kind: "turn_completed",
        status: "failed",
        error: OPENCODE_SERVER_STOPPED_FAILURE,
        engineDied: true,
      },
    ]);
    expect(turn.lease.marked).toEqual([]);
    // Task 824be3df: one retry, which this fake's server loses the same way.
    expect(turn.fake.prompts()).toBe(2);
    await settleUntil(() => turn.fake.interrupts() > 0);
    expect(turn.fake.interrupts(), "no interrupt to a stopped server").toBe(0);
  });

// ---------------------------------------------------------------------------
// T9: a turn whose stream lives but whose session makes no progress. A
// sequence collision (upstream #53146) can leave a turn with no terminal
// frame; heartbeats keep its stream alive.

const PROGRESS_MS = OPENCODE_TURN_PROGRESS_CHECK_MS;

it("fails a turn that makes no progress and that OpenCode no longer runs, and stops its session", async () => {
  const turn = driven({
    fake: {
      // Not running, and its last idle is from before this prompt.
      active: () => ({}),
      session: () => ({
        outcome: "succeeded",
        time: { created: 1, updated: 2, idle: 2 },
      }),
      messages: () => [messageItems.user(turn.fake.input(1), "go", 1_001)],
    },
  });
  await turn.sendDelivered();
  turn.fake.emit(f.stepStarted("msg_stuck"));
  await turn.beat(PROGRESS_MS - DEADLINE_MS);
  expect(turn.completions, "no check before the bound").toEqual([]);
  expect(turn.fake.count("session.active")).toBe(0);
  await turn.beat(DEADLINE_MS);
  await settleUntil(
    () => turn.completions.length > 0 && turn.fake.interrupts() > 0,
  );
  expect(turn.fake.count("session.active")).toBeGreaterThan(0);
  // MUTANT: no check, so the turn waits for ever with a live stream.
  expect(turn.completions).toMatchObject([{ status: "failed" }]);
  // A line of its own, not the line of a lost stream.
  expect(turn.completions[0].error).not.toBe(
    OPENCODE_EVENT_STREAM_LOST_FAILURE,
  );
  expect(turn.completions[0].error).not.toBe(
    OPENCODE_SERVER_UNRESPONSIVE_FAILURE,
  );
  expect(turn.fake.interrupts()).toBe(1);
  expect(turn.lease.marked).toEqual([]);
});

// T9: the sequence collision failed the insert of the input itself ("Failed
// to drain Session", fx-seq-migrated, 2026-10-25), so no frame of the turn
// needs to follow the prompt answer.
it("checks a turn whose prompt OpenCode took when no frame of the turn follows", async () => {
  const turn = driven({ fake: { active: () => ({}) } });
  await turn.send();
  await settleUntil(() => false, 10);
  expect(turn.fake.prompts(), "the prompt went out").toBe(1);
  expect(turn.completions).toEqual([]);
  await turn.beat(PROGRESS_MS);
  await settleUntil(() => turn.completions.length > 0);
  // MUTANT: the check starts at a frame only, so this turn waits for ever.
  expect(turn.fake.count("session.active"), "the check ran").toBeGreaterThan(0);
  expect(turn.completions).toMatchObject([{ status: "failed" }]);
  expect(turn.completions[0].error).not.toBe(
    OPENCODE_EVENT_STREAM_LOST_FAILURE,
  );
});

it("keeps waiting on a session that OpenCode still runs, and checks again", async () => {
  const turn = driven({
    fake: { active: () => ({ [FAKE_SESSION]: { type: "running" } }) },
  });
  await turn.sendDelivered();
  turn.fake.emit(
    ...f.toolCalled("msg_tool", "call_1", "shell", { command: "sleep 600" }),
  );
  await turn.beat(PROGRESS_MS);
  await settleUntil(() => turn.fake.count("session.active") > 0);
  const checks = turn.fake.count("session.active");
  expect(checks).toBeGreaterThan(0);
  expect(turn.completions, "a long tool is not a stuck turn").toEqual([]);
  await turn.beat(PROGRESS_MS);
  await settleUntil(() => turn.fake.count("session.active") > checks);
  expect(turn.fake.count("session.active"), "a second check").toBeGreaterThan(
    checks,
  );
  turn.fake.emit(f.toolSuccess("msg_tool", "call_1", "done"));
  turn.complete();
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toMatchObject([{ status: "completed" }]);
  expect(turn.fake.interrupts()).toBe(0);
});

it("settles a turn whose session went idle unseen from its outcome", async () => {
  const turn = driven({
    fake: {
      active: () => ({}),
      session: () => ({
        outcome: "succeeded",
        time: { created: 1, updated: 5_000, idle: 5_000 },
      }),
      messages: () => [
        messageItems.user(turn.fake.input(1), "go", 1_001),
        messageItems.assistant("msg_answer", [{ type: "text", text: "Done" }], {
          created: 1_002,
        }),
        messageItems.idle("msg_idle", "succeeded", 5_000),
      ],
    },
  });
  await turn.sendDelivered();
  await turn.beat(PROGRESS_MS);
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toMatchObject([{ status: "completed" }]);
  expect(turn.texts).toEqual(["Done"]);
  expect(turn.fake.interrupts()).toBe(0);
});

// Task 0e6ed4bd: the delivered frame never came, so only the progress
// check's message read shows that OpenCode took the input.
it("settles a turn from the progress check when it never saw the delivery", async () => {
  const turn = driven({
    fake: {
      active: () => ({}),
      session: () => ({
        outcome: "succeeded",
        time: { created: 1, updated: 5_000, idle: 5_000 },
      }),
      messages: () => [
        messageItems.user(turn.fake.input(1), "go", 1_001),
        messageItems.assistant("msg_answer", [{ type: "text", text: "Done" }], {
          created: 1_002,
        }),
        messageItems.idle("msg_idle", "succeeded", 5_000),
      ],
    },
  });
  await turn.send();
  await settleUntil(() => false, 10);
  turn.fake.emit(f.succeeded());
  await settleUntil(() => false);
  expect(turn.completions, "an end before the delivery is dropped").toEqual([]);
  await turn.beat(PROGRESS_MS);
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.fake.count("session.active"), "the check ran").toBeGreaterThan(0);
  // MUTANT: the check finds the outcome but does not arm the turn, so the
  // loop drops the outcome frame, re-arms the check, and the turn waits until
  // the member stops it.
  expect(turn.completions).toMatchObject([{ status: "completed" }]);
  expect(turn.texts).toEqual(["Done"]);
  expect(turn.fake.interrupts()).toBe(0);
});

it("does not check a turn that waits for the member's answer (R2)", async () => {
  const turn = driven({ fake: { active: () => ({}) } });
  await turn.sendDelivered();
  turn.fake.emit(f.asked("per_waiting", "pwd"));
  await settleUntil(() => turn.approvals.length > 0);
  await turn.beat(PROGRESS_MS * 3);
  // MUTANT: the clock runs while the member decides, and the "not running"
  // answer fails a turn the member is about to approve.
  expect(turn.fake.count("session.active")).toBe(0);
  expect(turn.completions).toEqual([]);
  await turn.transport.approve("per_waiting", { kind: "allow_once" });
  turn.complete();
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toMatchObject([{ status: "completed" }]);
});

it("restarts the progress check at every frame of the turn's session", async () => {
  const turn = driven({ fake: { active: () => ({}) } });
  await turn.sendDelivered();
  for (let step = 0; step < 3; step++) {
    await turn.beat(PROGRESS_MS - DEADLINE_MS);
    turn.fake.emit(f.textDelta("msg_answer", `part ${step} `));
  }
  expect(turn.fake.count("session.active"), "progress, so no check").toBe(0);
  expect(turn.completions).toEqual([]);
  turn.complete();
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toMatchObject([{ status: "completed" }]);
});
