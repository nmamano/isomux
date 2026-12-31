// Runs the `bun test` suite as several `bun test` processes at once. In one
// process the suite took 276 s on a 28-thread desktop (2026-10-06) and left
// most threads idle.
//
// Processes do not share state: the preload gives each one its own ISOMUX_HOME
// and app port block, and control-plane/testing/pg.ts names its schemas by run.
// Some files share a process (plan, below); the preload prints each file's
// time there, as this runner does for each process.
import {
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  type Stats,
} from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, relative } from "node:path";

// Bun's rule (1.3.11): a name with one of these suffixes and a JS or TS
// extension, outside node_modules and dot directories. Bun follows symbolic
// links; since 1.5 it runs a file once per path that reaches it, and the walk
// runs it once. It fails on a broken link,
// so a broken link stays in the list and its process fails too. The walk stops
// at a link back to a directory it is in; bun's own scan of such a loop is not
// stable (task ec7fb691).
export const TEST_FILE =
  /(\.test|_test|\.spec|_spec)\.(ts|tsx|js|jsx|mjs|cjs|mts|cts)$/;

export function testFiles(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string, ancestors: Set<string>) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      let target: Stats | undefined;
      try {
        target = statSync(path);
      } catch {
        // A broken link.
      }
      if (target?.isDirectory()) {
        const real = realpathSync(path);
        if (
          !entry.name.startsWith(".") &&
          entry.name !== "node_modules" &&
          !ancestors.has(real)
        )
          walk(path, new Set(ancestors).add(real));
      } else if (target?.isFile() !== false && TEST_FILE.test(entry.name)) {
        found.push(relative(root, path));
      }
    }
  };
  walk(root, new Set([realpathSync(root)]));
  const seen = new Set<string>();
  return found.sort().filter((file) => {
    let real: string;
    try {
      real = realpathSync(join(root, file));
    } catch {
      return true;
    }
    if (seen.has(real)) return false;
    seen.add(real);
    return true;
  });
}

// Half the threads: a test process also runs the servers, shells and git
// children of its tests. Files that wait get places beside these
// (waitingPlaces).
export const MAX_WORKERS = 8;
export function workerCount(threads = availableParallelism()): number {
  return Math.max(1, Math.min(MAX_WORKERS, Math.floor(threads / 2)));
}

// Files that mostly wait: for a retry, a grace or a deadline that they test.
// In a worker's place such a file keeps a thread idle, so it runs in a place
// beside the workers (waitingPlaces). Each runs alone, with the reason. The
// runner warns about one that uses more CPU than WAITING_CPU_LIMIT.
export const WAITING_FILES: Record<string, string> = {
  "companion/core-keys.test.ts": "the pauses between keys",
  "companion/core.test.ts": "the pause after a focus click",
  "companion/driver-daemon.test.ts": "the driver's start",
  "companion/lock.test.ts": "a held lock",
  "companion/main-exit.test.ts": "the companion's exit delays",
  "companion/mcp.test.ts": "late answers of the driver",
  "companion/office.test.ts": "silent sockets",
  "companion/prompt.test.ts": "open prompts",
  "companion/tray.test.ts": "the tray helper's stop grace",
  "companion/update.test.ts": "build checks",
  "control-plane/owner-migrations.test.ts": "a lock timeout of Postgres",
  "control-plane/wait-apt.test.ts": "apt lock polls",
  "control-plane/wrapper.test.ts": "child process deadlines",
  "deploy/install-apt-limits.test.ts": "apt download limits",
  "deploy/install-bun.test.ts": "curl retries",
  "deploy/install-github-retry.test.ts": "curl retries",
  "scripts/ci.test.ts": "stage and retry limits",
  "scripts/test-shards.test.ts": "a box stall",
  "server/agent-host-run-limit.test.ts": "run limits",
  "server/agent-runner/process-stops.test.ts": "the pauses between tries",
  "server/app-call-limit.test.ts": "calls that hang",
  "server/backends/codex/client-stop.test.ts": "stop graces",
  "server/backends/codex/launch-gate.test.ts": "start limits",
  "server/backends/opencode/nested-subagents.test.ts": "wake limits",
  "server/backends/opencode/supervisor-host-change.test.ts":
    "stops that fail; 28% CPU with its orphans (2026-12-31)",
  "server/browser-challenge.test.ts": "settle and probe limits",
  "server/browser-extension-session-navigation.test.ts": "navigation retries",
  "server/browser-extension-session-timeouts.test.ts": "call timeouts",
  "server/browser-frames.test.ts": "call timeouts",
  "server/container-app-supervisor.test.ts":
    "apps that ignore SIGTERM; 37% CPU with its orphans (2026-12-31)",
  "server/discord/gateway.test.ts": "heartbeats and reconnects",
  "server/office-move-in.test.ts": "batches that stall",
  "server/server-stop.test.ts": "stop graces",
  "server/test-support/app-boot-limit.test.ts": "a systemctl that hangs",
  "server/test-support/cronjob-restart.di.test.ts": "restarts of the office",
  "server/test-support/member-switch-work.test.ts": "held work",
  "server/test-support/preview-capture-host.test.ts": "capture limits",
  "server/test-support/restart-wake.test.ts": "restarts of the office",
  "server/test-support/schedule-host-change.test.ts": "engine stop limits",
};
/**
 * The most CPU a waiting file uses, as a share of its time. A child that the
 * file does not wait for is not counted (FileResult.cpuSeconds), and the
 * warning cannot see its CPU: measure a file that starts a detached one with
 * its orphans counted (a child subreaper, or a cgroup) before you add it.
 * Two OpenCode supervisor files showed 13 and 25% here and used over 100%.
 */
export const WAITING_CPU_LIMIT = 0.6;
const MAX_WAITING_PLACES = 2;

/**
 * The places for WAITING_FILES beside the workers: only threads that the half
 * for tests leaves free, so a small machine gets none.
 */
export function waitingPlaces(threads = availableParallelism()): number {
  const free = Math.floor(threads / 2) - workerCount(threads);
  return Math.max(0, Math.min(MAX_WAITING_PLACES, free));
}

/**
 * Deals the processes of `queue`, each once and in order. A waiting place
 * takes only processes of WAITING_FILES. A worker takes the others first and
 * then what the waiting places left; with no waiting place it takes the queue
 * as it is.
 */
export function deal(
  queue: string[][],
  places: number,
): (taker: "worker" | "waiting") => string[] | undefined {
  const waits = (files: string[]) =>
    places > 0 && files.every((file) => file in WAITING_FILES);
  const waiting = queue.filter(waits);
  const others = queue.filter((files) => !waits(files));
  return (taker) =>
    (taker === "worker" ? others.shift() : undefined) ?? waiting.shift();
}

/** A ⚠ line for each waiting file over WAITING_CPU_LIMIT. */
export function waitingCpuLines(results: FileResult[]): string[] {
  return results.flatMap(({ files, seconds, cpuSeconds = 0 }) =>
    files
      .filter(
        (file) =>
          file in WAITING_FILES && cpuSeconds > seconds * WAITING_CPU_LIMIT,
      )
      .map(
        (file) =>
          `⚠ waiting file ${file} used ${cpuSeconds.toFixed(1)}s of CPU in ${seconds.toFixed(1)}s, over ${WAITING_CPU_LIMIT * 100}%: remove it from WAITING_FILES in scripts/test-shards.ts`,
      ),
  );
}

/** The waitingCpuLines in a runner output. */
export function waitingCpuLinesIn(output: string): string[] {
  return output
    .split(/\r?\n/)
    .filter((line) => line.startsWith("⚠ waiting file "));
}

// The DOM files share a few processes: in a process of its own a DOM file
// took three to five times as long (2026-10-07), because each process loads
// the UI module graph once, and ui/test-support/dom.ts caps each file at 5 s.
// In one process for all of them, the DOM files set the suite's wall time
// (287 files, 180 s on a loaded 8-thread box, 2026-11-02; no file got slower
// later in the process). The first UI file of each DOM process loads the
// graph inside its 5 s cap, so a cap red in that file can be the cold start.
const DOM_FILE = /\.dom\.test\.[a-z]+$/;

// Other files share processes by area. Most load one module graph for a few
// fast tests: 8 files of server/test-support took 24.8 s in a process each and
// 10.2 s in one (2026-12-16), and two processes of server used 39 s of CPU,
// and 31 s as one (2026-12-26). The control-plane files are no area: most of
// them wait for Postgres, and in three processes their 66 s became 90 s
// (2026-12-26). A file's process comes from
// a hash of its own path, so adding or removing a file changes no other file's
// process mates, and a file that leaks into another shows on the merge that
// put them together. The preload puts back the environment a file leaves for
// the next one and fails the process (server/test-support/file-boundary.ts).
// Every other file, and a slow one in SHARED_EXCLUDED, gets a process of its
// own.
/**
 * The areas whose files share processes: a file is in the first that matches.
 * A DOM file is in none.
 */
export const SHARED_AREAS: {
  name: string;
  files: RegExp;
  processes: number;
}[] = [
  {
    name: "server",
    files: /^server\/(test-support\/)?[^/]+\.test\.ts$/,
    processes: 24,
  },
  { name: "server deep", files: /^server\/.+\.test\.ts$/, processes: 8 },
  { name: "ui", files: /^ui\/.+\.test\.tsx?$/, processes: 2 },
  { name: "shared", files: /^shared\/.+\.test\.ts$/, processes: 1 },
  { name: "formal", files: /^formal\/.+\.test\.ts$/, processes: 2 },
];

/**
 * Set for the shared processes, where a file that leaves state for the next
 * one fails the run (server/test-support/file-boundary.ts). Elsewhere (a
 * gate, a `bun test` of several files) it is put back and printed.
 */
export const SHARED_PROCESS_ENV = "ISOMUX_TEST_SHARED_PROCESS";

/**
 * Names a file to which the preload appends each `file time` line of this
 * repository's test files (server/test-support/file-boundary.ts), for
 * scripts/test-cost.ts.
 */
export const FILE_TIMES_ENV = "ISOMUX_FILE_TIMES";

/**
 * Shared files that keep a process of their own, each with the reason: the
 * leak seen in a shared process, or its time when it is slow (5 s or more in
 * CI). A slow file gains nothing from sharing, and the others would wait
 * behind it.
 */
export const SHARED_EXCLUDED: Record<string, string> = {
  "server/backends/codex/safety-hook-install.test.ts": "slow: 7 s (2026-12-22)",
  "server/backends/opencode/supervisor-load.test.ts": "slow: 6 s (2026-12-22)",
  "server/backends/opencode/supervisor-migration.test.ts":
    "slow: 5 s (2026-12-22)",
  "server/backends/opencode/supervisor-replacement.test.ts":
    "slow: 7 s (2026-12-22)",
  "server/backends/opencode/supervisor-safety.test.ts":
    "slow: 5 s (2026-12-22)",
  "server/policy/route-guard.test.ts": "slow: 8 s (2026-12-22)",
  "formal/authority-bend/conformance.test.ts": "slow: 5 s (2026-12-22)",
};

const areaOf = (file: string) =>
  DOM_FILE.test(file)
    ? undefined
    : SHARED_AREAS.find((area) => area.files.test(file));

/**
 * The shared process of a file: its area's name and the FNV-1a hash of its
 * path, mod the area's processes. Undefined for a file in no area.
 */
export function sharedProcessOf(file: string): string | undefined {
  const area = areaOf(file);
  if (!area) return undefined;
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(file)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${area.name} ${hash % area.processes}`;
}

/** Whether a file runs in a shared process. */
export function shared(file: string): boolean {
  return (
    areaOf(file) !== undefined &&
    !(file in SHARED_EXCLUDED) &&
    !(file in WAITING_FILES)
  );
}

// These files rebuild site/docs (build-docs deletes the directory first),
// so in two processes at once one reads pages the other has just removed
// (red in CI on 2026-10-07). They share one process.
export const DOCS_BUILD_FILES = [
  "scripts/hosted-welcome-page.test.ts",
  "scripts/hosting-docs.test.ts",
  "scripts/indexnow.test.ts",
  "scripts/site-i18n-check.test.ts",
  "scripts/use-cases-docs.test.ts",
];

/**
 * DOM files per process, before the worker count caps the processes. Each
 * extra process costs about 11 s of cold start (eight against five,
 * 2026-12-22). With 599 files, three processes took 211 s together, the
 * longest 76 s, and the largest held about 0.7 GB (2026-12-26).
 */
export const DOM_FILES_PER_PROCESS = 200;

/**
 * The files of each process: the DOM processes, the docs group, the shared
 * processes and every other file alone. The DOM files are dealt round-robin
 * in input order, so the files of one directory, which often cost the same,
 * spread over the processes. Within a process the files are sorted. byCost
 * sets the order the processes start in.
 */
export function plan(files: string[], workers: number): string[][] {
  const domFiles = files.filter((file) => DOM_FILE.test(file));
  const count = Math.min(
    workers,
    Math.ceil(domFiles.length / DOM_FILES_PER_PROCESS),
  );
  const dom = Array.from({ length: count }, (_, process) =>
    domFiles.filter((_, index) => index % count === process),
  );
  const docs = files.filter((file) => DOCS_BUILD_FILES.includes(file));
  const sharedFiles = files.filter((file) => shared(file));
  const byHash = SHARED_AREAS.flatMap(({ name, processes }) =>
    Array.from({ length: processes }, (_, process) =>
      sharedFiles
        .filter((file) => sharedProcessOf(file) === `${name} ${process}`)
        .sort(),
    ),
  ).filter((group) => group.length > 0);
  const rest = files
    .filter(
      (file) => !DOM_FILE.test(file) && !docs.includes(file) && !shared(file),
    )
    .map((file) => [file]);
  return [...dom, ...(docs.length > 0 ? [docs] : []), ...byHash, ...rest];
}

/**
 * The processes in the order they start: the most bytes of test files first,
 * as an estimate of the longest, so a long process does not start last and
 * run alone at the end. Ties keep their order. `bytes` gives a file's size.
 */
export function byCost(
  processes: string[][],
  bytes: (file: string) => number,
): string[][] {
  const size = (files: string[]) =>
    files.reduce((sum, file) => sum + bytes(file), 0);
  return processes
    .map((files) => ({ files, size: size(files) }))
    .sort((a, b) => b.size - a.size)
    .map(({ files }) => files);
}

/**
 * The updater's tests start many processes in each line of test, so they take
 * longer than other files of their size. By their bytes alone, one of them
 * starts late and ends the stage with nothing beside it.
 */
export const UPDATER_FILE = /^scripts\/update-sh.*\.test\.ts$/;

// The size that byCost orders by: a file's bytes, twice for UPDATER_FILE. A
// file that cannot be read (a broken link) counts as empty: its process fails
// in bun test.
function fileBytes(file: string): number {
  try {
    return statSync(file).size * (UPDATER_FILE.test(file) ? 2 : 1);
  } catch {
    return 0;
  }
}

export type Counts = {
  pass: number;
  skip: number;
  todo: number;
  fail: number;
  tests: number;
  files: number;
};

export type FileResult = {
  files: string[];
  exitCode: number;
  seconds: number;
  /**
   * The CPU time of the process and of each child it waited for. A detached
   * child is not in it.
   */
  cpuSeconds?: number;
  counts: Counts | undefined;
};

const noCounts = (): Counts => ({
  pass: 0,
  skip: 0,
  todo: 0,
  fail: 0,
  tests: 0,
  files: 0,
});

const COUNT_LINE = /^\s*(\d+) (pass|skip|todo|fail)$/;
const RAN_LINE = /^Ran (\d+) tests? across (\d+) files?\./;

/** The counts one process printed, or undefined when it printed no summary. */
export function parseCounts(output: string): Counts | undefined {
  const counts = noCounts();
  let ran = false;
  for (const line of output.split(/\r?\n/)) {
    const count = COUNT_LINE.exec(line);
    if (count) counts[count[2] as keyof Counts] = Number(count[1]);
    const summary = RAN_LINE.exec(line);
    if (summary) {
      ran = true;
      counts.tests = Number(summary[1]);
      counts.files = Number(summary[2]);
    }
  }
  return ran ? counts : undefined;
}

// An error between tests exits 1 with no failed test.
export function failed(result: FileResult): boolean {
  return (
    result.exitCode !== 0 ||
    result.counts === undefined ||
    result.counts.fail > 0
  );
}

export function total(results: FileResult[]): Counts {
  const sum = noCounts();
  for (const { counts } of results) {
    if (!counts) continue;
    for (const key of Object.keys(sum) as Array<keyof Counts>)
      sum[key] += counts[key];
  }
  return sum;
}

/**
 * A time when the whole box stopped: the runner only waits on its children,
 * so a timer tick that comes late means its event loop could not run.
 * Monotonic times are performance.now() ms, wall times Date.now() ms.
 */
export type Stall = {
  startMono: number;
  endMono: number;
  seconds: number;
  wallStart: number;
  wallSeconds: number;
};

export type StallClock = { mono(): number; wall(): number };

/** Records a stall when the monotonic gap between two ticks passes the threshold. */
export function watchStalls(
  clock: StallClock,
  thresholdMs = 2000,
): { tick(): void; stalls: Stall[] } {
  const stalls: Stall[] = [];
  let lastMono = clock.mono();
  let lastWall = clock.wall();
  return {
    stalls,
    tick() {
      const mono = clock.mono();
      const wall = clock.wall();
      // A VM pause can stop the guest's monotonic clock while the wall clock
      // moves: only the monotonic gap counts, the wall gap is recorded beside.
      if (mono - lastMono > thresholdMs)
        stalls.push({
          startMono: lastMono,
          endMono: mono,
          seconds: (mono - lastMono) / 1_000,
          wallStart: lastWall,
          wallSeconds: (wall - lastWall) / 1_000,
        });
      lastMono = mono;
      lastWall = wall;
    },
  };
}

const realClock: StallClock = { mono: () => performance.now(), wall: Date.now };

/** Records the stalls of the box from now until stop(). */
export function recordStalls(clock: StallClock = realClock): {
  stalls: Stall[];
  stop(): void;
} {
  const watch = watchStalls(clock);
  const ticker = setInterval(watch.tick, 100).unref();
  return {
    stalls: watch.stalls,
    stop() {
      // A stall that ends after the last child exits may not get its overdue
      // tick before the stop.
      watch.tick();
      clearInterval(ticker);
    },
  };
}

/** True when a process window and a stall overlap. */
export function ranDuringStall(
  window: { startMono: number; endMono: number },
  stalls: Stall[],
): boolean {
  return stalls.some(
    (stall) =>
      window.startMono < stall.endMono && window.endMono > stall.startMono,
  );
}

/** The mark on the ✗ line of a red process that ran during a stall. */
export const STALL_MARK = "ran during a box stall";

/** Matches the summary line of one stall. */
export const STALL_LINE = /^box stall \d/;

/** The summary line of one stall. */
export function stallLine(stall: Stall): string {
  const at = new Date(stall.wallStart).toISOString().replace(/\.\d+Z$/, "Z");
  return `box stall ${stall.seconds.toFixed(1)} s at ${at}, during bun test; wall clock ${stall.wallSeconds.toFixed(1)} s`;
}

/** The stall lines in a runner output. */
export function stallLines(output: string): string[] {
  return output.split(/\r?\n/).filter((line) => STALL_LINE.test(line));
}

const label = (files: string[]) =>
  files.length === 1 ? files[0] : `${files[0]} and ${files.length - 1} more`;

async function runFiles(
  files: string[],
  log: string,
): Promise<
  FileResult & {
    output: string;
    window: { startMono: number; endMono: number };
  }
> {
  const started = performance.now();
  // One file for both streams keeps their order.
  const fd = openSync(log, "w");
  let exitCode: number;
  let cpuSeconds: number | undefined;
  try {
    const child = Bun.spawn(["bun", "test", ...files.map((f) => `./${f}`)], {
      stdout: fd,
      stderr: fd,
      env: files.some(shared)
        ? { ...process.env, [SHARED_PROCESS_ENV]: "1" }
        : process.env,
    });
    exitCode = await child.exited;
    const cpu = child.resourceUsage()?.cpuTime.total;
    if (cpu !== undefined) cpuSeconds = Number(cpu) / 1e6;
  } finally {
    closeSync(fd);
  }
  const output = readFileSync(log, "utf8");
  return {
    files,
    exitCode,
    seconds: (performance.now() - started) / 1_000,
    cpuSeconds,
    counts: parseCounts(output),
    output,
    window: { startMono: started, endMono: performance.now() },
  };
}

async function main(): Promise<void> {
  const files = testFiles(process.cwd());
  if (files.length === 0) {
    // bun test exits 1 here too: a suite that found nothing did not pass.
    console.error(`no test files under ${process.cwd()}`);
    process.exitCode = 1;
    return;
  }
  const workers = workerCount();
  const places = waitingPlaces();
  const queue = byCost(plan(files, workers), fileBytes);
  const logs = mkdtempSync(join(tmpdir(), "isomux-test-shards-"));
  const started = performance.now();
  console.log(
    `${files.length} test files in ${queue.length} processes, ${workers} at a time${places > 0 ? ` and ${places} for files that wait` : ""}`,
  );

  const results: FileResult[] = [];
  const windows = new Map<FileResult, { startMono: number; endMono: number }>();
  const watch = recordStalls();
  const take = deal(queue, places);
  try {
    await Promise.all(
      Array.from({ length: workers + places }, async (_, place) => {
        const taker = place < workers ? "worker" : "waiting";
        for (let next = take(taker); next; next = take(taker)) {
          const { output, window, ...result } = await runFiles(
            next,
            join(logs, `${place}.log`),
          );
          // One write per process, so outputs never interleave.
          process.stdout.write(
            `\n# ${label(result.files)} [${result.seconds.toFixed(2)}s]\n` +
              (output.endsWith("\n") ? output : `${output}\n`),
          );
          results.push(result);
          windows.set(result, window);
        }
      }),
    );
  } finally {
    watch.stop();
    rmSync(logs, { recursive: true, force: true });
  }

  const seconds = (performance.now() - started) / 1_000;
  const slowest = [...results].sort((a, b) => b.seconds - a.seconds);
  console.log("\nslowest processes:");
  for (const result of slowest.slice(0, 5))
    console.log(`  ${result.seconds.toFixed(2)}s ${label(result.files)}`);
  const red = results.filter(failed);
  for (const result of red)
    console.log(
      `✗ ${label(result.files)} (exit ${result.exitCode}${result.counts ? "" : ", no summary"}${ranDuringStall(windows.get(result)!, watch.stalls) ? `, ${STALL_MARK}` : ""})`,
    );
  const sum = total(results);
  console.log("");
  for (const key of ["pass", "skip", "todo", "fail"] as const)
    if (key !== "todo" || sum.todo > 0) console.log(` ${sum[key]} ${key}`);
  console.log(
    `Ran ${sum.tests} tests across ${sum.files} files. [${seconds.toFixed(2)}s]`,
  );
  for (const stall of watch.stalls) console.log(stallLine(stall));
  for (const line of waitingCpuLines(results)) console.log(line);
  if (red.length > 0) process.exitCode = 1;
}

if (import.meta.main) await main();
