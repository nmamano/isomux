// Discord replies to a thread the bot's view does not know (task 93e10bbb):
// the gateway lists only active threads, so a thread archived before the
// session started is unknown until a reply looks it up over REST. A thread
// under a channel the route covers takes the reply (Discord reopens it); any
// other place stays refused; a refused post says why. A real temp
// STATE_ROOT, real routes, a real ask store and sent ring; the bot's view
// keeps the threads it learns, as supervisor.ts makeView does; Discord's
// channel lookup and post are fakes whose answers the test picks.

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
import type { MessagingAnswerResult } from "../messaging/replies.ts";
import type { DiscordBotView } from "./inbound.ts";
import { createDiscordReplies } from "./replies.ts";
import type {
  DiscordChannelInfo,
  DiscordPostReq,
  DiscordPostResult,
  DiscordWriteFailure,
} from "./rest.ts";
import { createDiscordRoutes } from "./routes.ts";
import { openDiscordSentRing } from "./store.ts";
import { createSentIds } from "../messaging/sent-ids.ts";
import { noPosted } from "../test-support/no-posted.ts";

const U = "u-alice";
const BOT = "1100000000000000001";
const GUILD = "1200000000000000001";
const GUILD2 = "1200000000000000002";
const CAT = "1300000000000000001";
const GENERAL = "1300000000000000002";
const SIDE = "1300000000000000003";
const FORUM = "1300000000000000004";
const G2_CHAN = "1300000000000000006";
// A thread the gateway listed (active), under GENERAL.
const THREAD = "1300000000000000009";
// Threads the gateway did not list (archived before the session).
const OLD = "1300000000000000020";
const OLD_POST = "1300000000000000021";
const OLD_SIDE = "1300000000000000022";
const OLD_G2 = "1300000000000000023";
// A text channel the view does not know, and an id the bot cannot see.
const NEW_TEXT = "1300000000000000024";
const HIDDEN = "1300000000000000025";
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
      channel(FORUM, "ideas-and-bugs", "forum", CAT),
    ],
  },
  {
    id: GUILD2,
    name: "Elsewhere",
    channels: [channel(G2_CHAN, "chat", "text", null)],
  },
];

const thread = (
  id: string,
  guildId: string,
  parentId: string,
): DiscordChannelInfo => ({
  ok: true,
  channel: { id, guildId, parentId, isThread: true },
});

// What Discord answers for GET /channels/:id; any other id is missing.
const DISCORD: Record<string, DiscordChannelInfo> = {
  [OLD]: thread(OLD, GUILD, GENERAL),
  [OLD_POST]: thread(OLD_POST, GUILD, FORUM),
  [OLD_SIDE]: thread(OLD_SIDE, GUILD, SIDE),
  // Discord never answers these two shapes; they pin that the server and
  // the type decide, not only the parent the answer names.
  [OLD_G2]: thread(OLD_G2, GUILD2, GENERAL),
  [NEW_TEXT]: {
    ok: true,
    channel: {
      id: NEW_TEXT,
      guildId: GUILD,
      parentId: GENERAL,
      isThread: false,
    },
  },
};
const missing: DiscordChannelInfo = {
  ok: false,
  reason: "missing",
  error: "Discord answered 404 Unknown Channel",
};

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
  const root = mkdtempSync(join(tmpdir(), "t-93e10bbb-threads-"));
  roots.push(root);
  const agents = new Map<string, FakeAgent>([
    ["agent-a", { userId: U, access: "office", name: "Helper" }],
    ["agent-b", { userId: U, access: "office", name: "Other" }],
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
    agents,
    routes,
    asks,
    connected: true,
    // The threads of the bot's gateway session, by guild: thread -> channel.
    threads: new Map<string, Map<string, string>>(),
    lookups: [] as { token: string; channelId: string }[],
    // The next lookups' answers, in order (default: DISCORD, else missing).
    lookupAnswers: [] as DiscordChannelInfo[],
    // Runs while the lookup is in flight, before Discord answers.
    duringLookup: null as null | (() => void),
    posts: [] as { channelId: string; req: DiscordPostReq }[],
    answers: [] as DiscordPostResult[],
    refused: [] as string[],
    nonces: 0,
  };
  // A new gateway session: only the active thread is known.
  const newSession = () => {
    h.threads = new Map([
      [GUILD, new Map([[THREAD, GENERAL]])],
      [GUILD2, new Map()],
    ]);
  };
  newSession();
  // The bot's view as the supervisor builds it (supervisor.ts makeView).
  const view = (): DiscordBotView => {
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
        const parent = h.threads.get(guildId)?.get(channelId);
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
      addThread(guildId, threadId, parentId) {
        h.threads.get(guildId)?.set(threadId, parentId);
      },
    };
  };
  const replies = createDiscordReplies({
    routes,
    agent: (id) => {
      const a = agents.get(id);
      return a ? { userId: a.userId, name: a.name } : null;
    },
    bot: (userId, botId) =>
      userId === U && botId === BOT && h.connected ? view() : null,
    rest: {
      postMessage: async (_token, channelId, req) => {
        h.posts.push({ channelId, req: { ...req } });
        return (
          h.answers.shift() ?? {
            ok: true,
            id: `18000000000000000${String(h.posts.length).padStart(2, "0")}`,
          }
        );
      },
      channel: async (token, channelId) => {
        h.lookups.push({ token, channelId });
        await Promise.resolve();
        const during = h.duringLookup;
        h.duringLookup = null;
        during?.();
        return h.lookupAnswers.shift() ?? DISCORD[channelId] ?? missing;
      },
      editMessage: async () => ({ ok: true }),
      deleteMessage: async () => ({ ok: true }),
    },
    asks,
    posted: noPosted,
    sent: createSentIds("discord", (userId) =>
      openDiscordSentRing(root, userId),
    ),
    tokenRefused: (userId, botId) => void h.refused.push(`${userId}:${botId}`),
    // No case here sends files (replies-files.test.ts does).
    probeFile: () => Promise.reject(new Error("no files in this rig")),
    copyFile: () => Promise.reject(new Error("no files in this rig")),
    filePath: () => {
      throw new Error("no files in this rig");
    },
    now: () => T0,
    newNonce: () => `nonce-${++h.nonces}`,
  });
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
  return { h, replies, add, newSession };
}

type Harness = ReturnType<typeof harness>;

const sendAnswer = { dismissed: false, text: "Send" };

const outcome = (r: { ok: boolean; status?: number; code?: string }) =>
  r.ok ? "ok" : `${r.status} ${r.code}`;
const errorOf = (r: { ok: boolean; error?: string }) =>
  r.ok ? null : (r.error ?? null);
const lookedUp = (t: Harness) => t.h.lookups.map((l) => l.channelId);

async function drafted(t: Harness, route: DiscordRoute, channelId?: string) {
  const r = await t.replies.reply("agent-a", route.id, {
    text: "hi",
    ...(channelId !== undefined ? { channelId } : {}),
  });
  if (!r.ok || !("askId" in r)) throw new Error(`draft refused: ${outcome(r)}`);
  const entry = t.h.asks.get(r.askId);
  if (!entry) throw new Error("no ask");
  return entry;
}

// The status and code of a Send that failed or was refused, or "sent".
function sendOutcome(r: MessagingAnswerResult): string {
  if (r.kind === "fail") return `fail ${r.status} ${r.code}`;
  if (r.kind === "deliver" && r.refusal)
    return `refused ${r.refusal.status} ${r.refusal.code}`;
  if (r.kind === "deliver" && r.sent) return "sent";
  return r.kind;
}

describe("discord replies: a thread the gateway did not list", () => {
  it("under a channel the route covers: one lookup with the bot's token, then the post goes to the thread; the next reply needs no lookup", async () => {
    const t = harness();
    const route = t.add();
    const first = await t.replies.reply("agent-a", route.id, {
      text: "late answer",
      channelId: OLD,
    });
    expect(outcome(first)).toBe("ok");
    expect(t.h.lookups).toEqual([{ token: "fake-token", channelId: OLD }]);
    const again = await t.replies.reply("agent-a", route.id, {
      text: "and more",
      channelId: OLD,
    });
    expect(outcome(again)).toBe("ok");
    expect(lookedUp(t)).toEqual([OLD]);
    expect(t.h.posts.map((p) => [p.channelId, p.req.content])).toEqual([
      [OLD, "late answer"],
      [OLD, "and more"],
    ]);
  });

  it("a forum post under a forum route takes the reply too", async () => {
    const t = harness();
    const forum = t.add({ targetId: FORUM, name: "ideas" });
    const r = await t.replies.reply("agent-a", forum.id, {
      text: "follow-up",
      channelId: OLD_POST,
    });
    expect(outcome(r)).toBe("ok");
    expect(lookedUp(t)).toEqual([OLD_POST]);
    expect(t.h.posts.map((p) => p.channelId)).toEqual([OLD_POST]);
  });

  it("a known channel or thread, no channelId, or a channelId that is not a Discord id makes no lookup", async () => {
    const t = harness();
    const route = t.add();
    for (const channelId of [GENERAL, THREAD, SIDE, FORUM, "general"])
      await t.replies.reply("agent-a", route.id, { text: "x", channelId });
    await t.replies.reply("agent-a", route.id, { text: "x" });
    expect(lookedUp(t)).toEqual([]);
  });

  it("a thread under a channel the route does not cover, a thread of another server, a channel that is not a thread, or one the bot cannot see: 400 invalid_channel and nothing goes out", async () => {
    const t = harness();
    const route = t.add();
    const results = new Map<string, { ok: boolean; error?: string }>();
    for (const channelId of [OLD_SIDE, OLD_G2, NEW_TEXT, HIDDEN]) {
      const r = await t.replies.reply("agent-a", route.id, {
        text: "no",
        channelId,
      });
      expect({ channelId, outcome: outcome(r) }).toEqual({
        channelId,
        outcome: "400 invalid_channel",
      });
      results.set(channelId, r);
    }
    expect(lookedUp(t)).toEqual([OLD_SIDE, OLD_G2, NEW_TEXT, HIDDEN]);
    expect(t.h.posts).toEqual([]);
    // A known channel the route does not cover: the refusal as before.
    const known = errorOf(
      await t.replies.reply("agent-a", route.id, {
        text: "no",
        channelId: SIDE,
      }),
    );
    for (const channelId of [OLD_SIDE, OLD_G2, NEW_TEXT])
      expect({ channelId, error: errorOf(results.get(channelId)!) }).toEqual({
        channelId,
        error: known,
      });
    // One the bot cannot see says so: its own text.
    const hidden = errorOf(results.get(HIDDEN)!);
    expect(hidden).toEqual(expect.any(String));
    expect(hidden).not.toBe(known);
    expect(t.h.posts).toEqual([]);
  });

  it("another agent's route id is the same 404 as a miss, with no lookup; a dead route, a read-only route and a bad text make no lookup either", async () => {
    const t = harness();
    const route = t.add();
    const other = await t.replies.reply("agent-b", route.id, {
      text: "x",
      channelId: OLD,
    });
    expect(outcome(other)).toBe("404 not_found");
    const readOnly = t.add({ targetId: SIDE, name: "side", replyMode: "read" });
    expect(
      outcome(
        await t.replies.reply("agent-a", readOnly.id, {
          text: "x",
          channelId: OLD_SIDE,
        }),
      ),
    ).toBe("409 messaging_read_only");
    expect(
      outcome(
        await t.replies.reply("agent-a", route.id, {
          text: " ",
          channelId: OLD,
        }),
      ),
    ).toBe("400 invalid_text");
    expect(
      outcome(
        await t.replies.reply("agent-a", route.id, {
          text: "x",
          channelId: OLD,
          replyTo: "nope",
        }),
      ),
    ).toBe("400 invalid_reply_to");
    t.h.agents.set("agent-a", { userId: U, access: "chat", name: "Helper" });
    expect(
      outcome(
        await t.replies.reply("agent-a", route.id, {
          text: "x",
          channelId: OLD,
        }),
      ),
    ).toBe("409 messaging_route_dead");
    expect(lookedUp(t)).toEqual([]);
    expect(t.h.posts).toEqual([]);
  });

  it("a lookup that fails: Discord did not answer is 502, a rate limit 429, a refused token tells the supervisor; nothing goes out", async () => {
    const cases: [
      Exclude<DiscordChannelInfo, { ok: true }>,
      string,
      string[],
    ][] = [
      [
        { ok: false, reason: "failed", error: "Discord answered 500" },
        "502 messaging_send_failed",
        [],
      ],
      [
        { ok: false, reason: "rate_limited", error: "Discord rate limit" },
        "429 too_many_sends",
        [],
      ],
      [
        { ok: false, reason: "unauthorized", error: "401 Unauthorized" },
        "502 messaging_not_linked",
        [`${U}:${BOT}`],
      ],
    ];
    for (const [answer, expected, refused] of cases) {
      const t = harness();
      const route = t.add();
      t.h.lookupAnswers.push(answer);
      const r = await t.replies.reply("agent-a", route.id, {
        text: "x",
        channelId: OLD,
      });
      expect({ reason: answer.reason, outcome: outcome(r) }).toEqual({
        reason: answer.reason,
        outcome: expected,
      });
      expect({ reason: answer.reason, refused: t.h.refused }).toEqual({
        reason: answer.reason,
        refused,
      });
      expect(t.h.posts).toEqual([]);
    }
  });

  it("the checks run on the route and the bot as they are after the lookup: a route that changed or a bot that left meanwhile is refused and nothing goes out", async () => {
    const changes: [string, (t: Harness, r: DiscordRoute) => void, string][] = [
      [
        "route re-pointed",
        (t, r) => void t.h.routes.update(U, r.id, { agentId: "agent-b" }),
        "404 not_found",
      ],
      [
        "route deleted",
        (t, r) => void t.h.routes.remove(U, r.id),
        "404 not_found",
      ],
      [
        "route made read-only",
        (t, r) => void t.h.routes.update(U, r.id, { replyMode: "read" }),
        "409 messaging_read_only",
      ],
      [
        "bot disconnected",
        (t) => void (t.h.connected = false),
        "502 messaging_not_linked",
      ],
    ];
    for (const [label, change, expected] of changes) {
      const t = harness();
      const route = t.add();
      t.h.duringLookup = () => change(t, route);
      const r = await t.replies.reply("agent-a", route.id, {
        text: "x",
        channelId: OLD,
      });
      expect([label, lookedUp(t), outcome(r)]).toEqual([
        label,
        [OLD],
        expected,
      ]);
      expect([label, t.h.posts.length]).toEqual([label, 0]);
    }
  });
});

describe("discord replies: a draft to a thread the gateway did not list", () => {
  it("the draft opens after the lookup; after a new session the Send looks the thread up again, then posts to it", async () => {
    const t = harness();
    const route = t.add({ replyMode: "ask" });
    const entry = await drafted(t, route, OLD);
    expect(lookedUp(t)).toEqual([OLD]);
    expect(t.h.posts).toEqual([]);
    t.newSession();
    let before = 0;
    const r = await t.replies.answer(entry, sendAnswer, () => void before++);
    expect(sendOutcome(r)).toBe("sent");
    expect(lookedUp(t)).toEqual([OLD, OLD]);
    expect(before).toBe(1);
    expect(t.h.posts.map((p) => p.channelId)).toEqual([OLD]);
  });

  it("Don't send, a dismiss, and a draft with no channelId make no lookup", async () => {
    const t = harness();
    const route = t.add({ replyMode: "ask" });
    const toThread = await drafted(t, route, OLD);
    const own = await drafted(t, route);
    t.newSession();
    t.h.lookups.length = 0;
    await t.replies.answer(
      toThread,
      { dismissed: false, text: "Don't send" },
      () => {},
    );
    await t.replies.answer(toThread, { dismissed: true, text: "" }, () => {});
    expect(sendOutcome(await t.replies.answer(own, sendAnswer, () => {}))).toBe(
      "sent",
    );
    expect(lookedUp(t)).toEqual([]);
    expect(t.h.posts.map((p) => p.channelId)).toEqual([GENERAL]);
  });

  it("a lookup that fails at Send keeps the ask open and posts nothing; beforeSend never runs; a refused token tells the supervisor", async () => {
    const cases: [
      Exclude<DiscordChannelInfo, { ok: true }>,
      string,
      string[],
    ][] = [
      [
        { ok: false, reason: "failed", error: "Discord answered 500" },
        "fail 502 messaging_send_failed",
        [],
      ],
      [
        { ok: false, reason: "rate_limited", error: "Discord rate limit" },
        "fail 502 too_many_sends",
        [],
      ],
      [
        { ok: false, reason: "unauthorized", error: "401 Unauthorized" },
        "fail 502 messaging_not_linked",
        [`${U}:${BOT}`],
      ],
    ];
    for (const [answer, expected, refused] of cases) {
      const t = harness();
      const route = t.add({ replyMode: "ask" });
      const entry = await drafted(t, route, OLD);
      t.newSession();
      t.h.lookupAnswers.push(answer);
      let before = 0;
      const r = await t.replies.answer(entry, sendAnswer, () => void before++);
      expect({ reason: answer.reason, outcome: sendOutcome(r) }).toEqual({
        reason: answer.reason,
        outcome: expected,
      });
      expect({ reason: answer.reason, before, refused: t.h.refused }).toEqual({
        reason: answer.reason,
        before: 0,
        refused,
      });
      expect(t.h.posts).toEqual([]);
    }
  });

  it("a Send to a thread the bot can no longer see is refused with nothing posted, and the agent is told that, not that the channel moved", async () => {
    // The draft's thread now under another route, and the draft's thread
    // gone from the bot's sight.
    const texts = new Map<string, string>();
    for (const label of ["moved", "hidden"]) {
      const t = harness();
      const route = t.add({
        scope: "category",
        targetId: CAT,
        name: "talk",
        replyMode: "ask",
      });
      const entry = await drafted(t, route, OLD_SIDE);
      t.newSession();
      if (label === "moved")
        t.add({ targetId: SIDE, name: "side", agentId: "agent-b" });
      else t.h.lookupAnswers.push(missing);
      let before = 0;
      const r = await t.replies.answer(entry, sendAnswer, () => void before++);
      expect([label, sendOutcome(r), before, t.h.posts.length]).toEqual([
        label,
        "refused 409 messaging_route_gone",
        0,
        0,
      ]);
      expect([label, lookedUp(t)]).toEqual([label, [OLD_SIDE, OLD_SIDE]]);
      texts.set(label, r.kind === "deliver" ? r.text : "");
    }
    expect(texts.get("hidden")).not.toBe(texts.get("moved"));
  });

  it("the Send re-checks the route as it is after the lookup: one changed meanwhile is refused and nothing goes out", async () => {
    const changes: [string, (t: Harness, r: DiscordRoute) => void][] = [
      [
        "route re-pointed",
        (t, r) => void t.h.routes.update(U, r.id, { agentId: "agent-b" }),
      ],
      [
        "route made read-only",
        (t, r) => void t.h.routes.update(U, r.id, { replyMode: "read" }),
      ],
      ["route deleted", (t, r) => void t.h.routes.remove(U, r.id)],
    ];
    for (const [label, change] of changes) {
      const t = harness();
      const route = t.add({ replyMode: "ask" });
      const entry = await drafted(t, route, OLD);
      t.newSession();
      t.h.duringLookup = () => change(t, route);
      let before = 0;
      const r = await t.replies.answer(entry, sendAnswer, () => void before++);
      expect([label, lookedUp(t).length, sendOutcome(r), before]).toEqual([
        label,
        2,
        "refused 409 messaging_route_gone",
        0,
      ]);
      expect([label, t.h.posts.length]).toEqual([label, 0]);
    }
  });
});

describe("discord replies: a post Discord refuses says why", () => {
  const refusal = (
    reason: DiscordWriteFailure["reason"],
    code?: number,
  ): DiscordWriteFailure => ({
    ok: false,
    reason,
    error: `Discord answered ${reason}`,
    ...(code !== undefined ? { code } : {}),
  });
  // Locked, archived and not reopenable, no permission (two codes), and the
  // same reasons with no code or another code.
  const cases: [string, DiscordWriteFailure][] = [
    ["locked", refusal("forbidden", 160005)],
    ["archived", refusal("rejected", 50083)],
    ["missing access", refusal("forbidden", 50001)],
    ["missing permissions", refusal("forbidden", 50013)],
    ["forbidden", refusal("forbidden")],
    ["rejected", refusal("rejected")],
    ["rejected, another code", refusal("rejected", 50035)],
  ];

  async function errorsOf(mode: "bot" | "ask") {
    const errors = new Map<string, string | null>();
    for (const [label, answer] of cases) {
      const t = harness();
      const route = t.add({ replyMode: mode });
      let out: { outcome: string; error: string | null };
      if (mode === "bot") {
        t.h.answers.push(answer);
        const r = await t.replies.reply("agent-a", route.id, {
          text: "x",
          channelId: THREAD,
        });
        out = { outcome: outcome(r), error: errorOf(r) };
      } else {
        const entry = await drafted(t, route, THREAD);
        t.h.answers.push(answer);
        const r = await t.replies.answer(entry, sendAnswer, () => {});
        out = {
          outcome: sendOutcome(r),
          error: r.kind === "fail" ? r.error : null,
        };
      }
      expect({ label, outcome: out.outcome }).toEqual({
        label,
        outcome:
          mode === "bot"
            ? "502 messaging_send_failed"
            : "fail 502 messaging_send_failed",
      });
      expect({ label, posts: t.h.posts.length }).toEqual({ label, posts: 1 });
      errors.set(label, out.error);
    }
    return errors;
  }

  for (const mode of ["bot", "ask"] as const)
    it(`${mode === "bot" ? "a reply" : "a Send"}: a locked thread, an archived one the bot may not reopen, and a missing permission each get their own text; another code keeps the text of its reason`, async () => {
      const e = await errorsOf(mode);
      const plain = [e.get("forbidden"), e.get("rejected")];
      for (const label of [
        "locked",
        "archived",
        "missing access",
        "missing permissions",
      ]) {
        expect({ label, error: e.get(label) }).toEqual({
          label,
          error: expect.any(String),
        });
        expect({ label, plain: plain.includes(e.get(label)) }).toEqual({
          label,
          plain: false,
        });
      }
      expect(e.get("locked")).not.toBe(e.get("archived"));
      expect(e.get("locked")).not.toBe(e.get("missing permissions"));
      expect(e.get("archived")).not.toBe(e.get("missing permissions"));
      expect(e.get("rejected, another code")).toBe(e.get("rejected"));
    });
});
