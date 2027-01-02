// An agent's reply to a messaging route (POST
// /api/messaging/routes/:routeId/messages), and its read of one (GET, WhatsApp
// only, task 682fd65a), dispatched by app (task
// 7fd44c30, slice 2). The route id names a WhatsApp row (r_...) or a Discord
// route (d_...) of the agent's member. A route that is not the caller's, in
// either app, is the same 404, and every field check comes after that one.

import type { PolicyFailure } from "../policy/core.ts";
import { DISCORD_APP } from "../../shared/discord.ts";
import { GMAIL_APP } from "../../shared/gmail.ts";
import { TELEGRAM_APP } from "../../shared/telegram.ts";
import type { MessageAnswer } from "../../shared/message-log.ts";
import type {
  MessagingReadResult,
  MessagingRouteListed,
} from "../../shared/messaging.ts";
import type { AskEntry, MessagingQuestion } from "../../shared/types.ts";

export type MessagingReplyFailure = {
  ok: false;
  status: 400 | 403 | 404 | 409 | 422 | 429 | 500 | 502 | 504;
  code: string;
  error: string;
};

// A draft that waits for the member (askId), or a message that went out
// (messageId on Discord).
export type MessagingReplyResult =
  | { ok: true; askId: string }
  | { ok: true; sent: true; messageId?: string }
  | MessagingReplyFailure;

// What the asks handler does with a member's answer to a draft.
//   deliver: tell the agent `text` and close the ask with `outcome`;
//     `refusal`, when present, is what the member gets back (nothing went
//     out).
//   fail: nothing is delivered and the ask stays open.
export type MessagingAnswerResult =
  | {
      kind: "deliver";
      text: string;
      outcome: "replied" | "dismissed" | "postponed";
      // A Send whose reply is out, now or by an earlier Send (task 8f46c893).
      sent?: true;
      // The reply is a draft in Gmail now, by this press or an earlier one. url
      // opens it; absent when it is not known. Never with `sent`.
      drafted?: { url?: string };
      refusal?: { status: 409; code: string; error: string };
    }
  | {
      kind: "fail";
      status: 409 | 500 | 502 | 504;
      code: string;
      error: string;
      // The app's question has no answer any more: the ask goes back to Send
      // and Don't send.
      questionEnds?: true;
    };

// Nothing went out: the app asks the member before it sends (Gmail). The ask
// stays open with the question and its choices.
export type MessagingAskedBack = {
  kind: "question";
  question: Omit<MessagingQuestion, "tryId">;
  // What the member added to this answer and the ones before it.
  memberAdded?: string;
};

// The choices of a draft.
export const DRAFT_SEND_OPTION = "Send";
export const DRAFT_DONT_SEND_OPTION = "Don't send";
export const DRAFT_OPTIONS = [DRAFT_SEND_OPTION, DRAFT_DONT_SEND_OPTION];

// A failure of the policy core on a route's agent (task 00d83732 slice 16):
// the reply does not go out, and the answer names the code.
export function uncheckedAnswer(problem: PolicyFailure): MessagingAnswerResult {
  return {
    kind: "fail",
    status: 500,
    code: problem.failure,
    error: "Isomux could not check the route",
  };
}

// A member's answer to a draft: Send or other words, a dismiss, or a tag
// (Postpone or Rewrite, task 0962b9d2) with the member's words, if any.
export interface MessagingAnswerInput {
  dismissed: boolean;
  text: string | undefined;
  tag?: "postpone" | "rewrite";
  // The language of the member's page, for the words of the app.
  language?: string;
}

// A draft's text as a quote, each line after "> ". The ask card draws the
// quote of a draft as its app will show it, with its own line breaks
// (ui/log-view/draft-format.tsx); its copy button copies the marks.
export function quoteDraft(text: string): string {
  return text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
}

// A draft whose earlier Send did not end in a known failure
// (messaging.mayHaveGoneOut, tasks 6f8bf5b4 and 9bc398c2): the reply may have
// gone out, so an answer that closes the draft without a send must not tell
// the agent "Not sent". The agent's text opens with this instead. It names
// no cause: no answer in time, a restart and a failed tell read the same.
export function mayHaveGoneOutOpening(appName: string, label: string): string {
  return `May have gone out: the member pressed Send on your ${appName} reply to ${label} earlier.`;
}

// What an earlier Send of a draft left (task 8f46c893): nothing, a reply
// that may have gone out (messaging.mayHaveGoneOut), or a reply in the sent
// ring, which went out.
export type SentEarlier = "no" | "maybe" | "out";

// A draft whose earlier Send went out (its ask key is in the sent ring): an
// answer that closes the draft without a send opens the agent's text with
// this (task 8f46c893).
export function wentOutOpening(appName: string, label: string): string {
  return `Went out: the member pressed Send on your ${appName} reply to ${label} earlier.`;
}

// A Send that went out; messageId when it is known.
export function sentOpening(
  appName: string,
  label: string,
  messageId: string | undefined,
): string {
  const id = messageId === undefined ? "" : ` (messageId ${messageId})`;
  return `Sent: your ${appName} reply to ${label} went out${id}.`;
}

// The agent's opening for a draft an earlier Send left out or maybe out.
function earlierOpening(
  appName: string,
  label: string,
  earlier: SentEarlier,
): string {
  return earlier === "out"
    ? wentOutOpening(appName, label)
    : mayHaveGoneOutOpening(appName, label);
}

// What the member reads when a Send is refused: `reason` after "Not sent",
// and on a draft whose earlier Send may have gone out, that too.
export function refusalText(reason: string, mayHaveGoneOut: boolean): string {
  return mayHaveGoneOut
    ? `Not sent again: ${reason} The earlier Send may have gone out.`
    : `Not sent: ${reason}`;
}

// A Postpone or a Rewrite of a draft, the same in every app: the draft
// closes and nothing is sent, whatever the route, the app or the words (a
// first line "Send" too). A rewrite asks for a new draft on the route, as
// a draft cannot be edited. Null for any other answer.
export function taggedDraftAnswer(
  appName: string,
  label: string,
  routeId: string,
  input: MessagingAnswerInput,
  earlier: SentEarlier,
  // What an earlier press did, when that was no Send.
  opening = earlierOpening(appName, label, earlier),
): MessagingAnswerResult | null {
  if (input.dismissed || input.tag === undefined) return null;
  const mayHaveGoneOut = earlier !== "no";
  const words = input.text?.trim() ?? "";
  if (input.tag === "postpone")
    return {
      kind: "deliver",
      outcome: "postponed",
      text:
        (mayHaveGoneOut
          ? `${opening} The member then postponed it.`
          : `Not sent: the member postponed your ${appName} reply to ${label}.`) +
        (words ? ` Their words: ${words}` : ""),
    };
  return {
    kind: "deliver",
    outcome: "replied",
    text:
      (mayHaveGoneOut
        ? `${opening} The member then asked you to rewrite it`
        : `Not sent: the member asked you to rewrite your ${appName} reply to ${label}`) +
      (words ? `: ${words}` : " in plain words") +
      `. Draft it again on route ${routeId}.`,
  };
}

// Don't send, a dismiss, or words that are not Send: nothing goes out.
export function notSentAnswer(
  appName: string,
  label: string,
  input: MessagingAnswerInput,
  earlier: SentEarlier,
): MessagingAnswerResult {
  const mayHaveGoneOut = earlier !== "no";
  const words = input.text?.trim() ?? "";
  return {
    kind: "deliver",
    outcome: input.dismissed ? "dismissed" : "replied",
    text:
      (mayHaveGoneOut
        ? `${earlierOpening(appName, label, earlier)} The member then did not send it again. Do not draft the same reply again.`
        : `Not sent: the member did not send your ${appName} reply to ${label}.`) +
      (words ? ` Their words: ${words}` : ""),
  };
}

// A Send the route refuses: nothing goes out now. `why` ends the agent's
// sentence ("because ..."); `reason` is the member's.
export function refusedSendAnswer(
  appName: string,
  label: string,
  why: string,
  refusal: { code: string; reason: string },
  mayHaveGoneOut: boolean,
): MessagingAnswerResult {
  return {
    kind: "deliver",
    outcome: "replied",
    text: mayHaveGoneOut
      ? `${mayHaveGoneOutOpening(appName, label)} It cannot go out again, because ${why}.`
      : `Not sent: your ${appName} reply to ${label} cannot go out, because ${why}.`,
    refusal: {
      status: 409,
      code: refusal.code,
      error: refusalText(refusal.reason, mayHaveGoneOut),
    },
  };
}

// The body of a reply: text, the paths of its files, and on Discord the
// channel and the message it answers. Unchecked: each app checks its own
// fields.
export interface MessagingReplyBody {
  text?: unknown;
  channelId?: unknown;
  replyTo?: unknown;
  files?: unknown;
}

// An edit or a delete of a message the agent posted on the route. `text` is
// unchecked.
export type MessagingChange =
  | { kind: "edit"; messageId: string; text: unknown }
  | { kind: "delete"; messageId: string };

// A change that waits for the member (askId), or one that is done.
export type MessagingChangeResult =
  | { ok: true; askId: string }
  | { ok: true; status: "edited" | "deleted"; messageId: string }
  | MessagingReplyFailure;

export interface MessagingAppChanges {
  change(
    agentId: string,
    routeId: string,
    change: MessagingChange,
  ): Promise<MessagingChangeResult>;
}

export interface MessagingAppReplies {
  reply(
    agentId: string,
    routeId: string,
    body: MessagingReplyBody,
  ): Promise<MessagingReplyResult>;
  // beforeSend runs right before the reply leaves for the app, after every
  // check that can refuse; never for an answer that sends nothing. A throw
  // stops the send (task 9bc398c2).
  answer(
    entry: AskEntry,
    input: MessagingAnswerInput,
    beforeSend: () => void,
  ): Promise<MessagingAnswerResult>;
}

// As MessagingAppReplies, for an app that can ask the member back.
export interface MessagingAskingReplies extends Pick<
  MessagingAppReplies,
  "reply"
> {
  answer(
    ...args: Parameters<MessagingAppReplies["answer"]>
  ): Promise<MessagingAnswerResult | MessagingAskedBack>;
}

// An agent's read of its route: WhatsApp only.
export type MessagingReadOutcome =
  ({ ok: true } & MessagingReadResult) | MessagingReplyFailure;

// The fields of a pass-on, unchecked.
export interface MessagingPassOnBody {
  messageId?: unknown;
  agentId?: unknown;
}

export type MessagingPassOnResult =
  { ok: true; agentName: string } | MessagingReplyFailure;

export interface MessagingAppPassOn {
  passOn(
    agentId: string,
    routeId: string,
    body: MessagingPassOnBody,
  ): Promise<MessagingPassOnResult>;
}

export interface MessagingRoutesApi
  extends MessagingAskingReplies, MessagingAppChanges, MessagingAppPassOn {
  // The agent's own live routes in every app, WhatsApp first.
  routes(agentId: string): MessagingRouteListed[];
  // limit is the raw query value, undefined when absent.
  read(agentId: string, routeId: string, limit: unknown): MessagingReadOutcome;
}

export interface MessagingRepliesDeps {
  whatsapp: MessagingAppReplies & {
    read(
      agentId: string,
      routeId: string,
      limit: unknown,
    ): MessagingReadOutcome;
  };
  discord: MessagingAppReplies & MessagingAppChanges;
  telegram: MessagingAppReplies & MessagingAppChanges;
  gmail: MessagingAppPassOn & MessagingAskingReplies;
  // The app of the route when it is the agent's own (same member, the
  // route's agent), else null.
  routeApp(
    agentId: string,
    routeId: string,
  ): "whatsapp" | "discord" | "telegram" | "gmail" | null;
  // Each app's live routes to the agent (WhatsAppRoutes, DiscordRoutes and
  // TelegramRoutes routesOf).
  routesOf: Record<
    "whatsapp" | "discord" | "telegram" | "gmail",
    (agentId: string) => { id: string; name: string }[]
  >;
  // The message log: a reply is a draft, is out, or may be out; and a
  // member's Send of a draft is out. Never an edit or a delete. Never throws.
  answered?(reply: MessagingReplyNote): void;
}

export interface MessagingReplyNote {
  agentId: string;
  routeId: string;
  channelId?: string;
  replyTo?: string;
  state: MessageAnswer;
  askId?: string;
}

export function createMessagingReplies(
  deps: MessagingRepliesDeps,
): MessagingRoutesApi {
  // One answer for every route that is not the caller's: no agent learns
  // which routes exist, in either app.
  const notFound: MessagingReplyFailure = {
    ok: false,
    status: 404,
    code: "not_found",
    error: "no such route",
  };
  const given = (value: unknown) =>
    typeof value === "string" ? value : undefined;

  function noteReply(
    agentId: string,
    routeId: string,
    body: MessagingReplyBody,
    res: MessagingReplyResult,
  ): void {
    const state = res.ok
      ? "sent" in res
        ? "sent"
        : "draft"
      : res.code === "messaging_send_unknown"
        ? "unknown"
        : null;
    if (state)
      deps.answered?.({
        agentId,
        routeId,
        channelId: given(body.channelId),
        replyTo: given(body.replyTo),
        state,
        ...("askId" in res ? { askId: res.askId } : {}),
      });
  }

  return {
    routes(agentId) {
      const apps = ["whatsapp", "discord", "telegram", "gmail"] as const;
      return apps.flatMap((app) =>
        deps.routesOf[app](agentId).map((r) => ({
          id: r.id,
          app,
          name: r.name,
        })),
      );
    },

    read(agentId, routeId, limit) {
      const app = deps.routeApp(agentId, routeId);
      if (app === null) return notFound;
      if (app !== "whatsapp")
        return {
          ok: false,
          status: 400,
          code: "messaging_read_unsupported",
          error: "only a WhatsApp route can be read",
        };
      return deps.whatsapp.read(agentId, routeId, limit);
    },

    async reply(agentId, routeId, body) {
      const app = deps.routeApp(agentId, routeId);
      if (app === null) return notFound;
      const send = async (to: Pick<MessagingAppReplies, "reply">) => {
        const res = await to.reply(agentId, routeId, body);
        noteReply(agentId, routeId, body, res);
        return res;
      };
      if (app !== "whatsapp") return send(deps[app]);
      if (body.channelId !== undefined || body.replyTo !== undefined)
        return {
          ok: false,
          status: 400,
          code: "invalid_field",
          error: "channelId and replyTo are for Discord routes only",
        };
      return send(deps.whatsapp);
    },

    async change(agentId, routeId, change) {
      const app = deps.routeApp(agentId, routeId);
      if (app === null) return notFound;
      if (app === "gmail")
        return {
          ok: false,
          status: 409,
          code: "messaging_read_only",
          error: "an email that went out cannot be edited or deleted",
        };
      if (app === "whatsapp")
        return {
          ok: false,
          status: 400,
          code: "messaging_edit_unsupported",
          error:
            "a WhatsApp message cannot be edited or deleted here: it went out from the member's number, so they can change it on their phone",
        };
      return deps[app].change(agentId, routeId, change);
    },

    async passOn(agentId, routeId, body) {
      const app = deps.routeApp(agentId, routeId);
      if (app === null) return notFound;
      if (app !== "gmail")
        return {
          ok: false,
          status: 400,
          code: "messaging_pass_on_unsupported",
          error: "only an email of a Gmail route can be passed on",
        };
      return deps.gmail.passOn(agentId, routeId, body);
    },

    // A draft carries its app. Discord, Telegram and Gmail answer their own; every
    // other draft (WhatsApp's, and an app this release does not know) goes to
    // WhatsApp, which answers messaging_app_unknown for an unknown one.
    async answer(entry, input, beforeSend) {
      const { messaging } = entry;
      const app =
        messaging?.app === DISCORD_APP
          ? deps.discord
          : messaging?.app === TELEGRAM_APP
            ? deps.telegram
            : messaging?.app === GMAIL_APP
              ? deps.gmail
              : deps.whatsapp;
      const res = await app.answer(entry, input, beforeSend);
      const state =
        res.kind !== "deliver"
          ? null
          : res.drafted
            ? "in_gmail"
            : res.sent
              ? "approved"
              : null;
      if (state && messaging && !messaging.change)
        deps.answered?.({
          agentId: entry.agentId,
          routeId: messaging.routeId,
          channelId: messaging.channelId,
          replyTo: messaging.replyTo,
          state,
          askId: entry.id,
        });
      return res;
    },
  };
}
