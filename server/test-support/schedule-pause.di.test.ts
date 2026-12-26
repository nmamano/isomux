// The clock of a schedule whose member company sign-in paused (task ab6183d8):
// the first slot of a pause gets one row with the reason, the later ones none,
// and the next slot after the pause runs. Zero LLM.
import { describe, expect, it, spyOn } from "bun:test";
import { createCronjobManager } from "../cronjob-manager.ts";
import type { Cronjob } from "../../shared/types.ts";
import {
  baseDeps,
  fakeScheduler,
  FIXED_NOW,
  intervalInput,
  waitFor,
} from "./cronjob-manager-fixture.ts";
import { FakeBackend } from "./fake-backend.ts";
import { makeFakeCronPersistence } from "./fake-cron-persistence.ts";

const REASON = "systemEntries.scheduleRun.skippedPaused";
const HOUR = 60 * 60_000;

function office() {
  const persistence = makeFakeCronPersistence();
  const clock = { at: FIXED_NOW };
  const paused = new Set<string>();
  // One process of the office. Each has its own manager over the same files.
  const start = () => {
    const { scheduler, intervals } = fakeScheduler();
    const fake = new FakeBackend({
      session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
    });
    const mgr = createCronjobManager(
      baseDeps({
        resolveBackend: () => fake,
        persistence,
        clock: { now: () => clock.at },
        scheduler,
        memberPaused: (userId) => paused.has(userId),
      }),
    );
    const now = (job: Cronjob) =>
      mgr.listCronjobs().find((one) => one.id === job.id)!;
    return {
      mgr,
      add: (name: string, userId: string) =>
        mgr.addCronjob({ ...intervalInput(name), username: name, userId }),
      run: () => mgr.startCronjobScheduler(),
      // The clock passes the job's next slot, and the timer fires.
      slot: (job: Cronjob) => {
        const at = now(job).nextFireAt!;
        clock.at = at + 1;
        intervals[0].fn();
        return at;
      },
      tick: () => intervals[0].fn(),
      now,
      // The rows of the schedule: its slot, and the reason or the status.
      rows: (job: Cronjob) =>
        mgr
          .getRunsForCronjob(job.id)
          .map((r) => [
            r.slotAt,
            (r.errorReasonMessage as { key?: string }[] | undefined)?.[0]
              ?.key ?? "ran",
          ])
          .sort((a, b) => Number(a[0]) - Number(b[0])),
      idle: (job: Cronjob) =>
        waitFor(
          () =>
            mgr.getRunsForCronjob(job.id).every((r) => r.status !== "running"),
          "the runs end",
        ),
    };
  };
  return { persistence, clock, paused, start };
}

describe("a schedule of a paused member", () => {
  it("has one row for each pause, runs at the next slot after it, and holds up nobody else", async () => {
    const o = office();
    const m = o.start();
    const hers = m.add("Anna", "anna");
    const his = m.add("Bob", "bob");
    m.run();
    const slots: number[] = [];
    o.paused.add("anna");
    for (let i = 0; i < 4; i++) {
      slots.push(m.slot(hers));
      expect(m.now(hers).nextFireAt).toBe(slots[i] + HOUR);
      await m.idle(his);
    }
    expect(m.rows(hers)).toEqual([[slots[0], REASON]]);
    expect(m.rows(his).map(([, what]) => what)).toEqual(Array(4).fill("ran"));
    o.paused.delete("anna");
    slots.push(m.slot(hers));
    await m.idle(hers);
    o.paused.add("anna");
    slots.push(m.slot(hers), m.slot(hers));
    expect(m.rows(hers)).toEqual([
      [slots[0], REASON],
      [slots[4], "ran"],
      [slots[5], REASON],
    ]);
  });

  it("starts nothing after a restart in the pause", async () => {
    const o = office();
    const before = o.start();
    const job = before.add("Anna", "anna");
    before.run();
    o.paused.add("anna");
    const first = before.slot(job);
    before.slot(job);
    const due = before.now(job).nextFireAt!;
    // Off while two more slots pass.
    o.clock.at = due + HOUR + 1;
    const after = o.start();
    after.run();
    after.tick();
    after.slot(job);
    const rows = after.rows(job);
    expect(rows.every(([, what]) => what === REASON)).toBe(true);
    expect(rows[0][0]).toBe(first);
    // The new process may write its own first row, and no more.
    expect(rows.length).toBeLessThanOrEqual(2);
    o.paused.delete("anna");
    const next = after.slot(job);
    await after.idle(job);
    expect(after.rows(job).at(-1)).toEqual([next, "ran"]);
  });

  it("writes the row at the next tick when the disk refuses it", () => {
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      const o = office();
      const { appendRun } = o.persistence;
      let full = true;
      o.persistence.appendRun = (...args) => {
        if (full) throw new Error("the disk is full");
        appendRun(...args);
      };
      const m = o.start();
      const job = m.add("Anna", "anna");
      m.run();
      o.paused.add("anna");
      const slot = m.slot(job);
      expect([m.rows(job), m.now(job).nextFireAt]).toEqual([[], slot]);
      full = false;
      m.tick();
      expect(m.rows(job)).toEqual([[slot, REASON]]);
    } finally {
      errors.mockRestore();
    }
  });
});
