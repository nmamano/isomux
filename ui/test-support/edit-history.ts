// happy-dom has no execCommand and no undo history. This stands in for the
// browser's, as Chromium, Firefox and WebKit were measured to work on a
// textarea (task 52f6fb79): execCommand("insertText") and ("delete") on the
// focused field are one step each and fire an input event; undo and redo fire
// one with inputType historyUndo or historyRedo; and a value set from code
// leaves the history unable to undo or redo across it. The real thing is
// ui/log-view/ask-field-undo.live.test.ts.
import { act } from "@testing-library/react";

type Field = HTMLTextAreaElement;
interface Edit {
  field: Field;
  before: string;
  after: string;
}

export interface EditHistory {
  /** The member types: `value` is the whole field after it. */
  type(field: Field, value: string): Promise<void>;
  /** Ctrl+Z and its redo. False when the browser has nothing to do. */
  undo(): Promise<boolean>;
  redo(): Promise<boolean>;
}

let edits: Edit[] = [];
let done = 0;

// As the browser writes: past React's own `value` property on the node, so
// React sees a change.
function write(field: Field, value: string, inputType: string) {
  Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value",
  )!.set!.call(field, value);
  field.setSelectionRange(value.length, value.length);
  field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType }));
}

function edit(field: Field, after: string, inputType: string) {
  edits = [...edits.slice(0, done), { field, before: field.value, after }];
  done = edits.length;
  write(field, after, inputType);
}

function execCommand(command: string, _ui?: boolean, text = ""): boolean {
  const field = document.activeElement;
  if (!(field instanceof HTMLTextAreaElement) || field.disabled) return false;
  if (command !== "insertText" && command !== "delete") return false;
  const { selectionStart: start, selectionEnd: end, value } = field;
  const from =
    command === "delete" && start === end ? Math.max(0, start - 1) : start;
  const after =
    value.slice(0, from) +
    (command === "delete" ? "" : text) +
    value.slice(end);
  if (after === value) return false;
  edit(
    field,
    after,
    command === "delete" ? "deleteContentBackward" : "insertText",
  );
  return true;
}

async function step(back: boolean): Promise<boolean> {
  const at = edits[back ? done - 1 : done];
  if (!at) return false;
  const [now, next] = back ? [at.after, at.before] : [at.before, at.after];
  if (!at.field.isConnected || at.field.value !== now) return false;
  done += back ? -1 : 1;
  await act(async () =>
    write(at.field, next, back ? "historyUndo" : "historyRedo"),
  );
  return true;
}

/** Puts the stand-in on the document. Call the returned function to take it
 *  off again. */
export function installEditHistory(): EditHistory & { remove: () => void } {
  edits = [];
  done = 0;
  Object.defineProperty(document, "execCommand", {
    configurable: true,
    value: execCommand,
  });
  return {
    type: (field, value) =>
      act(async () => {
        field.focus();
        edit(field, value, "insertText");
      }),
    undo: () => step(true),
    redo: () => step(false),
    remove: () => {
      Reflect.deleteProperty(document, "execCommand");
    },
  };
}
