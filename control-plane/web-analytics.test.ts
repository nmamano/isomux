// Google Analytics on cloud.isomux.com (web/lib/analytics.ts).
//
// Only the signed-out funnel reports: "/", "/signin" and "/signup" on the
// production host. Every other page of the app can hold an office name or an
// invite link, so once gtag runs in a document, a client navigation to such a
// page sets Google's opt-out flag, and a navigation back clears it.
//
// Every event carries a pinned page and no referrer: gtag takes the location
// for its own events (outbound clicks, form events, history page views) from
// the last config or set, or else from the real URL, which carries the office
// name and the signup error.
//
// The module keeps its state on the window it is given, so each case here
// starts from a fresh window.

import { describe, expect, test } from "bun:test";
import {
  MEASUREMENT_ID,
  analyticsPage,
  syncAnalyticsRoute,
  trackSignupStep,
  type AnalyticsEnv,
  type AnalyticsWindow,
  type SignupStep,
} from "./web/lib/analytics";

const HOST = "cloud.isomux.com";
const FLAG = `ga-disable-${MEASUREMENT_ID}`;
const GTAG_SRC = `https://www.googletagmanager.com/gtag/js?id=${MEASUREMENT_ID}`;
const pinned = (page: string) => `https://cloud.isomux.com${page}`;

type Browser = {
  env: AnalyticsEnv;
  win: AnalyticsWindow;
  scripts: string[];
  go: (pathname: string) => void;
  calls: () => unknown[][];
};

function browser(pathname: string, hostname = HOST): Browser {
  const win: AnalyticsWindow = {};
  const scripts: string[] = [];
  const env: AnalyticsEnv = {
    hostname,
    pathname,
    win,
    loadScript: (src) => void scripts.push(src),
  };
  return {
    env,
    win,
    scripts,
    go: (next) => {
      env.pathname = next;
    },
    calls: () =>
      (win.dataLayer ?? []).map((entry) =>
        Array.from(entry as ArrayLike<unknown>),
      ),
  };
}

/** The page and referrer gtag would put on an event pushed after each call,
 * from the config and set commands before it. */
function locationAt(calls: unknown[][]): Array<{
  call: unknown[];
  page_location: unknown;
  page_referrer: unknown;
}> {
  let page_location: unknown = undefined;
  let page_referrer: unknown = undefined;
  return calls.map((call) => {
    const fields =
      call[0] === "config"
        ? call[2]
        : call[0] === "set" && typeof call[1] === "object"
          ? call[1]
          : undefined;
    if (fields && typeof fields === "object") {
      const record = fields as Record<string, unknown>;
      if ("page_location" in record) page_location = record.page_location;
      if ("page_referrer" in record) page_referrer = record.page_referrer;
    }
    return { call, page_location, page_referrer };
  });
}

const commands = (b: Browser, name: string) =>
  b.calls().filter((call) => call[0] === name);
const pageViews = (b: Browser) =>
  b
    .calls()
    .filter((call) => call[0] === "event" && call[1] === "page_view")
    .map((call) => call[2]);
const stepEvents = (b: Browser) =>
  b
    .calls()
    .filter(
      (call) =>
        call[0] === "event" &&
        typeof call[1] === "string" &&
        call[1].startsWith("hosted_"),
    );

/** Every event in the data layer left with a pinned funnel page and an empty
 * referrer, and every config kept Google's own page view off. */
function expectNothingUnpinned(b: Browser): void {
  const allowed = new Set(["/", "/signin", "/signup"].map(pinned));
  for (const config of commands(b, "config")) {
    expect((config[2] as Record<string, unknown>).send_page_view).toBe(false);
  }
  for (const at of locationAt(b.calls())) {
    if (at.call[0] !== "event") continue;
    const own = (at.call[2] ?? {}) as Record<string, unknown>;
    const location =
      "page_location" in own ? own.page_location : at.page_location;
    const referrer =
      "page_referrer" in own ? own.page_referrer : at.page_referrer;
    expect(allowed.has(String(location))).toBe(true);
    expect(referrer).toBe("");
  }
}

describe("analyticsPage", () => {
  test.each([
    ["/", "/"],
    ["/signin", "/signin"],
    ["/signup", "/signup"],
  ] as const)("reports %s on the production host", (pathname, page) => {
    expect(analyticsPage(HOST, pathname)).toBe(page);
  });

  test.each([
    "/office/acme",
    "/account",
    "/ops",
    "/ops/instance-1",
    "/enterprise",
    "/enterprise/signin",
    "/signin/email",
    "/signup/acme",
    "/status",
    "",
  ])("fails closed on %s", (pathname) => {
    expect(analyticsPage(HOST, pathname)).toBeNull();
  });

  test.each([
    "preview.example.com",
    "localhost",
    "isomux.com",
    "www.cloud.isomux.com",
    "cloud.isomux.com.example.com",
  ])("fails closed on the host %s", (hostname) => {
    expect(analyticsPage(hostname, "/signup")).toBeNull();
  });
});

describe("syncAnalyticsRoute", () => {
  test("a funnel page starts gtag once and sends one pinned page view", () => {
    const b = browser("/signup");
    syncAnalyticsRoute(b.env);

    expect(b.scripts).toEqual([GTAG_SRC]);
    expect(commands(b, "js")).toHaveLength(1);
    const configs = commands(b, "config");
    expect(configs).toHaveLength(1);
    expect(configs[0]![1]).toBe(MEASUREMENT_ID);
    expect(configs[0]![2]).toMatchObject({
      anonymize_ip: true,
      allow_google_signals: false,
      allow_ad_personalization_signals: false,
      send_page_view: false,
    });
    expect(pageViews(b)).toEqual([
      { page_location: pinned("/signup"), page_referrer: "" },
    ]);
    // Events gtag sends on its own read the location from config or set.
    const last = locationAt(b.calls()).at(-1)!;
    expect(last.page_location).toBe(pinned("/signup"));
    expect(last.page_referrer).toBe("");
    expect(b.win[FLAG]).not.toBe(true);
    expectNothingUnpinned(b);
  });

  test("each entry is gtag's arguments object, not an array", () => {
    // gtag.js reads commands only from an arguments object; an array pushed
    // to the data layer is not run.
    const b = browser("/");
    syncAnalyticsRoute(b.env);
    expect(b.win.dataLayer!.length).toBeGreaterThan(0);
    for (const entry of b.win.dataLayer!) {
      expect(Object.prototype.toString.call(entry)).toBe("[object Arguments]");
    }
  });

  test("client navigations reuse gtag, and a private page turns it off until a funnel page", () => {
    const b = browser("/");
    syncAnalyticsRoute(b.env);
    b.go("/signup");
    syncAnalyticsRoute(b.env);

    b.go("/office/acme");
    const before = b.calls().length;
    syncAnalyticsRoute(b.env);
    expect(b.win[FLAG]).toBe(true);
    expect(b.calls()).toHaveLength(before);

    b.go("/account");
    syncAnalyticsRoute(b.env);
    expect(b.win[FLAG]).toBe(true);
    expect(b.calls()).toHaveLength(before);

    b.go("/signin");
    syncAnalyticsRoute(b.env);
    expect(b.win[FLAG]).not.toBe(true);

    expect(b.scripts).toEqual([GTAG_SRC]);
    expect(commands(b, "js")).toHaveLength(1);
    expect(commands(b, "config")).toHaveLength(1);
    expect(pageViews(b)).toEqual(
      ["/", "/signup", "/signin"].map((page) => ({
        page_location: pinned(page),
        page_referrer: "",
      })),
    );
    expect(locationAt(b.calls()).at(-1)!.page_location).toBe(pinned("/signin"));
    expectNothingUnpinned(b);
  });

  test("a private page loaded first starts nothing, and a funnel page after it starts gtag", () => {
    const b = browser("/office/acme");
    syncAnalyticsRoute(b.env);
    expect(b.calls()).toEqual([]);
    expect(b.scripts).toEqual([]);
    expect(b.win.gtag).toBeUndefined();

    b.go("/signup");
    syncAnalyticsRoute(b.env);
    expect(b.scripts).toEqual([GTAG_SRC]);
    expect(b.win[FLAG]).not.toBe(true);
    expect(pageViews(b)).toEqual([
      { page_location: pinned("/signup"), page_referrer: "" },
    ]);
  });

  test("another host starts nothing", () => {
    const b = browser("/signup", "preview.example.com");
    syncAnalyticsRoute(b.env);
    trackSignupStep("signup_view", b.env);
    expect(b.calls()).toEqual([]);
    expect(b.scripts).toEqual([]);
  });
});

describe("trackSignupStep", () => {
  const steps: SignupStep[] = [
    "home_view",
    "signin_view",
    "signin_google",
    "signin_email_sent",
    "signup_view",
    "key_saved",
    "checkout_start",
  ];

  test.each(steps)("%s is one event with no parameters", (step) => {
    const b = browser("/signup");
    syncAnalyticsRoute(b.env);
    trackSignupStep(step, b.env);
    expect(stepEvents(b)).toEqual([["event", `hosted_${step}`]]);
    expectNothingUnpinned(b);
  });

  test("a step that runs before the route sync still lands, pinned, and the sync does not start gtag again", () => {
    // On a client navigation the new page's effects can run before the
    // layout's: the step must not wait for the sync.
    const b = browser("/signup");
    trackSignupStep("signup_view", b.env);
    expect(stepEvents(b)).toEqual([["event", "hosted_signup_view"]]);
    expect(b.scripts).toEqual([GTAG_SRC]);
    expectNothingUnpinned(b);

    syncAnalyticsRoute(b.env);
    expect(stepEvents(b)).toEqual([["event", "hosted_signup_view"]]);
    expect(b.scripts).toEqual([GTAG_SRC]);
    expect(commands(b, "js")).toHaveLength(1);
    expect(commands(b, "config")).toHaveLength(1);
    expectNothingUnpinned(b);
  });

  test("a step on a funnel page reached from a private page clears the flag and lands", () => {
    const b = browser("/");
    syncAnalyticsRoute(b.env);
    b.go("/office/acme");
    syncAnalyticsRoute(b.env);
    expect(b.win[FLAG]).toBe(true);

    b.go("/signup");
    trackSignupStep("signup_view", b.env);
    expect(b.win[FLAG]).not.toBe(true);
    expect(stepEvents(b)).toEqual([["event", "hosted_signup_view"]]);
    expectNothingUnpinned(b);
  });

  test("a step on a private page sends nothing and starts nothing", () => {
    const fresh = browser("/office/acme");
    trackSignupStep("checkout_start", fresh.env);
    expect(fresh.calls()).toEqual([]);
    expect(fresh.scripts).toEqual([]);

    const started = browser("/signup");
    syncAnalyticsRoute(started.env);
    started.go("/enterprise/signin");
    trackSignupStep("signin_view", started.env);
    expect(stepEvents(started)).toEqual([]);
  });
});
