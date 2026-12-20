// The synchronous transport of member-app-host.ts (runnerSyncCall): one
// runner operation for a caller that cannot await (the app supervisor). The
// office thread hands the call to a worker thread (sync-worker.ts) and blocks
// on a shared counter until the worker has posted the reply or the bound
// passes. A call that times out terminates the worker; the next call starts
// a new one. No process is spawned.
import {
  MessageChannel,
  receiveMessageOnPort,
  Worker,
  type MessagePort,
} from "node:worker_threads";
import type { RunnerControl, RunnerRequest } from "./frames.ts";

// The most output bytes one call takes, stdout and stderr together (a
// journalctl of the log bound, a systemctl show of every app).
export const SYNC_OUTPUT_MAX = 2 * 1024 * 1024;

// The office thread -> the worker.
export interface SyncWorkerCall {
  seq: number;
  socketPath: string;
  // The uid that must listen at socketPath (SO_PEERCRED); nothing is sent
  // before it matches.
  uid: number;
  request: RunnerRequest;
  // Sent as stdin frames, then stdin-end.
  input?: Uint8Array;
}

export type SyncWorkerError =
  "peer" | "connect" | "protocol" | "closed" | "too_big";

// The worker -> the office thread, posted before the counter rises to seq.
export type SyncWorkerReply = { seq: number } & (
  | { ok: true; control: RunnerControl; stdout: Uint8Array; stderr: Uint8Array }
  | { ok: false; error: SyncWorkerError }
);

// The worker, its port and its shared counter ([0] the highest seq it
// answered, [1] set once it loaded). Null until the first call, and after a
// call that timed out (the worker is terminated: a dead or hung worker shows
// only as a timeout to a thread that blocks).
let current: {
  worker: Worker;
  port: MessagePort;
  shared: Int32Array;
} | null = null;
let seq = 0;
let loadFailureLogged = false;

function startWorker(): NonNullable<typeof current> {
  const { port1, port2 } = new MessageChannel();
  const counter = new SharedArrayBuffer(8);
  const worker = new Worker(new URL("./sync-worker.ts", import.meta.url), {
    workerData: { port: port2, counter },
    transferList: [port2],
  });
  worker.unref();
  const started = { worker, port: port1, shared: new Int32Array(counter) };
  // Seen only between calls: the next call starts a new worker.
  const drop = () => {
    if (current === started) stop();
  };
  worker.on("error", drop);
  worker.on("exit", drop);
  return started;
}

function stop(): void {
  const old = current;
  current = null;
  if (!old) return;
  old.port.close();
  void old.worker.terminate();
}

// One call, or null when it failed or did not answer within boundMs.
export function syncWorkerCall(
  call: Omit<SyncWorkerCall, "seq">,
  boundMs: number,
): Omit<Extract<SyncWorkerReply, { ok: true }>, "seq" | "ok"> | null {
  const deadline = performance.now() + boundMs;
  try {
    current ??= startWorker();
  } catch (error) {
    logLoadFailure(error);
    return null;
  }
  const { port, shared } = current;
  const mine = ++seq;
  port.postMessage({ ...call, seq: mine } satisfies SyncWorkerCall);
  for (;;) {
    const answered = Atomics.load(shared, 0);
    if (answered >= mine) break;
    const left = deadline - performance.now();
    if (left <= 0) {
      if (Atomics.load(shared, 1) !== 1)
        logLoadFailure(new Error(`it had not loaded after ${boundMs} ms`));
      stop();
      return null;
    }
    Atomics.wait(shared, 0, answered, left);
  }
  // Posted before the counter rose; a reply of an older call (it came
  // between its bound and the terminate) is dropped.
  for (;;) {
    const received = receiveMessageOnPort(port);
    if (!received) return null;
    const reply = received.message as SyncWorkerReply;
    if (reply.seq !== mine) continue;
    if (!reply.ok) return null;
    return {
      control: reply.control,
      stdout: reply.stdout,
      stderr: reply.stderr,
    };
  }
}

// Once per process: a worker that does not load would fail every call.
function logLoadFailure(error: unknown): void {
  if (loadFailureLogged) return;
  loadFailureLogged = true;
  console.error(
    `[sync-transport] the runner call worker did not start: ${(error as Error).message}`,
  );
}

// Tests: end the worker as if it died; the next call starts a new one.
export function terminateSyncWorkerForTests(): void {
  const old = current;
  if (!old) return;
  // Not through stop(): the office thread does not see the death until a
  // call blocks on it.
  void old.worker.terminate();
}
