import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { crashMarker, heapEnv, readHeapReport, runMarker } from "./heap-report";
import { installedPackagesProblem } from "./installed-packages.mjs";
import {
  MODEL_FILES,
  SCRIPT_FILES,
  TEST_FILES,
  TYPED_TESTS,
} from "./lint-parts.mjs";

const ESLINT_HEAP_MB = 4_096;

const GIB = 1024 ** 3;
// ESLint threads cost memory, and parallel CI stages once had earlyoom kill
// agents on a busy box. Peak RSS on the whole tree, 2026-11-12 (task
// 6a872fe1): no threads 3.4 GiB, two 6.7 GiB, three 9.5 GiB (each thread
// builds its own TypeScript program); a desktop `bun run ci` with no lint
// threads peaked at 8.1 GiB, its whole cgroup (task 2f5db5ea).
//
// Since then the lint runs in parts (LintPart), and the largest, main, sets
// the peak: 3.2 GiB with no threads, 6.4 GiB with two. The step after it, ui
// beside untyped, peaked at 4.8 GiB with two threads for ui (memory of the
// processes without the file cache, task 3b0298a4).
//
// Two threads have their own limit. In one `bun run ci` with two threads,
// beside two gate runs (task fb1018bd), available memory fell by 10.8 GiB:
// 13.9 GiB when lint started, 3.1 GiB at the lowest, and CI's cgroup peaked at
// 10.4 GiB. So a start at the limit leaves about 4 GiB, or about 2 GiB beside
// two gate runs that have just started (the measured ones had almost reached
// their peak). earlyoom's default acts only when both available memory and free
// swap are below 10%, and free swap stayed at about 7 GiB.
export const LINT_TWO_THREADS_BYTES = 15 * GIB;
// Three and four threads: the reserve plus a budget for each thread. The budget
// is below a thread's real cost (about 3 GiB); the reserve carries the margin,
// so four threads start only with 21 GiB available.
export const LINT_RESERVE_BYTES = 16 * GIB;
export const LINT_THREAD_BYTES = 1.25 * GIB;
export const MAX_LINT_THREADS = 4;

/** MemAvailable from /proc/meminfo, or undefined where there is none. */
export function availableMemory(meminfo?: string): number | undefined {
  if (meminfo === undefined) {
    try {
      meminfo = readFileSync("/proc/meminfo", "utf8");
    } catch {
      return undefined;
    }
  }
  const match = /^MemAvailable:\s+(\d+) kB$/m.exec(meminfo);
  return match ? Number(match[1]) * 1024 : undefined;
}

/** ESLint threads for this much available memory: "off", or two to four. */
export function lintConcurrency(available: number | undefined): string {
  if (available === undefined) return "off";
  const threads = Math.min(
    MAX_LINT_THREADS,
    Math.floor((available - LINT_RESERVE_BYTES) / LINT_THREAD_BYTES),
  );
  if (threads > 2) return String(threads);
  return available >= LINT_TWO_THREADS_BYTES ? "2" : "off";
}

/**
 * What a lint checks: the repository, or the nested web package with its own
 * config (the root config ignores control-plane/web).
 */
export type LintTarget = "repo" | "web";

/**
 * What one ESLint process checks. The repository is three parts: `main` and
 * `ui` hold the files linted with types, and each has its own TypeScript
 * program (eslint.config.js), so no process holds the types of the whole tree:
 * 1.92 GiB of heap for the larger part against 2.78 GiB for one process (task
 * e183e6d1). `untyped` holds the tests and scripts, and builds no program.
 */
type LintPart = "main" | "ui" | "untyped" | "web";

const ignore = (globs: string[]) =>
  globs.flatMap((glob) => ["--ignore-pattern", glob]);
const UNTYPED = [...TEST_FILES, ...MODEL_FILES, ...SCRIPT_FILES];

// The typed parts are all that `untyped` leaves, so a new folder is linted
// with types.
const PART_ARGS: Record<LintPart, string[]> = {
  main: [
    ".",
    ...ignore(["ui/", ...UNTYPED, ...TYPED_TESTS.map((glob) => `!${glob}`)]),
  ],
  ui: ["ui", ...ignore(UNTYPED)],
  untyped: [...UNTYPED, ...ignore(TYPED_TESTS)],
  web: ["--config", "control-plane/web/eslint.config.mjs", "control-plane/web"],
};

type LintProcess = { part: LintPart; args: string[] };

/**
 * The ESLint processes of a lint, each with its path arguments: the steps run
 * one after the other, and the processes of a step side by side. `main` has
 * the largest program, so it runs alone, and `untyped` runs beside `ui`. Named
 * paths go to the typed part that holds them, and a part with no path does not
 * run. The root as a path means the whole tree.
 */
function lintSteps(target: LintTarget, paths: string[]): LintProcess[][] {
  const whole = (part: LintPart) => ({ part, args: PART_ARGS[part] });
  if (target === "web") return [[whole("web")]];
  if (paths.length === 0 || paths.some((path) => resolve(path) === resolve()))
    return [[whole("main")], [whole("ui"), whole("untyped")]];
  const ui = resolve("ui");
  // A glob that starts above ui/ stays whole in main, ui files included.
  const inUi = (path: string) =>
    resolve(path) === ui || resolve(path).startsWith(ui + sep);
  return [
    { part: "main" as const, named: paths.filter((path) => !inUi(path)) },
    { part: "ui" as const, named: paths.filter(inUi) },
  ]
    .filter(({ named }) => named.length > 0)
    .map(({ part, named }) => [
      // A path the config ignores is no finding.
      { part, args: ["--no-warn-ignored", ...named] },
    ]);
}

export function eslintCommand(
  fix: boolean,
  concurrency = "off",
  args = PART_ARGS.main,
  quiet = false,
): string[] {
  return [
    "bun",
    "x",
    "eslint",
    ...args,
    `--concurrency=${concurrency}`,
    ...(fix ? ["--fix"] : []),
    // Errors only: ESLint then does not run the rules set to warn, the React
    // Compiler rules among them. A lint of the whole tree with no threads took
    // 19% less time (2026-12-06, task 7c0af08b).
    ...(quiet ? ["--quiet"] : []),
  ];
}

export function eslintNodeOptions(existing?: string): string {
  return [existing, `--max-old-space-size=${ESLINT_HEAP_MB}`]
    .filter(Boolean)
    .join(" ");
}

/**
 * The environment of an ESLint process: the heap cap after `env`'s
 * NODE_OPTIONS and, with `selfReport`, the heap preload reporting to that path.
 */
export function eslintEnv(
  env: Record<string, string | undefined>,
  selfReport?: string,
): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [key, value] of Object.entries(env))
    if (value !== undefined) kept[key] = value;
  const self = selfReport ? heapEnv(selfReport, env.NODE_OPTIONS) : {};
  return {
    ...kept,
    ...self,
    NODE_OPTIONS: eslintNodeOptions(self.NODE_OPTIONS ?? env.NODE_OPTIONS),
  };
}

/**
 * The heap report of a lint: `self` when lint.ts loaded the preload itself
 * (no ISOMUX_HEAP_REPORT from the caller).
 */
export type LintReport = {
  self: boolean;
  read: () => string;
  append: (line: string) => void;
};

/** How one ESLint process ended. `signal` is set when a signal killed it. */
export type EslintRun = (
  concurrency: string,
) => Promise<{ code: number; signal: string | null }>;

// ESLint exits 0, 1 (findings) or 2 (a config problem or an internal error).
// 128 or more means the process died before it reported, as when V8 aborted an
// ESLint thread on Node 24.22.1 in CI (2026-10-23, task 2e705692); Bun reports
// a signal death as 128 plus the signal number. The same V8 fault once threw a
// TypeError instead while a thread loaded typescript.js, which ESLint reports
// as exit 2 (2026-11-06, task 18fab35d).
const CRASH_EXIT = 128;
const INTERNAL_ERROR_EXIT = 2;

/** Whether an ESLint run may have failed for a reason another run lacks. */
function retryable(code: number): boolean {
  return code === INTERNAL_ERROR_EXIT || code >= CRASH_EXIT;
}

function exitText(result: { code: number; signal: string | null }): string {
  return result.signal
    ? `exit ${result.code}, ${result.signal}`
    : `exit ${result.code}`;
}

function spawnEslint(
  fix: boolean,
  report: { path: string; self: boolean },
  args: string[],
  quiet: boolean,
): EslintRun {
  return async (concurrency) => {
    const child = Bun.spawn(eslintCommand(fix, concurrency, args, quiet), {
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
      env: {
        // The caller's NODE_OPTIONS already load the preload.
        ...eslintEnv(process.env, report.self ? report.path : undefined),
        ISOMUX_HEAP_REPORT: report.path,
      },
    });
    const code = await child.exited;
    const signal = child.signalCode;
    return { code, signal: signal === null ? null : String(signal) };
  };
}

/**
 * The verdict of the last ESLint run from its part of the heap report. Every
 * heap of a clean run reported means every thread left its file loop, so
 * ESLint linted every file; a heap that did not report fails the lint.
 */
function heapVerdict(
  code: number,
  text: string,
  self: boolean,
  name: string,
): number {
  if (code !== 0) return code;
  const use = readHeapReport(text);
  if (use === undefined) {
    if (self) {
      // ESLint under Bun (no Node on the machine) loads no preload.
      console.log(
        `${name}eslint heap: no report; ESLint may not have run under Node`,
      );
      return 0;
    }
    console.error(
      `${name}eslint heap: no heap reported, so this lint cannot show it checked every file`,
    );
    return 1;
  }
  if (use.lost === 0) return 0;
  console.error(
    `${name}eslint heap: ${use.lost} ${use.lost === 1 ? "heap" : "heaps"} did not report, so ESLint may not have checked every file`,
  );
  return 1;
}

/** One part of a lint: its ESLint process, and once more after a crash. */
export async function runLint(
  run: EslintRun,
  // No default: undefined is a value here, the memory this machine could not
  // tell, and runs with no threads.
  available: number | undefined,
  report?: LintReport,
  target: LintTarget = "repo",
  paths: string[] = [],
  part?: LintPart,
): Promise<number> {
  // Two parts can run at once, so each line names its part.
  const name = part ? `${part}: ` : "";
  // Markers go in only between ESLint runs, so no write races a heap's.
  let runStart = 0;
  const marked: EslintRun = async (threads) => {
    report?.append(runMarker(threads, available, LINT_TWO_THREADS_BYTES));
    runStart = report?.read().length ?? 0;
    return run(threads);
  };
  const verdict = (code: number) =>
    report
      ? heapVerdict(code, report.read().slice(runStart), report.self, name)
      : code;
  // The web app is linted by ci:web on a remote gate slot of about 4 GiB
  // (scripts/ci-remote.sh), and each thread builds its own TypeScript program:
  // no threads there, whatever this machine has. The same for named paths:
  // the gate lints the files a diff touches.
  const single =
    target === "web"
      ? "web app"
      : paths.length > 0
        ? "named paths"
        : part === "untyped"
          ? "no types"
          : undefined;
  const concurrency = single ? "off" : lintConcurrency(available);
  console.log(
    single
      ? `${name}eslint threads: off (${single})`
      : `${name}eslint threads: ${concurrency}` +
          (available === undefined
            ? " (available memory unknown)"
            : ` (${(available / GIB).toFixed(1)} GiB available)`),
  );
  const first = await marked(concurrency);
  if (!retryable(first.code)) return verdict(first.code);
  console.error(
    name +
      (first.code >= CRASH_EXIT
        ? `eslint crashed (${exitText(first)})`
        : `eslint ended with an internal error or a config problem (${exitText(first)})`) +
      ", not a lint finding; running it again" +
      (concurrency === "off" ? "" : " with threads off"),
  );
  report?.append(crashMarker(exitText(first)));
  const second = await marked("off");
  if (second.code >= CRASH_EXIT)
    console.error(`${name}eslint crashed again (${exitText(second)})`);
  else if (second.code === INTERNAL_ERROR_EXIT)
    console.error(`${name}eslint failed again (${exitText(second)})`);
  return verdict(second.code);
}

const LINT_OPTIONS = ["--fix", "--web", "--quiet"];

/**
 * What `bun run lint` was asked for: its arguments, without the program and
 * the script. Throws on an unknown option, and on paths with --web.
 */
export function parseLintArgs(argv: string[]): {
  fix: boolean;
  target: LintTarget;
  quiet: boolean;
  /** Lint only these; empty lints the whole target. */
  paths: string[];
} {
  const paths = argv.filter((arg) => !arg.startsWith("-"));
  const unknown = argv.find(
    (arg) => arg.startsWith("-") && !LINT_OPTIONS.includes(arg),
  );
  if (unknown !== undefined)
    throw new Error(
      `lint: unknown option ${unknown} (${LINT_OPTIONS.join(", ")})`,
    );
  if (argv.includes("--web") && paths.length > 0)
    throw new Error("lint: --web lints the whole web app and takes no paths");
  return {
    fix: argv.includes("--fix"),
    target: argv.includes("--web") ? "web" : "repo",
    quiet: argv.includes("--quiet"),
    paths,
  };
}

/** The heap report at `path`; `self` when lint.ts asked for it. */
function fileReport(path: string, self: boolean): LintReport {
  return {
    self,
    read: () => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return "";
      }
    },
    append: (line) => appendFileSync(path, line),
  };
}

if (import.meta.main) {
  // The ESLint configs check this too, but runLint would take their error for
  // an internal one and run ESLint again.
  const problem = installedPackagesProblem();
  if (problem !== undefined) {
    console.error(problem);
    process.exit(1);
  }
  let args: ReturnType<typeof parseLintArgs>;
  try {
    args = parseLintArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
  const { fix, target, quiet, paths } = args;
  // CI (scripts/ci.ts) sets the report and loads the preload; otherwise, as
  // on GitHub, lint.ts loads it itself. Each part reports to a file of its
  // own, because run markers split a report by position; the caller's report
  // gets them one after the other.
  const given = process.env.ISOMUX_HEAP_REPORT;
  const dir = mkdtempSync(join(tmpdir(), "isomux-lint-"));
  const lintPart = async ({ part, args }: LintProcess, available?: number) => {
    const report = { path: join(dir, `${part}.jsonl`), self: !given };
    return runLint(
      spawnEslint(fix, report, args, quiet),
      available,
      fileReport(report.path, report.self),
      target,
      paths,
      part,
    );
  };
  try {
    let failed = 0;
    // Every part runs, also after one failed, so one run names every finding.
    for (const step of lintSteps(target, paths)) {
      console.log(`lint: ${step.map(({ part }) => part).join(" and ")}`);
      const available = availableMemory();
      // Settled: a part that could not start leaves no ESLint process behind.
      const ends = await Promise.allSettled(
        step.map((process) => lintPart(process, available)),
      );
      if (given)
        for (const { part } of step)
          appendFileSync(
            given,
            fileReport(join(dir, `${part}.jsonl`), false).read(),
          );
      for (const end of ends) {
        if (end.status === "rejected") throw end.reason;
        if (failed === 0) failed = end.value;
      }
    }
    process.exitCode = failed;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
