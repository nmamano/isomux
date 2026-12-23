// How a turn ends after a permission reject (T3, task d4f350f0). A reject
// without a message stops OpenCode's run: 2.4.4 ends the busy period as
// interrupted with the reason "shutdown", 2.4.5 and later with "user"
// (core/src/session/runner/step.ts, stopReason), the reason a stop has too.
// The member denied one action, so the turn ends as completed. The recorded
// 2.1.4 turn (fixtures shell-deny) is in
// transport-permissions.test.ts.
import { afterEach, describe, expect, it } from "bun:test";
import {
  FAKE_SESSION,
  framesOf,
  messageItems,
  settleUntil,
} from "./fake-opencode-v2.ts";
import {
  drivenTurn,
  stepClockUntil,
  type DrivenOptions,
} from "./driven-turn.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const f = framesOf(FAKE_SESSION);
const rejects = [{ decision: "reject" }];

// A turn that waits on the member for one shell command.
async function asking(options?: DrivenOptions) {
  const turn = drivenTurn(cleanups, options);
  await turn.sendDelivered();
  turn.fake.emit(f.asked("per_1", "pwd"));
  await settleUntil(() => turn.approvals.length > 0);
  expect(turn.approvals, "the member is asked").toHaveLength(1);
  return turn;
}

describe("the end of a turn the member denied", () => {
  for (const reason of ["user", "shutdown"] as const) {
    it(`completes when OpenCode took the deny and stops with "${reason}"`, async () => {
      const turn = await asking();
      await turn.transport.approve("per_1", { kind: "deny" });
      expect(turn.fake.replies.map((r) => r.body)).toEqual(rejects);
      turn.fake.emit(f.interrupted(reason));
      await settleUntil(() => turn.completions.length > 0);
      // MUTANT ("user"): only "shutdown" is read as the end of a denied turn.
      expect(turn.completions).toEqual([
        { kind: "turn_completed", status: "completed" },
      ]);
    });

    it(`completes when the "${reason}" end comes before the deny's answer`, async () => {
      const turn = await asking({ fake: { hold: { reply: "always" } } });
      const denied = turn.transport.approve("per_1", { kind: "deny" });
      await settleUntil(() => turn.fake.heldCount("reply") > 0);
      turn.fake.emit(f.interrupted(reason));
      await settleUntil(() => turn.completions.length > 0, 50);
      // MUTANT: the reject in flight is not waited for.
      expect(turn.completions, "the reject is not answered yet").toEqual([]);
      turn.fake.release("reply");
      await denied;
      await settleUntil(() => turn.completions.length > 0);
      expect(turn.completions).toEqual([
        { kind: "turn_completed", status: "completed" },
      ]);
    });
  }

  it("is interrupted when the member also stops it", async () => {
    const turn = await asking();
    await turn.transport.approve("per_1", { kind: "deny" });
    await turn.transport.abort();
    turn.fake.emit(f.interrupted("user"));
    await settleUntil(() => turn.completions.length > 0);
    // MUTANT: the deny is read before the member's stop.
    expect(turn.completions).toEqual([
      { kind: "turn_completed", status: "interrupted" },
    ]);
  });

  // A deny with a reason goes to the model and the run goes on, so a stop
  // that comes later is a stop (the safety plugin stops a session so, task
  // bf05ce14).
  it('is interrupted when a "user" stop follows a deny with a reason', async () => {
    const turn = await asking();
    await turn.transport.approve("per_1", { kind: "deny", reason: "not now" });
    turn.fake.emit(f.interrupted("user"));
    await settleUntil(() => turn.completions.length > 0);
    // MUTANT: any reject of the turn makes a stop a completed turn.
    expect(turn.completions).toEqual([
      { kind: "turn_completed", status: "interrupted" },
    ]);
  });

  // The end frame is lost, and the session's own outcome says "interrupted"
  // for a deny and for a stop.
  it("completes when its end was lost with the stream", async () => {
    let ended = false;
    const turn = await asking({
      fake: {
        session: () =>
          ended
            ? {
                outcome: "interrupted",
                time: { created: 1, updated: 5_000, idle: 5_000 },
              }
            : { time: { created: 1, updated: 2_000 } },
        active: () => (ended ? {} : { [FAKE_SESSION]: { type: "running" } }),
        messages: () => [
          messageItems.user(turn.fake.input(1), "go", 1_001),
          ...(ended
            ? [messageItems.idle("msg_idle", "interrupted", 5_000)]
            : []),
        ],
      },
    });
    await turn.transport.approve("per_1", { kind: "deny" });
    ended = true;
    turn.fake.failStreams();
    await stepClockUntil(turn, () => turn.completions.length > 0);
    expect(turn.fake.count("event"), "a new stream").toBeGreaterThan(1);
    // MUTANT: the read of the outcome drops the deny.
    expect(turn.completions).toEqual([
      { kind: "turn_completed", status: "completed" },
    ]);
  });
});
