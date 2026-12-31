// In-memory CronPersistence for the T1 cron tier. Keeps CronjobManager DI tests
// fully disk-free and deterministic - the payoff of injecting the persistence
// surface. Map-backed for cronjob config + runs; the session-log / usage paths
// return sensible empties (the DI tests assert on events/sessions/scheduler,
// not on persisted log bytes).
//
// Not imported by any production path.

import type { CronPersistence } from "../cronjob-manager-deps.ts";
import type { CronjobHistory } from "../cronjob-persistence.ts";
import type { Cronjob, CronjobRun } from "../../shared/types.ts";

export function makeFakeCronPersistence(): CronPersistence {
  let cronjobs: Cronjob[] = [];
  let cronjobsPrompt: string | null = null;
  let history: CronjobHistory = {};
  const runsByJob = new Map<string, CronjobRun[]>();
  const claudeRoots = new Map<string, string>();

  return {
    loadCronjobs: () => cronjobs,
    saveCronjobs: (next) => {
      cronjobs = next;
    },
    saveCronjobsOrThrow: (next) => {
      cronjobs = next;
    },
    loadCronjobsPrompt: () => cronjobsPrompt,
    saveCronjobsPrompt: (value) => {
      cronjobsPrompt = value;
    },
    migrateCronjobsPromptFromOfficeConfig: () => {},
    // Each read is a copy, as from the file.
    loadCronjobHistory: () => structuredClone(history),
    saveCronjobHistory: (next) => {
      history = structuredClone(next);
    },
    updateCronjobHistory: (change) => change(history),
    loadRuns: (jobId) => runsByJob.get(jobId) ?? [],
    loadRunsStrict: (jobId) => runsByJob.get(jobId) ?? [],
    saveRuns: (jobId, runs) => {
      runsByJob.set(jobId, runs);
    },
    appendRun: (jobId, run) => {
      const runs = runsByJob.get(jobId) ?? [];
      runs.push(run);
      runsByJob.set(jobId, runs);
    },
    updateRun: (jobId, runId, patch) => {
      const run = (runsByJob.get(jobId) ?? []).find((r) => r.id === runId);
      if (!run) return null;
      Object.assign(run, patch);
      return run;
    },
    updateRunOrThrow: (jobId, runId, change) => {
      const run = (runsByJob.get(jobId) ?? []).find((r) => r.id === runId);
      const patch = run ? change(run) : null;
      if (!run || !patch) return null;
      Object.assign(run, patch);
      return run;
    },
    findRun: (jobId, runId) =>
      (runsByJob.get(jobId) ?? []).find((r) => r.id === runId) ?? null,
    listAllCronjobIdsOnDisk: () => [...runsByJob.keys()],
    loadRunSessionsMap: () => ({}),
    getRunSessionClaudeConfigDir: (job, run, session) =>
      claudeRoots.get(`${job}/${run}/${session}`),
    ensureRunSessionClaudeConfigDir: (job, run, session, root) => {
      const key = `${job}/${run}/${session}`;
      if (!claudeRoots.has(key)) claudeRoots.set(key, root);
      return claudeRoots.get(key)!;
    },
    persistRunSessionFork: () => {},
    rollRunSessionUsageOnResume: () => {},
    setRunRestoredResumeCost: () => {},
    accumulateRunSessionUsage: () => true,
    appendRunLog: () => true,
    loadRunLog: () => [],
    runHadSession: (job, run) =>
      [...claudeRoots.keys()].some((key) => key.startsWith(`${job}/${run}/`)),
    loadRunLogWithAncestors: () => [],
  };
}
