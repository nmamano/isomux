// The spawn rate window (task 471410a2): a sliding window per spawn tree, with
// a slot taken at the check and given back by its own handle. The route
// contract (429 spawn_limit, retryAfterSec, a refused spawn spends nothing)
// is in test-support/routes-agents-spawn-ordinary.test.ts; this file holds what
// the route cannot show cheaply: the exact wait, and the handle's release.
//
// Pure: an injected clock, no server.

import { describe, it, expect } from "bun:test";
import {
  SPAWN_RATE_LIMIT,
  SPAWN_RATE_WINDOW_MS,
  createSpawnRateWindow,
  type SpawnSlot,
} from "./spawn-agent-limits.ts";

function windowAt(start = 1_000_000) {
  let t = start;
  const win = createSpawnRateWindow(() => t);
  return {
    win,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

const okSlot = (slot: SpawnSlot) => {
  if (!slot.ok) throw new Error(`expected a slot, got wait ${slot.waitMs}`);
  return slot;
};
const waitOf = (slot: SpawnSlot) => (slot.ok ? 0 : slot.waitMs);

describe("spawn rate window", () => {
  it("slides: the wait ends when the oldest spawn leaves the window, not at a bucket edge", () => {
    const { win, advance } = windowAt();
    const half = SPAWN_RATE_LIMIT / 2;
    for (let i = 0; i < half; i++) okSlot(win.take("root"));
    advance(1000);
    for (let i = 0; i < SPAWN_RATE_LIMIT - half; i++) okSlot(win.take("root"));
    // Full: the wait runs to the moment the first spawn leaves the window.
    expect(waitOf(win.take("root"))).toBe(SPAWN_RATE_WINDOW_MS - 1000);
    // A refused take spends nothing: the wait does not move.
    expect(waitOf(win.take("root"))).toBe(SPAWN_RATE_WINDOW_MS - 1000);

    // A retry after exactly the wait goes: the first half left the window,
    // the second half is still in it.
    advance(SPAWN_RATE_WINDOW_MS - 1000);
    for (let i = 0; i < half; i++) okSlot(win.take("root"));
    expect(waitOf(win.take("root"))).toBe(1000);
  });

  it("a release gives back its own slot, once", () => {
    const { win, advance } = windowAt();
    const first = okSlot(win.take("root"));
    advance(1000);
    for (let i = 1; i < SPAWN_RATE_LIMIT; i++) okSlot(win.take("root"));
    expect(waitOf(win.take("root"))).toBeGreaterThan(0);

    // The released slot is the oldest one, so every spawn left in the window
    // is from now: the wait is a whole window (a release of the newest slot
    // instead would leave the first spawn, and a shorter wait).
    first.release();
    const again = okSlot(win.take("root"));
    expect(waitOf(win.take("root"))).toBe(SPAWN_RATE_WINDOW_MS);

    // A second release of the same handle frees nothing more.
    first.release();
    expect(waitOf(win.take("root"))).toBe(SPAWN_RATE_WINDOW_MS);
    again.release();
    okSlot(win.take("root"));
  });

  it("each spawn tree has its own window", () => {
    const { win } = windowAt();
    for (let i = 0; i < SPAWN_RATE_LIMIT; i++) okSlot(win.take("a"));
    expect(waitOf(win.take("a"))).toBe(SPAWN_RATE_WINDOW_MS);
    okSlot(win.take("b"));
  });
});
