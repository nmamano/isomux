// Time zones (task 2f7ee072). A member's zone comes from their browser; the
// office uses it for their agents' TZ, for the times the office states, and
// for the schedules they set. All zones are IANA names ("America/New_York").

const MAX_ZONE_LENGTH = 64;

// Keyed by the zone's own spelling (validTimeZone), so a caller's case
// variants add no entries.
const partsFormats = new Map<string, Intl.DateTimeFormat>();
function partsFormat(timeZone: string): Intl.DateTimeFormat {
  let format = partsFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
      weekday: "short",
    });
    partsFormats.set(timeZone, format);
  }
  return format;
}

// The IANA zone `value` names, in the zone's own spelling ("america/new_york"
// is "America/New_York": TZ reads a wrong case as UTC), or null when it is
// not one this runtime knows. "Etc/Unknown" (what a browser with no zone
// reports) is null.
export function validTimeZone(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_ZONE_LENGTH) return null;
  let zone: string;
  try {
    zone = new Intl.DateTimeFormat("en-US", {
      timeZone: trimmed,
    }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
  return zone === "Etc/Unknown" ? null : zone;
}

// The zone of this process (the server's, or the browser's in the UI).
export function localTimeZone(): string {
  return new Intl.DateTimeFormat().resolvedOptions().timeZone;
}

// The wall clock of instant `ms` in `timeZone`. `month` counts from 0 and
// `weekday` is 0 for Sunday, as in Date.
export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function wallClock(
  ms: number,
  timeZone: string,
): ZonedParts & { second: number } {
  const out: Record<string, string> = {};
  for (const part of partsFormat(timeZone).formatToParts(new Date(ms)))
    out[part.type] = part.value;
  return {
    year: Number(out.year),
    month: Number(out.month) - 1,
    day: Number(out.day),
    // Some runtimes write midnight as 24 even with h23.
    hour: Number(out.hour) % 24,
    minute: Number(out.minute),
    second: Number(out.second),
    weekday: WEEKDAYS.indexOf(out.weekday ?? ""),
  };
}

export function zonedParts(ms: number, timeZone: string): ZonedParts {
  const { second: _second, ...parts } = wallClock(ms, timeZone);
  return parts;
}

// How far the zone's wall clock is ahead of UTC at instant `ms`.
function offsetAt(ms: number, timeZone: string): number {
  const w = wallClock(ms, timeZone);
  const wall = Date.UTC(w.year, w.month, w.day, w.hour, w.minute, w.second);
  return wall - (ms - (((ms % 1000) + 1000) % 1000));
}

const DAY_MS = 86_400_000;

// The instant of a wall-clock time in `timeZone`, as `new Date(y, m, d, h,
// min)` gives it in the local zone: a day or month out of range rolls over, a
// time in a spring-forward gap moves forward by the gap, and a time a
// fall-back repeats is its first instant.
export function zonedWallTime(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): number {
  // The wall time read as UTC; the offsets a day either side bound the two
  // the zone can have at it (zones change offset at most once a day).
  const wall = Date.UTC(year, month, day, hour, minute);
  const before = offsetAt(wall - DAY_MS, timeZone);
  const after = offsetAt(wall + DAY_MS, timeZone);
  const early = wall - before;
  const late = wall - after;
  const earlyFits = offsetAt(early, timeZone) === before;
  const lateFits = offsetAt(late, timeZone) === after;
  if (earlyFits && lateFits) return Math.min(early, late);
  if (earlyFits) return early;
  if (lateFits) return late;
  // A gap: the wall time read in the offset before it, which the clock shows
  // as the time moved forward by the gap.
  return early;
}

// A formatter of times for an agent or a member to read, in en-US with the
// zone name. No zone, or one this runtime does not know: the local one.
// Each zone's Intl.DateTimeFormat is made once.
function zonedFormatter(
  options: Intl.DateTimeFormatOptions,
): (ms: number, timeZone?: string | null) => string {
  const formats = new Map<string, Intl.DateTimeFormat>();
  return (ms, timeZone) => {
    const zone = validTimeZone(timeZone) ?? localTimeZone();
    let format = formats.get(zone);
    if (!format) {
      format = new Intl.DateTimeFormat("en-US", {
        ...options,
        timeZone: zone,
        hour: "numeric",
        minute: "2-digit",
        timeZoneName: "short",
      });
      formats.set(zone, format);
    }
    return format.format(new Date(ms));
  };
}

// With the date: "Mon, Dec 7, 2026, 6:32 PM PST".
export const formatZonedTime = zonedFormatter({
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
});

// For a member when the date is near: "Nov 20, 2:00 PM PST", no weekday and
// no year.
export const formatShortZonedTime = zonedFormatter({
  month: "short",
  day: "numeric",
});
