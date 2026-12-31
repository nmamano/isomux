// The app supervisor's host for an isolated member
// (internal-docs/member-os-user-design.md, slice 3b): the same SupervisorHost
// as the office's systemd host (app-supervisor.ts), but every file and every
// systemctl or journalctl call runs as the member, through their runner.
//
// The supervisor is synchronous, so each call blocks the office thread on
// the synchronous transport (agent-runner/sync-transport.ts: a worker thread
// runs the call), bounded at CALL_BOUND_MS. The member controls their runner
// (same uid), so a runner that hangs could hold the office's event loop: a
// timeout, a dead socket or a failed reply opens the member's breaker, and
// for BREAKER_MS every call throws at once, with no call.

import { dirname, join } from "node:path";
import { memberAppCallCut, memberAppCallMs } from "./app-call-limit.ts";
import {
  AppSupervisorError,
  readCgroupFile,
  type RunResult,
  type SupervisorHost,
} from "./app-supervisor.ts";
import {
  RUNNER_PATH_MAX,
  type RunnerControl,
  type RunnerRequest,
} from "./agent-runner/frames.ts";
import { syncWorkerCall } from "./agent-runner/sync-transport.ts";

export const CALL_BOUND_MS = 5_000;
export const BREAKER_MS = 60_000;
// How long a "no systemd user manager" answer holds. A delete never reads it
// (userManager(true)).
export const USER_MANAGER_CHECK_MS = 60_000;

// The PATH the member's systemctl and journalctl run with: the system
// folders only, nothing of the office's.
const SYSTEM_PATH =
  "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

// What systemctl and systemd-run need to reach the member's own user manager,
// and nothing else of either user's environment.
export function memberManagerEnv(
  home: string,
  uid: number,
): Record<string, string> {
  return {
    PATH: SYSTEM_PATH,
    HOME: home,
    XDG_RUNTIME_DIR: `/run/user/${uid}`,
    DBUS_SESSION_BUS_ADDRESS: `unix:path=/run/user/${uid}/bus`,
  };
}

// Where the member's app launchers and ready files are.
export const memberLauncherDir = (agentRoot: string): string =>
  join(agentRoot, "apps", "units");

// The only programs the supervisor runs. The runner would run anything as
// the member; this is defense in depth.
const ALLOWED_PROGRAMS = new Set(["systemctl", "journalctl"]);

// One runner call's answer, or null when the transport failed (the breaker
// opens).
export type SyncReply = {
  control: RunnerControl;
  stdout: Buffer;
  stderr: Buffer;
} | null;

export type SyncCall = (
  request: RunnerRequest,
  input: Buffer | undefined,
  boundMs: number,
) => SyncReply;

export interface MemberAppHostOptions {
  userId: string;
  // The member's display name, for messages.
  memberName: string;
  uid: number;
  socketPath: string;
  home: string;
  agentRoot: string;
  // Tests: the transport, the clock and the bounds.
  call?: SyncCall;
  now?: () => number;
  boundMs?: number;
  breakerMs?: number;
}

export interface MemberAppHost extends SupervisorHost {
  readonly uid: number;
  readonly secretsDir: string;
  // Does the member have a systemd user manager? `fresh`: ask now, never
  // the held answer. Throws member_os_user when the runner cannot be asked.
  userManager(fresh: boolean): boolean;
  // Is the member's user manager provably not running: their runtime folder
  // /run/user/<uid>/systemd is absent? A running manager always has it, so
  // a failed show-environment with the folder there is a bus that failed,
  // not a manager that is down. False when the folder is there or cannot be
  // read; throws member_os_user when the runner cannot be asked.
  managerFolderAbsent(): boolean;
  // The real path of each, as the member sees it, or null. Throws when the
  // runner cannot be asked or its answer has another shape.
  realPaths(paths: readonly string[]): (string | null)[];
  // A folder (and its parents) of mode 0700, as the member.
  mkdir(path: string): void;
  // Move `path` to `to`, never onto an existing entry: an error with code
  // EEXIST, or ENOENT when `path` is not there.
  rename(path: string, to: string): void;
}

export function runnerSyncCall(socketPath: string, uid: number): SyncCall {
  return (request, input, boundMs) => {
    const reply = syncWorkerCall(
      {
        socketPath,
        uid,
        request,
        ...(input !== undefined ? { input } : {}),
      },
      boundMs,
    );
    if (!reply) return null;
    const bytes = (data: Uint8Array) =>
      Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    return {
      control: reply.control,
      stdout: bytes(reply.stdout),
      stderr: bytes(reply.stderr),
    };
  };
}

// The member controls the answer, and it decides what an app may show to
// strangers: only one absolute path or null for each path asked.
export function checkedRealPaths(
  text: string,
  count: number,
): (string | null)[] {
  const answer: unknown = JSON.parse(text);
  const fits = (path: unknown): path is string | null =>
    path === null ||
    (typeof path === "string" &&
      path.startsWith("/") &&
      !path.includes("\0") &&
      Buffer.byteLength(path) <= RUNNER_PATH_MAX);
  if (!Array.isArray(answer) || answer.length !== count || !answer.every(fits))
    throw new Error("the member's runner sent no list of real paths");
  return answer;
}

export function createMemberAppHost(
  options: MemberAppHostOptions,
): MemberAppHost {
  const call = options.call ?? runnerSyncCall(options.socketPath, options.uid);
  const now = options.now ?? (() => Date.now());
  const boundMs = options.boundMs ?? CALL_BOUND_MS;
  const breakerMs = options.breakerMs ?? BREAKER_MS;
  const notReady = () =>
    new AppSupervisorError(
      "member_os_user",
      `${options.memberName}'s own OS user is not ready`,
    );
  let openUntil = 0;
  let manager: { ok: boolean; at: number } | null = null;

  function send(
    request: RunnerRequest,
    input?: Buffer,
  ): NonNullable<SyncReply> {
    if (now() < openUntil) throw notReady();
    const ms = memberAppCallMs(boundMs);
    const answer = ms === 0 ? null : call(request, input, ms);
    // The limit of the office's boot gave it less than its time: that says
    // nothing of the runner, and the later pass asks again.
    if (!answer && ms < boundMs) {
      memberAppCallCut();
      throw notReady();
    }
    if (!answer) {
      openUntil = now() + breakerMs;
      console.error(
        `[apps] the runner of ${options.memberName} could not be reached or did not answer in ${boundMs / 1000} s; their apps wait ${breakerMs / 1000} s`,
      );
      throw notReady();
    }
    return answer;
  }

  function fs(request: RunnerRequest & { op: "fs" }, input?: Buffer) {
    const answer = send(request, input);
    if (answer.control.type === "fs") return answer;
    const code =
      answer.control.type === "error" ? answer.control.code : "EPROTO";
    throw Object.assign(
      new Error(`${request.call} of ${request.path} failed: ${code}`),
      { code },
    );
  }

  const env = memberManagerEnv(options.home, options.uid);

  function run(argv: string[]): RunResult {
    if (!ALLOWED_PROGRAMS.has(argv[0] ?? ""))
      throw new AppSupervisorError(
        "supervisor_failed",
        `${argv[0]} is not a program the app supervisor runs`,
      );
    const answer = send({
      op: "spawn",
      argv,
      cwd: options.home,
      fullEnv: env,
      stderr: "pipe",
    });
    const stdout = answer.stdout.toString("utf8");
    const stderr = answer.stderr.toString("utf8");
    if (answer.control.type === "exit") {
      const code = answer.control.code ?? 1;
      return { code, stdout, stderr };
    }
    const message =
      answer.control.type === "error"
        ? `${answer.control.code} ${answer.control.message}`
        : "the runner sent no exit";
    return { code: 127, stdout: "", stderr: message };
  }

  return {
    uid: options.uid,
    unitDir: join(options.home, ".config", "systemd", "user"),
    launcherDir: memberLauncherDir(options.agentRoot),
    secretsDir: join(options.agentRoot, "apps", "secrets"),
    writeFile(path, contents, mode) {
      fs({ op: "fs", call: "mkdir", path: dirname(path), mode: 0o700 });
      // Removed first and created with its mode: an existing file would keep
      // its old mode while the new text is written.
      fs({ op: "fs", call: "rm", path });
      fs(
        {
          op: "fs",
          call: "writeText",
          path,
          mode: mode ?? 0o644,
          exclusive: true,
        },
        Buffer.from(contents),
      );
    },
    readFile(path) {
      try {
        return fs({ op: "fs", call: "readText", path }).stdout.toString("utf8");
      } catch (error) {
        if (error instanceof AppSupervisorError) throw error;
        return null;
      }
    },
    removeFile(path) {
      fs({ op: "fs", call: "rm", path });
    },
    // The office reads it itself: the files are readable by all.
    readCgroupFile,
    run,
    mkdir(path) {
      fs({ op: "fs", call: "mkdir", path, mode: 0o700 });
    },
    rename(path, to) {
      fs({ op: "fs", call: "rename", path, to });
    },
    userManager(fresh) {
      if (!fresh && manager && now() - manager.at < USER_MANAGER_CHECK_MS)
        return manager.ok;
      const result = run(["systemctl", "--user", "show-environment"]);
      manager = { ok: result.code === 0, at: now() };
      return manager.ok;
    },
    exists(path) {
      try {
        fs({ op: "fs", call: "stat", path });
        return true;
      } catch (error) {
        if (error instanceof AppSupervisorError) throw error;
        return false;
      }
    },
    realPaths(paths) {
      const request = { op: "fs", call: "realpaths", path: "/" } as const;
      const said = fs({ ...request, paths: [...paths] }).stdout;
      return checkedRealPaths(said.toString("utf8"), paths.length);
    },
    managerFolderAbsent() {
      try {
        fs({
          op: "fs",
          call: "stat",
          path: `/run/user/${options.uid}/systemd`,
        });
        return false;
      } catch (error) {
        if (error instanceof AppSupervisorError) throw error;
        return (error as NodeJS.ErrnoException).code === "ENOENT";
      }
    },
  };
}
