// The agent runner (internal-docs/os-user-split-design.md, section 2.3). It
// runs as the agent user, listens on a Unix socket, and accepts connections
// from the server uid only. Each connection carries one operation: start a
// process, run a fixed entry from server/agent-runner/entries/, or report this
// user's identity and environment. It never runs a shell of its own.
//
//   bun server/agent-runner/runner.ts --socket <path> --server-uid <uid>
//     [--socket-mode <octal>]
//
// A member runner runs from its bundle (member-main.ts), which passes the
// bundle's path and hash.

import { spawn, type ChildProcess } from "child_process";
import { chmodSync, constants, existsSync, lstatSync, unlinkSync } from "fs";
import {
  access,
  chmod,
  mkdir,
  open as openFile,
  realpath,
  rename,
  rm,
  stat as statFile,
  writeFile,
} from "fs/promises";
import { homedir, userInfo } from "os";
import { isAbsolute, join } from "path";
import type { Readable } from "stream";
import {
  isolatedSpawnArgv,
  ISOLATION_SETUP_FAILED,
  signalIsolated,
  readIsolationStatus,
  statusHasExitCode,
} from "../process-isolation.ts";
import {
  readPeerCredentials,
  socketFileDescriptor,
} from "../unix-socket-server.ts";
import {
  prepareResume,
  type SessionFilesPrepare,
} from "../engine-session-store.ts";
import { claudeTranscriptRestoredCostUSD } from "../claude-cost-state.ts";
import { writeFileAtomic } from "./atomic-write.ts";
import { createGuardHost, type GuardHost } from "../process-guard-host.ts";
import { dropOwnProcessMarker } from "../process-guard.ts";
import type { ProcTable } from "../proc-table.ts";
import { agentOomStampSweep } from "../oom-stamp.ts";
import {
  applyClaudeKeyMove,
  type ClaudeKeyStep,
} from "../backends/claude/engine-env.ts";
import {
  createFrameDecoder,
  encodeData,
  encodeJson,
  FRAME_JSON,
  FRAME_STDERR,
  FRAME_STDIN,
  FRAME_STDOUT,
  RUNNER_KILL_GRACE_MS,
  RUNNER_READ_MAX,
  type ClientControl,
  type Frame,
  type FsRequest,
  type CostStateRead,
  type RunnerControl,
  type RunnerRequest,
} from "./frames.ts";

// The restored-cost read of a spawn: an absolute path and a session id.
function isCostStateRead(value: unknown): value is CostStateRead {
  const c = value as Partial<CostStateRead> | null;
  return (
    typeof c === "object" &&
    c !== null &&
    typeof c.path === "string" &&
    isAbsolute(c.path) &&
    typeof c.sessionId === "string" &&
    c.sessionId !== ""
  );
}

// The Claude key step of a spawn (server/backends/claude/engine-env.ts): the
// runner writes files at envFile and vertexKeyFile as its user, so the paths
// must be absolute.
function isClaudeKeyStep(value: unknown): value is ClaudeKeyStep {
  const c = value as Partial<ClaudeKeyStep> | null;
  const path = (p: unknown) =>
    p === undefined || (typeof p === "string" && isAbsolute(p));
  return (
    typeof c === "object" &&
    c !== null &&
    path(c.envFile) &&
    path(c.vertexKeyFile)
  );
}

// The prepare of a spawn (server/engine-session-store.ts): absolute paths;
// entries relative, with no "..".
function isSessionFilesPrepare(value: unknown): value is SessionFilesPrepare {
  const p = value as Partial<SessionFilesPrepare> | null;
  return (
    typeof p === "object" &&
    p !== null &&
    typeof p.root === "string" &&
    isAbsolute(p.root) &&
    (p.store === null ||
      (typeof p.store === "string" && isAbsolute(p.store))) &&
    Array.isArray(p.entries) &&
    p.entries.every(
      (entry) =>
        typeof entry === "string" &&
        entry !== "" &&
        !isAbsolute(entry) &&
        !entry.split("/").includes(".."),
    )
  );
}

// The fixed entries. Each one reads one JSON value on stdin and writes one on
// stdout.
export const ENTRY_NAMES = new Set([
  "attachment-copy",
  "backup-files",
  "backup-list",
  "diff",
  "bun-path",
  "diagnose",
  "codex-hook-config",
  "codex-trust-hash",
  "empty-folder",
  "files-in",
  "files-place",
  "files-undo",
  "files-done",
  "files-out",
  "files-remove",
  "file-read",
  "file-write",
  "home-files",
  "home-list",
  "claude-cwd-move",
  "engine-session-keep",
  "engine-session-prepare",
  "folder-files",
  "opencode-inspect",
  "project-skills",
  "project-skill",
  "marked-process-end",
  "process-session-end",
  "session-move",
  "skill-catalog",
  "skill-folder",
  "tree-in",
  "tree-place",
  "url-probe",
  "user-skills",
  "user-skill",
]);
const ENTRY_DIR = join(import.meta.dir, "entries");

export { RUNNER_READ_MAX };
let readMax = RUNNER_READ_MAX;

// Pause a child's output while this much is queued for the server.
const HIGH_WATER_BYTES = 4 * 1024 * 1024;

export interface RunnerOptions {
  socketPath: string;
  serverUid: number;
  // Default 0660: the server user reaches the split runner through its
  // group. A member runner uses 0666 in its 0711 directory; the peer check
  // refuses every uid but the server's.
  socketMode?: number;
  // The runner's bundle (member-main.ts): entries start as
  // [bun, bundle, "entry", name], and info reports bundleHash. Absent: the
  // .ts entries of the code tree.
  bundle?: { path: string; hash: string };
  readPeerUid?: (fd: number) => number | null;
  killGraceMs?: number;
  // How often an exit checks whether the groups it signalled are gone
  // (default 50 ms).
  groupPollMs?: number;
  // Tests: the readText bound in place of RUNNER_READ_MAX.
  readMax?: number;
  // Each full read of the process table; runnerMain sets the OOM stamp here
  // (server/oom-stamp.ts).
  onTable?: (table: ProcTable) => void;
  // Called after an "exit" op has closed the listener; default exits 0.
  onExit?: () => void;
}

interface Connection {
  decode: (chunk: Uint8Array) => Frame[];
  queued: Buffer[];
  queuedBytes: number;
  ended: boolean;
  drainWaiters: (() => void)[];
  started: boolean;
  stdinQueue: Buffer[];
  stdinBlocked: boolean;
  stdinEnd: boolean;
  child: ChildProcess | null;
  // The process group of the spawned process (its pid). It stays set after
  // the leader exits: a descendant can keep the group alive.
  group: number | null;
  // The child is the outer bwrap of a PID namespace (process-isolation.ts).
  isolated: boolean;
  groupStopped: boolean;
  // A "guard" connection: ends its reports.
  unlisten: (() => void) | null;
  // The bytes of a writeText, until stdin-end.
  pendingWrite: {
    request: FsRequest & { call: "writeText" };
    chunks: Buffer[];
  } | null;
}

type RunnerSocket = Bun.Socket<Connection>;

function send(socket: RunnerSocket, frames: Buffer[]): void {
  const data = socket.data;
  if (data.ended) return;
  for (const frame of frames) {
    data.queued.push(frame);
    data.queuedBytes += frame.length;
  }
  flush(socket);
}

function flush(socket: RunnerSocket): void {
  const data = socket.data;
  while (data.queued.length > 0) {
    const head = data.queued[0];
    const written = socket.write(head);
    if (written <= 0) return;
    data.queuedBytes -= written;
    if (written < head.length) {
      data.queued[0] = head.subarray(written);
      return;
    }
    data.queued.shift();
  }
  const waiters = data.drainWaiters.splice(0);
  for (const waiter of waiters) waiter();
}

function finish(socket: RunnerSocket, message: RunnerControl): void {
  send(socket, [encodeJson(message)]);
  socket.data.ended = true;
  // Input can still be in flight when the child exits. Close only our write
  // side after the exit report drains; keep reading and dropping late input
  // until the peer closes. A full close here can turn that input into EPIPE
  // and make the client lose the exit report.
  // Bun 1.4.2 strace (2026-10-11): shutdown() is SHUT_WR; true is SHUT_RD.
  if (socket.data.queued.length === 0) socket.shutdown();
  else socket.data.drainWaiters.push(() => socket.shutdown());
}

function fail(socket: RunnerSocket, code: string, message: string): void {
  finish(socket, { type: "error", code, message });
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((v) => typeof v === "string")
  );
}

// False when the group has no process left (or cannot be signalled).
function signalGroup(group: number | null, signal: NodeJS.Signals): boolean {
  if (group === null) return false;
  try {
    process.kill(-group, signal);
    return true;
  } catch {
    return false;
  }
}

function startChild(
  socket: RunnerSocket,
  argv: string[],
  options: {
    cwd?: string;
    env: Record<string, string | undefined>;
    stderr: "pipe" | "ignore";
    input?: Buffer;
    // Keep stdin open after the input: the client's stdin frames follow.
    stream?: boolean;
    isolate?: boolean;
    processCap?: number;
    guard: GuardHost;
    // Extra fields of the "spawned" message.
    spawned?: { restoredCostUSD: number | null };
  },
): void {
  let child: ChildProcess;
  const isolate = options.isolate === true;
  const spawnArgv = isolate
    ? isolatedSpawnArgv(argv, {
        ...{ dieWithParent: true, statusFd: 3 },
        ...{ env: options.env, processCap: options.processCap },
      })
    : argv;
  try {
    // detached: the child leads its own process group, so the runner can stop
    // everything it started when the server goes away.
    child = spawn(spawnArgv[0], spawnArgv.slice(1), {
      cwd: options.cwd,
      env: options.env,
      detached: true,
      stdio: isolate
        ? ["pipe", "pipe", options.stderr, "pipe"]
        : ["pipe", "pipe", options.stderr],
    });
  } catch (error) {
    fail(socket, "spawn_failed", (error as Error).message);
    return;
  }
  const { guard, processCap } = options;
  guard.watch(child, options.env, { isolated: isolate, cap: processCap });
  socket.data.child = child;
  socket.data.group = child.pid ?? null;
  // Before any stdin frame can reach the pipe.
  if (options.stream && options.input !== undefined)
    child.stdin?.write(options.input);
  socket.data.isolated = isolate;
  // bwrap's JSON status: without an exit-code line, an outer bwrap that
  // exited on its own failed its setup and never ran the command.
  const status = readIsolationStatus(
    isolate ? (child.stdio[3] as Readable | null) : null,
  );
  child.once("error", (error: NodeJS.ErrnoException) => {
    if (child.pid === undefined)
      fail(socket, error.code ?? "spawn_failed", error.message);
  });
  child.once("spawn", () => {
    send(socket, [
      encodeJson({ type: "spawned", pid: child.pid!, ...options.spawned }),
    ]);
    if (options.input !== undefined && !options.stream)
      child.stdin?.end(options.input);
  });
  child.stdin?.on("error", () => {});
  const forward = (stream: NodeJS.ReadableStream | null, type: number) => {
    stream?.on("data", (chunk: Buffer) => {
      send(socket, encodeData(type as typeof FRAME_STDOUT, chunk));
      if (socket.data.queuedBytes > HIGH_WATER_BYTES) {
        stream.pause();
        socket.data.drainWaiters.push(() => stream.resume());
      }
    });
  };
  forward(child.stdout, FRAME_STDOUT);
  forward(child.stderr, FRAME_STDERR);
  child.once("close", (code, signal) => {
    socket.data.child = null;
    const stop = guard.stopOf(options.env);
    const exit = {
      ...{ type: "exit" as const, code, signal },
      ...(stop ? { processStop: stop } : {}),
    };
    if (!isolate || signal !== null) {
      finish(socket, exit);
      return;
    }
    // Only the bwrap processes hold the status fd, and they end with the
    // outer bwrap, so the stream ends.
    void status.then((text) => {
      if (statusHasExitCode(text)) finish(socket, exit);
      else
        fail(
          socket,
          ISOLATION_SETUP_FAILED,
          `bwrap could not set up the PID namespace (exit ${code})`,
        );
    });
  });
}

function validMode(mode: unknown): mode is number {
  return (
    Number.isInteger(mode) &&
    (mode as number) >= 0 &&
    (mode as number) <= 0o7777
  );
}

function tooBig(path: string, max: number): NodeJS.ErrnoException {
  return Object.assign(new Error(`${path} is larger than ${max} bytes`), {
    code: "EFBIG",
  });
}

// At most max bytes, read from the fd: the file can grow after the fstat,
// so one byte more than the bound is read and refused. The open does not
// block on a FIFO. regular: refuse what is not a regular file (readBytes).
async function readBounded(
  path: string,
  max: number,
  regular: boolean,
): Promise<Buffer> {
  const file = await openFile(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stats = await file.stat();
    if (regular && !stats.isFile())
      throw Object.assign(new Error(`${path} is not a regular file`), {
        code: "EINVAL",
      });
    if (stats.size > max) throw tooBig(path, max);
    const chunks: Buffer[] = [];
    let total = 0;
    for (;;) {
      const want = Math.min(1024 * 1024, max + 1 - total);
      const buffer = Buffer.alloc(want);
      const { bytesRead } = await file.read(buffer, 0, want, null);
      if (bytesRead === 0) break;
      chunks.push(buffer.subarray(0, bytesRead));
      total += bytesRead;
      if (total > max) throw tooBig(path, max);
    }
    return Buffer.concat(chunks, total);
  } finally {
    await file.close();
  }
}

async function runFs(
  socket: RunnerSocket,
  request: FsRequest,
  data?: Buffer,
): Promise<void> {
  try {
    switch (request.call) {
      case "readText":
        send(
          socket,
          encodeData(
            FRAME_STDOUT,
            await readBounded(request.path, readMax, false),
          ),
        );
        finish(socket, { type: "fs" });
        return;
      case "readBytes":
        send(
          socket,
          encodeData(
            FRAME_STDOUT,
            await readBounded(
              request.path,
              Math.min(request.max, readMax),
              true,
            ),
          ),
        );
        finish(socket, { type: "fs" });
        return;
      case "stat": {
        const stats = await statFile(request.path);
        finish(socket, {
          type: "fs",
          stat: {
            type: stats.isFile()
              ? "file"
              : stats.isDirectory()
                ? "dir"
                : "other",
            size: stats.size,
            mtimeMs: stats.mtimeMs,
            ino: stats.ino,
          },
        });
        return;
      }
      case "writeText":
        if (request.atomic === true && request.exclusive !== true)
          await writeFileAtomic(
            request.path,
            data ?? Buffer.alloc(0),
            request.mode,
          );
        else
          await writeFile(request.path, data ?? Buffer.alloc(0), {
            mode: request.mode,
            flag: request.exclusive ? "wx" : "w",
          });
        break;
      case "mkdir":
        await mkdir(request.path, { recursive: true, mode: request.mode });
        break;
      case "rm":
        await rm(request.path, {
          force: true,
          recursive: request.recursive === true,
        });
        break;
      case "exists":
        finish(socket, { type: "fs", value: existsSync(request.path) });
        return;
      case "chmod":
        await chmod(request.path, request.mode);
        break;
      case "rename":
        // Never onto an existing entry: a rename replaces an empty folder
        // or a file without a word.
        try {
          lstatSync(request.to);
          throw Object.assign(new Error(`${request.to} exists`), {
            code: "EEXIST",
          });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        await rename(request.path, request.to);
        break;
      case "enter":
        await access(request.path, constants.X_OK);
        break;
      case "realpath":
        send(
          socket,
          encodeData(FRAME_STDOUT, Buffer.from(await realpath(request.path))),
        );
        break;
      case "realpaths": {
        const real = await Promise.all(
          request.paths.map((path) => realpath(path).catch(() => null)),
        );
        send(
          socket,
          encodeData(FRAME_STDOUT, Buffer.from(JSON.stringify(real))),
        );
        break;
      }
    }
    finish(socket, { type: "fs" });
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    fail(socket, err.code ?? "fs_failed", err.message);
  }
}

function handleFs(socket: RunnerSocket, request: FsRequest): void {
  const needsMode =
    request.call === "writeText" ||
    request.call === "mkdir" ||
    request.call === "chmod";
  if (
    typeof request.path !== "string" ||
    !request.path.startsWith("/") ||
    ![
      "readText",
      "readBytes",
      "stat",
      "writeText",
      "mkdir",
      "rm",
      "exists",
      "chmod",
      "enter",
      "realpath",
      "realpaths",
      "rename",
    ].includes(request.call) ||
    (request.call === "rename" &&
      (typeof request.to !== "string" ||
        !request.to.startsWith("/") ||
        request.to.split("/").includes("..") ||
        request.path.split("/").includes(".."))) ||
    (request.call === "realpaths" &&
      !(
        Array.isArray(request.paths) &&
        request.paths.every(
          (path) => typeof path === "string" && path.startsWith("/"),
        )
      )) ||
    (needsMode && !validMode((request as { mode?: unknown }).mode)) ||
    (request.call === "readBytes" &&
      !(Number.isSafeInteger(request.max) && request.max >= 0)) ||
    (request.call === "rm" &&
      request.recursive !== undefined &&
      typeof request.recursive !== "boolean")
  ) {
    fail(socket, "bad_request", "fs needs a call, an absolute path and a mode");
    return;
  }
  if (request.call === "writeText") {
    socket.data.pendingWrite = { request, chunks: [] };
    return;
  }
  void runFs(socket, request);
}

function handleRequest(
  socket: RunnerSocket,
  request: RunnerRequest,
  options: RunnerOptions & { guard: GuardHost },
  exit: () => void,
): void {
  const { guard } = options;
  if (request.op === "guard") {
    // Before listen, which reports the held stops at once: the first answer.
    send(socket, [encodeJson({ type: "guarding" })]);
    // Open until the office closes it (socket close).
    socket.data.unlisten = guard.listen((stop) =>
      send(socket, [encodeJson({ type: "process-stop", stop })]),
    );
    return;
  }
  if (request.op === "exit") {
    send(socket, [encodeJson({ type: "exiting" })]);
    socket.data.ended = true;
    socket.data.drainWaiters.push(() => socket.end());
    flush(socket);
    exit();
    return;
  }
  if (request.op === "info") {
    const user = userInfo();
    finish(socket, {
      type: "info",
      uid: user.uid,
      gid: user.gid,
      user: user.username,
      home: homedir(),
      env: Object.fromEntries(
        Object.entries(process.env).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      ),
      bundleHash: options.bundle?.hash ?? null,
    });
    return;
  }
  if (request.op === "spawn") {
    const {
      argv,
      cwd,
      env,
      fullEnv,
      stderr,
      isolate,
      processCap,
      prepare,
      costState,
      claudeKeys,
    } = request;
    if (
      !Array.isArray(argv) ||
      argv.length === 0 ||
      !argv.every((part) => typeof part === "string") ||
      !argv[0] ||
      (cwd !== undefined && typeof cwd !== "string") ||
      (env !== undefined && !isStringRecord(env)) ||
      (fullEnv !== undefined && !isStringRecord(fullEnv)) ||
      (isolate !== undefined && typeof isolate !== "boolean") ||
      (processCap !== undefined &&
        !(Number.isSafeInteger(processCap) && processCap > 0)) ||
      (prepare !== undefined && !isSessionFilesPrepare(prepare)) ||
      (costState !== undefined && !isCostStateRead(costState)) ||
      (claudeKeys !== undefined && !isClaudeKeyStep(claudeKeys))
    ) {
      fail(socket, "bad_request", "spawn needs argv, and string cwd and env");
      return;
    }
    // A resumed engine session: its files back from the store and touched,
    // as this runner's user, before the engine starts.
    if (prepare) prepareResume(prepare);
    // A resumed Claude CLI: the cost it restores, read after the step (the
    // transcript may have come back from the store), as this runner's user.
    // Sent with "spawned", before any output of the child.
    const restored = costState
      ? {
          restoredCostUSD: claudeTranscriptRestoredCostUSD(
            costState.path,
            costState.sessionId,
          ),
        }
      : undefined;
    // A Claude CLI: the key step, as this runner's user (it writes the env
    // file).
    let childEnv: Record<string, string | undefined> = fullEnv ?? {
      ...process.env,
      ...env,
    };
    if (claudeKeys) {
      try {
        childEnv = applyClaudeKeyMove(childEnv, claudeKeys);
      } catch (err) {
        fail(socket, "claude_keys_failed", (err as Error).message);
        return;
      }
    }
    startChild(socket, argv, {
      cwd,
      env: childEnv,
      stderr: stderr === "pipe" ? "pipe" : "ignore",
      ...{ isolate, processCap, guard },
      spawned: restored,
    });
    return;
  }
  if (request.op === "fs") {
    handleFs(socket, request);
    return;
  }
  if (request.op === "entry") {
    if (typeof request.name !== "string" || !ENTRY_NAMES.has(request.name)) {
      fail(socket, "unknown_entry", "no such entry");
      return;
    }
    const bundle = options.bundle;
    startChild(
      socket,
      bundle
        ? [process.execPath, bundle.path, "entry", request.name]
        : [process.execPath, join(ENTRY_DIR, `${request.name}.ts`)],
      request.stream === true
        ? {
            ...{ env: process.env, guard },
            stderr: "pipe",
            input: Buffer.from(`${JSON.stringify(request.input ?? null)}\n`),
            stream: true,
          }
        : {
            ...{ env: process.env, guard },
            stderr: "pipe",
            input: Buffer.from(JSON.stringify(request.input ?? null)),
          },
    );
    return;
  }
  fail(socket, "bad_request", "unknown operation");
}

function handleFrame(
  socket: RunnerSocket,
  frame: Frame,
  options: RunnerOptions & { guard: GuardHost },
  exit: () => void,
): void {
  const data = socket.data;
  if (!data.started) {
    data.started = true;
    if (frame.type !== FRAME_JSON) {
      fail(socket, "bad_request", "the first frame must be a request");
      return;
    }
    let request: RunnerRequest;
    try {
      request = JSON.parse(frame.payload.toString("utf8")) as RunnerRequest;
    } catch {
      fail(socket, "bad_request", "the request is not JSON");
      return;
    }
    handleRequest(socket, request, options, exit);
    return;
  }
  const pendingWrite = data.pendingWrite;
  if (pendingWrite) {
    if (frame.type === FRAME_STDIN) {
      pendingWrite.chunks.push(frame.payload);
      // The bytes are taken: the client's stdin window must not stop them.
      send(socket, [
        encodeJson({ type: "stdin-ack", bytes: frame.payload.length }),
      ]);
    } else if (frame.type === FRAME_JSON) {
      let control: ClientControl | null = null;
      try {
        control = JSON.parse(frame.payload.toString("utf8")) as ClientControl;
      } catch {}
      if (control?.type === "stdin-end") {
        data.pendingWrite = null;
        void runFs(
          socket,
          pendingWrite.request,
          Buffer.concat(pendingWrite.chunks),
        );
      }
    }
    return;
  }
  const child = data.child;
  if (!child) return;
  if (frame.type === FRAME_STDIN) {
    data.stdinQueue.push(frame.payload);
    pumpStdin(socket, child);
    return;
  }
  if (frame.type !== FRAME_JSON) return;
  let control: ClientControl;
  try {
    control = JSON.parse(frame.payload.toString("utf8")) as ClientControl;
  } catch {
    return;
  }
  if (control.type === "stdin-end") {
    data.stdinEnd = true;
    pumpStdin(socket, child);
  } else if (control.type === "signal" && typeof control.signal === "string") {
    if (data.isolated && data.group !== null)
      signalIsolated(
        data.group,
        control.signal,
        control.scope === "child" ? "command" : "namespace",
      );
    else signalGroup(data.group, control.signal);
  }
}

// Input for the child. The socket is never paused for it, so a signal behind
// a full pipe still arrives; the server sends at most STDIN_WINDOW_BYTES that
// the runner has not acknowledged, which bounds this queue. Each chunk is
// acknowledged once it is in the pipe, and stdin-end closes the pipe only
// after the queue is empty.
function pumpStdin(socket: RunnerSocket, child: ChildProcess): void {
  const data = socket.data;
  const stdin = child.stdin;
  if (!stdin) return;
  while (!data.stdinBlocked && data.stdinQueue.length > 0) {
    const chunk = data.stdinQueue.shift()!;
    const room = stdin.write(chunk, (error) => {
      // A failed pipe write consumed no input. Do not release more of the
      // client's window while the child is closing.
      if (!error)
        send(socket, [encodeJson({ type: "stdin-ack", bytes: chunk.length })]);
    });
    if (!room) {
      data.stdinBlocked = true;
      stdin.once("drain", () => {
        data.stdinBlocked = false;
        pumpStdin(socket, child);
      });
    }
  }
  if (data.stdinEnd && !data.stdinBlocked && data.stdinQueue.length === 0) {
    data.stdinEnd = false;
    stdin.end();
  }
}

// Is any process of `group` still there? Only ESRCH says it is gone: any
// other answer (EPERM) is a process that still runs.
function groupAlive(group: number): boolean {
  try {
    process.kill(-group, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

// The end of an operation ends its process group, also when the leader has
// already exited: its exit says nothing about the rest of the group. A group
// that got the signal goes in `signalled`, which the exit waits on.
function stopGroup(
  data: Connection,
  graceMs: number,
  signalled: Set<number>,
): void {
  if (data.groupStopped) return;
  data.groupStopped = true;
  const group = data.group;
  const sent =
    data.isolated && group !== null
      ? signalIsolated(group, "SIGTERM", "namespace")
      : signalGroup(group, "SIGTERM");
  if (!sent || group === null) return;
  // The groups of earlier operations that are gone, so the set stays small.
  for (const old of signalled) if (!groupAlive(old)) signalled.delete(old);
  signalled.add(group);
  const timer = setTimeout(() => signalGroup(group, "SIGKILL"), graceMs);
  timer.unref?.();
}

export function startRunner(options: RunnerOptions): { stop(): void } {
  const readPeerUid =
    options.readPeerUid ?? ((fd) => readPeerCredentials(fd)?.uid ?? null);
  const graceMs = options.killGraceMs ?? RUNNER_KILL_GRACE_MS;
  const pollMs = options.groupPollMs ?? 50;
  readMax = options.readMax ?? RUNNER_READ_MAX;
  const open = new Set<RunnerSocket>();
  // The guard of the sessions this runner starts (server/process-guard.ts).
  const guard = createGuardHost();
  const stopGuard = guard.start({ onTable: options.onTable });
  // Every group this runner sent SIGTERM to (also through a connection that
  // closed before the exit), until a check sees it gone.
  const signalled = new Set<number>();
  let exiting = false;
  // Stop accepting, end every process group this runner started (SIGTERM,
  // SIGKILL after the grace), then exit as soon as every group it signalled
  // is gone, at the latest a moment after the grace: no process of the old
  // runtime outlives it. The "exiting" answer still drains on its
  // connection.
  const exit = () => {
    if (exiting) return;
    exiting = true;
    listener.stop(false);
    for (const socket of open) stopGroup(socket.data, graceMs, signalled);
    const done = options.onExit ?? (() => process.exit(0));
    const deadline = performance.now() + graceMs + 100;
    const check = () => {
      for (const group of signalled)
        if (!groupAlive(group)) signalled.delete(group);
      if (signalled.size === 0 || performance.now() >= deadline) done();
      else setTimeout(check, pollMs);
    };
    setTimeout(check, 0);
  };
  if (existsSync(options.socketPath)) {
    if (!lstatSync(options.socketPath).isSocket())
      throw new Error(`${options.socketPath} exists and is not a socket`);
    unlinkSync(options.socketPath);
  }
  const listener = Bun.listen<Connection>({
    unix: options.socketPath,
    allowHalfOpen: true,
    socket: {
      open(socket) {
        socket.data = {
          decode: createFrameDecoder(),
          queued: [],
          queuedBytes: 0,
          ended: false,
          drainWaiters: [],
          started: false,
          stdinQueue: [],
          stdinBlocked: false,
          stdinEnd: false,
          child: null,
          group: null,
          isolated: false,
          groupStopped: false,
          unlisten: null,
          pendingWrite: null,
        };
        open.add(socket);
        const fd = socketFileDescriptor(socket);
        const uid = fd === null ? null : readPeerUid(fd);
        if (uid !== options.serverUid) {
          socket.data.ended = true;
          // Bun 1.3.11 drops a close made inside open(); the client would
          // wait forever.
          setTimeout(() => socket.terminate(), 0);
        }
      },
      data(socket, chunk) {
        if (socket.data.ended && !socket.data.child) return;
        let frames: Frame[];
        try {
          frames = socket.data.decode(chunk);
        } catch {
          stopGroup(socket.data, graceMs, signalled);
          socket.data.ended = true;
          socket.terminate();
          return;
        }
        for (const frame of frames)
          handleFrame(socket, frame, { ...options, guard }, exit);
      },
      drain(socket) {
        flush(socket);
      },
      close(socket) {
        open.delete(socket);
        socket.data.unlisten?.();
        socket.data.ended = true;
        stopGroup(socket.data, graceMs, signalled);
      },
      error(socket) {
        open.delete(socket);
        socket.data.unlisten?.();
        socket.data.ended = true;
        stopGroup(socket.data, graceMs, signalled);
      },
    },
  });
  // Group access lets the server user connect; the peer check refuses every
  // other uid in that group.
  chmodSync(options.socketPath, options.socketMode ?? 0o660);
  return {
    stop() {
      stopGuard();
      listener.stop(true);
    },
  };
}

export function parseRunnerArgs(argv: string[]): RunnerOptions {
  const value = (flag: string): string => {
    const at = argv.indexOf(flag);
    const found = at >= 0 ? argv[at + 1] : undefined;
    if (!found) throw new Error(`missing ${flag}`);
    return found;
  };
  const uidText = value("--server-uid");
  if (!/^\d+$/.test(uidText)) throw new Error("--server-uid must be a uid");
  const options: RunnerOptions = {
    socketPath: value("--socket"),
    serverUid: Number(uidText),
  };
  if (argv.includes("--socket-mode")) {
    const modeText = value("--socket-mode");
    if (!/^0?[0-7]{3}$/.test(modeText))
      throw new Error("--socket-mode must be an octal mode");
    options.socketMode = parseInt(modeText, 8);
  }
  return options;
}

export function runnerMain(
  argv: string[],
  bundle?: { path: string; hash: string },
): void {
  dropOwnProcessMarker();
  const options = { ...parseRunnerArgs(argv), bundle };
  if (options.serverUid === process.getuid?.()) {
    console.error(
      "[agent-runner] the server uid is this process's own uid; refusing to start.",
    );
    process.exit(1);
  }
  startRunner({
    ...options,
    // The office's sweep does not reach what this runner starts.
    onTable: agentOomStampSweep({ self: "the agent runner" }),
  });
  console.log(`[agent-runner] listening on ${options.socketPath}`);
}

if (import.meta.main) runnerMain(process.argv.slice(2));
