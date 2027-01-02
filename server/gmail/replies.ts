// An agent's answer to an email of its route, on a route that the member set
// to "ask": an Inbox ask with Send and Don't send. Nothing goes out without
// the member's Send.
//
// The draft. The checks run in this order: the route is the caller's (404), it
// is live (409 messaging_route_dead), it may answer (409 messaging_read_only),
// Google gave the permission to send (409 messaging_not_linked), the fields
// (400), the agent got that email from this route (404), and the cap on open
// drafts (429). Then the server reads the email at Google again, for the
// address, the subject and the quote, and runs the checks a second time.
//
// The Send. Google asks its own question before it sends: the ask then stays
// open with that question and Google's choices, and the member's choice goes
// back with the same arguments. Isomux never answers it by itself. Google
// sends once for each question, and the sent ring keeps a second Send from
// beginning a new one.

import {
  GMAIL_APP,
  GMAIL_REPLY_MAX_CHARS,
  type GmailRoute,
} from "../../shared/gmail.ts";
import type { AskEntry, GmailReplyArgs } from "../../shared/types.ts";
import type { AskStore } from "../asks.ts";
import type { MessageLog } from "../messaging/message-log.ts";
import {
  DRAFT_OPTIONS,
  DRAFT_SEND_OPTION,
  notSentAnswer,
  quoteDraft,
  refusedSendAnswer,
  sentOpening,
  taggedDraftAnswer,
  uncheckedAnswer,
  type MessagingAnswerResult,
  type MessagingAskedBack,
  type MessagingAskingReplies,
  type MessagingReplyBody,
  type MessagingReplyFailure,
  type SentEarlier,
} from "../messaging/replies.ts";
import { draftsAtLimit } from "../messaging/route-limits.ts";
import type { SentIds } from "../messaging/sent-ids.ts";
import { isPolicyFailure } from "../policy/schedules.ts";
import { cleanEmailText } from "./block.ts";
import {
  plainAddress,
  type GmailEmail,
  type GmailReplyEnd,
  type GmailReplyTo,
} from "./google.ts";
import { emailOfRoute } from "./pass-on.ts";
import type { GmailRoutes } from "./routes.ts";
import type { GmailSupervisor } from "./supervisor.ts";

export const GMAIL_DRAFTS_PER_ROUTE_MAX = 5;
// The most characters of the earlier email below an answer.
export const GMAIL_QUOTE_MAX_CHARS = 500;
const SHORT_FIELD_MAX = 200;

export interface GmailRepliesDeps {
  routes: Pick<GmailRoutes, "rowMember" | "rows" | "check">;
  // The agent as it is now, or null when it is gone.
  agent(agentId: string): { userId: string | null; name: string } | null;
  supervisor: Pick<
    GmailSupervisor,
    "email" | "replyToOf" | "sender" | "status" | "connectedAt"
  >;
  log: Pick<MessageLog, "find">;
  asks: Pick<AskStore, "create" | "listForAgent">;
  // The ask ids whose reply went out, per member.
  sent: SentIds;
}

// Where an answer goes, and what the member reads about it.
//   sender     - the email's From
//   reply_to   - another address, which the email names for answers
//   unreadable - the From, as Isomux could not read the address for answers
export interface GmailRecipient {
  address: string;
  why: "sender" | "reply_to" | "unreadable";
}

// Null: the email has no address that an answer can go to.
export function gmailRecipient(
  from: string,
  replyTo: GmailReplyTo,
): GmailRecipient | null {
  const sender = plainAddress(from);
  if (replyTo.kind === "address" && replyTo.address !== sender)
    return { address: replyTo.address, why: "reply_to" };
  if (sender === null) return null;
  return {
    address: sender,
    why: replyTo.kind === "unreadable" ? "unreadable" : "sender",
  };
}

const shortField = (text: string) =>
  cleanEmailText(text, { oneLine: true, max: SHORT_FIELD_MAX });

const HTML_MARKS: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
// Plain text as HTML, with its line breaks and its indents.
const asHtml = (text: string) =>
  text
    .replace(/[&<>"']/g, (c) => HTML_MARKS[c])
    .replace(/\t/g, "    ")
    .replace(/^ | (?= )/gm, "&nbsp;")
    .replace(/\n/g, "<br>");

// The start of the earlier email, or "" when it has no text.
function quoted({ text }: GmailEmail): string {
  const clean = cleanEmailText(text).trim();
  if (clean.length <= GMAIL_QUOTE_MAX_CHARS) return clean;
  const cut = clean.slice(0, GMAIL_QUOTE_MAX_CHARS).toWellFormed();
  return `${cut.replace(/\uFFFD$/, "").trimEnd()}…`;
}

// The two parts of an email, made from the same cleaned text: Google's question
// shows only the HTML one. The quote of the earlier email goes only to the one
// who wrote it.
export function gmailReplyParts(
  text: string,
  email: GmailEmail,
  { address, why }: GmailRecipient,
): { body: string; htmlBody: string } {
  const quote = why === "reply_to" ? "" : quoted(email);
  if (!quote) return { body: text, htmlBody: `<div>${asHtml(text)}</div>` };
  const name = shortField(email.fromName ?? "");
  const time = new Date(email.receivedAt)
    .toISOString()
    .slice(0, 16)
    .replace("T", " ");
  const head = `${name ? `${name} ` : ""}<${address}>, ${time} UTC:`;
  return {
    body: `${text}\n\n${head}\n${quoteDraft(quote)}`,
    htmlBody:
      `<div>${asHtml(text)}</div><br><div>${asHtml(head)}</div>` +
      `<blockquote style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">${asHtml(quote)}</blockquote>`,
  };
}

// What the card shows. All that a stranger wrote is inside the quote, which the
// card draws as plain text.
function draftPrompt(
  route: GmailRoute,
  email: GmailEmail,
  { address, why }: GmailRecipient,
  body: string,
): string {
  const subject = shortField(email.subject);
  const note = {
    sender: [],
    reply_to: [
      `This email asks for answers at this address. Its sender is ${shortField(email.from)}.`,
    ],
    unreadable: [
      "This is the sender's address. Isomux could not read if the email asks for answers at another one.",
    ],
  }[why];
  const shown = [
    `To: ${address}`,
    ...note,
    `Subject: ${/^re:/i.test(subject) ? subject : `Re: ${subject}`}`,
    "",
    body,
  ].join("\n");
  return `Gmail reply on ${JSON.stringify(route.name)}:\n\n${quoteDraft(shown)}`;
}

const no = (
  status: MessagingReplyFailure["status"],
  code: string,
  error: string,
): MessagingReplyFailure => ({ ok: false, status, code, error });

const firstLine = (text: string) =>
  (text.split(/\r?\n/, 1)[0] ?? "").trim().toLowerCase();
const noteAfterFirstLine = (text: string) =>
  text.split(/\r?\n/).slice(1).join("\n").trim();
const sentAskKey = (askId: string) => `ask:${askId}`;

type Failed = Extract<MessagingAnswerResult, { kind: "fail" }>;
const failed = (
  status: Failed["status"],
  code: string,
  error: string,
  questionEnds = false,
): Failed => ({
  kind: "fail",
  status,
  code,
  error,
  ...(questionEnds ? { questionEnds: true } : {}),
});
const notLinked = failed(
  502,
  "messaging_not_linked",
  "Google does not let Isomux send from this mailbox. Sign in with Google again in Integrations › Messages, then try again.",
);

// A call that did not send, as the member reads it. `asked`: the call answered
// Google's question, which any error of Google ends.
function callFailed(
  end: Exclude<GmailReplyEnd, { end: "sent" } | { end: "question" }>,
  asked: boolean,
  maybeOut: boolean,
): Failed {
  const unknown = (questionEnds: boolean) =>
    failed(
      504,
      "messaging_send_unknown",
      "Google did not say if the reply went out, so it may have. Look in Gmail's Sent folder before you send it again.",
      questionEnds,
    );
  if (end.end === "unknown") return unknown(false);
  if (end.end === "refused") {
    if (end.why === "used_up" && asked)
      // The earlier press with no answer can be the one that used it up.
      return maybeOut
        ? unknown(true)
        : failed(
            409,
            "messaging_question_over",
            "Google's question is no longer open. Nothing went out. Press Send again for a new one.",
            true,
          );
    if (end.why === "gone")
      return failed(
        409,
        "messaging_email_gone",
        "The email is no longer in your mailbox, so Google cannot answer it.",
        asked,
      );
    return unknown(asked);
  }
  if (end.why === "token" || end.why === "permission") return notLinked;
  return failed(
    502,
    "messaging_send_failed",
    end.why === "limit"
      ? "Google takes no more requests right now. Nothing went out. Try again later."
      : "Google did not take the reply, and nothing went out. Try again.",
  );
}

export function createGmailReplies(
  deps: GmailRepliesDeps,
): MessagingAskingReplies {
  const { routes, supervisor } = deps;
  const routeOf = (userId: string, routeId: string) =>
    routes.rows(userId).find((r) => r.id === routeId);

  // The checks of a draft, in order.
  function gate(agentId: string, routeId: string, body: MessagingReplyBody) {
    const userId = routes.rowMember(agentId, routeId);
    const route = userId === null ? undefined : routeOf(userId, routeId);
    if (userId === null || !route || !deps.agent(agentId))
      return no(404, "not_found", "no such route");
    const problem = route.dead ?? routes.check(userId, route);
    if (isPolicyFailure(problem))
      return no(500, problem.failure, "Isomux could not check the route");
    if (problem)
      return no(
        409,
        "messaging_route_dead",
        "this route no longer delivers: ask its member to change it",
      );
    if (route.replyMode !== "ask")
      return no(
        409,
        "messaging_read_only",
        "this route is read only: you cannot answer an email",
      );
    const connectedAt = supervisor.connectedAt(userId);
    if (!supervisor.status(userId)?.canSend || connectedAt === null)
      return no(
        409,
        "messaging_not_linked",
        "Google has not given Isomux the permission to send from this mailbox: the member signs in with Google again in Integrations › Messages",
      );
    const { replyTo } = body;
    const text =
      typeof body.text === "string" ? cleanEmailText(body.text).trim() : "";
    if (text === "" || text.length > GMAIL_REPLY_MAX_CHARS)
      return no(
        400,
        "invalid_text",
        `text must be 1 to ${GMAIL_REPLY_MAX_CHARS} characters`,
      );
    if (typeof replyTo !== "string" || !/^[\w-]{1,200}$/.test(replyTo))
      return no(
        400,
        "invalid_reply_to",
        "replyTo is required: the id of an email that you got from this route",
      );
    if (body.files !== undefined)
      return no(
        400,
        "files_not_supported",
        "an answer to an email takes no files",
      );
    if (body.channelId !== undefined)
      return no(400, "invalid_request", "channelId is for Discord");
    if (!emailOfRoute(deps.log, userId, route, agentId, replyTo))
      return no(
        404,
        "messaging_email_not_found",
        "you got no email with this id from this route",
      );
    const capped = draftsAtLimit(
      { app: GMAIL_APP, asks: deps.asks, max: GMAIL_DRAFTS_PER_ROUTE_MAX },
      agentId,
      routeId,
    );
    return (
      capped ?? {
        ok: true as const,
        userId,
        route,
        text,
        messageId: replyTo,
        connectedAt,
      }
    );
  }

  // Why the draft cannot go out as the office is now, or null.
  function refusal(entry: AskEntry, userId: string, label: string) {
    const draft = entry.messaging!;
    const route = routeOf(userId, draft.routeId);
    const problem = route && (route.dead ?? routes.check(userId, route));
    if (isPolicyFailure(problem)) return uncheckedAnswer(problem);
    const gone = (why: string, reason: string) =>
      refusedSendAnswer(
        "Gmail",
        label,
        why,
        { code: "messaging_route_gone", reason },
        draft.mayHaveGoneOut === true,
      );
    if (
      !route ||
      problem ||
      route.agentId !== entry.agentId ||
      route.replyMode !== "ask" ||
      !deps.agent(entry.agentId)
    )
      return gone(
        "that route no longer lets you answer",
        "the agent that wrote this reply can no longer answer these emails.",
      );
    if (
      !draft.email ||
      draft.email.connectedAt !== supervisor.connectedAt(userId)
    )
      return gone(
        "it belongs to another mailbox",
        "this reply belongs to another mailbox than the one that is connected now.",
      );
    return null;
  }

  // One reply, after the last checks: Google's answer, or why it was not asked.
  // A refused access token is renewed once. beforeSend runs right before each
  // call; its throw stops the send.
  async function send(
    entry: AskEntry,
    userId: string,
    args: GmailReplyArgs,
    opts: { language: string; answer?: { state: string; choice: string } },
    lastChecks: () => MessagingAnswerResult | null,
    beforeSend: () => void,
  ): Promise<GmailReplyEnd | { stop: MessagingAnswerResult }> {
    for (let again = false; ; again = true) {
      const sender = await supervisor.sender(userId);
      const refused = lastChecks();
      if (refused) return { stop: refused };
      if (sender === "no_permission") return { stop: notLinked };
      if (sender === "no_contact")
        return {
          stop: failed(
            502,
            "messaging_gmail_unavailable",
            "Isomux has no contact with Gmail right now. Nothing went out. Try again later.",
          ),
        };
      beforeSend();
      const end = await sender.send(args, opts);
      if (again || end.end !== "failed" || end.why !== "token") return end;
    }
  }

  return {
    async reply(agentId, routeId, body) {
      const before = gate(agentId, routeId, body);
      if (!before.ok) return before;
      const { userId, messageId } = before;
      const [email, replyTo] = await Promise.all([
        supervisor.email(userId, messageId),
        supervisor.replyToOf(userId, messageId),
      ]);
      // Google took a while. From here to the ask nothing waits.
      const now = gate(agentId, routeId, body);
      if (!now.ok) return now;
      if (email === "gone" || replyTo === "gone")
        return no(
          404,
          "messaging_email_gone",
          "this email is no longer in the mailbox",
        );
      if (
        email === "no_contact" ||
        replyTo === "no_contact" ||
        now.connectedAt !== before.connectedAt
      )
        return no(
          502,
          "messaging_gmail_unavailable",
          "Isomux cannot read the mailbox now: try again later",
        );
      const recipient = gmailRecipient(email.from, replyTo);
      if (!recipient)
        return no(
          409,
          "messaging_no_reply_address",
          "this email has no address that an answer can go to",
        );
      const { route, text, connectedAt } = now;
      const parts = gmailReplyParts(text, email, recipient);
      const made = deps.asks.create({
        agentId,
        memberUserId: userId,
        prompt: draftPrompt(route, email, recipient, parts.body),
        options: DRAFT_OPTIONS,
        messaging: {
          app: GMAIL_APP,
          routeId,
          text,
          replyTo: messageId,
          email: {
            args: { messageId, to: [recipient.address], ...parts },
            connectedAt,
          },
        },
      });
      return made.ok
        ? { ok: true, askId: made.entry.id }
        : no(429, "too_many_asks", "you have too many open asks");
    },

    async answer(
      entry,
      input,
      beforeSend,
    ): Promise<MessagingAnswerResult | MessagingAskedBack> {
      const draft = entry.messaging;
      const userId = entry.memberUserId;
      if (!draft || !userId) throw new Error("not a messaging reply draft");
      const label = JSON.stringify(
        routeOf(userId, draft.routeId)?.name ?? "the route",
      );
      const sentIds = deps.sent.of(userId);
      const key = sentAskKey(entry.id);
      const maybeOut = draft.mayHaveGoneOut === true;
      const earlier: SentEarlier = sentIds.has(key)
        ? "out"
        : maybeOut
          ? "maybe"
          : "no";
      const tagged = taggedDraftAnswer(
        "Gmail",
        label,
        draft.routeId,
        input,
        earlier,
      );
      if (tagged) return tagged;

      const { question, email } = draft;
      const text = input.text ?? "";
      const first = input.dismissed ? "" : firstLine(text);
      const choice = question?.choices.find(
        (c) => c.label.toLowerCase() === first,
      );
      const denies = choice?.value.startsWith("DENY") === true;
      const isSend = first === DRAFT_SEND_OPTION.toLowerCase();
      const language = input.language ?? "en";
      const notSent = () => notSentAnswer("Gmail", label, input, earlier);
      const answerToGoogle = question &&
        choice && { state: question.state, choice: choice.value };

      if (!isSend && !choice) return notSent();
      if (denies) {
        // Google is told when it can be: the question ends there too. Nothing
        // went out either way.
        if (earlier !== "out" && email && !refusal(entry, userId, label))
          await send(
            entry,
            userId,
            email.args,
            { language, answer: answerToGoogle },
            () => refusal(entry, userId, label),
            // A deny sends nothing, so it leaves no mark.
            () => {},
          );
        return notSent();
      }

      const added = [draft.memberAdded, noteAfterFirstLine(text)]
        .filter(Boolean)
        .join("\n");
      const sent = (): MessagingAnswerResult => ({
        kind: "deliver",
        outcome: "replied",
        text:
          sentOpening("Gmail", label, undefined) +
          (added ? ` The member added: ${added}` : ""),
        sent: true,
      });
      // It went out already: say so again.
      if (earlier === "out") return sent();
      if (question && !choice)
        return failed(
          409,
          "messaging_google_asks",
          "Google asks a question about this reply. Answer that one.",
        );

      const refused = refusal(entry, userId, label);
      if (refused || !email) return refused ?? notSent();
      const end = await send(
        entry,
        userId,
        email.args,
        { language, ...(answerToGoogle ? { answer: answerToGoogle } : {}) },
        () => refusal(entry, userId, label),
        beforeSend,
      );
      if ("stop" in end) return end.stop;
      if (end.end === "sent") {
        deps.sent.add(userId, [key]);
        return sent();
      }
      return end.end === "question"
        ? { kind: "question", question: end.question, memberAdded: added }
        : callFailed(end, choice !== undefined, maybeOut);
    },
  };
}
