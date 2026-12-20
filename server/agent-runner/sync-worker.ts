// The worker thread of the synchronous transport (sync-transport.ts): it
// runs one runner operation per call with the async client (RunnerStream:
// the peer check before anything is sent, the framing, the stdin window),
// posts the reply on its port, and then raises the shared counter to the
// call's seq, so the office thread that waits on it finds the reply.
import { workerData } from "node:worker_threads";
import type { MessagePort } from "node:worker_threads";
import { readPeerCredentials } from "../unix-socket-server.ts";
import { RUNNER_PEER_REFUSED, RunnerStream } from "./client.ts";
import { FRAME_STDIN, type RunnerControl } from "./frames.ts";
import {
  SYNC_OUTPUT_MAX,
  type SyncWorkerCall,
  type SyncWorkerReply,
} from "./sync-transport.ts";

const { port, counter } = workerData as {
  port: MessagePort;
  counter: SharedArrayBuffer;
};
// [0]: the highest seq answered; [1]: 1 once this worker has loaded.
const shared = new Int32Array(counter);

// The runner messages that end an operation.
const FINAL = new Set(["exit", "fs", "error", "exiting", "info"]);

function answer(reply: SyncWorkerReply): void {
  port.postMessage(reply);
  // Raised to the max: an older call's reply never lowers it.
  for (;;) {
    const now = Atomics.load(shared, 0);
    if (now >= reply.seq) break;
    if (Atomics.compareExchange(shared, 0, now, reply.seq) === now) break;
  }
  Atomics.notify(shared, 0);
}

function run(call: SyncWorkerCall): void {
  let settled = false;
  let connected = false;
  let protocol = false;
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  let total = 0;
  const settle = (
    reply:
      | { ok: true; control: RunnerControl }
      | { ok: false; error: Extract<SyncWorkerReply, { ok: false }>["error"] },
  ) => {
    if (settled) return;
    settled = true;
    answer(
      reply.ok
        ? {
            seq: call.seq,
            ok: true,
            control: reply.control,
            stdout: Buffer.concat(stdout),
            stderr: Buffer.concat(stderr),
          }
        : { seq: call.seq, ok: false, error: reply.error },
    );
    stream.close();
  };
  const collect = (into: Buffer[], chunk: Buffer) => {
    total += chunk.length;
    if (total > SYNC_OUTPUT_MAX) settle({ ok: false, error: "too_big" });
    else into.push(chunk);
  };
  const stream = new RunnerStream(
    {
      path: call.socketPath,
      peer: {
        uid: call.uid,
        read: (fd) => readPeerCredentials(fd)?.uid ?? null,
      },
    },
    call.request,
    {
      control: (message) => {
        if (message.type === "error" && message.code === RUNNER_PEER_REFUSED)
          settle({ ok: false, error: "peer" });
        else if (FINAL.has(message.type))
          settle({ ok: true, control: message });
      },
      stdout: (chunk) => collect(stdout, chunk),
      stderr: (chunk) => collect(stderr, chunk),
      protocolError: () => {
        protocol = true;
      },
      close: () =>
        settle({
          ok: false,
          error: protocol ? "protocol" : connected ? "closed" : "connect",
        }),
    },
  );
  stream.socket.once("connect", () => {
    connected = true;
  });
  if (call.input !== undefined) {
    void stream.write(FRAME_STDIN, call.input);
    stream.control({ type: "stdin-end" });
  }
}

port.on("message", (call: SyncWorkerCall) => run(call));
Atomics.store(shared, 1, 1);
Atomics.notify(shared, 1);
