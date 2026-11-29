// scripts/ci-history.ts: the kept CI run history (task bb1f152b). What one
// line holds, how the file is pruned and locked, and what the report counts.
// Real files and real child processes; zero LLM, no network.

import { afterEach, describe, expect, it } from "bun:test";
import { spawn, spawnSync } from "child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { CI_RECORD_PREFIX, type CiRecord } from "./ci";
import {
  type AppendArgs,
  type HistoryEntry,
  HISTORY_FILE,
  KEEP_DAYS,
  STALE_LOCK_MS,
  appendEntry,
  buildEntry,
  historyPath,
  main,
  readEntries,
  report,
} from "./ci-history";

const MODULE = join(import.meta.dir, "ci-history.ts");
const DAY_MS = 86_400_000;
const NOW = Date.UTC(2026, 10, 29, 12, 0, 0);

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "isomux-ci-history-"));
  dirs.push(dir);
  return dir;
}

function record(over: Partial<CiRecord> = {}): CiRecord {
  return {
    total: 100,
    stages: [
      { name: "lint", status: "passed", seconds: 10, exit: 0 },
      { name: "bun test", status: "passed", seconds: 80, exit: 0 },
    ],
    failed: [],
    cases: [],
    ...over,
  };
}

function args(over: Partial<AppendArgs> = {}): AppendArgs {
  return {
    sha: "a".repeat(40),
    entry: "ci:remote",
    host: "ci@ci-box",
    start: NOW / 1000 - 600,
    exit: 0,
    log: "/tmp/unused.log",
    from: 0,
    exact: true,
    retries: [],
    ...over,
  };
}

const recordLine = (r: CiRecord) => `${CI_RECORD_PREFIX}${JSON.stringify(r)}`;

/** An entry `ageDays` before NOW. */
function entry(over: Partial<HistoryEntry> & { ageDays?: number } = {}) {
  const { ageDays = 1, ...rest } = over;
  const e: HistoryEntry = {
    v: 1,
    sha: "a".repeat(40),
    start: new Date(NOW - ageDays * DAY_MS).toISOString(),
    wall: 600,
    entry: "ci:remote",
    host: "ci@ci-box",
    exit: 0,
    verdict: "green",
    exact: true,
    retries: [],
    ci: record(),
    cause: "",
    ...rest,
  };
  return e;
}

function lines(path: string): string[] {
  return readFileSync(path, "utf8").split("\n").filter(Boolean);
}

describe("buildEntry", () => {
  it("takes the sha, times and verdict from the arguments and the record from the log", () => {
    const r = record({ total: 321 });
    const log = `→ bun run ci on ci@ci-box\nremote output\n${recordLine(r)}\n  load 1.0\n`;
    const e = buildEntry(args({ retries: ["ssh exit 255"] }), log, NOW);
    expect(e.v).toBe(1);
    expect(e.sha).toBe("a".repeat(40));
    expect(e.start).toBe(new Date(NOW - 600_000).toISOString());
    expect(e.wall).toBeCloseTo(600, 0);
    expect(e.entry).toBe("ci:remote");
    expect(e.host).toBe("ci@ci-box");
    expect(e.exit).toBe(0);
    expect(e.verdict).toBe("green");
    expect(e.exact).toBe(true);
    expect(e.retries).toEqual(["ssh exit 255"]);
    expect(e.ci).toEqual(r);
    expect(e.cause).toBe("");
  });

  it("is red for every exit but 0, and green for 0 even with a warned stage", () => {
    const warned = record({
      stages: [{ name: "audit", status: "warned", seconds: 1, exit: 1 }],
    });
    const green = buildEntry(args(), recordLine(warned), NOW);
    expect(green.verdict).toBe("green");
    expect(green.cause).toBe("");
    for (const exit of [1, 2, 130]) {
      const red = buildEntry(args({ exit }), "", NOW);
      expect(red.verdict).toBe("red");
      expect(red.cause).not.toBe("");
    }
  });

  it("names each failed stage and its reason, and no passed or warned stage", () => {
    const r = record({
      stages: [
        { name: "lint", status: "passed", seconds: 10, exit: 0 },
        { name: "audit", status: "warned", seconds: 1, exit: 1 },
        {
          name: "install smoke",
          status: "failed",
          seconds: 90,
          exit: 75,
          reason: "cause: network",
        },
        { name: "bun test", status: "failed", seconds: 80, exit: 1 },
      ],
      failed: ["install smoke", "bun test"],
      cases: ["a > b"],
    });
    const e = buildEntry(args({ exit: 1 }), recordLine(r), NOW);
    expect(e.verdict).toBe("red");
    expect(e.cause).toContain("install smoke");
    expect(e.cause).toContain("cause: network");
    expect(e.cause).toContain("bun test");
    expect(e.cause).not.toContain("lint");
    expect(e.cause).not.toContain("audit");
  });

  it("gives a no-summary run, a stopped run and a run-limit kill three different causes", () => {
    const interrupted = (signal: string) =>
      record({ interrupted: signal, failed: [] });
    const none = buildEntry(args({ exit: 1 }), "remote output\n", NOW);
    expect(none.ci).toBeNull();
    const sigint = buildEntry(
      args({ exit: 130 }),
      recordLine(interrupted("SIGINT")),
      NOW,
    );
    expect(sigint.cause).toContain("SIGINT");
    // The remote's 30m limit sends SIGTERM through `timeout`; its own line
    // follows the record.
    const limitLog = `${recordLine(interrupted("SIGTERM"))}\n✗ bun run ci passed the 30m limit\n`;
    const limit = buildEntry(args({ exit: 1 }), limitLog, NOW);
    const sigterm = buildEntry(
      args({ exit: 1 }),
      recordLine(interrupted("SIGTERM")),
      NOW,
    );
    expect(sigterm.cause).toContain("SIGTERM");
    const causes = [none.cause, sigint.cause, sigterm.cause, limit.cause];
    for (const cause of causes) expect(cause).not.toBe("");
    expect(new Set(causes).size).toBe(causes.length);
  });

  it("reads the record from the final attempt only", () => {
    const old = recordLine(record({ total: 1 }));
    const head = `→ try 1\n${old}\nssh: connection dropped\n`;
    const tail = "→ running it here\nremote output\n";
    const log = head + tail;
    const from = Buffer.byteLength(head);
    const e = buildEntry(args({ exit: 1, from }), log, NOW);
    expect(e.ci).toBeNull();
    // The same log read from 0 has the old try's record: the offset decides.
    expect(buildEntry(args({ exit: 1, from: 0 }), log, NOW).ci).toEqual(
      record({ total: 1 }),
    );
  });

  it("counts the offset in bytes, not characters", () => {
    // "✗" and "→" are 3 bytes each in UTF-8.
    const head = "✗→✗→ try 1 ✗\n";
    const r = record({ total: 7 });
    const log = `${head}${recordLine(r)}\n`;
    const e = buildEntry(args({ from: Buffer.byteLength(head) }), log, NOW);
    expect(e.ci).toEqual(r);
  });

  it("takes the last record line of the attempt, and only one at a line start", () => {
    const first = record({ total: 1 });
    const last = record({ total: 2 });
    const indented = record({ total: 3 });
    const log = [
      recordLine(first),
      recordLine(last),
      `  ${recordLine(indented)}`,
      `x ${recordLine(indented)}`,
      `${CI_RECORD_PREFIX}not json`,
      "",
    ].join("\n");
    const e = buildEntry(args(), log, NOW);
    expect(e.ci).toEqual(last);
  });
});

describe("appendEntry", () => {
  it("creates the file, and keeps the newest entry last", () => {
    const path = join(tempDir(), HISTORY_FILE);
    appendEntry(path, entry({ sha: "1".repeat(40) }), NOW);
    appendEntry(path, entry({ sha: "2".repeat(40) }), NOW);
    const shas = lines(path).map((l) => JSON.parse(l).sha);
    expect(shas).toEqual(["1".repeat(40), "2".repeat(40)]);
    expect(existsSync(`${path}.lock`)).toBe(false);
  });

  it("drops lines past KEEP_DAYS and lines that do not parse, and keeps a newer version's line", () => {
    const path = join(tempDir(), HISTORY_FILE);
    const old = entry({ sha: "o".repeat(40), ageDays: KEEP_DAYS + 1 });
    const kept = entry({ sha: "k".repeat(40), ageDays: KEEP_DAYS - 1 });
    const future = { ...entry({ sha: "f".repeat(40) }), v: 2, extra: 1 };
    writeFileSync(
      path,
      [
        JSON.stringify(old),
        JSON.stringify(kept),
        "{not json",
        JSON.stringify(future),
        "",
      ].join("\n"),
    );
    appendEntry(path, entry({ sha: "n".repeat(40), ageDays: 0 }), NOW);
    const out = lines(path).map((l) => JSON.parse(l));
    expect(out.map((e) => e.sha)).toEqual([
      "k".repeat(40),
      "f".repeat(40),
      "n".repeat(40),
    ]);
    expect(out[1]).toEqual(future);
  });

  it("appends without pruning when a live writer holds the lock", () => {
    const path = join(tempDir(), HISTORY_FILE);
    const old = entry({ sha: "o".repeat(40), ageDays: KEEP_DAYS + 1 });
    writeFileSync(path, `${JSON.stringify(old)}\n`);
    mkdirSync(`${path}.lock`);
    appendEntry(path, entry({ sha: "n".repeat(40) }), Date.now(), 300);
    expect(lines(path).map((l) => JSON.parse(l).sha)).toEqual([
      "o".repeat(40),
      "n".repeat(40),
    ]);
    // The lock is the other writer's: it stays.
    expect(existsSync(`${path}.lock`)).toBe(true);
  });

  it("breaks a dead writer's lock, then prunes", () => {
    const path = join(tempDir(), HISTORY_FILE);
    const now = Date.now();
    const old = entry({ sha: "o".repeat(40) });
    old.start = new Date(now - (KEEP_DAYS + 1) * DAY_MS).toISOString();
    writeFileSync(path, `${JSON.stringify(old)}\n`);
    const lock = `${path}.lock`;
    mkdirSync(lock);
    const stale = (now - STALE_LOCK_MS - 5_000) / 1000;
    utimesSync(lock, stale, stale);
    const fresh = entry({ sha: "n".repeat(40) });
    fresh.start = new Date(now).toISOString();
    appendEntry(path, fresh, now, 2_000);
    expect(lines(path).map((l) => JSON.parse(l).sha)).toEqual(["n".repeat(40)]);
    expect(existsSync(lock)).toBe(false);
  });

  it("keeps every line when writers append at once", async () => {
    const path = join(tempDir(), HISTORY_FILE);
    // Enough lines that each rewrite takes a moment.
    const seed = Array.from({ length: 2000 }, (_, i) =>
      JSON.stringify(entry({ sha: `s${i}`.padEnd(40, "0") })),
    );
    writeFileSync(path, `${seed.join("\n")}\n`);
    const writers = 8;
    const go = join(tempDir(), "go");
    const runs = Array.from({ length: writers }, (_, i) => {
      const e = JSON.stringify(entry({ sha: `w${i}`.padEnd(40, "0") }));
      const source = `
        import { existsSync } from "fs";
        import { appendEntry } from ${JSON.stringify(MODULE)};
        while (!existsSync(${JSON.stringify(go)})) await Bun.sleep(2);
        appendEntry(${JSON.stringify(path)}, ${e}, ${NOW}, 4_000);
      `;
      const child = spawn(process.execPath, ["-e", source], {
        stdio: ["ignore", "ignore", "inherit"],
      });
      return new Promise<number | null>((resolve) =>
        child.on("close", (code) => resolve(code)),
      );
    });
    await Bun.sleep(300);
    writeFileSync(go, "");
    expect(await Promise.all(runs)).toEqual(Array(writers).fill(0));
    const shas = lines(path).map((l) => JSON.parse(l).sha as string);
    expect(shas.length).toBe(seed.length + writers);
    for (let i = 0; i < writers; i++)
      expect(shas).toContain(`w${i}`.padEnd(40, "0"));
  }, 15_000);
});

describe("readEntries", () => {
  it("reads a missing file as no runs", () => {
    expect(readEntries(join(tempDir(), HISTORY_FILE))).toEqual([]);
  });
});

describe("report", () => {
  it("gives the median and p90 of the wall and of the CI total", () => {
    const entries = Array.from({ length: 11 }, (_, i) =>
      entry({ wall: i + 1, ci: record({ total: (i + 1) * 10 }) }),
    );
    // A run with no record counts in the wall, not in the CI total.
    entries.push(entry({ wall: 6, ci: null, verdict: "red", exit: 1 }));
    const r = report(entries, 7, NOW);
    expect(r.runs).toBe(12);
    expect(r.wall).toEqual({ median: 6, p90: 10 });
    expect(r.ciTotal).toEqual({ median: 60, p90: 100 });
  });

  it("counts only the runs inside the window", () => {
    const r = report(
      [
        entry({ ageDays: 1 }),
        entry({ ageDays: 6.9, verdict: "red", exit: 1, cause: "lint" }),
        entry({ ageDays: 7.1, verdict: "red", exit: 1, cause: "lint" }),
        entry({ ageDays: 30, verdict: "red", exit: 1, cause: "lint" }),
      ],
      7,
      NOW,
    );
    expect(r.runs).toBe(2);
    expect(r.red).toBe(1);
    expect(r.redRate).toBeCloseTo(0.5);
  });

  it("gives an empty window no medians and a zero red rate", () => {
    const r = report([], 7, NOW);
    expect(r.runs).toBe(0);
    expect(r.wall).toBeNull();
    expect(r.ciTotal).toBeNull();
    expect(r.red).toBe(0);
    expect(r.redRate).toBe(0);
    expect(r.flakes).toBe(0);
  });

  it("counts a red as a flake only when a later exact run of the same sha passed", () => {
    const red = (sha: string, ageDays: number, exact = true) =>
      entry({ sha, ageDays, exact, verdict: "red", exit: 1, cause: "x" });
    const green = (sha: string, ageDays: number, exact = true) =>
      entry({ sha, ageDays, exact });
    const A = "a".repeat(40);
    const B = "b".repeat(40);
    const C = "c".repeat(40);
    const D = "d".repeat(40);
    const r = report(
      [
        // A: red, then green on the same commit: one flake.
        red(A, 3),
        green(A, 2),
        // B: red, then a green from a dirty tree: not the commit.
        red(B, 3),
        green(B, 2, false),
        // C: red from a dirty tree, then a green on the commit.
        red(C, 3, false),
        green(C, 2),
        // D: red and never green.
        red(D, 3),
      ],
      7,
      NOW,
    );
    expect(r.red).toBe(4);
    expect(r.flakes).toBe(1);
  });

  it("counts the exact reds whose commit landed, only when asked", () => {
    const A = "a".repeat(40);
    const B = "b".repeat(40);
    const entries = [
      entry({ sha: A, verdict: "red", exit: 1, cause: "x" }),
      entry({ sha: A, verdict: "red", exit: 1, cause: "x", exact: false }),
      entry({ sha: B, verdict: "red", exit: 1, cause: "x" }),
      entry({ sha: B }),
    ];
    expect(report(entries, 7, NOW).landed).toBeUndefined();
    const landed = new Set([A, B]);
    expect(report(entries, 7, NOW, (sha) => landed.has(sha)).landed).toBe(2);
    expect(report(entries, 7, NOW, (sha) => sha === A).landed).toBe(1);
  });

  it("gives each stage's median seconds over the runs that ran it, and counts red causes", () => {
    const stages = (lint: number, test: number | "skipped") =>
      record({
        stages: [
          { name: "lint", status: "passed", seconds: lint, exit: 0 },
          test === "skipped"
            ? { name: "bun test", status: "skipped", seconds: 0 }
            : { name: "bun test", status: "failed", seconds: test, exit: 1 },
        ],
      });
    const r = report(
      [
        entry({ ci: stages(10, 100) }),
        entry({ ci: stages(20, 200) }),
        entry({ ci: stages(30, "skipped") }),
        entry({ ci: stages(40, "skipped") }),
        entry({ ci: stages(50, 300) }),
        entry({ verdict: "red", exit: 1, cause: "bun test", ci: null }),
        entry({ verdict: "red", exit: 1, cause: "bun test", ci: null }),
        entry({ verdict: "red", exit: 1, cause: "lint", ci: null }),
      ],
      7,
      NOW,
    );
    expect(r.stageMedians.lint).toBe(30);
    expect(r.stageMedians["bun test"]).toBe(200);
    expect(r.causes).toEqual({ "bun test": 2, lint: 1 });
  });
});

describe("historyPath", () => {
  it("is one file in the git common dir, shared by every worktree of the clone", () => {
    const dir = tempDir();
    const repo = join(dir, "repo");
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")),
    );
    const git = (cwd: string, ...a: string[]) => {
      const r = spawnSync("git", a, { cwd, env, encoding: "utf8" });
      if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
      return r.stdout.trim();
    };
    git(dir, "init", "-q", "-b", "main", repo);
    git(
      repo,
      "-c",
      "user.email=p@p",
      "-c",
      "user.name=P",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "one",
    );
    const tree = join(dir, "tree");
    git(repo, "worktree", "add", "-q", tree);
    const main = join(repo, ".git", HISTORY_FILE);
    expect(historyPath(repo)).toBe(main);
    expect(historyPath(join(tree))).toBe(main);
  });
});

describe("the command line", () => {
  it("appends one line from its flags, with each --retry in order", async () => {
    const dir = tempDir();
    const file = join(dir, HISTORY_FILE);
    const log = join(dir, "run.log");
    const head = "→ try 1\n";
    const r = record({ total: 42 });
    writeFileSync(log, `${head}${recordLine(r)}\n`);
    const start = Math.floor(Date.now() / 1000) - 30;
    const code = await main([
      "append",
      "--sha",
      "b".repeat(40),
      "--entry",
      "pre-push",
      "--host",
      "here",
      "--start",
      String(start),
      "--exit",
      "1",
      "--log",
      log,
      "--from",
      String(Buffer.byteLength(head)),
      "--exact",
      "0",
      "--retry",
      "ssh exit 255",
      "--retry",
      "the push failed",
      "--file",
      file,
    ]);
    expect(code).toBe(0);
    const [only, ...rest] = lines(file);
    expect(rest).toEqual([]);
    const e = JSON.parse(only!) as HistoryEntry;
    expect(e.sha).toBe("b".repeat(40));
    expect(e.entry).toBe("pre-push");
    expect(e.host).toBe("here");
    expect(e.start).toBe(new Date(start * 1000).toISOString());
    expect(e.wall).toBeGreaterThanOrEqual(29);
    expect(e.wall).toBeLessThan(120);
    expect(e.exit).toBe(1);
    expect(e.verdict).toBe("red");
    expect(e.exact).toBe(false);
    expect(e.retries).toEqual(["ssh exit 255", "the push failed"]);
    expect(e.ci).toEqual(r);
  });

  it("reports on the file it is given and exits 0", async () => {
    const file = join(tempDir(), HISTORY_FILE);
    writeFileSync(file, `${JSON.stringify(entry())}\n`);
    expect(await main(["report", "--days", "7", "--file", file])).toBe(0);
  });
});
