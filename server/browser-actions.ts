import type { BrowserGrantScope } from "../shared/browser-extension-protocol";
import { MAX_FRAME_DEPTH } from "./browser-frames";
// Desktop Chrome action contract. Screenshot previews use preview-capture.ts.
import { validUploadPath, type UploadedFile } from "./browser-upload";
import { validDownloadUrl, type DownloadedFile } from "./browser-download";
import type { ChallengeKind } from "./browser-challenge";
export const BROWSER_ACTION_DEADLINE_MS = 30_000;
export const MAX_TEXT_CHARS = 20_000;
export const MAX_SNAPSHOT_CHARS = 20_000;
const MAX_URL_LEN = 2048;
const MAX_SELECTOR_LEN = 500;
// A browser name is at most 40 characters; an id is shorter.
const MAX_BROWSER_LEN = 40;
const MAX_FILL_LEN = 10_000;
const MIN_DIM = 320;
const MAX_DIM = 2560;
const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 800;

const BROWSER_ACTIONS = [
  "tabs",
  "open",
  "goto",
  "snapshot",
  "text",
  "click",
  "fill",
  "select",
  "check",
  "upload",
  "download",
  "press",
  "screenshot",
  "mute",
  "close",
] as const;
type BrowserAction = (typeof BROWSER_ACTIONS)[number];

type BrowserErrorCode =
  | "browser_target_required"
  | "browser_not_paired"
  | "browser_offline"
  | "browser_control_ended"
  | "invalid_request"
  | "action_failed"
  | "action_timeout"
  | "office_page_refused"
  | "agent_tabs_off";

export interface BrowserFailure {
  ok: false;
  status: 400 | 403 | 409 | 500;
  code: BrowserErrorCode;
  error: string;
  /** Dialogs that the failed action opened, in order. */
  dialogs?: BrowserDialog[];
}

interface BrowserSuccess {
  ok: true;
  target?: string;
  tabs?: {
    target: string;
    scope: BrowserGrantScope;
    /** The name of the paired browser that offered the tab. */
    browser: string;
    /** The name of the member whose browser it is. */
    member: string;
    title: string;
    url: string;
    /** Only when true: the tab is on an office page the member did not
     * offer, so title and url are empty. */
    officePageRefused?: true;
  }[];
  /** `tabs` only: names of the manager's browsers with an out-of-date extension. */
  outdatedBrowsers?: string[];
  /** `tabs` only: the connected browsers where this agent may open a tab. */
  agentTabBrowsers?: { id: string; browser: string; member: string }[];
  /** `tabs` only: whether a connected browser of the manager lets this
   * agent open a tab. */
  canOpenTabs?: boolean;
  /** `open` only: the name of the browser that holds the new tab. */
  browser?: string;
  /** `open` only: the name of the member whose browser it is. */
  member?: string;
  /** The page's URL after the action. */
  url: string;
  /** The page's title after the action. */
  title: string;
  /** `snapshot` only: the ARIA tree, the same view a screen reader gets. */
  snapshot?: string;
  /** upload only: selected file metadata; no server path or bytes. */
  uploaded?: UploadedFile;
  /** download only: the saved file. */
  downloaded?: DownloadedFile;
  /** `text` only: the rendered text of the page body. */
  text?: string;
  /** `screenshot` only: PNG bytes for the caller to turn into a chat card. */
  png?: Buffer;
  /** `screenshot` only: attachment name, query string stripped. */
  filename?: string;
  /** `screenshot` only: caption for the card - origin + pathname. */
  caption?: string;
  /** True when the action ended control. */
  closed?: boolean;
  /** `select` only: the selected option values after the change. */
  selected?: string[];
  /** `check` only: the control's checked state, read after the action. */
  checked?: boolean;
  /** `mute` only: the tab's mute state after the action. */
  muted?: boolean;
  /** True when the input completed but a navigation it started had not loaded by the deadline. */
  loading?: boolean;
  /** Dialogs that the action opened, in order. */
  dialogs?: BrowserDialog[];
  /** The page shows a check for humans that did not pass. */
  challenge?: ChallengeKind;
}

export type BrowserResult = BrowserSuccess | BrowserFailure;

/** A JavaScript dialog that a page action opened, and the answer it got. */
export interface BrowserDialog {
  type: string;
  message: string;
  /** True only when an accept was sent and Chrome confirmed it. */
  accepted: boolean;
}

function fail(
  status: 400 | 500,
  code: BrowserErrorCode,
  error: string,
): BrowserFailure {
  return { ok: false, status, code, error };
}

function invalid(error: string): BrowserFailure {
  return fail(400, "invalid_request", error);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function describeShot(raw: string): {
  filename: string;
  caption: string;
} {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { filename: "page.png", caption: "" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    return { filename: "page.png", caption: "" };
  const path = url.pathname === "/" ? "" : url.pathname;
  const slug =
    `${url.host}${path}`.replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 80) ||
    "page";
  return { filename: `${slug}.png`, caption: `${url.origin}${path}` };
}

interface ParsedParams {
  ok: true;
  action: BrowserAction;
  target?: string;
  url?: URL;
  // open only: the id or name of the browser to open the tab in.
  browser?: string;
  framePath?: number[];
  selector?: string;
  text?: string;
  path?: string;
  // download only: the URL to fetch, relative to the page; absent: the page's own.
  href?: string;
  key?: string;
  value?: string;
  label?: string;
  checked?: boolean;
  // mute only: true mutes, false unmutes.
  muted?: boolean;
  dialog?: "accept";
  fullPage?: boolean;
  viewport: { width: number; height: number };
}

function validBrowserBound(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= MIN_DIM &&
    value <= MAX_DIM
  );
}

export function parseBrowserParams(
  body: unknown,
): ParsedParams | BrowserFailure {
  if (!isPlainObject(body)) return invalid("body must be a JSON object");
  const action = body.action;
  if (typeof action !== "string" || !isAction(action)) {
    return invalid(`action must be one of: ${BROWSER_ACTIONS.join(", ")}`);
  }

  const params: ParsedParams = {
    ok: true,
    action,
    viewport: { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT },
  };

  if (body.target !== undefined) {
    if (
      typeof body.target !== "string" ||
      !/^[a-f0-9-]{36}$/.test(body.target) ||
      action === "tabs" ||
      action === "open"
    )
      return invalid(
        "target must be an offered target identifier on a page action",
      );
    params.target = body.target;
  }

  if (body.framePath !== undefined) {
    if (
      ![
        "click",
        "fill",
        "select",
        "check",
        "press",
        "upload",
        "snapshot",
        "text",
      ].includes(action) ||
      !Array.isArray(body.framePath) ||
      body.framePath.length > MAX_FRAME_DEPTH ||
      body.framePath.some(
        (index) => !Number.isSafeInteger(index) || index < 0,
      ) ||
      (action === "press" && typeof body.selector !== "string")
    )
      return invalid(
        "framePath must be an array of up to 8 non-negative safe integers on a read or an element action (frame press requires a selector)",
      );
    params.framePath = body.framePath;
  }

  if (body.viewport !== undefined) {
    if (!isPlainObject(body.viewport))
      return invalid("viewport must be an object {width, height}");
    const { width: w, height: h } = body.viewport;
    if (!validBrowserBound(w) || !validBrowserBound(h)) {
      return invalid(
        `viewport width/height must be integers in ${MIN_DIM}..${MAX_DIM}`,
      );
    }
    params.viewport = { width: w, height: h };
  }

  if (body.browser !== undefined) {
    if (
      action !== "open" ||
      typeof body.browser !== "string" ||
      body.browser.length === 0 ||
      body.browser.length > MAX_BROWSER_LEN
    )
      return invalid(
        `browser must be a browser id or name of 1 to ${MAX_BROWSER_LEN} characters, on the open action`,
      );
    params.browser = body.browser;
  }

  if (action === "goto" || action === "open") {
    const raw = body.url;
    if (typeof raw !== "string" || raw.length === 0)
      return invalid(`url is required for the ${action} action`);
    if (raw.length > MAX_URL_LEN)
      return invalid(`url too long (max ${MAX_URL_LEN} chars)`);
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return invalid(`not a valid URL: ${raw}`);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:")
      return invalid("only http:// and https:// URLs are supported");
    if (url.username || url.password)
      return invalid("URLs with embedded credentials are not allowed");
    params.url = url;
  }

  if (
    action === "click" ||
    action === "fill" ||
    action === "select" ||
    action === "check" ||
    action === "upload"
  ) {
    const selector = body.selector;
    if (typeof selector !== "string" || selector.length === 0)
      return invalid(`selector is required for the ${action} action`);
    if (selector.length > MAX_SELECTOR_LEN)
      return invalid(`selector too long (max ${MAX_SELECTOR_LEN} chars)`);
    params.selector = selector;
  }

  if (action === "select") {
    const fields = (["value", "label"] as const).filter(
      (field) => body[field] !== undefined,
    );
    if (fields.length !== 1 || typeof body[fields[0]] !== "string")
      return invalid("select needs exactly one of value or label, as a string");
    const option = body[fields[0]] as string;
    if (option.length > MAX_FILL_LEN)
      return invalid(`${fields[0]} too long (max ${MAX_FILL_LEN} chars)`);
    params[fields[0]] = option;
  }

  if (action === "check") {
    if (body.checked !== undefined && typeof body.checked !== "boolean")
      return invalid("checked must be a boolean");
    params.checked = body.checked !== false;
  }

  if (body.muted !== undefined || action === "mute") {
    if (
      action !== "mute" ||
      (body.muted !== undefined && typeof body.muted !== "boolean")
    )
      return invalid("muted must be a boolean, on the mute action");
    params.muted = body.muted !== false;
  }

  if (body.dialog !== undefined) {
    if (
      body.dialog !== "accept" ||
      !["click", "press", "select", "check"].includes(action)
    )
      return invalid(
        'dialog must be "accept" on a click, press, select or check action',
      );
    params.dialog = "accept";
  }

  if (action === "download" && body.url !== undefined) {
    if (!validDownloadUrl(body.url))
      return invalid(
        `url must be an http, https, blob or data URL (relative to the page allowed, no credentials, max ${MAX_URL_LEN} chars)`,
      );
    params.href = body.url;
  }

  if (action === "upload" || action === "download") {
    if (!validUploadPath(body.path))
      return invalid(
        "path must be an absolute office-server file path (max 4096 characters)",
      );
    params.path = body.path;
  }

  if (action === "fill") {
    const text = body.text;
    if (typeof text !== "string")
      return invalid("text is required for the fill action");
    if (text.length > MAX_FILL_LEN)
      return invalid(`text too long (max ${MAX_FILL_LEN} chars)`);
    params.text = text;
  }

  if (
    (action === "snapshot" || action === "text") &&
    body.selector !== undefined
  ) {
    if (typeof body.selector !== "string" || body.selector.length === 0)
      return invalid("selector must be a non-empty string");
    if (body.selector.length > MAX_SELECTOR_LEN)
      return invalid(`selector too long (max ${MAX_SELECTOR_LEN} chars)`);
    params.selector = body.selector;
  }

  if (action === "press") {
    const key = body.key;
    if (typeof key !== "string" || key.length === 0)
      return invalid("key is required for the press action");
    if (key.length > MAX_SELECTOR_LEN)
      return invalid(`key too long (max ${MAX_SELECTOR_LEN} chars)`);
    params.key = key;
    const selector = body.selector;
    if (selector !== undefined) {
      if (typeof selector !== "string" || selector.length === 0)
        return invalid("selector must be a non-empty string");
      if (selector.length > MAX_SELECTOR_LEN)
        return invalid(`selector too long (max ${MAX_SELECTOR_LEN} chars)`);
      params.selector = selector;
    }
  }

  if (action === "screenshot" && body.fullPage !== undefined) {
    if (typeof body.fullPage !== "boolean")
      return invalid("fullPage must be a boolean");
    params.fullPage = body.fullPage;
  }

  return params;
}

function isAction(value: string): value is BrowserAction {
  return (BROWSER_ACTIONS as readonly string[]).includes(value);
}
