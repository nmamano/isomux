// Each agent session in its own PID namespace (task 8db21c8b): bubblewrap with
// the whole filesystem bound as it is and only the PID namespace new. The
// agent then sees only its own process tree in ps and /proc, so it cannot read
// another agent's environment or signal it. Effective isolation, not a
// security boundary (internal-docs/isolation-design.md, process layer).
//
// The probe runs through the host that spawns (the agent runner in split
// mode), so it tests the same user and the same bwrap as the agents.

import { existsSync, readdirSync, readFileSync } from "fs";
import type { Readable } from "stream";
import type { RunOptions, RunResult } from "./agent-host.ts";
import type { ProcessIsolationReason } from "../shared/types.ts";

export type { ProcessIsolationReason };

// What the probe found on this host. turned_off is the owner's switch, never a
// probe result.
export type ProcessIsolationProbe =
  // taskLimit: a session can have its own kernel limit of tasks. Absent: no.
  | { available: true; taskLimit?: boolean }
  | {
      available: false;
      reason: Exclude<ProcessIsolationReason, "turned_off">;
      detail: string;
      // The probe did not end in its limit, so this is no answer of the host.
      timedOut?: true;
    };

export type ProcessIsolationStatus =
  { state: "on" } | { state: "off"; reason: ProcessIsolationReason };

// How a wrapped spawn shares its namespace: "session" is one agent session
// (Claude, Codex at danger-full-access); "shared_server" is the OpenCode
// server that all of one member's OpenCode agents on one profile share.
export type IsolationForm = "session" | "shared_server";

// The error code (in the errno-name slot) of a wrapped spawn whose bwrap
// setup failed after a passed probe.
export const ISOLATION_SETUP_FAILED = "ISOLATION_SETUP_FAILED";

export interface ProcessIsolationProbeDeps {
  platform: NodeJS.Platform;
  // The environment of the agent user (XDG_RUNTIME_DIR, PATH).
  env: Record<string, string | undefined>;
  run(argv: string[], options?: RunOptions): Promise<RunResult>;
}

// A program deploy/bwrap-apparmor.sh installs, with a profile that allows
// everything and an "allow ix" rule in the unpriv_bwrap override. It prints its
// own AppArmor label: run inside the namespace, the namespace's label means
// the override is live; its own profile in the label means it is not.
export const APPARMOR_CANARY = "/usr/local/lib/isomux/apparmor-canary";

// The probe runs the same wrap as an agent session and reads what the command
// sees: its own pid, the processes in /proc, whether systemctl --user works
// when it works outside, its AppArmor label and the canary's. The canary runs
// from the shell, never as bwrap's command: bwrap's first exec takes the bwrap
// profile's own transition, so there it would always keep the label. Any
// failed step leaves isolation off, with bwrap's own message as the detail.
const APPARMOR_LABEL = "/proc/self/attr/apparmor/current";
const USER_NAMESPACE = "readlink /proc/self/ns/user";
const PROBE_SCRIPT = `echo "self=$$"; echo "pids=$(ls -d /proc/[0-9]* | wc -l)"; systemctl --user show --property=Version >/dev/null 2>&1; echo "systemctl=$?"; echo "apparmor=$(cat ${APPARMOR_LABEL} 2>/dev/null)"; echo "canary=$(${APPARMOR_CANARY} 2>/dev/null)"; echo "uid=$(id -u)"; echo "kernel=$(uname -r)"; echo "userns=$(${USER_NAMESPACE})"; prlimit --nproc=2048:2048 true 2>/dev/null; echo "prlimit=$?"`;
// bwrap's init is pid 1 and the command pid 2; a few processes at most.
const MAX_PROBE_PIDS = 5;

export async function probeProcessIsolation(
  deps: ProcessIsolationProbeDeps,
  // For all its runs together.
  limitMs?: number,
): Promise<ProcessIsolationProbe> {
  try {
    return await probeHost(
      limitMs === undefined ? deps : { ...deps, run: limited(deps, limitMs) },
    );
  } catch (error) {
    if (!isTimeout(error)) throw error;
    return {
      available: false,
      reason: "denied",
      detail: `the check did not end in ${(limitMs ?? 0) / 1000} s`,
      timedOut: true,
    };
  }
}

const isTimeout = (error: unknown): boolean =>
  (error as NodeJS.ErrnoException | null)?.code === "ETIMEDOUT";

// The runs of `deps`, each with the time that the earlier ones left.
function limited(
  deps: ProcessIsolationProbeDeps,
  limitMs: number,
): ProcessIsolationProbeDeps["run"] {
  let left = limitMs;
  return async (argv, options) => {
    if (left < 1)
      throw Object.assign(new Error("no time is left"), { code: "ETIMEDOUT" });
    const start = performance.now();
    try {
      return await deps.run(argv, { ...options, timeoutMs: Math.ceil(left) });
    } finally {
      left -= performance.now() - start;
    }
  };
}

// A run that ends at its limit throws, from every step: it is no answer.
async function probeHost(
  deps: ProcessIsolationProbeDeps,
): Promise<ProcessIsolationProbe> {
  if (deps.platform !== "linux")
    return {
      available: false,
      reason: "needs_linux",
      detail: "PID namespaces need Linux",
    };
  let result: RunResult;
  try {
    result = await deps.run(["sh", "-c", PROBE_SCRIPT], {
      env: deps.env,
      isolate: true,
    });
  } catch (error) {
    if (isTimeout(error)) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT")
      return {
        available: false,
        reason: "no_bwrap",
        detail: "bwrap is not installed",
      };
    const { message } = error as Error;
    return {
      ...{ available: false, reason: "denied" },
      detail: message || String(error),
    };
  }
  const detail = (text: string) => ({
    available: false as const,
    reason: "denied" as const,
    detail: text,
  });
  if (result.exitCode !== 0)
    return detail(
      result.stderr.trim() || `bwrap exited with ${result.exitCode}`,
    );
  const value = (key: string) =>
    new RegExp(`^${key}=(\\d+)$`, "m").exec(result.stdout)?.[1];
  const self = value("self");
  const pids = value("pids");
  if (
    self === undefined ||
    pids === undefined ||
    Number(self) > MAX_PROBE_PIDS ||
    Number(pids) > MAX_PROBE_PIDS
  )
    return detail("bwrap ran the command without its own PID namespace");
  // Ubuntu's bwrap profile stacks bwrap's children onto the profile of any
  // program that has one, and in that stack Chrome and other browsers cannot
  // open a network socket (task ffb7007c). The rules deploy/bwrap-apparmor.sh
  // writes as root keep such programs out of the stack; the canary keeping
  // the namespace's label shows they are live (task f90a80b7).
  const inside = /^apparmor=(.*)$/m.exec(result.stdout)?.[1]?.trim() ?? "";
  const canary = /^canary=(.*)$/m.exec(result.stdout)?.[1]?.trim() ?? "";
  if (
    confining(inside) &&
    canary !== inside &&
    (await apparmorLabel(deps)) !== inside
  )
    return {
      available: false,
      reason: "apparmor",
      detail: `AppArmor confines programs in the namespace (${inside}), which blocks network access for browsers such as Chrome. ${
        canary === ""
          ? "To fix it, run deploy/bwrap-apparmor.sh as root (the installer runs it on every install and update)."
          : `deploy/bwrap-apparmor.sh has run, but its rules are not live (its canary runs as ${canary}); run it again as root.`
      }`,
    };
  if (value("systemctl") !== "0" && (await systemctlWorks(deps)))
    return detail(
      "systemctl --user works outside the namespace but not inside it",
    );
  return (await countsTasksPerSession(result.stdout, deps))
    ? { available: true, taskLimit: true }
    : { available: true };
}

// Can a session have a task limit of its own? Linux counts a user's tasks per
// user namespace from 5.14; before that, and where bwrap makes no user
// namespace, one session at its limit would stop every other one. Root has no
// limit.
async function countsTasksPerSession(
  output: string,
  deps: ProcessIsolationProbeDeps,
): Promise<boolean> {
  const value = (key: string) =>
    new RegExp(`^${key}=(.*)$`, "m").exec(output)?.[1].trim() ?? "";
  const [major, minor] = value("kernel").split(".").map(Number);
  if (!(major > 5 || (major === 5 && minor >= 14))) return false;
  const inside = value("userns");
  if (value("uid") === "0" || value("prlimit") !== "0" || !inside) return false;
  try {
    const outside = await deps.run(USER_NAMESPACE.split(" "), {
      env: deps.env,
    });
    const own = outside.stdout.trim();
    return outside.exitCode === 0 && own !== "" && own !== inside;
  } catch (error) {
    if (isTimeout(error)) throw error;
    return false;
  }
}

// An AppArmor label that confines: not empty (no AppArmor), not unconfined,
// and not a profile in unconfined mode. Complain mode counts as confining.
function confining(label: string): boolean {
  return (
    label !== "" && label !== "unconfined" && !label.endsWith(" (unconfined)")
  );
}

// The label of a command outside the namespace, through the same host; empty
// when it cannot be read.
async function apparmorLabel(deps: ProcessIsolationProbeDeps): Promise<string> {
  try {
    const outside = await deps.run(["cat", APPARMOR_LABEL], { env: deps.env });
    return outside.exitCode === 0 ? outside.stdout.trim() : "";
  } catch (error) {
    if (isTimeout(error)) throw error;
    return "";
  }
}

async function systemctlWorks(
  deps: ProcessIsolationProbeDeps,
): Promise<boolean> {
  try {
    const outside = await deps.run(
      ["systemctl", "--user", "show", "--property=Version"],
      { env: deps.env, output: "ignore" },
    );
    return outside.exitCode === 0;
  } catch (error) {
    if (isTimeout(error)) throw error;
    return false;
  }
}

// The status from the probe and the owner's switch. The probe runs also when
// the switch is off, so the status line can tell the two apart. A probe that
// has not ended yet is off: spawns before it run as they did.
export function processIsolationStatus(
  probe: ProcessIsolationProbe | null,
  switchOn: boolean,
): ProcessIsolationStatus {
  if (probe !== null && !probe.available)
    return { state: "off", reason: probe.reason };
  if (!switchOn) return { state: "off", reason: "turned_off" };
  if (probe === null) return { state: "off", reason: "denied" };
  return { state: "on" };
}

export interface IsolatedArgvOptions {
  // The inner tree dies with the process that spawned bwrap. False for a
  // server that outlives the helper that started it (OpenCode).
  dieWithParent: boolean;
  // The fd bwrap writes its JSON status to. An {"exit-code": n} line comes
  // only when the command ran and exited; a failed setup writes none.
  statusFd?: number;
  // Hide this path inside (hiddenSystemdSocket).
  hidePath?: string | null;
  // The most tasks (threads count) of the namespace, or null for no limit.
  // Linux counts them per user namespace, so only this session meets it.
  taskCap?: number | null;
}

// The user manager's private socket, when the session bus is there too. In a
// PID namespace the kernel gives systemctl no pid for the manager on that
// socket, and systemctl stops with "No data available"; with the socket hidden
// it uses the session bus. Asked by the side that spawns: the folder is
// private to its user.
export function hiddenSystemdSocket(
  env: Record<string, string | undefined>,
  exists: (path: string) => boolean,
): string | null {
  const folder = env.XDG_RUNTIME_DIR;
  if (!folder) return null;
  const socket = `${folder}/systemd/private`;
  return exists(socket) && exists(`${folder}/bus`) ? socket : null;
}

// The cap to set, or null: none was asked, or the process has a lower hard
// limit already, which the session inherits (prlimit could not raise it, and
// the session would not start).
export function effectiveTaskCap(
  cap: number | null,
  hardLimit: number | null,
): number | null {
  return cap !== null && hardLimit !== null && hardLimit < cap ? null : cap;
}

// This process's own hard limit of tasks, which its children inherit: null
// for none, 0 when it cannot be read.
function hardTaskLimit(): number | null {
  try {
    const limits = readFileSync("/proc/self/limits", "utf8");
    const hard = /^Max processes\s+\S+\s+(\S+)/m.exec(limits)?.[1];
    return hard === "unlimited" ? null : Number(hard) || 0;
  } catch {
    return 0;
  }
}

// isolatedArgv as this process, which spawns it, finds its host.
export function isolatedSpawnArgv(
  argv: string[],
  options: Omit<IsolatedArgvOptions, "hidePath" | "taskCap"> & {
    env: Record<string, string | undefined>;
    processCap?: number;
  },
): string[] {
  const { env, processCap, ...rest } = options;
  return isolatedArgv(argv, {
    ...rest,
    hidePath: hiddenSystemdSocket(env, existsSync),
    taskCap: effectiveTaskCap(processCap ?? null, hardTaskLimit()),
  });
}

// The whole filesystem as it is, but for hidePath, and a new PID namespace
// with its own /proc; nothing else changes. prlimit sets the cap inside, where
// it counts for this namespace alone, and then becomes the command.
export function isolatedArgv(
  argv: string[],
  options: IsolatedArgvOptions,
): string[] {
  const { hidePath, taskCap } = options;
  return [
    "bwrap",
    "--dev-bind",
    "/",
    "/",
    ...(hidePath ? ["--dev-bind", "/dev/null", hidePath] : []),
    "--unshare-pid",
    "--proc",
    "/proc",
    ...(options.dieWithParent ? ["--die-with-parent"] : []),
    ...(options.statusFd === undefined
      ? []
      : ["--json-status-fd", String(options.statusFd)]),
    "--",
    ...(taskCap ? ["prlimit", `--nproc=${taskCap}:${taskCap}`, "--"] : []),
    ...argv,
  ];
}

// bwrap's JSON status from the stream on its status fd, complete: resolves
// when the stream ends. A child's "close" can come before the last chunk of
// an extra pipe, so the status is read here, not at "close".
export function readIsolationStatus(stream: Readable | null): Promise<string> {
  if (!stream) return Promise.resolve("");
  let status = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => (status += chunk));
  return new Promise((resolve) => {
    const done = () => resolve(status);
    stream.once("end", done);
    stream.once("close", done);
    stream.once("error", done);
  });
}

// Whether bwrap's JSON status says the command ran and exited. Without that
// line, an outer bwrap that exited on its own failed its setup.
export function statusHasExitCode(status: string): boolean {
  return /"exit-code"\s*:/.test(status);
}

// The children of pid, over all its threads: a child belongs to the thread
// that started it.
function childrenOf(pid: number): number[] {
  const children: number[] = [];
  let tasks: string[];
  try {
    tasks = readdirSync(`/proc/${pid}/task`);
  } catch {
    return children;
  }
  for (const task of tasks) {
    try {
      for (const child of readFileSync(
        `/proc/${pid}/task/${task}/children`,
        "utf8",
      )
        .trim()
        .split(/\s+/))
        if (child) children.push(Number(child));
    } catch {}
  }
  return children;
}

// The namespace's init, as the host sees it: the outer bwrap's only child.
function namespaceInit(outerPid: number): number | null {
  return childrenOf(outerPid)[0] ?? null;
}

// The host pid of the command inside the namespace (outer bwrap -> namespace
// init -> command), or null when it is gone.
export function isolatedCommandPid(outerPid: number): number | null {
  const init = namespaceInit(outerPid);
  return init === null ? null : (childrenOf(init)[0] ?? null);
}

function signal(target: number, sig: NodeJS.Signals): boolean {
  try {
    process.kill(target, sig);
    return true;
  } catch {
    return false;
  }
}

// Signal a wrapped child by its outer bwrap pid. A catchable signal goes to
// the command inside ("command") or to every process in the namespace but
// its init ("namespace"); bwrap itself has no handler and would die at once,
// and the namespace init ignores it. When the command is not there (not yet
// started, or gone), and for SIGKILL, the signal goes to the outer bwrap's
// process group: the init dies with it, and the kernel then ends the
// namespace. False when nothing was signalled.
export function signalIsolated(
  outerPid: number,
  sig: NodeJS.Signals,
  scope: "command" | "namespace",
): boolean {
  if (sig !== "SIGKILL") {
    const init = namespaceInit(outerPid);
    const targets =
      init === null
        ? []
        : scope === "command"
          ? childrenOf(init).slice(0, 1)
          : descendantsOf(init);
    let sent = false;
    for (const pid of targets) sent = signal(pid, sig) || sent;
    if (sent) return true;
  }
  return signal(-outerPid, sig) || signal(outerPid, sig);
}

function descendantsOf(pid: number): number[] {
  const out: number[] = [];
  const queue = childrenOf(pid);
  while (queue.length > 0) {
    const next = queue.shift()!;
    out.push(next);
    queue.push(...childrenOf(next));
  }
  return out;
}
