// Telegram channel: a member connects a bot, and the office long-polls it
// (server/telegram/). Routes send a chat to an agent; an agent's reply goes
// back through the same chat. These are the wire shapes the Integrations card
// reads.
//
// Telegram is simpler than WhatsApp or Discord in one decisive way: the bot
// connection is a token, not a linked device or a gateway socket, and the
// transport is HTTPS long-polling. There is therefore no child process and no
// credential handshake to babysit; the supervisor keeps one poll loop alive.

import {
  normaliseWhatsAppPrefix,
  normaliseWhatsAppRouteName,
} from "./whatsapp.ts";

// Telegram's id among the messaging apps (shared/messaging.ts).
export const TELEGRAM_APP = "telegram";

// Why a bot is not connected. A code, never copy: the UI words it.
//   token_refused - Bot API said 401 (Telegram: "Unauthorized")
//   conflict      - another process long-polls this bot (Telegram: 409). Two
//                   pollers split one update stream, so this is fatal until
//                   the other one stops.
//   crash_loop    - the poll keeps failing; the loop keeps trying, and the
//                   bot comes back by itself.
export type TelegramBotReason = "token_refused" | "conflict" | "crash_loop";

// since: when the contact ended, epoch ms. Absent before the first contact in
// this run of the server.
export type TelegramBotStatus =
  | { state: "connecting"; since?: number }
  | { state: "connected" }
  | { state: "dead"; reason: TelegramBotReason; since?: number };

// A connected bot as the member sees it. The token never leaves the server.
export interface TelegramBot {
  // The bot's Telegram user id, as a string: ids exceed 2^31.
  id: string;
  username: string;
  name: string;
  addedAt: number;
  status: TelegramBotStatus;
}

export interface TelegramConnectReq {
  token: string;
}

// What an agent's reply on a route does, as on Discord (shared/discord.ts):
//   bot  - goes out at once as the bot
//   read - the agent cannot answer in Telegram (the default)
//   ask  - an Inbox draft the member sends or drops
export type TelegramReplyMode = "bot" | "read" | "ask";
export const TELEGRAM_DEFAULT_REPLY_MODE: TelegramReplyMode = "read";

// The most chats the bot has seen that the store keeps per member: a
// stranger who finds the bot can open many chats.
export const TELEGRAM_CHATS_SEEN_MAX = 50;

export const TELEGRAM_ROUTES_MAX = 50;
export const TELEGRAM_ROUTE_NAME_MAX = 60;
export const TELEGRAM_PREFIX_MAX = 40;

// A chat routed to an agent. `chat` is Telegram's chat id as a string: a
// private chat is the positive member id, a group or supergroup is negative
// (supergroups start with -100). Telegram never reissues an id, so a string
// is the whole identity.
export interface TelegramRoute {
  id: string;
  chat: string;
  // The chat title the member saw when they routed it, or the resolver's.
  name: string;
  agentId: string;
  createdAt: number;
  // Why the route no longer delivers (sender.route): its agent is gone, is
  // not the member's, is at Chat, or is in a room the member cannot access.
  // Set when a check finds it, and kept until an update passes the check.
  dead?: TelegramRouteProblem;
  // Prefix each agent reply with the route name.
  prefix?: string;
  replyMode: TelegramReplyMode;
}

// Why a route's agent cannot answer on it now. The same codes as a Discord
// route and a WhatsApp row.
export type TelegramRouteProblem =
  "agent_gone" | "agent_not_yours" | "agent_chat_only" | "agent_out_of_rooms";

export interface TelegramRouteCreateReq {
  chat: string;
  name: string;
  agentId: string;
  prefix?: string;
  // Absent: "read".
  replyMode?: TelegramReplyMode;
}

export interface TelegramRouteUpdateReq {
  name?: string;
  agentId?: string;
  prefix?: string;
  replyMode?: TelegramReplyMode;
}

// A chat the bot has seen, as GET /api/telegram/chats lists it.
export interface TelegramChatSeen {
  chat: string;
  // Telegram's type: private, group, supergroup or channel.
  type: string;
  title: string;
  lastAt: number;
}

// Telegram chat ids: the member's own id (all digits) or a group's (a leading
// minus, supergroups -100…). Anything else is not a chat id.
const CHAT_RE = /^-?[0-9]{1,20}$/;

export function isTelegramChatId(value: string): boolean {
  return CHAT_RE.test(value);
}

// A bot token is `<bot id>:<35 url-safe characters>`. Checking the shape
// before a network call keeps an obvious paste error out of the logs.
const TOKEN_RE = /^[0-9]{5,20}:[A-Za-z0-9_-]{30,50}$/;

export function isTelegramBotToken(value: string): boolean {
  return TOKEN_RE.test(value.trim());
}

export function normaliseTelegramPrefix(
  value: string | undefined,
): string | null {
  if (value === undefined) return null;
  return normaliseWhatsAppPrefix(value);
}

export function normaliseTelegramRouteName(value: string): string | null {
  return normaliseWhatsAppRouteName(value);
}
