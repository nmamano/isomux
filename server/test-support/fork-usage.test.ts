// Phase 1.4a - Conversation branching: fork-chain assembly + usage accounting.
//
// Freezes the OBSERVABLE behavior of fork-chain log assembly and per-session
// usage accounting before Phase 3 touches the orchestrator/transport.
//
// Two seams, documented per block:
//   B1 (pure helpers) - direct-call against the preload's temp STATE_ROOT
//      (persistence.test.ts idiom: beforeEach wipes STATE_ROOT, seed sessions.json
//      + .jsonl via the real persist/append API, call, assert). Covers
//      loadLogWithAncestors, accumulate/roll, and the usage rule (one table of
//      entries read by both the agent report and the cron lifetime).
//   B2 (orchestrated wiring) - the DI manager seam (createAgentManager +
//      FakeBackend + event sink, per agent-manager.di.test.ts). Drives ONE
//      orchestrator event and reads sessions.json + the captured events. No WS
//      boundary needed here, so this is lighter and more deterministic than the
//      harness. Covers turn_completed -> accumulate, resume -> roll usage +
//      replay ancestors, and editMessage -> a fork whose usage adds to lifetime.
//
// Zero LLM calls.

import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { STATE_ROOT } from "../config.ts";
import { removeStateDir } from "./temp-state.ts";
import {
  appendLog,
  loadLog,
  loadLogWithAncestors,
  loadSessionsMap,
  persistSessionFork,
  accumulateSessionUsage,
  rollSessionUsageOnResume,
  setRestoredResumeCost,
  type PersistedUsage,
  type RestoredCostUSD,
} from "../persistence.ts";
import {
  accumulateRunSessionUsage,
  loadRunSessionsMap,
  rollRunSessionUsageOnResume,
  setRunRestoredResumeCost,
} from "../cronjob-persistence.ts";
import { readAgentUsage } from "../usage-report.ts";
import { sessionUsageTotal } from "../session-usage.ts";
import {
  noteOfficeCall,
  runOfficeCallKey,
  type SplitDelta,
  type SplitWrite,
  type TurnStarter,
} from "../usage-split.ts";
import { createCronjobManager } from "../cronjob-manager.ts";
import { makeFakeCronPersistence } from "./fake-cron-persistence.ts";
import { createAgentManager } from "../agent-manager.ts";
import { OfficeState } from "../../shared/office-state.ts";
import { claudeProjectDir } from "../cwd-utils.ts";
import {
  clearTestManagedOfficeEnv,
  setTestManagedOfficeEnv,
} from "./managed-office-env.ts";
import { FakeBackend } from "./fake-backend.ts";
import type {
  BackendSession,
  CreateSessionOptions,
} from "../backends/types.ts";
import type { EventHandler } from "../internal-types.ts";
import type { CronjobRun, LogEntry, RoomWire } from "../../shared/types.ts";
import { requireSafeId } from "../safe-id.ts";

beforeEach(() => {
  removeStateDir(STATE_ROOT);
  mkdirSync(STATE_ROOT, { recursive: true });
});

// B2 managers are tracked here so their parked FakeSession consumers are closed
// after every test even if an assertion throws mid-test (throw-safe cleanup,
// vs a success-path-only inline close).
const activeFakes: FakeBackend[] = [];

afterEach(() => {
  for (const f of activeFakes) f.sessions.forEach((s) => s.close());
  activeFakes.length = 0;
  // The B2 resume/edit tests register a temp office env file (pointing
  // CLAUDE_CONFIG_DIR at a temp dir so the orchestrator's explicit-resume
  // preflight finds the seeded provider file). Reset the env-loader
  // process-global after each test so it cannot leak into other tests; harness
  // tests re-register their own provider on boot.
  clearTestManagedOfficeEnv();
});

let ts = 0;
function le(
  agentId: string,
  id: string,
  kind: LogEntry["kind"],
  content = "",
): LogEntry {
  return { id, agentId, timestamp: ++ts, kind, content };
}

function usage(
  inputTokens: number,
  outputTokens: number,
  cacheReadInputTokens: number,
  cacheCreationInputTokens: number,
  costUSD: number,
): PersistedUsage {
  return {
    inputTokens,
    outputTokens,
    cacheReadInputTokens,
    cacheCreationInputTokens,
    costUSD,
  };
}

// Write sessions.json directly (bypassing persistSessionFork) to seed shapes the
// public persist API can't produce - e.g. a fork link with NO forkMessageId.
function seedSessionsMapRaw(
  agentId: string,
  map: Record<string, unknown>,
): void {
  const dir = join(STATE_ROOT, "logs", agentId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "sessions.json"), JSON.stringify(map));
}

// ===========================================================================
// B1 - fork-chain assembly (loadLogWithAncestors), direct-call seam
// ===========================================================================

describe("B1 loadLogWithAncestors (Phase 1.4a)", () => {
  const A = "agent-fork";

  it("returns all entries for a session with no fork ancestry", () => {
    appendLog(A, "s1", le(A, "e1", "user_message", "one"));
    appendLog(A, "s1", le(A, "e2", "text", "two"));
    const out = loadLogWithAncestors(A, "s1");
    expect(out.map((e) => e.id)).toEqual(["e1", "e2"]);
  });

  it("cuts the immediate parent at the fork point and appends the child's own entries", () => {
    // parent: p1, p2 (fork point), p3 (continued in parent after the fork)
    appendLog(A, "parent", le(A, "p1", "user_message"));
    appendLog(A, "parent", le(A, "p2", "user_message"));
    appendLog(A, "parent", le(A, "p3", "text"));
    appendLog(A, "child", le(A, "c1", "user_message"));
    appendLog(A, "child", le(A, "c2", "text"));
    persistSessionFork(A, "child", "parent", "p2", null, "/tmp");

    // Ancestor prefix is taken UP TO (excluding) the fork point p2: p1 only,
    // never p2/p3; then the child's own entries.
    expect(loadLogWithAncestors(A, "child").map((e) => e.id)).toEqual([
      "p1",
      "c1",
      "c2",
    ]);
  });

  it("cuts at every level of a multi-ancestor chain (oldest-first)", () => {
    appendLog(A, "gp", le(A, "g1", "user_message"));
    appendLog(A, "gp", le(A, "g2", "user_message")); // fork point for parent
    appendLog(A, "gp", le(A, "g3", "text"));
    appendLog(A, "parent", le(A, "p1", "user_message"));
    appendLog(A, "parent", le(A, "p2", "user_message")); // fork point for child
    appendLog(A, "parent", le(A, "p3", "text"));
    appendLog(A, "child", le(A, "c1", "text"));
    persistSessionFork(A, "parent", "gp", "g2", null, "/tmp");
    persistSessionFork(A, "child", "parent", "p2", null, "/tmp");

    expect(loadLogWithAncestors(A, "child").map((e) => e.id)).toEqual([
      "g1",
      "p1",
      "c1",
    ]);
  });

  it("terminates (no infinite loop) on a forkedFrom cycle and still yields the leaf's own entries", () => {
    appendLog(A, "sa", le(A, "a1", "text"));
    appendLog(A, "sb", le(A, "b1", "text"));
    persistSessionFork(A, "sa", "sb", "b1", null, "/tmp");
    persistSessionFork(A, "sb", "sa", "a1", null, "/tmp");
    const out = loadLogWithAncestors(A, "sa");
    // Finite + deterministic; the leaf's own entry is present. We do not overfit
    // the exact ancestor-dedup order under a cycle (not a real-world shape).
    expect(Array.isArray(out)).toBe(true);
    expect(out.some((e) => e.id === "a1")).toBe(true);
  });

  it("takes the ENTIRE ancestor prefix when the fork link has no forkMessageId", () => {
    appendLog(A, "parent", le(A, "p1", "user_message"));
    appendLog(A, "parent", le(A, "p2", "text"));
    appendLog(A, "child", le(A, "c1", "text"));
    // Fork link with forkMessageId ABSENT (legacy/edge shape). The cutoff loop
    // breaks only on a matching entry id, so an undefined cutoff matches nothing
    // and the whole parent prefix is taken.
    seedSessionsMapRaw(A, {
      child: { forkedFrom: "parent", topic: null, lastModified: 0 },
    });
    expect(loadLogWithAncestors(A, "child").map((e) => e.id)).toEqual([
      "p1",
      "p2",
      "c1",
    ]);
  });
});

// ===========================================================================
// B1 - usage accounting math, direct-call seam
// ===========================================================================

// accumulateSessionUsage (tokens summed, cost overwritten in cumulative mode)
// is pinned through its real caller: "OpenCode turn-cost consumer" below.

describe("B1 rollSessionUsageOnResume (Phase 1.4a)", () => {
  const A = "agent-roll";

  it("sums into an existing priorRunsUsage across multiple resumes", () => {
    accumulateSessionUsage(
      A,
      "s",
      {
        inputTokens: 10,
        outputTokens: 5,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
      },
      1.0,
    );
    rollSessionUsageOnResume(A, "s"); // prior = run1
    accumulateSessionUsage(
      A,
      "s",
      {
        inputTokens: 4,
        outputTokens: 3,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
      },
      2.0,
    );
    rollSessionUsageOnResume(A, "s"); // prior = run1 + run2
    const m = loadSessionsMap(A)["s"];
    expect(m.usage).toBeUndefined();
    expect(m.priorRunsUsage).toEqual(usage(14, 8, 0, 0, 3.0));
  });

  it("is a no-op when there is no current-run usage", () => {
    rollSessionUsageOnResume(A, "missing");
    expect(loadSessionsMap(A)["missing"]).toBeUndefined();
  });
});

// A resumed Claude process reports total_cost_usd counting on from the cost
// it restored, not from zero. The roll gets that cost (a number read from
// the transcript, "last-reported" when it cannot be read) and the base is the
// lower of it and the last total the previous run reported. The agent ledger
// and its cron-run mirror keep the same accounting: each case runs on both.
const tok = {
  inputTokens: 1,
  outputTokens: 1,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
};
const LEDGERS = [
  {
    name: "agent",
    acc: (sid: string, cost: number, tokens = tok) =>
      accumulateSessionUsage("agent-base", sid, tokens, cost),
    roll: (sid: string, restored: RestoredCostUSD) =>
      rollSessionUsageOnResume("agent-base", sid, restored),
    refine: (sid: string, restored: number) =>
      setRestoredResumeCost("agent-base", sid, restored),
    entry: (sid: string) => loadSessionsMap("agent-base")[sid],
  },
  {
    name: "cron run",
    acc: (sid: string, cost: number, tokens = tok) =>
      accumulateRunSessionUsage("job-base", "run-base", sid, tokens, cost),
    roll: (sid: string, restored: RestoredCostUSD) =>
      rollRunSessionUsageOnResume("job-base", "run-base", sid, restored),
    refine: (sid: string, restored: number) =>
      setRunRestoredResumeCost("job-base", "run-base", sid, restored),
    entry: (sid: string) => loadRunSessionsMap("job-base", "run-base")[sid],
  },
];

for (const L of LEDGERS) {
  describe(`B1 resume cost base (${L.name} ledger)`, () => {
    const lifetimeCost = (sid: string) => {
      const m = L.entry(sid);
      return (m.priorRunsUsage?.costUSD ?? 0) + (m.usage?.costUSD ?? 0);
    };

    it("counts the restored total once over two resumes", () => {
      L.acc("r", 4);
      L.acc("r", 10); // run 1 ends at 10
      L.roll("r", 10); // the CLI restores 10
      L.acc("r", 12); // run 2 reports 10 + 2
      expect(L.entry("r").usage?.costUSD).toBe(2);
      expect(lifetimeCost("r")).toBe(12);
      L.roll("r", 12);
      L.acc("r", 15);
      expect(lifetimeCost("r")).toBe(15);
    });

    it("counts only new growth after a stale cost-state (killed run)", () => {
      L.acc("k", 33); // killed: its last cost-state was 27
      L.roll("k", 27);
      L.acc("k", 30); // run 2 reports 27 + 3
      expect(lifetimeCost("k")).toBe(36);
    });

    it("counts cost spent after the last report once, also with no turn between", () => {
      L.acc("u", 10); // run 1 reports 10, then spends 0.5 more
      L.roll("u", 10.5);
      L.acc("u", 12); // run 2 reports 10.5 + 1.5
      expect(lifetimeCost("u")).toBe(12);
      L.roll("u", 12.25); // run 2 spends 0.25 more and ends
      L.roll("u", 12.25); // run 3 ends before any turn
      L.acc("u", 13.25); // run 4 reports 12.25 + 1
      expect(lifetimeCost("u")).toBe(13.25);
    });

    it("re-anchors when a resumed run reports below its recorded base", () => {
      L.acc("a", 31);
      L.roll("a", 31);
      L.acc("a", 8); // the CLI counted on from 7.5
      expect(L.entry("a").usage?.costUSD).toBe(0);
      L.acc("a", 9);
      expect(L.entry("a").usage?.costUSD).toBe(1);
      expect(lifetimeCost("a")).toBe(32);
    });

    it("takes the last reported total when the restored cost is unknown", () => {
      L.acc("l", 4);
      L.acc("l", 10); // run 1 ends at 10
      L.roll("l", "last-reported");
      L.acc("l", 12); // run 2 reports 10 + 2
      expect(lifetimeCost("l")).toBe(12);
      L.roll("l", "last-reported");
      L.roll("l", "last-reported"); // run 3 ends before any turn
      L.acc("l", 15); // run 4 reports 12 + 3
      expect(lifetimeCost("l")).toBe(15);
    });

    // Task a68f2849: the roll records the last report ("last-reported"), and
    // the cost the CLI restores is read after it, on the agent's host, before
    // the run's first report. The task's own case: a run reports 1 and is
    // killed before its cost-state (0); the CLI counts on from 0.
    // MUTANT: the refine does nothing (run 2 counts 0: the re-anchor).
    it("counts the spend after a kill once the restored cost is read after the roll", () => {
      L.acc("f", 1);
      L.roll("f", "last-reported");
      L.refine("f", 0);
      L.acc("f", 1); // run 2 reports 0 + 1
      expect(L.entry("f").usage?.costUSD).toBe(1);
      expect(lifetimeCost("f")).toBe(2);
    });

    // MUTANT: the refine takes the restored cost as the base without the
    // lower of it and the last report (run 2 counts 0 of its 2).
    it("never raises the base above the last report", () => {
      L.acc("h", 10);
      L.roll("h", "last-reported");
      L.refine("h", 15);
      L.acc("h", 12); // run 2 reports 10 + 2
      expect(lifetimeCost("h")).toBe(12);
    });

    // A refine that comes after the run's first report (it cannot through
    // the spawn's order) changes nothing: the report already counted from
    // the recorded base.
    // MUTANT: the refine ignores the run's usage (base 0: run 2 counts 13).
    it("keeps the base once the run has reported", () => {
      L.acc("r", 10);
      L.roll("r", "last-reported");
      L.acc("r", 12);
      L.refine("r", 0);
      expect(L.entry("r").usage?.costUSD).toBe(2);
      L.acc("r", 13);
      expect(L.entry("r").usage?.costUSD).toBe(3);
      expect(lifetimeCost("r")).toBe(13);
    });

    // The roll keeps a run's all-zero usage in place (nothing to roll), so
    // "no usage yet" must include it.
    // MUTANT: the refine skips any entry whose usage is set (base stays 5,
    // run 3's report re-anchors and counts 0).
    it("refines after a run whose usage is all zero", () => {
      const none = { ...tok, inputTokens: 0, outputTokens: 0 };
      L.acc("z", 5);
      L.roll("z", "last-reported");
      L.acc("z", 5, none); // run 2 reports 5 + 0, no tokens
      expect(L.entry("z").usage).toEqual(usage(0, 0, 0, 0, 0));
      L.roll("z", "last-reported");
      L.refine("z", 2); // the CLI counts on from 2
      L.acc("z", 3); // run 3 reports 2 + 1
      expect(L.entry("z").usage?.costUSD).toBe(1);
      expect(lifetimeCost("z")).toBe(6);
    });

    it("creates no entry for a session it does not know", () => {
      L.refine("unknown", 1);
      expect(L.entry("unknown")).toBeUndefined();
    });

    it("counts only new growth on an entry an earlier version kept", () => {
      // The old roll: no base, so run 2 stored its raw total (5 restored + 5).
      L.acc("g", 5);
      L.roll("g", null);
      L.acc("g", 10);
      expect(lifetimeCost("g")).toBe(15);
      L.roll("g", "last-reported");
      L.acc("g", 13); // run 3 reports 10 + 3
      expect(lifetimeCost("g")).toBe(18);
    });
  });
}

// The usage split (task fd6aaeff) rides the same ledger write: the turn's
// starter takes exactly what the write adds to the entry's total (tokens, and
// the cost the entry gained), a deduped write adds nothing, and a resume
// moves nothing. So for an entry whose every write carried a split, the
// starters sum to priorRunsUsage + usage. The counters add; the context is
// replaced by the last write's.
const SPLIT_LEDGERS = [
  {
    name: "agent",
    acc: (
      sid: string,
      tokens: Omit<PersistedUsage, "costUSD">,
      cost: number,
      split: SplitWrite,
      accounting?: { costMode?: "turn"; usageId?: string },
    ) =>
      accumulateSessionUsage(
        "agent-split",
        sid,
        tokens,
        cost,
        accounting,
        split,
      ),
    roll: (sid: string, restored: RestoredCostUSD) =>
      rollSessionUsageOnResume("agent-split", sid, restored),
    entry: (sid: string) => loadSessionsMap("agent-split")[sid],
  },
  {
    name: "cron run",
    acc: (
      sid: string,
      tokens: Omit<PersistedUsage, "costUSD">,
      cost: number,
      split: SplitWrite,
      accounting?: { costMode?: "turn"; usageId?: string },
    ) =>
      accumulateRunSessionUsage(
        "job-split",
        "run-split",
        sid,
        tokens,
        cost,
        accounting,
        split,
      ),
    roll: (sid: string, restored: RestoredCostUSD) =>
      rollRunSessionUsageOnResume("job-split", "run-split", sid, restored),
    entry: (sid: string) => loadRunSessionsMap("job-split", "run-split")[sid],
  },
];

function splitDelta(n: number): SplitDelta {
  return {
    officeCalls: n,
    agentMessageCalls: 1,
    office: { in: 10 * n, out: 2 * n },
    agentMessages: { in: 4 * n, out: n },
    context: { officeChars: 100 * n, messageChars: 10 * n },
  };
}
const write = (starter: TurnStarter, n: number): SplitWrite => ({
  starter,
  delta: splitDelta(n),
});
function tokens(input: number, out: number, read: number, created: number) {
  return {
    inputTokens: input,
    outputTokens: out,
    cacheReadInputTokens: read,
    cacheCreationInputTokens: created,
  };
}

for (const L of SPLIT_LEDGERS) {
  describe(`B1 usage split (${L.name} ledger)`, () => {
    // Σ startedBy equals the entry's total, tokens and cost.
    function expectStartersMatchTotal(sid: string) {
      const entry = L.entry(sid);
      const split = entry.split;
      expect(split).toBeDefined();
      const sum = { in: 0, out: 0, costUSD: 0 };
      for (const s of Object.values(split!.startedBy)) {
        sum.in += s.in;
        sum.out += s.out;
        sum.costUSD += s.costUSD;
      }
      const total = sessionUsageTotal(entry);
      expect(sum.in).toBe(total.totalIn);
      expect(sum.out).toBe(total.totalOut);
      expect(sum.costUSD).toBeCloseTo(total.costUSD, 10);
    }

    it("gives each write's tokens and cost to its starter, across a resume and a re-anchor", () => {
      expect(L.acc("s", tokens(100, 20, 300, 50), 1, write("member", 2))).toBe(
        true,
      );
      expect(L.entry("s").split!.startedBy.member).toEqual({
        in: 450,
        out: 20,
        costUSD: 1,
      });
      L.acc("s", tokens(10, 5, 60, 0), 1.5, write("agent", 3));
      const agent = L.entry("s").split!.startedBy.agent;
      expect(agent.in).toBe(70);
      expect(agent.out).toBe(5);
      expect(agent.costUSD).toBeCloseTo(0.5, 10);
      expectStartersMatchTotal("s");

      // A resume moves usage to priorRunsUsage; the split stays as it is.
      const before = L.entry("s").split;
      L.roll("s", 1.5);
      expect(L.entry("s").split).toEqual(before!);

      // Run 2 counts on from the restored 1.5: this turn cost 0.5.
      L.acc("s", tokens(1, 1, 0, 0), 2, write("schedule", 1));
      expect(L.entry("s").split!.startedBy.schedule.costUSD).toBeCloseTo(
        0.5,
        10,
      );
      // A report below the base re-anchors: the entry gains no cost, nor
      // does the starter.
      L.acc("s", tokens(2, 2, 0, 0), 1.9, write("office", 1));
      expect(L.entry("s").split!.startedBy.office).toEqual({
        in: 2,
        out: 2,
        costUSD: 0,
      });
      expectStartersMatchTotal("s");

      const split = L.entry("s").split!;
      expect(split.officeCalls).toBe(2 + 3 + 1 + 1);
      expect(split.agentMessageCalls).toBe(4);
      expect(split.office).toEqual({ in: 70, out: 14 });
      expect(split.agentMessages).toEqual({ in: 28, out: 7 });
      expect(split.context).toEqual(splitDelta(1).context);
    });

    it("adds nothing for a deduped turn report and says it wrote nothing", () => {
      const turn = { costMode: "turn" as const, usageId: "U1" };
      expect(
        L.acc("d", tokens(10, 1, 0, 0), 0.25, write("outside", 2), turn),
      ).toBe(true);
      const before = L.entry("d").split;
      expect(
        L.acc("d", tokens(10, 1, 0, 0), 0.25, write("member", 5), turn),
      ).toBe(false);
      expect(L.entry("d").split).toEqual(before!);
      expect(L.entry("d").split!.startedBy.outside).toEqual({
        in: 10,
        out: 1,
        costUSD: 0.25,
      });
      expectStartersMatchTotal("d");
    });

    it("lets a cumulative cost that went down take cost back from the starter", () => {
      // No resume base: a cumulative cost overwrites, so the entry lost 2.
      L.acc("n", tokens(1, 1, 0, 0), 5, write("member", 1));
      L.acc("n", tokens(1, 1, 0, 0), 3, write("agent", 1));
      expect(L.entry("n").split!.startedBy.agent.costUSD).toBeCloseTo(-2, 10);
      expectStartersMatchTotal("n");
    });
  });
}

// ===========================================================================
// The usage rule (server/session-usage.ts): each session entry holds only the
// turns that ran in it, counted from zero; a resume adds to the same entry
// (priorRunsUsage + usage) and a fork is a new entry. Lifetime is the sum of
// the session totals; nothing is subtracted. The agent report and the cron
// lifetime read the same entries and must give the same sums.
// ===========================================================================

describe("Usage rule: lifetime sums every session total", () => {
  // A resumed parent and a fork of it. The fork carries the forkBaseUsage an
  // earlier version wrote; the readers ignore it (fix forward, no rewrite).
  const ENTRIES = {
    parent: {
      topic: null,
      lastModified: 1,
      priorRunsUsage: usage(100, 40, 300, 20, 1.5),
      usage: usage(10, 5, 60, 4, 0.25),
    },
    fork: {
      topic: null,
      lastModified: 2,
      forkedFrom: "parent",
      forkMessageId: "p2",
      usage: usage(7, 3, 30, 2, 0.5),
      forkBaseUsage: usage(100, 40, 300, 20, 1.5),
    },
  };
  // parent 100+10 in, 300+60 read, 20+4 creation; fork 7 in, 30 read, 2 creation.
  const LIFETIME = {
    totalIn: 110 + 360 + 24 + (7 + 30 + 2),
    cacheRead: 390,
    cacheCreation: 26,
    totalOut: 48,
    costUSD: 2.25,
  };

  it("agent report: lifetime adds the fork to the resumed parent; the session is the fork alone", () => {
    seedSessionsMapRaw("agent-rule", ENTRIES);
    const { lifetime, session } = readAgentUsage("agent-rule", "fork");
    expect(lifetime).toEqual(LIFETIME);
    expect(session).toEqual({
      totalIn: 39,
      cacheRead: 30,
      cacheCreation: 2,
      totalOut: 3,
      costUSD: 0.5,
    });
  });

  it("cron lifetime: the same entries in a run give the same sums", () => {
    const mgr = createCronjobManager({
      resolveBackend: () => new FakeBackend(),
      resolveEnv: () => ({}),
      resolveEnvironmentKey: () => "test-environment",
      resolveEnvironmentRevision: () => "test-revision",
      resolveUser: () => undefined,
      persistence: {
        ...makeFakeCronPersistence(),
        loadRuns: (jobId) =>
          jobId === "job-rule" ? [{ id: "run-rule" } as CronjobRun] : [],
        loadRunSessionsMap: (jobId, runId) =>
          jobId === "job-rule" && runId === "run-rule"
            ? structuredClone(ENTRIES)
            : {},
      },
      clock: { now: () => 1 },
      scheduler: {
        setTimeout: (() => 0) as unknown as typeof setTimeout,
        clearTimeout: () => {},
        setInterval: (() => 0) as unknown as typeof setInterval,
        clearInterval: () => {},
      },
      renderMemoryForPrompt: () => null,
    });
    expect(mgr.readCronjobLifetimeUsage("job-rule")).toEqual(LIFETIME);
  });
});

// ===========================================================================
// B2 - orchestrated wiring (DI manager seam: createAgentManager + FakeBackend
//       + event sink). Drive one orchestrator event, read sessions.json + the
//       captured events. No WS boundary needed, so this is lighter/more
//       deterministic than the harness for usage/fork wiring.
// ===========================================================================

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(
  pred: () => boolean,
  timeoutMs = 2000,
  label = "condition",
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(10);
  }
}

function rooms(...ids: string[]): RoomWire[] {
  return ids.map((id, i) => ({
    id,
    name: id,
    prompt: null,
    canCloseWhenEmpty: i > 0,
  }));
}

function capture() {
  const events: Parameters<EventHandler>[0][] = [];
  const sink: EventHandler = (e) => events.push(e);
  return { events, sink };
}

function makeManager(fake: FakeBackend, sink: EventHandler) {
  const mgr = createAgentManager({
    resolveBackend: () => fake,
    officeState: new OfficeState({ rooms: rooms("room-a") }),
    initialRooms: [],
    eventSink: sink,
  });
  // Production wires this at boot (isomux-office.ts); the DI seam must too, or the first
  // turn throws "agent turn runner not configured". The deps are process-global, so
  // each manager (serial tests) rebinds it on construction.
  mgr.configureAgentTurnDeps();
  activeFakes.push(fake);
  return mgr;
}

// Loose accessor for captured domain events (the EventHandler param is a wide
// discriminated union; tests only read a few fields).
type AnyEvent = {
  type?: string;
  agentId?: string;
  entry?: { agentId?: string; id?: string; content?: string; kind?: string };
};

function claudeHome(): string {
  return join(STATE_ROOT, "claude-home");
}

// Point the agent env's CLAUDE_CONFIG_DIR at a temp dir via a temp office env
// file, so the orchestrator's resume/fork preflight checks the temp tree (never
// the real ~/.claude). buildEnvForUserId merges the office env file over
// process.env, so this reaches createSession's preflight.
function wireClaudeConfigDir(): void {
  setTestManagedOfficeEnv({ CLAUDE_CONFIG_DIR: claudeHome() });
}

// Satisfy the explicit-resume/fork preflight by touching the provider session
// file createSession checks (existence-only), under the temp CLAUDE_CONFIG_DIR.
function seedClaudeSession(cwd: string, sessionId: string): void {
  const dir = claudeProjectDir(cwd, { CLAUDE_CONFIG_DIR: claudeHome() });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${sessionId}.jsonl`), "");
}

function turnUsage(inputTokens: number, outputTokens: number) {
  return {
    inputTokens,
    outputTokens,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
  };
}

describe("OpenCode turn-cost consumer", () => {
  it("adds turn cost once, retains the last key on resume, and preserves cumulative mode", async () => {
    let event: { cost: number; costMode?: "turn"; usageId?: string } = {
      cost: 2,
      costMode: "turn",
      usageId: "A",
    };
    const fake = new FakeBackend({
      session: {
        onSend: (_t, _a, session) => {
          session.push({ kind: "assistant_text", text: "reply" });
          session.push({
            kind: "turn_completed",
            status: "completed",
            usage: turnUsage(10, 1),
            ...event,
          });
        },
      },
    });
    const { sink } = capture();
    const mgr = makeManager(fake, sink);
    const info = (await mgr.spawn(
      "Usage",
      STATE_ROOT,
      "default",
      undefined,
      undefined,
      "room-a",
    ))!;
    const send = async () => {
      await mgr.sendMessage(info.id, "next");
      const sid = fake.sessionForAgent(info.id)!.sessionId;
      return { sid, entry: loadSessionsMap(info.id)[sid] };
    };
    const first = await send();
    expect(first.entry.usage).toEqual(usage(10, 1, 0, 0, 2));
    expect((await send()).entry.usage).toEqual(usage(10, 1, 0, 0, 2));
    event = { cost: 3, costMode: "turn", usageId: "B" };
    expect((await send()).entry.usage).toEqual(usage(20, 2, 0, 0, 5));
    event = { cost: 2, costMode: "turn", usageId: "A" };
    // PM ruling: only the last key is retained; an older replay adds again.
    expect((await send()).entry.usage).toEqual(usage(30, 3, 0, 0, 7));
    rollSessionUsageOnResume(info.id, first.sid);
    const duplicate = await send();
    expect(duplicate.entry.priorRunsUsage).toEqual(usage(30, 3, 0, 0, 7));
    expect(duplicate.entry.usage).toBeUndefined();
    expect(duplicate.entry.lastAccountedUsageId).toBe("A");
    event = { cost: 11 };
    expect((await send()).entry.usage).toEqual(usage(10, 1, 0, 0, 11));
    event = { cost: 13 };
    expect((await send()).entry.usage).toEqual(usage(20, 2, 0, 0, 13));
    expect(readAgentUsage(info.id, first.sid).session.costUSD).toBe(20);
  });
});

describe("B2 resume -> roll usage + replay ancestors (Phase 1.4a)", () => {
  it("rolls usage into priorRunsUsage and emits clear_logs before the replayed log_entry stream", async () => {
    wireClaudeConfigDir();
    const fake = new FakeBackend({
      session: {
        onSend: (_t, _a, s) =>
          s.completeTurn({ text: "reply", usage: turnUsage(20, 8), cost: 1.1 }),
      },
    });
    const { events, sink } = capture();
    const mgr = makeManager(fake, sink);
    const info = (await mgr.spawn(
      "A",
      STATE_ROOT,
      "default",
      undefined,
      undefined,
      "room-a",
    ))!;
    // Lazy spawn: first message creates the session - capture its id after.
    await mgr.sendMessage(info.id, "hi");
    const sid = fake.sessionForAgent(info.id)!.sessionId;
    await waitUntil(
      () => !!loadSessionsMap(info.id)[sid]?.usage,
      2000,
      "usage persisted",
    );

    seedClaudeSession(info.cwd, sid);
    events.length = 0; // observe only resume's events

    await mgr.resume(info.id, requireSafeId(sid));
    await waitUntil(
      () => loadSessionsMap(info.id)[sid]?.usage === undefined,
      2000,
      "usage rolled",
    );

    // usage rolled into priorRunsUsage (so lifetime cost survives the SDK's
    // per-process counter reset).
    const m = loadSessionsMap(info.id)[sid];
    expect(m.priorRunsUsage).toEqual(usage(20, 8, 0, 0, 1.1));

    // The UI-facing replay: clear_logs precedes the replayed log_entry events.
    const evs = events as AnyEvent[];
    const clearIdx = evs.findIndex(
      (e) => e.type === "clear_logs" && e.agentId === info.id,
    );
    const logIdx = evs.findIndex(
      (e) => e.type === "log_entry" && e.entry?.agentId === info.id,
    );
    expect(clearIdx).toBeGreaterThanOrEqual(0);
    expect(logIdx).toBeGreaterThan(clearIdx);
  });
});

// Task a68f2849: the roll no longer reads the transcript. It records the last
// report, and the backend gives the cost the CLI restores through
// onRestoredCost, read on the agent's host after the resume step and before
// the CLI starts. This backend answers like the local Claude backend: inside
// resumeSession, before it returns.
class RestoringBackend extends FakeBackend {
  // What the next resumes restore, in order; none left: no call.
  restores: (number | null)[] = [];
  override resumeSession(
    sessionId: string,
    opts: CreateSessionOptions,
  ): BackendSession {
    if (this.restores.length > 0) opts.onRestoredCost?.(this.restores.shift()!);
    return super.resumeSession(sessionId, opts);
  }
}

describe("B2 a resumed Claude session counts on from the cost its backend restores", () => {
  // MUTANTS: the roll still reads the transcript (base 0 from the stale row:
  // run 2 counts 2); onRestoredCost not wired (base 1.5: run 2 counts 0.5);
  // null refines to 0 (run 3 counts 2.5); the callback of a replaced session
  // still refines (run 5 counts 1).
  it("refines the base from the backend's restored cost, keeps the last report on null, and ignores a replaced session", async () => {
    wireClaudeConfigDir();
    // Raw cumulative totals, as the CLI reports them.
    const costs = [1.5, 2, 2.5, 1, 1];
    const fake = new RestoringBackend({
      session: {
        onSend: (_t, _a, s) =>
          s.completeTurn({
            text: "reply",
            usage: turnUsage(1, 1),
            cost: costs.shift() ?? 0,
          }),
      },
    });
    const { sink } = capture();
    const mgr = makeManager(fake, sink);
    const info = (await mgr.spawn(
      "C",
      STATE_ROOT,
      "default",
      undefined,
      undefined,
      "room-a",
    ))!;
    expect(info.agentType).toBe("claude");
    const sid = () => fake.sessionForAgent(info.id)!.sessionId;
    const entry = () => loadSessionsMap(info.id)[sid()];
    const lifetimeCost = () =>
      (entry().priorRunsUsage?.costUSD ?? 0) + (entry().usage?.costUSD ?? 0);
    const turn = async (text: string, cost: number) => {
      await mgr.sendMessage(info.id, text);
      await waitUntil(
        () => entry()?.usage !== undefined,
        2000,
        `usage of ${cost}`,
      );
    };
    const resume = async () => {
      const id = sid();
      const count = fake.resumeSessionCount;
      await mgr.resume(info.id, requireSafeId(id));
      await waitUntil(
        () =>
          fake.resumeSessionCount === count + 1 &&
          loadSessionsMap(info.id)[id]?.usage === undefined,
        2000,
        "usage rolled",
      );
    };

    await turn("hi", 1.5);
    // A transcript the office can read, with a row the CLI will not restore
    // from: the roll must not take it.
    seedClaudeSession(info.cwd, sid());
    writeFileSync(
      join(
        claudeProjectDir(info.cwd, { CLAUDE_CONFIG_DIR: claudeHome() }),
        `${sid()}.jsonl`,
      ),
      JSON.stringify({
        type: "cost-state",
        sessionId: sid(),
        totalCostUSD: 0,
      }) + "\n",
    );
    // Run 1 was killed: the CLI restores 1.25, below its last report (1.5).
    fake.restores.push(1.25);
    await resume();
    await turn("again", 2); // 1.25 + 0.75
    expect(entry().usage?.costUSD).toBe(0.75);
    expect(lifetimeCost()).toBe(2.25);

    // The host could not read the transcript: the base is the last report.
    fake.restores.push(null);
    await resume();
    await turn("third", 2.5); // 2 + 0.5
    expect(entry().usage?.costUSD).toBe(0.5);
    expect(lifetimeCost()).toBe(2.75);

    // The task's case: killed before any cost-state of run 3 (the CLI
    // restores 0), and the next turn costs 1.
    fake.restores.push(0);
    await resume();
    await turn("fourth", 1);
    expect(entry().usage?.costUSD).toBe(1);
    expect(lifetimeCost()).toBe(3.75);

    // Two resumes in a row (the last report is 1): the first session's
    // answer comes after the second one replaced it, and must not count.
    await resume();
    const replaced = fake.lastSession!.opts.onRestoredCost;
    await resume();
    const current = fake.lastSession!.opts.onRestoredCost;
    expect([typeof replaced, typeof current]).toEqual(["function", "function"]);
    current!(0.5);
    replaced!(0);
    await turn("fifth", 1); // 0.5 + 0.5
    expect(entry().usage?.costUSD).toBe(0.5);
    expect(lifetimeCost()).toBe(4.25);
  });
});

describe("B2 editMessage -> fork session and its usage (Phase 1.4a)", () => {
  // The fake's session counter is deterministic: the first message's
  // createSession (lazy spawn defers it from spawn time) is the first overall,
  // so the parent session id is always "fake-session-1". We wire the fork
  // result's forkedFromSessionId to it and seed the fork session's provider file
  // so editMessage's createSession(fork) preflight passes.
  const PARENT_SID = "fake-session-1";
  const FORK_SID = "forked-1";

  function editFake(
    nextTurn: () => {
      usage: ReturnType<typeof turnUsage>;
      cost: number;
    } = () => ({
      usage: turnUsage(10, 5),
      cost: 1.0,
    }),
  ) {
    return new FakeBackend({
      session: {
        onSend: (_t, _a, s) => s.completeTurn({ text: "reply", ...nextTurn() }),
      },
      sessionMessages: [
        { uuid: "u-first", role: "user", text: "first" },
        { uuid: "a-1", role: "assistant", text: "reply" },
        { uuid: "u-second", role: "user", text: "second" },
        { uuid: "a-2", role: "assistant", text: "reply" },
      ],
      forkResult: {
        kind: "fork",
        sessionId: FORK_SID,
        forkedFromSessionId: PARENT_SID,
      },
    });
  }

  async function seedTwoTurnAgent(
    mgr: ReturnType<typeof makeManager>,
    fake: FakeBackend,
  ) {
    const info = (await mgr.spawn(
      "A",
      STATE_ROOT,
      "default",
      undefined,
      undefined,
      "room-a",
    ))!;
    // Lazy spawn: first message creates the session (still the FIRST overall, so
    // the deterministic counter yields PARENT_SID).
    await mgr.sendMessage(info.id, "first");
    expect(fake.sessionForAgent(info.id)!.sessionId).toBe(PARENT_SID); // determinism sanity
    await mgr.sendMessage(info.id, "second");
    await waitUntil(
      () =>
        loadLog(info.id, PARENT_SID).filter((e) => e.kind === "user_message")
          .length === 2 &&
        mgr.getAgent(info.id)?.state === "waiting_for_response",
      3000,
      "two turns settled",
    );
    return info;
  }

  function userMsgId(agentId: string, content: string): string {
    const e = loadLog(agentId, PARENT_SID).find(
      (x) => x.kind === "user_message" && x.content === content,
    );
    if (!e) throw new Error(`no user_message "${content}"`);
    return e.id;
  }

  it("pins native reads, forks and fork resumes to the parent root after an account change, as interactive access", async () => {
    wireClaudeConfigDir();
    const fake = editFake();
    const { sink } = capture();
    const mgr = makeManager(fake, sink);
    const info = await seedTwoTurnAgent(mgr, fake);
    seedClaudeSession(info.cwd, FORK_SID);
    setTestManagedOfficeEnv({
      CLAUDE_CONFIG_DIR: join(STATE_ROOT, "new-account"),
    });
    await mgr.editMessage(
      info.id,
      userMsgId(info.id, "second"),
      "edited second",
    );
    expect(fake.lastMessagesAccess?.env?.CLAUDE_CONFIG_DIR).toBe(claudeHome());
    expect(fake.lastForkAccess?.env?.CLAUDE_CONFIG_DIR).toBe(claudeHome());
    expect(fake.lastMessagesAccess?.interactive).toBe(true);
    expect(fake.lastForkAccess?.interactive).toBe(true);
    expect(loadSessionsMap(info.id)[FORK_SID]?.claudeConfigDir).toBe(
      claudeHome(),
    );
    expect(fake.sessionForAgent(info.id)?.opts.env?.CLAUDE_CONFIG_DIR).toBe(
      claudeHome(),
    );
    await mgr.resume(info.id, requireSafeId(FORK_SID));
    expect(fake.sessionForAgent(info.id)?.opts.env?.CLAUDE_CONFIG_DIR).toBe(
      claudeHome(),
    );
  });

  // A fork's entry holds only its own turns: lifetime = the parent's turns +
  // the fork's turn, whichever message the edit targets.
  for (const target of ["second", "first"]) {
    it(`adds the fork's own turn to the parent's lifetime (edit of the ${target} message)`, async () => {
      wireClaudeConfigDir();
      // Per turn: tokens, and the cumulative cost the process reports. The
      // fork's process counts from zero.
      const turns = [
        { usage: turnUsage(10, 5), cost: 1 },
        { usage: turnUsage(20, 7), cost: 2.5 },
        { usage: turnUsage(4, 3), cost: 0.75 },
      ];
      const fake = editFake(() => turns.shift()!);
      const { sink } = capture();
      const mgr = makeManager(fake, sink);
      const info = await seedTwoTurnAgent(mgr, fake);
      seedClaudeSession(info.cwd, FORK_SID);

      await mgr.editMessage(
        info.id,
        userMsgId(info.id, target),
        `edited ${target}`,
      );
      await waitUntil(
        () => loadSessionsMap(info.id)[FORK_SID]?.usage !== undefined,
        2000,
        "fork turn accounted",
      );

      expect(loadSessionsMap(info.id)[FORK_SID].forkedFrom).toBe(PARENT_SID);
      expect(turns).toHaveLength(0); // the fork turn ran
      const { lifetime, session } = readAgentUsage(info.id, FORK_SID);
      expect(session).toEqual({
        totalIn: 4,
        cacheRead: 0,
        cacheCreation: 0,
        totalOut: 3,
        costUSD: 0.75,
      });
      expect(lifetime).toEqual({
        totalIn: 34,
        cacheRead: 0,
        cacheCreation: 0,
        totalOut: 15,
        costUSD: 3.25,
      });
    });
  }
});

// Task fd6aaeff: a schedule run's turns are the schedule's, and the run's
// ledger write takes the office calls its run token made.
describe("B2 usage split of a schedule run", () => {
  it("gives the run's turn to the schedule, with the run's office calls", async () => {
    const turnTokens = {
      inputTokens: 10,
      outputTokens: 4,
      cacheReadInputTokens: 200,
      cacheCreationInputTokens: 30,
    };
    let runKey: string | null = null;
    const fake = new FakeBackend({
      session: {
        onSend: (_t, _a, session) => {
          // After runCronjobNow returned the run's id.
          setTimeout(() => {
            noteOfficeCall(runKey!, "agents.discovery");
            noteOfficeCall(runKey!, "agents.sendMessage");
            session.push({
              kind: "turn_completed",
              status: "completed",
              usage: turnTokens,
              cost: 0.3,
            });
          }, 0);
        },
      },
    });
    activeFakes.push(fake);
    const mgr = createCronjobManager({
      resolveBackend: () => fake,
      resolveEnv: () => ({}),
      resolveEnvironmentKey: () => "test-environment",
      resolveEnvironmentRevision: () => "test-revision",
      resolveUser: () => undefined,
      persistence: {
        ...makeFakeCronPersistence(),
        loadRunSessionsMap,
        accumulateRunSessionUsage,
      },
      clock: { now: () => 1_000_000 },
      scheduler: {
        setTimeout: (() => 0) as unknown as typeof setTimeout,
        clearTimeout: () => {},
        setInterval: (() => 0) as unknown as typeof setInterval,
        clearInterval: () => {},
      },
      renderMemoryForPrompt: () => null,
    });
    const job = mgr.addCronjob({
      name: "SplitJob",
      schedule: { type: "interval", minutes: 60 },
      prompt: "do the thing",
      cwd: STATE_ROOT,
      agentType: "claude",
      modelFamily: "opus",
      effort: "medium",
      permissionMode: "bypassPermissions",
      username: "Nil",
    });
    const run = mgr.runCronjobNow(job.id, "Nil")!;
    runKey = runOfficeCallKey(job.id, run.id);
    let done: CronjobRun | undefined;
    for (let i = 0; i < 400 && done === undefined; i++) {
      const found = mgr.findRun(job.id, run.id);
      if (found?.status === "completed") done = found;
      else await Bun.sleep(5);
    }
    expect(done?.status).toBe("completed");
    const sid = done!.currentSessionId ?? done!.rootSessionId;
    const split = loadRunSessionsMap(job.id, run.id)[sid]?.split;
    const zero = { in: 0, out: 0, costUSD: 0 };
    expect(split?.startedBy).toEqual({
      member: zero,
      agent: zero,
      schedule: { in: 240, out: 4, costUSD: 0.3 },
      outside: zero,
      office: zero,
    });
    expect(split?.officeCalls).toBe(2);
    expect(split?.agentMessageCalls).toBe(1);
  });
});
