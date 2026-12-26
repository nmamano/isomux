// The programs that the finished commands of an engine session left running,
// and their end. A session's marker (process-guard.ts PROCESS_MARKER_ENV) is
// in the environment of everything the session starts, so they are found also
// when no parent and no tracking is left, and after a restart of the office.
// Linux only: on another platform nothing is found.
//
// Known limits: a program that cleared its environment, and one of another OS
// user (sudo), are not found.

import { readFileSync } from "fs";
import {
  markerInEnviron,
  parseProcessMarker,
  type ProcessMarker,
} from "./process-guard.ts";
import { cleanName, type LeftProcess } from "./process-session-end.ts";
import { readProcTable, type ProcTable } from "./proc-table.ts";

// The input of the runner entry "marked-process-end".
export interface MarkedProcessRequest {
  office: string;
  // Agent ids, and stream ids of schedule runs: ProcessMarker.owner.
  owners: string[];
  // Only sessions with a process that started at or before this
  // (bootTicksNow). For a killed agent: one that is revived has the same
  // owner. Absent: every session.
  startedBefore?: string;
}

export interface MarkedProcess extends LeftProcess {
  starttime: string;
}

export interface MarkedProcessAnswer {
  // Every process that was found, with those that a signal ended.
  found: MarkedProcess[];
  // Those that go on.
  left: MarkedProcess[];
}

export interface MarkedProcessDeps {
  table: () => ProcTable;
  // The marker in the process's environment, or null.
  marker: (pid: number) => string | null;
  name: (pid: number) => string;
  kill: (pid: number, signal: NodeJS.Signals) => void;
  ownPid: number;
  sleep: (ms: number) => Promise<void>;
}

const REAL: MarkedProcessDeps = {
  table: () => readProcTable(),
  marker: (pid) => markerInEnviron("/proc", pid),
  name: (pid) => {
    try {
      return readFileSync(`/proc/${pid}/comm`, "utf8");
    } catch {
      return "";
    }
  },
  kill: (pid, signal) => void process.kill(pid, signal),
  ownPid: process.pid,
  sleep: (ms) => Bun.sleep(ms),
};
let deps = REAL;

// Tests replace parts; null restores the real ones.
export function setMarkedProcessDepsForTests(
  over: Partial<MarkedProcessDeps> | null,
): void {
  deps = over ? { ...REAL, ...over } : REAL;
}

export const pause = (ms: number): Promise<void> => deps.sleep(ms);

// This process and everything above it: the office or the runner may have
// been started from the shell of an agent.
function ownLine(table: ProcTable): Set<number> {
  const line = new Set<number>();
  for (let pid = deps.ownPid; pid > 0 && !line.has(pid);) {
    line.add(pid);
    pid = table.get(pid)?.ppid ?? 0;
  }
  return line;
}

const LOOK_AGAIN_MS = 50;
export const MARKED_TERM_MS = 2_000;
export const MARKED_KILL_MS = 2_000;

// Ends every process of those sessions: SIGTERM, and SIGKILL for what goes on
// after MARKED_TERM_MS.
export async function endMarkedProcesses(
  request: MarkedProcessRequest,
): Promise<MarkedProcessAnswer> {
  const { office, owners, startedBefore } = checkedMarkedRequest(request);
  const wanted = new Set(owners);
  const limit = startedBefore === undefined ? null : BigInt(startedBefore);
  // A child that a program starts between two looks has its marker.
  const sessions = new Set<string>();
  const found = new Map<number, MarkedProcess>();

  const lookOnce = (): MarkedProcess[] => {
    const table = deps.table();
    const spared = ownLine(table);
    const theirs: { pid: number; starttime: string; marker: string }[] = [];
    for (const [pid, { starttime, zombie }] of table) {
      if (zombie || spared.has(pid)) continue;
      const marker = deps.marker(pid);
      const parsed = marker === null ? null : parseProcessMarker(marker);
      if (!parsed || !isTheirs(parsed)) continue;
      theirs.push({ pid, starttime, marker: marker! });
      if (limit === null || BigInt(starttime) <= limit) sessions.add(marker!);
    }
    return theirs
      .filter(({ marker }) => sessions.has(marker))
      .map(({ pid, starttime }) => ({
        pid,
        starttime,
        name: cleanName(deps.name(pid)),
      }));
  };
  // "server" is the OpenCode server that sessions share, and an empty owner
  // is a child with no chat: neither is anyone's.
  const isTheirs = (marker: ProcessMarker) =>
    marker.office === office &&
    marker.kind === "session" &&
    marker.owner !== null &&
    wanted.has(marker.owner);
  const look = (): MarkedProcess[] => {
    let now = lookOnce();
    // A process that forks and exits during the read can hide its child.
    if (now.length === 0) now = lookOnce();
    for (const one of now) found.set(one.pid, one);
    return now;
  };
  // SIGTERM once to each: a second one makes some programs drop what they
  // save.
  const asked = new Set<string>();
  const signal = (pids: readonly MarkedProcess[], name: NodeJS.Signals) => {
    for (const { pid, starttime } of pids) {
      const key = `${pid} ${starttime}`;
      if (name === "SIGTERM" && asked.has(key)) continue;
      asked.add(key);
      try {
        deps.kill(pid, name);
      } catch {
        // Gone, or not ours to signal: the next look tells.
      }
    }
  };

  let left = look();
  for (
    let ms = 0;
    ms < MARKED_TERM_MS && left.length > 0;
    ms += LOOK_AGAIN_MS
  ) {
    signal(left, "SIGTERM");
    await deps.sleep(LOOK_AGAIN_MS);
    left = look();
  }
  for (
    let ms = 0;
    ms < MARKED_KILL_MS && left.length > 0;
    ms += LOOK_AGAIN_MS
  ) {
    signal(left, "SIGKILL");
    await deps.sleep(LOOK_AGAIN_MS);
    left = look();
  }
  return { found: [...found.values()], left };
}

// Those of `processes` that this process still sees running.
export function stillRunning(
  processes: readonly MarkedProcess[],
): MarkedProcess[] {
  if (processes.length === 0) return [];
  const table = deps.table();
  return processes.filter(({ pid, starttime }) => {
    const row = table.get(pid);
    return row?.starttime === starttime && !row.zombie;
  });
}

// ProcRow.starttime of a process that starts now.
export function bootTicksNow(): string | undefined {
  try {
    return uptimeTicks(readFileSync("/proc/uptime", "utf8"));
  } catch {
    return undefined;
  }
}

// The first number of /proc/uptime, in the unit of ProcRow.starttime. The
// kernel gives both in 1/100 s on every platform that Isomux runs on.
export function uptimeTicks(text: string): string | undefined {
  const digits = /^(\d+)\.(\d\d)\s/.exec(text);
  if (!digits) return undefined;
  // As digits: 66632.26 * 100 is 6663225.99… in floating point.
  return String(BigInt(digits[1] + digits[2]));
}

const TICKS = /^\d{1,20}$/;

// These throw on a malformed value.
export function checkedMarkedRequest(value: unknown): MarkedProcessRequest {
  const { office, owners, startedBefore } = (value ??
    {}) as Partial<MarkedProcessRequest>;
  if (
    typeof office !== "string" ||
    office === "" ||
    !Array.isArray(owners) ||
    !owners.every((owner) => typeof owner === "string" && owner !== "") ||
    (startedBefore !== undefined &&
      (typeof startedBefore !== "string" || !TICKS.test(startedBefore)))
  )
    throw new Error("not a request for marked processes");
  return {
    office,
    owners,
    ...(startedBefore !== undefined ? { startedBefore } : {}),
  };
}

export function checkedMarkedAnswer(value: unknown): MarkedProcessAnswer {
  const { found, left } = (value ?? {}) as Partial<MarkedProcessAnswer>;
  return { found: checkedList(found), left: checkedList(left) };
}

function checkedList(value: unknown): MarkedProcess[] {
  if (!Array.isArray(value)) throw new Error("not a list of processes");
  return value.map((item: unknown) => {
    const { pid, name, starttime } = (item ?? {}) as Partial<MarkedProcess>;
    if (
      !Number.isSafeInteger(pid) ||
      pid! <= 0 ||
      typeof name !== "string" ||
      typeof starttime !== "string" ||
      !TICKS.test(starttime)
    )
      throw new Error("not a process");
    return { pid: pid!, name: cleanName(name), starttime };
  });
}
