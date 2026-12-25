// One office call -> checks -> at most one Cua Driver input call (a scroll
// and a drag also read the window before and after, for their check, and an
// input at a place on a web page reads it before). Every check
// lives here: field validation (only the fixed fields of the action), the
// window's own app (resolved by the companion, never taken from the office),
// the grant decision and prompt, and the driver args.
import { randomBytes } from "node:crypto";
import {
  COMPUTER_ACTION_FIELDS,
  COMPUTER_ACTIONS,
  COMPUTER_PROMPT_ANSWERS,
  type ComputerApp,
  type ComputerCall,
  type ComputerPromptAnswer,
  type ComputerPromptClosed,
  type ComputerPromptOpened,
  type ComputerResult,
} from "../shared/computer-protocol";
import {
  NEVER_LIST,
  appKey,
  decide,
  neverGrantable,
  reachesWholeComputer,
  type AppIdentity,
  type GrantStore,
  type AppList,
} from "./grants";
import { createHold } from "./hold";
import { isPopupOf, POPUP_LIST_MS, POPUP_SCAN_MS } from "./identity";
import {
  FIND_CUT,
  FIND_MANY,
  FIND_MAX,
  FIND_NONE,
  FIND_SESSION,
  LARGE_FAILED,
  LARGE_READ,
  LARGE_READ_MS,
  type LargeRead,
  MORE_CUT,
  MORE_DETAIL,
  MORE_END,
  MORE_KEPT_MS,
  MORE_NONE,
  MORE_SESSION,
  NO_ANSWER_DETAIL,
  TREE_ROWS,
  type Tail,
  degradedReason,
  newRows,
  noAnswer,
  rowKey,
} from "./more-rows";
import type { ToolResult } from "./mcp";
import { cropPng, pngSize, type PixelRect } from "./png-crop";
import {
  sameRows,
  scrollEffect,
  scrollRows,
  type ScrollDirection,
  type ScrollRow,
} from "./scroll-check";
import {
  cutTree,
  findRows,
  rowLines,
  treeRows,
  pagesMoved,
  type TreeRow,
  webPages,
  withoutBehind,
  withoutHints,
  type ShownPage,
} from "./web-pages";
import {
  inRect,
  isPopup,
  POPUP_TITLE,
  popupsOver,
  sameRect,
  sightOf,
  type DesktopCalls,
  type KeyStroke,
  type ScreenRect,
  type TopWindow,
} from "./windows-desktop";

export type PromptAnswer = ComputerPromptAnswer;

// How long a call waits for the member's answer at the prompt. The prompt
// itself stays until the member answers or closes it; a call that stops
// waiting answers app_unanswered, and a later answer still writes the grant.
// Well under the office's COMPUTER_CALL_MS, so the office never times out
// first.
export const PROMPT_WAIT_MS = 30_000;

// How long the member can answer an open prompt from the card in their
// Isomux Inbox, from the card's open. After it the card closes and the
// prompt at the computer stays; a later call for the app opens a new card.
export const PROMPT_REMOTE_MS = 15 * 60_000;

// The waits before the reads after a scroll: the app draws the move after
// the input, and a smooth scroll takes a moment.
export const SCROLL_SETTLE = { firstMs: 150, nextMs: 300 };
// Reads after a scroll, at most, until two agree.
const SCROLL_READS = 3;
// The time limit of each check read. The scroll keeps the driver's own wait,
// and the whole call must answer before the office stops waiting
// (COMPUTER_CALL_MS): a read past it gives no `moved`, not a timed-out
// scroll.
const CHECK_READ_MS = 5_000;
// The driver session of the reads that check a scroll or a drag: a read in
// another session leaves the agent's element ids and the frame of its pixel
// clicks as they are (Cua Driver snapshot_store.rs, per-session snapshots).
export const CHECK_SESSION = "isomux-scroll-check";

// The driver stops a read at 250 elements and 1000 ms by default, and the
// pages behind come first. These limits reach the shown page; the time is
// below CHECK_READ_MS.
const PAST_PAGES = { max_elements: 5000, timeout_ms: 4000 };
// The driver session of the agent's second read: in the agent's own session
// it would end the ids of the first one, and the first one can still be the
// answer. A click takes ids of any session.
const PAST_PAGES_SESSION = "isomux-past-pages";

const pictureSize = (result: ToolResult | undefined) => {
  const png = result?.images.find((i) => i.mimeType === "image/png")?.data;
  return png ? pngSize(png) : undefined;
};

const pagesDetail = (count: number) =>
  count === 1
    ? "1 web page in a tab behind the shown one is left out."
    : `${count} web pages in tabs behind the shown one are left out.`;

const NO_PAGE_DETAIL =
  "The shown web page could not be read. Take a screenshot and use x and y.";

const DRAG_DETAIL = {
  changed:
    "The window changed. Read it to check that the drag did what you wanted.",
  unchanged:
    "Nothing in the window changed: the app may not take a drag there.",
};

// After a click in a Mac popup that the driver sent.
const POPUP_DETAIL = {
  closed:
    "The popup closed. Check the app's window: if you picked a login, check that it is in its field.",
  changed: "The popup is still open and changed. Read it again.",
  open: "The popup is still open and looks the same. Check the app's window to see what the click did.",
  picture:
    "The list is still open and only its picture changed: the click may have done nothing. Check the app's window.",
  unchecked:
    "The popup could not be checked after the click. Check the app's window to see what the click did.",
};
const CLICK_IGNORED =
  "The list is still open and nothing in it changed: the click did nothing. Read the list again and try once more.";
const POINTER_OVER_LIST =
  "The member's mouse pointer is over the list, so the app may ignore the click: ask the member to move it away.";

const SCROLL_DETAIL = {
  moved: "The view moved.",
  jumped:
    "The view moved, and nothing that was in view stays in view: content between may be skipped. Scroll back by a smaller amount to see it.",
  still:
    "The view did not move: it is at the end in that direction, or that place does not scroll.",
};

// Windows. Chrome ignores a click on a popup that is younger than this.
export const POPUP_READY_MS = 500;
// How long raise looks for its effect.
export const RAISE_POLL_MS = 100;
// Mac: how long a click in a popup looks for the popup to close.
export const POPUP_CLOSE_MS = 1000;
const POPUP_POLL_MS = 100;
const RAISE_LOOK_MS = 20;

// Windows, real key presses: for an app that takes none in the background
// (Chrome). They go to the window that has the focus, so they are sent in
// pieces of at most KEY_PIECE strokes, each after its own check, with a pause
// after it so that the app reads it.
export const KEY_PIECE = 8;
export const REAL_KEYS = {
  pauseMs: 15,
  // From the start of the call: no key goes out after it. Below the office's
  // COMPUTER_CALL_MS, so the agent never hears computer_timeout while keys
  // still go out.
  callMs: 75_000,
  // How long a raise allows real keys, from the raise or the last real key.
  raisedMs: 10 * 60_000,
};

// Mac: the wait between the companion's click in a web field and the text. In
// the check on a real Mac the field had the focus 200 ms after each click
// (scripts/driver-check.ts).
export const CLICK_FOCUS_MS = 200;
// The words that Cua Driver knows a Chromium browser by on the Mac
// (type_text.rs, is_chromium_identity), as in the names of their apps.
const MAC_CHROMIUM = new Set([
  "chrome",
  "chromium",
  "brave",
  "edge",
  "vivaldi",
  "opera",
  "thorium",
]);

export interface CoreDeps {
  // The computer's platform: key rules and how an app starts differ on the
  // Mac. Defaults to win32.
  platform?: NodeJS.Platform;
  driver: {
    call(
      name: string,
      args: Record<string, unknown>,
      timeoutMs?: number,
    ): Promise<ToolResult>;
  };
  // The window's process and app; null when it cannot be resolved (gone,
  // elevated, no path): such a window is refused. popup: Mac only, a window
  // above the normal layer (Chrome's saved-login list, a context menu).
  resolveWindow(
    windowId: number,
  ): Promise<{ pid: number; identity: AppIdentity; popup?: true } | null>;
  // An app id from `apps` (an AUMID or an exe full path) -> the app on this
  // computer; null when it is not an app the companion can find.
  resolveApp?(app: string): Promise<AppIdentity | null>;
  // Asks the member at the computer, with no time limit. Never rejects: an
  // error or a closed prompt is "deny". An abort (the member answered on
  // the card) closes the prompt window; the answer then does not matter.
  prompt(
    agent: ComputerCall["agent"],
    app: AppIdentity,
    signal?: AbortSignal,
  ): Promise<PromptAnswer>;
  // The office side of the prompt (office.ts sends them): a prompt opened,
  // or opened a new card after the last one expired; a prompt settled, or
  // its card expired. Their trouble never fails a call.
  promptOpened?(frame: ComputerPromptOpened): void;
  promptClosed?(frame: ComputerPromptClosed): void;
  grants: Pick<GrantStore, "grants" | "allowForSession" | "allowAlways">;
  // Defaults to NEVER_LIST.
  never?: AppList;
  // True for a process of the companion itself (a window it shows): its
  // windows are never usable and never listed.
  ownProcess(pid: number): boolean;
  log(line: string): void;
  // An agent acts in an app the member allowed (after the grant check):
  // the tray shows who uses which app now.
  used?(agent: ComputerCall["agent"], app: string): void;
  // Windows: brings the window to the front of the normal windows without
  // activating it (no keys, no clicks, the keyboard focus stays: `desktop`
  // moves it). False when Windows refused. Not given on other platforms.
  raiseWindow?(windowId: number): Promise<boolean>;
  // Windows: the open windows and the keyboard focus. With it, the untitled
  // popups of allowed apps (Chrome's saved-login list) can be listed, read
  // and clicked, and raise gives the window the focus.
  desktop?: DesktopCalls;
  // Tests only: POPUP_READY_MS.
  popupReadyMs?: number;
  // Tests only: RAISE_POLL_MS.
  raisePollMs?: number;
  // Tests only: POPUP_CLOSE_MS. 0 looks once.
  popupCloseMs?: number;
  // Tests only: PROMPT_WAIT_MS.
  promptWaitMs?: number;
  // Tests only: PROMPT_REMOTE_MS.
  promptRemoteMs?: number;
  // Tests only: SCROLL_SETTLE, the waits before the reads after a scroll or
  // a drag.
  scrollSettle?: { firstMs: number; nextMs: number };
}

export interface Core {
  handleCall(call: ComputerCall): Promise<ComputerResult>;
  // The member's answer from the card (office.ts, a promptAnswer frame).
  // Taken once, only for a prompt open in this process whose card has not
  // expired; any other id is ignored.
  answerPrompt(id: string, answer: PromptAnswer): void;
  // The prompts whose card is open, for the office after a reconnect.
  openPrompts(): ComputerPromptOpened[];
}

// Keys the agent may press: named keys, and chords of Ctrl, Alt or Shift
// with one key. A key that types a character (a letter, a digit, Shift with
// one) is not a key press: text goes through `type`. No Win key: it
// reaches the shell, not the window. No paste
// (Ctrl+V; Shift+Insert is not a named key): it puts the member's clipboard
// in a field the agent can then read.
const NAMED_KEYS = new Set([
  "return",
  "tab",
  "escape",
  "space",
  "delete",
  "up",
  "down",
  "left",
  "right",
  "home",
  "end",
  "pageup",
  "pagedown",
  ...Array.from({ length: 12 }, (_, i) => `f${i + 1}`),
]);
const MODIFIERS = new Set(["ctrl", "alt", "shift"]);
const MAC_MODIFIERS = new Set(["ctrl", "alt", "shift", "cmd"]);

// platform: on win32 "cmd" is the Win key and is refused; on darwin "cmd"
// is the Command key (Mac shortcuts are Cmd+letter). Cua Driver posts a
// background key to the window's own process, so a system shortcut does not
// reach the system; the Mac rules below keep them out anyway: no paste in
// any form, no Cmd+Tab or Cmd+Space, no Cmd with Ctrl (lock) or with
// Alt+Shift (log out).
export function parseKeys(
  keys: unknown,
  platform: NodeJS.Platform,
): { key: string; modifiers: string[] } | undefined {
  if (typeof keys !== "string" || keys.length > 40) return undefined;
  const parts = keys.toLowerCase().split("+");
  const key = parts.pop()!;
  const modifiers = parts;
  const allowed = platform === "darwin" ? MAC_MODIFIERS : MODIFIERS;
  if (
    new Set(modifiers).size !== modifiers.length ||
    modifiers.some((m) => !allowed.has(m))
  )
    return undefined;
  const has = (m: string) => modifiers.includes(m);
  if (key === "v" && (has("ctrl") || has("cmd"))) return undefined;
  if (has("cmd")) {
    if (has("ctrl") || (has("alt") && has("shift"))) return undefined;
    if (key === "tab" || key === "space") return undefined;
  }
  if (NAMED_KEYS.has(key)) return { key, modifiers };
  // A letter or digit only with Ctrl, Alt or Cmd: a shortcut, not a
  // character.
  if (/^[a-z0-9]$/.test(key) && (has("ctrl") || has("alt") || has("cmd")))
    return { key, modifiers };
  return undefined;
}

// Control characters (C0, DEL, C1) in agent and app names would forge
// lines in the activity log, or items in the tray menu.
export const plainLine = (line: string) =>
  // eslint-disable-next-line no-control-regex -- control characters are what it removes
  line.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");

// Windows. A posted key stays in the app, but a real one reaches Windows and
// other programs first: these switch the window, open a menu of Windows or
// start another program's shortcut.
const isSystemChord = ({
  key,
  modifiers,
}: {
  key: string;
  modifiers: string[];
}) =>
  (modifiers.includes("alt") && ["tab", "escape", "space"].includes(key)) ||
  (modifiers.includes("ctrl") &&
    (key === "escape" || modifiers.includes("alt")));

// The text as key presses: a line break is Enter, a tab is Tab.
const textStrokes = (text: string): KeyStroke[] =>
  Array.from(text.replace(/\r\n?/g, "\n"), (c) =>
    c === "\n" ? { key: "return" } : c === "\t" ? { key: "tab" } : { text: c },
  );

const TEXT_MAX = 10_000;
const DRIVER_TEXT_MAX = 2000;
const SNAPSHOTS_KEPT = 64;
const ELEMENT = /^(s[0-9a-f]{8}):(\d{1,6})$/;

// How many windows keep the screenshot of their last read, for element
// screenshots.
const IMAGES_KEPT = 4;

// Each row of a snapshot, with its rectangle in pixels of that read's
// screenshot when the driver gave one, and whether that read took a
// screenshot (without one, the rectangles point to pixels that do not exist).
type Snapshot = {
  window: number;
  rows: Map<number, PixelRect | undefined>;
  // A larger read: the rows the agent got of it. Only those have an id.
  given?: Set<number>;
  screenshot: boolean;
  // Each row's role and place in screen points, from the structured
  // elements: a select finds its dropdown again by them. centre: of its
  // frame, also in screen points.
  kinds?: Map<
    number,
    {
      role: string;
      at?: { x: number; y: number };
      centre?: { x: number; y: number };
      // The row it is in.
      parent?: number;
      // A field's text, and whether it is a password field (the driver gives
      // no text for those).
      value?: string;
      password?: boolean;
      // Other rows or texts are in it: Chrome shows those of a rich editor
      // and hides those of an input or a textarea.
      inside?: boolean;
    }
  >;
  // Windows, a Chromium window: the web pages it showed.
  shown?: ShownPage[];
  // Windows. The size of that read's screenshot.
  size?: { width: number; height: number };
  // Windows, a popup: its place at that read.
  popup?: ScreenRect;
  // Windows: the rows that lay in an open popup of the app at that read
  // (Chrome has the rows of its login list in the main window's tree too).
  inPopup?: Set<number>;
};

// The roles Cua Driver gives a dropdown: a Mac popup button (a web <select>
// too) and a Windows combo box.
const DROPDOWN_ROLES = new Set(["AXPopUpButton", "ComboBox"]);
// Points. The dropdown read back is within this of where it was.
const SELECT_TOLERANCE = 2;
// The option of a select: at most this many characters.
const OPTION_MAX = 1000;
// eslint-disable-next-line no-control-regex -- control characters are what it finds
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

const SELECT_UNCHECKED =
  "The option was sent, but the dropdown could not be read back. Read the window to check it.";

// A click on a field out of view does nothing, and the keys would then empty
// another field. Type at x,y clicks there first, which takes a selection
// away: so delete.
const REPLACE_WITH_KEYS =
  "scroll the field into view, click in it, press ctrl+a, press delete, then type at its x and y.";
const FIELD_DETAIL = {
  shows: "The field shows the text.",
  replaced: "The field shows the text. It replaced the old text.",
  unchecked:
    "The text was sent and replaces what the field had, but the field could not be read back. Check it with a screenshot.",
  editor: `The text is in, but this is a rich editor and the page may not have noticed it. Check that the page reacted. If not, raise the window, ${REPLACE_WITH_KEYS}`,
};
const KEYS_SENT =
  "The keys were sent, but nothing checked them. Read the window to see what they did.";

// The web pages a check read found, and whether it read the whole window.
type PagesNow = { shown: ShownPage[]; complete: boolean };

// A read of the window for the drag check and the popup click check: its
// rows and its screenshot.
type View = {
  rows: ScrollRow[];
  kinds: NonNullable<Snapshot["kinds"]>;
  png?: string;
  pages?: PagesNow;
};

// The same rows and the same screenshot bytes (or no screenshot in both).
const sameView = (a: View, b: View) =>
  sameRows(a.rows, b.rows) && a.png === b.png;

// Whether the window changed between two reads: other rows, or both
// screenshots and other bytes (the driver encodes equal pixels as equal
// bytes). Undefined when the rows are the same and a screenshot is missing:
// a canvas can change with no change in the rows.
function viewChanged(before: View, after: View): boolean | undefined {
  if (!sameRows(before.rows, after.rows)) return true;
  if (before.png === undefined || after.png === undefined) return undefined;
  return before.png !== after.png;
}

// Mac: Chrome makes two rows for each entry of its saved-login list, one in
// the other, with the same place and maybe other text. Only the outer one
// takes a click; the inner one ignores it and answers ok.
const LIST_ROW_ROLE = "AXStaticText";

// The outermost row of a text row that is in other text rows.
function outerRow(kinds: NonNullable<Snapshot["kinds"]>, row: number): number {
  if (kinds.get(row)?.role !== LIST_ROW_ROLE) return row;
  for (;;) {
    const parent = kinds.get(row)?.parent;
    // A parent comes before its rows.
    if (
      parent === undefined ||
      parent >= row ||
      kinds.get(parent)?.role !== LIST_ROW_ROLE
    )
      return row;
    row = parent;
  }
}

// Whether a row is the outer row of such a list entry.
const isListRow = (kinds: NonNullable<Snapshot["kinds"]>, row: number) =>
  kinds.get(row)?.role === LIST_ROW_ROLE &&
  [...kinds.values()].some((k) => k.parent === row && k.role === LIST_ROW_ROLE);

// The deepest row at a pixel of the read's screenshot: rows are in tree
// order.
function rowAt(
  rows: Snapshot["rows"],
  p: { x: number; y: number },
): number | undefined {
  let found: number | undefined;
  for (const [row, r] of rows)
    if (r && p.x >= r.x && p.y >= r.y && p.x < r.x + r.w && p.y < r.y + r.h)
      found = row;
  return found;
}

// The rows of a get_window_state read: the indexes of its markdown tree
// ("[N] Role ..." lines), and each one's `screenshot_frame` from the
// structured elements (tree_format "both"). That frame is in pixels of the
// delivered screenshot, so the Retina scale and any downsizing are already
// in it; `frame` is in screen points and is not used.
// Each row's role, its place in screen points (`frame`) and its text, from
// the structured elements of a read.
function parseKinds(result: ToolResult): NonNullable<Snapshot["kinds"]> {
  const kinds: NonNullable<Snapshot["kinds"]> = new Map();
  const elements = result.structured?.elements;
  for (const e of Array.isArray(elements)
    ? (elements as Record<string, unknown>[])
    : []) {
    const index = e?.element_index;
    if (typeof index !== "number" || typeof e.role !== "string") continue;
    const f = e.frame as Record<string, unknown> | undefined;
    const n = (v: unknown): v is number =>
      typeof v === "number" && Number.isFinite(v);
    kinds.set(index, {
      role: e.role,
      ...(f && n(f.x) && n(f.y) ? { at: { x: f.x, y: f.y } } : {}),
      ...(f && n(f.x) && n(f.y) && n(f.w) && n(f.h)
        ? { centre: { x: f.x + f.w / 2, y: f.y + f.h / 2 } }
        : {}),
      ...(typeof e.parent_index === "number" ? { parent: e.parent_index } : {}),
      ...(typeof e.value === "string" ? { value: e.value } : {}),
      ...(e.is_password === true ? { password: true } : {}),
    });
  }
  const texts = result.structured?.observations;
  for (const parent of [
    ...[...kinds.values()].map((k) => k.parent),
    ...(Array.isArray(texts) ? (texts as Record<string, unknown>[]) : []).map(
      (o) => o?.parent_index,
    ),
  ]) {
    const kind = kinds.get(parent as number);
    if (kind) kind.inside = true;
  }
  return kinds;
}

function parseRows(result: ToolResult): Snapshot["rows"] {
  const rows: Snapshot["rows"] = new Map();
  for (const line of result.text.split("\n")) {
    const m = /^\s*(?:-\s*)?\[(\d+)\]\s/.exec(line);
    if (m) rows.set(Number(m[1]), undefined);
  }
  const elements = result.structured?.elements;
  for (const e of Array.isArray(elements)
    ? (elements as Record<string, unknown>[])
    : []) {
    const index = e?.element_index;
    if (typeof index !== "number" || !rows.has(index)) continue;
    const f = e.screenshot_frame as Record<string, unknown> | undefined;
    const n = (v: unknown) => typeof v === "number" && Number.isFinite(v);
    if (f && n(f.x) && n(f.y) && n(f.w) && n(f.h))
      rows.set(index, {
        x: f.x as number,
        y: f.y as number,
        w: f.w as number,
        h: f.h as number,
      });
  }
  return rows;
}

// The markdown tree with "frame=x,y,w,h" right after the "[N]" of each row
// that has a position, in whole pixels of the read's screenshot (the space
// of click x,y). Right after [N], so the companion's value comes before any
// app text, which can itself contain "frame=". Other lines stay as they are.
function withFrames(tree: string, rows: Snapshot["rows"]): string {
  return tree
    .split("\n")
    .map((line) => {
      const m = /^(\s*(?:-\s*)?\[(\d+)\])(\s)/.exec(line);
      const frame = m ? rows.get(Number(m[2])) : undefined;
      if (!m || !frame) return line;
      const r = wholePixels(frame);
      return `${m[1]} frame=${r.x},${r.y},${r.w},${r.h}${line.slice(m[1].length)}`;
    })
    .join("\n");
}

// A rectangle grown to whole pixels: its edges are rounded outward, so the
// crop never cuts off part of the element.
function wholePixels(r: PixelRect): PixelRect {
  const x = Math.floor(r.x);
  const y = Math.floor(r.y);
  return { x, y, w: Math.ceil(r.x + r.w) - x, h: Math.ceil(r.y + r.h) - y };
}

// True when rect has at least one pixel of the image in it.
function meetsImage(png: string, r: PixelRect): boolean {
  const size = pngSize(png);
  return (
    !size ||
    (r.w > 0 &&
      r.h > 0 &&
      r.x < size.width &&
      r.y < size.height &&
      r.x + r.w > 0 &&
      r.y + r.h > 0)
  );
}

function snapshotId(result: ToolResult): string | undefined {
  const s = result.structured?.snapshot_id;
  if (typeof s === "string" && /^s[0-9a-f]{8}$/.test(s)) return s;
  return /snapshot_id=(s[0-9a-f]{8})\b/.exec(result.text)?.[1];
}

const isWindow = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const isCoord = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 100_000;
const isSize = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v > 0 && v < 100_000;

const isMacChromium = ({ exeName }: AppIdentity) =>
  exeName.split(/[^a-z0-9]+/).some((word) => MAC_CHROMIUM.has(word));

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

class Refusal extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
const refuse = (code: string, message: string): never => {
  throw new Refusal(code, message);
};

// The window a driver call is for.
type Base = { pid: number; window_id: number };

// Several driver reasons in one detail of at most DRIVER_TEXT_MAX
// characters (the office's limit), each cut to its share so none is lost.
function joinReasons(reasons: string[]): string {
  const share = Math.floor(
    (DRIVER_TEXT_MAX - (reasons.length - 1)) / reasons.length,
  );
  return reasons.map((r) => r.slice(0, share)).join("\n");
}

// One prompt of an app: at the computer, and on a card in the member's
// Inbox while `card` is set. Settled once, by the first answer.
interface OpenPrompt {
  answer: Promise<PromptAnswer>;
  identity: AppIdentity;
  // The agent of the call that opened the current card.
  agent: ComputerCall["agent"];
  card?: string;
  cardTimer?: ReturnType<typeof setTimeout>;
  // The agents whose call stopped waiting (app_unanswered).
  waited: Set<string>;
  settled: boolean;
  settle(answer: PromptAnswer, by: "computer" | "office"): void;
}

// The app as the prompt names it: its name and the AUMID or exe name, so a
// look-alike name shows what it is.
export const promptAppName = (app: AppIdentity) =>
  `${app.name} (${app.aumid ?? app.exeName})`;

export function createCore(given: CoreDeps): Core {
  const deps: CoreDeps = {
    ...given,
    log: (line) => given.log(plainLine(line)),
  };
  const never = deps.never ?? NEVER_LIST;
  const snapshots = new Map<string, Snapshot>();
  // The snapshot of each window's last read.
  const lastRead = new Map<number, string>();
  // The snapshots of the larger reads since each window's last read: the ids
  // of all of them are good. state: the last read itself when it is a second
  // read past the pages behind. The driver does not end the ids of any of
  // them at the agent's next read, so the companion forgets them there.
  const further = new Map<
    number,
    { more?: string; find?: string; state?: string }
  >();
  // The screenshot of each of these reads, for the last IMAGES_KEPT windows
  // read, in memory only: it leaves the computer only as a crop an agent asks
  // for.
  const images = new Map<number, Map<string, string | undefined>>();
  // What `more` goes on from, for the same windows.
  const tails = new Map<number, Tail>();
  // The end of the last `more` in each window.
  const paging = new Map<number, Promise<unknown>>();
  // The open prompt of each app key, shared by every call for that app,
  // and the prompts whose card is open, by card id.
  const prompts = new Map<string, OpenPrompt>();
  const cards = new Map<string, OpenPrompt>();
  const desktop =
    (deps.platform ?? "win32") === "win32" ? deps.desktop : undefined;
  // When the companion first saw each open popup.
  const popupSeen = new Map<number, number>();
  // Windows: the last raise of each window, and when (or when its last real
  // key went out).
  const raises = new Map<number, { pid: number; at: number }>();
  const hold = createHold();
  // The windows read since the last change of agent; undefined before the
  // first change.
  let readSince: Set<number> | undefined;
  const mac = deps.platform === "darwin";
  // The end of the last call that types or presses keys in each window; on the
  // Mac also a click.
  const typing = new Map<number, Promise<unknown>>();
  // The member hears once per run why screenshots do not work.
  let screenshotFailureLogged = false;

  const remember = (id: string, snapshot: Snapshot) => {
    snapshots.delete(id);
    snapshots.set(id, snapshot);
    while (snapshots.size > SNAPSHOTS_KEPT)
      snapshots.delete(snapshots.keys().next().value!);
  };

  const forget = (id: string | undefined) => {
    if (id) snapshots.delete(id);
  };

  // The agent's read of a window. tail: undefined when `more` has nothing to
  // go on from.
  const keepRead = (
    window: number,
    snapshot: string | undefined,
    png: string | undefined,
    tail: Tail | undefined,
    pastPages: boolean,
  ) => {
    const old = further.get(window);
    forget(old?.more);
    forget(old?.find);
    forget(old?.state);
    further.delete(window);
    if (pastPages && snapshot) further.set(window, { state: snapshot });
    tails.delete(window);
    if (tail) tails.set(window, tail);
    while (tails.size > IMAGES_KEPT) tails.delete(tails.keys().next().value!);
    if (!snapshot) return;
    lastRead.delete(window);
    lastRead.set(window, snapshot);
    while (lastRead.size > SNAPSHOTS_KEPT)
      lastRead.delete(lastRead.keys().next().value!);
    images.delete(window);
    images.set(window, new Map([[snapshot, png]]));
    while (images.size > IMAGES_KEPT)
      images.delete(images.keys().next().value!);
  };

  // A larger read, in the place of the last one of its kind.
  const keepFurther = (
    window: number,
    kind: "more" | "find",
    snapshot: string,
    png: string | undefined,
  ) => {
    const old = further.get(window);
    forget(old?.[kind]);
    images.get(window)?.delete(old?.[kind] ?? "");
    images.get(window)?.set(snapshot, png);
    further.delete(window);
    further.set(window, { ...old, [kind]: snapshot });
    while (further.size > SNAPSHOTS_KEPT)
      further.delete(further.keys().next().value!);
  };

  // Whether a snapshot is of the window as the agent knows it now.
  const isCurrent = (window: number, snapshot: string) =>
    lastRead.get(window) === snapshot ||
    further.get(window)?.more === snapshot ||
    further.get(window)?.find === snapshot;

  // Another agent has the computer: this one waits.
  const refuseBusy = (agent: ComputerCall["agent"]) => {
    const other = hold.busy(agent);
    if (other)
      refuse(
        "computer_busy",
        `${plainLine(other.name)} is using this computer, and only one agent at a time can. Try again in ${Math.ceil(other.freeInMs / 1000)} seconds. Each action of that agent makes the wait longer.`,
      );
  };

  // The computer goes to this call's agent. What the companion kept of the
  // work of another agent goes: that agent, back later, reads again.
  const take = (call: ComputerCall) => {
    if (!hold.take(call)) return;
    snapshots.clear();
    lastRead.clear();
    further.clear();
    images.clear();
    tails.clear();
    raises.clear();
    readSince = new Set();
  };

  // An old place, an old element or the focus in a window that another agent
  // may have changed.
  const refuseUnread = (window: number) => {
    if (readSince && !readSince.has(window))
      refuse(
        "read_again",
        "Another agent used this computer, and you have not read this window since. Read it with state, then go on from what it shows.",
      );
  };

  // An allowed action: the tray shows who uses which app now. Its trouble
  // never fails the action.
  const used = (agent: ComputerCall["agent"], identity: AppIdentity) => {
    try {
      deps.used?.(
        { id: agent.id, name: agent.name },
        identity.name || identity.exeName,
      );
    } catch {
      // ignored
    }
  };

  // Every action in an app comes through here. A call that waits at the
  // prompt does not have the computer, and an agent that must wait for the
  // computer opens no prompt: so no await between the first check and
  // authorize, and none between the second check and take.
  async function enter(call: ComputerCall, identity: AppIdentity) {
    refuseBusy(call.agent);
    await authorize(call.agent, identity);
    refuseBusy(call.agent);
    take(call);
    used(call.agent, identity);
  }

  // The decision for this app, asking the member when it has no grant yet.
  // Concurrent calls for one app share one prompt, also a call that comes
  // after an earlier one stopped waiting for it.
  async function authorize(
    agent: ComputerCall["agent"],
    identity: AppIdentity,
  ): Promise<void> {
    const decision = decide(identity, deps.grants.grants(), never);
    if (decision === "never")
      refuse(
        "app_never_allowed",
        `${identity.name || identity.exeName} can never be used by agents.`,
      );
    if (decision === "allowed") return;
    const key = appKey(identity);
    let pending = prompts.get(key);
    if (!pending) pending = openPrompt(key, agent, identity);
    else if (!pending.card && !pending.settled) {
      // Its card expired: a new call opens a new one.
      pending.agent = { id: agent.id, name: agent.name };
      openCard(pending);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let answer: PromptAnswer | "unanswered";
    try {
      answer = await Promise.race([
        pending.answer,
        new Promise<"unanswered">((resolve) => {
          timer = setTimeout(
            () => resolve("unanswered"),
            deps.promptWaitMs ?? PROMPT_WAIT_MS,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    if (answer === "unanswered" && !pending.settled)
      pending.waited.add(agent.id);
    if (answer === "unanswered")
      refuse(
        "app_unanswered",
        `The member has not answered the prompt for ${identity.name || identity.exeName} on this computer yet. They can answer it on the computer or in their Inbox. When they answer within 15 minutes you get a message; then try again.`,
      );
    if (answer === "deny")
      refuse(
        "app_denied",
        `The member did not allow ${identity.name || identity.exeName} on this computer.`,
      );
  }

  // An office hook's trouble never fails a call.
  const tell = (send: () => void) => {
    try {
      send();
    } catch {
      // the socket's trouble
    }
  };
  const openedFrame = (id: string, open: OpenPrompt): ComputerPromptOpened => ({
    kind: "prompt",
    id,
    agent: { id: open.agent.id, name: open.agent.name },
    app: {
      name: promptAppName(open.identity),
      whole: reachesWholeComputer(open.identity),
    },
  });
  // A card for the prompt: a fresh id, its time, and the office told.
  function openCard(open: OpenPrompt) {
    const id = randomBytes(16).toString("base64url");
    open.card = id;
    cards.set(id, open);
    open.cardTimer = setTimeout(() => {
      if (open.card !== id) return;
      cards.delete(id);
      open.card = undefined;
      tell(() =>
        deps.promptClosed?.({ kind: "promptClosed", id, expired: true }),
      );
    }, deps.promptRemoteMs ?? PROMPT_REMOTE_MS);
    open.cardTimer.unref?.();
    tell(() => deps.promptOpened?.(openedFrame(id, open)));
  }
  // The prompt at the computer and its first card. The first answer wins:
  // the grant is written, the card closes, and a card answer closes the
  // window at the computer.
  function openPrompt(
    key: string,
    agent: ComputerCall["agent"],
    identity: AppIdentity,
  ): OpenPrompt {
    const local = new AbortController();
    let resolve!: (answer: PromptAnswer) => void;
    const first = new Promise<PromptAnswer>((r) => (resolve = r));
    const open: OpenPrompt = {
      answer: first
        .then((answer) => {
          if (answer === "always") deps.grants.allowAlways(key);
          else if (answer === "session") deps.grants.allowForSession(key);
          return answer;
        })
        .finally(() => prompts.delete(key)),
      identity,
      agent: { id: agent.id, name: agent.name },
      waited: new Set(),
      settled: false,
      settle(answer, by) {
        if (open.settled) return;
        open.settled = true;
        clearTimeout(open.cardTimer);
        const card = open.card;
        open.card = undefined;
        if (card) {
          cards.delete(card);
          tell(() =>
            deps.promptClosed?.({
              kind: "promptClosed",
              id: card,
              answer,
              by,
              waited: [...open.waited],
            }),
          );
        }
        if (by === "office") local.abort();
        resolve(answer);
      },
    };
    prompts.set(key, open);
    openCard(open);
    void deps
      .prompt(agent, identity, local.signal)
      .catch((): PromptAnswer => "deny")
      .then((answer) => open.settle(answer, "computer"));
    return open;
  }

  // The window's app, resolved now, the grant for it, and the computer for
  // this call.
  async function target(
    call: ComputerCall,
    window: unknown,
  ): Promise<{
    window: number;
    pid: number;
    identity: AppIdentity;
    popup?: true;
  }> {
    if (!isWindow(window))
      refuse("window_required", "Name the window (a number from apps).");
    const w = window as number;
    let resolved: Awaited<ReturnType<CoreDeps["resolveWindow"]>> = null;
    try {
      resolved = await deps.resolveWindow(w);
    } catch {
      resolved = null;
    }
    if (!resolved)
      refuse(
        "window_unavailable",
        "That window is gone or its app cannot be identified.",
      );
    // A window of the Isomux companion (the grant prompt, the pairing
    // dialog, a message box, the tray menu, the log window): no grant reaches
    // it, also when its app (PowerShell) is allowed.
    if (deps.ownProcess(resolved!.pid))
      refuse(
        "app_never_allowed",
        "Agents can never use this window: it belongs to the Isomux companion.",
      );
    await enter(call, resolved!.identity);
    return { window: w, ...resolved! };
  }

  // An element id must come from a snapshot this companion read of the same
  // window.
  function element(window: number, value: unknown): string {
    const m = typeof value === "string" ? ELEMENT.exec(value) : null;
    const snapshot = m ? snapshots.get(m[1]) : undefined;
    const known = (snapshot?.given ?? snapshot?.rows)?.has(Number(m?.[2]));
    if (!m || !snapshot || snapshot.window !== window || !known)
      refuse(
        "element_unknown",
        "That element is not from the last state of this window. Read the window again.",
      );
    return value as string;
  }

  // What a state call asks to see: no image, the whole window, one element
  // (from the window's last read) or one region (in pixels of the window's
  // screenshot, like click x and y).
  function screenshotOf(
    args: Record<string, unknown>,
  ):
    | { kind: "window" }
    | { kind: "element"; element: string }
    | { kind: "region"; region: PixelRect }
    | undefined {
    if (args.screenshot !== undefined && typeof args.screenshot !== "boolean")
      refuse("bad_field", "screenshot must be true or false.");
    const region = ["x", "y", "width", "height"].filter(
      (k) => args[k] !== undefined,
    );
    if (
      args.screenshot !== true &&
      (args.element !== undefined || region.length)
    )
      refuse(
        "bad_field",
        "element, x, y, width and height need screenshot:true.",
      );
    if (args.screenshot !== true) return undefined;
    if (args.element !== undefined && region.length)
      refuse("bad_target", "Give element or x, y, width and height, not both.");
    if (args.element !== undefined) {
      if (typeof args.element !== "string")
        refuse(
          "element_unknown",
          "That element is not from the last state of this window. Read the window again.",
        );
      return { kind: "element", element: args.element as string };
    }
    if (!region.length) return { kind: "window" };
    if (region.length < 4)
      refuse("bad_target", "A region needs x, y, width and height.");
    if (!isCoord(args.x) || !isCoord(args.y))
      refuse("bad_field", "x and y must be window pixel numbers.");
    if (!isSize(args.width) || !isSize(args.height))
      refuse(
        "bad_field",
        "width and height must be pixel numbers above 0 and below 100000.",
      );
    return {
      kind: "region",
      region: wholePixels({
        x: args.x as number,
        y: args.y as number,
        w: args.width as number,
        h: args.height as number,
      }),
    };
  }

  // What a state call asks for past a read's first rows.
  function furtherOf(
    args: Record<string, unknown>,
  ): { more: true } | { find: string } | undefined {
    if (args.more !== undefined && typeof args.more !== "boolean")
      refuse("bad_field", "more must be true or false.");
    const { find } = args;
    if (
      find !== undefined &&
      (typeof find !== "string" ||
        !find.trim() ||
        find.length > FIND_MAX ||
        CONTROL_CHARS.test(find))
    )
      refuse(
        "bad_field",
        `find must be a text of 1 to ${FIND_MAX} characters, with no control characters.`,
      );
    if (args.more !== true && find === undefined) return undefined;
    if (args.more === true && find !== undefined)
      refuse("bad_field", "Give more or find, not both.");
    if (
      ["screenshot", "element", "x", "y", "width", "height"].some(
        (k) => args[k] !== undefined && args[k] !== false,
      )
    )
      refuse(
        "bad_field",
        "more and find take no screenshot, element, x, y, width or height.",
      );
    return typeof find === "string" ? { find } : { more: true };
  }

  // Where an element of the window's last read is, as a drag end: the
  // centre of its frame, in pixels of that read's screenshot (the driver's
  // drag takes pixels of the window's last screenshot).
  function elementCentre(
    window: number,
    value: unknown,
  ): { x: number; y: number } {
    const [snapshot, row] = element(window, value).split(":");
    if (!isCurrent(window, snapshot))
      refuse(
        "element_unknown",
        "That element is not from the last state of this window. Read the window again.",
      );
    const read = snapshots.get(snapshot)!;
    const frame = read.screenshot ? read.rows.get(Number(row)) : undefined;
    if (!frame)
      refuse(
        "element_unplaced",
        "That element has no position in the window's screenshot.",
      );
    const x = frame!.x + frame!.w / 2;
    const y = frame!.y + frame!.h / 2;
    // The image of that read, when it is still kept, tells whether the
    // centre is inside it.
    const kept = images.get(window)?.get(snapshot);
    const size = kept ? pngSize(kept) : undefined;
    if (x < 0 || y < 0 || (size && (x >= size.width || y >= size.height)))
      refuse(
        "element_unplaced",
        "That element is outside the window's screenshot. Scroll it into view, then read the window again.",
      );
    return { x, y };
  }

  // One end of a drag: an element or both pixel coordinates.
  function dragEnd(
    window: number,
    element: unknown,
    x: unknown,
    y: unknown,
  ): { x: number; y: number } {
    if ((element === undefined) === (x === undefined && y === undefined))
      refuse(
        "bad_target",
        "Give the start as element or x and y, and the end as toElement or toX and toY.",
      );
    if (element !== undefined) return elementCentre(window, element);
    if (!isCoord(x) || !isCoord(y))
      refuse(
        "bad_point",
        "Each end needs both coordinates, as window pixel numbers.",
      );
    return { x: x as number, y: y as number };
  }

  const point = (args: Record<string, unknown>) => {
    if (args.x === undefined && args.y === undefined) return undefined;
    if (!isCoord(args.x) || !isCoord(args.y))
      refuse("bad_point", "x and y must both be window pixel numbers.");
    return { x: args.x as number, y: args.y as number };
  };

  async function input(
    tool: string,
    args: Record<string, unknown>,
  ): Promise<ComputerResult> {
    return driverAnswer(await send(tool, args), args.pid as number);
  }

  const send = (tool: string, args: Record<string, unknown>) =>
    deps.driver.call(tool, { ...args, delivery_mode: "background" });

  // Windows: the driver refused this kind of input for the app and sent
  // nothing. Its refusal of the click before a type at a point names another
  // kind.
  const takesNone = (result: ToolResult, kinds: string[]) =>
    desktop !== undefined &&
    result.isError &&
    result.structured?.code === "background_unavailable" &&
    kinds.includes(result.structured.event_kind as string);

  // One call at a time types or presses keys in a window, with its click, so
  // that two texts do not mix. Every call ends by its own time limit, so the
  // wait ends too.
  async function alone(
    window: number,
    started: number,
    run: () => Promise<ComputerResult>,
  ): Promise<ComputerResult> {
    const before = typing.get(window);
    const mine = (async () => {
      await before?.catch(() => {});
      if (performance.now() - started >= REAL_KEYS.callMs)
        refuse(
          "keys_timeout",
          "The time of this call is over. Nothing was sent. Try again.",
        );
      return run();
    })();
    typing.set(window, mine);
    try {
      return await mine;
    } finally {
      if (typing.get(window) === mine) typing.delete(window);
    }
  }

  // Windows: real key presses, for an app that takes none in the background.
  // They go to the window that has the focus, so only while that is the
  // window this agent raised. started: of the call. mayMove: a key can close
  // the window or open another one of the app, and so move the focus.
  async function realKeys(
    t: { window: number; pid: number; identity: AppIdentity },
    strokes: KeyStroke[],
    started: number,
    mayMove = false,
  ): Promise<ComputerResult> {
    let sent = 0;
    const stop = (code: string, why: string, next: string) =>
      refuse(
        code,
        `${why} ${sent ? `${sent} of ${strokes.length} key presses were sent.` : "No key was sent."} ${next}`,
      );
    const lost = () => {
      raises.delete(t.window);
      stop(
        "focus_lost",
        "The window lost the keyboard focus.",
        "The last ones may have gone to another window. Read this window, raise it again, then send only what is missing.",
      );
    };
    // Every reason to send nothing now. The focus is the last look.
    const look = () => {
      const now = performance.now();
      const resume = sent
        ? "Read the window, then send only what is missing."
        : "Then try again.";
      if (now - started >= REAL_KEYS.callMs)
        stop("keys_timeout", "The time of this call is over.", resume);
      if (prompts.size)
        stop(
          "prompt_open",
          "The member must first answer the open prompt for an app, on this computer or in their Inbox.",
          resume,
        );
      if (decide(t.identity, deps.grants.grants(), never) !== "allowed")
        stop(
          "app_denied",
          `The member no longer allows ${t.identity.name || t.identity.exeName} on this computer.`,
          "",
        );
      const raise = raises.get(t.window);
      if (raise?.pid !== t.pid || now - raise.at >= REAL_KEYS.raisedMs) {
        if (sent) lost();
        stop(
          "focus_needed",
          "This app takes keys only in the window with the keyboard focus, and you did not raise this window.",
          "To fill a field, use type with its element. Instead of return, click the page's button. For other keys, raise the window, then try again.",
        );
      }
      if (desktop!.modifierHeld())
        stop(
          "keys_held",
          "Ctrl, Alt, Shift or the Windows key is held down on the computer.",
          resume,
        );
      if (desktop!.foreground() !== t.window) {
        if (sent) lost();
        stop(
          "focus_needed",
          "This app takes keys only in the window with the keyboard focus, and this window does not have it.",
          "To fill a field, use type with its element. Instead of return, click the page's button. For other keys, raise the window again, or ask the member to click in it, then try again.",
        );
      }
      raise!.at = now;
    };
    while (sent < strokes.length) {
      const piece = strokes.slice(sent, sent + KEY_PIECE);
      // No await between the look and the keys.
      look();
      if (!desktop!.sendKeys(piece))
        stop(
          "keys_blocked",
          "Windows did not take all of the next keys.",
          "Read the window to see what arrived.",
        );
      sent += piece.length;
      await sleep(REAL_KEYS.pauseMs);
    }
    const front = desktop!.foreground();
    if (!strokes.length || front === t.window)
      return { kind: "result", id: "", ok: true, detail: KEYS_SENT };
    const windows = openWindows();
    const closed = !windows.find((w) => w.window === t.window)?.visible;
    const inApp = windows.find((w) => w.window === front)?.pid === t.pid;
    if (!mayMove || !(closed || inApp)) lost();
    if (closed) raises.delete(t.window);
    return {
      kind: "result",
      id: "",
      ok: true,
      detail: closed
        ? "The key was sent, and this window is closed now. Find the app's other windows with apps."
        : "The key was sent, and another window of this app has the keyboard focus now. Find it with apps.",
    };
  }

  // Mac, a Chromium browser: a type at a point as a click there, then the text
  // into the field that has the focus. The driver's own form with a point does
  // not click: it gives the focus to what accessibility finds at the point.
  // That can be the whole page, and then the field loses the focus and the
  // keys go to the page, where one letter can be a shortcut (seen with 0.68.0
  // and 0.85.0). With no target, the driver sends nothing when it sees that no
  // text field has the focus.
  async function clickAndType(
    base: Base,
    p: { x: number; y: number },
    text: string,
  ): Promise<ComputerResult> {
    const clicked = await input("click", { ...base, ...p });
    if (!clicked.ok) return clicked;
    await sleep(CLICK_FOCUS_MS);
    const result = await send("type_text", { ...base, text });
    if (result.isError && result.structured?.code === "no_focused_text_input")
      refuse(
        "text_not_entered",
        "No text was sent: after the click at that point, no text field has the focus. Read the window, then type into the field's element, or at its middle.",
      );
    return driverAnswer(result, base.pid);
  }

  // The one field with the role and the place of an earlier read; undefined
  // when that cannot be told.
  function fieldAt(
    view: View | undefined,
    { role, at }: { role: string; at?: { x: number; y: number } },
  ) {
    const found = [...(view?.kinds.values() ?? [])].filter(
      (k) =>
        at &&
        k.at &&
        k.role === role &&
        Math.abs(k.at.x - at.x) <= SELECT_TOLERANCE &&
        Math.abs(k.at.y - at.y) <= SELECT_TOLERANCE,
    );
    return found.length === 1 ? found[0] : undefined;
  }

  // Windows: writes a field through accessibility, for an app that takes no
  // typing in the background. No key and no focus; the text replaces what the
  // field has. The driver decides whether the write moves the focus: 0.68.0
  // took it from a window that had it, 0.85.0 does not
  // (scripts/windows-driver-measure.ts).
  async function writeField(
    base: Base,
    token: string,
    text: string,
  ): Promise<ComputerResult> {
    const notEntered = (why: string) =>
      refuse(
        "text_not_entered",
        `The text is not in the field: ${why} To add the text with real keys, raise the window, then type at the field's x and y. To replace the old text, raise it, ${REPLACE_WITH_KEYS}`,
      );
    const [snapshot, row] = token.split(":");
    const read = snapshots.get(snapshot)?.kinds?.get(Number(row));
    const before =
      (read && fieldAt(await checkState(base, false), read)) ?? read;
    if (read?.inside || before?.inside)
      notEntered(
        "it is a rich editor with content, and a write would replace all of it.",
      );
    const result = await send("set_value", {
      ...base,
      element_token: token,
      value: text,
    });
    const answer = driverAnswer(result, base.pid);
    if (!answer.ok) {
      if (answer.code !== "driver_refused") return answer;
      notEntered(answer.error);
    }
    const now =
      read &&
      fieldAt(
        await settledRead(
          () => checkState(base, false),
          (a, b) => sameRows(a.rows, b.rows),
        ),
        read,
      );
    const wrote = (detail: string): ComputerResult => ({
      kind: "result",
      id: "",
      ok: true,
      detail,
    });
    if (!now || now.password) return wrote(FIELD_DETAIL.unchecked);
    if (now.inside) return wrote(FIELD_DETAIL.editor);
    // The driver gives no value for a text of spaces only.
    const plain = (value = "") =>
      value.trim() ? value.replaceAll("\r\n", "\n") : "";
    const shows = plain(now.value);
    const old = plain(before?.value);
    if (shows === plain(text))
      return wrote(old ? FIELD_DETAIL.replaced : FIELD_DETAIL.shows);
    if (!shows) notEntered("it shows nothing.");
    if (shows === old) notEntered("it still shows its old text.");
    return wrote(
      `The page changed the text: the field shows "${shows.slice(0, 200)}".`,
    );
  }

  // pid: the target window's process, for a refusal under its own popup.
  function driverAnswer(result: ToolResult, pid?: number): ComputerResult {
    const detail = result.text.slice(0, DRIVER_TEXT_MAX);
    // The driver no longer has the read that the element or the point is
    // from, and its text names sessions and tools agents do not have.
    const gone = [
      result.structured?.code,
      (result.structured?.refusal as { code?: unknown } | undefined)?.code,
    ];
    if (result.isError && gone.includes("stale_element_token"))
      return {
        kind: "result",
        id: "",
        ok: false,
        code: "element_unknown",
        error:
          "That element is not from the last state of this window. Read the window again.",
      };
    if (result.isError && gone.includes("screenshot_context_missing"))
      return {
        kind: "result",
        id: "",
        ok: false,
        code: "read_again",
        error: "x and y need a new read of this window. Read it with state.",
      };
    // The Mac driver refuses a background click that would open a web
    // dropdown's menu (the menu brings the browser in front), and its text
    // names tools agents do not have.
    if (
      result.isError &&
      result.structured?.code === "select_menu_would_raise_window"
    )
      return {
        kind: "result",
        id: "",
        ok: false,
        code: "use_select",
        error:
          "That is a web dropdown: choose its option with select (window, element, option).",
      };
    // Windows refuses an input injected at a screen point that another window
    // covers (the grant prompt included), and its text says to retry in the
    // foreground, which agents cannot ask for. Raise uncovers the point. A
    // posted click (a left click in Chrome, for example) goes to the target
    // window by its handle and is not refused. A value write (type by element,
    // select) into a Chromium window that is fully covered or minimized is
    // refused with the same code. 0.68.0 wrote there, and the page got it.
    if (result.isError && result.structured?.code === "background_occluded")
      return {
        kind: "result",
        id: "",
        ok: false,
        code: "window_covered",
        error:
          "This window is minimized, or another window covers it: raise it, then try again.",
      };
    // The Mac refuses a background input at a point that a popup or menu of
    // the same app covers (it would land on the window under it), and its
    // text names tools agents do not have. The popup is a window of its own:
    // the agent reads it and clicks in it.
    const covering = result.structured;
    if (
      result.isError &&
      covering?.code === "target_occluded" &&
      pid !== undefined &&
      covering.covering_pid === pid &&
      isWindow(covering.covering_window)
    )
      return {
        kind: "result",
        id: "",
        ok: false,
        code: "popup_covers",
        error: `A popup or menu of this app covers that point. It is window ${covering.covering_window}: read it with state, then click in it.`,
      };
    if (result.isError)
      return {
        kind: "result",
        id: "",
        ok: false,
        code: "driver_refused",
        error: detail,
      };
    return { kind: "result", id: "", ok: true, detail };
  }

  // Windows: the open windows, front to back. Each look notes the popups
  // that are new and forgets those that closed.
  function openWindows(): TopWindow[] {
    const windows = desktop?.topWindows() ?? [];
    const open = new Set(windows.filter(isPopup).map((w) => w.window));
    for (const known of popupSeen.keys())
      if (!open.has(known)) popupSeen.delete(known);
    for (const window of open)
      if (!popupSeen.has(window)) popupSeen.set(window, performance.now());
    return windows;
  }
  const popupOf = (windows: TopWindow[], window: number) =>
    windows.find((w) => w.window === window && isPopup(w));

  // Every read of a window. The driver reads a popup only while it has a
  // title.
  async function readWindow(
    args: Base & Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<ToolResult> {
    const popup = popupOf(openWindows(), args.window_id);
    if (popup) desktop!.setTitle(popup.window, POPUP_TITLE);
    try {
      return await deps.driver.call("get_window_state", args, timeoutMs);
    } finally {
      if (popup) desktop!.setTitle(popup.window, "");
    }
  }

  // A pixel of the window's last screenshot, in screen points.
  function screenPoint(
    windows: TopWindow[],
    window: number,
    p: { x: number; y: number },
  ): { x: number; y: number } | undefined {
    const r = windows.find((w) => w.window === window)?.rect;
    if (!r) return undefined;
    const size = snapshots.get(lastRead.get(window) ?? "")?.size;
    return {
      x: r.left + (size ? (p.x * (r.right - r.left)) / size.width : p.x),
      y: r.top + (size ? (p.y * (r.bottom - r.top)) / size.height : p.y),
    };
  }

  // Windows: the driver posts a click to the window it is told, also where a
  // popup of the app covers it, and the page under the popup gets it. Refused
  // here. places: element ids, or pixels of the window's last screenshot.
  function refuseCovered(
    window: number,
    places: (string | { x: number; y: number })[],
  ) {
    if (!desktop) return;
    const windows = openWindows();
    const popups = popupsOver(windows, window);
    for (const place of places) {
      const [snapshot, row] = typeof place === "string" ? place.split(":") : [];
      const read = snapshot ? snapshots.get(snapshot) : undefined;
      const at =
        typeof place === "string"
          ? read?.kinds?.get(Number(row))?.centre
          : screenPoint(windows, window, place);
      const popup = at && popups.find((w) => inRect(w.rect, at));
      if (popup)
        refuse(
          "popup_covers",
          `A popup or menu of this app covers that point. It is window ${popup.window}: read it with state, then click in it. To close it, click a free point of this window.`,
        );
      if (read?.inPopup?.has(Number(row)))
        refuse(
          "element_unknown",
          "That element was in or under a popup that is closed now. Read the window again.",
        );
    }
  }

  // Windows, before a click in a popup: waits until the popup is old enough
  // to take it, and refuses when the place is not where the agent read it.
  // Gives the popup; undefined for any other window.
  async function popupHolds(
    window: number,
    element?: string,
  ): Promise<TopWindow | undefined> {
    if (!desktop) return undefined;
    const [snapshot, row] = element?.split(":") ?? [lastRead.get(window) ?? ""];
    const read = snapshots.get(snapshot);
    const closed = () =>
      refuse("window_unavailable", "That popup is closed. Open it again.");
    if (!popupOf(openWindows(), window)) {
      // An app can hide the popup's window and keep it.
      if (read?.popup) closed();
      return undefined;
    }
    const age = performance.now() - popupSeen.get(window)!;
    const wait = (deps.popupReadyMs ?? POPUP_READY_MS) - age;
    if (wait > 0) await sleep(wait);
    const popup = popupOf(openWindows(), window);
    if (!popup) closed();
    const centre = read?.kinds?.get(Number(row))?.centre;
    if (
      !read?.popup ||
      !sameRect(read.popup, popup!.rect) ||
      (element && !(centre && inRect(popup!.rect, centre)))
    )
      refuse(
        "popup_moved",
        "The popup moved, or that place is not in view in it. Read the popup's window again.",
      );
    return popup;
  }

  // Windows: the window in front of the others, then the keyboard focus. The
  // answer says what Windows did: it can refuse the focus, and it can leave
  // the window where nobody sees it.
  async function raiseWithFocus(t: {
    window: number;
    pid: number;
  }): Promise<ComputerResult> {
    // The member's next key would go to the raised window, not to the prompt.
    const refusePrompt = () => {
      if (prompts.size)
        refuse(
          "prompt_open",
          "The member must first answer the open prompt for an app, on this computer or in their Inbox.",
        );
    };
    refusePrompt();
    const windows = openWindows();
    let window = t.window;
    if (popupOf(windows, window)) {
      const owner = desktop!.rootOwner(window);
      if (
        owner === window ||
        windows.find((w) => w.window === owner)?.pid !== t.pid
      )
        refuse(
          "raise_failed",
          "That is a popup or menu: raise the app's own window.",
        );
      window = owner;
    }
    if (!(await deps.raiseWindow?.(window)))
      refuse("raise_failed", "The window could not be brought to the front.");
    refusePrompt();
    desktop!.setForeground(window);
    desktop!.announce(window);
    const until = performance.now() + (deps.raisePollMs ?? RAISE_POLL_MS);
    let sight = sightOf(openWindows(), window);
    let focus = desktop!.foreground() === window;
    while ((sight !== "in front" || !focus) && performance.now() < until) {
      await sleep(RAISE_LOOK_MS);
      sight = sightOf(openWindows(), window);
      focus = desktop!.foreground() === window;
    }
    if (sight === "hidden")
      refuse(
        "raise_failed",
        "Windows does not show the window. Ask the member to bring it to the front.",
      );
    // Without the focus too: a click by the member can still give it.
    raises.set(window, { pid: t.pid, at: performance.now() });
    return {
      kind: "result",
      id: "",
      ok: true,
      detail:
        (sight === "covered"
          ? "Another window still covers the window: ask the member to bring it to the front if they must see it. "
          : "The window is in front. ") +
        (focus
          ? "It has the keyboard focus: what the member types now goes to it."
          : "The keyboard focus did not move. You can click in the window without it."),
    };
  }

  // The web pages the window showed at its last read.
  const shownPages = (window: number) =>
    snapshots.get(lastRead.get(window) ?? "")?.shown;

  // A read of the window for a check, in its own driver session: the rows
  // with a place, the screenshot when asked, and in a Chromium window on
  // Windows the pages it shows, with no row of a page behind. Undefined when
  // the read failed or is degraded.
  async function checkState(
    base: Base,
    screenshot: boolean,
  ): Promise<View | undefined> {
    const web = shownPages(base.window_id) !== undefined;
    try {
      let result = await readWindow(
        {
          ...base,
          tree_format: "elements",
          include_screenshot: screenshot,
          session: CHECK_SESSION,
          ...(web ? PAST_PAGES : {}),
        },
        CHECK_READ_MS,
      );
      if (
        result.isError ||
        !result.structured ||
        result.structured.degraded === true
      )
        return undefined;
      const pages = web ? webPages(result, true) : undefined;
      if (pages) result = withoutBehind(result, pages);
      const png = result.images.find((i) => i.mimeType === "image/png")?.data;
      return {
        rows: scrollRows(result) ?? [],
        kinds: parseKinds(result),
        ...(png ? { png } : {}),
        ...(pages
          ? {
              pages: {
                shown: pages.shown,
                complete: result.structured?.truncated !== true,
              },
            }
          : {}),
      };
    } catch {
      return undefined;
    }
  }

  // A read of the window for the scroll check: tree only. Undefined when it
  // cannot be compared.
  async function checkRead(base: Base): Promise<ScrollRow[] | undefined> {
    const rows = (await checkState(base, false))?.rows;
    return rows?.length ? rows : undefined;
  }

  // A read of the window for the drag check: tree and screenshot. A read
  // with no rows (a canvas) is a good read: its screenshot decides.
  const viewRead = (base: Base) => checkState(base, true);

  // Mac: the row of a saved-login list that a click in a popup is for, as an
  // element id; undefined when it is for something else.
  function listRow(
    window: number,
    place: string | { x: number; y: number },
  ): string | undefined {
    const [snapshot, index] =
      typeof place === "string"
        ? place.split(":")
        : [lastRead.get(window) ?? ""];
    const read = snapshots.get(snapshot);
    if (!read?.kinds) return undefined;
    const row =
      typeof place === "string"
        ? Number(index)
        : read.screenshot
          ? rowAt(read.rows, place)
          : undefined;
    if (row === undefined) return undefined;
    const outer = outerRow(read.kinds, row);
    return isListRow(read.kinds, outer) ? `${snapshot}:${outer}` : undefined;
  }

  // Mac: a popup's place now, "gone" when it is closed, undefined when the
  // driver could not list the app's windows.
  async function popupNow(
    base: Base,
  ): Promise<Record<string, unknown> | "gone" | undefined> {
    const listed = await deps.driver
      .call(
        "list_windows",
        { pid: base.pid, on_screen_only: true },
        POPUP_LIST_MS,
      )
      .catch(() => undefined);
    const records = listed?.structured?.windows;
    if (!listed || listed.isError || !Array.isArray(records)) return undefined;
    return (
      (records as Record<string, unknown>[]).find(
        (r) =>
          r.window_id === base.window_id &&
          isPopupOf(r as Parameters<typeof isPopupOf>[0], base.pid),
      ) ?? "gone"
    );
  }

  // Mac: whether the member's pointer is over the popup. It only adds a
  // hint, so a failed read is no.
  async function pointerOver(popup: Record<string, unknown>) {
    const b = popup.bounds as Record<string, number> | undefined;
    const at = (
      await deps.driver
        .call("get_cursor_position", {}, POPUP_LIST_MS)
        .catch(() => undefined)
    )?.structured as Record<string, number> | undefined;
    return (
      !!b &&
      !!at &&
      at.x >= b.x &&
      at.y >= b.y &&
      at.x < b.x + b.width &&
      at.y < b.y + b.height
    );
  }

  // Mac: a click in a popup, and what it did there. The driver answers ok
  // also when the app ignored the click. list: the click is for a row of a
  // saved-login list, which closes or changes when it takes a click. Any
  // other popup can stay as it is after a good click (a palette).
  async function popupClick(
    base: Base,
    list: boolean,
    send: () => Promise<ComputerResult>,
  ): Promise<ComputerResult> {
    const before = await viewRead(base);
    const result = await send();
    if (!result.ok) return result;
    const tell = (detail: string): ComputerResult => ({
      ...result,
      detail: joinReasons([result.detail ?? "", detail]),
    });
    const until = performance.now() + (deps.popupCloseMs ?? POPUP_CLOSE_MS);
    // The last look that worked decides.
    let popup = await popupNow(base);
    while (popup !== "gone" && performance.now() < until) {
      await sleep(POPUP_POLL_MS);
      popup = (await popupNow(base)) ?? popup;
    }
    if (popup === "gone") return tell(POPUP_DETAIL.closed);
    const after = await viewRead(base);
    if (!after || !popup)
      return tell(
        (await popupNow(base)) === "gone"
          ? POPUP_DETAIL.closed
          : POPUP_DETAIL.unchecked,
      );
    const changed = before && viewChanged(before, after);
    if (changed === undefined) return tell(POPUP_DETAIL.unchecked);
    if (!list) return tell(changed ? POPUP_DETAIL.changed : POPUP_DETAIL.open);
    // The member's pointer over the list changes its picture too.
    if (changed)
      return tell(
        sameRows(before.rows, after.rows)
          ? POPUP_DETAIL.picture
          : POPUP_DETAIL.changed,
      );
    return refuse(
      "click_ignored",
      (await pointerOver(popup))
        ? joinReasons([CLICK_IGNORED, POINTER_OVER_LIST])
        : CLICK_IGNORED,
    );
  }

  // An input at a place on the screen lands on whatever is there now. Refused
  // when a web page of the read the place comes from has moved, or another
  // one is shown there. A check read that failed does not stop the agent.
  function refuseMoved(from: ShownPage[] | undefined, now?: PagesNow) {
    if (from && now && pagesMoved(from, now))
      refuse(
        "page_moved",
        "The web page moved or changed since you read this window. Read the window again.",
      );
  }

  // The same with its own check read: before a click and a type at a point.
  // snapshot: the read the place comes from, by default the window's last.
  async function placeHolds(base: Base, snapshot?: string): Promise<void> {
    const from = snapshot
      ? snapshots.get(snapshot)?.shown
      : shownPages(base.window_id);
    if (from?.length) refuseMoved(from, (await checkState(base, false))?.pages);
  }

  // The agent's read. On Windows a web page behind the shown one is left
  // out, and a read that such a page used up is done again with more room.
  // details: what the agent is told about it. pastPages: the answer is that
  // second read.
  async function stateRead(base: Base): Promise<{
    result: ToolResult;
    shown?: ShownPage[];
    details: string[];
    tail?: Tail;
    pastPages?: boolean;
  }> {
    // "both" adds each element's frame to the markdown tree.
    const args = { ...base, tree_format: "both" };
    // rows: of the read, `cut` when others were left out.
    const answer = (
      result: ToolResult,
      rows: TreeRow[],
      shown: ShownPage[] | undefined,
      details: string[],
      cut = false,
    ) => {
      const stopped = cut || result.structured?.truncated === true;
      const numbered = rows.some((r) => r.index !== undefined);
      return {
        result,
        shown,
        details: [
          ...details,
          ...(noAnswer(result)
            ? [NO_ANSWER_DETAIL]
            : stopped && numbered
              ? [MORE_DETAIL]
              : []),
        ],
        ...(numbered
          ? {
              tail: {
                keys: rows.map(rowKey),
                whole: !stopped && result.structured?.degraded !== true,
              },
            }
          : {}),
      };
    };
    const first = withoutHints(await readWindow(args));
    if (first.isError) return { result: first, details: [] };
    const pages =
      (deps.platform ?? "win32") === "win32" ? webPages(first) : undefined;
    const cut = first.structured?.truncated === true;
    if (!pages || (!pages.behind.length && !(cut && pages.guessed)))
      return answer(first, treeRows(first).rows, pages?.shown, []);
    let read = first;
    let found = pages;
    if (cut) {
      let second = await readWindow({
        ...args,
        ...PAST_PAGES,
        session: PAST_PAGES_SESSION,
      }).catch(() => undefined);
      // The driver places x,y on the picture of the agent's own session, the
      // first one. After a resize the second one has other places.
      const [own, other] = [first, second].map(pictureSize);
      if (
        own &&
        other &&
        (own.width !== other.width || own.height !== other.height)
      )
        second = undefined;
      // The second read did not find a shown page: the guess stays.
      if (
        !pages.behind.length &&
        (!second || !webPages(second, true)?.shown.length)
      )
        return answer(first, treeRows(first).rows, pages.shown, []);
      if (!second || second.isError)
        // The first read has only a part of the pages behind. Its picture is
        // still good.
        return {
          result: {
            ...first,
            text: "",
            structured: { ...first.structured, elements: [] },
          },
          shown: [],
          details: [NO_PAGE_DETAIL],
        };
      read = withoutHints(second);
      found = webPages(second, true)!;
    }
    const { result, rows, more } = cutTree(read, found, TREE_ROWS);
    return {
      ...answer(
        result,
        rows,
        found.shown,
        [
          ...(found.shown.length ? [] : [NO_PAGE_DETAIL]),
          ...(found.behind.length ? [pagesDetail(found.behind.length)] : []),
        ],
        more,
      ),
      pastPages: cut,
    };
  }

  // Keeps what the companion knows of a read. before: the open windows at
  // its start. A popup that opened or closed during the read counts too.
  function recordRead(
    window: number,
    result: ToolResult,
    shown: ShownPage[] | undefined,
    before: TopWindow[],
    larger?: { given: Set<number>; placed: boolean },
  ) {
    const popup = popupOf(before, window);
    const over = [before, openWindows()].flatMap((windows) =>
      popupsOver(windows, window),
    );
    const snapshot = snapshotId(result);
    const captured = result.images.find(
      (i) => i.mimeType === "image/png",
    )?.data;
    const rows = parseRows(result);
    const kinds = parseKinds(result);
    const inPopup = [...kinds].flatMap(([row, { centre }]) =>
      centre && over.some((w) => inRect(w.rect, centre)) ? [row] : [],
    );
    const size = captured && desktop ? pngSize(captured) : undefined;
    if (snapshot)
      remember(snapshot, {
        window,
        rows,
        screenshot: larger ? larger.placed : captured !== undefined,
        kinds,
        ...(larger ? { given: larger.given } : {}),
        ...(shown ? { shown } : {}),
        ...(size ? { size } : {}),
        ...(popup ? { popup: popup.rect } : {}),
        ...(inPopup.length ? { inPopup: new Set(inPopup) } : {}),
      });
    return { snapshot, captured, rows };
  }

  // The larger read of `more` and `find`, in a driver session of its own.
  // Refused when the agent's read of the window is another one after it.
  async function largeRead(
    base: Base,
    kind: "more" | "find",
  ): Promise<LargeRead> {
    const window = base.window_id;
    const last = lastRead.get(window);
    const tail = tails.get(window);
    const since = tail?.read;
    const before = openWindows();
    const raw = await readWindow(
      {
        ...base,
        tree_format: "both",
        session: kind === "more" ? MORE_SESSION : FIND_SESSION,
        ...LARGE_READ,
      },
      LARGE_READ_MS,
    ).catch(() => undefined);
    if (
      lastRead.get(window) !== last ||
      (kind === "more" && (tails.get(window) !== tail || tail?.read !== since))
    )
      refuse(
        "read_again",
        "This window was read again during this call. Go on from that read, or try again.",
      );
    const failed = (reason?: string) =>
      refuse(
        "read_failed",
        joinReasons([LARGE_FAILED, ...(reason ? [reason] : [])]),
      );
    if (!raw || raw.isError) failed();
    const read = withoutHints(raw!);
    const pages =
      (deps.platform ?? "win32") === "win32"
        ? webPages(read, shownPages(window) !== undefined)
        : undefined;
    const { rows } = treeRows(read, pages);
    const noPage = !!pages?.behind.length && !pages.shown.length;
    const reason = degradedReason(read);
    if (
      !snapshotId(read) ||
      (!noPage && rows.every((r) => r.index === undefined))
    )
      failed(reason);
    const given = new Set<number>();
    const mine = images.get(window)?.get(last ?? "");
    const size = mine && pngSize(mine);
    const png = read.images.find((i) => i.mimeType === "image/png")?.data;
    const own = png && pngSize(png);
    const placed =
      !!size && !!own && size.width === own.width && size.height === own.height;
    if (kind === "more") {
      // Rows that repeat what the agent has are no new ones.
      if (
        !newRows(tail!.keys, rows).length &&
        (read.structured?.truncated === true || reason)
      )
        failed(noPage ? NO_PAGE_DETAIL : reason);
    }
    const {
      snapshot,
      captured,
      rows: places,
    } = recordRead(
      window,
      {
        ...(pages ? withoutBehind(read, pages) : read),
        text: rowLines(rows).join("\n"),
      },
      pages?.shown,
      before,
      { given, placed },
    );
    keepFurther(window, kind, snapshot!, captured);
    return {
      snapshot: snapshot!,
      rows,
      parents: new Map(
        [...snapshots.get(snapshot!)!.kinds!].map(([n, k]) => [n, k.parent]),
      ),
      given,
      ...(placed ? { places } : {}),
      complete: read.structured?.truncated !== true && !reason && !noPage,
      details: [
        ...(noPage ? [NO_PAGE_DETAIL] : []),
        ...(reason ? [reason] : []),
      ],
    };
  }

  // The answer with rows of a larger read: from now on they have an id.
  function giveRows(
    id: string,
    read: LargeRead,
    rows: TreeRow[],
    details: string[],
  ): ComputerResult {
    for (const { index } of rows)
      if (index !== undefined) read.given.add(index);
    const tree = rowLines(rows).join("\n");
    return {
      kind: "result",
      id,
      ok: true,
      tree: read.places ? withFrames(tree, read.places) : tree,
      snapshot: read.snapshot,
      ...(details.length ? { detail: joinReasons(details) } : {}),
    };
  }

  // One `more` at a time in a window: the next one takes the next page of the
  // same read. undefined: nothing to go on from.
  async function moreInTurn(
    id: string,
    base: Base,
    started: number,
  ): Promise<ComputerResult | undefined> {
    const window = base.window_id;
    const before = paging.get(window);
    const mine = (async () => {
      await before?.catch(() => {});
      const tail = tails.get(window);
      return tail && moreRows(id, base, tail, started);
    })();
    paging.set(window, mine);
    try {
      return await mine;
    } finally {
      if (paging.get(window) === mine) paging.delete(window);
    }
  }

  // `more`: the rows after those the agent has.
  async function moreRows(
    id: string,
    base: Base,
    tail: Tail,
    started: number,
  ): Promise<ComputerResult> {
    const none = (detail: string): ComputerResult => ({
      kind: "result",
      id,
      ok: true,
      tree: "",
      detail,
    });
    if (tail.whole) return none(MORE_NONE);
    let read = tail.read;
    if (read && read.next >= read.rest.length)
      return none(read.complete ? MORE_NONE : MORE_CUT);
    const at = performance.now();
    if (!read || at - read.at >= MORE_KEPT_MS) {
      // After a wait for another `more` that failed: a read now could end
      // after the office stops waiting.
      if (at - started > PROMPT_WAIT_MS + 5_000)
        refuse("read_failed", LARGE_FAILED);
      const larger = await largeRead(base, "more");
      if (read) {
        const missing = new Set(read.rest.slice(read.next));
        tail.keys = read.rows.filter((r) => !missing.has(r)).map(rowKey);
      }
      const rest = newRows(tail.keys, larger.rows);
      read = { ...larger, at, rest, next: 0 };
      tail.read = read;
      if (!rest.length)
        return none(
          joinReasons([...read.details, read.complete ? MORE_NONE : MORE_CUT]),
        );
    }
    const rows = read.rest.slice(read.next, read.next + TREE_ROWS);
    read.next += rows.length;
    return giveRows(id, read, rows, [
      ...read.details,
      read.next < read.rest.length
        ? MORE_DETAIL
        : read.complete
          ? MORE_END
          : MORE_CUT,
    ]);
  }

  // `find`: the rows with a text, and the rows they are in.
  async function findText(
    id: string,
    base: Base,
    find: string,
  ): Promise<ComputerResult> {
    const read = await largeRead(base, "find");
    const { rows, more } = findRows(read.rows, read.parents, find, TREE_ROWS);
    return giveRows(id, read, rows, [
      ...read.details,
      ...(more
        ? [FIND_MANY]
        : !read.complete
          ? [FIND_CUT]
          : rows.length
            ? []
            : [FIND_NONE]),
    ]);
  }

  // Reads the window after an input until two reads agree (at most
  // SCROLL_READS), and gives the last one. Undefined when a read failed.
  async function settledRead<T>(
    read: () => Promise<T | undefined>,
    same: (a: T, b: T) => boolean,
  ): Promise<T | undefined> {
    const settle = deps.scrollSettle ?? SCROLL_SETTLE;
    await sleep(settle.firstMs);
    let last = await read();
    for (let n = 1; n < SCROLL_READS && last; n++) {
      await sleep(settle.nextMs);
      const next = await read();
      if (!next) return undefined;
      const settled = same(last, next);
      last = next;
      if (settled) break;
    }
    return last;
  }

  // Compares the settled read after a scroll with the read before.
  async function scrollCheck(
    base: Base,
    before: ScrollRow[],
    direction: ScrollDirection,
  ): Promise<ReturnType<typeof scrollEffect>> {
    const last = await settledRead(() => checkRead(base), sameRows);
    return last ? scrollEffect(before, last, direction) : undefined;
  }

  // What the dropdown shows after a select: the settled read in the check
  // session, and the one row with the dropdown's role at its place.
  // Undefined when that cannot be told.
  async function selectCheck(
    base: Base,
    kind: { role: string; at?: { x: number; y: number } },
  ): Promise<string | undefined> {
    const at = kind.at;
    if (!at) return undefined;
    const rows = await settledRead(() => checkRead(base), sameRows);
    const found = (rows ?? []).filter(
      (r) =>
        r.role === kind.role &&
        Math.abs(r.frame.x - at.x) <= SELECT_TOLERANCE &&
        Math.abs(r.frame.y - at.y) <= SELECT_TOLERANCE,
    );
    return found.length === 1 && found[0].value ? found[0].value : undefined;
  }

  // Mac: the popups of allowed apps (Chrome's saved-login list, a context
  // menu) are above layer 0, so the list with no pid leaves them out. One
  // short read per pid, all within POPUP_SCAN_MS; a failed or late read
  // drops only that pid's popups.
  async function addPopups(pids: Map<number, ComputerApp>): Promise<void> {
    const reads = [...pids].map(async ([pid, app]) => {
      const result = await deps.driver.call(
        "list_windows",
        { pid, on_screen_only: true },
        POPUP_LIST_MS,
      );
      if (result.isError || !Array.isArray(result.structured?.windows)) return;
      return { app, pid, records: result.structured.windows as unknown[] };
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, POPUP_SCAN_MS);
    });
    const answered: Awaited<(typeof reads)[number]>[] = [];
    await Promise.race([
      Promise.all(
        reads.map((read) =>
          read.then(
            (answer) => void answered.push(answer),
            () => {},
          ),
        ),
      ),
      late,
    ]);
    clearTimeout(timer);
    for (const answer of answered) {
      if (!answer) continue;
      const { app, pid, records } = answer;
      for (const raw of records) {
        const r = raw as Record<string, unknown>;
        if (
          !isWindow(r.window_id) ||
          !isPopupOf(r as Parameters<typeof isPopupOf>[0], pid) ||
          app.windows!.some((w) => w.window === r.window_id)
        )
          continue;
        app.windows!.push({
          window: r.window_id,
          title: typeof r.title === "string" ? r.title.slice(0, 200) : "",
        });
      }
    }
  }

  // Windows: the driver lists no untitled window. A popup counts for its own
  // app, which must be allowed too: apps can share a process.
  async function addWindowsPopups(
    pids: Map<number, ComputerApp>,
    allowed: (identity: AppIdentity) => ComputerApp | undefined,
  ): Promise<void> {
    for (const popup of openWindows()) {
      if (!pids.has(popup.pid) || !isPopup(popup)) continue;
      const resolved = await deps.resolveWindow(popup.window).catch(() => null);
      if (!resolved || deps.ownProcess(resolved.pid)) continue;
      const app = allowed(resolved.identity);
      if (app?.windows?.every((w) => w.window !== popup.window))
        app.windows.push({ window: popup.window, title: "" });
    }
  }

  async function apps(): Promise<ComputerApp[]> {
    const grants = deps.grants.grants();
    const byKey = new Map<string, ComputerApp>();
    // Each pid with a window of an allowed app, and its app.
    const allowedPids = new Map<number, ComputerApp>();
    const listed = await deps.driver.call("list_windows", {});
    const records = Array.isArray(listed.structured?.windows)
      ? (listed.structured.windows as Record<string, unknown>[])
      : [];
    for (const r of records) {
      if (!isWindow(r.window_id)) continue;
      let resolved: Awaited<ReturnType<CoreDeps["resolveWindow"]>> = null;
      try {
        resolved = await deps.resolveWindow(r.window_id);
      } catch {
        resolved = null;
      }
      if (!resolved || deps.ownProcess(resolved.pid)) continue;
      const identity = resolved.identity;
      if (neverGrantable(identity, never)) continue;
      const key = appKey(identity);
      const allowed = decide(identity, grants, never) === "allowed";
      let app = byKey.get(key);
      if (!app) {
        app = {
          app: appId(identity),
          name: identity.name || identity.exeName,
          running: true,
          allowed,
          ...(allowed ? { windows: [] } : {}),
        };
        byKey.set(key, app);
      }
      if (allowed) {
        app.windows!.push({
          window: r.window_id,
          title: typeof r.title === "string" ? r.title.slice(0, 200) : "",
        });
        allowedPids.set(resolved.pid, app);
      }
    }
    if (deps.platform === "darwin") await addPopups(allowedPids);
    if (desktop)
      await addWindowsPopups(allowedPids, (identity) =>
        neverGrantable(identity, never) ||
        decide(identity, grants, never) !== "allowed"
          ? undefined
          : byKey.get(appKey(identity)),
      );
    // Installed apps that are not running, when the driver lists them.
    try {
      const installed = await deps.driver.call("list_apps", {});
      const list = installed.structured?.apps;
      for (const raw of Array.isArray(list)
        ? (list as Record<string, unknown>[])
        : []) {
        const identity = installedIdentity(raw);
        if (!identity || neverGrantable(identity, never)) continue;
        const key = appKey(identity);
        if (byKey.has(key)) continue;
        byKey.set(key, {
          app: appId(identity),
          name: identity.name,
          running: false,
          allowed: decide(identity, grants, never) === "allowed",
        });
      }
    } catch {
      // The running apps are enough.
    }
    return [...byKey.values()];
  }

  // started: performance.now() at the start of the call.
  async function handle(
    call: ComputerCall,
    started: number,
  ): Promise<ComputerResult> {
    const { action, agent } = call;
    if (!COMPUTER_ACTIONS.includes(action))
      refuse("unknown_action", "Unknown action.");
    const args = call.args ?? {};
    const allowedFields = COMPUTER_ACTION_FIELDS[action];
    for (const key of Object.keys(args))
      if (!allowedFields.includes(key))
        refuse("unknown_field", `The ${action} action does not take ${key}.`);

    if (action === "apps")
      return { kind: "result", id: call.id, ok: true, apps: await apps() };

    if (action === "open") {
      if (typeof args.app !== "string" || !args.app || args.app.length > 1000)
        refuse("app_required", "Name the app (an app id from apps).");
      let identity: AppIdentity | null = null;
      try {
        identity = (await deps.resolveApp?.(args.app as string)) ?? null;
      } catch {
        identity = null;
      }
      if (!identity)
        refuse(
          "app_unknown",
          "No such app on this computer. Use an app id from apps.",
        );
      await enter(call, identity!);
      deps.log(`${agent.name} opens ${identity!.name || identity!.exeName}`);
      const launched = await deps.driver.call(
        "launch_app",
        // The driver reads an AUMID without "!" as an app name, which could
        // start another app: only a packaged app starts by its AUMID.
        // The Mac driver starts an app by its bundle path as the name.
        identity!.aumid && identity!.packaged
          ? { aumid: identity!.aumid }
          : deps.platform === "darwin"
            ? { name: identity!.exePath }
            : { path: identity!.exePath },
      );
      if (launched.isError) return driverAnswer(launched);
      const windows = Array.isArray(launched.structured?.windows)
        ? (launched.structured.windows as Record<string, unknown>[])
            .filter((w) => isWindow(w.window_id))
            .map((w) => ({
              window: w.window_id as number,
              title: typeof w.title === "string" ? w.title.slice(0, 200) : "",
            }))
        : [];
      return {
        kind: "result",
        id: call.id,
        ok: true,
        windows,
        detail: launched.text.slice(0, DRIVER_TEXT_MAX),
      };
    }

    // A state screenshot of one element or one region: its fields are
    // checked before the grant and before any read.
    const past = action === "state" ? furtherOf(args) : undefined;
    const shot = action === "state" ? screenshotOf(args) : undefined;

    const t = await target(call, args.window);
    // An element of a `find` is from a read of this agent, also with no other
    // read of the window. A point is not.
    const byFind =
      typeof args.element === "string" &&
      further.get(t.window)?.find === args.element.split(":")[0] &&
      ["x", "y", "toX", "toY"].every((k) => args[k] === undefined);
    if (action !== "state" && action !== "raise" && !byFind)
      refuseUnread(t.window);
    const name = t.identity.name || t.identity.exeName;
    const base = { pid: t.pid, window_id: t.window };

    switch (action) {
      case "state": {
        if (shot?.kind === "element") {
          element(t.window, shot.element);
          const [snapshot, row] = shot.element.split(":");
          if (!isCurrent(t.window, snapshot))
            refuse(
              "element_unknown",
              "That element is not from the last state of this window. Read the window again.",
            );
          deps.log(`${agent.name} reads ${name}`);
          // No new read: the crop comes from the image of the read the agent
          // picked the element from, so it shows that element.
          const kept = images.get(t.window);
          const frame = snapshots.get(snapshot)!.rows.get(Number(row));
          const answer = (png?: string, detail?: string): ComputerResult => ({
            kind: "result",
            id: call.id,
            ok: true,
            snapshot,
            ...(png ? { png } : {}),
            ...(detail ? { detail } : {}),
          });
          if (!kept?.has(snapshot))
            return answer(
              undefined,
              "No image: the screenshot of that read is no longer kept. Read the window again.",
            );
          const image = kept.get(snapshot);
          if (!image)
            return answer(undefined, "No image: that read took no screenshot.");
          if (!frame)
            return answer(
              undefined,
              "No image: that element has no position on the screen.",
            );
          const rect = wholePixels(frame);
          if (!meetsImage(image, rect))
            return answer(
              undefined,
              "No image: that element is outside the window's screenshot. Scroll it into view, then read the window again.",
            );
          const crop = cropPng(image, rect);
          return crop
            ? answer(crop)
            : answer(undefined, "No image: the screenshot could not be cut.");
        }
        deps.log(`${agent.name} reads ${name}`);
        if (past && "find" in past) return findText(call.id, base, past.find);
        const next = past && (await moreInTurn(call.id, base, started));
        if (next) return next;
        // The driver always captures: its pixel clicks are placed on the
        // last screenshot it took. The image goes to the office only when
        // asked.
        const before = openWindows();
        const { result, shown, details, tail, pastPages } =
          await stateRead(base);
        if (result.isError) return driverAnswer(result);
        const { snapshot, captured, rows } = recordRead(
          t.window,
          result,
          shown,
          before,
        );
        keepRead(t.window, snapshot, captured, tail, pastPages === true);
        readSince?.add(t.window);
        // Frames only with a screenshot: with none, they point to pixels
        // that do not exist.
        const tree = captured ? withFrames(result.text, rows) : result.text;
        let png = shot ? captured : undefined;
        // A read the driver could not do in full (the Mac hides every
        // window's tree while the screen is locked): its reason tells the
        // agent why the tree is empty. A screenshot asked for and not taken
        // (Screen Recording off): its reason tells the agent why.
        const reasons: string[] = [...details];
        const degraded = degradedReason(result);
        if (degraded && !reasons.includes(degraded)) reasons.push(degraded);
        const error = result.structured?.screenshot_error as
          { reason?: unknown } | undefined;
        if (shot && !png && typeof error?.reason === "string") {
          reasons.push(error.reason);
          if (!screenshotFailureLogged) {
            screenshotFailureLogged = true;
            deps.log(
              `Cua Driver took no screenshot: ${error.reason.slice(0, DRIVER_TEXT_MAX)}`,
            );
          }
        }
        // A region: only the crop leaves the computer, never the whole
        // window.
        if (shot?.kind === "region" && png) {
          const rect = shot.region;
          png = meetsImage(png, rect) ? cropPng(png, rect) : undefined;
          if (!png)
            reasons.push(
              meetsImage(captured!, rect)
                ? "No image: the screenshot could not be cut."
                : "No image: that region is outside the window's screenshot.",
            );
        }
        // The elements stay here: the agent gets the markdown tree.
        return {
          kind: "result",
          id: call.id,
          ok: true,
          tree,
          ...(snapshot ? { snapshot } : {}),
          ...(png ? { png } : {}),
          ...(reasons.length ? { detail: joinReasons(reasons) } : {}),
        };
      }
      case "click": {
        const p = point(args);
        if ((args.element === undefined) === (p === undefined))
          refuse("bad_target", "Give either element or x and y.");
        if (
          args.button !== undefined &&
          !["left", "right", "middle"].includes(args.button as string)
        )
          refuse("bad_field", "button must be left, right or middle.");
        if (args.double !== undefined && typeof args.double !== "boolean")
          refuse("bad_field", "double must be true or false.");
        // Mac: a left single click in a popup.
        const inPopup =
          t.popup === true &&
          (args.button ?? "left") === "left" &&
          args.double !== true;
        const token =
          args.element !== undefined
            ? element(t.window, args.element)
            : undefined;
        const row = inPopup ? listRow(t.window, token ?? p!) : undefined;
        const target =
          (row ?? token) !== undefined ? { element_token: row ?? token } : p!;
        await placeHolds(
          base,
          p ? undefined : (args.element as string).split(":")[0],
        );
        const popup = await popupHolds(
          t.window,
          p ? undefined : (args.element as string),
        );
        refuseCovered(t.window, [p ?? (args.element as string)]);
        deps.log(`${agent.name} clicks in ${name}`);
        // Chrome ignores a click on a login that the pointer rests on, and
        // answers ok.
        const pointer = popup && desktop!.cursor();
        const send = () =>
          input("click", {
            ...base,
            ...target,
            ...(args.button && args.button !== "left"
              ? { button: args.button }
              : {}),
            ...(args.double ? { count: 2 } : {}),
          });
        // Mac: a click between another call's click and its text would send
        // that text to this field.
        if (mac)
          return alone(t.window, started, () =>
            inPopup ? popupClick(base, row !== undefined, send) : send(),
          );
        if (inPopup) return popupClick(base, row !== undefined, send);
        const result = await send();
        if (!result.ok || !pointer || !inRect(popup.rect, pointer))
          return result;
        return {
          ...result,
          detail: joinReasons([
            result.detail ?? "",
            "The member's mouse pointer is over this popup, so the app may ignore the click. Read the window again to check.",
          ]),
        };
      }
      case "type": {
        if (typeof args.text !== "string" || args.text.length > TEXT_MAX)
          refuse(
            "bad_field",
            `text must be a string of at most ${TEXT_MAX} characters.`,
          );
        // A point: the driver clicks there as `click` does, then types into
        // the field that click focused, in the background to the window's
        // own process. For a field the app leaves out of its tree.
        const p = point(args);
        if ((args.element === undefined) === (p === undefined))
          refuse("bad_target", "Give either element or x and y.");
        const text = args.text as string;
        if (!p) {
          const token = element(t.window, args.element);
          deps.log(`${agent.name} types in ${name}`);
          const typeInto = async () => {
            const result = await send("type_text", {
              ...base,
              element_token: token,
              text,
            });
            return takesNone(result, ["text_input"])
              ? writeField(base, token, text)
              : driverAnswer(result, t.pid);
          };
          return mac ? alone(t.window, started, typeInto) : typeInto();
        }
        return alone(t.window, started, async () => {
          await placeHolds(base);
          refuseCovered(t.window, [p]);
          deps.log(`${agent.name} types in ${name}`);
          if (mac && isMacChromium(t.identity))
            return clickAndType(base, p, text);
          const result = await send("type_text", { ...base, ...p, text });
          return takesNone(result, ["text_input"])
            ? realKeys(t, textStrokes(text), started)
            : driverAnswer(result, t.pid);
        });
      }
      case "key": {
        const parsed = parseKeys(args.keys, deps.platform ?? "win32");
        if (!parsed)
          refuse(
            "bad_keys",
            "keys must be a named key (return, tab, escape, space, delete, arrows, home, end, pageup, pagedown, f1-f12), optionally with ctrl, alt or shift, or ctrl/alt with a letter or digit." +
              (deps.platform === "darwin"
                ? " On a Mac also cmd with a letter, a digit or a named key other than tab and space; never a paste, or cmd with ctrl."
                : ""),
          );
        const token =
          args.element !== undefined
            ? element(t.window, args.element)
            : undefined;
        const { key, modifiers } = parsed!;
        const stroke = { key, ...(modifiers.length ? { modifiers } : {}) };
        return alone(t.window, started, async () => {
          deps.log(`${agent.name} presses ${String(args.keys)} in ${name}`);
          const result = await send("press_key", {
            ...base,
            ...stroke,
            ...(token ? { element_token: token } : {}),
          });
          if (!takesNone(result, ["keystroke", "key_combo"]))
            return driverAnswer(result, t.pid);
          if (isSystemChord(parsed!))
            refuse(
              "bad_keys",
              "In this app agents cannot press alt with tab, escape or space, ctrl with escape, or ctrl with alt: Windows or another program would take them.",
            );
          if (token)
            refuse(
              "bad_target",
              "In this app a key goes to what has the focus in the window: click the element, then send the key without element.",
            );
          return realKeys(t, [stroke], started, true);
        });
      }
      case "scroll": {
        if (!["up", "down", "left", "right"].includes(args.direction as string))
          refuse("bad_field", "direction must be up, down, left or right.");
        const amount = args.amount ?? 3;
        if (
          typeof amount !== "number" ||
          !Number.isInteger(amount) ||
          amount < 1 ||
          amount > 50
        )
          refuse("bad_field", "amount must be a whole number from 1 to 50.");
        const p = point(args);
        if (args.element !== undefined && p)
          refuse("bad_target", "Give element or x and y, not both.");
        const where =
          args.element !== undefined
            ? { element_token: element(t.window, args.element) }
            : (p ?? {});
        deps.log(`${agent.name} scrolls in ${name}`);
        const before = await checkRead(base);
        if (args.element !== undefined)
          refuseCovered(t.window, [args.element as string]);
        else if (p) refuseCovered(t.window, [p]);
        const result = await input("scroll", {
          ...base,
          ...where,
          direction: args.direction,
          amount,
        });
        // Mac: with an element, the driver first scrolls that element into
        // view. When there is nothing more to scroll after that, it answers
        // refused, also when the view moved.
        const mayHaveMoved =
          mac && !result.ok && result.code === "driver_refused";
        if ((!result.ok && !mayHaveMoved) || !before) return result;
        const effect = await scrollCheck(
          base,
          before,
          args.direction as ScrollDirection,
        );
        if (!effect || (!result.ok && !effect.moved)) return result;
        return {
          kind: "result",
          id: "",
          ok: true,
          ...effect,
          detail: !effect.moved
            ? SCROLL_DETAIL.still
            : effect.overlap
              ? SCROLL_DETAIL.moved
              : SCROLL_DETAIL.jumped,
        };
      }
      case "drag": {
        const from = dragEnd(t.window, args.element, args.x, args.y);
        const to = dragEnd(t.window, args.toElement, args.toX, args.toY);
        const before = await viewRead(base);
        for (const end of [args.element, args.toElement])
          refuseMoved(
            end === undefined
              ? shownPages(t.window)
              : snapshots.get((end as string).split(":")[0])?.shown,
            before?.pages,
          );
        refuseCovered(t.window, [
          (args.element as string | undefined) ?? from,
          (args.toElement as string | undefined) ?? to,
        ]);
        deps.log(`${agent.name} drags in ${name}`);
        // A straight line at the driver's own speed.
        const result = await input("drag", {
          ...base,
          from_x: from.x,
          from_y: from.y,
          to_x: to.x,
          to_y: to.y,
        });
        if (!result.ok || !before) return result;
        const after = await settledRead(() => viewRead(base), sameView);
        const changed = after ? viewChanged(before, after) : undefined;
        if (changed === undefined) return result;
        return {
          ...result,
          changed,
          detail: changed ? DRAG_DETAIL.changed : DRAG_DETAIL.unchanged,
        };
      }
      case "select": {
        if (
          typeof args.option !== "string" ||
          !args.option ||
          args.option.length > OPTION_MAX ||
          CONTROL_CHARS.test(args.option)
        )
          refuse(
            "bad_field",
            `option must be the option's text: 1 to ${OPTION_MAX} characters, with no control characters.`,
          );
        const option = args.option as string;
        const token = element(t.window, args.element);
        const [snapshot, row] = token.split(":");
        if (!isCurrent(t.window, snapshot))
          refuse(
            "element_unknown",
            "That element is not from the last state of this window. Read the window again.",
          );
        const kind = snapshots.get(snapshot)!.kinds?.get(Number(row));
        if (!kind || !DROPDOWN_ROLES.has(kind.role))
          refuse("not_a_dropdown", "That element is not a dropdown.");
        // Cua Driver sets a Safari <select> through JavaScript in the front
        // document: the first one there with a matching option, which may be
        // another element, in another window.
        if (deps.platform === "darwin" && t.identity.exeName === "safari.app")
          refuse(
            "select_unsupported",
            "select does not work in Safari: click the dropdown, then the option.",
          );
        deps.log(`${agent.name} chooses an option in ${name}`);
        const result = await deps.driver.call("set_value", {
          ...base,
          element_token: token,
          value: option,
          // The Mac driver's set_value is always in the background and
          // refuses a field it does not know.
          ...(deps.platform === "darwin"
            ? {}
            : { delivery_mode: "background" }),
        });
        if (result.isError) return driverAnswer(result, t.pid);
        const shows = await selectCheck(base, kind!);
        if (shows === undefined)
          return {
            kind: "result",
            id: call.id,
            ok: true,
            detail: SELECT_UNCHECKED,
          };
        if (shows.trim().toLowerCase() !== option.trim().toLowerCase())
          refuse(
            "option_not_selected",
            `The dropdown shows "${shows.slice(0, 200)}", not that option. ` +
              (deps.platform === "darwin"
                ? "Read the window and check the option's exact text."
                : "Click the dropdown, then click the option or press keys (down, return)."),
          );
        return {
          kind: "result",
          id: call.id,
          ok: true,
          detail: `The dropdown shows "${shows.slice(0, 200)}".`,
        };
      }
      case "raise": {
        deps.log(`${agent.name} brings ${name} to the front`);
        if (deps.platform === "darwin") {
          // Activates the app: no keys, no clicks, but the keyboard focus
          // moves to the window.
          const result = await deps.driver.call("bring_to_front", { ...base });
          if (result.isError) return driverAnswer(result);
          return {
            kind: "result",
            id: call.id,
            ok: true,
            detail:
              "The window is in front and has the keyboard focus: what the member types now goes to it.",
          };
        }
        if (desktop) return raiseWithFocus(t);
        if (!deps.raiseWindow || !(await deps.raiseWindow(t.window)))
          refuse(
            "raise_failed",
            "The window could not be brought to the front.",
          );
        return {
          kind: "result",
          id: call.id,
          ok: true,
          detail: "The window is in front. The keyboard focus did not move.",
        };
      }
    }
    return refuse("unknown_action", "Unknown action.");
  }

  return {
    async handleCall(call) {
      try {
        const result = await handle(call, performance.now());
        return { ...result, id: call.id };
      } catch (error) {
        if (error instanceof Refusal)
          return {
            kind: "result",
            id: call.id,
            ok: false,
            code: error.code,
            error: error.message,
          };
        return {
          kind: "result",
          id: call.id,
          ok: false,
          code: "companion_error",
          error: `The action failed: ${(error as Error).message}`.slice(
            0,
            DRIVER_TEXT_MAX,
          ),
        };
      } finally {
        hold.end(call);
      }
    },
    answerPrompt(id, answer) {
      if (!COMPUTER_PROMPT_ANSWERS.includes(answer)) return;
      const open = cards.get(id);
      if (!open || open.settled || open.card !== id) return;
      open.settle(answer, "office");
    },
    openPrompts() {
      return [...cards].map(([id, open]) => openedFrame(id, open));
    },
  };
}

// An installed app from the driver's list_apps record. Cua Driver on
// Windows: a packaged app is kind "uwp" with launch_path
// "shell:appsFolder\<AUMID>"; a desktop app is kind "desktop" with its exe
// path in bundle_id (its launch_path can carry arguments). An aumid or path
// field is read too.
export function installedIdentity(
  raw: Record<string, unknown>,
): AppIdentity | null {
  const name = typeof raw.name === "string" ? raw.name.slice(0, 200) : "";
  const fromShell =
    typeof raw.launch_path === "string"
      ? /^shell:appsfolder\\([^\\\s]+![^\\\s]+)$/i.exec(raw.launch_path)?.[1]
      : undefined;
  // PackageFamilyName!AppId: the driver starts it as a packaged app, and its
  // windows resolve to the same packaged AUMID.
  const aumid =
    typeof raw.aumid === "string" && raw.aumid.includes("!")
      ? raw.aumid
      : fromShell;
  let path =
    typeof raw.path === "string"
      ? raw.path
      : raw.kind === "desktop" && typeof raw.bundle_id === "string"
        ? raw.bundle_id
        : "";
  // Cua Driver on the Mac: bundle_id is a bundle id, not a path, and
  // launch_path is the app bundle ("/System/Applications/Messages.app").
  const macBundle =
    typeof raw.launch_path === "string" && /^\/.*\.app$/i.test(raw.launch_path)
      ? raw.launch_path
      : undefined;
  let absolute = /^([a-zA-Z]:\\|\/)/.test(path);
  if (!aumid && !absolute && macBundle) {
    path = macBundle;
    absolute = true;
  }
  if (!aumid && !absolute) return null;
  return {
    ...(aumid ? { aumid, packaged: true } : {}),
    exePath: absolute ? path : "",
    exeName: absolute ? path.split(/[\\/]/).pop()!.toLowerCase() : "",
    name: name || path || aumid!,
  };
}

// The id `apps` gives an app and `open` takes: a packaged app's AUMID, else
// its exe path (an AUMID a desktop window set names nothing open can start).
export const appId = (identity: AppIdentity) =>
  identity.packaged && identity.aumid ? identity.aumid : identity.exePath;
