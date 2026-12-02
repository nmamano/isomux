// engineTurnHoldsRelease: how long a turn the engine runs on its own keeps
// its process from a release (task a930bbf4). The agent-manager cases are in
// test-support/engine-turn-release.di.test.ts.

import { describe, expect, it } from "bun:test";
import {
  BACKGROUND_HOLD_MS,
  IDLE_EVICT_MS,
  engineTurnHoldsRelease,
} from "./idle-release.ts";

const NOW = 1_000_000_000_000;
const turn = (ageMs: number, open: string[]) => ({
  startedAt: NOW - ageMs,
  lastEventAt: NOW - ageMs,
  openTools: new Set(open),
});

describe("engineTurnHoldsRelease", () => {
  it("no engine turn holds nothing", () => {
    expect(engineTurnHoldsRelease(null, NOW)).toBe(false);
  });

  it("an open tool call holds until BACKGROUND_HOLD_MS after the last event", () => {
    // Past the idle cap: only the open call holds it.
    expect(engineTurnHoldsRelease(turn(IDLE_EVICT_MS + 1, ["t1"]), NOW)).toBe(
      true,
    );
    expect(
      engineTurnHoldsRelease(turn(BACKGROUND_HOLD_MS - 1, ["t1"]), NOW),
    ).toBe(true);
    expect(engineTurnHoldsRelease(turn(BACKGROUND_HOLD_MS, ["t1"]), NOW)).toBe(
      false,
    );
  });

  it("with no open tool call it holds until IDLE_EVICT_MS after the last event", () => {
    expect(engineTurnHoldsRelease(turn(0, []), NOW)).toBe(true);
    expect(engineTurnHoldsRelease(turn(IDLE_EVICT_MS - 1, []), NOW)).toBe(true);
    expect(engineTurnHoldsRelease(turn(IDLE_EVICT_MS, []), NOW)).toBe(false);
  });
});
