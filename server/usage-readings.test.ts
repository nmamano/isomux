// pickPrimaryWindow (task 965cc1e8): the pill's headline window is the one
// closest to its limit among the windows that limit the agent's own model.
// A per-model window (modelFamily set) is a candidate only for an agent of
// that family; a window with no modelFamily limits every model.

import { describe, it, expect } from "bun:test";
import { pickPrimaryWindow, pickShownWindows } from "./usage-readings.ts";
import type { SubscriptionWindowWire } from "../shared/types.ts";

function win(
  usedPercent: number,
  modelFamily?: string,
): SubscriptionWindowWire {
  return {
    label: modelFamily ? `Weekly (${modelFamily})` : "Weekly",
    shortLabel: "WK",
    usedPercent,
    resetsAtMs: null,
    ...(modelFamily ? { modelFamily } : {}),
  };
}

describe("pickPrimaryWindow", () => {
  // Weekly 20, 5-hour 10, Fable 88, Opus 30.
  const claude = [win(20), win(10), win(88, "fable"), win(30, "opus")];

  it("skips another model's window, and takes the agent's own model window", () => {
    // Opus: Fable (88) is out; Opus (30) beats Weekly (20).
    expect(pickPrimaryWindow(claude, "opus")).toBe(3);
    expect(pickPrimaryWindow(claude, "fable")).toBe(2);
    // No per-model window for Sonnet: the account windows only.
    expect(pickPrimaryWindow(claude, "sonnet")).toBe(0);
  });

  it("keeps ties on the earlier applicable window", () => {
    // Fable 50 sits between two tied windows and does not apply to opus.
    const tied = [win(10), win(50, "fable"), win(40), win(40, "opus")];
    expect(pickPrimaryWindow(tied, "opus")).toBe(2);
  });

  it("is the plain argmax when no window names a model", () => {
    // Codex windows have no modelFamily; its modelFamily is a model id.
    const codex = [win(12), win(64), win(64)];
    expect(pickPrimaryWindow(codex, "gpt-6.1-sol")).toBe(1);
  });

  it("falls back to the argmax over all when no window applies", () => {
    // Degenerate: every window is for another model.
    const others = [win(30, "fable"), win(70, "sonnet")];
    expect(pickPrimaryWindow(others, "opus")).toBe(1);
  });
});

// pickShownWindows (task 17ac8da6): the pill's rows, top to bottom. The most
// used window of the shortest length, then the most used of the longer ones,
// among the windows that limit the agent's model.
describe("pickShownWindows", () => {
  const HOURS_5 = 300;
  const WEEK = 7 * 24 * 60;
  const MONTH = 30 * 24 * 60;
  const sized = (
    durationMins: number | null | undefined,
    usedPercent: number,
    modelFamily?: string,
  ): SubscriptionWindowWire => ({
    ...win(usedPercent, modelFamily),
    durationMins,
  });

  // Claude's display order: the 5-hour window is second.
  const claude = [
    sized(WEEK, 20),
    sized(HOURS_5, 10),
    sized(WEEK, 88, "fable"),
    sized(WEEK, 30, "opus"),
  ];
  const cases: [string, SubscriptionWindowWire[], string, number[]][] = [
    ["the agent's own weekly limit when it leads", claude, "opus", [1, 3]],
    ["another model's own weekly limit", claude, "fable", [1, 2]],
    [
      "the account's weekly limit with no model limit",
      claude,
      "sonnet",
      [1, 0],
    ],
    [
      "the account's weekly limit when it beats the model's",
      [sized(WEEK, 60), sized(HOURS_5, 90), sized(WEEK, 30, "opus")],
      "opus",
      [1, 0],
    ],
    ["one row for one window", [sized(WEEK, 40)], "gpt-6.1-sol", [0]],
    [
      "one row, the most used, when all have one length",
      [sized(WEEK, 40), sized(WEEK, 60, "opus")],
      "opus",
      [1],
    ],
    [
      "one row when the only other length is another model's",
      [sized(WEEK, 40), sized(HOURS_5, 90, "fable")],
      "opus",
      [0],
    ],
    [
      "the most used of several longer lengths",
      [sized(MONTH, 55), sized(WEEK, 20), sized(HOURS_5, 10)],
      "gpt-6.1-sol",
      [2, 0],
    ],
    [
      "the earlier window on a tie, in both rows",
      [
        sized(WEEK, 40),
        sized(WEEK, 40, "opus"),
        sized(HOURS_5, 40),
        sized(HOURS_5, 40),
      ],
      "opus",
      [2, 0],
    ],
    [
      "a window of unknown length as the short one",
      [sized(WEEK, 70), sized(null, 5)],
      "gpt-6.1-sol",
      [1, 0],
    ],
    [
      "one row for two windows of unknown length",
      [sized(null, 5), sized(undefined, 9)],
      "gpt-6.1-sol",
      [1],
    ],
    [
      "every window when none limits the model",
      [sized(WEEK, 30, "fable"), sized(HOURS_5, 70, "sonnet")],
      "opus",
      [1, 0],
    ],
  ];
  for (const [name, windows, modelFamily, rows] of cases) {
    it(`shows ${name}`, () => {
      expect(pickShownWindows(windows, modelFamily)).toEqual(rows);
      // The headline window is always on the pill.
      expect(rows).toContain(pickPrimaryWindow(windows, modelFamily));
    });
  }

  it("shows no row without a window", () => {
    expect(pickShownWindows([], "opus")).toEqual([]);
  });
});
