// What the member and the agent read about an answer that becomes a draft in
// Gmail (a route on "draft"). Nothing was sent, so the texts of a Send
// (server/messaging/replies.ts) are wrong here. The agent's text begins with
// "In Gmail: ", "May be in Gmail: " or "Not sent: ".

import {
  DRAFT_DONT_SEND_OPTION,
  notSentAnswer,
  refusedSendAnswer,
  taggedDraftAnswer,
  type MessagingAnswerInput,
  type MessagingAnswerResult,
  type SentEarlier,
} from "../messaging/replies.ts";

export const GMAIL_PUT_OPTION = "Put in Gmail";
export const GMAIL_DRAFT_OPTIONS = [GMAIL_PUT_OPTION, DRAFT_DONT_SEND_OPTION];

export const GMAIL_DRAFT_UNKNOWN = `Google did not say if the draft is in Gmail. Press ${GMAIL_PUT_OPTION} again: Isomux looks for it first.`;

const inGmail = (label: string, url: string | undefined) =>
  `In Gmail: your reply to ${label} is a draft in the member's Gmail. It has not gone out: the member sends it there${url === undefined ? "." : `: ${url}`}`;

const earlierOpening = (label: string, earlier: SentEarlier) =>
  earlier === "out"
    ? inGmail(label, undefined)
    : `May be in Gmail: the member pressed ${GMAIL_PUT_OPTION} on your reply to ${label} earlier, and Google did not say if that worked.`;

export function madeDraftAnswer(
  label: string,
  url: string | undefined,
  added: string,
): MessagingAnswerResult {
  return {
    kind: "deliver",
    outcome: "replied",
    text: inGmail(label, url) + (added ? `\nThe member added: ${added}` : ""),
    drafted: url === undefined ? {} : { url },
  };
}

// A Postpone or a Rewrite, or null for any other answer.
export function taggedGmailDraft(
  label: string,
  routeId: string,
  input: MessagingAnswerInput,
  earlier: SentEarlier,
): MessagingAnswerResult | null {
  return taggedDraftAnswer(
    "Gmail",
    label,
    routeId,
    input,
    earlier,
    earlierOpening(label, earlier),
  );
}

// Any answer that puts nothing in Gmail.
export function notPutAnswer(
  label: string,
  input: MessagingAnswerInput,
  earlier: SentEarlier,
): MessagingAnswerResult {
  if (earlier === "no") return notSentAnswer("Gmail", label, input, earlier);
  const words = input.text?.trim() ?? "";
  return {
    kind: "deliver",
    outcome: input.dismissed ? "dismissed" : "replied",
    text:
      `${earlierOpening(label, earlier)} The member then did not want it again. Do not write the same reply again.` +
      (words ? ` Their words: ${words}` : ""),
  };
}

// A press that the route refuses. `why` and `refusal` as for refusedSendAnswer.
export function refusedPutAnswer(
  label: string,
  why: string,
  refusal: { code: string; reason: string },
  mayBeInGmail: boolean,
): MessagingAnswerResult {
  if (!mayBeInGmail)
    return refusedSendAnswer("Gmail", label, why, refusal, false);
  return {
    kind: "deliver",
    outcome: "replied",
    text: `${earlierOpening(label, "maybe")} It cannot be put there again, because ${why}.`,
    refusal: {
      status: 409,
      code: refusal.code,
      error: `Not put in Gmail: ${refusal.reason} An earlier press may have put it there.`,
    },
  };
}
