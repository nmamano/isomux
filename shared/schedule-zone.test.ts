// A schedule keeps the zone it was set in (task 2f7ee072): nextScheduledFire
// computes a clock schedule in its own zone, across DST changes, and a
// schedule with no zone keeps today's server-local result. scheduleZoneForWrite
// decides which zone a create or an edit stores.
//
// The process runs in a zone that is none of the schedule zones, so code that
// computes in the process zone goes red.

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  nextScheduledFire,
  scheduleZoneForWrite,
} from "./schedule-next-fire.ts";
import { humanizeSchedule, type Schedule } from "./types.ts";
import { scheduleText } from "./i18n/schedule.ts";
import { translatorFor } from "./i18n/translate.ts";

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
const NY = "America/New_York";
const BERLIN = "Europe/Berlin";
const SYDNEY = "Australia/Sydney";
const utc = (iso: string) => Date.parse(iso);

function next(schedule: Schedule, now: number): number {
  const at = nextScheduledFire(schedule, now, now);
  if (at === null)
    throw new Error(`no next fire for ${JSON.stringify(schedule)}`);
  return at;
}
const daily = (hour: number, minute: number, timeZone?: string): Schedule => ({
  type: "daily",
  hour,
  minute,
  ...(timeZone ? { timeZone } : {}),
});

it("runs in a process zone that is none of the schedule zones", () => {
  expect(new Date(utc("2027-01-15T00:00:00Z")).getTimezoneOffset()).toBe(-330);
  expect(new Date(utc("2027-07-15T00:00:00Z")).getTimezoneOffset()).toBe(-330);
});

describe("nextScheduledFire in the schedule's zone", () => {
  it("fires a daily time at that wall clock in the zone, today or tomorrow", () => {
    // 9:00 in Los Angeles is 17:00 UTC in winter.
    expect(next(daily(9, 0, LA), utc("2027-01-05T16:00:00Z"))).toBe(
      utc("2027-01-05T17:00:00Z"),
    );
    // A slot equal to now is past.
    expect(next(daily(9, 0, LA), utc("2027-01-05T17:00:00Z"))).toBe(
      utc("2027-01-06T17:00:00Z"),
    );
    // In summer the same wall clock is an hour earlier in UTC.
    expect(next(daily(9, 0, LA), utc("2027-07-05T15:00:00Z"))).toBe(
      utc("2027-07-05T16:00:00Z"),
    );
  });

  it("computes a schedule with no zone in the process zone, as today", () => {
    // 9:00 in Kolkata is 03:30 UTC.
    expect(next(daily(9, 0), utc("2027-01-05T03:00:00Z"))).toBe(
      utc("2027-01-05T03:30:00Z"),
    );
    expect(
      next(
        { type: "weekly", weekday: 1, hour: 20, minute: 0 },
        utc("2027-01-04T00:00:00Z"),
      ),
    ).toBe(utc("2027-01-04T14:30:00Z"));
    expect(
      next(
        { type: "monthly", day: 31, hour: 23, minute: 30 },
        utc("2027-02-01T00:00:00Z"),
      ),
    ).toBe(utc("2027-02-28T18:00:00Z"));
  });

  it("fires a time in a spring-forward gap once, an hour later, and goes back to the time the next day", () => {
    // Los Angeles, 2027-03-14: 2:00 jumps to 3:00.
    const la = daily(2, 30, LA);
    const first = next(la, utc("2027-03-14T08:00:00Z"));
    expect(first).toBe(utc("2027-03-14T10:30:00Z"));
    expect(next(la, first)).toBe(utc("2027-03-15T09:30:00Z"));
    // Berlin, 2027-03-28.
    expect(next(daily(2, 30, BERLIN), utc("2027-03-27T23:00:00Z"))).toBe(
      utc("2027-03-28T01:30:00Z"),
    );
    // Sydney, 2027-10-03 (southern hemisphere: spring is in October).
    expect(next(daily(2, 30, SYDNEY), utc("2027-10-02T14:00:00Z"))).toBe(
      utc("2027-10-02T16:30:00Z"),
    );
  });

  it("fires a time a fall-back repeats once, at its first instant", () => {
    // Los Angeles, 2027-11-07: 1:30 happens at 08:30Z and again at 09:30Z.
    const la = daily(1, 30, LA);
    const first = next(la, utc("2027-11-07T07:00:00Z"));
    expect(first).toBe(utc("2027-11-07T08:30:00Z"));
    expect(next(la, first)).toBe(utc("2027-11-08T09:30:00Z"));
    // Berlin, 2027-10-31: 2:30 at 00:30Z and again at 01:30Z.
    const berlin = daily(2, 30, BERLIN);
    const firstBerlin = next(berlin, utc("2027-10-30T23:00:00Z"));
    expect(firstBerlin).toBe(utc("2027-10-31T00:30:00Z"));
    expect(next(berlin, firstBerlin)).toBe(utc("2027-11-01T01:30:00Z"));
    // Sydney, 2027-04-04: 2:30 at 15:30Z (Apr 3) and again at 16:30Z.
    const sydney = daily(2, 30, SYDNEY);
    const firstSydney = next(sydney, utc("2027-04-03T14:00:00Z"));
    expect(firstSydney).toBe(utc("2027-04-03T15:30:00Z"));
    expect(next(sydney, firstSydney)).toBe(utc("2027-04-04T16:30:00Z"));
  });

  it("takes a weekly day in the schedule's zone when that day differs in UTC and in the process zone", () => {
    // Monday 20:00 in Los Angeles is Tuesday 04:00 UTC and Tuesday 09:30 in
    // Kolkata.
    const monday = {
      type: "weekly",
      weekday: 1,
      hour: 20,
      minute: 0,
      timeZone: LA,
    } as const;
    // From Sunday noon in Los Angeles.
    expect(next(monday, utc("2027-01-03T20:00:00Z"))).toBe(
      utc("2027-01-05T04:00:00Z"),
    );
    // From Monday 21:00 in Los Angeles (Tuesday in UTC): next week.
    expect(next(monday, utc("2027-01-05T05:00:00Z"))).toBe(
      utc("2027-01-12T04:00:00Z"),
    );
    // From Monday 19:00 in Los Angeles, already Tuesday in Kolkata: tonight.
    expect(next(monday, utc("2027-01-05T03:00:00Z"))).toBe(
      utc("2027-01-05T04:00:00Z"),
    );
  });

  it("clamps a monthly day in the schedule's zone, in the month the zone is in", () => {
    const last = {
      type: "monthly",
      day: 31,
      hour: 23,
      minute: 30,
      timeZone: LA,
    } as const;
    // 2027-03-01 00:00Z is still February 28 in Los Angeles: February's last
    // day, 23:30 PST.
    expect(next(last, utc("2027-03-01T00:00:00Z"))).toBe(
      utc("2027-03-01T07:30:00Z"),
    );
    // After it, March 31 (PDT).
    expect(next(last, utc("2027-03-01T07:30:00Z"))).toBe(
      utc("2027-04-01T06:30:00Z"),
    );
    // April has 30 days.
    expect(next(last, utc("2027-04-01T06:30:00Z"))).toBe(
      utc("2027-05-01T06:30:00Z"),
    );
  });

  it("keeps the instant of a schedule set in Los Angeles when the member is now in New York", () => {
    // The zone lives on the schedule, so the member's zone cannot move it.
    const nine = daily(9, 0, LA);
    const now = utc("2027-01-05T12:00:00Z");
    expect(next(nine, now)).toBe(utc("2027-01-05T17:00:00Z"));
    expect(next(daily(9, 0, NY), now)).toBe(utc("2027-01-05T14:00:00Z"));
  });

  it("gives an interval and a none schedule no clock zone", () => {
    expect(nextScheduledFire({ type: "none" }, 0, 1)).toBeNull();
    expect(nextScheduledFire({ type: "interval", minutes: 60 }, 0, 1)).toBe(
      3_600_000,
    );
  });
});

describe("scheduleZoneForWrite", () => {
  const zoneOf = (s: Schedule) => ("timeZone" in s ? s.timeZone : undefined);

  it("on a create, takes the setter's zone, or none when it is unknown", () => {
    expect(zoneOf(scheduleZoneForWrite(daily(9, 0), undefined, LA))).toBe(LA);
    expect(
      "timeZone" in scheduleZoneForWrite(daily(9, 0), undefined, null),
    ).toBe(false);
  });

  it("keeps a valid zone the request names, over the setter's and the stored one", () => {
    expect(
      zoneOf(scheduleZoneForWrite(daily(9, 0, "Asia/Tokyo"), undefined, LA)),
    ).toBe("Asia/Tokyo");
    expect(
      zoneOf(
        scheduleZoneForWrite(
          daily(9, 0, "Asia/Tokyo"),
          daily(9, 0, BERLIN),
          LA,
        ),
      ),
    ).toBe("Asia/Tokyo");
  });

  it("keeps the stored zone when the time fields do not change", () => {
    // A prompt-only edit sends the schedule back without its zone.
    expect(
      zoneOf(scheduleZoneForWrite(daily(9, 0), daily(9, 0, BERLIN), LA)),
    ).toBe(BERLIN);
    const weekly = (
      weekday: 0 | 1 | 2 | 3 | 4 | 5 | 6,
      z?: string,
    ): Schedule => ({
      type: "weekly",
      weekday,
      hour: 9,
      minute: 0,
      ...(z ? { timeZone: z } : {}),
    });
    expect(zoneOf(scheduleZoneForWrite(weekly(3), weekly(3, BERLIN), LA))).toBe(
      BERLIN,
    );
    const monthly = (day: number, z?: string): Schedule => ({
      type: "monthly",
      day,
      hour: 9,
      minute: 0,
      ...(z ? { timeZone: z } : {}),
    });
    expect(
      zoneOf(scheduleZoneForWrite(monthly(15), monthly(15, BERLIN), LA)),
    ).toBe(BERLIN);
    // A stored schedule with no zone stays with none (the server's zone).
    expect(
      "timeZone" in scheduleZoneForWrite(daily(9, 0), daily(9, 0), LA),
    ).toBe(false);
  });

  it("takes the setter's zone when any time field or the type changes", () => {
    const stored = daily(9, 0, BERLIN);
    expect(zoneOf(scheduleZoneForWrite(daily(10, 0), stored, LA))).toBe(LA);
    expect(zoneOf(scheduleZoneForWrite(daily(9, 5), stored, LA))).toBe(LA);
    const weekly = (
      weekday: 0 | 1 | 2 | 3 | 4 | 5 | 6,
      z?: string,
    ): Schedule => ({
      type: "weekly",
      weekday,
      hour: 9,
      minute: 0,
      ...(z ? { timeZone: z } : {}),
    });
    expect(zoneOf(scheduleZoneForWrite(weekly(4), weekly(3, BERLIN), LA))).toBe(
      LA,
    );
    const monthly = (day: number, z?: string): Schedule => ({
      type: "monthly",
      day,
      hour: 9,
      minute: 0,
      ...(z ? { timeZone: z } : {}),
    });
    expect(
      zoneOf(scheduleZoneForWrite(monthly(16), monthly(15, BERLIN), LA)),
    ).toBe(LA);
    // Same hour and minute, another type.
    expect(zoneOf(scheduleZoneForWrite(weekly(3), stored, LA))).toBe(LA);
    // A changed time with no setter zone: no zone (the server's), never the
    // stale stored one.
    expect("timeZone" in scheduleZoneForWrite(daily(10, 0), stored, null)).toBe(
      false,
    );
  });

  it("ignores an invalid zone the request names", () => {
    expect(
      zoneOf(
        scheduleZoneForWrite(daily(9, 0, "Mars/Base"), daily(9, 0, BERLIN), LA),
      ),
    ).toBe(BERLIN);
    expect(
      zoneOf(scheduleZoneForWrite(daily(9, 0, "Mars/Base"), undefined, LA)),
    ).toBe(LA);
  });

  it("gives interval and none schedules no zone", () => {
    const interval = scheduleZoneForWrite(
      { type: "interval", minutes: 60, timeZone: LA } as unknown as Schedule,
      daily(9, 0, BERLIN),
      LA,
    );
    expect(interval).toEqual({ type: "interval", minutes: 60 });
    expect(scheduleZoneForWrite({ type: "none" }, undefined, LA)).toEqual({
      type: "none",
    });
  });
});

describe("the zone in a schedule's text", () => {
  const text = (schedule: Schedule, readerZone?: string) =>
    scheduleText("en", translatorFor("en").t, schedule, readerZone);

  it("names the zone for a reader in another zone, and not for one in it", () => {
    for (const schedule of [
      daily(9, 0, BERLIN),
      {
        type: "weekly",
        weekday: 1,
        hour: 9,
        minute: 0,
        timeZone: BERLIN,
      } as const,
      {
        type: "monthly",
        day: 3,
        hour: 9,
        minute: 0,
        timeZone: BERLIN,
      } as const,
    ]) {
      expect(text(schedule, LA)).toContain(BERLIN);
      expect(text(schedule, BERLIN)).not.toContain(BERLIN);
      expect(text(schedule, BERLIN)).toContain("09:00");
    }
    // No zone stored: no zone named here (the wire names the server's).
    expect(text(daily(9, 0), LA)).not.toContain("/");
  });

  it("names the zone in the agents' text whenever the schedule has one", () => {
    expect(humanizeSchedule(daily(9, 0, BERLIN))).toContain(BERLIN);
    expect(humanizeSchedule(daily(9, 0))).not.toContain("/");
  });
});
