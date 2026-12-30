// What became of the deliveries that an agent's turns took (task eea114cc).
// The real tracker; the log is the last outcome of each ref, as the real one
// keeps it (message-log.test.ts). The office's own events that feed it are in
// server/test-support/message-log-turns.di.test.ts.

import { describe, expect, it } from "bun:test";
import type { LogOutcome } from "./message-log.ts";
import { createDeliveryTracker, type TurnEnd } from "./delivery-tracker.ts";

const A = "agent-a";

function harness() {
  const rows: Record<string, string> = {};
  const h = { rows, goesOn: false, stopping: false };
  const tracker = createDeliveryTracker({
    log: {
      settle: (refs, outcome: LogOutcome) => {
        for (const ref of refs)
          rows[ref] = outcome.to === "refused" ? outcome.reason : outcome.to;
      },
    },
    goesOn: () => h.goesOn,
    stopping: () => h.stopping,
  });
  // A turn that takes `refs` and ends so.
  const turn = (refs: string[], end: TurnEnd, agentId = A) => {
    tracker.turnStarted(agentId);
    tracker.accepted(agentId, refs);
    tracker.turnEnded(agentId, end);
  };
  return { h, rows, tracker, turn };
}

const LIMIT: TurnEnd = { kind: "usage_limit", output: false };
const FAILED: TurnEnd = { kind: "failed", output: false };
const DONE: TurnEnd = { kind: "completed", output: true };

describe("delivery tracker", () => {
  it("a delivery is delivered when the engine takes it, and the turn's end decides whether it stays so", () => {
    for (const [end, result] of [
      [DONE, "delivered"],
      [{ kind: "completed", output: false }, "delivered"],
      [{ kind: "stopped", output: false }, "delivered"],
      [FAILED, "turn_failed"],
      [{ kind: "failed", output: true }, "delivered"],
    ] as const) {
      const { rows, tracker } = harness();
      tracker.turnStarted(A);
      tracker.accepted(A, ["d1", "d2"]);
      expect(rows).toEqual({ d1: "delivered", d2: "delivered" });
      tracker.turnEnded(A, end);
      expect([end, rows]).toEqual([end, { d1: result, d2: result }]);
    }
  });

  it("a failed turn decides only its own agent's deliveries, and only those that it took", () => {
    const { rows, tracker, turn } = harness();
    tracker.turnStarted("agent-b");
    tracker.accepted("agent-b", ["other"]);
    turn(["done"], DONE);
    // A session swap: this turn's end is never told.
    tracker.turnStarted(A);
    tracker.accepted(A, ["swapped"]);
    turn(["failed"], FAILED);
    expect(rows).toEqual({
      other: "delivered",
      done: "delivered",
      swapped: "delivered",
      failed: "turn_failed",
    });
  });

  it("a turn that the engine started says nothing of the deliveries of the turn beside it", () => {
    const { rows, tracker } = harness();
    tracker.turnStarted(A);
    tracker.accepted(A, ["d1"]);
    tracker.turnEnded(A, { ...FAILED, engineInput: true });
    expect(rows).toEqual({ d1: "delivered" });
    tracker.turnEnded(A, FAILED);
    expect(rows).toEqual({ d1: "turn_failed" });
  });

  it("after a usage limit a delivery waits until a turn completes, whatever started that turn", () => {
    for (const end of [DONE, { ...DONE, engineInput: true }]) {
      const { h, rows, tracker, turn } = harness();
      h.goesOn = true;
      turn(["d1"], LIMIT);
      expect(rows).toEqual({ d1: "waiting" });
      tracker.check(A);
      turn([], { kind: "stopped", output: false });
      expect(rows).toEqual({ d1: "waiting" });
      tracker.turnStarted(A);
      tracker.turnEnded(A, end);
      expect(rows).toEqual({ d1: "delivered" });
      // It is settled: what comes later does not touch it.
      h.goesOn = false;
      tracker.check(A);
      tracker.conversationEnded(A);
      expect(rows).toEqual({ d1: "delivered" });
    }
  });

  // A resumed Claude process can report the end of an input of its own with
  // nothing done, before the resume has run.
  it("an engine's own input that did nothing leaves a delivery that waits on a usage limit as it is", () => {
    const { h, rows, tracker, turn } = harness();
    h.goesOn = true;
    turn(["d1"], LIMIT);
    tracker.turnStarted(A);
    const empty = { kind: "completed", output: false } as const;
    tracker.turnEnded(A, { ...empty, engineInput: true });
    expect(rows).toEqual({ d1: "waiting" });
    // The refs are still known: the resume decides them.
    h.goesOn = false;
    tracker.check(A);
    expect(rows).toEqual({ d1: "turn_failed" });
    // An office turn that completes with no words did go on.
    tracker.turnEnded(A, empty);
    expect(rows).toEqual({ d1: "delivered" });
  });

  it("is turn_failed when nothing goes on, and delivered after all when the conversation still completes a turn", () => {
    const { h, rows, tracker, turn } = harness();
    h.goesOn = true;
    turn(["d1"], LIMIT);
    h.goesOn = false;
    tracker.check(A);
    expect(rows).toEqual({ d1: "turn_failed" });
    turn([], DONE);
    expect(rows).toEqual({ d1: "delivered" });
  });

  it("is turn_failed for good when its conversation ends, also when a turn completes later", () => {
    const { h, rows, tracker, turn } = harness();
    h.goesOn = true;
    turn(["d1"], LIMIT);
    tracker.conversationEnded(A);
    expect(rows).toEqual({ d1: "turn_failed" });
    turn(["d2"], DONE);
    expect(rows).toEqual({ d1: "turn_failed", d2: "delivered" });
  });

  it("a kill refuses what waits on a usage limit, and leaves what a turn took", () => {
    const { h, rows, tracker, turn } = harness();
    h.goesOn = true;
    turn(["limited"], LIMIT);
    tracker.turnStarted(A);
    tracker.accepted(A, ["running"]);
    tracker.killed(A);
    expect(rows).toEqual({ limited: "killed", running: "delivered" });
    tracker.turnEnded(A, FAILED);
    tracker.check(A);
    expect(rows).toEqual({ limited: "killed", running: "delivered" });
  });

  it("a delivery that goes back to the queue waits, and the ends of the turns it left do not touch it", () => {
    const { h, rows, tracker, turn } = harness();
    h.goesOn = true;
    turn(["limited"], LIMIT);
    tracker.turnStarted(A);
    tracker.accepted(A, ["running"]);
    tracker.requeued(A, ["limited", "running"]);
    tracker.turnEnded(A, FAILED);
    tracker.conversationEnded(A);
    expect(rows).toEqual({ limited: "waiting", running: "waiting" });
  });

  it("refs of a resume that a restart found pending go the way of a usage limit", () => {
    const { h, rows, tracker, turn } = harness();
    h.goesOn = true;
    tracker.restored(A, ["done"]);
    turn([], DONE);
    tracker.restored(A, ["dropped"]);
    h.goesOn = false;
    tracker.check(A);
    expect(rows).toEqual({ done: "delivered", dropped: "turn_failed" });
  });

  it("what leaves the queue with no turn is refused with its reason", () => {
    const { rows, tracker } = harness();
    for (const reason of ["usage_cap", "removed", "killed"] as const)
      tracker.removed(A, [reason], reason);
    tracker.failed(A, ["resend"]);
    expect(rows).toEqual({
      usage_cap: "usage_cap",
      removed: "removed",
      killed: "killed",
      resend: "turn_failed",
    });
  });

  it("a delivery that the engine confirms after its turn ended goes the way of that end, until the next turn starts", () => {
    for (const [end, result] of [
      [DONE, "delivered"],
      [{ kind: "stopped", output: false }, "delivered"],
      [FAILED, "turn_failed"],
      [{ kind: "failed", output: true }, "delivered"],
      [LIMIT, "waiting"],
    ] as const) {
      const { h, rows, tracker, turn } = harness();
      h.goesOn = true;
      tracker.turnStarted(A);
      tracker.turnEnded(A, end);
      tracker.accepted(A, ["late"]);
      expect([end, rows]).toEqual([end, { late: result }]);
      if (end === LIMIT) {
        turn([], DONE);
        expect(rows).toEqual({ late: "delivered" });
      }
      tracker.turnStarted(A);
      tracker.accepted(A, ["next"]);
      expect([end, rows.next]).toEqual([end, "delivered"]);
    }
  });

  it("a turn whose engine died refuses its deliveries only once the death is known to be no stop of the server", () => {
    // `late`: the engine confirms the delivery after its death.
    for (const late of [false, true]) {
      const died = () => {
        const o = harness();
        o.tracker.turnStarted(A);
        if (!late) o.tracker.accepted(A, ["d1", "d2"]);
        o.tracker.turnDied(A, FAILED);
        if (late) o.tracker.accepted(A, ["d1", "d2"]);
        expect([late, o.rows]).toEqual([
          late,
          { d1: "delivered", d2: "delivered" },
        ]);
        return o;
      };
      const real = died();
      // The agent goes on meanwhile.
      real.turn(["next"], DONE);
      real.tracker.deathShown(A);
      expect([late, real.rows]).toEqual([
        late,
        { d1: "turn_failed", d2: "turn_failed", next: "delivered" },
      ]);

      const stop = died();
      stop.h.stopping = true;
      stop.tracker.deathShown(A);
      expect([late, stop.rows]).toEqual([
        late,
        { d1: "delivered", d2: "delivered" },
      ]);

      const again = died();
      again.tracker.requeued(A, ["d1"]);
      again.tracker.deathShown(A);
      expect([late, again.rows]).toEqual([
        late,
        { d1: "waiting", d2: "turn_failed" },
      ]);
    }
  });

  it("an engine that dies after it did some work refuses nothing", () => {
    const { rows, tracker } = harness();
    tracker.turnStarted(A);
    tracker.accepted(A, ["d1"]);
    tracker.turnDied(A, { kind: "failed", output: true });
    tracker.deathShown(A);
    expect(rows).toEqual({ d1: "delivered" });
  });

  it("a Stop that ends the wait for a send again leaves the delivery with the turn that took it", () => {
    const { rows, tracker, turn } = harness();
    tracker.turnStarted(A);
    tracker.accepted(A, ["d1"]);
    tracker.requeued(A, ["d1"]);
    expect(rows).toEqual({ d1: "waiting" });
    tracker.stopped(A, ["d1"]);
    turn(["d2"], FAILED);
    expect(rows).toEqual({ d1: "delivered", d2: "turn_failed" });
  });

  it("while the server stops, the turns it cuts refuse nothing", () => {
    const { h, rows, tracker, turn } = harness();
    h.goesOn = true;
    turn(["limited"], LIMIT);
    tracker.turnStarted(A);
    tracker.accepted(A, ["running"]);
    h.stopping = true;
    h.goesOn = false;
    tracker.turnEnded(A, FAILED);
    tracker.check(A);
    tracker.conversationEnded(A);
    tracker.failed(A, ["resend"]);
    expect(rows).toEqual({ limited: "waiting", running: "delivered" });
  });
});
