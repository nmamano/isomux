// What the message log says of Telegram's incoming messages (task eea114cc),
// and how each way out of a download ends its row. The real inbound path and
// message log; the bot's loop, the download and the agent's queue are fakes.
// What the agent reads is in supervisor.test.ts, a change of the bot in
// bot-change.test.ts.

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import type { TelegramRoute } from "../../shared/telegram.ts";
import {
  boundLog,
  removeMessageLogs,
  rowsOf,
  said,
  storedText,
  testMessageLog,
} from "../test-support/message-log-fixture.ts";
import type { TelegramMessage } from "./api.ts";
import { createTelegramInbound, updateKey } from "./inbound.ts";

const U = "u-alice";
const BOT = "555";
const GROUP = -1001234567890;

const quiet: { mockRestore(): void }[] = [];
afterEach(() => {
  removeMessageLogs();
  for (const s of quiet.splice(0)) s.mockRestore();
});

function harness() {
  quiet.push(spyOn(console, "warn").mockImplementation(() => {}));
  const seen = new Set<string>();
  const h = {
    route: {
      id: "t_1",
      chat: String(GROUP),
      name: "Family",
      agentId: "agent-a",
      createdAt: 1,
      replyMode: "ask",
    } as TelegramRoute | null,
    mayHandOver: true,
    paused: false,
    connected: true,
    answer: "delivered" as "delivered" | "refused",
    // What a file's download gives; it may change the office meanwhile.
    download: async (): Promise<Uint8Array | null> => new Uint8Array([1]),
  };
  const { db, log } = testMessageLog();
  const bound = boundLog<TelegramRoute>(log, U, `telegram:${BOT}`);
  const inbound = createTelegramInbound({
    botId: BOT,
    mayHandOver: () => h.mayHandOver,
    paused: () => h.paused,
    connected: () => h.connected,
    route: () => h.route,
    seen: { has: (id) => seen.has(id), add: (id) => void seen.add(id) },
    log: bound.inbound,
    deliver: (route, _line, _files, notes) => {
      bound.deliver(route, notes, h.answer);
      return h.answer === "delivered";
    },
    rememberChat: () => {},
    download: () => h.download(),
    saveFile: (_agentId, name, bytes) => ({
      filename: name,
      originalName: name,
      mediaType: "x/y",
      size: bytes.length,
    }),
    moveChat: () => {},
    now: () => 1,
  });
  let n = 0;
  const update = (
    id: number,
    over: Partial<TelegramMessage> = {},
    edited = false,
  ) => {
    n += 1;
    const message: TelegramMessage = {
      message_id: id,
      date: 1_800_000_000 + id,
      chat: { id: GROUP, type: "supergroup", title: "The family chat" },
      from: { id: 77001, is_bot: false, first_name: "Dmitri" },
      ...over,
    };
    return {
      update_id: n,
      ...(edited ? { edited_message: message } : { message }),
    };
  };
  const say = (id: number, over: Partial<TelegramMessage> = {}) =>
    inbound.handle([update(id, { text: `text of ${id}`, ...over })]);
  return {
    h,
    db,
    log,
    seen,
    inbound,
    update,
    say,
    rows: () => said(log, U),
  };
}

const FILE = {
  document: { file_id: "f", file_name: "taxes.pdf" },
} satisfies Partial<TelegramMessage>;

describe("message log: Telegram", () => {
  it("a message is delivered or refused as the agent's queue answers; its row holds no text, no sender, no file name and no title of the chat", async () => {
    const { h, say, rows, db, log } = harness();
    await say(1, FILE);
    h.answer = "refused";
    await say(2);
    expect(rows()).toEqual(["1: delivered", "2: refused queue_full"]);
    expect(rowsOf(log, U)[1]).toMatchObject({
      source: `telegram:${BOT}`,
      app: "telegram",
      routeId: "t_1",
      chat: "Family",
      at: 1_800_000_001_000,
    });
    const stored = storedText(db);
    expect(stored.includes("Family")).toBe(true);
    for (const secret of ["text of", "Dmitri", "77001", "taxes", "The family"])
      expect([secret, stored.includes(secret)]).toEqual([secret, false]);
  });

  it("an edit has a row of its own; an update that comes again has none", async () => {
    const { inbound, update, rows, log } = harness();
    const first = update(1, { text: "tpyo" });
    await inbound.handle([first, first]);
    for (const edit_date of [1_800_000_050, 1_800_000_060])
      await inbound.handle([update(1, { text: "typo", edit_date }, true)]);
    expect(rows()).toEqual(["1: delivered", "1: delivered", "1: delivered"]);
    expect(rowsOf(log, U).map((r) => r.at)).toEqual([
      1_800_000_060_000, 1_800_000_050_000, 1_800_000_001_000,
    ]);
  });

  it("another bot's message is skipped; a chat with no live route has no row", async () => {
    const { h, say, rows } = harness();
    await say(1, { from: { id: 9, is_bot: true, first_name: "Bot" } });
    expect(rows()).toEqual(["1: skipped bot"]);
    h.route = { ...h.route!, dead: "agent_gone" };
    await say(2);
    h.route = null;
    await say(3);
    expect(rows()).toEqual(["1: skipped bot"]);
  });

  it("content that the agent does not get is unreadable; a service message with no content is not a problem", async () => {
    const { say, rows } = harness();
    const kinds = [
      "video_note",
      "sticker",
      "location",
      "venue",
      "contact",
      "poll",
    ] as const;
    for (const [i, kind] of kinds.entries())
      await say(i + 1, { text: undefined, [kind]: {} });
    // A member joined: no field of the message says so here.
    await say(50, { text: undefined });
    expect(rows()).toEqual([
      ...kinds.map((_, i) => `${i + 1}: unreadable unsupported`),
      "50: delivered",
    ]);
  });

  it("a file that did not come is unreadable, too large when Telegram says that it is over its limit", async () => {
    const { h, say, rows } = harness();
    h.download = async () => null;
    await say(1, FILE);
    h.download = async () => {
      throw new Error("Bad Request: file is too big");
    };
    const big = { file_id: "f", file_size: 21 * 1024 * 1024 };
    await say(2, { document: big });
    expect(rows()).toEqual([
      "1: unreadable download_failed",
      "2: unreadable too_large",
    ]);
  });

  it("a message waits while its file comes, and each way out of the download ends its row", async () => {
    type H = ReturnType<typeof harness>;
    const cases: [string, (o: H) => void, string[]][] = [
      ["nothing changed", () => {}, ["1: delivered"]],
      [
        "the member disconnected the bot",
        ({ h }) => Object.assign(h, { mayHandOver: false, connected: false }),
        ["1: refused route_gone"],
      ],
      [
        "company sign-in paused the member",
        ({ h }) => Object.assign(h, { mayHandOver: false, paused: true }),
        ["1: refused paused"],
      ],
      [
        "the route went",
        ({ h }) => Object.assign(h, { route: null }),
        ["1: refused route_gone"],
      ],
      [
        "another bot of the member delivered it",
        ({ seen, update }) =>
          void seen.add(updateKey(BOT, update(1, { text: "x" }))!),
        [],
      ],
      [
        "a newer loop of this bot delivered it",
        ({ h, log }) => {
          h.mayHandOver = false;
          const row = rowsOf(log, U)[0];
          const bound = boundLog<TelegramRoute>(log, U, `telegram:${BOT}`);
          bound.deliver(
            h.route!,
            [
              {
                place: String(GROUP),
                key: "m:1",
                messageId: "1",
                at: row.at,
                role: "message",
              },
            ],
            "delivered",
          );
        },
        ["1: delivered"],
      ],
    ];
    for (const [name, meanwhile, want] of cases) {
      const o = harness();
      let during: string[] = [];
      o.h.download = async () => {
        during = o.rows();
        meanwhile(o);
        return new Uint8Array([1]);
      };
      await o.say(1, FILE);
      expect([name, during, o.rows()]).toEqual([
        name,
        ["1: waiting gathering"],
        want,
      ]);
    }
  });

  it("a paused message that Telegram offers again is delivered in the same row", async () => {
    const { h, say, rows } = harness();
    h.download = async () => {
      Object.assign(h, { mayHandOver: false, paused: true });
      return null;
    };
    await say(1, FILE);
    expect(rows()).toEqual(["1: refused paused"]);
    Object.assign(h, { mayHandOver: true, paused: false });
    h.download = async () => new Uint8Array([1]);
    await say(1, FILE);
    expect(rows()).toEqual(["1: delivered"]);
  });

  it("a route that moves to another agent during the download has one row, of the agent that got it", async () => {
    const { h, say, rows, log } = harness();
    h.download = async () => {
      h.route = { ...h.route!, id: "t_2", agentId: "agent-b" };
      return new Uint8Array([1]);
    };
    await say(1, FILE);
    expect(rows()).toEqual(["1: delivered"]);
    expect(rowsOf(log, U)[0]).toMatchObject({
      routeId: "t_2",
      agentId: "agent-b",
    });
  });
});
