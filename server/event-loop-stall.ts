// The event-loop stall log (task 2ece7247). A cheap check every 100 ms; when it
// runs 200 ms or more late, the server writes one "[event-loop]" line that says
// what started in the stalled window and what was in flight. Main process only:
// runOfficeMain starts it, the in-process test harness never does.
//
// The office notes what it starts (requests, socket commands, turns, session
// starts, schedules, its own timers) in a fixed ring with a write counter.
// Each check stores the counter, so "started in the window" is every note with
// a later sequence number. The work that blocked the loop started in that
// window, or is a continuation of something older: the in-flight requests and
// the running turns cover the second case.

import { loadavg } from "os";
import { resolve } from "path";
import {
  createStallProfiler,
  inspectorProfilerDeps,
  type StallProfiler,
} from "./event-loop-profile.ts";

export type LoopActivityKind =
  | "http"
  | "ws"
  | "turn"
  | "session"
  | "schedule"
  | "scheduled-message"
  | "timer";

const RING_SIZE = 256;
const ringKinds = new Array<LoopActivityKind>(RING_SIZE);
const ringLabels = new Array<string>(RING_SIZE);
let ringSeq = 0;

const inFlight = new Map<number, string>();
let nextRequestId = 0;

// One entry in a fixed ring with a write counter; no timestamp.
export function noteLoopActivity(kind: LoopActivityKind, label: string): void {
  const at = ringSeq % RING_SIZE;
  ringKinds[at] = kind;
  ringLabels[at] = label;
  ringSeq++;
}

// Notes "http <label>" and registers the request as in flight. The returned
// function ends it; a second call does nothing.
export function trackRequest(label: string): () => void {
  noteLoopActivity("http", label);
  const id = nextRequestId++;
  inFlight.set(id, label);
  return () => {
    inFlight.delete(id);
  };
}

const ROUTE_SEGMENT = /^[A-Za-z_-]{1,24}$/;
const MAX_ROUTE_SEGMENTS = 5;

// "GET /api/agents/:id/messages": no query, no host, at most 5 segments; a
// segment that does not match /^[A-Za-z_-]{1,24}$/ becomes ":id". An app-host
// request is "app-host", with no method and no path.
export function routeLabel(
  method: string,
  url: string,
  appHost: boolean,
): string {
  if (appHost) return "app-host";
  const verb = /^[A-Z]{1,16}$/.test(method) ? method : "?";
  let path: string | null = null;
  try {
    path = new URL(url).pathname;
  } catch {
    if (url.startsWith("/")) path = url.split(/[?#]/, 1)[0];
  }
  if (path === null) return `${verb} ?`;
  const segments = path
    .split("/")
    .filter((s) => s !== "")
    .slice(0, MAX_ROUTE_SEGMENTS)
    .map((s) => (ROUTE_SEGMENT.test(s) ? s : ":id"));
  return `${verb} /${segments.join("/")}`;
}

// A WebSocket command type as it goes in the ring: the type when it matches
// /^[a-z_]{1,40}$/, else "?".
export function wsTypeLabel(type: unknown): string {
  return typeof type === "string" && /^[a-z_]{1,40}$/.test(type) ? type : "?";
}

export interface StallMonitorDeps {
  // performance.now()
  now: () => number;
  // Date.now()
  wallNow: () => number;
  // process.cpuUsage(), microseconds, all threads of the process
  cpuUsage: () => { user: number; system: number };
  // os.loadavg()[0]
  loadAvg: () => number;
  // process.memoryUsage.rss(), read only at a stall
  rssBytes: () => number;
  // The agents with a running turn ("<agent id> <engine>"), read only at a
  // stall.
  busyAgents: () => string[];
  // console.warn
  log: (line: string) => void;
  // The stall profiler (server/event-loop-profile.ts): checked at every
  // check, stopped with the monitor.
  profiler?: StallProfiler;
}

export interface StallMonitorOptions {
  intervalMs?: number; // 100
  thresholdMs?: number; // 200
  minLogGapMs?: number; // 60_000
}

export interface StallMonitor {
  // Never throws.
  check(): void;
  stop(): void;
}

const MAX_WINDOW_GROUPS = 12;
const MAX_IN_FLIGHT_GROUPS = 6;

// "a x3, b, c" in first-seen order, or most first when byCount, capped.
function groups(
  labels: Iterable<string>,
  max: number,
  byCount = false,
): string {
  const counts = new Map<string, number>();
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
  let entries = [...counts];
  if (byCount) entries = entries.sort((a, b) => b[1] - a[1]);
  const shown = entries
    .slice(0, max)
    .map(([label, n]) => (n > 1 ? `${label} x${n}` : label));
  if (entries.length > max) shown.push(`+${entries.length - max} more`);
  return shown.join(", ");
}

// A value read at a stall; "?" when its dep throws.
function read<T>(fn: () => T, show: (value: T) => string): string {
  try {
    return show(fn());
  } catch {
    return "?";
  }
}

function isoAt(ms: number): string {
  return new Date(ms).toISOString();
}

export function createStallMonitor(
  deps: StallMonitorDeps,
  opts: StallMonitorOptions = {},
): StallMonitor {
  const intervalMs = opts.intervalMs ?? 100;
  const thresholdMs = opts.thresholdMs ?? 200;
  const minLogGapMs = opts.minLogGapMs ?? 60_000;

  let lastCheck: number | null = null;
  let lastCpu: number | null = null;
  let windowSeq = ringSeq;
  // The lines of the last minute (monotonic time, lag).
  let logged: { at: number; lag: number }[] = [];
  let skipped: { count: number; firstWall: number | null; maxLag: number } = {
    count: 0,
    firstWall: null,
    maxLag: 0,
  };
  let stopped = false;

  const cpuNow = (): number | null => {
    try {
      const { user, system } = deps.cpuUsage();
      return user + system;
    } catch {
      return null;
    }
  };

  const wallOrNull = (): number | null => {
    try {
      return deps.wallNow();
    } catch {
      return null;
    }
  };

  function windowText(): string {
    const count = ringSeq - windowSeq;
    const kept = Math.min(count, RING_SIZE);
    const labels: string[] = [];
    for (let seq = ringSeq - kept; seq < ringSeq; seq++) {
      const at = seq % RING_SIZE;
      labels.push(`${ringKinds[at]} ${ringLabels[at]}`);
    }
    let text = labels.length
      ? groups(labels, MAX_WINDOW_GROUPS)
      : "nothing noted";
    if (count > kept) text += `, +${count - kept} not kept`;
    return text;
  }

  function inFlightText(): string {
    const parts: string[] = [];
    if (inFlight.size)
      parts.push(groups(inFlight.values(), MAX_IN_FLIGHT_GROUPS, true));
    const busy = read(deps.busyAgents, (agents) =>
      agents.length ? groups(agents, MAX_IN_FLIGHT_GROUPS, true) : "",
    );
    if (busy) parts.push(`turns ${busy}`);
    return parts.length ? parts.join("; ") : "nothing";
  }

  function report(now: number, lag: number, cpu: number | null): void {
    logged = logged.filter((line) => now - line.at < minLogGapMs);
    const largest = logged.reduce((max, line) => Math.max(max, line.lag), 0);
    const wall = wallOrNull();
    if (logged.length > 0 && lag < 2 * largest) {
      skipped.count++;
      skipped.firstWall ??= wall === null ? null : wall - lag;
      skipped.maxLag = Math.max(skipped.maxLag, lag);
      return;
    }
    const due = wall === null ? "?" : isoAt(wall - lag);
    const cpuMs =
      cpu === null || lastCpu === null
        ? "?"
        : String(Math.round((cpu - lastCpu) / 1000));
    const load = read(deps.loadAvg, (v) => v.toFixed(2));
    const rss = read(deps.rssBytes, (v) => `${Math.round(v / 1e6)} MB`);
    let line =
      `[event-loop] stalled ${Math.round(lag)} ms, due ${due} ` +
      `(process cpu ${cpuMs} ms, load ${load}, rss ${rss})`;
    if (skipped.count > 0) {
      const since = skipped.firstWall === null ? "?" : isoAt(skipped.firstWall);
      line +=
        ` (+${skipped.count} not logged since ${since}, ` +
        `largest ${Math.round(skipped.maxLag)} ms)`;
    }
    line += `; started in the window: ${windowText()}; in flight: ${inFlightText()}`;
    logged.push({ at: now, lag });
    skipped = { count: 0, firstWall: null, maxLag: 0 };
    deps.log(line);
  }

  return {
    check() {
      if (stopped) return;
      let now: number;
      try {
        now = deps.now();
      } catch {
        return;
      }
      const cpu = cpuNow();
      const lag =
        lastCheck === null ? 0 : Math.max(0, now - lastCheck - intervalMs);
      try {
        if (lag >= thresholdMs) report(now, lag, cpu);
      } catch {
        // A stall line must never end the server.
      } finally {
        lastCheck = now;
        lastCpu = cpu;
        windowSeq = ringSeq;
      }
      try {
        deps.profiler?.check(now, wallOrNull(), lag);
      } catch {
        // Nor a profile.
      }
    },
    stop() {
      stopped = true;
      try {
        deps.profiler?.stop();
      } catch {}
    },
  };
}

// Production: createStallMonitor with the real deps, the stall profiler on
// node:inspector, and an unref'd setInterval(check, 100). Returns the stop
// function.
export function startEventLoopStallMonitor(
  busyAgents: () => string[],
): () => void {
  const monitor = createStallMonitor({
    now: () => performance.now(),
    wallNow: () => Date.now(),
    cpuUsage: () => process.cpuUsage(),
    loadAvg: () => loadavg()[0],
    rssBytes: () => process.memoryUsage.rss(),
    busyAgents,
    log: (line) => console.warn(line),
    profiler: createStallProfiler(
      inspectorProfilerDeps(resolve(import.meta.dir, ".."), (line) =>
        console.warn(line),
      ),
    ),
  });
  const timer = setInterval(() => monitor.check(), 100);
  timer.unref?.();
  return () => {
    clearInterval(timer);
    monitor.stop();
  };
}
