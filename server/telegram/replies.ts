// An agent's reply on a Telegram route, by the route's reply mode, as on
// Discord (server/discord/replies.ts):
//   bot  - goes out at once as the bot (TELEGRAM_SENDS_MAX per route in
//          TELEGRAM_SENDS_WINDOW_MS), and answers the message id
//   read - 409 messaging_read_only
//   ask  - an Inbox ask with Send and Don't send; the member's Send re-checks
//          the route and the bot, then sends
// Checks run in this order: the route is the caller's (else 404, as a miss),
// it is live (409 messaging_route_dead), it can answer (409), then the
// fields (400). The text with the prefix is at most TELEGRAM_REPLY_MAX_CHARS.
//
// Telegram has no nonce, so a Send records its ask in the member's sent ring
// and a second Send sends nothing more.

import { TELEGRAM_APP, type TelegramRoute } from "../../shared/telegram.ts";
import type { AskEntry } from "../../shared/types.ts";
import { isPolicyFailure } from "../policy/schedules.ts";
import type { AskStore } from "../asks.ts";
import type { IdRing } from "../whatsapp/routes-store.ts";
import {
  quoteDraft,
  mayHaveGoneOutOpening,
  notSentAnswer,
  refusalText,
  refusedSendAnswer,
  taggedDraftAnswer,
  uncheckedAnswer,
  type MessagingAnswerResult,
  type SentEarlier,
  type MessagingAnswerInput,
  type MessagingAppReplies,
  type MessagingReplyFailure,
} from "../messaging/replies.ts";
import type { TelegramApiError } from "./api.ts";
import type { TelegramRoutes } from "./routes.ts";
import type { TelegramSupervisor } from "./supervisor.ts";

// Telegram's limit on a message text.
export const TELEGRAM_REPLY_MAX_CHARS = 4096;
export const TELEGRAM_DRAFTS_PER_ROUTE_MAX = 5;
export const TELEGRAM_SENDS_MAX = 20;
export const TELEGRAM_SENDS_WINDOW_MS = 10 * 60_000;
export const TELEGRAM_SEND_OPTION = "Send";
export const TELEGRAM_DONT_SEND_OPTION = "Don't send";

// A Telegram message id: all digits.
const MESSAGE_ID_RE = /^[0-9]{1,15}$/;

export interface TelegramRepliesDeps {
  routes: Pick<TelegramRoutes, "get" | "rowMember" | "check">;
  // The agent as it is now, or null when it is gone.
  agent(agentId: string): { userId: string | null; name: string } | null;
  // Whether the member's bot can send now: connected, not dead.
  botLive(userId: string): boolean;
  supervisor: Pick<TelegramSupervisor, "send">;
  asks: Pick<AskStore, "create" | "listForAgent">;
  // The ask ids whose reply went out, per member.
  sent(userId: string): IdRing;
  now(): number;
}

export type TelegramReplies = MessagingAppReplies;

const fail = (
  status: MessagingReplyFailure["status"],
  code: string,
  error: string,
): MessagingReplyFailure => ({ ok: false, status, code, error });

// The first line of the answer, trimmed, is "Send" in any case.
function isSendAnswer(text: string): boolean {
  const first = text.split(/\r?\n/, 1)[0] ?? "";
  return first.trim().toLowerCase() === TELEGRAM_SEND_OPTION.toLowerCase();
}

const noteAfterFirstLine = (text: string) =>
  text.split(/\r?\n/).slice(1).join("\n").trim();

// The prefix goes on its own line before the text (supervisor.send).
const sentLength = (route: TelegramRoute, text: string) =>
  (route.prefix ? route.prefix.length + 1 : 0) + text.length;

function draftPrompt(routeName: string, text: string) {
  return `Telegram reply to ${JSON.stringify(routeName)}:\n\n${quoteDraft(text)}`;
}

const sentAskKey = (askId: string) => `ask:${askId}`;

// A failed send as the route answers it.
function sendError(
  error: unknown,
  what: "reply" | "message",
): { status: 429 | 502 | 504; code: string; error: string } {
  const kind = (error as TelegramApiError | null)?.kind;
  if (kind === "rate_limited")
    return {
      status: 429,
      code: "too_many_sends",
      error:
        "Telegram is limiting this bot's messages. Wait a minute, then try again.",
    };
  if (kind === "network")
    return {
      status: 504,
      code: "messaging_send_unknown",
      error:
        what === "reply"
          ? "Telegram did not answer in time, so the reply may have gone out. Check the chat before you send it again."
          : "Telegram did not answer in time, so the message may have gone out. Do not send it again.",
    };
  if (kind === "unauthorized")
    return {
      status: 502,
      code: "messaging_not_linked",
      error:
        what === "reply"
          ? "Telegram refused the bot's token. Check Integrations › Messaging, then send again."
          : "Telegram refused the bot's token. Tell the member to check Integrations › Messaging.",
    };
  // Telegram refused what was sent: the same send fails again.
  if (kind === "bad_request")
    return {
      status: 502,
      code: "messaging_send_failed",
      error:
        what === "reply"
          ? "Telegram refused the reply (bad_request), so sending it again fails too."
          : "Telegram refused the message (bad_request), so sending it again fails too. Tell the member.",
    };
  return {
    status: 502,
    code: "messaging_send_failed",
    error:
      what === "reply"
        ? `Telegram did not send the reply (${kind ?? "error"}). Try again.`
        : `Telegram did not send the message (${kind ?? "error"}). Try again.`,
  };
}

const notLinked = (what: "reply" | "message") => ({
  status: 502 as const,
  code: "messaging_not_linked",
  error:
    what === "reply"
      ? "The Telegram bot is not connected. Check Integrations › Messaging, then send again."
      : "The Telegram bot is not connected right now. Try again in a few minutes, and tell the member if it still fails.",
});

export function createTelegramReplies(
  deps: TelegramRepliesDeps,
): TelegramReplies {
  // One answer for every agent that is not the route's: no agent learns
  // which routes exist.
  const notFound = fail(404, "not_found", "no such route");
  // The times of each route's recent sends, by member and route id.
  const sends = new Map<string, number[]>();

  return {
    async reply(agentId, routeId, body) {
      const agent = deps.agent(agentId);
      const userId = deps.routes.rowMember(agentId, routeId);
      const route = userId ? deps.routes.get(userId, routeId) : null;
      if (!agent || !userId || !route || route.agentId !== agentId)
        return notFound;
      const problem = route.dead ?? deps.routes.check(userId, route);
      // A failure of the policy core is a 500 with its code, never "dead".
      if (isPolicyFailure(problem))
        return fail(500, problem.failure, "Isomux could not check the route");
      if (problem)
        return fail(
          409,
          "messaging_route_dead",
          "this route no longer delivers; the member must fix it on the Integrations page",
        );
      if (route.replyMode === "read")
        return fail(
          409,
          "messaging_read_only",
          "this route is read only: you cannot answer in Telegram",
        );
      const { text, channelId, replyTo } = body;
      const room =
        TELEGRAM_REPLY_MAX_CHARS - (route.prefix ? route.prefix.length + 1 : 0);
      if (typeof text !== "string" || text.trim() === "" || text.length > room)
        return fail(
          400,
          "invalid_text",
          `text must be 1 to ${room} characters`,
        );
      if (channelId !== undefined)
        return fail(
          400,
          "invalid_request",
          "channelId is for Discord: a Telegram route is one chat",
        );
      if (
        replyTo !== undefined &&
        (typeof replyTo !== "string" || !MESSAGE_ID_RE.test(replyTo))
      )
        return fail(
          400,
          "invalid_reply_to",
          "replyTo must be a Telegram message id (the messageId of a line)",
        );
      if (!deps.botLive(userId)) return { ok: false, ...notLinked("message") };

      if (route.replyMode === "ask") {
        const open = deps.asks
          .listForAgent(agentId)
          .filter(
            (e) =>
              e.messaging?.app === TELEGRAM_APP &&
              e.messaging.routeId === routeId,
          ).length;
        if (open >= TELEGRAM_DRAFTS_PER_ROUTE_MAX)
          return fail(
            429,
            "too_many_drafts",
            `at most ${TELEGRAM_DRAFTS_PER_ROUTE_MAX} replies to one route wait for the member`,
          );
        const made = deps.asks.create({
          agentId,
          memberUserId: userId,
          prompt: draftPrompt(route.name, text),
          options: [TELEGRAM_SEND_OPTION, TELEGRAM_DONT_SEND_OPTION],
          messaging: {
            app: TELEGRAM_APP,
            routeId,
            text,
            ...(replyTo !== undefined ? { replyTo } : {}),
          },
        });
        if (!made.ok)
          return fail(429, "too_many_asks", "you have too many open asks");
        return { ok: true, askId: made.entry.id };
      }

      const key = `${userId}\n${routeId}`;
      const now = deps.now();
      const recent = (sends.get(key) ?? []).filter(
        (t) => now - t < TELEGRAM_SENDS_WINDOW_MS,
      );
      sends.set(key, recent);
      if (recent.length >= TELEGRAM_SENDS_MAX)
        return fail(
          429,
          "too_many_sends",
          `at most ${TELEGRAM_SENDS_MAX} messages to one route in ${TELEGRAM_SENDS_WINDOW_MS / 60_000} minutes; wait before you send again`,
        );
      // A try counts: one that failed may still have gone out.
      recent.push(now);
      try {
        const sent = await deps.supervisor.send(userId, route, text, replyTo);
        return { ok: true, sent: true, messageId: String(sent.messageId) };
      } catch (error) {
        return { ok: false, ...sendError(error, "message") };
      }
    },

    async answer(
      entry: AskEntry,
      input: MessagingAnswerInput,
      beforeSend: () => void,
    ) {
      const draft = entry.messaging;
      const userId = entry.memberUserId;
      if (!draft || !userId) throw new Error("not a messaging reply draft");
      const route = deps.routes.get(userId, draft.routeId);
      const label = JSON.stringify(route?.name ?? "the route");
      // An earlier Send may have gone out (tasks 6f8bf5b4, 9bc398c2).
      const maybeOut = draft.mayHaveGoneOut === true;
      // In the sent ring, it went out for sure (task 8f46c893).
      const ring = deps.sent(userId);
      const key = sentAskKey(entry.id);
      const earlier: SentEarlier = ring.has(key)
        ? "out"
        : maybeOut
          ? "maybe"
          : "no";

      const tagged = taggedDraftAnswer(
        "Telegram",
        label,
        draft.routeId,
        input,
        earlier,
      );
      if (tagged) return tagged;

      if (input.dismissed || !isSendAnswer(input.text ?? ""))
        return notSentAnswer("Telegram", label, input, earlier);

      const note = noteAfterFirstLine(input.text ?? "");
      const sentText =
        `Sent: your Telegram reply to ${label} went out.` +
        (note ? ` The member added: ${note}` : "");
      // A reply that went out already: say so again.
      if (ring.has(key))
        return {
          kind: "deliver",
          outcome: "replied",
          text: sentText,
          sent: true,
        };

      const gone = (why: string): MessagingAnswerResult =>
        refusedSendAnswer(
          "Telegram",
          label,
          why,
          {
            code: "messaging_route_gone",
            reason:
              "this chat no longer goes to the agent that wrote the reply.",
          },
          maybeOut,
        );
      // The route, the agent and the bot as they are now decide.
      const problem =
        route && !route.dead ? deps.routes.check(userId, route) : null;
      // A failure of the policy core: a refusal with its code, never "that
      // route no longer reaches you".
      if (isPolicyFailure(problem)) return uncheckedAnswer(problem);
      if (
        !route ||
        route.agentId !== entry.agentId ||
        route.dead ||
        problem ||
        route.replyMode === "read" ||
        !deps.agent(entry.agentId)
      )
        return gone("that route no longer reaches you");
      if (!deps.botLive(userId)) return { kind: "fail", ...notLinked("reply") };
      if (sentLength(route, draft.text) > TELEGRAM_REPLY_MAX_CHARS)
        return {
          kind: "deliver",
          outcome: "replied",
          text: maybeOut
            ? `${mayHaveGoneOutOpening("Telegram", label)} It cannot go out again, because with the route's prefix it is now over ${TELEGRAM_REPLY_MAX_CHARS} characters.`
            : `Not sent: with the route's prefix, your Telegram reply to ${label} is over ${TELEGRAM_REPLY_MAX_CHARS} characters.`,
          refusal: {
            status: 409,
            code: "messaging_text_too_long",
            error: refusalText(
              `with the route's prefix, the reply is over ${TELEGRAM_REPLY_MAX_CHARS} characters.`,
              maybeOut,
            ),
          },
        };

      // After every check that can refuse; a throw stops the send (task
      // 9bc398c2).
      beforeSend();
      try {
        await deps.supervisor.send(
          userId,
          route,
          draft.text,
          typeof draft.replyTo === "string" ? draft.replyTo : undefined,
        );
      } catch (error) {
        const failure = sendError(error, "reply");
        return {
          kind: "fail",
          status: failure.status === 429 ? 502 : failure.status,
          code: failure.code,
          error: failure.error,
        };
      }
      ring.add(key);
      return {
        kind: "deliver",
        outcome: "replied",
        text: sentText,
        sent: true,
      };
    },
  };
}
