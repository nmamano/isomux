// What a call reads from Google (task d49f6630): the events on the data channel
// and the answer's network addresses. The first conversation is one that Google
// sent on 2026-12-23, with other words. The interim pieces and the request for
// a new connection are from Google's documentation.

import { expect, it } from "bun:test";
import { googleEventReader, withFoundations } from "./google-live.ts";

type GoogleEvent = Parameters<ReturnType<typeof googleEventReader>>[0] &
  Record<string, unknown>;

// What the call hears of these events, in order.
function read(events: GoogleEvent[]): unknown[][] {
  const heard: unknown[][] = [];
  const reader = googleEventReader({
    onHearing: (text) => heard.push(["hearing", text]),
    onWords: (text) => heard.push(["words", text]),
    onReplace: () => heard.push(["replace"]),
    onLost: () => heard.push(["lost"]),
    onGoogleError: (reason) => heard.push(["error", reason]),
  });
  for (const event of events) reader(event);
  return heard;
}

const start = (id: string, source: "user" | "model"): GoogleEvent => ({
  transcript_id: id,
  source,
  event_type: "output.transcript.start",
});
const piece = (id: string, text: string, type = "final"): GoogleEvent => ({
  transcript_id: id,
  text,
  transcription_type: type,
  event_type: "output.transcript.delta",
});
const stop = (id: string): GoogleEvent => ({
  transcript_id: id,
  event_type: "output.transcript.stop",
});

it("reads the member's turn out of a real conversation, and nothing of the model's own", () => {
  expect(
    read([
      { event_type: "interaction.connected" },
      {
        interaction_id: "v1_X",
        status: "in_progress",
        event_type: "interaction.status_update",
      },
      start("tr_0", "user"),
      piece("tr_0", "We are out of milk."),
      stop("tr_0"),
      {
        event_type: "output.audio.start",
        stream_id: "out_0",
        mime_type: "audio/pcm;rate=24000",
      },
      { ...start("tr_1", "model"), stream_id: "out_0" },
      piece("tr_1", "Sure "),
      piece("tr_1", "thing."),
      {
        call_id: "call_4",
        name: "thinker:call_tool_use_thinker_agent",
        arguments: {},
        event_type: "function_call",
      },
      stop("tr_1"),
      { event_type: "output.audio.stop", stream_id: "out_0" },
    ]),
  ).toEqual([
    // The turn has begun before any word is written.
    ["hearing", ""],
    ["hearing", "We are out of milk."],
    ["words", "We are out of milk."],
  ]);
});

it("takes a guess as heard so far, and only the final words into the turn", () => {
  const heard = read([
    start("tr_0", "user"),
    piece("tr_0", "Buy ilk", "interim"),
    piece("tr_0", "Buy milk "),
    piece("tr_0", "and legs", "interim"),
    piece("tr_0", "and eggs."),
    stop("tr_0"),
  ]);
  expect(heard).toEqual([
    ["hearing", ""],
    ["hearing", "Buy ilk"],
    ["hearing", "Buy milk "],
    ["hearing", "Buy milk and legs"],
    ["hearing", "Buy milk and eggs."],
    ["words", "Buy milk and eggs."],
  ]);
});

// The model talks by itself, so both turns can be open at once.
it("keeps the member's turn apart from one of the model that is open", () => {
  const heard = read([
    start("tr_1", "model"),
    piece("tr_1", "There is milk and--"),
    start("tr_2", "user"),
    { event_type: "output.interrupted" },
    piece("tr_2", "Wait."),
    piece("tr_1", " eggs"),
    stop("tr_1"),
    stop("tr_2"),
  ]);
  expect(heard).toEqual([
    ["hearing", ""],
    ["hearing", "Wait."],
    ["words", "Wait."],
  ]);
});

it("tells a request for a new connection from the end, and drops pieces of a turn that never began", () => {
  for (const [type, call] of [
    ["interaction.requires_reconnection", "replace"],
    ["interaction.completed", "lost"],
    ["interaction.cancelled", "lost"],
  ])
    expect(
      read([
        piece("tr_9", "half a word"),
        stop("tr_9"),
        { event_type: type },
        {},
      ]),
    ).toEqual([[call]]);
});

// Firefox drops a candidate with no foundation, and Google writes none.
it("gives each address of Google's answer a foundation of its own, and leaves the rest as it is", () => {
  const rest = " 1 udp 2113932031 192.0.2.7 3478 typ host generation 0";
  const other = " 1 tcp 2113932030 192.0.2.7 443 typ host tcptype passive";
  const before = ["v=0", "a=ice-lite", "m=audio 3478 UDP/TLS/RTP/SAVPF 111"];
  const after = ["a=candidate:7" + other, "a=rtpmap:111 opus/48000/2", ""];
  const sdp = (candidates: string[]) =>
    [...before, ...candidates, ...after].join("\r\n");

  const fixed = withFoundations(
    sdp(["a=candidate:" + rest, "a=candidate:" + other]),
  );
  const found = [...fixed.matchAll(/^a=candidate:(\S+)( .*)$/gm)].map(
    ([, foundation, line]) => ({ foundation, line: line.trimEnd() }),
  );
  expect(found.map(({ line }) => line)).toEqual([rest, other, other]);
  // RFC 8839: 1 to 32 letters, digits, + or /.
  for (const { foundation } of found)
    expect(foundation).toMatch(/^[A-Za-z0-9+/]{1,32}$/);
  expect(found[0].foundation).not.toBe(found[1].foundation);
  expect(fixed.replace(/^a=candidate:.*\r\n/gm, "")).toBe(
    sdp([]).replace(/^a=candidate:.*\r\n/gm, ""),
  );
  // Chrome's own answers have one: nothing changes.
  expect(withFoundations(sdp([]))).toBe(sdp([]));
});

// From Google's documentation. Its words can hold anything, so they stay out.
it("tells the kind of an error, and asks for a new session when this one failed", () => {
  for (const [code, reason] of [
    [429, "limit"],
    ["RESOURCE_EXHAUSTED", "limit"],
    [401, "auth"],
    [403, "auth"],
    ["UNAUTHENTICATED", "auth"],
    ["PERMISSION_DENIED", "auth"],
    [500, "server"],
    [503, "server"],
    ["INTERNAL", "server"],
    ["UNAVAILABLE", "server"],
    [400, "other"],
    ["You said fridge", "other"],
    [undefined, "other"],
  ])
    expect({
      code,
      heard: read([
        {
          event_type: "error",
          error: { code, message: "You said fridge" } as GoogleEvent["error"],
        },
      ]),
    }).toEqual({ code, heard: [["error", reason]] });
  expect(read([{ event_type: "error" }])).toEqual([["error", "other"]]);
  expect(
    read([
      { event_type: "interaction.status_update", status: "in_progress" },
      { event_type: "interaction.status_update", status: "failed" },
    ]),
  ).toEqual([["error", "failed"], ["replace"]]);
});
