// The subscription pill's popover tells you when the allowance comes back, and
// "in 2 days 5 hours" is the part people actually read. Rounding rules are
// frozen here.
import { describe, it, expect } from "bun:test";
import {
  formatTimeUntil,
  shownWindows,
  windowLine,
} from "./SubscriptionPill.tsx";
import { translatorFor } from "../../shared/i18n/translate.ts";

// The catalog's English: the durations read exactly as they did before the
// strings moved into the catalog (ruling 6).
const EN = translatorFor("en");
const ES = translatorFor("es");
const CA = translatorFor("ca");

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe("formatTimeUntil", () => {
  it("drops to minutes under an hour, and never shows seconds", () => {
    expect(formatTimeUntil(EN, 0)).toBe("0 min");
    expect(formatTimeUntil(EN, 45_000)).toBe("0 min");
    expect(formatTimeUntil(EN, 12 * MIN)).toBe("12 min");
    expect(formatTimeUntil(EN, 59 * MIN)).toBe("59 min");
  });

  it("pairs hours with minutes, and days with hours", () => {
    expect(formatTimeUntil(EN, HOUR)).toBe("1 hour 0 min");
    expect(formatTimeUntil(EN, 3 * HOUR + 10 * MIN)).toBe("3 hours 10 min");
    expect(formatTimeUntil(EN, 2 * DAY + 5 * HOUR)).toBe("2 days 5 hours");
    expect(formatTimeUntil(EN, DAY + HOUR)).toBe("1 day 1 hour");
  });

  it("omits a zero tail rather than printing '3 days 0 hours'", () => {
    expect(formatTimeUntil(EN, 3 * DAY)).toBe("3 days");
    expect(formatTimeUntil(EN, DAY + 30 * MIN)).toBe("1 day");
  });

  it("clamps a past reset to zero instead of going negative", () => {
    expect(formatTimeUntil(EN, -5 * HOUR)).toBe("0 min");
  });
});

// One popover row, in three languages. The row is where the language reaches
// BOTH the words and the date: the reset instant goes through
// shared/i18n/time.ts (ruling 12), so a locale that never left the browser's
// default would order the date the English way for every reader. The shape is
// weekdayDateTime (ruling 20), so every language names the weekday and reads
// the clock on 24 hours.
describe("windowLine", () => {
  // Built from local components and read back in the local zone, so this holds
  // wherever the machine is (same trick as shared/i18n/time.test.ts).
  const resetsAtMs = new Date(2026, 0, 2, 15, 4).getTime();
  const window = {
    label: "Weekly (Opus)",
    usedPercent: 34.4,
    resetsAtMs,
  } as Parameters<typeof windowLine>[1];

  it("words the row and orders the date the way each language does", () => {
    expect(windowLine(EN, window, null)).toBe(
      "Weekly (Opus): 34% used - resets Fri, Jan 2, 15:04",
    );
    expect(windowLine(ES, window, null)).toBe(
      "Weekly (Opus): usado un 34% - se reinicia el vie, 2 ene, 15:04",
    );
    expect(windowLine(CA, window, null)).toBe(
      "Weekly (Opus): usat un 34% - es reinicia el dv., 2 de gen., 15:04",
    );
  });

  it("adds the countdown only when a clock is supplied, in the same language", () => {
    const nowMs = resetsAtMs - 2 * DAY - 5 * HOUR;
    expect(windowLine(EN, window, nowMs)).toBe(
      "Weekly (Opus): 34% used - resets Fri, Jan 2, 15:04 (in 2 days 5 hours)",
    );
    expect(windowLine(CA, window, nowMs)).toBe(
      "Weekly (Opus): usat un 34% - es reinicia el dv., 2 de gen., 15:04 (d'aquí a 2 dies i 5 hores)",
    );
  });

  it("leaves the reset out when the backend reports none", () => {
    expect(windowLine(ES, { ...window, resetsAtMs: null }, null)).toBe(
      "Weekly (Opus): usado un 34%",
    );
  });
});

// The pill's rows are the server's pick, in its order. A server from before
// the field sends none, and then the headline window is the one row.
describe("shownWindows", () => {
  const usage = (primaryIndex: number, shownIndexes?: number[]) => ({
    plan: null,
    windows: [
      { label: "Weekly", usedPercent: 30, resetsAtMs: null },
      { label: "5-hour", usedPercent: 95, resetsAtMs: null },
      { label: "Weekly (Opus)", usedPercent: 60, resetsAtMs: null },
    ],
    primaryIndex,
    ...(shownIndexes ? { shownIndexes } : {}),
    sampledAtMs: 0,
    observedAtMs: 0,
  });

  it("keeps the server's rows in the server's order", () => {
    expect(shownWindows(usage(1, [1, 2]))).toEqual([1, 2]);
    expect(shownWindows(usage(1, [2, 0]))).toEqual([2, 0]);
  });

  it("drops a row that names no window", () => {
    expect(shownWindows(usage(1, [1, 3]))).toEqual([1]);
    expect(shownWindows(usage(1, [-1, 2]))).toEqual([2]);
  });

  it("falls back to the headline window, then to the first one", () => {
    expect(shownWindows(usage(1))).toEqual([1]);
    expect(shownWindows(usage(1, []))).toEqual([1]);
    expect(shownWindows(usage(1, [7]))).toEqual([1]);
    expect(shownWindows(usage(7))).toEqual([0]);
    expect(shownWindows(usage(-1))).toEqual([0]);
  });
});
