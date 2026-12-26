// The runs of schedules while the host they run on changes: an agent moves to
// another manager (agent-host-move.ts), or a member's own OS user is switched
// on or off (member-user-admin.ts). Each process and call of a run is tracked
// with the schedule as it was at its start, on the AgentHostWork that the
// agents use (agent-host-work.ts), keyed by schedule id.

import { createAgentHostWork, type HostWork } from "./agent-host-work.ts";
import type { BackendSession } from "./backends/types.ts";
import { errMessage } from "../shared/errors.ts";
import type { Cronjob } from "../shared/types.ts";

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
  // stops matching it (it got its new owner).
  hold(mine: (job: Cronjob) => boolean): ScheduleHold;
  // Whether a hold covers `job` now. A fire that only messages an agent
  // starts no process: its caller does not ask.
  held(job: Cronjob): boolean;
  // Tracks work that starts in the same synchronous step, for `job` as it is.
  track(job: Cronjob, work: HostWork): void;
  // Tracks a call until its promise settles; a hold waits for it.
  call<T>(
    job: Cronjob | undefined,
    what: string,
    start: () => Promise<T>,
  ): Promise<T>;
  // Ends what runs for the schedule now, with no hold. "running" (a delete)
  // leaves what its earlier commands left running, still tracked; "all" (an
  // owner on another host) does not.
  end(jobId: string, which: "all" | "running"): void;
}

export interface CronjobHostHoldDeps {
  listJobs: () => readonly Cronjob[];
  // Ends the session and preparing runs of these schedules, each row with
  // the hold's reason, and marks their command runs with it.
  endRuns: (jobIds: readonly string[]) => void;
  // Ends what the finished sessions of these schedules left on their host
  // (left-commands.ts). Rejects when something goes on.
  endLeft: (jobs: readonly Cronjob[]) => Promise<void>;
  // The same as work, once `after` settled.
  leftWork: (job: Cronjob, after: Promise<unknown>) => HostWork;
}

export function createCronjobHostHold(
  deps: CronjobHostHoldDeps,
): CronjobHostHold {
  const hostWork = createAgentHostWork();
  // Each live work and its schedule at the start: a deleted schedule, or one
  // with a new owner since, is still found by who it was started for.
  const started = new Map<HostWork, Cronjob>();
  const holds = new Set<(job: Cronjob) => boolean>();

  const held = (job: Cronjob) => {
    let any = false;
    // Every hold is asked: each keeps the schedules it matched.
    for (const covers of holds) if (covers(job)) any = true;
    return any;
  };

  const track = (job: Cronjob, work: HostWork) => {
    started.set(work, { ...job });
    const end = () => void started.delete(work);
    void work.done.then(end, end);
    hostWork.track(job.id, work);
  };

  async function endHeld(covers: (job: Cronjob) => boolean): Promise<void> {
    for (;;) {
      const ids = new Set(
        [...deps.listJobs(), ...started.values()]
          .filter(covers)
          .map((job) => job.id),
      );
      const busy = [...ids].filter((id) => hostWork.alive(id).length > 0);
      if (busy.length === 0)
        return deps.endLeft(deps.listJobs().filter(covers));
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
      const covers = (job: Cronjob) => {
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
    track,
    call: (job, what, start) => {
      const done = start();
      if (job) track(job, { what, done });
      return done;
    },
    end: (jobId, which) => {
      const ended = hostWork
        .endCurrent(jobId, which)
        .catch((err: unknown) =>
          console.error(`[cron] ${jobId}: ending its runs:`, errMessage(err)),
        );
      const job = deps.listJobs().find(({ id }) => id === jobId);
      if (which === "all" && job) track(job, deps.leftWork(job, ended));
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
