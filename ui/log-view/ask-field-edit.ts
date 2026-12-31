// The ask card's reply field, written from code as the browser's own edits
// (task 52f6fb79), so Ctrl+Z, redo and the undo of typed words go on working:
// a value set from code breaks the browser's undo history. That history holds
// only the words, so FieldSteps keeps what the card held around each such
// write next to it.

import type { AskTag } from "../../shared/types.ts";
import type { Replaced } from "./ask-answer.ts";

// The Undo line of a replacing tap: the member's words and tag from before
// it, and what the taps left.
export type UndoLine = Replaced<
  { draft: string; tag: AskTag | null | undefined },
  { text: string; tag: AskTag | null }
>;

// What the card holds at one moment: the stored draft and tag (undefined =
// untouched), the words the field shows, and the Undo line under it.
export interface FieldState {
  draft: string | undefined;
  tag: AskTag | null | undefined;
  text: string;
  line: UndoLine | null;
}

export interface FieldSteps {
  // A write from code: `from` before it, `to` after it.
  push(from: FieldState, to: FieldState): void;
  // An undo or a redo that turned `left` into the words `text`. When it
  // crossed a pushed write, the state on that side of it; else null.
  cross(
    inputType: string | undefined,
    left: FieldState,
    text: string,
  ): FieldState | null;
  // Any other edit: the browser drops its redo.
  edited(): void;
  // The browser's history is gone or broken.
  clear(): void;
}

export function createFieldSteps(): FieldSteps {
  let steps: { from: FieldState; to: FieldState }[] = [];
  // The steps before `at` are done, the ones from it on are undone.
  let at = 0;
  const edited = () => {
    steps = steps.slice(0, at);
  };
  return {
    push(from, to) {
      edited();
      steps.push({ from, to });
      at = steps.length;
    },
    // The step takes the state it leaves: a tag can change with no edit of
    // the words.
    cross(inputType, left, text) {
      if (inputType === "historyUndo") {
        const step = steps[at - 1];
        if (step?.to.text !== left.text || step.from.text !== text) return null;
        step.to = left;
        at--;
        return step.from;
      }
      if (inputType === "historyRedo") {
        const step = steps[at];
        if (step?.from.text !== left.text || step.to.text !== text) return null;
        step.from = left;
        at++;
        return step.to;
      }
      return null;
    },
    edited,
    clear() {
      steps = [];
      at = 0;
    },
  };
}

// Where `next` starts to differ from `now`, never inside a surrogate pair.
function changeStart(now: string, next: string): number {
  let i = 0;
  while (i < now.length && i < next.length && now[i] === next[i]) i++;
  return i > 0 && /[\uD800-\uDBFF]/.test(now[i - 1]) ? i - 1 : i;
}

// Puts `text` in the field as one step of the browser's history, apart from
// the typing before and after it. `tail`: only the part that changed, as
// typing does (dictation). The write needs the focus; with `focusBack`, the
// element that had it gets it again. False when the field does not hold
// exactly `text` after it: the caller then sets the value.
export function insertAsEdit(
  el: HTMLTextAreaElement,
  text: string,
  { tail = false, focusBack = false } = {},
): boolean {
  // happy-dom has no execCommand. It is deprecated, but nothing else writes
  // to the undo history.
  if (typeof document.execCommand !== "function") return false;
  const focused = document.activeElement;
  if (focused !== el) el.focus({ preventScroll: true });
  const start = tail ? changeStart(el.value, text) : 0;
  el.setSelectionRange(start, el.value.length);
  const words = text.slice(start);
  document.execCommand(words === "" ? "delete" : "insertText", false, words);
  // Chrome and Safari join later typing to the insert until the caret moves.
  if (!tail) {
    el.setSelectionRange(0, 0);
    el.setSelectionRange(el.value.length, el.value.length);
  }
  if (focusBack && focused !== el) {
    if (focused instanceof HTMLElement && focused !== document.body)
      focused.focus({ preventScroll: true });
    else el.blur();
  }
  return el.value === text;
}

// Whether dictated words may take the focus for a moment: it is on nothing or
// on a control of the card (the mic), and no text of the page is selected,
// which a focus on the field would drop.
export function focusIsFree(card: HTMLElement | null): boolean {
  if (getSelection()?.isCollapsed === false) return false;
  const focused = document.activeElement;
  if (!focused || focused === document.body) return true;
  return (
    card?.contains(focused) === true &&
    !focused.closest("input, textarea, select, [contenteditable]")
  );
}
