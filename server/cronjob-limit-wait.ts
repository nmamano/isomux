// How a usage limit holds a schedule's next fire (tasks 420faed7, a65eea34).
// The job keeps two reset times: limitWaitUntil of the sign-in its runs use
// without the fallback, and officeLimitWaitUntil of the office sign-in while
// its member's fallback runs there. Which one holds the next fire depends on
// the sign-in that fire would use, so it is asked again at each use: the
// owner can turn the fallback on or off meanwhile. Pure.
import type { Cronjob, CronjobRun } from "../shared/types.ts";
import type { ScheduleSignIn } from "./provider-fallback.ts";

type LimitWaits = Pick<Cronjob, "limitWaitUntil" | "officeLimitWaitUntil">;

/** The time the job's next fire waits for, or null when nothing holds it.
 *  `signIn`: the one a run of the job starts on now. */
export function limitHold(
  job: LimitWaits,
  signIn: ScheduleSignIn,
  now: number,
): number | null {
  const until = heldUntil(job, signIn);
  return until !== undefined && until > now ? until : null;
}

function heldUntil(
  job: LimitWaits,
  signIn: ScheduleSignIn,
): number | undefined {
  switch (signIn.kind) {
    case "none":
      return job.limitWaitUntil;
    // The member's own sign-in with the office's behind it: it is free, or
    // the run that meets its limit starts the fallback.
    case "own":
      return undefined;
    case "office": {
      const office = job.officeLimitWaitUntil;
      if (office === undefined) return undefined;
      // Both are at their limit: the earlier reset. A guessed time is none.
      const { until, guessed } = signIn.entry;
      return guessed ? office : Math.min(office, until);
    }
  }
}

/** The reset that a run of the job which goes on after a restart waits for on
 *  the sign-in it started on, or null. `signIn`: the one of a new run. */
export function runLimitAhead(
  job: LimitWaits,
  run: Pick<CronjobRun, "officeFallback" | "agentTypeSnapshot">,
  signIn: ScheduleSignIn,
  now: number,
): number | null {
  // OpenCode's one server for a member moves with their fallback.
  if (run.agentTypeSnapshot === "opencode") return limitHold(job, signIn, now);
  const until = run.officeFallback
    ? job.officeLimitWaitUntil
    : ownLimitUntil(job, signIn);
  return until !== undefined && until > now ? until : null;
}

// Until when the sign-in that is not the fallback's is at its limit.
function ownLimitUntil(
  job: LimitWaits,
  signIn: ScheduleSignIn,
): number | undefined {
  switch (signIn.kind) {
    case "none":
      return job.limitWaitUntil;
    // It is free. The job can keep a wait of an account that the member left.
    case "own":
      return undefined;
    case "office":
      return Math.max(job.limitWaitUntil ?? 0, signIn.entry.until);
  }
}

/** Whether the job has a wait that a change of the fallback can start or
 *  end. */
export function hasLimitWait(job: LimitWaits, now: number): boolean {
  return (
    (job.limitWaitUntil ?? 0) > now || (job.officeLimitWaitUntil ?? 0) > now
  );
}

/** Drops the waits that are over at `at`. */
export function dropPastWaits(job: LimitWaits, at: number): void {
  if (job.limitWaitUntil !== undefined && at >= job.limitWaitUntil)
    delete job.limitWaitUntil;
  if (job.officeLimitWaitUntil !== undefined && at >= job.officeLimitWaitUntil)
    delete job.officeLimitWaitUntil;
}
