// The memory guard (server/memory-guard.ts) with the real process guard's
// sessions, against a fake machine: a fake /proc and cgroup tree whose memory
// comes back when a process ends, and a recorded kill. No test here signals a
// real process; the real runaway runs only on a throwaway machine.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  COMMAND_FLOOR,
  COMMAND_HALF,
  createMemoryGuard,
  FOREIGN_WAIT_MS,
  GROUP_HOLD_MS,
  GROUP_SHORT,
  MACHINE_KILL,
  MACHINE_NOW,
  MACHINE_SHORT,
  MEMORY_TERM_MS,
  MEMORY_WATCH,
  SHORT_HOLD_MS,
  SWAP_USED_UP,
  type MemoryGuard,
} from "./memory-guard.ts";
import {
  createProcessGuard,
  mintProcessMarker,
  PROCESS_MARKER_ENV,
  sessionTaskCap,
  type ProcessGuard,
  type ProcessStop,
} from "./process-guard.ts";

const OFFICE = "office1";
const SELF = 500;
const SELF_PARENT = 400;
const TOTAL_MB = 8_192;
const SWAP_MB = 8_192;
const MB = 1024 * 1024;
const UNIT = "/system.slice/isomux.service";
const OUTSIDE = "/system.slice/other.service";
const T0 = 1_000_000;

// Shares of the machine that are available, one in each band.
const EASY = (1 + MEMORY_WATCH) / 2;
const WATCHED = (MEMORY_WATCH + MACHINE_SHORT) / 2;
const SHORT = (MACHINE_SHORT + MACHINE_NOW) / 2;
const NOW = (MACHINE_NOW + MACHINE_KILL) / 2;
const KILL = MACHINE_KILL / 2;

const FLOOR_MB = Math.ceil(TOTAL_MB * COMMAND_FLOOR);
const LARGE_MB = FLOOR_MB * 3;
const SMALL_MB = Math.floor(FLOOR_MB / 3);

interface FakeProcess {
  ppid: number;
  start: number;
  marker: string | null;
  name: string;
  mb: number;
  swapMb: number;
  // The office's OOM stamp, which the kernel's score has in it.
  stamped: boolean;
  score?: number;
  group: string;
  // The init of a PID namespace takes the orphans below it.
  init: boolean;
  // bwrap --die-with-parent.
  diesWithParent: boolean;
  ignoresTerm: boolean;
}

interface FakeGroup {
  maxMb: number | null;
  // Neither a process's nor a cache.
  otherMb: number;
  cacheMb: number;
  swapMaxMb: number | null;
  swapUsedMb: number;
  oomKills: number;
}

let root: string;
let proc: string;
let cgroup: string;
let processes: Map<number, FakeProcess>;
let groups: Map<string, FakeGroup>;
// Memory of the machine that is no process's here.
let otherMb: number;
let swapFreeMb: number;
let signals: { target: number; signal: NodeJS.Signals; at: number }[];
let unkillable: Set<number>;
let stops: ProcessStop[];
let lines: string[];
let tableReads: number;
let clock: number;
let nextPid: number;
let sessions: ProcessGuard;

function put(pid: number, over: Partial<FakeProcess> = {}): number {
  const p: FakeProcess = {
    ...{ ppid: 1, start: 10_000 + pid, marker: null, name: "sh" },
    ...{ mb: 1, swapMb: 0, stamped: true, group: UNIT, init: false },
    ...{ ignoresTerm: false, diesWithParent: false },
    ...processes.get(pid),
    ...over,
  };
  processes.set(pid, p);
  const dir = join(proc, String(pid));
  mkdirSync(dir, { recursive: true });
  // Field 3 on, as the kernel writes them.
  const fields = Array(30).fill("0");
  fields[0] = "S";
  fields[1] = String(p.ppid);
  fields[17] = "1";
  fields[19] = String(p.start);
  fields[21] = String((p.mb * MB) / 4096);
  writeFileSync(join(dir, "stat"), `${pid} (${p.name}) ${fields.join(" ")}\n`);
  writeFileSync(join(dir, "comm"), `${p.name}\n`);
  writeFileSync(
    join(dir, "status"),
    `Name:\t${p.name}\nPPid:\t${p.ppid}\nVmPeak:\t 9999999 kB\nVmHWM:\t 9999999 kB\nVmRSS:\t ${p.mb * 1024} kB\nVmSwap:\t ${p.swapMb * 1024} kB\nThreads:\t1\n`,
  );
  // (1000 + adj) * 2/3 for a small one, and more with its size.
  const size = ((p.mb + p.swapMb) / (TOTAL_MB + SWAP_MB)) * 667;
  const score = p.score ?? Math.round((p.stamped ? 866 : 666) + size);
  writeFileSync(join(dir, "oom_score"), `${score}\n`);
  writeFileSync(join(dir, "cgroup"), `0::${p.group}\n`);
  writeFileSync(
    join(dir, "environ"),
    ["HOME=/h", ...(p.marker ? [`${PROCESS_MARKER_ENV}=${p.marker}`] : [])]
      .map((e) => `${e}\0`)
      .join(""),
  );
  return pid;
}

const start = (over: Partial<FakeProcess>): number => put(nextPid++, over);

function end(pid: number): void {
  const gone = processes.get(pid);
  if (!gone) return;
  processes.delete(pid);
  rmSync(join(proc, String(pid)), { recursive: true, force: true });
  // An init's end is the end of its namespace.
  if (gone.init) {
    for (const [child, p] of [...processes]) if (p.ppid === pid) endTree(child);
    return;
  }
  for (const [child, p] of [...processes])
    if (p.ppid === pid && p.diesWithParent) endTree(child);
  let heir = gone.ppid;
  while (heir > 1 && !processes.get(heir)?.init)
    heir = processes.get(heir)?.ppid ?? 1;
  for (const [child, p] of processes)
    if (p.ppid === pid) put(child, { ppid: heir });
}

function treeOf(pid: number): number[] {
  const tree = [pid];
  for (const parent of tree)
    for (const [child, p] of processes) if (p.ppid === parent) tree.push(child);
  return tree;
}

function endTree(pid: number): void {
  for (const each of treeOf(pid).reverse()) end(each);
}

// The kernel's files for the state now.
function sync(): void {
  const inside = (path: string) =>
    [...processes.values()].filter(
      (p) => p.group === path || p.group.startsWith(`${path}/`),
    );
  const used = [...processes.values()].reduce((n, p) => n + p.mb, otherMb);
  const kb = (mb: number) => `${Math.max(0, Math.round(mb * 1024))} kB`;
  writeFileSync(
    join(proc, "meminfo"),
    `MemTotal:       ${kb(TOTAL_MB)}\nMemFree:        ${kb(50)}\nMemAvailable:   ${kb(TOTAL_MB - used)}\nCached:         ${kb(900)}\nSwapCached:     ${kb(1)}\nSwapTotal:      ${kb(SWAP_MB)}\nSwapFree:       ${kb(swapFreeMb)}\n`,
  );
  for (const [path, g] of groups) {
    const dir = join(cgroup, path);
    mkdirSync(dir, { recursive: true });
    const write = (file: string, text: string | number) =>
      writeFileSync(join(dir, file), `${text}\n`);
    const bytes = (mb: number) => Math.round(mb * MB);
    const own = inside(path === "/" ? "" : path);
    const held = own.reduce((n, p) => n + p.mb, g.otherMb);
    write("memory.max", g.maxMb === null ? "max" : bytes(g.maxMb));
    write("memory.current", bytes(held + g.cacheMb));
    write(
      "memory.stat",
      [
        `anon ${bytes(held)}`,
        `file ${bytes(g.cacheMb * 0.75)}`,
        // The same bytes again: they must not count twice.
        `file_mapped ${bytes(g.cacheMb * 0.5)}`,
        `inactive_anon ${bytes(held)}`,
        `active_anon 0`,
        `inactive_file ${bytes(g.cacheMb * 0.5)}`,
        `active_file ${bytes(g.cacheMb * 0.25)}`,
        `slab_reclaimable ${bytes(g.cacheMb * 0.25)}`,
        `slab_unreclaimable 0`,
        `slab ${bytes(g.cacheMb * 0.25)}`,
      ].join("\n"),
    );
    write("memory.swap.max", g.swapMaxMb === null ? "max" : bytes(g.swapMaxMb));
    write("memory.swap.current", bytes(g.swapUsedMb));
    write(
      "memory.events",
      `low 0\nhigh 7\nmax 7\noom 7\noom_kill ${g.oomKills}\noom_group_kill 0`,
    );
  }
}

// Gives the machine this share of available memory with the processes of now.
function available(share: number): void {
  const held = [...processes.values()].reduce((n, p) => n + p.mb, 0);
  otherMb = TOTAL_MB * (1 - share) - held;
}

function group(path: string, over: Partial<FakeGroup> = {}): FakeGroup {
  const g: FakeGroup = {
    ...{ maxMb: null, otherMb: 0, cacheMb: 0 },
    ...{ swapMaxMb: 6_144, swapUsedMb: 0, oomKills: 0 },
    ...groups.get(path),
    ...over,
  };
  groups.set(path, g);
  return g;
}

// A group with this share of its limit free, with the processes of now.
function limited(
  path: string,
  freeShare: number,
  over: Partial<FakeGroup> = {},
): FakeGroup {
  const maxMb = over.maxMb ?? 6_000;
  const held = [...processes.values()]
    .filter((p) => p.group === path || p.group.startsWith(`${path}/`))
    .reduce((n, p) => n + p.mb, 0);
  return group(path, {
    ...over,
    maxMb,
    otherMb: maxMb * (1 - freeShare) - held,
  });
}

function signal(target: number, sig: NodeJS.Signals): boolean {
  signals.push({ target, signal: sig, at: clock });
  const pid = Math.abs(target);
  const p = processes.get(pid);
  if (!p || unkillable.has(pid)) return false;
  if (sig === "SIGKILL") {
    if (target < 0) endTree(pid);
    else end(pid);
  } else if (sig === "SIGTERM" && !p.ignoresTerm && !p.init) end(pid);
  sync();
  return true;
}

function newGuard(agentsGroup?: () => string | null): MemoryGuard {
  return createMemoryGuard({
    sessions: (table) => {
      tableReads++;
      return sessions.sessionsIn(table);
    },
    procRoot: proc,
    cgroupRoot: cgroup,
    selfPid: SELF,
    now: () => clock,
    signal,
    onStop: (stop) => stops.push(stop),
    log: (line) => lines.push(line),
    agentsGroup,
  });
}

function ticks(guard: MemoryGuard, count: number): void {
  for (let i = 0; i < count; i++) {
    sync();
    guard.tick();
    clock += 1_000;
  }
}

const markerOf = (
  owner: string,
  kind: "session" | "server" = "session",
  office = OFFICE,
) => mintProcessMarker({ office, kind, owner });

interface Agent {
  marker: string;
  engine: number;
  // What takes the session's orphans.
  init: number;
  pids: number[];
}

// An agent's session: outer bwrap, its init, the engine; or the engine only.
function agent(owner: string, engineMb = 50, isolated = true): Agent {
  const marker = markerOf(owner);
  const outer = isolated
    ? start({ ppid: SELF, marker, name: "bwrap" })
    : undefined;
  const init = outer
    ? start({
        ...{ ppid: outer, marker, name: "bwrap" },
        ...{ init: true, diesWithParent: true },
      })
    : undefined;
  const engine = start({
    ...{ ppid: init ?? SELF, marker, name: "claude", mb: engineMb },
  });
  const rootPid = outer ?? engine;
  sessions.register({
    ...{ marker, rootPid, isolated, cap: sessionTaskCap(8) },
  });
  return { marker, engine, init: init ?? 1, pids: treeOf(rootPid) };
}

// A shell below `parent` with a program that ignores SIGTERM.
function command(
  parent: number,
  marker: string | null,
  mb: number,
  over: Partial<FakeProcess> = {},
): { shell: number; program: number; pids: number[] } {
  const shell = start({ ppid: parent, marker, name: "bash" });
  const program = start({
    ...{ ppid: shell, marker, name: "hog", mb, ignoresTerm: true },
    ...over,
  });
  return { shell, program, pids: [shell, program] };
}

const alive = (pids: number[]): number[] =>
  pids.filter((pid) => processes.has(pid));
const signalled = () => new Set(signals.map((s) => Math.abs(s.target)));
// Long enough for each wait of the guard, one after the other.
const LONG = 40;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "memory-guard-"));
  proc = join(root, "proc");
  cgroup = join(root, "cgroup");
  mkdirSync(join(proc, "self"), { recursive: true });
  mkdirSync(cgroup);
  writeFileSync(join(proc, "self", "cgroup"), `0::${UNIT}\n`);
  writeFileSync(join(cgroup, "cgroup.controllers"), "cpu io memory pids\n");
  processes = new Map();
  groups = new Map();
  otherMb = 0;
  swapFreeMb = SWAP_MB;
  signals = [];
  unkillable = new Set();
  stops = [];
  lines = [];
  tableReads = 0;
  clock = T0;
  nextPid = 1_000;
  const system = { start: 1, stamped: false };
  put(1, { ...system, ppid: 0, name: "systemd", group: "/init.scope" });
  put(SELF_PARENT, { ...system, name: "sh" });
  put(SELF, { ...system, ppid: SELF_PARENT, name: "isomux", mb: 400 });
  sessions = createProcessGuard({
    ...{ office: OFFICE, procRoot: proc, selfPid: SELF, cores: 8 },
    now: () => clock,
    signal,
    onStop: () => {},
  });
  group(UNIT);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("a runaway command on a machine that is short of memory", () => {
  it("ends with its shell, by SIGKILL when SIGTERM did nothing, and its agent and all others go on", () => {
    const a = agent("agent-a");
    const runaway = command(a.engine, a.marker, LARGE_MB, { swapMb: 100 });
    const devServer = command(a.engine, a.marker, SMALL_MB);
    const b = agent("agent-b", SMALL_MB);
    available(SHORT);
    ticks(newGuard(), LONG);
    expect(alive(runaway.pids)).toEqual([]);
    const others = [...a.pids, ...devServer.pids, ...b.pids, SELF, SELF_PARENT];
    expect(alive(others)).toEqual(others);
    expect([...signalled()].sort()).toEqual([...runaway.pids].sort());
    // The shell is gone by then, so the program is another's child.
    const term = signals.find((s) => s.target === runaway.program)!;
    const kill = signals.find((s) => s.signal === "SIGKILL")!;
    expect(term.signal).toBe("SIGTERM");
    expect(kill.target).toBe(runaway.program);
    expect(kill.at - term.at).toBeGreaterThanOrEqual(MEMORY_TERM_MS);
    expect(kill.at - term.at).toBeLessThanOrEqual(MEMORY_TERM_MS + 1_000);
    expect(stops).toHaveLength(1);
    expect(stops[0]).toMatchObject({
      marker: a.marker,
      ...{ reason: "memory", scope: "command", processes: 2, threads: 2 },
      command: { name: "hog", bytes: (LARGE_MB + 101) * MB },
    });
  });

  // The less memory is left, the less it waits.
  it.each([
    ["is watched only", WATCHED, null, null],
    ["is short", SHORT, SHORT_HOLD_MS, "SIGTERM"],
    ["is very short", NOW, 0, "SIGTERM"],
    ["is almost gone", KILL, 0, "SIGKILL"],
  ])("when memory %s", (_name, share, wait, first) => {
    const a = agent("agent-a");
    const runaway = command(a.engine, a.marker, LARGE_MB);
    available(share);
    ticks(newGuard(), LONG);
    expect(tableReads).toBeGreaterThan(0);
    const seen = signals.filter((s) => s.target === runaway.program);
    if (wait === null) {
      expect(signals).toEqual([]);
      return;
    }
    expect(seen[0]).toMatchObject({ signal: first!, at: T0 + wait });
    expect(alive(runaway.pids)).toEqual([]);
  });

  it("goes on when memory came back after one read", () => {
    const a = agent("agent-a");
    const work = command(a.engine, a.marker, LARGE_MB);
    const guard = newGuard();
    for (let i = 0; i < 5; i++) {
      available(SHORT);
      ticks(guard, 1);
      available(EASY);
      ticks(guard, 1);
    }
    expect(signals).toEqual([]);
    available(SHORT);
    ticks(guard, LONG);
    expect(alive(work.pids)).toEqual([]);
  });

  it("gets SIGKILL before its time when memory is almost gone", () => {
    const a = agent("agent-a");
    const runaway = command(a.engine, a.marker, LARGE_MB);
    available(NOW);
    const guard = newGuard();
    ticks(guard, 1);
    expect(alive([runaway.program])).toEqual([runaway.program]);
    available(KILL);
    ticks(guard, 1);
    expect(alive([runaway.program])).toEqual([]);
    expect(stops).toHaveLength(1);
  });

  it("gets no SIGKILL when SIGTERM ended it", () => {
    const a = agent("agent-a");
    const over = { ignoresTerm: false };
    const runaway = command(a.engine, a.marker, LARGE_MB, over);
    available(SHORT);
    ticks(newGuard(), LONG);
    expect(alive(runaway.pids)).toEqual([]);
    expect(signals.map((s) => s.signal)).toEqual(["SIGTERM", "SIGTERM"]);
    expect(stops).toHaveLength(1);
  });

  it("does not hand its SIGKILL to a new process with its pid", () => {
    const a = agent("agent-a");
    const runaway = command(a.engine, a.marker, LARGE_MB);
    // Part of the same command, so its end goes on.
    const second = start({
      ...{ ppid: runaway.shell, marker: a.marker, ignoresTerm: true },
    });
    available(SHORT);
    const guard = newGuard();
    ticks(guard, 2);
    expect(signals.map((s) => s.target)).toContain(runaway.program);
    // Memory stays short, so the guard goes on.
    put(runaway.program, { ppid: a.engine, start: 77, mb: SMALL_MB });
    available(SHORT);
    ticks(guard, LONG);
    expect(alive([second, runaway.program])).toEqual([runaway.program]);
  });

  it("is reported once when nothing can end it", () => {
    const a = agent("agent-a");
    const runaway = command(a.engine, a.marker, LARGE_MB);
    unkillable.add(runaway.program);
    available(SHORT);
    ticks(newGuard(), LONG);
    expect(signals.map((s) => s.signal)).toContain("SIGKILL");
    expect(stops).toHaveLength(1);
  });

  it("is ended also when it is many small processes", () => {
    const a = agent("agent-a", SMALL_MB + 1);
    const make = start({ ppid: a.engine, marker: a.marker, name: "make" });
    const workers = Array.from({ length: 12 }, () =>
      start({
        ...{ ppid: make, marker: a.marker, name: "cc", ignoresTerm: true },
        mb: SMALL_MB,
      }),
    );
    // The engine ranks above each of them, so this takes FOREIGN_WAIT_MS.
    available(NOW);
    ticks(newGuard(), LONG);
    expect(alive([make, ...workers])).toEqual([]);
    expect(alive(a.pids)).toEqual(a.pids);
    expect(stops).toHaveLength(1);
    expect(stops[0]).toMatchObject({
      ...{ scope: "command", processes: 13 },
      command: { name: "cc" },
    });
  });

  it.each([[true], [false]])(
    "is ended when its own parent is gone, alone (isolated: %p)",
    (isolated) => {
      const a = agent("agent-a", 50, isolated);
      const kept = command(a.engine, a.marker, SMALL_MB);
      // A lower pid than the engine's: the numbers start again at the end.
      const orphan = put(900, {
        ...{
          start: 99_999,
          ppid: a.init,
          marker: a.marker,
          name: "hog",
          mb: LARGE_MB,
        },
      });
      const below = start({ ppid: orphan, marker: a.marker, mb: 10 });
      // Left behind by another command.
      const server = start({ ppid: a.init, marker: a.marker, mb: 20 });
      const others = [...a.pids, ...kept.pids, server];
      available(SHORT);
      ticks(newGuard(), LONG);
      expect(alive([orphan, below])).toEqual([]);
      expect(alive(others)).toEqual(others);
      expect(stops).toHaveLength(1);
      expect(stops[0]).toMatchObject({
        ...{ marker: a.marker, scope: "command", processes: 2 },
      });
    },
  );
});

describe("what the guard ends besides a command", () => {
  it.each([[true], [false]])(
    "is the whole session when the engine itself is the largest (isolated: %p)",
    (isolated) => {
      const a = agent("agent-a", LARGE_MB, isolated);
      const work = command(a.engine, a.marker, SMALL_MB);
      const b = agent("agent-b", SMALL_MB);
      available(SHORT);
      ticks(newGuard(), LONG);
      expect(alive([...a.pids, ...work.pids])).toEqual([]);
      expect(alive(b.pids)).toEqual(b.pids);
      // The engine has time to save: a SIGTERM to its bwrap would end it.
      const asked = signals.filter((s) => s.signal === "SIGTERM");
      expect(asked.map((s) => s.target).sort()).toEqual(
        [a.engine, ...work.pids].sort(),
      );
      expect(stops).toHaveLength(1);
      expect(stops[0]).toMatchObject({
        ...{ marker: a.marker, reason: "memory", scope: "session" },
        command: { name: "claude" },
      });
    },
  );

  // Codex's launcher script becomes the engine, or without execve its parent.
  it.each([
    ["one command, when that is the largest", SMALL_MB, LARGE_MB, "command"],
    ["the session, when the engine is", LARGE_MB, SMALL_MB, "session"],
  ])("below a launcher is %s", (_name, engineMb, commandMb, scope) => {
    const a = agent("agent-a", 20);
    put(a.engine, { name: "bun" });
    const { marker } = a;
    const codex = start({
      ...{ ppid: a.engine, marker, name: "codex", mb: engineMb },
    });
    const work = command(codex, marker, commandMb);
    const other = command(codex, marker, 20);
    available(SHORT);
    ticks(newGuard(), LONG);
    const rest = [...a.pids, codex, ...other.pids];
    expect(alive(work.pids)).toEqual([]);
    expect(alive(rest)).toEqual(scope === "command" ? rest : []);
    expect(stops).toHaveLength(1);
    expect(stops[0]).toMatchObject({ marker, scope });
  });

  // An engine's size is its own. Its commands do not make it a runaway.
  it("is nothing when no command and no engine has reached the floor", () => {
    const agents = Array.from({ length: 4 }, (_, i) =>
      agent(`agent-${i}`, SMALL_MB + 5),
    );
    const work = agents.flatMap((a) => [
      ...command(a.engine, a.marker, SMALL_MB).pids,
      ...command(a.engine, a.marker, SMALL_MB).pids,
      ...command(a.engine, a.marker, SMALL_MB).pids,
    ]);
    // Where also the largest command of all would end.
    available(NOW);
    const guard = newGuard();
    ticks(guard, LONG);
    expect(signals).toEqual([]);
    expect(alive(work)).toEqual(work);
    // The same machine with one that has.
    const runaway = command(agents[0].engine, agents[0].marker, LARGE_MB);
    available(NOW);
    ticks(guard, LONG);
    expect(alive(runaway.pids)).toEqual([]);
    expect(stops).toHaveLength(1);
  });

  // The two shapes of a shared OpenCode server: its own bwrap, or none.
  describe.each([[true], [false]])("a shared server (isolated: %p)", (iso) => {
    function server(mb: number) {
      const marker = markerOf("profile-1", "server");
      const top = iso ? start({ marker, name: "bwrap" }) : undefined;
      const init = top
        ? start({ ppid: top, marker, name: "bwrap", init: true })
        : 1;
      const pid = start({ ppid: init, marker, name: "opencode", mb });
      return { marker, pid, pids: treeOf(top ?? pid) };
    }

    it("goes on when a command of one of its sessions ends", () => {
      const shared = server(SMALL_MB);
      const [mine, other] = [markerOf("agent-a"), markerOf("agent-b")];
      const runaway = command(shared.pid, mine, LARGE_MB);
      const kept = [
        ...command(shared.pid, mine, SMALL_MB).pids,
        ...command(shared.pid, other, SMALL_MB).pids,
      ];
      available(SHORT);
      ticks(newGuard(), LONG);
      expect(alive(runaway.pids)).toEqual([]);
      expect(alive([...shared.pids, ...kept])).toEqual([
        ...shared.pids,
        ...kept,
      ]);
      expect(stops).toHaveLength(1);
      expect(stops[0]).toMatchObject({ marker: mine, scope: "command" });
    });

    it("ends with its sessions when it is the largest itself", () => {
      const shared = server(LARGE_MB);
      const work = command(shared.pid, markerOf("agent-a"), SMALL_MB);
      const b = agent("agent-b");
      available(SHORT);
      ticks(newGuard(), LONG);
      expect(alive([...shared.pids, ...work.pids])).toEqual([]);
      expect(alive(b.pids)).toEqual(b.pids);
      expect(stops).toHaveLength(1);
      expect(stops[0]).toMatchObject({
        ...{ marker: shared.marker, scope: "server" },
      });
    });
  });

  it("is a program in a terminal, with a log line and no stop of an agent", () => {
    const sidecar = start({ ppid: SELF, name: "bun" });
    const shell = start({ ppid: sidecar, name: "bash" });
    const program = start({
      ...{ ppid: shell, name: "hog", mb: LARGE_MB, ignoresTerm: true },
    });
    const below = start({ ppid: program, mb: 5 });
    available(SHORT);
    ticks(newGuard(), LONG);
    expect(alive([program, below])).toEqual([]);
    expect(alive([sidecar, shell])).toEqual([sidecar, shell]);
    expect(stops).toEqual([]);
    expect(lines.join("\n")).toContain("hog");
  });
});

describe("a larger process that is not an agent's", () => {
  const large = { mb: LARGE_MB + 500 };

  it.each([
    // As the kernel ranks them: a database holds more and has no stamp.
    ["a program with a lower OOM score", null, undefined],
    ["this process", SELF, 999],
    ["its parent", SELF_PARENT, 999],
  ])("does not delay the end when it is %s", (_name, pid, score) => {
    const over = { ...large, stamped: false, score };
    const other = pid ? put(pid, over) : start({ name: "postgres", ...over });
    const a = agent("agent-a");
    const runaway = command(a.engine, a.marker, LARGE_MB);
    available(SHORT);
    ticks(newGuard(), LONG);
    expect(signals[0].at).toBe(T0 + SHORT_HOLD_MS);
    expect(alive([...runaway.pids, other])).toEqual([other]);
    expect(signalled().has(other)).toBe(false);
  });

  it.each([
    ["another office's agent", () => markerOf("agent-x", "session", "office2")],
    ["nobody's", () => null],
  ])("gets time first when it is %s, and is never touched", (_n, marker) => {
    const foreign = start({ marker: marker(), name: "vm", ...large });
    const a = agent("agent-a");
    const smaller = command(a.engine, a.marker, FLOOR_MB + 100);
    const largest = command(a.engine, a.marker, FLOOR_MB + 400);
    // A desktop with a browser can live here, with swap left.
    available(SHORT);
    const guard = newGuard();
    ticks(guard, LONG);
    // A short dip.
    available(NOW);
    ticks(guard, 5);
    available(SHORT);
    ticks(guard, LONG);
    expect(tableReads).toBeGreaterThan(0);
    expect(signals).toEqual([]);
    // None of that time counts: this dip starts a new wait.
    available(NOW);
    const since = clock;
    ticks(guard, LONG);
    const waited = signals[0].at - since;
    expect(waited).toBeGreaterThanOrEqual(FOREIGN_WAIT_MS);
    expect(waited).toBeLessThanOrEqual(FOREIGN_WAIT_MS + 2_000);
    expect(alive(largest.pids)).toEqual([]);
    // Its end gave enough memory back.
    expect(alive([foreign, ...smaller.pids])).toEqual([
      foreign,
      ...smaller.pids,
    ]);
  });

  it("costs this guard's agents nothing when it ends in that time", () => {
    const foreign = start({ name: "vm", ...large });
    const a = agent("agent-a");
    const work = command(a.engine, a.marker, LARGE_MB);
    available(NOW);
    const guard = newGuard();
    ticks(guard, 5);
    end(foreign);
    ticks(guard, LONG);
    expect(tableReads).toBeGreaterThan(0);
    expect(signals).toEqual([]);
    expect(alive(work.pids)).toEqual(work.pids);
  });
});

describe("a machine whose /proc/meminfo is not this office's", () => {
  it("is a container: only its own limit counts", () => {
    writeFileSync(join(proc, "self", "cgroup"), "0::/\n");
    for (const pid of [1, SELF, SELF_PARENT]) put(pid, { group: "/" });
    const a = agent("agent-a");
    const work = command(a.engine, a.marker, LARGE_MB);
    for (const pid of [...a.pids, ...work.pids]) put(pid, { group: "/" });
    limited("/", 0.5);
    available(KILL);
    const guard = newGuard();
    ticks(guard, LONG);
    expect(signals).toEqual([]);
    limited("/", GROUP_SHORT / 2, { swapMaxMb: 0 });
    ticks(guard, LONG);
    expect(alive(work.pids)).toEqual([]);
    expect(stops).toHaveLength(1);
  });

  it("cannot be told from one with cgroup v1, so nothing ends there", () => {
    const a = agent("agent-a");
    const work = command(a.engine, a.marker, LARGE_MB);
    available(KILL);
    ticks(newGuard(), 1);
    expect(signals).not.toEqual([]);
    signals = [];
    rmSync(cgroup, { recursive: true });
    groups.clear();
    mkdirSync(join(cgroup, "memory"), { recursive: true });
    const again = command(a.engine, a.marker, LARGE_MB);
    available(KILL);
    ticks(newGuard(), LONG);
    expect(signals).toEqual([]);
    expect(alive([...work.pids, ...again.pids])).toEqual(again.pids);
  });
});

describe("a group at its limit on a machine with free memory", () => {
  const MAX_MB = 6_000;
  const HALF_MB = MAX_MB * COMMAND_HALF;
  const FULL = GROUP_SHORT / 2;
  const SWAP_LOW = SWAP_USED_UP / 2;
  const spent = { swapMaxMb: 6_000, swapUsedMb: 6_000 * (1 - SWAP_LOW) };
  // As an honest load has it: 4354 MB of 6144 were its most.
  const swapLeft = { swapMaxMb: 6_144, swapUsedMb: 4_354 };
  let a: Agent;
  let runaway: number[];

  beforeEach(() => {
    a = agent("agent-a");
    runaway = command(a.engine, a.marker, LARGE_MB).pids;
    available(EASY);
  });

  it.each([
    ["its swap is used up", spent],
    ["it may not swap", { swapMaxMb: 0 }],
  ])("ends the largest command when %s", (_name, over) => {
    limited(UNIT, FULL, over);
    ticks(newGuard(), 10);
    expect(signals[0].at).toBe(T0 + SHORT_HOLD_MS);
    expect(alive(runaway)).toEqual([]);
    expect(stops).toHaveLength(1);
  });

  it("ends it when the machine's swap is used up before its own", () => {
    swapFreeMb = SWAP_MB * SWAP_LOW;
    limited(UNIT, FULL, { swapUsedMb: 100 });
    ticks(newGuard(), 10);
    expect(alive(runaway)).toEqual([]);
  });

  describe("with swap left", () => {
    it("ends only a command that holds half of the limit, its swap counted, after a longer time", () => {
      const b = agent("agent-b");
      const make = start({ ppid: b.engine, marker: b.marker, name: "make" });
      const jobs = Array.from({ length: 10 }, () =>
        start({
          ...{ ppid: make, marker: b.marker, name: "cc" },
          ...{ mb: HALF_MB / 20, swapMb: HALF_MB / 20 },
        }),
      );
      available(EASY);
      limited(UNIT, FULL, swapLeft);
      const guard = newGuard();
      const hold = GROUP_HOLD_MS / 1_000;
      ticks(guard, hold);
      // A break starts the time again.
      limited(UNIT, (GROUP_SHORT + MEMORY_WATCH) / 2);
      ticks(guard, 1);
      limited(UNIT, FULL);
      ticks(guard, hold);
      expect(signals).toEqual([]);
      const before = clock;
      ticks(guard, 10);
      expect(signals[0].at).toBe(before);
      expect(alive([make, ...jobs])).toEqual([]);
      expect(alive([...runaway, ...b.pids])).toEqual([...runaway, ...b.pids]);
      expect(stops).toHaveLength(1);
      expect(stops[0]).toMatchObject({ marker: b.marker, scope: "command" });
    });

    it("ends nothing while no command holds half, also when all together do", () => {
      const work = [1, 2].flatMap(() => command(a.engine, a.marker, 700).pids);
      available(EASY);
      limited(UNIT, FULL, swapLeft);
      const guard = newGuard();
      ticks(guard, LONG);
      expect(tableReads).toBeGreaterThan(0);
      expect(signals).toEqual([]);
      expect(alive([...runaway, ...work])).toEqual([...runaway, ...work]);
      // Used up, the same load loses its largest.
      limited(UNIT, FULL, spent);
      ticks(guard, 10);
      expect(alive(runaway)).toEqual([]);
    });
  });

  it.each([
    [
      "is full of file caches",
      () => limited(UNIT, 0.5, { ...spent, cacheMb: 3_000 }),
    ],
    ["has no limit", () => group(UNIT, spent)],
  ])("ends nothing when it %s", (_name, set) => {
    set();
    const guard = newGuard();
    ticks(guard, LONG);
    expect(signals).toEqual([]);
    limited(UNIT, FULL, { ...spent, cacheMb: 0 });
    ticks(guard, 10);
    expect(alive(runaway)).toEqual([]);
  });

  it("counts for a process in a group below it, and only its own processes are ranked", () => {
    const below = `${UNIT}/office`;
    writeFileSync(join(proc, "self", "cgroup"), `0::${below}\n`);
    group(below);
    for (const pid of [SELF, SELF_PARENT]) put(pid, { group: below });
    const outside = start({
      ...{ name: "vm", mb: LARGE_MB + 900, group: OUTSIDE },
    });
    available(EASY);
    limited(UNIT, FULL, { ...spent });
    ticks(newGuard(), 8);
    expect(alive([...runaway, outside])).toEqual([outside]);
  });
});

// office-groups.ts: the server in one group, the agents in another.
describe("a unit that is split", () => {
  const FULL = GROUP_SHORT / 2;
  const noSwap = { swapMaxMb: 0 };
  let runaway: number[];
  // An agent's command that could not be moved.
  let left: number[];

  beforeEach(() => {
    writeFileSync(join(proc, "self", "cgroup"), `0::${UNIT}/office\n`);
    for (const pid of [SELF, SELF_PARENT])
      put(pid, { group: `${UNIT}/office` });
    const a = agent("agent-a");
    left = command(a.engine, a.marker, LARGE_MB + 100).pids;
    for (const pid of left) put(pid, { group: `${UNIT}/office` });
    runaway = command(a.engine, a.marker, LARGE_MB).pids;
    for (const pid of [...a.pids, ...runaway])
      put(pid, { group: `${UNIT}/agents` });
    available(EASY);
  });

  it("ends a command of the agents' group when that is full, whatever the unit has left", () => {
    limited(UNIT, 0.5);
    limited(`${UNIT}/agents`, FULL, { ...noSwap, maxMb: 4_800 });
    ticks(newGuard(), LONG);
    expect(signals).toEqual([]);
    // Made after the guard: it is asked at each tick.
    let made: string | null = null;
    const guard = newGuard(() => made);
    ticks(guard, 1);
    made = `${UNIT}/agents`;
    ticks(guard, LONG);
    expect(alive([...runaway, ...left])).toEqual(left);
    expect(stops).toHaveLength(1);
  });

  it("ends the largest command of the whole unit when the unit is full first", () => {
    limited(`${UNIT}/agents`, 0.5, { maxMb: 4_800 });
    limited(UNIT, FULL, noSwap);
    ticks(
      newGuard(() => `${UNIT}/agents`),
      LONG,
    );
    expect(alive([...runaway, ...left])).toEqual(runaway);
    expect(stops).toHaveLength(1);
  });
});

describe("a process that the kernel ended", () => {
  function working() {
    const a = agent("agent-a");
    const work = command(a.engine, a.marker, LARGE_MB);
    available(WATCHED);
    limited(UNIT, WATCHED);
    const guard = newGuard();
    ticks(guard, 3);
    return { a, work, guard };
  }

  it("is told in the chat with its size, once", () => {
    const { a, work, guard } = working();
    end(work.program);
    group(UNIT, { oomKills: 1 });
    ticks(guard, LONG);
    expect(signals).toEqual([]);
    expect(stops).toHaveLength(1);
    expect(stops[0]).toMatchObject({
      ...{ marker: a.marker, reason: "memory", scope: "command" },
      command: { name: "hog", bytes: LARGE_MB * MB },
    });
  });

  it("is a session when it was the engine", () => {
    const { a, guard } = working();
    put(a.engine, { mb: LARGE_MB + 50 });
    available(WATCHED);
    limited(UNIT, WATCHED);
    ticks(guard, 1);
    endTree(a.pids[0]);
    group(UNIT, { oomKills: 1 });
    ticks(guard, LONG);
    expect(stops).toHaveLength(1);
    expect(stops[0]).toMatchObject({ marker: a.marker, scope: "session" });
  });

  it("is not a program that only ended, nor a kill of an earlier time", () => {
    const { a, work, guard } = working();
    end(work.program);
    ticks(guard, 5);
    expect(stops).toEqual([]);
    // A new office in a group with old kills.
    group(UNIT, { oomKills: 9 });
    const later = command(a.engine, a.marker, LARGE_MB);
    available(WATCHED);
    const next = newGuard();
    ticks(next, 3);
    end(later.program);
    ticks(next, 5);
    expect(stops).toEqual([]);
    const last = command(a.engine, a.marker, LARGE_MB);
    available(WATCHED);
    ticks(next, 2);
    end(last.program);
    group(UNIT, { oomKills: 10 });
    ticks(next, 5);
    expect(stops).toHaveLength(1);
  });

  it("is not a small program that ended while the kernel ended another's", () => {
    const { a, guard } = working();
    const small = command(a.engine, a.marker, SMALL_MB);
    ticks(guard, 2);
    end(small.program);
    group(UNIT, { oomKills: 1 });
    ticks(guard, LONG);
    expect(tableReads).toBeGreaterThan(5);
    expect(stops).toEqual([]);
  });

  // Each group has a counter of its own, and the tightest one can change.
  it("is not a program that ended while another group became the tightest", () => {
    const parent = "/system.slice";
    limited(parent, 0.5, { maxMb: 20_000, oomKills: 5 });
    const { work, guard } = working();
    end(work.program);
    limited(parent, WATCHED / 2, { maxMb: 20_000 });
    limited(UNIT, 0.5);
    ticks(guard, 5);
    expect(stops).toEqual([]);
    expect(signals).toEqual([]);
  });
});

describe("the cost of the guard", () => {
  it("is no read of the process table while there is enough memory", () => {
    agent("agent-a");
    limited(UNIT, 0.5);
    available(EASY);
    const guard = newGuard();
    ticks(guard, LONG);
    expect(tableReads).toBe(0);
    available(WATCHED);
    ticks(guard, 3);
    expect(tableReads).toBe(3);
  });
});
