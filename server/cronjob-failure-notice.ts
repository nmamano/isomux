// Who hears about a failing schedule, and when (task 420faed7). An
// unattended run (scheduled or webhook) that fails tells the agent that made
// the job at the first failure in a row and again after every 5 more; when
// that agent is gone or cannot take the message, the job's member gets an
// ask that rings nobody (task 323bc273), with a shorter text. A run stopped
// by a usage limit makes the job wait for the reset.
//
// This module holds the pure parts; cronjob-manager.ts calls them at each
// run end, and office-managers.ts wires the delivery.

import { formatShortZonedTime, formatZonedTime } from "../shared/time-zone.ts";
import type { Cronjob, CronjobRun } from "../shared/types.ts";

// The reason key of a cut row that the boot ends in silence: of an older
// version, or a member's follow-up (planCutRun in cronjob-restart.ts).
const RESTART_KEY = "systemEntries.scheduleRun.serverRestarted";

// Every how many failures in a row after the first a notice is due again.
const NOTICE_EVERY = 5;

// A run nobody started by hand: a member who clicks Run now sees its end.
export function unattended(trigger: CronjobRun["trigger"]): boolean {
  return trigger === "scheduled" || trigger === "webhook";
}

// What a notice says: the agent's message is the title and agentBody joined;
// the member's ask is the title and memberBody, which has no ids or API path.
export interface FailureNotice {
  title: string;
  agentBody: string;
  memberBody: string;
}

// How many unattended runs in a row failed, newest first. A completed run of
// any trigger ends the count; running, skipped, manual failed and
// silently ended rows (RESTART_KEY) neither count nor end it.
export function failureStreak(runs: readonly CronjobRun[]): number {
  // Rows are stored in the order they started: that order breaks a tie of
  // start times.
  const newestFirst = runs
    .map((run, index) => ({ run, index }))
    .sort((a, b) => b.run.startedAt - a.run.startedAt || b.index - a.index);
  let streak = 0;
  for (const { run } of newestFirst) {
    if (run.status === "completed") break;
    if (run.status !== "failed" && run.status !== "timed_out") continue;
    if (!unattended(run.trigger)) continue;
    if (cutByRestart(run)) continue;
    streak++;
  }
  return streak;
}

function cutByRestart(run: CronjobRun): boolean {
  return (run.errorReasonMessage ?? []).some(
    (part) => typeof part !== "string" && part.key === RESTART_KEY,
  );
}

// Whether a failure with this streak sends a notice: the first, then after
// every 5 more (1, 6, 11, ...).
export function noticeDue(streak: number): boolean {
  return streak >= 1 && (streak - 1) % NOTICE_EVERY === 0;
}

// The job's next run after a usage limit stopped one: it waits for this
// reset, or runs on the office sign-in meanwhile (server/provider-fallback.ts),
// or neither.
export type AfterLimit = number | "office" | null;

// The notice for `run` of `job`.
export function failureNotice(
  job: Pick<Cronjob, "id" | "name">,
  run: Pick<CronjobRun, "id" | "status" | "errorReason">,
  streak: number,
  afterLimit: AfterLimit,
  // The zone the reset is written in (the member's text drops the weekday
  // and the year): the job owner's agents' TZ
  // (timeZoneForUserId); null: the server's (task 2f7ee072).
  timeZone: string | null = null,
): FailureNotice {
  const title = `Schedule "${job.name}" failed`;
  const reason =
    run.errorReason ??
    (run.status === "timed_out" ? "It ran out of time." : "No reason given.");
  const streakLine = streak > 1 ? [`${streak} runs in a row failed.`] : [];
  const again = `Isomux tells you again after ${NOTICE_EVERY} more failed runs in a row.`;
  const limitLine = (format: typeof formatZonedTime) => {
    if (afterLimit === null) return [];
    if (afterLimit === "office")
      return ["The next runs use the office sign-in."];
    return [
      `The next run waits for the usage limit to reset at ${format(afterLimit, timeZone)}.`,
    ];
  };
  const agentBody = [
    `Run ${run.id} of schedule "${job.name}" (id ${job.id}) failed: ${reason}`,
    ...streakLine,
    ...limitLine(formatZonedTime),
    `Its runs are on the Runs tab of the Automations page (GET /api/cronjobs/${job.id}/runs).`,
    again,
  ];
  // The member's text: no ids or API path.
  const memberBody = [
    `A run of schedule "${job.name}" failed: ${reason}`,
    ...streakLine,
    ...limitLine(formatShortZonedTime),
    `Its runs are on the Runs tab of the Automations page.`,
    again,
  ];
  return {
    title,
    agentBody: agentBody.join("\n"),
    memberBody: memberBody.join("\n"),
  };
}

export interface FailureRouteDeps {
  // Sends the notice to this agent as a message from the job. False when the
  // agent does not exist or does not take the message, "unsaved" when the
  // message could not be saved.
  messageAgent: (
    agentId: string,
    job: Cronjob,
    text: string,
  ) => boolean | "unsaved";
  // Opens or re-raises the member's ask with this key. False when the ask
  // could not be saved.
  pageMember: (
    userId: string,
    key: string,
    title: string,
    body: string,
  ) => boolean | void;
  // A notice nobody can get (a job with no member and no live maker).
  undeliverable?: (job: Cronjob) => void;
}

// The dedupe key of a job's failure ask.
export function failurePageKey(jobId: string): string {
  return `cronjob:${jobId}`;
}

// Sends `notice` to the agent that made `job`, else to the job's member.
// Returns who got it, or "unsaved" when nobody did and a save failed: the
// same notice can go out later. onCard: the member's shared card tells it
// (server/opencode-outages.ts), so the member gets no ask of its own.
export function routeFailureNotice(
  job: Pick<Cronjob, "id" | "userId" | "createdByAgentId">,
  notice: FailureNotice,
  deps: FailureRouteDeps,
  onCard = false,
): "agent" | "member" | "card" | "nobody" | "unsaved" {
  if (job.createdByAgentId) {
    let taken: boolean | "unsaved" = false;
    try {
      taken = deps.messageAgent(
        job.createdByAgentId,
        job as Cronjob,
        `${notice.title}\n\n${notice.agentBody}`,
      );
    } catch {
      taken = false;
    }
    if (taken === true) return "agent";
    if (taken === "unsaved" && !job.userId) return "unsaved";
  }
  if (onCard) return "card";
  if (job.userId) {
    const paged = deps.pageMember(
      job.userId,
      failurePageKey(job.id),
      notice.title,
      notice.memberBody,
    );
    return paged === false ? "unsaved" : "member";
  }
  deps.undeliverable?.(job as Cronjob);
  return "nobody";
}
