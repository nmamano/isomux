// What GET /api/messages/sources says of a member's apps, their agents and
// what got lost (task eea114cc). The apps, the log and the agents are plain
// answers here; the route is in server/test-support/message-log-office.test.ts.

import { describe, expect, it } from "bun:test";
import { MESSAGES_LOST_MS, type AgentStuck } from "../../shared/message-log.ts";
import type {
  DiscordBot,
  DiscordGuildSeen,
  DiscordRoute,
} from "../../shared/discord.ts";
import type { TelegramBot, TelegramRoute } from "../../shared/telegram.ts";
import type { WhatsAppRoute, WhatsAppStatus } from "../../shared/whatsapp.ts";
import type { AppSourceState, MessageLogSummary } from "./message-log.ts";
import { APP_LATE_GRACE_MS, messageSources } from "./sources.ts";

const U = "u-mia";
const NOW = 1_800_000_000_000;
const GUILD = "1200000000000000001";
const CAT = "1300000000000000001";
const GENERAL = "1300000000000000002";
const HELP = "1300000000000000003";
const LOOSE = "1300000000000000004";

const NOTHING: MessageLogSummary = {
  lastAt: {},
  waiting: {},
  lost: { refused: 0, unreadable: 0 },
};

function harness() {
  const h = {
    paused: false,
    summary: NOTHING,
    asked: [] as { sources: readonly string[]; since: number }[],
    stuck: {} as Record<string, AgentStuck>,
    whatsapp: { state: "unlinked" } as WhatsAppStatus,
    waRoutes: [] as WhatsAppRoute[],
    waChats: [] as string[],
    waLast: undefined as number | undefined,
    bots: [] as DiscordBot[],
    dcRoutes: [] as DiscordRoute[],
    guilds: {} as Record<string, DiscordGuildSeen[]>,
    dcLast: {} as Record<string, number>,
    telegram: null as TelegramBot | null,
    tgRoutes: [] as TelegramRoute[],
    tgChats: [] as { chat: string; lastAt: number }[],
    apps: [] as { name: string; createdAt: number }[],
    reported: [] as AppSourceState[],
    appChats: {} as Record<string, { name: string; agentId?: string }[]>,
    services: {} as Record<string, "stopped" | "down">,
    officeStartedAt: 0,
  };
  const only = <T>(userId: string, value: T): T => {
    if (userId !== U) throw new Error(`read of ${userId}`);
    return value;
  };
  const read = () =>
    messageSources(
      {
        now: () => NOW,
        paused: (id) => only(id, h.paused),
        log: {
          summary: (id, sources, since) => {
            h.asked.push({ sources: [...sources], since });
            return only(id, h.summary);
          },
          appSources: (id) => only(id, h.reported),
          appChats: (id, source) => only(id, h.appChats[source] ?? []),
        },
        cannotRun: (agentId) => h.stuck[agentId] ?? null,
        whatsapp: {
          status: (id) => only(id, h.whatsapp),
          routes: (id) => only(id, h.waRoutes),
          chatsSeen: (id) =>
            only(
              id,
              h.waChats.map((chat) => ({ chat, name: chat, group: false })),
            ),
          lastMessageAt: (id) => only(id, h.waLast),
        },
        discord: {
          bots: (id) => only(id, h.bots),
          routes: (id) => only(id, h.dcRoutes),
          guilds: (id, botId) => only(id, h.guilds[botId] ?? null),
          lastMessageAt: (id, botId) => only(id, h.dcLast[botId]),
        },
        telegram: {
          bot: (id) => only(id, h.telegram),
          routes: (id) => only(id, h.tgRoutes),
          chatsSeen: (id) =>
            only(
              id,
              h.tgChats.map((c) => ({ ...c, type: "group", title: c.chat })),
            ),
        },
        apps: {
          owned: (id) => only(id, h.apps),
          services: (names) =>
            new Map(
              Object.entries(h.services).filter(([n]) => names.includes(n)),
            ),
          officeStartedAt: h.officeStartedAt,
        },
      },
      U,
    );
  return { h, read };
}

const linked = (over: object = {}): WhatsAppStatus => ({
  state: "linked",
  phone: "447700900111",
  linkedAt: 1,
  connected: true,
  ...over,
});
const waRoute = (chat: string, over: Partial<WhatsAppRoute> = {}) =>
  ({
    id: `r_${chat}`,
    chat,
    group: false,
    name: chat,
    agentId: "agent-a",
    createdAt: 1,
    ...over,
  }) satisfies WhatsAppRoute;
const bot = (id: string): DiscordBot => ({
  id,
  name: "Bot",
  addedAt: 1,
  status: { state: "connected" },
});
const dcRoute = (
  scope: DiscordRoute["scope"],
  targetId: string,
  over: Partial<DiscordRoute> = {},
): DiscordRoute => ({
  id: `d_${targetId}`,
  botId: "9",
  guildId: GUILD,
  scope,
  targetId,
  name: targetId,
  agentId: "agent-a",
  trigger: "all",
  replyMode: "read",
  createdAt: 1,
  ...over,
});
const tgRoute = (chat: string, over: Partial<TelegramRoute> = {}) =>
  ({
    id: `t_${chat}`,
    chat,
    name: chat,
    agentId: "agent-a",
    createdAt: 1,
    replyMode: "read",
    ...over,
  }) satisfies TelegramRoute;
const tgBot = (): TelegramBot => ({
  id: "555",
  username: "office_bot",
  name: "Office",
  addedAt: 1,
  status: { state: "connected" },
});

describe("the member's message sources", () => {
  it("one for each app that is connected, also while it is down; none for an app that is not", () => {
    const { h, read } = harness();
    expect(read()).toEqual({
      paused: false,
      sources: [],
      agents: [],
      lost: { refused: 0, unreadable: 0 },
    });
    h.whatsapp = {
      state: "dead",
      reason: "crash_loop",
      phone: "447700900111",
      since: 5,
    };
    h.bots = [bot("9"), { ...bot("8"), status: { state: "connecting" } }];
    h.telegram = { ...tgBot(), status: { state: "dead", reason: "conflict" } };
    h.paused = true;
    const got = read();
    expect([got.paused, got.sources.map((s) => s.id).sort()]).toEqual([
      true,
      ["discord:8", "discord:9", "telegram:555", "whatsapp"],
    ]);
    for (const none of [
      { state: "unlinked" },
      { state: "linking", method: "qr" },
    ] as WhatsAppStatus[]) {
      h.whatsapp = none;
      expect([
        none,
        read()
          .sources.map((s) => s.id)
          .sort(),
      ]).toEqual([none, ["discord:8", "discord:9", "telegram:555"]]);
    }
  });

  it("the last message is the newest that the log or the app knows, whichever it is, and absent when neither does", () => {
    const { h, read } = harness();
    h.whatsapp = linked();
    h.bots = [bot("9"), bot("8")];
    h.telegram = tgBot();
    const lastAt = () =>
      Object.fromEntries(
        read()
          .sources.filter((s) => "lastAt" in s)
          .map((s) => [s.id, s.lastAt]),
      );
    expect(lastAt()).toEqual({});
    h.waLast = 700;
    h.dcLast = { "9": 500 };
    h.tgChats = [
      { chat: "1", lastAt: 300 },
      { chat: "2", lastAt: 900 },
    ];
    expect(lastAt()).toEqual({
      whatsapp: 700,
      "discord:9": 500,
      "telegram:555": 900,
    });
    h.summary = {
      ...NOTHING,
      lastAt: {
        whatsapp: 600,
        "discord:9": 800,
        "discord:8": 100,
        "telegram:555": 901,
      },
    };
    expect(lastAt()).toEqual({
      whatsapp: 700,
      "discord:9": 800,
      "discord:8": 100,
      "telegram:555": 901,
    });
  });

  it("the other chats are those with no route at all: a chat whose route is dead is on the page as that route", () => {
    const { h, read } = harness();
    const others = () =>
      Object.fromEntries(read().sources.map((s) => [s.id, s.others]));
    h.whatsapp = linked();
    h.waChats = ["mom", "dad", "work"];
    h.waRoutes = [
      waRoute("mom"),
      waRoute("dad", { dead: "agent_gone" }),
      // Routed by number, and not seen since the link.
      waRoute("unseen"),
    ];
    h.telegram = tgBot();
    h.tgChats = [
      { chat: "1", lastAt: 1 },
      { chat: "2", lastAt: 2 },
    ];
    h.tgRoutes = [tgRoute("2")];
    expect(others()).toEqual({ whatsapp: 1, "telegram:555": 1 });
    h.waChats = [];
    expect(others()).toEqual({ whatsapp: 0, "telegram:555": 1 });
  });

  it("on Discord, those are the text and forum channels that no channel, category or server route of that bot covers; absent while no server list came", () => {
    const { h, read } = harness();
    const of9 = () => read().sources.find((s) => s.id === "discord:9");
    h.bots = [bot("9"), bot("8")];
    expect(of9()).toEqual({ id: "discord:9" });
    const other = "1200000000000000002";
    h.guilds["9"] = [
      {
        id: GUILD,
        name: "Isomux",
        channels: [
          { id: CAT, name: "Talk", kind: "category", parentId: null },
          { id: GENERAL, name: "general", kind: "text", parentId: CAT },
          { id: HELP, name: "help", kind: "forum", parentId: CAT },
          { id: LOOSE, name: "random", kind: "text", parentId: null },
        ],
      },
      {
        id: other,
        name: "Other",
        channels: [{ id: "77", name: "hall", kind: "text", parentId: null }],
      },
    ];
    for (const [routes, want] of [
      [[], 4],
      [[dcRoute("channel", GENERAL)], 3],
      [[dcRoute("category", CAT)], 2],
      [[dcRoute("category", CAT), dcRoute("channel", GENERAL)], 2],
      [[dcRoute("server", GUILD)], 1],
      [[dcRoute("server", GUILD, { dead: "agent_gone" })], 1],
      [[dcRoute("server", GUILD, { botId: "8" })], 4],
    ] as [DiscordRoute[], number][]) {
      h.dcRoutes = routes;
      const names = routes.map((r) => [r.scope, r.botId]);
      expect([names, of9()?.others]).toEqual([names, want]);
    }
  });

  it("an agent of a live route that cannot run, once, with what waits for it; one that failed only while a message waits; none of a dead route", () => {
    const { h, read } = harness();
    h.whatsapp = linked();
    h.telegram = tgBot();
    h.waRoutes = [
      waRoute("1", { agentId: "limited" }),
      waRoute("2", { agentId: "limited" }),
      waRoute("3", { agentId: "fine" }),
      waRoute("4", { agentId: "failed-idle" }),
      waRoute("5", { agentId: "failed-waits" }),
      waRoute("6", { agentId: "unrouted", dead: "agent_not_yours" }),
    ];
    h.tgRoutes = [
      tgRoute("1", { agentId: "limited" }),
      tgRoute("2", { agentId: "out" }),
    ];
    h.stuck = {
      limited: { reason: "usage_limit", until: NOW + 5 },
      out: { reason: "signed_out" },
      "failed-idle": { reason: "agent_error" },
      "failed-waits": { reason: "agent_error" },
      unrouted: { reason: "stopped" },
      "no route": { reason: "stopped" },
    };
    h.summary = {
      ...NOTHING,
      waiting: { limited: 3, fine: 2, "failed-waits": 1, unrouted: 4 },
    };
    expect(
      read().agents.sort((a, b) => a.agentId.localeCompare(b.agentId)),
    ).toEqual([
      { agentId: "failed-waits", reason: "agent_error", waiting: 1 },
      { agentId: "limited", reason: "usage_limit", until: NOW + 5, waiting: 3 },
      { agentId: "out", reason: "signed_out", waiting: 0 },
    ]);
  });

  it("asks the log about its own sources and the last day, and passes on what got lost", () => {
    const { h, read } = harness();
    h.whatsapp = linked();
    h.bots = [bot("9")];
    h.summary = { ...NOTHING, lost: { refused: 2, unreadable: 1 } };
    expect(read().lost).toEqual({ refused: 2, unreadable: 1 });
    expect(h.asked).toHaveLength(1);
    expect([[...h.asked[0].sources].sort(), h.asked[0].since]).toEqual([
      ["discord:9", "whatsapp"],
      NOW - MESSAGES_LOST_MS,
    ]);
  });
});

describe("the member's apps that report their messages", () => {
  const MAIL = "app:mail:5";
  const at = NOW - 10_000;
  const appOf = (got: ReturnType<ReturnType<typeof harness>["read"]>) =>
    got.sources.map((s) => s.app);

  it("one for each live registration that reported, by the app's own words, with the chats and the newest message; none for an app that never did, nor for a report that no live app of the member made", () => {
    const { h, read } = harness();
    h.apps = [
      { name: "mail", createdAt: 5 },
      { name: "quiet", createdAt: 6 },
      // Registered again: the report below is the earlier one's.
      { name: "feed", createdAt: 8 },
    ];
    h.reported = [
      { source: MAIL, problem: "signed out", reportedAt: at },
      { source: "app:feed:7", reportedAt: at },
      { source: "app:gone:1", reportedAt: at },
    ];
    h.appChats = { [MAIL]: [{ name: "Orders", agentId: "a" }, { name: "Me" }] };
    h.summary = { ...NOTHING, lastAt: { [MAIL]: 700 } };
    expect(read().sources).toStrictEqual([
      {
        id: MAIL,
        lastAt: 700,
        app: {
          name: "mail",
          problem: "signed out",
          reportedAt: at,
          chats: [{ name: "Orders", agentId: "a" }, { name: "Me" }],
        },
      },
    ]);
    expect(h.asked.at(-1)?.sources).toEqual([MAIL]);
  });

  it("late from its promise on, with a minute more; the office's own start counts, for no report comes in while it is down; never late with no promise", () => {
    const { h, read } = harness();
    h.apps = [{ name: "mail", createdAt: 5 }];
    h.reported = [{ source: MAIL, everySeconds: 300, reportedAt: at }];
    const lateAt = () => appOf(read())[0]?.lateAt;
    expect(lateAt()).toBe(at + 300_000 + APP_LATE_GRACE_MS);
    h.officeStartedAt = at + 5_000;
    expect(lateAt()).toBe(at + 305_000 + APP_LATE_GRACE_MS);
    h.reported = [{ source: MAIL, reportedAt: at }];
    expect(lateAt()).toBeUndefined();
  });

  it("says that its service is stopped or down, and nothing while it runs or the office cannot tell", () => {
    const { h, read } = harness();
    h.apps = ["one", "two", "three"].map((name) => ({ name, createdAt: 1 }));
    h.reported = h.apps.map((a) => ({
      source: `app:${a.name}:1`,
      reportedAt: at,
    }));
    h.services = { one: "stopped", two: "down" };
    expect(
      appOf(read())
        .map((a) => [a?.name, a && "service" in a, a?.service])
        .sort(),
    ).toEqual([
      ["one", true, "stopped"],
      ["three", false, undefined],
      ["two", true, "down"],
    ]);
  });

  it("the agents of its chats that cannot run are told as those of a route, once", () => {
    const { h, read } = harness();
    h.telegram = tgBot();
    h.tgRoutes = [tgRoute("1", { agentId: "both" })];
    h.apps = [{ name: "mail", createdAt: 5 }];
    h.reported = [{ source: MAIL, reportedAt: at }];
    h.appChats = {
      [MAIL]: [
        { name: "A", agentId: "both" },
        { name: "B", agentId: "app-only" },
        { name: "C", agentId: "fine" },
        { name: "D" },
      ],
    };
    h.stuck = {
      both: { reason: "stopped" },
      "app-only": { reason: "signed_out" },
    };
    h.summary = { ...NOTHING, waiting: { "app-only": 2 } };
    expect(
      read().agents.sort((a, b) => a.agentId.localeCompare(b.agentId)),
    ).toEqual([
      { agentId: "app-only", reason: "signed_out", waiting: 2 },
      { agentId: "both", reason: "stopped", waiting: 0 },
    ]);
  });
});
