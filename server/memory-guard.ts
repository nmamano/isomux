// Ends the largest command of an agent when memory is almost used up (task
// 61268af1), so that one program never slows or ends the whole office. Linux
// only. It runs in the process guard's tick (process-guard-host.ts): in the
// office, and in each agent runner.
//
// The kernel (MemoryMax of the office's unit and of each runner's) and earlyoom
// (deploy/oom-protect.sh) stand behind it, and say nothing in a chat.

import { randomBytes } from "crypto";
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import {
  childrenByParent,
  readProcRow,
  readProcTable,
  type ProcTable,
} from "./proc-table.ts";
import {
  keptPids,
  parseProcessMarker,
  sendSignal,
  type ProcessStop,
  type SessionProcesses,
} from "./process-guard.ts";
import { cleanName } from "./process-session-end.ts";

// Shares of the machine's memory that are still available.
// From here on the process table is read each tick.
export const MEMORY_WATCH = 0.2;
// Short: act after SHORT_HOLD_MS.
export const MACHINE_SHORT = 0.1;
export const SHORT_HOLD_MS = 1_000;
// Act at once.
export const MACHINE_NOW = 0.07;
// No SIGTERM first.
export const MACHINE_KILL = 0.05;

// Shares of a group's memory.max that are free, its caches counted as free.
export const GROUP_SHORT = 0.05;
// The share of the group's swap that is left when it counts as used up.
export const SWAP_USED_UP = 0.1;
// With swap left, an honest load can live at the limit. After GROUP_HOLD_MS
// there, only a command that holds this share of the group's max ends.
export const COMMAND_HALF = 0.5;
export const GROUP_HOLD_MS = 5_000;

// The least a command holds, as a share of the memory that is short: many
// small agents are load, not a runaway.
export const COMMAND_FLOOR = 0.1;
// How long the largest process may be one that this guard cannot end before
// it ends its own largest command.
export const FOREIGN_WAIT_MS = 10_000;
// SIGTERM, then SIGKILL.
export const MEMORY_TERM_MS = 3_000;

export interface MachineMemory {
  totalBytes: number;
  availableBytes: number;
}

export interface GroupMemory {
  // Its folder under the cgroup root.
  path: string;
  maxBytes: number;
  freeBytes: number;
  // The share of its swap that is left; 0 with no swap.
  swapLeft: number;
  // memory.events oom_kill.
  oomKills: number;
}

export interface MemoryReading {
  // Null in a container: its /proc/meminfo is the machine's, its process
  // table is not.
  machine: MachineMemory | null;
  // Of this process's group and its parents, the one with the least free
  // share. Null when none has a limit.
  group: GroupMemory | null;
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

// "name value" lines, also with a colon and a unit (kB is not converted).
function numbersOf(text: string | null): Map<string, number> {
  const numbers = new Map<string, number>();
  for (const [, name, value] of (text ?? "").matchAll(/^(\w+):?\s+(\d+)/gm))
    numbers.set(name, Number(value));
  return numbers;
}

// The group in cgroup v2 of a process, or null.
function cgroupOf(procRoot: string, pid: number | "self"): string | null {
  const text = readText(`${procRoot}/${pid}/cgroup`);
  return /^0::(\/.*)$/m.exec(text ?? "")?.[1] ?? null;
}

const inGroup = (path: string | null, group: string): boolean =>
  path !== null &&
  (group === "/" || path === group || path.startsWith(`${group}/`));

function readGroup(
  cgroupRoot: string,
  path: string,
  swapTotal: number,
  swapFree: number,
): GroupMemory | null {
  const file = (name: string) => readText(join(cgroupRoot, path, name));
  const bytes = (name: string) => {
    const text = file(name)?.trim();
    if (text === "max") return Infinity;
    return text && /^\d+$/.test(text) ? Number(text) : null;
  };
  const maxBytes = bytes("memory.max");
  const current = bytes("memory.current");
  if (!maxBytes || maxBytes === Infinity || current === null) return null;
  const stat = numbersOf(file("memory.stat"));
  const caches =
    (stat.get("active_file") ?? 0) +
    (stat.get("inactive_file") ?? 0) +
    (stat.get("slab_reclaimable") ?? 0);
  const swapMax = Math.min(bytes("memory.swap.max") ?? 0, swapTotal);
  const swapUsed = bytes("memory.swap.current") ?? 0;
  return {
    path,
    maxBytes,
    freeBytes: Math.max(0, maxBytes - current + caches),
    swapLeft:
      swapMax > 0
        ? Math.max(0, Math.min(swapMax - swapUsed, swapFree)) / swapMax
        : 0,
    oomKills: numbersOf(file("memory.events")).get("oom_kill") ?? 0,
  };
}

export function readMemory(roots: {
  procRoot: string;
  cgroupRoot: string;
  // Where to start instead of this process's group: that of the agents
  // (office-groups.ts).
  group?: string | null;
}): MemoryReading {
  const { procRoot, cgroupRoot } = roots;
  const info = numbersOf(readText(`${procRoot}/meminfo`));
  const infoBytes = (name: string) => (info.get(name) ?? 0) * 1024;
  let group: GroupMemory | null = null;
  const own = roots.group ?? cgroupOf(procRoot, "self");
  for (let path = own; path !== null; path = parentGroup(path)) {
    const read = readGroup(
      cgroupRoot,
      path,
      infoBytes("SwapTotal"),
      infoBytes("SwapFree"),
    );
    if (read && (!group || freeShare(read) < freeShare(group))) group = read;
  }
  // The root group has a memory.max only inside a container. With cgroup v1 a
  // container cannot be told from a machine.
  const isMachine =
    existsSync(join(cgroupRoot, "cgroup.controllers")) &&
    !existsSync(join(cgroupRoot, "memory.max"));
  const totalBytes = infoBytes("MemTotal");
  return {
    machine:
      isMachine && totalBytes > 0 && info.has("MemAvailable")
        ? { totalBytes, availableBytes: infoBytes("MemAvailable") }
        : null,
    group,
  };
}

const freeShare = ({ freeBytes, maxBytes }: GroupMemory): number =>
  freeBytes / maxBytes;

const parentGroup = (path: string): string | null =>
  path === "/" ? null : path.slice(0, path.lastIndexOf("/")) || "/";

export interface MemoryGuardOptions {
  // The sessions of this guard, with every process of the read.
  sessions: (table: ProcTable) => SessionProcesses[];
  onStop: (stop: ProcessStop) => void;
  // The agents' own group (office-groups.ts), or null. Read at each tick.
  agentsGroup?: () => string | null;
  procRoot?: string;
  cgroupRoot?: string;
  // This process and its ancestors are never signalled.
  selfPid?: number;
  now?: () => number;
  signal?: (target: number, signal: NodeJS.Signals) => boolean;
  log?: (line: string) => void;
}

export interface MemoryGuard {
  // Each GUARD_TICK_MS.
  tick(): void;
}

interface Size {
  name: string;
  bytes: number;
}

// What ends as one: a command with all below it, or an engine with all of its
// session.
interface Candidate {
  // Null: not an agent's, such as a program in a terminal.
  marker: string | null;
  scope: "command" | "session" | "server";
  // pid -> start time.
  pids: Map<number, string>;
  // Those whose size counts: of an engine only its own.
  sized: number[];
  // The bwrap processes above an engine: SIGTERM would end their whole
  // namespace at once.
  wrappers: ReadonlySet<number>;
}

interface Survey {
  table: ProcTable;
  candidates: Candidate[];
  byPid: Map<number, Candidate>;
  size: (pid: number) => Size | null;
}

// What the guard does now.
type Phase =
  | { step: "watching" }
  // SIGTERM is sent; SIGKILL is sent.
  | { step: "asked" | "killed"; at: number; pids: Map<number, string> };

// The kernel ended a process of the group, and which one is not known yet: it
// is still in the table for a moment.
interface KernelKill {
  at: number;
  before: Survey;
}

export function createMemoryGuard(options: MemoryGuardOptions): MemoryGuard {
  const procRoot = options.procRoot ?? "/proc";
  const cgroupRoot = options.cgroupRoot ?? "/sys/fs/cgroup";
  const selfPid = options.selfPid ?? process.pid;
  const now = options.now ?? (() => performance.now());
  const signal = options.signal ?? sendSignal;
  const log = options.log ?? ((line: string) => console.warn(line));

  let phase: Phase = { step: "watching" };
  // Since when each is short, without a break.
  let machineShort: number | null = null;
  // The same for MACHINE_NOW.
  let machineLow: number | null = null;
  let groupShort: { path: string; since: number } | null = null;
  let kills: { path: string; count: number } | null = null;
  let kernelKill: KernelKill | null = null;
  // The last tick's.
  let survey: Survey | null = null;
  // pid -> start time of what not even SIGKILL ended in time.
  const stuck = new Map<number, string>();

  function readSize(pid: number): Size | null {
    const text = readText(`${procRoot}/${pid}/status`);
    if (text === null) return null;
    const numbers = numbersOf(text);
    return {
      name: cleanName(/^Name:\s*(.*)$/m.exec(text)?.[1] ?? ""),
      bytes:
        ((numbers.get("VmRSS") ?? 0) + (numbers.get("VmSwap") ?? 0)) * 1024,
    };
  }

  function look(): Survey {
    const table = readProcTable(procRoot);
    for (const [pid, starttime] of stuck)
      if (table.get(pid)?.starttime !== starttime) stuck.delete(pid);
    const sizes = new Map<number, Size | null>();
    const size = (pid: number) => {
      let known = sizes.get(pid);
      if (known === undefined) sizes.set(pid, (known = readSize(pid)));
      return known;
    };
    const sessions = options.sessions(table);
    const candidates = [
      ...agentCandidates(table, sessions),
      ...ownCandidates(
        table,
        new Set(sessions.flatMap(({ pids }) => [...pids.keys()])),
      ),
    ];
    const byPid = new Map<number, Candidate>();
    for (const candidate of candidates) {
      for (const pid of candidate.pids.keys())
        if (stuck.has(pid)) candidate.pids.delete(pid);
      candidate.sized = candidate.sized.filter((pid) => !stuck.has(pid));
      for (const pid of candidate.sized) byPid.set(pid, candidate);
    }
    // While they are there to read: the kernel's victim is gone later.
    for (const pid of byPid.keys()) size(pid);
    return { table, candidates, byPid, size };
  }

  // The commands and the engine of each session.
  function agentCandidates(
    table: ProcTable,
    sessions: SessionProcesses[],
  ): Candidate[] {
    const found: Candidate[] = [];
    for (const { marker, pids, enginePid } of sessions) {
      const wrappers = new Set<number>();
      if (enginePid !== undefined) {
        for (const pid of lineOf(table, enginePid))
          if (pid !== enginePid && pids.has(pid)) wrappers.add(pid);
        const shared = parseProcessMarker(marker)?.kind === "server";
        const all = new Map(pids);
        if (shared)
          for (const each of sessions)
            if (each.server === marker)
              for (const [pid, starttime] of each.pids) all.set(pid, starttime);
        found.push({
          ...{ marker, wrappers, pids: all, sized: [enginePid] },
          scope: shared ? "server" : "session",
        });
      }
      const roots = new Map<number, Candidate>();
      for (const [pid, starttime] of pids) {
        if (pid === enginePid || wrappers.has(pid)) continue;
        // Up to below the engine, or to where an orphan was left.
        let root = pid;
        for (;;) {
          const parent = table.get(root)!.ppid;
          if (!pids.has(parent)) break;
          if (parent === enginePid || wrappers.has(parent)) break;
          root = parent;
        }
        let command = roots.get(root);
        if (!command) {
          command = {
            ...{ marker, scope: "command", pids: new Map(), sized: [] },
            wrappers: new Set(),
          };
          roots.set(root, command);
          found.push(command);
        }
        command.pids.set(pid, starttime);
        command.sized.push(pid);
      }
    }
    return found;
  }

  // What this process started itself, with no marker: above all a terminal
  // (its helper, then the shell, then the commands).
  function ownCandidates(
    table: ProcTable,
    agents: ReadonlySet<number>,
  ): Candidate[] {
    const children = childrenByParent(table);
    const found: Candidate[] = [];
    const below = (pid: number): number[] => {
      const tree = [pid];
      for (const parent of tree) tree.push(...(children.get(parent) ?? []));
      return tree;
    };
    const add = (tree: number[], sized: number[]) =>
      found.push({
        ...{ marker: null, scope: "command", sized, wrappers: new Set() },
        pids: new Map(
          tree
            .filter((pid) => !table.get(pid)!.zombie)
            .map((pid) => [pid, table.get(pid)!.starttime]),
        ),
      });
    for (const helper of children.get(selfPid) ?? []) {
      if (agents.has(helper)) continue;
      add(below(helper), [helper]);
      for (const shell of children.get(helper) ?? []) {
        add(below(shell), [shell]);
        for (const command of children.get(shell) ?? []) {
          const tree = below(command);
          add(tree, tree);
        }
      }
    }
    return found;
  }

  const largestOf = (candidate: Candidate, { size }: Survey): Size =>
    candidate.sized.reduce<Size>(
      (best, pid) => {
        const each = size(pid);
        return each && each.bytes > best.bytes ? each : best;
      },
      { name: "?", bytes: 0 },
    );
  const bytesOf = (candidate: Candidate, { size }: Survey): number =>
    candidate.sized.reduce((sum, pid) => sum + (size(pid)?.bytes ?? 0), 0);

  // The largest candidate, and never one under `least`.
  function largest(
    candidates: readonly Candidate[],
    found: Survey,
    least: number,
  ): Candidate | null {
    let best: { candidate: Candidate; bytes: number } | null = null;
    for (const candidate of candidates) {
      const bytes = bytesOf(candidate, found);
      if (bytes >= Math.max(least, best?.bytes ?? 1))
        best = { candidate, bytes };
    }
    return best?.candidate ?? null;
  }

  // The process that the kernel would end, by its own score: every guard of
  // the machine, and earlyoom, find the same one.
  function topProcess(
    { table, size }: Survey,
    group: string | null,
  ): number | null {
    const kept = keptPids(table, selfPid);
    let top: { pid: number; score: number } | null = null;
    for (const [pid, { zombie }] of table) {
      if (zombie || kept.has(pid) || stuck.has(pid)) continue;
      const score = Number(readText(`${procRoot}/${pid}/oom_score`) ?? NaN);
      if (!(score > 0) || (top && score < top.score)) continue;
      if (group !== null && !inGroup(cgroupOf(procRoot, pid), group)) continue;
      const tied = top !== null && score === top.score;
      if (tied && (size(pid)?.bytes ?? 0) <= (size(top!.pid)?.bytes ?? 0))
        continue;
      top = { pid, score };
    }
    return top?.pid ?? null;
  }

  // Whom to end when `total` bytes are short. `waitedEnough`: the largest
  // process had its time to end. Null: none, or not yet.
  function choose(
    found: Survey,
    total: number,
    waitedEnough: boolean,
    group: string | null,
  ): Candidate | null {
    const floor = total * COMMAND_FLOOR;
    const top = topProcess(found, group);
    const its = top === null ? undefined : found.byPid.get(top);
    if (its && bytesOf(its, found) >= floor) return its;
    // Another guard's, or nobody's: earlyoom or its owner may end it.
    if (!waitedEnough) return null;
    return largest(inside(found, group), found, floor);
  }

  const inside = (
    { candidates }: Survey,
    group: string | null,
  ): readonly Candidate[] =>
    group === null
      ? candidates
      : candidates.filter(({ sized }) =>
          sized.some((pid) => inGroup(cgroupOf(procRoot, pid), group)),
        );

  function victim(
    { machine, group }: MemoryReading,
    found: Survey,
    at: number,
  ): Candidate | null {
    if (machine && machineShort !== null) {
      if (at - machineShort >= SHORT_HOLD_MS || machineLow !== null) {
        // Only from MACHINE_NOW on: a desktop can stay a little short for
        // hours, and an agent's command is not the cause.
        const waitedEnough =
          machineLow !== null && at - machineLow >= FOREIGN_WAIT_MS;
        const chosen = choose(found, machine.totalBytes, waitedEnough, null);
        if (chosen) return chosen;
      }
    }
    if (!group || !groupShort) return null;
    const waited = at - groupShort.since;
    if (group.swapLeft <= SWAP_USED_UP)
      return waited >= SHORT_HOLD_MS
        ? choose(found, group.maxBytes, waited >= FOREIGN_WAIT_MS, group.path)
        : null;
    return waited >= GROUP_HOLD_MS
      ? largest(inside(found, group.path), found, group.maxBytes * COMMAND_HALF)
      : null;
  }

  // The same processes as in the read, and only those a stop may signal.
  function sendAll(
    pids: ReadonlyMap<number, string>,
    sig: NodeJS.Signals,
    table: ProcTable,
  ): void {
    const kept = keptPids(table, selfPid);
    for (const [pid, starttime] of pids)
      if (!kept.has(pid) && readProcRow(procRoot, pid)?.starttime === starttime)
        signal(pid, sig);
  }

  function report(
    { marker, scope, pids }: Candidate,
    table: ProcTable,
    command: Size,
  ): void {
    if (marker === null) {
      log(
        `[memory-guard] ended ${command.name}, which is no agent's: ${Math.round(command.bytes / 2 ** 20)} MiB in ${pids.size} processes`,
      );
      return;
    }
    let threads = 0;
    for (const pid of pids.keys()) threads += table.get(pid)?.threads ?? 0;
    options.onStop({
      stopId: randomBytes(8).toString("hex"),
      ...{ marker, scope, reason: "memory", command },
      ...{ processes: pids.size, threads },
    });
  }

  function end(
    candidate: Candidate,
    found: Survey,
    at: number,
    atOnce: boolean,
  ) {
    const { pids, wrappers } = candidate;
    const { table } = found;
    // Before the signals: they are gone after them.
    const command = {
      name: largestOf(candidate, found).name,
      bytes: bytesOf(candidate, found),
    };
    const asked = new Map([...pids].filter(([pid]) => !wrappers.has(pid)));
    sendAll(atOnce ? pids : asked, atOnce ? "SIGKILL" : "SIGTERM", table);
    phase = { step: atOnce ? "killed" : "asked", at, pids: new Map(pids) };
    report(candidate, table, command);
  }

  // Those of an end that go on, with what they started since.
  function leftOf(
    pids: ReadonlyMap<number, string>,
    table: ProcTable,
  ): Map<number, string> {
    const children = childrenByParent(table);
    const left = new Map<number, string>();
    const queue = [...pids.keys()].filter(
      (pid) => table.get(pid)?.starttime === pids.get(pid),
    );
    for (const pid of queue) {
      const { starttime, zombie } = table.get(pid)!;
      if (zombie || left.has(pid)) continue;
      left.set(pid, starttime);
      queue.push(...(children.get(pid) ?? []));
    }
    return left;
  }

  function goOn(
    current: Exclude<Phase, { step: "watching" }>,
    table: ProcTable,
    at: number,
    almostGone: boolean,
  ): void {
    const left = leftOf(current.pids, table);
    const waited = at - current.at;
    if (left.size > 0 && current.step === "asked") {
      if (waited < MEMORY_TERM_MS && !almostGone) return;
      sendAll(left, "SIGKILL", table);
      phase = { step: "killed", at, pids: left };
      return;
    }
    if (left.size > 0 && waited < FOREIGN_WAIT_MS) {
      sendAll(left, "SIGKILL", table);
      phase = { ...current, pids: left };
      return;
    }
    // Memory that came back shows in the next read.
    for (const [pid, starttime] of left) stuck.set(pid, starttime);
    phase = { step: "watching" };
    machineShort = null;
    machineLow = null;
    groupShort = null;
  }

  // Tells of the kernel's victim: the largest process that is gone, when it is
  // near the largest there was. One that only ended in that time is small.
  function tellKernelKill({ before }: KernelKill, table: ProcTable): boolean {
    let most = 0;
    let gone: { pid: number; size: Size } | null = null;
    for (const pid of before.byPid.keys()) {
      const size = before.size(pid);
      if (!size) continue;
      most = Math.max(most, size.bytes);
      const row = table.get(pid);
      const goes =
        row &&
        !row.zombie &&
        row.starttime === before.table.get(pid)!.starttime;
      if (!goes && size.bytes > (gone?.size.bytes ?? 0)) gone = { pid, size };
    }
    if (!gone || gone.size.bytes < most / 2) return false;
    const its = before.byPid.get(gone.pid)!;
    const pids =
      its.scope === "command"
        ? new Map([[gone.pid, before.table.get(gone.pid)!.starttime]])
        : its.pids;
    report({ ...its, pids }, before.table, gone.size);
    return true;
  }

  // A count belongs to its group: another group's is no new kill.
  function countKills(group: GroupMemory | null, at: number): void {
    const count = group?.oomKills ?? 0;
    if (
      group &&
      kills?.path === group.path &&
      count > kills.count &&
      survey &&
      // The guard ends one itself: that is told already.
      phase.step === "watching"
    )
      kernelKill ??= { at, before: survey };
    kills = group && { path: group.path, count };
  }

  return {
    tick() {
      const at = now();
      const from = options.agentsGroup?.() ?? null;
      const reading = readMemory({ procRoot, cgroupRoot, group: from });
      const { machine, group } = reading;
      const machineLeft = machine ? machineShare(machine) : 1;
      const groupLeft = group ? freeShare(group) : 1;
      machineShort = machineLeft < MACHINE_SHORT ? (machineShort ?? at) : null;
      machineLow = machineLeft < MACHINE_NOW ? (machineLow ?? at) : null;
      if (!group || groupLeft >= GROUP_SHORT) groupShort = null;
      else if (groupShort?.path !== group.path)
        groupShort = { path: group.path, since: at };
      countKills(group, at);

      const watch = Math.min(machineLeft, groupLeft) < MEMORY_WATCH;
      if (!watch && phase.step === "watching" && !kernelKill) {
        survey = null;
        return;
      }
      const found = look();
      survey = found;
      if (
        kernelKill &&
        (tellKernelKill(kernelKill, found.table) ||
          at - kernelKill.at >= FOREIGN_WAIT_MS)
      )
        kernelKill = null;
      const almostGone = machineLeft < MACHINE_KILL;
      if (phase.step !== "watching") {
        goOn(phase, found.table, at, almostGone);
        return;
      }
      const chosen = victim(reading, found, at);
      if (chosen) end(chosen, found, at, almostGone);
    },
  };
}

const machineShare = (machine: MachineMemory): number =>
  machine.availableBytes / machine.totalBytes;

// A process and its parents, up to the top of the table.
function lineOf(table: ProcTable, start: number): Set<number> {
  const line = new Set<number>();
  for (
    let pid: number | undefined = start;
    pid !== undefined && table.has(pid) && !line.has(pid);
    pid = table.get(pid)?.ppid
  )
    line.add(pid);
  return line;
}
