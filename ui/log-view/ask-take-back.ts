// The x on a member's queued answer to an ask (task de3b773c): the server
// puts the ask back where it was before that answer, and this device fills
// its card with the answer, so the member can change it and answer again.

import {
  ASK_DISMISSED_TEXT,
  ASK_POSTPONED_TEXT,
  ASK_SIMPLIFY_TEXT,
  type AskTag,
  type QueuedMessage,
} from "../../shared/types.ts";
import type { Action } from "../store.tsx";

// Whether the x gives the answer back, so it needs no confirm. A withdrawn
// rewrite request gives nothing back. An answer to a messaging draft is
// never reopened (a Send may have reached the contact), but the chip cannot
// tell it apart: its x has no confirm either.
export function givesAnswerBack(msg: QueuedMessage): boolean {
  return (
    msg.sender.kind === "user" &&
    msg.ask !== undefined &&
    !msg.ask.simplifyUndone
  );
}

// The card's field, tag and automate box as the member left them; null when
// there is nothing to fill in (a bare rewrite request).
function draftOf(
  msg: QueuedMessage,
): { text: string; tag: AskTag | null; automate?: string } | null {
  const ref = msg.ask;
  if (!ref) return null;
  const automate = ref.automate !== undefined ? { automate: ref.automate } : {};
  if (ref.simplify) {
    if (ref.ruleChange === undefined && msg.text === ASK_SIMPLIFY_TEXT)
      return null;
    return { text: msg.text, tag: "rewrite", ...automate };
  }
  if (ref.dismissed)
    return {
      text: msg.text === ASK_DISMISSED_TEXT ? "" : msg.text,
      tag: "dismiss",
      ...automate,
    };
  if (ref.postponed)
    return {
      text: msg.text === ASK_POSTPONED_TEXT ? "" : msg.text,
      tag: "postpone",
      ...automate,
    };
  // A plain reply: no tag, not the agent's recommended one.
  return { text: msg.text, tag: null, ...automate };
}

// After the server took the answer back (its 204).
export function fillTakenBackAnswer(
  msg: QueuedMessage,
  dispatch: (action: Action) => void,
): void {
  const draft = draftOf(msg);
  const askId = msg.ask?.id;
  if (!draft || askId === undefined) return;
  dispatch({ type: "set_ask_draft", askId, text: draft.text });
  dispatch({ type: "set_ask_tag", askId, tag: draft.tag });
  if (draft.automate !== undefined)
    dispatch({
      type: "set_ask_automate",
      askId,
      automate: { open: true, text: draft.automate },
    });
}
