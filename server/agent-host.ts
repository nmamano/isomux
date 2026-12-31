// Where the office starts agent-side work (internal-docs/os-user-split-design.md,
// sections 1 and 2.3). LocalAgentHost is the single-user code path: it spawns
// in this process, as this process's user. In split mode the server installs a
// RunnerAgentHost (server/agent-runner/client.ts), which asks the agent runner
// to do the same work as the agent user.

import type { SessionFilesPrepare } from "./engine-session-store.ts";
import type { CostStateRead } from "./agent-runner/frames.ts";
import type { ClaudeKeyStep } from "./backends/claude/engine-env.ts";
import { spawn } from "child_process";
import { createHash } from "crypto";
import { EventEmitter } from "events";
import { constants, existsSync } from "fs";
import {
  access,
  chmod,
  mkdir,
  open,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "fs/promises";
import { constants as osConstants, homedir, userInfo } from "os";
import { Readable, Writable } from "stream";
import { officeEnginePaths } from "./engine-binaries.ts";
import { writeFileAtomic } from "./agent-runner/atomic-write.ts";
import { AGENT_ROOT } from "./split/roots.ts";
import { STATE_ROOT } from "./config.ts";
import {
  isolatedSpawnArgv,
  ISOLATION_SETUP_FAILED,
  signalIsolated,
  readIsolationStatus,
  statusHasExitCode,
} from "./process-isolation.ts";
import {
  runIsomuxDiff,
  type IsomuxDiffRequest,
  type IsomuxDiffRunResult,
} from "./isomux-diff.ts";
import {
  withProcessMarker,
  type ProcessMarker,
  type ProcessStop,
} from "./process-guard.ts";
import { createGuardHost } from "./process-guard-host.ts";
import { registerTestStateProbe } from "./test-state-probes.ts";

// The env tag (internal-docs/member-os-user-design.md, slice 1a). An env
// built for an isolated member carries MEMBER_ENV = that member's user id, as
// an enumerable symbol: a spread keeps it, a spawn and JSON drop it. A member
// host refuses an env that is not tagged with its member, and an office host
// refuses any tagged env, with an error whose code is MEMBER_ENV_REFUSED: a
// spawnChild emits it as "error" (as a failed spawn), the rest reject. A net,
// not the proof.
export const MEMBER_ENV: unique symbol = Symbol("isomux.member-env");
export const MEMBER_ENV_REFUSED = "MEMBER_ENV_REFUSED";

export function tagMemberEnv<T extends object>(env: T, userId: string): T {
  (env as Record<symbol, unknown>)[MEMBER_ENV] = userId;
  return env;
}

// The member whose tag `env` carries, else undefined.
export function memberEnvOwner(env: object | undefined): string | undefined {
  const owner = env ? (env as Record<symbol, unknown>)[MEMBER_ENV] : undefined;
  return typeof owner === "string" ? owner : undefined;
}

// Null when a host whose member is `member` (undefined: an office host) may
// start a process with `env`; else the refusal. No env: the host's own base
// env, always allowed.
export function memberEnvRefusal(
  member: string | undefined,
  env: object | undefined,
): NodeJS.ErrnoException | null {
  if (env === undefined) return null;
  const owner = memberEnvOwner(env);
  if (owner === member) return null;
  return Object.assign(
    new Error(
      member === undefined
        ? "an isolated member's environment cannot start a process as the office user"
        : "this environment was not built for the member whose OS user runs it",
    ),
    { code: MEMBER_ENV_REFUSED },
  );
}

// A child that never started: "error" with `error`, on the next tick, as a
// failed spawn reports it. No "exit" or "close" follows.
export function failedAgentChild(error: Error): AgentChild {
  const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
  const stdin = new Writable({
    write: (_chunk, _encoding, done) => done(),
  });
  const stdout = new Readable({ read() {} });
  stdout.push(null);
  Object.assign(child, {
    pid: undefined,
    stdin,
    stdout,
    stderr: null,
    killed: false,
    exitCode: null,
    signalCode: null,
    kill: () => false,
    signalGroup: () => {},
  });
  setTimeout(() => child.emit("error", error), 0);
  return child as unknown as AgentChild;
}

// A process that never started: no output, exit status 127.
export function failedAgentProcess(): AgentProcess {
  return {
    pid: undefined,
    stdin: { write: () => 0, end: () => undefined },
    stdout: new ReadableStream({ start: (c) => c.close() }),
    exited: Promise.resolve(127),
    kill: () => {},
  };
}

// The part of a child process that callers use. A Bun Subprocess satisfies it.
export interface AgentProcess {
  readonly pid: number | undefined;
  readonly stdin: {
    write(data: string | Uint8Array): unknown;
    end(): unknown;
  };
  readonly stdout: ReadableStream<Uint8Array>;
  readonly exited: Promise<number>;
  kill(signal?: NodeJS.Signals): void;
}

// A long-lived child with Node streams, shaped like the part of a Node
// ChildProcess that the Claude SDK and the Codex client use. Events: "spawn",
// "exit" (code, signal), "close" (code, signal) after the output ends, and
// "error" (an Error with the errno name in code when the start failed).
export interface AgentChild extends EventEmitter {
  readonly pid: number | undefined;
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable | null;
  readonly killed: boolean;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  kill(signal?: NodeJS.Signals): boolean;
  // Signal the child's whole process group: the child leads its own group.
  signalGroup(signal: NodeJS.Signals): void;
}

export interface SpawnChildOptions {
  cwd?: string;
  // The whole environment of the child; a missing key is not set. Default:
  // the host's base environment.
  env?: Record<string, string | undefined>;
  stderr?: "pipe" | "ignore";
  // Run argv in its own PID namespace (server/process-isolation.ts). The
  // caller decides; the host only applies it.
  isolate?: boolean;
  // With isolate: the kernel limit of the session's tasks (taskCap).
  processCap?: number;
  // The isolation probe: a failed setup starts no other probe.
  probe?: boolean;
  // A runner host runs it (prepareResume, server/engine-session-store.ts)
  // as its user before it spawns argv. The local host never gets one: its
  // caller runs the step in process.
  prepare?: SessionFilesPrepare;
  // A runner host reads the cost a resumed Claude CLI restores from this
  // transcript after the prepare, and calls onRestoredCost with it before
  // any output of the child (server/agent-runner/frames.ts). A throw from
  // onRestoredCost kills the child and fails its start; none of its output
  // goes on (RunnerChild).
  costState?: CostStateRead;
  onRestoredCost?: (restoredCostUSD: number | null) => void;
  // A Claude CLI start: a runner host runs the key step
  // (server/backends/claude/engine-env.ts applyClaudeKeyMove) as its user
  // before it spawns argv. The local host never gets one: its caller runs
  // the step in process.
  claudeKeys?: ClaudeKeyStep;
}

export interface RunOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  // "ignore" drops the output; stdout and stderr are then "".
  output?: "pipe" | "ignore";
  // As SpawnChildOptions. For the isolation probe: a failed setup rejects, and
  // tells no one else.
  isolate?: boolean;
  processCap?: number;
  // The run rejects with the code ETIMEDOUT after this time, and its process
  // group gets SIGKILL. It does not wait for the process to end.
  timeoutMs?: number;
}

export interface RunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

// File operations in agent space. A failure rejects with an Error whose code
// is the errno name (ENOENT, EACCES, ...).
// A stat that follows links, as statSync does.
export interface AgentFileStat {
  type: "file" | "dir" | "other";
  size: number;
  mtimeMs: number;
  ino: number;
}

// A runner's stat reply is member data: null unless every field is in range.
export function checkedFileStat(value: unknown): AgentFileStat | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  const fine = (n: unknown): n is number =>
    typeof n === "number" && Number.isFinite(n) && n >= 0;
  if (v.type !== "file" && v.type !== "dir" && v.type !== "other") return null;
  if (!fine(v.size) || !fine(v.mtimeMs) || !fine(v.ino)) return null;
  return { type: v.type, size: v.size, mtimeMs: v.mtimeMs, ino: v.ino };
}

export function fileTooBig(path: string, max: number): NodeJS.ErrnoException {
  return Object.assign(new Error(`${path} is larger than ${max} bytes`), {
    code: "EFBIG",
  });
}

export interface AgentFs {
  readText(path: string): Promise<string>;
  stat(path: string): Promise<AgentFileStat>;
  // A regular file of at most `max` bytes. The open does not block on a
  // FIFO; a file that grows past `max` while it is read is refused (EFBIG).
  readBytes(path: string, max: number): Promise<Buffer>;
  // `atomic`: through a new file and a rename, so a reader sees the old
  // file or the new one, never a part.
  writeText(
    path: string,
    text: string,
    options: { mode: number; exclusive?: boolean; atomic?: boolean },
  ): Promise<void>;
  // Recursive; mode applies to the directories it creates.
  mkdir(path: string, mode: number): Promise<void>;
  // A missing path is not an error. With `recursive`, a folder goes with
  // what is in it; a link is removed as a link, never followed.
  rm(path: string, options?: { recursive?: boolean }): Promise<void>;
  exists(path: string): Promise<boolean>;
  chmod(path: string, mode: number): Promise<void>;
  // Resolves when the agent user can enter the folder (access X_OK, which
  // counts ACLs as chdir does); else rejects with the errno. A stat needs
  // search access to the parent only, so it cannot tell.
  enter(path: string): Promise<void>;
  // The path with every link resolved, as the agent user resolves it.
  realpath(path: string): Promise<string>;
}

// A fixed entry got no answer because its runner is not there: the connection
// failed, or ended without a result. Not for an entry that failed or timed out.
export class AgentHostLostError extends Error {
  override name = "AgentHostLostError";
}

export interface AgentHost {
  readonly kind: "local" | "runner";
  // The isolated member whose OS user runs this host
  // (server/member-hosts.ts); undefined for an office host.
  readonly member?: string;
  // The environment that agent processes start from: the agent user's own.
  baseEnv(): Record<string, string | undefined>;
  home(): string;
  // Agent space: provider homes, the Codex home, OpenCode profiles and the
  // one-shot folders of this host's agents. AGENT_ROOT on an office host;
  // <member home>/.isomux-agent on a member host, which its runner makes as
  // the member (internal-docs/member-os-user-design.md, section 1.3).
  agentRoot(): string;
  username(): string;
  // The Bun executable used by this host, accessible to the agent user.
  bunPath(): string;
  // Start argv with piped stdin and stdout; stderr goes to the office log.
  spawnPipe(argv: string[]): AgentProcess;
  spawnChild(argv: string[], options?: SpawnChildOptions): AgentChild;
  // Run argv to its end and collect its output.
  run(argv: string[], options?: RunOptions): Promise<RunResult>;
  readonly fs: AgentFs;
  // As fs, with this limit for each call: at the limit the call rejects and its
  // connection is closed. Only a runner host has it.
  fsWithin?(limitMs: number): AgentFs;
  // Sessions of this host that its process guard stopped (process-guard.ts),
  // until the returned function is called. A runner that predates the guard
  // reports none.
  watchProcessStops(listener: (stop: ProcessStop) => void): () => void;
  isomuxDiff(req: IsomuxDiffRequest): Promise<IsomuxDiffRunResult>;
  // A fixed entry (server/agent-runner/entries) as the agent user; its result
  // is agent-space data. Only the runner host has entries. `timeoutMs`
  // replaces the default limit, after which the entry is killed.
  runEntry(name: string, input: unknown, timeoutMs?: number): Promise<unknown>;
  // An entry that takes a body after its input (the member file move,
  // server/member-move.ts). Only a runner host has it.
  runEntryStream?(
    name: string,
    input: unknown,
    body: AsyncIterable<Uint8Array>,
    timeoutMs: number,
  ): Promise<unknown>;
  // An entry whose output is a byte stream (files-out, the move back on
  // disable). Only a runner host has it; it throws after the last chunk
  // when the entry failed.
  runEntryOut?(
    name: string,
    input: unknown,
    timeoutMs: number,
    // Also ends it when no output comes for this long (a member's backup).
    stallMs?: number,
  ): AsyncIterable<Uint8Array>;
  // The engine executables and helper scripts that this host's processes
  // run: the office's on an office host, the member runtime's on a member
  // host (internal-docs/member-os-user-design.md, section 1.1).
  claudeBin(): string;
  codexLauncher(): string;
  // Throws where OpenCode has no binary (openCodeUnsupportedReason).
  openCodeBin(platform?: NodeJS.Platform): string;
  // The terminal sidecar (server/pty-sidecar.ts).
  ptySidecarArgv(): string[];
  // The OpenCode server helper (server/backends/opencode/start-server.ts).
  openCodeHelperArgv(): string[];
}

// This office's part of a process marker (process-guard.ts): the same after a
// restart, and another one for each other office of the same user.
export const OFFICE_MARKER = createHash("sha256")
  .update(STATE_ROOT)
  .digest("hex")
  .slice(0, 16);

// The environment of a child, with the marker that the process guard knows it
// by. `owner`: the agent or the run whose chat a stop goes to.
export function markedEnv<T extends Record<string, string | undefined>>(
  env: T,
  owner: string | null = null,
  kind: ProcessMarker["kind"] = "session",
): T {
  return withProcessMarker(env, { office: OFFICE_MARKER, kind, owner });
}

// The guard of the children that this process starts. Boot starts it.
const localGuard = createGuardHost();

export function startLocalProcessGuard(
  options: Pick<
    NonNullable<Parameters<typeof localGuard.start>[0]>,
    "onTable" | "beforeTick" | "groups"
  >,
): () => void {
  return localGuard.start({ ...options, office: OFFICE_MARKER });
}

// The exit status of a child as a shell gives it.
export function exitStatus(code: number | null, signal: string | null): number {
  if (code !== null) return code;
  const number = signal
    ? (osConstants.signals as Record<string, number>)[signal]
    : undefined;
  return number ? 128 + number : 1;
}

// A child's output and exit status, for `run`. A failed start rejects; one
// that wrote to stderr first (bwrap) has that text in its message.
export function collectRun(
  child: AgentChild,
  output: "pipe" | "ignore" = "pipe",
  timeoutMs?: number,
): Promise<RunResult> {
  const keep = output === "pipe";
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => {
    if (keep) out.push(chunk);
  });
  child.stderr?.on("data", (chunk: Buffer) => err.push(chunk));
  const text = (chunks: Buffer[]) => Buffer.concat(chunks).toString("utf8");
  return new Promise((resolve, reject) => {
    let failed = false;
    const timer =
      timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            failed = true;
            endLateChild(child);
            reject(
              Object.assign(
                new Error(`the command did not end in ${timeoutMs} ms`),
                { code: "ETIMEDOUT" },
              ),
            );
          }, timeoutMs);
    child.once("error", (error: Error) => {
      clearTimeout(timer);
      failed = true;
      const said = text(err).trim();
      if (said) error.message = `${error.message}: ${said}`;
      reject(error);
    });
    child.once("close", (code: number | null, signal: string | null) => {
      clearTimeout(timer);
      if (failed || child.pid === undefined) return;
      resolve({
        exitCode: exitStatus(code, signal),
        stdout: text(out),
        stderr: text(err),
      });
    });
  });
}

// SIGKILL for its group, with no wait: a process stuck in the kernel, or a
// runner that does not answer, never reports an end. A runner's child gets a
// moment to pass the signal on, then its connection goes too.
function endLateChild(child: AgentChild & { dispose?: () => void }): void {
  child.signalGroup("SIGKILL");
  if (child.dispose) setTimeout(() => child.dispose?.(), 1_000).unref();
}

// A member's agent space, in their home (AgentHost.agentRoot).
export const MEMBER_AGENT_DIR = ".isomux-agent";

function spawnLocalChild(
  argv: string[],
  options: SpawnChildOptions = {},
): AgentChild {
  const refusal = memberEnvRefusal(undefined, options.env);
  if (refusal) return failedAgentChild(refusal);
  const env = markedEnv(options.env ?? process.env);
  if (options.isolate) return spawnIsolatedLocalChild(argv, options, env);
  // detached: the child leads its own process group, so signalGroup reaches
  // its descendants too.
  const [file, ...args] = localGuard.argvFor(argv, { env, cwd: options.cwd });
  const child = spawn(file, args, {
    cwd: options.cwd,
    env,
    stdio: ["pipe", "pipe", options.stderr ?? "pipe"],
    detached: true,
  });
  localGuard.watch(child, env, { isolated: false });
  return Object.assign(child, {
    signalGroup(signal: NodeJS.Signals) {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, signal);
      } catch {}
    },
  }) as unknown as AgentChild;
}

// Called when a wrapped spawn fails its bwrap setup, on either host. Boot
// sets it to the re-probe (process-isolation-state.ts).
let isolationSetupFailureListener: (() => void) | null = null;

export function setIsolationSetupFailureListener(
  listener: (() => void) | null,
): void {
  isolationSetupFailureListener = listener;
}

export function notifyIsolationSetupFailure(): void {
  isolationSetupFailureListener?.();
}

// The child is the outer bwrap of a new PID namespace
// (server/process-isolation.ts). Signals reach the command inside, and a
// failed bwrap setup is a start error (code ISOLATION_SETUP_FAILED) with no
// "exit", as a failed spawn is.
function spawnIsolatedLocalChild(
  argv: string[],
  options: SpawnChildOptions,
  env: Record<string, string | undefined>,
): AgentChild {
  const { processCap } = options;
  const wrapped = isolatedSpawnArgv(argv, {
    ...{ dieWithParent: true, statusFd: 3 },
    ...{ env, processCap },
  });
  const inGroup = { env, cwd: options.cwd };
  const [file, ...args] = localGuard.argvFor(wrapped, inGroup);
  const child = spawn(file, args, {
    cwd: options.cwd,
    env,
    stdio: ["pipe", "pipe", options.stderr ?? "pipe", "pipe"],
    detached: true,
  });
  localGuard.watch(child, env, { isolated: true, cap: processCap });
  const status = readIsolationStatus(child.stdio[3] as Readable | null);
  // "exit" waits for "close", and an exit with no signal also for the end of
  // the status.
  let exit: [number | null, NodeJS.Signals | null] | null = null;
  const emit = child.emit.bind(child);
  const finish = (code: number | null, signal: NodeJS.Signals | null) => {
    emit("exit", code, signal);
    return emit("close", code, signal);
  };
  child.emit = ((event: string | symbol, ...args: unknown[]) => {
    if (event === "exit") {
      exit = args as [number | null, NodeJS.Signals | null];
      return true;
    }
    if (event === "close" && exit !== null) {
      const [code, signal] = exit;
      if (signal !== null) return finish(code, signal);
      // Only the bwrap processes hold the status fd, and they end with the
      // outer bwrap, so the stream ends.
      void status.then((text) => {
        if (statusHasExitCode(text)) return finish(code, signal);
        if (!options.probe) notifyIsolationSetupFailure();
        emit(
          "error",
          Object.assign(
            new Error(
              `bwrap could not set up the PID namespace (exit ${code})`,
            ),
            { code: ISOLATION_SETUP_FAILED },
          ),
        );
        emit("close", null, null);
      });
      return true;
    }
    return emit(event, ...args);
  }) as typeof child.emit;
  return Object.assign(child, {
    kill(signal: NodeJS.Signals = "SIGTERM") {
      if (child.pid === undefined || child.exitCode !== null) return false;
      (child as { killed: boolean }).killed = true;
      return signalIsolated(child.pid, signal, "command");
    },
    signalGroup(signal: NodeJS.Signals) {
      // Once the outer bwrap has exited, the namespace died with it
      // (--die-with-parent), and its pid may already be another process's.
      if (
        child.pid !== undefined &&
        child.exitCode === null &&
        child.signalCode === null
      )
        signalIsolated(child.pid, signal, "namespace");
    },
  }) as unknown as AgentChild;
}

async function runLocal(
  argv: string[],
  options: RunOptions = {},
): Promise<RunResult> {
  const refusal = memberEnvRefusal(undefined, options.env);
  if (refusal) throw refusal;
  const { output = "pipe", timeoutMs } = options;
  if (options.isolate)
    return collectRun(
      spawnLocalChild(argv, {
        ...{ cwd: options.cwd, env: options.env },
        ...{ isolate: true, processCap: options.processCap, probe: true },
      }),
      output,
      timeoutMs,
    );
  if (timeoutMs !== undefined) {
    // It leads a group of its own, which the limit ends.
    const child = spawnLocalChild(argv, { cwd: options.cwd, env: options.env });
    child.stdin.on("error", () => {});
    child.stdin.end();
    return collectRun(child, output, timeoutMs);
  }
  const env = options.env ?? process.env;
  // The shared OpenCode server comes from here too, by its start helper.
  const proc = Bun.spawn(localGuard.argvFor(argv, { env, cwd: options.cwd }), {
    cwd: options.cwd,
    env,
    stdout: output,
    stderr: output,
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    proc.stdout ? new Response(proc.stdout).text() : "",
    proc.stderr ? new Response(proc.stderr).text() : "",
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
}

// At most max bytes from a regular file: max + 1 are read, so a file that
// grows after the fstat is refused.
export async function readBoundedFile(
  path: string,
  max: number,
): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stats = await file.stat();
    if (!stats.isFile())
      throw Object.assign(new Error(`${path} is not a regular file`), {
        code: "EINVAL",
      });
    if (stats.size > max) throw fileTooBig(path, max);
    const chunks: Buffer[] = [];
    let total = 0;
    for (;;) {
      const want = Math.min(1024 * 1024, max + 1 - total);
      const buffer = Buffer.alloc(want);
      const { bytesRead } = await file.read(buffer, 0, want, null);
      if (bytesRead === 0) break;
      chunks.push(buffer.subarray(0, bytesRead));
      total += bytesRead;
      if (total > max) throw fileTooBig(path, max);
    }
    return Buffer.concat(chunks, total);
  } finally {
    await file.close();
  }
}

export async function statForAgentFs(path: string): Promise<AgentFileStat> {
  const stats = await stat(path);
  return {
    type: stats.isFile() ? "file" : stats.isDirectory() ? "dir" : "other",
    size: stats.size,
    mtimeMs: stats.mtimeMs,
    ino: stats.ino,
  };
}

export const localAgentFs: AgentFs = {
  readText: (path) => readFile(path, "utf8"),
  stat: statForAgentFs,
  readBytes: readBoundedFile,
  writeText: (path, text, { mode, exclusive, atomic }) =>
    atomic && !exclusive
      ? writeFileAtomic(path, text, mode)
      : writeFile(path, text, { mode, flag: exclusive ? "wx" : "w" }),
  mkdir: async (path, mode) => {
    await mkdir(path, { recursive: true, mode });
  },
  rm: (path, options) =>
    rm(path, { force: true, recursive: options?.recursive === true }),
  exists: async (path) => existsSync(path),
  chmod: (path, mode) => chmod(path, mode),
  enter: (path) => access(path, constants.X_OK),
  realpath: (path) => realpath(path),
};

export const localAgentHost: AgentHost = {
  kind: "local",
  baseEnv: () => process.env,
  home: () => homedir(),
  agentRoot: () => AGENT_ROOT,
  username: () => userInfo().username,
  bunPath: () => process.execPath,
  ...officeEnginePaths,
  spawnPipe: (argv) =>
    Bun.spawn(localGuard.argvFor(argv, { env: process.env }), {
      ...{ stdin: "pipe", stdout: "pipe", stderr: "inherit" },
    }),
  spawnChild: spawnLocalChild,
  run: runLocal,
  fs: localAgentFs,
  watchProcessStops: (listener) => localGuard.listen(listener),
  runEntry: () =>
    Promise.reject(new Error("fixed entries run only in the agent runner")),
  isomuxDiff: async (req) => {
    try {
      return runIsomuxDiff(req);
    } catch (error) {
      return {
        kind: "git_error",
        cwd: req.dir ?? req.agentCwd,
        message: (error as Error).message,
      };
    }
  },
};

let current: AgentHost = localAgentHost;

// Work in agent space that is more than one file operation: the runner's
// fixed entry in split mode, the same code in process otherwise. The caller
// checks the shape of the result.
export function inAgentSpace<T>(
  name: string,
  input: unknown,
  local: () => T | Promise<T>,
  // An isolated member's host runs the entry in their runner.
  host: AgentHost = current,
): Promise<unknown> {
  return host.kind === "runner"
    ? host.runEntry(name, input)
    : Promise.resolve().then(local);
}

export function officeAgentHost(): AgentHost {
  return current;
}

// Called once at boot by the split-mode start (server/split/start.ts), and by
// tests that restore the default afterwards.
export function setOfficeAgentHost(host: AgentHost): void {
  current = host;
}

registerTestStateProbe("office host", {
  read: () => current,
  baseline: localAgentHost,
  show: (host) =>
    host === localAgentHost
      ? "the local host"
      : `another host (kind ${(host as AgentHost).kind})`,
  restore: (host) => {
    current = host as AgentHost;
  },
});
