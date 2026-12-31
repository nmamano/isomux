// The time a message was sent, as the agent reads it (task 00cd2494): right
// after the sender label, or first when the message has none. Only in the text
// the engine gets: the chat shows its own times, and the system prompt stays
// the same on every turn. An engine's own command gets none.

import { CALL_UNREAD_NOTE } from "../shared/identity.ts";
import { localTimeZone, validTimeZone } from "../shared/time-zone.ts";

// Keyed by the raw zone: a session's TZ, so a few values.
const formats = new Map<string, Intl.DateTimeFormat>();

// A zone Intl does not know (a TZ value a member set) reads as this process's,
// since a throw here would stop the message.
function formatOf(timeZone: string): Intl.DateTimeFormat {
  let format = formats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone: validTimeZone(timeZone) ?? localTimeZone(),
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      timeZoneName: "short",
    });
    formats.set(timeZone, format);
  }
  return format;
}

// "2026-12-31 14:05 PST", in `timeZone`.
export function formatSentTime(ms: number, timeZone: string): string {
  const p: Record<string, string> = {};
  for (const { type, value } of formatOf(timeZone).formatToParts(new Date(ms)))
    p[type] = value;
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute} ${p.timeZoneName}`;
}

// The same as it stands in a message: "[2026-12-31 14:05 PST] ".
export function sentTimeStamp(ms: number, timeZone: string): string {
  return `[${formatSentTime(ms, timeZone)}] `;
}

// The stamp first, or after one label at the start of the first line. A name
// or a device can hold a bracket, so the label ends where the first stamp
// starts: a stamp the member typed comes after ours.
const FIRST_STAMP_RE =
  /^(\[[^\n]*?\] )??\[\d{4}-\d\d-\d\d \d\d:\d\d [A-Z]{2,4}(?:[+-]\d{1,2}(?::\d\d)?)?\] /;
const UNREAD_START = `${CALL_UNREAD_NOTE}\n\n`;

// An engine's user message without its stamp, for the match with the chat's
// text (edit-target.ts). A message from before the stamp comes back unchanged.
export function stripSentTime(text: string): string {
  const start = text.startsWith(UNREAD_START) ? UNREAD_START : "";
  return (
    start +
    text
      .slice(start.length)
      .replace(FIRST_STAMP_RE, (_all, label?: string) => label ?? "")
  );
}
