// Telegram handlers (opIds telegram.*, telegramRoutes.*).
//
// The caller's own bot and rows only: the route table passes a signed-in
// member (user:self), never an agent or an owner acting for another member.
// The bot token goes in and never comes out.

import { fail, noContent, ok, type RouteHandler } from "../executor.ts";
import {
  isTelegramBotToken,
  type TelegramConnectReq,
  type TelegramRouteCreateReq,
  type TelegramRouteUpdateReq,
} from "../../../shared/telegram.ts";
import type { TelegramSupervisor } from "../../telegram/supervisor.ts";
import type { TelegramRoutes } from "../../telegram/routes.ts";

export interface TelegramDeps {
  supervisor: TelegramSupervisor;
  routes: TelegramRoutes;
}

const CONNECT_ERROR_CODES: Record<string, string> = {
  token_refused: "telegram_token_refused",
  check_failed: "telegram_check_failed",
  bot_taken: "telegram_bot_taken",
};

const ROUTE_ERROR_CODES = {
  400: "invalid_request",
  404: "not_found",
  409: "telegram_busy",
} as const;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function parseConnect(body: unknown): TelegramConnectReq | null {
  if (!isObject(body)) return null;
  const { token } = body;
  if (typeof token !== "string" || !isTelegramBotToken(token)) return null;
  return { token: token.trim() };
}

function parseCreate(body: unknown): TelegramRouteCreateReq | null {
  if (!isObject(body)) return null;
  const { chat, name, agentId, prefix } = body;
  if (
    typeof chat !== "string" ||
    typeof name !== "string" ||
    typeof agentId !== "string"
  )
    return null;
  return {
    chat,
    name,
    agentId,
    ...(typeof prefix === "string" ? { prefix } : {}),
  };
}

function parseUpdate(body: unknown): TelegramRouteUpdateReq | null {
  if (!isObject(body)) return null;
  const { name, agentId, prefix } = body;
  if (name === undefined && agentId === undefined && prefix === undefined)
    return null;
  return {
    ...(typeof name === "string" ? { name } : {}),
    ...(typeof agentId === "string" ? { agentId } : {}),
    ...(typeof prefix === "string" ? { prefix } : {}),
  };
}

export function telegramHandlers(
  deps: TelegramDeps,
): Record<string, RouteHandler> {
  return {
    "telegram.status": (ctx) => {
      const userId = ctx.identity.userId;
      if (!userId) return fail(403, "forbidden");
      return ok(deps.supervisor.status(userId));
    },

    "telegram.connect": async (ctx) => {
      const userId = ctx.identity.userId;
      if (!userId) return fail(403, "forbidden");
      const req = parseConnect(ctx.body);
      if (!req)
        return fail(
          400,
          "invalid_request",
          "send the bot token, as 123456789:… from @BotFather",
        );
      try {
        return ok(await deps.supervisor.connect(userId, req.token));
      } catch (error) {
        const kind =
          error instanceof Error && "kind" in error
            ? String((error as { kind?: unknown }).kind)
            : "check_failed";
        const code =
          kind === "unauthorized" ? "token_refused" : "check_failed";
        return fail(400, CONNECT_ERROR_CODES[code], kind);
      }
    },

    "telegram.disconnect": (ctx) => {
      const userId = ctx.identity.userId;
      if (!userId) return fail(403, "forbidden");
      deps.supervisor.disconnect(userId);
      return noContent();
    },

    "telegram.chats": (ctx) => {
      const userId = ctx.identity.userId;
      if (!userId) return fail(403, "forbidden");
      return ok(deps.supervisor.chatsSeen(userId));
    },

    "telegramRoutes.list": (ctx) => {
      const userId = ctx.identity.userId;
      if (!userId) return fail(403, "forbidden");
      return ok(deps.routes.list(userId));
    },

    "telegramRoutes.create": (ctx) => {
      const userId = ctx.identity.userId;
      if (!userId) return fail(403, "forbidden");
      const req = parseCreate(ctx.body);
      if (!req) return fail(400, "invalid_request");
      const res = deps.routes.create(userId, req);
      return res.ok
        ? ok(res.route)
        : fail(res.status, ROUTE_ERROR_CODES[res.status], res.error);
    },

    "telegramRoutes.update": (ctx) => {
      const userId = ctx.identity.userId;
      if (!userId) return fail(403, "forbidden");
      const routeId = ctx.params?.routeId;
      if (!routeId) return fail(400, "invalid_request");
      const req = parseUpdate(ctx.body);
      if (!req) return fail(400, "invalid_request");
      deps.supervisor.setRoutes(userId);
      const res = deps.routes.update(userId, routeId, req);
      return res.ok
        ? ok(res.route)
        : fail(res.status, ROUTE_ERROR_CODES[res.status], res.error);
    },

    "telegramRoutes.delete": (ctx) => {
      const userId = ctx.identity.userId;
      if (!userId) return fail(403, "forbidden");
      const routeId = ctx.params?.routeId;
      if (!routeId) return fail(400, "invalid_request");
      if (!deps.routes.remove(userId, routeId))
        return fail(404, "not_found");
      return noContent();
    },
  };
}
