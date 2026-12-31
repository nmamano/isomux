// The flush state of an agent's message queue (ManagedAgent.flush): the
// running flush, if any, and the holds that keep the queue from flushing.
// requestFlush (agent-manager.ts) is the one entry point that starts a flush;
// these helpers only read and change the state.

import type { FailedTurnRecovery } from "./failed-turn-lines.ts";
import type { QueuedMessage } from "../shared/types.ts";
import type { DeliveryAttempt } from "./delivery-attempt.ts";
import type { ManagedAgent } from "./internal-types.ts";

// Why the queue is held. "conversation": a conversation change swaps
// sessions and rewrites the chat, so nothing consumes the queue until the
// next session can take it (one hold per change). "backend": a send failed
// for a missing or signed-out backend, so the flush does not retry in a
// loop; the next message releases it (at most one). "member-move": the
// member's files move to their own OS user (server/member-move.ts), so the
// queue waits for the end of the move.
export type QueueHoldReason = "conversation" | "backend" | "member-move";

// One flush. Its own finally clears it from FlushState.running, or the queue
// watchdog when it lets go of the flush (queue-watchdog.ts letGoOf): the flush
// then does nothing more (flushStillWanted).
export interface FlushRun {
  // Date.now() when the flush started. The queue watchdog ages a running
  // flush by it.
  startedAt: number;
  // This flush's record, which its send shares (server/delivery-attempt.ts).
  attempt?: DeliveryAttempt;
  // A trigger asked for a flush while this one ran: the finally starts
  // another.
  rerun: boolean;
  // The turn this flush starts carries a wake after a server restart
  // (server/restart-wake.ts). recordTurnStart reads and clears it.
  restartWake: boolean;
  // The items this flush takes to send, from its snapshot on. cancelQueued
  // refuses them: a cancel after the snapshot cannot take them out of the
  // prompt. A flush that ends without sending frees them with the run; a
  // hung send is ended or let go of by the queue watchdog, so no timeout is
  // needed here.
  batch?: ReadonlySet<QueuedMessage>;
  // The agent's failedTurnRecovery when this flush started: its end ends that
  // second try, never one that began meanwhile.
  recovery?: FailedTurnRecovery;
}

export interface FlushState {
  running: FlushRun | null;
  holds: Map<symbol, QueueHoldReason>;
}

export function newFlushState(): FlushState {
  return { running: null, holds: new Map() };
}

export function flushRunning(managed: ManagedAgent): boolean {
  return managed.flush.running !== null;
}

export function queueHeld(managed: ManagedAgent): boolean {
  return managed.flush.holds.size > 0;
}

// A conversation change's hold, or a member move's. The caller releases it
// with releaseHold.
export function holdQueue(
  managed: ManagedAgent,
  reason: "conversation" | "member-move" = "conversation",
): symbol {
  const hold = Symbol("queue-hold");
  managed.flush.holds.set(hold, reason);
  return hold;
}

// The backend hold. Idempotent: at most one.
export function holdBackend(managed: ManagedAgent): void {
  if (hasBackendHold(managed)) return;
  managed.flush.holds.set(Symbol("backend-hold"), "backend");
}

export function hasBackendHold(managed: ManagedAgent): boolean {
  return heldFor(managed, "backend");
}

export function heldFor(
  managed: ManagedAgent,
  reason: QueueHoldReason,
): boolean {
  return [...managed.flush.holds.values()].includes(reason);
}

// Whether an item continues a turn of the conversation it waits in: a wake
// after a server restart, a resume after a usage limit, a continue on the
// office sign-in. It has nothing to say to another conversation, nor after a
// later turn.
export function continuesTurn(
  m: Pick<QueuedMessage, "restartWake" | "limitResume" | "fallbackContinue">,
): boolean {
  return !!(m.restartWake || m.limitResume || m.fallbackContinue);
}

// Removes one hold. The caller then calls requestFlush, which owns the
// "still held" guard.
export function releaseHold(managed: ManagedAgent, hold: symbol): void {
  managed.flush.holds.delete(hold);
}

// Removes the backend hold, if any. A release then calls requestFlush; a
// conversation change that carries the queue itself does not.
export function dropBackendHold(managed: ManagedAgent): void {
  for (const [hold, reason] of managed.flush.holds)
    if (reason === "backend") managed.flush.holds.delete(hold);
}
