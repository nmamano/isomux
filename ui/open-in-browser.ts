// The one way an outside link leaves the iPhone Home Screen app for the
// member's browser (task 7800e38b): a link in the page, a ride of the lobby
// elevator, the neon sign. iOS does not tell a page which browser is the
// default, so the first link asks (ui/components/OpenLinksSheet.tsx) and the
// answer is kept for this device.

import { readFloorBrowser, saveFloorBrowser } from "./elevator-panel-store.ts";
import {
  floorBrowserApplies,
  floorHref,
  readSafariEnv,
  type FloorBrowser,
  type SafariEnv,
} from "./safari-link.ts";
import { resetBetweenTestFiles } from "./test-file-resets.ts";

// How long after an open in Chrome the page may stay on screen before the
// office says that Chrome did not open. No page can ask iOS whether Chrome is
// installed. Known limit: on an iPad, Chrome can open beside the office, and
// the page then stays on screen although Chrome opened.
export const CHROME_WAIT_MS = 2500;
// A wait that ends this much too late was frozen by iOS: the page had left.
const FROZEN_MS = 1000;

// An address on its way out, and how its caller navigates.
interface Leaving {
  url: string;
  env: SafariEnv;
  go: (url: string) => void;
}

// The sheet: closed, asking for a browser, or asking again because Chrome did
// not open.
export type BrowserSheet =
  { step: "closed" } | { step: "ask" | "failed"; leaving: Leaving };

const CLOSED: BrowserSheet = { step: "closed" };
let sheet: BrowserSheet = CLOSED;
const listeners = new Set<() => void>();
// The wait for Chrome of the last link opened.
let wait: ReturnType<typeof setTimeout> | null = null;

export function readBrowserSheet(): BrowserSheet {
  return sheet;
}

export function subscribeBrowserSheet(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function setSheet(next: BrowserSheet): void {
  sheet = next;
  for (const listener of listeners) listener();
}

export function closeBrowserSheet(): void {
  if (sheet !== CLOSED) setSheet(CLOSED);
}

export interface OpenInBrowserOptions {
  env?: SafariEnv;
  // Navigates; location.assign unless the caller has its own.
  go?: (url: string) => void;
}

// True when the address leaves for the member's browser, now or after the
// member chose one. False: the caller opens it as it does elsewhere.
export function openInBrowser(
  url: string,
  {
    env = readSafariEnv(),
    go = (href) => location.assign(href),
  }: OpenInBrowserOptions = {},
): boolean {
  if (!floorBrowserApplies(env)) return false;
  if (!url.startsWith("https://") && !url.startsWith("http://")) return false;
  const browser = readFloorBrowser();
  const leaving = { url, env, go };
  if (browser === null) setSheet({ step: "ask", leaving });
  else leave(leaving, browser);
  return true;
}

// The member's pick on the sheet: kept for this device, and the link opens in
// the same tap, since iOS starts another app only from a tap.
export function pickBrowser(browser: FloorBrowser): void {
  if (sheet.step === "closed") return;
  const { leaving } = sheet;
  saveFloorBrowser(browser);
  leave(leaving, browser);
}

function leave(leaving: Leaving, browser: FloorBrowser): void {
  closeBrowserSheet();
  endWait();
  if (browser === "chrome") waitForChrome(leaving);
  leaving.go(floorHref(leaving.url, leaving.env, browser));
}

function endWait(): void {
  if (wait !== null) clearTimeout(wait);
  wait = null;
}

// Chrome opened when the page leaves the screen. A page that stays asks
// again, and does not go to Safari by itself: iOS may still show its own
// question about opening Chrome.
function waitForChrome(leaving: Leaving): void {
  document.addEventListener("visibilitychange", onVisibility);
  const started = Date.now();
  wait = setTimeout(() => {
    wait = null;
    if (Date.now() - started > CHROME_WAIT_MS + FROZEN_MS) return;
    if (document.visibilityState === "hidden") return;
    setSheet({ step: "failed", leaving });
  }, CHROME_WAIT_MS);
}

function onVisibility(): void {
  if (document.visibilityState !== "hidden") return;
  endWait();
  if (sheet.step === "failed") closeBrowserSheet();
}

resetBetweenTestFiles(() => {
  endWait();
  closeBrowserSheet();
});
