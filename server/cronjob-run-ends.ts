// The ends of runs whose row the disk refused (a full disk), kept in memory in
// the order the runs ended. The manager saves the list at each run end, before
// each fire and at each tick, so a run that ended does not read "running"
// until the next restart. The run is announced, and its failure notice
// counted, only after its row is saved (`saved`). A stop of the server saves
// the list first (serverStops). A crash loses it, as does a stop while the disk
// still refuses: the boot then takes the run for one that the restart cut, so a
// session run goes on once although it had ended (cronjob-restart.ts). The
// failure notices that could not be saved wait here too (createRunNotices), and
// so do those from before the agents are restored.
import { errMessage } from "../shared/errors.ts";
import type { Cronjob, CronjobRun } from "../shared/types.ts";
import {
  failureNotice,
  type AfterLimit,
  type FailureNotice,
} from "./cronjob-failure-notice.ts";
import type { CronPersistence } from "./cronjob-manager-deps.ts";
import { timeZoneForUserId } from "./env-loader.ts";

export interface RunRowEnd {
  jobId: string;
  runId: string;
  // The patch that ends the row, or null when the end no longer applies.
  change: (row: CronjobRun) => Partial<CronjobRun> | null;
  // Runs once, after the save.
  saved: (row: CronjobRun) => void;
}

export function createRunEnds(
  updateRunOrThrow: CronPersistence["updateRunOrThrow"],
) {
  const ends: RunRowEnd[] = [];

  // Saves the ends that wait (of one job, or of all). A failed save keeps the
  // later ends of its job waiting too: the order is what a failure streak
  // counts. Never throws.
  function save(jobId?: string): void {
    const blocked = new Set<string>();
    for (const end of ends.slice()) {
      if (jobId !== undefined && end.jobId !== jobId) continue;
      if (blocked.has(end.jobId) || !ends.includes(end)) continue;
      let row: CronjobRun | null;
      try {
        row = updateRunOrThrow(end.jobId, end.runId, end.change);
      } catch (err) {
        blocked.add(end.jobId);
        console.error(
          `[cron] the end of run ${end.runId} of ${end.jobId} is not saved (retried at the next tick): ${errMessage(err)}`,
        );
        continue;
      }
      // Off the list before `saved`: a listener that throws gives no second
      // notice.
      ends.splice(ends.indexOf(end), 1);
      if (!row) continue;
      try {
        end.saved(row);
      } catch (err) {
        console.error(
          `[cron] after the end of run ${end.runId} of ${end.jobId}: ${errMessage(err)}`,
        );
      }
    }
  }

  return {
    save,
    // Ends a run. Returns its saved row, or null while the save waits and
    // when the end does not apply.
    add(end: RunRowEnd): CronjobRun | null {
      let saved: CronjobRun | null = null;
      ends.push({
        ...end,
        saved: (row) => {
          saved = row;
          end.saved(row);
        },
      });
      save(end.jobId);
      return saved;
    },
    waits: (runId: string): boolean => ends.some((end) => end.runId === runId),
  };
}

export interface RunNotice {
  run: CronjobRun;
  streak: number;
  // The next run waits for a reset or uses another sign-in (afterLimit).
  limited: boolean;
  // The member's shared card tells this failure.
  onCard: boolean;
}

// The failure notices of the jobs. One that could not be saved waits, one per
// job: each tick sends it again, a completed run or a deleted job drops it,
// and a newer one takes its place. Never throws.
// hold: until release, a notice waits. Before the agents are restored, the one
// that made the job cannot take it.
export function createRunNotices(deps: {
  job: (jobId: string) => Cronjob | undefined;
  // What the next run of a job that a limit stopped does (failureNotice).
  afterLimit: (job: Cronjob) => AfterLimit;
  // False: the notice could not be saved.
  report: (
    job: Cronjob,
    notice: FailureNotice,
    onCard: boolean,
  ) => boolean | void;
}) {
  const waiting = new Map<string, RunNotice>();
  let held = false;

  // Words and routes the notice for the job as it is now.
  function send(jobId: string, notice: RunNotice): void {
    waiting.delete(jobId);
    const job = deps.job(jobId);
    if (!job) return;
    if (held) {
      waiting.set(jobId, notice);
      return;
    }
    const { run, streak, limited, onCard } = notice;
    try {
      const sent = deps.report(
        job,
        failureNotice(
          job,
          run,
          streak,
          limited ? deps.afterLimit(job) : null,
          timeZoneForUserId(job.userId),
        ),
        onCard,
      );
      if (sent === false) waiting.set(jobId, notice);
    } catch (err) {
      console.error(
        `[cron] the failure notice of run ${run.id} of ${jobId} failed: ${errMessage(err)}`,
      );
    }
  }

  function sendWaiting(): void {
    for (const [jobId, notice] of [...waiting]) send(jobId, notice);
  }

  return {
    send,
    sendWaiting,
    hold(): void {
      held = true;
    },
    release(): void {
      held = false;
      sendWaiting();
    },
    drop(jobId: string): void {
      waiting.delete(jobId);
    },
  };
}
