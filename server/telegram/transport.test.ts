// The poll loop's guarantees, on a fake clock: the offset moves only after a
// delivery, a tap or a refusal is classified exactly once, and nothing the
// loop does can lose an update.

import { describe, expect, test } from "bun:test";
import { TelegramApiError, type TelegramUpdate } from "./api.ts";
import {
  createTelegramPollLoop,
  TELEGRAM_MAX_FAILURES,
  type TelegramClock,
} from "./transport.ts";

interface FakeClock extends TelegramClock {
  advance(ms: number): Promise<void>;
  pendingTimers(): number;
}

function fakeClock(): FakeClock {
  let now = 0;
  let nextHandle = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  return {
    now: () => now,
    setTimeout(run, ms) {
      const handle = nextHandle++;
      timers.set(handle, { at: now + ms, run });
      return handle;
    },
    clearTimeout(handle) {
      timers.delete(handle as number);
    },
    pendingTimers: () => timers.size,
    async advance(ms) {
      now += ms;
      for (const [handle, timer] of [...timers]) {
        if (timer.at <= now) {
          timers.delete(handle);
          timer.run();
        }
      }
      // Let every promise the timer started settle.
      for (let i = 0; i < 8; i += 1) await Promise.resolve();
    },
  };
}

const update = (id: number): TelegramUpdate => ({ update_id: id });

function harness(
  poll: (
    offset: number,
    seconds: number,
    signal: AbortSignal,
  ) => Promise<TelegramUpdate[]>,
  deliver: (
    updates: readonly TelegramUpdate[],
  ) => void | Promise<void> = () => {},
) {
  const clock = fakeClock();
  const written: number[] = [];
  const statuses: string[] = [];
  let offset = 0;
  const loop = createTelegramPollLoop({
    clock,
    poll,
    deliver,
    readOffset: () => offset,
    writeOffset: (next) => {
      offset = next;
      written.push(next);
    },
    onStatus: (state, reason) =>
      statuses.push(reason ? `${state}:${reason}` : state),
    onError: () => {},
  });
  return { loop, clock, written, statuses };
}

describe("createTelegramPollLoop", () => {
  test("writes the offset only after the batch was delivered", async () => {
    const order: string[] = [];
    let first = true;
    const writes: number[][] = [];
    const { loop, written, statuses } = (() => {
      const h = harness(
        async () => {
          if (!first) return [];
          first = false;
          return [update(4), update(5)];
        },
        () => {
          order.push(`deliver after ${writes[0]?.length ?? 0} writes`);
        },
      );
      writes.push(h.written);
      return h;
    })();
    loop.start();
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    expect(order).toEqual(["deliver after 0 writes"]);
    expect(written.length).toBe(1);
    expect(statuses.at(-1)).toBe("connected");
    loop.stop();
  });

  // Telegram's offset is the first update to return: an offset at or below a
  // delivered id makes Telegram send that update again at once, so the loop
  // would spin on it (task efd4f9dd).
  test("the next poll asks for the update after the last one delivered", async () => {
    const offsets: number[] = [];
    let first = true;
    const { loop, clock } = harness(async (offset) => {
      offsets.push(offset);
      if (!first) return [];
      first = false;
      return [update(4), update(5)];
    });
    loop.start();
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    await clock.advance(0);
    expect(offsets.length).toBeGreaterThanOrEqual(2);
    expect(offsets[1]).toBe(6);
    loop.stop();
  });

  test("a refused delivery leaves the offset where it was", async () => {
    const { loop, clock, written } = harness(
      async () => [update(7)],
      () => {
        throw new Error("agent refused");
      },
    );
    loop.start();
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    expect(written).toEqual([]);
    expect(clock.pendingTimers()).toBe(1); // a retry waits
    loop.stop();
  });

  test("another poller (409) stops the loop instead of stealing updates", async () => {
    const { loop, clock, statuses } = harness(async () => {
      throw new TelegramApiError("conflict", "Conflict");
    });
    loop.start();
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    expect(statuses).toContain("dead:conflict");
    expect(clock.pendingTimers()).toBe(0);
    loop.stop();
  });

  test("a refused token stops the loop at once", async () => {
    const { loop, statuses } = harness(async () => {
      throw new TelegramApiError("unauthorized", "Unauthorized");
    });
    loop.start();
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    expect(statuses).toContain("dead:token_refused");
    loop.stop();
  });

  test("a rate limit waits exactly the retry_after Telegram sent", async () => {
    let asked = 0;
    const { loop, clock } = harness(async () => {
      asked += 1;
      if (asked === 1)
        throw new TelegramApiError("rate_limited", "slow down", 7);
      return [];
    });
    loop.start();
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    await clock.advance(6_999);
    expect(asked).toBe(1);
    await clock.advance(1);
    expect(asked).toBe(2);
    loop.stop();
  });

  // A network outage must not end the bot until a restart (as on Discord):
  // the status says crash_loop once, the loop keeps polling at the longest
  // wait, and the first answer makes it connected again.
  test("a long run of failures reports crash_loop once, keeps polling at the longest wait, and recovers on the first answer", async () => {
    let polls = 0;
    let down = true;
    const { loop, clock, statuses } = harness(async () => {
      polls += 1;
      if (down) throw new TelegramApiError("network", "socket");
      return [];
    });
    loop.start();
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    for (let i = 0; i < TELEGRAM_MAX_FAILURES + 5; i += 1)
      await clock.advance(60_000);
    expect(statuses.filter((s) => s === "dead:crash_loop").length).toBe(1);
    expect(statuses.at(-1)).toBe("dead:crash_loop");
    expect(polls).toBeGreaterThan(TELEGRAM_MAX_FAILURES + 3);
    down = false;
    await clock.advance(60_000);
    expect(statuses.at(-1)).toBe("connected");
    loop.stop();
  });

  // Task eea114cc: a bot is green only while a poll answers. One failed poll
  // is common, so the second in a row says it.
  test("the second failed poll in a row says connecting, once, and the first answer connected; a batch that cannot be handed over is no failed poll", async () => {
    let answer: () => Promise<TelegramUpdate[]> = async () => [];
    let handOver = () => {};
    const { loop, clock, statuses } = harness(
      () => answer(),
      () => handOver(),
    );
    const down = async () => {
      throw new TelegramApiError("network", "socket");
    };
    const step = () => clock.advance(60_000);
    // What was reported since the last call, with no repeat of the same state.
    let seen = 0;
    const said = () => {
      const news = statuses.slice(seen);
      seen = statuses.length;
      return news.filter((s, i) => s !== news[i - 1]);
    };
    loop.start();
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    expect(said()).toEqual(["connected"]);

    answer = down;
    await step();
    expect(said()).toEqual([]);
    await step();
    expect(said()).toEqual(["connecting"]);
    await step();
    await step();
    expect(statuses.filter((s) => s === "connecting")).toHaveLength(1);
    answer = async () => [];
    await step();
    expect(statuses.at(-1)).toBe("connected");
    said();

    // One failure, an answer, one failure: never two in a row.
    answer = down;
    await step();
    answer = async () => [];
    await step();
    answer = down;
    await step();
    answer = async () => [];
    await step();
    expect(said()).not.toContain("connecting");

    // The next loss says it again, and an answer ends it, though the office
    // cannot take the batch.
    answer = down;
    await step();
    await step();
    expect(said()).toEqual(["connecting"]);
    answer = async () => [update(3)];
    handOver = () => {
      throw new Error("ENOSPC");
    };
    await step();
    expect(said()).toEqual(["connected"]);
    handOver = () => {};
    await step();

    // Telegram answers, and the office cannot take the batch.
    let tries = 0;
    answer = async () => [update(3)];
    handOver = () => {
      tries += 1;
      throw new Error("ENOSPC");
    };
    for (let i = 0; i < 4; i += 1) await step();
    expect(tries).toBeGreaterThanOrEqual(3);
    expect(said()).not.toContain("connecting");
    loop.stop();
  });

  test("stop aborts the open long poll and schedules nothing", async () => {
    let sawAbort = false;
    const { loop, clock, statuses } = harness(
      (_offset, _seconds, signal) =>
        new Promise<TelegramUpdate[]>((resolve) => {
          signal.addEventListener("abort", () => {
            sawAbort = true;
            resolve([]);
          });
        }),
    );
    loop.start();
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    loop.stop();
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    await loop.settled();
    expect(sawAbort).toBe(true);
    expect(clock.pendingTimers()).toBe(0);
    expect(statuses).not.toContain("dead:crash_loop");
  });

  // The loop ends while a batch is handed over. The office's stop keeps the
  // position of a batch that got through; a retired loop's position belongs to
  // another bot by then, or to nobody. Fourteen failures come first, so that
  // one more failure would report crash_loop.
  for (const { ends, outcome, written } of [
    { ends: ["stop"], outcome: "taken", written: [8] },
    { ends: ["stop"], outcome: "failed", written: [] },
    { ends: ["retire"], outcome: "taken", written: [] },
    { ends: ["retire"], outcome: "failed", written: [] },
    { ends: ["retire", "stop"], outcome: "taken", written: [] },
  ] as const)
    test(`${ends.join(" then ")} during a hand-over that is ${outcome}: writes ${written.length} positions, reports nothing and polls no more`, async () => {
      let polls = 0;
      let deliveries = 0;
      const gate = Promise.withResolvers<void>();
      const h = harness(
        async () => {
          polls += 1;
          return [update(7)];
        },
        () => {
          deliveries += 1;
          if (deliveries < TELEGRAM_MAX_FAILURES)
            throw new Error("agent refused");
          return gate.promise;
        },
      );
      h.loop.start();
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
      while (deliveries < TELEGRAM_MAX_FAILURES) await h.clock.advance(60_000);
      expect(h.statuses).toEqual([]);

      for (const end of ends) h.loop[end]();
      if (outcome === "taken") gate.resolve();
      else gate.reject(new Error("agent refused"));
      await h.loop.settled();
      await h.clock.advance(60_000);
      expect(h.written).toEqual([...written]);
      expect(h.statuses).toEqual([]);
      expect(h.clock.pendingTimers()).toBe(0);
      expect(polls).toBe(TELEGRAM_MAX_FAILURES);
    });

  for (const [after, first] of [
    ["an empty answer", async () => []],
    [
      "a failed poll",
      async () => {
        throw new TelegramApiError("network", "socket");
      },
    ],
  ] as [string, () => Promise<TelegramUpdate[]>][])
    test(`settled waits for the hand-over of the cycle after ${after}`, async () => {
      const gate = Promise.withResolvers<void>();
      let polls = 0;
      const h = harness(
        async () => {
          polls += 1;
          return polls === 1 ? await first() : [update(7)];
        },
        (updates) => (updates.length > 0 ? gate.promise : undefined),
      );
      h.loop.start();
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
      await h.clock.advance(60_000);
      expect(polls).toBe(2);
      h.loop.stop();
      let settled = false;
      const wait = h.loop.settled().then(() => (settled = true));
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
      expect(settled).toBe(false);
      gate.resolve();
      await wait;
      expect(h.written).toEqual([8]);
    });
});
