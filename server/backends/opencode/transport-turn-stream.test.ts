// What a turn's read loop keeps while its stream moves or its session waits:
// the text it holds, the server it began on, and its two clocks. How a silent
// stream recovers: transport-silence.test.ts. A dropped one:
// transport-drop.test.ts.
import { afterEach, expect, it } from "bun:test";
import {
  FAKE_SESSION,
  framesOf,
  messageItems,
  settleUntil,
  sse,
} from "./fake-opencode-v2.ts";
import {
  DEADLINE_MS,
  type Driven,
  type DrivenOptions,
  drivenTurn,
  missStreamDeadline,
  streamLost,
  unresponsive,
} from "./driven-turn.ts";
import { OPENCODE_TURN_PROGRESS_CHECK_MS as PROGRESS_MS } from "./transport-turn-stream.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const f = framesOf(FAKE_SESSION);
const ANSWER = "msg_answer";
const driven = (options?: DrivenOptions) => drivenTurn(cleanups, options);
const running = () => ({ [FAKE_SESSION]: { type: "running" } });

it("keeps the longer text of an open part when the recovery reads an older copy of it", async () => {
  const turn = driven({
    fake: {
      active: running,
      messages: () => [
        messageItems.user(turn.fake.input(1), "go", 1_001),
        messageItems.assistant(ANSWER, [{ type: "text", text: "Hello" }], {
          created: 1_002,
          finished: false,
        }),
      ],
    },
  });
  await turn.sendDelivered();
  turn.fake.emit(f.stepStarted(ANSWER), f.textDelta(ANSWER, "Hello there"));
  await settleUntil(() => false);
  await missStreamDeadline(turn);
  expect(turn.fake.count("event"), "a second subscription").toBe(2);
  // No text.ended comes, so the turn's end shows what the loop holds.
  turn.fake.emit(f.textDelta(ANSWER, ", friend"), f.succeeded());
  await settleUntil(() => turn.completions.length > 0);
  // MUTANT: the replay's copy replaces the part: "Hello, friend".
  expect(turn.texts).toEqual(["Hello there, friend"]);
});

it("drops the frame a silent stream left half sent, and reads the new stream from its start", async () => {
  const turn = driven({
    fake: {
      active: running,
      messages: () => [
        messageItems.user(turn.fake.input(1), "go", 1_001),
        messageItems.assistant(ANSWER, [{ type: "text", text: "One" }], {
          created: 1_002,
        }),
      ],
    },
  });
  await turn.sendDelivered();
  // The bytes stop inside a frame, and inside a two-byte character.
  const half = new TextEncoder().encode(sse(f.textDelta(ANSWER, "é")));
  turn.fake.write(half.slice(0, half.indexOf(0xc3) + 1));
  await settleUntil(() => false);
  await missStreamDeadline(turn);
  expect(turn.fake.count("event"), "a second subscription").toBe(2);
  // MUTANT: the old buffer, or the old decoder's half character, goes before
  // the first replayed frame, which then does not parse: "One" is lost.
  expect(turn.texts).toEqual(["One"]);
  turn.complete("msg_next");
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toMatchObject([{ status: "completed" }]);
});

it("marks the server the turn began on when another one has replaced it", async () => {
  let pid = 4242;
  const turn = driven({
    fake: { health: "refused" },
    lease: { currentPid: () => pid },
  });
  await turn.sendDelivered();
  pid = 5353;
  await missStreamDeadline(turn);
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toEqual([unresponsive]);
  // MUTANT: the lease's pid at the mark, which stops the new server under
  // every agent that uses it.
  expect(turn.lease.marked).toEqual([{ pid: 4242, afterPrompt: true }]);
});

it("fails a turn alone when its new stream opens and never sends a byte, and journals its last live frame", async () => {
  const turn = driven({
    fake: {
      active: running,
      messages: () => [
        messageItems.user(turn.fake.input(1), "go", 1_001),
        messageItems.assistant(ANSWER, [{ type: "text", text: "Hi" }], {
          created: 1_002,
        }),
      ],
      override: (route) =>
        route === "event" && turn.fake.count("event") > 1
          ? new Response(new ReadableStream<Uint8Array>({}))
          : undefined,
    },
  });
  await turn.sendDelivered();
  await missStreamDeadline(turn);
  expect(turn.fake.count("event"), "a second subscription").toBe(2);
  expect(turn.texts, "the replay reached the chat").toEqual(["Hi"]);
  expect(turn.completions, "the turn goes on").toEqual([]);
  await missStreamDeadline(turn);
  await settleUntil(() => turn.completions.length > 0);
  // MUTANT: only a chunk arms the deadline, so this turn waits for ever.
  expect(turn.completions).toMatchObject([streamLost]);
  expect(turn.lease.marked).toEqual([]);
  // MUTANT: the replay's frames count as the stream's.
  expect(turn.silences.map((line) => line.lastTurnEvent?.type)).toEqual([
    "session.inbox.delivered",
    "session.inbox.delivered",
  ]);
});

// A question form, as fixtures/v2/probe-question-form.jsonl has it.
const formCreated = {
  type: "form.created",
  data: {
    form: {
      id: "frm_1",
      sessionID: FAKE_SESSION,
      metadata: { kind: "question" },
    },
  },
};
const formEnd = (type: string) => ({
  type,
  data: { sessionID: FAKE_SESSION, id: "frm_1" },
});
const waits: {
  name: string;
  ask: object;
  answer: (turn: Driven) => unknown;
}[] = [
  {
    name: "a permission the member answers, with no frame after it",
    ask: f.asked("per_1", "pwd"),
    answer: (turn) => turn.transport.approve("per_1", { kind: "allow_once" }),
  },
  {
    name: "a permission OpenCode closes",
    ask: f.asked("per_1", "pwd"),
    answer: (turn) =>
      turn.fake.emit({
        type: "permission.replied",
        data: { sessionID: FAKE_SESSION, requestID: "per_1", reply: "reject" },
      }),
  },
  {
    name: "a question that is answered",
    ask: formCreated,
    answer: (turn) => turn.fake.emit(formEnd("form.replied")),
  },
  {
    name: "a question that is cancelled",
    ask: formCreated,
    answer: (turn) => turn.fake.emit(formEnd("form.cancelled")),
  },
];
for (const { name, ask, answer } of waits)
  it(`stops the progress check for ${name}, and starts it again after`, async () => {
    // OpenCode no longer runs the session, so a check fails the turn.
    const turn = driven({ fake: { active: () => ({}) } });
    await turn.sendDelivered();
    turn.fake.emit(ask);
    await settleUntil(() =>
      turn.events.some(
        (e) => e.kind === "approval_request" || e.kind === "input_request",
      ),
    );
    await turn.beat(PROGRESS_MS + DEADLINE_MS);
    // MUTANT: the ask leaves the clock running.
    expect(turn.fake.count("session.active"), "no check in the wait").toBe(0);
    expect(turn.completions).toEqual([]);
    await answer(turn);
    await settleUntil(() => false);
    await turn.beat(PROGRESS_MS);
    await settleUntil(() => turn.completions.length > 0);
    // MUTANT: the answer does not start the clock, and the turn waits for ever.
    expect(turn.fake.count("session.active"), "the check ran").toBe(1);
    expect(turn.completions).toMatchObject([{ status: "failed" }]);
  });

const cards = (turn: Driven) =>
  turn.events.flatMap((e) =>
    e.kind === "tool_call" || e.kind === "tool_result"
      ? [[e.kind, e.toolUseId]]
      : [],
  );

it("shows the call before the result of a tool whose call the stream lost", async () => {
  const turn = driven();
  await turn.sendDelivered();
  turn.fake.emit(f.toolSuccess("msg_tool", "call_1", "done"));
  turn.complete();
  await settleUntil(() => turn.completions.length > 0);
  // MUTANT: a result card with no call.
  expect(cards(turn)).toEqual([
    ["tool_call", "msg_tool:call_1"],
    ["tool_result", "msg_tool:call_1"],
  ]);
});

it("shows each tool once when a recovery replays one that ended and one that runs", async () => {
  const tool = (id: string, status: string) => ({
    type: "tool",
    id,
    name: "shell",
    state: { status, input: { command: "pwd" }, content: [] },
  });
  const turn = driven({
    fake: {
      active: running,
      messages: () => [
        messageItems.user(turn.fake.input(1), "go", 1_001),
        messageItems.assistant(
          "msg_tool",
          [
            tool("call_1", "completed"),
            tool("call_2", "running"),
            tool("call_3", "completed"),
          ],
          { created: 1_002, finished: false },
        ),
      ],
    },
  });
  await turn.sendDelivered();
  turn.fake.emit(
    ...f.toolCalled("msg_tool", "call_1", "shell", { command: "pwd" }),
    f.toolSuccess("msg_tool", "call_1", "done"),
    ...f.toolCalled("msg_tool", "call_2", "shell", { command: "pwd" }),
  );
  await settleUntil(() => cards(turn).length === 3);
  await missStreamDeadline(turn);
  expect(turn.fake.count("event"), "a second subscription").toBe(2);
  turn.fake.emit(f.toolSuccess("msg_tool", "call_2", "done"));
  turn.complete();
  await settleUntil(() => turn.completions.length > 0);
  // The third call ran in the silence: its cards prove that the replay came.
  // MUTANT: the replay shows the first tool's result, or the second one's
  // call, again.
  expect(cards(turn)).toEqual([
    ["tool_call", "msg_tool:call_1"],
    ["tool_result", "msg_tool:call_1"],
    ["tool_call", "msg_tool:call_2"],
    ["tool_call", "msg_tool:call_3"],
    ["tool_result", "msg_tool:call_3"],
    ["tool_result", "msg_tool:call_2"],
  ]);
});
