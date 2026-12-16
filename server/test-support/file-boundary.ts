// scripts/test-shards.ts runs some test files several to a process. A file
// that leaves process.env changed, fake timers on or a spy in place would
// reach the files after it there. At the start of each file, the preload puts
// them back and names the file that left the env, timers or clock; in a shared
// process the run then fails at its end (preload.ts). Bun lists no live spies,
// so a spy is put back without a name. A mock.module stays for the whole
// process: scripts/test-shards.test.ts keeps it out of the shared files. The
// preload also prints each file's time, which bun does not.
//
// The start of a file is the resolve of its path as an entry point: bun
// resolves each test file when it starts it, after the afterAll hooks of the
// file before (bun 1.4.4). A file alone in its process has no file after it,
// so nothing is checked at its end.
import { jest, mock, setSystemTime } from "bun:test";
import { plugin } from "bun";
import { relative } from "path";

import { SHARED_PROCESS_ENV } from "../../scripts/test-shards.ts";

/** The test file names bun runs (scripts/test-shards.ts TEST_FILE). */
const TEST_FILE =
  /(\.test|_test|\.spec|_spec)\.(ts|tsx|js|jsx|mjs|cjs|mts|cts)$/;

/** A clock this far from the monotonic one was set by the test. */
const SET_CLOCK_MS = 60_000;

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

/** The names whose value differs between two environments, sorted. */
export function envChanges(before: Env, after: Env): string[] {
  const names = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...names].filter((name) => before[name] !== after[name]).sort();
}

/**
 * What a file left behind at its end, as words, and puts it back: the
 * environment to `baseline`, real timers, the real clock, every spy. Empty
 * when it left nothing it can name.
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
  if (jest.isFakeTimers()) {
    left.push("fake timers on");
    jest.useRealTimers();
  }
  if (
    Math.abs(Date.now() - (performance.timeOrigin + performance.now())) >
    SET_CLOCK_MS
  )
    left.push("the clock set");
  setSystemTime();
  mock.restore();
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
    const seconds = (performance.now() - current.started) / 1_000;
    console.log(`file time ${path} [${seconds.toFixed(2)}s]`);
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
