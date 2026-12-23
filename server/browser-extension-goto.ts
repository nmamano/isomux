// A goto on a member's Chrome: the navigation from inside the page, and the
// error pages and interrupts it passes.

import type { Frame, Page, Request, Response } from "playwright-core";
import {
  commitsErrorPage,
  errorPageWaitMs,
} from "./browser-extension-bridge-helpers";
import { httpOrigin } from "./browser-office-gate";
import {
  errorClass,
  NavigationReplacedError,
} from "./browser-extension-failures.ts";

// An in-page goto that starts no navigation in this time goes through
// Page.navigate instead: Chrome held the script, or the page cancelled the
// navigation.
const IN_PAGE_START_MS = 1000;
export const PLAYWRIGHT_CLOSED_TARGET =
  "Target page, context or browser has been closed";
// Pace and input of a person (task 806eadc5).
export const PAGE_NOT_LOADED = "The page did not load.";
const withoutHash = (href: string): string => {
  const parsed = new URL(href);
  parsed.hash = "";
  return parsed.href;
};
// A goto to another page of the current origin runs in the page, so that the
// site sees the headers of a link click (Sec-Fetch-Site same-origin and a
// Referer). An opaque origin never does, and a hash change on the same
// document stays with page.goto.
export const inPageGoto = (current: string, url: string): boolean => {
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
export async function gotoInPage(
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
export async function gotoPastInterrupt<T>(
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
export const netError = (error: unknown): string | undefined =>
  error instanceof Error
    ? /\bnet::ERR_[A-Z0-9_]+/.exec(error.message.split("\n", 1)[0])?.[0]
    : undefined;
// Runs a goto. One that fails with a network error returns once Chrome has
// committed its error page, or at a bound, so that the commit cannot
// interrupt the next goto.
export async function afterErrorPage<T>(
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
