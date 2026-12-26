// The processes of one session (setsid), and their end: what a terminal's
// shell or a command left running after it ended itself
// (left-processes.ts). Linux only: on another platform nothing is found.
//
// Known limit: when the session is empty, its number can go to a new session
// whose leader then exits and leaves children. Nothing shows that change, so
// those count as left. It needs the same number again.

import { readFileSync } from "fs";
import { readProcRow, readProcTable, type ProcTable } from "./proc-table.ts";

export interface ProcessSession {
  // The session id: the pid of the process that made it.
  sid: number;
  // That process's start time (ProcRow.starttime). Absent when it was gone
  // before anyone read it.
  starttime?: string;
}

// `name` is the kernel's short name (comm), never the arguments: they can
// hold a secret.
export interface LeftProcess {
  pid: number;
  name: string;
}

export interface ProcessSessionDeps {
  table: () => ProcTable;
  name: (pid: number) => string;
  kill: (pid: number, signal: NodeJS.Signals) => void;
  ownSid: () => number;
  sleep: (ms: number) => Promise<void>;
}

const REAL: ProcessSessionDeps = {
  table: () => readProcTable(),
  name: (pid) => {
    try {
      return readFileSync(`/proc/${pid}/comm`, "utf8");
    } catch {
      return "";
    }
  },
  kill: (pid, signal) => void process.kill(pid, signal),
  ownSid: () => readProcRow("/proc", process.pid)?.sid ?? 0,
  sleep: (ms) => Bun.sleep(ms),
};
let deps = REAL;

// Tests replace parts; null restores the real ones.
export function setProcessSessionDepsForTests(
  over: Partial<ProcessSessionDeps> | null,
): void {
  deps = over ? { ...REAL, ...over } : REAL;
}

const NAME_MAX = 32;
export function cleanName(name: string): string {
  // eslint-disable-next-line no-control-regex -- control characters are the point
  const clean = name.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim();
  return clean.slice(0, NAME_MAX) || "?";
}

function livePids(
  { sid, starttime }: ProcessSession,
  table: ProcTable,
): number[] {
  // Another process with the leader's pid: the session is over, and its
  // number belongs to a new one.
  const leader = table.get(sid);
  if (leader && leader.starttime !== starttime) return [];
  return [...table].flatMap(([pid, row]) =>
    row.sid === sid && !row.zombie ? [pid] : [],
  );
}

// The live processes of the session. Sends nothing.
export function processesLeft(session: ProcessSession): LeftProcess[] {
  let pids = livePids(session, deps.table());
  // A process that forks and exits while the table is read can hide its
  // child from one read.
  if (pids.length === 0) pids = livePids(session, deps.table());
  return pids.map((pid) => ({ pid, name: cleanName(deps.name(pid)) }));
}

// Those of `sessions` with no live process, as processesLeft finds it, from
// the same two reads for all.
export function emptySessions(
  sessions: readonly ProcessSession[],
): ProcessSession[] {
  let empty = [...sessions];
  for (let read = 0; read < 2 && empty.length > 0; read++) {
    const table = deps.table();
    empty = empty.filter((session) => livePids(session, table).length === 0);
  }
  return empty;
}

// Whether this process sees the session's leader: its pid with that start
// time, leading its own session.
export function seesSessionLeader({ sid, starttime }: ProcessSession): boolean {
  const leader = deps.table().get(sid);
  return leader?.sid === sid && leader.starttime === starttime;
}

export const END_WITHIN_MS = 2_000;
const LOOK_AGAIN_MS = 50;

// Sends `signal` to each process of the session, by its own pid, and returns
// what is left. SIGKILL is repeated until nothing is left, for at most
// END_WITHIN_MS.
export async function endProcessSession(
  session: ProcessSession,
  signal: "SIGTERM" | "SIGKILL",
): Promise<LeftProcess[]> {
  assertMayEnd(session);
  const rounds = signal === "SIGKILL" ? END_WITHIN_MS / LOOK_AGAIN_MS : 1;
  let left = processesLeft(session);
  for (let round = 0; round < rounds && left.length > 0; round++) {
    for (const { pid } of left) {
      try {
        deps.kill(pid, signal);
      } catch {
        // Gone, or not ours to signal: the next read tells.
      }
    }
    await deps.sleep(LOOK_AGAIN_MS);
    left = processesLeft(session);
  }
  return left;
}

function assertMayEnd({ sid }: ProcessSession): void {
  if (!Number.isSafeInteger(sid) || sid <= 1 || sid === deps.ownSid())
    throw new Error("not a session that can be ended");
}

// The input and the answer of the runner entry "process-session-end". They
// throw on a malformed value. `signal` null only counts.
export interface ProcessSessionRequest {
  session: ProcessSession;
  signal: "SIGTERM" | "SIGKILL" | null;
}

export function checkedProcessSession(value: unknown): ProcessSession {
  const { sid, starttime } = (value ?? {}) as Partial<ProcessSession>;
  if (
    !Number.isSafeInteger(sid) ||
    sid! <= 1 ||
    (starttime !== undefined &&
      (typeof starttime !== "string" || !/^\d{1,20}$/.test(starttime)))
  )
    throw new Error("not a process session");
  return { sid: sid!, ...(starttime !== undefined ? { starttime } : {}) };
}

export function checkedSessionRequest(value: unknown): ProcessSessionRequest {
  const { session, signal } = (value ?? {}) as Partial<ProcessSessionRequest>;
  if (signal !== null && signal !== "SIGTERM" && signal !== "SIGKILL")
    throw new Error("not a signal for a process session");
  return { session: checkedProcessSession(session), signal };
}

export function checkedLeftProcesses(value: unknown): LeftProcess[] {
  if (!Array.isArray(value)) throw new Error("not a list of processes");
  return value.map((item: unknown) => {
    const { pid, name } = (item ?? {}) as Partial<LeftProcess>;
    if (!Number.isSafeInteger(pid) || pid! <= 0 || typeof name !== "string")
      throw new Error("not a process");
    return { pid: pid!, name: cleanName(name) };
  });
}
