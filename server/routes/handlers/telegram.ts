// Telegram handlers (opIds telegram.*, telegramRoutes.*).
//
// The caller's own bot and routes only, as Discord's: the member by cookie,
// or their privileged agent acting for them (discordSelf, as Discord); never an API
// token or an owner acting for another member. Only the member connects with
// a raw token (user:self); an agent asks for one with a telegram-bot value
// request. The bot token goes in and never comes out.

import { fail, noContent, ok, type RouteHandler } from "../executor.ts";
import {
  isTelegramBotToken,
  type TelegramConnectReq,
  type TelegramReplyMode,
  type TelegramRouteCreateReq,
  type TelegramRouteUpdateReq,
} from "../../../shared/telegram.ts";
import type { TelegramSupervisor } from "../../telegram/supervisor.ts";
import { MemberClosedError } from "../../member-removal.ts";
import type {
  TelegramRouteResult,
  TelegramRoutes,
} from "../../telegram/routes.ts";

export interface TelegramDeps {
  supervisor: TelegramSupervisor;
  routes: TelegramRoutes;
}

const CONNECT_ERROR_CODES: Record<string, string> = {
  token_refused: "telegram_token_refused",
  check_failed: "telegram_check_failed",
  bot_taken: "telegram_bot_taken",
};

// A connect refusal as the route answers it: the code and the status.
export function telegramConnectFailure(error: unknown): {
  status: 400 | 409;
  code: string;
} {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "bot_taken")
    return { status: 409, code: CONNECT_ERROR_CODES.bot_taken };
  const kind = (error as { kind?: unknown } | null)?.kind;
  return {
    status: 400,
    code:
      kind === "unauthorized"
        ? CONNECT_ERROR_CODES.token_refused
        : CONNECT_ERROR_CODES.check_failed,
  };
}

const REPLY_MODES: ReadonlySet<string> = new Set(["bot", "read", "ask"]);

// A replyMode field: absent, or one of the modes. Undefined when it is bad.
function replyModeOf(
  value: unknown,
): { replyMode?: TelegramReplyMode } | undefined {
  if (value === undefined) return {};
  return typeof value === "string" && REPLY_MODES.has(value)
    ? { replyMode: value as TelegramReplyMode }
    : undefined;
}

const ROUTE_ERROR_CODES = {
  400: "invalid_request",
  404: "not_found",
  409: "telegram_busy",
} as const;

function routeResult(res: TelegramRouteResult) {
  if (res.ok) return ok(res.route);
  // A failure of the policy core: a 500 with its code (res.error).
  if (res.status === 500) return fail(500, res.error);
  return fail(res.status, ROUTE_ERROR_CODES[res.status], res.error);
}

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
  const mode = replyModeOf(body.replyMode);
  if (
    typeof chat !== "string" ||
    typeof name !== "string" ||
    typeof agentId !== "string" ||
    !mode
  )
    return null;
  return {
    chat,
    name,
    agentId,
    ...(typeof prefix === "string" ? { prefix } : {}),
    ...mode,
  };
}

function parseUpdate(body: unknown): TelegramRouteUpdateReq | null {
  if (!isObject(body)) return null;
  const { name, agentId, prefix } = body;
  const mode = replyModeOf(body.replyMode);
  if (!mode) return null;
  if (
    name === undefined &&
    agentId === undefined &&
    prefix === undefined &&
    mode.replyMode === undefined
  )
    return null;
  return {
    ...(typeof name === "string" ? { name } : {}),
    ...(typeof agentId === "string" ? { agentId } : {}),
    ...(typeof prefix === "string" ? { prefix } : {}),
    ...mode,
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
        if (error instanceof MemberClosedError) throw error;
        const failure = telegramConnectFailure(error);
        return fail(failure.status, failure.code);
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
      return routeResult(deps.routes.create(userId, req));
    },

    "telegramRoutes.update": (ctx) => {
      const userId = ctx.identity.userId;
      if (!userId) return fail(403, "forbidden");
      const routeId = ctx.params?.routeId;
      if (!routeId) return fail(400, "invalid_request");
      const req = parseUpdate(ctx.body);
      if (!req) return fail(400, "invalid_request");
      return routeResult(deps.routes.update(userId, routeId, req));
    },

    "telegramRoutes.delete": (ctx) => {
      const userId = ctx.identity.userId;
      if (!userId) return fail(403, "forbidden");
      const routeId = ctx.params?.routeId;
      if (!routeId) return fail(400, "invalid_request");
      if (!deps.routes.remove(userId, routeId)) return fail(404, "not_found");
      return noContent();
    },
  };
}
