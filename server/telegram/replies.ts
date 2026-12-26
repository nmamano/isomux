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
//
// Files (task 7ba3ea5d): at most TELEGRAM_FILES_MAX paths and
// TELEGRAM_FILES_MAX_BYTES together, taken as server/messaging/reply-files.ts
// says, after the field checks and the send or draft cap. Then every check
// and the cap run again, with no wait before the draft or the count of the
// try. With files the text is the caption of the last file: with the prefix
// and its line break at most TELEGRAM_CAPTION_MAX_CHARS. They go out as
// documents in one call, so a Send is still one try.
//
// An agent's edit or delete of its own message (task bf6e1771):
// server/messaging/changes.ts, with Telegram's checks and calls from here.

import { TELEGRAM_APP, type TelegramRoute } from "../../shared/telegram.ts";
import type { AskEntry, Attachment } from "../../shared/types.ts";
import { isPolicyFailure } from "../policy/schedules.ts";
import type { AskStore } from "../asks.ts";
import {
  quoteDraft,
  mayHaveGoneOutOpening,
  notSentAnswer,
  refusalText,
  refusedSendAnswer,
  sentOpening,
  taggedDraftAnswer,
  uncheckedAnswer,
  type MessagingAnswerResult,
  type SentEarlier,
  type MessagingAnswerInput,
  type MessagingAppChanges,
  type MessagingAppReplies,
  type MessagingReplyFailure,
} from "../messaging/replies.ts";
import type { AgentAccess } from "../../shared/agent-access.ts";
import type { SentIds } from "../messaging/sent-ids.ts";
import {
  filesNotAllowed,
  readReplyCopies,
  replyFilesField,
  takeReplyFiles,
  type ReplyFilePath,
  type ReplyFilesDeps,
  type ReplyFilesLimits,
} from "../messaging/reply-files.ts";
import { createMessageChanges, type ChangeEnd } from "../messaging/changes.ts";
import type { PostedStore } from "../messaging/posted.ts";
import { createRouteLimits } from "../messaging/route-limits.ts";
import { TelegramApiError } from "./api.ts";
import type { TelegramRoutes } from "./routes.ts";
import type { TelegramSupervisor } from "./supervisor.ts";

// Telegram's limit on a message text.
export const TELEGRAM_REPLY_MAX_CHARS = 4096;
export const TELEGRAM_DRAFTS_PER_ROUTE_MAX = 5;
export const TELEGRAM_SENDS_MAX = 20;
export const TELEGRAM_SENDS_WINDOW_MS = 10 * 60_000;
// The files of one reply (task 7ba3ea5d): a media group's limit, and the
// Bot API's upload limit, for all the files together. With files the text is
// the caption of the last one, which Telegram caps.
export const TELEGRAM_FILES_MAX = 10;
export const TELEGRAM_FILES_MAX_BYTES = 50 * 1000 * 1000;
export const TELEGRAM_CAPTION_MAX_CHARS = 1024;
const TELEGRAM_FILES: ReplyFilesLimits = {
  app: "Telegram",
  maxFiles: TELEGRAM_FILES_MAX,
  maxBytes: TELEGRAM_FILES_MAX_BYTES,
  limit: "50 MB",
};
export const TELEGRAM_SEND_OPTION = "Send";
export const TELEGRAM_DONT_SEND_OPTION = "Don't send";

// A Telegram message id: all digits.
const MESSAGE_ID_RE = /^[0-9]{1,15}$/;

export interface TelegramRepliesDeps {
  routes: Pick<TelegramRoutes, "get" | "rowMember" | "check">;
  // The agent as it is now, or null when it is gone. `access` and
  // `privileged` as on the agent's record (agentAccessOf).
  agent(agentId: string): {
    userId: string | null;
    name: string;
    access?: AgentAccess;
    privileged?: boolean;
  } | null;
  // Whether the member's bot can send now: connected, not dead.
  botLive(userId: string): boolean;
  supervisor: Pick<
    TelegramSupervisor,
    "send" | "edit" | "deleteMessages" | "botId"
  >;
  asks: Pick<AskStore, "create" | "listForAgent">;
  // The ask ids whose reply went out, per member.
  sent: SentIds;
  // The messages that agents posted.
  posted: PostedStore;
  // A reply's files (server/messaging/reply-files.ts).
  probeFile: ReplyFilesDeps["probeFile"];
  copyFile: ReplyFilesDeps["copyFile"];
  filePath: ReplyFilePath;
  now(): number;
}

export type TelegramReplies = MessagingAppReplies & MessagingAppChanges;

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

// The most a sent text may be: a message, or with files a caption.
const maxSent = (withFiles: boolean) =>
  withFiles ? TELEGRAM_CAPTION_MAX_CHARS : TELEGRAM_REPLY_MAX_CHARS;

// The most characters a text may have, with the route's prefix taken off.
const textRoom = (route: TelegramRoute, withFiles: boolean) =>
  maxSent(withFiles) - sentLength(route, "");

function draftPrompt(routeName: string, text: string) {
  return `Telegram reply to ${JSON.stringify(routeName)}:\n\n${quoteDraft(text)}`;
}

const sentAskKey = (askId: string) => `ask:${askId}`;

// A failed send as the route answers it. withFiles: the send carried files.
function sendError(
  error: unknown,
  what: "reply" | "message",
  withFiles = false,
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
  if (kind === "bad_request") {
    const sent = `the ${what}${withFiles ? " or its files" : ""}`;
    return {
      status: 502,
      code: "messaging_send_failed",
      error:
        what === "reply"
          ? `Telegram refused ${sent} (bad_request), so sending it again fails too.`
          : `Telegram refused ${sent} (bad_request), so sending it again fails too. Tell the member.`,
    };
  }
  return {
    status: 502,
    code: "messaging_send_failed",
    error:
      what === "reply"
        ? `Telegram did not send the reply (${kind ?? "error"}). Try again.`
        : `Telegram did not send the message (${kind ?? "error"}). Try again.`,
  };
}

// How a failed edit or delete ended, by Telegram's words. A 5xx may have gone
// through, as no answer. Another error than Telegram's comes before the call.
function changeEnd(error: unknown): ChangeEnd {
  if (!(error instanceof TelegramApiError)) return { end: "not_linked" };
  const { kind, description } = error;
  if (kind === "unauthorized" || kind === "rate_limited") return { end: kind };
  if (kind === "network" || kind === "server") return { end: "unknown" };
  if (/message to (edit|delete) not found/i.test(description))
    return { end: "gone" };
  return {
    end: "refused",
    why: /message can't be deleted/i.test(description)
      ? "a bot can delete a message in the first 48 hours, and later only as an admin of the group"
      : description.replace(/^(Bad Request|Forbidden): |\.+$/g, ""),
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
  const limits = createRouteLimits({
    app: TELEGRAM_APP,
    asks: deps.asks,
    maxSends: TELEGRAM_SENDS_MAX,
    windowMs: TELEGRAM_SENDS_WINDOW_MS,
    maxDrafts: TELEGRAM_DRAFTS_PER_ROUTE_MAX,
    now: () => deps.now(),
  });

  // The route when it is the agent's, live and not read only.
  function routeGate(agentId: string, routeId: string) {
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
    return { ok: true as const, agent, userId, route };
  }

  const changes = createMessageChanges<TelegramRoute>({
    app: TELEGRAM_APP,
    name: "Telegram",
    posted: deps.posted,
    asks: deps.asks,
    sent: deps.sent,
    limits,
    gate: routeGate,
    routeName: (userId, routeId) => deps.routes.get(userId, routeId)?.name,
    // A group that became a supergroup numbers its messages anew, so the
    // chat must be the route's of now too.
    bot(userId, route) {
      const botId = deps.supervisor.botId(userId);
      return botId === null ? null : { botId, place: route.chat };
    },
    live: (userId) => deps.botLive(userId),
    room: textRoom,
    place: (_userId, route) => JSON.stringify(route.name),
    // The text of an album is the caption of its last file.
    edit: (userId, route, message, text) =>
      deps.supervisor
        .edit(
          userId,
          message.botId,
          route,
          message.ids[message.ids.length - 1],
          text,
          message.files === true,
        )
        .then(() => ({ end: "done" }), changeEnd),
    remove: (userId, route, message) =>
      deps.supervisor
        .deleteMessages(userId, message.botId, route, message.ids)
        .then(() => ({ end: "done" }), changeEnd),
  });

  return {
    async reply(agentId, routeId, body) {
      // The checks up to the cap, in order. Run again after the files are
      // copied: the route, the agent and the cap as they are then decide.
      const gate = ():
        | MessagingReplyFailure
        | {
            ok: true;
            userId: string;
            route: TelegramRoute;
            text: string;
            replyTo: string | undefined;
            paths: string[];
          } => {
        const gated = routeGate(agentId, routeId);
        if (!gated.ok) return gated;
        const { agent, userId, route } = gated;
        const { text, channelId, replyTo } = body;
        const field = replyFilesField(body.files, TELEGRAM_FILES);
        const paths = field.ok ? field.paths : [];
        const room = textRoom(route, paths.length > 0);
        if (
          typeof text !== "string" ||
          text.trim() === "" ||
          text.length > room
        )
          return fail(
            400,
            "invalid_text",
            paths.length > 0
              ? `with files, text must be 1 to ${room} characters (Telegram's caption limit)`
              : `text must be 1 to ${room} characters`,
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
        if (!field.ok) return field;
        const notAllowed = filesNotAllowed(agent, paths);
        if (notAllowed) return notAllowed;
        if (!deps.botLive(userId))
          return { ok: false, ...notLinked("message") };
        const capped = overCap(userId, route);
        if (capped) return capped;
        return {
          ok: true,
          userId,
          route,
          text,
          replyTo,
          paths,
        };
      };

      // The cap of the route's mode, read now: a draft cap or a send cap.
      const overCap = (userId: string, route: TelegramRoute) =>
        route.replyMode === "ask"
          ? limits.drafts(agentId, routeId)
          : limits.sends(userId, routeId);

      let checked = gate();
      if (!checked.ok) return checked;
      let attachments: Attachment[] = [];
      if (checked.paths.length > 0) {
        const taken = await takeReplyFiles(
          deps,
          agentId,
          checked.paths,
          TELEGRAM_FILES,
          notFound,
        );
        if (!taken.ok) return taken;
        attachments = taken.files;
        // The copy took time: every check and the cap as they are now
        // decide, with no wait from here to the draft or the count of the
        // try.
        checked = gate();
        if (!checked.ok) return checked;
      }
      const { userId, route, text, replyTo } = checked;

      if (route.replyMode === "ask") {
        const made = deps.asks.create({
          agentId,
          memberUserId: userId,
          prompt: draftPrompt(route.name, text),
          options: [TELEGRAM_SEND_OPTION, TELEGRAM_DONT_SEND_OPTION],
          // The card shows the copies, and the Send sends them.
          ...(attachments.length > 0
            ? { affordances: { readFiles: attachments } }
            : {}),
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

      // A try counts: one that failed may still have gone out.
      limits.count(userId, routeId);
      const files = readReplyCopies(deps.filePath, agentId, attachments);
      if (!files)
        return fail(
          502,
          "messaging_send_failed",
          "Isomux could not read the copy of a file, so nothing went out. Try again.",
        );
      try {
        const sent = await deps.supervisor.send(
          userId,
          route,
          text,
          replyTo,
          files.length > 0 ? files : undefined,
        );
        const ids = sent.messageIds.map(String);
        deps.posted.add(userId, {
          routeId,
          agentId,
          botId: sent.botId,
          place: route.chat,
          ids,
          text,
          ...(files.length > 0 ? { files: true } : {}),
          at: deps.now(),
        });
        return { ok: true, sent: true, messageId: ids[0] };
      } catch (error) {
        return {
          ok: false,
          ...sendError(error, "message", files.length > 0),
        };
      }
    },

    change: (agentId, routeId, change) =>
      changes.change(agentId, routeId, change),

    async answer(
      entry: AskEntry,
      input: MessagingAnswerInput,
      beforeSend: () => void,
    ) {
      const draft = entry.messaging;
      const userId = entry.memberUserId;
      if (!draft || !userId) throw new Error("not a messaging reply draft");
      if (draft.change) return changes.answer(entry, input, beforeSend);
      const route = deps.routes.get(userId, draft.routeId);
      const label = JSON.stringify(route?.name ?? "the route");
      // An earlier Send may have gone out (tasks 6f8bf5b4, 9bc398c2).
      const maybeOut = draft.mayHaveGoneOut === true;
      // Among the sent ids, it went out for sure (task 8f46c893).
      const sentIds = deps.sent.of(userId);
      const key = sentAskKey(entry.id);
      const earlier: SentEarlier = sentIds.has(key)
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
      // With the message id, when it is known, for an edit or a delete.
      const sentText = (messageId: string | undefined) =>
        sentOpening("Telegram", label, messageId) +
        (note ? ` The member added: ${note}` : "");
      // A reply that went out already: say so again.
      if (sentIds.has(key))
        return {
          kind: "deliver",
          outcome: "replied",
          text: sentText(
            deps.posted.byAsk(userId, draft.routeId, entry.id)?.ids[0],
          ),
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
      // The files the card showed: the copies made with the draft.
      const attached = entry.readFiles ?? [];
      const max = maxSent(attached.length > 0);
      if (sentLength(route, draft.text) > max)
        return {
          kind: "deliver",
          outcome: "replied",
          text: maybeOut
            ? `${mayHaveGoneOutOpening("Telegram", label)} It cannot go out again, because with the route's prefix it is now over ${max} characters.`
            : `Not sent: with the route's prefix, your Telegram reply to ${label} is over ${max} characters.`,
          refusal: {
            status: 409,
            code: "messaging_text_too_long",
            error: refusalText(
              `with the route's prefix, the reply is over ${max} characters.`,
              maybeOut,
            ),
          },
        };
      const files = readReplyCopies(deps.filePath, entry.agentId, attached);
      if (!files)
        return refusedSendAnswer(
          "Telegram",
          label,
          "one of its files is gone from the office",
          {
            code: "messaging_files_gone",
            reason: "one of the reply's files is gone from the office.",
          },
          maybeOut,
        );

      // After every check that can refuse; a throw stops the send (task
      // 9bc398c2).
      beforeSend();
      let sent: Awaited<ReturnType<typeof deps.supervisor.send>>;
      try {
        sent = await deps.supervisor.send(
          userId,
          route,
          draft.text,
          typeof draft.replyTo === "string" ? draft.replyTo : undefined,
          files.length > 0 ? files : undefined,
        );
      } catch (error) {
        const failure = sendError(error, "reply", files.length > 0);
        return {
          kind: "fail",
          status: failure.status === 429 ? 502 : failure.status,
          code: failure.code,
          error: failure.error,
        };
      }
      deps.sent.add(userId, [key]);
      const ids = sent.messageIds.map(String);
      deps.posted.add(userId, {
        routeId: draft.routeId,
        agentId: entry.agentId,
        botId: sent.botId,
        place: route.chat,
        ids,
        text: draft.text,
        ...(files.length > 0 ? { files: true } : {}),
        askId: entry.id,
        at: deps.now(),
      });
      return {
        kind: "deliver",
        outcome: "replied",
        text: sentText(ids[0]),
        sent: true,
      };
    },
  };
}
