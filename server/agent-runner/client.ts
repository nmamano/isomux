// Server side of the agent runner: RunnerAgentHost (server/agent-host.ts) over
// the runner's Unix socket. Everything the runner returns is agent-space data:
// the server trusts it no further than it trusts the agent user.

import { EventEmitter } from "events";
import { Socket } from "net";
import { Readable, Writable } from "stream";
import type {
  AgentChild,
  AgentFs,
  AgentHost,
  AgentProcess,
  RunOptions,
  RunResult,
  SpawnChildOptions,
} from "../agent-host.ts";
import {
  AgentHostLostError,
  checkedFileStat,
  collectRun,
  exitStatus,
  failedAgentChild,
  fileTooBig,
  markedEnv,
  MEMBER_AGENT_DIR,
  memberEnvRefusal,
  tagMemberEnv,
  notifyIsolationSetupFailure,
} from "../agent-host.ts";
import {
  officeEnginePaths,
  CLAUDE_NATIVE_BIN,
  pathWithBundledClaude,
} from "../engine-binaries.ts";
import {
  memberRuntimePaths,
  type MemberRuntimePaths,
} from "../member-runtime.ts";
import { checkedProcessStop, type ProcessStop } from "../process-guard.ts";
import { RUNTIME_HASH_PATTERN } from "../member-share-check.ts";
import { AGENT_ROOT } from "../split/roots.ts";
import { join } from "path";
import { readPeerCredentials } from "../unix-socket-server.ts";
import type { IsomuxDiffRequest, IsomuxDiffRunResult } from "../isomux-diff.ts";
import { ISOLATION_SETUP_FAILED } from "../process-isolation.ts";
import {
  createFrameDecoder,
  RUNNER_PATH_MAX,
  RUNNER_READ_MAX,
  encodeData,
  encodeJson,
  FRAME_JSON,
  FRAME_STDERR,
  FRAME_STDIN,
  FRAME_STDOUT,
  STDIN_WINDOW_BYTES,
  type ClientControl,
  type FsRequest,
  type RunnerControl,
  type RunnerRequest,
} from "./frames.ts";

// CODEX_HOOK_TRUST_PROBE_TIMEOUT_MS (codex-trust-hash) must stay below it.
const ENTRY_TIMEOUT_MS = 60_000;
// The longest wait for one fs call. A 256 MiB readText over the local socket
// takes seconds; a 20 MB readBytes well under one.
export const FS_TIMEOUT_MS = 60_000;

// Where a runner listens. A member's runner (server/member-hosts.ts) also
// names the uid that must listen there: each connection reads it from our
// side of the socket (SO_PEERCRED) and sends nothing before it matches.
export type RunnerTarget =
  | string
  | {
      path: string;
      peer: { uid: number; read: (fd: number) => number | null };
    };

export const RUNNER_PEER_REFUSED = "RUNNER_PEER_REFUSED";

// The fd under a connected net.Socket. Bun keeps it on the handle (checked on
// 1.4.4); null when that shape changes, and the caller refuses.
function clientSocketFd(socket: Socket): number | null {
  const fd: unknown = Reflect.get(
    (Reflect.get(socket, "_handle") as object | undefined) ?? {},
    "fd",
  );
  return typeof fd === "number" && Number.isInteger(fd) && fd >= 0 ? fd : null;
}

// One operation on its own connection. Callbacks get the runner's frames; the
// connection ends after the runner's final control message. Also used by the
// synchronous transport's worker (sync-worker.ts).
export class RunnerStream {
  readonly socket: Socket;
  private closed = false;
  // Stdin bytes the runner has not yet put into the child's pipe, and the
  // stdin frames (and the stdin-end after them) that wait for room under
  // STDIN_WINDOW_BYTES. A signal never waits here.
  private unackedStdin = 0;
  private outbox: { frame: Buffer; stdinBytes: number; sent?: () => void }[] =
    [];
  // False until a member runner's peer uid matched: nothing is sent before.
  private ready: boolean;

  constructor(
    socketPath: RunnerTarget,
    request: RunnerRequest,
    handlers: {
      control(message: RunnerControl): void;
      stdout(chunk: Buffer): void;
      stderr(chunk: Buffer): void;
      close(): void;
      // A frame that does not decode (too large, a bad length or type),
      // just before the connection is destroyed.
      protocolError?(): void;
    },
  ) {
    const decode = createFrameDecoder();
    this.socket = new Socket();
    this.socket.on("data", (chunk: Buffer) => {
      let frames;
      try {
        frames = decode(chunk);
      } catch {
        handlers.protocolError?.();
        this.socket.destroy();
        return;
      }
      for (const frame of frames) {
        if (frame.type === FRAME_STDOUT) handlers.stdout(frame.payload);
        else if (frame.type === FRAME_STDERR) handlers.stderr(frame.payload);
        else if (frame.type === FRAME_JSON) {
          let message: RunnerControl;
          try {
            message = JSON.parse(
              frame.payload.toString("utf8"),
            ) as RunnerControl;
          } catch {
            continue;
          }
          if (message.type === "stdin-ack") this.acknowledge(message.bytes);
          else handlers.control(message);
        }
      }
    });
    // A failed connect emits error and then close; close settles the caller.
    // The runner half-closes after the final report and drains late input.
    // End completes the operation; close our side so the runner can release it.
    this.socket.on("end", () => this.socket.destroy());
    this.socket.on("error", () => {});
    this.socket.on("close", () => {
      this.closed = true;
      // A write waiting for room settles when the operation ends.
      for (const item of this.outbox.splice(0)) item.sent?.();
      handlers.close();
    });
    const path = typeof socketPath === "string" ? socketPath : socketPath.path;
    const peer = typeof socketPath === "string" ? null : socketPath.peer;
    this.ready = peer === null;
    if (peer) {
      this.outbox.push({ frame: encodeJson(request), stdinBytes: 0 });
      this.socket.once("connect", () => {
        const fd = clientSocketFd(this.socket);
        const uid = fd === null ? null : peer.read(fd);
        if (uid !== peer.uid) {
          handlers.control({
            type: "error",
            code: RUNNER_PEER_REFUSED,
            message: `the runner socket ${path} is not served by uid ${peer.uid}`,
          });
          this.outbox = [];
          this.socket.destroy();
          return;
        }
        this.ready = true;
        this.pump();
      });
    }
    // Handlers first: Bun can report a failed connect inside connect().
    this.socket.connect(path);
    if (!peer) this.socket.write(encodeJson(request));
  }

  // Input held back by the window.
  get queuedInputBytes(): number {
    return this.outbox.reduce((sum, item) => sum + item.stdinBytes, 0);
  }

  private acknowledge(bytes: unknown): void {
    if (typeof bytes !== "number" || !(bytes > 0)) return;
    this.unackedStdin = Math.max(0, this.unackedStdin - bytes);
    this.pump();
  }

  // Send what the window allows; net queues the bytes meanwhile, including
  // those written before the connection opens.
  private pump(): void {
    if (!this.ready) return;
    while (
      this.outbox.length > 0 &&
      (this.outbox[0].stdinBytes === 0 ||
        this.unackedStdin < STDIN_WINDOW_BYTES)
    ) {
      const item = this.outbox.shift()!;
      this.unackedStdin += item.stdinBytes;
      const room = this.socket.write(item.frame);
      const sent = item.sent;
      if (!sent) continue;
      if (room) sent();
      else {
        this.socket.once("drain", sent);
        this.socket.once("close", sent);
      }
    }
  }

  // Resolves once the input is on the socket and the socket has room again.
  write(type: typeof FRAME_STDIN, data: Uint8Array): Promise<void> | void {
    if (this.closed) return;
    const frames = encodeData(type, data);
    if (frames.length === 0) return;
    let resolveSent!: () => void;
    let sentNow = false;
    const done = new Promise<void>((resolve) => (resolveSent = resolve));
    const sent = () => {
      sentNow = true;
      resolveSent();
    };
    frames.forEach((frame, index) =>
      this.outbox.push({
        frame,
        stdinBytes: frame.length - 5,
        sent: index === frames.length - 1 ? sent : undefined,
      }),
    );
    this.pump();
    return sentNow ? undefined : done;
  }

  pause(): void {
    this.socket.pause();
  }

  resume(): void {
    this.socket.resume();
  }

  control(message: ClientControl): void {
    if (this.closed) return;
    // The end of input goes after the input; a signal goes at once.
    if (message.type === "stdin-end" || !this.ready) {
      this.outbox.push({ frame: encodeJson(message), stdinBytes: 0 });
      this.pump();
    } else this.socket.write(encodeJson(message));
  }

  close(): void {
    this.socket.destroy();
  }
}

// A process the runner started, shaped like the part of a Bun Subprocess that
// callers use.
export class RunnerProcess implements AgentProcess {
  pid: number | undefined;
  readonly stdout: ReadableStream<Uint8Array>;
  readonly exited: Promise<number>;
  readonly stdin: AgentProcess["stdin"];
  private readonly stream: RunnerStream;

  constructor(socketPath: RunnerTarget, argv: string[]) {
    let output!: ReadableStreamDefaultController<Uint8Array>;
    let stream: RunnerStream | undefined;
    // Backpressure: the socket stops reading while the reader is behind.
    this.stdout = new ReadableStream<Uint8Array>({
      start(controller) {
        output = controller;
      },
      pull: () => stream?.resume(),
    });
    let settled = false;
    let resolveExit!: (status: number) => void;
    this.exited = new Promise<number>((resolve) => {
      resolveExit = resolve;
    });
    let status: number | null = null;
    this.stream = stream = new RunnerStream(
      socketPath,
      { op: "spawn", argv, stderr: "pipe" },
      {
        control: (message) => {
          if (message.type === "spawned") this.pid = message.pid;
          else if (message.type === "exit")
            status = exitStatus(message.code, message.signal);
          else if (message.type === "error") {
            console.error(
              `[agent-runner] cannot start ${argv[0]}: ${message.code} ${message.message}`,
            );
            status = 127;
          }
        },
        stdout: (chunk) => {
          output.enqueue(new Uint8Array(chunk));
          if ((output.desiredSize ?? 1) <= 0) stream?.pause();
        },
        // Same sink as the stderr: "inherit" of a local spawn.
        stderr: (chunk) => process.stderr.write(chunk),
        close: () => {
          if (settled) return;
          settled = true;
          try {
            output.close();
          } catch {}
          // A connection that ends without an exit report is a lost process.
          resolveExit(status ?? 1);
        },
      },
    );
    this.stdin = {
      write: (data) =>
        this.stream.write(
          FRAME_STDIN,
          typeof data === "string" ? Buffer.from(data) : data,
        ),
      end: () => this.stream.control({ type: "stdin-end" }),
    };
  }

  kill(signal: NodeJS.Signals = "SIGTERM"): void {
    this.stream.control({ type: "signal", signal });
  }
}

// The defined values only: JSON drops undefined, and the runner uses this as
// the whole environment, so a key set to undefined stays unset in the child.
function definedEnv(
  env: Record<string, string | undefined>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env))
    if (typeof value === "string") out[key] = value;
  return out;
}

function errnoError(code: string, message: string): NodeJS.ErrnoException {
  return Object.assign(new Error(message), { code });
}

// A runner process with Node streams, for the callers that hold a Node
// ChildProcess today (the Claude SDK's spawn hook, the Codex client). The
// runner sends all output before its exit report, so "exit" and "close" come
// after the last stdout chunk is pushed.
export class RunnerChild extends EventEmitter implements AgentChild {
  pid: number | undefined;
  killed = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable | null;
  private readonly stream: RunnerStream;
  private exited = false;

  constructor(
    socketPath: RunnerTarget,
    argv: string[],
    env: Record<string, string | undefined>,
    private readonly options: SpawnChildOptions,
    onProcessStop: (stop: unknown) => void = () => {},
  ) {
    super();
    let stream: RunnerStream | undefined;
    // Backpressure: the socket stops reading while stdout's reader is behind.
    this.stdout = new Readable({ read: () => stream?.resume() });
    this.stderr =
      options.stderr === "ignore" ? null : new Readable({ read() {} });
    let startError: NodeJS.ErrnoException | null = null;
    // The restored cost could not be saved: the child is killed and none of
    // its output goes on.
    let stopped = false;
    this.stream = stream = new RunnerStream(
      socketPath,
      {
        op: "spawn",
        argv,
        cwd: options.cwd,
        fullEnv: definedEnv(env),
        stderr: options.stderr ?? "pipe",
        ...(options.isolate ? { isolate: true } : {}),
        ...(options.processCap ? { processCap: options.processCap } : {}),
        ...(options.prepare ? { prepare: options.prepare } : {}),
        ...(options.costState ? { costState: options.costState } : {}),
        ...(options.claudeKeys ? { claudeKeys: options.claudeKeys } : {}),
      },
      {
        control: (message) => {
          if (message.type === "spawned") {
            this.pid = message.pid;
            // Before the child's first stdout frame, which comes after this
            // one on the same socket. The runner runs as the member, who can
            // send any value: a forged one is harmless, as the base becomes
            // the lower of it and the last report, so it can only raise the
            // member's own count.
            // A throw (the refine could not be saved) stops the start: the
            // child's group is killed and the throw is the start error.
            if (options.costState && options.onRestoredCost) {
              const cost = message.restoredCostUSD;
              try {
                options.onRestoredCost(
                  typeof cost === "number" && Number.isFinite(cost) && cost >= 0
                    ? cost
                    : null,
                );
              } catch (err) {
                stopped = true;
                startError =
                  err instanceof Error ? err : new Error(String(err));
                this.signalGroup("SIGKILL");
                return;
              }
            }
            this.emit("spawn");
          } else if (message.type === "exit") {
            // Before "exit": who hears of the end knows why.
            if (message.processStop) onProcessStop(message.processStop);
            this.exitCode = message.code;
            this.signalCode = message.signal as NodeJS.Signals | null;
          } else if (message.type === "error" && !stopped)
            startError = errnoError(message.code, message.message);
        },
        stdout: (chunk) => {
          if (stopped) return;
          if (!this.stdout.push(chunk)) stream?.pause();
        },
        stderr: (chunk) => {
          if (!stopped) this.stderr?.push(chunk);
        },
        close: () => this.finish(argv[0], startError),
      },
    );
    this.stdin = new Writable({
      write: (chunk: Buffer, _encoding, callback) => {
        const wait = this.stream.write(FRAME_STDIN, chunk);
        if (wait) void wait.then(() => callback());
        else callback();
      },
      final: (callback) => {
        this.stream.control({ type: "stdin-end" });
        callback();
      },
    });
    // A write after the end of the connection goes nowhere, as a write to a
    // dead child's pipe; the caller learns of the end from "exit".
    this.stdin.on("error", () => {});
  }

  private finish(
    program: string,
    startError: NodeJS.ErrnoException | null,
  ): void {
    if (this.exited) return;
    this.exited = true;
    this.stdout.push(null);
    this.stderr?.push(null);
    if (startError?.code === ISOLATION_SETUP_FAILED && !this.options.probe)
      notifyIsolationSetupFailure();
    if (this.pid === undefined || startError !== null) {
      // The start failed (or the runner was unreachable, or an isolated
      // child's bwrap setup failed after its spawn): Node reports this as
      // "error" with no "exit".
      this.emit(
        "error",
        startError ??
          errnoError("ECONNREFUSED", "the agent runner is not reachable"),
      );
      this.emit("close", null, null);
      return;
    }
    if (this.exitCode === null && this.signalCode === null) {
      // The connection ended without an exit report: the process is lost.
      console.error(`[agent-runner] lost the connection to ${program}`);
      this.exitCode = 1;
    }
    this.emit("exit", this.exitCode, this.signalCode);
    // As in Node, "close" waits until a reader has taken the last output.
    const code = this.exitCode;
    const signal = this.signalCode;
    const drained = [this.stdout, this.stderr].map(
      (stream) =>
        new Promise<void>((resolve) => {
          if (
            !stream ||
            stream.readableEnded ||
            stream.readableFlowing !== true
          )
            setImmediate(resolve);
          else stream.once("end", resolve);
        }),
    );
    void Promise.all(drained).then(() => this.emit("close", code, signal));
  }

  kill(signal: NodeJS.Signals = "SIGTERM"): boolean {
    if (this.exited) return false;
    this.stream.control({ type: "signal", signal, scope: "child" });
    this.killed = true;
    return true;
  }

  signalGroup(signal: NodeJS.Signals): void {
    if (!this.exited)
      this.stream.control({ type: "signal", signal, scope: "group" });
  }

  // Input this process has not sent: the runner holds at most the window.
  get queuedInputBytes(): number {
    return this.stream.queuedInputBytes;
  }

  // End the connection: the runner then stops the whole process group.
  dispose(): void {
    this.stream.close();
  }
}

// One file operation. readText and readBytes resolve with the file's bytes.
// The bytes are counted here, not only in the runner: past `maxBytes` the
// stream is closed and the call rejects with EFBIG (a runner reply is member
// data, and the socket may be a member's own listener).
// At `timeoutMs` the stream is closed and the call rejects with ETIMEDOUT:
// a listener that never answers cannot hold a request of the office.
export function runnerFs(
  socketPath: RunnerTarget,
  request: FsRequest,
  input?: Buffer,
  maxBytes: number = 0,
  timeoutMs: number = FS_TIMEOUT_MS,
): Promise<{ value?: boolean; stat?: unknown; data: Buffer }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let answer: { value?: boolean; stat?: unknown } | null = null;
    let error: NodeJS.ErrnoException | null = null;
    const timer = setTimeout(() => {
      answer = null;
      chunks.length = 0;
      error = errnoError(
        "ETIMEDOUT",
        `the agent runner did not answer ${request.call} of ${request.path} in ${timeoutMs} ms`,
      );
      stream.close();
    }, timeoutMs);
    const stream: RunnerStream = new RunnerStream(
      socketPath,
      { op: "fs", ...request },
      {
        control: (message) => {
          if (error) return;
          if (message.type === "fs")
            answer = { value: message.value, stat: message.stat };
          else if (message.type === "error")
            error = errnoError(message.code, message.message);
        },
        stdout: (chunk) => {
          if (error) return;
          total += chunk.length;
          if (total > maxBytes) {
            answer = null;
            chunks.length = 0;
            error = fileTooBig(request.path, maxBytes);
            stream.close();
            return;
          }
          chunks.push(chunk);
        },
        stderr: () => {},
        close: () => {
          clearTimeout(timer);
          if (answer && !error)
            resolve({ ...answer, data: Buffer.concat(chunks) });
          else
            reject(
              error ??
                errnoError(
                  "ECONNRESET",
                  "the agent runner closed the connection",
                ),
            );
        },
      },
    );
    if (input !== undefined) {
      void stream.write(FRAME_STDIN, input);
      stream.control({ type: "stdin-end" });
    }
  });
}

// `timeoutMs` bounds each call (runnerFs).
export function runnerAgentFs(
  socketPath: RunnerTarget,
  timeoutMs: number = FS_TIMEOUT_MS,
): AgentFs {
  return {
    readText: async (path) =>
      (
        await runnerFs(
          socketPath,
          { call: "readText", path },
          undefined,
          RUNNER_READ_MAX,
          timeoutMs,
        )
      ).data.toString("utf8"),
    readBytes: async (path, max) =>
      (
        await runnerFs(
          socketPath,
          { call: "readBytes", path, max },
          undefined,
          max,
          timeoutMs,
        )
      ).data,
    stat: async (path) => {
      const stat = checkedFileStat(
        (
          await runnerFs(
            socketPath,
            { call: "stat", path },
            undefined,
            0,
            timeoutMs,
          )
        ).stat,
      );
      if (!stat)
        throw errnoError(
          "EPROTO",
          `the agent runner sent a bad stat of ${path}`,
        );
      return stat;
    },
    writeText: async (path, text, { mode, exclusive, atomic }) => {
      await runnerFs(
        socketPath,
        { call: "writeText", path, mode, exclusive, atomic },
        Buffer.from(text),
        0,
        timeoutMs,
      );
    },
    mkdir: async (path, mode) => {
      await runnerFs(
        socketPath,
        { call: "mkdir", path, mode },
        undefined,
        0,
        timeoutMs,
      );
    },
    rm: async (path, options) => {
      await runnerFs(
        socketPath,
        options?.recursive
          ? { call: "rm", path, recursive: true }
          : { call: "rm", path },
        undefined,
        0,
        timeoutMs,
      );
    },
    exists: async (path) =>
      (
        await runnerFs(
          socketPath,
          { call: "exists", path },
          undefined,
          0,
          timeoutMs,
        )
      ).value === true,
    chmod: async (path, mode) => {
      await runnerFs(
        socketPath,
        { call: "chmod", path, mode },
        undefined,
        0,
        timeoutMs,
      );
    },
    enter: async (path) => {
      await runnerFs(
        socketPath,
        { call: "enter", path },
        undefined,
        0,
        timeoutMs,
      );
    },
    realpath: async (path) => {
      const real = (
        await runnerFs(
          socketPath,
          { call: "realpath", path },
          undefined,
          RUNNER_PATH_MAX,
          timeoutMs,
        )
      ).data.toString("utf8");
      // A member's runner answers: only an absolute path counts.
      if (!real.startsWith("/") || real.includes("\0"))
        throw errnoError(
          "EPROTO",
          `the agent runner sent a bad realpath of ${path}`,
        );
      return real;
    },
  };
}

export interface RunnerInfo {
  uid: number;
  gid: number;
  user: string;
  home: string;
  env: Record<string, string>;
  // The runtime hash the runner says it runs (member data: a member can put
  // its own listener on the socket); null from the code tree.
  bundleHash: string | null;
}

export function readRunnerInfo(
  socketPath: RunnerTarget,
  // An office move bounds the call (a member's listener may never answer).
  timeoutMs?: number,
): Promise<RunnerInfo> {
  return new Promise((resolve, reject) => {
    let info: RunnerInfo | null = null;
    let error: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stream = new RunnerStream(
      socketPath,
      { op: "info" },
      {
        control: (message) => {
          if (message.type === "info") {
            const { uid, gid, user, home, env } = message;
            const hash = message.bundleHash;
            info = {
              uid,
              gid,
              user,
              home,
              env,
              bundleHash:
                typeof hash === "string" && RUNTIME_HASH_PATTERN.test(hash)
                  ? hash
                  : null,
            };
          } else if (message.type === "error") error = message.message;
        },
        stdout: () => {},
        stderr: () => {},
        close: () => {
          clearTimeout(timer);
          if (info) resolve(info);
          else
            reject(
              new Error(error ?? "the agent runner closed the connection"),
            );
        },
      },
    );
    if (timeoutMs !== undefined)
      timer = setTimeout(() => {
        error = `the agent runner did not answer in ${timeoutMs / 1000} s`;
        info = null;
        stream.close();
      }, timeoutMs);
  });
}

// Ask the runner to exit (its unit starts the runtime that runtime/current
// names). Resolves when the runner closes the connection; never rejects.
export function exitRunner(socketPath: RunnerTarget): Promise<void> {
  return new Promise((resolve) => {
    const stream = new RunnerStream(
      socketPath,
      { op: "exit" },
      {
        control: () => {},
        stdout: () => {},
        stderr: () => {},
        close: () => {
          clearTimeout(timer);
          resolve();
        },
      },
    );
    const timer = setTimeout(() => stream.close(), ENTRY_TIMEOUT_MS);
  });
}

// Run a fixed entry and parse its JSON output.
export function runRunnerEntry(
  socketPath: RunnerTarget,
  name: string,
  input: unknown,
  timeoutMs: number = ENTRY_TIMEOUT_MS,
  // A body for an entry that takes one: its bytes follow the input on the
  // entry's stdin.
  body?: AsyncIterable<Uint8Array>,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let status: number | null = null;
    let error: string | null = null;
    let ended = false;
    const stream = new RunnerStream(
      socketPath,
      body
        ? { op: "entry", name, input, stream: true }
        : { op: "entry", name, input },
      {
        control: (message) => {
          if (message.type === "exit")
            status = exitStatus(message.code, message.signal);
          else if (message.type === "error") error = message.message;
        },
        stdout: (chunk) => {
          chunks.push(chunk);
        },
        stderr: (chunk) => process.stderr.write(chunk),
        close: () => {
          ended = true;
          clearTimeout(timer);
          if (error === null && status === 0) {
            try {
              resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
              return;
            } catch {
              error = "the entry output is not JSON";
            }
          }
          const text = `agent runner entry ${name} failed: ${error ?? `exit ${status ?? "lost"}`}`;
          reject(
            error === null && status === null
              ? new AgentHostLostError(text)
              : new Error(text),
          );
        },
      },
    );
    const timer = setTimeout(() => {
      error = "timed out";
      stream.close();
    }, timeoutMs);
    if (body)
      void (async () => {
        try {
          for await (const chunk of body) {
            if (ended) return;
            const sent = stream.write(FRAME_STDIN, chunk);
            if (sent) await sent;
          }
          stream.control({ type: "stdin-end" });
        } catch (err) {
          error = `the body failed: ${(err as Error).message}`;
          stream.close();
        }
      })();
  });
}

// An entry whose stdout is a byte stream, not one JSON value (files-out):
// its chunks in order. The socket stops reading while the consumer is
// behind. Throws after the last chunk when the entry failed.
export async function* runRunnerEntryOut(
  socketPath: RunnerTarget,
  name: string,
  input: unknown,
  timeoutMs: number,
  // Ends the stream when no output comes for this long.
  stallMs?: number,
  // Ends the stream when it aborts.
  signal?: AbortSignal,
): AsyncGenerator<Uint8Array> {
  const queue: Buffer[] = [];
  let ended = false;
  let paused = false;
  let status: number | null = null;
  let error: string | null = null;
  let wake: (() => void) | null = null;
  // eslint-disable-next-line prefer-const -- the handlers run after it is set
  let stream: RunnerStream;
  const timer = setTimeout(() => {
    error = "timed out";
    stream.close();
  }, timeoutMs);
  let stallTimer: ReturnType<typeof setTimeout> | null = null;
  const armStall = () => {
    if (stallMs === undefined) return;
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      error = `sent nothing for ${stallMs / 1000} s`;
      stream.close();
    }, stallMs);
  };
  armStall();
  const onAbort = () => {
    error = "stopped";
    stream.close();
  };
  stream = new RunnerStream(
    socketPath,
    { op: "entry", name, input },
    {
      control: (message) => {
        if (message.type === "exit")
          status = exitStatus(message.code, message.signal);
        else if (message.type === "error") error = message.message;
      },
      stdout: (chunk) => {
        if (!paused) armStall();
        queue.push(chunk);
        if (queue.length > 64 && !paused) {
          paused = true;
          stream.pause();
          // A pause is the office's wait, not the runner's.
          if (stallTimer) clearTimeout(stallTimer);
          stallTimer = null;
        }
        wake?.();
      },
      stderr: (chunk) => process.stderr.write(chunk),
      close: () => {
        ended = true;
        clearTimeout(timer);
        if (stallTimer) clearTimeout(stallTimer);
        wake?.();
      },
    },
  );
  if (signal?.aborted) onAbort();
  else signal?.addEventListener("abort", onAbort, { once: true });
  try {
    for (;;) {
      const chunk = queue.shift();
      if (chunk) {
        if (paused && queue.length < 16) {
          paused = false;
          stream.resume();
          armStall();
        }
        yield chunk;
        continue;
      }
      if (ended) break;
      await new Promise<void>((resolve) => (wake = resolve));
      wake = null;
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    if (!ended) stream.close();
    clearTimeout(timer);
    if (stallTimer) clearTimeout(stallTimer);
  }
  if (error !== null || status !== 0)
    throw new Error(
      `agent runner entry ${name} failed: ${error ?? `exit ${status ?? "lost"}`}`,
    );
}

const DIFF_KINDS = new Set([
  "ok",
  "clean",
  "not_repo",
  "git_error",
  "bad_commit",
  "bad_dir",
]);

// How long after its end the guard connection opens again: at first, and at
// most while the runner does not answer.
const GUARD_RETRY_MS = 1_000;
const GUARD_RETRY_MAX_MS = 5_000;
let firstGuardRetryMs = GUARD_RETRY_MS;

// Tests shorten the first wait; null restores the default.
export function setGuardRetryForTests(ms: number | null): void {
  firstGuardRetryMs = ms ?? GUARD_RETRY_MS;
}
// A stop comes from the guard connection and from the exit frame, in any
// order: the ids of the last ones that went out.
const SEEN_STOPS = 200;

// The guard connection of a runner, open while someone watches: the stops of
// its process guard, each once, and whether the runner answers.
class RunnerProcessStops {
  private readonly listeners = new Set<(stop: ProcessStop) => void>();
  private readonly answerListeners = new Set<(answers: boolean) => void>();
  private readonly seen = new Set<string>();
  // The connection now; its stream is null while it is made, since Bun can
  // report a failed connect in there.
  private connection: { stream: RunnerStream | null } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private retryMs = firstGuardRetryMs;
  // The runner predates the guard.
  private unsupported = false;

  constructor(private readonly target: RunnerTarget) {}

  watch(listener: (stop: ProcessStop) => void): () => void {
    return this.add(this.listeners, listener);
  }

  watchAnswers(listener: (answers: boolean) => void): () => void {
    return this.add(this.answerListeners, listener);
  }

  private get watched(): boolean {
    return this.listeners.size > 0 || this.answerListeners.size > 0;
  }

  private add<T>(listeners: Set<T>, listener: T): () => void {
    listeners.add(listener);
    if (!this.connection && !this.timer) this.open();
    return () => {
      listeners.delete(listener);
      if (this.watched) return;
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      // Dropped first: our own end is no end of the runner's.
      const connection = this.connection;
      this.connection = null;
      connection?.stream?.close();
    };
  }

  private tellAnswers(answers: boolean): void {
    for (const listener of [...this.answerListeners]) {
      try {
        listener(answers);
      } catch (error) {
        console.error(
          "[agent-runner] a listener for the runner's answers failed:",
          error,
        );
      }
    }
  }

  // A runner's frame is member data: checked here.
  deliver(value: unknown): void {
    const stop = checkedProcessStop(value);
    if (!stop || this.listeners.size === 0 || this.seen.has(stop.stopId))
      return;
    this.seen.add(stop.stopId);
    if (this.seen.size > SEEN_STOPS)
      this.seen.delete(this.seen.values().next().value!);
    for (const listener of [...this.listeners]) {
      try {
        listener(stop);
      } catch (error) {
        console.error("[process-guard] a stop could not be told:", error);
      }
    }
  }

  private open(): void {
    if (this.unsupported) return;
    const own: { stream: RunnerStream | null } = { stream: null };
    this.connection = own;
    own.stream = new RunnerStream(
      this.target,
      { op: "guard" },
      {
        control: (message) => {
          if (message.type === "guarding") {
            if (this.connection !== own) return;
            this.retryMs = firstGuardRetryMs;
            this.tellAnswers(true);
          } else if (message.type === "process-stop")
            this.deliver(message.stop);
          else if (message.type === "error" && message.code === "bad_request")
            this.unsupported = true;
        },
        stdout: () => {},
        stderr: () => {},
        close: () => {
          if (this.connection !== own) return;
          this.connection = null;
          if (this.unsupported) {
            console.warn(
              "[process-guard] this agent runner has no process guard",
            );
            return;
          }
          this.tellAnswers(false);
          // A listener may have ended the last watch, or opened again.
          if (!this.watched || this.connection || this.timer) return;
          this.timer = setTimeout(() => {
            this.timer = null;
            this.open();
          }, this.retryMs);
          this.timer.unref?.();
          this.retryMs = Math.min(2 * this.retryMs, GUARD_RETRY_MAX_MS);
        },
      },
    );
    // The office does not stay up for it.
    own.stream.socket.unref();
  }
}

export class RunnerAgentHost implements AgentHost {
  readonly kind = "runner" as const;
  readonly fs: AgentFs;
  private readonly processStops: RunnerProcessStops;

  readonly claudeBin: AgentHost["claudeBin"];
  readonly codexLauncher: AgentHost["codexLauncher"];
  readonly openCodeBin: AgentHost["openCodeBin"];
  readonly ptySidecarArgv: AgentHost["ptySidecarArgv"];
  readonly openCodeHelperArgv: AgentHost["openCodeHelperArgv"];

  constructor(
    private readonly socketPath: RunnerTarget,
    private readonly info: RunnerInfo,
    private readonly runtimePath: string,
    // The member this host runs for (server/member-hosts.ts); undefined for
    // the office runner of split mode.
    readonly member?: string,
    // A member's runtime (server/member-runtime.ts); the office runner runs
    // the engines of the code tree.
    runtime?: MemberRuntimePaths,
  ) {
    this.fs = runnerAgentFs(socketPath);
    this.processStops = new RunnerProcessStops(socketPath);
    const engines = runtime
      ? {
          claudeBin: () => runtime.claudeBin,
          codexLauncher: () => runtime.codexLauncher(),
          openCodeBin: (platform?: NodeJS.Platform) =>
            runtime.openCodeBin(platform),
          ptySidecarArgv: () => [...runtime.ptySidecarArgv],
          openCodeHelperArgv: () => [...runtime.openCodeHelperArgv],
        }
      : officeEnginePaths;
    this.claudeBin = engines.claudeBin;
    this.codexLauncher = engines.codexLauncher;
    this.openCodeBin = engines.openCodeBin;
    this.ptySidecarArgv = engines.ptySidecarArgv;
    this.openCodeHelperArgv = engines.openCodeHelperArgv;
  }

  // A member's runner. Every connection checks the listener's uid
  // (SO_PEERCRED on our side) against `uid`; a reply field is never trusted
  // for it. The host refuses an env that is not tagged with `userId`. Its
  // engines are those of <share>/runtime/<the hash the runner reports>; the
  // caller registers the host only when that hash is the installed one.
  static async connectMember(
    socketPath: string,
    opts: {
      userId: string;
      uid: number;
      share: string;
      readPeerUid?: (fd: number) => number | null;
    },
  ): Promise<{
    host: RunnerAgentHost;
    runtimeHash: string | null;
    exit(): Promise<void>;
    watchAnswers(listener: (answers: boolean) => void): () => void;
  }> {
    const target: RunnerTarget = {
      path: socketPath,
      peer: {
        uid: opts.uid,
        read:
          opts.readPeerUid ?? ((fd) => readPeerCredentials(fd)?.uid ?? null),
      },
    };
    const info = await readRunnerInfo(target);
    const runtime = memberRuntimePaths(
      join(opts.share, "runtime", info.bundleHash ?? "none"),
    );
    const env: Record<string, string> = {
      ...info.env,
      // The runtime is the office's: an engine never updates its own copy.
      DISABLE_AUTOUPDATER: "1",
      OPENCODE_DISABLE_AUTOUPDATE: "1",
    };
    // `claude` in the member's terminals and shells is the runtime's.
    env.PATH = pathWithBundledClaude(info.env.PATH ?? "", runtime.claudeBin);
    // The uid is the one the peer check proved, never the runner's word.
    const host = new RunnerAgentHost(
      target,
      { ...info, env, uid: opts.uid },
      runtime.bun,
      opts.userId,
      runtime,
    );
    return {
      host,
      runtimeHash: info.bundleHash,
      exit: () => exitRunner(target),
      watchAnswers: (listener) => host.watchAnswers(listener),
    };
  }

  static async connect(socketPath: RunnerTarget): Promise<RunnerAgentHost> {
    const info = await readRunnerInfo(socketPath);
    // Terminals and agent shells take PATH from the runner's env, as the
    // server's own PATH does at boot.
    if (info.env.PATH)
      info.env.PATH = pathWithBundledClaude(info.env.PATH, CLAUDE_NATIVE_BIN);
    const probe = (await runRunnerEntry(socketPath, "bun-path", {})) as {
      path?: unknown;
    } | null;
    if (typeof probe?.path !== "string" || !probe.path) {
      throw new Error("Agent runner did not report its Bun executable");
    }
    return new RunnerAgentHost(socketPath, info, probe.path);
  }

  get uid(): number {
    return this.info.uid;
  }

  // A member's base env carries the member's tag (server/agent-host.ts), so
  // an env spread from it starts on this host.
  baseEnv(): Record<string, string | undefined> {
    return this.member === undefined
      ? this.info.env
      : tagMemberEnv({ ...this.info.env }, this.member);
  }

  home(): string {
    return this.info.home;
  }

  // The office runner of split mode: AGENT_ROOT. A member's runner: its
  // agent space in the member's home.
  agentRoot(): string {
    return this.member === undefined
      ? AGENT_ROOT
      : join(this.info.home, MEMBER_AGENT_DIR);
  }

  username(): string {
    return this.info.user;
  }

  bunPath(): string {
    return this.runtimePath;
  }

  fsWithin(limitMs: number): AgentFs {
    return runnerAgentFs(this.socketPath, limitMs);
  }

  spawnPipe(argv: string[]): AgentProcess {
    return new RunnerProcess(this.socketPath, argv);
  }

  spawnChild(argv: string[], options: SpawnChildOptions = {}): RunnerChild {
    const refusal = memberEnvRefusal(this.member, options.env);
    // Never started: the public shape of a RunnerChild with nothing queued.
    if (refusal)
      return Object.assign(failedAgentChild(refusal), {
        queuedInputBytes: 0,
        dispose: () => {},
      }) as unknown as RunnerChild;
    return new RunnerChild(
      this.socketPath,
      argv,
      markedEnv(options.env ?? this.info.env),
      options,
      (stop) => this.processStops.deliver(stop),
    );
  }

  run(argv: string[], options: RunOptions = {}): Promise<RunResult> {
    const { output = "pipe", isolate, processCap, cwd, env } = options;
    return collectRun(
      this.spawnChild(argv, {
        ...{ cwd, env, stderr: output === "pipe" ? "pipe" : "ignore" },
        ...(isolate ? { isolate, processCap, probe: true } : {}),
      }),
      output,
      options.timeoutMs,
    );
  }

  watchProcessStops(listener: (stop: ProcessStop) => void): () => void {
    return this.processStops.watch(listener);
  }

  // Tells false when the runner's guard connection ends, and true when a new
  // one is answered. It tells changes from now on: a listener that comes while
  // the runner answers hears nothing until the next change.
  watchAnswers(listener: (answers: boolean) => void): () => void {
    return this.processStops.watchAnswers(listener);
  }

  async isomuxDiff(req: IsomuxDiffRequest): Promise<IsomuxDiffRunResult> {
    const cwd = req.dir ?? req.agentCwd;
    let result: unknown;
    try {
      result = await runRunnerEntry(this.socketPath, "diff", req);
    } catch (error) {
      return { kind: "git_error", cwd, message: (error as Error).message };
    }
    const kind = (result as { kind?: unknown } | null)?.kind;
    if (typeof kind !== "string" || !DIFF_KINDS.has(kind))
      return {
        kind: "git_error",
        cwd,
        message: "the agent runner returned no diff",
      };
    return result as IsomuxDiffRunResult;
  }

  runEntry(name: string, input: unknown, timeoutMs?: number): Promise<unknown> {
    return runRunnerEntry(this.socketPath, name, input, timeoutMs);
  }

  runEntryStream(
    name: string,
    input: unknown,
    body: AsyncIterable<Uint8Array>,
    timeoutMs: number,
  ): Promise<unknown> {
    return runRunnerEntry(this.socketPath, name, input, timeoutMs, body);
  }

  runEntryOut(
    name: string,
    input: unknown,
    timeoutMs: number,
    stallMs?: number,
  ): AsyncIterable<Uint8Array> {
    return runRunnerEntryOut(this.socketPath, name, input, timeoutMs, stallMs);
  }
}
