// The usage model holds one ledger for an agent's session
// (server/persistence.ts) and a schedule run's session
// (server/cronjob-persistence.ts): the run side is a second copy of the
// code. This test runs the same random op sequences (ledger-ops.ts) on both
// sides and requires the same ledgers and the same lifetime after each op,
// so the trace check (trace.ts, Trace.tla), which drives the agent side,
// also covers schedule runs.

import { describe, expect, it } from "bun:test";

import type { CronjobRun } from "../../shared/types.ts";
import { createCronjobManager } from "../../server/cronjob-manager.ts";
import * as cronPersistence from "../../server/cronjob-persistence.ts";
import { FakeBackend } from "../../server/test-support/fake-backend.ts";
import { makeFakeCronPersistence } from "../../server/test-support/fake-cron-persistence.ts";
import { rng } from "../guard-calls.ts";
import {
  BRANCHES,
  agentSide,
  branchesOf,
  lifetimeU,
  randomOps,
  runOp,
  toLedgers,
  type LedgerSide,
} from "./ledger-ops.ts";

const CASES = 150;

// The run side: job `job-<n>` has one run, `run-<n>`. Its lifetime is the
// report's reader, readCronjobLifetimeUsage, on one cron manager.
const runOf = (jobId: string) => jobId.replace(/^job-/, "run-");
const cron = createCronjobManager({
  resolveBackend: () => new FakeBackend(),
  resolveEnv: () => ({}),
  resolveEnvironmentKey: () => "test-environment",
  resolveEnvironmentRevision: () => "test-revision",
  resolveUser: () => undefined,
  persistence: {
    ...makeFakeCronPersistence(),
    loadRuns: (jobId: string) => [{ id: runOf(jobId) } as CronjobRun],
    loadRunSessionsMap: cronPersistence.loadRunSessionsMap,
  },
  clock: { now: () => 10_000_000 },
  scheduler: {
    setTimeout: (() => 0) as unknown as typeof setTimeout,
    clearTimeout: () => {},
    setInterval: (() => 0) as unknown as typeof setInterval,
    clearInterval: () => {},
  },
});

function runSide(jobId: string): LedgerSide {
  const runId = runOf(jobId);
  return {
    accumulate: (s, t, cost, accounting, split) =>
      cronPersistence.accumulateRunSessionUsage(
        jobId,
        runId,
        s,
        t,
        cost,
        accounting,
        split,
      ),
    roll: (s, restored) =>
      cronPersistence.rollRunSessionUsageOnResume(jobId, runId, s, restored),
    refine: (s, restored) =>
      cronPersistence.setRunRestoredResumeCost(jobId, runId, s, restored),
    // As cronjob-manager.ts calls it for a fork.
    fork: (child, parent) =>
      cronPersistence.persistRunSessionFork(
        jobId,
        runId,
        child,
        parent,
        "fork-point",
      ),
    entries: () => cronPersistence.loadRunSessionsMap(jobId, runId),
    lifetime: () => cron.readCronjobLifetimeUsage(jobId),
  };
}

describe("usage ledger: an agent session and a schedule run count alike", () => {
  it("gives the same ledgers and lifetime after every op", () => {
    const r = rng(7);
    const seen = new Set<string>();
    for (let c = 0; c < CASES; c++) {
      const agent = agentSide(`usage-parity-agent-${c}`);
      const run = runSide(`job-${c}`);
      for (const op of randomOps(r)) {
        const before = toLedgers(agent.entries(), "agent before");
        runOp(agent, op);
        runOp(run, op);
        const a = toLedgers(agent.entries(), "agent");
        const b = toLedgers(run.entries(), "run");
        for (const branch of branchesOf(op, before[op.s], a[op.s]))
          seen.add(branch);
        const where = `case ${c}, ${JSON.stringify(op)}`;
        expect({ where, ledgers: b }).toEqual({ where, ledgers: a });
        expect({ where, lifetime: lifetimeU(run.lifetime(), "run") }).toEqual({
          where,
          lifetime: lifetimeU(agent.lifetime(), "agent"),
        });
      }
    }
    // The sequences reach every branch of the ledger code.
    expect(BRANCHES.filter((b) => !seen.has(b))).toEqual([]);
  });
});
