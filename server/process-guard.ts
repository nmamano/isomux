// Stops an agent session that has far more processes or threads than any
// normal work (task fa5594a5), so that a runaway chain of small processes ends
// alone and the office goes on. Linux only. It runs where the sessions are
// spawned: in the office, or in the agent runner. It starts no process.
//
// Below the limits here the kernel's own limit holds too, where a session has
// its own user namespace (process-isolation.ts, taskCap).

import { randomBytes } from "crypto";
import { readFileSync } from "fs";
import { cleanName } from "./process-session-end.ts";
import {
  childrenByParent,
  procPids,
  readProcRow,
  readProcTable,
  type ProcTable,
} from "./proc-table.ts";

// Processes of one session. Far above normal work: a type check, a UI build
// and four test shards at once were 23 processes and 178 threads.
export const SESSION_PROCESS_LIMIT = 1000;

// The env variable that names the session of a process, also after its parents
// are gone. "<office>.<kind>.<owner>.<random>": office is the same for every
// spawn of one office and differs between offices; owner is an agent id or a
// run id, or empty for a child with no chat.
export const PROCESS_MARKER_ENV = "ISOMUX_SPAWN_ID";

export interface ProcessMarker {
  office: string;
  // "server": one that several sessions share (OpenCode).
  kind: "session" | "server";
  owner: string | null;
}

export function mintProcessMarker(marker: ProcessMarker): string {
  const random = randomBytes(8).toString("hex");
  return [marker.office, marker.kind, marker.owner ?? "", random].join(".");
}

export function parseProcessMarker(text: string): ProcessMarker | null {
  const parts = text.split(".");
  if (parts.length < 4) return null;
  const [office, kind] = parts;
  if (!office || !parts.at(-1)) return null;
  if (kind !== "session" && kind !== "server") return null;
  return { office, kind, owner: parts.slice(2, -1).join(".") || null };
}

// The kernel limit of a session's tasks (threads count): more cores, more
// threads in normal tools.
export function sessionTaskCap(cores: number): number {
  return Math.max(2_048, 128 * cores);
}

// The kernel limit of a server that several sessions share.
export function sharedTaskCap(cores: number): number {
  return 4 * sessionTaskCap(cores);
}

// The guard stops at 90% of the cap, so that a session never sits at it.
export function taskStopAt(cap: number): number {
  return Math.floor(cap * 0.9);
}

export interface ProcessStop {
  // One per stop. A report and an exit frame of the same stop carry the same.
  stopId: string;
  marker: string;
  processes: number;
  threads: number;
  // "memory": memory-guard.ts, with `command`.
  reason: "processes" | "threads" | "memory";
  // "group": processes with no engine of their own among them, so the agent's
  // session goes on: one session of a shared server, or what an ended session
  // left behind. "command": one command, and all else goes on.
  scope: "session" | "group" | "server" | "command";
  // Its largest process, and the memory and swap of all its processes.
  command?: { name: string; bytes: number };
}

export interface GuardedSession {
  marker: string;
  rootPid: number;
  // rootPid is an outer bwrap: its end ends every process of the session.
  isolated: boolean;
  cap: number;
}

export interface SessionCount {
  marker: string;
  processes: number;
  threads: number;
  // pid -> start time, of the ones that a signal can still end.
  pids: Map<number, string>;
  // The marker of the shared server above these processes.
  server?: string;
}

// Whether the agent's engine ended with it.
export const stopEndsEngine = ({ scope }: ProcessStop): boolean =>
  scope === "session" || scope === "server";

// SessionCount with what the memory guard needs to know the engine.
export interface SessionProcesses extends SessionCount {
  // The process that a stop must not take for a command: the engine, or the
  // shared server. Undefined when it is gone.
  enginePid?: number;
}

type ReadMarker = (pid: number, starttime: string) => string | null;

// Processes per marker. A descendant of a session's root is that session's.
// For a process that no root reaches (an orphan, or a shared server's),
// readMarker decides, or else its nearest parent with a marker. It is called
// for those only, and only when the largest session plus all of them could
// meet a limit.
export function sessionCounts(
  table: ProcTable,
  sessions: readonly GuardedSession[],
  readMarker: ReadMarker,
): SessionCount[] {
  return countSessions(table, sessions, readMarker, false).counts;
}

interface Counted {
  counts: SessionCount[];
  // GuardRead's: exact when the markers were read, else with every process
  // that no root reaches added to the largest session.
  mostProcesses: number;
  mostThreads: number;
}

function countSessions(
  table: ProcTable,
  sessions: readonly GuardedSession[],
  readMarker: ReadMarker,
  // Read the markers whatever the counts are.
  force: boolean,
): Counted {
  const counts = new Map<string, SessionCount>();
  const add = (marker: string, pid: number, server?: string) => {
    const row = table.get(pid)!;
    let count = counts.get(marker);
    if (!count) {
      count = { marker, processes: 0, threads: 0, pids: new Map() };
      counts.set(marker, count);
    }
    count.processes += 1;
    count.threads += row.threads;
    if (!row.zombie) count.pids.set(pid, row.starttime);
    if (server !== undefined && server !== marker) count.server = server;
  };

  const children = childrenByParent(table);
  const roots = new Map(sessions.map((s) => [s.rootPid, s]));
  const reached = new Set<number>();
  for (const { marker, rootPid } of sessions) {
    if (!table.has(rootPid)) continue;
    const queue = [rootPid];
    for (const pid of queue) {
      if (reached.has(pid)) continue;
      reached.add(pid);
      add(marker, pid);
      // A session below another one is its own.
      for (const child of children.get(pid) ?? [])
        if (!roots.has(child)) queue.push(child);
    }
  }

  let mostProcesses = 0;
  let mostThreads = 0;
  let nearest = Infinity;
  for (const count of counts.values()) {
    mostProcesses = Math.max(mostProcesses, count.processes);
    mostThreads = Math.max(mostThreads, count.threads);
  }
  for (const { cap } of sessions) nearest = Math.min(nearest, taskStopAt(cap));
  if (nearest === Infinity) nearest = taskStopAt(sessionTaskCap(0));
  const loose = [...table.keys()].filter((pid) => !reached.has(pid));
  const allProcesses = mostProcesses + loose.length;
  let allThreads = mostThreads;
  for (const pid of loose) allThreads += table.get(pid)!.threads;
  if (!force && allProcesses < SESSION_PROCESS_LIMIT && allThreads < nearest)
    return {
      counts: [...counts.values()],
      mostProcesses: allProcesses,
      mostThreads: allThreads,
    };

  // What a loose process belongs to, and the shared server above it.
  interface Place {
    marker: string | null;
    server?: string;
  }
  const places = new Map<number, Place>();
  const nowhere: Place = { marker: null };
  for (const start of loose) {
    const path: number[] = [];
    let pid = start;
    // Up to a known place, the top of the table, or a session's tree.
    while (table.has(pid) && !places.has(pid) && !reached.has(pid)) {
      places.set(pid, nowhere);
      path.push(pid);
      pid = table.get(pid)!.ppid;
    }
    let above = places.get(pid) ?? nowhere;
    for (const member of path.reverse()) {
      const marker = readMarker(member, table.get(member)!.starttime);
      const place: Place = marker ? { ...above, marker } : above;
      if (marker && parseProcessMarker(marker)?.kind === "server")
        place.server = marker;
      places.set(member, place);
      above = place;
    }
  }
  for (const pid of loose) {
    const { marker, server } = places.get(pid)!;
    if (marker) add(marker, pid, server);
  }
  mostProcesses = 0;
  mostThreads = 0;
  for (const count of counts.values()) {
    mostProcesses = Math.max(mostProcesses, count.processes);
    mostThreads = Math.max(mostThreads, count.threads);
  }
  return { counts: [...counts.values()], mostProcesses, mostThreads };
}

export interface GuardRead {
  at: number;
  // Entries of /proc, and the task count of /proc/loadavg.
  entries: number;
  tasks: number;
  // The largest counts of that read (Counted).
  mostProcesses: number;
  mostThreads: number;
}

export const GUARD_TICK_MS = 1_000;
export const GUARD_FULL_READ_MS = 10_000;

// Could a session have reached a limit since the last full read?
export function needsFullRead(
  last: GuardRead | null,
  now: { at: number; entries: number; tasks: number },
  taskStop: number,
): boolean {
  return (
    last === null ||
    now.at - last.at >= GUARD_FULL_READ_MS ||
    now.entries - last.entries >= SESSION_PROCESS_LIMIT - last.mostProcesses ||
    now.tasks - last.tasks >= taskStop - last.mostThreads
  );
}

export interface ProcessGuardOptions {
  // This office's part of the markers; others are never touched.
  office: string;
  procRoot?: string;
  // This process and its ancestors are never signalled.
  selfPid?: number;
  cores?: number;
  now?: () => number;
  // Positive pids only, but for the group of an outer bwrap.
  signal?: (target: number, signal: NodeJS.Signals) => boolean;
  onStop: (stop: ProcessStop) => void;
  // Each full read, for the OOM stamp.
  onTable?: (table: ProcTable) => void;
}

export interface ProcessGuard {
  register(session: GuardedSession): void;
  // The root ended. Its processes that go on are still counted. With a pid:
  // only when it is still the root that is registered.
  rootExited(marker: string, rootPid?: number): void;
  // The last stop of a marker, for the exit frame of its root.
  stopOf(marker: string): ProcessStop | null;
  // The sessions of this office in this read, the markers read always.
  sessionsIn(table: ProcTable): SessionProcesses[];
  tick(): void;
}

// A runaway can start processes between a read and a signal, so a stop reads
// again: until a read finds no new one, then it kills, and then until a read
// finds none at all. The rest is left to the next tick.
const FREEZE_READS = 5;
const KILL_ROUNDS = 3;

interface ActiveStop {
  stop: ProcessStop;
  // Every marker whose processes end with it.
  markers: Set<string>;
}

export function createProcessGuard(options: ProcessGuardOptions): ProcessGuard {
  const procRoot = options.procRoot ?? "/proc";
  const selfPid = options.selfPid ?? process.pid;
  const cores = options.cores ?? 1;
  const now = options.now ?? Date.now;
  const signal = options.signal ?? sendSignal;
  const taskStop = taskStopAt(sessionTaskCap(cores));
  const serverStop = taskStopAt(sharedTaskCap(cores));

  const sessions = new Map<
    string,
    GuardedSession & { starttime: string | undefined }
  >();
  const stops = new Map<string, ProcessStop>();
  const active = new Map<string, ActiveStop>();
  // A process's environment is read once: a machine can have many processes
  // of other programs.
  const markers = new Map<number, { starttime: string; own: string | null }>();
  let last: GuardRead | null = null;
  // This process and its ancestors.
  let kept = new Set<number>();

  function readMarker(pid: number, starttime: string): string | null {
    if (kept.has(pid)) return null;
    const known = markers.get(pid);
    if (known?.starttime === starttime) return known.own;
    const own = markerInEnviron(procRoot, pid);
    markers.set(pid, { starttime, own });
    return own;
  }

  function readTable(): ProcTable {
    const table = readProcTable(procRoot);
    use(table);
    return table;
  }

  function use(table: ProcTable): void {
    kept = keptPids(table, selfPid);
    for (const pid of markers.keys()) if (!table.has(pid)) markers.delete(pid);
  }

  const nameOf = (pid: number): string => {
    try {
      return readFileSync(`${procRoot}/${pid}/comm`, "utf8").trim();
    } catch {
      return "";
    }
  };

  // The engine of a session: its root, or in a PID namespace the command
  // inside (outer bwrap, the namespace's init, the command). The init also
  // takes orphans, so the first of its children counts, by start time: pids
  // there can start again from the lowest. Of a shared server the root is not
  // registered, since another process started it.
  function engineOf(
    { marker, pids }: SessionCount,
    table: ProcTable,
    children: Map<number, number[]>,
  ): number | undefined {
    const first = (among: Iterable<number>): number | undefined =>
      [...among].reduce<number | undefined>(
        (best, pid) =>
          best === undefined ||
          BigInt(table.get(pid)!.starttime) < BigInt(table.get(best)!.starttime)
            ? pid
            : best,
        undefined,
      );
    let pid: number | undefined;
    if (parseProcessMarker(marker)?.kind === "server")
      pid = first(
        [...pids.keys()].filter((each) => !pids.has(table.get(each)!.ppid)),
      );
    else pid = sessions.get(marker)?.rootPid;
    if (pid === undefined || !pids.has(pid)) return undefined;
    const below = (parent: number) =>
      (children.get(parent) ?? []).filter((each) => pids.has(each));
    for (let depth = 0; depth < 2 && nameOf(pid) === "bwrap"; depth++) {
      const inner = first(below(pid));
      if (inner === undefined) return undefined;
      pid = inner;
    }
    // Codex's launcher script becomes the engine, but under a Bun without
    // execve it starts it as a child.
    if (nameOf(pid) === "bun")
      return (
        first(below(pid).filter((each) => nameOf(each) === "codex")) ?? pid
      );
    return pid;
  }

  const ours = (marker: string) =>
    parseProcessMarker(marker)?.office === options.office;

  function count(force: boolean, table = readTable()): Counted {
    const counted = countSessions(
      table,
      // A root's pid can be another process's by now.
      [...sessions.values()].filter(
        ({ rootPid, starttime }) => table.get(rootPid)?.starttime === starttime,
      ),
      readMarker,
      force,
    );
    return {
      ...counted,
      counts: counted.counts.filter(({ marker }) => ours(marker)),
    };
  }

  // The same process as in the read, and one that a stop may signal.
  function send(pid: number, starttime: string, sig: NodeJS.Signals): void {
    if (pid <= 1 || kept.has(pid)) return;
    if (readProcRow(procRoot, pid)?.starttime === starttime) signal(pid, sig);
  }

  // Ends every process of the stop. False when some may be left.
  function kill(stop: ActiveStop, found: Counted): boolean {
    let counts = found.counts;
    const mine = () => {
      const pids = new Map<number, string>();
      for (const each of counts)
        if (stop.markers.has(each.marker))
          for (const [pid, starttime] of each.pids) pids.set(pid, starttime);
      return pids;
    };
    // An outer bwrap takes its whole namespace with it, at once. What it
    // leaves for a moment is the kernel's to end.
    const session = sessions.get(stop.stop.marker);
    if (session?.isolated) {
      const { rootPid } = session;
      const starttime = mine().get(rootPid);
      if (
        starttime !== undefined &&
        rootPid > 1 &&
        !kept.has(rootPid) &&
        readProcRow(procRoot, rootPid)?.starttime === starttime
      ) {
        if (!signal(-rootPid, "SIGKILL")) signal(rootPid, "SIGKILL");
        return false;
      }
    }
    for (let round = 0; round < KILL_ROUNDS; round++) {
      const frozen = new Map<number, string>();
      for (let read = 0; read < FREEZE_READS; read++) {
        const fresh = [...mine()].filter(
          ([pid, starttime]) => frozen.get(pid) !== starttime,
        );
        if (fresh.length === 0) break;
        for (const [pid, starttime] of fresh) {
          send(pid, starttime, "SIGSTOP");
          frozen.set(pid, starttime);
        }
        ({ counts } = count(true));
      }
      if (frozen.size === 0) return true;
      for (const [pid, starttime] of frozen) send(pid, starttime, "SIGKILL");
      ({ counts } = count(true));
      // None can be ended (root's, or stuck in the kernel): more reads in this
      // tick would only hold the loop.
      const left = mine();
      if ([...frozen].every(([pid, starttime]) => left.get(pid) === starttime))
        return false;
    }
    return mine().size === 0;
  }

  // What is over a limit in this read, one entry per stop.
  function over(counts: readonly SessionCount[]): ActiveStop[] {
    const found: ActiveStop[] = [];
    const add = (
      { marker, processes, threads }: SessionCount,
      reason: ProcessStop["reason"],
      scope: ProcessStop["scope"],
      also: Iterable<string> = [],
    ) => {
      const stop: ProcessStop = {
        stopId: randomBytes(8).toString("hex"),
        ...{ marker, processes, threads, reason, scope },
      };
      found.push({ stop, markers: new Set([marker, ...also]) });
    };
    // The sessions of each shared server, its own processes among them.
    const servers = new Map<string, SessionCount[]>();
    for (const each of counts) {
      const server =
        each.server ??
        (parseProcessMarker(each.marker)?.kind === "server"
          ? each.marker
          : undefined);
      if (server === undefined) continue;
      servers.set(server, [...(servers.get(server) ?? []), each]);
    }
    const stopOne = (each: SessionCount, reason: ProcessStop["reason"]) => {
      const group = servers.get(each.marker);
      if (group)
        add(
          each,
          reason,
          "server",
          group.map((g) => g.marker),
        );
      else {
        const ownRoot = !each.server && sessions.has(each.marker);
        add(each, reason, ownRoot ? "session" : "group");
      }
    };
    for (const each of counts) {
      const limit = taskStopAt(
        sessions.get(each.marker)?.cap ?? sessionTaskCap(cores),
      );
      if (each.processes >= SESSION_PROCESS_LIMIT) stopOne(each, "processes");
      else if (each.threads >= limit) stopOne(each, "threads");
    }
    for (const group of servers.values()) {
      if (group.some((g) => found.some((f) => f.markers.has(g.marker))))
        continue;
      if (threadsOf(group) < serverStop) continue;
      stopOne(
        group.reduce((a, b) => (b.threads > a.threads ? b : a)),
        "threads",
      );
    }
    return found;
  }

  function serverThreads(counts: readonly SessionCount[]): number {
    const sums = new Map<string, number>();
    for (const { marker, server, threads } of counts) {
      const key = server ?? marker;
      sums.set(key, (sums.get(key) ?? 0) + threads);
    }
    return Math.max(0, ...sums.values());
  }

  function report(stop: ProcessStop): void {
    try {
      options.onStop(stop);
    } catch (error) {
      console.error("[process-guard] a stop could not be reported:", error);
    }
  }

  return {
    register(session) {
      const starttime = readProcRow(procRoot, session.rootPid)?.starttime;
      sessions.set(session.marker, { ...session, starttime });
    },
    rootExited(marker, rootPid = sessions.get(marker)?.rootPid) {
      if (sessions.get(marker)?.rootPid === rootPid) sessions.delete(marker);
    },
    stopOf: (marker) => stops.get(marker) ?? null,
    sessionsIn(table) {
      use(table);
      const children = childrenByParent(table);
      return count(true, table).counts.map((each) => ({
        ...each,
        enginePid: engineOf(each, table, children),
      }));
    },
    tick() {
      const at = now();
      const entries = procPids(procRoot).length;
      const tasks = machineTasks(procRoot);
      if (
        active.size === 0 &&
        !needsFullRead(last, { at, entries, tasks }, taskStop)
      ) {
        // Growth counts from the lowest point since the read.
        last!.entries = Math.min(last!.entries, entries);
        last!.tasks = Math.min(last!.tasks, tasks);
        return;
      }
      const table = readTable();
      try {
        options.onTable?.(table);
      } catch (error) {
        console.error("[process-guard] the table's reader failed:", error);
      }
      const counted = count(active.size > 0, table);
      last = {
        ...{ at, entries, tasks },
        mostProcesses: counted.mostProcesses,
        // A shared server has a limit of its own: as near to it as this.
        mostThreads: Math.max(
          counted.mostThreads,
          serverThreads(counted.counts) - (serverStop - taskStop),
        ),
      };
      // Before the kills: `counted` still has what they end now.
      const stopping = new Set(
        [...active.values()].flatMap((stop) => [...stop.markers]),
      );
      for (const [marker, stop] of active)
        if (kill(stop, counted)) active.delete(marker);
      for (const found of over(counted.counts)) {
        const { marker } = found.stop;
        if (stopping.has(marker)) continue;
        stops.set(marker, found.stop);
        // Until a read finds none of its processes.
        if (!kill(found, counted)) active.set(marker, found);
        report(found.stop);
      }
    },
  };
}

// A stop that came over a wire, from a runner that a member can control: a
// copy with the known fields only, or null.
export function checkedProcessStop(value: unknown): ProcessStop | null {
  if (typeof value !== "object" || value === null) return null;
  const { stopId, marker, processes, threads, reason, scope, command } =
    value as Record<keyof ProcessStop, unknown>;
  const text = (v: unknown): v is string =>
    typeof v === "string" && v.length > 0 && v.length <= 300;
  const amount = (v: unknown): v is number =>
    Number.isSafeInteger(v) && (v as number) >= 0;
  if (!text(stopId) || !text(marker) || !parseProcessMarker(marker))
    return null;
  if (!amount(processes) || !amount(threads)) return null;
  if (
    scope !== "session" &&
    scope !== "group" &&
    scope !== "server" &&
    scope !== "command"
  )
    return null;
  const stop: Omit<ProcessStop, "reason"> = {
    ...{ stopId, marker, processes, threads, scope },
  };
  if (reason === "processes" || reason === "threads")
    return { ...stop, reason };
  if (reason !== "memory" || typeof command !== "object" || command === null)
    return null;
  const { name, bytes } = command as Record<"name" | "bytes", unknown>;
  if (typeof name !== "string" || !amount(bytes)) return null;
  // The name goes into the agent's note.
  return { ...stop, reason, command: { name: cleanName(name), bytes } };
}

// The environment with a marker of `office`. With an owner always a new one:
// the one it has can be another session's, from the shell that started this
// office. With none, the one it has stays: a host marks a child again.
export function withProcessMarker<T extends Record<string, string | undefined>>(
  env: T,
  marker: ProcessMarker,
): T {
  const text = env[PROCESS_MARKER_ENV];
  if (
    marker.owner === null &&
    text &&
    parseProcessMarker(text)?.office === marker.office
  )
    return env;
  // A spread keeps the member's tag (agent-host.ts MEMBER_ENV).
  return { ...env, [PROCESS_MARKER_ENV]: mintProcessMarker(marker) };
}

// The marker that this process was started with, or null.
let inherited: string | null = null;

// For the start of an office and of a runner: a marker in its own environment
// is of the session whose shell started it, and every child would inherit it.
// Bun.spawn without `env` gives a child the environment of the start, so the
// guard takes that marker for none.
export function dropOwnProcessMarker(): void {
  inherited = process.env[PROCESS_MARKER_ENV] ?? null;
  delete process.env[PROCESS_MARKER_ENV];
}

const threadsOf = (counts: readonly SessionCount[]): number =>
  counts.reduce((sum, { threads }) => sum + threads, 0);

// Never signalled: init, `selfPid` and its ancestors.
export function keptPids(table: ProcTable, selfPid: number): Set<number> {
  const kept = new Set([0, 1]);
  for (
    let pid: number | undefined = selfPid;
    pid !== undefined && !kept.has(pid);
    pid = table.get(pid)?.ppid
  )
    kept.add(pid);
  return kept;
}

export function sendSignal(target: number, sig: NodeJS.Signals): boolean {
  try {
    process.kill(target, sig);
    return true;
  } catch {
    return false;
  }
}

// The marker a process was started with, whichever office's. Null for none, a
// text that is no marker, the one this process inherited, and a process of
// another user.
export function markerInEnviron(procRoot: string, pid: number): string | null {
  let raw: string;
  try {
    raw = readFileSync(`${procRoot}/${pid}/environ`, "utf8");
  } catch {
    return null;
  }
  const name = `${PROCESS_MARKER_ENV}=`;
  const entry = raw.split("\0").find((line) => line.startsWith(name));
  const marker = entry?.slice(name.length);
  if (!marker || marker === inherited) return null;
  return parseProcessMarker(marker) ? marker : null;
}

// The tasks of the whole machine, from the fourth field of loadavg; 0 when it
// cannot be read, and then the timed read finds the threads.
function machineTasks(procRoot: string): number {
  try {
    const text = readFileSync(`${procRoot}/loadavg`, "utf8");
    return Number(/\d+\/(\d+)/.exec(text)?.[1] ?? 0);
  } catch {
    return 0;
  }
}
