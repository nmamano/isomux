// A member's Telegram routes: the chats that reach an agent.
//
// A route is added only for a chat the bot has seen (or an id the member
// pastes from the Telegram app), and its agent is one the member manages. A
// chat is one row: two agents in one chat would each answer the other's
// messages, so the second add is refused, and pointing an existing row at a
// different agent is a `PATCH`.

import type { AgentAccess } from "../../shared/agent-access.ts";
import {
  isTelegramChatId,
  normaliseTelegramPrefix,
  normaliseTelegramRouteName,
  TELEGRAM_ROUTE_NAME_MAX,
  TELEGRAM_ROUTES_MAX,
  type TelegramRoute,
  type TelegramRouteCreateReq,
  type TelegramRouteUpdateReq,
} from "../../shared/telegram.ts";
import { readRoutes, writeRoutes } from "./store.ts";

export interface TelegramRoutesDeps {
  stateRoot: string;
  now(): number;
  newId(): string;
  agent(
    agentId: string,
  ): { userId: string | null; access: AgentAccess; name: string } | null;
  isOfficeOwner(userId: string): boolean;
  // Every member with a stored bot, from disk, so a reply finds its row.
  membersWithBots(): string[];
  // The routes changed: an ask that picks a chat may now be answerable.
  onChange(userId: string): void;
}

export type TelegramRouteResult =
  | { ok: true; route: TelegramRoute }
  | { ok: false; status: 400 | 404 | 409; error: string };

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
  // The live route of one chat.
  forChat(userId: string, chat: string): TelegramRoute | null;
  // The live routes that reach this agent, in every member with a bot.
  routesOf(agentId: string): { id: string; name: string }[];
  // Why this agent cannot be a route's agent for this member now, or null.
  agentProblem(userId: string, agentId: string): string | null;
}

export function createTelegramRoutes(
  deps: TelegramRoutesDeps,
): TelegramRoutes {
  function rows(userId: string): TelegramRoute[] {
    return readRoutes(deps.stateRoot, userId);
  }

  function checkAgent(userId: string, agentId: string): string | null {
    const agent = deps.agent(agentId);
    if (!agent) return "that agent does not exist";
    // An office owner reaches every agent; anyone else only their own.
    if (agent.userId !== userId && !deps.isOfficeOwner(userId))
      return "that agent belongs to another member";
    if (agent.access === "chat") return "that agent is limited to Chat";
    return null;
  }

  function save(userId: string, next: TelegramRoute[]): void {
    writeRoutes(deps.stateRoot, userId, next);
    deps.onChange(userId);
  }

  return {
    list(userId) {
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
        return { ok: false, status: 400, error: "the prefix has unsafe characters" };
      const agentProblem = checkAgent(userId, req.agentId);
      if (agentProblem) return { ok: false, status: 400, error: agentProblem };
      const existing = rows(userId);
      if (existing.some((row) => row.chat === chat))
        return { ok: false, status: 409, error: "that chat already has a route" };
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
      if (req.agentId !== undefined) {
        const agentProblem = checkAgent(userId, req.agentId);
        if (agentProblem) return { ok: false, status: 400, error: agentProblem };
        next.agentId = req.agentId;
      }
      if (req.prefix !== undefined) {
        const prefix = normaliseTelegramPrefix(req.prefix);
        if (prefix === null)
          return { ok: false, status: 400, error: "the prefix has unsafe characters" };
        if (prefix === "") delete next.prefix;
        else next.prefix = prefix;
      }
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

    routesOf(agentId) {
      const out: { id: string; name: string }[] = [];
      for (const userId of deps.membersWithBots()) {
        for (const row of rows(userId))
          if (row.agentId === agentId && !row.dead)
            out.push({ id: row.id, name: row.name });
      }
      return out;
    },

    forChat(userId, chat) {
      const row = rows(userId).find((r) => r.chat === chat) ?? null;
      return row && !row.dead ? row : null;
    },

    agentProblem(userId, agentId) {
      return checkAgent(userId, agentId);
    },
  };
}
