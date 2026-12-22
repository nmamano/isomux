import type { Frame } from "playwright-core";
import type { BrowserResult } from "./browser-actions";
import { MAX_FRAME_DEPTH, withinDeadline } from "./browser-frames";

/** Replaces the value of a password field in a read. */
export const PASSWORD_MASK = "[password masked]";

/** What the office saw in the password fields of one browser: the values
 * they held, and an identity (CSS selector) for each field that was
 * type=password, so it stays a password field after the page shows it. */
export type PasswordMemory = { values: string[]; fields: string[] };

/** One read of the password fields of a page's frames. shown: a field in the
 * password-field list is not type=password now and holds a value. */
export type PasswordScan = {
  values: string[];
  fields: string[];
  shown: boolean;
};

const MAX_VALUES = 64;
const MAX_FIELDS = 16;
const MAX_SCAN_FRAMES = 64;

export function newPasswordMemory(): PasswordMemory {
  return { values: [], fields: [] };
}

/** Adds what a scan or a read found, oldest out past the caps. */
export function rememberPasswords(
  memory: PasswordMemory,
  found: { values: string[]; fields: string[] },
): void {
  const add = (list: string[], items: string[], cap: number) => {
    for (const item of items) {
      if (!item) continue;
      const at = list.indexOf(item);
      if (at >= 0) list.splice(at, 1);
      list.push(item);
    }
    if (list.length > cap) list.splice(0, list.length - cap);
  };
  add(memory.values, found.values, MAX_VALUES);
  add(memory.fields, found.fields, MAX_FIELDS);
}

// A field that says it takes a password is one at any type.
const TOKEN_FIELDS = [
  'input[autocomplete~="current-password" i]',
  'input[autocomplete~="new-password" i]',
];
const TYPED_FIELDS = "input[type=password]";

/** The CSS selector list of password fields: type=password, an autocomplete
 * password token, and each field the memory remembers. */
export function passwordFieldSelector(memory: PasswordMemory): string {
  return [TYPED_FIELDS, ...TOKEN_FIELDS, ...memory.fields].join(", ");
}

// The fields of the list that are not type=password now: a page shows them.
function shownFieldSelector(memory: PasswordMemory): string {
  return [...TOKEN_FIELDS, ...memory.fields]
    .map((field) => field + ":not([type=password])")
    .join(", ");
}

// A CSS string for an attribute value.
function cssString(value: string): string {
  return (
    '"' +
    value.replace(/[\\"\n\r\f\0]/g, (c) =>
      c === "\0"
        ? "\uFFFD"
        : c === "\\" || c === '"'
          ? "\\" + c
          : "\\" + c.charCodeAt(0).toString(16) + " ",
    ) +
    '"'
  );
}

/** Reads one frame's password fields: the values of every field in the list,
 * and an identity for each field that is type=password now. Throws when a
 * read fails or ends past deadline (Date.now() time). */
export async function readFramePasswords(
  frame: Frame,
  memory: PasswordMemory,
  deadline: number,
): Promise<PasswordScan> {
  const left = () => Math.max(1, deadline - Date.now());
  const values: string[] = [];
  const fields: string[] = [];
  let shown = false;
  const typed = frame.locator(TYPED_FIELDS);
  // count() has no timeout of its own.
  const count = await withinDeadline(typed.count(), left());
  for (let index = 0; index < count; index++) {
    const field = typed.nth(index);
    values.push(await field.inputValue({ timeout: left() }));
    for (const attribute of ["id", "name"]) {
      const value = await field.getAttribute(attribute, { timeout: left() });
      if (value) fields.push(`input[${attribute}=${cssString(value)}]`);
    }
  }
  const others = frame.locator(shownFieldSelector(memory));
  const more = await withinDeadline(others.count(), left());
  for (let index = 0; index < more; index++) {
    const value = await others.nth(index).inputValue({ timeout: left() });
    if (!value) continue;
    values.push(value);
    shown = true;
  }
  return { values, fields, shown };
}

/** Reads the password fields of root and its child frames, in parallel,
 * within deadline (Date.now() time), and adds what it finds to memory.
 * Throws when a frame cannot be read in time. */
export async function scanPasswordFields(
  root: Frame,
  memory: PasswordMemory,
  deadline: number,
): Promise<PasswordScan> {
  const frames: Frame[] = [];
  const collect = (frame: Frame, depth: number) => {
    if (frames.length >= MAX_SCAN_FRAMES || depth > MAX_FRAME_DEPTH) return;
    if (frame.isDetached()) return;
    frames.push(frame);
    for (const child of frame.childFrames()) collect(child, depth + 1);
  };
  collect(root, 0);
  const reads = await withinDeadline(
    Promise.all(
      frames.map((frame) => readFramePasswords(frame, memory, deadline)),
    ),
    Math.max(1, deadline - Date.now()),
  );
  const scan: PasswordScan = {
    values: reads.flatMap((read) => read.values),
    fields: reads.flatMap((read) => read.fields),
    shown: reads.some((read) => read.shown),
  };
  rememberPasswords(memory, scan);
  return scan;
}

const COPY_MODIFIERS = new Set(["control", "meta", "controlormeta"]);

/** A press that can copy, cut or paste: refused while a password is shown.
 * Any Control or Meta chord, and Shift+Insert or Shift+Delete. */
export function refusesWhileShown(key: string): boolean {
  // "+" alone, or as the last key of a chord, is a key name.
  const parts = key.length > 1 ? key.split(/\+(?!$)/) : [key];
  const names = parts.map((part) => part.toLowerCase());
  if (names.some((name) => COPY_MODIFIERS.has(name))) return true;
  const last = names[names.length - 1];
  return (
    names.slice(0, -1).includes("shift") &&
    (last === "insert" || last === "delete")
  );
}

/** Masks every remembered value in every string an action returns. */
export function maskBrowserResult(
  result: BrowserResult,
  memory: PasswordMemory,
): BrowserResult {
  if (!memory.values.length) return result;
  const mask = (text: string) => maskPasswordValues(text, memory.values);
  const dialogs = result.dialogs?.map((dialog) => ({
    ...dialog,
    message: mask(dialog.message),
  }));
  if (!result.ok)
    return {
      ...result,
      error: mask(result.error),
      ...(dialogs ? { dialogs } : {}),
    };
  const masked = {
    ...result,
    url: mask(result.url),
    title: mask(result.title),
    ...(dialogs ? { dialogs } : {}),
  };
  for (const key of ["text", "snapshot", "filename", "caption"] as const) {
    const value = result[key];
    if (value !== undefined) masked[key] = mask(value);
  }
  if (result.tabs)
    masked.tabs = result.tabs.map((tab) => ({
      ...tab,
      url: mask(tab.url),
      title: mask(tab.title),
    }));
  return masked;
}

// The ARIA snapshot prints a password field's value as a textbox line value,
// and accessible-name rules can copy it into another node's name (a button
// labelled by the field). Mask a line that ends in the value, at any length,
// and every other occurrence of a value of 4 or more characters. A shorter
// value in another node's name stays: masking each "3" in the page text would
// destroy the read.
export function maskPasswordValues(text: string, values: string[]): string {
  const normalized = [
    ...new Set(values.map(normalizeWhiteSpace).filter(Boolean)),
  ];
  if (!normalized.length) return text;
  const tails = normalized.flatMap((value) => [
    ": " + value,
    ": " + yamlQuote(value),
  ]);
  const masked = text
    .split("\n")
    .map((line) => {
      const tail = tails.find((candidate) => line.endsWith(candidate));
      return tail
        ? line.slice(0, line.length - tail.length) + ": " + PASSWORD_MASK
        : line;
    })
    .join("\n");
  // A url carries the value percent-encoded, as encodeURIComponent and a
  // GET form (space as +) write it.
  const raw = values.filter((value) => value.trim().length >= 4);
  const forms = [
    ...new Set([
      ...normalized
        .filter((value) => value.length >= 4)
        .flatMap((value) => {
          const name = JSON.stringify(value).slice(1, -1);
          return [value, name, name.replaceAll("'", "''")];
        }),
      ...[...raw, ...normalized.filter((value) => value.length >= 4)].flatMap(
        (value) => [
          value,
          encodeURIComponent(value),
          new URLSearchParams([["", value]]).toString().slice(1),
        ],
      ),
    ]),
  ].sort((a, b) => b.length - a.length);
  if (!forms.length) return masked;
  const pattern = new RegExp(
    forms.map((form) => form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"),
    "g",
  );
  // Split on the mask so a value cannot match inside a mask already written.
  return masked
    .split(PASSWORD_MASK)
    .map((part) => part.replace(pattern, PASSWORD_MASK))
    .join(PASSWORD_MASK);
}

// Copies of Playwright's normalizeWhiteSpace and yamlEscapeValueIfNeeded
// quoting (1.66): the snapshot prints a textbox value in this form.
function normalizeWhiteSpace(text: string): string {
  return text
    .replace(/[\u200b\u00ad]/g, "")
    .trim()
    .replace(/\s+/g, " ");
}

function yamlQuote(text: string): string {
  return (
    '"' +
    // eslint-disable-next-line no-control-regex -- Playwright escapes them
    text.replace(/[\\"\x00-\x1f\x7f-\x9f]/g, (c) => {
      switch (c) {
        case "\\":
          return "\\\\";
        case '"':
          return '\\"';
        case "\b":
          return "\\b";
        case "\f":
          return "\\f";
        case "\n":
          return "\\n";
        case "\r":
          return "\\r";
        case "\t":
          return "\\t";
        default:
          return "\\x" + c.charCodeAt(0).toString(16).padStart(2, "0");
      }
    }) +
    '"'
  );
}
