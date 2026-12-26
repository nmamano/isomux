import { describe, expect, it } from "bun:test";
import {
  RESTART_WAKE_BATCH,
  RESTART_WAKE_BOOT_DELAY_MS,
  RESTART_WAKE_CLEAR_DELAY_MS,
  RESTART_WAKE_INTERVAL_MS,
  afterStopShows,
  planRestartWakes,
  restartWakeDelayMs,
} from "./restart-wake.ts";

describe("planRestartWakes", () => {
  it("wakes each live, resumable, not yet woken agent, oldest turn first, and names why each other entry is dropped", () => {
    const plan = planRestartWakes(
      {
        late: { since: 300 },
        early: { since: 100 },
        middle: { since: 200 },
        gone: { since: 1 },
        woken: { since: 2, restartWake: true },
        blank: { since: 3 },
        notObject: "x",
        nullEntry: null,
        badSince: { since: "1" },
        nanSince: { since: Number.NaN },
      },
      {
        exists: (id) => id !== "gone",
        resumable: (id) => id !== "blank",
      },
    );
    expect(plan.wake).toEqual(["early", "middle", "late"]);
    const drop = [...plan.drop].sort((a, b) =>
      a.agentId.localeCompare(b.agentId),
    );
    expect(drop).toEqual([
      { agentId: "badSince", reason: "malformed" },
      { agentId: "blank", reason: "no conversation" },
      { agentId: "gone", reason: "agent gone" },
      { agentId: "nanSince", reason: "malformed" },
      { agentId: "notObject", reason: "malformed" },
      { agentId: "nullEntry", reason: "malformed" },
      { agentId: "woken", reason: "already woken" },
    ]);
  });

  it("an empty record plans nothing", () => {
    expect(
      planRestartWakes({}, { exists: () => true, resumable: () => true }),
    ).toEqual({ wake: [], drop: [] });
  });
});

describe("restartWakeDelayMs", () => {
  it("sends the wakes a batch at a time: the first batch after the boot delay, each next one an interval later", () => {
    const delays = Array.from({ length: 2 * RESTART_WAKE_BATCH + 1 }, (_, i) =>
      restartWakeDelayMs(i),
    );
    const batch = (n: number) =>
      Array<number>(RESTART_WAKE_BATCH).fill(
        RESTART_WAKE_BOOT_DELAY_MS + n * RESTART_WAKE_INTERVAL_MS,
      );
    expect(delays).toEqual([...batch(0), ...batch(1), batch(2)[0]]);
  });
});

describe("afterStopShows", () => {
  const loopTurns = async (n: number) => {
    for (let i = 0; i < n; i++)
      await new Promise<void>((resolve) => setImmediate(resolve));
  };
  function start() {
    const timers = new Map<number, { fn: () => void; ms: number }>();
    const ran: string[] = [];
    const cancel = afterStopShows(
      {
        setTimeout: (fn, ms) => {
          timers.set(timers.size, { fn, ms });
          return timers.size - 1;
        },
        clearTimeout: (handle) => void timers.delete(handle as number),
      },
      () => ran.push("fn"),
    );
    const fire = () => {
      for (const { fn } of [...timers.values()]) fn();
    };
    return { timers, ran, cancel, fire };
  }

  // The stop signal's handler runs in the loop turn after the timers.
  // MUTANTS: fn in the timer; fn in a microtask of the timer.
  it("runs fn once, after what the loop turn after the timer runs", async () => {
    const { timers, ran, fire } = start();
    expect([...timers.values()].map((t) => t.ms)).toEqual([
      RESTART_WAKE_CLEAR_DELAY_MS,
    ]);
    setImmediate(() => ran.push("signal handler"));
    fire();
    await loopTurns(5);
    expect(ran).toEqual(["signal handler", "fn"]);
  });

  it("a cancel holds before the timer and after it", async () => {
    const before = start();
    before.cancel();
    expect(before.timers.size).toBe(0);
    const after = start();
    after.fire();
    after.cancel();
    await loopTurns(5);
    expect(after.ran).toEqual([]);
  });
});
