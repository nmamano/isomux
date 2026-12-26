// Discord replies (task 7fd44c30, slice 2): an agent answers on its route in
// each reply mode. Who may reply, where the reply goes (the channel or thread
// the route covers now), the order of the checks, the text limit with the
// prefix, the send cap, the errors, the draft and the member's Send. A real
// temp STATE_ROOT, real routes, a real ask store and the real sent ring; the
// bot's view and Discord's post are fakes whose answers the test picks (the
// post's own wire shape is pinned in rest.test.ts).

import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import type { AgentAccess } from "../../shared/agent-access.ts";
import type {
  DiscordChannelSeen,
  DiscordGuildSeen,
  DiscordRoute,
  DiscordRouteCreateReq,
} from "../../shared/discord.ts";
import { createAskStore } from "../asks.ts";
import {
  mayHaveGoneOutOpening,
  wentOutOpening,
  type MessagingAnswerInput,
  type MessagingAnswerResult,
} from "../messaging/replies.ts";
import type { AskEntry } from "../../shared/types.ts";
import { splitAskPrompt } from "../../ui/log-view/ask-prompt-diff.ts";
import type { DiscordBotView } from "./inbound.ts";
import {
  DISCORD_DONT_SEND_OPTION,
  DISCORD_DRAFTS_PER_ROUTE_MAX,
  DISCORD_NONCE_MAX,
  DISCORD_REPLY_MAX_CHARS,
  DISCORD_SENDS_MAX,
  DISCORD_SENDS_WINDOW_MS,
  DISCORD_SEND_OPTION,
  createDiscordReplies,
  nonceForAsk,
} from "./replies.ts";
import type { DiscordPostReq, DiscordPostResult } from "./rest.ts";
import { createDiscordRoutes } from "./routes.ts";
import {
  restoreShippedCedarPolicies,
  setCedarPoliciesForTest,
  shippedPolicyText,
} from "../policy/cedar.ts";
import { takePolicyEvents } from "../policy/policy-events.ts";
import { openDiscordSentRing } from "./store.ts";
import { createSentIds } from "../messaging/sent-ids.ts";
import { noPosted } from "../test-support/no-posted.ts";

const U = "u-alice";
const V = "u-bob";
const BOT = "1100000000000000001";
const GUILD = "1200000000000000001";
const GUILD2 = "1200000000000000002";
const CAT = "1300000000000000001";
const GENERAL = "1300000000000000002";
const SIDE = "1300000000000000003";
const FORUM = "1300000000000000004";
const LOOSE = "1300000000000000005";
const G2_CHAN = "1300000000000000006";
// A thread under GENERAL, and a forum post under FORUM.
const THREAD = "1300000000000000009";
const POST = "1300000000000000010";
const MSG = "1700000000000000001";
const T0 = 1_800_000_000_000;

const channel = (
  id: string,
  name: string,
  kind: DiscordChannelSeen["kind"],
  parentId: string | null,
): DiscordChannelSeen => ({ id, name, kind, parentId });

const GUILDS: DiscordGuildSeen[] = [
  {
    id: GUILD,
    name: "Isomux",
    channels: [
      channel(CAT, "Talk", "category", null),
      channel(GENERAL, "general", "text", CAT),
      channel(SIDE, "side", "text", CAT),
      channel(FORUM, "help", "forum", CAT),
      channel(LOOSE, "random", "text", null),
    ],
  },
  {
    id: GUILD2,
    name: "Elsewhere",
    channels: [channel(G2_CHAN, "chat", "text", null)],
  },
];
const THREADS = new Map([
  [THREAD, GENERAL],
  [POST, FORUM],
]);

// The bot's view as the supervisor builds it (supervisor.ts makeView).
function viewOf(): DiscordBotView {
  const guild = (id: string) => GUILDS.find((g) => g.id === id);
  return {
    userId: U,
    botUserId: BOT,
    botName: "Office Bot",
    token: "fake-token",
    awaiting: () => false,
    roleIds: () => [],
    place(guildId, channelId) {
      const g = guild(guildId);
      if (!g) return null;
      const parent = THREADS.get(channelId);
      const c = g.channels.find((x) => x.id === (parent ?? channelId));
      if (!c || c.kind === "category") return null;
      return {
        botId: BOT,
        guildId,
        channelId: c.id,
        categoryId: c.parentId,
        channelName: c.name,
      };
    },
    kindOf: (guildId, channelId) =>
      guild(guildId)?.channels.find((c) => c.id === channelId)?.kind ?? null,
    textChannels: () => [],
    threads: () => [],
    addThread: () => {},
  };
}

interface FakeAgent {
  userId: string | null;
  access: AgentAccess;
  name: string;
}

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function harness() {
  const root = mkdtempSync(join(tmpdir(), "t-7fd44c30-replies-"));
  roots.push(root);
  const agents = new Map<string, FakeAgent>([
    ["agent-a", { userId: U, access: "office", name: "Helper" }],
    ["agent-b", { userId: U, access: "office", name: "Other" }],
    ["agent-bob", { userId: V, access: "office", name: "Bob's" }],
  ]);
  let n = 0;
  const routes = createDiscordRoutes({
    stateRoot: root,
    now: () => T0,
    newId: () => `d_${(++n).toString(16).padStart(8, "0")}`,
    agent: (id) => agents.get(id) ?? null,
    botIds: (userId) => (userId === U ? [BOT] : []),
    guilds: () => GUILDS,
    guildAwaited: () => false,
    isOfficeOwner: () => false,
    memberReachesAgentRoom: () => true,
    membersWithBots: () => [],
    onChange: () => {},
  });
  const asks = createAskStore({
    persistence: {
      load: () => ({ kind: "missing" }),
      save: () => {},
      quarantine: () => true,
    },
  });
  const h = {
    root,
    agents,
    routes,
    asks,
    connected: true,
    clock: { t: T0 },
    // What reached Discord, and its answers in order (default: posted).
    posts: [] as { token: string; channelId: string; req: DiscordPostReq }[],
    answers: [] as DiscordPostResult[],
    refused: [] as string[],
    nonces: 0,
  };
  const make = () =>
    createDiscordReplies({
      routes,
      agent: (id) => {
        const a = agents.get(id);
        return a ? { userId: a.userId, name: a.name } : null;
      },
      bot: (userId, botId) =>
        userId === U && botId === BOT && h.connected ? viewOf() : null,
      rest: {
        postMessage: async (token, channelId, req) => {
          h.posts.push({ token, channelId, req: { ...req } });
          return (
            h.answers.shift() ?? {
              ok: true,
              id: `18000000000000000${String(h.posts.length).padStart(2, "0")}`,
            }
          );
        },
        channel: async () => ({ ok: false, reason: "missing", error: "" }),
        editMessage: async () => ({ ok: true }),
        deleteMessage: async () => ({ ok: true }),
      },
      asks,
      posted: noPosted,
      sent: createSentIds("discord", (userId) =>
        openDiscordSentRing(root, userId),
      ),
      tokenRefused: (userId, botId) =>
        void h.refused.push(`${userId}:${botId}`),
      // No case here sends files (replies-files.test.ts does).
      probeFile: () => Promise.reject(new Error("no files in this rig")),
      copyFile: () => Promise.reject(new Error("no files in this rig")),
      filePath: () => {
        throw new Error("no files in this rig");
      },
      now: () => h.clock.t,
      newNonce: () => `nonce-${++h.nonces}`,
    });
  const replies = make();
  const add = (over: Partial<DiscordRouteCreateReq> = {}): DiscordRoute => {
    const r = routes.create(U, {
      botId: BOT,
      guildId: GUILD,
      scope: "channel",
      targetId: GENERAL,
      name: "general",
      agentId: "agent-a",
      replyMode: "bot",
      ...over,
    });
    if (!r.ok) throw new Error(`route not made: ${r.error}`);
    return r.route;
  };
  return { h, replies, make, add };
}

type Harness = ReturnType<typeof harness>;

const sendAnswer = { dismissed: false, text: "Send" };

// The status and code of a refusal, or "ok".
const outcome = (r: { ok: boolean; status?: number; code?: string }) =>
  r.ok ? "ok" : `${r.status} ${r.code}`;
const statusOf = (r: { ok: boolean; status?: number }) =>
  r.ok ? 200 : r.status;

async function drafted(
  t: Harness,
  route: DiscordRoute,
  body: { text: string; channelId?: string; replyTo?: string },
) {
  const r = await t.replies.reply("agent-a", route.id, body);
  if (!r.ok || !("askId" in r)) throw new Error(`draft refused: ${outcome(r)}`);
  const entry = t.h.asks.get(r.askId);
  if (!entry) throw new Error("no ask");
  return entry;
}

describe("discord replies: where a reply goes", () => {
  it("a channel route on a text channel posts to its channel by default, or to a thread under it; anything else is 400 and nothing goes out", async () => {
    const t = harness();
    const route = t.add();
    const sent = await t.replies.reply("agent-a", route.id, { text: "hi" });
    expect(sent).toEqual({
      ok: true,
      sent: true,
      messageId: expect.any(String),
    });
    expect(
      (
        await t.replies.reply("agent-a", route.id, {
          text: "in the thread",
          channelId: THREAD,
        })
      ).ok,
    ).toBe(true);
    expect(t.h.posts.map((p) => [p.token, p.channelId, p.req.content])).toEqual(
      [
        ["fake-token", GENERAL, "hi"],
        ["fake-token", THREAD, "in the thread"],
      ],
    );
    // Another channel of the server, the category, a channel of another
    // server, an id the bot does not know, and ids that are not snowflakes.
    for (const channelId of [
      SIDE,
      LOOSE,
      CAT,
      G2_CHAN,
      "1300000000000000099",
      "general",
      "",
      5,
    ]) {
      const r = await t.replies.reply("agent-a", route.id, {
        text: "no",
        channelId,
      });
      expect({ channelId, status: statusOf(r) }).toEqual({
        channelId,
        status: 400,
      });
    }
    expect(t.h.posts).toHaveLength(2);
  });

  it("a forum, category or server route needs a channelId, and it must be a text channel or thread that route covers now", async () => {
    const t = harness();
    const forum = t.add({ targetId: FORUM, name: "help" });
    const cat = t.add({ scope: "category", targetId: CAT, name: "talk" });
    const server = t.add({ scope: "server", targetId: GUILD, name: "all" });
    // GENERAL has its own route: the category and the server do not cover it.
    t.add({ targetId: GENERAL, name: "general" });
    for (const route of [forum, cat, server]) {
      const r = await t.replies.reply("agent-a", route.id, { text: "hi" });
      expect({ route: route.name, outcome: outcome(r) }).toEqual({
        route: route.name,
        outcome: "400 messaging_channel_required",
      });
    }
    const cases: [DiscordRoute, string, boolean][] = [
      // A forum takes posts only: the forum itself is not a place to post.
      [forum, POST, true],
      [forum, FORUM, false],
      [forum, GENERAL, false],
      [cat, SIDE, true],
      // The forum has its own route: it owns its posts.
      [cat, POST, false],
      [cat, FORUM, false],
      [cat, CAT, false],
      [cat, GENERAL, false],
      [cat, THREAD, false],
      [cat, LOOSE, false],
      [server, LOOSE, true],
      [server, SIDE, false],
      [server, GENERAL, false],
      [server, G2_CHAN, false],
    ];
    for (const [route, channelId, goes] of cases) {
      const before = t.h.posts.length;
      const r = await t.replies.reply("agent-a", route.id, {
        text: "hi",
        channelId,
      });
      expect({
        route: route.name,
        channelId,
        status: statusOf(r),
        posted: t.h.posts.length - before,
      }).toEqual({
        route: route.name,
        channelId,
        status: goes ? 200 : 400,
        posted: goes ? 1 : 0,
      });
      if (goes) expect(t.h.posts.at(-1)!.channelId).toBe(channelId);
    }
  });

  it("replyTo goes with the post as given; one that is not a snowflake is 400", async () => {
    const t = harness();
    const route = t.add();
    expect(
      (await t.replies.reply("agent-a", route.id, { text: "a", replyTo: MSG }))
        .ok,
    ).toBe(true);
    expect(t.h.posts[0].req.replyTo).toBe(MSG);
    expect((await t.replies.reply("agent-a", route.id, { text: "b" })).ok).toBe(
      true,
    );
    expect(t.h.posts[1].req.replyTo).toBeUndefined();
    for (const replyTo of ["abc", "", 17, "-1"]) {
      const r = await t.replies.reply("agent-a", route.id, {
        text: "c",
        replyTo,
      });
      expect({ replyTo, status: statusOf(r) }).toEqual({
        replyTo,
        status: 400,
      });
    }
    expect(t.h.posts).toHaveLength(2);
  });
});

describe("discord replies: the checks before a reply, in order", () => {
  it("every agent but the route's gets the same 404 as a miss, before any field check", async () => {
    const t = harness();
    const route = t.add({ scope: "category", targetId: CAT, name: "talk" });
    const miss = await t.replies.reply("agent-a", "d_ffffffff", { text: "hi" });
    expect(outcome(miss)).toBe("404 not_found");
    // Fields that would each be a 400 for the route's own agent.
    for (const agentId of ["agent-b", "agent-bob", "agent-gone"])
      for (const body of [
        { text: "hi" },
        { text: "", channelId: "x" },
        { text: 5, replyTo: "y" },
      ]) {
        const r = await t.replies.reply(agentId, route.id, body);
        expect({ agentId, body, r }).toEqual({ agentId, body, r: miss });
      }
    expect(t.h.posts).toEqual([]);
    expect(t.h.asks.listForAgent("agent-b")).toEqual([]);
  });

  it("a route whose agent fails its check is 409 messaging_route_dead before the fields; a read-only route is 409 messaging_read_only", async () => {
    const t = harness();
    const route = t.add();
    const read = t.add({ targetId: LOOSE, name: "random", replyMode: "read" });
    expect(
      outcome(await t.replies.reply("agent-a", read.id, { text: "hi" })),
    ).toBe("409 messaging_read_only");
    t.h.agents.set("agent-a", { userId: U, access: "chat", name: "Helper" });
    for (const body of [{ text: "hi" }, { text: "", channelId: "bad" }])
      expect(outcome(await t.replies.reply("agent-a", route.id, body))).toBe(
        "409 messaging_route_dead",
      );
    expect(t.h.posts).toEqual([]);
    expect(t.h.asks.listForAgent("agent-a")).toEqual([]);
  });

  it("a text that is not a string or is blank is 400; the cap counts the prefix and one space, in UTF-16 units", async () => {
    const t = harness();
    const plain = t.add();
    const prefixed = t.add({
      targetId: LOOSE,
      name: "random",
      prefix: "[Helper]",
    });
    const room = DISCORD_REPLY_MAX_CHARS - "[Helper]".length - 1;
    const cases: [string, unknown, boolean][] = [
      [plain.id, undefined, false],
      [plain.id, 42, false],
      [plain.id, "   \n ", false],
      [plain.id, "x".repeat(DISCORD_REPLY_MAX_CHARS), true],
      [plain.id, "x".repeat(DISCORD_REPLY_MAX_CHARS + 1), false],
      // A surrogate pair is two units.
      [plain.id, "😀".repeat(DISCORD_REPLY_MAX_CHARS / 2), true],
      [plain.id, "😀".repeat(DISCORD_REPLY_MAX_CHARS / 2) + "a", false],
      [prefixed.id, "x".repeat(room), true],
      [prefixed.id, "x".repeat(room + 1), false],
    ];
    for (const [routeId, text, fits] of cases) {
      const r = await t.replies.reply("agent-a", routeId, { text });
      expect({
        routeId,
        length: typeof text === "string" ? text.length : text,
        status: statusOf(r),
      }).toEqual({
        routeId,
        length: typeof text === "string" ? text.length : text,
        status: fits ? 200 : 400,
      });
    }
    expect(t.h.posts.map((p) => p.req.content.length)).toEqual([
      DISCORD_REPLY_MAX_CHARS,
      DISCORD_REPLY_MAX_CHARS,
      DISCORD_REPLY_MAX_CHARS,
    ]);
    expect(t.h.posts[2].req.content).toBe(`[Helper] ${"x".repeat(room)}`);
  });
});

describe("discord replies: a route that posts as the bot", () => {
  it("each reply is one post with the route's prefix as it is now and a fresh nonce that fits Discord's limit", async () => {
    const t = harness();
    const route = t.add();
    await t.replies.reply("agent-a", route.id, { text: "one" });
    t.h.routes.update(U, route.id, { prefix: "🤖" });
    await t.replies.reply("agent-a", route.id, { text: "two" });
    expect(t.h.posts.map((p) => p.req.content)).toEqual(["one", "🤖 two"]);
    const nonces = t.h.posts.map((p) => p.req.nonce);
    expect(new Set(nonces).size).toBe(2);
    for (const nonce of nonces)
      expect(nonce.length).toBeLessThanOrEqual(DISCORD_NONCE_MAX);
    expect(t.h.asks.listForAgent("agent-a")).toEqual([]);
  });

  it("answers the posted message's id", async () => {
    const t = harness();
    const route = t.add();
    t.h.answers.push({ ok: true, id: "1800000000000000777" });
    expect(await t.replies.reply("agent-a", route.id, { text: "hi" })).toEqual({
      ok: true,
      sent: true,
      messageId: "1800000000000000777",
    });
  });

  // MUTANT: a refusal (403, 404, other 4xx) that still says to try again,
  // as before task bfca596b (dies on the advice column of that reason); a
  // 401 left as messaging_send_failed; a 429 left as 502 on the send route,
  // or passed as 429 to the answer path (whose fail allows no 429).
  it("per Discord failure, the send route and a Send answer the same code; a refusal gives no retry advice, a 5xx does; only a refused token tells the supervisor", async () => {
    // [Discord's answer, send route, Send answer, supervisor told, retry
    // advice (null: not checked here)]
    const cases: [
      DiscordPostResult,
      string,
      string,
      boolean,
      boolean | null,
    ][] = [
      [
        { ok: false, reason: "unauthorized", error: "401" },
        "502 messaging_not_linked",
        "502 messaging_not_linked",
        true,
        false,
      ],
      [
        { ok: false, reason: "forbidden", error: "403" },
        "502 messaging_send_failed",
        "502 messaging_send_failed",
        false,
        false,
      ],
      [
        { ok: false, reason: "not_found", error: "404" },
        "502 messaging_send_failed",
        "502 messaging_send_failed",
        false,
        false,
      ],
      [
        { ok: false, reason: "rejected", error: "400 archived" },
        "502 messaging_send_failed",
        "502 messaging_send_failed",
        false,
        false,
      ],
      [
        { ok: false, reason: "rate_limited", error: "429" },
        "429 too_many_sends",
        "502 too_many_sends",
        false,
        null,
      ],
      [
        { ok: false, reason: "failed", error: "500" },
        "502 messaging_send_failed",
        "502 messaging_send_failed",
        false,
        true,
      ],
      [
        { ok: false, reason: "unknown", error: "timeout" },
        "504 messaging_send_unknown",
        "504 messaging_send_unknown",
        false,
        null,
      ],
    ];
    // Retry advice: the error tells the agent or member to try the same send
    // again. The 5xx row is the positive control that keeps this check live.
    const advisesRetry = (error: string) => /\btry again\b/i.test(error);
    // Every row, compared at once, so a red run names each wrong reason.
    const got: unknown[] = [];
    const want: unknown[] = [];
    for (const [
      answer,
      sendExpected,
      answerExpected,
      refused,
      advice,
    ] of cases) {
      const reason = answer.ok || answer.reason;
      // The send route.
      const s = harness();
      const sRoute = s.add();
      s.h.answers.push(answer);
      const r = await s.replies.reply("agent-a", sRoute.id, { text: "hi" });
      // A Send of a draft.
      const a = harness();
      const aRoute = a.add({ replyMode: "ask" });
      const entry = await drafted(a, aRoute, { text: "hi" });
      a.h.answers.push(answer);
      const res = await a.replies.answer(entry, sendAnswer, () => {});
      // The failure was Discord's answer to a post on both paths.
      expect([reason, s.h.posts.length, a.h.posts.length]).toEqual([
        reason,
        1,
        1,
      ]);
      const sendError = r.ok ? "" : r.error;
      const answerError = res.kind === "fail" ? res.error : "";
      got.push({
        reason,
        send: outcome(r),
        answer: res.kind === "fail" ? `${res.status} ${res.code}` : res.kind,
        refused: [s.h.refused, a.h.refused],
        advice:
          advice === null
            ? null
            : [advisesRetry(sendError), advisesRetry(answerError)],
      });
      want.push({
        reason,
        send: sendExpected,
        answer: answerExpected,
        refused: refused ? [[`${U}:${BOT}`], [`${U}:${BOT}`]] : [[], []],
        advice: advice === null ? null : [advice, advice],
      });
    }
    expect(got).toEqual(want);
  });

  it("a bot that is not connected is 502 messaging_not_linked and reaches no post", async () => {
    const t = harness();
    const route = t.add();
    t.h.connected = false;
    expect(
      outcome(await t.replies.reply("agent-a", route.id, { text: "hi" })),
    ).toBe("502 messaging_not_linked");
    expect(t.h.posts).toEqual([]);
  });

  it("at most the cap of posts per route in the window: one more is 429 and does not go out; another route still posts; the oldest leaving the window frees a place; a refusal before Discord takes no place", async () => {
    const t = harness();
    const route = t.add();
    const other = t.add({ targetId: LOOSE, name: "random" });
    // Not connected: answered before Discord, so it takes no place.
    t.h.connected = false;
    await t.replies.reply("agent-a", route.id, { text: "not linked" });
    t.h.connected = true;
    // A failed post may still have gone out: it counts.
    t.h.answers.push({ ok: false, reason: "unknown", error: "timeout" });
    for (let i = 0; i < DISCORD_SENDS_MAX; i++) {
      t.h.clock.t = T0 + i * 1000;
      await t.replies.reply("agent-a", route.id, { text: `m${i}` });
    }
    expect(t.h.posts).toHaveLength(DISCORD_SENDS_MAX);
    const over = await t.replies.reply("agent-a", route.id, { text: "over" });
    expect(outcome(over)).toBe("429 too_many_sends");
    expect(t.h.posts).toHaveLength(DISCORD_SENDS_MAX);
    expect((await t.replies.reply("agent-a", other.id, { text: "x" })).ok).toBe(
      true,
    );
    t.h.clock.t = T0 + DISCORD_SENDS_WINDOW_MS;
    expect((await t.replies.reply("agent-a", route.id, { text: "y" })).ok).toBe(
      true,
    );
    expect(
      outcome(await t.replies.reply("agent-a", route.id, { text: "z" })),
    ).toBe("429 too_many_sends");
  });
});

describe("discord replies: a draft", () => {
  it("the route's agent opens one ask to the route's member with the text, the channel and the message it answers; Send and Don't send; nothing goes out", async () => {
    const t = harness();
    const route = t.add({
      scope: "category",
      targetId: CAT,
      name: "talk",
      replyMode: "ask",
    });
    const text =
      "see `you` at **5**\n```\n\n> from #general\n  bring the _cake_";
    const r = await t.replies.reply("agent-a", route.id, {
      text,
      channelId: SIDE,
      replyTo: MSG,
    });
    expect(r.ok).toBe(true);
    const all = t.h.asks.listForAgent("agent-a");
    expect(all).toHaveLength(1);
    const [entry] = all;
    expect("askId" in r && r.askId).toBe(entry.id);
    expect(entry.memberUserId).toBe(U);
    expect(entry.messaging).toEqual({
      app: "discord",
      routeId: route.id,
      text,
      channelId: SIDE,
      replyTo: MSG,
    });
    expect(entry.options).toEqual([
      DISCORD_SEND_OPTION,
      DISCORD_DONT_SEND_OPTION,
    ]);
    expect(entry.recommended).toBeUndefined();
    // The card shows the text as one quote under the heading, byte for byte
    // (task 0962b9d2): a plain-text draft to copy, never code.
    const segments = splitAskPrompt(entry.prompt);
    expect(segments.map((s) => s.kind)).toEqual(["text", "quote"]);
    expect(segments[1]).toEqual({ kind: "quote", text });
    expect(segments[0].kind === "text" && segments[0].text).toContain("talk");
    expect(t.h.posts).toEqual([]);
  });

  it("a draft gets the same field checks as a post: no channel on a category route, or one it does not cover, is 400 and nothing opens", async () => {
    const t = harness();
    const route = t.add({
      scope: "category",
      targetId: CAT,
      name: "talk",
      replyMode: "ask",
    });
    for (const body of [
      { text: "hi" },
      { text: "hi", channelId: LOOSE },
      { text: "hi", channelId: SIDE, replyTo: "x" },
      { text: "" },
    ]) {
      const r = await t.replies.reply("agent-a", route.id, body);
      expect({ body, status: statusOf(r) }).toEqual({ body, status: 400 });
    }
    expect(t.h.asks.listForAgent("agent-a")).toEqual([]);
  });

  it("at most the cap of open drafts per route: one more is 429, another route still takes one, and an answered one frees a place", async () => {
    const t = harness();
    const route = t.add({ replyMode: "ask" });
    const other = t.add({ targetId: LOOSE, name: "random", replyMode: "ask" });
    const ids: string[] = [];
    for (let i = 0; i < DISCORD_DRAFTS_PER_ROUTE_MAX; i++) {
      const r = await t.replies.reply("agent-a", route.id, { text: `d${i}` });
      if (!r.ok || !("askId" in r)) throw new Error(`draft ${i} refused`);
      ids.push(r.askId);
    }
    expect(
      outcome(await t.replies.reply("agent-a", route.id, { text: "more" })),
    ).toBe("429 too_many_drafts");
    expect((await t.replies.reply("agent-a", other.id, { text: "x" })).ok).toBe(
      true,
    );
    t.h.asks.remove(ids[0], { outcome: "dismissed" });
    expect(
      (await t.replies.reply("agent-a", route.id, { text: "fits" })).ok,
    ).toBe(true);
  });
});

describe("discord replies: the member's answer", () => {
  it("Send: one post to the draft's channel with the prefix as it is now, its replyTo, and the ask's own nonce; the agent is told", async () => {
    const t = harness();
    const route = t.add({
      scope: "category",
      targetId: CAT,
      name: "talk",
      replyMode: "ask",
    });
    const entry = await drafted(t, route, {
      text: "on my way",
      channelId: SIDE,
      replyTo: MSG,
    });
    t.h.routes.update(U, route.id, { prefix: "[Helper]" });
    const result = await t.replies.answer(
      entry,
      {
        dismissed: false,
        text: "send\nthanks",
      },
      () => {},
    );
    expect(t.h.posts).toEqual([
      {
        token: "fake-token",
        channelId: SIDE,
        req: {
          content: "[Helper] on my way",
          replyTo: MSG,
          nonce: nonceForAsk(entry.id),
        },
      },
    ]);
    expect(result).toMatchObject({ kind: "deliver", outcome: "replied" });
    expect(result.kind === "deliver" && result.refusal).toBeUndefined();
    expect(result.kind === "deliver" && result.text.includes("thanks")).toBe(
      true,
    );
  });

  it("a channel route's draft with no channelId posts to the route's channel", async () => {
    const t = harness();
    const route = t.add({ replyMode: "ask" });
    const entry = await drafted(t, route, { text: "hi" });
    await t.replies.answer(entry, sendAnswer, () => {});
    expect(t.h.posts.map((p) => [p.channelId, p.req.replyTo])).toEqual([
      [GENERAL, undefined],
    ]);
  });

  it("Don't send, other words or a dismiss: nothing goes out, and the agent gets the member's words", async () => {
    const t = harness();
    const route = t.add({ replyMode: "ask" });
    for (const input of [
      { dismissed: false, text: DISCORD_DONT_SEND_OPTION },
      { dismissed: false, text: "say it nicer please" },
      { dismissed: true, text: undefined },
    ]) {
      const entry = await drafted(t, route, { text: "hi" });
      const result = await t.replies.answer(entry, input, () => {});
      expect({ input, kind: result.kind }).toEqual({ input, kind: "deliver" });
      if (input.text === "say it nicer please")
        expect(result.kind === "deliver" && result.text).toContain(input.text);
      if (input.dismissed)
        expect(result.kind === "deliver" && result.outcome).toBe("dismissed");
    }
    expect(t.h.posts).toEqual([]);
  });

  // Task 0962b9d2: Postpone and Rewrite close the draft with nothing sent.
  it("Postpone and Rewrite: nothing goes out, even for the words Send; Postpone closes as postponed, Rewrite as replied with the route id to draft again; the agent gets the member's words", async () => {
    const t = harness();
    const route = t.add({ replyMode: "ask" });
    for (const [tag, outcome] of [
      ["postpone", "postponed"],
      ["rewrite", "replied"],
    ] as const)
      for (const text of ["Not before Monday", "Send", undefined]) {
        const entry = await drafted(t, route, { text: "hi" });
        const result = await t.replies.answer(
          entry,
          {
            dismissed: false,
            text,
            tag,
          },
          () => {},
        );
        // The handler closes it; the route's open-draft cap counts it until then.
        t.h.asks.remove(entry.id, { outcome });
        expect([
          tag,
          text,
          result.kind === "deliver" && result.outcome,
        ]).toEqual([tag, text, outcome]);
        if (result.kind !== "deliver") continue;
        expect(result.refusal).toBeUndefined();
        expect(result.text).toContain('"general"');
        if (tag === "rewrite") expect(result.text).toContain(route.id);
        if (text !== undefined) expect(result.text).toContain(text);
      }
    expect(t.h.posts).toEqual([]);
  });

  it("a post that fails keeps the ask open (502, 504); a refused token tells the supervisor; Send again posts under the same nonce", async () => {
    const t = harness();
    const route = t.add({ replyMode: "ask" });
    const entry = await drafted(t, route, { text: "hi" });
    t.h.answers.push(
      { ok: false, reason: "unknown", error: "timeout" },
      { ok: false, reason: "unauthorized", error: "401" },
    );
    const first = await t.replies.answer(entry, sendAnswer, () => {});
    expect(first.kind === "fail" && `${first.status} ${first.code}`).toBe(
      "504 messaging_send_unknown",
    );
    const second = await t.replies.answer(entry, sendAnswer, () => {});
    expect(second.kind === "fail" && `${second.status} ${second.code}`).toBe(
      "502 messaging_not_linked",
    );
    expect(t.h.refused).toEqual([`${U}:${BOT}`]);
    const third = await t.replies.answer(entry, sendAnswer, () => {});
    expect(third.kind).toBe("deliver");
    expect(t.h.posts.map((p) => p.req.nonce)).toEqual([
      nonceForAsk(entry.id),
      nonceForAsk(entry.id),
      nonceForAsk(entry.id),
    ]);
  });

  it("a bot that is not connected at Send keeps the ask open with 502 messaging_not_linked", async () => {
    const t = harness();
    const route = t.add({ replyMode: "ask" });
    const entry = await drafted(t, route, { text: "hi" });
    t.h.connected = false;
    const result = await t.replies.answer(entry, sendAnswer, () => {});
    expect(result.kind === "fail" && `${result.status} ${result.code}`).toBe(
      "502 messaging_not_linked",
    );
    expect(t.h.posts).toEqual([]);
  });

  it("a Send after one that went out posts nothing more, after a restart too, and the agent is told again", async () => {
    const t = harness();
    const route = t.add({ replyMode: "ask" });
    const entry = await drafted(t, route, { text: "hi" });
    expect((await t.replies.answer(entry, sendAnswer, () => {})).kind).toBe(
      "deliver",
    );
    const again = await t.replies.answer(entry, sendAnswer, () => {});
    expect(again).toMatchObject({ kind: "deliver", outcome: "replied" });
    // A restart: a new instance over the same STATE_ROOT reads the ring on
    // disk.
    const restarted = await t.make().answer(entry, sendAnswer, () => {});
    expect(restarted).toMatchObject({ kind: "deliver", outcome: "replied" });
    expect(t.h.posts).toHaveLength(1);
  });

  it("the route at Send time decides: gone, dead, another agent's, or the channel no longer its own: nothing goes out, the agent is told and the member gets 409", async () => {
    const changes: [string, (t: Harness, route: DiscordRoute) => void][] = [
      ["route deleted", (t, r) => void t.h.routes.remove(U, r.id)],
      [
        "agent at Chat stop",
        (t) =>
          t.h.agents.set("agent-a", {
            userId: U,
            access: "chat",
            name: "Helper",
          }),
      ],
      [
        "route re-pointed",
        (t, r) => void t.h.routes.update(U, r.id, { agentId: "agent-b" }),
      ],
      ["agent gone", (t) => void t.h.agents.delete("agent-a")],
      [
        "the channel got its own route",
        (t) => void t.add({ targetId: SIDE, name: "side", agentId: "agent-b" }),
      ],
    ];
    for (const [label, change] of changes) {
      const t = harness();
      const route = t.add({
        scope: "category",
        targetId: CAT,
        name: "talk",
        replyMode: "ask",
      });
      const entry = await drafted(t, route, { text: "hi", channelId: SIDE });
      change(t, route);
      const result = await t.replies.answer(entry, sendAnswer, () => {});
      expect([label, t.h.posts.length]).toEqual([label, 0]);
      expect([
        label,
        result.kind === "deliver" && result.refusal?.status,
      ]).toEqual([label, 409]);
      expect(result.kind === "deliver" && result.text.length > 0).toBe(true);
    }
  });
});

// Task 6f8bf5b4: a Send that got no answer in time (504
// messaging_send_unknown) may have gone out, and the asks handler marks the
// draft (messaging.mayHaveGoneOut). Every later answer that closes the draft
// without a post must not tell the agent "Not sent", the claim the task
// fixes: the agent could draft the same reply again and the channel get it
// twice. Each case compares the marked draft with the same draft unmarked.
const markedDraft = (entry: AskEntry): AskEntry => ({
  ...entry,
  messaging: { ...entry.messaging!, mayHaveGoneOut: true },
});

// The longest opening that every text shares.
const commonOpening = (texts: string[]) =>
  texts.reduce((a, b) => {
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    return a.slice(0, i);
  });

describe("discord replies: a draft whose Send may have gone out", () => {
  it("Don't send, other words, a dismiss, Postpone, Rewrite and a refused Send tell the agent it may have gone out, never Not sent; the outcome, the member's words, the route id and the refusal's status and code stay", async () => {
    const cases: [
      string,
      MessagingAnswerInput,
      ((t: Harness, route: DiscordRoute) => void) | null,
      string?,
    ][] = [
      [
        "Don't send",
        { dismissed: false, text: DISCORD_DONT_SEND_OPTION },
        null,
      ],
      ["other words", { dismissed: false, text: "say it nicer please" }, null],
      ["dismiss with a note", { dismissed: true, text: "not now" }, null],
      ["bare dismiss", { dismissed: true, text: undefined }, null],
      [
        "postpone with words",
        { dismissed: false, text: "Not before Monday", tag: "postpone" },
        null,
      ],
      [
        "bare postpone",
        { dismissed: false, text: undefined, tag: "postpone" },
        null,
      ],
      [
        "rewrite with words",
        { dismissed: false, text: "Shorter", tag: "rewrite" },
        null,
      ],
      [
        "bare rewrite",
        { dismissed: false, text: undefined, tag: "rewrite" },
        null,
      ],
      [
        "Send, route re-pointed",
        sendAnswer,
        (t, r) => void t.h.routes.update(U, r.id, { agentId: "agent-b" }),
      ],
      [
        "Send, agent gone",
        sendAnswer,
        (t) => void t.h.agents.delete("agent-a"),
      ],
      [
        "Send, the channel got its own route",
        sendAnswer,
        (t) => void t.add({ targetId: SIDE, name: "side", agentId: "agent-b" }),
      ],
      [
        "Send, over the cap with the prefix as it is now",
        sendAnswer,
        (t, r) => void t.h.routes.update(U, r.id, { prefix: "[Helper]" }),
        "x".repeat(DISCORD_REPLY_MAX_CHARS),
      ],
      [
        "Send, route deleted",
        sendAnswer,
        (t, r) => void t.h.routes.remove(U, r.id),
      ],
    ];
    // The marked texts to the route, and every unmarked one.
    const toRoute: string[] = [];
    const plainTexts: string[] = [];
    const plainCodes: (string | null)[] = [];
    for (const [label, input, change, text] of cases) {
      const t = harness();
      const route = t.add({
        scope: "category",
        targetId: CAT,
        name: "talk",
        replyMode: "ask",
      });
      const entry = await drafted(t, route, {
        text: text ?? "hi",
        channelId: SIDE,
      });
      change?.(t, route);
      const plain = await t.replies.answer(entry, input, () => {});
      const marked = await t.replies.answer(
        markedDraft(entry),
        input,
        () => {},
      );
      expect([label, t.h.posts.length]).toEqual([label, 0]);
      if (plain.kind !== "deliver" || marked.kind !== "deliver")
        throw new Error(`${label}: not delivered`);
      // Without the mark: today's claim.
      expect([label, plain.text.startsWith("Not sent")]).toEqual([label, true]);
      expect([label, marked.text.includes("Not sent")]).toEqual([label, false]);
      expect([label, marked.text === plain.text]).toEqual([label, false]);
      expect([
        label,
        marked.outcome,
        marked.refusal?.status,
        marked.refusal?.code,
      ]).toEqual([
        label,
        plain.outcome,
        plain.refusal?.status,
        plain.refusal?.code,
      ]);
      // The member's refusal also stops saying only "Not sent".
      if (plain.refusal)
        expect([label, marked.refusal?.error === plain.refusal.error]).toEqual([
          label,
          false,
        ]);
      const words = input.text?.trim();
      if (words && plain.text.includes(words))
        expect([label, marked.text.includes(words)]).toEqual([label, true]);
      if (plain.text.includes(route.id))
        expect([label, marked.text.includes(route.id)]).toEqual([label, true]);
      plainTexts.push(plain.text);
      plainCodes.push(plain.refusal?.code ?? null);
      if (label !== "Send, route deleted") {
        expect([label, marked.text.includes('"talk"')]).toEqual([label, true]);
        toRoute.push(marked.text);
      }
    }
    // Each refused Send hit the refusal it names.
    expect(plainCodes).toEqual([
      ...Array(8).fill(null),
      "messaging_route_gone",
      "messaging_route_gone",
      "messaging_route_gone",
      "messaging_text_too_long",
      "messaging_route_gone",
    ]);
    // One opening says it, the same for every answer, and names the route;
    // no unmarked text opens that way.
    const opening = commonOpening(toRoute);
    expect(opening).toContain('"talk"');
    expect(plainTexts.filter((x) => x.startsWith(opening))).toEqual([]);
  });

  it("a Send that goes out after the mark tells the agent Sent as an unmarked one does, and so does a Send after it", async () => {
    const t = harness();
    const route = t.add({ replyMode: "ask" });
    const first = await drafted(t, route, { text: "hi" });
    const second = await drafted(t, route, { text: "hi" });
    const marked = await t.replies.answer(
      markedDraft(first),
      sendAnswer,
      () => {},
    );
    const plain = await t.replies.answer(second, sendAnswer, () => {});
    const again = await t.replies.answer(
      markedDraft(first),
      sendAnswer,
      () => {},
    );
    expect(t.h.posts.map((p) => p.req.nonce)).toEqual([
      nonceForAsk(first.id),
      nonceForAsk(second.id),
    ]);
    for (const r of [marked, plain, again])
      expect(r).toMatchObject({ kind: "deliver", outcome: "replied" });
    // Two drafts are two messages: the words are compared with the message id
    // taken out (messaging/changes.test.ts covers the id).
    const text = (r: typeof plain) =>
      r.kind === "deliver" ? r.text.replace(/ \([^()]*\d{19}\)/, "") : null;
    expect(text(marked)).toBe(text(plain));
    expect(text(again)).toBe(text(plain));
  });
});

describe("discord replies: the nonce of a Send", () => {
  it("is the same for one ask, differs between asks, and fits Discord's limit", () => {
    const t = harness();
    const ids = [1, 2, 3].map((i) => {
      const r = t.h.asks.create({
        agentId: "agent-a",
        memberUserId: U,
        prompt: `q${i}`,
      });
      if (!r.ok) throw new Error("no ask");
      return r.entry.id;
    });
    // Long ids that differ only at the end too.
    ids.push(`${"a".repeat(60)}1`, `${"a".repeat(60)}2`);
    const nonces = ids.map(nonceForAsk);
    expect(ids.map(nonceForAsk)).toEqual(nonces);
    expect(new Set(nonces).size).toBe(ids.length);
    for (const nonce of nonces) {
      expect(nonce.length).toBeGreaterThan(0);
      expect(nonce.length).toBeLessThanOrEqual(DISCORD_NONCE_MAX);
    }
  });
});

// A failure of the policy core on the route check (task 00d83732 slice 16,
// D1): every sender.route decision is policy_facts_invalid until restored.
let senderPlanted = false;
function plantSenderFailure(): void {
  const text = shippedPolicyText();
  const at = text.indexOf('@id("sender-facts-invalid")');
  const unless = text.indexOf("unless {", at);
  const end = text.indexOf("};", unless);
  expect([at > 0, unless > at, end > unless]).toEqual([true, true, true]);
  senderPlanted = true;
  setCedarPoliciesForTest(
    `${text.slice(0, unless)}unless { false && (${text.slice(unless + "unless {".length, end)}) ${text.slice(end)}`,
  );
}
afterEach(() => {
  if (senderPlanted) restoreShippedCedarPolicies();
  senderPlanted = false;
  takePolicyEvents();
});

describe("discord replies: a failure of the policy core on the route's agent", () => {
  // MUTANT: a reply or a draft's Send that reads a failure as a dead route
  // (409, "no longer reaches you") or as a live one (dies here).
  it("the reply and a draft's Send answer 500 with the code; nothing goes out, nothing is marked dead, the draft stays open", async () => {
    const t = harness();
    const route = t.add({ replyMode: "ask" });
    const entry = await drafted(t, route, { text: "hi" });
    plantSenderFailure();
    expect(
      outcome(await t.replies.reply("agent-a", route.id, { text: "hi" })),
    ).toBe("500 policy_facts_invalid");
    const send = await t.replies.answer(entry, sendAnswer, () => {});
    expect(send.kind === "fail" && [send.status, send.code]).toEqual([
      500,
      "policy_facts_invalid",
    ]);
    expect(t.h.posts).toEqual([]);
    expect(t.h.routes.rows(U).map((r) => r.dead ?? null)).toEqual([null]);
    expect(t.h.asks.get(entry.id)).toBeDefined();
  });
});

// Task 9bc398c2: the asks handler marks the draft "may have gone out" in
// beforeSend, so a Send the office's restart cuts leaves the mark. The module
// calls it once, right before the post and after every check that can
// refuse; an answer that posts nothing never calls it, and a throw stops the
// post.
describe("discord replies: beforeSend", () => {
  // Each call, with how many posts Discord had then.
  function counted(t: Harness) {
    const calls: number[] = [];
    return { calls, beforeSend: () => void calls.push(t.h.posts.length) };
  }

  // MUTANT: beforeSend after the post (dies on [0]), or not called when
  // Discord answers a failure (dies on the failed and unknown cases).
  it("a Send calls it once, before the post, whatever Discord answers", async () => {
    for (const answer of [
      null,
      { ok: false, reason: "failed", error: "500" },
      { ok: false, reason: "unknown", error: "timeout" },
      { ok: false, reason: "unauthorized", error: "401" },
    ] as const) {
      const t = harness();
      const route = t.add({ replyMode: "ask" });
      const entry = await drafted(t, route, { text: "hi" });
      if (answer) t.h.answers.push(answer);
      const c = counted(t);
      await t.replies.answer(entry, sendAnswer, c.beforeSend);
      expect([answer?.reason ?? "posted", c.calls, t.h.posts.length]).toEqual([
        answer?.reason ?? "posted",
        [0],
        1,
      ]);
    }
  });

  // MUTANT: beforeSend at the top of answer, or before the route, bot or
  // cap check (dies on the case that names it).
  it("an answer that posts nothing never calls it: Don't send, a dismiss, Postpone, Rewrite, a refused Send, over the cap, a bot not connected, a Send after one that went out, a failure of the policy core", async () => {
    const cases: [
      string,
      MessagingAnswerInput,
      (t: Harness, route: DiscordRoute) => Promise<void> | void,
      string,
      string?,
    ][] = [
      [
        "don't send",
        { dismissed: false, text: "Don't send" },
        () => {},
        "replied",
      ],
      ["dismiss", { dismissed: true, text: undefined }, () => {}, "dismissed"],
      [
        "postpone",
        { dismissed: false, text: "Send", tag: "postpone" },
        () => {},
        "postponed",
      ],
      [
        "rewrite",
        { dismissed: false, text: "Send", tag: "rewrite" },
        () => {},
        "replied",
      ],
      [
        "route gone",
        sendAnswer,
        (t, r) => void t.h.routes.remove(U, r.id),
        "messaging_route_gone",
      ],
      [
        "over the cap",
        sendAnswer,
        (t, r) => void t.h.routes.update(U, r.id, { prefix: "[Helper]" }),
        "messaging_text_too_long",
        "x".repeat(DISCORD_REPLY_MAX_CHARS),
      ],
      [
        "bot not connected",
        sendAnswer,
        (t) => void (t.h.connected = false),
        "messaging_not_linked",
      ],
      [
        "sent before",
        sendAnswer,
        async (t, r) => {
          const entry = t.h.asks
            .listAll()
            .find((e) => e.messaging?.routeId === r.id)!;
          await t.replies.answer(entry, sendAnswer, () => {});
          expect(t.h.posts).toHaveLength(1);
        },
        "replied",
      ],
      [
        "policy failure",
        sendAnswer,
        () => plantSenderFailure(),
        "policy_facts_invalid",
      ],
    ];
    for (const [label, input, change, path, text] of cases) {
      const t = harness();
      const route = t.add({ replyMode: "ask" });
      const entry = await drafted(t, route, { text: text ?? "hi" });
      await change(t, route);
      const before = t.h.posts.length;
      const c = counted(t);
      const result = await t.replies.answer(entry, input, c.beforeSend);
      if (senderPlanted) restoreShippedCedarPolicies();
      senderPlanted = false;
      // The enabling condition: each case took its own path.
      const took =
        result.kind === "fail"
          ? result.code
          : (result.refusal?.code ?? result.outcome);
      expect([label, c.calls, t.h.posts.length - before, took]).toEqual([
        label,
        [],
        0,
        path,
      ]);
    }
  });

  // MUTANT: a try/catch around beforeSend that posts anyway (dies on posts).
  it("a beforeSend that throws stops the post, and the throw reaches the caller", async () => {
    const t = harness();
    const route = t.add({ replyMode: "ask" });
    const entry = await drafted(t, route, { text: "hi" });
    let threw = false;
    try {
      await t.replies.answer(entry, sendAnswer, () => {
        throw new Error("EROFS");
      });
    } catch {
      threw = true;
    }
    expect([threw, t.h.posts.length]).toEqual([true, 0]);
    await t.replies.answer(entry, sendAnswer, () => {});
    expect(t.h.posts).toHaveLength(1);
  });
});

// Task 8f46c893: a Send whose reply is out says so to the asks handler
// (`sent`), so the member hears it went out when the agent cannot be told;
// and with the ask's key in the sent ring, an answer that sends nothing
// tells the agent the reply went out, not that it may have.
describe("discord replies: a draft whose Send went out", () => {
  const noSend: [string, MessagingAnswerInput][] = [
    ["Don't send", { dismissed: false, text: DISCORD_DONT_SEND_OPTION }],
    ["other words", { dismissed: false, text: "say it nicer please" }],
    ["dismiss with a note", { dismissed: true, text: "not now" }],
    ["bare dismiss", { dismissed: true, text: undefined }],
    [
      "postpone with words",
      { dismissed: false, text: "Not before Monday", tag: "postpone" },
    ],
    ["bare postpone", { dismissed: false, text: undefined, tag: "postpone" }],
    [
      "rewrite with words",
      { dismissed: false, text: "Shorter", tag: "rewrite" },
    ],
    ["bare rewrite", { dismissed: false, text: undefined, tag: "rewrite" }],
  ];
  const sentOf = (r: MessagingAnswerResult) =>
    r.kind === "deliver" ? r.sent : "fail";
  const talk = (t: Harness) =>
    t.add({ scope: "category", targetId: CAT, name: "talk", replyMode: "ask" });

  it("a Send that posts and every Send after it carry sent, after a failed post, a restart and on a marked draft too; nothing else does", async () => {
    const t = harness();
    const route = talk(t);
    const entry = await drafted(t, route, { text: "hi", channelId: SIDE });
    // A post that fails first: the Send after it posts.
    t.h.answers.push({ ok: false, reason: "unknown", error: "timeout" });
    expect((await t.replies.answer(entry, sendAnswer, () => {})).kind).toBe(
      "fail",
    );
    const first = await t.replies.answer(entry, sendAnswer, () => {});
    const again = await t.replies.answer(entry, sendAnswer, () => {});
    const restarted = await t
      .make()
      .answer(markedDraft(entry), sendAnswer, () => {});
    expect(t.h.posts).toHaveLength(2);
    for (const r of [first, again, restarted])
      expect(r).toMatchObject({ kind: "deliver", outcome: "replied" });
    expect([first, again, restarted].map(sentOf)).toEqual([true, true, true]);

    const second = await drafted(t, route, { text: "hi", channelId: SIDE });
    const markedSend = await t.replies.answer(
      markedDraft(second),
      sendAnswer,
      () => {},
    );
    expect(t.h.posts).toHaveLength(3);
    expect(sentOf(markedSend)).toBe(true);

    // No other answer, marked or not, with nothing in the ring: the refused
    // Sends and the one over the cap with the prefix included.
    const refused: [string, (t: Harness, r: DiscordRoute) => void, string?][] =
      [
        [
          "Send, route re-pointed",
          (t, r) => void t.h.routes.update(U, r.id, { agentId: "agent-b" }),
        ],
        ["Send, agent gone", (t) => void t.h.agents.delete("agent-a")],
        [
          "Send, the channel got its own route",
          (t) =>
            void t.add({ targetId: SIDE, name: "side", agentId: "agent-b" }),
        ],
        [
          "Send, over the cap with the prefix as it is now",
          (t, r) => void t.h.routes.update(U, r.id, { prefix: "[Helper]" }),
          "x".repeat(DISCORD_REPLY_MAX_CHARS),
        ],
        ["Send, route deleted", (t, r) => void t.h.routes.remove(U, r.id)],
      ];
    const cases: [
      string,
      MessagingAnswerInput,
      ((t: Harness, r: DiscordRoute) => void)?,
      string?,
    ][] = [
      ...noSend,
      ...refused.map(
        ([label, change, text]) =>
          [label, sendAnswer, change, text] as [
            string,
            MessagingAnswerInput,
            (t: Harness, r: DiscordRoute) => void,
            string?,
          ],
      ),
    ];
    for (const [label, input, change, text] of cases) {
      const u = harness();
      const r = talk(u);
      const draft = await drafted(u, r, {
        text: text ?? "hi",
        channelId: SIDE,
      });
      change?.(u, r);
      const plain = await u.replies.answer(draft, input, () => {});
      const marked = await u.replies.answer(
        markedDraft(draft),
        input,
        () => {},
      );
      expect([label, u.h.posts.length]).toEqual([label, 0]);
      expect([label, plain.kind, marked.kind]).toEqual([
        label,
        "deliver",
        "deliver",
      ]);
      expect([label, sentOf(plain), sentOf(marked)]).toEqual([
        label,
        undefined,
        undefined,
      ]);
    }
  });

  it("after a Send that went out, Don't send, other words, a dismiss, Postpone and Rewrite tell the agent it went out, mark or not; with only the mark, that it may have", async () => {
    const wentOut = wentOutOpening("Discord", '"talk"');
    const mayHave = mayHaveGoneOutOpening("Discord", '"talk"');
    expect(wentOut).toContain('"talk"');
    expect(wentOut.startsWith(mayHave) || mayHave.startsWith(wentOut)).toBe(
      false,
    );
    for (const [label, input] of noSend) {
      const t = harness();
      const route = talk(t);
      const entry = await drafted(t, route, { text: "hi", channelId: SIDE });
      const fresh = await t.replies.answer(entry, input, () => {});
      const markOnly = await t.replies.answer(
        markedDraft(entry),
        input,
        () => {},
      );
      // The Send posts; say the agent was not told and the ask stayed open.
      await t.replies.answer(markedDraft(entry), sendAnswer, () => {});
      expect([label, t.h.posts.length]).toEqual([label, 1]);
      const ringOnly = await t.replies.answer(entry, input, () => {});
      const both = await t.replies.answer(markedDraft(entry), input, () => {});
      const restarted = await t.make().answer(entry, input, () => {});
      expect([label, t.h.posts.length]).toEqual([label, 1]);
      const text = (r: MessagingAnswerResult) =>
        r.kind === "deliver" ? r.text : `fail ${r.code}`;
      expect([label, text(markOnly).startsWith(mayHave)]).toEqual([
        label,
        true,
      ]);
      expect([label, text(markOnly).startsWith(wentOut)]).toEqual([
        label,
        false,
      ]);
      expect([label, text(fresh).startsWith(wentOut)]).toEqual([label, false]);
      for (const [which, r] of [
        ["ring", ringOnly],
        ["ring and mark", both],
        ["restarted", restarted],
      ] as const) {
        expect([label, which, text(r).startsWith(wentOut)]).toEqual([
          label,
          which,
          true,
        ]);
        expect([
          label,
          which,
          r.kind === "deliver" ? r.outcome : null,
          sentOf(r),
        ]).toEqual([
          label,
          which,
          markOnly.kind === "deliver" ? markOnly.outcome : null,
          undefined,
        ]);
        const words = input.text?.trim();
        if (words && text(markOnly).includes(words))
          expect([label, which, text(r).includes(words)]).toEqual([
            label,
            which,
            true,
          ]);
        if (text(markOnly).includes(route.id))
          expect([label, which, text(r).includes(route.id)]).toEqual([
            label,
            which,
            true,
          ]);
      }
      if (input.tag === "rewrite")
        expect([label, text(ringOnly).includes(route.id)]).toEqual([
          label,
          true,
        ]);
    }
  });
});

// sender.match (task 00d83732 slice 24): a reply's channel must still be
// its route's place. A failure of the policy core on the place's own
// channel route refuses the reply: never the server route's post into a
// channel another route owns. Grids: server/policy/senders-match.test.ts.
describe("discord replies: a failure at the route match", () => {
  // sender-match-facts-invalid firing only on a channel route asked about
  // its own channel.
  const plantChannelMatchFailure = () => {
    const text = shippedPolicyText();
    const at = text.indexOf('@id("sender-match-facts-invalid")');
    const unless = text.indexOf("unless {", at);
    const end = text.indexOf("};", unless);
    if (at < 0 || unless < 0 || end < 0)
      throw new Error("no sender-match-facts-invalid rule");
    setCedarPoliciesForTest(
      text.slice(0, unless) +
        'unless { (resource.scope != "channel" || !resource.onChannel) && (' +
        text.slice(unless + "unless {".length, end) +
        ") " +
        text.slice(end),
    );
  };

  it("refuses a server route's reply into a channel with its own route, and posts nothing there", async () => {
    const t = harness();
    t.add({ agentId: "agent-b" });
    const server = t.add({ scope: "server", targetId: GUILD, name: "all" });
    const to = async (channelId: string) =>
      outcome(
        await t.replies.reply("agent-a", server.id, { text: "hi", channelId }),
      );
    // With the shipped rules: GENERAL is the channel route's, LOOSE the
    // server route's.
    const before = [await to(GENERAL), await to(LOOSE)];
    expect(before[0]).not.toBe("ok");
    expect(before[1]).toBe("ok");
    plantChannelMatchFailure();
    let after: string[];
    try {
      after = [await to(GENERAL), await to(LOOSE)];
      expect(
        takePolicyEvents().some(
          (e) => e.kind === "facts-invalid" && e.action === "sender.match",
        ),
      ).toBe(true);
    } finally {
      restoreShippedCedarPolicies();
    }
    // The plant fires only on the channel route at its own channel: LOOSE
    // still goes.
    expect(after).toEqual(before);
    expect(t.h.posts.map((p) => p.channelId)).toEqual([LOOSE, LOOSE]);
  });
});
