// Action steps on the member's messaging apps: a Discord route, a WhatsApp
// row, a Telegram route, a change to any of them or its end, and an app
// disconnected with all its routes. One family of server/step-asks.ts
// (STEP_FAMILY in server/step-asks-common.ts).

import type { ActionStepRequest, AskStep } from "../shared/types.ts";
import type { PolicyFailure } from "./policy/core.ts";
import { msg, type LogMessage } from "../shared/i18n/log-message.ts";
import {
  WHATSAPP_PREFIX_MAX,
  WHATSAPP_ROUTE_NAME_MAX,
  chatNameMatches,
  normaliseWhatsAppPhone,
  normaliseWhatsAppPrefix,
  normaliseWhatsAppRouteName,
  whatsappChatMatches,
  whatsappPhoneChat,
  type WhatsAppChatSeen,
  type WhatsAppRoute,
} from "../shared/whatsapp.ts";
import { replySettings } from "./whatsapp/routes.ts";
import { discordRouteSettings } from "./discord/routes.ts";
import { telegramRouteSettings } from "./telegram/routes.ts";
import {
  discordPlacesMatching,
  normaliseDiscordPrefix,
  normaliseDiscordRouteName,
  type DiscordPlace,
  type DiscordReplyMode,
  type DiscordRoute,
  type DiscordRouteTrigger,
} from "../shared/discord.ts";
import {
  normaliseTelegramPrefix,
  normaliseTelegramRouteName,
  type TelegramChatSeen,
  type TelegramReplyMode,
  type TelegramRoute,
} from "../shared/telegram.ts";
import type {
  StepAskDeps,
  StepFailure,
  StepRoute,
  StepRun,
  StepRunDeps,
} from "./step-asks.ts";
import {
  allSet,
  firstRoute,
  invalid,
  isObject,
  nameRefusal,
  notAllowed,
  unknownRoute,
  type CompleteInput,
  type FamilyStep,
  type StepFamily,
} from "./step-asks-common.ts";

type S = FamilyStep<"messaging">;

type WhatsAppRouteStep = Extract<AskStep, { kind: "whatsapp-route" }>;

// Whether a row's chat matches the step: by the row's name, by the name the
// bridge saw for its chat, or by the step's number.
function rowMatches(
  row: WhatsAppRoute,
  step: WhatsAppRouteStep,
  seen: readonly WhatsAppChatSeen[],
): boolean {
  return (
    whatsappChatMatches(row, step) ||
    seen.some((c) => c.chat === row.chat && whatsappChatMatches(c, step))
  );
}

// The right that a step names, as the row's two flags. With neither flag that
// is drafts; null when it names none (keepRight).
function stepRowRight(
  step: WhatsAppRouteStep,
): { readOnly: boolean; sendDirect: boolean } | null {
  return step.keepRight
    ? null
    : {
        readOnly: step.readOnly === true,
        sendDirect: step.sendDirect === true,
      };
}

// The row settings a whatsapp-route step sets beside the right, every one
// explicit: an omitted one is the default (own messages off, no prefix,
// mention). A trigger only for a group.
function stepRowSettings(
  step: WhatsAppRouteStep,
  group: boolean,
): {
  ownMessages: boolean;
  prefix: string;
  trigger?: "mention" | "all";
} {
  return {
    ownMessages: step.ownMessages === true,
    prefix: step.prefix ?? "",
    ...(group ? { trigger: step.trigger ?? "mention" } : {}),
  };
}

// Whether a row is what the step asks for: its agent and all its settings, and
// the right when the step names one.
function rowIsStep(row: WhatsAppRoute, step: WhatsAppRouteStep): boolean {
  const want = stepRowSettings(step, row.group);
  const right = stepRowRight(step);
  return (
    row.agentId === step.agentId &&
    (!right ||
      ((row.readOnly === true) === right.readOnly &&
        (row.sendDirect === true) === right.sendDirect)) &&
    (row.ownMessages === true) === want.ownMessages &&
    (row.prefix ?? "") === want.prefix &&
    (!row.group || (row.trigger ?? "mention") === want.trigger)
  );
}

// The name a new row takes: the chat's name as the bridge saw it, cut to the
// row name's length, else the name the agent gave.
function newRowName(
  chat: string,
  seenName: string | undefined,
  chatName: string,
): string {
  // A contact with no saved name is seen as its bare number: the agent's
  // name for it says more.
  if (seenName === undefined || chat === whatsappPhoneChat(seenName))
    return chatName;
  return cutRouteName(seenName) ?? chatName;
}

type DiscordRouteStep = Extract<AskStep, { kind: "discord-route" }>;

// The reply mode that a discord-route or telegram-route step names: with no
// mode and no keepRight, an ask from before Read only, that is drafts. Null
// when it names none.
function stepReplyMode(
  step: DiscordRouteStep | TelegramRouteStep,
): DiscordReplyMode | TelegramReplyMode | null {
  return step.replyMode ?? (step.keepRight ? null : "ask");
}

// The right in the body of a Discord or Telegram route's change: one that
// names none keeps the route's, and a new route is Read only.
const replyModeBody = (
  step: DiscordRouteStep | TelegramRouteStep,
  hasRoute: boolean,
) => {
  const replyMode = stepReplyMode(step) ?? (hasRoute ? undefined : "read");
  return replyMode === undefined ? {} : { replyMode };
};

// The route settings a discord-route step sets beside the reply mode, every
// one explicit: an omitted one is the default (mention, no prefix, bot posts
// and react off).
function stepRouteSettings(step: DiscordRouteStep): {
  trigger: DiscordRouteTrigger;
  prefix: string;
  includeBots: boolean;
  react: boolean;
} {
  return {
    trigger: step.trigger ?? "mention",
    prefix: step.prefix ?? "",
    includeBots: step.includeBots === true,
    react: step.react === true,
  };
}

// Whether a route is what the step asks for: its agent and all its settings,
// and the reply mode when the step names one.
function routeIsStep(route: DiscordRoute, step: DiscordRouteStep): boolean {
  const want = stepRouteSettings(step);
  return (
    route.agentId === step.agentId &&
    route.trigger === want.trigger &&
    route.replyMode === (stepReplyMode(step) ?? route.replyMode) &&
    (route.prefix ?? "") === want.prefix &&
    (route.includeBots === true) === want.includeBots &&
    (route.react === true) === want.react
  );
}

type TelegramRouteStep = Extract<AskStep, { kind: "telegram-route" }>;

// Whether a Telegram route's chat matches the step: by the route's name, or
// by the title the bot saw for its chat.
function telegramRouteMatches(
  route: TelegramRoute,
  step: TelegramRouteStep,
  seen: readonly TelegramChatSeen[],
): boolean {
  return (
    chatNameMatches(route.name, step.chatName) ||
    seen.some(
      (c) => c.chat === route.chat && chatNameMatches(c.title, step.chatName),
    )
  );
}

// Whether a Telegram route is what the step asks for: its agent, its prefix
// (none when omitted), and the reply mode when the step names one.
function telegramRouteIsStep(
  route: TelegramRoute,
  step: TelegramRouteStep,
): boolean {
  return (
    route.agentId === step.agentId &&
    route.replyMode === (stepReplyMode(step) ?? route.replyMode) &&
    (route.prefix ?? "") === (step.prefix ?? "")
  );
}

// Whether a route listens at the place: the same bot, scope and target.
const samePlace = (
  place: { botId: string; scope: string; targetId: string },
  route: { botId: string; scope: string; targetId: string },
) =>
  place.botId === route.botId &&
  place.scope === route.scope &&
  place.targetId === route.targetId;

// The places of the member's bots that match the step, over the servers each
// bot is in now (a bot that has not connected has none).
function discordPlaces(
  dc: StepRunDeps["discord"],
  step: DiscordRouteStep,
  memberUserId: string,
): DiscordPlace[] {
  return discordPlacesMatching(
    step.placeName,
    step.scope,
    dc.bots(memberUserId).map((bot) => ({
      botId: bot.id,
      guilds: dc.guilds(memberUserId, bot.id) ?? [],
    })),
  );
}

// The name a new row or route takes: the place's own name cut to the name's
// length, else the name the agent gave.
function cutRouteName(name: string): string | null {
  const cut = [...name.trim()].slice(0, WHATSAPP_ROUTE_NAME_MAX).join("");
  return normaliseWhatsAppRouteName(cut);
}

// The keys a messaging-route step may set: the keys of the app's PATCH.
const ROUTE_SET_KEYS: Record<
  "discord" | "whatsapp" | "telegram",
  readonly string[]
> = {
  telegram: ["name", "agentId", "replyMode", "prefix"],
  discord: [
    "name",
    "agentId",
    "trigger",
    "replyMode",
    "prefix",
    "includeBots",
    "react",
  ],
  whatsapp: [
    "name",
    "agentId",
    "trigger",
    "sendDirect",
    "readOnly",
    "prefix",
    "ownMessages",
  ],
};

type MessagingRouteStep = Extract<AskStep, { kind: "messaging-route" }>;

// One route of a member, of any app.
type FoundRoute =
  | { app: "discord"; route: DiscordRoute }
  | { app: "whatsapp"; route: WhatsAppRoute }
  | { app: "telegram"; route: TelegramRoute };

// The member's route with this id, in the app given, else in any: the ids
// differ by prefix (d_ for Discord, r_ for WhatsApp, t_ for Telegram), so at
// most one matches. Null when the member has none.
function findRoute(
  runs: StepRunDeps,
  memberUserId: string,
  routeId: string,
  app?: "discord" | "whatsapp" | "telegram",
): FoundRoute | null {
  if (app === undefined || app === "telegram") {
    const route = runs.telegram
      .routes(memberUserId)
      .find((r) => r.id === routeId);
    if (route) return { app: "telegram", route };
    if (app === "telegram") return null;
  }
  if (app !== "whatsapp") {
    const route = runs.discord
      .routes(memberUserId)
      .find((r) => r.id === routeId);
    if (route) return { app: "discord", route };
  }
  if (app !== "discord") {
    const route = runs.whatsapp
      .rows(memberUserId)
      .find((r) => r.id === routeId);
    if (route) return { app: "whatsapp", route };
  }
  return null;
}

// The route's settings as a step compares them: a key the route does not
// store has its default (off, no prefix, mention on a group).
function routeValues(found: FoundRoute): Record<string, unknown> {
  const common = {
    name: found.route.name,
    agentId: found.route.agentId,
    prefix: found.route.prefix ?? "",
  };
  if (found.app === "telegram")
    return { ...common, replyMode: found.route.replyMode };
  return found.app === "discord"
    ? {
        ...common,
        trigger: found.route.trigger,
        replyMode: found.route.replyMode,
        includeBots: found.route.includeBots === true,
        react: found.route.react === true,
      }
    : {
        ...common,
        trigger: found.route.group
          ? (found.route.trigger ?? "mention")
          : undefined,
        sendDirect: found.route.sendDirect === true,
        readOnly: found.route.readOnly === true,
        ownMessages: found.route.ownMessages === true,
      };
}

const APP_LABELS = {
  whatsapp: "WhatsApp",
  telegram: "Telegram",
} as const;

// What the agent reads when the step is done. `target` names the agent or
// member an action step changes.
function doneLine(step: S, target: string): LogMessage {
  switch (step.kind) {
    // The name the agent gave, never the place's: the agent learns no
    // Discord name it did not give.
    case "discord-route":
      return msg("systemEntries.stepAsk.discordRouted", {
        place: step.placeName,
        agent: target,
      });
    // The name the agent gave, never the picked chat's: the agent learns no
    // chat name it did not give.
    case "telegram-route":
      return msg("systemEntries.stepAsk.telegramRouted", {
        chat: step.chatName,
        agent: target,
      });
    // The name the agent gave, never the picked chat's: the agent learns no
    // chat name it did not give.
    case "whatsapp-route":
      return msg("systemEntries.stepAsk.whatsappRouted", {
        chat: step.chatName,
        agent: target,
      });
    // The id the agent gave, never the route's name: the agent learns no
    // name it did not give.
    case "messaging-route":
      return msg("systemEntries.stepAsk.messagingRouteSet", {
        route: step.routeId,
      });
    case "messaging-route-delete":
      return msg("systemEntries.stepAsk.messagingRouteDeleted", {
        route: step.routeId,
      });
    // No bot name: the server found the bot, and the agent may not have
    // named it.
    case "messaging-disconnect":
      return step.app === "discord"
        ? msg("systemEntries.stepAsk.discordBotDisconnected")
        : msg("systemEntries.stepAsk.messagingDisconnected", {
            app: APP_LABELS[step.app],
          });
  }
}

// The member's own agent is in a room the member cannot access: a route
// acts with the member's reach (task 00d83732 slice 16).
const OUT_OF_ROOMS: StepFailure = {
  ok: false,
  status: 422,
  code: "agent_out_of_rooms",
  message:
    "the agent is in a room this member cannot access; an office owner must move it to one of their rooms or give them access to its room",
};

// A failure of the policy core on the route's agent: the rules made no
// choice, so the step does not run.
function uncheckedAgent(problem: PolicyFailure): StepFailure {
  return {
    ok: false,
    status: 500,
    code: problem.failure,
    message: "Isomux could not check the agent",
  };
}

export function createMessagingSteps(deps: StepAskDeps): StepFamily<S> {
  // The run of a whatsapp-route step on the picked chat: a chat that matches
  // the step's name or number, seen by the bridge or already a row, or the
  // chat of the step's number. A chat with a row
  // moves to the agent with the step's settings (the row keeps its name); a
  // chat with none gets a row.
  function whatsappRouteRun(
    step: WhatsAppRouteStep,
    memberUserId: string,
    pick: unknown,
  ): StepRun {
    const wa = deps.runs?.whatsapp;
    if (!wa) return invalid("this office runs no action steps");
    const chat =
      isObject(pick) && typeof pick.chat === "string" ? pick.chat : null;
    if (!chat) return invalid("send {chat}: the chat the member picked");
    const seen = wa.chatsSeen(memberUserId);
    const seenChat = seen.find((c) => c.chat === chat);
    const row = wa.rows(memberUserId).find((r) => r.chat === chat);
    // The step's number routes even when no chat for it was seen.
    const matches =
      (!!seenChat && whatsappChatMatches(seenChat, step)) ||
      (!!row && rowMatches(row, step, seen)) ||
      (step.phone !== undefined && chat === whatsappPhoneChat(step.phone));
    if (!matches)
      return {
        ok: false,
        status: 409,
        code: "chat_not_matching",
        message: "this chat does not match the name the ask gives",
      };
    const settings = stepRowSettings(step, chat.endsWith("@g.us"));
    return {
      ok: true,
      routes: [
        row
          ? {
              method: "PATCH",
              path: `/api/whatsapp/routes/${encodeURIComponent(row.id)}`,
              body: {
                agentId: step.agentId,
                ...stepRowRight(step),
                ...settings,
              },
            }
          : {
              method: "POST",
              path: "/api/whatsapp/routes",
              body: {
                chat,
                name: newRowName(chat, seenChat?.name, step.chatName),
                agentId: step.agentId,
                ...(stepRowRight(step) ?? { readOnly: true }),
                ...settings,
              },
            },
      ],
    };
  }

  // The run of a telegram-route step on the picked chat: a chat the bot has
  // seen whose title holds the step's name. A chat with a route moves to the
  // agent with the step's settings (the route keeps its name); a chat with
  // none gets a route, named by the chat's title.
  function telegramRouteRun(
    step: TelegramRouteStep,
    memberUserId: string,
    pick: unknown,
  ): StepRun {
    const tg = deps.runs?.telegram;
    if (!tg) return invalid("this office runs no action steps");
    const chat =
      isObject(pick) && typeof pick.chat === "string" ? pick.chat : null;
    if (!chat) return invalid("send {chat}: the chat the member picked");
    const seen = tg.chatsSeen(memberUserId).find((c) => c.chat === chat);
    if (!seen || !chatNameMatches(seen.title, step.chatName))
      return {
        ok: false,
        status: 409,
        code: "chat_not_matching",
        message: "this chat does not match the name the ask gives",
      };
    const route = tg.routes(memberUserId).find((r) => r.chat === chat);
    const settings = {
      ...replyModeBody(step, route !== undefined),
      prefix: step.prefix ?? "",
    };
    return {
      ok: true,
      routes: [
        route
          ? {
              method: "PATCH",
              path: `/api/telegram/routes/${encodeURIComponent(route.id)}`,
              body: { agentId: step.agentId, ...settings },
            }
          : {
              method: "POST",
              path: "/api/telegram/routes",
              body: {
                chat,
                name: cutRouteName(seen.title) ?? step.chatName,
                agentId: step.agentId,
                ...settings,
              },
            },
      ],
    };
  }

  // The run of a discord-route step on the picked place: one of the places
  // of the member's bots that match the step now. A place with a route moves
  // to the agent with the step's settings (the route keeps its name); a
  // place with none gets a route, named by the place.
  function discordRouteRun(
    step: DiscordRouteStep,
    memberUserId: string,
    pick: unknown,
  ): StepRun {
    const dc = deps.runs?.discord;
    if (!dc) return invalid("this office runs no action steps");
    const scopes: readonly unknown[] = ["channel", "category", "server"];
    if (
      !isObject(pick) ||
      typeof pick.botId !== "string" ||
      typeof pick.guildId !== "string" ||
      typeof pick.targetId !== "string" ||
      !scopes.includes(pick.scope)
    )
      return invalid(
        "send {botId, guildId, scope, targetId}: the place the member picked",
      );
    const picked = {
      botId: pick.botId,
      guildId: pick.guildId,
      scope: pick.scope as string,
      targetId: pick.targetId,
    };
    const place = discordPlaces(dc, step, memberUserId).find(
      (p) => samePlace(p, picked) && p.guildId === picked.guildId,
    );
    if (!place)
      return {
        ok: false,
        status: 409,
        code: "place_not_matching",
        message: "this place does not match the name the ask gives",
      };
    const route = dc.routes(memberUserId).find((r) => samePlace(place, r));
    const settings = {
      ...replyModeBody(step, route !== undefined),
      ...stepRouteSettings(step),
    };
    return {
      ok: true,
      routes: [
        route
          ? {
              method: "PATCH",
              path: `/api/discord/routes/${encodeURIComponent(route.id)}`,
              body: { agentId: step.agentId, ...settings },
            }
          : {
              method: "POST",
              path: "/api/discord/routes",
              body: {
                botId: place.botId,
                guildId: place.guildId,
                scope: place.scope,
                targetId: place.targetId,
                name: cutRouteName(place.name) ?? step.placeName,
                agentId: step.agentId,
                ...settings,
              },
            },
      ],
    };
  }

  // A messaging-route step as the agent sent it, with the route's app, and
  // `set` checked by the app's own route checks and kept as the PATCH
  // stores it (name and prefix normalised). An id the member has no route
  // for, another member's included, is refused with one answer that names
  // nothing of the route.
  function completeMessagingRoute(
    body: Record<string, unknown>,
    memberUserId: string,
  ): { ok: true; step: AskStep } | StepFailure {
    const { routeId, set } = body;
    if (typeof routeId !== "string" || routeId === "")
      return invalid("step.routeId is the id of one of the member's routes");
    if (!isObject(set) || Object.keys(set).length === 0)
      return invalid("step.set is an object of the settings to change");
    if (!deps.runs) return invalid("this office runs no action steps");
    const found = findRoute(deps.runs, memberUserId, routeId);
    if (!found) return unknownRoute();
    const keys = ROUTE_SET_KEYS[found.app];
    if (!Object.keys(set).every((key) => keys.includes(key)))
      return invalid(`step.set takes only ${keys.join(", ")} for this route`);
    const out: Record<string, unknown> = { ...set };
    if (
      set.agentId !== undefined &&
      (typeof set.agentId !== "string" || set.agentId === "")
    )
      return invalid("step.set.agentId is an agent id");
    if (set.name !== undefined) {
      const name =
        typeof set.name !== "string"
          ? null
          : found.app === "discord"
            ? normaliseDiscordRouteName(set.name)
            : found.app === "telegram"
              ? normaliseTelegramRouteName(set.name)
              : normaliseWhatsAppRouteName(set.name);
      if (name === null)
        return invalid(
          `step.set.name is 1 to ${WHATSAPP_ROUTE_NAME_MAX} characters on one line`,
        );
      out.name = name;
    }
    if (found.app === "whatsapp" && set.trigger !== undefined) {
      if (set.trigger !== "mention" && set.trigger !== "all")
        return invalid("step.set.trigger is mention or all");
      // As the row's PATCH says.
      if (!found.route.group)
        return invalid("step.set.trigger is for a group chat only");
    }
    const settings =
      found.app === "discord"
        ? discordRouteSettings(set)
        : found.app === "telegram"
          ? telegramRouteSettings(set)
          : replySettings(set);
    if (!settings.ok) return invalid(`step.set: ${settings.error}`);
    // It would change nothing: only readOnly turns Read only off.
    if (
      found.app === "whatsapp" &&
      found.route.readOnly &&
      set.sendDirect === false &&
      set.readOnly === undefined
    )
      return invalid(
        "this route is Read only: for drafts, set readOnly to false",
      );
    if (typeof set.prefix === "string")
      out.prefix =
        (found.app === "discord"
          ? normaliseDiscordPrefix(set.prefix)
          : found.app === "telegram"
            ? normaliseTelegramPrefix(set.prefix)
            : normaliseWhatsAppPrefix(set.prefix)) ?? "";
    return {
      ok: true,
      step: {
        kind: "messaging-route",
        app: found.app,
        routeId,
        set: out,
      } as MessagingRouteStep,
    };
  }

  // A messaging-disconnect step as the agent sent it, with a Discord bot's
  // id for its name. Only for the agent's manager, checked before any read:
  // what another member has connected is not this agent's to learn.
  function completeDisconnect(
    body: Record<string, unknown>,
    input: CompleteInput,
  ): { ok: true; step: AskStep } | StepFailure {
    const { memberUserId, managerUserId } = input;
    const kind = "messaging-disconnect";
    const refused = nameRefusal(
      {
        kind: "browser-pairing",
        memberUserId,
        managerUserId,
        isOfficeOwner: () => deps.isOfficeOwner(memberUserId),
      },
      () => invalid("the messaging apps are the manager's: ask your manager"),
    );
    if (refused) return refused;
    const { app, botName } = body;
    if (app !== "whatsapp" && app !== "telegram" && app !== "discord")
      return invalid("step.app is whatsapp, discord or telegram");
    if (app !== "discord")
      return botName === undefined
        ? { ok: true, step: { kind, app } }
        : invalid("step.botName is for discord only");
    if (
      botName !== undefined &&
      (typeof botName !== "string" || botName.trim() === "")
    )
      return invalid("step.botName is the name of a Discord bot");
    if (!deps.runs) return invalid("this office runs no action steps");
    const bots = deps.runs.discord.bots(memberUserId);
    if (bots.length === 0)
      return {
        ok: false,
        status: 409,
        code: "step_done",
        message: "this step is done",
      };
    const name = botName?.trim().toLowerCase();
    const named =
      name === undefined
        ? bots
        : bots.filter((bot) => bot.name.trim().toLowerCase() === name);
    if (named.length === 0)
      return {
        ok: false,
        status: 422,
        code: "unknown_bot",
        message: "your manager has no Discord bot with this name",
      };
    if (named.length > 1)
      return {
        ok: false,
        status: 409,
        code: "bot_name_needed",
        message:
          name === undefined
            ? "your manager has more than one Discord bot: give botName"
            : "more than one of your manager's Discord bots has this name: ask your manager to disconnect it in Integrations, Messages",
      };
    return { ok: true, step: { kind, app, botId: named[0].id } };
  }

  // Why the member could not apply a messaging-route step, or null: the
  // route's PATCH as the member, then the agent the route has after the
  // change (set.agentId, else the route's own) by the routes' own rule, so
  // Apply does not fail on it.
  function messagingRouteRefusal(
    step: MessagingRouteStep,
    askingAgentId: string | undefined,
    memberUserId: string,
  ): StepFailure | null {
    const runs = deps.runs;
    if (!runs) return invalid("this office runs no action steps");
    const unknownAgent: StepFailure = {
      ok: false,
      status: 422,
      code: "unknown_agent",
      message: "no agent with this id in a room you can reach",
    };
    const found = findRoute(runs, memberUserId, step.routeId, step.app);
    if (!found) return unknownRoute();
    if (runs.authorizeAs(memberUserId, runRoute(step, memberUserId)))
      return notAllowed("this member cannot change this route");
    const agentId = step.set.agentId ?? found.route.agentId;
    if (
      step.set.agentId !== undefined &&
      (!askingAgentId ||
        !runs.agent(agentId) ||
        !runs.agentReaches(askingAgentId, agentId))
    )
      return unknownAgent;
    const problem =
      found.app === "discord"
        ? runs.discord.agentProblem(memberUserId, agentId)
        : found.app === "telegram"
          ? runs.telegram.agentProblem(memberUserId, agentId)
          : runs.whatsapp.agentProblem(memberUserId, agentId);
    switch (problem) {
      case "agent_gone":
        return unknownAgent;
      case "agent_not_yours":
        return notAllowed(
          "this member can route only to an agent they manage; an office owner can route to any agent",
        );
      case "agent_chat_only":
        return {
          ok: false,
          status: 422,
          code: "agent_chat_only",
          message: "an agent at Chat stop cannot reply",
        };
      case "agent_out_of_rooms":
        return OUT_OF_ROOMS;
      case null:
        return null;
      default:
        return uncheckedAgent(problem);
    }
  }

  // Whether the step is done now, for the member the ask is for (isDone in
  // server/step-asks.ts).
  async function isDone(
    step: S,
    memberUserId: string,
    _since: number | null,
  ): Promise<boolean> {
    switch (step.kind) {
      // A live route of a matching place to the agent, with the step's
      // settings. Reads only: reconcile runs this from the routes' own
      // change hook.
      case "discord-route": {
        const dc = deps.runs?.discord;
        if (!dc) return false;
        const places = discordPlaces(dc, step, memberUserId);
        return dc
          .routes(memberUserId)
          .some(
            (route) =>
              !route.dead &&
              routeIsStep(route, step) &&
              places.some((p) => samePlace(p, route)) &&
              dc.agentProblem(memberUserId, route.agentId) === null,
          );
      }
      // A live route of a matching chat to the agent, with the step's
      // settings. Reads only: reconcile runs this from the routes' own
      // change hook.
      case "telegram-route": {
        const tg = deps.runs?.telegram;
        if (!tg) return false;
        const seen = tg.chatsSeen(memberUserId);
        return tg
          .routes(memberUserId)
          .some(
            (route) =>
              !route.dead &&
              telegramRouteIsStep(route, step) &&
              telegramRouteMatches(route, step, seen) &&
              tg.agentProblem(memberUserId, route.agentId) === null,
          );
      }
      // A live row of a matching chat to the agent, with the step's
      // settings. Reads only: reconcile runs this from the rows' own change
      // hook.
      case "whatsapp-route": {
        const wa = deps.runs?.whatsapp;
        if (!wa) return false;
        const seen = wa.chatsSeen(memberUserId);
        return wa
          .rows(memberUserId)
          .some(
            (row) =>
              !row.dead &&
              rowIsStep(row, step) &&
              rowMatches(row, step, seen) &&
              wa.agentProblem(memberUserId, row.agentId) === null,
          );
      }
      // The route live (its agent fit, and not marked dead: only a PATCH
      // makes a dead route live again), and each key of `set` at its value.
      case "messaging-route": {
        const runs = deps.runs;
        if (!runs) return false;
        const found = findRoute(runs, memberUserId, step.routeId, step.app);
        if (!found || found.route.dead) return false;
        const problem =
          found.app === "discord"
            ? runs.discord.agentProblem(memberUserId, found.route.agentId)
            : found.app === "telegram"
              ? runs.telegram.agentProblem(memberUserId, found.route.agentId)
              : runs.whatsapp.agentProblem(memberUserId, found.route.agentId);
        return problem === null && allSet(step.set, routeValues(found));
      }
      case "messaging-route-delete": {
        const runs = deps.runs;
        return !!runs && !findRoute(runs, memberUserId, step.routeId, step.app);
      }
      // WhatsApp keeps its rows while a dead link is made again, so its link
      // alone being gone is no disconnect.
      case "messaging-disconnect": {
        const runs = deps.runs;
        if (!runs) return false;
        switch (step.app) {
          case "whatsapp":
            return (
              !runs.whatsapp.linked(memberUserId) &&
              runs.whatsapp.rows(memberUserId).length === 0
            );
          case "telegram":
            return !runs.telegram.connected(memberUserId);
          case "discord":
            return !runs.discord
              .bots(memberUserId)
              .some((bot) => bot.id === step.botId);
        }
      }
    }
  }

  // The step as the agent sent it, completed, or why it is refused. The
  // core checked its kind, its keys and its scope.
  function complete(
    body: Record<string, unknown>,
    kind: S["kind"],
    input: CompleteInput,
  ): { ok: true; step: AskStep } | StepFailure {
    const { memberUserId } = input;
    switch (kind) {
      // The settings as the route stores them: false and a blank prefix
      // are the default, so they are left out.
      case "discord-route": {
        const placeName =
          typeof body.placeName === "string"
            ? normaliseDiscordRouteName(body.placeName)
            : null;
        if (placeName === null)
          return invalid(
            "step.placeName is a part of the place's name: 1 to 60 characters on one line",
          );
        if (typeof body.agentId !== "string" || body.agentId === "")
          return invalid("step.agentId is an agent id");
        const scope = body.scope;
        if (
          scope !== undefined &&
          scope !== "channel" &&
          scope !== "category" &&
          scope !== "server"
        )
          return invalid("step.scope is channel, category or server");
        const trigger = body.trigger;
        if (trigger !== undefined && trigger !== "mention" && trigger !== "all")
          return invalid("step.trigger is mention or all");
        const replyMode = body.replyMode;
        if (
          replyMode !== undefined &&
          replyMode !== "bot" &&
          replyMode !== "read" &&
          replyMode !== "ask"
        )
          return invalid("step.replyMode is bot, read or ask");
        const flags: { includeBots?: true; react?: true } = {};
        for (const key of ["includeBots", "react"] as const) {
          const v = body[key];
          if (v === undefined) continue;
          if (typeof v !== "boolean")
            return invalid(`step.${key} is true or false`);
          if (v) flags[key] = true;
        }
        let prefix: string | undefined;
        if (body.prefix !== undefined) {
          const p =
            typeof body.prefix === "string"
              ? normaliseDiscordPrefix(body.prefix)
              : null;
          if (p === null)
            return invalid(
              `step.prefix is at most ${WHATSAPP_PREFIX_MAX} characters on one line`,
            );
          if (p) prefix = p;
        }
        return {
          ok: true,
          step: {
            kind,
            placeName,
            agentId: body.agentId,
            ...(scope === undefined ? {} : { scope }),
            ...(trigger === undefined ? {} : { trigger }),
            ...(replyMode === undefined ? { keepRight: true } : { replyMode }),
            ...(prefix === undefined ? {} : { prefix }),
            ...flags,
          },
        };
      }
      // The settings as the row stores them: false and a blank prefix are
      // left out. A right turned off is drafts, the row with neither flag.
      case "whatsapp-route": {
        const chatName =
          typeof body.chatName === "string"
            ? normaliseWhatsAppRouteName(body.chatName)
            : null;
        if (chatName === null)
          return invalid(
            "step.chatName is a part of the chat's name: 1 to 60 characters on one line",
          );
        const phone =
          body.phone === undefined
            ? undefined
            : typeof body.phone === "string"
              ? normaliseWhatsAppPhone(body.phone)
              : null;
        if (phone === null)
          return invalid(
            "step.phone is the contact's full number with the country code",
          );
        if (typeof body.agentId !== "string" || body.agentId === "")
          return invalid("step.agentId is an agent id");
        const trigger = body.trigger;
        if (trigger !== undefined && trigger !== "mention" && trigger !== "all")
          return invalid("step.trigger is mention or all");
        const settings = replySettings(body);
        if (!settings.ok) return invalid(`step.${settings.error}`);
        return {
          ok: true,
          step: {
            kind,
            chatName,
            ...(phone === undefined ? {} : { phone }),
            agentId: body.agentId,
            ...(trigger === undefined ? {} : { trigger }),
            ...(body.sendDirect === undefined && body.readOnly === undefined
              ? { keepRight: true }
              : {}),
            ...settings.set,
          },
        };
      }
      // The settings: ask, which a release before Read only takes for no
      // mode, and a blank prefix are left out.
      case "telegram-route": {
        const chatName =
          typeof body.chatName === "string"
            ? normaliseTelegramRouteName(body.chatName)
            : null;
        if (chatName === null)
          return invalid(
            "step.chatName is a part of the chat's title: 1 to 60 characters on one line",
          );
        if (typeof body.agentId !== "string" || body.agentId === "")
          return invalid("step.agentId is an agent id");
        const settings = telegramRouteSettings(body);
        if (!settings.ok) return invalid(`step.${settings.error}`);
        let prefix: string | undefined;
        if (body.prefix !== undefined) {
          const p =
            typeof body.prefix === "string"
              ? normaliseTelegramPrefix(body.prefix)
              : null;
          if (p === null)
            return invalid(
              `step.prefix is at most ${WHATSAPP_PREFIX_MAX} characters on one line`,
            );
          if (p) prefix = p;
        }
        const replyMode = body.replyMode as TelegramReplyMode | undefined;
        return {
          ok: true,
          step: {
            kind,
            chatName,
            agentId: body.agentId,
            ...(replyMode === undefined
              ? { keepRight: true }
              : replyMode === "ask"
                ? {}
                : { replyMode }),
            ...(prefix === undefined ? {} : { prefix }),
          },
        };
      }
      case "messaging-route":
        return completeMessagingRoute(body, memberUserId);
      case "messaging-route-delete": {
        const { routeId } = body;
        if (typeof routeId !== "string" || routeId === "")
          return invalid(
            "step.routeId is the id of one of the member's routes",
          );
        if (!deps.runs) return invalid("this office runs no action steps");
        const found = findRoute(deps.runs, memberUserId, routeId);
        if (!found) return unknownRoute();
        return { ok: true, step: { kind, app: found.app, routeId } };
      }
      case "messaging-disconnect":
        return completeDisconnect(body, input);
    }
  }

  // The route an action step runs now (routeOf in server/step-asks.ts).
  function routeOf(
    step: S,
    memberUserId: string,
    _callerSessionIdHash?: string,
    pick?: unknown,
  ): StepRun | null {
    switch (step.kind) {
      case "discord-route":
        return discordRouteRun(step, memberUserId, pick);
      case "whatsapp-route":
        return whatsappRouteRun(step, memberUserId, pick);
      case "telegram-route":
        return telegramRouteRun(step, memberUserId, pick);
      // One PATCH of the route: the keys `set` leaves out keep their values.
      // A route deleted since the create answers 404 on the card.
      case "messaging-route":
        return {
          ok: true,
          routes: [
            {
              method: "PATCH",
              path: `/api/${step.app}/routes/${encodeURIComponent(step.routeId)}`,
              body: step.set,
            },
          ],
        };
      case "messaging-route-delete":
        return {
          ok: true,
          routes: [
            {
              method: "DELETE",
              path: `/api/${step.app}/routes/${encodeURIComponent(step.routeId)}`,
            },
          ],
        };
      case "messaging-disconnect":
        return {
          ok: true,
          routes: [
            {
              method: "DELETE",
              path:
                step.app === "discord"
                  ? `/api/discord/bots/${encodeURIComponent(step.botId)}`
                  : `/api/${step.app}`,
            },
          ],
        };
    }
  }

  // Why the member could not run an action step, or null (actionRefusal
  // in server/step-asks.ts).
  function actionRefusal(
    step: Extract<ActionStepRequest, S>,
    askingAgentId: string | undefined,
    memberUserId: string,
    runs: StepRunDeps,
  ): StepFailure | null {
    switch (step.kind) {
      // The place is picked on the card, so the create judges the member
      // on the add route, and the agent by the routes' own rule.
      case "discord-route": {
        const unknownAgent: StepFailure = {
          ok: false,
          status: 422,
          code: "unknown_agent",
          message: "no agent with this id in a room you can reach",
        };
        if (
          !askingAgentId ||
          !runs.agent(step.agentId) ||
          !runs.agentReaches(askingAgentId, step.agentId)
        )
          return unknownAgent;
        if (
          runs.authorizeAs(memberUserId, {
            method: "POST",
            path: "/api/discord/routes",
          })
        )
          return notAllowed("this member cannot route Discord places");
        if (runs.discord.bots(memberUserId).length === 0)
          return {
            ok: false,
            status: 409,
            code: "discord_not_connected",
            message:
              "this member has not connected a Discord bot: they connect one in Integrations, Messages",
          };
        const problem = runs.discord.agentProblem(memberUserId, step.agentId);
        switch (problem) {
          case "agent_gone":
            return unknownAgent;
          case "agent_not_yours":
            return notAllowed(
              "this member can route a place only to an agent they manage; an office owner can route to any agent",
            );
          case "agent_chat_only":
            return {
              ok: false,
              status: 422,
              code: "agent_chat_only",
              message: "an agent at Chat stop cannot reply",
            };
          case "agent_out_of_rooms":
            return OUT_OF_ROOMS;
          case null:
            return null;
          default:
            return uncheckedAgent(problem);
        }
      }
      // The chat is picked on the card, so the create judges the member on
      // the add route, and the agent by the rows' own rule.
      case "whatsapp-route": {
        const unknownAgent: StepFailure = {
          ok: false,
          status: 422,
          code: "unknown_agent",
          message: "no agent with this id in a room you can reach",
        };
        if (
          !askingAgentId ||
          !runs.agent(step.agentId) ||
          !runs.agentReaches(askingAgentId, step.agentId)
        )
          return unknownAgent;
        if (
          runs.authorizeAs(memberUserId, {
            method: "POST",
            path: "/api/whatsapp/routes",
          })
        )
          return notAllowed("this member cannot route WhatsApp chats");
        if (!runs.whatsapp.linked(memberUserId))
          return {
            ok: false,
            status: 409,
            code: "whatsapp_not_linked",
            message:
              "this member has not linked WhatsApp: they link it in Integrations, Messages",
          };
        const problem = runs.whatsapp.agentProblem(memberUserId, step.agentId);
        switch (problem) {
          case "agent_gone":
            return unknownAgent;
          case "agent_not_yours":
            return notAllowed(
              "this member can route a chat only to an agent they manage; an office owner can route to any agent",
            );
          case "agent_chat_only":
            return {
              ok: false,
              status: 422,
              code: "agent_chat_only",
              message: "an agent at Chat stop cannot reply",
            };
          case "agent_out_of_rooms":
            return OUT_OF_ROOMS;
          case null:
            return null;
          default:
            return uncheckedAgent(problem);
        }
      }
      // The chat is picked on the card, so the create judges the member on
      // the add route, and the agent by the routes' own rule.
      case "telegram-route": {
        const unknownAgent: StepFailure = {
          ok: false,
          status: 422,
          code: "unknown_agent",
          message: "no agent with this id in a room you can reach",
        };
        if (
          !askingAgentId ||
          !runs.agent(step.agentId) ||
          !runs.agentReaches(askingAgentId, step.agentId)
        )
          return unknownAgent;
        if (
          runs.authorizeAs(memberUserId, {
            method: "POST",
            path: "/api/telegram/routes",
          })
        )
          return notAllowed("this member cannot route Telegram chats");
        if (!runs.telegram.connected(memberUserId))
          return {
            ok: false,
            status: 409,
            code: "telegram_not_connected",
            message:
              "this member has not connected a Telegram bot: they connect one in Integrations, Messages",
          };
        const problem = runs.telegram.agentProblem(memberUserId, step.agentId);
        switch (problem) {
          case "agent_gone":
            return unknownAgent;
          case "agent_not_yours":
            return notAllowed(
              "this member can route a chat only to an agent they manage; an office owner can route to any agent",
            );
          case "agent_chat_only":
            return {
              ok: false,
              status: 422,
              code: "agent_chat_only",
              message: "an agent at Chat stop cannot reply",
            };
          case "agent_out_of_rooms":
            return OUT_OF_ROOMS;
          case null:
            return null;
          default:
            return uncheckedAgent(problem);
        }
      }
      case "messaging-route":
        return messagingRouteRefusal(step, askingAgentId, memberUserId);
      case "messaging-route-delete":
        return runs.authorizeAs(memberUserId, runRoute(step, memberUserId))
          ? notAllowed("this member cannot delete this route")
          : null;
      case "messaging-disconnect":
        return runs.authorizeAs(memberUserId, runRoute(step, memberUserId))
          ? notAllowed("this member cannot disconnect this app")
          : null;
    }
  }

  // The name of the agent or member an action step changes, else "".
  function targetName(step: S): string {
    switch (step.kind) {
      case "whatsapp-route":
      case "discord-route":
      case "telegram-route":
        return deps.runs?.agent(step.agentId)?.name ?? step.agentId;
      default:
        return "";
    }
  }

  const runRoute = (
    step: Extract<ActionStepRequest, S>,
    memberUserId: string,
  ): StepRoute => firstRoute(routeOf, step, memberUserId);

  return { doneLine, isDone, complete, routeOf, actionRefusal, targetName };
}
