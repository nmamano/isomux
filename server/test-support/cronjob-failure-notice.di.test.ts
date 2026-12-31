// A failing schedule tells someone (task 420faed7), driven through the
// manager with a fake backend, a fake clock and an in-memory store: an
// unattended run that fails reports at the first failure in a row and after
// every 5 more, a completed run clears, and a run a usage limit stopped makes
// the job wait for the reset, also across a restart. The notice text and its
// route are in ../cronjob-failure-notice.test.ts.

import { describe, it, expect, afterEach } from "bun:test";
import { mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { FakeBackend, type FakeSession } from "./fake-backend.ts";
import { makeFakeCronPersistence } from "./fake-cron-persistence.ts";
import * as cronPersistence from "../cronjob-persistence.ts";
import { _testResetTokens } from "../identity/tokens.ts";
import { STATE_ROOT } from "../config.ts";
import { expectWordedText } from "./worded.ts";
import type { Cronjob, CronjobRun } from "../../shared/types.ts";
import { createCronjobManager } from "../cronjob-manager.ts";
import {
  claimUser,
  deleteUserById,
  getUserByName,
  noteUserTimeZone,
} from "../users.ts";
import {
  formatShortZonedTime,
  formatZonedTime,
} from "../../shared/time-zone.ts";
import type { FailureNotice } from "../cronjob-failure-notice.ts";
type CronDeps = Parameters<typeof createCronjobManager>[0];
type CronEvent = Parameters<NonNullable<CronDeps["eventSink"]>>[0];
type Manager = ReturnType<typeof createCronjobManager>;
type AddCronjobInput = Parameters<Manager["addCronjob"]>[0];
type Deliver = NonNullable<CronDeps["deliverToAgent"]>;

const T0 = 1_000_000;
const HOUR = 3_600_000;
const AGENT = "agent-1700000000000-abcd";
const LINK = {
  webhookId: "wh_0123456789abcdef",
  webhookName: "pr-review",
  deliveryRowId: "d_00000001",
};
const BLOCK = "Webhook block";

async function waitFor(pred: () => boolean, label: string) {
  for (let i = 0; i < 400; i++) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`waitFor timed out: ${label}`);
}
const settle = () => new Promise((r) => setTimeout(r, 25));
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

// What each prompt send of the fake does, in order. A send with no step
// left stays in flight.
type Step = "fail" | "gone" | "ok" | { limitResetsAt: number };

function fakeScheduler() {
  const intervals: (() => void)[] = [];
  const scheduler: CronDeps["scheduler"] = {
    setTimeout: (() => 0) as unknown as typeof setTimeout,
    clearTimeout: () => {},
    setInterval: ((fn: () => void) => {
      intervals.push(fn);
      return intervals.length as unknown as ReturnType<typeof setInterval>;
    }) as typeof setInterval,
    clearInterval: () => {},
  };
  return { scheduler, tick: () => intervals[0]() };
}

function jobInput(over: Partial<AddCronjobInput> = {}): AddCronjobInput {
  return {
    name: "Mark main",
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

const sessions: FakeSession[][] = [];
afterEach(() => {
  for (const list of sessions.splice(0)) list.forEach((s) => s.close());
  _testResetTokens();
});

// One office: a manager on `persistence`, started like a boot. `clock` is
// shared so a reboot keeps the time.
function office(opts: {
  persistence?: CronDeps["persistence"];
  clock?: { t: number };
  steps?: Step[];
  over?: Partial<CronDeps>;
}) {
  const persistence = opts.persistence ?? makeFakeCronPersistence();
  const clock = opts.clock ?? { t: T0 };
  const steps = opts.steps ?? [];
  const reports: { jobId: string; notice: FailureNotice }[] = [];
  const clears: string[] = [];
  const events: CronEvent[] = [];
  const fake = new FakeBackend({
    session: {
      onSend: (_text, _att, s) => {
        const step = steps.shift();
        if (step === undefined) return;
        if (step === "ok") s.completeTurn({ text: "done" });
        else if (step === "fail")
          s.completeTurn({ status: "failed", error: "boom" });
        else if (step === "gone")
          s.push({
            kind: "turn_completed",
            status: "failed",
            error: "boom",
            outage: { reason: "model_gone" },
          });
        else {
          s.push({ kind: "usage_limit_stop", resetsAtMs: step.limitResetsAt });
          s.completeTurn({ status: "failed" });
        }
      },
    },
  });
  sessions.push(fake.sessions);
  const sched = fakeScheduler();
  const mgr = createCronjobManager({
    resolveBackend: () => fake,
    resolveEnv: () => ({}),
    resolveEnvironmentKey: () => "test-environment",
    resolveEnvironmentRevision: () => "test-revision",
    resolveUser: () => undefined,
    persistence,
    clock: { now: () => clock.t },
    scheduler: sched.scheduler,
    renderMemoryForPrompt: () => null,
    eventSink: (e) => events.push(clone(e)),
    reportFailure: (job, notice) => {
      reports.push({ jobId: job.id, notice });
    },
    clearFailure: (job) => clears.push(job.id),
    ...opts.over,
  });
  mgr.startCronjobScheduler();
  const jobNow = (id: string): Cronjob =>
    mgr.listCronjobs().find((j) => j.id === id)!;
  const runs = (id: string): CronjobRun[] => mgr.getRunsForCronjob(id);
  const lastRun = (id: string) => runs(id).at(-1)!;
  // Moves the clock just past the job's next slot and ticks; waits for the
  // run that tick started to end.
  async function fireScheduled(id: string) {
    const before = runs(id).length;
    clock.t = jobNow(id).nextFireAt! + 1;
    sched.tick();
    expect(runs(id).length).toBe(before + 1);
    expect(lastRun(id).trigger).toBe("scheduled");
    await waitFor(() => lastRun(id).status !== "running", "run ended");
    await settle();
    return lastRun(id);
  }
  // Like a restart: a new manager on a copy of the stored state.
  // `persistenceOver` replaces store functions for the new manager only (it
  // binds them at construction).
  function reboot(
    more: Omit<Parameters<typeof office>[0], "persistence" | "clock"> & {
      persistenceOver?: Partial<CronDeps["persistence"]>;
    } = {},
  ) {
    persistence.saveCronjobs(clone(persistence.loadCronjobs()));
    for (const id of persistence.listAllCronjobIdsOnDisk())
      persistence.saveRuns(id, clone(persistence.loadRuns(id)));
    const { persistenceOver, ...rest } = more;
    return office({
      ...rest,
      persistence: { ...persistence, ...persistenceOver },
      clock,
    });
  }
  return {
    mgr,
    fake,
    persistence,
    clock,
    steps,
    reports,
    clears,
    events,
    tick: sched.tick,
    jobNow,
    runs,
    lastRun,
    fireScheduled,
    reboot,
  };
}

describe("a failing schedule reports, then every 5 failures in a row", () => {
  it("reports the 1st and the 6th scheduled failure, not the 2nd to 5th", async () => {
    const o = office({ steps: Array(7).fill("fail") });
    const job = o.mgr.addCronjob(jobInput());
    const counts: number[] = [];
    for (let i = 0; i < 7; i++) {
      const run = await o.fireScheduled(job.id);
      expect(run.status).toBe("failed");
      counts.push(o.reports.length);
    }
    expect(counts).toEqual([1, 1, 1, 1, 1, 2, 2]);
    expect(o.reports.map((r) => r.jobId)).toEqual([job.id, job.id]);
    expect(o.reports[0].notice.agentBody).toContain("boom");
    expect(o.reports[0].notice.memberBody).toContain("boom");
    expect(o.clears.length).toBe(0);
  });

  it("a completed scheduled run clears and starts the count again", async () => {
    const o = office({ steps: ["fail", "fail", "ok", "fail"] });
    const job = o.mgr.addCronjob(jobInput());
    await o.fireScheduled(job.id);
    await o.fireScheduled(job.id);
    expect(o.reports.length).toBe(1);
    expect((await o.fireScheduled(job.id)).status).toBe("completed");
    expect(o.clears).toEqual([job.id]);
    await o.fireScheduled(job.id);
    expect(o.reports.length).toBe(2);
  });

  it("a Run now that fails reports nothing; one that completes clears and starts the count again", async () => {
    const o = office({ steps: ["fail", "fail", "ok", "fail"] });
    const job = o.mgr.addCronjob(jobInput());
    await o.fireScheduled(job.id);
    expect(o.reports.length).toBe(1);
    const manualFail = o.mgr.runCronjobNow(job.id, "Nil")!;
    await waitFor(
      () => o.mgr.findRun(job.id, manualFail.id)?.status === "failed",
      "manual run failed",
    );
    await settle();
    expect(o.reports.length).toBe(1);
    const manualOk = o.mgr.runCronjobNow(job.id, "Nil")!;
    await waitFor(
      () => o.mgr.findRun(job.id, manualOk.id)?.status === "completed",
      "manual run completed",
    );
    await settle();
    expect(o.clears).toEqual([job.id]);
    await o.fireScheduled(job.id);
    expect(o.reports.length).toBe(2);
  });

  it("a webhook run that fails reports", async () => {
    const o = office({ steps: ["fail"] });
    const job = o.mgr.addCronjob(jobInput());
    const run = o.mgr.runCronjobFromWebhook(job.id, LINK, BLOCK)!;
    await waitFor(
      () => o.mgr.findRun(job.id, run.id)?.status === "failed",
      "webhook run failed",
    );
    await settle();
    expect(o.reports.map((r) => r.jobId)).toEqual([job.id]);
  });

  it("a run that fails at its start (missing folder) reports", async () => {
    const root = mkdtempSync(join(tmpdir(), "isomux-cron-notice-"));
    try {
      const o = office({});
      const job = o.mgr.addCronjob(jobInput({ cwd: join(root, "gone") }));
      const run = await o.fireScheduled(job.id);
      expect(run.status).toBe("failed");
      expect(o.fake.createSessionCount).toBe(0);
      expect(o.reports.map((r) => r.jobId)).toEqual([job.id]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("a scheduled message to an agent that is gone reports", async () => {
    let sends = 0;
    const deliverToAgent: Deliver = async () => {
      sends++;
      return { ok: false, reason: "That agent no longer exists." };
    };
    const o = office({ over: { deliverToAgent } });
    const job = o.mgr.addCronjob(
      jobInput({ target: { kind: "agent", agentId: AGENT } }),
    );
    const run = await o.fireScheduled(job.id);
    expect(sends).toBe(1);
    expect(run.status).toBe("failed");
    expect(o.reports.map((r) => r.jobId)).toEqual([job.id]);
  });
});

describe("every way a run fails at its start reports", () => {
  it("a session whose environment cannot be read reports", async () => {
    const o = office({
      over: {
        resolveEnv: () => {
          throw new Error("bad env file");
        },
      },
    });
    const job = o.mgr.addCronjob(jobInput());
    const run = await o.fireScheduled(job.id);
    expect(run.status).toBe("failed");
    expect(o.fake.createSessionCount).toBe(0);
    expect(o.reports.map((r) => r.jobId)).toEqual([job.id]);
  });

  it("a session that cannot be created reports", async () => {
    const broken = Object.create(new FakeBackend()) as FakeBackend;
    broken.createSession = () => {
      throw new Error("spawn failed");
    };
    const b = office({ over: { resolveBackend: () => broken } });
    const job = b.mgr.addCronjob(jobInput());
    const run = await b.fireScheduled(job.id);
    expect(run.status).toBe("failed");
    expect(b.reports.map((r) => r.jobId)).toEqual([job.id]);
  });

  it("a command job the limits refuse reports", async () => {
    const o = office({
      over: { limitRefusal: () => "Refused by the limits." },
    });
    const job = o.mgr.addCronjob(
      jobInput({ target: { kind: "agent", agentId: AGENT }, command: "true" }),
    );
    const run = await o.fireScheduled(job.id);
    expect(run.status).toBe("failed");
    expect(run.commandSnapshot).toBe("true");
    expect(o.reports.map((r) => r.jobId)).toEqual([job.id]);
  });
});

// Task 454d4d15 (opencode-outages.ts).
describe("the shared card of an OpenCode cause", () => {
  it("hears of each run's cause, also of a manual run and one with no notice due, and of a good turn with its own start", async () => {
    const heard: unknown[] = [];
    const onCard: boolean[] = [];
    let covers = false;
    const o = office({
      steps: ["gone", "gone", "gone", "fail", "ok"],
      over: {
        openCodeOutages: {
          failed: ({ item, model, reason }) => {
            heard.push([reason, item, model]);
            return covers;
          },
          works: ({ model, startedAt }) =>
            heard.push(["works", model, startedAt]),
        },
        reportFailure: (_job, _notice, covered) => {
          onCard.push(covered);
        },
      },
    });
    const model = "opencode/paid-model";
    const job = o.mgr.addCronjob(
      jobInput({ agentType: "opencode", modelFamily: model }),
    );
    const item = { kind: "schedule", id: job.id };
    const gone = ["model_gone", item, model];
    await o.fireScheduled(job.id);
    await o.fireScheduled(job.id);
    expect(heard).toEqual([gone, gone]);
    const manual = o.mgr.runCronjobNow(job.id, "Nil")!;
    await waitFor(
      () => o.mgr.findRun(job.id, manual.id)?.status === "failed",
      "manual run failed",
    );
    expect(heard).toEqual([gone, gone, gone]);
    // A failure of the run's own says nothing of the model.
    const run = await o.fireScheduled(job.id);
    expect(heard).toHaveLength(3);

    o.clock.t += HOUR;
    const sent = await o.mgr.sendRunMessage(job.id, run.id, "again", "Nil");
    expect(sent.ok).toBe(true);
    await waitFor(() => o.lastRun(job.id).status === "completed", "follow-up");
    expect(heard.slice(3)).toEqual([["works", model, o.clock.t]]);
    expect(run.startedAt).toBeLessThan(o.clock.t);

    // The answer reaches the notice.
    expect(onCard).toEqual([false]);
    covers = true;
    o.steps.push("gone");
    await o.fireScheduled(job.id);
    expect(onCard).toEqual([false, true]);
  });
});

describe("a run end reports once, and only at its first end", () => {
  it("a follow-up on a failed scheduled run that fails again reports nothing more", async () => {
    const o = office({ steps: ["fail", "fail"] });
    const job = o.mgr.addCronjob(jobInput());
    const run = await o.fireScheduled(job.id);
    expect(o.reports.length).toBe(1);
    o.clock.t += 1_000;
    const sent = await o.mgr.sendRunMessage(job.id, run.id, "again", "Nil");
    expect(sent.ok).toBe(true);
    // The ENABLING CONDITION: the follow-up resumed the run, and the row
    // ended again, still a scheduled row.
    expect(o.fake.resumeSessionCount).toBe(1);
    await waitFor(
      () =>
        o.events.filter(
          (e) =>
            e.type === "cronjob_run_updated" &&
            e.run.id === run.id &&
            e.run.status === "failed",
        ).length === 2,
      "the follow-up ended the run",
    );
    await settle();
    expect(o.lastRun(job.id).trigger).toBe("scheduled");
    expect(o.reports.length).toBe(1);
  });

  it("after a restart, a refused follow-up that puts a failed scheduled run back reports nothing", async () => {
    const a = office({ steps: ["fail"] });
    const job = a.mgr.addCronjob(jobInput());
    const run = await a.fireScheduled(job.id);
    expect(a.reports.length).toBe(1);

    // The restarted office cannot write the follow-up to the transcript.
    const b = a.reboot({ persistenceOver: { appendRunLog: () => false } });
    b.clock.t += 1_000;
    const sent = await b.mgr.sendRunMessage(job.id, run.id, "again", "Nil");
    // The ENABLING CONDITION: the run was reopened and then put back to
    // its failed end, and both were announced.
    expect(sent.ok).toBe(false);
    expect(
      b.events
        .filter((e) => e.type === "cronjob_run_updated" && e.run.id === run.id)
        .map((e) => (e as { run: CronjobRun }).run.status),
    ).toEqual(["running", "failed"]);
    await settle();
    expect(b.reports.length).toBe(0);
    expect(b.clears.length).toBe(0);
  });

  it("a run a restart cut does not shift the count: the next failure is the first", async () => {
    // Office A starts a run that never ends; the restart ends it.
    const a = office({});
    const job = a.mgr.addCronjob(jobInput());
    a.clock.t = a.jobNow(job.id).nextFireAt! + 1;
    a.tick();
    expect(a.lastRun(job.id).status).toBe("running");

    const b = a.reboot({ steps: ["fail"] });
    // The ENABLING CONDITION: the boot ended the cut run as failed.
    const cut = b.runs(job.id)[0];
    expect(cut.status).toBe("failed");
    expectWordedText(
      cut.errorReason ?? undefined,
      cut.errorReasonMessage,
      "systemEntries.scheduleRun.serverRestarted",
    );
    expect(b.reports.length).toBe(0);
    await b.fireScheduled(job.id);
    expect(b.reports.map((r) => r.jobId)).toEqual([job.id]);
  });

  it("deleting a job with a scheduled run in flight reports nothing", async () => {
    const o = office({});
    const job = o.mgr.addCronjob(jobInput());
    o.clock.t = o.jobNow(job.id).nextFireAt! + 1;
    o.tick();
    await settle();
    const run = o.lastRun(job.id);
    expect(run.status).toBe("running");
    expect(o.mgr.deleteCronjob(job.id)).toBe(true);
    await settle();
    // The ENABLING CONDITION: the deletion ended the run failed.
    expect(o.mgr.findRun(job.id, run.id)?.status).toBe("failed");
    expect(o.reports.length).toBe(0);
    expect(o.clears.length).toBe(0);
  });
});

describe("a notice that throws does not break the run's end", () => {
  it("a throwing reportFailure leaves one error line, and the start-failure tick does not throw", async () => {
    const root = mkdtempSync(join(tmpdir(), "isomux-cron-notice-"));
    try {
      let calls = 0;
      const o = office({
        steps: ["fail"],
        over: {
          reportFailure: () => {
            calls++;
            throw new Error("pager down");
          },
        },
      });
      const job = o.mgr.addCronjob(jobInput());
      const run = await o.fireScheduled(job.id);
      expect(calls).toBe(1);
      expect(run.status).toBe("failed");
      // Only the turn's own error line. The stream consumer drops a throw
      // after the run's end, so this part cannot see a missing catch; the
      // tick below is where such a throw escapes (to the setInterval).
      const errorLines = o.events.filter(
        (e) => e.type === "log_entry" && e.entry.kind === "error",
      );
      expect(errorLines.length).toBe(1);

      const gone = o.mgr.addCronjob(
        jobInput({ name: "Gone", cwd: join(root, "gone") }),
      );
      o.clock.t = o.jobNow(gone.id).nextFireAt! + 1;
      // A throw out of the tick fails the test here.
      o.tick();
      await settle();
      expect(calls).toBe(2);
      expect(o.lastRun(gone.id).status).toBe("failed");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("a throwing clearFailure leaves the completed run as it is", async () => {
    let calls = 0;
    const o = office({
      steps: ["ok"],
      over: {
        clearFailure: () => {
          calls++;
          throw new Error("asks down");
        },
      },
    });
    const job = o.mgr.addCronjob(jobInput());
    const run = await o.fireScheduled(job.id);
    expect(calls).toBe(1);
    expect(run.status).toBe("completed");
    expect(
      o.events.filter((e) => e.type === "log_entry" && e.entry.kind === "error")
        .length,
    ).toBe(0);
  });
});

describe("a run a usage limit stopped makes the job wait for the reset", () => {
  // Hourly job; the limit resets 5.5 hours after the fire, so the first
  // slot at or after the reset is the 6th hour after the fire.
  async function stoppedByLimit() {
    const o = office({});
    const job = o.mgr.addCronjob(jobInput());
    const firedAt = o.jobNow(job.id).nextFireAt! + 1;
    const resetsAt = firedAt + 5.5 * HOUR;
    o.steps.push({ limitResetsAt: resetsAt });
    const run = await o.fireScheduled(job.id);
    expect(run.status).toBe("failed");
    expect(o.clock.t).toBe(firedAt);
    return { o, job, firedAt, resetsAt, waitSlot: firedAt + 6 * HOUR };
  }

  it("moves the next run to the first slot after the reset, and the notice names the reset", async () => {
    const { o, job, resetsAt, waitSlot } = await stoppedByLimit();
    expect(o.jobNow(job.id).nextFireAt).toBe(waitSlot);
    expect(o.jobNow(job.id).limitWaitUntil).toBe(resetsAt);
    // The UI hears about the new slot.
    const announced = o.events
      .filter((e) => e.type === "cronjob_updated")
      .map((e) => (e as { cronjob: Cronjob }).cronjob.nextFireAt);
    expect(announced.at(-1)).toBe(waitSlot);
    expect(o.reports.length).toBe(1);
    expect(o.reports[0].notice.agentBody).not.toContain(
      new Date(resetsAt).toISOString(),
    );
    expect(o.reports[0].notice.memberBody).not.toContain(
      new Date(resetsAt).toISOString(),
    );
  });

  it("the notice names the reset in the zone of the job's owner (task 2f7ee072)", async () => {
    const owner = claimUser("Zoned Job Owner");
    try {
      expect(noteUserTimeZone(owner.id, "Pacific/Auckland")).not.toBeNull();
      const o = office({ over: { resolveUser: getUserByName } });
      const job = o.mgr.addCronjob(jobInput({ username: owner.name }));
      expect(o.jobNow(job.id).userId).toBe(owner.id);
      const firedAt = o.jobNow(job.id).nextFireAt! + 1;
      const resetsAt = firedAt + 5.5 * HOUR;
      o.steps.push({ limitResetsAt: resetsAt });
      expect((await o.fireScheduled(job.id)).status).toBe("failed");
      expect(o.reports.length).toBe(1);
      expect(o.reports[0].notice.agentBody).toContain(
        formatZonedTime(resetsAt, "Pacific/Auckland"),
      );
      expect(o.reports[0].notice.memberBody).toContain(
        formatShortZonedTime(resetsAt, "Pacific/Auckland"),
      );
    } finally {
      deleteUserById(owner.id);
    }
  });

  it("the slots before the reset fire nothing, the wait slot fires, and the wait is then dropped", async () => {
    const { o, job, firedAt, waitSlot } = await stoppedByLimit();
    const before = o.runs(job.id).length;
    for (let h = 1; h <= 5; h++) {
      o.clock.t = firedAt + h * HOUR + 1;
      o.tick();
    }
    expect(o.runs(job.id).length).toBe(before);
    o.steps.push("ok");
    const run = await o.fireScheduled(job.id);
    expect(run.startedAt).toBe(waitSlot + 1);
    expect(o.jobNow(job.id).limitWaitUntil).toBeUndefined();
    expect(o.jobNow(job.id).nextFireAt).toBe(waitSlot + 1 + HOUR);
  });

  it("the wait survives a restart", async () => {
    const { o, job, firedAt, waitSlot } = await stoppedByLimit();
    const b = o.reboot();
    expect(b.jobNow(job.id).nextFireAt).toBe(waitSlot);
    const before = b.runs(job.id).length;
    b.clock.t = firedAt + HOUR + 1;
    b.tick();
    expect(b.runs(job.id).length).toBe(before);
  });

  it("a member's change of the schedule drops the wait", async () => {
    const { o, job, firedAt } = await stoppedByLimit();
    o.mgr.updateCronjob(job.id, {
      schedule: { type: "interval", minutes: 30 },
    });
    expect(o.jobNow(job.id).limitWaitUntil).toBeUndefined();
    expect(o.jobNow(job.id).nextFireAt!).toBeLessThan(firedAt + HOUR);
  });

  it("a Run now that a usage limit stops also moves the next scheduled run", async () => {
    const o = office({});
    const job = o.mgr.addCronjob(jobInput());
    const slot = o.jobNow(job.id).nextFireAt!;
    const resetsAt = slot + 2.5 * HOUR;
    o.steps.push({ limitResetsAt: resetsAt });
    const run = o.mgr.runCronjobNow(job.id, "Nil")!;
    await waitFor(
      () => o.mgr.findRun(job.id, run.id)?.status === "failed",
      "manual run failed",
    );
    await settle();
    expect(o.jobNow(job.id).nextFireAt!).toBeGreaterThanOrEqual(resetsAt);
    expect(o.jobNow(job.id).limitWaitUntil).toBe(resetsAt);
    // A manual failure tells nobody.
    expect(o.reports.length).toBe(0);
  });
});

// A disk that refuses a write (a full disk) at the end of a run (task
// 1a0756f5): the end of the row waits in memory and each tick saves it again,
// and only then the run shows as ended and its notice goes out. The store is
// the real one, on the test's state folder.
const CRON_DIR = join(STATE_ROOT, "cronjobs");
const runsFile = (jobId: string) => join(CRON_DIR, jobId, "runs.json");

// Fails each write of the file: a directory stands where the atomic write
// puts its temp file. The file stays readable. Returns the undo.
function blockWrite(path: string): () => void {
  mkdirSync(`${path}.tmp`, { recursive: true });
  return () => rmSync(`${path}.tmp`, { recursive: true, force: true });
}
// Fails each read of the file. Returns the undo.
function blockRead(path: string): () => void {
  renameSync(path, `${path}.aside`);
  mkdirSync(path);
  return () => {
    rmSync(path, { recursive: true, force: true });
    renameSync(`${path}.aside`, path);
  };
}

const MINUTE = 60_000;
type Office = ReturnType<typeof office>;

// A tick one minute later: before the next slot of an hourly job.
function tickLater(o: Office) {
  o.clock.t += MINUTE;
  o.tick();
}
// The scheduled run of the job's next slot, in flight: no step is scripted.
async function liveScheduled(o: Office, jobId: string) {
  o.clock.t = o.jobNow(jobId).nextFireAt! + 1;
  o.tick();
  const run = o.lastRun(jobId);
  expect(run.status).toBe("running");
  const session = o.fake.sessions.at(-1)!;
  await waitFor(() => session.sent.length === 1, "prompt sent");
  return { run, session };
}
async function liveWebhook(o: Office, jobId: string) {
  const run = o.mgr.runCronjobFromWebhook(jobId, LINK, BLOCK)!;
  const session = o.fake.sessions.at(-1)!;
  await waitFor(() => session.sent.length === 1, "prompt sent");
  return { run, session };
}
// Ends the turn and waits until the manager closed the run's session.
async function endTurn(session: FakeSession, status: "failed" | "completed") {
  session.completeTurn(
    status === "failed"
      ? { status, text: "partial", error: "boom" }
      : { text: "done" },
  );
  await waitFor(() => session.closed, "the run ended");
  await settle();
}
const announced = (o: Office, runId: string) =>
  o.events.flatMap((e) =>
    e.type === "cronjob_run_updated" && e.run.id === runId
      ? [e.run.status]
      : [],
  );

describe("the end of a run that the disk refuses is saved at a later tick", () => {
  afterEach(() => rmSync(CRON_DIR, { recursive: true, force: true }));
  const onDisk = (opts: Omit<Parameters<typeof office>[0], "persistence">) =>
    office({ persistence: cronPersistence, ...opts });

  for (const [what, block] of [
    ["written", blockWrite],
    ["read", blockRead],
  ] as const)
    it(`runs.json cannot be ${what}: the run reads running and tells nobody, then one tick saves its end and one notice goes out`, async () => {
      const o = onDisk({});
      const job = o.mgr.addCronjob(jobInput());
      const { run, session } = await liveScheduled(o, job.id);
      const endedAt = o.clock.t;
      const unblock = block(runsFile(job.id));
      await endTurn(session, "failed");
      tickLater(o);
      tickLater(o);
      expect(announced(o, run.id)).not.toContain("failed");
      expect(o.reports.length).toBe(0);
      unblock();
      expect(o.lastRun(job.id).status).toBe("running");

      tickLater(o);
      // The end as it was, not as the tick found it.
      expect(o.lastRun(job.id)).toMatchObject({
        id: run.id,
        status: "failed",
        endedAt,
        errorReason: "boom",
        previewText: "partial",
      });
      expect(o.reports.length).toBe(1);
      expect(o.reports[0].notice.agentBody).toContain(run.id);
      tickLater(o);
      tickLater(o);
      expect(announced(o, run.id).filter((s) => s === "failed").length).toBe(1);
      expect(o.reports.length).toBe(1);
    });

  it("a session that cannot start while the disk is full: its end waits too", async () => {
    for (const stage of ["environment", "session"] as const) {
      let unblock: (() => void) | null = null;
      let jobId = "";
      const failStart = () => {
        unblock = blockWrite(runsFile(jobId));
        throw new Error("no start");
      };
      const broken = Object.create(new FakeBackend()) as FakeBackend;
      broken.createSession = failStart;
      const o = onDisk({
        over:
          stage === "environment"
            ? { resolveEnv: failStart }
            : { resolveBackend: () => broken },
      });
      jobId = o.mgr.addCronjob(jobInput()).id;
      o.clock.t = o.jobNow(jobId).nextFireAt! + 1;
      o.tick();
      await settle();
      expect([stage, o.reports.length]).toEqual([stage, 0]);
      unblock!();
      expect([stage, o.lastRun(jobId).status]).toEqual([stage, "running"]);
      tickLater(o);
      expect([stage, o.lastRun(jobId).status, o.reports.length]).toEqual([
        stage,
        "failed",
        1,
      ]);
    }
  });

  it("the ends of a job are saved in the order they came: one notice for two failures, then the completed run clears", async () => {
    const calls: string[] = [];
    const o = onDisk({
      over: {
        reportFailure: () => void calls.push("report"),
        clearFailure: () => void calls.push("clear"),
      },
    });
    const job = o.mgr.addCronjob(jobInput());
    const a = await liveScheduled(o, job.id);
    const b = await liveWebhook(o, job.id);
    const c = await liveWebhook(o, job.id);
    const unblock = blockWrite(runsFile(job.id));
    await endTurn(a.session, "failed");
    await endTurn(b.session, "failed");
    await endTurn(c.session, "completed");
    expect(calls).toEqual([]);
    unblock();
    tickLater(o);
    expect(o.runs(job.id).map((r) => r.status)).toEqual([
      "failed",
      "failed",
      "completed",
    ]);
    expect(calls).toEqual(["report", "clear"]);
  });

  // An almost full disk can refuse a long row and take a short one. MUTANT:
  // no `blocked` in createRunEnds (dies on the first calls check: the clear
  // comes before the report).
  it("an end that cannot be saved holds back the later ends of its job", async () => {
    const calls: string[] = [];
    let refused = "";
    const o = office({
      persistence: {
        ...cronPersistence,
        updateRunOrThrow: (jobId, runId, change) => {
          if (runId === refused) throw new Error("ENOSPC");
          return cronPersistence.updateRunOrThrow(jobId, runId, change);
        },
      },
      over: {
        reportFailure: () => void calls.push("report"),
        clearFailure: () => void calls.push("clear"),
      },
    });
    const job = o.mgr.addCronjob(jobInput());
    const a = await liveWebhook(o, job.id);
    const b = await liveWebhook(o, job.id);
    refused = a.run.id;
    await endTurn(a.session, "failed");
    await endTurn(b.session, "completed");
    tickLater(o);
    expect(calls).toEqual([]);
    refused = "";
    tickLater(o);
    expect(calls).toEqual(["report", "clear"]);
  });

  it("a run that starts before the next tick saves the waiting end first, so its own failure counts from it", async () => {
    let refusal: string | null = null;
    const o = onDisk({
      steps: ["fail"],
      over: { limitRefusal: () => refusal },
    });
    const job = o.mgr.addCronjob(jobInput());
    await o.fireScheduled(job.id);
    expect(o.reports.length).toBe(1);
    const { session } = await liveWebhook(o, job.id);
    const unblock = blockWrite(runsFile(job.id));
    await endTurn(session, "completed");
    expect(o.clears.length).toBe(0);
    unblock();
    refusal = "Refused by the limits.";
    const refused = o.mgr.runCronjobFromWebhook(job.id, LINK, BLOCK)!;
    expect(refused.status).toBe("failed");
    expect(o.runs(job.id).map((r) => r.status)).toEqual([
      "failed",
      "completed",
      "failed",
    ]);
    // The refused run is the first failure after a completed one.
    expect(o.clears).toEqual([job.id]);
    expect(o.reports.length).toBe(2);
  });

  it("a job whose file stays blocked does not hold back the end of another job", async () => {
    const o = onDisk({});
    const stuck = o.mgr.addCronjob(jobInput({ name: "Stuck" }));
    const free = o.mgr.addCronjob(jobInput({ name: "Free" }));
    const a = await liveWebhook(o, stuck.id);
    const b = await liveWebhook(o, free.id);
    const unblockStuck = blockWrite(runsFile(stuck.id));
    const unblockFree = blockWrite(runsFile(free.id));
    await endTurn(a.session, "failed");
    await endTurn(b.session, "failed");
    unblockFree();
    tickLater(o);
    expect(o.lastRun(stuck.id).status).toBe("running");
    expect(o.lastRun(free.id).status).toBe("failed");
    expect(o.reports.map((r) => r.jobId)).toEqual([free.id]);
    unblockStuck();
    tickLater(o);
    expect(o.lastRun(stuck.id).status).toBe("failed");
    expect(o.reports.map((r) => r.jobId)).toEqual([free.id, stuck.id]);
  });

  it("a listener that throws at a late save stops neither the other ends nor the due slots, and the end is not sent again", async () => {
    let throwFor = "";
    let thrown = 0;
    const o = onDisk({
      over: {
        eventSink: (e) => {
          if (
            e.type === "cronjob_run_updated" &&
            e.run.id === throwFor &&
            e.run.status === "failed"
          ) {
            thrown++;
            throw new Error("listener down");
          }
        },
      },
    });
    const first = o.mgr.addCronjob(jobInput({ name: "First" }));
    const second = o.mgr.addCronjob(jobInput({ name: "Second" }));
    const a = await liveWebhook(o, first.id);
    const b = await liveWebhook(o, second.id);
    throwFor = a.run.id;
    const unblock = [first, second].map((j) => blockWrite(runsFile(j.id)));
    await endTurn(a.session, "failed");
    await endTurn(b.session, "failed");
    expect(thrown).toBe(0);
    for (const undo of unblock) undo();
    // Both jobs' first slot is due at this tick.
    o.clock.t = o.jobNow(second.id).nextFireAt! + 1;
    o.tick();
    expect(thrown).toBe(1);
    for (const j of [first, second])
      expect(o.runs(j.id).map((r) => [r.trigger, r.status])).toEqual([
        ["webhook", "failed"],
        ["scheduled", "running"],
      ]);
    // The job whose listener threw is told about too.
    expect(o.reports.map((r) => r.jobId)).toEqual([first.id, second.id]);
    tickLater(o);
    expect(thrown).toBe(1);
    expect(o.reports.length).toBe(2);
  });

  it("the end of a deleted job's run is still saved, and tells nobody", async () => {
    for (const endedBy of ["turn", "delete"] as const) {
      const o = onDisk({});
      const job = o.mgr.addCronjob(jobInput());
      const { run, session } = await liveScheduled(o, job.id);
      const unblock = blockWrite(runsFile(job.id));
      if (endedBy === "turn") await endTurn(session, "failed");
      expect(o.mgr.deleteCronjob(job.id)).toBe(true);
      await settle();
      expect([endedBy, session.closed]).toEqual([endedBy, true]);
      unblock();
      expect(o.mgr.findRun(job.id, run.id)?.status).toBe("running");
      tickLater(o);
      expect([endedBy, o.mgr.findRun(job.id, run.id)?.status]).toEqual([
        endedBy,
        "failed",
      ]);
      expect(o.reports.length).toBe(0);
    }
  });

  it("a usage-limit stop holds the job back at once, before its row is saved", async () => {
    const o = onDisk({});
    const job = o.mgr.addCronjob(jobInput());
    const { session } = await liveScheduled(o, job.id);
    const resetsAt = o.clock.t + 5.5 * HOUR;
    const unblock = blockWrite(runsFile(job.id));
    session.push({ kind: "usage_limit_stop", resetsAtMs: resetsAt });
    await endTurn(session, "failed");
    expect(o.lastRun(job.id).status).toBe("running");
    expect(o.jobNow(job.id).limitWaitUntil).toBe(resetsAt);
    expect(o.jobNow(job.id).nextFireAt!).toBeGreaterThanOrEqual(resetsAt);
    unblock();
    tickLater(o);
    expect(o.reports.length).toBe(1);
    expect(o.reports[0].notice.agentBody).toContain(
      formatZonedTime(resetsAt, null),
    );
  });

  it("a follow-up whose reopen cannot be saved is refused: nothing is sent and the run stays as it was", async () => {
    const o = onDisk({ steps: ["fail"] });
    const job = o.mgr.addCronjob(jobInput());
    const before = await o.fireScheduled(job.id);
    const unblock = blockWrite(runsFile(job.id));
    const sent = await o.mgr.sendRunMessage(job.id, before.id, "again", "Nil");
    await settle();
    unblock();
    expect(sent.ok).toBe(false);
    expect(
      o.fake.sessions.filter((s) => s.isResume).flatMap((s) => s.sent),
    ).toEqual([]);
    tickLater(o);
    expect(o.lastRun(job.id)).toEqual(before);
    expect(o.reports.length).toBe(1);
    // The run is free again.
    const retry = await o.mgr.sendRunMessage(job.id, before.id, "again", "Nil");
    expect(retry.ok).toBe(true);
  });

  it("a refused follow-up whose run cannot be put back is put back at a later tick, with no notice", async () => {
    let unblock: (() => void) | null = null;
    const o = office({
      persistence: {
        ...cronPersistence,
        // The disk fills after the reopen: the message is not saved, and the
        // ended fields cannot be written back.
        appendRunLog: (jobId, runId, sessionId, entry) => {
          if (entry.kind === "user_message") {
            unblock ??= blockWrite(runsFile(jobId));
            return false;
          }
          return cronPersistence.appendRunLog(jobId, runId, sessionId, entry);
        },
      },
      steps: ["fail"],
    });
    const job = o.mgr.addCronjob(jobInput());
    const before = await o.fireScheduled(job.id);
    o.clock.t += 1_000;
    const sent = await o.mgr.sendRunMessage(job.id, before.id, "again", "Nil");
    expect(sent.ok).toBe(false);
    unblock!();
    expect(o.lastRun(job.id).status).toBe("running");
    tickLater(o);
    expect(o.lastRun(job.id)).toEqual(before);
    expect(o.reports.length).toBe(1);
    expect(o.clears.length).toBe(0);
  });
});

// The notice needs the disk too (the agent's queue, the member's ask):
// reportFailure answers false when it could not be saved.
describe("a notice that cannot be saved goes out at a later tick", () => {
  // `take` answers each try.
  function noticeOffice(take: () => boolean, steps: Step[] = ["fail"]) {
    const tries: { job: Cronjob; notice: FailureNotice; taken: boolean }[] = [];
    const o = office({
      steps,
      over: {
        reportFailure: (job, notice) => {
          const taken = take();
          tries.push({ job: clone(job), notice, taken });
          return taken;
        },
      },
    });
    return { o, tries };
  }

  it("tries once per tick until it is taken, for the job as it is then, and never again", async () => {
    let free = false;
    const { o, tries } = noticeOffice(() => free);
    const job = o.mgr.addCronjob(jobInput());
    const run = await o.fireScheduled(job.id);
    expect(run.status).toBe("failed");
    expect(tries.length).toBe(1);
    tickLater(o);
    expect(tries.length).toBe(2);
    o.mgr.updateCronjob(job.id, { name: "Renamed" });
    free = true;
    tickLater(o);
    expect(tries.map((t) => [t.job.name, t.taken])).toEqual([
      ["Mark main", false],
      ["Mark main", false],
      ["Renamed", true],
    ]);
    expect(tries[2].notice.agentBody).toContain(run.id);
    tickLater(o);
    expect(tries.length).toBe(3);
  });

  it("a completed run and a deleted job drop the waiting notice", async () => {
    for (const end of ["completed", "deleted"] as const) {
      const { o, tries } = noticeOffice(() => false, ["fail", "ok"]);
      const job = o.mgr.addCronjob(jobInput());
      await o.fireScheduled(job.id);
      tickLater(o);
      expect([end, tries.length]).toEqual([end, 2]);
      if (end === "completed")
        expect((await o.fireScheduled(job.id)).status).toBe("completed");
      else expect(o.mgr.deleteCronjob(job.id)).toBe(true);
      const before = tries.length;
      tickLater(o);
      tickLater(o);
      expect([end, tries.length]).toEqual([end, before]);
    }
  });

  it("a newer notice of the job takes the place of the waiting one", async () => {
    let free = false;
    const { o, tries } = noticeOffice(() => free, Array(6).fill("fail"));
    const job = o.mgr.addCronjob(jobInput());
    let last: CronjobRun | null = null;
    for (let i = 0; i < 6; i++) last = await o.fireScheduled(job.id);
    free = true;
    tickLater(o);
    tickLater(o);
    const taken = tries.filter((t) => t.taken);
    expect(taken.length).toBe(1);
    expect(taken[0].notice.agentBody).toContain(last!.id);
  });

  it("names the usage-limit reset only while the reset is still to come", async () => {
    const { o, tries } = noticeOffice(() => false, []);
    const job = o.mgr.addCronjob(jobInput());
    const resetsAt = o.jobNow(job.id).nextFireAt! + 1 + 5.5 * HOUR;
    o.steps.push({ limitResetsAt: resetsAt });
    await o.fireScheduled(job.id);
    const reset = formatZonedTime(resetsAt, null);
    tickLater(o);
    expect(tries.at(-1)!.notice.agentBody).toContain(reset);
    // After the reset and before the slot the job waits for.
    o.clock.t = resetsAt + MINUTE;
    const before = tries.length;
    o.tick();
    expect(tries.length).toBe(before + 1);
    expect(tries.at(-1)!.notice.agentBody).not.toContain(reset);
  });
});
