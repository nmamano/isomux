// The process guard (process-guard.ts) and the memory guard (memory-guard.ts)
// of one spawning process: the office
// for its own children, an agent runner for its. A child is known by the
// marker in its environment, which the office puts there.

import type { ChildProcess } from "child_process";
import { availableParallelism } from "os";
import {
  createProcessGuard,
  GUARD_FULL_READ_MS,
  GUARD_TICK_MS,
  parseProcessMarker,
  PROCESS_MARKER_ENV,
  sessionTaskCap,
  stopEndsEngine,
  type ProcessGuard,
  type ProcessStop,
} from "./process-guard.ts";
import { createMemoryGuard } from "./memory-guard.ts";
import type { OfficeGroups } from "./office-groups.ts";
import { readProcTable, type ProcTable } from "./proc-table.ts";

// Stops that no office listened to yet.
const HELD_STOPS = 100;

export interface GuardHost {
  // Watch a child from its spawn to its end, and what it leaves behind after
  // that. Nothing before start(). Without a marker it only starts the reads
  // for onTable.
  watch(
    child: ChildProcess,
    env: Record<string, string | undefined>,
    options: { isolated: boolean; cap?: number },
  ): void;
  // The argv to spawn for `argv`: in a split unit (office-groups.ts) it starts
  // in the agents' group.
  argvFor(
    argv: string[],
    options: { env: Record<string, string | undefined>; cwd?: string },
  ): string[];
  // The last stop of the session that `env` names.
  stopOf(env: Record<string, string | undefined>): ProcessStop | null;
  // Every stop from now on, the held ones first.
  listen(listener: (stop: ProcessStop) => void): () => void;
  // Returns a function that stops it. Linux only: elsewhere it does nothing.
  start(options?: {
    // Reads the table also with no child to watch, for this office.
    office?: string;
    // Each full read, at least each GUARD_FULL_READ_MS. Without `office`,
    // from the first child on.
    onTable?: (table: ProcTable) => void;
    beforeTick?: () => void;
    // The agents' own group (office-groups.ts).
    groups?: OfficeGroups | null;
  }): () => void;
}

export function createGuardHost(): GuardHost {
  // By the office part of the markers. More than one only when the office's
  // state root moved while a runner went on.
  const guards = new Map<string, ProcessGuard>();
  const listeners = new Set<(stop: ProcessStop) => void>();
  const held: ProcessStop[] = [];
  let running = false;
  let tableReader: ((table: ProcTable) => void) | undefined;
  // The reads for tableReader while there is no guard.
  let childStarted = false;
  let lastRead: number | null = null;

  const onStop = (stop: ProcessStop) => {
    console.warn(
      `[process-guard] stopped ${stop.scope} ${stop.marker}: ${stop.processes} processes, ${stop.threads} threads${
        stop.command
          ? `, out of memory: ${stop.command.name}, ${Math.round(stop.command.bytes / 2 ** 20)} MiB`
          : ""
      }`,
    );
    if (listeners.size === 0) {
      held.push(stop);
      if (held.length > HELD_STOPS) held.shift();
    }
    for (const listener of [...listeners]) listener(stop);
  };

  // By marker: the memory guard's stops that ended an engine.
  const memoryStops = new Map<string, ProcessStop>();
  let groups: OfficeGroups | null = null;
  const memory = createMemoryGuard({
    agentsGroup: () => groups?.agentsPath ?? null,
    sessions: (table) =>
      [...guards.values()].flatMap((guard) => guard.sessionsIn(table)),
    onStop: (stop) => {
      if (stopEndsEngine(stop)) memoryStops.set(stop.marker, stop);
      onStop(stop);
    },
  });

  function guardOf(office: string): ProcessGuard {
    let guard = guards.get(office);
    if (!guard) {
      const cores = availableParallelism();
      // One guard's reads are enough for the reader.
      const onTable = guards.size === 0 ? tableReader : undefined;
      guard = createProcessGuard({ office, cores, onStop, onTable });
      guards.set(office, guard);
    }
    return guard;
  }

  function readWithoutGuard(): void {
    if (!tableReader || !childStarted) return;
    const now = performance.now();
    if (lastRead !== null && now - lastRead < GUARD_FULL_READ_MS) return;
    lastRead = now;
    try {
      tableReader(readProcTable());
    } catch (error) {
      console.error("[process-guard] the table's reader failed:", error);
    }
  }

  function markerOf(env: Record<string, string | undefined>) {
    const text = env[PROCESS_MARKER_ENV];
    const marker = text ? parseProcessMarker(text) : null;
    return marker && text ? { text, office: marker.office } : null;
  }

  return {
    watch(child, env, { isolated, cap }) {
      const marker = markerOf(env);
      childStarted ||= running;
      if (!running || !marker || child.pid === undefined) return;
      const guard = guardOf(marker.office);
      const { pid: rootPid } = child;
      guard.register({
        marker: marker.text,
        ...{ rootPid, isolated },
        cap: cap ?? sessionTaskCap(availableParallelism()),
      });
      // A child whose setup failed has a "close" with no "exit".
      const ended = () => guard.rootExited(marker.text, rootPid);
      child.once("exit", ended);
      child.once("close", ended);
    },
    argvFor: (argv, options) => groups?.startThere(argv, options) ?? argv,
    stopOf(env) {
      const marker = markerOf(env);
      if (!marker) return null;
      return (
        guards.get(marker.office)?.stopOf(marker.text) ??
        memoryStops.get(marker.text) ??
        null
      );
    },
    listen(listener) {
      listeners.add(listener);
      for (const stop of held.splice(0)) listener(stop);
      return () => listeners.delete(listener);
    },
    start({ office, onTable, beforeTick, groups: split } = {}) {
      if (process.platform !== "linux") return () => {};
      running = true;
      tableReader = onTable;
      groups = split ?? null;
      if (office !== undefined) guardOf(office);
      const tick = () => {
        if (guards.size > 0) beforeTick?.();
        // First: it matters most that this one comes in time.
        try {
          memory.tick();
        } catch (error) {
          console.error("[memory-guard] a check failed:", error);
        }
        try {
          groups?.tick();
        } catch (error) {
          console.error("[memory-groups] a check failed:", error);
        }
        if (guards.size === 0) {
          readWithoutGuard();
          return;
        }
        for (const guard of guards.values()) {
          try {
            guard.tick();
          } catch (error) {
            console.error("[process-guard] a check failed:", error);
          }
        }
      };
      tick();
      const timer = setInterval(tick, GUARD_TICK_MS);
      timer.unref?.();
      return () => {
        running = false;
        tableReader = undefined;
        groups = null;
        childStarted = false;
        lastRead = null;
        clearInterval(timer);
        guards.clear();
        memoryStops.clear();
      };
    },
  };
}
