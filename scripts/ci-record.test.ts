// scripts/ci.ts: the one "ci record: " line a run prints for the CI run
// history (scripts/ci-history.ts, task bb1f152b). The whole-run cases run
// ci.ts as a child with stub stage commands: zero LLM, no network, no Docker.

import { afterEach, describe, expect, it } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  CI_RECORD_PREFIX,
  type CiRecord,
  type StageResult,
  ciRecord,
  failedCases,
  stages,
} from "./ci";

const CI = join(import.meta.dir, "ci.ts");

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("failedCases", () => {
  it("lists each failing case once, without the prefix and the duration", () => {
    const log = [
      "8 test files in 2 processes, 2 at a time",
      "# server/a.test.ts [1.20s]",
      "(pass) a > passes [1.00ms]",
      "(fail) a > fails [12.34ms]",
      "  ^ this test timed out after 5000ms.",
      "(fail) b times out [5001.20ms]",
      '185 |         if (fail) throw new Error("disk full");',
      "(fail) no duration",
      // bun repeats the failures in its closing list.
      "(fail) a > fails [12.34ms]",
      " 2 pass",
      " 3 fail",
    ].join("\n");
    expect(failedCases(log)).toEqual([
      "a > fails",
      "b times out",
      "no duration",
    ]);
  });

  it("keeps at most 10, the first ones", () => {
    const log = Array.from(
      { length: 14 },
      (_, i) => `(fail) case ${i} [1.00ms]`,
    ).join("\n");
    expect(failedCases(log)).toEqual(
      Array.from({ length: 10 }, (_, i) => `case ${i}`),
    );
  });

  it("is empty for a log with no failure", () => {
    expect(failedCases("(pass) a [1.00ms]\n 1 pass\n")).toEqual([]);
  });
});

describe("ciRecord", () => {
  const result = (over: Partial<StageResult>): StageResult => ({
    name: "lint",
    log: "/unused",
    seconds: 1,
    status: "passed",
    exitCode: 0,
    ...over,
  });

  it("carries each stage's status, time, exit and reason, the failed names and the cases", () => {
    const results = [
      result({ name: "lint", seconds: 70.5 }),
      result({
        name: "install smoke",
        status: "failed",
        exitCode: 75,
        seconds: 112,
        reason: "cause: network",
      }),
      result({ name: "bun test", status: "failed", exitCode: 1, seconds: 120 }),
      result({ name: "audit", status: "warned", exitCode: 1 }),
      result({
        name: "container",
        status: "skipped",
        exitCode: undefined,
        seconds: 0,
        reason: "no Docker",
      }),
    ];
    const r = ciRecord(results, 123.4, "(fail) a > b [3.00ms]\n");
    expect(r.total).toBe(123.4);
    expect(r.stages).toEqual([
      { name: "lint", status: "passed", seconds: 70.5, exit: 0 },
      {
        name: "install smoke",
        status: "failed",
        seconds: 112,
        exit: 75,
        reason: "cause: network",
      },
      { name: "bun test", status: "failed", seconds: 120, exit: 1 },
      { name: "audit", status: "warned", seconds: 1, exit: 1 },
      { name: "container", status: "skipped", seconds: 0, reason: "no Docker" },
    ]);
    expect(r.failed).toEqual(["install smoke", "bun test"]);
    expect(r.cases).toEqual(["a > b"]);
    expect(r.interrupted).toBeUndefined();
    expect(ciRecord(results, 1, "", "SIGTERM").interrupted).toBe("SIGTERM");
  });
});

/**
 * Runs ci.ts with every stage command a stub: `bun` exits 0, except the bun
 * test stage, which prints a failing case and a fake record line (as a test
 * that prints one would) and exits 1. No Docker, so the Docker stages skip.
 */
function stubRun(opts: { slowLint?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "isomux-ci-record-"));
  dirs.push(dir);
  const bin = join(dir, "bin");
  mkdirSync(bin);
  mkdirSync(join(dir, "tmp"));
  const stub = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  stub("docker", "exit 1");
  const fake: CiRecord = { total: -1, stages: [], failed: [], cases: ["fake"] };
  stub(
    "bun",
    `case "$*" in
  scripts/test-shards.ts)
    printf '%s\\n' '(fail) a > b [1.00ms]' '${CI_RECORD_PREFIX}${JSON.stringify(fake)}'
    exit 1 ;;
  "run lint"*)
    if [[ -n $SLOW_LINT ]]; then : > "$SLOW_LINT"; exec sleep 30; fi
    exit 0 ;;
  *) exit 0 ;;
esac`,
  );
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env))
    if (v !== undefined) env[k] = v;
  Object.assign(env, {
    PATH: `${bin}:/usr/local/bin:/usr/bin:/bin`,
    TMPDIR: join(dir, "tmp"),
  });
  if (opts.slowLint) env.SLOW_LINT = opts.slowLint;
  const proc = Bun.spawn([process.execPath, CI], {
    cwd: dir,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const done = Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { dir, proc, done };
}

function lastRecord(out: string): CiRecord {
  const last = out.trimEnd().split("\n").at(-1) ?? "";
  expect(last.startsWith(`${CI_RECORD_PREFIX}{`), out.slice(-2000)).toBe(true);
  return JSON.parse(last.slice(CI_RECORD_PREFIX.length)) as CiRecord;
}

describe("ci.ts main", () => {
  it("prints its record as the last stdout line, after the failed stage logs", async () => {
    const { proc, done } = stubRun();
    const timer = setTimeout(() => proc.kill("SIGKILL"), 20_000);
    const [code, out] = await done;
    clearTimeout(timer);
    expect(code).toBe(1);
    // The fake line from the bun test log is printed too, before the record.
    expect(out).toContain('"total":-1');
    const r = lastRecord(out);
    expect(r.total).toBeGreaterThan(0);
    expect(r.failed).toEqual(["bun test"]);
    expect(r.cases).toEqual(["a > b"]);
    expect(r.stages.map((s) => s.name).sort()).toEqual(
      stages.map((s) => s.name).sort(),
    );
    expect(r.interrupted).toBeUndefined();
  }, 30_000);

  it("prints its record last when it is stopped, and names the signal", async () => {
    const dir = mkdtempSync(join(tmpdir(), "isomux-ci-record-mark-"));
    dirs.push(dir);
    const mark = join(dir, "lint-started");
    const { proc, done } = stubRun({ slowLint: mark });
    const timer = setTimeout(() => proc.kill("SIGKILL"), 20_000);
    for (let i = 0; i < 500 && !existsSync(mark); i++) await Bun.sleep(20);
    expect(existsSync(mark)).toBe(true);
    proc.kill("SIGINT");
    const [code, out] = await done;
    clearTimeout(timer);
    expect(code).toBe(130);
    expect(lastRecord(out).interrupted).toBe("SIGINT");
  }, 30_000);
});
