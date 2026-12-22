import type { Frame } from "playwright-core";
import type { BrowserResult } from "./browser-actions";
import { MAX_FRAME_DEPTH, withinDeadline } from "./browser-frames";

/** Replaces the value of a password field in a read. */
export const PASSWORD_MASK = "[password masked]";

/** What the office saw in the password fields of one browser: the values
 * they held, and an identity (CSS selector) for each field that was
 * type=password, so it stays a password field after the page shows it. */
export type PasswordMemory = {
  values: string[];
  fields: string[];
  // Values of the text fields of unchecked documents, masked only in the
  // query and fragment of an address.
  addressValues: string[];
  // The documents that got an input before a read of their fields answered,
  // by documentKey. Every text field of one counts as a password field.
  unchecked: Set<string>;
  // The same, for a document whose identity is not known yet.
  losses: PasswordLoss[];
};

/** An input went out while a frame's read had no answer. */
export type PasswordLoss = {
  tab: string;
  main: boolean;
  // The documents that answered the read of that input.
  exempt: Set<string>;
  // The read that did not answer. None: the frame was past the scan's caps.
  read?: Promise<PasswordFacts>;
};

/** Identifies a document within a browser: the tab's Chrome target id, main
 * or child frame, and the document's performance.timeOrigin. */
export function documentKey(
  tab: string,
  main: boolean,
  timeOrigin: number,
): string {
  return `${tab}|${main ? "main" : "child"}|${timeOrigin}`;
}

/** One read of the password fields of a page's frames. shown: a field in the
 * password-field list is not type=password now and holds a value. */
export type PasswordScan = {
  values: string[];
  fields: string[];
  shown: boolean;
  // The values of every text field in an unchecked document. They mask the
  // action's own result, and later addresses.
  textValues: string[];
  // The frames whose document is unchecked.
  uncheckedFrames: Set<Frame>;
};

const MAX_VALUES = 64;
const MAX_FIELDS = 16;
const MAX_SCAN_FRAMES = 64;
const READ_RETRY_MS = 50;

export function newPasswordMemory(): PasswordMemory {
  return {
    values: [],
    fields: [],
    addressValues: [],
    unchecked: new Set(),
    losses: [],
  };
}

/** Adds what a scan or a read found, oldest out past the caps. */
export function rememberPasswords(
  memory: PasswordMemory,
  found: { values: string[]; fields: string[]; addressValues?: string[] },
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
  add(memory.addressValues, found.addressValues ?? [], MAX_VALUES);
}

// A field that says it takes a password is one at any type.
const TOKEN_FIELDS = [
  'input[autocomplete~="current-password" i]',
  'input[autocomplete~="new-password" i]',
];
const TYPED_FIELDS = "input[type=password]";
// Every input that shows its value as text: an unknown type does too.
const TEXT_FIELDS =
  "input" +
  [
    "button",
    "checkbox",
    "color",
    "file",
    "hidden",
    "image",
    "radio",
    "range",
    "reset",
    "submit",
  ]
    .map((type) => `:not([type=${type} i])`)
    .join("");

/** The CSS selector list of password fields: type=password, an autocomplete
 * password token, and each field the memory remembers. In an unchecked
 * document every text field is one. */
export function passwordFieldSelector(
  memory: PasswordMemory,
  unchecked = false,
): string {
  return [
    TYPED_FIELDS,
    ...TOKEN_FIELDS,
    ...memory.fields,
    ...(unchecked ? [TEXT_FIELDS] : []),
  ].join(", ");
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

type PasswordFacts = {
  timeOrigin: number;
  // The values of the fields that are type=password now, and an identity for
  // each.
  values: string[];
  fields: { attribute: string; value: string }[];
  // The values of the listed fields that are not type=password now.
  shown: string[];
  // The value of every other text field.
  texts: string[];
};

// Runs in the page: one read of a document's fields, in open shadow roots
// too, as Playwright's CSS reads them. Its name marks the command that
// carries it.
export function readPasswordFacts(selectors: {
  shown: string;
  text: string;
}): PasswordFacts {
  const facts: PasswordFacts = {
    timeOrigin: globalThis.performance?.timeOrigin,
    values: [],
    fields: [],
    shown: [],
    texts: [],
  };
  const roots: (Document | ShadowRoot)[] = [document];
  for (let root = roots.pop(); root; root = roots.pop())
    for (const element of root.querySelectorAll("*")) {
      if (element.shadowRoot) roots.push(element.shadowRoot);
      if (!(element instanceof HTMLInputElement)) continue;
      const { value } = element;
      if (element.matches("input[type=password]")) {
        facts.values.push(value);
        for (const attribute of ["id", "name"]) {
          const name = element.getAttribute(attribute);
          if (name) facts.fields.push({ attribute, value: name });
        }
      } else if (!value) continue;
      else if (element.matches(selectors.shown)) facts.shown.push(value);
      else if (element.matches(selectors.text)) facts.texts.push(value);
    }
  return facts;
}

// Each frame's read that has no answer yet.
const pendingReads = new WeakMap<Frame, Promise<PasswordFacts>>();

// Starts a read. Its answer goes into the memory also when it comes after
// the caller stopped waiting, or when the caller's other reads fail.
function startRead(
  frame: Frame,
  main: boolean,
  memory: PasswordMemory,
  tab: string,
): Promise<PasswordFacts> {
  const read = Promise.resolve(
    frame.evaluate(readPasswordFacts, {
      shown: shownFieldSelector(memory),
      text: TEXT_FIELDS,
    }),
  ).then((facts) => {
    rememberPasswords(memory, {
      values: [...facts.values, ...facts.shown],
      fields: identities(facts),
    });
    uncheckedValues(memory, tab, main, facts);
    return facts;
  });
  pendingReads.set(frame, read);
  const settled = () => {
    if (pendingReads.get(frame) === read) pendingReads.delete(frame);
  };
  read.then(settled, settled);
  return read;
}

const identities = (facts: PasswordFacts): string[] =>
  facts.fields.map(
    ({ attribute, value }) => `input[${attribute}=${cssString(value)}]`,
  );

// A page can replace its performance object: then the document has no key.
const factsKey = (
  tab: string,
  main: boolean,
  { timeOrigin }: PasswordFacts,
): string | undefined =>
  Number.isFinite(timeOrigin) && timeOrigin > 0
    ? documentKey(tab, main, timeOrigin)
    : undefined;

const failedWith = (error: unknown, words: string): boolean =>
  error instanceof Error && error.message.includes(words);

function dropLoss(memory: PasswordMemory, loss: PasswordLoss): void {
  memory.losses = memory.losses.filter((other) => other !== loss);
}

/** Ends the tab's losses: a goto loaded a new document in its only page. */
export function endLosses(memory: PasswordMemory, tab: string): void {
  memory.losses = memory.losses.filter((loss) => loss.tab !== tab);
}

/** Whether the tab has an unchecked document or a loss. */
export function hasUnchecked(memory: PasswordMemory, tab: string): boolean {
  return (
    memory.losses.some((loss) => loss.tab === tab) ||
    [...memory.unchecked].some((key) => key.startsWith(tab + "|"))
  );
}

// Records an input that went out while a frame had no answer. The input
// before it can have left the same loss: only a document that answered both
// is exempt.
function addLoss(memory: PasswordMemory, loss: PasswordLoss): void {
  const same = memory.losses.find(
    (other) =>
      other.tab === loss.tab &&
      other.main === loss.main &&
      other.read === loss.read,
  );
  if (same) {
    same.exempt = new Set(
      [...same.exempt].filter((key) => loss.exempt.has(key)),
    );
    return;
  }
  memory.losses.push(loss);
  loss.read?.then(
    (facts) => {
      const key = factsKey(loss.tab, loss.main, facts);
      if (!key) return;
      memory.unchecked.add(key);
      dropLoss(memory, loss);
    },
    (error) => {
      // No other failure proves that the document is gone: Playwright words
      // each failed command as a navigation, also one that the office gave
      // up on.
      if (failedWith(error, "Frame was detached")) dropLoss(memory, loss);
    },
  );
}

// The text field values of the document when it is unchecked, undefined when
// it is not. A document that a loss can mean becomes unchecked here.
function uncheckedValues(
  memory: PasswordMemory,
  tab: string,
  main: boolean,
  facts: PasswordFacts,
): string[] | undefined {
  const key = factsKey(tab, main, facts);
  if (key === undefined) {
    if (!hasUnchecked(memory, tab)) return undefined;
  } else {
    if (
      memory.losses.some(
        (loss) =>
          loss.tab === tab && loss.main === main && !loss.exempt.has(key),
      )
    )
      memory.unchecked.add(key);
    if (!memory.unchecked.has(key)) return undefined;
  }
  // Every text field counts as a password field.
  const values = [...facts.values, ...facts.shown, ...facts.texts];
  rememberPasswords(memory, { values: [], fields: [], addressValues: values });
  return facts.texts;
}

/** Reads one frame's fields and adds what it finds to memory. textValues:
 * set when the document is unchecked. Throws when the read fails or ends
 * past deadline (Date.now() time). */
export async function readFramePasswords(
  frame: Frame,
  main: boolean,
  memory: PasswordMemory,
  tab: string,
  deadline: number,
): Promise<{ textValues?: string[] }> {
  const facts = await withinDeadline(
    startRead(frame, main, memory, tab),
    deadline - Date.now(),
  );
  return { textValues: uncheckedValues(memory, tab, main, facts) };
}

// The frames under root that a scan reads, and those past its caps.
function scanFrames(root: Frame): { frames: Frame[]; omitted: Frame[] } {
  const frames: Frame[] = [];
  const omitted: Frame[] = [];
  const collect = (frame: Frame, depth: number) => {
    if (frame.isDetached()) return;
    (frames.length >= MAX_SCAN_FRAMES || depth > MAX_FRAME_DEPTH
      ? omitted
      : frames
    ).push(frame);
    for (const child of frame.childFrames()) collect(child, depth + 1);
  };
  collect(root, 0);
  return { frames, omitted };
}

/** The bounded read directly before an input. The main frame and the
 * action's own frame get inputMs, the other frames otherMs. A frame with no
 * answer leaves a loss, unless cancelled() says that the input does not go
 * out. Never rejects. */
export async function readBeforeInput(input: {
  root: Frame;
  own?: Frame;
  memory: PasswordMemory;
  tab: string;
  inputMs: number;
  otherMs: number;
  cancelled?: () => boolean;
}): Promise<{ textValues: string[]; unanswered: number }> {
  const { root, own, memory, tab } = input;
  const { frames, omitted } = scanFrames(root);
  const answers = new Map<Frame, PasswordFacts>();
  const reads = new Map<Frame, Promise<PasswordFacts>>();
  const read = async (frame: Frame) => {
    const first = frame === root || frame === own;
    const pending = first ? undefined : pendingReads.get(frame);
    if (pending) {
      // Its time is over: it counts when it answers before the others do.
      reads.set(frame, pending);
      pending.then(
        (facts) => answers.set(frame, facts),
        () => {},
      );
      return;
    }
    const deadline = Date.now() + (first ? input.inputMs : input.otherMs);
    for (;;) {
      const started = startRead(frame, frame === root, memory, tab);
      reads.set(frame, started);
      try {
        answers.set(
          frame,
          await withinDeadline(started, deadline - Date.now()),
        );
        return;
      } catch (error) {
        // Perhaps a navigation: the input goes to the document that comes
        // next.
        if (!failedWith(error, "Execution context was destroyed")) return;
        await new Promise((resolve) => setTimeout(resolve, READ_RETRY_MS));
        if (frame.isDetached() || Date.now() >= deadline || input.cancelled?.())
          return;
      }
    }
  };
  await Promise.all(frames.map(read));
  const textValues: string[] = [];
  const exempt = new Set<string>();
  const lost: PasswordLoss[] = [];
  for (const frame of frames) {
    const main = frame === root;
    const facts = answers.get(frame);
    const key = facts && factsKey(tab, main, facts);
    if (facts)
      textValues.push(...(uncheckedValues(memory, tab, main, facts) ?? []));
    if (key) exempt.add(key);
    else if (!frame.isDetached())
      lost.push({
        tab,
        main,
        exempt,
        // A read that ended says nothing about the document any more.
        read:
          pendingReads.get(frame) === reads.get(frame)
            ? reads.get(frame)
            : undefined,
      });
  }
  if (omitted.length) lost.push({ tab, main: false, exempt });
  if (input.cancelled?.()) return { textValues, unanswered: 0 };
  for (const loss of lost) addLoss(memory, loss);
  return { textValues, unanswered: lost.length };
}

/** Reads the fields of root and its child frames, in parallel, within
 * deadline (Date.now() time), and adds what it finds to memory. onlyPage:
 * root is the only page of the tab, so a full scan ends the tab's losses.
 * Throws when a frame cannot be read in time. */
export async function scanPasswordFields(
  root: Frame,
  memory: PasswordMemory,
  deadline: number,
  tab = "",
  onlyPage = false,
): Promise<PasswordScan> {
  const { frames, omitted } = scanFrames(root);
  const reads = await withinDeadline(
    Promise.all(
      frames.map(
        (frame) =>
          // One read at a time for a child frame that does not answer.
          (frame === root ? undefined : pendingReads.get(frame)) ??
          startRead(frame, frame === root, memory, tab),
      ),
    ),
    deadline - Date.now(),
  );
  const uncheckedFrames = new Set<Frame>();
  const textValues: string[] = [];
  reads.forEach((facts, index) => {
    const frame = frames[index];
    const texts = uncheckedValues(memory, tab, frame === root, facts);
    if (!texts) return;
    uncheckedFrames.add(frame);
    textValues.push(...texts);
  });
  if (hasUnchecked(memory, tab))
    for (const frame of omitted) uncheckedFrames.add(frame);
  if (
    onlyPage &&
    !omitted.length &&
    reads.every((facts, i) => factsKey(tab, frames[i] === root, facts))
  )
    endLosses(memory, tab);
  return {
    values: reads.flatMap((facts) => [...facts.values, ...facts.shown]),
    fields: reads.flatMap(identities),
    shown: reads.some((facts) => facts.shown.length > 0),
    textValues,
    uncheckedFrames,
  };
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

/** Masks every remembered value in every string an action returns, and the
 * address values in the query and fragment of each url. */
export function maskBrowserResult(
  result: BrowserResult,
  memory: Pick<PasswordMemory, "values" | "addressValues">,
): BrowserResult {
  if (!memory.values.length && !memory.addressValues.length) return result;
  const mask = (text: string) => maskPasswordValues(text, memory.values);
  const maskUrl = (url: string) => {
    const at = url.search(/[?#]/);
    return mask(
      at < 0
        ? url
        : url.slice(0, at) +
            maskPasswordValues(url.slice(at), memory.addressValues),
    );
  };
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
    url: maskUrl(result.url),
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
      url: maskUrl(tab.url),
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
