// GET /api/messages/sources: the sources of one member, their agents that
// cannot run, and what got lost lately. Reads only.

import {
  MESSAGES_LOST_MS,
  type AgentStuck,
  type MessageSourcesResult,
} from "../../shared/message-log.ts";
import {
  DISCORD_APP,
  type DiscordBot,
  type DiscordGuildSeen,
  type DiscordRoute,
} from "../../shared/discord.ts";
import {
  GMAIL_APP,
  type GmailRoute,
  type GmailStatus,
} from "../../shared/gmail.ts";
import {
  TELEGRAM_APP,
  type TelegramBot,
  type TelegramChatSeen,
  type TelegramRoute,
} from "../../shared/telegram.ts";
import {
  WHATSAPP_APP,
  type WhatsAppChatSeen,
  type WhatsAppRoute,
  type WhatsAppStatus,
} from "../../shared/whatsapp.ts";
import type { MessageLog } from "./message-log.ts";

export interface MessageSourcesDeps {
  now(): number;
  // Company sign-in paused this member, now.
  paused(userId: string): boolean;
  log: Pick<MessageLog, "summary">;
  // Why the agent cannot run now; null when it can, and for no such agent.
  cannotRun(agentId: string): AgentStuck | null;
  // lastMessageAt: the newest message the app gave, also of a chat with no
  // route; undefined when none is known.
  whatsapp: {
    status(userId: string): WhatsAppStatus;
    routes(userId: string): WhatsAppRoute[];
    chatsSeen(userId: string): WhatsAppChatSeen[];
    lastMessageAt(userId: string): number | undefined;
  };
  discord: {
    bots(userId: string): DiscordBot[];
    routes(userId: string): DiscordRoute[];
    guilds(userId: string, botId: string): DiscordGuildSeen[] | null;
    lastMessageAt(userId: string, botId: string): number | undefined;
  };
  telegram: {
    bot(userId: string): TelegramBot | null;
    routes(userId: string): TelegramRoute[];
    chatsSeen(userId: string): TelegramChatSeen[];
  };
  // With no count of chats: GmailStatus.others counts the emails with no
  // route.
  gmail: {
    status(userId: string): GmailStatus | null;
    routes(userId: string): GmailRoute[];
  };
}

// The chats of the app that no route of the member has, live or dead.
const withoutRoute = (
  chats: readonly { chat: string }[],
  routes: readonly { chat: string }[],
): number => {
  const routed = new Set(routes.map((r) => r.chat));
  return chats.filter((c) => !routed.has(c.chat)).length;
};

// The text and forum channels of the bot's servers that no route covers.
function openChannels(
  guilds: readonly DiscordGuildSeen[],
  routes: readonly DiscordRoute[],
): number {
  const targets = new Set(routes.map((r) => r.targetId));
  return guilds
    .filter((guild) => !targets.has(guild.id))
    .flatMap((guild) => guild.channels)
    .filter(
      (c) =>
        c.kind !== "category" &&
        !targets.has(c.id) &&
        !(c.parentId !== null && targets.has(c.parentId)),
    ).length;
}

// The newest of the times that are known.
const newest = (times: (number | undefined)[]): number | undefined => {
  const known = times.filter((t) => t !== undefined);
  return known.length > 0 ? Math.max(...known) : undefined;
};

export function messageSources(
  deps: MessageSourcesDeps,
  userId: string,
): MessageSourcesResult {
  // The connected apps, with what each one knows by itself.
  const found: { id: string; lastAt?: number; others?: number }[] = [];
  const routes: { agentId: string; dead?: unknown }[] = [];
  // The agents that another agent may pass an email to. They are news only
  // while a message waits for them.
  const passedTo = new Set<string>();

  const whatsapp = deps.whatsapp.status(userId).state;
  if (whatsapp === "linked" || whatsapp === "dead") {
    const rows = deps.whatsapp.routes(userId);
    routes.push(...rows);
    found.push({
      id: WHATSAPP_APP,
      lastAt: deps.whatsapp.lastMessageAt(userId),
      others: withoutRoute(deps.whatsapp.chatsSeen(userId), rows),
    });
  }

  const bots = deps.discord.bots(userId);
  const places = bots.length > 0 ? deps.discord.routes(userId) : [];
  for (const bot of bots) {
    const rows = places.filter((r) => r.botId === bot.id);
    routes.push(...rows);
    const guilds = deps.discord.guilds(userId, bot.id);
    found.push({
      id: `${DISCORD_APP}:${bot.id}`,
      lastAt: deps.discord.lastMessageAt(userId, bot.id),
      others: guilds ? openChannels(guilds, rows) : undefined,
    });
  }

  const telegram = deps.telegram.bot(userId);
  if (telegram) {
    const rows = deps.telegram.routes(userId);
    const chats = deps.telegram.chatsSeen(userId);
    routes.push(...rows);
    found.push({
      id: `${TELEGRAM_APP}:${telegram.id}`,
      lastAt: newest(chats.map((c) => c.lastAt)),
      others: withoutRoute(chats, rows),
    });
  }

  const gmail = deps.gmail.status(userId);
  if (gmail) {
    const rows = deps.gmail.routes(userId);
    routes.push(...rows);
    for (const route of rows)
      for (const agentId of route.passTo ?? []) passedTo.add(agentId);
    found.push({ id: GMAIL_APP, lastAt: gmail.lastEmailAt });
  }

  const summary = deps.log.summary(
    userId,
    found.map((s) => s.id),
    deps.now() - MESSAGES_LOST_MS,
  );
  const agentIds = new Set(routes.filter((r) => !r.dead).map((r) => r.agentId));
  return {
    paused: deps.paused(userId),
    sources: found.map(({ id, lastAt, others }) => {
      const at = newest([lastAt, summary.lastAt[id]]);
      return {
        id,
        ...(at === undefined ? {} : { lastAt: at }),
        ...(others === undefined ? {} : { others }),
      };
    }),
    agents: [...agentIds.union(passedTo)].flatMap((agentId) => {
      const stuck = deps.cannotRun(agentId);
      const waiting = summary.waiting[agentId] ?? 0;
      // An error ends with the agent's next message: it counts only while
      // messages wait for one.
      if (
        !stuck ||
        (waiting === 0 &&
          (stuck.reason === "agent_error" || !agentIds.has(agentId)))
      )
        return [];
      return [{ agentId, ...stuck, waiting }];
    }),
    lost: summary.lost,
  };
}
