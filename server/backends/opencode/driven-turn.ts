// Test support: one OpenCodeTransport turn on a driven clock, against the
// fake server, for the tests of the stream deadline, its recovery, a dropped
// stream and the progress check. Nothing here is product code.
import { OPENCODE_EVENT_STREAM_LOST_FAILURE } from "./failure-texts.ts";
import { OPENCODE_SERVER_UNRESPONSIVE_FAILURE } from "./transport-failures.ts";
import { OpenCodeTransport } from "./transport.ts";
import type {
  OpenCodeErrorContext,
  OpenCodeStreamDrop,
  OpenCodeStreamSilence,
  OpenCodeTransportOptions,
  SafeOpenCodeError,
} from "./transport-types.ts";
import {
  drivenClock,
  FAKE_CWD,
  FAKE_SESSION,
  fakeOpenCode,
  fakeSupervisor,
  framesOf,
  settleUntil,
  type FakeLeaseOptions,
  type FakeOptions,
} from "./fake-opencode-v2.ts";
import { OPENCODE_ADOPTION_HEALTH_TIMEOUT_MS as PROBE_MS } from "./server-health.ts";
import type { NormalizedEvent } from "../types.ts";
import { evaluateProposedAction } from "../../safety-policy.ts";
import type { LogText } from "../../../shared/i18n/log-message.ts";

export const DEADLINE_MS = 1_000;
const f = framesOf(FAKE_SESSION);

type Completion = Extract<NormalizedEvent, { kind: "turn_completed" }>;

export type DrivenOptions = {
  fake?: FakeOptions;
  lease?: FakeLeaseOptions;
  transport?: Partial<OpenCodeTransportOptions>;
  onEvent?: (event: NormalizedEvent) => void;
};

// cleanups: the test file's list, which its afterEach runs.
export function drivenTurn(
  cleanups: (() => void | Promise<void>)[],
  options: DrivenOptions = {},
) {
  const clock = drivenClock();
  const fake = fakeOpenCode(options.fake);
  cleanups.push(fake.restore);
  const lease = fakeSupervisor(options.lease);
  const errors: SafeOpenCodeError[] = [];
  const contexts: (OpenCodeErrorContext | undefined)[] = [];
  const silences: OpenCodeStreamSilence[] = [];
  const drops: OpenCodeStreamDrop[] = [];
  // The journal sinks, in the order they wrote.
  const journal: string[] = [];
  const transport = new OpenCodeTransport({
    supervisor: lease.supervisor,
    cwd: FAKE_CWD,
    model: "provider/model",
    effort: "high",
    systemPrompt: "system",
    sessionId: FAKE_SESSION,
    eventStreamDeadlineMs: DEADLINE_MS,
    deadlineScheduler: clock.scheduler,
    // Inline: the harness counts event-loop turns, and a check thread
    // answers in wall-clock time.
    safetyCheck: evaluateProposedAction,
    safeErrorSink: (error, context) => {
      errors.push(error);
      contexts.push(context);
      journal.push("error");
    },
    streamSilenceSink: (silence) => {
      silences.push(silence);
      journal.push("silence");
    },
    streamDropSink: (drop) => {
      drops.push(drop);
      journal.push("drop");
    },
    ...options.transport,
  });
  // A close during a turn stops it and removes its shells after this test
  // ends: let those requests reach this test's fake, not the next one's.
  cleanups.push(async () => {
    transport.close();
    await settleUntil(() => false, 50);
  });
  const events: NormalizedEvent[] = [];
  const completions: Completion[] = [];
  const notices: LogText[] = [];
  const texts: string[] = [];
  const approvals: string[] = [];
  const withdrawn: string[] = [];
  const send = () =>
    transport.send([{ type: "text", text: "go" }], (event) => {
      events.push(event);
      if (event.kind === "turn_completed") completions.push(event);
      if (event.kind === "system_text") notices.push(event.text);
      if (event.kind === "assistant_text") texts.push(event.text);
      if (event.kind === "approval_request") approvals.push(event.approvalId);
      if (event.kind === "approval_withdrawn") withdrawn.push(event.approvalId);
      options.onEvent?.(event);
    });
  return {
    clock,
    fake,
    lease,
    transport,
    errors,
    contexts,
    silences,
    drops,
    journal,
    events,
    completions,
    notices,
    texts,
    approvals,
    withdrawn,
    send,
    // A turn that OpenCode took: it delivered the prompt's input.
    sendDelivered: async () => {
      await send();
      fake.emit(f.delivered(fake.input(fake.prompts())));
      await settleUntil(() => false, 10);
    },
    complete: (message = "msg_answer") =>
      fake.emit(f.stepStarted(message), f.stepEnded(message), f.succeeded()),
    // Time passes with a heartbeat every half deadline: the stream lives.
    beat: async (ms: number) => {
      for (let passed = 0; passed < ms; passed += DEADLINE_MS / 2) {
        fake.heartbeat();
        await settleUntil(() => false, 5);
        clock.advance(Math.min(DEADLINE_MS / 2, ms - passed));
        await settleUntil(() => false, 5);
      }
    },
  };
}

export type Driven = ReturnType<typeof drivenTurn>;

// The deadline, the health probe, and the recovery requests.
export async function missStreamDeadline(turn: Driven): Promise<void> {
  const health = turn.fake.count("info");
  turn.clock.advance(DEADLINE_MS);
  await settleUntil(() => turn.fake.count("info") > health);
  await settleUntil(() => false);
}

// A stream that drops mid-turn waits out a pause on the driven clock before
// it subscribes again or fails. The clock moves in small steps until `done`.
export async function stepClockUntil(
  turn: Driven,
  done: () => boolean,
  limitMs = 20_000,
): Promise<void> {
  await settleUntil(done);
  for (let passed = 0; passed < limitMs && !done(); passed += 250) {
    turn.clock.advance(250);
    await settleUntil(done, 50);
  }
  await settleUntil(() => false);
}

// How a turn ends on a server that stopped answering, and on a lost stream.
export const unresponsive = {
  kind: "turn_completed",
  status: "failed",
  error: OPENCODE_SERVER_UNRESPONSIVE_FAILURE,
  engineDied: true,
} as const;
export const streamLost = {
  kind: "turn_completed",
  status: "failed",
  error: OPENCODE_EVENT_STREAM_LOST_FAILURE,
  engineDied: true,
} as const;

// The pre-stream deadline on a frozen server: the bound, and then the bound
// of the health probe it sends.
export async function missPreStreamDeadline(turn: Driven): Promise<void> {
  turn.clock.advance(DEADLINE_MS);
  await settleUntil(() => false);
  turn.clock.advance(PROBE_MS);
}
