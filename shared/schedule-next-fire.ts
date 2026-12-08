import { MIN_INTERVAL_MINUTES, type Schedule } from "./types.ts";
import { validTimeZone, zonedParts, zonedWallTime } from "./time-zone.ts";

// The next time a schedule fires after `now`, or null for a job that never
// fires on the clock. A clock schedule fires in its own zone, or in the
// server's local time when it has none (task 2f7ee072). `anchor` is the last fire (or
// the creation time) and matters only to an interval. The scheduler and the
// demo both use it.
export function nextScheduledFire(
  schedule: Schedule,
  anchor: number,
  now: number,
): number | null {
  if (schedule.type === "none") return null;
  if (schedule.type === "interval") {
    const intervalMs =
      Math.max(MIN_INTERVAL_MINUTES, schedule.minutes) * 60_000;
    if (now <= anchor) return anchor + intervalMs;
    const elapsed = now - anchor;
    // floor + 1 (not ceil): when elapsed lands exactly on a period boundary,
    // ceil(N) = N gives nextFireAt == now and the scheduler fires immediately.
    // floor(N) + 1 always returns the *next* future period.
    const periods = Math.floor(elapsed / intervalMs) + 1;
    return anchor + periods * intervalMs;
  }
  const zone = validTimeZone(schedule.timeZone);
  if (zone) return nextZonedFire(schedule, zone, now);
  if (schedule.type === "daily") {
    const next = new Date(now);
    next.setSeconds(0, 0);
    next.setHours(schedule.hour, schedule.minute, 0, 0);
    if (next.getTime() <= now) next.setDate(next.getDate() + 1);
    return next.getTime();
  }
  if (schedule.type === "weekly") {
    const next = new Date(now);
    next.setSeconds(0, 0);
    next.setHours(schedule.hour, schedule.minute, 0, 0);
    const currentDay = next.getDay();
    let daysAhead = (schedule.weekday - currentDay + 7) % 7;
    if (daysAhead === 0 && next.getTime() <= now) daysAhead = 7;
    next.setDate(next.getDate() + daysAhead);
    return next.getTime();
  }
  if (schedule.type === "monthly") {
    // The day is clamped in each month on its own, so day 31 runs on Feb 28
    // and then on Mar 31 again.
    const slot = (year: number, month: number) => {
      const lastDay = new Date(year, month + 1, 0).getDate();
      return new Date(
        year,
        month,
        Math.min(schedule.day, lastDay),
        schedule.hour,
        schedule.minute,
      ).getTime();
    };
    const today = new Date(now);
    const thisMonth = slot(today.getFullYear(), today.getMonth());
    if (thisMonth > now) return thisMonth;
    return slot(today.getFullYear(), today.getMonth() + 1);
  }
  return null;
}

type ClockSchedule = Extract<Schedule, { hour: number }>;

// nextScheduledFire for a clock schedule in `zone`, with the same rules as the
// local branches above: a slot at `now` is past, and a monthly day past its
// month's end runs on the month's last day.
function nextZonedFire(
  schedule: ClockSchedule,
  zone: string,
  now: number,
): number {
  const today = zonedParts(now, zone);
  const at = (year: number, month: number, day: number) =>
    zonedWallTime(year, month, day, schedule.hour, schedule.minute, zone);
  if (schedule.type === "monthly") {
    const slot = (year: number, month: number) => {
      // Day 0 of the next month is this month's last day.
      const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
      return at(year, month, Math.min(schedule.day, lastDay));
    };
    const thisMonth = slot(today.year, today.month);
    if (thisMonth > now) return thisMonth;
    return today.month === 11
      ? slot(today.year + 1, 0)
      : slot(today.year, today.month + 1);
  }
  let daysAhead =
    schedule.type === "weekly" ? (schedule.weekday - today.weekday + 7) % 7 : 0;
  let next = at(today.year, today.month, today.day + daysAhead);
  if (next <= now) {
    daysAhead += schedule.type === "weekly" ? 7 : 1;
    next = at(today.year, today.month, today.day + daysAhead);
  }
  return next;
}

// The schedule to store when `setterZone` (the zone of the member or agent
// that writes, null when unknown) writes `next` over `previous` (absent on a
// create). A clock schedule keeps a valid zone `next` names; else it keeps
// the stored zone when its time fields are unchanged; else it takes the
// setter's zone. Interval and none schedules carry no zone.
export function scheduleZoneForWrite(
  next: Schedule,
  previous: Schedule | undefined,
  setterZone: string | null,
): Schedule {
  if (next.type === "none") return { type: "none" };
  if (next.type === "interval")
    return { type: "interval", minutes: next.minutes };
  const { timeZone: named, ...clock } = next;
  // A setter zone that is no IANA name (a TZ variable such as "PST8PDT")
  // leaves the server's zone.
  const zone =
    validTimeZone(named) ??
    (previous && sameClock(clock, previous)
      ? validTimeZone((previous as ClockSchedule).timeZone)
      : validTimeZone(setterZone));
  return zone ? { ...clock, timeZone: zone } : clock;
}

// Whether `next` sets the same type and time fields as `previous`: a write
// of it keeps the stored zone.
export function sameClock(next: Schedule, previous: Schedule): boolean {
  if (next.type === "none" || next.type === "interval") return false;
  if (previous.type !== next.type) return false;
  if (previous.hour !== next.hour || previous.minute !== next.minute)
    return false;
  if (previous.type === "weekly" && next.type === "weekly")
    return previous.weekday === next.weekday;
  if (previous.type === "monthly" && next.type === "monthly")
    return previous.day === next.day;
  return true;
}

// `schedule` with `zone` filled in when it is a clock schedule that names
// none.
export function withZone(schedule: Schedule, zone: string): Schedule {
  if (schedule.type === "none" || schedule.type === "interval") return schedule;
  return schedule.timeZone ? schedule : { ...schedule, timeZone: zone };
}
