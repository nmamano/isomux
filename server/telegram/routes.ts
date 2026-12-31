// A member's Telegram routes: the chats that reach an agent.
//
// A route is added only for a chat the bot has seen (or an id the member
// pastes from the Telegram app), and its agent is one the member manages. A
// chat is one row: two agents in one chat would each answer the other's
// messages, so the second add is refused, and pointing an existing row at a
// different agent is a `PATCH`.

import type { PolicyFailure } from "../policy/core.ts";
import { isPolicyFailure } from "../policy/schedules.ts";
import { routeAgentProblem } from "../policy/senders.ts";
import type { AgentAccess } from "../../shared/agent-access.ts";
import {
  isTelegramChatId,
  normaliseTelegramPrefix,
  normaliseTelegramRouteName,
  TELEGRAM_ROUTE_NAME_MAX,
  TELEGRAM_DEFAULT_REPLY_MODE,
  TELEGRAM_ROUTES_MAX,
  type TelegramRoute,
  type TelegramRouteProblem,
  type TelegramRouteCreateReq,
  type TelegramRouteUpdateReq,
} from "../../shared/telegram.ts";
import { removePosted } from "../messaging/posted.ts";
import { readRoutes, telegramMemberDir, writeRoutes } from "./store.ts";

export interface TelegramRoutesDeps {
  stateRoot: string;
  now(): number;
  newId(): string;
  agent(
    agentId: string,
  ): { userId: string | null; access: AgentAccess; name: string } | null;
  // False while the boot still restores the agents: until then a missing agent
  // may only not be back yet, so check() marks nothing. Absent: always true.
  agentsRestored?(): boolean;
  isOfficeOwner(userId: string): boolean;
  // The member reaches the agent's room as its direct message to the agent
  // would (row 2's room check): a route acts with the member's reach.
  memberReachesAgentRoom(userId: string, agentId: string): boolean;
  // Every member with a stored bot, from disk, so a reply finds its row.
  membersWithBots(): string[];
  // The routes changed: an ask that picks a chat may now be answerable.
  onChange(userId: string): void;
}

export type TelegramRouteResult =
  | { ok: true; route: TelegramRoute }
  | { ok: false; status: 400 | 404 | 409 | 500; error: string };

export interface TelegramRoutes {
  list(userId: string): TelegramRoute[];
  create(userId: string, req: TelegramRouteCreateReq): TelegramRouteResult;
  update(
    userId: string,
    routeId: string,
    req: TelegramRouteUpdateReq,
  ): TelegramRouteResult;
  remove(userId: string, routeId: string): boolean;
  get(userId: string, routeId: string): TelegramRoute | null;
  // The member whose route `routeId` reaches agent `agentId`, or null.
  rowMember(agentId: string, routeId: string): string | null;
  // A group became a supergroup, and Telegram gave it a new chat id: the
  // route of chat `from` moves to chat `to`. False, and no change, when
  // there is no route of `from`, or `to` already has a route.
  moveChat(userId: string, from: string, to: string): boolean;
  // The member's routes as stored, with no check of their agents: a read
  // that never writes.
  rows(userId: string): TelegramRoute[];
  // The live routes that reach this agent, in every member with a bot.
  // readOnly: also the Read only routes, which take no reply.
  routesOf(
    agentId: string,
    opts?: { readOnly?: boolean },
  ): { id: string; name: string }[];
  // Why this agent cannot be a route's agent for this member now, or null.
  // A PolicyFailure: the rules made no choice; each caller answers it on
  // purpose and nothing is marked dead.
  agentProblem(
    userId: string,
    agentId: string,
  ): TelegramRouteProblem | null | PolicyFailure;
  // Re-reads the route's agent; marks the route dead and returns the reason.
  check(
    userId: string,
    route: TelegramRoute,
  ): TelegramRouteProblem | null | PolicyFailure;
  // The agent was killed or got another manager or access stop: every route
  // of any member to it is checked, so a route that stops fitting is dead at
  // once and a revive does not bring it back.
  checkAgent(agentId: string): void;
  // Checks each route of the member (after they lose the office owner role
  // or a room grant).
  checkMember(userId: string): void;
  // Checks every route of every member with a bot, one member at a time (a
  // member whose file fails is logged and skipped): the boot sweep, after
  // the agents and rooms are restored.
  checkAll(): void;
}

// The settings of a route body (a create, a PATCH, a step's set), checked:
// a reply mode and a prefix that normalises.
export function telegramRouteSettings(req: {
  replyMode?: unknown;
  prefix?: unknown;
}): { ok: true } | { ok: false; error: string } {
  if (
    req.replyMode !== undefined &&
    req.replyMode !== "bot" &&
    req.replyMode !== "read" &&
    req.replyMode !== "ask"
  )
    return { ok: false, error: "replyMode must be bot, read or ask" };
  if (
    req.prefix !== undefined &&
    (typeof req.prefix !== "string" ||
      normaliseTelegramPrefix(req.prefix) === null)
  )
    return { ok: false, error: "the prefix has unsafe characters" };
  return { ok: true };
}

const PROBLEM_TEXT: Record<TelegramRouteProblem, string> = {
  agent_gone: "that agent does not exist",
  agent_not_yours: "that agent belongs to another member",
  agent_chat_only: "that agent is limited to Chat",
  agent_out_of_rooms:
    "the agent is in a room you cannot access; ask an office owner to move it to one of your rooms or to give you access to its room",
};

export function createTelegramRoutes(deps: TelegramRoutesDeps): TelegramRoutes {
  function rows(userId: string): TelegramRoute[] {
    return readRoutes(deps.stateRoot, userId);
  }

  // Why this agent cannot be a route's agent for this member, or null.
  // sender.route (server/policy/senders.ts): the agent exists, is the
  // member's own or the member is an office owner, is not at Chat, and is in
  // a room the member reaches.
  function agentProblem(
    userId: string,
    agentId: string,
  ): TelegramRouteProblem | null | PolicyFailure {
    const agent = typeof agentId === "string" ? deps.agent(agentId) : null;
    return routeAgentProblem(userId, {
      agent,
      isOfficeOwner: () => deps.isOfficeOwner(userId),
      roomAccess: () =>
        typeof agentId === "string" &&
        deps.memberReachesAgentRoom(userId, agentId),
    });
  }

  function save(userId: string, next: TelegramRoute[]): void {
    writeRoutes(deps.stateRoot, userId, next);
    deps.onChange(userId);
  }

  const routes: TelegramRoutes = {
    // Each route's agent is checked again, so a dead route shows as dead.
    list(userId) {
      routes.checkMember(userId);
      return rows(userId);
    },

    create(userId, req) {
      const chat = req.chat.trim();
      if (!isTelegramChatId(chat))
        return { ok: false, status: 400, error: "not a chat id" };
      const name = normaliseTelegramRouteName(req.name);
      if (!name)
        return {
          ok: false,
          status: 400,
          error: `a name is required, up to ${TELEGRAM_ROUTE_NAME_MAX} characters`,
        };
      const prefix =
        req.prefix === undefined ? null : normaliseTelegramPrefix(req.prefix);
      if (req.prefix !== undefined && prefix === null)
        return {
          ok: false,
          status: 400,
          error: "the prefix has unsafe characters",
        };
      const problem = agentProblem(userId, req.agentId);
      if (isPolicyFailure(problem))
        return { ok: false, status: 500, error: problem.failure };
      if (problem)
        return { ok: false, status: 400, error: PROBLEM_TEXT[problem] };
      const existing = rows(userId);
      if (existing.some((row) => row.chat === chat))
        return {
          ok: false,
          status: 409,
          error: "that chat already has a route",
        };
      if (existing.length >= TELEGRAM_ROUTES_MAX)
        return {
          ok: false,
          status: 409,
          error: `at most ${TELEGRAM_ROUTES_MAX} routes`,
        };
      const route: TelegramRoute = {
        id: deps.newId(),
        chat,
        name,
        agentId: req.agentId,
        createdAt: deps.now(),
        replyMode: req.replyMode ?? TELEGRAM_DEFAULT_REPLY_MODE,
        ...(prefix === null ? {} : { prefix }),
      };
      save(userId, [...existing, route]);
      return { ok: true, route };
    },

    update(userId, routeId, req) {
      const existing = rows(userId);
      const index = existing.findIndex((row) => row.id === routeId);
      if (index < 0) return { ok: false, status: 404, error: "no such route" };
      const current = existing[index];
      const next: TelegramRoute = { ...current };
      if (req.name !== undefined) {
        const name = normaliseTelegramRouteName(req.name);
        if (!name) return { ok: false, status: 400, error: "bad name" };
        next.name = name;
      }
      if (req.agentId !== undefined) next.agentId = req.agentId;
      if (req.prefix !== undefined) {
        const prefix = normaliseTelegramPrefix(req.prefix);
        if (prefix === null)
          return {
            ok: false,
            status: 400,
            error: "the prefix has unsafe characters",
          };
        if (prefix === "") delete next.prefix;
        else next.prefix = prefix;
      }
      if (req.replyMode !== undefined) next.replyMode = req.replyMode;
      const problem = agentProblem(userId, next.agentId);
      if (isPolicyFailure(problem))
        return { ok: false, status: 500, error: problem.failure };
      if (problem)
        return { ok: false, status: 400, error: PROBLEM_TEXT[problem] };
      // A route that passes the check again is live again.
      delete next.dead;
      const all = [...existing];
      all[index] = next;
      save(userId, all);
      return { ok: true, route: next };
    },

    remove(userId, routeId) {
      const existing = rows(userId);
      const next = existing.filter((row) => row.id !== routeId);
      if (next.length === existing.length) return false;
      save(userId, next);
      removePosted(telegramMemberDir(deps.stateRoot, userId), routeId);
      return true;
    },

    get(userId, routeId) {
      return rows(userId).find((row) => row.id === routeId) ?? null;
    },

    rowMember(agentId, routeId) {
      // A route id is minted per member and unique in practice; search the
      // members that have a bot and return the one whose row names the agent.
      for (const userId of deps.membersWithBots()) {
        const row = rows(userId).find((r) => r.id === routeId);
        if (row && row.agentId === agentId) return userId;
      }
      return null;
    },

    routesOf(agentId, opts) {
      const out: { id: string; name: string }[] = [];
      for (const userId of deps.membersWithBots()) {
        for (const row of rows(userId))
          if (
            row.agentId === agentId &&
            !row.dead &&
            (opts?.readOnly || row.replyMode !== "read") &&
            routes.check(userId, row) === null
          )
            out.push({ id: row.id, name: row.name });
      }
      return out;
    },

    moveChat(userId, from, to) {
      if (!isTelegramChatId(to)) return false;
      const existing = rows(userId);
      const index = existing.findIndex((row) => row.chat === from);
      if (index < 0 || existing.some((row) => row.chat === to)) return false;
      const all = [...existing];
      all[index] = { ...existing[index], chat: to };
      save(userId, all);
      return true;
    },

    rows,

    agentProblem,

    check(userId, route) {
      const problem = agentProblem(userId, route.agentId);
      if (!problem) return null;
      // A failure marks nothing dead: the caller answers it.
      if (isPolicyFailure(problem)) return problem;
      if (deps.agentsRestored?.() === false) return problem;
      const all = rows(userId);
      const stored = all.find((r) => r.id === route.id);
      if (stored && stored.dead !== problem) {
        stored.dead = problem;
        save(userId, all);
      }
      return problem;
    },

    // Every member with a bot: a disconnect deletes the member's routes.
    checkAgent(agentId) {
      for (const userId of deps.membersWithBots()) {
        try {
          for (const route of rows(userId))
            if (route.agentId === agentId) routes.check(userId, route);
        } catch (err) {
          console.error(`[telegram] routes of ${userId} not checked:`, err);
        }
      }
    },

    checkMember(userId) {
      for (const route of rows(userId)) routes.check(userId, route);
    },

    checkAll() {
      for (const userId of deps.membersWithBots()) {
        try {
          routes.checkMember(userId);
        } catch (err) {
          console.error(`[telegram] routes of ${userId} not checked:`, err);
        }
      }
    },
  };
  return routes;
}
