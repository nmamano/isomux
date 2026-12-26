// An OpenCode turn whose event stream goes silent (T2): the stream deadline,
// the move to a new stream with the text and the requests the turn missed,
// and how the turn ends when no new stream comes. A stream that drops:
// transport-drop.test.ts.
import { afterEach, expect, it } from "bun:test";
import { OPENCODE_SERVER_UNRESPONSIVE_FAILURE } from "./transport-failures.ts";
import {
  FAKE_CWD,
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
  stepClockUntil,
  streamLost,
  type Driven,
  type DrivenOptions,
  unresponsive,
} from "./driven-turn.ts";
import { openCodeLogPath } from "./profile-paths.ts";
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

// 2.1.4 sends ": heartbeat" every 15 s and no data frame (2026-10-25).
it("keeps a turn whose heartbeats reset the deadline, and names the agent, the failure and OpenCode's log when it misses one", async () => {
  const turn = driven({
    fake: { health: "refused" },
    transport: { agentId: "agent-driven" },
  });
  await turn.sendDelivered();
  for (let beat = 1; beat <= 3; beat++) {
    turn.clock.advance(700);
    const arms = turn.clock.arms();
    turn.fake.heartbeat();
    await settleUntil(() => turn.clock.arms() > arms);
    expect(
      turn.clock.arms(),
      `heartbeat ${beat} re-armed the deadline`,
    ).toBeGreaterThan(arms);
    expect(turn.completions, `alive after ${beat * 700} ms`).toEqual([]);
  }
  turn.clock.advance(DEADLINE_MS);
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toEqual([unresponsive]);
  expect(turn.lease.marked).toEqual([{ pid: 4242, afterPrompt: true }]);
  // A request to a server that stopped answering has no bound.
  await settleUntil(() => turn.fake.interrupts() > 0);
  expect(turn.fake.interrupts(), "no session interrupt").toBe(0);
  expect(turn.lease.recoveries(), "no replacement inside the turn").toBe(0);
  expect(turn.fake.prompts(), "the prompt is never sent again").toBe(1);
  expect(turn.fake.count("event"), "no second subscription").toBe(1);
  expect(turn.contexts).toEqual([
    {
      agentId: "agent-driven",
      failure: OPENCODE_SERVER_UNRESPONSIVE_FAILURE,
      step: "event_stream",
      openCodeLog: openCodeLogPath(FAKE_PROFILE),
    },
  ]);
});

// T2: /api/event replays nothing, so a recovery reads the session's state.
// Task 439afbc8: one silent stream must not mark the shared server.
it("moves a turn whose stream goes silent to a new stream, with the text it missed, once", async () => {
  const answer = "msg_answer";
  const turn = driven({
    fake: {
      session: () => ({ time: { created: 1, updated: 2_000 } }),
      active: () => ({ [FAKE_SESSION]: { type: "running" } }),
      messages: () => [
        messageItems.user("msg_earlier", "hi", 1),
        messageItems.assistant("msg_earlier_answer", [
          { type: "text", text: "Earlier" },
        ]),
        messageItems.idle("msg_earlier_idle", "succeeded"),
        messageItems.user(turn.fake.input(1), "go", 1_001),
        messageItems.assistant(
          answer,
          [{ type: "text", text: "Hello there" }],
          {
            created: 1_002,
            finished: false,
          },
        ),
      ],
    },
  });
  await turn.sendDelivered();
  turn.fake.emit(f.stepStarted(answer), f.textDelta(answer, "Hello"));
  await settleUntil(() => false);
  expect(turn.texts, "a part shows when it ends (task 3cb130ad)").toEqual([]);
  await missStreamDeadline(turn);
  expect(turn.fake.count("event"), "a second subscription").toBe(2);
  expect(turn.completions, "the turn goes on").toEqual([]);
  // The new stream subscribes before the reads, so nothing after them is
  // lost.
  const paths = turn.fake.requests.map((r) => r.path);
  const subscribed = paths.lastIndexOf("/api/event");
  expect(subscribed).toBeLessThan(
    paths.lastIndexOf(`/api/session/${FAKE_SESSION}`),
  );
  expect(subscribed).toBeLessThan(
    paths.lastIndexOf(`/api/session/${FAKE_SESSION}/message`),
  );
  turn.fake.emit(
    f.textDelta(answer, ", done"),
    f.textEnded(answer, "Hello there, done"),
    f.stepEnded(answer),
    f.succeeded(),
  );
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toMatchObject([{ status: "completed" }]);
  // MUTANT: no replay leaves out " there"; a replay of all of it repeats
  // "Hello"; the earlier turn's answer shows again. MUTANT (task 3cb130ad):
  // the replay ends the part that was still streaming, and ", done" is lost.
  expect(turn.texts).toEqual(["Hello there, done"]);
  expect(turn.lease.marked, "the server is not marked").toEqual([]);
  expect(turn.fake.prompts(), "the prompt is never sent again").toBe(1);
});

// Task 0e6ed4bd: OpenCode delivered the input while the stream was silent,
// so the delivered frame is lost, and only the recovery's message read shows
// that the busy period after it is this turn's.
for (const ended of ["on the new stream", "while the stream was silent"]) {
  it(`ends a turn whose delivery fell in the silence when it ends ${ended}`, async () => {
    const missed = ended !== "on the new stream";
    const answer = "msg_answer";
    const turn = driven({
      fake: {
        active: () => ({ [FAKE_SESSION]: { type: "running" } }),
        messages: () => [
          messageItems.user("msg_earlier", "hi", 1),
          messageItems.idle("msg_earlier_idle", "succeeded", 2),
          messageItems.user(turn.fake.input(1), "go", 1_001),
          messageItems.assistant(answer, [{ type: "text", text: "Hi" }], {
            created: 1_002,
          }),
          ...(missed
            ? [messageItems.idle("msg_idle", "succeeded", 1_003)]
            : []),
        ],
      },
    });
    await turn.send();
    await settleUntil(() => false, 10);
    expect(turn.fake.prompts(), "the prompt went out").toBe(1);
    await missStreamDeadline(turn);
    if (!missed) {
      expect(turn.fake.count("event"), "a second subscription").toBe(2);
      turn.fake.emit(f.succeeded());
    }
    await settleUntil(() => turn.completions.length > 0);
    // The recovery alone ends it: the progress check is 60 s away.
    expect(turn.fake.count("session.active"), "no progress check").toBe(0);
    // MUTANT: the recovery finds the input but does not arm the turn, so the
    // loop takes the end for a late end of an earlier busy period.
    expect(turn.completions).toMatchObject([{ status: "completed" }]);
    expect(turn.texts).toEqual(["Hi"]);
    expect(turn.lease.marked).toEqual([]);
  });
}

it("shows text once when the new stream repeats a part the recovery read", async () => {
  const answer = "msg_answer";
  const turn = driven({
    fake: {
      active: () => ({ [FAKE_SESSION]: { type: "running" } }),
      messages: () => [
        messageItems.user(turn.fake.input(1), "go", 1_001),
        messageItems.assistant(answer, [{ type: "text", text: "Hi" }], {
          created: 1_002,
          finished: false,
        }),
      ],
    },
  });
  await turn.sendDelivered();
  await missStreamDeadline(turn);
  // The replay's part is the last of a message that has not finished: it
  // may still stream (task 3cb130ad).
  expect(turn.texts, "the replay leaves the part open").toEqual([]);
  // The part's end, sent between the new subscription and the message read.
  turn.fake.emit(
    f.textEnded(answer, "Hi"),
    f.textDelta(answer, " there", 1),
    f.textEnded(answer, " there", 1),
    f.stepEnded(answer),
    f.succeeded(),
  );
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toMatchObject([{ status: "completed" }]);
  // MUTANT: the replay ends the part, and its live end shows it again.
  expect(turn.texts).toEqual(["Hi", " there"]);
});

// Task 3cb130ad: a part shows once, when it ends. A recovery replays every
// part the session stores, the ones the chat already shows included.
it("does not show a part again when a recovery replays it after its end", async () => {
  const answer = "msg_answer";
  const turn = driven({
    fake: {
      active: () => ({ [FAKE_SESSION]: { type: "running" } }),
      messages: () => [
        messageItems.user(turn.fake.input(1), "go", 1_001),
        messageItems.assistant(
          answer,
          [
            { type: "text", text: "Hi" },
            { type: "text", text: " th" },
          ],
          { created: 1_002, finished: false },
        ),
      ],
    },
  });
  await turn.sendDelivered();
  turn.fake.emit(
    f.stepStarted(answer),
    f.textDelta(answer, "H"),
    f.textDelta(answer, "i"),
    f.textEnded(answer, "Hi"),
    f.textDelta(answer, " th", 1),
  );
  await settleUntil(() => turn.texts.length > 0);
  expect(turn.texts, "the first part ended").toEqual(["Hi"]);
  await missStreamDeadline(turn);
  expect(turn.fake.count("event"), "a second subscription").toBe(2);
  turn.fake.emit(
    f.textDelta(answer, "ere", 1),
    f.textEnded(answer, " there", 1),
    f.stepEnded(answer),
    f.succeeded(),
  );
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toMatchObject([{ status: "completed" }]);
  // MUTANT: every ended frame shows its part, the replayed one included.
  expect(turn.texts).toEqual(["Hi", " there"]);
});

// Task 3cb130ad: 2.1.4 stores a reasoning part's end as its time.completed,
// and a text part's not at all. A later part does not end a reasoning part:
// text can start before the reasoning ends.
const reasoningFrame = (
  type: "delta" | "ended",
  message: string,
  text: string,
) => ({
  id: `evt_reasoning_${type}_${text}`,
  type: `session.reasoning.${type}`,
  data: {
    sessionID: FAKE_SESSION,
    assistantMessageID: message,
    ordinal: 0,
    ...(type === "delta" ? { delta: text } : { text }),
  },
});
const thoughts = (turn: Driven) =>
  turn.events.flatMap((e) => (e.kind === "thinking" ? [e.text] : []));

it("keeps a replayed reasoning part with no end mark open, before a later part", async () => {
  const answer = "msg_answer";
  const turn = driven({
    fake: {
      active: () => ({ [FAKE_SESSION]: { type: "running" } }),
      messages: () => [
        messageItems.user(turn.fake.input(1), "go", 1_001),
        messageItems.assistant(
          answer,
          [
            { type: "reasoning", text: "Weigh", time: { created: 1_003 } },
            { type: "text", text: "A" },
          ],
          { created: 1_002, finished: false },
        ),
      ],
    },
  });
  await turn.sendDelivered();
  await missStreamDeadline(turn);
  expect(turn.fake.count("event"), "a second subscription").toBe(2);
  expect(thoughts(turn), "the reasoning is open").toEqual([]);
  turn.fake.emit(
    reasoningFrame("delta", answer, " it"),
    reasoningFrame("ended", answer, "Weigh it"),
    f.textDelta(answer, "nswer"),
    f.textEnded(answer, "Answer"),
    f.stepEnded(answer),
    f.succeeded(),
  );
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toMatchObject([{ status: "completed" }]);
  // MUTANT: only the message's last part can be open, so the replay ends
  // the reasoning at "Weigh" and " it" is lost.
  expect(thoughts(turn)).toEqual(["Weigh it"]);
  expect(turn.texts).toEqual(["Answer"]);
});

it("shows a replayed reasoning part with an end mark at the replay, even as its message's last part", async () => {
  const answer = "msg_answer";
  const turn = driven({
    fake: {
      active: () => ({ [FAKE_SESSION]: { type: "running" } }),
      messages: () => [
        messageItems.user(turn.fake.input(1), "go", 1_001),
        messageItems.assistant(
          answer,
          [
            { type: "text", text: "Looking" },
            {
              type: "reasoning",
              text: "Read the file",
              time: { created: 1_003, completed: 1_004 },
            },
          ],
          { created: 1_002, finished: false },
        ),
      ],
    },
  });
  await turn.sendDelivered();
  await missStreamDeadline(turn);
  expect(turn.fake.count("event"), "a second subscription").toBe(2);
  turn.fake.emit(
    ...f.toolCalled(answer, "call_read", "read", { path: "a.txt" }),
    f.toolSuccess(answer, "call_read", "content"),
    f.stepEnded(answer),
    f.succeeded(),
  );
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toMatchObject([{ status: "completed" }]);
  // MUTANT: the last part of an unfinished message stays open whatever its
  // mark, and the reasoning shows only at the turn's end, after the tool.
  expect(
    turn.events
      .map((e) => e.kind)
      .filter((kind) =>
        ["assistant_text", "thinking", "tool_call"].includes(kind),
      ),
  ).toEqual(["assistant_text", "thinking", "tool_call"]);
  expect(thoughts(turn)).toEqual(["Read the file"]);
});

// Task 3cb130ad: a part shows when it ends. A stream that ends first keeps
// the part's text, once, before the failed end.
it("keeps the text of a part that was open when its stream ended", async () => {
  // A server whose health check fails: the ended stream fails the turn.
  const turn = driven({ fake: { status: { info: 503 } } });
  await turn.sendDelivered();
  turn.fake.emit(
    f.stepStarted("msg_answer"),
    f.textDelta("msg_answer", "Half"),
    f.textDelta("msg_answer", " a sentence"),
  );
  await settleUntil(() => false);
  expect(turn.texts, "the part is open").toEqual([]);
  turn.fake.endStreams();
  await stepClockUntil(turn, () => turn.completions.length > 0);
  expect(turn.completions).toMatchObject([{ status: "failed" }]);
  // MUTANT: the stream's fail drops the open part, or each delta is an entry.
  expect(turn.texts).toEqual(["Half a sentence"]);
  const order = turn.events.map((e) => e.kind);
  expect(order.indexOf("assistant_text")).toBeLessThan(
    order.indexOf("turn_completed"),
  );
});

it("completes a turn that finished while its stream was silent, from its outcome, with its text and its bill", async () => {
  const answer = "msg_answer";
  const turn = driven({
    fake: {
      session: () => ({
        outcome: "succeeded",
        time: { created: 1, updated: 5_000, idle: 5_000 },
      }),
      messages: () => [
        messageItems.user("msg_earlier", "hi", 1),
        messageItems.assistant("msg_earlier_answer", [
          { type: "text", text: "Earlier" },
        ]),
        messageItems.idle("msg_earlier_idle", "succeeded"),
        messageItems.user(turn.fake.input(1), "go", 1_001),
        messageItems.assistant(answer, [{ type: "text", text: "All done" }], {
          created: 1_002,
          tokens: {
            input: 1,
            output: 1,
            reasoning: 0,
            cache: { read: 0, write: 0 },
          },
        }),
        messageItems.idle("msg_idle", "succeeded", 5_000),
      ],
    },
  });
  await turn.sendDelivered();
  await missStreamDeadline(turn);
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toMatchObject([{ status: "completed" }]);
  expect(turn.completions[0].usage, "the missed step is billed").toEqual({
    inputTokens: 1,
    outputTokens: 1,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
  });
  expect(turn.texts).toEqual(["All done"]);
  expect(turn.lease.marked).toEqual([]);
  expect(turn.fake.interrupts(), "a finished session needs no stop").toBe(0);
});

it("fails a turn whose session failed while its stream was silent", async () => {
  const turn = driven({
    fake: {
      session: () => ({
        outcome: "failed",
        time: { created: 1, updated: 5_000, idle: 5_000 },
      }),
      messages: () => [
        messageItems.user(turn.fake.input(1), "go", 1_001),
        messageItems.idle("msg_idle", "failed", 5_000),
      ],
    },
  });
  await turn.sendDelivered();
  await missStreamDeadline(turn);
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toMatchObject([{ status: "failed" }]);
  expect(turn.lease.marked).toEqual([]);
});

it("ends a turn the member stopped while its stream was silent as stopped", async () => {
  const turn = driven({
    fake: {
      session: () => ({
        outcome: "interrupted",
        time: { created: 1, updated: 5_000, idle: 5_000 },
      }),
      messages: () => [
        messageItems.user(turn.fake.input(1), "go", 1_001),
        messageItems.idle("msg_idle", "interrupted", 5_000),
      ],
    },
  });
  await turn.sendDelivered();
  await turn.transport.abort();
  await missStreamDeadline(turn);
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toEqual([
    { kind: "turn_completed", status: "interrupted" },
  ]);
  expect(turn.lease.marked).toEqual([]);
});

it("fails only its own turn when a server that answers health does not answer the new subscription", async () => {
  const turn = driven({
    fake: { hold: { event: "later" }, health: "healthy" },
  });
  await turn.sendDelivered();
  await missStreamDeadline(turn);
  expect(turn.fake.count("event"), "the new subscription is pending").toBe(2);
  expect(turn.completions).toEqual([]);
  turn.clock.advance(DEADLINE_MS);
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toEqual([streamLost]);
  expect(turn.lease.marked, "a server that answers health is kept").toEqual([]);
});

it("marks a server that answers neither health nor the new subscription", async () => {
  const turn = driven({ fake: { hold: { event: "later" }, health: "silent" } });
  await turn.sendDelivered();
  turn.clock.advance(DEADLINE_MS);
  await settleUntil(() => turn.fake.count("info") > 0);
  turn.clock.advance(PROBE_MS);
  await settleUntil(() => turn.fake.count("event") === 2);
  expect(turn.fake.count("event"), "a slow health answer is not proof").toBe(2);
  expect(turn.lease.marked).toEqual([]);
  turn.clock.advance(DEADLINE_MS);
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toEqual([unresponsive]);
  expect(turn.lease.marked).toEqual([{ pid: 4242, afterPrompt: true }]);
});

it("recovers a turn's first stream once, and fails it alone when the new stream sends nothing after it connects", async () => {
  const turn = driven({
    fake: { active: () => ({ [FAKE_SESSION]: { type: "running" } }) },
  });
  await turn.sendDelivered();
  await missStreamDeadline(turn);
  expect(turn.fake.count("event"), "the first stream is recovered").toBe(2);
  expect(turn.completions).toEqual([]);
  await missStreamDeadline(turn);
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toEqual([streamLost]);
  expect(turn.fake.count("event"), "no third subscription").toBe(2);
  expect(turn.lease.marked).toEqual([]);
});

it("shows a request the turn's session asked while its stream was silent, once", async () => {
  const asked = f.asked("per_in_silence", "pwd");
  const turn = driven({
    fake: {
      active: () => ({ [FAKE_SESSION]: { type: "running" } }),
      permissions: () => [asked.data],
    },
  });
  await turn.sendDelivered();
  await missStreamDeadline(turn);
  expect(turn.approvals).toEqual(["per_in_silence"]);
  // The new stream repeats it; a later one is new.
  turn.fake.emit(asked, f.asked("per_after", "ls"));
  await settleUntil(() => turn.approvals.length > 1);
  expect(turn.approvals).toEqual(["per_in_silence", "per_after"]);
  expect(turn.completions).toEqual([]);
});

// A subagent that started, or was reopened, and asked during the silence:
// its session.created frame was lost. 2.1.4 lists every open request of the
// folder at GET /api/permission/request, each with its own session, and a
// child session names its parent (probe of 2026-10-25; 2.1.4 has no
// /children route).
it("shows a subagent's and a nested subagent's request asked while the stream was silent, and no other session's", async () => {
  const child = framesOf("ses_child");
  const grandchild = framesOf("ses_grandchild");
  const elsewhere = framesOf("ses_elsewhere");
  const turn = driven({
    fake: {
      active: () => ({ [FAKE_SESSION]: { type: "running" } }),
      permissionRequests: () => [
        child.asked("per_child", "pwd").data,
        grandchild.asked("per_grandchild", "ls").data,
        elsewhere.asked("per_elsewhere", "pwd").data,
      ],
      sessionsById: {
        ses_child: { parentID: FAKE_SESSION },
        ses_grandchild: { parentID: "ses_child" },
        ses_elsewhere: {},
      },
    },
  });
  await turn.sendDelivered();
  await missStreamDeadline(turn);
  await settleUntil(() => turn.approvals.length > 1);
  // MUTANT: only the agent's own session's requests come back.
  expect(turn.approvals.sort()).toEqual(["per_child", "per_grandchild"]);
  expect(
    turn.fake
      .calls("GET", /^\/api\/permission\/request$/)[0]
      .query.get("location[directory]"),
  ).toBe(FAKE_CWD);
  // The children are the turn's now: a later request of one is shown, and
  // an answer goes to its own session's route.
  turn.fake.emit(child.asked("per_child_after", "ls"));
  await settleUntil(() => turn.approvals.length > 2);
  expect(turn.approvals).toContain("per_child_after");
  await turn.transport.approve("per_grandchild", { kind: "allow_once" });
  expect(turn.fake.replies.map((r) => [r.session, r.id])).toEqual([
    ["ses_grandchild", "per_grandchild"],
  ]);
  expect(turn.completions).toEqual([]);
});

it("keeps a turn whose stream frames arrive while a permission reply is pending", async () => {
  const turn = driven({
    fake: { hold: { reply: "always" } },
    transport: { agent: "build" },
  });
  await turn.sendDelivered();
  turn.fake.emit(f.asked("per_held", "pwd"));
  await settleUntil(() => turn.fake.heldCount("reply") > 0);
  expect(turn.fake.heldCount("reply"), "the reply POST is pending").toBe(1);
  for (let beat = 1; beat <= 3; beat++) {
    turn.clock.advance(700);
    const arms = turn.clock.arms();
    turn.fake.heartbeat();
    await settleUntil(() => turn.clock.arms() > arms);
    expect(
      turn.clock.arms(),
      `heartbeat ${beat} re-armed the deadline`,
    ).toBeGreaterThan(arms);
  }
  expect(turn.completions, "alive with the reply still pending").toEqual([]);
  turn.fake.release("reply");
  turn.complete();
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toMatchObject([{ status: "completed" }]);
  expect(turn.lease.marked).toEqual([]);
});
