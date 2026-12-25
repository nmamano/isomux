// What runs for an agent on its host while the agent moves
// (server/agent-host-work.ts). The unit's own contract; what each kind of
// work does with it is in test-support/agent-host-work-routes.test.ts:
//   - each phase refuses the starts it must, and lets the others through;
//   - a refused call never starts; a started one counts as alive until its
//     promise settled, however it settles;
//   - endAll asks at once, forces after the grace and again after that,
//     waits for the END of each, takes what was added meanwhile, and leaves
//     other agents alone;
//   - work that does not end makes endAll reject, and the reason names it.
import { afterEach, describe, expect, it } from "bun:test";
import {
  AgentMovingError,
  agentMovePhase,
  agentMoveRunning,
  createAgentHostWork,
  setAgentMovePhase,
  setHostWorkLimitsForTests,
  type AgentMovePhase,
} from "./agent-host-work.ts";

const A = "host-work-a";
const B = "host-work-b";

afterEach(() => {
  setAgentMovePhase(A, null);
  setAgentMovePhase(B, null);
  setHostWorkLimitsForTests(null);
});

// Work whose end the test decides; `asked` holds each end() call's force.
function work(what: string) {
  const end = Promise.withResolvers<void>();
  const asked: boolean[] = [];
  return {
    asked,
    finish: () => end.resolve(),
    crash: () => end.reject(new Error("lost")),
    item: {
      what,
      done: end.promise,
      end: (force: boolean) => asked.push(force),
    },
  };
}

async function until(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await Bun.sleep(2);
  }
}

// How a promise stands after the microtasks that are due ran.
async function standing(p: Promise<unknown>): Promise<string> {
  let state = "pending";
  p.then(
    () => (state = "resolved"),
    () => (state = "rejected"),
  );
  await Bun.sleep(5);
  return state;
}

const refusal = (start: () => void): string => {
  try {
    start();
    return "starts";
  } catch (err) {
    return err instanceof AgentMovingError ? "refused" : `threw ${String(err)}`;
  }
};

describe("the phases of a move", () => {
  it("refuse the starts of the agent that moves, and of no other", () => {
    const w = createAgentHostWork();
    const rows: [AgentMovePhase | null, string, string][] = [
      [null, "starts", "starts"],
      ["moving", "refused", "starts"],
      ["held", "refused", "refused"],
      ["arrived", "starts", "refused"],
    ];
    for (const [phase, start, session] of rows) {
      setAgentMovePhase(A, phase);
      expect([
        phase,
        agentMovePhase(A),
        agentMoveRunning(A),
        refusal(() => w.assertMayStart(A)),
        refusal(() => w.assertSessionMayStart(A)),
      ]).toEqual([phase, phase, phase !== null, start, session]);
      expect([
        agentMoveRunning(B),
        refusal(() => w.assertMayStart(B)),
        refusal(() => w.assertSessionMayStart(B)),
      ]).toEqual([false, "starts", "starts"]);
    }
  });
});

describe("run", () => {
  it("does not start a refused call", async () => {
    const w = createAgentHostWork();
    setAgentMovePhase(A, "moving");
    let started = 0;
    const r = await w
      .run(A, "a call", async () => ++started)
      .catch((err: unknown) => err);
    expect(r).toBeInstanceOf(AgentMovingError);
    expect([started, w.alive(A)]).toEqual([0, []]);
  });

  it("counts a call as alive from its start until it settled, and passes its outcome on", async () => {
    const w = createAgentHostWork();
    const call = Promise.withResolvers<string>();
    const ok = w.run(A, "a call", () => call.promise);
    expect(w.alive(A)).toEqual(["a call"]);
    expect(w.alive(B)).toEqual([]);
    call.resolve("answer");
    expect(await ok).toBe("answer");
    expect(w.alive(A)).toEqual([]);
    const boom = new Error("boom");
    for (const start of [
      () => Promise.reject(boom),
      () => {
        throw boom;
      },
    ]) {
      expect(await w.run(A, "a call", start).catch((e: unknown) => e)).toBe(
        boom,
      );
      expect(w.alive(A)).toEqual([]);
    }
  });

  it("aborts at the end of the work: a call that stops rejects as a refused one, a call that finishes answers", async () => {
    const w = createAgentHostWork();
    const gone = Promise.withResolvers<void>();
    let aborted = false;
    const stops = w
      .run(A, "stops", (signal) => {
        const call = Promise.withResolvers<string>();
        signal.addEventListener("abort", () => {
          aborted = true;
          // Its process ends a moment after the abort.
          void gone.promise.then(() => call.reject(new Error("aborted")));
        });
        return call.promise;
      })
      .catch((err: unknown) => err);
    const slow = Promise.withResolvers<string>();
    const finishes = w.run(A, "finishes", () => slow.promise);
    expect(aborted).toBe(false);
    setAgentMovePhase(A, "moving");
    const ended = w.endAll(A);
    await until(() => aborted, "the abort");
    expect(await standing(ended)).toBe("pending");
    gone.resolve();
    expect(await stops).toBeInstanceOf(AgentMovingError);
    expect(await standing(ended)).toBe("pending");
    slow.resolve("late answer");
    expect(await finishes).toBe("late answer");
    await ended;
    expect(w.alive(A)).toEqual([]);
  });
});

describe("endAll", () => {
  it("asks each at once and forces after the grace until it ended", async () => {
    setHostWorkLimitsForTests({ forceAfterMs: 20 });
    const w = createAgentHostWork();
    const quick = work("quick");
    const stubborn = work("stubborn");
    const lost = work("lost");
    const other = work("other");
    for (const one of [quick, stubborn, lost]) w.track(A, one.item);
    w.track(B, other.item);
    const ended = w.endAll(A);
    await until(() => stubborn.asked.length > 0, "the first ask");
    expect([quick.asked, stubborn.asked, lost.asked]).toEqual([
      [false],
      [false],
      [false],
    ]);
    quick.finish();
    // A process whose end is only known by an error ended too.
    lost.crash();
    await until(() => stubborn.asked.includes(true), "the force");
    expect(quick.asked).toEqual([false]);
    // Asked with force is not ended.
    expect(await standing(ended)).toBe("pending");
    expect(w.alive(A)).toEqual(["stubborn"]);
    stubborn.finish();
    await ended;
    expect(w.alive(A)).toEqual([]);
    expect([other.asked, w.alive(B)]).toEqual([[], ["other"]]);
  });

  it("ends what was added while it waited", async () => {
    const w = createAgentHostWork();
    const first = work("first");
    const late = work("late");
    w.track(A, first.item);
    const ended = w.endAll(A);
    w.track(A, late.item);
    first.finish();
    await until(() => late.asked.length > 0, "the late one asked");
    expect(await standing(ended)).toBe("pending");
    late.finish();
    await ended;
  });

  it("resolves with nothing alive", async () => {
    await createAgentHostWork().endAll(A);
  });

  it("rejects after its time, naming only what is still alive", async () => {
    setHostWorkLimitsForTests({ forceAfterMs: 5, failAfterMs: 40 });
    const w = createAgentHostWork();
    const gone = work("the short Run");
    const stuck = work("the stuck terminal");
    w.track(A, gone.item);
    w.track(A, stuck.item);
    const ended = w.endAll(A).then(
      () => "resolved",
      (err: Error) => err.message,
    );
    gone.finish();
    const reason = await ended;
    expect(reason).toContain("the stuck terminal");
    expect(reason).not.toContain("the short Run");
    expect(w.alive(A)).toEqual(["the stuck terminal"]);
  });
});
