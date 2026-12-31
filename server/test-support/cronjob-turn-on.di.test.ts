// A job turned back on waits for its next slot (task 2c05920a). The slots
// that passed while it was off do not run, and nextFireAt shows that next
// slot. Through the real manager with a fake clock and a fake scheduler.

import { describe, expect, it } from "bun:test";
import { STATE_ROOT } from "../config.ts";
import { createCronjobManager } from "../cronjob-manager.ts";
import { stopWaitsOver } from "./cronjob-manager-fixture.ts";
import { FakeBackend } from "./fake-backend.ts";
import { makeFakeCronPersistence } from "./fake-cron-persistence.ts";

type AddCronjobInput = Parameters<
  ReturnType<typeof createCronjobManager>["addCronjob"]
>[0];

const FIXED_NOW = 1_000_000;

describe("CronjobManager: a schedule turned back on", () => {
  const MINUTE_MS = 60 * 1000;
  const HOUR_MS = 60 * MINUTE_MS;
  const settle = () => new Promise((r) => setTimeout(r, 25));

  // A job that messages an agent: a run is one deliverToAgent call, with no
  // session to close.
  function world(start: number) {
    const clock = { t: start };
    const intervals: (() => void)[] = [];
    const mgr = createCronjobManager({
      resolveBackend: () => new FakeBackend(),
      resolveEnv: () => ({}),
      resolveEnvironmentKey: () => "test-environment",
      resolveEnvironmentRevision: () => "test-revision",
      resolveUser: () => undefined,
      persistence: makeFakeCronPersistence(),
      clock: { now: () => clock.t },
      scheduler: {
        setTimeout: stopWaitsOver(),
        clearTimeout: () => {},
        setInterval: ((fn: () => void) => {
          intervals.push(fn);
          return intervals.length;
        }) as unknown as typeof setInterval,
        clearInterval: () => {},
      },
      renderMemoryForPrompt: () => null,
      deliverToAgent: () =>
        Promise.resolve({ ok: true, messageId: "m-1", agentName: "Pat" }),
    });
    const add = (schedule: AddCronjobInput["schedule"]) =>
      mgr.addCronjob({
        name: "TurnedOn",
        schedule,
        prompt: "do the thing",
        cwd: STATE_ROOT,
        agentType: "claude",
        modelFamily: "opus",
        effort: "medium",
        permissionMode: "bypassPermissions",
        username: "Nil",
        target: { kind: "agent", agentId: "agent-1700000000000-abcd" },
      });
    const tickAt = async (t: number) => {
      clock.t = t;
      intervals[0]!();
      await settle();
    };
    const stored = (id: string) => mgr.listCronjobs().find((c) => c.id === id)!;
    const slots = (id: string) =>
      mgr
        .getRunsForCronjob(id)
        .filter((r) => r.trigger === "scheduled")
        .map((r) => r.slotAt);
    return { clock, mgr, add, tickAt, stored, slots };
  }
  it("a daily job in a zone other than the server's takes its next slot in that zone, and runs nothing at once", async () => {
    const savedZone = process.env.TZ;
    // 18:00 in Berlin (UTC+1 in December) is 17:00 UTC; 18:00 in the
    // server's zone would be 23:00 UTC.
    process.env.TZ = "America/New_York";
    try {
      const berlin18 = (day: number) => Date.UTC(2026, 11, day, 17, 0);
      const w = world(Date.UTC(2026, 11, 1, 10, 0));
      const job = w.add({
        type: "daily",
        hour: 18,
        minute: 0,
        timeZone: "Europe/Berlin",
      });
      expect(job.nextFireAt).toBe(berlin18(1));
      w.mgr.startCronjobScheduler();
      await w.tickAt(berlin18(1) + 30_000);
      expect(w.slots(job.id)).toEqual([berlin18(1)]);

      w.clock.t = Date.UTC(2026, 11, 2, 8, 0);
      w.mgr.updateCronjob(job.id, { enabled: false });
      await w.tickAt(berlin18(5) + 30_000);
      expect(w.slots(job.id)).toEqual([berlin18(1)]);

      // 03:30 in Berlin on December 10, after eight slots passed while off.
      const onAt = Date.UTC(2026, 11, 10, 2, 30);
      w.clock.t = onAt;
      // The enabling condition: the stored slot is in the past.
      expect(w.stored(job.id).nextFireAt!).toBeLessThan(onAt);
      const updated = w.mgr.updateCronjob(job.id, { enabled: true })!;
      expect(updated.nextFireAt).toBe(berlin18(10));
      expect(w.stored(job.id).nextFireAt).toBe(berlin18(10));

      await w.tickAt(onAt);
      await w.tickAt(berlin18(10) - MINUTE_MS);
      expect(w.slots(job.id)).toEqual([berlin18(1)]);
      await w.tickAt(berlin18(10) + 30_000);
      expect(w.slots(job.id)).toEqual([berlin18(1), berlin18(10)]);
    } finally {
      if (savedZone === undefined) delete process.env.TZ;
      else process.env.TZ = savedZone;
    }
  });

  it("an interval job takes the next point of its grid from the last fire", async () => {
    const w = world(FIXED_NOW);
    const job = w.add({ type: "interval", minutes: 60 });
    w.mgr.startCronjobScheduler();
    await w.tickAt(job.nextFireAt! + 30_000);
    const last = w.stored(job.id).lastFireAt!;
    expect(w.slots(job.id)).toHaveLength(1);

    w.clock.t = last + 10 * MINUTE_MS;
    w.mgr.updateCronjob(job.id, { enabled: false });
    const onAt = last + 5 * HOUR_MS + 20 * MINUTE_MS;
    w.clock.t = onAt;
    // The enabling condition: the stored slot is in the past.
    expect(w.stored(job.id).nextFireAt!).toBeLessThan(onAt);
    const updated = w.mgr.updateCronjob(job.id, { enabled: true })!;
    expect(updated.nextFireAt).toBe(last + 6 * HOUR_MS);

    await w.tickAt(onAt);
    expect(w.slots(job.id)).toHaveLength(1);
    await w.tickAt(last + 6 * HOUR_MS + 30_000);
    expect(w.slots(job.id).slice(1)).toEqual([last + 6 * HOUR_MS]);
  });

  it("a job turned off and on before its slot keeps that slot", async () => {
    const w = world(FIXED_NOW);
    const job = w.add({ type: "interval", minutes: 60 });
    w.mgr.startCronjobScheduler();
    await w.tickAt(job.nextFireAt! + 30_000);
    const slot = w.stored(job.id).nextFireAt!;

    w.clock.t = slot - 50 * MINUTE_MS;
    w.mgr.updateCronjob(job.id, { enabled: false });
    w.clock.t = slot - 40 * MINUTE_MS;
    const updated = w.mgr.updateCronjob(job.id, { enabled: true })!;
    expect(updated.nextFireAt).toBe(slot);

    await w.tickAt(slot + 30_000);
    expect(w.slots(job.id).slice(1)).toEqual([slot]);
  });
});
