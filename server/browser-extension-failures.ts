// The failures a browser action on a member's Chrome answers with, and their
// texts.

import { CLICK_REASON, PAGE_UNANSWERED_ADVICE } from "./browser-input";
import type { OfflineOffer } from "./browser-extension-bridge";
import { EXTENSION_MAX_BYTES } from "./browser-extension-service";
import { storeOutdated } from "./browser-extension-display";
import type { BrowserResult } from "./browser-actions";

export const failure = (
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
export const STORE_REFUSED =
  "Chrome does not let extensions act on Chrome Web Store pages. Do this step in Chrome on your manager's paired computer (page `computer`); when you cannot, ask the member.";
// The page data of a refused office page never reaches the agent: no url,
// title, text, snapshot, screenshot or dialog.
export const officeRefused = (): BrowserResult => ({
  ok: false,
  status: 403,
  code: "office_page_refused",
  error: OFFICE_REFUSED,
});
export const ended = () =>
  failure(
    "browser_control_ended",
    "Browser control ended; pending outcomes may be unknown",
  );
// This action's own timeout. respond() sends every one through
// settleTimeout, which picks the copy after the drain grace.
export const TIMED_OUT_ERROR =
  "The browser action timed out; its outcome may be unknown. Control remains on. Inspect the page before retrying.";
export const timedOutResult = () => failure("action_timeout", TIMED_OUT_ERROR);
// This action's own timeout, while its commands still run.
export const STILL_SETTLING_ERROR =
  "The browser action timed out and is still settling; its outcome may be unknown. Control remains on. Wait until it settles, and then inspect the page before retrying.";
export const stillSettlingResult = () =>
  failure("action_timeout", STILL_SETTLING_ERROR);
// A fence before this action dispatched anything: only an earlier action's
// outcome is unknown.
export const NOT_SENT_ERROR =
  "This browser action was not sent: the previous action is still settling, and only its outcome is unknown. Control remains on. Inspect the page after it settles before retrying.";
export const notSentResult = () => failure("action_timeout", NOT_SENT_ERROR);
// How long a read, or a goto that loaded, waits for the page's title with no
// command in flight. Then the page gave Playwright no script context, which
// a longer wait does not change (task 6950c897).
export const PAGE_ANSWER_MS = 5000;
export const PAGE_UNANSWERED_ERROR = `The page did not answer within ${PAGE_ANSWER_MS / 1000} s. ${PAGE_UNANSWERED_ADVICE}.`;
export class PageUnansweredError extends Error {}
// A goto that navigations in the tab replaced on its tries (task 05f10c78).
export const NAVIGATION_REPLACED_ERROR =
  "The goto did not finish: another navigation in the tab replaced it. No input was sent. Read the tab before you try again.";
export class NavigationReplacedError extends Error {
  // False when no time was left for the second try.
  constructor(readonly retried: boolean) {
    super();
  }
}
// A scoped read whose selector matches no element (task f63edd81).
// The page's bytes did not match the size it reported.
export const DOWNLOAD_INCOMPLETE_ERROR =
  "The page's bytes did not match the size it reported; no file was saved.";
// The upload's chunks did not make the whole file in the page.
export const UPLOAD_INCOMPLETE_ERROR =
  "The file did not arrive whole in the browser. The input did not change.";
export const MISSING_SELECTOR_ERROR = `The page was not read: ${CLICK_REASON.missing}.`;
export const UNANSWERED_SELECTOR_ERROR = `The page was not read: ${CLICK_REASON.unanswered}.`;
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
export const errorClass = (error: unknown): string => {
  const first =
    error instanceof Error ? error.message.split("\n", 1)[0] : String(error);
  return ERROR_CLASSES.find(([pattern]) => pattern.test(first))?.[1] ?? "other";
};
// An out-of-date extension may not offer its tabs again after a restart, so
// this replaces the promise that offers come back.
type OutdatedBrowser = { name: string; store: boolean };
// Chrome updates a store install by itself; an unpacked one needs the
// manager. The unpacked line goes last.
export const outdatedNote = (browsers: OutdatedBrowser[]) => {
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
export const offlineError = (outdated: OutdatedBrowser[]) =>
  "No paired Chrome browser is online. " +
  (outdated.length
    ? outdatedNote(outdated)
    : "If the office just restarted, try again in a minute: offers come back with the same targets.");
export const offline = (outdated: OutdatedBrowser[]) =>
  failure("browser_offline", offlineError(outdated));
// Where an agent with no tab of its own can still open one.
const OPEN_ELSEWHERE =
  'Another member\'s browser lets you open a tab: pass its id as "browser" (see agentTabBrowsers in action "tabs").';
export const withOpenElsewhere = (error: string, elsewhere: boolean) =>
  elsewhere ? `${error} ${OPEN_ELSEWHERE}` : error;
// Tabs that a connection loss took: their browser offers them again with the
// same targets when it reconnects (task 79c264b7).
export const heldOffline = (offers: OfflineOffer[], whose: "This" | "Your") => {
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
export const NOT_OFFERED =
  'This target is no longer offered. Use action "tabs" to find the current targets; a tab offered again has a new target.';
export const NO_TAB_OPEN_OWN =
  'You have no tab. Open your own: {"action":"open","url":"https://..."}.';
export const OFFER_A_TAB =
  "Open the Chrome extension popup on an HTTP(S) tab, choose Agents that include this agent, and turn on Use this tab.";
export const AGENT_TABS_OFF =
  'Your manager\'s browser does not let agents open tabs. Use Chrome on their paired computer (page `computer`). When you cannot, give your manager the choice: a `browser-access` ask that turns on "Open their own tabs" (page `action-asks`), offer you a tab, or do the steps themselves.';
export const agentTabsOutdated = (browsers: OutdatedBrowser[]) =>
  `${outdatedNote(browsers)} An updated extension can let agents open tabs.`;
export const muteOutdated = (browsers: OutdatedBrowser[]) =>
  `${outdatedNote(browsers)} An updated extension can mute tabs.`;
const NOT_PERFORMED = {
  click: "The click was not performed",
  select: "The option was not selected",
  fill: "The text was not filled",
  press: "The key was not pressed",
} as const;
export const notPerformed = (
  action: keyof typeof NOT_PERFORMED,
  reason: string,
) => failure("action_failed", `${NOT_PERFORMED[action]}: ${reason}.`);
// A key that can copy, cut or paste, while a page shows a password.
export const PASSWORD_SHOWN_REASON =
  "a password shows on the page. Hide it first";
export const PASSWORD_UNCHECKED_REASON =
  "the page's password fields could not be checked. Try again";
export const PASSWORD_UNKNOWN_REASON =
  "a text field on the page can hold a password. To use this key, goto another page, then this one";
export const SCREENSHOT_UNCHECKED_ERROR =
  "The screenshot was not taken: the page's password fields could not be checked. Try again.";
export const fillTooLong = (maxLength: number) =>
  notPerformed("fill", `the field takes at most ${maxLength} characters`);
// A field that does not hold the text after the fill. The value is not
// echoed: it can be a password.
export const fillChanged = (value: string, expected: string) =>
  failure(
    "action_failed",
    value.length > 0 &&
      value.length < expected.length &&
      expected.startsWith(value)
      ? `The field holds only the first ${value.length} of ${expected.length} characters.`
      : "The page changed the text in the field. Read the field before you go on.",
  );
export const notChecked = (wanted: boolean, reason: string) =>
  failure(
    "action_failed",
    `The control was not ${wanted ? "checked" : "unchecked"}: ${reason}.`,
  );
