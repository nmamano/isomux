// One attempt to give an agent its input: a flush of the queue, a direct send,
// or a handoff's brief turn (task 20832b49). The queue watchdog
// (sweepStuckFlushes) reads what an attempt waits on, and lets go of one that
// a new session did not end. The code of a let-go attempt can still wake up
// much later: it checks its record after each wait and then does nothing.

import type { ManagedAgent } from "./internal-types.ts";
import type { UntakenSend } from "./untaken-send.ts";

// What an attempt waits on. "account_server": the engine's shared server must
// first run with the agent's new key.
export type DeliveryWait =
  | "turn_end"
  | "context_sample"
  | "abort"
  | "cut_send"
  | "model"
  | "mcp"
  | "account_move"
  | "account_server"
  | "office_login"
  | "unsaved"
  | "usage_cap"
  | "swap"
  | "send";

export interface DeliveryAttempt {
  readonly kind: "flush" | "direct" | "brief";
  readonly startedAt: number;
  waitsOn: DeliveryWait | null;
  // Date.now() of the last sign that it goes on: a new wait, or a new step of
  // the send, which the watchdog notes in `step` at each sweep.
  movedAt: number;
  step?: string;
  // The attempt told the member that it waits for the shared server.
  saidServerWait?: true;
  // Its send, once that is open (server/untaken-send.ts).
  send?: UntakenSend;
  // "taken": the engine has the input. "ended": the attempt stopped before
  // that. "let_go": the watchdog gave the attempt up while it still waited.
  state: "open" | "taken" | "ended" | "let_go";
  // Aborted when the attempt is no longer open.
  readonly signal: AbortSignal;
  // Puts back what only this attempt holds: a direct message goes in the
  // queue, a brief turn ends its handoff. Null for a flush, whose items are
  // still in the queue.
  readonly onLetGo: (() => void) | null;
  // Resolves when the attempt is no longer open.
  readonly closed: Promise<void>;
}

// Where the queue watchdog stands with an agent (sweepStuckFlushes).
// "recovering": `tries` new sessions did not help so far. "gave_up": holds
// only while the agent is in "error"; the next attempt starts a new round.
export type StallState =
  | { kind: "none" }
  | { kind: "recovering"; tries: number; serverReplaced: boolean }
  | { kind: "gave_up" };

// A wait on the conversation's move to another account, or on the model
// discovery, is given up after this long.
export const DELIVERY_STEP_LIMIT_MS = 2 * 60_000;
// A replacement of the engine's shared server that takes longer has failed.
export const SERVER_REPLACE_LIMIT_MS = 60_000;
// An untaken send with no new step and no event for this long is stuck.
export const UNTAKEN_SEND_STUCK_MS = 10 * 60_000;

export interface DeliveryClock {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(timer: unknown): void;
}

const closers = new WeakMap<DeliveryAttempt, () => void>();

export function openAttempt(
  managed: ManagedAgent,
  kind: DeliveryAttempt["kind"],
  onLetGo: (() => void) | null = null,
): DeliveryAttempt {
  // Something took the agent out of "error" after the watchdog gave up.
  if (managed.stall.kind === "gave_up")
    managed.stall = { kind: "recovering", tries: 0, serverReplaced: false };
  const controller = new AbortController();
  const { promise, resolve } = Promise.withResolvers<void>();
  const now = Date.now();
  const attempt: DeliveryAttempt = {
    kind,
    startedAt: now,
    waitsOn: null,
    movedAt: now,
    state: "open",
    signal: controller.signal,
    onLetGo,
    closed: promise,
  };
  closers.set(attempt, () => {
    controller.abort();
    resolve();
  });
  managed.attempts.add(attempt);
  return attempt;
}

// Names what the attempt waits on next.
export function waitOn(
  attempt: DeliveryAttempt | undefined,
  wait: DeliveryWait,
): void {
  if (attempt?.state !== "open") return;
  attempt.waitsOn = wait;
  attempt.movedAt = Date.now();
}

// The engine took the input, the attempt stopped before that, or the watchdog
// lets go of it (which also puts back what it holds: letGo in
// agent-manager.ts). False for an attempt that is no longer open.
export function endAttempt(
  managed: ManagedAgent,
  attempt: DeliveryAttempt,
  how: Exclude<DeliveryAttempt["state"], "open">,
): boolean {
  if (attempt.state !== "open") return false;
  attempt.state = how;
  attempt.waitsOn = null;
  managed.attempts.delete(attempt);
  if (how === "taken") managed.stall = { kind: "none" };
  closers.get(attempt)?.();
  return true;
}

// The error of a send that was let go: its caller stops with no line and no
// state change.
export class AttemptLetGoError extends Error {
  constructor() {
    super("The delivery attempt was let go.");
    this.name = "AttemptLetGoError";
  }
}
