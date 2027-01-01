import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stages } from "./ci";
import { crashMarker, heapEnv, heapLines, readHeapReport } from "./heap-report";
import {
  type EslintRun,
  type LintReport,
  type LintTarget,
  LINT_RESERVE_BYTES,
  LINT_THREAD_BYTES,
  LINT_TWO_THREADS_BYTES,
  MAX_LINT_THREADS,
  availableMemory,
  eslintCommand,
  eslintEnv,
  eslintNodeOptions,
  lintConcurrency,
  runLint,
} from "./lint";
import {
  type Part,
  type Script,
  type Step,
  PARTS,
  callPart,
  eslintCall,
  lintShell,
} from "./lint-shell-fixture";

const roots: string[] = [];

afterEach(() => {
  mock.restore();
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

type Ending = { code: number; signal: string | null };

/** Available memory that gives three lint threads. */
const THREE_THREADS = LINT_RESERVE_BYTES + 3 * LINT_THREAD_BYTES;
/** The most available memory that gives no lint threads. */
const NO_THREADS = LINT_TWO_THREADS_BYTES - 1;

/** Runs ESLint as a script of endings; a run past the script fails the test. */
async function lintWith(
  endings: Ending[],
  available = THREE_THREADS,
  target: LintTarget = "repo",
  paths: string[] = [],
) {
  const lines: string[] = [];
  const keep = (...args: unknown[]) => {
    lines.push(args.join(" "));
  };
  spyOn(console, "log").mockImplementation(keep);
  spyOn(console, "error").mockImplementation(keep);
  const threads: string[] = [];
  const run: EslintRun = async (concurrency) => {
    threads.push(concurrency);
    const ending = endings[threads.length - 1];
    if (!ending) throw new Error(`unexpected ESLint run ${threads.length}`);
    return ending;
  };
  const code = await runLint(run, available, undefined, target, paths);
  return { code, threads, lines };
}

it("gives ESLint the number of threads", () => {
  expect(eslintCommand(false, "3")).toContain("--concurrency=3");
});

it("preserves other Node options and supplies the lint heap limit", () => {
  expect(eslintNodeOptions("--trace-warnings")).toBe(
    "--trace-warnings --max-old-space-size=4096",
  );
});

it("reads MemAvailable, not MemFree", () => {
  expect(
    availableMemory(
      "MemTotal:       24608572 kB\nMemFree:        11821372 kB\nMemAvailable:   18143036 kB\n",
    ),
  ).toBe(18143036 * 1024);
  expect(availableMemory("MemTotal: 1 kB\nMemFree: 1 kB\n")).toBeUndefined();
});

// Two threads have a limit of their own, below the reserve and two budgets: a
// normal CI run starts with less than that sum (task fb1018bd).
it("takes two lint threads from their own limit, and more per budget above the reserve", () => {
  const above = (threads: number) =>
    LINT_RESERVE_BYTES + threads * LINT_THREAD_BYTES;
  const cases: [number | undefined, string][] = [
    [undefined, "off"],
    [0, "off"],
    [LINT_TWO_THREADS_BYTES - 1, "off"],
    [LINT_TWO_THREADS_BYTES, "2"],
    [above(2), "2"],
    [above(3) - 1, "2"],
    [above(3), "3"],
    [above(4) - 1, "3"],
    [above(4), "4"],
    [above(MAX_LINT_THREADS + 10), String(MAX_LINT_THREADS)],
  ];
  expect(
    cases.map(([available]) => [available, lintConcurrency(available)]),
  ).toStrictEqual(cases);
});

it("reports a clean run, a finding or another error from one run", async () => {
  expect(lintConcurrency(THREE_THREADS)).toBe("3");
  for (const code of [0, 1, 127]) {
    const lint = await lintWith([{ code, signal: null }]);
    expect(lint.code).toBe(code);
    expect(lint.threads).toEqual(["3"]);
    expect(lint.lines).toHaveLength(1);
  }
});

it("runs ESLint once more with threads off after a crash", async () => {
  const crashes: Ending[] = [
    { code: 133, signal: "SIGTRAP" },
    { code: 134, signal: "SIGABRT" },
    { code: 128, signal: null },
    { code: 137, signal: null },
  ];
  for (const crash of crashes) {
    for (const verdict of [0, 1]) {
      const lint = await lintWith([crash, { code: verdict, signal: null }]);
      expect(lint.code).toBe(verdict);
      expect(lint.threads).toEqual(["3", "off"]);
      expect(lint.lines).toHaveLength(2);
      expect(lint.lines[1]).toContain(String(crash.code));
      if (crash.signal) expect(lint.lines[1]).toContain(crash.signal);
    }
  }
  const unthreaded = await lintWith(
    [crashes[0], { code: 0, signal: null }],
    NO_THREADS,
  );
  expect(unthreaded.threads).toEqual(["off", "off"]);
  expect(unthreaded.code).toBe(0);
});

it("fails after a second crash, with no third run", async () => {
  const lint = await lintWith([
    { code: 133, signal: "SIGTRAP" },
    { code: 134, signal: "SIGABRT" },
  ]);
  expect(lint.code).toBe(134);
  expect(lint.threads).toEqual(["3", "off"]);
  expect(lint.lines).toHaveLength(3);
  expect(lint.lines[2]).toContain("134");
  expect(lint.lines[2]).toContain("SIGABRT");
});

// ESLint exits 2 on an internal error too: in CI a fresh thread once threw a
// TypeError while it loaded typescript.js, and the same commit then passed
// (task 18fab35d). Exit 2 runs again like a crash.
it("runs ESLint once more with threads off after an exit 2", async () => {
  for (const verdict of [0, 1]) {
    const lint = await lintWith([
      { code: 2, signal: null },
      { code: verdict, signal: null },
    ]);
    expect(lint.code).toBe(verdict);
    expect(lint.threads).toEqual(["3", "off"]);
    expect(lint.lines).toHaveLength(2);
  }
  const unthreaded = await lintWith(
    [
      { code: 2, signal: null },
      { code: 0, signal: null },
    ],
    NO_THREADS,
  );
  expect(unthreaded.threads).toEqual(["off", "off"]);
  expect(unthreaded.code).toBe(0);
});

it("fails when the run after an exit 2 or a crash fails the same way, with no third run", async () => {
  const twice = await lintWith([
    { code: 2, signal: null },
    { code: 2, signal: null },
  ]);
  expect(twice.code).toBe(2);
  expect(twice.threads).toEqual(["3", "off"]);
  // A line says the run after the exit 2 failed too.
  expect(twice.lines).toHaveLength(3);
  const crashAfter = await lintWith([
    { code: 2, signal: null },
    { code: 134, signal: "SIGABRT" },
  ]);
  expect(crashAfter.code).toBe(134);
  expect(crashAfter.threads).toEqual(["3", "off"]);
  expect(crashAfter.lines).toHaveLength(3);
  expect(crashAfter.lines[2]).toContain("SIGABRT");
  const exit2After = await lintWith([
    { code: 133, signal: "SIGTRAP" },
    { code: 2, signal: null },
  ]);
  expect(exit2After.code).toBe(2);
  expect(exit2After.threads).toEqual(["3", "off"]);
  expect(exit2After.lines).toHaveLength(3);
});

// ci:web lints the web app with it, on a remote gate slot of about 4 GiB
// (task 3a48aba3): threads stay off however much memory is free.
it("lints the web app unthreaded, and once more after a crash or an exit 2", async () => {
  for (const code of [0, 1]) {
    const lint = await lintWith([{ code, signal: null }], THREE_THREADS, "web");
    expect(lint.code).toBe(code);
    expect(lint.threads).toEqual(["off"]);
  }
  const crash = await lintWith(
    [
      { code: 133, signal: "SIGTRAP" },
      { code: 1, signal: null },
    ],
    THREE_THREADS,
    "web",
  );
  expect(crash.code).toBe(1);
  expect(crash.threads).toEqual(["off", "off"]);
  expect(crash.lines[1]).toContain("133");
  const twice = await lintWith(
    [
      { code: 134, signal: "SIGABRT" },
      { code: 134, signal: "SIGABRT" },
    ],
    THREE_THREADS,
    "web",
  );
  expect(twice.code).toBe(134);
  expect(twice.threads).toEqual(["off", "off"]);
  const exit2 = await lintWith(
    [
      { code: 2, signal: null },
      { code: 1, signal: null },
    ],
    THREE_THREADS,
    "web",
  );
  expect(exit2.code).toBe(1);
  expect(exit2.threads).toEqual(["off", "off"]);
});

// The heap report (task 53a41bd9): with a report, lint.ts marks each ESLint
// run in it and fails a lint whose last run lost a heap, since then ESLint may
// not have linted every file.
describe("the heap check", () => {
  const start = (pid: number, threadId: number) =>
    JSON.stringify({ start: true, pid, threadId });
  const end = (pid: number, threadId: number) =>
    JSON.stringify({ end: true, pid, threadId, peak: 1e8, limit: 4e9 });

  type Script = Ending & { heaps: string[] };

  /**
   * Runs ESLint as a script of endings, each with the report lines its heaps
   * write; `self` as when lint.ts loaded the preload itself.
   */
  async function lintReported(
    script: Script[],
    self = false,
    // null: the available memory is unknown (a default would hide undefined).
    available: number | null = THREE_THREADS,
  ) {
    const lines: string[] = [];
    const keep = (...args: unknown[]) => {
      lines.push(args.join(" "));
    };
    spyOn(console, "log").mockImplementation(keep);
    spyOn(console, "error").mockImplementation(keep);
    let text = "";
    const report: LintReport = {
      self,
      read: () => text,
      append: (line) => {
        text += line;
      },
    };
    const threads: string[] = [];
    const marked: boolean[] = [];
    const run: EslintRun = async (concurrency) => {
      threads.push(concurrency);
      marked.push(lastMarker(text)?.threads === concurrency);
      const step = script[threads.length - 1];
      if (!step) throw new Error(`unexpected ESLint run ${threads.length}`);
      for (const line of step.heaps) text += `${line}\n`;
      return { code: step.code, signal: step.signal };
    };
    const code = await runLint(run, available ?? undefined, report);
    return { code, threads, lines, marked, text };
  }

  type Marker = { run?: boolean; threads?: string };

  /** The report line after `line`, parsed. */
  function after(text: string, line: string): Marker | undefined {
    const lines = text.split("\n");
    const next = lines[lines.indexOf(line.trimEnd()) + 1];
    return next ? (JSON.parse(next) as Marker) : undefined;
  }

  /** The last line of the report when it is a run marker. */
  function lastMarker(text: string): Marker | undefined {
    const last = text.trimEnd().split("\n").at(-1);
    if (!last) return undefined;
    const entry = JSON.parse(last) as Marker;
    return entry.run === true ? entry : undefined;
  }

  it("passes a run whose heaps all reported, and marks the run first", async () => {
    const lint = await lintReported([
      {
        code: 0,
        signal: null,
        heaps: [start(1, 0), start(1, 1), end(1, 1), end(1, 0)],
      },
    ]);
    expect(lint.code).toBe(0);
    expect(lint.threads).toEqual(["3"]);
    expect(lint.marked).toEqual([true]);
    expect(lint.lines).toHaveLength(1);
  });

  it("fails a clean ESLint exit when a heap of the run did not report, and says why", async () => {
    const lint = await lintReported([
      { code: 0, signal: null, heaps: [start(1, 0), start(1, 1), end(1, 0)] },
    ]);
    expect(lint.code).toBe(1);
    expect(lint.threads).toEqual(["3"]);
    expect(lint.lines.length).toBeGreaterThan(1);
  });

  it("keeps ESLint's own failure when a heap did not report", async () => {
    const lost = [start(1, 0), start(1, 1), end(1, 0)];
    const finding = await lintReported([
      { code: 1, signal: null, heaps: lost },
    ]);
    expect(finding.code).toBe(1);
    // An exit 2 runs again; the run after it ends with exit 2 too.
    const error = await lintReported([
      { code: 2, signal: null, heaps: lost },
      { code: 2, signal: null, heaps: lost },
    ]);
    expect(error.code).toBe(2);
    expect(error.threads).toEqual(["3", "off"]);
  });

  it("judges only the last run after an exit 2, and marks it in the report", async () => {
    const lint = await lintReported([
      // The thread that threw started, and ESLint ended before its end line.
      { code: 2, signal: null, heaps: [start(1, 0), start(1, 1), end(1, 0)] },
      { code: 0, signal: null, heaps: [start(2, 0), end(2, 0)] },
    ]);
    expect(lint.code).toBe(0);
    expect(lint.threads).toEqual(["3", "off"]);
    expect(lint.marked).toEqual([true, true]);
    expect(after(lint.text, end(1, 0))).toEqual(
      JSON.parse(crashMarker("exit 2")),
    );
    expect(after(lint.text, crashMarker("exit 2"))).toMatchObject({
      run: true,
      threads: "off",
    });
    expect(readHeapReport(lint.text)).toMatchObject({
      lost: 0,
      crashes: ["exit 2"],
    });
  });

  it("judges only the last run after a crash, and marks the crash in the report", async () => {
    const lint = await lintReported([
      // The main thread crashed before it started a thread.
      { code: 133, signal: "SIGTRAP", heaps: [start(1, 0)] },
      { code: 0, signal: null, heaps: [start(2, 0), end(2, 0)] },
    ]);
    expect(lint.code).toBe(0);
    expect(lint.threads).toEqual(["3", "off"]);
    expect(lint.marked).toEqual([true, true]);
    expect(after(lint.text, start(1, 0))).toEqual(
      JSON.parse(crashMarker("exit 133, SIGTRAP")),
    );
    expect(after(lint.text, crashMarker("exit 133, SIGTRAP"))).toMatchObject({
      run: true,
      threads: "off",
    });
    expect(readHeapReport(lint.text)).toMatchObject({
      lost: 0,
      crashes: ["exit 133, SIGTRAP"],
    });
    // A lost heap in the retry still fails it.
    const lost = await lintReported([
      { code: 133, signal: "SIGTRAP", heaps: [start(1, 0)] },
      { code: 0, signal: null, heaps: [start(2, 0), start(2, 1), end(2, 0)] },
    ]);
    expect(lost.code).toBe(1);
  });

  it("fails when no heap started although the caller asked for a report", async () => {
    const lint = await lintReported([{ code: 0, signal: null, heaps: [] }]);
    expect(lint.code).toBe(1);
    expect(lint.lines.length).toBeGreaterThan(1);
  });

  it("only notes no heap when lint.ts loaded the preload itself", async () => {
    // ESLint under Bun, with no Node on the machine, loads no preload.
    const lint = await lintReported(
      [{ code: 0, signal: null, heaps: [] }],
      true,
    );
    expect(lint.code).toBe(0);
    expect(lint.lines.length).toBeGreaterThan(1);
    const failed = await lintReported(
      [{ code: 1, signal: null, heaps: [] }],
      true,
    );
    expect(failed.code).toBe(1);
    // A lost heap fails a self-loaded report too.
    const lost = await lintReported(
      [{ code: 0, signal: null, heaps: [start(1, 0)] }],
      true,
    );
    expect(lost.code).toBe(1);
  });

  // The CI summary warns when the first ESLint run had no threads, so a slow
  // lint shows why (task 7c0af08b). The marker lint.ts writes is the channel.
  describe("the threads warning in the CI summary", () => {
    const GIB = 1024 ** 3;
    /** The available memory threads need: the limit of two threads. */
    const NEED = LINT_TWO_THREADS_BYTES;
    const clean: Script = {
      code: 0,
      signal: null,
      heaps: [start(1, 0), end(1, 0)],
    };

    /** The summary lines of a lint that saw `available`, and the extra ones. */
    async function summaryFor(
      available: number | null,
      script: Script[] = [clean],
    ) {
      const base = heapLines(
        "lint",
        readHeapReport((await lintReported([clean])).text),
      );
      const lint = await lintReported(script, false, available);
      const lines = heapLines("lint", readHeapReport(lint.text));
      return {
        threads: lint.threads,
        lines,
        extra: lines.filter((line) => !base.includes(line)),
      };
    }

    it("warns once, with the available and the needed memory, when the first run had no threads", async () => {
      const available = 9.3 * GIB;
      const off = await summaryFor(available);
      // The condition the warning rests on: the first run had no threads.
      expect(off.threads).toEqual(["off"]);
      expect(off.extra).toHaveLength(1);
      expect(off.extra[0]).toContain((available / GIB).toFixed(1));
      expect(off.extra[0]).toContain((NEED / GIB).toFixed(1));
      // Just below what two threads need still warns.
      const below = await summaryFor(NEED - 1);
      expect(below.threads).toEqual(["off"]);
      expect(below.extra).toHaveLength(1);
    });

    it("warns when the available memory is unknown, and invents no amount", async () => {
      const unknown = await summaryFor(null);
      expect(unknown.threads).toEqual(["off"]);
      expect(unknown.extra).toHaveLength(1);
      expect(unknown.extra[0]).toContain((NEED / GIB).toFixed(1));
      expect(unknown.extra[0]).not.toMatch(/NaN|undefined/);
    });

    it("does not warn when the first run had threads, also when the crash retry ran without them", async () => {
      const two = await summaryFor(NEED);
      expect(two.threads).toEqual(["2"]);
      expect(two.extra).toEqual([]);
      const retried = await summaryFor(THREE_THREADS, [
        { code: 133, signal: "SIGTRAP", heaps: [start(1, 0)] },
        { code: 0, signal: null, heaps: [start(2, 0), end(2, 0)] },
      ]);
      expect(retried.threads).toEqual(["3", "off"]);
      // The crash line is the only extra line: no threads warning.
      expect(retried.extra).toHaveLength(1);
      expect(retried.extra[0]).toContain("SIGTRAP");
    });

    it("warns once, not per run, when a run with no threads crashed and ran again", async () => {
      const crashed: Script[] = [
        { code: 133, signal: "SIGTRAP", heaps: [start(1, 0)] },
        { code: 0, signal: null, heaps: [start(2, 0), end(2, 0)] },
      ];
      const withThreads = await summaryFor(THREE_THREADS, crashed);
      const off = await summaryFor(9.3 * GIB, crashed);
      expect(off.threads).toEqual(["off", "off"]);
      // The crash line, and one threads line.
      expect(off.extra).toHaveLength(withThreads.extra.length + 1);
    });
  });
});

describe("the ESLint environment in a real Node run", () => {
  // Node, not Bun: Bun ignores NODE_OPTIONS --require.
  async function node(env: Record<string, string>): Promise<number> {
    const path = Bun.which("node");
    expect(path).not.toBeNull();
    const child = Bun.spawn([path!, "-e", "0;"], {
      env,
      stdout: "ignore",
      stderr: "ignore",
    });
    return child.exited;
  }

  function scratch(): string {
    const root = mkdtempSync(join(tmpdir(), "lint-test-"));
    roots.push(root);
    return root;
  }

  it("keeps the environment and adds the heap cap", () => {
    const env = eslintEnv({ PATH: "/x/bin", NODE_OPTIONS: "--trace-warnings" });
    expect(env.PATH).toBe("/x/bin");
    expect(env.NODE_OPTIONS).toContain("--trace-warnings");
    expect(env.NODE_OPTIONS).toContain("--max-old-space-size=4096");
  });

  it("loads the preload when lint.ts reports itself", async () => {
    const file = join(scratch(), "self.heap");
    const env = eslintEnv(
      { ...process.env, ISOMUX_HEAP_REPORT: undefined },
      file,
    );
    expect(env.ISOMUX_HEAP_REPORT).toBe(file);
    expect(await node(env)).toBe(0);
    expect(readHeapReport(readFileSync(file, "utf8"))).toMatchObject({
      heaps: 1,
      lost: 0,
    });
  });

  // Node loads one --require path once, so a second copy of the caller's
  // preload would still give one start line: this case guards the caller's
  // report reaching ESLint's Node, not a double load.
  it("keeps the caller's report and preload", async () => {
    const file = join(scratch(), "ci.heap");
    const caller = heapEnv(file, process.env.NODE_OPTIONS);
    const env = eslintEnv({ ...process.env, ...caller });
    expect(env.ISOMUX_HEAP_REPORT).toBe(file);
    expect(await node(env)).toBe(0);
    const text = readFileSync(file, "utf8");
    expect(text.trim().split("\n")).toHaveLength(2);
    expect(readHeapReport(text)).toMatchObject({ heaps: 1, lost: 0 });
  });
});

/** The paths and ignore patterns of each ESLint call of a run, in order. */
const targets = (calls: string[]) =>
  calls.map(eslintCall).map(({ paths, ignored }) => ({ paths, ignored }));

/** How often each part ran. */
const runs = (calls: string[]) =>
  PARTS.map((part) => calls.filter((call) => callPart(call) === part).length);

/**
 * Each of the two last parts ends only when the other one has started, and
 * main is slow, so a part that does not wait for it starts before its end.
 */
const TOGETHER: Script = {
  main: [{ code: 0, slow: true }],
  ui: [{ code: 0, after: "start untyped" }],
  untyped: [{ code: 0, after: "start ui" }],
};

/** The run did `main` alone, then the other two parts at the same time. */
function expectMainThenTogether(events: string[]) {
  expect(events.slice(0, 2)).toEqual(["start main", "end main"]);
  expect(events.slice(2, 4).sort()).toEqual(["start ui", "start untyped"]);
  expect(events.slice(4).sort()).toEqual(["end ui", "end untyped"]);
}

// One program for the whole tree grew with every merge, so ESLint has one for
// ui/ and one for the rest (task e183e6d1). The files linted without types
// need none: their process runs beside the smaller program (task 3b0298a4).
// scripts/eslint-config.test.ts checks which file each part lints.
describe("a lint of the whole tree", () => {
  it.each([
    ["", []],
    ["--quiet", ["--quiet"]],
    ["--fix", ["--fix"]],
  ])(
    "lints main alone, then ui and untyped at once, with option %p",
    async (option, flags) => {
      const run = await lintShell(`bun run lint ${option}`, TOGETHER);
      expectMainThenTogether(run.events);
      expect(runs(run.calls)).toEqual([1, 1, 1]);
      expect(run.calls.map((call) => eslintCall(call).flags)).toEqual([
        flags,
        flags,
        flags,
      ]);
      // A thread saves the untyped files little and costs memory beside ui.
      // This can fail only where the memory gives the other parts threads.
      const untyped = run.calls.find((call) => callPart(call) === "untyped")!;
      expect(eslintCall(untyped).threads).toBe("off");
      expect(run.code).toBe(0);
    },
  );

  // A crash or an exit 2 runs that part again, and no other.
  it.each<[string, Script, number[], number]>([
    ["a finding in main", { main: [{ code: 1 }] }, [1, 1, 1], 1],
    ["a finding in ui", { ui: [{ code: 1 }] }, [1, 1, 1], 1],
    ["a finding in untyped", { untyped: [{ code: 1 }] }, [1, 1, 1], 1],
    [
      "a finding in main, then an error twice",
      { main: [{ code: 1 }], untyped: [{ code: 2 }, { code: 2 }] },
      [1, 1, 2],
      1,
    ],
    [
      "an error twice in ui, after a finding in untyped",
      {
        ui: [{ code: 2, after: "end untyped" }, { code: 2 }],
        untyped: [{ code: 1 }],
      },
      [1, 2, 1],
      2,
    ],
    [
      "an error twice in untyped, before a finding in ui",
      {
        ui: [{ code: 1, after: "end untyped" }],
        untyped: [{ code: 2 }, { code: 2 }],
      },
      [1, 1, 2],
      1,
    ],
    ["one crash of main", { main: [{ code: 134 }, { code: 0 }] }, [2, 1, 1], 0],
    ["one crash of ui", { ui: [{ code: 134 }, { code: 0 }] }, [1, 2, 1], 0],
    [
      "one crash of untyped",
      { untyped: [{ code: 134 }, { code: 0 }] },
      [1, 1, 2],
      0,
    ],
  ])(
    "runs every part and exits with the first failure in part order: %s",
    async (_, script, count, code) => {
      const run = await lintShell("bun run lint", script);
      expect(runs(run.calls), run.stderr).toEqual(count);
      expect(run.events.filter((event) => event.startsWith("no "))).toEqual([]);
      expect(run.code).toBe(code);
    },
  );

  // Side by side, the order of the lines no longer tells which part crashed.
  it.each(["ui", "untyped"] as const)(
    "names %s when it crashes twice beside the other",
    async (part) => {
      const run = await lintShell("bun run lint", {
        [part]: [{ code: 134 }, { code: 133 }],
      });
      expect(run.code).toBe(133);
      for (const code of ["134", "133"])
        expect(partsNamed(run.stderr, code)).toEqual([part]);
    },
  );
});

/** The parts that the lines with `word` name. */
const partsNamed = (output: string, word: string) =>
  PARTS.filter((part) =>
    output
      .split("\n")
      .some(
        (line) => line.includes(word) && new RegExp(`\\b${part}\\b`).test(line),
      ),
  );

// Two processes write heaps at the same time, and a run marker in the report
// splits it by position (scripts/heap-report.ts).
describe("the heap report of a lint of the whole tree", () => {
  const PID = { main: 101, ui: 102, untyped: 103 };
  const start = (pid: number) =>
    JSON.stringify({ start: true, pid, threadId: 0 });
  const end = (pid: number) =>
    JSON.stringify({ end: true, pid, threadId: 0, peak: 1e8, limit: 4e9 });
  const whole = (part: Part) => [start(PID[part]), end(PID[part])];
  const clean = (): Record<Part, Step[]> => ({
    main: [{ code: 0, heaps: whole("main") }],
    // Ends last, so the order of the report is not the order of the ends.
    ui: [{ code: 0, heaps: whole("ui"), after: "end untyped" }],
    untyped: [{ code: 0, heaps: whole("untyped") }],
  });

  type Line = { run?: boolean; pid?: number; crashed?: string };
  /** The report as one list per run marker: its pids and its crash markers. */
  function sections(report: string): (number | string)[][] {
    const found: (number | string)[][] = [];
    for (const text of report.split("\n").filter(Boolean)) {
      const line = JSON.parse(text) as Line;
      if (line.run) found.push([]);
      else found.at(-1)!.push(line.crashed ?? line.pid!);
    }
    return found;
  }

  it("gives the caller each part's runs in part order", async () => {
    const run = await lintShell("bun run lint", clean(), { caller: true });
    expect(run.code, run.stderr).toBe(0);
    expect(sections(run.report)).toEqual([
      [PID.main, PID.main],
      [PID.ui, PID.ui],
      [PID.untyped, PID.untyped],
    ]);
    expect(readHeapReport(run.report)).toMatchObject({
      heaps: 3,
      lost: 0,
      crashes: [],
    });
    expect(run.left).toEqual([]);
  });

  it("keeps a crash and its retry in the part that crashed", async () => {
    const script = clean();
    // ui crashes with a heap that never ends, after untyped has ended.
    script.ui = [
      { code: 134, heaps: [start(202)], after: "end untyped" },
      { code: 0, heaps: whole("ui") },
    ];
    const run = await lintShell("bun run lint", script, { caller: true });
    expect(run.code, run.stderr).toBe(0);
    expect(sections(run.report)).toEqual([
      [PID.main, PID.main],
      [202, expect.stringContaining("134")],
      [PID.ui, PID.ui],
      [PID.untyped, PID.untyped],
    ]);
    expect(readHeapReport(run.report)).toMatchObject({ heaps: 3, lost: 0 });
  });

  // The other part's heaps must not stand in for the missing one.
  it.each(["main", "ui", "untyped"] as const)(
    "fails and names %s when a heap of it did not report",
    async (part) => {
      const lose = clean();
      lose[part][0].heaps = [start(PID[part])];
      const none = clean();
      delete none[part][0].heaps;
      const [asked, self, absent] = await Promise.all([
        lintShell("bun run lint", lose, { caller: true }),
        lintShell("bun run lint", lose),
        lintShell("bun run lint", none, { caller: true }),
      ]);
      for (const lost of [asked, self]) {
        expect(lost.code).toBe(1);
        expect(partsNamed(lost.stderr, "heap")).toEqual([part]);
        expect(lost.left).toEqual([]);
      }
      expect(absent.code).toBe(1);
      expect(partsNamed(absent.stderr, "heap")).toEqual([part]);
    },
  );
});

// `bun run lint:web` as ci:web runs it (task 3a48aba3): the package script,
// through lint.ts, with ESLint replaced by a `bun x` that ends as told.
describe("lint:web", () => {
  const repoRoot = join(import.meta.dirname, "..");
  const script = (
    JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    }
  ).scripts["lint:web"];

  /** Runs the lint:web script with `args`; each `bun x` exits the next code. */
  const lintWeb = (codes: number[], args = "") =>
    lintShell(`${script} ${args}`, codes);

  const web =
    "x eslint --config control-plane/web/eslint.config.mjs control-plane/web";

  it("lints the web app once, and once more after a crash or an exit 2", async () => {
    const crash = await lintWeb([134, 0]);
    expect(crash.calls).toEqual([
      `${web} --concurrency=off`,
      `${web} --concurrency=off`,
    ]);
    expect(crash.code).toBe(0);
    const finding = await lintWeb([1]);
    expect(finding.calls).toEqual([`${web} --concurrency=off`]);
    expect(finding.code).toBe(1);
    const error = await lintWeb([2, 0]);
    expect(error.calls).toEqual([
      `${web} --concurrency=off`,
      `${web} --concurrency=off`,
    ]);
    expect(error.code).toBe(0);
    const errorTwice = await lintWeb([2, 2]);
    expect(errorTwice.calls).toHaveLength(2);
    expect(errorTwice.code).toBe(2);
  });

  it("passes --fix on", async () => {
    const fix = await lintWeb([0], "--fix");
    expect(fix.calls).toEqual([`${web} --concurrency=off --fix`]);
    expect(fix.code).toBe(0);
  });
});

describe("a lint of given paths", () => {
  const files = ["./server/a.ts", "./ui/b.tsx"];
  const root = join(import.meta.dirname, "..");
  const only = (...paths: string[]) => ({ paths, ignored: [] });

  it.each([
    ["", []],
    ["--quiet", ["--quiet"]],
    ["--fix", ["--fix"]],
  ])("lints only them, unthreaded, with option %p", async (option, more) => {
    const run = await lintShell(
      `bun run lint ${option} ${files.join(" ")}`,
      [0, 0],
    );
    // A changed file that the config ignores is no warning.
    const flags = ["--no-warn-ignored", ...more].sort();
    expect(run.calls.map(eslintCall), run.stderr).toEqual([
      { ...only("server/a.ts"), threads: "off", flags },
      { ...only("ui/b.tsx"), threads: "off", flags },
    ]);
    expect(run.code).toBe(0);
  });

  // A part with no path does not run: a lint of ui files loads only the
  // program of ui/.
  it.each([
    ["ui files", "ui/b.tsx ./ui/c/d.ts", [only("ui/b.tsx", "ui/c/d.ts")]],
    ["the ui folder", "./ui/", [only("ui")]],
    ["an absolute path", join(root, "ui/b.tsx"), [only("ui/b.tsx")]],
    ["no ui file", "server/a.ts ./uix/b.ts", [only("server/a.ts", "uix/b.ts")]],
    ["a mix", "ui/b.ts server/a.ts", [only("server/a.ts"), only("ui/b.ts")]],
    // No part may drop the ui files of a pattern that starts above ui/.
    ["a glob above ui/", "'**/*.tsx'", [only("**/*.tsx")]],
  ])("runs the parts that have a path: %s", async (_, paths, parts) => {
    const run = await lintShell(
      `bun run lint ${paths}`,
      parts.map(() => 0),
    );
    expect(targets(run.calls), run.stderr).toEqual(parts);
    expect(run.code).toBe(0);
  });

  // scripts/ci-remote.sh --gate sends the root as ./. when a diff has too many
  // files to name. A gate slot has room for no threads.
  it("splits the root as a path like a lint of the whole tree, but unthreaded", async () => {
    const run = await lintShell("bun run lint ./.", TOGETHER);
    expectMainThenTogether(run.events);
    expect(runs(run.calls)).toEqual([1, 1, 1]);
    expect(run.calls.map((call) => eslintCall(call).threads)).toEqual([
      "off",
      "off",
      "off",
    ]);
    // On a machine with little memory every lint is unthreaded; the reason
    // the lint prints shows it did not come from the memory. The untyped part
    // never has threads, so only the other two have this reason.
    const reasons = (out: string) =>
      out
        .split("\n")
        .filter(
          (line) =>
            line.includes("eslint threads:") && !/\buntyped\b/.test(line),
        )
        .map((line) => line.slice(line.indexOf("eslint threads:")));
    const named = await lintShell(`bun run lint ${files.join(" ")}`, [0, 0]);
    expect(reasons(run.stdout)).toHaveLength(2);
    expect(reasons(run.stdout)).toEqual(reasons(named.stdout));
    expect(run.code).toBe(0);
  });

  it("lints each part once when the root and a ui file are given", async () => {
    const run = await lintShell("bun run lint . ui/b.tsx", {});
    expect(runs(run.calls), run.stderr).toEqual([1, 1, 1]);
    expect(run.code).toBe(0);
  });

  it("uses no threads, whatever the memory", async () => {
    const whole = await lintWith([{ code: 0, signal: null }]);
    expect(whole.threads).toEqual(["3"]);
    const some = await lintWith(
      [{ code: 0, signal: null }],
      THREE_THREADS,
      "repo",
      files,
    );
    expect(some.threads).toEqual(["off"]);
  });

  // Each would otherwise lint something else than the caller asked for.
  it.each([
    ["--web with a path", "bun run lint:web ./control-plane/web/page.tsx"],
    ["an unknown option", "bun run lint --fxi ./server/a.ts"],
    ["an unknown option and no path", "bun run lint --fxi"],
  ])("refuses %s before ESLint starts", async (_, command) => {
    const run = await lintShell(command, [0]);
    expect({ calls: run.calls, code: run.code }).toEqual({
      calls: [],
      code: 1,
    });
    expect(run.stderr).toContain(command.includes("--fxi") ? "--fxi" : "--web");
  });
});

// CI runs lint with --quiet: ESLint then does not run the warn rules at all
// (the React Compiler rules are most of them), which cuts the stage by about a
// fifth. By hand, lint still runs and shows them (task 7c0af08b).
describe("the CI lint stage", () => {
  const lint = stages.find((stage) => stage.name === "lint")!;
  const quiet = (call: string) => call.split(" ").includes("--quiet");

  it("runs ESLint with --quiet, on the crash retry too", async () => {
    const crash = [{ code: 134 }, { code: 0 }];
    const run = await lintShell(lint.command.join(" "), {
      main: crash,
      ui: crash,
      untyped: crash,
    });
    // The condition the check rests on: every ESLint run reached the fake.
    expect(runs(run.calls)).toEqual([2, 2, 2]);
    expect(run.calls.every(quiet)).toBe(true);
    expect(run.code).toBe(0);
  });

  it("leaves --quiet off a lint by hand", async () => {
    const run = await lintShell("bun run lint", {});
    expect(runs(run.calls)).toEqual([1, 1, 1]);
    expect(run.calls.some(quiet)).toBe(false);
    expect(run.code).toBe(0);
  });
});
