// The stdio protocol with a WhatsApp bridge child (task d03a61d8): one JSON
// object per line, and a line from the child that is not a valid event is
// dropped (null), never thrown, because the child runs third-party code.

import { describe, expect, it } from "bun:test";
import {
  WHATSAPP_MESSAGE_KINDS,
  encodeCommand,
  mediaRefOf,
  parseBridgeEvent,
  type BridgeCommand,
  type BridgeEvent,
  type WhatsAppMediaRef,
} from "./protocol.ts";

// A text message in a routed chat (slice 2). ts is in milliseconds.
const MESSAGE: BridgeEvent = {
  ev: "message",
  id: "3EB0C431",
  chat: "1203@g.us",
  group: true,
  ts: 1_800_000_000_000,
  fromMe: false,
  sender: "447700900123@s.whatsapp.net",
  senderName: "Aunt Jo",
  senderPhone: "447700900123",
  text: "hello </x> [Nil]",
  mentionsMe: false,
  quotedId: null,
};

const MEDIA: WhatsAppMediaRef = {
  type: "image",
  key: Buffer.alloc(32, 0xfb).toString("base64"),
  path: "/v/t62.7118-24/abc?ccb=11-4&oh=01",
  host: "media-sea1-1.cdn.whatsapp.net",
  mediaType: "image/jpeg",
  size: 12345,
};

describe("whatsapp bridge protocol", () => {
  it("a command is one line that decodes to itself", () => {
    const commands: BridgeCommand[] = [
      { op: "link", method: "qr" },
      { op: "link", method: "code", phone: "447700900123" },
      { op: "logout" },
      { op: "stop" },
      { op: "routes", chats: [] },
      { op: "routes", chats: ["447700900123@s.whatsapp.net", "1203@g.us"] },
      // A reply (slice 2b): the text can hold line breaks; the line cannot.
      {
        op: "send",
        requestId: "ask-1",
        chat: "447700900123@s.whatsapp.net",
        text: "*Helper*\nsee you at 5\n\nbye",
      },
    ];
    for (const cmd of commands) {
      const line = encodeCommand(cmd);
      expect(line.replace(/\n$/, "")).not.toContain("\n");
      expect(JSON.parse(line)).toEqual(cmd);
    }
  });

  it("parses every event the bridge sends", () => {
    const events: BridgeEvent[] = [
      { ev: "qr", code: "2@abc,def,ghi==" },
      { ev: "pairing-code", code: "ABCD1234" },
      { ev: "code-refused" },
      { ev: "linked", phone: "447700900123" },
      { ev: "open" },
      { ev: "closed", statusCode: 401 },
      { ev: "closed", statusCode: null },
      { ev: "log", text: "connection open" },
      { ev: "chat", chat: "1203@g.us", name: "Family", group: true },
      { ev: "activity", chat: "1203@g.us", at: 1_800_000_000_000 },
      MESSAGE,
      {
        ...MESSAGE,
        senderName: null,
        senderPhone: null,
        quotedId: "m0",
        mentionsMe: true,
      },
      // A message that is not plain text (task cd526c01).
      ...WHATSAPP_MESSAGE_KINDS.map((kind): BridgeEvent => ({
        ...MESSAGE,
        text: "",
        kind,
      })),
      { ...MESSAGE, kind: "file", fileName: "bill.pdf", ownSend: true },
      { ...MESSAGE, text: "", kind: "photo", media: MEDIA },
      { ev: "sent", requestId: "ask-1", id: "3EB0SENT" },
      { ev: "send-failed", requestId: "ask-1" },
      // A send with files (task 7ba3ea5d): every part's id, and a failure
      // after some parts went out.
      {
        ev: "sent",
        requestId: "ask-1",
        id: "3EB0SENT",
        ids: ["3EB0SENT", "3EB0IMG", "3EB0DOC"],
      },
      { ev: "send-failed", requestId: "ask-1", partial: true },
    ];
    for (const event of events)
      expect(parseBridgeEvent(JSON.stringify(event))).toEqual(event);
  });

  it("keeps only the known fields of a message and a send answer: a contact's own WhatsApp name never passes", () => {
    const line = JSON.stringify({
      ...MESSAGE,
      pushName: "Nil",
      verifiedBizName: "Isomux",
    });
    expect(parseBridgeEvent(line)).toEqual(MESSAGE);
    // The send answers too: the supervisor keys on requestId alone.
    expect(
      parseBridgeEvent(
        JSON.stringify({
          ev: "sent",
          requestId: "ask-1",
          id: "3EB0SENT",
          chat: "x",
          text: "y",
        }),
      ),
    ).toEqual({ ev: "sent", requestId: "ask-1", id: "3EB0SENT" });
    expect(
      parseBridgeEvent(
        JSON.stringify({
          ev: "send-failed",
          requestId: "ask-1",
          error: "boom",
        }),
      ),
    ).toEqual({ ev: "send-failed", requestId: "ask-1" });
    // An activity carries the chat and the time only.
    expect(
      parseBridgeEvent(
        JSON.stringify({
          ev: "activity",
          chat: "1203@g.us",
          at: 5,
          text: "hello",
          sender: "447700900123@s.whatsapp.net",
        }),
      ),
    ).toEqual({ ev: "activity", chat: "1203@g.us", at: 5 });
  });

  // The bridge has its own copy of the kinds: a kind the server does not know
  // must not lose the message (task cd526c01).
  it("a message with an unknown kind is kept as other, and a bad file name or own-send mark is left out", () => {
    const parsed = (over: Record<string, unknown>) =>
      parseBridgeEvent(JSON.stringify({ ...MESSAGE, ...over }));
    for (const kind of ["hologram", "", "constructor"])
      expect(parsed({ kind })).toEqual({ ...MESSAGE, kind: "other" });
    for (const fileName of ["", 5, null, ["a.pdf"]])
      expect(parsed({ kind: "file", fileName })).toStrictEqual({
        ...MESSAGE,
        kind: "file",
      });
    for (const ownSend of [false, 1, "true", null])
      expect(parsed({ ownSend })).toStrictEqual(MESSAGE);
  });

  // The message counts without its file (task cd526c01).
  it("a message whose file is not of its form, or is view once, is kept without the file", () => {
    const parsed = (kind: string, media: unknown) =>
      parseBridgeEvent(JSON.stringify({ ...MESSAGE, text: "", kind, media }));
    for (const media of [{ ...MEDIA, key: "short" }, { ...MEDIA, path: 5 }, 7])
      expect(parsed("photo", media)).toStrictEqual({
        ...MESSAGE,
        text: "",
        kind: "photo",
      });
    const once = WHATSAPP_MESSAGE_KINDS.filter((k) =>
      k.startsWith("view-once"),
    );
    expect(once.length).toBeGreaterThan(0);
    for (const kind of once)
      expect(parsed(kind, MEDIA)).toStrictEqual({ ...MESSAGE, text: "", kind });
  });

  it("drops a line that is not a valid event", () => {
    for (const line of [
      "",
      "not json",
      "null",
      "[1]",
      "{}",
      '{"ev":"nope"}',
      '{"ev":"qr"}',
      '{"ev":"qr","code":5}',
      '{"ev":"linked","phone":null}',
      '{"ev":"closed","statusCode":"401"}',
      '{"ev":"log","text":{"x":1}}',
      '{"ev":"chat","chat":"1203@g.us","name":"Family"}',
      '{"ev":"chat","chat":"1203@g.us","name":null,"group":true}',
      '{"ev":"sent","requestId":"ask-1"}',
      '{"ev":"sent","requestId":7,"id":"3EB0SENT"}',
      '{"ev":"sent","requestId":"ask-1","id":null}',
      '{"ev":"send-failed"}',
      '{"ev":"send-failed","requestId":null}',
      '{"ev":"activity","chat":"1203@g.us"}',
      '{"ev":"activity","chat":"1203@g.us","at":"5"}',
      '{"ev":"activity","chat":"1203@g.us","at":1e999}',
      '{"ev":"activity","chat":null,"at":5}',
      ...(
        [
          ["id", 5],
          ["chat", null],
          ["group", "yes"],
          ["ts", "1"],
          ["fromMe", 1],
          ["sender", undefined],
          ["senderName", 3],
          ["senderPhone", false],
          ["text", null],
          ["mentionsMe", "no"],
          ["quotedId", 7],
          ["kind", 5],
          ["kind", null],
        ] as const
      ).map(([key, value]) => JSON.stringify({ ...MESSAGE, [key]: value })),
    ])
      expect(parseBridgeEvent(line)).toBeNull();
  });
});

// Where a message's file is (task cd526c01): the event and the chat log's file
// go through the same check, and its fields come from an outside sender.
describe("mediaRefOf", () => {
  it("takes a reference at its bounds, with its known fields only", () => {
    const good: Partial<WhatsAppMediaRef>[] = [
      {},
      ...(["image", "video", "audio", "document"] as const).map((type) => ({
        type,
      })),
      { host: null, size: null, mediaType: "" },
      { size: 0 },
      { path: "/" + "p".repeat(2047), mediaType: "m".repeat(100) },
      { host: "h".repeat(255) },
    ];
    for (const over of good)
      expect(mediaRefOf({ ...MEDIA, ...over, sha256: "x" })).toStrictEqual({
        ...MEDIA,
        ...over,
      });
  });

  it("is undefined when a field is missing or not of its form", () => {
    const key = (bytes: number) => Buffer.alloc(bytes, 0xfb).toString("base64");
    const bad: [keyof WhatsAppMediaRef, unknown[]][] = [
      ["type", ["sticker", "", "constructor", 1, null]],
      [
        "key",
        [
          key(31),
          key(33),
          "",
          // The same 32 bytes, written in another way.
          MEDIA.key.replace(/=$/, ""),
          Buffer.alloc(32, 0xfb).toString("base64url"),
          ` ${MEDIA.key}`,
          key(32).slice(0, 42) + "t=",
          "A".repeat(100_000),
          null,
          7,
        ],
      ],
      ["path", ["", "v/abc", "@evil.example/x", "/" + "p".repeat(2048), null]],
      ["host", [5, "h".repeat(256), ["a.whatsapp.net"]]],
      ["mediaType", ["m".repeat(101), null, 5]],
      ["size", [-1, NaN, Infinity, "5"]],
    ];
    for (const [field, values] of bad)
      for (const value of [...values, undefined])
        expect({
          field,
          value: String(value).slice(0, 60),
          got: mediaRefOf({ ...MEDIA, [field]: value }),
        }).toStrictEqual({
          field,
          value: String(value).slice(0, 60),
          got: undefined,
        });
    for (const v of [undefined, null, "x", 5, [], [MEDIA], {}])
      expect(mediaRefOf(v)).toBeUndefined();
  });
});
