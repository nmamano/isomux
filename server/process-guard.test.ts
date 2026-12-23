// The process guard (server/process-guard.ts) against a fake machine: a fake
// /proc and a recorded kill that acts on it. No test here signals a real
// process; the real runaway runs only in a container (task fa5594a5).
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  createProcessGuard,
  dropOwnProcessMarker,
  mintProcessMarker,
  parseProcessMarker,
  PROCESS_MARKER_ENV,
  sessionCounts,
  sessionTaskCap,
  sharedTaskCap,
  type ProcessGuard,
  type ProcessStop,
} from "./process-guard.ts";
import type { ProcTable } from "./proc-table.ts";

const OFFICE = "office1";
const CORES = 8;
const SELF = 500;
const SELF_PARENT = 400;

interface FakeProcess {
  ppid: number;
  start: number;
  threads: number;
  marker: string | null;
}

let root: string;
let processes: Map<number, FakeProcess>;
let signals: { target: number; signal: NodeJS.Signals }[];
// Runs before a signal acts, as another process would between two calls.
let beforeSignal: (target: number, signal: NodeJS.Signals) => void;
// Processes that no signal of this office ends.
let unkillable: Set<number>;
let reads: number;
let stops: ProcessStop[];
let clock: number;
let nextPid: number;

function put(pid: number, p: FakeProcess): void {
  processes.set(pid, p);
  const dir = join(root, String(pid));
  mkdirSync(dir, { recursive: true });
  // Field 3 on, as the kernel writes them: state, parent (4), threads (20),
  // start time (22).
  const fields = Array(22).fill("0");
  fields[0] = "S";
  fields[1] = String(p.ppid);
  fields[17] = String(p.threads);
  fields[19] = String(p.start);
  writeFileSync(
    join(dir, "stat"),
    `${pid} (we) ird 7 (x) ${fields.join(" ")}\n`,
  );
  // The marker's name inside another variable's value is not a marker.
  writeFileSync(
    join(dir, "environ"),
    [
      "HOME=/home/x",
      `NOTE=${PROCESS_MARKER_ENV}=x`,
      ...(p.marker === null ? [] : [`${PROCESS_MARKER_ENV}=${p.marker}`]),
      "",
    ].join("\0"),
  );
}

function loadavg(): void {
  const tasks = [...processes.values()].reduce((n, p) => n + p.threads, 0);
  writeFileSync(
    join(root, "loadavg"),
    `0.10 0.20 0.30 1/${tasks} ${nextPid}\n`,
  );
}

// `count` processes, each a child of `parent`. Returns their pids.
function start(
  count: number,
  opts: { parent?: number; marker?: string | null; threads?: number } = {},
): number[] {
  const pids: number[] = [];
  for (let i = 0; i < count; i++) {
    const pid = nextPid++;
    put(pid, {
      ppid: opts.parent ?? 1,
      start: 10_000 + pid,
      threads: opts.threads ?? 1,
      marker: opts.marker ?? null,
    });
    pids.push(pid);
  }
  loadavg();
  return pids;
}

function end(pid: number): void {
  processes.delete(pid);
  rmSync(join(root, String(pid)), { recursive: true, force: true });
  for (const [child, p] of processes)
    if (p.ppid === pid) put(child, { ...p, ppid: 1 });
}

function treeOf(pid: number): number[] {
  const tree = [pid];
  for (const parent of tree)
    for (const [child, p] of processes) if (p.ppid === parent) tree.push(child);
  return tree;
}

function signal(target: number, sig: NodeJS.Signals): boolean {
  beforeSignal(target, sig);
  signals.push({ target, signal: sig });
  if (!processes.has(Math.abs(target)) || unkillable.has(target)) return false;
  if (sig === "SIGKILL") {
    // A group signal here is one to an outer bwrap: its namespace ends.
    for (const pid of target < 0 ? treeOf(-target) : [target]) end(pid);
    loadavg();
  }
  return true;
}

function newGuard(
  onStop: (stop: ProcessStop) => void = (stop) => stops.push(stop),
): ProcessGuard {
  return createProcessGuard({
    office: OFFICE,
    procRoot: root,
    selfPid: SELF,
    cores: CORES,
    now: () => clock,
    signal,
    onStop,
    onTable: () => reads++,
  });
}

function markerOf(owner: string, office = OFFICE): string {
  return mintProcessMarker({ office, kind: "session", owner });
}

// A session whose root is a child of the office, with `count` processes in
// its tree, the root (and bwrap's init) among them.
function session(
  guard: ProcessGuard,
  owner: string,
  count: number,
  opts: { isolated?: boolean; threads?: number } = {},
): { marker: string; rootPid: number; pids: number[] } {
  const marker = markerOf(owner);
  const [rootPid] = start(1, { parent: SELF, marker });
  let parent = rootPid;
  if (opts.isolated) [parent] = start(1, { parent: rootPid, marker });
  start(count - (opts.isolated ? 2 : 1), {
    parent,
    marker,
    threads: opts.threads,
  });
  guard.register({
    marker,
    rootPid,
    isolated: opts.isolated === true,
    cap: sessionTaskCap(CORES),
  });
  return { marker, rootPid, pids: treeOf(rootPid) };
}

function alive(pids: number[]): number {
  return pids.filter((pid) => processes.has(pid)).length;
}

function ticks(guard: ProcessGuard, count: number): void {
  for (let i = 0; i < count; i++) {
    guard.tick();
    clock += 1_000;
  }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "process-guard-"));
  processes = new Map();
  signals = [];
  beforeSignal = () => {};
  unkillable = new Set();
  reads = 0;
  stops = [];
  clock = 1_000_000;
  nextPid = 1_000;
  const system = { start: 1, threads: 1, marker: null };
  put(1, { ...system, ppid: 0 });
  put(SELF_PARENT, { ...system, ppid: 1 });
  put(SELF, { ...system, ppid: SELF_PARENT, threads: 20 });
  loadavg();
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("a session over the process limit", () => {
  it("ends an isolated session through its bwrap, and no other", () => {
    const guard = newGuard();
    const runaway = session(guard, "agent-a", 1_010, { isolated: true });
    const near = session(guard, "agent-b", 990, { isolated: true });
    expect(guard.stopOf(runaway.marker)).toBeNull();
    guard.tick();
    expect(alive(runaway.pids)).toBe(0);
    expect(alive(near.pids)).toBe(990);
    expect(signals).toEqual([{ target: -runaway.rootPid, signal: "SIGKILL" }]);
    expect(stops).toHaveLength(1);
    expect(stops[0]).toMatchObject({
      marker: runaway.marker,
      processes: 1_010,
      reason: "processes",
      scope: "session",
    });
    expect(guard.stopOf(runaway.marker)).toEqual(stops[0]);
    expect(guard.stopOf(near.marker)).toBeNull();
  });

  it("without isolation counts the orphans too, and freezes all before it kills one", () => {
    const guard = newGuard();
    const runaway = session(guard, "agent-a", 500);
    const orphans = start(510, { marker: runaway.marker });
    const other = session(guard, "agent-b", 20);
    const foreign = start(30);
    guard.tick();
    expect(alive([...runaway.pids, ...orphans])).toBe(0);
    expect(alive([...other.pids, ...foreign, 1, SELF_PARENT, SELF])).toBe(53);
    // One process each: a group signal could reach a stranger's group.
    const mine = new Set([...runaway.pids, ...orphans]);
    expect(signals.filter((s) => !mine.has(s.target))).toEqual([]);
    const firstKill = signals.findIndex((s) => s.signal === "SIGKILL");
    const frozen = new Set(
      signals
        .slice(0, firstKill)
        .filter((s) => s.signal === "SIGSTOP")
        .map((s) => s.target),
    );
    expect(frozen.size).toBe(1_010);
    expect(stops).toHaveLength(1);
    expect(stops[0]).toMatchObject({
      marker: runaway.marker,
      processes: 1_010,
      scope: "session",
    });
  });

  it("ends the orphans of a session whose root is gone", () => {
    const guard = newGuard();
    const { marker, rootPid } = session(guard, "agent-a", 1);
    guard.tick();
    end(rootPid);
    guard.rootExited(marker);
    const orphans = start(1_010, { marker });
    // Children with a cleared environment still belong to their parent.
    const cleared = start(40, { parent: orphans[0] });
    ticks(guard, 1);
    expect(alive([...orphans, ...cleared])).toBe(0);
    // Not "session": the agent can have a new one by now, which goes on.
    expect(stops.map((s) => [s.marker, s.scope])).toEqual([[marker, "group"]]);
  });

  it("never touches the processes of another office of the same user", () => {
    const guard = newGuard();
    const theirs = start(1_010, { marker: markerOf("agent-a", "office2") });
    const ours = start(1_010, { marker: markerOf("agent-a") });
    ticks(guard, 2);
    expect(alive(ours)).toBe(0);
    expect(alive(theirs)).toBe(1_010);
    expect(stops).toHaveLength(1);
  });

  it("never signals itself or its parents, whatever marker they carry", () => {
    const guard = newGuard();
    const marker = markerOf("agent-a");
    for (const pid of [SELF_PARENT, SELF])
      put(pid, { ...processes.get(pid)!, marker });
    const orphans = start(1_010, { marker });
    ticks(guard, 2);
    expect(alive(orphans)).toBe(0);
    expect(alive([SELF_PARENT, SELF])).toBe(2);
    expect(
      signals.filter((s) => [SELF_PARENT, SELF].includes(Math.abs(s.target))),
    ).toEqual([]);
  });
});

describe("a session near its task limit", () => {
  it("is stopped for its threads, with few processes", () => {
    const guard = newGuard();
    // 90% of 2048 is 1843.2.
    const over = session(guard, "agent-a", 171, { threads: 11 });
    const under = session(guard, "agent-b", 160, { threads: 11 });
    guard.tick();
    expect(alive(over.pids)).toBe(0);
    expect(alive(under.pids)).toBe(160);
    expect(stops).toHaveLength(1);
    expect(stops[0]).toMatchObject({
      marker: over.marker,
      processes: 171,
      threads: 1 + 170 * 11,
      reason: "threads",
    });
  });
});

describe("processes that change during a stop", () => {
  it.each(["SIGSTOP", "SIGKILL"] as const)(
    "leaves a pid alone that a stranger got at the first %s",
    (phase) => {
      const guard = newGuard();
      const { marker } = session(guard, "agent-a", 1);
      const orphans = start(1_010, { marker });
      let recycled = 0;
      let before = 0;
      beforeSignal = (target, sig) => {
        if (recycled || sig !== phase) return;
        recycled = orphans.find((pid) => pid !== target)!;
        before = signals.filter((s) => s.target === recycled).length;
        put(recycled, { ppid: 1, start: 99_999_999, threads: 1, marker: null });
      };
      ticks(guard, 3);
      expect(recycled).not.toBe(0);
      expect(alive(orphans.filter((pid) => pid !== recycled))).toBe(0);
      expect(processes.has(recycled)).toBe(true);
      expect(signals.filter((s) => s.target === recycled)).toHaveLength(before);
    },
  );

  it("ends the processes that start while it stops the others, as one stop", () => {
    const guard = newGuard();
    const { marker } = session(guard, "agent-a", 1);
    const orphans = start(1_010, { marker });
    // Five chains: each link starts the next one just before its signal, more
    // of them than one tick follows.
    const generation = new Map(orphans.slice(0, 5).map((pid) => [pid, 0]));
    const born: number[] = [];
    beforeSignal = (target) => {
      const g = generation.get(target);
      if (g === undefined || g === 40) return;
      generation.delete(target);
      const [child] = start(1, { parent: target, marker });
      generation.set(child, g + 1);
      born.push(child);
    };
    ticks(guard, 5);
    expect(born).toHaveLength(5 * 40);
    expect(alive([...orphans, ...born])).toBe(0);
    expect(stops).toHaveLength(1);
  });

  it("tries once a tick to end what cannot be ended, and ends it when it can", () => {
    const guard = newGuard();
    const orphans = start(1_010, { marker: markerOf("agent-a") });
    unkillable = new Set(orphans);
    ticks(guard, 2);
    for (const pid of [orphans[0], orphans[1_009]])
      expect(
        signals.filter((s) => s.target === pid && s.signal === "SIGKILL"),
      ).toHaveLength(2);
    unkillable = new Set();
    ticks(guard, 1);
    expect(alive(orphans)).toBe(0);
    expect(stops).toHaveLength(1);
  });

  it("reports each stop when the listener throws", () => {
    const seen: string[] = [];
    const guard = newGuard((stop) => {
      seen.push(stop.marker);
      throw new Error("listener");
    });
    const a = session(guard, "agent-a", 1_010, { isolated: true });
    const b = session(guard, "agent-b", 1_010, { isolated: true });
    guard.tick();
    expect(seen.sort()).toEqual([a.marker, b.marker].sort());
    expect(alive([...a.pids, ...b.pids])).toBe(0);
  });
});

// The OpenCode server of several sessions: its helper is gone, so its root is
// an orphan that only its marker names, and nothing registers it.
describe("a server that sessions share", () => {
  function server(threads = 1): { marker: string; init: number; pid: number } {
    const marker = mintProcessMarker({
      office: OFFICE,
      kind: "server",
      owner: null,
    });
    const [outer] = start(1, { marker });
    const [init] = start(1, { parent: outer, marker });
    const [pid] = start(1, { parent: init, marker, threads });
    return { marker, init, pid };
  }

  it("goes on when one of its sessions is stopped, and so do the others", () => {
    const guard = newGuard();
    const { init, pid } = server();
    const marker = markerOf("agent-a");
    const shell = start(300, { parent: pid, marker });
    const orphans = start(300, { parent: init, marker });
    // Started with a cleared environment below the session's own shell.
    const cleared = start(450, { parent: shell[0] });
    const other = start(23, { parent: pid, marker: markerOf("agent-b") });
    guard.tick();
    expect(alive([...shell, ...orphans, ...cleared])).toBe(0);
    expect(alive([init, pid, ...other])).toBe(25);
    expect(stops).toHaveLength(1);
    expect(stops[0]).toMatchObject({
      marker,
      processes: 1_050,
      reason: "processes",
      scope: "group",
    });
  });

  it("reports a second runaway of the same session as a stop of its own", () => {
    const guard = newGuard();
    const { pid } = server();
    const marker = markerOf("agent-a");
    start(1_010, { parent: pid, marker });
    ticks(guard, 11);
    const again = start(1_010, { parent: pid, marker });
    ticks(guard, 11);
    expect(alive(again)).toBe(0);
    expect(stops.map((s) => s.marker)).toEqual([marker, marker]);
    expect(stops[0].stopId).not.toBe(stops[1].stopId);
  });

  it("leaves twelve busy sessions alone, over the limit of one together", () => {
    const guard = newGuard();
    const { pid } = server();
    const all = Array.from({ length: 12 }, (_, i) =>
      start(20, { parent: pid, marker: markerOf(`agent-${i}`), threads: 9 }),
    ).flat();
    // The guard is awake: a runaway beside the server is stopped.
    const runaway = session(guard, "agent-x", 1_010, { isolated: true });
    guard.tick();
    expect(stops.map((s) => s.marker)).toEqual([runaway.marker]);
    expect(alive([...all, pid])).toBe(241);
  });

  it("near its own limit loses its largest session only", () => {
    const guard = newGuard();
    const { pid } = server(200);
    const others = [1, 2, 3].flatMap((i) =>
      start(20, { parent: pid, marker: markerOf(`agent-${i}`), threads: 90 }),
    );
    const marker = markerOf("agent-large");
    const largest = start(20, { parent: pid, marker, threads: 92 });
    guard.tick();
    expect(alive(largest)).toBe(0);
    expect(alive([pid, ...others])).toBe(61);
    expect(stops).toHaveLength(1);
    expect(stops[0]).toMatchObject({
      marker,
      reason: "threads",
      scope: "group",
    });
  });

  it("is stopped itself when the runaway is its own", () => {
    const guard = newGuard();
    const { marker, pid } = server();
    const own = start(1_010, { parent: pid, marker });
    // It takes the sessions on it along.
    const onIt = start(5, { parent: pid, marker: markerOf("agent-a") });
    const other = session(guard, "agent-b", 20);
    ticks(guard, 2);
    expect(alive([pid, ...own, ...onIt])).toBe(0);
    expect(alive(other.pids)).toBe(20);
    expect(stops).toHaveLength(1);
    expect(stops[0]).toMatchObject({ marker, scope: "server" });
  });
});

describe("how often the guard reads the whole table", () => {
  it("is every ten seconds while nothing grows, also on a machine with many processes", () => {
    const guard = newGuard();
    start(1_500);
    session(guard, "agent-a", 10);
    ticks(guard, 10);
    expect(reads).toBe(1);
    ticks(guard, 1);
    expect(reads).toBe(2);
    start(100);
    ticks(guard, 1);
    expect(reads).toBe(2);
  });

  it("is at once when the machine gains the processes a session lacks to the limit", () => {
    const guard = newGuard();
    const { marker } = session(guard, "agent-a", 600);
    ticks(guard, 1);
    const orphans = start(410, { marker });
    ticks(guard, 1);
    expect(alive(orphans)).toBe(0);
    expect(stops).toHaveLength(1);
  });

  it("is at once when the machine gains the threads a session lacks to the limit", () => {
    const guard = newGuard();
    const { marker, pids } = session(guard, "agent-a", 20, { threads: 60 });
    ticks(guard, 1);
    for (const pid of pids) put(pid, { ...processes.get(pid)!, threads: 100 });
    loadavg();
    ticks(guard, 1);
    expect(stops.map((s) => [s.marker, s.reason])).toEqual([
      [marker, "threads"],
    ]);
  });
});

describe("whose environment is read", () => {
  const row = (ppid: number) => ({ ppid, starttime: "7", threads: 1 });

  it("is nobody's below the limits, and above them only an orphan's", () => {
    const marker = markerOf("agent-a");
    const table: ProcTable = new Map([[10, row(SELF)]]);
    for (let pid = 11; pid < 31; pid++) table.set(pid, row(10));
    for (let pid = 100; pid < 120; pid++) table.set(pid, row(1));
    const sessions = [
      { marker, rootPid: 10, isolated: false, cap: sessionTaskCap(CORES) },
    ];
    const read: number[] = [];
    const count = () =>
      sessionCounts(table, sessions, (pid) => {
        read.push(pid);
        return pid >= 1_000 ? marker : null;
      }).find((c) => c.marker === marker);
    expect(count()).toMatchObject({ processes: 21, threads: 21 });
    expect(read).toEqual([]);
    for (let pid = 1_000; pid < 2_010; pid++) table.set(pid, row(1));
    expect(count()?.processes).toBe(21 + 1_010);
    expect(read).toContain(1_000);
    expect(read.filter((pid) => pid <= 30)).toEqual([]);
  });
});

describe("the marker", () => {
  it("gives back what it was made from, and differs for each spawn", () => {
    for (const marker of [
      { office: OFFICE, kind: "session" as const, owner: "agent-17-ab" },
      { office: OFFICE, kind: "session" as const, owner: null },
      { office: OFFICE, kind: "server" as const, owner: null },
    ]) {
      const text = mintProcessMarker(marker);
      expect(parseProcessMarker(text)).toEqual(marker);
      expect(mintProcessMarker(marker)).not.toBe(text);
    }
  });

  // An office that an agent's shell started: its children can carry the marker
  // of that agent's session, and are nobody's runaway.
  it("counts for no session when this office was started with it", () => {
    const before = process.env[PROCESS_MARKER_ENV];
    const inherited = markerOf("agent-a");
    try {
      process.env[PROCESS_MARKER_ENV] = inherited;
      dropOwnProcessMarker();
      expect(process.env[PROCESS_MARKER_ENV]).toBeUndefined();
      const guard = newGuard();
      const children = start(1_010, { marker: inherited });
      const runaway = start(1_010, { marker: markerOf("agent-a") });
      ticks(guard, 2);
      expect(alive(runaway)).toBe(0);
      expect(alive(children)).toBe(1_010);
      expect(stops).toHaveLength(1);
    } finally {
      delete process.env[PROCESS_MARKER_ENV];
      dropOwnProcessMarker();
      if (before !== undefined) process.env[PROCESS_MARKER_ENV] = before;
    }
  });

  it("is not read from other text", () => {
    for (const text of ["", "x", "office1.other.agent-a.r1", "a.session"])
      expect(parseProcessMarker(text)).toBeNull();
  });
});

describe("the kernel limits", () => {
  it("grow with the cores from a floor, and a shared server has four times one session's", () => {
    expect([1, 16, 32].map(sessionTaskCap)).toEqual([2_048, 2_048, 4_096]);
    expect([1, 32].map(sharedTaskCap)).toEqual([8_192, 16_384]);
  });
});
