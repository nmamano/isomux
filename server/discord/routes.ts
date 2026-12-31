// A member's Discord routes (task 7fd44c30): the rules for adding, changing
// and removing a route, the live checks on its agent, and which route a
// message belongs to. A route's agent is one the member manages (any agent
// for an office owner, task 386ec4d6), not at Chat stop, as for a WhatsApp
// row. A route is added only for a server the bot is
// in now, and its target must be a channel of the right kind there.

import type { PolicyFailure } from "../policy/core.ts";
import { isPolicyFailure } from "../policy/schedules.ts";
import { routeAgentProblem, routeCovers } from "../policy/senders.ts";
import type { AgentAccess } from "../../shared/agent-access.ts";
import {
  DISCORD_ROUTES_MAX,
  normaliseDiscordPrefix,
  normaliseDiscordRouteName,
  type DiscordGuildSeen,
  type DiscordReplyMode,
  type DiscordRoute,
  type DiscordRouteCreateReq,
  type DiscordRouteDead,
  type DiscordRouteScope,
  type DiscordRouteTrigger,
  type DiscordRouteUpdateReq,
} from "../../shared/discord.ts";
import { WHATSAPP_PREFIX_MAX } from "../../shared/whatsapp.ts";
import { removePosted } from "../messaging/posted.ts";
import {
  discordMemberDir,
  listDiscordMembers,
  readDiscordRoutes,
  writeDiscordRoutes,
} from "./store.ts";

export interface DiscordRoutesDeps {
  stateRoot: string;
  now(): number;
  newId(): string;
  agent(
    agentId: string,
  ): { userId: string | null; access: AgentAccess; name: string } | null;
  // The member's own bot ids.
  botIds(userId: string): string[];
  // The servers whose lists came; null when the bot has not connected yet, or
  // when it waits for the first of them.
  guilds(botId: string): DiscordGuildSeen[] | null;
  // Discord named the server at the session's start, and its list has not
  // come yet, so guilds() does not have it.
  guildAwaited(botId: string, guildId: string): boolean;
  // False while the boot still restores the agents: until then a missing agent
  // may only not be back yet, so check() marks nothing. Absent: always true.
  agentsRestored?(): boolean;
  isOfficeOwner(userId: string): boolean;
  // The member reaches the agent's room as its direct message to the agent
  // would (row 2's room check): a route acts with the member's reach.
  memberReachesAgentRoom(userId: string, agentId: string): boolean;
  // Every member with a stored bot (from disk, so a reconnecting bot counts).
  membersWithBots(): string[];
  // The routes changed: a discord-route step may be done (task 386ec4d6).
  onChange(userId: string): void;
}

export type DiscordRouteResult =
  | { ok: true; route: DiscordRoute }
  | { ok: false; status: 400 | 404 | 409 | 500; error: string };

// Where a message was posted. channelId is the channel itself for a thread
// or a forum post (the caller resolves the thread to its parent);
// categoryId is that channel's category, or null.
export interface DiscordMessagePlace {
  botId: string;
  guildId: string;
  channelId: string;
  categoryId: string | null;
}

export interface DiscordRoutes {
  list(userId: string): DiscordRoute[];
  create(userId: string, req: DiscordRouteCreateReq): DiscordRouteResult;
  update(
    userId: string,
    routeId: string,
    req: DiscordRouteUpdateReq,
  ): DiscordRouteResult;
  remove(userId: string, routeId: string): boolean;
  get(userId: string, routeId: string): DiscordRoute | null;
  // The member whose route `routeId` reaches agent `agentId`, or null: the
  // agent's manager first, then each office owner with a bot. A reply finds
  // its route through this, since the route's member need not manage the
  // agent (task 386ec4d6).
  rowMember(agentId: string, routeId: string): string | null;
  // The live routes that reach agent `agentId`, of the members rowMember
  // looks at: the ones a reply from the agent can use (task 682fd65a).
  // readOnly: also the Read only routes, which take no reply.
  routesOf(
    agentId: string,
    opts?: { readOnly?: boolean },
  ): { id: string; name: string }[];
  // The member's routes as stored, with no check of their agents: a read
  // that never writes, for the step-ask predicate.
  rows(userId: string): DiscordRoute[];
  // Why this agent cannot be a route's agent for this member now, or null.
  // A PolicyFailure: the rules made no choice; each caller answers it on
  // purpose and nothing is marked dead.
  agentProblem(
    userId: string,
    agentId: string,
  ): DiscordRouteDead | null | PolicyFailure;
  // The live route of the same bot for a message: the channel route, else
  // the category route, else the server route. Null when none.
  forPlace(userId: string, place: DiscordMessagePlace): DiscordRoute | null;
  // The live routes of one bot.
  forBot(userId: string, botId: string): DiscordRoute[];
  // Re-reads the route's agent; marks the route dead and returns the reason.
  check(
    userId: string,
    route: DiscordRoute,
  ): DiscordRouteDead | null | PolicyFailure;
  // The agent was killed or got another manager or access stop: every route
  // of any member to it is checked, so a route that stops fitting is dead at
  // once and a revive does not bring it back.
  checkAgent(agentId: string): void;
  // Checks each route of the member (after they lose the office owner role
  // or a room grant).
  checkMember(userId: string): void;
  // Checks every route of every member with a routes file, one member at a
  // time (a member whose file fails is logged and skipped): the boot sweep,
  // after the agents and rooms are restored.
  checkAll(): void;
  // The bot was removed: its routes go.
  removeBot(userId: string, botId: string): void;
}

type Refusal = { ok: false; status: 400 | 404 | 409 | 500; error: string };

const refuse = (status: 400 | 404 | 409 | 500, error: string): Refusal => ({
  ok: false,
  status,
  error,
});

const isScope = (v: unknown): v is DiscordRouteScope =>
  v === "channel" || v === "category" || v === "server";
const isTrigger = (v: unknown): v is DiscordRouteTrigger =>
  v === "all" || v === "mention";
const isReplyMode = (v: unknown): v is DiscordReplyMode =>
  v === "bot" || v === "read" || v === "ask";

// A new route listens to mentions and replies only: a category or a whole
// server on "all" would wake the agent on every message there. It is Read
// only, as on WhatsApp.
const DEFAULT_TRIGGER: DiscordRouteTrigger = "mention";
const DEFAULT_REPLY_MODE: DiscordReplyMode = "read";

type SettingKey = "trigger" | "replyMode" | "prefix" | "includeBots" | "react";

// The settings of a create or an update, checked: the keys to set and the
// keys to delete (false and a blank prefix are the default, stored as no
// key), or a refusal. The messaging-route step checks its `set` with it
// (server/step-asks-messaging.ts).
export function discordRouteSettings(req: {
  trigger?: unknown;
  replyMode?: unknown;
  prefix?: unknown;
  includeBots?: unknown;
  react?: unknown;
}): { ok: true; set: Partial<DiscordRoute>; clear: SettingKey[] } | Refusal {
  const set: Partial<DiscordRoute> = {};
  const clear: SettingKey[] = [];
  if (req.trigger !== undefined) {
    if (!isTrigger(req.trigger))
      return refuse(400, "trigger must be all or mention");
    set.trigger = req.trigger;
  }
  if (req.replyMode !== undefined) {
    if (!isReplyMode(req.replyMode))
      return refuse(400, "replyMode must be bot, read or ask");
    set.replyMode = req.replyMode;
  }
  for (const key of ["includeBots", "react"] as const) {
    if (req[key] === undefined) continue;
    if (typeof req[key] !== "boolean")
      return refuse(400, `${key} must be true or false`);
    if (req[key]) set[key] = true;
    else clear.push(key);
  }
  if (req.prefix !== undefined) {
    const prefix =
      typeof req.prefix === "string"
        ? normaliseDiscordPrefix(req.prefix)
        : null;
    if (prefix === null)
      return refuse(
        400,
        `prefix must be at most ${WHATSAPP_PREFIX_MAX} characters on one line`,
      );
    if (prefix) set.prefix = prefix;
    else clear.push("prefix");
  }
  return { ok: true, set, clear };
}

// Why the target is not a place of the scope's kind in a server the bot
// sees, or null. awaited: the server's list has not come yet.
function targetProblem(
  guilds: DiscordGuildSeen[] | null,
  awaited: boolean,
  req: { guildId: unknown; scope: DiscordRouteScope; targetId: unknown },
): string | null {
  if (guilds === null || awaited) return "the bot is not connected yet";
  const guild = guilds.find((g) => g.id === req.guildId);
  if (!guild) return "the bot is not in this server";
  if (req.scope === "server")
    return req.targetId === guild.id ? null : "not this server";
  const channel = guild.channels.find((c) => c.id === req.targetId);
  if (!channel) return "the bot does not see this channel";
  if (req.scope === "category")
    return channel.kind === "category" ? null : "not a category";
  return channel.kind === "text" || channel.kind === "forum"
    ? null
    : "not a text or forum channel";
}

// Routes are read from disk at each call: the files are small.
export function createDiscordRoutes(deps: DiscordRoutesDeps): DiscordRoutes {
  const read = (userId: string) => readDiscordRoutes(deps.stateRoot, userId);
  // Every change of a member's routes tells deps.onChange.
  const write = (userId: string, routes: DiscordRoute[]) => {
    writeDiscordRoutes(deps.stateRoot, userId, routes);
    deps.onChange(userId);
  };

  // sender.route (server/policy/senders.ts): the agent exists, is the
  // member's own or the member is an office owner, is not at Chat, and is in
  // a room the member reaches (Isomux PM, 2026-12-06).
  function agentProblem(
    userId: string,
    agentId: unknown,
  ): DiscordRouteDead | null | PolicyFailure {
    const agent = typeof agentId === "string" ? deps.agent(agentId) : null;
    return routeAgentProblem(userId, {
      agent,
      isOfficeOwner: () => deps.isOfficeOwner(userId),
      roomAccess: () =>
        typeof agentId === "string" &&
        deps.memberReachesAgentRoom(userId, agentId),
    });
  }

  const AGENT_ERRORS: Record<DiscordRouteDead, string> = {
    agent_gone: "no such agent",
    agent_not_yours:
      "the agent must be one you manage; an office owner may pick any agent",
    agent_chat_only: "an agent at Chat stop cannot reply",
    agent_out_of_rooms:
      "the agent is in a room you cannot access; ask an office owner to move it to one of your rooms or to give you access to its room",
  };

  const live = (userId: string) => read(userId).filter((r) => !r.dead);

  const routes: DiscordRoutes = {
    // Each route's agent is checked again, so a dead route shows as dead.
    list(userId) {
      routes.checkMember(userId);
      return read(userId);
    },

    create(userId, req) {
      const name =
        typeof req.name === "string"
          ? normaliseDiscordRouteName(req.name)
          : null;
      if (name === null)
        return refuse(400, "name must be 1 to 60 characters on one line");
      if (!isScope(req.scope))
        return refuse(400, "scope must be channel, category or server");
      const settings = discordRouteSettings(req);
      if (!settings.ok) return settings;
      const problem = agentProblem(userId, req.agentId);
      if (isPolicyFailure(problem)) return refuse(500, problem.failure);
      if (problem) return refuse(400, AGENT_ERRORS[problem]);
      if (
        typeof req.botId !== "string" ||
        !deps.botIds(userId).includes(req.botId)
      )
        return refuse(400, "no such bot");
      const awaited =
        typeof req.guildId === "string" &&
        deps.guildAwaited(req.botId, req.guildId);
      const where = targetProblem(deps.guilds(req.botId), awaited, req);
      if (where) return refuse(400, where);
      const file = read(userId);
      if (
        file.some(
          (r) =>
            r.botId === req.botId &&
            r.scope === req.scope &&
            r.targetId === req.targetId,
        )
      )
        return refuse(409, "this place already has a route");
      if (file.length >= DISCORD_ROUTES_MAX)
        return refuse(409, `at most ${DISCORD_ROUTES_MAX} routes`);
      const route: DiscordRoute = {
        id: deps.newId(),
        botId: req.botId,
        guildId: req.guildId,
        scope: req.scope,
        targetId: req.targetId,
        name,
        agentId: req.agentId,
        trigger: DEFAULT_TRIGGER,
        replyMode: DEFAULT_REPLY_MODE,
        createdAt: deps.now(),
        ...settings.set,
      };
      write(userId, [...file, route]);
      return { ok: true, route };
    },

    update(userId, routeId, req) {
      const file = read(userId);
      const index = file.findIndex((r) => r.id === routeId);
      if (index < 0) return refuse(404, "no such route");
      const next: DiscordRoute = { ...file[index] };
      if (req.name !== undefined) {
        const name =
          typeof req.name === "string"
            ? normaliseDiscordRouteName(req.name)
            : null;
        if (name === null)
          return refuse(400, "name must be 1 to 60 characters on one line");
        next.name = name;
      }
      if (req.agentId !== undefined) {
        if (typeof req.agentId !== "string")
          return refuse(400, "no such agent");
        next.agentId = req.agentId;
      }
      const settings = discordRouteSettings(req);
      if (!settings.ok) return settings;
      Object.assign(next, settings.set);
      for (const key of settings.clear) delete next[key];
      const problem = agentProblem(userId, next.agentId);
      if (isPolicyFailure(problem)) return refuse(500, problem.failure);
      if (problem) return refuse(400, AGENT_ERRORS[problem]);
      // A route that passes the checks again is live again.
      delete next.dead;
      file[index] = next;
      write(userId, file);
      return { ok: true, route: next };
    },

    remove(userId, routeId) {
      const file = read(userId);
      const kept = file.filter((r) => r.id !== routeId);
      if (kept.length === file.length) return false;
      write(userId, kept);
      removePosted(discordMemberDir(deps.stateRoot, userId), routeId);
      return true;
    },

    get: (userId, routeId) =>
      read(userId).find((r) => r.id === routeId) ?? null,

    routesOf(agentId, opts) {
      const manager = deps.agent(agentId)?.userId ?? null;
      const owners = deps
        .membersWithBots()
        .filter((userId) => userId !== manager && deps.isOfficeOwner(userId));
      // A read-only route takes no reply.
      return (manager ? [manager, ...owners] : owners).flatMap((userId) =>
        live(userId)
          .filter(
            (r) =>
              r.agentId === agentId &&
              (opts?.readOnly || r.replyMode !== "read") &&
              routes.check(userId, r) === null,
          )
          .map((r) => ({ id: r.id, name: r.name })),
      );
    },

    rowMember(agentId, routeId) {
      const manager = deps.agent(agentId)?.userId ?? null;
      const owners = deps
        .membersWithBots()
        .filter((userId) => userId !== manager && deps.isOfficeOwner(userId));
      for (const userId of manager ? [manager, ...owners] : owners) {
        if (routes.get(userId, routeId)?.agentId === agentId) return userId;
      }
      return null;
    },

    rows: (userId) => read(userId),

    agentProblem,

    // sender.match decides which live routes cover the place; the most
    // specific of them (channel, category, server; the first in the file
    // within a scope) is the route. Only the routes of the place's bot and
    // guild are asked (lookup economy). A failure of the policy core answers
    // null, never a less specific route: every caller drops or refuses on
    // null.
    forPlace(userId, place) {
      const mine = live(userId).filter(
        (r) => r.botId === place.botId && r.guildId === place.guildId,
      );
      const covering: DiscordRoute[] = [];
      for (const r of mine) {
        const answer = routeCovers(r, place);
        if (answer === true) covering.push(r);
        else if (answer !== false) return null;
      }
      return (
        covering.find((r) => r.scope === "channel") ??
        covering.find((r) => r.scope === "category") ??
        covering.find((r) => r.scope === "server") ??
        null
      );
    },

    forBot: (userId, botId) => live(userId).filter((r) => r.botId === botId),

    check(userId, route) {
      const problem = agentProblem(userId, route.agentId);
      if (!problem) return null;
      // A failure marks nothing dead: the caller answers it.
      if (isPolicyFailure(problem)) return problem;
      if (deps.agentsRestored?.() === false) return problem;
      const file = read(userId);
      const stored = file.find((r) => r.id === route.id);
      if (stored && stored.dead !== problem) {
        stored.dead = problem;
        write(userId, file);
      }
      return problem;
    },

    // Every member with a routes file, with bots or not.
    checkAgent(agentId) {
      for (const userId of listDiscordMembers(deps.stateRoot)) {
        try {
          for (const route of read(userId))
            if (route.agentId === agentId) routes.check(userId, route);
        } catch (err) {
          console.error(`[discord] routes of ${userId} not checked:`, err);
        }
      }
    },

    checkMember(userId) {
      for (const route of read(userId)) routes.check(userId, route);
    },

    checkAll() {
      for (const userId of listDiscordMembers(deps.stateRoot)) {
        try {
          routes.checkMember(userId);
        } catch (err) {
          console.error(`[discord] routes of ${userId} not checked:`, err);
        }
      }
    },

    removeBot(userId, botId) {
      const file = read(userId);
      const kept = file.filter((r) => r.botId !== botId);
      if (kept.length === file.length) return;
      write(userId, kept);
      const dir = discordMemberDir(deps.stateRoot, userId);
      for (const r of file) if (r.botId === botId) removePosted(dir, r.id);
    },
  };
  return routes;
}
