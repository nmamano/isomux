// The CI heap report (task 06ef6918): scripts/heap-preload.cjs writes a start
// line when a Node heap starts and an end line when it exits, and the CI
// summary reads them. The report format is the contract between the two:
//   start: {"start":true,"pid":1,"threadId":0}
//   end:   {"end":true,"pid":1,"threadId":0,"peak":<bytes>,"limit":<bytes>}
import { afterEach, describe, expect, it } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { printSummary, runStage, stageEnv, stages } from "./ci";
import { FILE_TIMES_ENV } from "./test-shards";
import {
  HEAP_WARN_RATIO,
  heapEnv,
  crashMarker,
  heapLines,
  readHeapReport,
  rssLines,
  runMarker,
  type HeapUse,
} from "./heap-report";
import { eslintNodeOptions } from "./lint";

const PRELOAD = join(import.meta.dir, "heap-preload.cjs");
const MIB = 2 ** 20;
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), "heap-report-test-"));
  roots.push(root);
  return root;
}

const start = (pid: number, threadId: number) =>
  JSON.stringify({ start: true, pid, threadId });
const end = (pid: number, threadId: number, peak: number, limit: number) =>
  JSON.stringify({ end: true, pid, threadId, peak, limit });
const report = (...lines: string[]) => lines.map((l) => `${l}\n`).join("");

function use(
  peakBytes: number,
  limitBytes: number,
  lost = 0,
  crashes: string[] = [],
): HeapUse {
  return { peakBytes, limitBytes, heaps: 1, lost, crashes };
}

// Node, not Bun: Bun ignores NODE_OPTIONS --require.
function node(): string {
  const path = Bun.which("node");
  expect(path).not.toBeNull();
  return path!;
}

// One Node run of `script` with the heap env.
async function runNode(
  script: string,
  env: Record<string, string>,
): Promise<{ code: number; signal: string | null; stdout: string }> {
  const child = Bun.spawn([node(), "-e", script], {
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "ignore",
  });
  const [stdout, code] = await Promise.all([
    new Response(child.stdout).text(),
    child.exited,
  ]);
  const signal = child.signalCode;
  return { code, signal: signal === null ? null : String(signal), stdout };
}

describe("readHeapReport", () => {
  it("reads no report from empty text", () => {
    expect(readHeapReport("")).toBeUndefined();
  });

  it("picks the worst heap by its share of its own limit, not by bytes", () => {
    const text = report(
      start(7, 0),
      start(7, 1),
      // 60% of a small limit.
      end(7, 1, 600 * MIB, 1000 * MIB),
      // More bytes, but 25% of a large one.
      end(7, 0, 1000 * MIB, 4000 * MIB),
    );
    expect(readHeapReport(text)).toEqual({
      peakBytes: 600 * MIB,
      limitBytes: 1000 * MIB,
      heaps: 2,
      lost: 0,
      crashes: [],
    });
  });

  it("counts a heap that started and never ended as lost, pairing by process and thread", () => {
    // The lint retry: the first ESLint process lost a thread (threadId 1);
    // the second process reuses threadIds 0 and 1 and ends both.
    const text = report(
      start(10, 0),
      start(10, 1),
      end(10, 0, 100 * MIB, 4000 * MIB),
      start(11, 0),
      start(11, 1),
      end(11, 0, 200 * MIB, 4000 * MIB),
      end(11, 1, 300 * MIB, 4000 * MIB),
    );
    expect(readHeapReport(text)).toMatchObject({
      peakBytes: 300 * MIB,
      heaps: 3,
      lost: 1,
    });
  });

  it("reports only lost heaps when none ended", () => {
    expect(readHeapReport(report(start(3, 0)))).toMatchObject({
      heaps: 0,
      lost: 1,
    });
  });

  it("skips a line it cannot read and keeps the rest", () => {
    const text = report(
      start(5, 0),
      "not json",
      '{"end":true,"pid":5',
      end(5, 0, 10 * MIB, 100 * MIB),
    );
    expect(readHeapReport(text)).toEqual({
      peakBytes: 10 * MIB,
      limitBytes: 100 * MIB,
      heaps: 1,
      lost: 0,
      crashes: [],
    });
  });

  // scripts/lint.ts writes a run marker before each ESLint run and a crash
  // marker after a run that crashed; the summary judges the last run.
  it("counts a lost heap only in the last run, and keeps the crash of an earlier run", () => {
    const text = report(
      runMarker("3").trimEnd(),
      // The first run's main thread crashed before it started a thread.
      start(20, 0),
      crashMarker("exit 133, SIGTRAP").trimEnd(),
      runMarker("off").trimEnd(),
      start(21, 0),
      end(21, 0, 200 * MIB, 4000 * MIB),
    );
    expect(readHeapReport(text)).toEqual({
      peakBytes: 200 * MIB,
      limitBytes: 4000 * MIB,
      heaps: 1,
      lost: 0,
      crashes: ["exit 133, SIGTRAP"],
      // The first run's threads: the retry after a crash always runs with none.
      threads: "3",
    });
  });

  it("counts a lost heap of the last run, and the worst heap of every run", () => {
    const text = report(
      runMarker("3").trimEnd(),
      start(30, 0),
      start(30, 1),
      // The worst share is in the first run.
      end(30, 1, 900 * MIB, 1000 * MIB),
      crashMarker("exit 134, SIGABRT").trimEnd(),
      runMarker("off").trimEnd(),
      start(31, 0),
      start(31, 1),
      end(31, 0, 100 * MIB, 4000 * MIB),
    );
    expect(readHeapReport(text)).toEqual({
      peakBytes: 900 * MIB,
      limitBytes: 1000 * MIB,
      heaps: 2,
      lost: 1,
      crashes: ["exit 134, SIGABRT"],
      threads: "3",
    });
  });

  it("reads a marker as no heap", () => {
    // Each marker is one report line.
    for (const marker of [runMarker("3"), crashMarker("exit 133, SIGTRAP")])
      expect(marker.split("\n")).toEqual([marker.trimEnd(), ""]);
    expect(readHeapReport(runMarker("off"))).toBeUndefined();
    expect(
      readHeapReport(report(runMarker("off").trimEnd(), start(40, 0))),
    ).toMatchObject({ heaps: 0, lost: 1 });
  });
});

describe("heapLines", () => {
  it("one line that names the stage and its share, with no warning below the ratio", () => {
    const lines = heapLines("lint", use(600 * MIB, 1000 * MIB));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("lint");
    expect(lines[0]).toMatch(/\b60%/);
    // Just under the ratio still has no warning.
    expect(
      heapLines("tsc", use(HEAP_WARN_RATIO * 1000 * MIB - 1, 1000 * MIB)),
    ).toHaveLength(1);
  });

  it("adds a warning line at the ratio and above", () => {
    for (const share of [HEAP_WARN_RATIO, 0.95]) {
      const lines = heapLines("tsc", use(share * 1000 * MIB, 1000 * MIB));
      expect({ share, lines: lines.length }).toEqual({ share, lines: 2 });
      expect(lines[1]).toContain("tsc");
    }
  });

  it("warns when a heap was lost, also when the worst finished heap is low", () => {
    const lines = heapLines("lint", use(100 * MIB, 1000 * MIB, 1));
    expect(lines.length).toBeGreaterThan(1);
  });

  it("names a crashed run instead of a lost heap, and still warns on a lost heap of the last run", () => {
    const clean = heapLines("lint", use(100 * MIB, 1000 * MIB));
    const lost = heapLines("lint", use(100 * MIB, 1000 * MIB, 1));
    // The condition the check rests on: a lost heap gives a line.
    expect(lost.length).toBe(clean.length + 1);
    const crashed = heapLines(
      "lint",
      use(100 * MIB, 1000 * MIB, 0, ["exit 133, SIGTRAP"]),
    );
    expect(crashed.slice(0, clean.length)).toEqual(clean);
    expect(crashed).toHaveLength(clean.length + 1);
    expect(crashed.at(-1)).toContain("133");
    expect(crashed.at(-1)).toContain("SIGTRAP");
    expect(crashed.filter((line) => lost.includes(line))).toEqual(clean);
    const both = heapLines(
      "lint",
      use(100 * MIB, 1000 * MIB, 1, ["exit 133, SIGTRAP"]),
    );
    expect(both).toEqual(expect.arrayContaining([...lost, crashed.at(-1)]));
    expect(both).toHaveLength(clean.length + 2);
  });

  it("warns when no heap reported at all", () => {
    const lines = heapLines("tsc", undefined);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines[0]).toContain("tsc");
    // Only a start line: the same as no report, never a share of nothing.
    expect(heapLines("tsc", readHeapReport(report(start(1, 0))))).toEqual(
      lines,
    );
  });

  // Task 3feae2b6: a no-thread lint warns only when it was the stage that
  // ended last (it set the CI time); otherwise its first row notes it.
  describe("lint with no threads and the stage that ended last", () => {
    const GIB = 1024 ** 3;
    const crash = "exit 133, SIGTRAP";
    const off = (heaps: number, crashes: string[] = []): HeapUse => ({
      ...use(300 * MIB, 1000 * MIB, 0, crashes),
      heaps,
      threads: "off",
      available: 9.3 * GIB,
      need: 18.5 * GIB,
    });
    // A report, no report, and a crash before the last run: the extra
    // lines of each stay, and only the no-threads line moves.
    const cases = [
      { label: "report", use: off(1) },
      { label: "no report", use: off(0) },
      { label: "crash", use: off(1, [crash]) },
    ];

    it("unknown or lint itself: the warning line, as before", () => {
      for (const { label, use: u } of cases) {
        const threaded = heapLines("lint", { ...u, threads: "3" });
        const unknown = heapLines("lint", u);
        // The condition the check rests on: no threads adds one line.
        expect({ label, extra: unknown.length - threaded.length }).toEqual({
          label,
          extra: 1,
        });
        expect({ label, lines: heapLines("lint", u, "lint") }).toEqual({
          label,
          lines: unknown,
        });
      }
    });

    it("another stage ended last: no warning line, and the first row names that stage", () => {
      for (const { label, use: u } of cases) {
        const threaded = heapLines("lint", { ...u, threads: "3" });
        const warning = heapLines("lint", u).find(
          (line) => !threaded.includes(line),
        );
        // The condition the check rests on: a warning is due when unknown.
        expect({ label, warning: typeof warning }).toEqual({
          label,
          warning: "string",
        });
        const lines = heapLines("lint", u, "bun test");
        expect({ label, warned: lines.includes(warning!) }).toEqual({
          label,
          warned: false,
        });
        // Every other line as with threads; only the first row gains a
        // note that names the stage that ended last, with no warning sign.
        expect({ label, rest: lines.slice(1) }).toEqual({
          label,
          rest: threaded.slice(1),
        });
        expect(lines[0]).not.toBe(threaded[0]);
        expect(lines[0].startsWith(threaded[0])).toBe(true);
        expect(lines[0].slice(threaded[0].length)).toContain("bun test");
        expect(lines[0]).not.toContain("⚠");
      }
    });

    it("lint with threads: neither the warning nor the note, whatever ended last", () => {
      // A threaded first run, then a crash: the retry has no threads, but
      // only the first run's threads count.
      for (const u of [
        { ...off(1), threads: "3" },
        { ...off(1, [crash]), threads: "3" },
      ])
        for (const last of ["lint", "bun test"])
          expect({ last, lines: heapLines("lint", u, last) }).toEqual({
            last,
            lines: heapLines("lint", u),
          });
    });
  });
});

describe("rssLines", () => {
  const BUDGET = 1000 * MIB;

  it("one line that names the stage and its share of the budget, with no warning below the ratio", () => {
    const lines = rssLines("tsc", 600 * MIB, BUDGET);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("tsc");
    expect(lines[0]).toMatch(/\b60%/);
    expect(rssLines("tsc", HEAP_WARN_RATIO * BUDGET - 1, BUDGET)).toHaveLength(
      1,
    );
  });

  it("adds a warning line at the ratio and above, also over the budget", () => {
    for (const share of [HEAP_WARN_RATIO, 0.95, 1.2]) {
      const lines = rssLines("tsc", share * BUDGET, BUDGET);
      expect({ share, lines: lines.length }).toEqual({ share, lines: 2 });
      expect(lines[1]).toContain("tsc");
    }
  });

  it("warns when the stage reported no peak", () => {
    const lines = rssLines("tsc", undefined, BUDGET);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines[0]).toContain("tsc");
  });
});

describe("heapEnv", () => {
  it("names the report file and adds the quoted preload to the existing options", () => {
    const env = heapEnv("/r/x.heap", "--max-old-space-size=4096");
    expect(env.ISOMUX_HEAP_REPORT).toBe("/r/x.heap");
    expect(env.NODE_OPTIONS).toContain("--max-old-space-size=4096");
    expect(env.NODE_OPTIONS).toContain(`--require "${PRELOAD}"`);
    expect(heapEnv("/r/x.heap").NODE_OPTIONS).toBe(`--require "${PRELOAD}"`);
  });
});

describe("the preload in a real Node run", () => {
  it("writes a start and an end line, with the heap held at exit and a limit that follows the cap", async () => {
    const dir = scratch();
    // About 52 MB of doubles on the heap, held until exit.
    const hold = "globalThis.keep = new Array(6_500_000).fill(0.5);";
    const limits: number[] = [];
    for (const cap of [128, 256]) {
      const file = join(dir, `${cap}.heap`);
      const run = await runNode(
        hold,
        heapEnv(file, `--max-old-space-size=${cap}`),
      );
      expect(run.code).toBe(0);
      const text = readFileSync(file, "utf8");
      expect(text.trim().split("\n")).toHaveLength(2);
      const got = readHeapReport(text)!;
      expect({ heaps: got.heaps, lost: got.lost }).toEqual({
        heaps: 1,
        lost: 0,
      });
      expect(got.peakBytes).toBeGreaterThanOrEqual(6_500_000 * 8);
      limits.push(got.limitBytes);
    }
    // The young generation is the same in both runs.
    expect(limits[1] - limits[0]).toBe(128 * MIB);
  });

  it("keeps a full-GC peak from before exit when the heap shrank by then", async () => {
    const dir = scratch();
    const file = join(dir, "peak.heap");
    // Hold about 80 MB through full GCs (promoted garbage under a small cap
    // forces them), then drop it before exit.
    const script = [
      "let big = new Array(10_000_000).fill(0.5);",
      "const ring = [];",
      "for (let i = 0; i < 400; i++) ring[i % 8] = new Array(50_000).fill(0.5);",
      "big = null;",
    ].join("\n");
    const run = await runNode(
      script,
      heapEnv(file, "--max-old-space-size=160"),
    );
    expect(run.code).toBe(0);
    expect(
      readHeapReport(readFileSync(file, "utf8"))!.peakBytes,
    ).toBeGreaterThanOrEqual(10_000_000 * 8);
  });

  it("keeps the exit code of a process that calls process.exit", async () => {
    const dir = scratch();
    const file = join(dir, "exit.heap");
    const run = await runNode("process.exit(3);", heapEnv(file));
    expect(run.code).toBe(3);
    expect(readHeapReport(readFileSync(file, "utf8"))).toMatchObject({
      heaps: 1,
      lost: 0,
    });
  });

  it("a worker thread writes its own lines with its own limit", async () => {
    const dir = scratch();
    const file = join(dir, "worker.heap");
    // The worker's fill holds the 8 MB array and a copy of it, plus the
    // runtime: about 17 MB of old space on a nodesource Node 24 build
    // and 14 MB on the official build (task 4fd11cb5), so a 16 MB
    // limit ran out of memory on one box. A 64 MB old space is about 4 times
    // that; the worker's limit is then 256 MiB, its share still far above
    // the main thread's. No cap flag: --max-old-space-size overrides a
    // worker's resourceLimits (Node 24), as in ESLint's threads.
    const script = [
      "const { Worker } = require('node:worker_threads');",
      "new Worker(",
      "  'globalThis.keep = new Array(1_000_000).fill(0.5);',",
      "  { eval: true, resourceLimits: { maxOldGenerationSizeMb: 64 } },",
      ");",
    ].join("\n");
    const run = await runNode(script, heapEnv(file));
    expect(run.code).toBe(0);
    const got = readHeapReport(readFileSync(file, "utf8"))!;
    expect({ heaps: got.heaps, lost: got.lost }).toEqual({ heaps: 2, lost: 0 });
    // The worker's own limit (64 MB old space plus its young generation),
    // not the main thread's (several GB).
    expect(got.limitBytes).toBeLessThan(512 * MIB);
    expect(got.peakBytes).toBeGreaterThanOrEqual(1_000_000 * 8);
  });

  it("a process that dies leaves a start line with no end", async () => {
    const dir = scratch();
    const file = join(dir, "dies.heap");
    // Node runs no exit handler on SIGKILL, as on a V8 heap-limit abort.
    // Not process.abort(): a core_pattern that pipes to a crash helper
    // (apport, systemd-coredump, WSL) ignores ulimit -c 0 and keeps a core.
    const run = await runNode(
      'process.kill(process.pid, "SIGKILL");',
      heapEnv(file),
    );
    expect(run.signal).toBe("SIGKILL");
    expect(readHeapReport(readFileSync(file, "utf8"))).toMatchObject({
      heaps: 0,
      lost: 1,
    });
  });

  it("never changes the process's result when it cannot write the report", async () => {
    const dir = scratch();
    // A report folder that is gone, as when a run's temp folder is removed.
    const file = join(dir, "gone", "x.heap");
    const run = await runNode("console.log('ran');", heapEnv(file));
    expect({ code: run.code, stdout: run.stdout.trim() }).toEqual({
      code: 0,
      stdout: "ran",
    });
    // The folder goes away after the start line, before the end line.
    const later = join(dir, "later");
    mkdirSync(later);
    const late = await runNode(
      `require("node:fs").rmSync(${JSON.stringify(later)}, { recursive: true }); console.log("ran");`,
      heapEnv(join(later, "x.heap")),
    );
    expect({ code: late.code, stdout: late.stdout.trim() }).toEqual({
      code: 0,
      stdout: "ran",
    });
  });

  it("does nothing without a report file named", async () => {
    const dir = scratch();
    const run = await runNode("console.log('ran');", {
      NODE_OPTIONS: heapEnv(join(dir, "none.heap")).NODE_OPTIONS,
      ISOMUX_HEAP_REPORT: "",
    });
    expect({ code: run.code, stdout: run.stdout.trim() }).toEqual({
      code: 0,
      stdout: "ran",
    });
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("the CI stages", () => {
  const tsc = stages.find((s) => s.name === "tsc")!;
  const lint = stages.find((s) => s.name === "lint")!;

  it("only lint reports heap; tsc and ci:web report peak RSS, and tsc gets no Node options", () => {
    expect(stages.filter((s) => s.heap).map((s) => s.name)).toEqual(["lint"]);
    expect(
      stages.filter((s) => s.peakRss !== undefined).map((s) => s.name),
    ).toEqual(["tsc", "ci:web"]);
    // The native compiler has no V8 heap: no preload, no heap cap.
    expect(stageEnv(tsc, "/r/x.heap")).toBeUndefined();
    for (const stage of stages.filter((s) => !s.heap))
      expect({
        stage: stage.name,
        report: stageEnv(stage, "/r/x.heap")?.ISOMUX_HEAP_REPORT,
      }).toEqual({ stage: stage.name, report: undefined });
  });

  // The live stage and the site image stage run files of the bun test stage
  // again. Their times must not replace that stage's in the gate's cost line.
  it("only the bun test stage hands on the file for the test times, not a stage that runs its files again", () => {
    const timesIn = (name: string) => {
      const stage = stages.find((s) => s.name === name)!;
      return {
        [FILE_TIMES_ENV]: "/r/file-times",
        ...stageEnv(stage, "/r/x.heap"),
      }[FILE_TIMES_ENV];
    };
    expect(timesIn("bun test")).toBe("/r/file-times");
    expect(timesIn("opencode live")).toBe("");
    expect(timesIn("site image")).toBe("");
  });

  it("a stage's peak RSS is its largest process, a grandchild too, also when the stage fails", async () => {
    const dir = scratch();
    // A forked child keeps its parent's RSS high-water mark across exec, so
    // a stage that allocates nothing reports about this runner's RSS, which
    // grows with every file run before this one in the same bun process.
    const small = await runStage(
      "tsc",
      ["bash", "-c", "exit 0"],
      join(dir, "small.log"),
    );
    expect(small.status).toBe("passed");
    expect(typeof small.peakRssBytes).toBe("number");
    // The grandchild's buffer must stand above that floor to be seen at all.
    const HOLD = Math.max(384 * MIB, small.peakRssBytes! + 128 * MIB);
    // bash forks bun (a command follows), so the buffer is a grandchild's.
    const hold = `const b = Buffer.alloc(${HOLD}, 1); if (b[7] !== 1) process.exit(9);`;
    const big = await runStage(
      "tsc",
      ["bash", "-c", '"$0" -e "$1"; exit 3', process.execPath, hold],
      join(dir, "big.log"),
    );
    expect({ status: big.status, exitCode: big.exitCode }).toEqual({
      status: "failed",
      exitCode: 3,
    });
    expect(typeof big.peakRssBytes).toBe("number");
    // Bytes, not kilobytes, and the grandchild's buffer, not this runner.
    expect(big.peakRssBytes!).toBeGreaterThanOrEqual(HOLD);
  });

  it("the lint stage's options reach ESLint's Node with lint.ts's cap added", async () => {
    const dir = scratch();
    const file = join(dir, "lint.heap");
    const env = stageEnv(lint, file)!;
    expect(env.ISOMUX_HEAP_REPORT).toBe(file);
    // lint.ts appends its cap to the NODE_OPTIONS it inherits.
    const run = await runNode("0;", {
      ...env,
      NODE_OPTIONS: eslintNodeOptions(env.NODE_OPTIONS),
    });
    expect(run.code).toBe(0);
    expect(readHeapReport(readFileSync(file, "utf8"))).toMatchObject({
      heaps: 1,
      lost: 0,
    });
  });

  it("a stage's result carries the time it ended, on the pipeline's clock, also when it failed", async () => {
    // The CI summary picks the stage that ended last from this time
    // (task 3feae2b6); without it, every no-thread lint warns again.
    const dir = scratch();
    for (const [command, status] of [
      ["exit 0", "passed"],
      ["sleep 0.2; exit 3", "failed"],
    ] as const) {
      const before = performance.now();
      const result = await runStage(
        "tsc",
        ["bash", "-c", command],
        join(dir, `${status}.log`),
      );
      const after = performance.now();
      expect(result.status).toBe(status);
      expect(typeof result.endedAt).toBe("number");
      // Its end, not its start: at least its run time after the call.
      expect(result.endedAt!).toBeGreaterThanOrEqual(
        before + result.seconds * 1_000 - 1,
      );
      expect(result.endedAt!).toBeLessThanOrEqual(after);
    }
  });
});

describe("the CI summary", () => {
  const tscBudget = stages.find((s) => s.name === "tsc")!.peakRss ?? 0;
  // The lines printSummary writes, with heapFor naming one report per stage.
  function summary(
    results: Parameters<typeof printSummary>[0],
    dir: string,
  ): string[] {
    const lines: string[] = [];
    const log = console.log;
    console.log = (line: string) => lines.push(...String(line).split("\n"));
    try {
      printSummary(results, 1, (name) => join(dir, `${name}.heap`));
    } finally {
      console.log = log;
    }
    return lines;
  }
  const passed = (name: "format:check" | "lint" | "tsc") => ({
    name,
    log: "",
    seconds: 1,
    status: "passed" as const,
    exitCode: 0,
  });

  it("ends with the heap lines of each heap stage that ran, read from its report", () => {
    const dir = scratch();
    const text = report(start(1, 0), end(1, 0, 900 * MIB, 1000 * MIB));
    // A report for every stage: only the heap stages may print one.
    for (const name of ["format:check", "lint", "tsc"])
      writeFileSync(join(dir, `${name}.heap`), text);
    const lines = summary(
      [
        passed("format:check"),
        passed("lint"),
        { ...passed("tsc"), status: "skipped", reason: "x" },
      ],
      dir,
    );
    const lint = heapLines("lint", readHeapReport(text));
    // The condition the check rests on: a warning is due for this report.
    expect(lint.length).toBeGreaterThan(1);
    expect(lines.slice(-lint.length)).toEqual(lint);
    // Nothing from the skipped heap stage or the stage with no heap.
    const others = [
      ...heapLines("tsc", readHeapReport(text)),
      ...heapLines("format:check", readHeapReport(text)),
      ...rssLines("tsc", undefined, tscBudget),
    ];
    expect(lines.filter((line) => others.includes(line))).toEqual([]);
  });

  it("reads a heap stage with no report file as no report", () => {
    const dir = scratch();
    const lines = summary(
      [{ ...passed("lint"), status: "failed", exitCode: 1 }],
      dir,
    );
    const expected = heapLines("lint", undefined);
    expect(lines.slice(-expected.length)).toEqual(expected);
  });

  it("ends with tsc's peak RSS against its budget, also when tsc failed, and no tsc heap line", () => {
    const dir = scratch();
    // A heap report a heap stage would read: tsc must not print it.
    const text = report(start(1, 0), end(1, 0, 900 * MIB, 1000 * MIB));
    writeFileSync(join(dir, "tsc.heap"), text);
    expect(tscBudget).toBeGreaterThan(0);
    const heap = [
      ...heapLines("tsc", readHeapReport(text)),
      ...heapLines("tsc", undefined),
    ];
    for (const peak of [Math.ceil(0.9 * tscBudget), undefined]) {
      const lines = summary(
        [
          {
            ...passed("tsc"),
            status: "failed",
            exitCode: 2,
            peakRssBytes: peak,
          },
        ],
        dir,
      );
      const expected = rssLines("tsc", peak, tscBudget);
      // The condition the check rests on: a warning is due in both cases.
      expect(expected.length).toBeGreaterThan(1);
      expect(lines.slice(-expected.length)).toEqual(expected);
      expect(lines.filter((line) => heap.includes(line))).toEqual([]);
    }
  });

  // Task 3feae2b6: the no-threads warning only when lint set the CI time,
  // that is, lint was the stage that ended last.
  it("warns about lint with no threads only when lint ended last, by end time, not by seconds, and never for a skipped stage", () => {
    const dir = scratch();
    const text = report(
      runMarker("off", 9.3 * 1024 ** 3, 18.5 * 1024 ** 3).trimEnd(),
      start(1, 0),
      end(1, 0, 300 * MIB, 1000 * MIB),
    );
    writeFileSync(join(dir, "lint.heap"), text);
    const read = readHeapReport(text);
    const warned = heapLines("lint", read, "lint");
    const noted = heapLines("lint", read, "bun test");
    // The condition the check rests on: the first run had no threads, and
    // the two verdicts print different lines.
    expect(read?.threads).toBe("off");
    expect(warned).not.toEqual(noted);
    const stage = (
      name: "lint" | "bun test" | "container",
      seconds: number,
      endedAt: number,
    ) => ({
      name,
      log: join(dir, `${name}.log`),
      seconds,
      status: "passed" as const,
      exitCode: 0,
      endedAt,
    });
    // bun test starts when build:ui settles: it can run fewer seconds than
    // lint and still end later, and the other way round.
    const lintLast = summary(
      [
        stage("lint", 50, 2_000),
        stage("bun test", 100, 1_000),
        // A skipped stage never sets the CI time, whatever it carries.
        {
          ...stage("container", 0, 3_000),
          status: "skipped",
          reason: "no Docker",
        },
      ],
      dir,
    );
    expect(lintLast.slice(-warned.length)).toEqual(warned);
    const testsLast = summary(
      [stage("lint", 100, 1_000), stage("bun test", 50, 2_000)],
      dir,
    );
    expect(testsLast.slice(-noted.length)).toEqual(noted);
    expect(testsLast.filter((line) => warned.includes(line))).toEqual([]);
  });
});
