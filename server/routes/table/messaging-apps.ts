// WhatsApp, Telegram, Gmail and Discord.

import {
  MESSAGING_EDIT_PLAIN_TEXT_PARAMS,
  MESSAGING_REPLY_PLAIN_TEXT_PARAMS,
} from "../../../shared/plain-text-form.ts";
import { selectedTargets } from "../audit.ts";
import type {
  WhatsAppChatSeen,
  WhatsAppLinkReq,
  WhatsAppRoute,
  WhatsAppRouteCreateReq,
  WhatsAppRouteUpdateReq,
  WhatsAppStatus,
} from "../../../shared/whatsapp.ts";
import type {
  MessagingChangeAccepted,
  MessagingEditReq,
  MessagingPassOnAccepted,
  MessagingPassOnReq,
  MessagingReplyAccepted,
  MessagingReadResult,
  MessagingReplyReq,
  MessagingRoutesResult,
} from "../../../shared/messaging.ts";
import type {
  MessageLogPage,
  MessageSourcesResult,
} from "../../../shared/message-log.ts";
import type {
  DiscordBot,
  DiscordBotListed,
  DiscordConnectReq,
  DiscordGuildSeen,
  DiscordRoute,
  DiscordRouteCreateReq,
  DiscordRouteUpdateReq,
} from "../../../shared/discord.ts";
import type {
  TelegramBot,
  TelegramChatSeen,
  TelegramConnectReq,
  TelegramRoute,
  TelegramRouteCreateReq,
  TelegramRouteUpdateReq,
} from "../../../shared/telegram.ts";
import type {
  GmailFinishReq,
  GmailLabel,
  GmailRoute,
  GmailRouteCreateReq,
  GmailRouteListed,
  GmailRouteUpdateReq,
  GmailSignInReq,
  GmailSetup,
  GmailSignInRes,
  GmailStatus,
} from "../../../shared/gmail.ts";
import {
  type RouteDef,
  defineRoute,
  cap,
  member,
  agentSelf,
  type NoContent,
} from "../route-def.ts";

export const MESSAGING_APP_ROUTES: readonly RouteDef[] = [
  // The member's WhatsApp link (task d03a61d8): the caller's own, by cookie
  // only. user:self keeps agents and API tokens out, and no owner links a
  // member's phone. A status can carry the QR that links the WhatsApp.
  defineRoute<void, WhatsAppStatus>({
    opId: "whatsapp.status",
    method: "GET",
    path: "/api/whatsapp",
    auth: member(cap("user:self", "authenticated")),
    tokenArea: { area: "environment", level: "read" },
    emits: [],
  }),
  defineRoute<WhatsAppLinkReq, WhatsAppStatus>({
    opId: "whatsapp.link",
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "POST",
    path: "/api/whatsapp/link",
    auth: member(cap("user:self", "authenticated")),
    tokenArea: { area: "environment", level: "write" },
    emits: ["whatsapp_status"],
  }),
  defineRoute<void, NoContent>({
    opId: "whatsapp.unlink",
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "DELETE",
    path: "/api/whatsapp",
    auth: member(cap("user:self", "authenticated")),
    tokenArea: { area: "environment", level: "write" },
    emits: ["whatsapp_status"],
  }),
  // The member's WhatsApp contact rows and the chats their WhatsApp saw
  // since the link (slice 2). Same gate: the caller's own, by cookie only.
  defineRoute<void, WhatsAppChatSeen[]>({
    opId: "whatsapp.chats",
    method: "GET",
    path: "/api/whatsapp/chats",
    auth: member(cap("user:self", "authenticated")),
    tokenArea: { area: "environment", level: "read" },
    emits: [],
  }),
  defineRoute<void, WhatsAppRoute[]>({
    opId: "whatsappRoutes.list",
    method: "GET",
    path: "/api/whatsapp/routes",
    auth: member(cap("user:self", "authenticated")),
    tokenArea: { area: "environment", level: "read" },
    emits: [],
  }),
  defineRoute<WhatsAppRouteCreateReq, WhatsAppRoute>({
    opId: "whatsappRoutes.create",
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "POST",
    path: "/api/whatsapp/routes",
    auth: member(cap("user:self", "authenticated")),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  defineRoute<WhatsAppRouteUpdateReq, WhatsAppRoute>({
    opId: "whatsappRoutes.update",
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "PATCH",
    path: "/api/whatsapp/routes/:routeId",
    auth: member(cap("user:self", "authenticated")),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  // An agent replies to its route in a messaging app (WhatsApp, Discord,
  // Telegram):
  // by the route's setting, the member approves it in their Inbox, or it goes
  // out at once. Only the route's agent: any other agent gets 404.
  defineRoute<MessagingReplyReq, MessagingReplyAccepted>({
    opId: "messaging.reply",
    audit: {
      owner: "executor",
      targets: selectedTargets({ result: ["askId"] }),
    },
    method: "POST",
    path: "/api/messaging/routes/:routeId/messages",
    auth: agentSelf(cap("self:affordance", "agentTokenSender")),
    plainText: { params: MESSAGING_REPLY_PLAIN_TEXT_PARAMS },
    tokenArea: { area: "asks", level: "write" },
    emits: ["ask_upserted", "others_ask_upserted"],
  }),
  // An agent edits or deletes a message it posted on its Discord or Telegram
  // route: with the Send step, the member approves it first.
  defineRoute<MessagingEditReq, MessagingChangeAccepted>({
    opId: "messaging.edit",
    audit: {
      owner: "executor",
      targets: selectedTargets({ result: ["askId"] }),
    },
    method: "PATCH",
    path: "/api/messaging/routes/:routeId/messages/:messageId",
    auth: agentSelf(cap("self:affordance", "agentTokenSender")),
    plainText: { params: MESSAGING_EDIT_PLAIN_TEXT_PARAMS },
    tokenArea: { area: "asks", level: "write" },
    emits: ["ask_upserted", "others_ask_upserted"],
  }),
  defineRoute<void, MessagingChangeAccepted>({
    opId: "messaging.delete",
    audit: {
      owner: "executor",
      targets: selectedTargets({ result: ["askId"] }),
    },
    method: "DELETE",
    path: "/api/messaging/routes/:routeId/messages/:messageId",
    auth: agentSelf(cap("self:affordance", "agentTokenSender")),
    tokenArea: { area: "asks", level: "write" },
    emits: ["ask_upserted", "others_ask_upserted"],
  }),
  // The agent of a Gmail route passes an email on to an agent that the member
  // listed on it. Only the route's agent: any other agent gets 404.
  defineRoute<MessagingPassOnReq, MessagingPassOnAccepted>({
    opId: "messaging.passOn",
    audit: {
      owner: "executor",
      targets: selectedTargets({ body: ["agentId"] }),
    },
    method: "POST",
    path: "/api/messaging/routes/:routeId/pass-on",
    auth: agentSelf(cap("self:affordance", "agentTokenSender")),
    tokenArea: { area: "asks", level: "write" },
    emits: ["log_entry", "agent_updated"],
  }),
  // An agent lists its own live routes, in every messaging app.
  defineRoute<void, MessagingRoutesResult>({
    opId: "messaging.routes",
    method: "GET",
    path: "/api/messaging/routes",
    auth: agentSelf(cap("self:affordance", "agentTokenSender")),
    tokenArea: { area: "asks", level: "read" },
    emits: [],
  }),
  // What happened to each message of the caller's messaging apps, newest
  // first. The caller's own rows, by cookie only: no owner reads another
  // member's.
  defineRoute<void, MessageLogPage>({
    opId: "messages.log",
    method: "GET",
    path: "/api/messages/log",
    query: ["problems", "source", "before", "limit"],
    auth: member(cap("user:self", "authenticated")),
    tokenArea: { area: "environment", level: "read" },
    emits: [],
  }),
  // The caller's sources: the newest message and the chats with no agent of
  // each, the agents that cannot run, and what got lost in the last day.
  defineRoute<void, MessageSourcesResult>({
    opId: "messages.sources",
    method: "GET",
    path: "/api/messages/sources",
    auth: member(cap("user:self", "authenticated")),
    tokenArea: { area: "environment", level: "read" },
    emits: [],
  }),
  // The same for an agent: its own rows of the live routes that are its own
  // now, and all rows of its manager at Standard or above.
  defineRoute<void, MessageLogPage>({
    opId: "messaging.log",
    method: "GET",
    path: "/api/messaging/log",
    query: ["problems", "source", "before", "limit"],
    auth: agentSelf(cap("self:affordance", "agentTokenSender")),
    tokenArea: { area: "asks", level: "read" },
    emits: [],
  }),
  // An agent reads the last messages of its route's chat (WhatsApp only).
  // Only the route's agent: any other agent gets 404.
  defineRoute<void, MessagingReadResult>({
    opId: "messaging.read",
    method: "GET",
    path: "/api/messaging/routes/:routeId/messages",
    query: ["limit"],
    auth: agentSelf(cap("self:affordance", "agentTokenSender")),
    tokenArea: { area: "asks", level: "read" },
    emits: [],
  }),
  defineRoute<void, NoContent>({
    opId: "whatsappRoutes.delete",
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "DELETE",
    path: "/api/whatsapp/routes/:routeId",
    auth: member(cap("user:self", "authenticated")),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),

  // The member's Telegram bot and routes (task efd4f9dd), as Discord's: the
  // member by cookie, or their privileged agent acting for them; no API
  // token, and no owner acting for another member. Only the member connects
  // a bot with a raw token: an agent asks for one with a telegram-bot value
  // request. A status never carries the token back.
  // They use the Discord routes' guard ("discordSelf"): its rule names
  // nothing Discord-specific.
  defineRoute<void, TelegramBot | null>({
    opId: "telegram.status",
    method: "GET",
    path: "/api/telegram",
    auth: member(cap("integration:manage", "discordSelf")),
    tokenArea: { area: "environment", level: "read" },
    emits: [],
  }),
  defineRoute<TelegramConnectReq, TelegramBot>({
    opId: "telegram.connect",
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "POST",
    path: "/api/telegram",
    auth: member(cap("user:self", "authenticated")),
    tokenArea: { area: "environment", level: "write" },
    emits: ["telegram_status"],
  }),
  defineRoute<void, NoContent>({
    opId: "telegram.disconnect",
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "DELETE",
    path: "/api/telegram",
    auth: member(cap("integration:manage", "discordSelf")),
    tokenArea: { area: "environment", level: "write" },
    emits: ["telegram_status"],
  }),
  defineRoute<void, TelegramChatSeen[]>({
    opId: "telegram.chats",
    method: "GET",
    path: "/api/telegram/chats",
    auth: member(cap("integration:manage", "discordSelf")),
    tokenArea: { area: "environment", level: "read" },
    emits: [],
  }),
  defineRoute<void, TelegramRoute[]>({
    opId: "telegramRoutes.list",
    method: "GET",
    path: "/api/telegram/routes",
    auth: member(cap("integration:manage", "discordSelf")),
    tokenArea: { area: "environment", level: "read" },
    emits: [],
  }),
  defineRoute<TelegramRouteCreateReq, TelegramRoute>({
    opId: "telegramRoutes.create",
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "POST",
    path: "/api/telegram/routes",
    auth: member(cap("integration:manage", "discordSelf")),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  defineRoute<TelegramRouteUpdateReq, TelegramRoute>({
    opId: "telegramRoutes.update",
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "PATCH",
    path: "/api/telegram/routes/:routeId",
    auth: member(cap("integration:manage", "discordSelf")),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  defineRoute<void, NoContent>({
    opId: "telegramRoutes.delete",
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "DELETE",
    path: "/api/telegram/routes/:routeId",
    auth: member(cap("integration:manage", "discordSelf")),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),

  // The member's Gmail mailbox and its routes (task 1afcdfba): the caller's
  // own. The sign-in, its callback and its finish are the member's own, by
  // cookie; the rest has the Telegram routes' gate. No answer carries the key.
  defineRoute<void, GmailStatus | null>({
    opId: "gmail.status",
    method: "GET",
    path: "/api/gmail",
    auth: member(cap("integration:manage", "discordSelf")),
    tokenArea: { area: "environment", level: "read" },
    emits: [],
  }),
  // What the connect form needs: for the member's own browser.
  defineRoute<void, GmailSetup>({
    opId: "gmail.setup",
    method: "GET",
    path: "/api/gmail/setup",
    auth: member(cap("user:self", "authenticated")),
    tokenArea: { area: "environment", level: "read" },
    emits: [],
  }),
  defineRoute<GmailSignInReq, GmailSignInRes>({
    opId: "gmail.signIn",
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "POST",
    path: "/api/gmail/sign-in",
    auth: member(cap("user:self", "authenticated")),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  defineRoute<void, void>({
    opId: "gmail.callback",
    method: "GET",
    path: "/api/gmail/callback",
    query: ["state", "code", "error", "scope", "iss", "authuser", "prompt"],
    auth: member(cap("user:self", "authenticated")),
    tokenArea: { area: "environment", level: "write" },
    emits: ["gmail_status"],
  }),
  defineRoute<GmailFinishReq, GmailStatus>({
    opId: "gmail.finish",
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "POST",
    path: "/api/gmail/sign-in/finish",
    auth: member(cap("user:self", "authenticated")),
    tokenArea: { area: "environment", level: "write" },
    emits: ["gmail_status"],
  }),
  defineRoute<void, NoContent>({
    opId: "gmail.disconnect",
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "DELETE",
    path: "/api/gmail",
    auth: member(cap("integration:manage", "discordSelf")),
    tokenArea: { area: "environment", level: "write" },
    emits: ["gmail_status"],
  }),
  defineRoute<void, GmailLabel[]>({
    opId: "gmail.labels",
    method: "GET",
    path: "/api/gmail/labels",
    auth: member(cap("integration:manage", "discordSelf")),
    tokenArea: { area: "environment", level: "read" },
    emits: [],
  }),
  defineRoute<void, GmailRouteListed[]>({
    opId: "gmailRoutes.list",
    method: "GET",
    path: "/api/gmail/routes",
    auth: member(cap("integration:manage", "discordSelf")),
    tokenArea: { area: "environment", level: "read" },
    emits: [],
  }),
  defineRoute<GmailRouteCreateReq, GmailRoute>({
    opId: "gmailRoutes.create",
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "POST",
    path: "/api/gmail/routes",
    auth: member(cap("integration:manage", "discordSelf")),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  defineRoute<GmailRouteUpdateReq, GmailRoute>({
    opId: "gmailRoutes.update",
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "PATCH",
    path: "/api/gmail/routes/:routeId",
    auth: member(cap("integration:manage", "discordSelf")),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  defineRoute<void, NoContent>({
    opId: "gmailRoutes.delete",
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "DELETE",
    path: "/api/gmail/routes/:routeId",
    auth: member(cap("integration:manage", "discordSelf")),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),

  // The member's Discord bots and routes (task 7fd44c30): the caller's own.
  // The member by cookie, or their privileged agent acting for them (task
  // c92d60f4); no API token, and no owner acting for another member. Only the
  // member connects a bot with a raw token: an agent asks for one with a
  // discord-bot value request.
  defineRoute<void, DiscordBotListed[]>({
    opId: "discord.list",
    method: "GET",
    path: "/api/discord",
    auth: member(cap("integration:manage", "discordSelf")),
    tokenArea: { area: "environment", level: "read" },
    emits: [],
  }),
  defineRoute<DiscordConnectReq, DiscordBot>({
    opId: "discord.connect",
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "POST",
    path: "/api/discord/bots",
    auth: member(cap("user:self", "authenticated")),
    tokenArea: { area: "environment", level: "write" },
    emits: ["discord_status"],
  }),
  defineRoute<void, NoContent>({
    opId: "discord.disconnect",
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "DELETE",
    path: "/api/discord/bots/:botId",
    auth: member(cap("integration:manage", "discordSelf")),
    tokenArea: { area: "environment", level: "write" },
    emits: ["discord_status"],
  }),
  defineRoute<void, DiscordGuildSeen[]>({
    opId: "discord.guilds",
    method: "GET",
    path: "/api/discord/bots/:botId/guilds",
    auth: member(cap("integration:manage", "discordSelf")),
    tokenArea: { area: "environment", level: "read" },
    emits: [],
  }),
  defineRoute<void, DiscordRoute[]>({
    opId: "discordRoutes.list",
    method: "GET",
    path: "/api/discord/routes",
    auth: member(cap("integration:manage", "discordSelf")),
    tokenArea: { area: "environment", level: "read" },
    emits: [],
  }),
  defineRoute<DiscordRouteCreateReq, DiscordRoute>({
    opId: "discordRoutes.create",
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "POST",
    path: "/api/discord/routes",
    auth: member(cap("integration:manage", "discordSelf")),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  defineRoute<DiscordRouteUpdateReq, DiscordRoute>({
    opId: "discordRoutes.update",
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "PATCH",
    path: "/api/discord/routes/:routeId",
    auth: member(cap("integration:manage", "discordSelf")),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  defineRoute<void, NoContent>({
    opId: "discordRoutes.delete",
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "DELETE",
    path: "/api/discord/routes/:routeId",
    auth: member(cap("integration:manage", "discordSelf")),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
];
