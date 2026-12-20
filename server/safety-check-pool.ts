// The safety check off the office thread (task 06b6d6e3). The full shell
// check can take up to a second, and on the office thread that stalls every
// member and agent. The Claude hook and the OpenCode permission adapter send
// each check to a pool of worker threads (safety-check-worker.ts), so a slow
// check delays only the call it checks. A check that fails, or whose worker
// dies, rejects, and the caller refuses the call (CHECK_FAILED).
import * as os from "os";
import { Worker } from "node:worker_threads";
import type {
  PolicyContext,
  PolicyDecision,
  ProposedAction,
} from "./safety-policy.ts";

/** One check of the policy, answered off the office thread. */
export type SafetyCheck = (
  action: ProposedAction,
  context: PolicyContext,
) => Promise<PolicyDecision>;

// The office thread -> a worker.
export interface SafetyCheckRequest {
  id: number;
  action: ProposedAction;
  context: PolicyContext;
}

// A worker -> the office thread. ok false: the check threw.
export type SafetyCheckReply =
  | { id: number; ok: true; decision: PolicyDecision }
  | { id: number; ok: false };

export interface SafetyCheckPool {
  check: SafetyCheck;
  /** Starts a worker when none runs, so the first call does not wait for
   *  one to load. */
  warm(): void;
  /** Ends every worker; calls still held or queued reject. */
  close(): Promise<void>;
}

interface Call extends SafetyCheckRequest {
  resolve: (decision: PolicyDecision) => void;
  reject: (error: Error) => void;
}

// A worker and the one call it checks, if any.
interface Slot {
  worker: Worker;
  held: Call | null;
}

const WORKER_URL = new URL("./safety-check-worker.ts", import.meta.url);

let failureLogged = false;

// Once per process: a worker that does not load fails every call.
function logFailure(error: unknown): void {
  if (failureLogged) return;
  failureLogged = true;
  console.error(
    `[safety-check] a check thread failed: ${(error as Error)?.message ?? String(error)}`,
  );
}

/** workerUrl: the worker's entry (a test seam; default
 *  safety-check-worker.ts). size: the most workers at once; default one
 *  per core but one, from 2 to 4, so a slow check never holds every
 *  worker of a small box. */
export function createSafetyCheckPool(
  options: { workerUrl?: URL; size?: number } = {},
): SafetyCheckPool {
  const workerUrl = options.workerUrl ?? WORKER_URL;
  const size =
    options.size ?? Math.max(2, Math.min(4, os.availableParallelism() - 1));
  const slots: Slot[] = [];
  const queue: Call[] = [];
  let nextId = 0;
  let closed = false;

  function start(): Slot {
    const worker = new Worker(workerUrl);
    worker.unref();
    const slot: Slot = { worker, held: null };
    slots.push(slot);
    worker.on("message", (reply: SafetyCheckReply) => {
      const call = slot.held;
      if (!call || reply?.id !== call.id) return;
      slot.held = null;
      if (reply.ok) call.resolve(reply.decision);
      else call.reject(new Error("the safety check threw"));
      pump();
    });
    // A death refuses only the call the worker held; the queue goes to a
    // new worker, started only for a call that waits.
    const drop = (error?: unknown) => {
      const index = slots.indexOf(slot);
      if (index < 0) return;
      slots.splice(index, 1);
      void worker.terminate();
      const call = slot.held;
      slot.held = null;
      const failure =
        error instanceof Error ? error : new Error("the check thread ended");
      if (!closed) logFailure(failure);
      call?.reject(failure);
      pump();
    };
    worker.on("error", drop);
    worker.on("exit", () => drop());
    return slot;
  }

  function send(slot: Slot, call: Call): void {
    slot.held = call;
    try {
      slot.worker.postMessage({
        id: call.id,
        action: call.action,
        context: call.context,
      } satisfies SafetyCheckRequest);
    } catch (error) {
      // A value that does not clone: the worker got nothing.
      slot.held = null;
      call.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  function pump(): void {
    while (queue.length > 0 && !closed) {
      let slot = slots.find((one) => one.held === null);
      if (!slot) {
        if (slots.length >= size) return;
        try {
          slot = start();
        } catch (error) {
          logFailure(error);
          queue.shift()!.reject(error as Error);
          continue;
        }
      }
      send(slot, queue.shift()!);
    }
  }

  return {
    check(action, context) {
      if (closed)
        return Promise.reject(new Error("the safety check pool is closed"));
      return new Promise<PolicyDecision>((resolve, reject) => {
        queue.push({ id: ++nextId, action, context, resolve, reject });
        pump();
      });
    },
    warm() {
      if (closed || slots.length > 0) return;
      try {
        start();
      } catch (error) {
        logFailure(error);
      }
    },
    async close() {
      closed = true;
      const ended = new Error("the safety check pool is closed");
      for (const call of queue.splice(0)) call.reject(ended);
      const workers = slots.splice(0);
      for (const slot of workers) slot.held?.reject(ended);
      await Promise.all(workers.map((slot) => slot.worker.terminate()));
    },
  };
}

let shared: SafetyCheckPool | null = null;

/** The office's shared pool, started at the first call. */
export const checkOffThread: SafetyCheck = (action, context) =>
  (shared ??= createSafetyCheckPool()).check(action, context);

/** Starts the shared pool's first worker, so the first call does not wait
 *  for it. The server calls it at boot. */
export function warmSafetyCheck(): void {
  (shared ??= createSafetyCheckPool()).warm();
}
