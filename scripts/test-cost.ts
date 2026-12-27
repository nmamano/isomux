// The test cost line of `scripts/ci-remote.sh --gate` (task 86fe32a8): the
// seconds of test time that the diff's own test files add to CI's bun test
// stage. It only informs: no result of it changes the gate's verdict.
//
//   bun scripts/test-cost.ts <base> <run times> <CI times>
//
// compares the test files that the diff from <base> to HEAD adds, changes or
// deletes. The times files hold `file time` lines (FILE_TIMES_ENV): <run
// times> of this gate, <CI times> of the last green CI run on this machine.
//
// The comparison is rough. A file mostly takes less time in a gate than in CI
// (median 0.93 of it, p10 0.82, p90 1.12, over 69 gates, 2026-12-27), so the
// line mostly hides growth in an edited file, and seldom shows growth that is
// not there: with the files that one week's merges edited and the times of 24
// real gates, noise alone reached the limit in 19 of 1291 cases. The last
// CI run can hold a newer version of an edited file, from main or from an
// earlier CI run of the same branch. A test that got slower with no edit does
// not show.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { MAX_WORKERS, TEST_FILE, WAITING_FILES } from "./test-shards.ts";

/**
 * The added test time, in seconds, from which the line is a ⚠ line: half a
 * second of the stage. In the week to 2026-12-27, 19 of 445 merges added this
 * much in new test files, about 80% of the net growth.
 */
export const TEST_COST_WARN_S = 4;

/** One changed test file: its seconds, undefined where the tree lacks it. */
export type FileCost = {
  path: string;
  /** In the last green CI run. */
  before: number | undefined;
  /** In this gate. */
  after: number | undefined;
};

export type TestCost = {
  /** The seconds added, over all of `files`; below zero for a cut. */
  added: number;
  files: FileCost[];
  /** Changed files with no time where one is needed: they count 0. */
  unmeasured: string[];
};

/** The seconds of each test file in the `file time` lines of `text`. */
export function parseFileTimes(text: string): Map<string, number> {
  const times = new Map<string, number>();
  for (const [, path, seconds] of text.matchAll(
    /^file time (.+) \[(\d+\.\d+)s\]$/gm,
  ))
    times.set(path, Number(seconds));
  return times;
}

/**
 * What the changed test files cost. `base` and `head` are those that exist in
 * each tree, so a split or a move nets out: the old file's time counts
 * against the new files. WAITING_FILES count on neither side: they run beside
 * the workers and do not set the stage's time.
 */
export function testCost(input: {
  base: string[];
  head: string[];
  ci: Map<string, number>;
  run: Map<string, number>;
}): TestCost {
  const base = new Set(input.base);
  const head = new Set(input.head);
  const files: FileCost[] = [];
  const unmeasured: string[] = [];
  let added = 0;
  for (const path of new Set([...base, ...head])) {
    if (path in WAITING_FILES) continue;
    const before = base.has(path) ? input.ci.get(path) : undefined;
    const after = head.has(path) ? input.run.get(path) : undefined;
    if (
      (base.has(path) && before === undefined) ||
      (head.has(path) && after === undefined)
    ) {
      unmeasured.push(path);
      continue;
    }
    files.push({ path, before, after });
    added += secondsAdded({ path, before, after });
  }
  // The times have two decimals: no rounding error may move the limit.
  return { added: Math.round(added * 100) / 100, files, unmeasured };
}

const secondsAdded = ({ before = 0, after = 0 }: FileCost) => after - before;

/** The most files the ⚠ line names. */
const NAMED_FILES = 5;

/** The lines to print; none when no changed test file counts. */
export function testCostLines(cost: TestCost): string[] {
  const { added, files, unmeasured } = cost;
  const lines: string[] = [];
  const time = `${added.toFixed(1)}s of test time`;
  const stage = `${(added / MAX_WORKERS).toFixed(1)}s of the bun test stage`;
  if (added >= TEST_COST_WARN_S) {
    lines.push(
      `⚠ test cost: the changed test files add ${time}, ${stage} (limit ${TEST_COST_WARN_S}s of test time): cut it, or give the reason in the hand-off`,
    );
    const most = files
      .filter((file) => secondsAdded(file) > 0)
      .sort((a, b) => secondsAdded(b) - secondsAdded(a))
      .slice(0, NAMED_FILES);
    for (const file of most)
      lines.push(
        `    +${secondsAdded(file).toFixed(1)}s ${file.path} (${file.before === undefined ? "new" : `${file.before.toFixed(1)}s in the last green CI`})`,
      );
  } else if (files.length > 0)
    lines.push(
      added < 0
        ? `→ test cost: the changed test files take ${Math.abs(added).toFixed(1)}s less than in the last green CI`
        : `→ test cost: the changed test files add ${time}, ${stage}`,
    );
  if (unmeasured.length > 0)
    lines.push(
      `→ test cost: not measured, no time from this gate or the last green CI: ${unmeasured.join(", ")}`,
    );
  return lines;
}

function main([base, runFile, ciFile]: string[]): void {
  if (!existsSync(ciFile)) {
    console.log(
      "→ test cost: not measured, no green CI run on this machine has left its test times yet",
    );
    return;
  }
  // "<status>\0<path>\0" for each file. --no-renames: a rename is a delete
  // and an add, so the old file's time counts.
  const fields = execFileSync(
    "git",
    ["diff", "-z", "--name-status", "--no-renames", base, "HEAD"],
    { encoding: "utf8" },
  ).split("\0");
  const inBase: string[] = [];
  const inHead: string[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [status, path] = [fields[i], fields[i + 1]];
    if (!TEST_FILE.test(path)) continue;
    if (status !== "A") inBase.push(path);
    if (status !== "D") inHead.push(path);
  }
  // A gate that ran no test has no file.
  const times = (file: string) =>
    parseFileTimes(existsSync(file) ? readFileSync(file, "utf8") : "");
  const cost = testCost({
    base: inBase,
    head: inHead,
    ci: times(ciFile),
    run: times(runFile),
  });
  for (const line of testCostLines(cost)) console.log(line);
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.log(
      `→ test cost: not measured: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
