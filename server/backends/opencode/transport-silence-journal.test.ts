// The log lines of a silent OpenCode turn: what it waited on, the probe, and
// how the turn went on or ended.
import { afterEach, expect, it } from "bun:test";
import {
  FAKE_PROFILE,
  FAKE_SESSION,
  framesOf,
  messageItems,
  settleUntil,
} from "./fake-opencode-v2.ts";
import {
  DEADLINE_MS,
  drivenTurn,
  missStreamDeadline,
  streamLost,
  type DrivenOptions,
  unresponsive,
} from "./driven-turn.ts";
import { openCodeLogPath } from "./profile-paths.ts";
import { msg } from "../../../shared/i18n/log-message.ts";

const CANARY = "LOCAL_FAILURE_HEADER_SECRET_CANARY";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

// ---------------------------------------------------------------------------
// Turns on a driven clock: the stream deadline, recovery and the progress
// check.

const f = framesOf(FAKE_SESSION);

const driven = (options?: DrivenOptions) => drivenTurn(cleanups, options);

// ---------------------------------------------------------------------------
// The journal of a silence (task 430d7bfd): one line per silence, at the
// deadline, before the recovery's effects, with how the recovery ended. Every
// field is Isomux-authored or an OpenCode name in a fixed shape.

// Another session's frame, with text that must never reach the journal.
const otherSessionText = () =>
  framesOf("ses_other").textDelta("msg_other", CANARY);

it("journals a silent turn's running tool, its last frames, the probe and its recovery, once per silence", async () => {
  const turn = driven({
    fake: { active: () => ({ [FAKE_SESSION]: { type: "running" } }) },
    transport: { agentId: "agent-driven" },
  });
  await turn.sendDelivered();
  turn.fake.emit(
    f.stepStarted("msg_tool"),
    ...f.toolCalled("msg_tool", "call_1", "shell", {
      command: `echo ${CANARY}`,
    }),
    otherSessionText(),
  );
  await settleUntil(() => false);
  await missStreamDeadline(turn);
  expect(turn.completions, "the turn goes on").toEqual([]);
  expect(turn.silences).toHaveLength(1);
  const [first] = turn.silences;
  expect(first).toMatchObject({
    agentId: "agent-driven",
    sessionId: FAKE_SESSION,
    silence: 1,
    lastEvent: { type: "session.text.delta" },
    lastTurnEvent: { type: "session.tool.called" },
    waitingOn: "tool",
    tools: ["shell"],
    probe: "healthy",
    outcome: "recovered",
    openCodeLog: openCodeLogPath(FAKE_PROFILE),
  });
  expect(Date.parse(first.promptSentAt!)).toBeLessThanOrEqual(
    Date.parse(first.lastTurnEvent!.at),
  );
  // The new stream sends only its connect frame, so the next silence fails
  // the turn alone.
  await missStreamDeadline(turn);
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toEqual([streamLost]);
  expect(turn.silences[1]).toMatchObject({
    silence: 2,
    lastEvent: { type: "server.connected" },
    lastTurnEvent: { type: "session.tool.called" },
    waitingOn: "tool",
    outcome: "failed_alone",
  });
  expect(turn.journal, "each silence line before the failure").toEqual([
    "silence",
    "silence",
    "error",
  ]);
  expect(JSON.stringify(turn.silences)).not.toContain(CANARY);
});

it("journals a silent turn that waits on a permission request on a server that refuses health as marked", async () => {
  const turn = driven({ fake: { health: "refused" } });
  await turn.sendDelivered();
  turn.fake.emit(f.asked("per_asked", "pwd"));
  await settleUntil(() => turn.approvals.length > 0);
  turn.clock.advance(DEADLINE_MS);
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toEqual([unresponsive]);
  expect(turn.silences).toMatchObject([
    {
      waitingOn: "permission",
      permissions: ["shell"],
      lastTurnEvent: { type: "permission.asked" },
      probe: "refused",
      outcome: "marked",
    },
  ]);
  expect(turn.journal).toEqual(["silence", "error"]);
});

it("journals a silent turn in a provider retry with its attempt and no provider text", async () => {
  const turn = driven({
    fake: { active: () => ({ [FAKE_SESSION]: { type: "running" } }) },
  });
  await turn.sendDelivered();
  turn.fake.emit(
    f.stepStarted("msg_retry"),
    f.retry("msg_retry", 3, `HTTP 503 ${CANARY}`),
  );
  await settleUntil(() => turn.notices.length > 0);
  await missStreamDeadline(turn);
  expect(turn.silences).toMatchObject([
    {
      lastTurnEvent: { type: "session.retry.scheduled" },
      waitingOn: "retry",
      // Attempt 3 is the second retry.
      retryAttempt: 2,
      outcome: "recovered",
    },
  ]);
  expect(JSON.stringify(turn.silences)).not.toContain(CANARY);
});

it("journals a silent turn whose model step was open and that finished in the silence as completed", async () => {
  const turn = driven({
    fake: {
      session: () => ({
        outcome: "succeeded",
        time: { created: 1, updated: 5_000, idle: 5_000 },
      }),
      messages: () => [
        messageItems.user(turn.fake.input(1), "go", 1_001),
        messageItems.assistant(
          "msg_answer",
          [{ type: "text", text: "All done" }],
          {
            created: 1_002,
          },
        ),
        messageItems.idle("msg_idle", "succeeded", 5_000),
      ],
    },
  });
  await turn.sendDelivered();
  turn.fake.emit(f.stepStarted("msg_answer"), f.textDelta("msg_answer", "All"));
  await settleUntil(() => false);
  await missStreamDeadline(turn);
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toMatchObject([{ status: "completed" }]);
  expect(turn.texts).toEqual(["All done"]);
  expect(turn.silences).toMatchObject([
    { waitingOn: "model", probe: "healthy", outcome: "completed" },
  ]);
  expect(turn.silences[0].tools).toBeUndefined();
  expect(turn.journal).toEqual(["silence"]);
});

it("journals a silence before the prompt went out, and one that the turn's close ended", async () => {
  const turn = driven({
    fake: { hold: { plugin: "always", event: "later" }, health: "healthy" },
  });
  void turn.send();
  await settleUntil(() => turn.fake.heldCount("plugin") > 0);
  await missStreamDeadline(turn);
  expect(turn.fake.count("event"), "the new subscription is pending").toBe(2);
  expect(turn.silences, "written when the recovery ends").toEqual([]);
  turn.transport.close();
  await settleUntil(() => turn.silences.length > 0);
  expect(turn.silences).toMatchObject([
    {
      lastEvent: { type: "server.connected" },
      waitingOn: "prompt_not_sent",
      probe: "healthy",
      outcome: "ended",
    },
  ]);
  expect(turn.silences[0].promptSentAt).toBeUndefined();
  expect(turn.silences[0].lastTurnEvent).toBeUndefined();
});

// The frames before the silence decide what the journal says it waited on: a
// step that ended waits on none, and a tool that completed leaves the model,
// without that tool.
for (const [ended, frames, lastTurnEvent, waitingOn] of [
  [
    "a model step",
    () => [f.stepStarted("msg_a"), f.stepEnded("msg_a")],
    "session.step.ended",
    "none",
  ],
  [
    "a tool",
    () => [
      f.stepStarted("msg_a"),
      ...f.toolCalled("msg_a", "call_1", "shell", { command: "pwd" }),
      f.toolSuccess("msg_a", "call_1", "ok"),
    ],
    "session.tool.success",
    "model",
  ],
] as const)
  it(`journals what a silent turn waits on after ${ended} ended`, async () => {
    const turn = driven({
      fake: { active: () => ({ [FAKE_SESSION]: { type: "running" } }) },
    });
    await turn.sendDelivered();
    turn.fake.emit(...frames());
    await settleUntil(() => false);
    await missStreamDeadline(turn);
    expect(turn.silences).toMatchObject([
      {
        lastTurnEvent: { type: lastTurnEvent },
        waitingOn,
        outcome: "recovered",
      },
    ]);
    expect(turn.silences[0].tools).toBeUndefined();
  });

// recover() makes no request outside its own catch; what can throw in it is
// an injected dependency. Here the deadline scheduler refuses the recovery's
// bound, after the probe and before any outcome.
it("journals a recovery that throws as error, before the turn's failure line", async () => {
  const turn = driven({
    fake: { active: () => ({ [FAKE_SESSION]: { type: "running" } }) },
  });
  const arm = turn.clock.scheduler.setTimeout;
  let refuseBound = false;
  turn.clock.scheduler.setTimeout = (callback, delayMs) => {
    if (refuseBound && delayMs === DEADLINE_MS) {
      refuseBound = false;
      throw new Error("scheduler refused");
    }
    return arm(callback, delayMs);
  };
  await turn.sendDelivered();
  refuseBound = true;
  await missStreamDeadline(turn);
  await settleUntil(() => turn.completions.length > 0);
  expect(refuseBound, "the recovery asked for its bound").toBe(false);
  expect(turn.completions).toMatchObject([{ status: "failed" }]);
  expect(turn.silences).toMatchObject([{ probe: "healthy", outcome: "error" }]);
  expect(turn.journal).toEqual(["silence", "error"]);
});

// Task d4a7031e: a changed setting waits for every turn on the shared server,
// and the turn says it ran on the previous settings.
const previousSettings = msg("systemEntries.openCodePreviousSettings");
for (const pending of [true, false])
  it(`${pending ? "says once" : "does not say"} that a turn uses the previous settings when the server's replacement ${pending ? "waits" : "does not wait"}`, async () => {
    const turn = driven({ lease: { replacementPending: pending } });
    await turn.sendDelivered();
    turn.complete();
    await settleUntil(() => turn.completions.length > 0);
    expect(turn.completions).toMatchObject([{ status: "completed" }]);
    expect(
      turn.notices.filter(
        (notice) => JSON.stringify(notice) === JSON.stringify(previousSettings),
      ),
    ).toHaveLength(pending ? 1 : 0);
  });
