// The journal of a dropped event stream (task 69853093): one line per reset
// or end of the turn's stream before the turn settled, with what the turn
// waited on, the probe, and how the drop ended. A failed drop names the guard
// that failed the turn, so a report from any office says why. Every field is
// Isomux-authored or an OpenCode name in a fixed shape: no frame body and no
// error message. The recovery itself is in transport-drop.test.ts.
import { afterEach, expect, it, spyOn } from "bun:test";
import {
  OPENCODE_EVENT_STREAM_LOST_FAILURE,
  OPENCODE_SERVER_STOPPED_FAILURE,
} from "./failure-texts.ts";
import {
  FAKE_PROFILE,
  FAKE_SESSION,
  failure,
  framesOf,
  messageItems,
  settleUntil,
  type FakeOptions,
} from "./fake-opencode-v2.ts";
import {
  drivenTurn,
  stepClockUntil,
  type DrivenOptions,
} from "./driven-turn.ts";
import { openCodeLogPath } from "./profile-paths.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const CANARY = "DROP_JOURNAL_FRAME_BODY_CANARY";
const f = framesOf(FAKE_SESSION);
const driven = (options?: DrivenOptions) => drivenTurn(cleanups, options);
const running = () => ({ [FAKE_SESSION]: { type: "running" } });
const lost = {
  kind: "turn_completed",
  status: "failed",
  error: OPENCODE_EVENT_STREAM_LOST_FAILURE,
  engineDied: true,
} as const;

it("journals a reset that the turn recovers from with what the turn waited on, once", async () => {
  const turn = driven({
    fake: { active: running },
    transport: { agentId: "agent-driven" },
  });
  await turn.sendDelivered();
  turn.fake.emit(
    f.stepStarted("msg_tool"),
    ...f.toolCalled("msg_tool", "call_1", "shell", {
      command: `echo ${CANARY}`,
    }),
    framesOf("ses_other").textDelta("msg_other", CANARY),
  );
  await settleUntil(() => false);
  turn.fake.failStreams();
  await stepClockUntil(turn, () => turn.fake.count("event") > 1);
  await settleUntil(() => turn.drops.length > 0);
  expect(turn.completions, "the turn goes on").toEqual([]);
  // MUTANT (no line): an empty journal.
  expect(turn.drops).toHaveLength(1);
  const [drop] = turn.drops;
  // MUTANT (a copy of the silence's waitingOn rule that misses a case): the
  // same fields as the silence line at the same point.
  expect(drop).toMatchObject({
    agentId: "agent-driven",
    sessionId: FAKE_SESSION,
    drop: 1,
    how: "reset",
    errorName: "Error",
    errorCode: "ECONNRESET",
    lastEvent: { type: "session.text.delta" },
    lastTurnEvent: { type: "session.tool.called" },
    waitingOn: "tool",
    tools: ["shell"],
    promptConfirmed: true,
    probe: "healthy",
    outcome: "recovered",
    openCodeLog: openCodeLogPath(FAKE_PROFILE),
  });
  expect(drop.reason, "a reason only for a failed drop").toBeUndefined();
  expect(drop.chunks, "the dropped stream delivered frames").toBeGreaterThan(0);
  expect(drop.sinceLastChunkMs).toBeGreaterThanOrEqual(0);
  expect(Number.isNaN(Date.parse(drop.droppedAt))).toBe(false);
  expect(Date.parse(drop.promptSentAt!)).toBeLessThanOrEqual(
    Date.parse(drop.lastTurnEvent!.at),
  );
  // MUTANT (the error's message in the line): the reset's own words.
  expect(JSON.stringify(turn.drops)).not.toContain(failure.message);
  expect(JSON.stringify(turn.drops)).not.toContain(CANARY);
  turn.complete();
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toMatchObject([{ status: "completed" }]);
  expect(turn.drops, "one line per drop").toHaveLength(1);
  // A drop is not a silence.
  expect(turn.silences).toEqual([]);
});

it("journals a stream end on a turn that finished while no stream was open as completed", async () => {
  const turn = driven({
    fake: {
      session: () => ({
        outcome: "succeeded",
        time: { created: 1, updated: 5_000, idle: 5_000 },
      }),
      active: running,
      messages: () => [
        messageItems.user(turn.fake.input(1), "go", 1_001),
        messageItems.assistant("msg_answer", [{ type: "text", text: "Done" }], {
          created: 1_002,
          finished: true,
        }),
        messageItems.idle("msg_idle", "succeeded", 5_000),
      ],
    },
  });
  await turn.sendDelivered();
  turn.fake.endStreams();
  await stepClockUntil(turn, () => turn.completions.length > 0);
  expect(turn.completions).toMatchObject([{ status: "completed" }]);
  expect(turn.drops).toMatchObject([
    { drop: 1, how: "ended", outcome: "completed" },
  ]);
  // An end has no error.
  expect(turn.drops[0]?.errorName).toBeUndefined();
  expect(turn.drops[0]?.errorCode).toBeUndefined();
});

it("journals each drop of a turn and names the budget as the reason of the one that fails it, before the failure", async () => {
  const turn = driven({ fake: { active: running } });
  await turn.sendDelivered();
  for (const subscriptions of [2, 3]) {
    turn.fake.failStreams();
    await stepClockUntil(turn, () => turn.fake.count("event") >= subscriptions);
  }
  turn.fake.failStreams();
  await stepClockUntil(turn, () => turn.completions.length > 0);
  expect(turn.completions).toEqual([lost]);
  expect(turn.drops.map((d) => [d.drop, d.outcome, d.reason])).toEqual([
    [1, "recovered", undefined],
    [2, "recovered", undefined],
    [3, "failed", "drop_limit"],
  ]);
  // MUTANT (the line written after the failure): "error" before "drop".
  expect(turn.journal, "each drop line before the failure").toEqual([
    "drop",
    "drop",
    "drop",
    "error",
  ]);
});

it("journals a drop before OpenCode answered the prompt as unconfirmed", async () => {
  const turn = driven({ fake: { hold: { prompt: "always" } } });
  void turn.send();
  await settleUntil(() => turn.fake.heldCount("prompt") > 0);
  turn.fake.failStreams();
  await settleUntil(() => turn.completions.length > 0);
  turn.fake.release("prompt");
  expect(turn.completions).toEqual([lost]);
  expect(turn.drops).toMatchObject([
    {
      how: "reset",
      promptConfirmed: false,
      outcome: "failed",
      reason: "prompt_unconfirmed",
    },
  ]);
  expect(turn.journal).toEqual(["drop", "error"]);
});

// The turn's second stream fails before it delivers a frame.
it("journals a drop of a stream that delivered nothing as nothing received", async () => {
  const turn = driven({
    fake: {
      active: running,
      override: (route) =>
        route === "event" && turn.fake.count("event") > 1
          ? new Response(
              new ReadableStream({
                start: (controller) => controller.error(failure),
              }),
            )
          : undefined,
    },
  });
  await turn.sendDelivered();
  turn.fake.failStreams();
  await stepClockUntil(turn, () => turn.completions.length > 0);
  expect(turn.completions).toEqual([lost]);
  expect(turn.fake.count("event")).toBe(2);
  expect(
    turn.drops.map((d) => [d.drop, d.chunks > 0, d.outcome, d.reason]),
  ).toEqual([
    [1, true, "recovered", undefined],
    [2, false, "failed", "nothing_received"],
  ]);
  expect(turn.drops[1]?.promptConfirmed).toBe(true);
});

it("journals a drop on a server that answers health with an error as unhealthy", async () => {
  const turn = driven({ fake: { active: running, health: "unhealthy" } });
  await turn.sendDelivered();
  turn.fake.failStreams();
  await stepClockUntil(turn, () => turn.completions.length > 0);
  expect(turn.completions).toEqual([lost]);
  expect(turn.fake.count("event"), "no new stream").toBe(1);
  expect(turn.lease.marked).toEqual([]);
  expect(turn.drops).toMatchObject([
    {
      probe: "unhealthy",
      outcome: "failed",
      reason: "server_unhealthy",
    },
  ]);
  expect(turn.journal).toEqual(["drop", "error"]);
});

// The line names the outcome the member sees, whichever check found the
// stopped server: at the drop, after the pause, or the recovery's own probe
// (the stopped verdict then comes from the failure's check). The turn had an
// effect, so it is not retried.
for (const when of ["at the drop", "after the pause", "at the recovery"])
  it(`journals a drop on a server that stopped ${when} as stopped`, async () => {
    let gone = false;
    let refusedFrom = Number.POSITIVE_INFINITY;
    const fake: FakeOptions = {
      active: running,
      get health() {
        return turn.fake.count("info") >= refusedFrom ? "refused" : "healthy";
      },
    };
    const turn = driven({ fake, lease: { serverStopped: () => gone } });
    await turn.sendDelivered();
    turn.fake.emit(f.stepStarted("msg_answer"), f.textDelta("msg_answer", "a"));
    await settleUntil(() => false);
    const probes = turn.fake.count("info");
    // The drop's probes: one before the pause, one after it, and the
    // recovery's.
    if (when === "at the drop") refusedFrom = probes + 1;
    if (when === "at the recovery") refusedFrom = probes + 3;
    turn.fake.failStreams();
    await settleUntil(() => false);
    if (when === "after the pause") gone = true;
    await stepClockUntil(turn, () => turn.completions.length > 0);
    expect(turn.completions).toEqual([
      {
        kind: "turn_completed",
        status: "failed",
        error: OPENCODE_SERVER_STOPPED_FAILURE,
        engineDied: true,
      },
    ]);
    if (when === "at the recovery")
      expect(
        turn.fake.count("info"),
        "the recovery's probe ran",
      ).toBeGreaterThanOrEqual(probes + 3);
    expect(turn.drops).toMatchObject([{ outcome: "server_stopped" }]);
    expect(turn.drops[0]?.reason).toBeUndefined();
    expect(turn.journal).toEqual(["drop", "error"]);
  });

// A close during the pause ends the turn with no failure: the line still
// says how the drop ended.
it("journals a drop whose turn closed during the pause as ended", async () => {
  const turn = driven({ fake: { active: running } });
  await turn.sendDelivered();
  turn.fake.failStreams();
  await settleUntil(() => false);
  expect(turn.completions, "the drop waits first").toEqual([]);
  turn.transport.close();
  await stepClockUntil(turn, () => turn.drops.length > 0, 5_000);
  expect(turn.drops).toMatchObject([{ drop: 1, outcome: "ended" }]);
  expect(turn.drops[0]?.reason).toBeUndefined();
  expect(turn.fake.count("event"), "no new stream").toBe(1);
});

// Observability must not stop the recovery.
it("recovers a turn whose drop journal throws", async () => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  cleanups.push(() => logged.mockRestore());
  let calls = 0;
  const turn = driven({
    fake: { active: running },
    transport: {
      streamDropSink: () => {
        calls++;
        throw new Error("journal failed");
      },
    },
  });
  await turn.sendDelivered();
  turn.fake.failStreams();
  await stepClockUntil(
    turn,
    () => turn.fake.count("event") > 1 || turn.completions.length > 0,
  );
  expect(calls, "the sink was called").toBe(1);
  // MUTANT (the sink call unguarded): the throw fails the turn.
  expect(turn.completions).toEqual([]);
  expect(turn.fake.count("event")).toBe(2);
  turn.complete();
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toMatchObject([{ status: "completed" }]);
});
