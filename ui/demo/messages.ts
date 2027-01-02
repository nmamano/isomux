// The demo's messaging apps on the Messages page: the visitor's Gmail and
// WhatsApp, one Discord bot, one Telegram bot, and the log of what happened to each message.
// No app answers in the demo: nothing is sent, and no message comes.
import {
  discordInviteUrl,
  type DiscordBotListed,
  type DiscordGuildSeen,
  type DiscordRoute,
  type DiscordRouteCreateReq,
} from "../../shared/discord.ts";
import {
  MESSAGE_LOG_LIMIT_DEFAULT,
  MESSAGES_LOST_MS,
  PROBLEM_RESULTS,
  type MessageLogItem,
  type MessageLogPage,
  type MessageResult,
  type MessageSourcesResult,
} from "../../shared/message-log.ts";
import {
  GMAIL_APP,
  gmailMatchKey,
  type GmailLabel,
  type GmailRoute,
  type GmailRouteCreateReq,
  type GmailSetup,
  type GmailStatus,
} from "../../shared/gmail.ts";
import type {
  TelegramBot,
  TelegramChatSeen,
  TelegramRoute,
  TelegramRouteCreateReq,
} from "../../shared/telegram.ts";
import type {
  WhatsAppChatSeen,
  WhatsAppRoute,
  WhatsAppRouteCreateReq,
  WhatsAppStatus,
} from "../../shared/whatsapp.ts";
import { ApiError } from "../api.ts";
import { type DemoCall, NO_ROUTE, state, users } from "./state.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const start = Date.now();
const ago = (ms: number) => start - ms;
// The one-room embed has only that room's agents: no chat of the others.
const here = <T extends { agentId: string }>(list: readonly T[]) =>
  list.filter((r) => state.getAgent(r.agentId) !== undefined);

let gmail: GmailStatus | null = {
  address: "maya@example.com",
  connectedAt: ago(5 * DAY),
  keyType: "web",
  canSend: true,
  canDraft: true,
  status: { state: "connected" },
  lastCheckAt: ago(2 * MIN),
  lastEmailAt: ago(6 * MIN),
  others: 41,
};
const gmailLabels: GmailLabel[] = [
  { id: "Label_1", name: "Invoices" },
  { id: "Label_2", name: "School" },
  { id: "Label_3", name: "Travel" },
];
let gmailRoutes: GmailRoute[] = [
  {
    id: "g_demo0001",
    name: "Primary",
    agentId: "demo-assistant",
    match: { kind: "tab", tab: "primary" },
    createdAt: ago(5 * DAY),
  },
  {
    id: "g_demo0002",
    name: "School",
    agentId: "demo-trips",
    match: { kind: "sender", value: "riverside-school.example" },
    createdAt: ago(4 * DAY),
    replyMode: "ask",
  },
];

let whatsapp: WhatsAppStatus = {
  state: "linked",
  phone: "447700900123",
  linkedAt: ago(30 * DAY),
  connected: true,
};
const whatsappChats: WhatsAppChatSeen[] = [
  { chat: "447700900456@s.whatsapp.net", name: "Dana Whitlock", group: false },
  { chat: "120363000000000771@g.us", name: "Climbing group", group: true },
  { chat: "447700900789@s.whatsapp.net", name: "Leo Marsh", group: false },
  { chat: "120363000000000772@g.us", name: "Book club", group: true },
];
let whatsappRows: WhatsAppRoute[] = [
  {
    id: "r_demo0001",
    chat: "447700900456@s.whatsapp.net",
    group: false,
    name: "Dana, landlord",
    agentId: "demo-assistant",
    createdAt: ago(20 * DAY),
  },
  {
    id: "r_demo0002",
    chat: "120363000000000771@g.us",
    group: true,
    name: "Climbing group",
    agentId: "demo-trips",
    trigger: "mention",
    readOnly: true,
    createdAt: ago(8 * DAY),
  },
];

const BOT = "1100000000000000777";
const GUILD = "1200000000000000777";
let discordBots: DiscordBotListed[] = [
  {
    id: BOT,
    name: "AntiFeed Bot",
    addedAt: ago(14 * DAY),
    status: { state: "connected" },
    inviteUrl: discordInviteUrl(BOT),
  },
];
const guilds: DiscordGuildSeen[] = [
  {
    id: GUILD,
    name: "AntiFeed Community",
    channels: [
      {
        id: "1300000000000000771",
        name: "Support",
        kind: "category",
        parentId: null,
      },
      {
        id: "1300000000000000772",
        name: "help",
        kind: "text",
        parentId: "1300000000000000771",
      },
      {
        id: "1300000000000000773",
        name: "bug-reports",
        kind: "text",
        parentId: "1300000000000000771",
      },
      {
        id: "1300000000000000774",
        name: "general",
        kind: "text",
        parentId: null,
      },
      {
        id: "1300000000000000775",
        name: "feature-requests",
        kind: "forum",
        parentId: null,
      },
    ],
  },
];
let discordRoutes: DiscordRoute[] = [
  {
    id: "d_demo0001",
    botId: BOT,
    guildId: GUILD,
    scope: "channel",
    targetId: "1300000000000000772",
    name: "help",
    agentId: "demo-support",
    trigger: "all",
    replyMode: "bot",
    createdAt: ago(9 * DAY),
  },
  {
    id: "d_demo0002",
    botId: BOT,
    guildId: GUILD,
    scope: "channel",
    targetId: "1300000000000000773",
    name: "Bug reports",
    agentId: "demo-dev-curator",
    trigger: "mention",
    replyMode: "ask",
    createdAt: ago(7 * DAY),
  },
];

let telegramBot: TelegramBot | null = {
  id: "7000000777",
  username: "antifeed_office_bot",
  name: "AntiFeed Bot",
  addedAt: ago(10 * DAY),
  status: { state: "connected" },
};
const telegramChats: TelegramChatSeen[] = [
  {
    chat: "-1001000000777",
    type: "supergroup",
    title: "AntiFeed Beta Testers",
    lastAt: ago(2 * HOUR),
  },
  {
    chat: "700000123",
    type: "private",
    title: "Sam Rivera",
    lastAt: ago(26 * HOUR),
  },
];
let telegramRoutes: TelegramRoute[] = [
  {
    id: "t_demo0001",
    chat: "-1001000000777",
    name: "Beta testers",
    agentId: "demo-dev-curator",
    replyMode: "ask",
    createdAt: ago(6 * DAY),
  },
];

const readersOfRooms = (): GmailSetup["rooms"] =>
  Object.fromEntries(
    state.rooms.map((room) => [
      room.id,
      [...users.values()]
        .filter(
          (u) =>
            room.type === "lobby" ||
            u.role === "owner" ||
            u.allowedRooms.includes(room.id),
        )
        .map((u) => u.id),
    ]),
  );

// How many rows each app starts with: the page holds that many while it loads.
export const demoMessagesLayout = () => ({
  gmail: {
    mailbox: gmail !== null,
    rows: here(gmailRoutes).length,
    others: !!gmail?.others,
  },
  whatsapp: here(whatsappRows).length,
  discord: { bots: discordBots.length, rows: here(discordRoutes).length },
  telegram: { bot: telegramBot !== null, rows: here(telegramRoutes).length },
  attention: {
    attention: lostNow().unreadable > 0 ? 1 : 0,
    lost: lostNow().unreadable > 0,
  },
});

// The chats of the log, by route id: the name and the agent when the message
// came.
const CHATS = {
  g_demo0001: [GMAIL_APP, "Primary", "demo-assistant", "Assistant"],
  g_demo0002: [GMAIL_APP, "School", "demo-trips", "Trips"],
  r_demo0001: ["whatsapp", "Dana, landlord", "demo-assistant", "Assistant"],
  r_demo0002: ["whatsapp", "Climbing group", "demo-trips", "Trips"],
  d_demo0001: [`discord:${BOT}`, "help", "demo-support", "Support"],
  d_demo0002: [
    `discord:${BOT}`,
    "Bug reports",
    "demo-dev-curator",
    "Dev Curator",
  ],
  t_demo0001: [
    "telegram:7000000777",
    "Beta testers",
    "demo-dev-curator",
    "Dev Curator",
  ],
} as const;
const row = (
  minutes: number,
  routeId: keyof typeof CHATS,
  rest: Pick<MessageLogItem, "result" | "reason" | "answer">,
): Omit<MessageLogItem, "id"> => {
  const [source, chat, agentId, agentName] = CHATS[routeId];
  return {
    source,
    app: source.split(":")[0],
    chat,
    routeId,
    at: ago(minutes * MIN),
    messageId: String(minutes),
    agentId,
    agentName,
    ...rest,
  };
};
const email = (
  minutes: number,
  routeId: "g_demo0001" | "g_demo0002",
  sender: string,
  subject: string,
) => ({
  ...row(minutes, routeId, { result: "delivered" }),
  sender,
  subject,
  url: "https://mail.google.com/",
});
const log: MessageLogItem[] = [
  email(
    6,
    "g_demo0001",
    "Northside Dental <hello@northside-dental.example>",
    "Your appointment is confirmed",
  ),
  row(9, "d_demo0001", { result: "delivered", answer: "sent" }),
  row(26, "r_demo0001", { result: "delivered", answer: "approved" }),
  email(
    38,
    "g_demo0002",
    "Riverside School <office@riverside-school.example>",
    "Trip on Friday: form to sign",
  ),
  row(41, "d_demo0002", { result: "delivered" }),
  row(58, "r_demo0002", { result: "context" }),
  row(63, "r_demo0002", { result: "delivered" }),
  email(72, "g_demo0001", "Priya Nair <priya@example.com>", "Your invoice"),
  {
    ...email(
      96,
      "g_demo0001",
      "Skyline Air <bookings@skyline-air.example>",
      "Your flight times have changed",
    ),
    agentId: "demo-trips",
    agentName: "Trips",
    passedBy: "Assistant",
  },
  email(
    96,
    "g_demo0001",
    "Skyline Air <bookings@skyline-air.example>",
    "Your flight times have changed",
  ),
  row(121, "t_demo0001", { result: "delivered", answer: "approved" }),
  row(186, "d_demo0002", { result: "skipped", reason: "no_mention" }),
  row(247, "d_demo0001", { result: "delivered", answer: "sent" }),
  row(312, "r_demo0001", { result: "unreadable", reason: "view_once" }),
  row(455, "d_demo0001", { result: "delivered", answer: "sent" }),
  row(690, "t_demo0001", { result: "delivered" }),
  row(1130, "r_demo0002", { result: "skipped", reason: "no_mention" }),
  row(1520, "d_demo0002", { result: "delivered", answer: "approved" }),
  row(1610, "d_demo0001", { result: "delivered", answer: "sent" }),
  row(1985, "r_demo0001", { result: "delivered" }),
].map((item, i, all) => ({ id: all.length - i, ...item }));

const PROBLEMS: readonly MessageResult[] = PROBLEM_RESULTS;

function lostNow() {
  const recent = here(log).filter((r) => r.at >= Date.now() - MESSAGES_LOST_MS);
  const count = (result: MessageResult) =>
    recent.filter((r) => r.result === result).length;
  return { refused: count("refused"), unreadable: count("unreadable") };
}

function sources(): MessageSourcesResult {
  const newest = (id: string) => log.find((r) => r.source === id)?.at;
  const free = <T extends { chat: string }>(
    chats: T[],
    routes: { chat: string }[],
  ) => chats.filter((c) => !routes.some((r) => r.chat === c.chat)).length;
  const places = guilds
    .flatMap((g) => g.channels)
    .filter((c) => c.kind !== "category");
  return {
    paused: false,
    sources: [
      ...(gmail ? [{ id: GMAIL_APP, lastAt: newest(GMAIL_APP) }] : []),
      ...(whatsapp.state === "linked"
        ? [
            {
              id: "whatsapp",
              lastAt: newest("whatsapp"),
              others: free(whatsappChats, whatsappRows),
            },
          ]
        : []),
      ...discordBots.map((b) => ({
        id: `discord:${b.id}`,
        lastAt: newest(`discord:${b.id}`),
        others: places.filter(
          (c) => !discordRoutes.some((r) => r.targetId === c.id),
        ).length,
      })),
      ...(telegramBot
        ? [
            {
              id: `telegram:${telegramBot.id}`,
              lastAt: newest(`telegram:${telegramBot.id}`),
              others: free(telegramChats, telegramRoutes),
            },
          ]
        : []),
    ],
    agents: [],
    lost: lostNow(),
  };
}

function logPage(path: string): MessageLogPage {
  const q = new URL(path, "http://demo").searchParams;
  const source = q.get("source");
  const before = q.get("before");
  const limit = Number(q.get("limit") ?? MESSAGE_LOG_LIMIT_DEFAULT);
  const rows = here(log).filter(
    (r) =>
      (q.get("problems") === null || PROBLEMS.includes(r.result)) &&
      (source === null || r.source === source) &&
      (before === null || r.id < Number(before)),
  );
  const items = rows.slice(0, limit);
  return {
    items,
    nextBefore: rows.length > limit ? String(items.at(-1)?.id) : null,
  };
}

const newId = (letter: string) =>
  `${letter}_demo${Math.random().toString(16).slice(2, 6)}`;

// A row or a route with an update applied: false and "" clear a field, and a
// right that is turned on turns the other one off.
function updated<T extends object>(
  current: T,
  req: Record<string, unknown>,
): T {
  const next = { ...current } as Record<string, unknown>;
  for (const [key, value] of Object.entries(req)) {
    if (value === false || value === "") delete next[key];
    else if (value !== undefined) next[key] = value;
  }
  if (req.readOnly === true) delete next.sendDirect;
  if (req.sendDirect === true) delete next.readOnly;
  return next as T;
}

// A change or a removal of one route of an app; NO_ROUTE for any other call.
function changeOf<T extends { id: string }>(
  call: DemoCall,
  app: string,
  list: T[],
  keep: (next: T[]) => void,
): unknown {
  const prefix = `/api/${app}/routes/`;
  if (!call.pathname.startsWith(prefix)) return NO_ROUTE;
  const id = decodeURIComponent(call.pathname.slice(prefix.length));
  const current = list.find((r) => r.id === id);
  if (call.method !== "PATCH" && call.method !== "DELETE") return NO_ROUTE;
  if (!current) throw new ApiError(404, "not_found", "no such route");
  if (call.method === "DELETE") {
    keep(list.filter((r) => r !== current));
    return undefined;
  }
  const next = updated(current, (call.body ?? {}) as Record<string, unknown>);
  keep(list.map((r) => (r === current ? next : r)));
  return next;
}

export function messageRoutes(call: DemoCall): unknown {
  const { method, pathname, path, route, body } = call;
  switch (route) {
    case "GET /api/messages/sources":
      return sources();
    case "GET /api/messages/log":
      return logPage(path);
    case "GET /api/gmail":
      return gmail;
    case "GET /api/gmail/setup": {
      const setup: GmailSetup = {
        redirectUri: "https://office.example.com/api/gmail/callback",
        rooms: readersOfRooms(),
      };
      return setup;
    }
    case "GET /api/gmail/labels":
      return [...gmailLabels];
    case "GET /api/gmail/routes":
      return here(gmailRoutes);
    // Google cannot send a browser back to the demo.
    case "POST /api/gmail/sign-in":
      throw new ApiError(409, "gmail_demo", "no Google in the demo");
    case "DELETE /api/gmail":
      gmail = null;
      gmailRoutes = [];
      return undefined;
    case "POST /api/gmail/routes": {
      const req = body as GmailRouteCreateReq;
      const key = gmailMatchKey(req.match);
      if (gmailRoutes.some((r) => gmailMatchKey(r.match) === key))
        throw new ApiError(409, "gmail_busy", "these emails have a route");
      const next = { ...req, id: newId("g"), createdAt: Date.now() };
      gmailRoutes = [...gmailRoutes, next];
      return next;
    }
    case "GET /api/whatsapp":
      return whatsapp;
    // Linking starts and waits: no phone answers in the demo.
    case "POST /api/whatsapp/link":
      return (whatsapp = { state: "linking", method: "qr" });
    case "DELETE /api/whatsapp":
      whatsapp = { state: "unlinked" };
      whatsappRows = [];
      return undefined;
    case "GET /api/whatsapp/chats":
      return [...whatsappChats];
    case "GET /api/whatsapp/routes":
      return here(whatsappRows);
    case "POST /api/whatsapp/routes": {
      const req = body as WhatsAppRouteCreateReq;
      const chat = "chat" in req ? req.chat : `${req.phone}@s.whatsapp.net`;
      const group = chat.endsWith("@g.us");
      const { name, agentId, sendDirect, readOnly, prefix, ownMessages } = req;
      const next = updated<WhatsAppRoute>(
        {
          id: newId("r"),
          chat,
          group,
          name,
          agentId,
          ...(group
            ? { trigger: ("trigger" in req && req.trigger) || "mention" }
            : {}),
          createdAt: Date.now(),
        },
        { sendDirect, readOnly, prefix, ownMessages },
      );
      whatsappRows = [...whatsappRows, next];
      return next;
    }
    case "GET /api/discord":
      return [...discordBots];
    case "GET /api/discord/routes":
      return here(discordRoutes);
    case `GET /api/discord/bots/${BOT}/guilds`:
      return guilds;
    // Discord and Telegram cannot check a token from the demo.
    case "POST /api/discord/bots":
      throw new ApiError(400, "check_failed", "no Discord in the demo");
    case `DELETE /api/discord/bots/${BOT}`:
      discordBots = [];
      discordRoutes = [];
      return undefined;
    case "POST /api/discord/routes": {
      const { prefix, includeBots, react, ...req } =
        body as DiscordRouteCreateReq;
      const next = updated<DiscordRoute>(
        {
          ...req,
          id: newId("d"),
          trigger: req.trigger ?? "mention",
          replyMode: req.replyMode ?? "read",
          createdAt: Date.now(),
        },
        { prefix, includeBots, react },
      );
      discordRoutes = [...discordRoutes, next];
      return next;
    }
    case "GET /api/telegram":
      return telegramBot;
    case "GET /api/telegram/chats":
      return [...telegramChats];
    case "GET /api/telegram/routes":
      return here(telegramRoutes);
    case "POST /api/telegram":
      throw new ApiError(
        400,
        "telegram_check_failed",
        "no Telegram in the demo",
      );
    case "DELETE /api/telegram":
      telegramBot = null;
      telegramRoutes = [];
      return undefined;
    case "POST /api/telegram/routes": {
      const { prefix, ...req } = body as TelegramRouteCreateReq;
      const next = updated<TelegramRoute>(
        {
          ...req,
          id: newId("t"),
          replyMode: req.replyMode ?? "read",
          createdAt: Date.now(),
        },
        { prefix },
      );
      telegramRoutes = [...telegramRoutes, next];
      return next;
    }
  }
  if (method === "GET" || !pathname.includes("/routes/")) return NO_ROUTE;
  for (const apply of [
    () => changeOf(call, "gmail", gmailRoutes, (n) => (gmailRoutes = n)),
    () => changeOf(call, "whatsapp", whatsappRows, (n) => (whatsappRows = n)),
    () => changeOf(call, "discord", discordRoutes, (n) => (discordRoutes = n)),
    () =>
      changeOf(call, "telegram", telegramRoutes, (n) => (telegramRoutes = n)),
  ]) {
    const answer = apply();
    if (answer !== NO_ROUTE) return answer;
  }
  return NO_ROUTE;
}
