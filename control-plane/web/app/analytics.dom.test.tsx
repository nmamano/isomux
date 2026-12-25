// The signup steps the Hosted funnel reports to Google Analytics
// (lib/analytics.ts), at the pages that take them.
//
// Each step is one event with no parameters, sent once when it happens: the
// sign-in form on the home page or the sign-in page, its two ways in, the signup
// page, the saved key and the move to Stripe Checkout. A signed-in visitor on
// the home or sign-in page is not a step, and neither is anything on the enterprise
// sign-in page or after a refused request. Checkout's event is in the data
// layer before the browser leaves: gtag sends it at pagehide.
//
// The layout's route component turns Google's opt-out flag on for a page
// outside the funnel and off again on the way back.
//
// The events are read from window.dataLayer, as gtag reads them. Script and
// page loads are off, so gtag.js never loads and nothing leaves the process.
//
// happy-dom is registered in this file's body and removed when it ends: the
// rest of the suite shares this process and needs Bun's own globals. Every
// module that touches the DOM is loaded after registration.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ReactElement } from "react";
import type { Session } from "next-auth";

GlobalRegistrator.register({
  url: "https://cloud.isomux.com/",
  settings: {
    disableJavaScriptFileLoading: true,
    disableCSSFileLoading: true,
    handleDisabledFileLoadingAsSuccess: true,
    navigation: { disableMainFrameNavigation: true },
  },
});
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
// happy-dom has no secure-context flag; the form generates a key only in one.
Object.defineProperty(window, "isSecureContext", {
  value: true,
  configurable: true,
});

const nextAuthReact = await import("next-auth/react");
const realNextAuthReact = { ...nextAuthReact };
await mock.module("next-auth/react", () => ({
  ...realNextAuthReact,
  signIn: async () => undefined,
}));

const routed: string[] = [];
let pathname = "/";
const nextNavigation = await import("next/navigation");
const realNextNavigation = { ...nextNavigation };
const router = {
  replace: (href: string) => void routed.push(href),
  push: (href: string) => void routed.push(href),
  prefetch: () => undefined,
  refresh: () => undefined,
  back: () => undefined,
  forward: () => undefined,
};
await mock.module("next/navigation", () => ({
  ...realNextNavigation,
  useRouter: () => router,
  usePathname: () => pathname,
}));

// The signup page is a server component: outside a Next request `auth()` and
// `next/headers` throw, and the services need a database (as in
// signup/page.test.tsx).
import type { SignupPageState } from "../lib/services.server";
let pageState: SignupPageState = { kind: "new" };
const authModule = await import("../auth");
const languageModule = await import("../lib/i18n/request.server");
const servicesModule = await import("../lib/services.server");
const realAuth = { ...authModule };
const realLanguage = { ...languageModule };
const realServices = { ...servicesModule };
const session: Session = {
  accountId: "account-1",
  expires: new Date(Date.now() + 3_600_000).toISOString(),
};
await mock.module("../auth", () => ({
  ...realAuth,
  auth: async () => session,
}));
await mock.module("../lib/i18n/request.server", () => ({
  ...realLanguage,
  languageForRequest: async () => "en",
}));
await mock.module("../lib/services.server", () => ({
  ...realServices,
  plans: async () => [
    {
      id: "office",
      label: "Entry",
      specification: "4 vCPU",
      customerPrice: null,
    },
  ],
  signupPageState: async () => pageState,
}));

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { HomeView } = await import("./home-view");
const { default: SignInPage } = await import("./signin/page");
const { SignInForm } = await import("./signin/signin-form");
const { default: SignupPage } = await import("./signup/page");
const { MEASUREMENT_ID } = await import("../lib/analytics");

const realFetch = globalThis.fetch;
afterAll(async () => {
  globalThis.fetch = realFetch;
  await mock.module("next-auth/react", () => realNextAuthReact);
  await mock.module("next/navigation", () => realNextNavigation);
  await mock.module("../auth", () => realAuth);
  await mock.module("../lib/i18n/request.server", () => realLanguage);
  await mock.module("../lib/services.server", () => realServices);
  await GlobalRegistrator.unregister();
  // Bun has none; a leftover becomes the baseline of the next DOM harness file.
  delete (globalThis as { isSecureContext?: boolean }).isSecureContext;
  // The gtag globals lib/analytics.ts sets on window outlive unregister().
  for (const key of ["dataLayer", "gtag", "isomuxAnalyticsStarted", FLAG]) {
    delete (globalThis as Record<string, unknown>)[key];
  }
});

type Analytics = { dataLayer?: ArrayLike<unknown>[] } & Record<string, unknown>;
const analytics = window as unknown as Analytics;
const FLAG = `ga-disable-${MEASUREMENT_ID}`;

/** Answers by path; anything else is a 404. */
function serve(routes: Record<string, () => Response>): void {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(
      input instanceof Request ? input.url : String(input),
      window.location.href,
    );
    const route = routes[url.pathname];
    return route ? route() : new Response("{}", { status: 404 });
  }) as typeof fetch;
}

const signedOut = () => Response.json({ signedIn: false });
const signedIn = () =>
  Response.json({
    signedIn: true,
    email: "user@example.com",
    offices: [],
    enterprise: false,
    operator: false,
  });

let mark = 0;
/** The step events pushed since the test began, as gtag would read them. */
function steps(): unknown[][] {
  return (analytics.dataLayer ?? [])
    .slice(mark)
    .map((entry) => Array.from(entry))
    .filter(
      (call) =>
        call[0] === "event" &&
        typeof call[1] === "string" &&
        call[1].startsWith("hosted_"),
    );
}

function at(path: string): void {
  // The Next tsconfig has no happy-dom types for window.
  (
    window as unknown as { happyDOM: { setURL(url: string): void } }
  ).happyDOM.setURL(`https://cloud.isomux.com${path}`);
  pathname = path;
}

let container: HTMLElement;
let root: ReturnType<typeof createRoot> | null = null;

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function render(element: ReactElement): Promise<void> {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(element);
  });
  for (let i = 0; i < 5; i++) await settle();
}

async function click(element: Element): Promise<void> {
  await act(async () => {
    (element as HTMLElement).click();
  });
  for (let i = 0; i < 5; i++) await settle();
}

async function submit(form: Element): Promise<void> {
  await act(async () => {
    (form as HTMLFormElement).requestSubmit();
  });
  for (let i = 0; i < 5; i++) await settle();
}

function find(selector: string): Element {
  const found = container.querySelector(selector);
  if (found === null) throw new Error(`nothing matches ${selector}`);
  return found;
}

beforeEach(() => {
  mark = analytics.dataLayer?.length ?? 0;
  routed.length = 0;
  pageState = { kind: "new" };
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  globalThis.fetch = realFetch;
});

describe("home", () => {
  const form = () =>
    container.querySelector('[data-testid="signin-google"]')?.tagName ?? null;

  test("a signed-out visitor reads the sign-in form, and is one sign-in view", async () => {
    at("/");
    serve({ "/api/session": signedOut });
    await render(createElement(HomeView));
    expect(form()).toBe("BUTTON");
    expect(steps()).toEqual([["event", "hosted_signin_view"]]);
  });

  test("a signed-in visitor, or an unanswered probe, is no sign-in view", async () => {
    at("/");
    serve({ "/api/session": signedIn });
    await render(createElement(HomeView));
    expect(container.querySelector('[data-testid="dashboard"]')?.tagName).toBe(
      "MAIN",
    );
    expect(steps()).toEqual([]);

    await act(async () => root?.unmount());
    container.remove();
    serve({ "/api/session": () => new Response("down", { status: 503 }) });
    await render(createElement(HomeView));
    // The form is drawn while the probe has no answer, but no one is known
    // to be signed out.
    expect(form()).toBe("BUTTON");
    expect(steps()).toEqual([]);
  });
});

describe("sign-in", () => {
  const providers = (emailLink: boolean) => () =>
    Response.json(
      emailLink ? { google: {}, "email-link": {} } : { google: {} },
    );

  test("a signed-out visitor is one sign-in view, and the Google button one press", async () => {
    at("/signin");
    serve({
      "/api/session": signedOut,
      "/api/auth/providers": providers(false),
    });
    await render(await Promise.resolve(SignInPage()));
    expect(steps()).toEqual([["event", "hosted_signin_view"]]);

    await click(find('[data-testid="signin-google"]'));
    expect(steps()).toEqual([
      ["event", "hosted_signin_view"],
      ["event", "hosted_signin_google"],
    ]);
  });

  test("a signed-in visitor the page sends home is no sign-in view", async () => {
    at("/signin");
    serve({
      "/api/session": signedIn,
      "/api/auth/providers": providers(false),
    });
    await render(await Promise.resolve(SignInPage()));
    // The enabling condition: the guard moved the visitor home.
    expect(routed).toEqual(["/"]);
    expect(steps()).toEqual([]);
  });

  test("an email link is a step only when the server accepted the request", async () => {
    at("/signin");
    let answer = () => new Response("Too many requests", { status: 429 });
    serve({
      "/api/session": signedOut,
      "/api/auth/providers": providers(true),
      "/api/signin/email": () => answer(),
    });
    await render(await Promise.resolve(SignInPage()));
    const address = find(
      '[data-testid="email-link-address"]',
    ) as HTMLInputElement;
    // The prototype's setter: React tracks the value it last wrote on the
    // element, and an assignment there reads as no change.
    await act(async () => {
      Reflect.set(
        Object.getPrototypeOf(address) as object,
        "value",
        "user@example.com",
        address,
      );
      address.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await submit(find('[data-testid="email-link-form"]'));
    // The enabling condition: the refusal is on screen.
    expect(find('[data-testid="email-link-status"]').getAttribute("role")).toBe(
      "alert",
    );
    expect(steps()).toEqual([["event", "hosted_signin_view"]]);

    answer = () => new Response(null, { status: 204 });
    await submit(find('[data-testid="email-link-form"]'));
    expect(find('[data-testid="email-link-status"]').getAttribute("role")).toBe(
      "status",
    );
    expect(steps()).toEqual([
      ["event", "hosted_signin_view"],
      ["event", "hosted_signin_email_sent"],
    ]);
  });

  test("the enterprise sign-in page sends nothing", async () => {
    at("/enterprise/signin");
    serve({
      "/api/session": signedOut,
      "/api/auth/providers": providers(false),
    });
    await render(createElement(SignInForm, { product: "enterprise" }));
    await click(find('[data-testid="signin-google"]'));
    expect(steps()).toEqual([]);
  });
});

describe("signup", () => {
  async function renderSignup(): Promise<void> {
    at("/signup");
    const page = await SignupPage({ searchParams: Promise.resolve({}) });
    await render(page);
  }

  /** The key-saved box, once the browser has generated the key. */
  async function keyBox(): Promise<HTMLInputElement> {
    const box = find(".key-confirm input") as HTMLInputElement;
    for (let i = 0; i < 100 && box.disabled; i++) await settle();
    expect(box.disabled).toBe(false);
    return box;
  }

  test("the new-office form is one signup view, and the saved key one step however often it is ticked", async () => {
    serve({});
    await renderSignup();
    expect(container.querySelector(".signup-steps")?.tagName).toBe("FORM");
    expect(steps()).toEqual([["event", "hosted_signup_view"]]);

    const box = await keyBox();
    await click(box);
    await click(box);
    await click(box);
    expect(box.checked).toBe(true);
    expect(steps()).toEqual([
      ["event", "hosted_signup_view"],
      ["event", "hosted_key_saved"],
    ]);
  });

  test("checkout starts only when the server returned a checkout page, and the event is queued before the browser leaves", async () => {
    let answer = () =>
      Response.json({ ok: false, reason: "refused" }, { status: 400 });
    serve({ "/api/signup": () => answer() });
    const queuedAtLeave: unknown[][][] = [];
    const assign = spyOn(window.location, "assign").mockImplementation(() => {
      queuedAtLeave.push(steps());
    });
    try {
      await renderSignup();
      await click(await keyBox());

      await submit(find(".signup-steps"));
      // The enabling condition: the refusal is on screen.
      expect(find('[data-testid="signup-error"]').getAttribute("role")).toBe(
        "alert",
      );
      expect(steps()).toEqual([
        ["event", "hosted_signup_view"],
        ["event", "hosted_key_saved"],
      ]);

      answer = () =>
        Response.json({
          ok: true,
          checkoutUrl: "https://checkout.stripe.com/c/1",
        });
      await submit(find(".signup-steps"));
      expect(queuedAtLeave).toEqual([
        [
          ["event", "hosted_signup_view"],
          ["event", "hosted_key_saved"],
          ["event", "hosted_checkout_start"],
        ],
      ]);
    } finally {
      assign.mockRestore();
    }
  });

  test("the continue form is one signup view, and sending it starts checkout", async () => {
    pageState = { kind: "continue", officeName: "acme", plan: "office" };
    serve({});
    await renderSignup();
    const form = find('input[name="signupIntent"][value="continue"]').closest(
      "form",
    );
    expect(form?.tagName).toBe("FORM");
    expect(steps()).toEqual([["event", "hosted_signup_view"]]);

    await submit(form!);
    expect(steps()).toEqual([
      ["event", "hosted_signup_view"],
      ["event", "hosted_checkout_start"],
    ]);
  });
});

describe("route", () => {
  test("a page outside the funnel turns Google's flag on, and a funnel page turns it off", async () => {
    const { AnalyticsRoute } = await import("./analytics-route");
    const pageViews = () =>
      (analytics.dataLayer ?? [])
        .slice(mark)
        .map((entry) => Array.from(entry))
        .filter((call) => call[0] === "event" && call[1] === "page_view")
        .map((call) => (call[2] as { page_location?: unknown }).page_location);

    at("/signup");
    await render(createElement(AnalyticsRoute));
    expect(analytics[FLAG]).not.toBe(true);
    expect(pageViews()).toEqual(["https://cloud.isomux.com/signup"]);

    at("/office/acme");
    await act(async () => root!.render(createElement(AnalyticsRoute)));
    expect(analytics[FLAG]).toBe(true);

    at("/signin");
    await act(async () => root!.render(createElement(AnalyticsRoute)));
    expect(analytics[FLAG]).not.toBe(true);
    expect(pageViews()).toEqual([
      "https://cloud.isomux.com/signup",
      "https://cloud.isomux.com/signin",
    ]);
  });
});
