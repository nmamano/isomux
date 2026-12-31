// The pure parts of a run that a restart cut (task 585d8ddc): the boot's plan
// for a row, the time it has left, and which ends wait for the server stop to
// show. What the manager does with them:
// test-support/cronjob-restart.di.test.ts.
import { describe, expect, it } from "bun:test";
import type { CronjobRun } from "../shared/types.ts";
import type { LogText } from "../shared/i18n/log-message.ts";
import { runLimitAhead } from "./cronjob-limit-wait.ts";
import {
  createServerStays,
  endCouldBeServerStop,
  planCutRun,
  usedRunMs,
  type CutRunFacts,
} from "./cronjob-restart.ts";

const MINUTE = 60_000;
const LIMIT = 30 * MINUTE;

type Row = Parameters<typeof planCutRun>[0];
const session = (over: Partial<Row> = {}): Row => ({
  turn: "first",
  rootSessionId: "s-1",
  ...over,
});
const begun = "pending-0a1b2c3d";
const command: Partial<Row> = {
  rootSessionId: "message-0a1b2c3d",
  commandSnapshot: "./check.sh",
};
const delivery: Partial<Row> = {
  rootSessionId: "message-0a1b2c3d",
  targetAgentSnapshot: { agentId: "agent-1", agentName: "" },
};
const facts = (over: Partial<CutRunFacts> = {}): CutRunFacts => ({
  jobExists: true,
  hadSession: true,
  usedMs: 10 * MINUTE,
  limitMs: LIMIT,
  ...over,
});
const keyOf = (reason: LogText) =>
  typeof reason === "string"
    ? reason
    : JSON.stringify(reason).match(/scheduleRun\.(\w+)/)?.[1];

describe("the boot's plan for a cut run", () => {
  const cases: [string, Row, Partial<CutRunFacts>, unknown][] = [
    [
      "its own work, with a session",
      session(),
      {},
      { do: "goOn", leftMs: 20 * MINUTE, fromStart: false },
    ],
    [
      "no session yet: from the start, with the whole limit",
      session({ rootSessionId: begun }),
      { hadSession: false, usedMs: 5 * MINUTE },
      { do: "goOn", leftMs: LIMIT, fromStart: true },
    ],
    [
      "the last millisecond of its limit",
      session(),
      { usedMs: LIMIT - 1 },
      { do: "goOn", leftMs: 1, fromStart: false },
    ],
    ["no time left", session(), { usedMs: LIMIT }, "noTimeLeft"],
    [
      "a session that its row does not name",
      session({ rootSessionId: begun }),
      { hadSession: true },
      "goOnRefused",
    ],
    ["it went on before", session({ turn: "continued" }), {}, "cutTwice"],
    [
      "it went on before, with no session yet",
      session({ turn: "continued", rootSessionId: begun }),
      { hadSession: false },
      "cutTwice",
    ],
    ["a command", session(command), { hadSession: false }, "commandCut"],
    [
      "a command that names its agent already",
      session({ ...command, ...delivery }),
      { hadSession: false },
      "commandCut",
    ],
    [
      "a message to an agent",
      session(delivery),
      { hadSession: false },
      "deliveryCut",
    ],
    ["a follow-up", session({ turn: "followUp" }), {}, "serverRestarted"],
    ["a deleted schedule", session(), { jobExists: false }, "serverRestarted"],
    // An older version's row, or a copied office's.
    ["no turn", session({ turn: undefined }), {}, "serverRestarted"],
    [
      "a command with no turn",
      session({ ...command, turn: undefined }),
      { hadSession: false },
      "serverRestarted",
    ],
    [
      "a message with no turn",
      session({ ...delivery, turn: undefined }),
      { hadSession: false },
      "serverRestarted",
    ],
  ];
  for (const [name, row, given, want] of cases)
    it(name, () => {
      const plan = planCutRun(row, facts(given));
      expect<unknown>(plan.do === "end" ? keyOf(plan.reason) : plan).toEqual(
        want,
      );
    });
});

describe("the time a cut run used", () => {
  const T = 1_000_000_000;
  const row = (cutAt?: number): Pick<CronjobRun, "startedAt" | "cutAt"> => ({
    startedAt: T,
    ...(cutAt !== undefined ? { cutAt } : {}),
  });
  const cases: [string, number | undefined, number | null, number][] = [
    ["to the stop", T + 7 * MINUTE, T + 3 * MINUTE, 7 * MINUTE],
    ["after a crash, to the last entry", undefined, T + 3 * MINUTE, 3 * MINUTE],
    ["after a crash with no entry", undefined, null, 0],
    ["not below zero (the clock went back)", T - MINUTE, null, 0],
    ["not above the limit", T + 90 * MINUTE, null, LIMIT],
  ];
  for (const [name, cutAt, lastEntryAt, want] of cases)
    it(name, () =>
      expect(usedRunMs(row(cutAt), lastEntryAt, LIMIT)).toBe(want),
    );
});

// The engines' words are fixed by them, so they stand here as they come.
describe("an end that a stop of the server could have caused", () => {
  const cases: [Parameters<typeof endCouldBeServerStop>[0], boolean][] = [
    [
      {
        status: "failed",
        error: "Claude Code process terminated by signal SIGTERM",
      },
      true,
    ],
    [
      { status: "failed", error: "Claude Code process exited with code 143" },
      true,
    ],
    [
      { status: "failed", error: "Claude Code process exited with code 1" },
      true,
    ],
    [
      {
        status: "failed",
        error:
          "Agent stopped: error_during_execution. [ede_diagnostic] result_type=user",
      },
      true,
    ],
    [{ status: "interrupted" }, true],
    [{ status: "completed" }, false],
    [{ status: "failed", error: "model not found: fake-1" }, false],
    [{ status: "failed", error: "Agent stopped: error_max_turns. " }, false],
  ];
  for (const [end, want] of cases)
    it(`${end.status} ${typeof end.error === "string" ? end.error : ""}: ${want}`, () =>
      expect(endCouldBeServerStop(end)).toBe(want));
});

describe("serverStays", () => {
  function rig() {
    const timers: (() => void)[] = [];
    const state = { stopping: false };
    const stays = createServerStays({
      scheduler: {
        setTimeout: ((fn: () => void) =>
          timers.push(fn)) as unknown as typeof setTimeout,
        clearTimeout: () => {},
      },
      isStopping: () => state.stopping,
    });
    return { timers, state, stays };
  }

  it("true once the wait is over with no stop, and not before", async () => {
    const { timers, stays } = rig();
    let answer: boolean | null = null;
    void stays().then((v) => (answer = v));
    await new Promise((r) => setTimeout(r, 5));
    expect([answer, timers.length]).toEqual([null, 1]);
    timers[0]();
    await new Promise((r) => setTimeout(r, 5));
    expect<boolean | null>(answer).toBe(true);
  });

  // The deaths can keep the loop busy past the timer while the stop signal
  // waits for its handler (afterStopShows).
  it("false when the stop shows only in the turn after the timer", async () => {
    const { timers, state, stays } = rig();
    const answer = stays();
    timers[0]();
    state.stopping = true;
    expect(await answer).toBe(false);
  });

  it("false at once in a server that stops already", async () => {
    const { state, stays } = rig();
    state.stopping = true;
    expect(await stays()).toBe(false);
  });
});

// A run goes on under the limit of the sign-in it started on, whatever a new
// run would use. OpenCode has one server for a member, so its run moves with
// their fallback. A member's own sign-in that a new run would use holds
// nothing (limitHold).
describe("runLimitAhead", () => {
  const own = { kind: "own" as const };
  const office = { kind: "office" as const, entry: { until: 100 } };
  const none = { kind: "none" as const };
  type Case = [
    "claude" | "opencode",
    boolean,
    typeof own | typeof office | typeof none,
    number | null,
  ];
  const cases: Case[] = [
    ["claude", false, none, 200],
    ["claude", false, office, 200],
    ["claude", false, own, null],
    ["claude", true, own, 300],
    ["claude", true, office, 300],
    ["opencode", false, office, 100],
    ["opencode", true, own, null],
  ];
  for (const [engine, officeFallback, signIn, until] of cases)
    it(`${engine}, started on the ${officeFallback ? "office" : "own"} sign-in, a new run on "${signIn.kind}": ${until}`, () => {
      const ahead = (now: number) =>
        runLimitAhead(
          { limitWaitUntil: 200, officeLimitWaitUntil: 300 },
          {
            ...(officeFallback ? { officeFallback } : {}),
            agentTypeSnapshot: engine,
          },
          signIn as never,
          now,
        );
      expect(ahead(50)).toBe(until);
      if (until !== null) expect(ahead(until)).toBeNull();
    });
});
