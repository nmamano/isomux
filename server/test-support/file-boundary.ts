// scripts/test-shards.ts runs some test files several to a process. A file
// that leaves process.env changed would reach the files after it there. At
// the start of each file, the preload puts it back and names the file that
// left it; in a shared process the run then fails at its end (preload.ts).
// Bun itself puts back fake timers, the clock, spies and module mocks between
// files (bun 1.5). The preload also prints each file's time, which bun does
// not.
//
// The start of a file is the resolve of its path as an entry point: bun
// resolves each test file when it starts it, after the afterAll hooks of the
// file before (bun 1.5.0). A file alone in its process has no file after it,
// so nothing is checked at its end.
import { plugin } from "bun";
import { appendFileSync } from "fs";
import { join, relative, resolve } from "path";

import {
  FILE_TIMES_ENV,
  SHARED_PROCESS_ENV,
} from "../../scripts/test-shards.ts";

/** The test file names bun runs (scripts/test-shards.ts TEST_FILE). */
const TEST_FILE =
  /(\.test|_test|\.spec|_spec)\.(ts|tsx|js|jsx|mjs|cjs|mts|cts)$/;

/**
 * Names a library sets once per process for itself, not a test's state: put
 * back, a module that is already loaded would not set them again.
 */
const LIBRARY_ENV = new Set([
  // The Claude Agent SDK, at its load and at each query (sdk.mjs).
  "NoDefaultCurrentDirectoryInExePath",
  "CLAUDE_AGENT_SDK_VERSION",
]);

type Env = Record<string, string | undefined>;

const REPO = join(import.meta.dir, "../..");

/**
 * Appends a file's time to the file that FILE_TIMES_ENV names. Only for this
 * repository's files: a test that starts a bun test of its own on files in a
 * temp folder passes the variable on, because a Bun.spawn with no env option
 * gives the child the environment this process started with.
 */
function recordTime(path: string, seconds: string): void {
  const times = process.env[FILE_TIMES_ENV];
  const file = relative(REPO, resolve(path));
  if (!times || file.startsWith("..")) return;
  try {
    appendFileSync(times, `file time ${file} [${seconds}s]\n`);
  } catch {
    // The times only inform: scripts/test-cost.ts names the file as not
    // measured, and the run keeps its result.
  }
}

/** The names whose value differs between two environments, sorted. */
export function envChanges(before: Env, after: Env): string[] {
  const names = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...names].filter((name) => before[name] !== after[name]).sort();
}

/**
 * What a file left behind at its end, as words, and puts it back: the
 * environment to `baseline`. Empty when it left nothing.
 */
export function leftByFile(baseline: Env): string[] {
  const left: string[] = [];
  const names = envChanges(baseline, process.env).filter(
    (name) => !LIBRARY_ENV.has(name),
  );
  if (names.length > 0) left.push(`process.env ${names.join(", ")}`);
  for (const name of names)
    if (baseline[name] === undefined) delete process.env[name];
    else process.env[name] = baseline[name];
  return left;
}

/**
 * Starts the watch. `leaks` gets one line per file that left something
 * behind for the file after it; `finish` prints the last file's time.
 */
export function watchTestFiles(): { leaks: string[]; finish: () => void } {
  const baseline: Env = { ...process.env };
  const failOnLeak = process.env[SHARED_PROCESS_ENV] === "1";
  const leaks: string[] = [];
  let current: { path: string; started: number } | undefined;
  const end = (next: boolean) => {
    if (!current) return;
    const path = relative(process.cwd(), current.path);
    const seconds = ((performance.now() - current.started) / 1_000).toFixed(2);
    console.log(`file time ${path} [${seconds}s]`);
    recordTime(current.path, seconds);
    if (!next) return;
    const left = leftByFile(baseline);
    if (left.length === 0) return;
    const line = `${path} left ${left.join("; ")} for the next file`;
    if (failOnLeak) leaks.push(line);
    else console.log(`warning: ${line} (put back)`);
  };
  plugin({
    name: "isomux-test-file-boundary",
    setup(build) {
      build.onResolve({ filter: TEST_FILE }, (args) => {
        if (args.importer !== "") return undefined;
        end(true);
        current = { path: args.path, started: performance.now() };
        return undefined;
      });
    },
  });
  return { leaks, finish: () => end(false) };
}
