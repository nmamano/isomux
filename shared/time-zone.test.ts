// Time zone helpers (task 2f7ee072): which zone names count, the wall clock
// of an instant in a zone, the instant of a wall clock in a zone across DST
// changes, and the readable time the office writes for agents and members.
//
// The process runs in a zone that is none of the zones under test, so code
// that reads the process zone instead of the one it was given goes red.

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  formatShortZonedTime,
  formatZonedTime,
  localTimeZone,
  validTimeZone,
  zonedParts,
  zonedWallTime,
} from "./time-zone.ts";

const PROCESS_ZONE = "Asia/Kolkata";
let savedZone: string | undefined;
beforeAll(() => {
  savedZone = process.env.TZ;
  process.env.TZ = PROCESS_ZONE;
});
afterAll(() => {
  process.env.TZ = savedZone;
});

const LA = "America/Los_Angeles";
const BERLIN = "Europe/Berlin";
const SYDNEY = "Australia/Sydney";
const utc = (iso: string) => Date.parse(iso);

it("runs in a process zone that is none of the zones under test", () => {
  // UTC+5:30 all year: no case below can pass by reading the process zone.
  expect(new Date(utc("2027-01-15T00:00:00Z")).getTimezoneOffset()).toBe(-330);
  expect(new Date(utc("2027-07-15T00:00:00Z")).getTimezoneOffset()).toBe(-330);
});

describe("validTimeZone", () => {
  it("keeps an IANA name the runtime knows, trimmed", () => {
    expect(validTimeZone(LA)).toBe(LA);
    expect(validTimeZone(`  ${BERLIN}\n`)).toBe(BERLIN);
    expect(validTimeZone("UTC")).toBe("UTC");
  });

  it("gives the zone's own spelling for a name in another case", () => {
    // Intl takes any case, but TZ in a process environment does not: glibc
    // reads "america/los_angeles" as an unknown zone and runs in UTC.
    expect(validTimeZone("america/los_angeles")).toBe(LA);
    expect(validTimeZone("EUROPE/BERLIN")).toBe(BERLIN);
  });

  it("refuses a name the runtime does not know, the unknown zone, and non-strings", () => {
    expect(validTimeZone("Mars/Olympus_Mons")).toBeNull();
    expect(validTimeZone("")).toBeNull();
    expect(validTimeZone("   ")).toBeNull();
    // What a browser that cannot detect its zone reports.
    expect(validTimeZone("Etc/Unknown")).toBeNull();
    expect(validTimeZone(undefined)).toBeNull();
    expect(validTimeZone(null)).toBeNull();
    expect(validTimeZone(42)).toBeNull();
    expect(validTimeZone({ timeZone: LA })).toBeNull();
  });
});

describe("localTimeZone", () => {
  it("is the zone this process runs in", () => {
    expect(localTimeZone()).toBe(PROCESS_ZONE);
  });
});

describe("zonedParts", () => {
  it("reads the wall clock in the given zone, with a 0-based month and Sunday as 0", () => {
    // 6:32 PM Monday Dec 7 in Los Angeles is 3:32 AM Tuesday Dec 8 in Berlin.
    const at = utc("2026-12-08T02:32:00Z");
    expect(zonedParts(at, LA)).toEqual({
      year: 2026,
      month: 11,
      day: 7,
      hour: 18,
      minute: 32,
      weekday: 1,
    });
    expect(zonedParts(at, BERLIN)).toEqual({
      year: 2026,
      month: 11,
      day: 8,
      hour: 3,
      minute: 32,
      weekday: 2,
    });
  });

  it("gives midnight as hour 0, not 24", () => {
    expect(zonedParts(utc("2027-01-01T08:00:00Z"), LA)).toEqual({
      year: 2027,
      month: 0,
      day: 1,
      hour: 0,
      minute: 0,
      weekday: 5,
    });
  });
});

describe("zonedWallTime", () => {
  it("gives the instant of a wall clock in the zone, in winter and in summer", () => {
    expect(zonedWallTime(2027, 0, 4, 20, 0, LA)).toBe(
      utc("2027-01-05T04:00:00Z"),
    );
    expect(zonedWallTime(2027, 6, 4, 20, 0, LA)).toBe(
      utc("2027-07-05T03:00:00Z"),
    );
    expect(zonedWallTime(2027, 6, 4, 20, 0, BERLIN)).toBe(
      utc("2027-07-04T18:00:00Z"),
    );
  });

  it("rolls a day or a month out of range over, as the Date constructor does", () => {
    // February 31 is March 3 in 2027; month 12 is January of the next year.
    expect(zonedWallTime(2027, 1, 31, 9, 0, LA)).toBe(
      zonedWallTime(2027, 2, 3, 9, 0, LA),
    );
    expect(zonedWallTime(2027, 12, 1, 9, 0, LA)).toBe(
      zonedWallTime(2028, 0, 1, 9, 0, LA),
    );
    // Day 0 is the last day of the month before.
    expect(zonedWallTime(2027, 2, 0, 9, 0, LA)).toBe(
      zonedWallTime(2027, 1, 28, 9, 0, LA),
    );
  });

  it("moves a time in a spring-forward gap forward by the gap", () => {
    // 2:30 does not exist on these days: 3:30 in the new offset.
    expect(zonedWallTime(2027, 2, 14, 2, 30, LA)).toBe(
      utc("2027-03-14T10:30:00Z"),
    );
    expect(zonedWallTime(2027, 2, 28, 2, 30, BERLIN)).toBe(
      utc("2027-03-28T01:30:00Z"),
    );
    expect(zonedWallTime(2027, 9, 3, 2, 30, SYDNEY)).toBe(
      utc("2027-10-02T16:30:00Z"),
    );
  });

  it("gives the first instant of a time a fall-back repeats", () => {
    expect(zonedWallTime(2027, 10, 7, 1, 30, LA)).toBe(
      utc("2027-11-07T08:30:00Z"),
    );
    expect(zonedWallTime(2027, 9, 31, 2, 30, BERLIN)).toBe(
      utc("2027-10-31T00:30:00Z"),
    );
    expect(zonedWallTime(2027, 3, 4, 2, 30, SYDNEY)).toBe(
      utc("2027-04-03T15:30:00Z"),
    );
  });

  it("reads back through zonedParts in every zone", () => {
    for (const zone of [LA, BERLIN, SYDNEY, "UTC", "Asia/Kathmandu"]) {
      const at = zonedWallTime(2027, 5, 15, 13, 45, zone);
      const parts = zonedParts(at, zone);
      expect([
        parts.year,
        parts.month,
        parts.day,
        parts.hour,
        parts.minute,
      ]).toEqual([2027, 5, 15, 13, 45]);
    }
  });
});

describe("formatZonedTime", () => {
  // The zone's short name as the runtime writes it ("PST", "GMT+1").
  const shortName = (at: number, zone: string) =>
    new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "short" })
      .formatToParts(new Date(at))
      .find((p) => p.type === "timeZoneName")!.value;

  it("writes the date and time in the given zone and names the zone", () => {
    const at = utc("2026-12-08T02:32:00Z");
    const la = formatZonedTime(at, LA);
    const berlin = formatZonedTime(at, BERLIN);
    expect(la).not.toBe(berlin);
    // The day of the month in each zone, with the year and the zone's name.
    expect(la).toMatch(/\b7\b/);
    expect(la).not.toMatch(/\b8\b/);
    expect(la).toContain("2026");
    expect(la).toContain(shortName(at, LA));
    expect(berlin).toMatch(/\b8\b/);
    expect(berlin).toContain(shortName(at, BERLIN));
    // Not an ISO string.
    expect(la).not.toContain("T02:32");
  });

  it("uses the process zone when it is given none", () => {
    const at = utc("2026-12-08T02:32:00Z");
    expect(formatZonedTime(at)).toBe(formatZonedTime(at, PROCESS_ZONE));
    expect(formatZonedTime(at, null)).toBe(formatZonedTime(at, PROCESS_ZONE));
  });
});

describe("formatShortZonedTime", () => {
  // One part of the instant as the runtime writes it in `zone`.
  const part = (
    at: number,
    zone: string,
    type: Intl.DateTimeFormatPartTypes,
    options: Intl.DateTimeFormatOptions,
  ) =>
    new Intl.DateTimeFormat("en-US", { timeZone: zone, ...options })
      .formatToParts(new Date(at))
      .find((p) => p.type === type)!.value;
  const weekdayName = /\b(Sun|Mon|Tue|Wed|Thu|Fri|Sat)\b/;

  it("writes the month, day, time and zone in the given zone, with no weekday or year (task cdab5103)", () => {
    // Dec 7, 6:32 PM in Los Angeles; Dec 8, 3:32 AM in Berlin.
    const at = utc("2026-12-08T02:32:00Z");
    const la = formatShortZonedTime(at, LA);
    const berlin = formatShortZonedTime(at, BERLIN);
    expect(la).not.toMatch(weekdayName);
    expect(la).not.toContain("2026");
    expect(berlin).not.toMatch(weekdayName);
    expect(berlin).not.toContain("2026");
    expect(la).toContain(part(at, LA, "month", { month: "short" }));
    expect(la).toMatch(/\b7\b/);
    expect(la).toContain("6:32");
    expect(la).toContain(
      part(at, LA, "timeZoneName", { timeZoneName: "short" }),
    );
    expect(berlin).toMatch(/\b8\b/);
    expect(berlin).toContain("3:32");
    expect(berlin).toContain(
      part(at, BERLIN, "timeZoneName", { timeZoneName: "short" }),
    );
  });

  it("uses the process zone when it is given none or one this runtime does not know (task cdab5103)", () => {
    const at = utc("2026-12-08T02:32:00Z");
    const own = formatShortZonedTime(at, PROCESS_ZONE);
    expect(own).not.toBe(formatShortZonedTime(at, LA));
    expect(formatShortZonedTime(at)).toBe(own);
    expect(formatShortZonedTime(at, null)).toBe(own);
    expect(formatShortZonedTime(at, "Not/AZone")).toBe(own);
  });
});
