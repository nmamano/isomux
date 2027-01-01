// A stream that drops mid-turn, by a reset or a clean end (task ae32f2e9,
// GitHub #103). One OpenCode server serves many agents, so one reset must not
// fail every turn on it. A turn that OpenCode took moves to a new stream, as
// after a silence (transport-silence.test.ts), at most twice. A drop is no
// evidence that the server froze: it never marks the server. The cleanup of a
// turn that a drop fails is in transport-turn-end.test.ts.
import { afterEach, expect, it } from "bun:test";
import {
  OPENCODE_EVENT_STREAM_LOST_FAILURE,
  OPENCODE_SERVER_STOPPED_FAILURE,
} from "./failure-texts.ts";
import {
  FAKE_SESSION,
  framesOf,
  messageItems,
  settleUntil,
  type FakeOptions,
} from "./fake-opencode-v2.ts";
import {
  DEADLINE_MS,
  drivenTurn,
  missStreamDeadline,
  stepClockUntil,
  type Driven,
  type DrivenOptions,
} from "./driven-turn.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const f = framesOf(FAKE_SESSION);
const driven = (options?: DrivenOptions) => drivenTurn(cleanups, options);

const drops = [
  ["resets", (turn: Driven) => turn.fake.failStreams()],
  ["ends", (turn: Driven) => turn.fake.endStreams()],
] as const;
const running = () => ({ [FAKE_SESSION]: { type: "running" } });
const lost = {
  kind: "turn_completed",
  status: "failed",
  error: OPENCODE_EVENT_STREAM_LOST_FAILURE,
  engineDied: true,
} as const;

// The turn can end while no stream is open: its end frame is lost then.
for (const [drop, dropStream] of drops)
  for (const ended of ["on the new stream", "while no stream was open"]) {
    it(`moves a turn whose stream ${drop} to a new stream, and ends it when it ends ${ended}`, async () => {
      const missed = ended !== "on the new stream";
      const answer = "msg_answer";
      const turn = driven({
        fake: {
          session: () =>
            missed
              ? {
                  outcome: "succeeded",
                  time: { created: 1, updated: 5_000, idle: 5_000 },
                }
              : { time: { created: 1, updated: 2_000 } },
          active: running,
          messages: () => [
            messageItems.user(turn.fake.input(1), "go", 1_001),
            messageItems.assistant(answer, [{ type: "text", text: "Done" }], {
              created: 1_002,
              finished: missed,
            }),
            ...(missed
              ? [messageItems.idle("msg_idle", "succeeded", 5_000)]
              : []),
          ],
        },
      });
      await turn.sendDelivered();
      dropStream(turn);
      await settleUntil(() => false);
      // MUTANT: today's fast failure.
      expect(turn.completions, "the drop does not fail the turn").toEqual([]);
      expect(turn.fake.count("event"), "it waits before it subscribes").toBe(1);
      await stepClockUntil(turn, () => turn.fake.count("event") > 1);
      expect(turn.fake.count("event"), "a second subscription").toBe(2);
      if (!missed)
        turn.fake.emit(
          f.textEnded(answer, "Done"),
          f.stepEnded(answer),
          f.succeeded(),
        );
      await settleUntil(() => turn.completions.length > 0);
      expect(turn.completions).toMatchObject([{ status: "completed" }]);
      expect(turn.texts).toEqual(["Done"]);
      expect(turn.fake.prompts(), "the prompt is never sent again").toBe(1);
      expect(turn.lease.marked, "the server is not marked").toEqual([]);
      expect(turn.errors).toEqual([]);
      // The silence journal is for silences only.
      expect(turn.silences).toEqual([]);
      await settleUntil(() => turn.fake.interrupts() > 0);
      expect(turn.fake.interrupts(), "a completed turn needs no stop").toBe(0);
    });
  }

// The budget: two new streams per turn, then the drop fails the turn. A new
// stream that got only its connect frame still counts as one that may drop
// and be replaced (the silence guard is not for drops). The member reads the
// lost-stream line, and the reset stays in the error journal (task 69853093).
it("fails a turn whose stream drops a third time as a lost stream, rejects its open request and stops its session", async () => {
  const turn = driven({
    fake: {
      active: running,
      messages: () => [messageItems.user(turn.fake.input(1), "go", 1_001)],
    },
  });
  await turn.sendDelivered();
  turn.fake.emit(f.asked("per_open", "pwd"));
  await settleUntil(() => turn.approvals.length > 0);
  for (const subscriptions of [2, 3]) {
    turn.fake.failStreams();
    await stepClockUntil(turn, () => turn.fake.count("event") >= subscriptions);
    // MUTANT (drop counted as a silence): the second drop fails alone.
    expect(turn.fake.count("event"), "a new subscription").toBe(subscriptions);
    expect(turn.completions, "the turn goes on").toEqual([]);
  }
  turn.fake.failStreams();
  await stepClockUntil(
    turn,
    () => turn.completions.length > 0 && turn.fake.interrupts() > 0,
  );
  // MUTANT (the raw reset reaches the member): "OpenCode event stream
  // failed (Error/ECONNRESET; ...)". Not a verdict about the server either.
  expect(turn.completions).toEqual([lost]);
  expect(turn.errors).toEqual([{ name: "Error", code: "ECONNRESET" }]);
  await stepClockUntil(turn, () => turn.fake.count("event") > 3, 5_000);
  expect(turn.fake.count("event"), "no subscription past the budget").toBe(3);
  expect(turn.lease.marked).toEqual([]);
  expect(turn.withdrawn).toEqual(["per_open"]);
  expect(turn.fake.replies.map((r) => [r.id, r.body])).toEqual([
    ["per_open", { decision: "reject" }],
  ]);
  expect(turn.fake.interrupts()).toBe(1);
  expect(turn.fake.prompts()).toBe(1);
});

// Engine stops reset every stream. A server gone at the drop keeps today's
// stopped verdict, which retries the turn once on the replacement
// (transport-retry.test.ts), with no pause.
// A pid that is gone while its address still answers health (the check before
// recover's probe).
for (const how of ["refuses health", "process is gone"])
  it(`fails a turn as stopped, without a mark, when its server ${how} after the drop's pause`, async () => {
    let gone = false;
    const fake: FakeOptions = {
      active: running,
      // The retry's stream on the replacement is lost the same way.
      override: (route) => {
        if (route === "prompt" && turn.fake.prompts() > 1)
          queueMicrotask(() => turn.fake.failStreams());
        return undefined;
      },
    };
    const turn = driven({ fake, lease: { serverStopped: () => gone } });
    await turn.sendDelivered();
    turn.fake.failStreams();
    await settleUntil(() => false);
    // MUTANT: today's fast failure.
    expect(turn.completions, "the drop waits first").toEqual([]);
    // The engine stops during the pause.
    if (how === "refuses health") fake.health = "refused";
    else gone = true;
    await stepClockUntil(turn, () => turn.completions.length > 0);
    // MUTANT (recover's probe takes the refusal): unresponsive, and marked.
    // MUTANT (no server check after the pause): the turn moves to a new
    // stream on the stopped server's address.
    expect(turn.completions[0]).toEqual({
      kind: "turn_completed",
      status: "failed",
      error: OPENCODE_SERVER_STOPPED_FAILURE,
      engineDied: true,
    });
    expect(turn.lease.marked).toEqual([]);
  });

// Only a turn that OpenCode took has something to catch up on.
it("fails a turn at once when its stream drops before OpenCode answered the prompt", async () => {
  const turn = driven({ fake: { hold: { prompt: "always" } } });
  void turn.send();
  await settleUntil(() => turn.fake.heldCount("prompt") > 0);
  turn.fake.failStreams();
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toMatchObject([{ status: "failed" }]);
  expect(turn.fake.count("event")).toBe(1);
  turn.fake.release("prompt");
});

// The member's stop goes out while no stream is open, so its interrupted frame
// is lost. The new stream's session read ends the turn as stopped.
it("ends a turn the member stops while its dropped stream waits as stopped", async () => {
  let stopped = false;
  const turn = driven({
    fake: {
      session: () =>
        stopped
          ? {
              outcome: "interrupted",
              time: { created: 1, updated: 5_000, idle: 5_000 },
            }
          : { time: { created: 1, updated: 2_000 } },
      active: () => (stopped ? {} : running()),
      messages: () => [
        messageItems.user(turn.fake.input(1), "go", 1_001),
        ...(stopped
          ? [messageItems.idle("msg_idle", "interrupted", 5_000)]
          : []),
      ],
    },
  });
  await turn.sendDelivered();
  turn.fake.failStreams();
  await settleUntil(() => false);
  // MUTANT: today's fast failure.
  expect(turn.completions, "the drop waits first").toEqual([]);
  const stop = turn.transport.abort();
  await settleUntil(() => turn.fake.interrupts() > 0);
  stopped = true;
  await stop;
  await stepClockUntil(turn, () => turn.completions.length > 0);
  expect(turn.completions).toEqual([
    { kind: "turn_completed", status: "interrupted" },
  ]);
  expect(turn.errors).toEqual([]);
  expect(turn.lease.marked).toEqual([]);
});

// The loop reads a drop only when it is free. A silence recovery can move the
// turn to a new stream first, and the old stream's drop must not replace the
// new one (or fail the turn).
it("does not replace a new stream for a drop of the stream it replaced", async () => {
  const turn = driven({
    fake: { hold: { reply: "always" }, active: running },
    transport: { agent: "build" },
  });
  await turn.sendDelivered();
  turn.fake.emit(f.asked("per_held", "pwd"));
  await settleUntil(() => turn.fake.heldCount("reply") > 0);
  // The loop waits on the reply, and the drop queues behind it.
  turn.fake.failStreams();
  await settleUntil(() => false);
  turn.clock.advance(DEADLINE_MS);
  await settleUntil(() => false);
  turn.fake.release("reply");
  await stepClockUntil(turn, () => turn.fake.count("event") > 1);
  expect(turn.fake.count("event"), "the turn moved to a new stream").toBe(2);
  await turn.beat(5_000);
  // MUTANT (a drop not tied to its stream): a third subscription, or today's
  // failure.
  expect(turn.fake.count("event"), "the new stream stays").toBe(2);
  expect(turn.completions).toEqual([]);
  turn.complete();
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toMatchObject([{ status: "completed" }]);
  expect(turn.lease.marked).toEqual([]);
});

// A drop is not a silence: the first silence after a drop gets the first
// silence's recovery, and the journal counts it as the first.
it("recovers the first silence after a drop, and journals it as the first", async () => {
  const turn = driven({ fake: { active: running } });
  await turn.sendDelivered();
  turn.fake.failStreams();
  await stepClockUntil(turn, () => turn.fake.count("event") > 1);
  expect(turn.fake.count("event")).toBe(2);
  await missStreamDeadline(turn);
  // MUTANT (a drop counted as a silence): the new stream, which got only its
  // connect frame, fails alone.
  expect(turn.fake.count("event"), "the silence moved the turn again").toBe(3);
  expect(turn.completions).toEqual([]);
  expect(turn.silences.map((s) => [s.silence, s.outcome])).toEqual([
    [1, "recovered"],
  ]);
  turn.complete();
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toMatchObject([{ status: "completed" }]);
});

// Task 69853093: a health probe that times out (2 s) is a busy server, not a
// stopped one: its process runs and its port takes connections. A drop on it
// moves the turn to a new stream like a drop on a healthy server.
it("moves a turn whose stream resets on a server too busy to answer health to a new stream", async () => {
  const turn = driven({ fake: { active: running, health: "silent" } });
  await turn.sendDelivered();
  turn.fake.failStreams();
  await settleUntil(() => false);
  await stepClockUntil(
    turn,
    () => turn.fake.count("event") > 1 || turn.completions.length > 0,
  );
  // MUTANT (today: a drop needs a healthy probe): the raw reset fails the
  // turn.
  expect(turn.completions, "the drop does not fail the turn").toEqual([]);
  expect(turn.fake.count("event"), "a second subscription").toBe(2);
  expect(turn.fake.count("info"), "the probes ran").toBeGreaterThan(0);
  turn.complete();
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toMatchObject([{ status: "completed" }]);
  expect(turn.lease.marked).toEqual([]);
  expect(turn.drops).toMatchObject([{ probe: "silent", outcome: "recovered" }]);
});

// The new stream on a busy server is bounded like a silence's, but a drop
// never marks the server: when the bound expires, the turn fails alone.
it("fails a turn alone, without a mark, when its new stream after a drop on a busy server does not open in time", async () => {
  const turn = driven({
    fake: { active: running, health: "silent", hold: { event: "later" } },
  });
  await turn.sendDelivered();
  turn.fake.failStreams();
  await settleUntil(() => false);
  await stepClockUntil(turn, () => turn.completions.length > 0, 60_000);
  expect(turn.fake.count("event"), "the second subscription went out").toBe(2);
  expect(turn.fake.heldCount("event"), "it never answered").toBe(1);
  // MUTANT (recover's expired-and-silent branch also for a drop): the
  // unresponsive line, and the shared server marked.
  expect(turn.completions).toEqual([lost]);
  expect(turn.lease.marked).toEqual([]);
  expect(turn.drops).toMatchObject([
    { probe: "silent", outcome: "failed", reason: "resubscribe_failed" },
  ]);
  turn.fake.release("event");
});

// Only a read error or an end of the turn's stream is a lost stream. Any
// other throw in the frame loop keeps its own words, and is no drop.
it("keeps the words of a failure in the frame loop that is not a drop", async () => {
  const turn = driven({
    fake: { active: running },
    onEvent: (event) => {
      if (event.kind === "assistant_text") throw new Error("consumer failed");
    },
  });
  await turn.sendDelivered();
  turn.fake.emit(
    f.stepStarted("msg_answer"),
    f.textDelta("msg_answer", "Done"),
    f.textEnded("msg_answer", "Done"),
  );
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toMatchObject([{ status: "failed" }]);
  // MUTANT (every throw in the loop mapped): the lost-stream line.
  expect(turn.completions[0]?.error).not.toBe(
    OPENCODE_EVENT_STREAM_LOST_FAILURE,
  );
  expect(turn.errors, "the frame loop's own failure").toEqual([
    { name: "Error" },
  ]);
  expect(turn.fake.count("event"), "no new stream").toBe(1);
  expect(turn.drops).toEqual([]);
});
