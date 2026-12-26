// How a usage limit holds a schedule's next fire (tasks 420faed7, a65eea34).
// The job keeps two reset times: limitWaitUntil of the sign-in its runs use
// without the fallback, and officeLimitWaitUntil of the office sign-in while
// its member's fallback runs there. Which one holds the next fire depends on
// the sign-in that fire would use, so it is asked again at each use: the
// owner can turn the fallback on or off meanwhile. Pure.
import type { Cronjob } from "../shared/types.ts";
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
