// The links that leave the iPhone Home Screen office for the member's
// browser. The elevator's rides go to Safari or Chrome, by the member's
// choice, because the window the app opens for another office does not hold
// that office's sign-in (task 67fa3634). Other links stay in the window,
// which holds the session (task 79beacd9). The x-safari-https scheme (iOS 17
// and later) makes the system open the URL in Safari; googlechromes opens it
// in Chrome.

import { isIos, readPushEnv } from "./push-subscription.ts";
import type { ClickLike } from "./log-view/linked-image.ts";

export interface SafariEnv {
  ios: boolean;
  standalone: boolean;
  // The iOS major version from the user agent; null when the user agent does
  // not state one (iPadOS reports itself as a Mac).
  iosMajor: number | null;
}

export function readSafariEnv(): SafariEnv {
  // A pure test file has no window: it reads as a browser that is not iOS.
  if (typeof window === "undefined")
    return { ios: false, standalone: false, iosMajor: null };
  const env = readPushEnv();
  // "iPhone OS 17_4" or "CPU OS 18_1". A Mac's "Mac OS X 10_15_7" has no
  // digit after "OS ", so it never reads as iOS 10.
  const version = /\bOS (\d+)_/.exec(env.userAgent);
  return {
    ios: isIos(env),
    standalone: env.standalone,
    iosMajor: version ? Number(version[1]) : null,
  };
}

// True where a link can leave for a browser: the Home Screen app on iOS 17
// or later.
export function floorBrowserApplies(env: SafariEnv): boolean {
  if (!env.ios || !env.standalone) return false;
  // Older iOS has no x-safari scheme: the link would do nothing.
  return env.iosMajor === null || env.iosMajor >= 17;
}

export function safariHref(href: string, env: SafariEnv): string {
  if (!floorBrowserApplies(env)) return href;
  if (!href.startsWith("https://") && !href.startsWith("http://")) return href;
  return "x-safari-" + href;
}

export type FloorBrowser = "safari" | "chrome";

// A ride to another office: in Safari or Chrome from the Home Screen app,
// else the address as it is. The path, query and fragment go through as they
// are.
export function floorHref(
  url: string,
  env: SafariEnv,
  browser: FloorBrowser,
): string {
  if (browser === "safari") return safariHref(url, env);
  if (!floorBrowserApplies(env)) return url;
  if (url.startsWith("https://"))
    return "googlechromes://" + url.slice("https://".length);
  if (url.startsWith("http://"))
    return "googlechrome://" + url.slice("http://".length);
  return url;
}

// The links a click may send to the member's browser: links in chat and
// Markdown views (.md-content), the members chat (InlineMarkdown) and an
// ask's site button. Not other links: a sign-in or checkout that returns to
// the office must stay in the window, which holds the session.
const CHAT_LINK =
  ".md-content a[href], a[href][data-chat-link], a[href][data-ask-outside-link]";

// From the iPhone Home Screen app, iOS opens an outside link in an in-app
// view, not in the member's browser (task d4ccffb7). A plain click on an
// outside chat link goes to the browser of the elevator's choice instead;
// null leaves the click as it is. The office's own host and its app hosts
// (children of it, server/app-hosts.ts) stay in the window, which holds the
// sign-in. The port does not count: an app reached by its port on the
// office's host stays too.
export function browserHrefForClick(
  e: ClickLike,
  env: SafariEnv,
  browser: FloorBrowser,
  officeHost: string,
): string | null {
  if (!floorBrowserApplies(env)) return null;
  if (
    e.button !== 0 ||
    e.ctrlKey ||
    e.metaKey ||
    e.shiftKey ||
    e.altKey ||
    e.defaultPrevented
  )
    return null;
  if (!(e.target instanceof Element)) return null;
  const link = e.target.closest<HTMLAnchorElement>(CHAT_LINK);
  if (!link) return null;
  let url: URL;
  try {
    url = new URL(link.href);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname;
  const office = officeHost.toLowerCase();
  if (host === office || host.endsWith("." + office)) return null;
  return floorHref(url.href, env, browser);
}
