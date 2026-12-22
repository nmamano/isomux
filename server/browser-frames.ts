import type { Frame, Locator } from "playwright-core";
import {
  hasUnchecked,
  maskPasswordValues,
  newPasswordMemory,
  readFramePasswords,
  type PasswordMemory,
} from "./browser-passwords";

export { PASSWORD_MASK } from "./browser-passwords";

/** A Playwright wait that had no timeout of its own and outlived its bound. */
export class StalledWaitError extends Error {
  override name = "TimeoutError";
}

/** Rejects with StalledWaitError when p has not settled after ms. p can
 * still reject later, when its client closes: that rejection is handled. */
export function withinDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
  p.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new StalledWaitError("The browser wait got no answer")),
        Math.max(1, ms),
      );
    }),
  ]).finally(() => clearTimeout(timer));
}

export const MAX_FRAME_DEPTH = 8;
const MAX_READ_FRAMES = 64;
const CHILD_READ_MS = 1500;
/** How long a scoped read waits for its selector to match an element. */
export const SCOPED_READ_ATTACH_MS = 3000;
/** A scoped read whose selector matched no element within SCOPED_READ_ATTACH_MS. */
export class MissingSelectorError extends Error {}
/** A scoped read whose selector wait ended with no proof that it matches
 * nothing. stalled: the probe got no answer at all. */
export class UnansweredSelectorError extends Error {
  constructor(readonly stalled: boolean) {
    super("The page did not answer the selector");
  }
}

/** The most time one selector probe takes. */
export const SELECTOR_PROBE_MS = 1000;
/** missing: the page answered that nothing matches. answered: something
 * matches, or the count failed. unanswered: no answer in time. */
export type SelectorProbe = "missing" | "answered" | "unanswered";
/** Asks the page once whether the selector matches nothing: the call log of a
 * wait that timed out is the same for a page that never answered it. Never
 * rejects. */
export async function probeSelector(
  locator: Locator,
  ms: number,
): Promise<SelectorProbe> {
  try {
    // count() has no timeout of its own.
    return (await withinDeadline(locator.count(), ms)) === 0
      ? "missing"
      : "answered";
  } catch (error) {
    return error instanceof StalledWaitError ? "unanswered" : "answered";
  }
}

// The marker names the class of failure only: an error message can carry
// page content.
function unreadFrame(frame: Frame, error: unknown): string {
  if (error instanceof Error && error.name === "TimeoutError")
    return "[frame not read: no answer in time; read it alone with framePath]";
  if (
    frame.isDetached() ||
    (error instanceof Error &&
      error.message.includes("Execution context was destroyed"))
  )
    return "[frame not read: it closed or navigated; read again]";
  return "[frame not read: the read failed]";
}

// Paths describe the current frame tree, not a persistent frame identity.
export function resolveBrowserFrame(root: Frame, path: number[]): Frame {
  let frame = root;
  for (const index of path) {
    const child = frame.childFrames()[index];
    if (!child || child.isDetached())
      throw new Error(
        "framePath is no longer available; read snapshot or text again",
      );
    frame = child;
  }
  return frame;
}

export async function readBrowserFrames(
  root: Frame,
  action: "text" | "snapshot",
  limit: number,
  timeout: number,
  scope?: { selector?: string; framePath?: number[] },
  // The browser's password memory: the read masks its values and records
  // what it finds.
  passwords: PasswordMemory = newPasswordMemory(),
  // The tab's key in the password memory.
  tab = "",
  // Gets the text field values of each unchecked document.
  uncheckedValues: string[] = [],
): Promise<string> {
  const entries: { frame: Frame; path: number[] }[] = [];
  let omitted = false;
  const collect = (frame: Frame, path: number[]) => {
    if (entries.length >= MAX_READ_FRAMES || path.length > MAX_FRAME_DEPTH) {
      omitted = true;
      return;
    }
    entries.push({ frame, path });
    frame
      .childFrames()
      .forEach((child, index) => collect(child, [...path, index]));
  };
  const scoped =
    scope?.selector !== undefined || scope?.framePath !== undefined;
  if (scoped)
    entries.push({
      frame: resolveBrowserFrame(root, scope.framePath ?? []),
      path: [],
    });
  else collect(root, []);
  const deadline = Date.now() + timeout;
  let output = "";
  const append = (part: string) => {
    const combined = output + part;
    const marker = "\n[truncated]";
    output =
      combined.length <= limit
        ? combined
        : combined.slice(0, Math.max(0, limit - marker.length)) +
          marker.slice(0, limit);
  };
  for (const { frame, path } of entries) {
    if (output.length >= limit) break;
    if (path.length)
      append(`\n\n--- Frame framePath=${JSON.stringify(path)} ---\n`);
    if (output.length >= limit) break;
    try {
      if (frame.isDetached()) throw new Error("Detached frame");
      const body = frame.locator(scope?.selector ?? "body");
      // A selector that matches nothing fails here, not at the deadline.
      // first(): a selector that matches more than once keeps the read's own
      // error.
      // A wait the action deadline cut short stays a deadline timeout.
      if (scope?.selector !== undefined) {
        const left = Math.max(1, deadline - Date.now());
        try {
          await body.first().waitFor({
            state: "attached",
            timeout: Math.min(SCOPED_READ_ATTACH_MS, left),
          });
        } catch (error) {
          if (
            error instanceof Error &&
            error.name === "TimeoutError" &&
            left > SCOPED_READ_ATTACH_MS
          ) {
            const probe = await probeSelector(
              body,
              Math.min(SELECTOR_PROBE_MS, deadline - Date.now()),
            );
            if (probe !== "missing")
              throw new UnansweredSelectorError(probe === "unanswered");
            throw new MissingSelectorError("No element matches the selector");
          }
          throw error;
        }
      }
      const remaining = Math.max(1, deadline - Date.now());
      const options = {
        timeout: path.length ? Math.min(CHILD_READ_MS, remaining) : remaining,
      };
      const fields = new FrameFields(
        frame,
        frame === root,
        passwords,
        tab,
        Date.now() + options.timeout,
      );
      let read: string;
      if (action === "text") {
        // An ordinary text read needs no answer about the fields.
        if (hasUnchecked(passwords, tab)) await fields.read();
        read = fields.mask(await body.innerText(options));
      } else
        read = await snapshotWithSupplements(
          frame,
          body,
          options.timeout,
          limit - output.length,
          fields,
        );
      uncheckedValues.push(...fields.textValues);
      // Before the content: the character limit cuts the end.
      if (fields.textValues.length) append(UNCHECKED_NOTE + "\n");
      append(read);
    } catch (error) {
      if (!path.length) throw error;
      append(unreadFrame(frame, error));
    }
  }
  if (omitted) append("\n[additional frames omitted]");
  return output;
}

// Two parts of the page that Playwright's ARIA tree leaves out follow the
// tree: the text of editable textboxes and the options in a select's groups.
async function snapshotWithSupplements(
  frame: Frame,
  scope: Locator,
  timeout: number,
  limit: number,
  fields: FrameFields,
): Promise<string> {
  const deadline = Date.now() + timeout;
  await fields.read();
  const snapshot = await scope.ariaSnapshot({
    timeout: Math.max(1, deadline - Date.now()),
  });
  await fields.read();
  if (snapshot.length >= limit || Date.now() >= deadline)
    return fields.mask(snapshot);
  // A blank tree has no accessible textbox or select to supplement.
  if (!snapshot.trim())
    return (await hidesTree(scope, deadline)) ? HIDDEN_TREE_MARKER : snapshot;
  const editable = await editableTextSection(
    frame,
    scope,
    snapshot,
    deadline,
    limit - snapshot.length,
  );
  const grouped = await groupedOptionsSection(
    frame,
    scope,
    deadline,
    limit - snapshot.length - editable.length,
  );
  return fields.mask(snapshot + editable + grouped);
}

// Playwright omits contenteditable textbox children from the ARIA tree. Add
// only rendered values from visible, accessibility-present textboxes in scope.
async function editableTextSection(
  frame: Frame,
  scope: Locator,
  snapshot: string,
  deadline: number,
  limit: number,
): Promise<string> {
  // Public locator reads use Playwright's utility world. Page evaluation needs
  // a main-world context that may not be announced again when an All grant
  // changes clients without detaching Chrome's debugger.
  const boxes = scope
    .locator(":scope, :scope *")
    .and(frame.getByRole("textbox"))
    .and(frame.locator(":read-write:not(input):not(textarea)"))
    .filter({ visible: true });
  const values: string[] = [];
  let length = 0;
  // count() has no timeout of its own.
  const count = await withinDeadline(boxes.count(), deadline - Date.now());
  for (let index = 0; index < count && length < limit; index++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const value = (
      await boxes.nth(index).innerText({ timeout: remaining })
    ).trim();
    if (!value) continue;
    values.push(value.slice(0, limit));
    length += value.length;
  }
  const normalized = snapshot.replace(/\s+/g, " ");
  const missing = values.filter(
    (value) =>
      !normalized.includes(value.replace(/\s+/g, " ")) &&
      !snapshot.includes(JSON.stringify(value)),
  );
  return missing.length
    ? "\n\n--- Editable textbox text ---\n" +
        missing.map((value) => "- " + JSON.stringify(value)).join("\n")
    : "";
}

const GROUPED_OPTIONS_HEADING = "\n\n--- Grouped select options ---\n";
const GROUPED_OPTIONS_UNREAD = "[grouped select options not read]";

// Playwright's ARIA tree drops every option inside an <optgroup> of a
// combobox <select>, so a grouped list reads as empty. Its ai mode lists them
// all, without the group labels. A listbox select already shows its groups.
// A failed or late read leaves a note: a gap would read as a list with no
// options.
async function groupedOptionsSection(
  frame: Frame,
  scope: Locator,
  deadline: number,
  limit: number,
): Promise<string> {
  // getByRole leaves out the selects that the tree leaves out.
  const selects = scope
    .locator(":scope, :scope *")
    .and(frame.getByRole("combobox"))
    .and(frame.locator("select:has(optgroup option)"));
  const blocks: string[] = [];
  let length = 0;
  try {
    // count() has no timeout of its own.
    const count = await withinDeadline(selects.count(), deadline - Date.now());
    for (let index = 0; index < count && length < limit; index++) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error("deadline");
      const block = (
        await selects
          .nth(index)
          .ariaSnapshot({ mode: "ai", timeout: remaining })
      ).replace(/ \[ref=[^\]]+\]/g, "");
      blocks.push(block);
      length += block.length + 1;
    }
  } catch {
    blocks.push(GROUPED_OPTIONS_UNREAD);
  }
  return blocks.length ? GROUPED_OPTIONS_HEADING + blocks.join("\n") : "";
}

const HIDDEN_TREE_MARKER =
  "[empty accessibility tree: the page hides this content with aria-hidden, often after a dialog. Use the text action and CSS selectors; role= selectors do not match it]";

// A blank ARIA tree over rendered text means the page hides that text from
// the tree. Rendered matters: innerText of a display:none element is its
// textContent. A probe that fails or runs out of time keeps the blank read.
async function hidesTree(scope: Locator, deadline: number): Promise<boolean> {
  try {
    // isVisible() has no timeout of its own.
    if (!(await withinDeadline(scope.isVisible(), deadline - Date.now())))
      return false;
    const text = await scope.innerText({
      timeout: Math.max(1, deadline - Date.now()),
    });
    return text.trim() !== "";
  } catch {
    return false;
  }
}

// Password values are read before and after the snapshot, so a value that
// autofill sets or a script clears while it runs is still masked. A value that
// exists only between the two reads (a person who types during the snapshot)
// is not. A read that fails or times out throws, so the caller withholds the
// frame instead of returning it unmasked. The fields are those of the
// browser's password-field list; the read records the identity of each field
// that is type=password, so it stays one after a page shows it as text.
//
// In an unchecked document (an input went out before a read of its fields
// answered) every text field can be a password field, so each value is masked.
const PASSWORD_READ_FLOOR_MS = 1000;
const UNCHECKED_NOTE =
  "[text field values masked: one of them can be a password. To read them, goto another page, then this one]";

class FrameFields {
  readonly textValues: string[] = [];
  constructor(
    private frame: Frame,
    private main: boolean,
    private memory: PasswordMemory,
    private tab: string,
    private deadline: number,
  ) {}
  async read(): Promise<void> {
    const { textValues } = await readFramePasswords(
      this.frame,
      this.main,
      this.memory,
      this.tab,
      Math.max(this.deadline, Date.now() + PASSWORD_READ_FLOOR_MS),
    );
    this.textValues.push(...(textValues ?? []));
  }
  mask(text: string): string {
    return maskPasswordValues(text, [
      ...this.memory.values,
      ...this.textValues,
    ]);
  }
}
