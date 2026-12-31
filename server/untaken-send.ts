// A send that claimed the agent and that the engine has not taken yet (task
// 48109646). Send now, a setting or a new conversation can cut such a send,
// and it ends only later, when its wait or the engine's start ends. Until
// then the queue waits for it (flushQueue), so its message goes back ahead of
// the messages that came after it, and new messages wait in the queue.
//
// The caller opens the record when it claims the agent, passes it to
// runAgentTurn, and closes it after its catch has put the message back. A Stop
// closes it at once: its message does not come back.
// runAgentTurn marks it taken. A cut is not a state of its own: the cancel
// token says it (cancelErrorSince).

import type { QueuedMessage } from "../shared/types.ts";
import { engineBusy } from "./idle-release.ts";
import {
  SessionSwappedError,
  SwappedBeforeSendError,
  type ManagedAgent,
} from "./internal-types.ts";
import { heldFor } from "./queue-flush.ts";
import { resendWaits } from "./unsaved-delivery.ts";

export interface UntakenSend {
  state: "pending" | "taken" | "untaken";
  // The cancel token and the conversation when the send claimed the agent.
  readonly since: number;
  readonly contextGen: number;
  // The queue at that moment: the message goes back behind these items.
  readonly queuedBefore: ReadonlySet<QueuedMessage>;
  // Run once when the send is taken or closed, before the queue goes on.
  readonly onSettle: ((taken: boolean) => void)[];
  readonly settled: Promise<void>;
  readonly resolve: () => void;
  // The turn that waits for this send (SessionManager.pendingTurn).
  turn?: unknown;
  // Writes the messages of a flush in the chat before the engine took them:
  // their turn failed already, and its line goes under them.
  showItems?: () => void;
}

export function openSend(managed: ManagedAgent): UntakenSend {
  let resolve!: () => void;
  const settled = new Promise<void>((r) => (resolve = r));
  const send: UntakenSend = {
    state: "pending",
    since: managed.sessionManager.turnCancelToken,
    contextGen: managed.contextGen,
    queuedBefore: new Set(managed.messageQueue),
    onSettle: [],
    settled,
    resolve,
  };
  managed.untakenSends.add(send);
  return send;
}

// The engine took the send, or its caller is done with it. No-op for a send
// that settled already. Returns whether it ended untaken.
export function settleSend(
  managed: ManagedAgent,
  send: UntakenSend,
  taken: boolean,
): boolean {
  if (send.state !== "pending") return false;
  send.state = taken ? "taken" : "untaken";
  const open = managed.untakenSends.delete(send);
  // No turn ran, so nothing was queued during one. A send the flush no longer
  // waited for says nothing about what came later.
  if (!taken && open)
    for (const m of managed.messageQueue)
      if (!send.queuedBefore.has(m)) delete m.queuedDuringBusyTurn;
  for (const run of send.onSettle) run(taken);
  send.resolve();
  return !taken;
}

// Waits until every open send settled, at most `boundMs`: a send that hangs
// on a closed session must not hold the queue for good. One that does is let
// go; its message goes back in the queue when it ends.
export async function untakenSendsSettled(
  managed: ManagedAgent,
  boundMs: number,
): Promise<void> {
  const open = [...managed.untakenSends];
  if (open.length === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all(open.map((s) => s.settled)),
    new Promise<void>((r) => (timer = setTimeout(r, boundMs))),
  ]);
  clearTimeout(timer);
  for (const send of open)
    if (managed.untakenSends.delete(send))
      console.error(
        `Agent ${managed.info.id}: a cut send did not end within ${boundMs} ms; the queue goes on without it`,
      );
}

// A new message waits in the queue: a turn runs or is about to, older
// messages are on their way, or the agent's files move.
export function queueGoesFirst(managed: ManagedAgent): boolean {
  const { state } = managed.info;
  return (
    state === "thinking" ||
    state === "tool_executing" ||
    managed.sessionManager.pendingTurn !== null ||
    managed.autoHandoffPhase !== null ||
    managed.untakenSends.size > 0 ||
    (managed.flush.running !== null && managed.messageQueue.length > 0) ||
    // No process may start until the move ends.
    heldFor(managed, "member-move") ||
    // A process died before its engine saved what it accepted.
    resendWaits(managed)
  );
}

// The error of a cancel since token value `since`, or null when nothing
// cancelled. After a Stop it is a plain swap: the message stays unsent. After
// any other cancel the caller keeps the message for the next session. A
// conversation change ("carry") empties the chat, maybe only after this; a
// dropped conversation has emptied it already.
export function cancelErrorSince(
  managed: ManagedAgent,
  since: number,
  contextGen: number,
  message = "Turn cancelled before send.",
): SessionSwappedError | null {
  const cancel = managed.sessionManager.cancelSince(since);
  if (!cancel) return null;
  if (cancel.stopped) return new SessionSwappedError(message, cancel.reason);
  return new SwappedBeforeSendError(
    message,
    cancel.reason,
    cancel.reason !== "carry" && managed.contextGen === contextGen,
  );
}

// The error of an abort() between the claim and the turn, or null. A swap
// there cancels nothing: the send goes to the session it installs.
export function cutBeforeTurn(
  managed: ManagedAgent,
  send: UntakenSend,
): SessionSwappedError | null {
  return managed.sessionManager.abortCancelToken > send.since
    ? cancelErrorSince(managed, send.since, send.contextGen)
    : null;
}

// The open send of the turn that runs now, or null: never a cut send of an
// older one.
export function untakenSendOfTurn(managed: ManagedAgent): UntakenSend | null {
  const turn = managed.sessionManager.pendingTurn;
  if (!turn) return null;
  return [...managed.untakenSends].find((s) => s.turn === turn) ?? null;
}

// The send an abort() now would cut, or null when the engine runs a turn.
export function sendToCut(managed: ManagedAgent): UntakenSend | null {
  if (engineBusy(managed)) return null;
  return [...managed.untakenSends].at(-1) ?? null;
}

// Marks the queued items a Send now delivers with its cause, for the note the
// flush puts before them. A member's mark wins over an agent's. Returns the
// undo, for a Send now whose abort failed. It undoes itself when no turn ran:
// the engine did not take the send, or took it and never saved it.
export function stampInterrupt(
  managed: ManagedAgent,
  items: QueuedMessage[],
  cause: NonNullable<QueuedMessage["interruptCause"]>,
): () => void {
  const stamped = items.flatMap((m) => {
    const prev = m.interruptCause;
    if (prev === "member_send_now" || prev === cause) return [];
    m.interruptCause = cause;
    return [{ m, prev }];
  });
  const undo = (noTurn: boolean) => {
    // A conversation change deletes the mark, and then it stays deleted.
    for (const { m, prev } of stamped.splice(0)) {
      if (m.interruptCause !== cause) continue;
      if (prev === undefined) delete m.interruptCause;
      else m.interruptCause = prev;
      if (noTurn) delete m.queuedDuringBusyTurn;
    }
  };
  sendToCut(managed)?.onSettle.push((taken) => {
    if (!taken) undo(true);
  });
  const turn = managed.sessionManager.pendingTurn;
  for (const group of managed.unsavedDelivery?.groups ?? [])
    if (turn && group.turn === turn) group.undoInterrupt = () => undo(true);
  return () => undo(false);
}
