// An agent's reply on a Telegram route.
//
// This slice sends directly: Telegram's own client shows the message, and the
// member asked for the loop that works rather than a second confirmation step.
// The draft-and-confirm path that WhatsApp uses is a later slice; until then
// `answer` says so in one code rather than pretending a draft existed.
//
// A route id belongs to exactly one member, found by searching the members
// with a bot. Every check runs after that lookup, so an agent that guesses a
// route id learns nothing but "no such route".

import type { TelegramApiError } from "./api.ts";
import type { TelegramRoutes } from "./routes.ts";
import type { TelegramSupervisor } from "./supervisor.ts";
import type {
  MessagingAnswerResult,
  MessagingAppReplies,
  MessagingReplyBody,
  MessagingReplyResult,
} from "../messaging/replies.ts";

export const TELEGRAM_REPLY_MAX = 4_000;
export const TELEGRAM_REPLY_PER_MINUTE = 20;

export interface TelegramRepliesDeps {
  routes: TelegramRoutes;
  supervisor: TelegramSupervisor;
  now(): number;
}

export type TelegramReplies = MessagingAppReplies;

const notFound: MessagingReplyResult = {
  ok: false,
  status: 404,
  code: "not_found",
  error: "no such route",
};

export function createTelegramReplies(
  deps: TelegramRepliesDeps,
): TelegramReplies {
  // A counter window per route: a runaway agent cannot empty a chat, and the
  // member sees one refusal instead of a hundred messages.
  const windows = new Map<string, { at: number; count: number }>();

  function overRate(routeId: string): boolean {
    const now = deps.now();
    const window = windows.get(routeId);
    if (!window || now - window.at > 60_000) {
      windows.set(routeId, { at: now, count: 1 });
      return false;
    }
    window.count += 1;
    return window.count > TELEGRAM_REPLY_PER_MINUTE;
  }

  return {
    async reply(agentId, routeId, body: MessagingReplyBody) {
      const userId = deps.routes.rowMember(agentId, routeId);
      if (!userId) return notFound;
      const route = deps.routes.get(userId, routeId);
      if (!route || route.dead) return notFound;
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text)
        return {
          ok: false,
          status: 400,
          code: "invalid_field",
          error: "text is required",
        };
      if (text.length > TELEGRAM_REPLY_MAX)
        return {
          ok: false,
          status: 400,
          code: "invalid_field",
          error: `text is longer than ${TELEGRAM_REPLY_MAX} characters`,
        };
      if (overRate(routeId))
        return {
          ok: false,
          status: 429,
          code: "telegram_busy",
          error: "too many messages to this chat in a minute",
        };
      try {
        const sent = await deps.supervisor.send(userId, route, text);
        return { ok: true, sent: true, messageId: String(sent.messageId) };
      } catch (error) {
        const kind = (error as TelegramApiError | undefined)?.kind;
        if (kind === "rate_limited")
          return {
            ok: false,
            status: 429,
            code: "telegram_busy",
            error: "Telegram is rate-limiting this bot",
          };
        if (kind === "network")
          return {
            ok: false,
            status: 504,
            code: "telegram_unreachable",
            error: "Telegram did not answer",
          };
        return {
          ok: false,
          status: 502,
          code: "telegram_refused",
          error: error instanceof Error ? error.message.slice(0, 200) : "refused",
        };
      }
    },

    async answer(
      _entry,
      _input,
    ): Promise<MessagingAnswerResult> {
      // No Telegram draft exists in this slice, so nothing to confirm.
      return {
        kind: "fail",
        status: 409,
        code: "telegram_no_draft",
        error: "Telegram replies are sent directly",
      };
    },
  };
}
