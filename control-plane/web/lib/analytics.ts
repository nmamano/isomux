// Google Analytics (GA4) on cloud.isomux.com: page views and one event per
// signup step, on the signed-out funnel pages only. Every other page of the
// app (an office, the account, ops, enterprise) sends nothing: it can hold an
// office name or an invite link. The app moves between pages without a reload,
// so once gtag runs in a document, a page outside the funnel sets Google's
// opt-out flag, and a funnel page clears it again.
//
// Every event carries a pinned page and no referrer. Enhanced measurement
// (outbound clicks, form events, history page views) is on for this stream,
// and gtag takes the location for those events from the last config or set,
// or else from the real URL, which can carry the office name and the signup
// error. The query string is never read.
//
// "Started" lives on the window, not in this module, so a step that runs
// before the layout's route sync (effect order on a client navigation) still
// starts gtag once and lands.

export type AnalyticsPage = "/" | "/signin" | "/signup";

export type SignupStep =
  | "home_view"
  | "signin_view"
  | "signin_google"
  | "signin_email_sent"
  | "signup_view"
  | "key_saved"
  | "checkout_start";

export type AnalyticsWindow = {
  dataLayer?: unknown[];
  gtag?: (...args: unknown[]) => void;
  [flag: string]: unknown;
};

export type AnalyticsEnv = {
  hostname: string;
  pathname: string;
  win: AnalyticsWindow;
  loadScript: (src: string) => void;
};

// Keep this ID and config aligned with site/analytics.js.
export const MEASUREMENT_ID = "G-6QKGF1LV4X";

const HOST = "cloud.isomux.com";
const PAGES: readonly AnalyticsPage[] = ["/", "/signin", "/signup"];
const DISABLE_FLAG = `ga-disable-${MEASUREMENT_ID}`;
const STARTED = "isomuxAnalyticsStarted";

export function analyticsPage(
  hostname: string,
  pathname: string,
): AnalyticsPage | null {
  if (hostname !== HOST) return null;
  return PAGES.find((page) => page === pathname) ?? null;
}

function defaultEnv(): AnalyticsEnv {
  return {
    hostname: window.location.hostname,
    pathname: window.location.pathname,
    win: window as unknown as AnalyticsWindow,
    loadScript: (src) => {
      const tag = document.createElement("script");
      tag.async = true;
      tag.src = src;
      document.head.appendChild(tag);
    },
  };
}

function pinned(page: AnalyticsPage) {
  return { page_location: `https://${HOST}${page}`, page_referrer: "" };
}

/** Starts gtag once per window, clears the opt-out flag and pins the page.
 * Null when the current page is outside the funnel: then the flag goes on if
 * gtag runs in this window, and nothing else happens. */
function enter(env: AnalyticsEnv): AnalyticsWindow["gtag"] | null {
  const { win } = env;
  const page = analyticsPage(env.hostname, env.pathname);
  if (page === null) {
    if (win[STARTED] === true) win[DISABLE_FLAG] = true;
    return null;
  }
  win[DISABLE_FLAG] = false;
  if (win[STARTED] !== true || typeof win.gtag !== "function") {
    win[STARTED] = true;
    win.dataLayer = win.dataLayer ?? [];
    const layer = win.dataLayer;
    // gtag.js runs only an arguments object from the data layer, not an array.
    win.gtag = function gtag() {
      // eslint-disable-next-line prefer-rest-params
      layer.push(arguments);
    };
    win.gtag("js", new Date());
    win.gtag("config", MEASUREMENT_ID, {
      anonymize_ip: true,
      allow_google_signals: false,
      allow_ad_personalization_signals: false,
      // The page views are ours (syncAnalyticsRoute), each with a pinned page.
      send_page_view: false,
      ...pinned(page),
    });
    env.loadScript(
      `https://www.googletagmanager.com/gtag/js?id=${MEASUREMENT_ID}`,
    );
  }
  win.gtag("set", pinned(page));
  return win.gtag;
}

/** On every route, at a full load and at each client navigation: one pinned
 * page view on a funnel page; the opt-out flag on any other page. */
export function syncAnalyticsRoute(env: AnalyticsEnv = defaultEnv()): void {
  const gtag = enter(env);
  if (!gtag) return;
  const page = analyticsPage(env.hostname, env.pathname);
  if (page) gtag("event", "page_view", pinned(page));
}

/** One event named for the step, with no parameters. */
export function trackSignupStep(
  step: SignupStep,
  env: AnalyticsEnv = defaultEnv(),
): void {
  const gtag = enter(env);
  if (gtag) gtag("event", `hosted_${step}`);
}
