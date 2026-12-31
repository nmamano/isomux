// The slot a job fires on next: from its schedule, its usage-limit wait, and
// the rows that its past slots already have.
import {
  MIN_INTERVAL_MINUTES,
  type Cronjob,
  type CronjobRun,
  type Schedule,
} from "../shared/types.ts";
import { nextScheduledFire } from "../shared/schedule-next-fire.ts";
import { validTimeZone } from "../shared/time-zone.ts";
import { errMessage } from "../shared/errors.ts";
import type { CronjobManagerDeps } from "./cronjob-manager-deps.ts";
import {
  dropPastWaits,
  hasLimitWait,
  limitHold,
} from "./cronjob-limit-wait.ts";
import type { ScheduleSignIn } from "./provider-fallback.ts";

export function clampSchedule(schedule: Schedule): Schedule {
  if (schedule.type === "none") return { type: "none" };
  if (schedule.type === "interval") {
    return {
      type: "interval",
      minutes: Math.max(MIN_INTERVAL_MINUTES, Math.floor(schedule.minutes)),
    };
  }
  // A zone this runtime does not know is dropped: the server's zone.
  const zone = validTimeZone(schedule.timeZone);
  const timeZone = zone ? { timeZone: zone } : {};
  if (schedule.type === "daily") {
    return {
      type: "daily",
      hour: Math.min(23, Math.max(0, Math.floor(schedule.hour))),
      minute: Math.min(59, Math.max(0, Math.floor(schedule.minute))),
      ...timeZone,
    };
  }
  if (schedule.type === "monthly") {
    return {
      type: "monthly",
      day: Math.min(31, Math.max(1, Math.floor(schedule.day))),
      hour: Math.min(23, Math.max(0, Math.floor(schedule.hour))),
      minute: Math.min(59, Math.max(0, Math.floor(schedule.minute))),
      ...timeZone,
    };
  }
  return {
    type: "weekly",
    weekday: Math.min(6, Math.max(0, Math.floor(schedule.weekday))) as
      0 | 1 | 2 | 3 | 4 | 5 | 6,
    hour: Math.min(23, Math.max(0, Math.floor(schedule.hour))),
    minute: Math.min(59, Math.max(0, Math.floor(schedule.minute))),
    ...timeZone,
  };
}

export function createNextSlots(deps: CronjobManagerDeps) {
  const { clock } = deps;
  const { loadRunsStrict } = deps.persistence;

  // The sign-in a session of the job starts on now
  // (server/provider-fallback.ts).
  function signInOf(job: Cronjob): ScheduleSignIn {
    return (
      deps.signInFallback?.signIn(
        job.userId,
        job.agentType,
        job.modelFamily,
      ) ?? { kind: "none" }
    );
  }

  function computeNextFire(
    schedule: Schedule,
    anchor: number,
    now: number = clock.now(),
  ): number | null {
    return nextScheduledFire(schedule, anchor, now);
  }

  // The usage-limit reset that the job's next fire waits for, after `now`.
  function holdOf(job: Cronjob, now: number): number | null {
    return hasLimitWait(job, now) ? limitHold(job, signInOf(job), now) : null;
  }

  // The job's next slot after `now`, and not before its usage-limit wait:
  // then the first slot at or after the reset (task 420faed7).
  function nextSlot(job: Cronjob, anchor: number, now: number): number | null {
    const slot = computeNextFire(job.schedule, anchor, now);
    const wait = holdOf(job, now);
    if (slot === null || wait === null) return slot;
    const afterReset = computeNextFire(job.schedule, anchor, wait - 1);
    return afterReset === null ? slot : Math.max(slot, afterReset);
  }

  // Where the job's next fire belongs when one of its waits begins or ends
  // between fires. A due slot that nothing holds stays: it still gets its run.
  function alignedSlot(job: Cronjob, now: number): number | null {
    const slot = job.nextFireAt;
    if (slot !== null && slot <= now && holdOf(job, now) === null) return slot;
    return nextSlot(job, job.lastFireAt ?? job.createdAt, now) ?? slot;
  }

  // The job's fields after a fire at `at` (a tick, or the boot slot check
  // for a run whose fields were not saved), saved.
  function setFireFields(job: Cronjob, at: number): void {
    job.lastFireAt = at;
    // The fire a wait held back: the wait is over.
    dropPastWaits(job, at);
    job.nextFireAt = nextSlot(job, at, at);
  }

  // The boot slot check: while the job's overdue slot has its scheduled
  // row in runs.json (a crash or a failed save after that row), set the
  // job's fields as the tick did after it, and go on with the next slot.
  // Returns true when it moved the job. A runs.json that cannot be read
  // counts as holding a row for every overdue slot: a corrupt file can lose
  // slots, never run one twice.
  function moveJobPastSlotsWithRows(job: Cronjob, now: number): boolean {
    let rows: CronjobRun[] | null;
    try {
      rows = loadRunsStrict(job.id);
    } catch (err) {
      console.error(
        `Cronjob ${job.id}: runs.json cannot be read; its overdue runs are skipped:`,
        errMessage(err),
      );
      rows = null;
    }
    let moved = false;
    // Each step moves nextFireAt later; the bound only guards a schedule
    // whose next slot does not move.
    for (let i = 0; i < 10_000; i++) {
      const slotAt = job.nextFireAt;
      if (slotAt === null || slotAt > now) break;
      const row =
        rows === null
          ? null
          : rows.find((r) => r.trigger === "scheduled" && r.slotAt === slotAt);
      if (rows !== null && !row) break;
      if (!row) setFireFields(job, slotAt);
      else if (row.status === "skipped")
        job.nextFireAt = nextSlot(
          job,
          job.lastFireAt ?? job.createdAt,
          row.startedAt,
        );
      else setFireFields(job, row.startedAt);
      moved = true;
      if (job.nextFireAt === slotAt) break;
    }
    return moved;
  }

  return {
    computeNextFire,
    signInOf,
    nextSlot,
    alignedSlot,
    setFireFields,
    moveJobPastSlotsWithRows,
  };
}
