// The time stamp on what an agent reads (task 00cd2494): its text, and the
// strip an edit matches with. Where each message gets it:
// test-support/sent-time.di.test.ts.

import { describe, expect, it } from "bun:test";
import { CALL_UNREAD_NOTE } from "../shared/identity.ts";
import { formatSentTime, sentTimeStamp, stripSentTime } from "./sent-time.ts";
import {
  CALL_WORDS_NOTE,
  CARRIED_NOTE_ONE,
  CARRIED_NOTE_OTHER,
  MEMBER_INTERRUPT_NOTE,
  QUEUED_NOTE_ONE,
  QUEUED_NOTE_OTHER,
  stripTurnNotes,
} from "./turn-notes.ts";

const LA = "America/Los_Angeles";

describe("the time of a message", () => {
  it("is the wall clock of the zone, with the zone's name at that date", () => {
    const at: [number, string, string][] = [
      [Date.UTC(2026, 11, 31, 22, 5), LA, "2026-12-31 14:05 PST"],
      [Date.UTC(2026, 6, 1, 6, 9), LA, "2026-06-30 23:09 PDT"],
      // Midnight is 00, never 24.
      [Date.UTC(2027, 0, 1, 8, 0), LA, "2027-01-01 00:00 PST"],
      [
        Date.UTC(2026, 11, 31, 22, 5),
        "Europe/Berlin",
        "2026-12-31 23:05 GMT+1",
      ],
      [
        Date.UTC(2026, 11, 31, 22, 5),
        "Asia/Kolkata",
        "2027-01-01 03:35 GMT+5:30",
      ],
      [Date.UTC(2026, 0, 2, 3, 4), "UTC", "2026-01-02 03:04 UTC"],
    ];
    expect(at.map(([ms, zone]) => formatSentTime(ms, zone))).toEqual(
      at.map(([, , text]) => text),
    );
    expect(sentTimeStamp(at[0][0], LA)).toBe("[2026-12-31 14:05 PST] ");
  });

  // The zone is a raw TZ value, which a member can set to anything. A throw
  // here would stop every message to the agent.
  it("in a zone Intl does not know, is the time in this process's zone", () => {
    const ms = Date.UTC(2026, 11, 31, 22, 5);
    const local = formatSentTime(
      ms,
      new Intl.DateTimeFormat().resolvedOptions().timeZone,
    );
    for (const zone of [":America/New_York", "Mars/Base", ""])
      expect(formatSentTime(ms, zone)).toBe(local);
  });
});

describe("a message without its time", () => {
  const STAMP = "[2026-12-31 14:05 PST] ";
  const LATER = "[2027-01-01 09:00 GMT+1] ";

  it("is found in every zone, winter and summer", () => {
    const wrong: string[] = [];
    const zones = [...Intl.supportedValuesOf("timeZone"), "UTC"];
    expect(zones.length).toBeGreaterThan(300);
    for (const zone of zones)
      for (const month of [0, 6]) {
        const stamp = sentTimeStamp(Date.UTC(2026, month, 15, 12), zone);
        if (stripSentTime(`[Nil] ${stamp}hello`) !== "[Nil] hello")
          wrong.push(stamp);
      }
    expect(wrong).toEqual([]);
  });

  const rows: [string, string, string][] = [
    ["no label", `${STAMP}hello`, "hello"],
    ["a label", `[Nil] ${STAMP}hello`, "[Nil] hello"],
    [
      "a device and a zone",
      `[Nil (Phone, America/New_York)] ${STAMP}hello`,
      "[Nil (Phone, America/New_York)] hello",
    ],
    // A name and a device are free text.
    [
      "brackets in the label",
      `[Nil] a (my [old] phone] x)] ${STAMP}hello`,
      "[Nil] a (my [old] phone] x)] hello",
    ],
    [
      "the note of an answer that was not read",
      `${CALL_UNREAD_NOTE}\n\n[Nil] ${STAMP}hello`,
      `${CALL_UNREAD_NOTE}\n\n[Nil] hello`,
    ],
    // Only the office's own stamp goes: what the member wrote stays.
    [
      "a time the member wrote first",
      `[Nil] ${STAMP}${LATER}hello`,
      `[Nil] ${LATER}hello`,
    ],
    [
      "a second line that looks like a message",
      `[Nil] ${STAMP}see\n[Ana] ${LATER}hello`,
      `[Nil] see\n[Ana] ${LATER}hello`,
    ],
  ];
  for (const [name, got, want] of rows)
    it(`loses the office's stamp only: ${name}`, () => {
      expect(stripSentTime(got)).toBe(want);
    });

  it("from before the stamp comes back as it is", () => {
    for (const text of [
      "",
      "hello",
      "[Nil] hello",
      `[Nil] see ${STAMP}above`,
      `[Nil] see\n${STAMP}above`,
      `[Nil] see\n\n[Ana] ${STAMP}above`,
      "[Nil] [2026-12-31] hello",
      "[Nil] [2026-12-31 14:05] hello",
    ])
      expect(stripSentTime(text)).toBe(text);
  });
});

describe("a message without the notes of its turn", () => {
  it("loses each note a turn with one message can start with, alone or together", () => {
    for (const notes of [
      [QUEUED_NOTE_ONE],
      [MEMBER_INTERRUPT_NOTE],
      [CALL_WORDS_NOTE],
      [CARRIED_NOTE_ONE],
      [CARRIED_NOTE_ONE, QUEUED_NOTE_ONE],
      [CARRIED_NOTE_ONE, MEMBER_INTERRUPT_NOTE],
    ])
      expect(
        stripTurnNotes([...notes, "[Nil] hello\n\nyou"].join("\n\n")),
      ).toBe("[Nil] hello\n\nyou");
    // The match puts this one in on the chat's side.
    expect(
      stripTurnNotes(
        `${CARRIED_NOTE_ONE}\n\n${CALL_UNREAD_NOTE}\n\n[Nil] hello`,
      ),
    ).toBe(`${CALL_UNREAD_NOTE}\n\n[Nil] hello`);
  });

  it("keeps a note the member quotes, and the notes of several messages", () => {
    for (const text of [
      `[Nil] what is this?\n\n${QUEUED_NOTE_ONE}\n\nhello`,
      `[Nil] ${QUEUED_NOTE_ONE}\n\nhello`,
      // Not the whole note with its blank line.
      `${QUEUED_NOTE_ONE} hello`,
      `${QUEUED_NOTE_OTHER}\n\n[Nil] one\n\n[Nil] two`,
      `${CARRIED_NOTE_OTHER}\n\n[Nil] one\n\n[Nil] two`,
    ])
      expect(stripTurnNotes(text)).toBe(text);
  });
});
