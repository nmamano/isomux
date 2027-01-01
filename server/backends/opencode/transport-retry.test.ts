// GitHub #87 (task 824be3df): a turn that failed only because the shared
// OpenCode server went silent or stopped, before it had any effect, goes
// once more to the replacement server. A turn with an effect, a stop, a
// steer or a lost stream on a live server fails as before.
import { afterEach, expect, it } from "bun:test";
import {
  OPENCODE_EVENT_STREAM_LOST_FAILURE,
  OPENCODE_SERVER_STOPPED_FAILURE,
} from "./failure-texts.ts";
import { OPENCODE_SERVER_UNRESPONSIVE_FAILURE } from "./transport-failures.ts";
import { OpenCodeTransport } from "./transport.ts";
import type {
  OpenCodeErrorContext,
  OpenCodeTurnRetry,
} from "./transport-types.ts";
import {
  drivenClock,
  FAKE_CWD,
  FAKE_SESSION,
  fakeOpenCode,
  fakeSupervisor,
  framesOf,
  messageItems,
  settleUntil,
  type FakeOptions,
} from "./fake-opencode-v2.ts";
import { OPENCODE_ADOPTION_HEALTH_TIMEOUT_MS as PROBE_MS } from "./server-health.ts";
import type { NormalizedEvent } from "../types.ts";
import { msg, type LogText } from "../../../shared/i18n/log-message.ts";

const DEADLINE_MS = 1_000;
const OLD_PID = 4242;
const NEW_PID = 4343;
const f = framesOf(FAKE_SESSION);
const RETRIED = JSON.stringify(msg("systemEntries.openCodeTurnRetried"));

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Completion = Extract<NormalizedEvent, { kind: "turn_completed" }>;

// A turn on a server that the supervisor replaces at the next turn entry
// after the first: the replacement answers health and every request, and
// has a new pid. fakeOptions stays live, so a test can freeze the server
// again.
function retryHarness(
  options: {
    fake?: FakeOptions;
    // When beginTurn of this turn entry (1-based) waits for the test.
    gateAt?: number;
    // The first server's process is gone (its pid no longer runs).
    stopped?: boolean;
    // After the default replacement: how the new server misbehaves.
    onReplace?: (fakeOptions: FakeOptions) => void;
    // The turn entry (1-based) at which the supervisor replaces the server.
    replaceAt?: number;
  } = {},
) {
  const clock = drivenClock();
  const fakeOptions: FakeOptions = { pendingInputs: true, ...options.fake };
  const fake = fakeOpenCode(fakeOptions);
  cleanups.push(fake.restore);
  let begins = 0;
  let replaced = false;
  let openGate = () => {};
  const gate = new Promise<void>((resolve) => (openGate = resolve));
  const lease = fakeSupervisor({
    pid: OLD_PID,
    currentPid: () => (replaced ? NEW_PID : OLD_PID),
    serverStopped: () => Boolean(options.stopped) && !replaced,
    onBeginTurn: () => {
      begins++;
      if (begins === (options.replaceAt ?? 2)) {
        replaced = true;
        fakeOptions.health = "healthy";
        delete fakeOptions.hold;
        options.onReplace?.(fakeOptions);
      }
    },
    beginTurnGate: () => (begins === options.gateAt ? gate : undefined),
  });
  const retries: OpenCodeTurnRetry[] = [];
  const contexts: (OpenCodeErrorContext | undefined)[] = [];
  const transport = new OpenCodeTransport({
    supervisor: lease.supervisor,
    cwd: FAKE_CWD,
    model: "provider/model",
    systemPrompt: "system",
    sessionId: FAKE_SESSION,
    agentId: "agent-retry",
    eventStreamDeadlineMs: DEADLINE_MS,
    deadlineScheduler: clock.scheduler,
    safeErrorSink: (_error, context) => contexts.push(context),
    turnRetrySink: (retry) => retries.push({ ...retry }),
  });
  cleanups.push(async () => {
    transport.close();
    openGate();
    await settleUntil(() => false, 50);
  });
  const events: NormalizedEvent[] = [];
  const completions: Completion[] = [];
  const notices: LogText[] = [];
  const send = (text = "go") =>
    transport.send([{ type: "text", text }], (event) => {
      events.push(event);
      if (event.kind === "turn_completed") completions.push(event);
      if (event.kind === "system_text") notices.push(event.text);
    });
  return {
    clock,
    fake,
    fakeOptions,
    lease,
    transport,
    retries,
    contexts,
    events,
    completions,
    send,
    openGate,
    begins: () => begins,
    replaced: () => replaced,
    retryNotices: () =>
      notices.filter((notice) => JSON.stringify(notice) === RETRIED).length,
    // The index of a request in the fake's log, or -1.
    indexOf: (method: string, pattern: RegExp, nth = 0) => {
      let seen = 0;
      return fake.requests.findIndex(
        (request) =>
          request.method === method &&
          pattern.test(request.path) &&
          seen++ === nth,
      );
    },
    cancels: () =>
      fake
        .calls("DELETE", /\/inbox\/[^/]+$/)
        .map((request) => decodeURIComponent(request.path.split("/").pop()!)),
    // The input id of prompt n (1-based), answered or not.
    input: (n: number) => fake.input(n),
    // OpenCode took the turn and ran it to a good end.
    complete: (input: string) =>
      fake.emit(
        f.delivered(input),
        f.stepStarted("msg_answer"),
        f.stepEnded("msg_answer"),
        f.succeeded(),
      ),
  };
}

type Harness = ReturnType<typeof retryHarness>;

const PROMPT = /\/prompt$/;
const unresponsive = {
  kind: "turn_completed",
  status: "failed",
  error: OPENCODE_SERVER_UNRESPONSIVE_FAILURE,
  engineDied: true,
} as const;

// The server stops answering: no frame, no heartbeat, health and a new
// subscription hang. The stream deadline, the health probe's bound and the
// recovery's bound pass, and the turn marks the server.
async function freeze(turn: Harness): Promise<void> {
  turn.fakeOptions.health = "silent";
  turn.fakeOptions.hold = { event: "always" };
  const health = turn.fake.count("info");
  const subscriptions = turn.fake.count("event");
  turn.clock.advance(DEADLINE_MS);
  await settleUntil(() => turn.fake.count("info") > health);
  turn.clock.advance(PROBE_MS);
  await settleUntil(() => turn.fake.count("event") > subscriptions);
  turn.clock.advance(DEADLINE_MS);
  await settleUntil(() => false);
}

// Time passes with a heartbeat every half deadline: the stream lives.
async function beat(turn: Harness, ms: number): Promise<void> {
  for (let passed = 0; passed < ms; passed += DEADLINE_MS / 2) {
    turn.fake.heartbeat();
    await settleUntil(() => false, 5);
    turn.clock.advance(Math.min(DEADLINE_MS / 2, ms - passed));
    await settleUntil(() => false, 5);
  }
}

function turnCompletions(turn: Harness): NormalizedEvent[] {
  return turn.events.filter((event) => event.kind === "turn_completed");
}

it("sends a turn the silent server never started again, once, to the replacement, and completes it", async () => {
  const turn = retryHarness();
  await turn.send();
  expect(turn.fake.prompts()).toBe(1);
  expect(
    turn.fake.inboxRow(turn.input(1))?.state,
    "the frozen server kept the input pending",
  ).toBe("pending");
  await freeze(turn);
  await settleUntil(() => turn.fake.prompts() === 2);
  expect(turn.lease.marked).toEqual([{ pid: OLD_PID, afterPrompt: true }]);
  expect(turn.completions, "the turn stays open across the retry").toEqual([]);
  expect(turn.fake.prompts(), "the message went out again").toBe(2);
  expect(turn.fake.promptLog.map((prompt) => prompt.text)).toEqual([
    "go",
    "go",
  ]);
  expect(turn.lease.turnsBegun(), "the retry entered a new turn").toBe(2);
  // The pending row of the first input would run with the second prompt.
  expect(turn.cancels()).toEqual([turn.input(1)]);
  expect(turn.fake.inboxRow(turn.input(1))?.state).toBe("cancelled");
  expect(
    turn.indexOf("DELETE", /\/inbox\//),
    "the stale input is cancelled before the prompt goes again",
  ).toBeLessThan(turn.indexOf("POST", PROMPT, 1));
  expect(turn.retryNotices(), "the member sees the retry").toBe(1);
  expect(turn.retries).toEqual([
    {
      agentId: "agent-retry",
      sessionId: FAKE_SESSION,
      failure: "unresponsive",
      step: "event_stream",
      serverPid: OLD_PID,
    },
  ]);
  // The first failure stays in the error journal: a retry does not hide
  // the silence.
  expect(turn.contexts).toMatchObject([
    { failure: OPENCODE_SERVER_UNRESPONSIVE_FAILURE },
  ]);
  turn.complete(turn.input(2));
  await settleUntil(() => turn.completions.length > 0);
  expect(turnCompletions(turn)).toMatchObject([{ status: "completed" }]);
  expect(turn.fake.interrupts(), "no interrupt to a marked server").toBe(0);
  expect(turn.lease.turnsEnded(), "each turn entry ended").toBe(2);
});

// Task de7a5f14: the send's receipt names the first prompt's input, which
// the retry withdrew before it sent the text again under a new id. The
// office asks about the input later, on the session it resumes (a new
// transport), so the retry reports the new id for the office's record.
// MUTANT: no report (dies on the event).
it("reports the retry's prompt id as the input's new name", async () => {
  const turn = retryHarness();
  expect(await turn.send()).toBe(turn.input(1));
  await freeze(turn);
  await settleUntil(() => turn.fake.prompts() === 2);
  await settleUntil(() =>
    turn.events.some((event) => event.kind === "input_renamed"),
  );
  expect(turn.events.filter((event) => event.kind === "input_renamed")).toEqual(
    [{ kind: "input_renamed", from: turn.input(1), to: turn.input(2) }],
  );
  turn.complete(turn.input(2));
  await settleUntil(() => turn.completions.length > 0);
  expect(turnCompletions(turn)).toMatchObject([{ status: "completed" }]);
});

for (const [what, frames] of [
  ["OpenCode delivered the input", (turn) => [f.delivered(turn.input(1))]],
  // The delivery frame got lost; a frame of the run still came.
  ["the model step started", () => [f.stepStarted("msg_step")]],
  [
    "a tool call started",
    () => [f.toolCalled("msg_step", "call_1", "bash", { command: "ls" })[0]],
  ],
  ["a subagent session was created", () => [f.created("ses_child")]],
] as [string, (turn: Harness) => object[]][])
  it(`fails as before, with no second prompt, when ${what} before the server went silent`, async () => {
    const turn = retryHarness();
    await turn.send();
    turn.fake.emit(...frames(turn));
    await settleUntil(() => false, 20);
    await freeze(turn);
    await settleUntil(() => turn.completions.length > 0);
    await settleUntil(() => false);
    expect(turnCompletions(turn)).toEqual([unresponsive]);
    expect(turn.fake.prompts(), "the prompt is not sent again").toBe(1);
    expect(turn.retries).toEqual([]);
    expect(turn.retryNotices()).toBe(0);
    expect(turn.lease.marked).toEqual([{ pid: OLD_PID, afterPrompt: true }]);
  });

it("fails when the retry's server goes silent too, after exactly two prompts", async () => {
  const turn = retryHarness();
  await turn.send();
  await freeze(turn);
  await settleUntil(() => turn.fake.prompts() === 2);
  expect(turn.completions).toEqual([]);
  await freeze(turn);
  await settleUntil(() => turn.completions.length > 0);
  await settleUntil(() => false);
  expect(turnCompletions(turn)).toEqual([unresponsive]);
  expect(turn.fake.prompts(), "one retry, never more").toBe(2);
  expect(turn.retries).toHaveLength(1);
  expect(turn.retryNotices()).toBe(1);
  expect(turn.lease.marked).toEqual([
    { pid: OLD_PID, afterPrompt: true },
    { pid: NEW_PID, afterPrompt: true },
  ]);
  expect(turn.lease.turnsEnded()).toBe(turn.lease.turnsBegun());
});

// The pending row of a failed turn's input would run again with the
// member's next message (probe A on 2.2.7: both texts in one run).
it("cancels the pending input of a turn that failed after its retry before the member's next prompt", async () => {
  const turn = retryHarness();
  await turn.send();
  await freeze(turn);
  await settleUntil(() => turn.fake.prompts() === 2);
  await freeze(turn);
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.fake.inboxRow(turn.input(2))?.state).toBe("pending");
  turn.fakeOptions.health = "healthy";
  delete turn.fakeOptions.hold;
  await turn.send("again");
  expect(turn.fake.prompts()).toBe(3);
  expect(turn.cancels()).toEqual([turn.input(1), turn.input(2)]);
  expect(turn.fake.inboxRow(turn.input(2))?.state).toBe("cancelled");
  expect(
    turn.indexOf("DELETE", /\/inbox\//, 1),
    "the stale input is cancelled before the next prompt",
  ).toBeLessThan(turn.indexOf("POST", PROMPT, 2));
  expect(
    turn.fake.inboxRow(turn.input(3))?.state,
    "the new input is not cancelled",
  ).toBe("pending");
});

it("cancels the pending input of a failed turn that was not retried before the member's next prompt", async () => {
  const turn = retryHarness();
  await turn.send();
  // A steer keeps the turn from a retry; the input row stays.
  expect(await turn.transport.steer("and this", "steer-1")).toBe(true);
  await freeze(turn);
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.fake.prompts()).toBe(1);
  expect(turn.fake.inboxRow(turn.input(1))?.state).toBe("pending");
  turn.fakeOptions.health = "healthy";
  delete turn.fakeOptions.hold;
  await turn.send("again");
  expect(turn.fake.prompts()).toBe(2);
  expect(turn.fake.inboxRow(turn.input(1))?.state).toBe("cancelled");
  // The steer's admit is the second POST to /prompt.
  expect(turn.fake.steerLog).toHaveLength(1);
  expect(
    turn.indexOf("DELETE", new RegExp(`/inbox/${turn.input(1)}$`)),
    "the stale input is cancelled before the next prompt",
  ).toBeLessThan(turn.indexOf("POST", PROMPT, 2));
  expect(turn.fake.inboxRow(turn.input(2))?.state).toBe("pending");
});

it("does not retry a turn whose steer OpenCode took before the server went silent", async () => {
  const turn = retryHarness();
  await turn.send();
  expect(await turn.transport.steer("and this", "steer-1")).toBe(true);
  await freeze(turn);
  await settleUntil(() => turn.completions.length > 0);
  await settleUntil(() => false);
  expect(turnCompletions(turn)).toEqual([unresponsive]);
  expect(turn.fake.prompts()).toBe(1);
  expect(turn.retries).toEqual([]);
});

it("ends the turn as stopped, with no second prompt, when the member stops it while the replacement starts", async () => {
  const turn = retryHarness({ gateAt: 2 });
  await turn.send();
  await freeze(turn);
  await settleUntil(() => turn.begins() === 2);
  expect(turn.completions).toEqual([]);
  expect(
    turn.transport.canAbortInPlace(),
    "the turn is still the transport's to stop",
  ).toBe(true);
  await turn.transport.abort();
  turn.openGate();
  await settleUntil(() => turn.completions.length > 0);
  await settleUntil(() => false);
  expect(turnCompletions(turn)).toEqual([
    { kind: "turn_completed", status: "interrupted" },
  ]);
  expect(turn.fake.prompts(), "no prompt after the stop").toBe(1);
  // The stop came while the retry waited for the new server: nothing to
  // interrupt, and the old server may not answer.
  expect(turn.fake.interrupts(), "no interrupt request").toBe(0);
  expect(turn.lease.turnsEnded()).toBe(turn.lease.turnsBegun());
});

it("refuses a steer while the replacement starts, and completes the retried turn", async () => {
  const turn = retryHarness({ gateAt: 2 });
  await turn.send();
  await freeze(turn);
  await settleUntil(() => turn.begins() === 2);
  expect(await turn.transport.steer("and this", "steer-1")).toBe(false);
  expect(turn.fake.steerLog, "nothing went to the silent server").toEqual([]);
  turn.openGate();
  await settleUntil(() => turn.fake.prompts() === 2);
  turn.complete(turn.input(2));
  await settleUntil(() => turn.completions.length > 0);
  expect(turnCompletions(turn)).toMatchObject([{ status: "completed" }]);
});

it("sends no prompt when the transport closes while the replacement starts", async () => {
  const turn = retryHarness({ gateAt: 2 });
  await turn.send();
  await freeze(turn);
  await settleUntil(() => turn.begins() === 2);
  turn.transport.close();
  turn.openGate();
  await settleUntil(() => false);
  expect(turn.fake.prompts()).toBe(1);
  expect(turnCompletions(turn), "at most one end").not.toMatchObject([{}, {}]);
});

// The pre-stream bound marks the server before any prompt went out.
it("retries a turn whose server stopped answering before its prompt, and sends the prompt once", async () => {
  const turn = retryHarness({
    fake: { hold: { "mcp.list": "always" }, health: "silent" },
  });
  void turn.send();
  await settleUntil(() => turn.fake.count("mcp.list") > 0);
  await beat(turn, DEADLINE_MS + PROBE_MS);
  await settleUntil(() => turn.fake.prompts() > 0);
  expect(turn.lease.marked).toEqual([{ pid: OLD_PID, afterPrompt: false }]);
  expect(turn.fake.prompts(), "the message goes out once").toBe(1);
  expect(turn.retries).toEqual([
    {
      agentId: "agent-retry",
      sessionId: FAKE_SESSION,
      failure: "unresponsive",
      step: "mcp",
      serverPid: OLD_PID,
    },
  ]);
  turn.complete(turn.input(1));
  await settleUntil(() => turn.completions.length > 0);
  expect(turnCompletions(turn)).toMatchObject([{ status: "completed" }]);
});

it("fails a turn alone when only its stream was lost on a server that still answers", async () => {
  const turn = retryHarness({ fake: { health: "healthy" } });
  await turn.send();
  turn.fakeOptions.hold = { event: "always" };
  turn.clock.advance(DEADLINE_MS);
  await settleUntil(() => turn.fake.count("event") === 2);
  turn.clock.advance(DEADLINE_MS);
  await settleUntil(() => turn.completions.length > 0);
  await settleUntil(() => false);
  expect(turnCompletions(turn)).toEqual([
    {
      kind: "turn_completed",
      status: "failed",
      error: OPENCODE_EVENT_STREAM_LOST_FAILURE,
      engineDied: true,
    },
  ]);
  expect(turn.lease.marked).toEqual([]);
  expect(turn.fake.prompts()).toBe(1);
  expect(turn.retries).toEqual([]);
});

// The delivery frame was lost in the silence, but the replacement's history
// holds the input: a new prompt would put the text in twice.
it("does not retry when the replacement's history holds the turn's input", async () => {
  let replacedHistory = false;
  const turn: Harness = retryHarness({
    fake: {
      pendingInputs: false,
      messages: () =>
        replacedHistory ? [messageItems.user(turn.input(1), "go", 1_001)] : [],
    },
  });
  await turn.send();
  replacedHistory = true;
  await freeze(turn);
  await settleUntil(() => turn.completions.length > 0);
  await settleUntil(() => false);
  expect(turnCompletions(turn)).toEqual([unresponsive]);
  expect(turn.fake.prompts()).toBe(1);
  expect(turn.retries, "no retry line for a turn not retried").toEqual([]);
  expect(turn.retryNotices(), "no retry notice").toBe(0);
  expect(turn.lease.turnsEnded()).toBe(turn.lease.turnsBegun());
});

// Task 864e01b1: the transport names each prompt's input itself, so the
// input of a prompt the frozen server never answered is still known by id.
// The id rule: a new id for each attempt, so the retry's prompt never meets
// OpenCode's reconcile of an id it already has.
// MUTANTS: no id on the prompt (dies on the first id); the retry resends
// the first id (dies on the second).
it("names each prompt's input with an id of its own, and the retry's with a new one", async () => {
  const turn = retryHarness();
  // The id each prompt request named, "" for none.
  const ids = () =>
    turn.fake.calls("POST", PROMPT).map((request) => {
      const id = (request.body as { id?: unknown } | undefined)?.id;
      return typeof id === "string" ? id : "";
    });
  const receipt = await turn.send();
  const [first] = ids();
  expect(first.startsWith("msg_"), "an OpenCode message id").toBe(true);
  expect(receipt, "the receipt names the input the transport chose").toBe(
    first,
  );
  await freeze(turn);
  await settleUntil(() => turn.fake.prompts() === 2);
  const second = ids()[1];
  expect(second.startsWith("msg_")).toBe(true);
  expect(second, "the retry names its input anew").not.toBe(first);
  expect(turn.cancels()).toEqual([first]);
  turn.complete(second);
  await settleUntil(() => turn.completions.length > 0);
  expect(turnCompletions(turn)).toMatchObject([{ status: "completed" }]);
});

// The answer must name the input the transport chose: the retry's check,
// the stale row's cancel and the delivery frame all key on it.
// MUTANT: any answered id taken (dies on the completion).
it("fails the turn when OpenCode answers the prompt with another input id", async () => {
  const turn = retryHarness({
    fake: {
      override: (route) =>
        route === "prompt"
          ? Response.json({
              data: { id: "msg_server_named", sessionID: FAKE_SESSION },
            })
          : undefined,
    },
  });
  await turn.send();
  const sent = (
    turn.fake.calls("POST", PROMPT)[0]?.body as { id?: unknown } | undefined
  )?.id;
  expect(typeof sent === "string" && sent !== "msg_server_named").toBe(true);
  await settleUntil(() => turn.completions.length > 0);
  expect(turnCompletions(turn)).toMatchObject([{ status: "failed" }]);
  expect(turn.fake.prompts()).toBe(1);
  expect(turn.retries).toEqual([]);
});

const earlierTurn = [
  messageItems.user("msg_previous", "earlier", 1),
  messageItems.assistant("msg_previous_answer", [], { created: 2 }),
];

// F1 of the model (formal/opencode-retry): the server was slow, not dead.
// After the loss verdict it took the input, answered it and ran a tool,
// then stopped. The replacement's history ends in that answer; the input is
// in it, so the text must not go in twice.
// MUTANT: the old rule for a prompt with no answer, "a user message as the
// last message counts as taken" (dies on the prompt count).
it("does not retry a turn whose unanswered input the replacement's history holds before the input's answer", async () => {
  let replacedHistory = false;
  const turn: Harness = retryHarness({
    fake: {
      pendingInputs: false,
      hold: { prompt: "first" },
      messages: () =>
        replacedHistory
          ? [
              ...earlierTurn,
              messageItems.user(turn.input(1), "go", 5),
              messageItems.assistant("msg_lost_answer", [], { created: 6 }),
            ]
          : earlierTurn,
    },
  });
  void turn.send();
  await settleUntil(() => turn.fake.heldCount("prompt") > 0);
  expect(turn.fake.heldCount("prompt"), "the prompt gets no answer").toBe(1);
  replacedHistory = true;
  await freeze(turn);
  await settleUntil(() => turn.completions.length > 0);
  await settleUntil(() => false);
  expect(turn.fake.prompts(), "the text does not go in twice").toBe(1);
  expect(turnCompletions(turn)).toEqual([unresponsive]);
  expect(turn.retries).toEqual([]);
  expect(turn.retryNotices()).toBe(0);
  expect(turn.lease.turnsEnded()).toBe(turn.lease.turnsBegun());
});

// F2 of the model: an earlier lost turn left its user message last in the
// history. This turn's input never got there, so the retry runs, and only
// this input's row is withdrawn before it.
// MUTANT: the old rule (dies on the prompt count: the clean turn fails).
it("retries a turn whose unanswered input the replacement's history lacks, when the history ends in an earlier user message", async () => {
  const turn = retryHarness({
    fake: {
      pendingInputs: false,
      hold: { prompt: "first" },
      messages: () => [
        ...earlierTurn,
        messageItems.user("msg_earlier_lost", "lost before", 3),
      ],
    },
  });
  void turn.send();
  await settleUntil(() => turn.fake.heldCount("prompt") > 0);
  expect(turn.fake.heldCount("prompt"), "the prompt gets no answer").toBe(1);
  // The frozen server wrote the input's row and never answered.
  turn.fake.addInboxRow(turn.input(1), FAKE_SESSION, "go");
  await freeze(turn);
  await settleUntil(() => turn.fake.prompts() === 2);
  expect(turn.fake.prompts(), "the text goes out again").toBe(2);
  expect(turn.cancels()).toEqual([turn.input(1)]);
  expect(turn.indexOf("DELETE", /\/inbox\//)).toBeLessThan(
    turn.indexOf("POST", PROMPT, 1),
  );
  expect(turn.retries).toMatchObject([{ failure: "unresponsive" }]);
  turn.complete(turn.input(2));
  await settleUntil(() => turn.completions.length > 0);
  await settleUntil(() => false);
  // The first prompt's late abort must not end the retried turn.
  expect(turnCompletions(turn)).toMatchObject([{ status: "completed" }]);
});

// A failed turn that was not retried, whose prompt got no answer: the next
// turn withdraws that input's row by its id, and no other row.
// MUTANTS: the old rule for no id, every pending user row (dies on the
// other row); no stale input kept for a prompt with no answer (dies on the
// input's row).
it("cancels only the unanswered input's row of a failed turn that was not retried, before the member's next prompt", async () => {
  const turn = retryHarness({
    fake: { pendingInputs: false, hold: { prompt: "first" } },
  });
  void turn.send();
  await settleUntil(() => turn.fake.heldCount("prompt") > 0);
  expect(turn.fake.heldCount("prompt"), "the prompt gets no answer").toBe(1);
  // The frozen server wrote the input's row and never answered. The other
  // row is not this transport's.
  turn.fake.addInboxRow(turn.input(1), FAKE_SESSION, "go");
  turn.fake.addInboxRow("msg_other_row", FAKE_SESSION, "not ours");
  // A steer keeps the turn from a retry.
  expect(await turn.transport.steer("and this", "steer-1")).toBe(true);
  await freeze(turn);
  await settleUntil(() => turn.completions.length > 0);
  expect(turnCompletions(turn)).toEqual([unresponsive]);
  expect(turn.fake.prompts(), "not retried").toBe(1);
  turn.fakeOptions.health = "healthy";
  delete turn.fakeOptions.hold;
  await turn.send("again");
  expect(turn.fake.prompts()).toBe(2);
  expect(turn.fake.inboxRow(turn.input(1))?.state).toBe("cancelled");
  expect(
    turn.indexOf("DELETE", new RegExp(`/inbox/${turn.input(1)}$`)),
    "the stale input is cancelled before the next prompt",
  ).toBeLessThan(turn.indexOf("POST", PROMPT, 2));
  expect(turn.fake.inboxRow("msg_other_row")?.state).toBe("pending");
});

// One agent's retry replaces the shared server, so the other agents' turns
// on it see a stopped server.
it("retries a turn whose server process stopped before the turn had an effect", async () => {
  let first = true;
  const turn = retryHarness({
    stopped: true,
    fake: {
      override: (route) => {
        if (route === "prompt" && first) {
          first = false;
          queueMicrotask(() => turn.fake.failStreams());
        }
        return undefined;
      },
    },
  });
  await turn.send();
  await settleUntil(() => turn.fake.prompts() === 2);
  expect(turn.completions).toEqual([]);
  expect(turn.retries).toEqual([
    {
      agentId: "agent-retry",
      sessionId: FAKE_SESSION,
      failure: "stopped",
      step: "event_stream",
      serverPid: OLD_PID,
    },
  ]);
  expect(turn.cancels()).toEqual([turn.input(1)]);
  turn.complete(turn.input(2));
  await settleUntil(() => turn.completions.length > 0);
  expect(turnCompletions(turn)).toMatchObject([{ status: "completed" }]);
  expect(
    turn.contexts,
    "the stopped server is in the error journal",
  ).toMatchObject([{ failure: OPENCODE_SERVER_STOPPED_FAILURE }]);
});

// Task ae32f2e9: a stream that drops after OpenCode answered the prompt waits
// before it subscribes again. An engine stop resets every stream, and a
// server already gone keeps the stopped verdict and its retry, with no wait.
it("retries at once a turn whose stream drops after the prompt's answer when its server process stopped", async () => {
  const turn = retryHarness({ stopped: true });
  await turn.send();
  await settleUntil(() => false);
  expect(turn.fake.prompts(), "OpenCode answered the prompt").toBe(1);
  turn.fake.failStreams();
  // No clock moves. MUTANT (the drop's pause before the server check): no
  // second prompt.
  await settleUntil(() => turn.fake.prompts() === 2);
  expect(turn.fake.prompts()).toBe(2);
  expect(turn.retries).toMatchObject([
    { failure: "stopped", step: "event_stream", serverPid: OLD_PID },
  ]);
  expect(turn.lease.marked).toEqual([]);
  expect(turn.completions).toEqual([]);
  turn.complete(turn.input(2));
  await settleUntil(() => turn.completions.length > 0);
  expect(turnCompletions(turn)).toMatchObject([{ status: "completed" }]);
});

// The retry's checks on the new server are requests before any prompt: a
// replacement that does not answer them must not hold the turn for ever.
it("ends a retried turn once when the replacement does not answer the retry's checks", async () => {
  const turn = retryHarness({
    onReplace: (fakeOptions) => {
      fakeOptions.health = "silent";
      fakeOptions.hold = { messages: "always", "inbox.list": "always" };
    },
  });
  await turn.send();
  await freeze(turn);
  await settleUntil(() => turn.begins() === 2);
  await settleUntil(
    () => turn.fake.count("messages") + turn.fake.count("inbox.list") > 0,
  );
  expect(
    turn.fake.heldCount("messages") + turn.fake.heldCount("inbox.list"),
    "the check waits on the new server",
  ).toBeGreaterThan(0);
  for (let round = 0; round < 4 && turn.completions.length === 0; round++) {
    turn.clock.advance(DEADLINE_MS);
    await settleUntil(() => false);
    turn.clock.advance(PROBE_MS);
    await settleUntil(() => false);
  }
  expect(turnCompletions(turn)).toMatchObject([{ status: "failed" }]);
  expect(
    turn.fake.prompts(),
    "no prompt to a server that does not answer",
  ).toBe(1);
  expect(turn.lease.turnsEnded()).toBe(turn.lease.turnsBegun());
});

// The first attempt failed while it created the session, before its turn
// began: the line still names the server it lost.
it("names the lost server's pid when the first attempt failed before its turn began", async () => {
  const turn = retryHarness({
    fake: { hold: { "session.create": "first" }, health: "silent" },
  });
  // A new conversation: the transport creates its session.
  const transport = new OpenCodeTransport({
    supervisor: turn.lease.supervisor,
    cwd: FAKE_CWD,
    model: "provider/model",
    systemPrompt: "system",
    agentId: "agent-retry",
    eventStreamDeadlineMs: DEADLINE_MS,
    deadlineScheduler: turn.clock.scheduler,
    turnRetrySink: (retry) => turn.retries.push({ ...retry }),
  });
  cleanups.push(() => transport.close());
  void transport.send([{ type: "text", text: "go" }], () => {});
  await settleUntil(() => turn.fake.count("session.create") > 0);
  turn.clock.advance(DEADLINE_MS);
  await settleUntil(() => turn.fake.count("info") > 0);
  turn.clock.advance(PROBE_MS);
  await settleUntil(() => turn.fake.prompts() > 0);
  expect(turn.lease.marked).toEqual([{ pid: OLD_PID, afterPrompt: false }]);
  expect(turn.retries).toEqual([
    {
      agentId: "agent-retry",
      sessionId: FAKE_SESSION,
      failure: "unresponsive",
      step: "session",
      serverPid: OLD_PID,
    },
  ]);
});

// A retry of a turn that failed before its prompt must keep the previous
// failed turn's stale input: that row would run with the retry's prompt.
it("cancels an earlier failed turn's pending input before the prompt of a retry that began before its own prompt", async () => {
  const turn = retryHarness({ replaceAt: 3 });
  await turn.send();
  expect(await turn.transport.steer("and this", "steer-1")).toBe(true);
  await freeze(turn);
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.fake.inboxRow(turn.input(1))?.state).toBe("pending");
  // The next turn: the stream connects, and the MCP list never answers.
  turn.fakeOptions.hold = { "mcp.list": "always" };
  void turn.send("next");
  await settleUntil(() => turn.fake.count("mcp.list") > 0);
  await beat(turn, DEADLINE_MS + PROBE_MS);
  await settleUntil(() => turn.fake.prompts() === 2);
  expect(turn.retries, "the next turn was retried").toMatchObject([
    { step: "mcp" },
  ]);
  expect(turn.fake.inboxRow(turn.input(1))?.state).toBe("cancelled");
  expect(
    turn.indexOf("DELETE", new RegExp(`/inbox/${turn.input(1)}$`)),
    "the earlier input is cancelled before the retry's prompt",
  ).toBeLessThan(turn.indexOf("POST", PROMPT, 2));
});
