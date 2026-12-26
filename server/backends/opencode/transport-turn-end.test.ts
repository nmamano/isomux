// What a failed or stopped OpenCode turn leaves: its open requests are
// rejected, its session is stopped, and the next prompt waits for that stop.
import { afterEach, expect, it } from "bun:test";
import { FAKE_SESSION, framesOf, settleUntil } from "./fake-opencode-v2.ts";
import {
  DEADLINE_MS,
  drivenTurn,
  stepClockUntil,
  streamLost,
  type Driven,
  type DrivenOptions,
} from "./driven-turn.ts";
import type { NormalizedEvent } from "../types.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

// ---------------------------------------------------------------------------
// Turns on a driven clock: the stream deadline, recovery and the progress
// check.

const f = framesOf(FAKE_SESSION);

const driven = (options?: DrivenOptions) => drivenTurn(cleanups, options);

// Task 9251ff1d: the turn end withdrew the card, but OpenCode waited on the
// request for ever.
// Task ae32f2e9: a stream that drops on a server that answers health with an
// error fails the turn, and the drop never marks the shared server. A server
// that does not answer health in time is busy, not refused: its drop moves the
// turn to a new stream (task 69853093, transport-drop.test.ts).
it("rejects to OpenCode a request still open when its stream fails on a server that answers health with an error", async () => {
  const turn = driven({ fake: { status: { info: 503 } } });
  await turn.sendDelivered();
  turn.fake.emit(f.asked("per_open", "pwd"));
  await settleUntil(() => turn.approvals.length > 0);
  expect(turn.approvals, "the request is open").toEqual(["per_open"]);
  turn.fake.failStreams();
  await stepClockUntil(
    turn,
    () => turn.completions.length > 0 && turn.fake.replies.length > 0,
  );
  // MUTANT (a drop takes the silence's verdict): unresponsive, and marked.
  expect(turn.completions).toEqual([streamLost]);
  expect(turn.lease.marked).toEqual([]);
  expect(turn.fake.count("event"), "no new stream").toBe(1);
  expect(turn.withdrawn).toEqual(["per_open"]);
  // MUTANT: the turn end only withdraws the card.
  expect(turn.fake.replies.map((r) => [r.id, r.body])).toEqual([
    ["per_open", { decision: "reject" }],
  ]);
  await stepClockUntil(turn, () => turn.fake.interrupts() > 0);
  expect(turn.fake.interrupts(), "the session is stopped").toBe(1);
});

// Task 4817cf7b: a turn that failed after its prompt went out must not run on
// unseen. 2.1.4 stops a session with /interrupt.
for (const [how, options, failTurn] of [
  [
    "its stream ends",
    { status: { info: 503 } },
    (turn: Driven) => turn.fake.endStreams(),
  ],
  [
    "its stream fails",
    { status: { info: 503 } },
    (turn: Driven) => turn.fake.failStreams(),
  ],
  ["OpenCode refuses its prompt", { status: { prompt: 500 } }, () => {}],
] as const)
  it(`stops its session when ${how} after the prompt went out`, async () => {
    const turn = driven({ fake: options });
    await turn.send();
    failTurn(turn);
    await stepClockUntil(
      turn,
      () => turn.completions.length > 0 && turn.fake.interrupts() > 0,
    );
    expect(turn.completions).toMatchObject([{ status: "failed" }]);
    expect(turn.fake.interrupts()).toBe(1);
    const paths = turn.fake.requests.map((r) => r.path);
    expect(
      paths.lastIndexOf(`/api/session/${FAKE_SESSION}/interrupt`),
    ).toBeGreaterThan(paths.indexOf(`/api/session/${FAKE_SESSION}/prompt`));
  });

// OpenCode must not take the interrupt as the answer to the request.
it("stops a failed turn's session only after OpenCode took the reject of its open request", async () => {
  const turn = driven({
    fake: { hold: { reply: "always" }, status: { info: 503 } },
  });
  await turn.sendDelivered();
  turn.fake.emit(f.asked("per_asked", "pwd"));
  await settleUntil(() => turn.approvals.length > 0);
  turn.fake.failStreams();
  await stepClockUntil(turn, () => turn.fake.heldCount("reply") > 0);
  await settleUntil(() => turn.fake.interrupts() > 0);
  expect(turn.completions).toMatchObject([{ status: "failed" }]);
  expect(turn.fake.interrupts(), "no interrupt while the reject is open").toBe(
    0,
  );
  turn.fake.release("reply");
  await settleUntil(() => turn.fake.interrupts() > 0);
  expect(turn.fake.replies.map((r) => r.body)).toEqual([
    { decision: "reject" },
  ]);
  expect(turn.fake.interrupts()).toBe(1);
});

it("does not stop the session when a turn fails before its prompt after an earlier turn sent one", async () => {
  let entries = 0;
  const turn = driven({
    lease: {
      onBeginTurn: () => {
        if (++entries === 2) throw new Error("begin turn failed");
      },
    },
  });
  await turn.sendDelivered();
  turn.complete();
  await settleUntil(() => turn.completions.length > 0);
  await turn.send();
  await settleUntil(
    () => turn.completions.length > 1 && turn.fake.interrupts() > 0,
  );
  expect(entries, "the second turn failed at its entry").toBe(2);
  expect(turn.completions).toMatchObject([
    { status: "completed" },
    { status: "failed" },
  ]);
  expect(turn.fake.prompts(), "one prompt, the first turn's").toBe(1);
  expect(turn.fake.interrupts()).toBe(0);
});

// A queued message starts the next turn on the same session at once. The
// failed turn's late interrupt must not stop it.
it("sends the next turn's prompt only after the failed turn's interrupt answered", async () => {
  const turn = driven({
    fake: { hold: { interrupt: "always" }, status: { info: 503 } },
  });
  await turn.sendDelivered();
  turn.fake.failStreams();
  await stepClockUntil(
    turn,
    () => turn.completions.length > 0 && turn.fake.heldCount("interrupt") > 0,
  );
  expect(turn.completions).toMatchObject([{ status: "failed" }]);
  const next = turn.send();
  await settleUntil(() => turn.fake.prompts() > 1);
  expect(turn.fake.prompts(), "the next prompt waits").toBe(1);
  turn.fake.release("interrupt");
  await settleUntil(() => turn.fake.prompts() > 1);
  expect(turn.fake.prompts()).toBe(2);
  await next;
  turn.fake.emit(f.delivered(turn.fake.input(2)));
  turn.complete();
  await settleUntil(() => turn.completions.length > 1);
  expect(turn.completions).toMatchObject([
    { status: "failed" },
    { status: "completed" },
  ]);
});

it("sends the next turn's prompt at the deadline when the failed turn's interrupt never answers", async () => {
  const turn = driven({
    fake: { hold: { interrupt: "always" }, status: { info: 503 } },
  });
  await turn.sendDelivered();
  turn.fake.failStreams();
  await stepClockUntil(
    turn,
    () => turn.completions.length > 0 && turn.fake.heldCount("interrupt") > 0,
  );
  const next = turn.send();
  await settleUntil(() => turn.fake.prompts() > 1);
  expect(turn.fake.prompts(), "the next prompt waits").toBe(1);
  await turn.beat(DEADLINE_MS);
  await settleUntil(() => turn.fake.prompts() > 1);
  expect(turn.fake.prompts(), "the prompt went at the bound").toBe(2);
  await next;
  turn.fake.emit(f.delivered(turn.fake.input(2)));
  turn.complete();
  await settleUntil(() => turn.completions.length > 1);
  expect(turn.completions).toMatchObject([
    { status: "failed" },
    { status: "completed" },
  ]);
  turn.fake.release("interrupt");
});

it("sends no prompt when the member stops the next turn while it waits on the failed turn's interrupt", async () => {
  const turn = driven({
    fake: { hold: { interrupt: "always" }, status: { info: 503 } },
  });
  await turn.sendDelivered();
  turn.fake.failStreams();
  await stepClockUntil(
    turn,
    () => turn.completions.length > 0 && turn.fake.heldCount("interrupt") > 0,
  );
  const next = turn.send();
  await settleUntil(() => turn.fake.prompts() > 1);
  void turn.transport.abort();
  turn.fake.release("interrupt");
  await settleUntil(() => turn.completions.length > 1);
  turn.fake.release("interrupt");
  await next;
  expect(turn.completions).toEqual([
    expect.objectContaining({ status: "failed" }),
    { kind: "turn_completed", status: "interrupted" },
  ]);
  expect(turn.fake.prompts(), "no prompt after the stop").toBe(1);
});

// Task 9251ff1d: the turn can end between the safety check of a request and
// its card. A request with no command fails the check open, and its warning
// is the moment to end the turn.
it("refuses a request whose turn ends while its safety check runs", async () => {
  const turn = driven();
  const events: NormalizedEvent[] = [];
  let endOnNotice = false;
  let endedInCheck = false;
  await turn.transport.send([{ type: "text", text: "go" }], (event) => {
    events.push(event);
    if (endOnNotice && event.kind === "system_text") {
      endOnNotice = false;
      endedInCheck = true;
      turn.transport.close();
    }
  });
  turn.fake.emit(f.delivered(turn.fake.input(1)));
  endOnNotice = true;
  const unchecked = f.asked("per_unchecked", "pwd");
  turn.fake.emit({ ...unchecked, data: { ...unchecked.data, resources: [] } });
  await settleUntil(
    () =>
      turn.fake.replies.length > 0 ||
      events.some((event) => event.kind === "approval_request"),
  );
  expect(endedInCheck, "the turn ended inside the safety check").toBe(true);
  // MUTANT: no check after the safety handler says "prompt" shows the card
  // after the turn ended.
  expect(events.some((event) => event.kind === "approval_request")).toBe(false);
  expect(turn.fake.replies.map((r) => [r.id, r.body])).toEqual([
    ["per_unchecked", { decision: "reject" }],
  ]);
});
