// The graded retention curve: a transcript that is old enough to delete still
// leaves one representative per period behind, so history thins instead of
// ending at one age. These tests pin the period function and the planner
// invariant it exists for: no two kept transcripts share a period.

import { describe, it, expect, afterEach } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { removeStateDir } from "./test-support/temp-state.ts";
import {
  planPrune,
  curveBucketKey,
  type PruneDeps,
  type PrunePolicy,
} from "./storage-prune.ts";
import {
  DEFAULT_LOG_RETENTION,
  loadLogRetentionSettings,
  logRetentionSettingsShapeError,
  saveLogRetentionSettings,
} from "./storage-retention.ts";

const dirs: string[] = [];
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "isomux-curve-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  while (dirs.length > 0) removeStateDir(dirs.pop()!);
});

const NOW = 1_800_000_000_000;
const DAY_MS = 24 * 60 * 60 * 1000;

function writeAged(path: string, content: string, ageDays: number) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
  const seconds = (NOW - ageDays * DAY_MS) / 1000;
  utimesSync(path, seconds, seconds);
}

function deps(logsDir: string): PruneDeps {
  return {
    logsDir,
    tokenLogsDir: join(logsDir, "..", "token-logs"),
    terminalRecordingsDir: join(logsDir, "..", "terminal-recordings"),
    liveTerminalRecordingIds: new Set<string>(),
    now: NOW,
    activeSessionIds: new Set<string>(),
    killedAgentIds: new Set<string>(),
    loadSessionsMap: () => ({}),
    queuedAttachments: () => new Set<string>(),
  };
}

describe("curveBucketKey", () => {
  const S = 21;
  it("keeps everything fresh, then a week, a month, a quarter and a year", () => {
    expect(curveBucketKey(NOW - 1 * DAY_MS, S, NOW)).toBeNull();
    expect(curveBucketKey(NOW - 5 * DAY_MS, S, NOW)).toBeNull();
    expect(curveBucketKey(NOW - 10 * DAY_MS, S, NOW)).toMatch(/^w\d{4}-\d{2}$/);
    expect(curveBucketKey(NOW - 60 * DAY_MS, S, NOW)).toMatch(/^m\d{4}-\d{2}$/);
    expect(curveBucketKey(NOW - 200 * DAY_MS, S, NOW)).toMatch(/^q\d{4}-Q[1-4]$/);
    expect(curveBucketKey(NOW - 900 * DAY_MS, S, NOW)).toMatch(/^y\d{4}$/);
  });

  it("gives two files in the same week the same key", () => {
    const a = NOW - 10 * DAY_MS;
    const b = NOW - 11 * DAY_MS;
    expect(curveBucketKey(a, S, NOW)).toBe(curveBucketKey(b, S, NOW));
  });

  it("follows the stability constant: a smaller S forgets sooner", () => {
    expect(curveBucketKey(NOW - 10 * DAY_MS, 60, NOW)).toBeNull();
    expect(curveBucketKey(NOW - 10 * DAY_MS, 21, NOW)).not.toBeNull();
  });
});

describe("planPrune with a curve", () => {
  // Twelve sessions for one agent, spread from 40 to 500 days old. Under a
  // flat policy every one of them is a candidate; under the curve only the
  // non-representatives are.
  function agedSessions(): string {
    const logs = join(tempDir(), "logs");
    const ages = [40, 45, 50, 70, 100, 130, 160, 200, 260, 320, 400, 500];
    ages.forEach((age, i) =>
      writeAged(
        join(logs, "agent-a", `s${String(i).padStart(2, "0")}.jsonl`),
        "x".repeat(10),
        age,
      ),
    );
    return logs;
  }

  const policy = (curve?: { stabilityDays: number }): PrunePolicy => ({
    olderThanDays: 30,
    keepPerAgent: 0,
    ...(curve ? { curve } : {}),
  });

  it("spares one transcript per period and prunes the rest", () => {
    const logs = agedSessions();
    const flat = planPrune("transcripts", policy(), deps(logs));
    const curved = planPrune(
      "transcripts",
      policy({ stabilityDays: 21 }),
      deps(logs),
    );
    expect(flat.candidates.length).toBe(12);
    expect(curved.candidates.length).toBeGreaterThan(0);
    expect(curved.candidates.length).toBeLessThan(flat.candidates.length);
    const representatives = curved.skipped.find(
      (s) => s.reason === "curve-representative",
    );
    expect(representatives?.count ?? 0).toBeGreaterThan(0);
  });

  it("never keeps two representatives from the same period", () => {
    const logs = agedSessions();
    const curved = planPrune(
      "transcripts",
      policy({ stabilityDays: 21 }),
      deps(logs),
    );
    // Every survivor is either a representative, or spared by an earlier rule.
    const kept = curved.skipped
      .filter((s) => s.reason === "curve-representative")
      .reduce((n, s) => n + s.count, 0);
    const keys = new Set<string>();
    for (const age of [40, 45, 50, 70, 100, 130, 160, 200, 260, 320, 400, 500]) {
      const key = curveBucketKey(NOW - age * DAY_MS, 21, NOW);
      if (key) keys.add(key);
    }
    // Representatives are at most one per distinct period, and at least one.
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThanOrEqual(keys.size);
  });

  it("an age floor still wins: nothing younger than olderThanDays fades", () => {
    const logs = join(tempDir(), "logs");
    writeAged(join(logs, "agent-a", "young.jsonl"), "y".repeat(10), 3);
    // Two in the same period: the newest is the representative, the other fades.
    writeAged(join(logs, "agent-a", "older.jsonl"), "a".repeat(10), 60);
    writeAged(join(logs, "agent-a", "oldest.jsonl"), "o".repeat(10), 61);
    const plan = planPrune(
      "transcripts",
      { olderThanDays: 30, keepPerAgent: 0, curve: { stabilityDays: 21 } },
      deps(logs),
    );
    expect(plan.candidates.map((c) => c.sessionId)).toEqual(["oldest"]);
    const young = plan.skipped.find((s) => s.reason === "too-recent");
    expect(young?.count ?? 0).toBe(1);
  });
});

describe("retention settings carry the curve", () => {
  it("defaults to flat so no office changes behaviour on upgrade", () => {
    expect(DEFAULT_LOG_RETENTION.retention).toBe("flat");
    expect(DEFAULT_LOG_RETENTION.stabilityDays).toBe(21);
    expect(loadLogRetentionSettings().retention).toBe("flat");
  });

  it("refuses an unknown mode and an out-of-range stability", () => {
    expect(logRetentionSettingsShapeError({ retention: "shrinking" })).not.toBe(
      null,
    );
    expect(logRetentionSettingsShapeError({ stabilityDays: 0 })).not.toBeNull();
    expect(
      logRetentionSettingsShapeError({ stabilityDays: 366 }),
    ).not.toBeNull();
    expect(
      logRetentionSettingsShapeError({
        retention: "ebbinghaus",
        stabilityDays: 21,
      }),
    ).toBeNull();
  });

  it("round-trips through save and load", () => {
    saveLogRetentionSettings({
      retention: "ebbinghaus",
      stabilityDays: 14,
      deleteAfterDays: 30,
    });
    const settings = loadLogRetentionSettings();
    expect(settings.retention).toBe("ebbinghaus");
    expect(settings.stabilityDays).toBe(14);
    expect(settings.deleteAfterDays).toBe(30);
  });
});
