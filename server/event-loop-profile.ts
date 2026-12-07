// The stall profiler of the event-loop log (task c7917a93). A stall of
// PROFILE_TRIGGER_MS or more starts a CPU profile of the main thread
// (node:inspector, one sample per PROFILE_INTERVAL_US) for PROFILE_RUN_MS. The
// stall that starts it is not in it (the thread was blocked); the run catches
// the next ones. At the first check after the run, the profiler stops and
// writes one "[event-loop] profile" line per stall of PROFILE_WINDOW_MIN_MS or
// more that the run caught (the largest PROFILE_TOP_STALLS): the functions
// that ran most in it ("self", the innermost frame of each sample) and the
// office code that ran most in it (the innermost frame inside the repo and
// outside node_modules). The next run waits PROFILE_COOLDOWN_MS from the end
// of the last one. After a profiler error the profiler logs once and never
// runs again in this process. Main process only, like the monitor.

import { Session } from "node:inspector";

export const PROFILE_TRIGGER_MS = 2000;
export const PROFILE_RUN_MS = 180_000;
export const PROFILE_COOLDOWN_MS = 3_600_000;
export const PROFILE_INTERVAL_US = 10_000;
export const PROFILE_WINDOW_MIN_MS = 1000;
// Stalls per run with a line, and entries per list in a line.
export const PROFILE_TOP_STALLS = 5;
export const PROFILE_TOP_FRAMES = 5;

// The fields of a .cpuprofile (Profiler.stop) that the profiler reads.
// Timestamps are epoch microseconds.
export interface CpuProfileFrame {
  functionName: string;
  url: string;
  // 0-based, -1 when unknown.
  lineNumber: number;
}

export interface CpuProfileNode {
  id: number;
  callFrame: CpuProfileFrame;
  children?: number[];
}

export interface CpuProfile {
  nodes: CpuProfileNode[];
  startTime: number;
  endTime: number;
  samples: number[];
  timeDeltas: number[];
}

// A stall's wall window, epoch milliseconds.
export interface StallWindow {
  fromMs: number;
  toMs: number;
}

export interface StallProfilerDeps {
  // Starts sampling every intervalUs; may throw.
  start: (intervalUs: number) => void;
  // Stops sampling and resolves to the profile; may throw or reject.
  stop: () => Promise<CpuProfile>;
  // The repo root (no trailing slash); office code is under it.
  repoRoot: string;
  // console.warn
  log: (line: string) => void;
}

export interface StallProfiler {
  // Called by the monitor at every check, with its monotonic time (ms), the
  // wall time (epoch ms, null when unreadable) and the lag of this check (ms,
  // 0 or more). Never throws.
  check: (now: number, wall: number | null, lag: number) => void;
  // Ends a running profile without a line. Never throws.
  stop: () => void;
}

// A frame as a line shows it: "<fn> (<where>)", <where> the path relative
// to the repo inside it, else the url as given, then ":<line>" (1-based);
// "native" for a frame with no url.
function frameLabel(frame: CpuProfileFrame, repoRoot: string): string {
  const fn = frame.functionName.replace(/\s+/g, "_") || "anonymous";
  const path = officePath(frame.url, repoRoot, true);
  let where = path ?? (frame.url || "native");
  if (frame.url && frame.lineNumber >= 0) where += `:${frame.lineNumber + 1}`;
  return `${fn} (${where.replace(/[()]/g, "_")})`;
}

// The path of `url` relative to the repo when it is inside it, else null.
// Without `withLibraries`, a path under node_modules is not office code.
function officePath(
  url: string,
  repoRoot: string,
  withLibraries: boolean,
): string | null {
  const path = url.startsWith("file://") ? url.slice("file://".length) : url;
  if (!path.startsWith(`${repoRoot}/`)) return null;
  const rel = path.slice(repoRoot.length + 1);
  if (
    !withLibraries &&
    (rel.startsWith("node_modules/") || rel.includes("/node_modules/"))
  )
    return null;
  return rel;
}

function topEntries(counts: Map<string, number>, total: number): string {
  const shown = [...counts]
    .sort((a, b) => b[1] - a[1])
    .slice(0, PROFILE_TOP_FRAMES)
    .map(([label, n]) => `${label} ${Math.round((100 * n) / total)}%`);
  return shown.length ? shown.join(", ") : "none";
}

export function stallProfileLines(
  profile: CpuProfile,
  windows: StallWindow[],
  repoRoot: string,
): string[] {
  const byId = new Map<number, CpuProfileNode>();
  const parent = new Map<number, number>();
  for (const node of profile.nodes) {
    byId.set(node.id, node);
    for (const child of node.children ?? []) parent.set(child, node.id);
  }
  // The innermost office frame of each node's stack, by node id.
  const officeOf = new Map<number, string | null>();
  const innermostOffice = (id: number): string | null => {
    if (officeOf.has(id)) return officeOf.get(id)!;
    const node = byId.get(id);
    let found: string | null = null;
    if (node) {
      if (officePath(node.callFrame.url, repoRoot, false) !== null)
        found = frameLabel(node.callFrame, repoRoot);
      else {
        const up = parent.get(id);
        if (up !== undefined) found = innermostOffice(up);
      }
    }
    officeOf.set(id, found);
    return found;
  };
  // Sample times, epoch ms.
  const times: number[] = [];
  let us = profile.startTime;
  for (const delta of profile.timeDeltas) {
    us += delta;
    times.push(us / 1000);
  }
  return windows.map(({ fromMs, toMs }) => {
    const self = new Map<string, number>();
    const office = new Map<string, number>();
    let total = 0;
    profile.samples.forEach((id, i) => {
      const at = times[i];
      if (at === undefined || at < fromMs || at > toMs) return;
      total++;
      const node = byId.get(id);
      if (node) {
        const leaf = frameLabel(node.callFrame, repoRoot);
        self.set(leaf, (self.get(leaf) ?? 0) + 1);
      }
      const own = innermostOffice(id);
      if (own !== null) office.set(own, (office.get(own) ?? 0) + 1);
    });
    return (
      `[event-loop] profile of the stall due ${new Date(fromMs).toISOString()}, ` +
      `${Math.round(toMs - fromMs)} ms, ${total} samples: ` +
      `self: ${topEntries(self, total)}; office code: ${topEntries(office, total)}`
    );
  });
}

export function createStallProfiler(deps: StallProfilerDeps): StallProfiler {
  let dead = false;
  let runStart: number | null = null;
  let endedAt: number | null = null;
  let windows: (StallWindow & { lag: number })[] = [];

  // Logs once; the profiler never runs again in this process.
  function fail(err: unknown): void {
    if (dead) return;
    dead = true;
    const why = err instanceof Error ? err.message : String(err);
    try {
      deps.log(
        `[event-loop] the stall profiler is off until the next restart: ${why}`,
      );
    } catch {}
  }

  function finish(now: number): void {
    runStart = null;
    endedAt = now;
    const caught = [...windows]
      .sort((a, b) => b.lag - a.lag)
      .slice(0, PROFILE_TOP_STALLS);
    windows = [];
    let profile: Promise<CpuProfile>;
    try {
      profile = deps.stop();
    } catch (err) {
      fail(err);
      return;
    }
    profile.then(
      (p) => {
        if (dead) return;
        try {
          const lines = caught.length
            ? stallProfileLines(p, caught, deps.repoRoot)
            : [
                `[event-loop] profile of ${Math.round(PROFILE_RUN_MS / 1000)} s: ` +
                  `no stall of ${PROFILE_WINDOW_MIN_MS} ms or more`,
              ];
          for (const line of lines) deps.log(line);
        } catch (err) {
          fail(err);
        }
      },
      (err: unknown) => fail(err),
    );
  }

  return {
    check(now, wall, lag) {
      if (dead) return;
      try {
        if (runStart !== null) {
          if (lag >= PROFILE_WINDOW_MIN_MS && wall !== null)
            windows.push({ fromMs: wall - lag, toMs: wall, lag });
          if (now - runStart >= PROFILE_RUN_MS) finish(now);
          return;
        }
        if (lag < PROFILE_TRIGGER_MS) return;
        if (endedAt !== null && now - endedAt < PROFILE_COOLDOWN_MS) return;
        runStart = now;
        windows = [];
        deps.start(PROFILE_INTERVAL_US);
      } catch (err) {
        const running = runStart !== null;
        runStart = null;
        fail(err);
        if (running) {
          // Best effort: no session left sampling after a failed start.
          try {
            deps.stop().catch(() => {});
          } catch {}
        }
      }
    },
    stop() {
      if (dead) return;
      dead = true;
      if (runStart === null) return;
      runStart = null;
      try {
        deps.stop().catch(() => {});
      } catch {}
    },
  };
}

// Production deps: one node:inspector Session per run.
export function inspectorProfilerDeps(
  repoRoot: string,
  _log: (line: string) => void,
): StallProfilerDeps {
  let session: Session | null = null;
  let startError: Error | null = null;
  return {
    repoRoot,
    log: _log,
    start(intervalUs) {
      startError = null;
      const s = new Session();
      session = s;
      s.connect();
      const note = (err: Error | null) => {
        if (err && startError === null) startError = err;
      };
      s.post("Profiler.enable", note);
      s.post("Profiler.setSamplingInterval", { interval: intervalUs }, note);
      s.post("Profiler.start", note);
    },
    stop() {
      return new Promise<CpuProfile>((resolve, reject) => {
        const s = session;
        session = null;
        if (!s) {
          reject(new Error("no profile is running"));
          return;
        }
        s.post("Profiler.stop", (err, result) => {
          try {
            s.disconnect();
          } catch {}
          if (startError !== null) reject(startError);
          else if (err) reject(err);
          else resolve(result.profile as unknown as CpuProfile);
        });
      });
    },
  };
}
