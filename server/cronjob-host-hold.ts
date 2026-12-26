// The runs of schedules while the host they run on changes: an agent moves to
// another manager (agent-host-move.ts), or a member's own OS user is switched
// on or off (member-user-admin.ts). Each process and call of a run is tracked
// with the schedule as it was at its start, on the AgentHostWork that the
// agents use (agent-host-work.ts), keyed by schedule id.

import { createAgentHostWork, type HostWork } from "./agent-host-work.ts";
import type { BackendSession } from "./backends/types.ts";
import type { CronjobHistory } from "./cronjob-persistence.ts";
import {
  endLeftCommands,
  leftCommandsWork,
  type LeftCommands,
} from "./left-commands.ts";
import { hostFor } from "./member-hosts.ts";
import { errMessage } from "../shared/errors.ts";
import {
  cronjobRunStreamId,
  type Cronjob,
  type CronjobRun,
} from "../shared/types.ts";

// Whose a schedule is, or was when it was deleted.
export type ScheduleOf = Pick<
  Cronjob,
  "id" | "userId" | "createdByAgentId" | "createdAt"
>;

// A hold of schedules. `ended` resolves once everything that ran for them has
// ended, and rejects when something does not end. The hold lasts until
// release(), also after a reject.
export interface ScheduleHold {
  ended: Promise<void>;
  release(): void;
}

export interface CronjobHostHold {
  // From this synchronous step, no process starts for a schedule that `mine`
  // matches. A schedule stays held until the release, also when `mine`
  // stops matching it (it got its new owner). It asks `mine` for the deleted
  // schedules too: what their runs left ends as well.
  hold(mine: (job: ScheduleOf) => boolean): ScheduleHold;
  // Whether a hold covers `job` now. A fire that only messages an agent
  // starts no process: its caller does not ask.
  held(job: ScheduleOf): boolean;
  // The schedule, also a deleted one whose owner the history has.
  schedule(jobId: string): ScheduleOf | undefined;
  // Tracks work that starts in the same synchronous step, for `job` as it is.
  track(job: ScheduleOf, work: HostWork): void;
  // Tracks a call until its promise settles; a hold waits for it.
  call<T>(
    job: ScheduleOf | undefined,
    what: string,
    start: () => Promise<T>,
  ): Promise<T>;
  // Ends what runs for the schedule now, with no hold. "all" (an owner on
  // another host): also what its earlier runs left running. A list (a delete,
  // a turn-off): of what is left only what these runs left.
  end(job: ScheduleOf, which: "all" | StoppedRuns): void;
}

// The stream ids of the runs that a stop ends, and bootTicksNow() of the
// stop: a later turn of such a run goes on.
export type StoppedRuns = Pick<LeftCommands, "owners" | "startedBefore">;

export interface CronjobHostHoldDeps {
  listJobs: () => readonly Cronjob[];
  // Ends the session and preparing runs of these schedules, each row with
  // the hold's reason, and marks their command runs with it.
  endRuns: (jobIds: readonly string[]) => void;
  loadRuns: (jobId: string) => readonly CronjobRun[];
  loadHistory: () => CronjobHistory;
}

export function createCronjobHostHold(
  deps: CronjobHostHoldDeps,
): CronjobHostHold {
  const hostWork = createAgentHostWork();
  // Each live work and its schedule at the start: a deleted schedule, or one
  // with a new owner since, is still found by who it was started for.
  const started = new Map<HostWork, ScheduleOf>();
  const holds = new Set<(job: ScheduleOf) => boolean>();

  // A row of a schedule that is still in the list does not count: the delete
  // writes the row first.
  const deleted = (): ScheduleOf[] => {
    const live = new Set(deps.listJobs().map(({ id }) => id));
    return Object.entries(deps.loadHistory()).flatMap(([id, { owner }]) =>
      owner && !live.has(id) ? [{ id, ...owner }] : [],
    );
  };

  // Whose marker a session of the schedule's runs carried.
  const runOwners = (job: ScheduleOf) =>
    deps.loadRuns(job.id).map((run) => cronjobRunStreamId(run.id));

  // Ends what the finished sessions of these schedules left on their host
  // (left-commands.ts). Rejects when something goes on.
  const endLeft = async (jobs: readonly ScheduleOf[]) => {
    const byUser = new Map<string | null, string[]>();
    for (const job of jobs) {
      const userId = job.userId ?? null;
      const owners = byUser.get(userId) ?? [];
      for (const owner of runOwners(job)) owners.push(owner);
      byUser.set(userId, owners);
    }
    for (const [userId, owners] of byUser)
      await endLeftCommands(hostFor(userId), owners);
  };

  const held = (job: ScheduleOf) => {
    let any = false;
    // Every hold is asked: each keeps the schedules it matched.
    for (const covers of holds) if (covers(job)) any = true;
    return any;
  };

  const track = (job: ScheduleOf, work: HostWork) => {
    started.set(work, { ...job });
    const end = () => void started.delete(work);
    void work.done.then(end, end);
    hostWork.track(job.id, work);
  };

  async function endHeld(covers: (job: ScheduleOf) => boolean): Promise<void> {
    for (;;) {
      const ids = new Set(
        [...deps.listJobs(), ...started.values()]
          .filter(covers)
          .map((job) => job.id),
      );
      const busy = [...ids].filter((id) => hostWork.alive(id).length > 0);
      // Read after the wait: a schedule can be deleted meanwhile.
      if (busy.length === 0)
        return endLeft([...deps.listJobs(), ...deleted()].filter(covers));
      deps.endRuns(busy);
      // Each to its end, also after one failed.
      const ends = await Promise.allSettled(
        busy.map((id) => hostWork.endAll(id)),
      );
      const failed = ends.flatMap((end) =>
        end.status === "rejected" ? [errMessage(end.reason)] : [],
      );
      if (failed.length > 0) throw new Error([...new Set(failed)].join("; "));
    }
  }

  return {
    hold: (mine) => {
      const ids = new Set<string>();
      const covers = (job: ScheduleOf) => {
        if (!ids.has(job.id) && mine(job)) ids.add(job.id);
        return ids.has(job.id);
      };
      holds.add(covers);
      const ended = endHeld(covers);
      // The caller may await it later.
      ended.catch(() => {});
      return { ended, release: () => void holds.delete(covers) };
    },
    held,
    schedule: (jobId) =>
      deps.listJobs().find(({ id }) => id === jobId) ??
      deleted().find(({ id }) => id === jobId),
    track,
    call: (job, what, start) => {
      const done = start();
      if (job) track(job, { what, done });
      return done;
    },
    end: (job, which) => {
      const ended = hostWork
        .endCurrent(job.id, which === "all" ? "all" : "running")
        .catch((err: unknown) =>
          console.error(`[cron] ${job.id}: ending its runs:`, errMessage(err)),
        );
      const left = which === "all" ? { owners: runOwners(job) } : which;
      if (left.owners.length > 0)
        track(
          job,
          leftCommandsWork({ host: hostFor(job.userId), ...left }, ended),
        );
    },
  };
}

// How long a session that is stopped waits for the stop of its turn.
const STOP_TURN_MS = 10_000;

// A run's session as work, and its stop: the turn first, where the engine can
// stop it in place, then the session. An OpenCode session counts as ended at
// its close, while the server still stops the turn.
export function sessionHostWork(session: BackendSession): {
  work: HostWork;
  stop: () => void;
} {
  let turnStopped: Promise<void> | null = null;
  const stop = () => {
    if (turnStopped) return;
    if (!session.canAbortInPlace()) {
      session.close();
      return;
    }
    const late = setTimeout(() => session.close(), STOP_TURN_MS);
    late.unref?.();
    turnStopped = session
      .abort()
      .catch(() => {})
      .then(() => {
        clearTimeout(late);
        session.close();
      });
  };
  return {
    stop,
    work: {
      what: "a schedule's engine",
      done: session.processEnded().then(() => turnStopped),
      end: (force) => (force ? session.close() : stop()),
    },
  };
}
