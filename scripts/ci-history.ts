// The CI run history: one JSON line per `ci:remote` or pre-push CI run,
// written by the local half of scripts/ci-remote.sh to
// <git common dir>/isomux-ci-history.jsonl and pruned by age (task bb1f152b).
//
//   bun scripts/ci-history.ts append --sha S --entry pre-push|ci:remote
//     --host H --start EPOCH --exit N --log PATH --from BYTES --exact 0|1
//     [--retry CAUSE]... [--file PATH]
//   bun scripts/ci-history.ts report [--days 7] [--landed <branch>] [--file PATH]

import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import type { CiRecord } from "./ci";

// ci.ts's CI_RECORD_PREFIX. Not imported: this file runs with no dependency
// installed, and ci.ts imports more than its types.
const RECORD = /^ci record: (\{.*)$/;
// The remote half's line when `timeout` stopped the run (RUN_LIMIT).
const RUN_LIMIT = /^✗ bun run ci passed the \S+ limit$/m;
const DAY_MS = 86_400_000;

/** Lines whose start is older than this are pruned at each append. */
export const KEEP_DAYS = 60;
/** A lock directory older than this is a dead writer's, and is broken. */
export const STALE_LOCK_MS = 60_000;
export const HISTORY_FILE = "isomux-ci-history.jsonl";

export type AppendArgs = {
  sha: string;
  entry: "pre-push" | "ci:remote";
  /** The remote's user@host, or "here". */
  host: string;
  /** Epoch seconds when the run started. */
  start: number;
  exit: number;
  /** The run's log, and the byte where its final attempt starts. */
  log: string;
  from: number;
  /** True when the run tested exactly <sha>: HEAD is <sha> and the tree is clean. */
  exact: boolean;
  /** The cause of each no-verdict try before the final one. */
  retries: string[];
};

export type HistoryEntry = {
  v: 1;
  sha: string;
  /** ISO UTC. */
  start: string;
  /** Seconds, the whole run: push, queue and retries. */
  wall: number;
  entry: AppendArgs["entry"];
  host: string;
  exit: number;
  verdict: "green" | "red";
  exact: boolean;
  retries: string[];
  ci: CiRecord | null;
  /** "" when green. */
  cause: string;
};

export type Report = {
  days: number;
  runs: number;
  wall: { median: number; p90: number } | null;
  ciTotal: { median: number; p90: number } | null;
  red: number;
  redRate: number;
  /** Red runs on an exact sha that a later exact run of the sha passed. */
  flakes: number;
  /** Red runs on an exact sha that is an ancestor of the --landed branch. */
  landed?: number;
  stageMedians: Record<string, number>;
  causes: Record<string, number>;
};

/** The history file of the clone that holds `cwd`. */
export function historyPath(cwd: string): string {
  const r = spawnSync("git", ["rev-parse", "--git-common-dir"], {
    cwd,
    encoding: "utf8",
  });
  if (r.status !== 0)
    throw new Error(`not in a git checkout: ${r.stderr.trim()}`);
  return resolve(cwd, r.stdout.trim(), HISTORY_FILE);
}

/** The last record line from byte `from` of the log, or null. */
function lastRecord(tail: string): CiRecord | null {
  let found: CiRecord | null = null;
  for (const line of tail.split(/\r?\n/)) {
    const match = RECORD.exec(line);
    if (!match) continue;
    try {
      found = JSON.parse(match[1]!) as CiRecord;
    } catch {
      // Not a record: a line that only starts like one.
    }
  }
  return found;
}

function causeOf(exit: number, ci: CiRecord | null, tail: string): string {
  if (exit === 0) return "";
  if (RUN_LIMIT.test(tail)) return "run limit";
  if (ci === null) return "no CI summary";
  if (ci.interrupted) return `interrupted by ${ci.interrupted}`;
  const failed = ci.stages
    .filter((stage) => stage.status === "failed")
    .map((stage) =>
      stage.reason ? `${stage.name} (${stage.reason})` : stage.name,
    );
  return failed.length > 0 ? failed.join(", ") : `exit ${exit}`;
}

export function buildEntry(
  args: AppendArgs,
  logText: string,
  now: number,
): HistoryEntry {
  const tail = Buffer.from(logText).subarray(args.from).toString("utf8");
  const ci = lastRecord(tail);
  return {
    v: 1,
    sha: args.sha,
    start: new Date(args.start * 1000).toISOString(),
    wall: Math.round((now / 1000 - args.start) * 100) / 100,
    entry: args.entry,
    host: args.host,
    exit: args.exit,
    verdict: args.exit === 0 ? "green" : "red",
    exact: args.exact,
    retries: args.retries,
    ci,
    cause: causeOf(args.exit, ci, tail),
  };
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Takes the lock directory; false when a live writer kept it for waitMs. */
function lock(dir: string, waitMs: number): boolean {
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      mkdirSync(dir);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    let mtime: number | undefined;
    try {
      mtime = statSync(dir).mtimeMs;
    } catch {
      continue; // Released between the two calls.
    }
    if (Date.now() - mtime > STALE_LOCK_MS) {
      // A killed writer's lock. Two waiters can both see it stale: when one
      // removes it and takes a fresh lock between the other's stat and rm,
      // the other removes that fresh lock, both rewrite, and one line can
      // be lost. The window is one stat after a writer was killed.
      rmSync(dir, { recursive: true, force: true });
      continue;
    }
    if (Date.now() >= deadline) return false;
    sleepSync(20);
  }
}

/** Kept: a line that parses and started less than KEEP_DAYS ago. */
function keep(line: string, now: number): boolean {
  try {
    const start = Date.parse(
      (JSON.parse(line) as { start?: unknown }).start as string,
    );
    return Number.isFinite(start) && start >= now - KEEP_DAYS * DAY_MS;
  } catch {
    return false;
  }
}

export function appendEntry(
  path: string,
  entry: HistoryEntry,
  now: number,
  lockWaitMs = 5_000,
): void {
  const line = JSON.stringify(entry);
  const dir = `${path}.lock`;
  if (!lock(dir, lockWaitMs)) {
    appendFileSync(path, `${line}\n`);
    return;
  }
  try {
    let text = "";
    try {
      text = readFileSync(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const kept = text.split("\n").filter((l) => l && keep(l, now));
    kept.push(line);
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, `${kept.join("\n")}\n`);
    renameSync(tmp, path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function readEntries(path: string): HistoryEntry[] {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const entries: HistoryEntry[] = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    try {
      entries.push(JSON.parse(line) as HistoryEntry);
    } catch {
      // A line cut by a crash: skipped.
    }
  }
  return entries;
}

/** The value at nearest rank p (0..1) of the sorted values. */
function rank(sorted: number[], p: number): number {
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]!;
}

function spread(values: number[]): { median: number; p90: number } | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return { median: rank(sorted, 0.5), p90: rank(sorted, 0.9) };
}

export function report(
  entries: HistoryEntry[],
  days: number,
  now: number,
  isAncestor?: (sha: string) => boolean,
): Report {
  const since = now - days * DAY_MS;
  const runs = entries
    .filter((e) => Date.parse(e.start) >= since)
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const reds = runs.filter((e) => e.verdict === "red");
  const exactReds = reds.filter((e) => e.exact);
  const flakes = exactReds.filter((red) =>
    runs.some(
      (e) =>
        e.exact &&
        e.verdict === "green" &&
        e.sha === red.sha &&
        Date.parse(e.start) > Date.parse(red.start),
    ),
  ).length;
  const byStage = new Map<string, number[]>();
  for (const e of runs)
    for (const stage of e.ci?.stages ?? []) {
      if (stage.status === "skipped") continue;
      byStage.set(stage.name, [
        ...(byStage.get(stage.name) ?? []),
        stage.seconds,
      ]);
    }
  const stageMedians: Record<string, number> = {};
  for (const [name, values] of byStage)
    stageMedians[name] = spread(values)!.median;
  const causes: Record<string, number> = {};
  for (const e of reds) causes[e.cause] = (causes[e.cause] ?? 0) + 1;
  const r: Report = {
    days,
    runs: runs.length,
    wall: spread(runs.map((e) => e.wall)),
    ciTotal: spread(runs.flatMap((e) => (e.ci ? [e.ci.total] : []))),
    red: reds.length,
    redRate: runs.length === 0 ? 0 : reds.length / runs.length,
    flakes,
    stageMedians,
    causes,
  };
  if (isAncestor) r.landed = exactReds.filter((e) => isAncestor(e.sha)).length;
  return r;
}

export function reportLines(r: Report): string[] {
  const s = (v: { median: number; p90: number } | null) =>
    v ? `median ${v.median.toFixed(0)} s, p90 ${v.p90.toFixed(0)} s` : "none";
  const lines = [
    `CI runs in the last ${r.days} days: ${r.runs}`,
    `wall (push, queue and retries included): ${s(r.wall)}`,
    `CI total: ${s(r.ciTotal)}`,
    `red: ${r.red} (${(r.redRate * 100).toFixed(1)}%)`,
    `flakes (red, then green on the same commit): ${r.flakes}`,
  ];
  if (r.landed !== undefined)
    lines.push(`reds whose commit landed: ${r.landed}`);
  const stages = Object.entries(r.stageMedians);
  if (stages.length > 0) {
    lines.push("stage medians:");
    for (const [name, seconds] of stages)
      lines.push(`  ${name.padEnd(14)} ${seconds.toFixed(1)} s`);
  }
  const causes = Object.entries(r.causes).sort((a, b) => b[1] - a[1]);
  if (causes.length > 0) {
    lines.push("red causes:");
    for (const [cause, count] of causes) lines.push(`  ${count}  ${cause}`);
  }
  return lines;
}

/** Flag values by name; a repeated flag keeps every value in order. */
function flags(argv: string[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i]!;
    if (!name.startsWith("--") || i + 1 >= argv.length)
      throw new Error(`bad argument: ${name}`);
    out.set(name.slice(2), [...(out.get(name.slice(2)) ?? []), argv[++i]!]);
  }
  return out;
}

const USAGE =
  "usage: ci-history.ts append --sha S --entry pre-push|ci:remote --host H --start EPOCH --exit N --log PATH --from BYTES --exact 0|1 [--retry CAUSE]... [--file PATH]\n       ci-history.ts report [--days 7] [--landed <branch>] [--file PATH]";

export async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  let f: Map<string, string[]>;
  try {
    f = flags(rest);
  } catch (error) {
    console.error(`${(error as Error).message}\n${USAGE}`);
    return 2;
  }
  const one = (name: string) => f.get(name)?.at(-1);
  const file = one("file") ?? historyPath(process.cwd());
  if (command === "append") {
    const need = (name: string) => {
      const v = one(name);
      if (v === undefined) throw new Error(`--${name} is missing`);
      return v;
    };
    let args: AppendArgs;
    try {
      const entry = need("entry");
      if (entry !== "pre-push" && entry !== "ci:remote")
        throw new Error(`--entry ${entry}: not pre-push or ci:remote`);
      args = {
        sha: need("sha"),
        entry,
        host: need("host"),
        start: Number(need("start")),
        exit: Number(need("exit")),
        log: need("log"),
        from: Number(need("from")),
        exact: need("exact") === "1",
        retries: f.get("retry") ?? [],
      };
    } catch (error) {
      console.error(`${(error as Error).message}\n${USAGE}`);
      return 2;
    }
    let text = "";
    try {
      text = readFileSync(args.log, "utf8");
    } catch {
      // No log: the line still records the verdict.
    }
    const now = Date.now();
    appendEntry(file, buildEntry(args, text, now), now);
    return 0;
  }
  if (command === "report") {
    const days = Number(one("days") ?? 7);
    const landed = one("landed");
    let isAncestor: ((sha: string) => boolean) | undefined;
    if (landed !== undefined) {
      // git reads a bare name as a tag before a branch.
      const branch = `refs/heads/${landed}`;
      const ref =
        spawnSync("git", ["rev-parse", "--verify", "--quiet", branch])
          .status === 0
          ? branch
          : landed;
      isAncestor = (sha) =>
        spawnSync("git", ["merge-base", "--is-ancestor", sha, ref]).status ===
        0;
    }
    const r = report(readEntries(file), days, Date.now(), isAncestor);
    for (const line of reportLines(r)) console.log(line);
    return 0;
  }
  console.error(USAGE);
  return 2;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
