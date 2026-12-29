// Messages a backend process accepted in a turn it has not ended
// (ManagedAgent.unsavedDelivery).
//
// A message leaves the durable queue when the process accepts it. If the
// process dies before the engine saves the turn (a restart a few seconds
// into a new session), the engine has no conversation to resume, and the
// office drops that session (pickAutoResumeSessionId). This record lets the
// drop put the messages back at the head of the queue, so the fresh session
// gets them.
//
// Lifetime: written when a send is accepted, or when its process ended by
// itself before it got the input (runAgentTurn); cleared at every
// turn end the process reports (turn_completed), except an interrupted one and
// one that answers the engine's own input (engineInput); a Stop, which ends
// the turn on purpose, takes its own turn's send out; replaced when a send
// goes to another session.
//
// `open`: the record's conversation is still the agent's. The record gets the
// session id before agents.json does, so after a stop between the two writes,
// or a failed write of agents.json, the boot takes the conversation from an
// open record (storedConversation). A conversation change closes the record
// before agents.json is written (closeUnsavedConversation): a message the
// member threw away does not come back.

import type { QueuedMessage } from "../shared/types.ts";
import type { NormalizedEvent } from "./backends/types.ts";
import type {
  ManagedAgent,
  UnsavedDelivery,
  UnsavedSend,
} from "./internal-types.ts";
import { continuesTurn } from "./queue-flush.ts";

type TurnEndStatus = Extract<
  NormalizedEvent,
  { kind: "turn_completed" }
>["status"];

// The record as the message-queue store keeps it (field `unsaved` of the
// agent's record): the session object does not survive a restart. `items`
// holds every group's items in order, so a server without groups reads it;
// a record without valid `groups` reads as one group with no input id.
export interface PersistedUnsavedDelivery {
  sessionId: string | null;
  items: QueuedMessage[];
  groups?: UnsavedSend[];
  open?: true;
}

// The conversation a boot restores: the stored session of agents.json
// (`lastSessionId`), or the one an open record names, which agents.json
// missed (its write failed, or the server stopped before it).
export function storedConversation(
  lastSessionId: string | null,
  unsaved: PersistedUnsavedDelivery | null,
): string | null {
  return unsaved?.open && unsaved.sessionId !== null
    ? unsaved.sessionId
    : lastSessionId;
}

// A conversation change ends the record's conversation: a record with no id
// goes, since nothing can resume it. A named one stays, closed: a /resume
// back to its session still asks the engine. True when the record changed.
export function closeUnsavedConversation(managed: ManagedAgent): boolean {
  const current = managed.unsavedDelivery;
  if (!current) return false;
  if (current.sessionId === null) {
    managed.unsavedDelivery = null;
    return true;
  }
  if (!current.open) return false;
  delete current.open;
  return true;
}

// Every item of the record, in send order.
export function unsavedItems(record: UnsavedDelivery | null | undefined) {
  return record ? record.groups.flatMap((g) => g.items) : [];
}

// A send was accepted: its items join the record of the session they went
// to as one group, or start a new record. `inputId`: the send's receipt id.
// True when the record changed.
export function recordUnsavedDelivery(
  managed: ManagedAgent,
  items: QueuedMessage[] | undefined,
  inputId: string | null = null,
): boolean {
  if (!items || items.length === 0) return false;
  const session = managed.sessionManager.session;
  const sessionId = managed.sessionManager.sessionId;
  const current = managed.unsavedDelivery;
  const group: UnsavedSend = { inputId, items: items.map((m) => ({ ...m })) };
  const turn = managed.sessionManager.pendingTurn;
  if (turn) group.turn = turn;
  if (
    current &&
    ((current.session !== null && current.session === session) ||
      (current.sessionId !== null && current.sessionId === sessionId))
  ) {
    current.groups.push(group);
    if (current.sessionId === null) current.sessionId = sessionId;
    current.session = session;
    current.open = true;
    return true;
  }
  managed.unsavedDelivery = { sessionId, session, groups: [group], open: true };
  return true;
}

// The installed session reported its id: the record it accepted takes it. A
// named record of another process belongs to the conversation that the new id
// ends. True when the record changed.
export function bindUnsavedSessionId(
  managed: ManagedAgent,
  sessionId: string,
): boolean {
  const current = managed.unsavedDelivery;
  if (!current || current.sessionId === sessionId) return false;
  if (
    current.session !== null &&
    current.session === managed.sessionManager.session
  ) {
    current.sessionId = sessionId;
    return true;
  }
  return current.sessionId !== null && closeUnsavedConversation(managed);
}

// The engine took a send again under a new id: the group with receipt `from`
// takes `to`, so a later reconcile asks about the input the conversation may
// hold. True when the record changed.
export function renameUnsavedInput(
  managed: ManagedAgent,
  from: string,
  to: string,
): boolean {
  const group = managed.unsavedDelivery?.groups.find((g) => g.inputId === from);
  if (!group) return false;
  group.inputId = to;
  return true;
}

// The installed session ended its turn: the engine saved what it accepted.
// Not when the turn was interrupted: Codex can end it before it writes the
// input, so the record stays and the reconcile asks. Not when the turn
// answered the engine's own input (engineInput): it says nothing about the
// messages of the record. True when the record changed.
export function clearUnsavedDeliveryOnTurnEnd(
  managed: ManagedAgent,
  status: TurnEndStatus,
  engineInput = false,
): boolean {
  if (status === "interrupted" || engineInput) return false;
  const current = managed.unsavedDelivery;
  if (!current) return false;
  const session = managed.sessionManager.session;
  const sessionId = managed.sessionManager.sessionId;
  const ours =
    (current.session !== null && current.session === session) ||
    (current.sessionId !== null && current.sessionId === sessionId);
  if (!ours) return false;
  managed.unsavedDelivery = null;
  return true;
}

// No process runs, and the record holds messages that the next wake sends
// again at the head of the queue. A new message then goes through the queue
// too, behind them: a direct send would start its turn before the wake puts
// them back.
export function resendWaits(managed: ManagedAgent): boolean {
  return (
    unsettledUnsaved(managed) ||
    (managed.sessionManager.session === null &&
      unsavedItems(managed.unsavedDelivery).length > 0)
  );
}

// The record of the agent's conversation holds a group the engine can still
// be asked about: it has an input id and no answer yet. Such a group wakes a
// flush or a recovery; a group with no id, or one the engine could not tell
// about, waits for the next turn end. A record of another conversation (a
// conversation change) wakes nothing. A record with no session id wakes only
// the failed-turn recovery (namelessUnsaved).
export function unsettledUnsaved(managed: ManagedAgent): boolean {
  const current = managed.unsavedDelivery;
  return (
    !!current &&
    current.sessionId !== null &&
    current.sessionId === managed.sessionManager.sessionId &&
    current.groups.some((g) => g.inputId !== null && !g.unknown)
  );
}

// The process of the agent's conversation took messages and never reported a
// session, and some of them can go again (cleanedForSendAgain): resumeIdOrDrop
// puts them back in the queue. A conversation change drops such a record
// (closeUnsavedConversation), so a cleared message is never in it.
export function namelessUnsaved(managed: ManagedAgent): boolean {
  const current = managed.unsavedDelivery;
  return (
    !!current &&
    current.sessionId === null &&
    managed.sessionManager.sessionId === null &&
    cleanedForSendAgain(unsavedItems(current), true).length > 0
  );
}

// The items of settled groups as they go back in the queue of the
// conversation they were sent to: the marks of the turn that carried them
// are cleared and the chat already shows them. Unlike a drop, the items that
// continue the conversation go back too, since it exists. A restart wake is
// left out only when the queue holds a newer one.
export function cleanedForReconcile(
  items: QueuedMessage[],
  queue: QueuedMessage[],
): Omit<QueuedMessage, "id">[] {
  const newerWake = queue.some((m) => m.restartWake);
  const out: Omit<QueuedMessage, "id">[] = [];
  for (const item of items) {
    if (item.restartWake && newerWake) continue;
    const {
      id: _id,
      echoed: _echoed,
      steer: _steer,
      interruptCause: _interruptCause,
      queuedDuringBusyTurn: _busy,
      modelRetry: _modelRetry,
      ...rest
    } = item;
    out.push({ ...rest, echoed: true });
  }
  return out;
}

// A Stop ends the running turn on purpose: the input of the send it stops
// is not sent again. Earlier groups stay for the reconcile. True when the
// record changed.
export function removeStoppedSend(managed: ManagedAgent): boolean {
  const current = managed.unsavedDelivery;
  const turn = managed.sessionManager.pendingTurn;
  if (!current || !turn) return false;
  const kept = current.groups.filter((g) => g.turn !== turn);
  if (kept.length === current.groups.length) return false;
  current.groups = kept;
  if (kept.length === 0) managed.unsavedDelivery = null;
  return true;
}

// The record to send again when a session is dropped (`droppedId`) or
// replaced with no id (`droppedId` null): the record of that session, or a
// record whose process never reported an id. Null when there is none.
export function unsavedItemsToSendAgain(
  managed: ManagedAgent,
  droppedId: string | null,
): QueuedMessage[] | null {
  const current = managed.unsavedDelivery;
  if (!current) return null;
  if (current.sessionId !== null && current.sessionId !== droppedId)
    return null;
  return unsavedItems(current);
}

// The items as they go back in the queue, without ids (the caller assigns
// them). Turns that continue a conversation (a restart wake, a resume after a
// usage limit, a continue on the office sign-in) are left out: the
// conversation they continue does not exist. Marks of the turn that carried
// them are cleared. `echoed`: the chat still shows the items, so their
// delivery writes no second entry.
export function cleanedForSendAgain(
  items: QueuedMessage[],
  echoed: boolean,
): Omit<QueuedMessage, "id">[] {
  const out: Omit<QueuedMessage, "id">[] = [];
  for (const item of items) {
    if (continuesTurn(item)) continue;
    const {
      id: _id,
      echoed: _echoed,
      steer: _steer,
      interruptCause: _interruptCause,
      queuedDuringBusyTurn: _busy,
      modelRetry: _modelRetry,
      ...rest
    } = item;
    out.push({ ...rest, ...(echoed ? { echoed: true } : {}) });
  }
  return out;
}
