// What became of the deliveries that an agent's turns took (task eea114cc).
//
// A turn takes the refs that the queue handed it (accepted), and its end
// decides them:
//   completed: they stay delivered, and so do the refs that wait on a usage
//     limit: the conversation went on.
//   stopped: they stay delivered.
//   failed: with no output they are refused / turn_failed; with some output
//     they stay delivered.
//   usage_limit: they wait again, until a turn of the same conversation
//     completes (TurnEnd.engineInput). When the conversation ends, or no
//     resume is pending and nothing runs or waits in the queue, they are
//     turn_failed. They stay known, so a later completed turn of the same
//     conversation still makes them delivered.
// An engine's death can be the server's own stop, which shows only a moment
// later (afterStopShows in server/restart-wake.ts). So turnDied keeps the
// refs of such a turn apart, and deathShown refuses those that no resend took
// meanwhile.
// A turn that ends without a word (a session swap) says nothing: the next
// turnStarted forgets its refs, and they stay delivered.
//
// While the server stops the tracker writes nothing: the office goes on with
// that work after the boot, which settles the rows.
//
// A turn can end before the send that began it returns, so a delivery that is
// accepted after the end goes the way of that end.
//
// It has no clock and no disk.

import type { LogOutcome, MessageLog } from "./message-log.ts";

export interface DeliveryTrackerDeps {
  log: Pick<MessageLog, "settle">;
  // Whether the agent's stopped turn still goes on by itself: a resume is
  // pending, a turn runs, or its queue is not empty.
  goesOn(agentId: string): boolean;
  stopping(): boolean;
}

export interface TurnEnd {
  // A provider at capacity, and a provider that never answered, are "failed",
  // whatever the engine's own status says.
  kind: "completed" | "stopped" | "failed" | "usage_limit";
  // The turn wrote text or called a tool.
  output: boolean;
  // A turn that the engine started: it took no delivery of the queue. It
  // settles only the refs that wait on a usage limit, when it completed with
  // some output: a resumed process can end an input of its own with nothing
  // done, and that says nothing of the conversation.
  engineInput?: boolean;
}

export type RemovedReason = "usage_cap" | "removed" | "killed";

export interface DeliveryTracker {
  // An owned turn begins.
  turnStarted(agentId: string): void;
  // The engine took the deliveries.
  accepted(agentId: string, refs: readonly string[]): void;
  turnEnded(agentId: string, end: TurnEnd): void;
  // A failed turn whose engine died, which may be the server's stop.
  turnDied(agentId: string, end: TurnEnd): void;
  // The death was no stop of the server.
  deathShown(agentId: string): void;
  // They are back in the queue, or wait for a send again.
  requeued(agentId: string, refs: readonly string[]): void;
  // They left the queue and no turn takes them.
  removed(
    agentId: string,
    refs: readonly string[],
    reason: RemovedReason,
  ): void;
  // A send again that found nothing to send to: refused / turn_failed.
  failed(agentId: string, refs: readonly string[]): void;
  // A Stop ended the wait for a send again: they stay with the turn that took
  // them, delivered.
  stopped(agentId: string, refs: readonly string[]): void;
  // The refs that wait on a usage limit, when nothing goes on any more. Not
  // called for a resume that the start of a turn dropped.
  check(agentId: string): void;
  // /clear, a handoff, an engine switch.
  conversationEnded(agentId: string): void;
  // The agent is gone: the refs that wait on a usage limit are refused /
  // killed.
  killed(agentId: string): void;
  // Boot: refs that wait on a pending resume (MessageLog.settleAtBoot).
  restored(agentId: string, refs: readonly string[]): void;
}

export function createDeliveryTracker(
  deps: DeliveryTrackerDeps,
): DeliveryTracker {
  const { log } = deps;
  // The refs that the running turn took, by agent.
  const inTurn = new Map<string, Set<string>>();
  // The refs that wait on a usage limit, by agent.
  const limited = new Map<string, Set<string>>();
  // The refs of a turn whose engine died, by agent.
  const died = new Map<string, Set<string>>();
  // How each agent's last turn ended, until the next one starts. held: its
  // engine died, and deathShown has not come.
  const ended = new Map<string, TurnEnd & { held?: true }>();

  function add(
    sets: Map<string, Set<string>>,
    agentId: string,
    refs: readonly string[],
  ): void {
    if (refs.length === 0) return;
    const set = sets.get(agentId) ?? new Set();
    for (const ref of refs) set.add(ref);
    sets.set(agentId, set);
  }

  function take(sets: Map<string, Set<string>>, agentId: string): string[] {
    const refs = [...(sets.get(agentId) ?? [])];
    sets.delete(agentId);
    return refs;
  }

  function settle(refs: readonly string[], outcome: LogOutcome): void {
    if (refs.length > 0) log.settle(refs, outcome);
  }

  const TURN_FAILED = { to: "refused", reason: "turn_failed" } as const;

  // What the end of a turn makes of the refs that it took.
  function settleTook(agentId: string, took: string[], end: TurnEnd): void {
    if (end.kind === "usage_limit") {
      add(limited, agentId, took);
      settle(took, { to: "waiting" });
    } else if (end.kind === "failed" && !end.output) settle(took, TURN_FAILED);
  }

  function check(agentId: string): void {
    const refs = limited.get(agentId);
    if (!refs?.size || deps.stopping() || deps.goesOn(agentId)) return;
    settle([...refs], TURN_FAILED);
  }

  return {
    turnStarted(agentId) {
      inTurn.delete(agentId);
      ended.delete(agentId);
    },

    accepted(agentId, refs) {
      settle(refs, { to: "delivered" });
      const end = ended.get(agentId);
      if (!end) add(inTurn, agentId, refs);
      else if (deps.stopping()) return;
      else if (!end.held) {
        settleTook(agentId, [...refs], end);
        // The check at the turn's end ran before these refs were known.
        check(agentId);
      } else if (!end.output) add(died, agentId, refs);
    },

    turnEnded(agentId, end) {
      if (deps.stopping()) return;
      if (end.kind === "completed" && (!end.engineInput || end.output))
        settle(take(limited, agentId), { to: "delivered" });
      if (end.engineInput) return;
      ended.set(agentId, end);
      settleTook(agentId, take(inTurn, agentId), end);
    },

    turnDied(agentId, end) {
      if (end.engineInput) return;
      ended.set(agentId, { ...end, held: true });
      const took = take(inTurn, agentId);
      if (!end.output) add(died, agentId, took);
    },

    deathShown(agentId) {
      const refs = take(died, agentId);
      const end = ended.get(agentId);
      if (end) delete end.held;
      if (!deps.stopping()) settle(refs, TURN_FAILED);
    },

    requeued(agentId, refs) {
      for (const sets of [inTurn, limited, died])
        for (const ref of refs) sets.get(agentId)?.delete(ref);
      settle(refs, { to: "waiting" });
    },

    removed(_agentId, refs, reason) {
      settle(refs, { to: "refused", reason });
    },

    failed(_agentId, refs) {
      if (!deps.stopping()) settle(refs, TURN_FAILED);
    },

    stopped(_agentId, refs) {
      settle(refs, { to: "delivered" });
    },

    check,

    conversationEnded(agentId) {
      const refs = take(limited, agentId);
      if (!deps.stopping()) settle(refs, TURN_FAILED);
    },

    killed(agentId) {
      inTurn.delete(agentId);
      died.delete(agentId);
      ended.delete(agentId);
      settle(take(limited, agentId), { to: "refused", reason: "killed" });
    },

    restored(agentId, refs) {
      add(limited, agentId, refs);
    },
  };
}
