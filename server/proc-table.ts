// One read of the process table, shared by the OOM stamp (oom-stamp.ts) and
// the process guard (process-guard.ts).

import { readdirSync, readFileSync } from "fs";

export interface ProcRow {
  ppid: number;
  // Field 22 of stat. A pid alone can be recycled; with it, it cannot.
  starttime: string;
  threads: number;
  // The session id: the pid of the process that made the session.
  sid?: number;
  // Dead, and not yet collected by its parent.
  zombie?: boolean;
}

export type ProcTable = Map<number, ProcRow>;

// One process, or null when it is gone. Everything up to the last ") " is
// dropped first: field 2 is the process name, which may hold both spaces and
// parentheses. After that, stat field N is at index N-3.
export function readProcRow(procRoot: string, pid: number): ProcRow | null {
  let raw: string;
  try {
    raw = readFileSync(`${procRoot}/${pid}/stat`, "utf8");
  } catch {
    return null;
  }
  const close = raw.lastIndexOf(") ");
  if (close < 0) return null;
  const fields = raw.slice(close + 2).split(" ");
  const ppid = Number(fields[1]);
  const sid = Number(fields[3]);
  const threads = Number(fields[17]);
  const starttime = fields[19]?.trim();
  if (!Number.isInteger(ppid) || !starttime) return null;
  return {
    ppid,
    starttime,
    threads: Number.isInteger(threads) ? threads : 1,
    ...(Number.isInteger(sid) ? { sid } : {}),
    ...(fields[0] === "Z" ? { zombie: true } : {}),
  };
}

// The pids in procRoot; none when it cannot be read.
export function procPids(procRoot = "/proc"): number[] {
  try {
    return readdirSync(procRoot)
      .filter((entry) => /^\d+$/.test(entry))
      .map(Number);
  } catch {
    return [];
  }
}

export function readProcTable(procRoot = "/proc"): ProcTable {
  const table: ProcTable = new Map();
  for (const pid of procPids(procRoot)) {
    const row = readProcRow(procRoot, pid);
    if (row) table.set(pid, row);
  }
  return table;
}

export function childrenByParent(table: ProcTable): Map<number, number[]> {
  const children = new Map<number, number[]>();
  for (const [pid, { ppid }] of table) {
    const siblings = children.get(ppid);
    if (siblings) siblings.push(pid);
    else children.set(ppid, [pid]);
  }
  return children;
}
