// An ask card's answer: what it posts, what it holds for the undo window, and the
// reply field's starting value, keys and replaced words.

import type { KeyboardEvent } from "react";
import type { AskAnswerTry } from "../ask-answer-send.ts";
import {
  isActionStep,
  type AskAutomateAnswer,
  type AskMemberWire,
} from "../../shared/types.ts";
import type {
  AskDismissReq,
  AskPostponeReq,
  AskReplyReq,
} from "../../shared/contract-shapes.ts";

export type AnswerKind = "reply" | "dismiss" | "postpone";
export type AnswerBody = AskReplyReq | (AskDismissReq & AskPostponeReq);

// A replacing tap's Undo line (task 9d79a544): what the reply field held before
// the first tap that erased the member's words, and what the taps left. A
// tap while the line shows keeps the first `before`, so Undo brings back the
// member's words after a chain of taps.
export type Replaced<B, A> = { before: B; after: A };
export function afterReplacingTap<B, A>(
  shown: Replaced<B, A> | null,
  erases: boolean,
  before: B,
  after: A,
): Replaced<B, A> | null {
  return shown
    ? { before: shown.before, after }
    : erases
      ? { before, after }
      : null;
}

// An answer the card holds for the undo window. `shown` is the reply, or the
// note that goes with a dismiss or a filing (null for none); `toRule`,
// whether it goes to the rule stage (toRuleStage).
export interface HeldAnswer {
  kind: AnswerKind;
  shown: string | null;
  toRule: boolean;
  answer: AskAnswerTry;
  timer: ReturnType<typeof setTimeout>;
}

// An answer with automate as the rule stage shows it, from the tap until the
// server's comes (askSentAnswers). `shown`: the reply or the note, if any.
export function sentAnswerOf(
  kind: AnswerKind,
  shown: string | null,
): AskAutomateAnswer {
  return {
    outcome:
      kind === "reply"
        ? "replied"
        : kind === "dismiss"
          ? "dismissed"
          : "postponed",
    ...(shown !== null ? { text: shown } : {}),
    at: Date.now(),
  };
}

// Tab and Shift+Tab to the next or previous reply field of the list. No move
// past either end, so focus is never trapped.
export function tabToReplyField(e: KeyboardEvent<HTMLTextAreaElement>) {
  if (e.key !== "Tab" || e.ctrlKey || e.altKey || e.metaKey) return;
  if (e.nativeEvent.isComposing) return;
  const list = e.currentTarget.closest("[data-asks-list]");
  if (!list) return;
  const fields = [
    ...list.querySelectorAll<HTMLTextAreaElement>(
      "textarea[data-ask-reply-input]",
    ),
  ].filter((f) => !f.disabled);
  const at = fields.indexOf(e.currentTarget);
  if (at === -1) return;
  const next = fields[at + (e.shiftKey ? -1 : 1)];
  if (!next) return;
  e.preventDefault();
  next.focus();
}

// The reply field's starting value. A mark that names no option is ignored.
// The only option of a one-option ask ("do this, then tell me") starts there,
// so one tap sends it. An action ask starts empty: Apply makes the change, and
// a "done" sent as it stands would close the ask with nothing changed.
export function replyDefault(entry: AskMemberWire, done: string): string {
  // The member picks the answer to an app's question, also a single one.
  if (entry.messaging?.question) return "";
  if (!entry.options?.length)
    return entry.step && isActionStep(entry.step) ? "" : done;
  if (
    entry.recommended !== undefined &&
    entry.options.includes(entry.recommended)
  )
    return entry.recommended;
  return entry.options.length === 1 ? entry.options[0] : "";
}
