// The stall profiler of the event-loop log (task c7917a93): a stall of
// PROFILE_TRIGGER_MS or more starts a CPU profile; at the end of the run, one
// "[event-loop] profile" line per caught stall names the functions that ran
// in it. The profiler runs on fake deps and hand-built profiles here, and the
// production deps (node:inspector) once on a real busy block.
//
// The lines are log lines, not a protocol. These tests read only the agreed
// shape of an entry, `<fn> (<path>:<line>) <n>%`, the self entries before the
// office-code entries, and the values a line carries (due time, sample
// count), never its wording.

import { describe, expect, it } from "bun:test";
import { resolve } from "path";
import {
  createStallProfiler,
  inspectorProfilerDeps,
  PROFILE_COOLDOWN_MS,
  PROFILE_INTERVAL_US,
  PROFILE_RUN_MS,
  PROFILE_TOP_FRAMES,
  PROFILE_TOP_STALLS,
  PROFILE_TRIGGER_MS,
  PROFILE_WINDOW_MIN_MS,
  stallProfileLines,
  type CpuProfile,
  type CpuProfileFrame,
  type CpuProfileNode,
  type StallWindow,
} from "./event-loop-profile.ts";
import { createStallMonitor } from "./event-loop-stall.ts";

const ROOT = "/srv/office/isomux";
const T0 = Date.UTC(2026, 11, 7, 16, 0, 0, 0);

const frame = (
  functionName: string,
  path: string,
  line: number,
): CpuProfileFrame => ({ functionName, url: path, lineNumber: line });
// A frame of office code, at a 0-based line.
const office = (fn: string, rel: string, line: number, fileUrl = false) =>
  frame(fn, `${fileUrl ? "file://" : ""}${ROOT}/${rel}`, line);

const DISPATCH = office("dispatch", "server/index.ts", 9);

// A profile from samples given as (epoch ms, stack outermost first). Nodes are
// shared by path, as a real profile shares them; the first sample's delta is
// from startTime.
function buildProfile(
  samples: { atMs: number; stack: CpuProfileFrame[] }[],
  startMs = T0 - 60_000,
): CpuProfile {
  const root: CpuProfileNode = {
    id: 1,
    callFrame: frame("(root)", "", -1),
    children: [],
  };
  const nodes: CpuProfileNode[] = [root];
  const byPath = new Map<string, CpuProfileNode>();
  const ids: number[] = [];
  const deltas: number[] = [];
  let prevUs = startMs * 1000;
  for (const { atMs, stack } of samples) {
    let parent = root;
    let path = "";
    for (const f of stack) {
      path += `|${f.functionName}@${f.url}:${f.lineNumber}`;
      let node = byPath.get(path);
      if (!node) {
        node = { id: nodes.length + 1, callFrame: f, children: [] };
        nodes.push(node);
        byPath.set(path, node);
        parent.children!.push(node.id);
      }
      parent = node;
    }
    ids.push(parent.id);
    const us = atMs * 1000;
    deltas.push(us - prevUs);
    prevUs = us;
  }
  return {
    nodes,
    startTime: startMs * 1000,
    endTime: prevUs + 1000,
    samples: ids,
    timeDeltas: deltas,
  };
}

// n samples of one stack, 10 ms apart from atMs.
function run(atMs: number, n: number, stack: CpuProfileFrame[]) {
  return Array.from({ length: n }, (_, i) => ({ atMs: atMs + i * 10, stack }));
}

type Entry = { fn: string; at: string; pct: number };

// The entries of a line in order: `<fn> (<where>) <n>%`. <where> is
// `<path>:<line>` for a frame with a url; a native frame has none, and these
// tests do not fix what it shows instead.
function entries(line: string): Entry[] {
  return [...line.matchAll(/(\S+) \(([^()]*)\) (\d+)%/g)].map((m) => ({
    fn: m[1],
    at: m[2],
    pct: Number(m[3]),
  }));
}

function sampleCount(line: string): number {
  const m = line.match(/\b(\d+) samples\b/);
  expect(m).not.toBeNull();
  return Number(m![1]);
}

describe("stallProfileLines", () => {
  it("counts only the samples inside each window, and attributes each to its leaf (self) and its innermost office frame", () => {
    const a: StallWindow = { fromMs: T0, toMs: T0 + 1000 };
    const b: StallWindow = { fromMs: T0 + 5000, toMs: T0 + 6000 };
    const buildDiff = office("buildDiff", "server/diff.ts", 41);
    const render = office("render", "server/render.ts", 6);
    const stringify = frame("stringify", "", -1);
    // A library frame inside the repo: never office code.
    const libParse = frame("parse", `${ROOT}/node_modules/lib/parse.js`, 2);
    const profile = buildProfile([
      // Just before a: not counted.
      { atMs: T0 - 1, stack: [DISPATCH, render] },
      // a: 10 samples. Self: stringify 6, parse 4. Office: buildDiff 6 (the
      // innermost office frame, not its caller dispatch), render 4 (the
      // innermost office frame above a node_modules leaf).
      ...run(T0, 6, [DISPATCH, buildDiff, stringify]),
      ...run(T0 + 100, 4, [DISPATCH, render, libParse]),
      // Just after a: not counted.
      { atMs: T0 + 1001, stack: [DISPATCH, render] },
      // b: 4 samples, only render.
      ...run(T0 + 5000, 4, [DISPATCH, render]),
    ]);
    const [lineA, lineB] = stallProfileLines(profile, [a, b], ROOT);
    expect(lineA).toContain(new Date(a.fromMs).toISOString());
    expect(sampleCount(lineA)).toBe(10);
    expect(entries(lineA)).toEqual([
      { fn: "stringify", at: expect.any(String), pct: 60 },
      { fn: "parse", at: "node_modules/lib/parse.js:3", pct: 40 },
      { fn: "buildDiff", at: "server/diff.ts:42", pct: 60 },
      { fn: "render", at: "server/render.ts:7", pct: 40 },
    ]);
    expect(lineB).toContain(new Date(b.fromMs).toISOString());
    expect(sampleCount(lineB)).toBe(4);
    expect(entries(lineB)).toEqual([
      { fn: "render", at: "server/render.ts:7", pct: 100 },
      { fn: "render", at: "server/render.ts:7", pct: 100 },
    ]);
  });

  it("reads a file:// url, and does not count a sibling folder that shares the repo root's prefix", () => {
    const w: StallWindow = { fromMs: T0, toMs: T0 + 1000 };
    const viaFileUrl = office("load", "server/load.ts", 0, true);
    const sibling = frame("other", `${ROOT}-old/server/x.ts`, 4);
    const profile = buildProfile([
      ...run(T0, 3, [DISPATCH, viaFileUrl]),
      ...run(T0 + 100, 1, [DISPATCH, sibling]),
    ]);
    const [line] = stallProfileLines(profile, [w], ROOT);
    const office_ = entries(line).slice(2);
    // load is office code at 75%; the sibling's samples fall to dispatch.
    expect(office_).toEqual([
      { fn: "load", at: "server/load.ts:1", pct: 75 },
      { fn: "dispatch", at: "server/index.ts:10", pct: 25 },
    ]);
  });

  it("lists at most PROFILE_TOP_FRAMES per list, most first, and a sample with no office frame counts in self only", () => {
    const w: StallWindow = { fromMs: T0, toMs: T0 + 1000 };
    const leaves = Array.from({ length: PROFILE_TOP_FRAMES + 1 }, (_, i) =>
      office(`leaf${i}`, `server/l${i}.ts`, i),
    );
    // leaf i gets (i + 1) samples: leaf0 is the smallest and is cut.
    const samples = leaves.flatMap((leaf, i) =>
      run(T0 + i * 50, i + 1, [DISPATCH, leaf]),
    );
    // Native-only samples: no office frame at all.
    const nativeOnly = frame("gc", "", -1);
    samples.push(...run(T0 + 600, 3, [nativeOnly]));
    const profile = buildProfile(samples);
    const total = ((PROFILE_TOP_FRAMES + 1) * (PROFILE_TOP_FRAMES + 2)) / 2 + 3;
    const [line] = stallProfileLines(profile, [w], ROOT);
    expect(sampleCount(line)).toBe(total);
    const all = entries(line);
    expect(all).toHaveLength(2 * PROFILE_TOP_FRAMES);
    const self = all.slice(0, PROFILE_TOP_FRAMES).map((e) => e.fn);
    const officeFns = all.slice(PROFILE_TOP_FRAMES).map((e) => e.fn);
    const expected = leaves
      .map((l) => l.functionName)
      .reverse()
      .slice(0, PROFILE_TOP_FRAMES);
    expect(officeFns).toEqual(expected);
    // gc (3 samples) beats leaf1 and leaf0 in self; it is never office code.
    expect(self).toContain("gc");
    expect(self).not.toContain("leaf0");
    expect(officeFns).not.toContain("gc");
  });
});

// The profiler on fake deps. Profile lines go to their own sink.
function profilerRig(opts: { profile?: CpuProfile } = {}) {
  const s = {
    starts: [] as number[],
    stops: 0,
    logs: [] as string[],
    startThrows: false,
    stopRejects: false,
    profile: opts.profile ?? buildProfile([]),
  };
  const profiler = createStallProfiler({
    start: (us) => {
      s.starts.push(us);
      if (s.startThrows) throw new Error("start failed");
    },
    stop: () => {
      s.stops++;
      return s.stopRejects
        ? Promise.reject(new Error("stop failed"))
        : Promise.resolve(s.profile);
    },
    repoRoot: ROOT,
    log: (line) => s.logs.push(line),
  });
  return { s, profiler };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("createStallProfiler", () => {
  it("starts a profile at a stall of PROFILE_TRIGGER_MS, at PROFILE_INTERVAL_US, and not at one ms less", () => {
    const { s, profiler } = profilerRig();
    profiler.check(1000, T0, 0);
    profiler.check(2000, T0 + 1000, PROFILE_TRIGGER_MS - 1);
    expect(s.starts).toEqual([]);
    profiler.check(5000, T0 + 4000, PROFILE_TRIGGER_MS);
    expect(s.starts).toEqual([PROFILE_INTERVAL_US]);
    // A second big stall during the run starts nothing.
    profiler.check(9000, T0 + 8000, PROFILE_TRIGGER_MS * 3);
    expect(s.starts).toHaveLength(1);
    profiler.stop();
  });

  it("catches a stall of PROFILE_WINDOW_MIN_MS in the run, and not one ms less, one with no wall time, or the trigger stall", async () => {
    const wall = T0 + 30_000;
    const caughtDue = wall - PROFILE_WINDOW_MIN_MS;
    const { s, profiler } = profilerRig({
      profile: buildProfile([
        ...run(T0 - PROFILE_TRIGGER_MS + 1, 2, [DISPATCH]),
        ...run(caughtDue + 1, 2, [DISPATCH]),
        ...run(T0 + 50_000, 2, [DISPATCH]),
      ]),
    });
    profiler.check(0, T0, PROFILE_TRIGGER_MS);
    profiler.check(30_000, wall, PROFILE_WINDOW_MIN_MS);
    profiler.check(51_000, T0 + 51_000, PROFILE_WINDOW_MIN_MS - 1);
    profiler.check(60_000, null, PROFILE_WINDOW_MIN_MS * 5);
    profiler.check(PROFILE_RUN_MS, T0 + PROFILE_RUN_MS, 0);
    await settle();
    expect(s.logs).toHaveLength(1);
    expect(s.logs[0]).toContain(new Date(caughtDue).toISOString());
    expect(sampleCount(s.logs[0])).toBe(2);
  });

  it("stops at the first check PROFILE_RUN_MS after the start and logs one line per caught stall, largest first, at most PROFILE_TOP_STALLS", async () => {
    // Six caught stalls in the run, lags 1-6 times PROFILE_WINDOW_MIN_MS. Each
    // window holds 2 samples, so every line has something to show.
    const startAt = 10_000;
    const lags = [3000, 1000, 6000, 2000, 5000, 4000].map(
      (k) => (k / 1000) * PROFILE_WINDOW_MIN_MS,
    );
    const stallWall = (i: number) => T0 + (i + 1) * 20_000;
    const samples = lags.flatMap((lag, i) =>
      run(stallWall(i) - lag + 1, 2, [DISPATCH]),
    );
    const { s, profiler } = profilerRig({ profile: buildProfile(samples) });
    // The trigger stall at wall T0: its own window is not caught.
    profiler.check(startAt, T0, PROFILE_TRIGGER_MS);
    lags.forEach((lag, i) =>
      profiler.check(startAt + (i + 1) * 20_000, stallWall(i), lag),
    );
    profiler.check(startAt + PROFILE_RUN_MS - 1, T0 + PROFILE_RUN_MS - 1, 0);
    await settle();
    expect({ stops: s.stops, logs: s.logs.length }).toEqual({
      stops: 0,
      logs: 0,
    });
    profiler.check(startAt + PROFILE_RUN_MS, T0 + PROFILE_RUN_MS, 0);
    expect(s.stops).toBe(1);
    await settle();
    expect(s.logs).toHaveLength(Math.min(PROFILE_TOP_STALLS, lags.length));
    // Largest first, by due time; the smallest stall and the trigger stall
    // have no line.
    const order = lags
      .map((lag, i) => ({ lag, due: new Date(stallWall(i) - lag) }))
      .sort((x, y) => y.lag - x.lag)
      .slice(0, PROFILE_TOP_STALLS)
      .map((x) => x.due.toISOString());
    expect(
      s.logs.map((l) => order.findIndex((due) => l.includes(due))),
    ).toEqual(order.map((_, i) => i));
    for (const line of s.logs) expect(sampleCount(line)).toBe(2);
  });

  it("logs one line with no entries when the run caught no stall", async () => {
    const { s, profiler } = profilerRig({
      profile: buildProfile(run(T0 + 5000, 5, [DISPATCH])),
    });
    profiler.check(0, T0, PROFILE_TRIGGER_MS);
    profiler.check(PROFILE_RUN_MS, T0 + PROFILE_RUN_MS, 0);
    await settle();
    expect(s.logs).toHaveLength(1);
    expect(entries(s.logs[0])).toEqual([]);
  });

  it("waits PROFILE_COOLDOWN_MS from the end of a run before the next", async () => {
    const { s, profiler } = profilerRig();
    profiler.check(0, T0, PROFILE_TRIGGER_MS);
    const end = PROFILE_RUN_MS;
    profiler.check(end, T0 + end, 0);
    await settle();
    profiler.check(end + PROFILE_COOLDOWN_MS - 1, T0, PROFILE_TRIGGER_MS);
    expect(s.starts).toHaveLength(1);
    profiler.check(end + PROFILE_COOLDOWN_MS, T0, PROFILE_TRIGGER_MS);
    expect(s.starts).toHaveLength(2);
    profiler.stop();
  });

  it("stop() ends a running profile with no line", async () => {
    const { s, profiler } = profilerRig({
      profile: buildProfile(run(T0 + 5000, 5, [DISPATCH])),
    });
    profiler.check(0, T0, PROFILE_TRIGGER_MS);
    profiler.check(10_000, T0 + 10_000, PROFILE_WINDOW_MIN_MS * 2);
    profiler.stop();
    expect(s.stops).toBe(1);
    await settle();
    profiler.check(PROFILE_RUN_MS, T0 + PROFILE_RUN_MS, 0);
    await settle();
    expect({ stops: s.stops, logs: s.logs }).toEqual({ stops: 1, logs: [] });
  });

  for (const failing of ["start", "stop"] as const)
    it(`after a ${failing} that fails, logs once and never runs again`, async () => {
      const { s, profiler } = profilerRig();
      if (failing === "start") s.startThrows = true;
      else s.stopRejects = true;
      // check never throws: a throw here fails the test.
      profiler.check(0, T0, PROFILE_TRIGGER_MS);
      profiler.check(PROFILE_RUN_MS, T0 + PROFILE_RUN_MS, 0);
      await settle();
      expect(s.logs).toHaveLength(1);
      const later = PROFILE_RUN_MS + PROFILE_COOLDOWN_MS * 2;
      s.startThrows = false;
      s.stopRejects = false;
      profiler.check(later, T0 + later, PROFILE_TRIGGER_MS);
      profiler.check(later + PROFILE_RUN_MS, T0, 0);
      await settle();
      expect({ starts: s.starts.length, logs: s.logs.length }).toEqual({
        starts: 1,
        logs: 1,
      });
    });
});

describe("the monitor and the profiler", () => {
  it("checks the profiler at every check with the lag, stops it with the monitor, and keeps logging stalls when the profiler fails", async () => {
    let t = 0;
    const monitorLogs: string[] = [];
    const { s, profiler } = profilerRig();
    s.startThrows = true;
    const seen: { now: number; wall: number | null; lag: number }[] = [];
    const monitor = createStallMonitor(
      {
        now: () => t,
        wallNow: () => T0 + t,
        cpuUsage: () => ({ user: 0, system: 0 }),
        loadAvg: () => 1,
        rssBytes: () => 1e9,
        busyAgents: () => [],
        log: (line) => monitorLogs.push(line),
        profiler: {
          check: (now, wall, lag) => {
            seen.push({ now, wall, lag });
            profiler.check(now, wall, lag);
          },
          stop: () => {
            seen.push({ now: -1, wall: null, lag: -1 });
            profiler.stop();
          },
        },
      },
      { intervalMs: 100, thresholdMs: 200, minLogGapMs: 60_000 },
    );
    monitor.check();
    t += 100;
    monitor.check();
    t += 100 + PROFILE_TRIGGER_MS;
    monitor.check();
    expect(seen).toEqual([
      { now: 0, wall: T0, lag: 0 },
      { now: 100, wall: T0 + 100, lag: 0 },
      { now: t, wall: T0 + t, lag: PROFILE_TRIGGER_MS },
    ]);
    // The start threw: one profiler line; the stall line is still written.
    expect({ profiler: s.logs.length, monitor: monitorLogs.length }).toEqual({
      profiler: 1,
      monitor: 1,
    });
    t += 70_000 + PROFILE_TRIGGER_MS;
    monitor.check();
    expect(monitorLogs).toHaveLength(2);
    monitor.stop();
    expect(seen.at(-1)).toEqual({ now: -1, wall: null, lag: -1 });
  });
});

// The real inspector, once: a busy block in a named function of this file is
// office code in its window. 300 ms at PROFILE_INTERVAL_US is ~24 samples.
describe("inspectorProfilerDeps", () => {
  it("profiles a blocked thread so that the line names the function that blocked it", async () => {
    const root = resolve(import.meta.dir, "..");
    const logs: string[] = [];
    const deps = inspectorProfilerDeps(root, (l) => logs.push(l));
    deps.start(PROFILE_INTERVAL_US);
    let profile: CpuProfile;
    const from = Date.now();
    try {
      blockTheThreadForProfileTest(300);
    } finally {
      profile = await deps.stop();
    }
    const to = Date.now();
    const [line] = stallProfileLines(
      profile,
      [{ fromMs: from, toMs: to }],
      root,
    );
    expect(logs).toEqual([]);
    expect(sampleCount(line)).toBeGreaterThan(5);
    const officeFns = entries(line)
      .filter((e) => e.at.startsWith("server/event-loop-profile.test.ts:"))
      .map((e) => e.fn);
    expect(officeFns).toContain("blockTheThreadForProfileTest");
  });
});

function blockTheThreadForProfileTest(ms: number): number {
  const end = Date.now() + ms;
  let x = 0;
  while (Date.now() < end) x += Math.sqrt(x + 1);
  return x;
}
