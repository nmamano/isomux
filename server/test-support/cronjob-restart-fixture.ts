// An office's schedules across restarts, for cronjob-restart.di.test.ts: one
// clock, the real run files, and one manager per server process. A process
// ends by a stop (its stop hook runs and its engines die) or by a crash
// (nothing runs), and the next one reads what is on the disk.
//
// Timers run only when a test moves the clock (Process.advance), each one at
// its own time.
import { join } from "node:path";
import { STATE_ROOT } from "../config.ts";
import { createCronjobManager } from "../cronjob-manager.ts";
import * as cronPersistence from "../cronjob-persistence.ts";
import type { FailureNotice } from "../cronjob-failure-notice.ts";
import type { CronjobRun } from "../../shared/types.ts";
import {
  FakeBackend,
  type FakeBackendConfig,
  type FakeSession,
} from "./fake-backend.ts";
import {
  baseDeps,
  type AddCronjobInput,
  type CronDeps,
} from "./cronjob-manager-fixture.ts";
import { settle } from "./settle.ts";
import { removeStateDir } from "./temp-state.ts";

export const SECOND = 1_000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
const T0 = 1_800_000_000_000;

export interface Clock {
  t: number;
}
export const newClock = (): Clock => ({ t: T0 });

export const LINK = {
  webhookId: "wh_0123456789abcdef",
  webhookName: "pr-review",
  deliveryRowId: "d_00000001",
};

export const clearSchedules = () =>
  removeStateDir(join(STATE_ROOT, "cronjobs"));

// Enough turns for what a timer starts: afterStopShows takes two.
async function loopTurns(): Promise<void> {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
}

// Timers on `clock`, which no real time drives.
function manualTimers(clock: Clock) {
  let nextId = 1;
  const timers = new Map<
    number,
    { at: number; fn: () => void; every?: number }
  >();
  const add = (fn: () => void, ms = 0, every?: number) => {
    timers.set(nextId, {
      at: clock.t + ms,
      fn,
      ...(every ? { every } : {}),
    });
    return nextId++;
  };
  const clear = (id: unknown) => void timers.delete(id as number);
  const scheduler = {
    setTimeout: (fn: () => void, ms?: number) => add(fn, ms),
    clearTimeout: clear,
    setInterval: (fn: () => void, ms: number) => add(fn, ms, ms),
    clearInterval: clear,
  } as unknown as CronDeps["scheduler"];
  return {
    scheduler,
    clear: () => timers.clear(),
    async advance(ms: number) {
      const end = clock.t + ms;
      for (;;) {
        const due = [...timers]
          .filter(([, timer]) => timer.at <= end)
          .sort(([a, x], [b, y]) => x.at - y.at || a - b)[0];
        if (!due) break;
        const [id, timer] = due;
        clock.t = Math.max(clock.t, timer.at);
        // An interval that a jump of the clock passed runs once.
        if (timer.every) timer.at = clock.t + timer.every;
        else timers.delete(id);
        timer.fn();
        await loopTurns();
      }
      clock.t = end;
      await settle();
    },
  };
}

export type Process = Awaited<ReturnType<typeof bootProcess>>;

export interface BootOptions {
  over?: Partial<CronDeps>;
  backend?: FakeBackendConfig;
  // The restore of the agents (startCronjobScheduler). Default: done.
  agentsReady?: Promise<unknown>;
}

/** One server process on the disk as it is, started like a boot. */
export async function bootProcess(clock: Clock, opts: BootOptions = {}) {
  const timers = manualTimers(clock);
  const state = { stopping: false };
  const fake = new FakeBackend({
    // As the engines name them. Unique across processes.
    newSessionId: () => crypto.randomUUID(),
    ...opts.backend,
  });
  const notices: { jobId: string; notice: FailureNotice }[] = [];
  const mgr = createCronjobManager(
    baseDeps({
      resolveBackend: () => fake,
      // The conversations are the fake engine's; the root is never read.
      resolveEnv: () => ({
        CLAUDE_CONFIG_DIR: join(STATE_ROOT, "restart-claude"),
      }),
      persistence: cronPersistence,
      clock: { now: () => clock.t },
      scheduler: timers.scheduler,
      isStopping: () => state.stopping,
      reportFailure: (job, notice) => {
        notices.push({ jobId: job.id, notice });
      },
      ...opts.over,
    }),
  );
  mgr.startCronjobScheduler(opts.agentsReady ?? Promise.resolve());
  await settle();

  const live = (): FakeSession[] => fake.sessions.filter((s) => !s.closed);
  const die = () => {
    for (const s of live())
      s.failStream(
        new Error("Claude Code process terminated by signal SIGTERM"),
      );
  };
  return {
    mgr,
    fake,
    notices,
    state,
    advance: timers.advance,
    runs: (jobId: string): CronjobRun[] => cronPersistence.loadRuns(jobId),
    run: (jobId: string, runId: string): CronjobRun =>
      cronPersistence.findRun(jobId, runId)!,
    /** Jumps to the job's next slot and lets the tick after it fire. */
    async fire(jobId: string): Promise<CronjobRun> {
      const before = cronPersistence.loadRuns(jobId).length;
      const next = mgr.listCronjobs().find((j) => j.id === jobId)!.nextFireAt!;
      clock.t = Math.max(clock.t, next);
      await timers.advance(SECOND);
      const rows = cronPersistence.loadRuns(jobId);
      if (rows.length !== before + 1) throw new Error("the slot did not fire");
      return rows.at(-1)!;
    },
    /** The office gets the stop signal, then its engines die (`die` when the
     *  test kills something else). The process is gone after it. */
    async stop(kill: () => void = die) {
      state.stopping = true;
      mgr.serverStops();
      kill();
      await settle();
      // Whatever the deaths started to wait for finds the stop.
      await timers.advance(2 * SECOND);
      timers.clear();
    },
    /** The engines die first; the signal reaches the office half a second
     *  later. */
    async stopAfterDeaths(kill: () => void = die) {
      kill();
      await settle();
      await timers.advance(SECOND / 2);
      state.stopping = true;
      mgr.serverStops();
      await timers.advance(2 * SECOND);
      timers.clear();
    },
    /** The process is gone, with no hook run. */
    crash() {
      timers.clear();
    },
  };
}

export function jobInput(over: Partial<AddCronjobInput> = {}): AddCronjobInput {
  return {
    name: "Nightly",
    schedule: { type: "interval", minutes: 60 },
    prompt: "do the thing",
    cwd: STATE_ROOT,
    agentType: "claude",
    modelFamily: "opus",
    effort: "medium",
    permissionMode: "bypassPermissions",
    username: "Nil",
    ...over,
  };
}

/** Changes the stored rows of `jobId`, as another writer of the disk. */
export function editRows(jobId: string, change: (row: CronjobRun) => void) {
  const rows = cronPersistence.loadRuns(jobId);
  rows.forEach(change);
  cronPersistence.saveRuns(jobId, rows);
}
