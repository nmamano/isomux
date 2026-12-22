import { hostFor } from "./member-hosts.ts";
import { selectorSyntaxFailure } from "./browser-selector-errors";
import {
  addFileChunk,
  BrowserUploadError,
  browserUploadExtraMs,
  fileInputSink,
  setSinkFile,
  openBrowserUpload,
  type BrowserUpload,
  type UploadedFile,
} from "./browser-upload";
import {
  BrowserDownloadError,
  downloadMimeType,
  fetchPageDownload,
  MAX_BROWSER_DOWNLOAD_BYTES,
  pageDownloadChunk,
  pageDownloadMeta,
  pageFetchFailure,
  prepareBrowserDownload,
  type DownloadedFile,
  type DownloadTarget,
  type PageDownload,
  type PreparedDownload,
} from "./browser-download";
import { BROWSER_UPLOAD_CHUNK_BYTES } from "./browser-upload";
import type {
  Browser,
  Dialog,
  JSHandle,
  Frame,
  Locator,
  Page,
  Request,
  Response,
} from "playwright-core";
import {
  readBrowserFrames,
  MissingSelectorError,
  probeSelector,
  resolveBrowserFrame,
  SELECTOR_PROBE_MS,
  StalledWaitError,
  UnansweredSelectorError,
  withinDeadline,
} from "./browser-frames";
import { findOpenChallenge } from "./browser-challenge";
import {
  endLosses,
  maskBrowserResult,
  newPasswordMemory,
  passwordFieldSelector,
  readBeforeInput,
  refusesWhileShown,
  scanPasswordFields,
  type PasswordMemory,
  type PasswordScan,
} from "./browser-passwords";
import {
  CHECK_REASON,
  CLICK_REASON,
  EMULATED_VIEWPORT,
  PAGE_UNANSWERED_ADVICE,
  SELECT_REASON,
  checkHitTarget,
  checkNotPerformedReason,
  clickNotPerformedReason,
  degenerateViewport,
  fillNotPerformedReason,
  firstMatchingOption,
  pressNotPerformedReason,
  watchNavigation,
} from "./browser-input";
import { browserExtensionTransport } from "./browser-extension-transport";
import {
  FENCE_CEILING_MS,
  type ExtensionConnection,
  type OfflineOffer,
} from "./browser-extension-bridge";
import {
  commitsErrorPage,
  errorPageWaitMs,
} from "./browser-extension-bridge-helpers";
import {
  chromeStorePage,
  httpOrigin,
  officePageRefused,
} from "./browser-office-gate";
import {
  EXTENSION_MUTE_PACKAGE,
  extensionOutdated,
} from "../shared/browser-extension-protocol";
import {
  EXTENSION_MAX_BYTES,
  type BrowserExtensionService,
} from "./browser-extension-service";
import { storeOutdated } from "./browser-extension-display";
import type { BrowserExtensionStore } from "./browser-extension-store";
import {
  BROWSER_ACTION_DEADLINE_MS,
  parseBrowserParams,
  describeShot,
  MAX_TEXT_CHARS,
  MAX_SNAPSHOT_CHARS,
  type BrowserDialog,
  type BrowserResult,
} from "./browser-actions";

// The dialog policy of the action that runs now. A dialog that opens while no
// action runs stays open for the member.
type ActionDialogs = {
  accept: boolean;
  acceptUsed: boolean;
  records: BrowserDialog[];
  answers: Promise<void>[];
};

type Session = {
  actor: string;
  // The member whose browser it is.
  member: string;
  signal: AbortSignal;
  browser: Browser;
  transport: ReturnType<typeof browserExtensionTransport>;
  page: Page;
  pages: Page[];
  parents: Map<Page, Page>;
  opened: boolean;
  // Pages that got EMULATED_VIEWPORT; they are not measured again.
  emulated: WeakSet<Page>;
  // Check frames that stayed unpassed through a full settle: reported at once.
  challengeFrames: WeakSet<Frame>;
  dialogs?: ActionDialogs;
  // Playwright left a dialog open between actions. 1.62 kept one it did not
  // answer and refused to evaluate on that page after the member answered it;
  // 1.64 drops it at Chrome's close event (checked 2026-11-11), and 1.66.1
  // keeps the same handler. The retire stays as a guard.
  heldDialog?: boolean;
};
const failure = (
  code:
    | "browser_target_required"
    | "browser_not_paired"
    | "browser_offline"
    | "browser_control_ended"
    | "action_failed"
    | "action_timeout",
  error: string,
): BrowserResult => ({ ok: false, status: 500, code, error });
const OFFICE_REFUSED =
  'Browser control refuses an Isomux office page that the member who offered this tab did not offer. Go to another page, or ask that member to offer a tab that shows this page. If that tab already shows as offered, they must turn Use this tab off and on again for it. The new offer has a new target: use action "tabs" to find it.';
const STORE_REFUSED =
  "Chrome does not let extensions act on Chrome Web Store pages. Do this step in Chrome on your manager's paired computer (page `computer`); when you cannot, ask the member.";
// The page data of a refused office page never reaches the agent: no url,
// title, text, snapshot, screenshot or dialog.
const officeRefused = (): BrowserResult => ({
  ok: false,
  status: 403,
  code: "office_page_refused",
  error: OFFICE_REFUSED,
});
const ended = () =>
  failure(
    "browser_control_ended",
    "Browser control ended; pending outcomes may be unknown",
  );
// This action's own timeout. respond() sends every one through
// settleTimeout, which picks the copy after the drain grace.
export const TIMED_OUT_ERROR =
  "The browser action timed out; its outcome may be unknown. Control remains on. Inspect the page before retrying.";
const timedOutResult = () => failure("action_timeout", TIMED_OUT_ERROR);
// This action's own timeout, while its commands still run.
export const STILL_SETTLING_ERROR =
  "The browser action timed out and is still settling; its outcome may be unknown. Control remains on. Wait until it settles, and then inspect the page before retrying.";
const stillSettlingResult = () =>
  failure("action_timeout", STILL_SETTLING_ERROR);
// A fence before this action dispatched anything: only an earlier action's
// outcome is unknown.
export const NOT_SENT_ERROR =
  "This browser action was not sent: the previous action is still settling, and only its outcome is unknown. Control remains on. Inspect the page after it settles before retrying.";
const notSentResult = () => failure("action_timeout", NOT_SENT_ERROR);
// How long a read, or a goto that loaded, waits for the page's title with no
// command in flight. Then the page gave Playwright no script context, which
// a longer wait does not change (task 6950c897).
export const PAGE_ANSWER_MS = 5000;
// A page load older than this can no longer make a goto wait (the gap is at
// most a few seconds), so its record goes.
const LOAD_RECORD_MS = 60_000;
// What one typed key costs beyond its delay: the round trip of its key events
// to Chrome, generously.
const KEY_ROUND_TRIP_MS = 50;
// Fill types this many keys between two checks of the time the rest needs,
// counted at the measured cost of the keys so far (task ed1532b6).
const KEY_CHUNK = 5;
// How long fill lets a page script act on the input before it reads the
// field back.
const FILL_SETTLE_MS = 300;
// An in-page goto that starts no navigation in this time goes through
// Page.navigate instead: Chrome held the script, or the page cancelled the
// navigation.
const IN_PAGE_START_MS = 1000;
const PAGE_UNANSWERED_ERROR = `The page did not answer within ${PAGE_ANSWER_MS / 1000} s. ${PAGE_UNANSWERED_ADVICE}.`;
class PageUnansweredError extends Error {}
// A goto that navigations in the tab replaced on its tries (task 05f10c78).
const NAVIGATION_REPLACED_ERROR =
  "The goto did not finish: another navigation in the tab replaced it. No input was sent. Read the tab before you try again.";
class NavigationReplacedError extends Error {
  // False when no time was left for the second try.
  constructor(readonly retried: boolean) {
    super();
  }
}
// A scoped read whose selector matches no element (task f63edd81).
// The page's bytes did not match the size it reported.
const DOWNLOAD_INCOMPLETE_ERROR =
  "The page's bytes did not match the size it reported; no file was saved.";
// The upload's chunks did not make the whole file in the page.
const UPLOAD_INCOMPLETE_ERROR =
  "The file did not arrive whole in the browser. The input did not change.";
export const MISSING_SELECTOR_ERROR = `The page was not read: ${CLICK_REASON.missing}.`;
const UNANSWERED_SELECTOR_ERROR = `The page was not read: ${CLICK_REASON.unanswered}.`;
// A command whose answer from Chrome was over EXTENSION_MAX_BYTES.
export const ANSWER_TOO_LARGE_ERROR = `The page's answer was over ${EXTENSION_MAX_BYTES / 1024 / 1024} MiB, too large to send. Control remains on. Read a smaller part of the page.`;
// The first line of an error, sorted into a class for the log. The message
// itself can carry page data and never reaches a log.
const ERROR_CLASSES: [RegExp, string][] = [
  [/strict mode violation/, "strict"],
  [/\bnet::ERR_/, "net"],
  [/interrupted by another navigation/, "navigation_interrupted"],
  [/[Ff]rame (?:was|has been) detached/, "frame_detached"],
  [/has been closed|Target closed/, "closed"],
  [/Offer a tab with Allow agent control/, "not_assigned"],
  [/Protocol error/, "protocol"],
];
const errorClass = (error: unknown): string => {
  const first =
    error instanceof Error ? error.message.split("\n", 1)[0] : String(error);
  return ERROR_CLASSES.find(([pattern]) => pattern.test(first))?.[1] ?? "other";
};
// An out-of-date extension may not offer its tabs again after a restart, so
// this replaces the promise that offers come back.
type OutdatedBrowser = { name: string; store: boolean };
// Chrome updates a store install by itself; an unpacked one needs the
// manager. The unpacked line goes last.
const outdatedNote = (browsers: OutdatedBrowser[]) => {
  const names = (store: boolean) =>
    browsers
      .filter((b) => b.store === store)
      .map((b) => b.name)
      .join(", ");
  return [
    names(true) && storeOutdated(names(true)),
    names(false) &&
      `The extension in ${names(false)} is out of date: ask your manager to update it in Integrations → Browser Use.`,
  ]
    .filter(Boolean)
    .join(" ");
};
const offlineError = (outdated: OutdatedBrowser[]) =>
  "No paired Chrome browser is online. " +
  (outdated.length
    ? outdatedNote(outdated)
    : "If the office just restarted, try again in a minute: offers come back with the same targets.");
const offline = (outdated: OutdatedBrowser[]) =>
  failure("browser_offline", offlineError(outdated));
// Where an agent with no tab of its own can still open one.
const OPEN_ELSEWHERE =
  'Another member\'s browser lets you open a tab: pass its id as "browser" (see agentTabBrowsers in action "tabs").';
const withOpenElsewhere = (error: string, elsewhere: boolean) =>
  elsewhere ? `${error} ${OPEN_ELSEWHERE}` : error;
// Tabs that a connection loss took: their browser offers them again with the
// same targets when it reconnects (task 79c264b7).
const heldOffline = (offers: OfflineOffer[], whose: "This" | "Your") => {
  const names = [...new Set(offers.map((o) => `${o.browser} (${o.member})`))];
  const browsers =
    names.length === 1
      ? names[0]
      : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  const one = offers.length === 1;
  const oneBrowser = names.length === 1;
  return failure(
    "browser_offline",
    `${whose} ${one ? "tab is" : "tabs are"} in the ${oneBrowser ? "browser" : "browsers"} ${browsers}, which ${oneBrowser ? "is" : "are"} offline. When ${oneBrowser ? "it reconnects" : "they reconnect"}, ${one ? "the tab comes back with the same target" : "the tabs come back with the same targets"}: try again in a minute.`,
  );
};
const NOT_OFFERED =
  'This target is no longer offered. Use action "tabs" to find the current targets; a tab offered again has a new target.';
const NO_TAB_OPEN_OWN =
  'You have no tab. Open your own: {"action":"open","url":"https://..."}.';
const OFFER_A_TAB =
  "Open the Chrome extension popup on an HTTP(S) tab, choose Agents that include this agent, and turn on Use this tab.";
const AGENT_TABS_OFF =
  'Your manager\'s browser does not let agents open tabs. Use Chrome on their paired computer (page `computer`). When you cannot, give your manager the choice: a `browser-access` ask that turns on "Open their own tabs" (page `action-asks`), offer you a tab, or do the steps themselves.';
const agentTabsOutdated = (browsers: OutdatedBrowser[]) =>
  `${outdatedNote(browsers)} An updated extension can let agents open tabs.`;
const muteOutdated = (browsers: OutdatedBrowser[]) =>
  `${outdatedNote(browsers)} An updated extension can mute tabs.`;
// playwright-core takes most of a second to load, so the office loads it at
// the first browser session, not at boot.
let playwright: Promise<typeof import("playwright-core")> | undefined;
const loadPlaywright = () =>
  (playwright ??= import("playwright-core").catch((error: unknown) => {
    playwright = undefined;
    throw error;
  }));
const SETTLEMENT_GRACE_MS = 1000;
// Time an input's checks leave for the response, and the time a settle leaves
// for reading the title.
const INPUT_RESERVE_MS = 1500;
const TITLE_RESERVE_MS = 500;
const MAX_DIALOG_MESSAGE = 2000;
// The time a password scan around an input, or before a screenshot, may take.
const PASSWORD_SCAN_MS = 1000;
// The time the read directly before an input may take, in the main frame and
// in the action's own frame.
const PASSWORD_INPUT_MS = 5000;
// An input that waits for that read goes out, or is dropped, this long before
// Playwright gives up on it.
const INPUT_HOLD_MARGIN_MS = 500;
// How long a browser's password memory outlives its last connection.
const PASSWORD_MEMORY_MS = 10 * 60_000;
// The actions that send input to the page: a password scan comes before and
// after each.
const INPUT_ACTIONS = new Set([
  "click",
  "fill",
  "select",
  "check",
  "press",
  "upload",
]);
// How long a check waits for a control to take the state after its click.
const CHECK_SETTLE_MS = 3000;
const CHECK_POLL_MS = 100;
const PLAYWRIGHT_CLOSED_TARGET =
  "Target page, context or browser has been closed";
// Pace and input of a person (task 806eadc5).
const PAGE_NOT_LOADED = "The page did not load.";
const withoutHash = (href: string): string => {
  const parsed = new URL(href);
  parsed.hash = "";
  return parsed.href;
};
// A goto to another page of the current origin runs in the page, so that the
// site sees the headers of a link click (Sec-Fetch-Site same-origin and a
// Referer). An opaque origin never does, and a hash change on the same
// document stays with page.goto.
const inPageGoto = (current: string, url: string): boolean => {
  const from = httpOrigin(current);
  if (from === undefined || from !== httpOrigin(url)) return false;
  return withoutHash(current) !== withoutHash(url) || new URL(url).hash === "";
};
// Worded as Playwright words it, so that errorClass reads
// navigation_interrupted and the goto gets its second try.
const pageNavigationInterrupted = (url: string) =>
  new Error(
    `Navigation to "${url}" is interrupted by another navigation in the page`,
  );
// Navigates the page with location.assign and waits for its load. A failed
// load rejects as page.goto does. A navigation that the page cancels goes
// through page.goto. False when the page ends on Chrome's error page.
async function gotoInPage(
  page: Page,
  url: string,
  timeout: number,
): Promise<boolean> {
  const main = page.mainFrame();
  const navigated = main.waitForNavigation({ waitUntil: "load", timeout });
  navigated.catch(() => {});
  let started!: () => void;
  const start = new Promise<void>((resolve) => {
    started = resolve;
  });
  // The goto's own requests: one for its URL (a request has no fragment),
  // and each server redirect of one.
  const own = new Set<Request>();
  const ownUrls = new Set<string>();
  let lastOwn: Request | undefined;
  // The last one has an answer or failed: its own outcome ends the goto.
  let ownSettled = false;
  const target = withoutHash(url);
  const onRequest = (request: Request) => {
    if (!request.isNavigationRequest() || request.frame() !== main) return;
    const from = request.redirectedFrom();
    if (from ? own.has(from) : withoutHash(request.url()) === target) {
      own.add(request);
      ownUrls.add(withoutHash(request.url()));
      lastOwn = request;
      ownSettled = false;
    }
    started();
  };
  const onFailed = (request: Request) => {
    if (request === lastOwn) ownSettled = true;
  };
  // A load that finishes with no new document (a 204 or 205) ends the goto
  // as Chrome ends page.goto: aborted.
  let committed = false;
  let abort!: (error: Error) => void;
  const noCommit = new Promise<never>((_, reject) => {
    abort = reject;
  });
  noCommit.catch(() => {});
  // The URL of the first main-frame navigation, the one that ends the wait.
  // The page can change its URL later (history API), so it is read here.
  let endedAt: string | undefined;
  const onNavigated = (frame: Frame) => {
    if (frame !== main) return;
    endedAt ??= frame.url();
    committed = true;
    started();
  };
  const onFinished = (request: Request) => {
    if (request === lastOwn) ownSettled = true;
    if (
      !committed &&
      request.isNavigationRequest() &&
      request.frame() === main &&
      (status === 204 || status === 205)
    )
      abort(new Error("net::ERR_ABORTED"));
  };
  // The status of the last main-frame response: an aborted load after a 2xx
  // with content is a download, which page.goto reports as no page load.
  let status: number | undefined;
  const onResponse = (response: Response) => {
    const request = response.request();
    if (request.isNavigationRequest() && request.frame() === main)
      status = response.status();
    if (request === lastOwn) ownSettled = true;
  };
  page.on("request", onRequest);
  page.on("framenavigated", onNavigated);
  page.on("response", onResponse);
  page.on("requestfinished", onFinished);
  page.on("requestfailed", onFailed);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // Chrome can hold the script while another navigation is on its way;
    // then, and when the page cancels the navigation, page.goto runs. A held
    // script runs in the old document only.
    let failed: { error: unknown } | undefined;
    void page
      .evaluate((href) => window.location.assign(href), url)
      .catch((error: unknown) => {
        // The new document can replace the page before evaluate answers.
        if (
          !(error instanceof Error) ||
          !error.message.includes("Execution context was destroyed")
        )
          failed = { error };
      });
    const cancelled = await Promise.race([
      start.then(() => false),
      navigated.then(
        () => false,
        () => false,
      ),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), IN_PAGE_START_MS);
      }),
    ]);
    if (cancelled && failed) throw failed.error;
    if (cancelled) await page.goto(url, { waitUntil: "load", timeout });
    else {
      await Promise.race([
        noCommit,
        navigated.catch((error: unknown) => {
          if (
            error instanceof Error &&
            error.message.includes("net::ERR_ABORTED") &&
            status !== undefined &&
            status >= 200 &&
            status < 300 &&
            status !== 204 &&
            status !== 205
          )
            throw new Error("Download is starting");
          // The abort of a page navigation that the goto's own replaced,
          // while the goto's own still loads.
          if (
            error instanceof Error &&
            error.message.includes("net::ERR_ABORTED") &&
            lastOwn &&
            !ownSettled
          )
            throw pageNavigationInterrupted(url);
          throw error;
        }),
      ]);
      // The wait ended on a navigation that the page started. A page that
      // routes the goto's URL itself sends no request.
      const at = endedAt ?? page.url();
      if (
        !at.startsWith("chrome-error:") &&
        withoutHash(at) !== target &&
        !ownUrls.has(withoutHash(at))
      )
        throw pageNavigationInterrupted(url);
    }
  } finally {
    page.off("requestfinished", onFinished);
    page.off("requestfailed", onFailed);
    clearTimeout(timer);
    page.off("request", onRequest);
    page.off("framenavigated", onNavigated);
    page.off("response", onResponse);
  }
  return !page.url().startsWith("chrome-error:");
}
// Runs a goto, and once more in the time left when a navigation that the
// page started replaced it: a goto sends no input, so its second load is the
// same request (task 05f10c78). A second such failure ends the goto.
async function gotoPastInterrupt<T>(
  deadline: number,
  first: () => Promise<T>,
  again: (timeout: number) => Promise<T>,
  retried: () => void,
): Promise<T> {
  try {
    return await first();
  } catch (error) {
    if (errorClass(error) !== "navigation_interrupted") throw error;
  }
  const left = deadline - performance.now();
  if (left <= 0) throw new NavigationReplacedError(false);
  try {
    const result = await again(left);
    retried();
    return result;
  } catch (error) {
    if (errorClass(error) === "navigation_interrupted")
      throw new NavigationReplacedError(true);
    throw error;
  }
}
// The network error code on an error's first line.
const netError = (error: unknown): string | undefined =>
  error instanceof Error
    ? /\bnet::ERR_[A-Z0-9_]+/.exec(error.message.split("\n", 1)[0])?.[0]
    : undefined;
// Runs a goto. One that fails with a network error returns once Chrome has
// committed its error page, or at a bound, so that the commit cannot
// interrupt the next goto.
async function afterErrorPage<T>(
  page: Page,
  deadline: number,
  goto: () => Promise<T>,
): Promise<T> {
  const main = page.mainFrame();
  const committed = Promise.withResolvers<void>();
  const onNavigated = (frame: Frame) => {
    if (frame === main && frame.url().startsWith("chrome-error:"))
      committed.resolve();
  };
  page.on("framenavigated", onNavigated);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await goto();
  } catch (error) {
    const code = netError(error);
    if (code !== undefined && commitsErrorPage(code))
      await Promise.race([
        committed.promise,
        new Promise((resolve) => {
          timer = setTimeout(resolve, errorPageWaitMs(deadline));
        }),
      ]);
    throw error;
  } finally {
    clearTimeout(timer);
    page.off("framenavigated", onNavigated);
  }
}
// Text that fill may type key by key: printable ASCII. Its length is
// bounded by the time the action has left.
const keyedText = (text: string): boolean =>
  text.length > 0 && /^[\x20-\x7e]*$/.test(text);
// Runs in the page: a plain text field with the focus, typed key by key. An
// autocomplete box would send a request per key.
function keyedField(element: Element): boolean {
  if (!element.matches(":focus")) return false;
  const auto = element.getAttribute("aria-autocomplete");
  if (
    element.getAttribute("role") === "combobox" ||
    (auto !== null && auto !== "none")
  )
    return false;
  if (element instanceof HTMLTextAreaElement) return !element.readOnly;
  return (
    element instanceof HTMLInputElement &&
    !element.readOnly &&
    !element.hasAttribute("list") &&
    ["text", "email", "url", "tel", "password"].includes(element.type)
  );
}
// Runs in the page: the value the field takes for the text, and the length
// limit the browser applies to typed and inserted text. A one-line input
// takes a line break as a space and sanitizes the rest by its type (an email
// field drops the spaces at the ends). Other elements are not read back.
type FieldFacts = { expected: string | null; maxLength: number | null };
function fillFacts(element: Element, text: string): FieldFacts {
  const doc = element.ownerDocument;
  if (element instanceof HTMLTextAreaElement) {
    const probe = doc.createElement("textarea");
    probe.value = text;
    return {
      expected: probe.value,
      maxLength: element.maxLength >= 0 ? element.maxLength : null,
    };
  }
  if (element instanceof HTMLInputElement) {
    const probe = doc.createElement("input");
    probe.type = element.type;
    probe.value = text.replace(/\r\n|\r|\n/g, " ");
    const limited = ["text", "search", "url", "tel", "email", "password"];
    return {
      expected: probe.value,
      maxLength:
        limited.includes(element.type) && element.maxLength >= 0
          ? element.maxLength
          : null,
    };
  }
  return { expected: null, maxLength: null };
}
// Runs in the page: the value of the field, or null when it left the page.
function fieldValue(elements: Element[]): string | null {
  const element = elements[0];
  return element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement
    ? element.value
    : null;
}
const NOT_PERFORMED = {
  click: "The click was not performed",
  select: "The option was not selected",
  fill: "The text was not filled",
  press: "The key was not pressed",
} as const;
const notPerformed = (action: keyof typeof NOT_PERFORMED, reason: string) =>
  failure("action_failed", `${NOT_PERFORMED[action]}: ${reason}.`);
// A key that can copy, cut or paste, while a page shows a password.
const PASSWORD_SHOWN_REASON = "a password shows on the page. Hide it first";
const PASSWORD_UNCHECKED_REASON =
  "the page's password fields could not be checked. Try again";
const PASSWORD_UNKNOWN_REASON =
  "a text field on the page can hold a password. To use this key, goto another page, then this one";
const SCREENSHOT_UNCHECKED_ERROR =
  "The screenshot was not taken: the page's password fields could not be checked. Try again.";
const fillTooLong = (maxLength: number) =>
  notPerformed("fill", `the field takes at most ${maxLength} characters`);
// A field that does not hold the text after the fill. The value is not
// echoed: it can be a password.
const fillChanged = (value: string, expected: string) =>
  failure(
    "action_failed",
    value.length > 0 &&
      value.length < expected.length &&
      expected.startsWith(value)
      ? `The field holds only the first ${value.length} of ${expected.length} characters.`
      : "The page changed the text in the field. Read the field before you go on.",
  );
const notChecked = (wanted: boolean, reason: string) =>
  failure(
    "action_failed",
    `The control was not ${wanted ? "checked" : "unchecked"}: ${reason}.`,
  );
// A dialog that opens while an action runs is answered at once. One that
// opens between actions stays open for the member: the listener only keeps
// Playwright from closing it, which it does without catching a failed answer,
// and that ends the server process.
function answerDialog(owner: Session, dialog: Dialog): void {
  const action = owner.dialogs;
  if (!action) {
    owner.heldDialog = true;
    return;
  }
  const type = dialog.type();
  const accept =
    type === "beforeunload" || (action.accept && !action.acceptUsed);
  if (action.accept && type !== "beforeunload") action.acceptUsed = true;
  const record: BrowserDialog = {
    type,
    message: dialog.message().slice(0, MAX_DIALOG_MESSAGE),
    accepted: false,
  };
  const answered = (accept ? dialog.accept() : dialog.dismiss()).then(
    () => {
      record.accepted = accept;
    },
    () => {},
  );
  action.records.push(record);
  action.answers.push(answered);
}
type Resolved = {
  connection: ExtensionConnection;
  grant: string;
  target: string;
  offerOrigin: string | undefined;
  // A tab the agent opened: only it gets an emulated viewport.
  opened?: boolean;
};
const same = (a: Resolved | undefined, b: Resolved | undefined): boolean =>
  a?.connection === b?.connection && a?.grant === b?.grant;

// Only what the sessions read, so a test fake is typed without a cast.
export type ExtensionSessionService = Pick<
  BrowserExtensionService,
  "bridge" | "outdatedBrowsers"
> & { store: Pick<BrowserExtensionStore, "paired"> };

// Human pace for agent input (task 806eadc5). Each value is drawn per use.
export type BrowserPace = {
  // Mouse-down to mouse-up of a click.
  pressMs?: () => number;
  // The least time from a page load to the next goto on the same origin.
  gapMs?: () => number;
  // The time between two keys of a field typed key by key.
  keyDelayMs?: () => number;
};
const DEFAULT_PACE: Required<BrowserPace> = {
  pressMs: () => 50 + Math.random() * 70,
  gapMs: () => 2000 + Math.random() * 3000,
  keyDelayMs: () => 80,
};

export class ExtensionBrowserSessions {
  private sessions = new Map<string, Session>();
  private queues = new Map<string, Promise<unknown>>();
  constructor(
    private service: ExtensionSessionService,
    private owner: (agent: string) => string | undefined,
    private mayUse: (member: string, agent: string) => boolean,
    private actionDeadline: () => number = () => BROWSER_ACTION_DEADLINE_MS,
    private fenceCeiling: () => number = () => FENCE_CEILING_MS,
    private pageAnswer: () => number = () => PAGE_ANSWER_MS,
    pace: BrowserPace = {},
    private settlementGrace: () => number = () => SETTLEMENT_GRACE_MS,
    // A frame's read around an input, or before a screenshot.
    private passwordScan: () => number = () => PASSWORD_SCAN_MS,
    // The main frame's and the action's own frame's read before an input.
    private passwordInput: () => number = () => PASSWORD_INPUT_MS,
  ) {
    this.pace = { ...DEFAULT_PACE, ...pace };
  }
  private pace: Required<BrowserPace>;
  // Per offer handle (unique across browsers), each origin's last page load:
  // the end of an action during which a main-frame navigation request went
  // to it.
  private loads = new Map<string, Map<string, number>>();
  private recordLoads(target: string, origins: Iterable<string>): void {
    const now = performance.now();
    for (const [handle, byOrigin] of this.loads) {
      for (const [origin, at] of byOrigin)
        if (now - at > LOAD_RECORD_MS) byOrigin.delete(origin);
      if (!byOrigin.size) this.loads.delete(handle);
    }
    for (const origin of origins) {
      let byOrigin = this.loads.get(target);
      if (!byOrigin)
        this.loads.set(target, (byOrigin = new Map<string, number>()));
      byOrigin.set(origin, now);
    }
  }
  // A goto to the origin of the tab's last page load waits until a gap of
  // gapMs has passed since that load.
  private async paceGoto(target: string, url: string): Promise<void> {
    const origin = httpOrigin(url);
    const at =
      origin === undefined ? undefined : this.loads.get(target)?.get(origin);
    if (at === undefined) return;
    const wait = at + this.pace.gapMs() - performance.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  }
  private end(key: string): void {
    const session = this.sessions.get(key);
    if (!session) return;
    this.sessions.delete(key);
    void session.browser.close().catch(() => {});
  }
  stop(): void {
    for (const key of this.sessions.keys()) this.end(key);
    clearInterval(this.passwordPrune);
    this.passwordPrune = undefined;
    this.passwordMemories.clear();
  }
  // A client that is stuck goes, and the next action attaches a fresh one.
  // The bridge drops the client first: its close rejects every hung
  // Playwright call, while browser.close() can itself wait on Chrome.
  private retire(
    key: string,
    connection: ExtensionConnection,
    grant: string,
    cause: string,
  ): void {
    connection.retireClient(grant, cause);
    this.end(key);
  }
  // Per paired browser (member and credential): what the office saw in its
  // password fields. It outlives a reconnect, and goes PASSWORD_MEMORY_MS
  // after the browser's last connection closed. In memory only; no log line
  // carries a value.
  private passwordMemories = new Map<
    string,
    { member: string; hash: string; memory: PasswordMemory; liveAt: number }
  >();
  private passwordPrune: ReturnType<typeof setInterval> | undefined;
  private passwordMemory(connection: ExtensionConnection): PasswordMemory {
    const hash = connection.credentialHash || connection.generation;
    const key = connection.memberId + "\n" + hash;
    let entry = this.passwordMemories.get(key);
    if (!entry) {
      entry = {
        member: connection.memberId,
        hash,
        memory: newPasswordMemory(),
        liveAt: Date.now(),
      };
      this.passwordMemories.set(key, entry);
      if (!this.passwordPrune) {
        this.passwordPrune = setInterval(
          () => this.prunePasswordMemories(),
          60_000,
        );
        this.passwordPrune.unref?.();
      }
    }
    entry.liveAt = Date.now();
    return entry.memory;
  }
  private prunePasswordMemories(): void {
    const now = Date.now();
    for (const [key, entry] of this.passwordMemories) {
      const live = this.service.bridge.forCredentialHash(entry.hash);
      if (live?.memberId === entry.member) entry.liveAt = now;
      else if (now - entry.liveAt > PASSWORD_MEMORY_MS)
        this.passwordMemories.delete(key);
    }
    if (!this.passwordMemories.size && this.passwordPrune) {
      clearInterval(this.passwordPrune);
      this.passwordPrune = undefined;
    }
  }
  // The values of every browser whose page data can reach the agent: its
  // manager's browsers, and each browser that offers it a tab.
  private passwordsFor(
    agent: string,
  ): Pick<PasswordMemory, "values" | "addressValues"> {
    this.prunePasswordMemories();
    const member = this.owner(agent);
    const values: string[] = [];
    const addressValues: string[] = [];
    for (const entry of this.passwordMemories.values()) {
      const live = this.service.bridge.forCredentialHash(entry.hash);
      if (
        entry.member === member ||
        (live?.memberId === entry.member && live.targets(agent).length)
      ) {
        values.push(...entry.memory.values);
        addressValues.push(...entry.memory.addressValues);
      }
    }
    return { values, addressValues };
  }
  // Every answer is masked with the password values the office saw, and with
  // the text field values of the unchecked documents that its action read.
  run(agent: string, body: unknown): Promise<BrowserResult> {
    const textValues: string[] = [];
    return this.runUnmasked(agent, body, textValues).then((result) => {
      const { values, addressValues } = this.passwordsFor(agent);
      return maskBrowserResult(result, {
        values: [...values, ...textValues],
        addressValues,
      });
    });
  }
  private runUnmasked(
    agent: string,
    body: unknown,
    textValues: string[],
  ): Promise<BrowserResult> {
    const params = parseBrowserParams(body);
    if (!params.ok) return Promise.resolve(params);
    // The manager: its browsers come first, and its state answers when no
    // browser offers the agent a tab. Other members' browsers can offer too.
    const member = this.owner(agent);
    const bridge = this.service.bridge;
    if (params.action === "open") return this.open(member, agent, params);
    if (params.action === "tabs") {
      const tabs = bridge.targets(member, agent);
      const outdated = member ? this.service.outdatedBrowsers(member) : [];
      const openable = bridge.agentTabBrowsers(member, agent);
      if (!tabs.length && !openable.length) {
        const lost = bridge.offlineOwn(agent);
        if (lost.length) return Promise.resolve(heldOffline(lost, "Your"));
        if (!member || !this.service.store.paired(member))
          return Promise.resolve(
            failure("browser_not_paired", "No Chrome browser is paired"),
          );
        if (!this.mayUse(member, agent)) return Promise.resolve(ended());
        if (!bridge.connections(member).length)
          return Promise.resolve(offline(outdated));
      }
      return Promise.resolve({
        ok: true,
        url: "",
        title: "",
        tabs,
        ...(outdated.length
          ? { outdatedBrowsers: outdated.map((b) => b.name) }
          : {}),
        ...(openable.length ? { agentTabBrowsers: openable } : {}),
        canOpenTabs: bridge.mayOpen(member, agent),
      });
    }
    const targetRequired = () =>
      Promise.resolve(
        failure(
          "browser_target_required",
          'Several tabs are offered. Use action "tabs", then pass the chosen target with the browser action.',
        ),
      );
    if (!params.target) {
      // While a browser of the agent's own tabs is offline, an action
      // without a target picks only what it could pick with it online: the
      // own tab tier comes first, so no other tab takes it.
      const lost = bridge.offlineOwn(agent);
      if (lost.length) {
        const own = bridge
          .targets(member, agent)
          .some(
            ({ scope }) =>
              (scope.kind === "agent" || scope.kind === "opened") &&
              scope.agentId === agent,
          );
        return own
          ? targetRequired()
          : Promise.resolve(heldOffline(lost, "Your"));
      }
      if (bridge.ambiguous(member, agent)) return targetRequired();
    }
    // The connection and grant are bound here. A queued action never moves to
    // another browser when an offer disappears or a new one takes precedence.
    const queued = bridge.resolve(member, agent, params.target);
    const key = queued
      ? `${queued.connection.generation}:${queued.grant}`
      : agent;
    const previous = this.queues.get(key) ?? Promise.resolve();
    const work = previous
      .catch(() => {})
      .then(async (): Promise<BrowserResult> => {
        if (this.owner(agent) !== member) return ended();
        if (!queued) {
          // A target that a connection loss took: the answer is about that
          // browser, whoever manages the agent.
          const lost = this.lostTab(agent, params.target);
          if (lost) return lost;
          if (!member)
            return params.action === "close"
              ? { ok: true, url: "", title: "", closed: true }
              : params.target
                ? failure("browser_control_ended", NOT_OFFERED)
                : failure("browser_not_paired", "No Chrome browser is paired");
          if (!this.mayUse(member, agent)) return ended();
        }
        if (!same(bridge.resolve(member, agent, params.target), queued))
          return ended();
        return this.extensionAction(
          member,
          agent,
          body,
          key,
          queued,
          textValues,
        );
      });
    this.queues.set(key, work);
    void work
      .finally(() => {
        if (this.queues.get(key) === work) this.queues.delete(key);
      })
      .catch(() => {});
    return work;
  }
  // When no offer resolves: the tab of the target in a browser that a
  // connection loss took. Without a target, run() answered before the queue.
  private lostTab(agent: string, target?: string): BrowserResult | undefined {
    if (target === undefined) return undefined;
    const offer = this.service.bridge.offline(target, agent);
    return offer ? heldOffline([offer], "This") : undefined;
  }
  // A new tab in a browser that lets agents open tabs, then a goto on it. A
  // goto that fails closes the tab again.
  private async open(
    member: string | undefined,
    agent: string,
    params: Extract<ReturnType<typeof parseBrowserParams>, { ok: true }>,
  ): Promise<BrowserResult> {
    const bridge = this.service.bridge;
    const url = params.url!.href;
    if (officePageRefused(url, undefined, bridge.offices.all()))
      return officeRefused();
    if (chromeStorePage(url)) return failure("action_failed", STORE_REFUSED);
    const opened = await bridge.open(member, agent, params.browser);
    if (!opened.ok) {
      // Without a browser named, open tries every browser of the manager
      // that lets agents open tabs, so the ones left are other members'.
      const elsewhere =
        params.browser === undefined &&
        bridge.agentTabBrowsers(member, agent).length > 0;
      switch (opened.code) {
        case "browser_offline":
          if (!member || !this.service.store.paired(member))
            return failure(
              "browser_not_paired",
              withOpenElsewhere("No Chrome browser is paired.", elsewhere),
            );
          return failure(
            "browser_offline",
            withOpenElsewhere(
              offlineError(this.service.outdatedBrowsers(member)),
              elsewhere,
            ),
          );
        case "agent_tabs_off": {
          const outdated = member
            ? this.service.outdatedBrowsers(member, true)
            : [];
          const all = member ? bridge.connections(member).length : 0;
          return {
            ok: false,
            status: 409,
            code: "agent_tabs_off",
            error: withOpenElsewhere(
              outdated.length && outdated.length === all
                ? agentTabsOutdated(outdated)
                : AGENT_TABS_OFF,
              elsewhere,
            ),
          };
        }
        case "browser_target_required":
          return failure(
            "browser_target_required",
            `Several browsers let you open a tab: ${(opened.browsers ?? [])
              .map((b) => `${b.browser} (id ${b.id}, ${b.member})`)
              .join(
                ", ",
              )}. Pass the id of one as "browser". Use action "tabs" to list them in agentTabBrowsers.`,
          );
        case "invalid_request":
          return {
            ok: false,
            status: 400,
            code: "invalid_request",
            error:
              'No browser with that id or name lets you open a tab. Use action "tabs" to list them in agentTabBrowsers.',
          };
        default:
          return failure(
            "action_failed",
            "The browser could not open a tab. Try again, or ask the member to offer you a tab.",
          );
      }
    }
    const goto = await this.run(agent, {
      action: "goto",
      url,
      target: opened.target,
    });
    if (!goto.ok) {
      await this.run(agent, { action: "close", target: opened.target });
      return goto;
    }
    return {
      ...goto,
      target: opened.target,
      browser: opened.browser,
      member: opened.member,
    };
  }

  private async extensionAction(
    member: string | undefined,
    agent: string,
    body: unknown,
    key: string,
    bound: Resolved | undefined,
    // Gets the text field values of the unchecked documents that it reads.
    textValues: string[],
  ): Promise<BrowserResult> {
    const params = parseBrowserParams(body);
    if (!params.ok) return params;
    // The wait comes before the deadline starts, and before every check, so
    // the checks see the state after it.
    if (params.action === "goto" && bound)
      await this.paceGoto(bound.target, params.url!.href);
    const actionMs = this.actionDeadline();
    const actionStarted = performance.now();
    if (!bound) {
      const bridge = this.service.bridge;
      // No tab to act on: point the agent to a tab it may open itself
      // before the member is asked to offer one.
      const elsewhere = bridge.agentTabBrowsers(member, agent).length > 0;
      // A target came from a paired browser, so the answer is about it.
      if (params.target && (!member || !this.service.store.paired(member)))
        return failure("browser_control_ended", NOT_OFFERED);
      if (!member || !this.service.store.paired(member))
        return failure(
          "browser_not_paired",
          withOpenElsewhere("No Chrome browser is paired.", elsewhere),
        );
      const outdated = this.service.outdatedBrowsers(member);
      if (!bridge.connections(member).length)
        return failure(
          "browser_offline",
          withOpenElsewhere(offlineError(outdated), elsewhere),
        );
      return failure(
        "browser_control_ended",
        (params.target
          ? NOT_OFFERED
          : bridge.mayOpen(member, agent)
            ? NO_TAB_OPEN_OWN
            : withOpenElsewhere(OFFER_A_TAB, elsewhere)) +
          (outdated.length ? " " + outdatedNote(outdated) : ""),
      );
    }
    const { connection, grant, target } = bound;
    const passwords = this.passwordMemory(connection);
    const tab = connection.tabTarget(grant) ?? target;
    let session = this.sessions.get(key);
    if (
      session &&
      (session.signal.aborted ||
        !session.browser.isConnected() ||
        session.member !== connection.memberId)
    ) {
      this.end(key);
      session = undefined;
    }
    // fence: the check that refused this action.
    const notSent = (fence: string) => {
      console.info(
        "[browser-extension] " +
          JSON.stringify({
            reason: "not_sent",
            action: params.action,
            generation: connection.generation,
            assignment: grant,
            fence,
            pending: connection.pendingCount(grant),
          }),
      );
      return notSentResult();
    };
    if (
      params.action === "goto" &&
      officePageRefused(
        params.url!.href,
        bound.offerOrigin,
        this.service.bridge.offices.all(),
      )
    )
      return officeRefused();
    if (params.action === "goto" && chromeStorePage(params.url!.href))
      return failure("action_failed", STORE_REFUSED);
    if (params.action === "close") {
      this.end(key);
      connection.revoke(agent, target);
      return { ok: true, url: "", title: "", closed: true };
    }
    if (params.action === "mute") {
      const tab = this.service.bridge
        .targets(member, agent)
        .find((t) => t.target === target);
      if (
        extensionOutdated(connection.extensionPackage, EXTENSION_MUTE_PACKAGE)
      )
        return failure(
          "action_failed",
          muteOutdated([
            { name: tab?.browser ?? "", store: connection.storeInstall },
          ]),
        );
      try {
        const muted = await connection.mute(grant, params.muted!);
        return {
          ok: true,
          url: tab?.url ?? "",
          title: tab?.title ?? "",
          target,
          muted,
        };
      } catch {
        return connection.offered(agent, target) === grant
          ? failure(
              "action_failed",
              "Chrome did not change the tab's sound. Try again.",
            )
          : ended();
      }
    }
    // Playwright would wait on the refused page until the action timeout.
    if (params.action !== "goto" && connection.officeGated(grant))
      return officeRefused();
    if (!(await connection.waitForRecovery(grant, actionMs))) {
      return connection.offered(agent, target) === grant
        ? notSent("recovery_wait")
        : ended();
    }
    if (session && (session.signal.aborted || !session.browser.isConnected())) {
      this.end(key);
      session = undefined;
    }
    if (connection.fenced(grant)) return notSent("settling");
    if (connection.pendingCount(grant)) {
      let drainTimer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        connection.drain(grant),
        new Promise<void>((resolve) => {
          drainTimer = setTimeout(resolve, this.settlementGrace());
        }),
      ]);
      clearTimeout(drainTimer);
      if (connection.pendingCount(grant)) return notSent("pending");
    }
    // An open dialog blocks every command on its page. The member may have
    // opened it, so no action answers it.
    const open = connection.openDialogs(grant);
    if (open.length)
      return {
        ...failure(
          "action_failed",
          "A JavaScript dialog is open on the page. Ask the member to answer it in Chrome, then try again.",
        ),
        dialogs: open.map((dialog) => ({
          type: dialog.type,
          message: dialog.message.slice(0, MAX_DIALOG_MESSAGE),
          accepted: false,
        })),
      };
    if (session?.heldDialog) {
      this.retire(key, connection, grant, "held_dialog");
      session = undefined;
    }
    if (session && session.actor !== agent) {
      // One client at a time per grant. Its immutable actor retires with it;
      // delayed old-client commands cannot borrow the next caller's access.
      // A close that waits on Chrome must not hold the grant's queue: after
      // the grace the transport closes, which ends the client at once.
      this.sessions.delete(key);
      const old = session;
      let closeTimer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        old.browser.close().catch(() => {}),
        new Promise<void>((resolve) => {
          closeTimer = setTimeout(resolve, this.settlementGrace());
        }),
      ]);
      clearTimeout(closeTimer);
      old.transport.close();
      session = undefined;
      if (connection.pendingCount(grant)) return notSent("actor_change");
    }
    // A client cannot set up a refused office page: the gate refuses its
    // setup commands. A goto leaves the page through the bridge first, and a
    // client that sat on the page goes. So does a client that attached while
    // the page was refused behind a popup: it never set the page up, and
    // would hang on it. The bridge drops the client at once, so the next
    // attach does not wait on its close.
    const leaving = params.action === "goto" && connection.officeGated(grant);
    if (session && (leaving || connection.leafUnset(grant))) {
      this.retire(
        key,
        connection,
        grant,
        leaving ? "leaving_office" : "leaf_unset",
      );
      session = undefined;
    }
    // The file opens before the deadline is set: its size extends it. The
    // operation closes it when it settles.
    let upload: BrowserUpload | undefined;
    if (params.action === "upload") {
      try {
        // Read as the host of the agent's manager.
        upload = await openBrowserUpload(params.path!, hostFor(member));
      } catch (error) {
        if (!(error instanceof BrowserUploadError)) throw error;
        return {
          ok: false,
          status: 400,
          code: "invalid_request",
          error: error.message,
        };
      }
    }
    // A download is checked before the page fetches anything. Its size is
    // known only after the fetch, so it gets the time of a file at the cap.
    let download: PreparedDownload | undefined;
    if (params.action === "download") {
      try {
        // Written as the host of the agent's manager.
        download = await prepareBrowserDownload(params.path!, hostFor(member));
      } catch (error) {
        if (!(error instanceof BrowserDownloadError)) throw error;
        return {
          ok: false,
          status: 400,
          code: "invalid_request",
          error: error.message,
        };
      }
    }
    const started = performance.now();
    const deadline =
      actionStarted +
      actionMs +
      (upload ? browserUploadExtraMs(upload.size) : 0) +
      (download ? browserUploadExtraMs(MAX_BROWSER_DOWNLOAD_BYTES) : 0);
    let operationSettled = false;
    let phase = "start";
    let inputsAtClick: number | undefined;
    const diagnostic = (reason: string) =>
      console.info(
        "[browser-extension] " +
          JSON.stringify({
            reason,
            action: params.action,
            elapsedMs: Math.round(performance.now() - started),
            generation: connection.generation,
            assignment: grant,
            pending: connection.pendingCount(grant),
            operationSettled,
            phase,
            dispatched:
              session && inputsAtClick !== undefined
                ? session.transport.inputs > inputsAtClick
                : undefined,
          }),
      );
    let timer: ReturnType<typeof setTimeout> | undefined;
    let policy: { session: Session; dialogs: ActionDialogs } | undefined;
    // The origins that got a main-frame navigation request during the
    // action, whatever its outcome: each is a page load for the pace.
    const reached = new Set<string>();
    let stopLoadWatch: (() => void) | undefined;
    let clearBeforeInput: (() => void) | undefined;
    let transport: ReturnType<typeof browserExtensionTransport> | undefined;
    let timedOut = false;
    // The selector probe got no answer with no command in flight: the client
    // waits for a script context that will not come. respond() retires it.
    let clientStuck = false;
    let debuggerDetached = false;
    const detachedResult = () =>
      failure(
        "action_failed",
        "The Chrome debugger detached; the action outcome is unknown.",
      );
    let timeoutWinner = "client_closed";
    let interrupt!: (result: BrowserResult) => void;
    const interrupted = new Promise<BrowserResult>((resolve) => {
      interrupt = resolve;
    });
    let watched: AbortSignal | undefined;
    const onEnd = () => {
      timedOut = true;
      if (valid() && connection.isRecovering(grant)) {
        debuggerDetached = true;
        this.end(key);
        interrupt(detachedResult());
      } else if (valid()) interrupt(timedOutResult());
      else {
        this.end(key);
        interrupt(ended());
      }
    };
    const watchEnd = (signal: AbortSignal) => {
      watched = signal;
      signal.addEventListener("abort", onEnd, { once: true });
      if (signal.aborted) onEnd();
    };
    const valid = () =>
      this.owner(agent) === member &&
      same(this.service.bridge.resolve(member, agent, params.target), bound);
    if (session) watchEnd(session.signal);
    const task = async (): Promise<BrowserResult> => {
      if (leaving) {
        phase = "leave";
        await connection.leaveOffice(grant, params.url!.href, deadline);
      }
      if (!session) {
        // Load before the transport exists: it is assigned at once and must
        // not wait on the import before Playwright attaches its handlers.
        const { chromium } = await loadPlaywright();
        transport = browserExtensionTransport(connection, agent, true, target);
        watchEnd(transport.signal);
        const browser = await chromium.connectOverCDP(transport, {
          noDefaults: true,
          timeout: actionMs,
        });
        if (!valid()) {
          await browser.close();
          return ended();
        }
        const context = browser.contexts()[0];
        const page = context.pages()[0];
        if (!page) {
          await browser.close();
          return ended();
        }
        session = {
          actor: agent,
          member: connection.memberId,
          signal: transport.signal,
          browser,
          transport,
          page,
          pages: [page],
          parents: new Map(),
          opened: false,
          emulated: new WeakSet(),
          challengeFrames: new WeakSet(),
        };
        const owned = session;
        this.sessions.set(key, session);
        page.on("dialog", (dialog) => answerDialog(owned, dialog));
        const adoptPopup = (popup: Page) => {
          // The bridge has already bound the popup to this assignment.
          owned.pages.push(popup);
          popup.on("dialog", (dialog) => answerDialog(owned, dialog));
          owned.page = popup;
          void popup.opener().then((opener) => {
            if (opener && owned.pages.includes(opener))
              owned.parents.set(popup, opener);
          });
          popup.on("close", () => {
            owned.pages = owned.pages.filter(
              (p) => p !== popup && !p.isClosed(),
            );
            if (owned.page !== popup && !owned.page.isClosed()) return;
            let parent = owned.parents.get(popup);
            while (parent?.isClosed()) parent = owned.parents.get(parent);
            owned.page = parent ?? page;
          });
        };
        for (const popup of context.pages().slice(1)) adoptPopup(popup);
        context.on("page", adoptPopup);
        browser.on("disconnected", () => {
          if (this.sessions.get(key) === owned) {
            this.sessions.delete(key);
          }
        });
      }
      if (!valid()) {
        this.end(key);
        return ended();
      }
      if (timedOut) return timedOutResult();
      const dialogs: ActionDialogs = {
        accept: params.dialog === "accept",
        acceptUsed: false,
        records: [],
        answers: [],
      };
      session.dialogs = dialogs;
      policy = { session, dialogs };
      const timeout = actionMs;
      const page = session.page;
      const onRequest = (request: Request) => {
        if (
          !request.isNavigationRequest() ||
          request.frame() !== page.mainFrame()
        )
          return;
        const origin = httpOrigin(request.url());
        if (origin !== undefined) reached.add(origin);
      };
      page.on("request", onRequest);
      stopLoadWatch = () => page.off("request", onRequest);
      const closedTarget = (error: unknown) =>
        error instanceof Error &&
        error.message.includes(PLAYWRIGHT_CLOSED_TARGET);
      const waitForClose = (closedPage: Page) =>
        new Promise<boolean>((resolve) => {
          const onClose = () => {
            cleanup();
            resolve(true);
          };
          const timer = setTimeout(
            () => {
              cleanup();
              resolve(false);
            },
            Math.max(1, deadline - performance.now()),
          );
          const cleanup = () => {
            clearTimeout(timer);
            closedPage.off("close", onClose);
          };
          closedPage.on("close", onClose);
          if (closedPage.isClosed()) onClose();
        });
      let mouseReleasesAtClick: number | undefined;
      const frame =
        params.framePath &&
        params.action !== "snapshot" &&
        params.action !== "text"
          ? resolveBrowserFrame(page.mainFrame(), params.framePath)
          : undefined;
      const element = frame?.locator(params.selector!);
      let uploaded: UploadedFile | undefined;
      let downloaded: DownloadedFile | undefined;
      let selected: string[] | undefined;
      let checked: boolean | undefined;
      let loading = false;
      // The input outcome stays separate from the settle: a settle that runs
      // out sets loading, it never turns a dispatched input into a failure.
      const inputThenSettle = async (input: () => Promise<unknown>) => {
        const main = page.mainFrame();
        const watch = watchNavigation(
          page,
          frame && frame !== main ? [main, frame] : [main],
        );
        try {
          phase = "input";
          await input();
          phase = "settle";
          if (!timedOut)
            loading = !(await watch.settle(deadline - TITLE_RESERVE_MS));
        } finally {
          watch.dispose();
        }
      };
      // A page that never answered the wait for the selector leaves the same
      // call log as one with no match: only the page's own count says that
      // nothing matches.
      const confirmMissing = async (reason: string, target: Locator) => {
        if (reason !== CLICK_REASON.missing) return reason;
        const probe = await probeSelector(
          target,
          Math.min(SELECTOR_PROBE_MS, deadline - performance.now()),
        );
        if (probe === "missing") return reason;
        clientStuck = probe === "unanswered" && !connection.pendingCount(grant);
        return CLICK_REASON.unanswered;
      };
      const inputBudget = () => Math.max(1, deadline - performance.now());
      // Playwright's own timeout for a wait that may not send input, so that
      // it ends before the action and names what it waited for.
      const preInputBudget = () =>
        Math.max(1, deadline - INPUT_RESERVE_MS - performance.now());
      // A read, or a goto that loaded, waits at most pageAnswer for a title
      // with no command in flight. After an input the new document can still
      // be on its way, so the title read keeps the deadline.
      const answerBound =
        params.action === "text" ||
        params.action === "snapshot" ||
        params.action === "screenshot" ||
        params.action === "goto";
      // A tab the agent opened in a minimized window or a strip has no real
      // viewport: a click lands outside it, and the page shows a narrow
      // layout. Measured before every action but goto, so that a read and
      // the click after it see one layout. An offered tab is the member's.
      if (
        bound.opened &&
        params.action !== "goto" &&
        !session.emulated.has(page)
      ) {
        phase = "viewport";
        // Best effort, at the bound of a read's title: a page with no
        // context answers nothing, and a navigation can replace the document
        // during the call. The action then runs as without the check.
        let measured:
          | { width: number; height: number; visibilityState: string }
          | undefined;
        try {
          measured = await withinDeadline(
            page.evaluate(() => ({
              width: innerWidth,
              height: innerHeight,
              visibilityState: document.visibilityState,
            })),
            Math.min(this.pageAnswer(), deadline - performance.now()),
          );
        } catch (error) {
          const stalled = error instanceof StalledWaitError;
          // A read would wait as long again for its title.
          if (
            stalled &&
            answerBound &&
            performance.now() < deadline &&
            !connection.pendingCount(grant)
          )
            throw new PageUnansweredError();
          console.info(
            "[browser-extension] " +
              JSON.stringify({
                reason: "viewport_unmeasured",
                action: params.action,
                generation: connection.generation,
                assignment: grant,
                cause: stalled ? "stalled" : errorClass(error),
              }),
          );
        }
        if (measured && degenerateViewport(measured)) {
          await page.setViewportSize(EMULATED_VIEWPORT);
          session.emulated.add(page);
          console.info(
            "[browser-extension] " +
              JSON.stringify({
                reason: "viewport_emulated",
                action: params.action,
                generation: connection.generation,
                assignment: grant,
                width: measured.width,
                height: measured.height,
                visibilityState: measured.visibilityState,
              }),
          );
        }
        if (timedOut) return timedOutResult();
        phase = "start";
      }
      // The read of the password fields in the same step as the input: the
      // transport holds the action's first Input command for it, after
      // Playwright's own waits. False: the action ended, and its input does
      // not go out.
      const wire = session.transport;
      const cancelled = () => operationSettled || timedOut || !valid();
      const beforeInput = async (): Promise<boolean> => {
        const budget = Math.max(1, preInputBudget() - INPUT_HOLD_MARGIN_MS);
        const read = await readBeforeInput({
          root: page.mainFrame(),
          own: frame,
          memory: passwords,
          tab,
          inputMs: Math.min(this.passwordInput(), budget),
          otherMs: Math.min(this.passwordScan(), budget),
          cancelled,
        });
        textValues.push(...read.textValues);
        if (read.unanswered) diagnostic("password_unchecked");
        return !cancelled();
      };
      clearBeforeInput = () => {
        if (wire.beforeInput === beforeInput) wire.beforeInput = undefined;
      };
      // For an input that the page takes with no Input command.
      const readBeforeScript = async (): Promise<boolean> => {
        if (wire.beforeInput !== beforeInput) return !cancelled();
        wire.beforeInput = undefined;
        return beforeInput();
      };
      // Before an input: the identity of each password field, so it stays
      // one after the input shows it (a first click can give Chrome's saved
      // password to the page and show it at once). Best effort, but a key
      // that can copy or paste needs it, and is refused while a field shows
      // a password.
      const sendsInput = INPUT_ACTIONS.has(params.action);
      const copies =
        params.action === "press" && refusesWhileShown(params.key!);
      if (sendsInput) {
        phase = "password_scan";
        const budget = Math.min(this.passwordScan(), preInputBudget());
        let scan: PasswordScan | undefined;
        try {
          scan = await scanPasswordFields(
            page.mainFrame(),
            passwords,
            Date.now() + budget,
            tab,
            session.pages.length === 1,
          );
          textValues.push(...scan.textValues);
        } catch {
          if (copies) return notPerformed("press", PASSWORD_UNCHECKED_REASON);
          diagnostic("password_scan_failed");
        }
        if (!valid()) return ended();
        if (timedOut) return timedOutResult();
        if (copies && scan?.textValues.length)
          return notPerformed("press", PASSWORD_UNKNOWN_REASON);
        if (copies && scan?.shown)
          return notPerformed("press", PASSWORD_SHOWN_REASON);
        phase = "start";
        session.transport.beforeInput = beforeInput;
      }
      switch (params.action) {
        case "goto":
          // After a leave the page is already on its way to the URL.
          if (leaving) await page.waitForLoadState("load", { timeout });
          else if (inPageGoto(page.url(), params.url!.href)) {
            const url = params.url!.href;
            if (
              !(await afterErrorPage(page, deadline, () =>
                gotoPastInterrupt(
                  deadline,
                  () => gotoInPage(page, url, timeout),
                  async (left) => {
                    await page.goto(url, { waitUntil: "load", timeout: left });
                    return !page.url().startsWith("chrome-error:");
                  },
                  () => diagnostic("goto_retried"),
                ),
              ))
            )
              return failure("action_failed", PAGE_NOT_LOADED);
          } else {
            const url = params.url!.toString();
            await afterErrorPage(page, deadline, () =>
              gotoPastInterrupt(
                deadline,
                () => page.goto(url, { waitUntil: "load", timeout }),
                (left) => page.goto(url, { waitUntil: "load", timeout: left }),
                () => diagnostic("goto_retried"),
              ),
            );
          }
          session.opened = true;
          // Not for a goto that changed the fragment alone: it sends no
          // request and keeps the document.
          if (reached.size && session.pages.length === 1)
            endLosses(passwords, tab);
          break;
        case "click": {
          const options = {
            noWaitAfter: true,
            // Mouse-down to mouse-up, as a person holds a press.
            delay: this.pace.pressMs(),
            timeout: Math.max(
              1,
              deadline - INPUT_RESERVE_MS - performance.now(),
            ),
          };
          const inputs = session.transport.inputs;
          inputsAtClick = inputs;
          mouseReleasesAtClick = session.transport.mouseReleases;
          try {
            // One Playwright click: actionability, then one dispatch. With
            // noWaitAfter Playwright neither retries after the dispatch nor
            // waits for a navigation. An ok result means that the click was
            // dispatched at the target's position after it passed
            // actionability, not that the page applied it.
            await inputThenSettle(() =>
              element
                ? element.click(options)
                : page.click(params.selector!, options),
            );
          } catch (error) {
            // A self-closing popup can close before Playwright resolves the
            // click. Recover only after mouse-up was handed to the bridge.
            if (
              closedTarget(error) &&
              session.transport.mouseReleases > mouseReleasesAtClick
            ) {
              if (!(await waitForClose(page))) throw error;
              if (!valid()) return ended();
              if (session.page === page || session.page.isClosed()) throw error;
              break;
            }
            // No Input command left the transport: nothing was dispatched.
            if (
              error instanceof Error &&
              error.name === "TimeoutError" &&
              session.transport.inputs === inputs
            ) {
              diagnostic("click_not_performed");
              return notPerformed(
                "click",
                await confirmMissing(
                  clickNotPerformedReason(error.message),
                  element ?? page.locator(params.selector!),
                ),
              );
            }
            throw error;
          }
          break;
        }
        case "select": {
          const select = element ?? page.locator(params.selector!).first();
          phase = "check";
          let enabled: boolean;
          try {
            enabled = await select.isEnabled({
              timeout: Math.max(
                1,
                deadline - INPUT_RESERVE_MS - performance.now(),
              ),
            });
          } catch (error) {
            if (error instanceof Error && error.name === "TimeoutError")
              return notPerformed(
                "select",
                await confirmMissing(SELECT_REASON.missing, select),
              );
            throw error;
          }
          if (!enabled) return notPerformed("select", SELECT_REASON.disabled);
          const checkBudget = () =>
            Math.max(1, deadline - INPUT_RESERVE_MS - performance.now());
          const option = await firstMatchingOption(
            select,
            params.value !== undefined
              ? { value: params.value }
              : { label: params.label! },
            checkBudget,
          );
          if (!option) return notPerformed("select", SELECT_REASON.noOption);
          // selectOption would wait on this option until the deadline. An
          // inconclusive check leaves the choice to selectOption, whose
          // timeout keeps the unknown outcome.
          if (
            option !== "inconclusive" &&
            !(await option.isEnabled({ timeout: checkBudget() }))
          )
            return notPerformed("select", SELECT_REASON.optionDisabled);
          if (!(await readBeforeScript()))
            return valid() ? timedOutResult() : ended();
          // Forced past the visibility check, so that a native select hidden
          // under a styled control works. The disabled check above is a
          // separate round trip.
          await inputThenSettle(async () => {
            selected = await select.selectOption(
              params.value !== undefined
                ? { value: params.value }
                : { label: params.label! },
              { force: true, timeout: inputBudget() },
            );
          });
          break;
        }
        case "check": {
          const control = element ?? page.locator(params.selector!).first();
          const wanted = params.checked!;
          const checkBudget = () =>
            Math.max(1, deadline - INPUT_RESERVE_MS - performance.now());
          phase = "check";
          let enabled: boolean;
          try {
            enabled = await control.isEnabled({ timeout: checkBudget() });
          } catch (error) {
            if (error instanceof Error && error.name === "TimeoutError")
              return notChecked(
                wanted,
                await confirmMissing(CHECK_REASON.missing, control),
              );
            throw error;
          }
          // force skips Playwright's own enabled check.
          if (!enabled) return notChecked(wanted, CHECK_REASON.disabled);
          // A control with no box cannot take a click. The bridge hides the
          // CDP error that tells Playwright so, and setChecked would retry
          // its scroll until the deadline.
          if (!(await control.boundingBox({ timeout: checkBudget() })))
            return notChecked(wanted, CHECK_REASON.hidden);
          try {
            // A control already in the wanted state gets no input and no
            // hit-target check.
            if (
              (await control.isChecked({ timeout: checkBudget() })) === wanted
            ) {
              checked = wanted;
              break;
            }
          } catch (error) {
            const reason =
              error instanceof Error && error.name !== "TimeoutError"
                ? checkNotPerformedReason(error.message)
                : undefined;
            if (!reason) throw error;
            return notChecked(wanted, reason);
          }
          // force skips Playwright's hit-target check, so the topmost element
          // at the control's centre gets the click. Only an element that
          // belongs to the control may get it.
          const hit = await control.evaluate(checkHitTarget, undefined, {
            timeout: checkBudget(),
          });
          if (hit !== "control") {
            diagnostic("check_not_performed");
            return notChecked(
              wanted,
              hit === "covered" ? CHECK_REASON.covered : CHECK_REASON.outside,
            );
          }
          if (timedOut) return timedOutResult();
          inputsAtClick = session.transport.inputs;
          try {
            // Forced past the visibility and hit-target checks, so that a
            // native input under its own styled cover works.
            await inputThenSettle(async () => {
              try {
                await control.setChecked(wanted, {
                  force: true,
                  timeout: inputBudget(),
                });
              } catch (error) {
                if (
                  !(error instanceof Error) ||
                  checkNotPerformedReason(error.message) !==
                    CHECK_REASON.unchanged
                )
                  throw error;
                // A switch can set its state only after its own request
                // returns. Wait for it; a second click would toggle it back.
                const windowEnd = Math.min(
                  performance.now() + CHECK_SETTLE_MS,
                  deadline - INPUT_RESERVE_MS,
                );
                for (;;) {
                  if (timedOut || !valid()) throw error;
                  const left = windowEnd - performance.now();
                  if (left <= 0) throw error;
                  try {
                    if (
                      (await control.isChecked({
                        timeout: Math.max(1, left),
                      })) === wanted
                    )
                      break;
                  } catch {
                    throw error;
                  }
                  await new Promise((resolve) =>
                    setTimeout(resolve, CHECK_POLL_MS),
                  );
                }
              }
              checked = await control.isChecked({ timeout: inputBudget() });
            });
          } catch (error) {
            const reason =
              error instanceof Error && error.name !== "TimeoutError"
                ? checkNotPerformedReason(error.message)
                : undefined;
            if (!reason) throw error;
            diagnostic(
              reason === CHECK_REASON.unchanged
                ? "check_unchanged"
                : "check_not_performed",
            );
            return notChecked(wanted, reason);
          }
          break;
        }
        case "fill": {
          // A frame selector stays strict; a page selector takes its first
          // match, as page.fill does.
          const field = element ?? page.locator(params.selector!).first();
          const text = params.text!;
          const keyDelay = this.pace.keyDelayMs();
          const inputs = session.transport.inputs;
          inputsAtClick = inputs;
          // A page script can change the value after the input: the field is
          // read once the page had FILL_SETTLE_MS to act. A field that left
          // the page reads as undefined, and is not compared.
          const readBack = async (): Promise<string | undefined> => {
            const wait = Math.min(
              FILL_SETTLE_MS,
              deadline - TITLE_RESERVE_MS - performance.now(),
            );
            if (wait > 0)
              await new Promise((resolve) => setTimeout(resolve, wait));
            if (timedOut) return undefined;
            try {
              // evaluateAll does not wait for a match.
              return (await field.evaluateAll(fieldValue)) ?? undefined;
            } catch {
              return undefined;
            }
          };
          try {
            // Waits for the field, as the input does. Before any input: a
            // text over the field's length limit is refused whole.
            const { expected, maxLength } = await field.evaluate(
              fillFacts,
              text,
              { timeout: preInputBudget() },
            );
            if (maxLength !== null && (expected ?? text).length > maxLength) {
              diagnostic("fill_too_long");
              return fillTooLong(maxLength);
            }
            let value: string | undefined;
            // Keys go to the focused element: a field that cannot take the
            // focus (disabled, hidden) gets one fill, which waits until it
            // is editable.
            if (
              keyedText(text) &&
              (await field.focus({ timeout: preInputBudget() }).then(() =>
                field.evaluate(keyedField, undefined, {
                  timeout: preInputBudget(),
                }),
              )) &&
              // Keys that would outlast the deadline give way to one fill.
              // Checked after the focus, which can wait for the field.
              text.length * (keyDelay + KEY_ROUND_TRIP_MS) <=
                inputBudget() - INPUT_RESERVE_MS - FILL_SETTLE_MS
            ) {
              // Keys replace a selected value; a clear would send a Delete.
              if (await field.inputValue({ timeout: inputBudget() }))
                await field.selectText({ timeout: inputBudget() });
              // The keys can cost more than the estimate (a remote Chrome, a
              // busy page): before each chunk, the rest is counted at the
              // cost measured so far, and one fill sets the text when the
              // rest would not fit. The first chunk also pays a one-time cost
              // (half a second or more on a local Chrome), so the measure
              // starts after it.
              let measureStart = 0;
              let measureKeys = 0;
              let typed = 0;
              while (typed < text.length) {
                if (typed > measureKeys) {
                  const keyCost = Math.max(
                    keyDelay + KEY_ROUND_TRIP_MS,
                    (performance.now() - measureStart) / (typed - measureKeys),
                  );
                  if (
                    (text.length - typed) * keyCost >
                    inputBudget() - INPUT_RESERVE_MS - FILL_SETTLE_MS
                  )
                    break;
                }
                const chunk = text.slice(typed, typed + KEY_CHUNK);
                await field.pressSequentially(chunk, {
                  delay: keyDelay,
                  timeout: inputBudget(),
                });
                typed += chunk.length;
                if (measureKeys === 0) {
                  measureStart = performance.now();
                  measureKeys = typed;
                }
              }
              if (typed === text.length) value = await readBack();
              // The rest of the keys, or an input mask or a script rewrote
              // the keys: set the text.
              if (
                typed < text.length ||
                (value !== undefined && value !== expected)
              ) {
                await field.fill(text, { timeout: inputBudget() });
                value = await readBack();
              }
            } else {
              if (!(await readBeforeScript()))
                return valid() ? timedOutResult() : ended();
              await field.fill(text, { timeout: preInputBudget() });
              if (expected !== null) value = await readBack();
            }
            if (
              expected !== null &&
              value !== undefined &&
              value !== expected
            ) {
              diagnostic("fill_changed");
              return fillChanged(value, expected);
            }
          } catch (error) {
            // Before any key, and only when the call log proves that the
            // field was not changed: a fill sets some fields by script.
            const reason =
              error instanceof Error &&
              error.name === "TimeoutError" &&
              session.transport.inputs === inputs
                ? fillNotPerformedReason(error.message)
                : undefined;
            if (reason === undefined) throw error;
            diagnostic("fill_not_performed");
            return notPerformed("fill", await confirmMissing(reason, field));
          }
          break;
        }
        case "upload": {
          const file = upload!;
          // The element check keeps the base budget: a missing selector
          // fails as in any other action.
          const sink = await (
            element ?? page.locator(params.selector!)
          ).evaluateHandle(fileInputSink, undefined, {
            timeout: Math.max(1, actionStarted + actionMs - performance.now()),
          });
          try {
            // One command per chunk, each inside one extension frame. The
            // input does not change until every byte is in the page.
            for await (const chunk of file.chunks()) {
              if (!valid()) return ended();
              if (timedOut) return timedOutResult();
              await sink.evaluate(addFileChunk, chunk);
            }
            if (!(await readBeforeScript()))
              return valid() ? timedOutResult() : ended();
            const whole = await sink.evaluate(setSinkFile, {
              name: file.name,
              mimeType: file.mimeType,
              size: file.size,
            });
            if (!whole)
              return failure("action_failed", UPLOAD_INCOMPLETE_ERROR);
          } finally {
            void sink.dispose().catch(() => {});
          }
          uploaded = {
            name: file.name,
            mimeType: file.mimeType,
            size: file.size,
          };
          break;
        }
        case "download": {
          let handle: JSHandle<PageDownload>;
          try {
            // The page fetches the file with its own cookies and keeps it.
            handle = await page.evaluateHandle(fetchPageDownload, {
              url: params.href ?? null,
              cap: MAX_BROWSER_DOWNLOAD_BYTES,
            });
          } catch (error) {
            if (!valid()) return ended();
            if (timedOut) return timedOutResult();
            if (session && !session.browser.isConnected()) return ended();
            return failure("action_failed", pageFetchFailure(error));
          }
          let target: DownloadTarget | undefined;
          try {
            // The server counts the bytes; the page's size only bounds the pulls.
            const meta = await handle.evaluate(pageDownloadMeta);
            target = await download!.open(meta.size);
            for (let offset = 0; offset < meta.size;) {
              if (!valid()) return ended();
              if (timedOut) return timedOutResult();
              const length = Math.min(
                BROWSER_UPLOAD_CHUNK_BYTES,
                meta.size - offset,
              );
              const chunk: unknown = await handle.evaluate(pageDownloadChunk, {
                offset,
                length,
              });
              if (!(chunk instanceof Uint8Array) || chunk.length !== length)
                return failure("action_failed", DOWNLOAD_INCOMPLETE_ERROR);
              await target.write(chunk);
              offset += length;
            }
            if (!valid()) return ended();
            if (timedOut) return timedOutResult();
            await target.finish();
            downloaded = {
              path: params.path!,
              size: meta.size,
              mimeType: downloadMimeType(meta.type),
            };
          } catch (error) {
            if (error instanceof BrowserDownloadError)
              return failure("action_failed", error.message);
            throw error;
          } finally {
            void handle.dispose().catch(() => {});
            await target?.close();
          }
          break;
        }
        case "press": {
          const inputs = session.transport.inputs;
          inputsAtClick = inputs;
          const options = { timeout: preInputBudget() };
          try {
            if (element) await element.press(params.key!, options);
            else if (params.selector)
              await page.press(params.selector, params.key!, options);
            else await page.keyboard.press(params.key!);
          } catch (error) {
            // Playwright focuses the element, then sends the key.
            if (
              error instanceof Error &&
              error.name === "TimeoutError" &&
              session.transport.inputs === inputs
            ) {
              diagnostic("press_not_performed");
              return notPerformed(
                "press",
                await confirmMissing(
                  pressNotPerformedReason(error.message),
                  element ?? page.locator(params.selector!),
                ),
              );
            }
            throw error;
          }
          break;
        }
      }
      if (timedOut) return timedOutResult();
      const readTitle = async (page: Page) => {
        const read = page.title();
        if (answerBound) {
          const bound = Math.min(
            this.pageAnswer(),
            deadline - performance.now(),
          );
          try {
            return await withinDeadline(read, bound);
          } catch (error) {
            if (
              !(error instanceof StalledWaitError) ||
              performance.now() >= deadline
            )
              throw error;
            if (!connection.pendingCount(grant))
              throw new PageUnansweredError();
          }
        }
        return withinDeadline(read, deadline - performance.now());
      };
      // Before the title read: a managed challenge that passes during the
      // settle leaves its page, and the result describes the page it reaches.
      const challengePage = session.page;
      const challenge = await findOpenChallenge(
        challengePage,
        deadline - INPUT_RESERVE_MS - performance.now(),
        session.challengeFrames,
      );
      let current: Page;
      let title: string;
      let metadataRetry = false;
      for (;;) {
        if (!valid()) return ended();
        if (metadataRetry && performance.now() >= deadline)
          throw new (await loadPlaywright()).errors.TimeoutError(
            "Browser metadata deadline reached",
          );
        current = session.page;
        if (current.isClosed()) throw new Error("Selected browser page closed");
        try {
          // title() has no timeout of its own.
          title = await readTitle(current);
        } catch (error) {
          if (
            !closedTarget(error) ||
            (params.action === "click" &&
              session.transport.mouseReleases <= mouseReleasesAtClick!)
          )
            throw error;
          if (!(await waitForClose(current))) throw error;
          if (!valid()) return ended();
          if (session.page === current) throw error;
          metadataRetry = true;
          continue;
        }
        // A close can also follow a successful title read. Select the live
        // parent before reading its URL or any text, snapshot or screenshot.
        if (current.isClosed()) {
          await waitForClose(current);
          if (!valid()) return ended();
          if (session.page === current)
            throw new Error("Selected browser page closed");
          metadataRetry = true;
          continue;
        }
        break;
      }
      // After an input: the values it gave to the password fields, so that
      // later reads in any tab of the browser mask them. Best effort, within
      // the deadline. Not while a navigation still loads: a read of the
      // document in between stays in flight, and fences the next action.
      if (sendsInput && !loading) {
        const budget = Math.min(
          this.passwordScan(),
          deadline - performance.now(),
        );
        if (budget > 0)
          try {
            const scan = await scanPasswordFields(
              current.mainFrame(),
              passwords,
              Date.now() + budget,
              tab,
              session.pages.length === 1,
            );
            textValues.push(...scan.textValues);
          } catch {
            diagnostic("password_scan_failed");
          }
        if (!valid()) return ended();
        if (timedOut) return timedOutResult();
      }
      const url = current.url();
      const result: BrowserResult = {
        ok: true,
        target,
        url,
        title,
        ...(uploaded ? { uploaded } : {}),
        ...(downloaded ? { downloaded } : {}),
        ...(selected ? { selected } : {}),
        ...(checked !== undefined ? { checked } : {}),
        ...(loading ? { loading: true } : {}),
        ...(challenge && current === challengePage ? { challenge } : {}),
      };
      if (params.action === "text")
        result.text = await readBrowserFrames(
          current.mainFrame(),
          "text",
          MAX_TEXT_CHARS,
          timeout,
          params,
          passwords,
          tab,
          textValues,
        );
      if (params.action === "snapshot")
        result.snapshot = await readBrowserFrames(
          current.mainFrame(),
          "snapshot",
          MAX_SNAPSHOT_CHARS,
          timeout,
          params,
          passwords,
          tab,
          textValues,
        );
      if (params.action === "screenshot") {
        // A password field is boxed over in every frame, whatever it holds.
        // The scan adds the fields a page shows now; a scan that fails
        // refuses the shot.
        let scan: PasswordScan;
        try {
          scan = await scanPasswordFields(
            current.mainFrame(),
            passwords,
            Date.now() +
              Math.max(
                1,
                Math.min(this.passwordScan(), deadline - performance.now()),
              ),
            tab,
            session.pages.length === 1,
          );
          textValues.push(...scan.textValues);
        } catch {
          if (!valid()) return ended();
          if (timedOut) return timedOutResult();
          return failure("action_failed", SCREENSHOT_UNCHECKED_ERROR);
        }
        result.png = await current.screenshot({
          fullPage: params.fullPage === true,
          timeout,
          mask: current
            .frames()
            .filter((frame) => !frame.isDetached())
            .map((frame) =>
              frame.locator(
                passwordFieldSelector(
                  passwords,
                  scan.uncheckedFrames.has(frame),
                ),
              ),
            ),
        });
        Object.assign(result, describeShot(url));
      }
      if (dialogs.answers.length) {
        let wait: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          Promise.all(dialogs.answers),
          new Promise<void>((resolve) => {
            wait = setTimeout(
              resolve,
              Math.max(0, deadline - performance.now()),
            );
          }),
        ]);
        clearTimeout(wait);
      }
      if (dialogs.records.length)
        result.dialogs = dialogs.records.map((record) => ({ ...record }));
      if (!valid()) {
        this.end(key);
        return ended();
      }
      if (timedOut) return timedOutResult();
      return result;
    };
    // The action promise can reject before Chrome finishes the underlying CDP
    // command. Keep that work fenced independently of the caller's response.
    // Read before task() starts: it runs to its first await at once, and a
    // command refused in that tick must count.
    const refusals = connection.officeRefusals(grant);
    const tooLarge = connection.answersTooLarge(grant);
    // A gate that closes during the action ends it: Playwright would wait on
    // the refused page until the action timeout, with no command in flight.
    // Ending the client stops the action's retries from landing on the page
    // the agent goes to next; its transport closes at once, also while the
    // client still connects. Interrupt first: the abort runs onEnd.
    const stopGateWatch = connection.onGateClose(grant, () => {
      if (!connection.officeGated(grant)) return;
      interrupt(officeRefused());
      const live = this.sessions.get(key)?.transport ?? transport;
      this.end(key);
      live?.close();
    });
    // An answer too large to relay does not get smaller on a retry: the
    // action ends now, and its client goes so that Playwright stops retrying.
    const stopTooLargeWatch = connection.onAnswerTooLarge(grant, () => {
      interrupt(failure("action_failed", ANSWER_TOO_LARGE_ERROR));
      this.retire(key, connection, grant, "answer_too_large");
    });
    const operation = task().finally(() => {
      operationSettled = true;
      clearBeforeInput?.();
      void upload?.close().catch(() => {});
    });
    // retire: why the client is stuck (a wait outlived its own timeout or had
    // none), so that it goes once the timed-out work settles.
    const settleTimeout = async (
      winner: string,
      retire = winner === "watchdog_timeout" ? winner : undefined,
    ): Promise<BrowserResult> => {
      if (!valid()) return ended();
      timedOut = true;
      diagnostic(winner);
      const stop =
        params.action === "goto"
          ? connection.stopLoading(grant).catch(() => {})
          : Promise.resolve();
      // The fence holds the attached client until the work settles. Work
      // that never settles fences it only until the ceiling.
      const fence = connection.fence(
        grant,
        this.settlementGrace() + this.fenceCeiling(),
        () => {
          diagnostic("fence_ceiling");
          this.retire(key, connection, grant, "fence_ceiling");
        },
      );
      const settled = Promise.all([operation.catch(() => {}), stop])
        // An input that still waits is not in the drain's count.
        .then(() => (session?.transport ?? transport)?.held)
        .then(() => connection.drain(grant))
        .then(() => {
          diagnostic("drain_completed");
          if (!fence.held()) return;
          if (retire) this.retire(key, connection, grant, retire);
          fence.lift();
        });
      let grace: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        settled,
        new Promise<void>((resolve) => {
          grace = setTimeout(resolve, this.settlementGrace());
        }),
      ]);
      clearTimeout(grace);
      if (!valid()) return ended();
      // A client that closed leaves no fence, but its commands may still run.
      const busy = fence.held() || connection.pendingCount(grant) > 0;
      if (busy) diagnostic("drain_exceeded");
      return busy ? stillSettlingResult() : timedOutResult();
    };
    const respond = async (): Promise<BrowserResult> => {
      try {
        const result = await Promise.race([
          operation,
          interrupted,
          new Promise<BrowserResult>((resolve) => {
            timer = setTimeout(
              () => {
                timeoutWinner = "watchdog_timeout";
                timedOut = true;
                resolve(timedOutResult());
              },
              Math.max(0, deadline - performance.now()) +
                this.settlementGrace(),
            );
          }),
        ]);
        if (debuggerDetached) return valid() ? detachedResult() : ended();
        if (!result.ok && result.code === "action_timeout")
          return await settleTimeout(timeoutWinner);
        if (clientStuck && valid())
          this.retire(key, connection, grant, "page_unanswered");
        return result;
      } catch (error) {
        if (!valid()) return ended();
        if (debuggerDetached) return detachedResult();
        // Nothing is in flight, so nothing needs a fence: the client goes
        // now and the next action gets a fresh one.
        if (error instanceof PageUnansweredError) {
          this.retire(key, connection, grant, "page_unanswered");
          return failure("action_failed", PAGE_UNANSWERED_ERROR);
        }
        if (error instanceof MissingSelectorError)
          return failure("action_failed", MISSING_SELECTOR_ERROR);
        if (error instanceof UnansweredSelectorError) {
          if (error.stalled && !connection.pendingCount(grant))
            this.retire(key, connection, grant, "page_unanswered");
          return failure("action_failed", UNANSWERED_SELECTOR_ERROR);
        }
        if (error instanceof NavigationReplacedError) {
          console.info(
            "[browser-extension] " +
              JSON.stringify({
                reason: "action_failed",
                action: params.action,
                errorClass: "navigation_interrupted",
                retried: error.retried,
              }),
          );
          return failure("action_failed", NAVIGATION_REPLACED_ERROR);
        }
        // The bridge failed a command whose answer was too large to relay.
        if (connection.answersTooLarge(grant) > tooLarge)
          return failure("action_failed", ANSWER_TOO_LARGE_ERROR);
        if (error instanceof StalledWaitError)
          return await settleTimeout("operation_timeout", "stalled_wait");
        if (
          (error instanceof Error && error.name === "TimeoutError") ||
          connection.pendingTimedOut(grant)
        )
          return await settleTimeout("operation_timeout");
        if (!session) transport?.close();
        if (session && !session.browser.isConnected()) return ended();
        if (error instanceof BrowserUploadError)
          return {
            ok: false,
            status: 400,
            code: "invalid_request",
            error: error.message,
          };
        const syntax = params.selector
          ? selectorSyntaxFailure(error)
          : undefined;
        if (syntax) return syntax;
        const net = params.action === "goto" ? netError(error) : undefined;
        if (net)
          return failure("action_failed", `The page did not load (${net}).`);
        console.info(
          "[browser-extension] " +
            JSON.stringify({
              reason: "action_failed",
              action: params.action,
              errorName: error instanceof Error ? error.name : typeof error,
              errorClass: errorClass(error),
            }),
        );
        return failure("action_failed", "The Chrome browser action failed");
      }
    };
    // A failure keeps the dialogs that its action opened.
    const withDialogs = (result: BrowserResult): BrowserResult =>
      !result.ok && policy?.dialogs.records.length
        ? {
            ...result,
            dialogs: policy.dialogs.records.map((record) => ({ ...record })),
          }
        : result;
    try {
      const result = await respond();
      // A clean action that left the office page stays ok, even when
      // Playwright's own commands on the office document were refused.
      if (
        connection.officeGated(grant) ||
        (!result.ok && connection.officeRefusals(grant) > refusals)
      )
        return officeRefused();
      return withDialogs(result);
    } finally {
      stopLoadWatch?.();
      if (reached.size) this.recordLoads(target, reached);
      stopGateWatch();
      stopTooLargeWatch();
      watched?.removeEventListener("abort", onEnd);
      clearTimeout(timer);
      // A dialog that opens after the response gets no accept and no record.
      if (policy && policy.session.dialogs === policy.dialogs)
        policy.session.dialogs = undefined;
    }
  }
}
