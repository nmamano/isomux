// What the message log says of Discord's incoming messages (task eea114cc):
// the burst, what a rule leaves out, and the gap that a catch-up leaves. The
// real inbound path and message log; the clock, REST and the agent's queue are
// fakes. What the agent reads is in inbound.test.ts and catch-up.test.ts.

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { DISCORD_EPOCH_MS, type DiscordRoute } from "../../shared/discord.ts";
import {
  boundLog,
  removeMessageLogs,
  rowsOf,
  said,
  storedText,
  testMessageLog,
} from "../test-support/message-log-fixture.ts";
import {
  DISCORD_BURST_QUIET_MS,
  DISCORD_CATCHUP_PAGES,
  DISCORD_CATCHUP_PAGE_SIZE,
  DISCORD_CONTEXT_MAX,
  DISCORD_MAX_AGE_MS,
  createDiscordInbound,
} from "./inbound.ts";
import type { DiscordMessage } from "./protocol.ts";

const U = "u-alice";
const BOT = "1100000000000000001";
const GUILD = "1200000000000000001";
const GENERAL = "1300000000000000002";
// In the past: the row of a gap has the real time, and is the newest.
const T0 = 1_700_000_000_000;
const HOUR = 60 * 60_000;

const sf = (ms: number, n = 0) =>
  ((BigInt(ms - DISCORD_EPOCH_MS) << 22n) + BigInt(n)).toString();

const quiet: { mockRestore(): void }[] = [];
afterEach(() => {
  removeMessageLogs();
  for (const s of quiet.splice(0)) s.mockRestore();
});

const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};

function harness(over: Partial<DiscordRoute> = {}) {
  quiet.push(spyOn(console, "warn").mockImplementation(() => {}));
  let now = T0;
  let timers: { at: number; fn: () => void }[] = [];
  const clock = {
    now: () => now,
    setTimeout: (fn: () => void, ms: number) => {
      const t = { at: now + ms, fn };
      timers.push(t);
      return t;
    },
    clearTimeout: (t: unknown) => {
      timers = timers.filter((x) => x !== t);
    },
  };
  const h = {
    route: {
      id: "d_1",
      botId: BOT,
      guildId: GUILD,
      scope: "channel",
      targetId: GENERAL,
      name: "general",
      agentId: "agent-a",
      trigger: "mention",
      replyMode: "bot",
      createdAt: T0 - 72 * HOUR,
      ...over,
    } as DiscordRoute | null,
    cursors: {} as Record<string, string>,
    history: [] as DiscordMessage[],
    readFails: false,
    answer: "delivered" as "delivered" | "refused",
  };
  const { db, log } = testMessageLog();
  const bound = boundLog<DiscordRoute>(log, U, `discord:${BOT}`);
  const none = async () =>
    ({ ok: false, reason: "failed", error: "" }) as const;
  const inbound = createDiscordInbound({
    clock,
    rest: {
      me: none,
      messages: async (_token, req) =>
        h.readFails
          ? { ok: false, reason: "failed", error: "" }
          : {
              ok: true,
              messages: h.history
                .filter((m) => !req.before || BigInt(m.id) < BigInt(req.before))
                .sort((a, b) => (BigInt(b.id) > BigInt(a.id) ? 1 : -1))
                .slice(0, req.limit),
            },
      postMessage: none,
      channel: none,
      editMessage: async () => ({ ok: true }),
      deleteMessage: async () => ({ ok: true }),
      addReaction: async () => ({ ok: true }),
    },
    bot: () => ({
      userId: U,
      botUserId: BOT,
      botName: "Office Bot",
      token: "fake-token",
      awaiting: () => false,
      roleIds: () => [],
      place: () => ({
        botId: BOT,
        guildId: GUILD,
        channelId: GENERAL,
        categoryId: null,
        channelName: "general",
      }),
      threads: () => [],
      addThread: () => {},
      textChannels: () => [GENERAL],
      kindOf: () => "text",
    }),
    forPlace: () => h.route,
    forBot: () => (h.route ? [h.route] : []),
    check: () => null,
    readCursors: () => ({ ...h.cursors }),
    writeCursors: (_u, _b, cursors) => {
      h.cursors = { ...cursors };
    },
    memberName: () => "Morgan",
    log: () => bound.inbound,
    deliver: (_u, route, _text, notes) => {
      bound.deliver(route, notes, h.answer);
      return h.answer === "delivered";
    },
  });
  // A message that is made at `at`, not sent to the office.
  const post = (
    n: number,
    over: Partial<DiscordMessage> = {},
    at = now,
  ): DiscordMessage => ({
    ev: "message",
    id: sf(at, n),
    guildId: GUILD,
    channelId: GENERAL,
    author: { id: "1600000000000000001", name: "Nelly", bot: false },
    webhook: false,
    type: 0,
    content: `text of ${n}`,
    mentionsBot: false,
    replyToBot: false,
    attachments: [],
    ts: at,
    ...over,
  });
  const say = (n: number, over: Partial<DiscordMessage> = {}) => {
    const m = post(n, over);
    h.history.push(m);
    inbound.onMessage(U, BOT, m);
    return m;
  };
  const quietTime = () => {
    now += DISCORD_BURST_QUIET_MS;
    for (const t of timers.filter((x) => x.at <= now)) {
      clock.clearTimeout(t);
      t.fn();
    }
  };
  // A new session: the server's list comes, and the channel is read.
  const catchUp = async () => {
    inbound.onReady(U, BOT);
    await inbound.onGuild(U, BOT, GUILD);
    await settle();
  };
  // Results by the number in the message's id; a gap has none.
  const rows = () =>
    said(log, U).map((line) => {
      const [id, ...rest] = line.split(" ");
      const n = /^\d+:$/.test(id)
        ? String(BigInt(id.slice(0, -1)) & 0x3fffffn)
        : id.slice(0, -1);
      return [n, ...rest].join(" ");
    });
  return { h, db, log, inbound, post, say, quietTime, catchUp, rows };
}

const ASK = { mentionsBot: true };

describe("message log: Discord", () => {
  it("chatter and bots are skipped; chatter that a delivery carries is context; the bot's own message has no row; and no text or author is stored", () => {
    const { say, quietTime, rows, db, log } = harness();
    say(1);
    say(2, { author: { id: "1600000000000000009", name: "A bot", bot: true } });
    say(3, { author: { id: BOT, name: "Office Bot", bot: true } });
    const asked = say(4, ASK);
    expect(rows()).toEqual([
      "1 skipped no_mention",
      "2 skipped bot",
      "4 waiting gathering",
    ]);
    quietTime();
    expect(rows()).toEqual([
      "1 context no_mention",
      "2 skipped bot",
      "4 delivered",
    ]);
    expect(rowsOf(log, U)[0]).toMatchObject({
      source: `discord:${BOT}`,
      app: "discord",
      routeId: "d_1",
      messageId: asked.id,
      at: T0,
    });
    const stored = storedText(db);
    expect(stored.includes(asked.id)).toBe(true);
    for (const secret of ["text of", "Nelly", "1600000000000000001"])
      expect([secret, stored.includes(secret)]).toEqual([secret, false]);
  });

  it("chatter that the cap drops from a delivery stays skipped", () => {
    const { say, quietTime, rows } = harness();
    for (let n = 1; n <= DISCORD_CONTEXT_MAX + 1; n++) say(n);
    say(50, ASK);
    quietTime();
    const got = rows();
    expect(got[0]).toBe("1 skipped no_mention");
    expect(got.slice(1, -1)).toEqual(
      Array.from(
        { length: DISCORD_CONTEXT_MAX },
        (_, i) => `${i + 2} context no_mention`,
      ),
    );
    expect(got.at(-1)).toBe("50 delivered");
  });

  it("a delivery that the agent refused is read again by the next catch-up, and its row then says delivered", async () => {
    const { h, say, quietTime, catchUp, rows } = harness();
    h.answer = "refused";
    say(1, ASK);
    quietTime();
    expect(rows()).toEqual(["1 refused queue_full"]);
    h.answer = "delivered";
    await catchUp();
    quietTime();
    expect(rows()).toEqual(["1 delivered"]);
  });

  it("a burst whose route goes, or whose bot is removed, is refused as route_gone", () => {
    const moved = harness();
    moved.say(1, ASK);
    moved.h.route = null;
    moved.quietTime();
    expect(moved.rows()).toEqual(["1 refused route_gone"]);
    const removed = harness();
    removed.say(1, ASK);
    removed.inbound.dropBot(U, BOT);
    expect(removed.rows()).toEqual(["1 refused route_gone"]);
  });

  it("a channel that another route takes in its burst has one row, of the agent that got it", () => {
    const { h, say, quietTime, rows, log } = harness();
    say(1, ASK);
    h.route = { ...h.route!, id: "d_2", agentId: "agent-b" };
    quietTime();
    expect(rows()).toEqual(["1 delivered"]);
    expect(rowsOf(log, U)[0]).toMatchObject({
      routeId: "d_2",
      agentId: "agent-b",
    });
  });
});

describe("message log: a gap in Discord's catch-up", () => {
  const overAge = DISCORD_MAX_AGE_MS + HOUR;

  it("has one row with its reason: a failed read, the age limit or the page limit", async () => {
    const failed = harness();
    failed.h.readFails = true;
    await failed.catchUp();
    expect(failed.rows()).toEqual(["gap too_old read_failed"]);

    const aged = harness();
    aged.h.history.push(aged.post(1, ASK, T0 - overAge));
    await aged.catchUp();
    expect(aged.rows()).toEqual(["gap too_old age_limit"]);

    const full = harness();
    const cap = DISCORD_CATCHUP_PAGES * DISCORD_CATCHUP_PAGE_SIZE;
    for (let n = 1; n <= cap + 1; n++) full.h.history.push(full.post(n));
    await full.catchUp();
    expect(full.rows().filter((r) => r.startsWith("gap"))).toEqual([
      "gap too_old page_limit",
    ]);
  });

  it("has no row when all that is over the age limit did not count", async () => {
    const { h, post, catchUp, quietTime, rows } = harness();
    h.history.push(post(1, {}, T0 - overAge), post(2, ASK));
    await catchUp();
    quietTime();
    expect(rows()).toEqual(["2 delivered"]);
  });

  it("a complete read later takes the row of a failed one away", async () => {
    const { h, post, catchUp, quietTime, rows } = harness();
    h.readFails = true;
    await catchUp();
    expect(rows()).toEqual(["gap too_old read_failed"]);
    h.readFails = false;
    h.history.push(post(1, ASK));
    await catchUp();
    quietTime();
    expect(rows()).toEqual(["1 delivered"]);
  });

  it("that a delivery told the agent stays when later reads are complete, and a new gap gets a row of its own", async () => {
    const { h, post, say, catchUp, quietTime, rows } = harness();
    h.history.push(post(1, ASK, T0 - overAge));
    await catchUp();
    // Refused: the note goes to the next delivery, and the gap stays open.
    h.answer = "refused";
    say(2, ASK);
    quietTime();
    h.answer = "delivered";
    say(3, ASK);
    quietTime();
    await catchUp();
    quietTime();
    const gaps = () => rows().filter((r) => r.startsWith("gap"));
    expect(gaps()).toEqual(["gap too_old age_limit"]);
    h.readFails = true;
    await catchUp();
    expect(gaps().sort()).toEqual([
      "gap too_old age_limit",
      "gap too_old read_failed",
    ]);
  });
});
