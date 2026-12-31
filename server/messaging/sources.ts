// GET /api/messages/sources: the sources of one member, their agents that
// cannot run, and what got lost lately. Reads only.

import {
  MESSAGES_LOST_MS,
  appSourceId,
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
  log: Pick<MessageLog, "summary" | "appSources" | "appChats">;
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
  apps: {
    // The registrations that the member owns now, without the archived ones.
    owned(userId: string): { name: string; createdAt: number }[];
    // AppSource.service of each app that has one, by name.
    services(names: readonly string[]): Map<string, "stopped" | "down">;
    // An app that promised to report cannot have been late before.
    officeStartedAt: number;
  };
}

// An app is late this long after the report that it promised.
export const APP_LATE_GRACE_MS = 60_000;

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
  // The connected apps, with what each one knows by itself, and the member's
  // own apps that report.
  const found: MessageSourcesResult["sources"] = [];
  const routes: { agentId: string; dead?: unknown }[] = [];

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

  const reports = new Map(
    deps.log.appSources(userId).map((s) => [s.source, s]),
  );
  const apps =
    reports.size === 0
      ? []
      : deps.apps.owned(userId).flatMap((app) => {
          const report = reports.get(appSourceId(app));
          return report ? [{ name: app.name, report }] : [];
        });
  const services =
    apps.length === 0
      ? new Map<string, "stopped" | "down">()
      : deps.apps.services(apps.map((a) => a.name));
  for (const { name, report } of apps) {
    const { source: id, problem, everySeconds, reportedAt } = report;
    const service = services.get(name);
    const chats = deps.log.appChats(userId, id);
    for (const { agentId } of chats) if (agentId) routes.push({ agentId });
    found.push({
      id,
      app: {
        name,
        ...(problem === undefined ? {} : { problem }),
        reportedAt,
        ...(everySeconds === undefined
          ? {}
          : {
              lateAt:
                Math.max(reportedAt, deps.apps.officeStartedAt) +
                everySeconds * 1000 +
                APP_LATE_GRACE_MS,
            }),
        ...(service === undefined ? {} : { service }),
        chats,
      },
    });
  }

  const summary = deps.log.summary(
    userId,
    found.map((s) => s.id),
    deps.now() - MESSAGES_LOST_MS,
  );
  const agentIds = new Set(routes.filter((r) => !r.dead).map((r) => r.agentId));
  return {
    paused: deps.paused(userId),
    sources: found.map(({ id, lastAt, others, app }) => {
      const at = newest([lastAt, summary.lastAt[id]]);
      return {
        id,
        ...(at === undefined ? {} : { lastAt: at }),
        ...(others === undefined ? {} : { others }),
        ...(app === undefined ? {} : { app }),
      };
    }),
    agents: [...agentIds].flatMap((agentId) => {
      const stuck = deps.cannotRun(agentId);
      const waiting = summary.waiting[agentId] ?? 0;
      // An error ends with the agent's next message: it counts only while
      // messages wait for one.
      if (!stuck || (stuck.reason === "agent_error" && waiting === 0))
        return [];
      return [{ agentId, ...stuck, waiting }];
    }),
    lost: summary.lost,
  };
}
