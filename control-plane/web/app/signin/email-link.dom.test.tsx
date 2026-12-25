// The two browser halves of email sign-in.
//
// The sign-in page offers the email form only when the server lists the
// provider: the page is prerendered and auto-deploys from main, so before the
// mail key exists it must look exactly as it does without the feature.
//
// The page a mailed link opens signs in on a click and never on its own. Mail
// scanners open links before the person does, and a page that submitted by
// itself would spend the single-use token on the scanner's visit.
//
// Isomux for Enterprise has its own sign-in page on the same form: every way in
// returns the buyer to /enterprise, and every way a sign-in fails lands on the
// enterprise sign-in page, never on Hosted's.
//
// A visitor who chose a plan on the Hosted page comes to the sign-in page with
// it, and every way in returns them to the signup form with that plan (task
// 4a606f6b). Only a plan on sale is carried, never an address.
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

GlobalRegistrator.register({ url: "http://localhost:3999/signin" });
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const signInCalls: unknown[][] = [];
const nextAuthReact = await import("next-auth/react");
const realNextAuthReact = { ...nextAuthReact };
await mock.module("next-auth/react", () => ({
  ...realNextAuthReact,
  signIn: async (...args: unknown[]) => {
    signInCalls.push(args);
    return undefined;
  },
}));

const routed: string[] = [];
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
}));

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { renderToStaticMarkup } = await import("react-dom/server");
const { SignInForm } = await import("./signin-form");
const { EmailLinkForm } = await import("./email/email-link-form");
const { SignedInRedirect } = await import("./signed-in-redirect");
const { default: SignInPage } = await import("./page");
const { default: EmailLinkPage } = await import("./email/page");
const { PLANS: ON_SALE } = await import("../../../plans");
const { translatorFor } = await import("../../lib/i18n/translate");
const { createSignInTokens } = await import("../../lib/signin-link.server");
const { customerPriceLine } = await import("../../components/plan-copy");
const { recordConsentReturn } = await import("../../lib/consent-return");
const { captureSignupSource } = await import("../../lib/signup-source");
const { LANGUAGE_COOKIE } = await import("../../lib/i18n/languages");
const { GOOGLE_REMOVED_MARKER } =
  await import("../../lib/google-removed-marker");

const realFetch = globalThis.fetch;
afterAll(async () => {
  globalThis.fetch = realFetch;
  await mock.module("next-auth/react", () => realNextAuthReact);
  await mock.module("next/navigation", () => realNextNavigation);
  await GlobalRegistrator.unregister();
});

interface Call {
  url: string;
  method: string;
  body: string | null;
}
let calls: Call[] = [];

/** Answers by path; records every request the page makes. */
function serve(routes: Record<string, () => Response>): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      input instanceof Request ? input.url : String(input),
      window.location.href,
    );
    calls.push({
      url: url.pathname,
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? init.body : null,
    });
    const route = routes[url.pathname];
    return route ? route() : new Response("{}", { status: 404 });
  }) as typeof fetch;
}

// Element presence is asserted on its tag name, never on the node: a failing
// matcher on a DOM node serialises it, which is slow and unreadable.
let container: HTMLElement;
let root: ReturnType<typeof createRoot> | null = null;

async function render(element: ReactElement): Promise<void> {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(element);
  });
  await settle();
}

/** Let effects, fetches and the state they set land. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function find(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

async function type(input: HTMLInputElement, value: string): Promise<void> {
  // The prototype's setter, not the element's: React tracks the value it last
  // wrote on the element, and an assignment there reads as no change.
  const prototype = Object.getPrototypeOf(input) as object;
  await act(async () => {
    Reflect.set(prototype, "value", value, input);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.click();
  });
  await settle();
}

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  calls = [];
  signInCalls.length = 0;
  routed.length = 0;
  window.location.hash = "";
});

const PROVIDERS = "/api/auth/providers";
const REQUEST = "/api/signin/email";

function providers(...ids: string[]): () => Response {
  return () =>
    Response.json(
      Object.fromEntries(ids.map((id) => [id, { id, type: "credentials" }])),
    );
}

describe("the sign-in page", () => {
  test("without the provider it offers Google alone", async () => {
    serve({
      [PROVIDERS]: providers("google"),
      [REQUEST]: () => new Response(""),
    });
    await render(createElement(SignInForm));
    // The enabling condition: the page asked, and was told.
    expect(calls.some((c) => c.url === PROVIDERS)).toBe(true);
    expect(find("email-link-form")?.tagName ?? null).toBeNull();
    expect(calls.some((c) => c.url === REQUEST)).toBe(false);
    // Nothing to choose between, so no "or".
    expect(find("signin-google")?.tagName ?? null).toBe("BUTTON");
    expect(find("signin-or")?.tagName ?? null).toBeNull();
  });

  // The Google button must not move down under a finger when the list arrives,
  // so the form stands there from the prerendered first paint, not usable yet.
  test("the email form holds its place, disabled, until the server lists the providers", async () => {
    const controls = (scope: ParentNode) =>
      [
        ...scope.querySelectorAll<HTMLInputElement | HTMLButtonElement>(
          '[data-testid="email-link-form"] input, [data-testid="email-link-form"] button',
        ),
      ].map((control) => [control.tagName, control.matches(":disabled")]);
    const waiting = [
      ["INPUT", true],
      ["BUTTON", true],
    ];
    const shell = document.createElement("div");
    shell.innerHTML = renderToStaticMarkup(createElement(SignInForm));
    expect(controls(shell)).toEqual(waiting);
    expect(
      shell.querySelector('[data-testid="signin-or"]')?.tagName ?? null,
    ).not.toBeNull();

    let answer = (_: Response) => {};
    globalThis.fetch = (() =>
      new Promise<Response>((resolve) => {
        answer = resolve;
      })) as unknown as typeof fetch;
    await render(createElement(SignInForm));
    expect(controls(container)).toEqual(waiting);
    // Google does not wait for the list.
    expect(find("signin-google")?.matches(":disabled")).toBe(false);
    await act(async () => answer(providers("google", "email-link")()));
    await settle();
    expect(controls(container)).toEqual([
      ["INPUT", false],
      ["BUTTON", false],
    ]);
  });

  // A disabled form that nothing will ever enable is worse than none.
  for (const [name, answer] of [
    ["fails", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["is refused", () => Promise.resolve(new Response("", { status: 503 }))],
  ] as const) {
    test(`the email form goes when the request for the list ${name}`, async () => {
      let asked = 0;
      globalThis.fetch = ((url: string) => {
        if (url === PROVIDERS) asked += 1;
        return answer();
      }) as unknown as typeof fetch;
      await render(createElement(SignInForm));
      expect(asked).toBe(1);
      expect(find("email-link-form")?.tagName ?? null).toBeNull();
      expect(find("signin-or")?.tagName ?? null).toBeNull();
      expect(find("signin-google")?.matches(":disabled")).toBe(false);
    });
  }

  test('with the provider an "or" stands between the email form and Google', async () => {
    serve({ [PROVIDERS]: providers("google", "email-link") });
    await render(createElement(SignInForm));
    const form = find("email-link-form");
    const or = find("signin-or");
    expect(form?.tagName ?? null).not.toBeNull();
    expect(or?.textContent?.trim()).toBeTruthy();
    const google = find("signin-google");
    expect(google?.tagName ?? null).toBe("BUTTON");
    // Document order: the form, then "or", then Google.
    expect(
      form!.compareDocumentPosition(or!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      or!.compareDocumentPosition(google!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await click(google!);
    expect(signInCalls).toEqual([["google", { callbackUrl: "/" }]]);
  });

  test("with the provider it asks for a link for the typed address", async () => {
    serve({
      [PROVIDERS]: providers("google", "email-link"),
      [REQUEST]: () => new Response("", { status: 200 }),
    });
    await render(createElement(SignInForm));
    const form = find("email-link-form");
    expect(form?.tagName ?? null).not.toBeNull();
    await type(
      find("email-link-address") as HTMLInputElement,
      "user@proton.me",
    );
    await click(form!.querySelector('button[type="submit"]') as HTMLElement);
    const posts = calls.filter((c) => c.url === REQUEST);
    expect(posts.length).toBe(1);
    expect(posts[0].method).toBe("POST");
    expect(JSON.parse(posts[0].body ?? "null")).toEqual({
      email: "user@proton.me",
    });
    // The address field gives way to the confirmation.
    expect(find("email-link-address")?.tagName ?? null).toBeNull();
    expect(find("email-link-status")?.textContent?.trim()).toBeTruthy();
  });

  // A person can see only after the send that the address is wrong.
  test.each(["hosted", "enterprise"] as const)(
    "on the %s page, the sent address can be corrected and sent again",
    async (product) => {
      serve({
        [PROVIDERS]: providers("google", "email-link"),
        [REQUEST]: () => new Response("", { status: 200 }),
      });
      await render(createElement(SignInForm, { product }));
      const send = () =>
        click(
          find("email-link-form")!.querySelector(
            'button[type="submit"]',
          ) as HTMLElement,
        );
      const address = () => find("email-link-address") as HTMLInputElement;
      await type(address(), "user@protn.me");
      await send();
      expect(find("email-link-address")?.tagName ?? null).toBeNull();

      expect(find("email-link-change")?.tagName ?? null).toBe("BUTTON");
      await click(find("email-link-change")!);
      expect(address().value).toBe("user@protn.me");
      expect(document.activeElement === address()).toBe(true);
      expect(find("email-link-status")?.tagName ?? null).toBeNull();

      await type(address(), "user@proton.me");
      await send();
      const posted = calls
        .filter((c) => c.url === REQUEST)
        .map((c) => JSON.parse(c.body ?? "null") as Record<string, unknown>);
      expect(posted.map((body) => [body.email, body.product])).toEqual(
        ["user@protn.me", "user@proton.me"].map((email) => [
          email,
          product === "enterprise" ? "enterprise" : undefined,
        ]),
      );
      expect(find("email-link-status")?.textContent).toContain(
        "user@proton.me",
      );
    },
  );

  test("a refusal is shown as the server worded it, and the form stays", async () => {
    const sentence = "server-worded refusal 7c1e";
    serve({
      [PROVIDERS]: providers("google", "email-link"),
      [REQUEST]: () => new Response(sentence, { status: 429 }),
    });
    await render(createElement(SignInForm));
    expect(find("email-link-form")?.tagName ?? null).not.toBeNull();
    await type(
      find("email-link-address") as HTMLInputElement,
      "user@proton.me",
    );
    await click(
      find("email-link-form")!.querySelector(
        'button[type="submit"]',
      ) as HTMLElement,
    );
    expect(find("email-link-status")?.textContent).toContain(sentence);
    expect(find("email-link-address")?.tagName ?? null).not.toBeNull();
  });
});

describe("the sign-in page after a refused Google sign-in", () => {
  afterEach(() => {
    window.history.replaceState(null, "", "/signin");
  });

  /** The alert the page shows when it opens with this error, or null. */
  async function alertFor(error: string | null): Promise<string | null> {
    window.history.replaceState(
      null,
      "",
      error === null ? "/signin" : `/signin?error=${error}`,
    );
    serve({ [PROVIDERS]: providers("google", "email-link") });
    await render(createElement(SignInForm));
    const alert = container.querySelector('[role="alert"]');
    const text = alert ? (alert.textContent ?? "").trim() : null;
    await act(async () => root?.unmount());
    root = null;
    container.remove();
    return text;
  }

  test("a removed Google account gets its own alert, not the failed-link one", async () => {
    // The enabling conditions: no error is no alert, and a failed link has one.
    expect(await alertFor(null)).toBeNull();
    const linkFailed = await alertFor("CredentialsSignin");
    expect(linkFailed).toBeTruthy();

    const removed = await alertFor(GOOGLE_REMOVED_MARKER);
    expect(removed).toBeTruthy();
    expect(removed).not.toBe(linkFailed);
  });
});

describe("the page a mailed link opens", () => {
  test("signs in on a click, and not before", async () => {
    const token = createSignInTokens({
      secret: "dom-test-secret-0123456789abcdef",
    }).create("user@proton.me");
    serve({});
    window.location.hash = `#token=${token}`;
    await render(createElement(EmailLinkForm));
    // The page has rendered with the token: it names the address it will sign
    // in as. Nothing has been spent yet.
    expect(container.textContent).toContain("user@proton.me");
    expect(signInCalls).toEqual([]);
    const button = find("email-link-signin");
    expect(button?.tagName ?? null).not.toBeNull();
    await click(button!);
    expect(signInCalls).toEqual([["email-link", { token, callbackUrl: "/" }]]);
  });

  test("without a token there is nothing to press, and a way back", async () => {
    serve({});
    await render(createElement(EmailLinkForm));
    expect(find("email-link-signin")?.tagName ?? null).toBeNull();
    expect(
      container.querySelector('a[href="/signin"]')?.tagName ?? null,
    ).not.toBeNull();
    expect(signInCalls).toEqual([]);
  });
});

describe("the enterprise sign-in page", () => {
  test("Google and the email link both return to /enterprise", async () => {
    serve({
      [PROVIDERS]: providers("google", "email-link"),
      [REQUEST]: () => new Response("", { status: 200 }),
    });
    await render(createElement(SignInForm, { product: "enterprise" }));
    await click(find("signin-google")!);
    expect(signInCalls).toEqual([["google", { callbackUrl: "/enterprise" }]]);
    const form = find("email-link-form");
    expect(form?.tagName ?? null).not.toBeNull();
    await type(
      find("email-link-address") as HTMLInputElement,
      "it@acme.example",
    );
    await click(form!.querySelector('button[type="submit"]') as HTMLElement);
    const posts = calls.filter((c) => c.url === REQUEST);
    expect(posts).toHaveLength(1);
    expect(JSON.parse(posts[0].body ?? "null")).toEqual({
      email: "it@acme.example",
      product: "enterprise",
    });
  });

  test("nothing of Hosted but the privacy policy, which covers both products", async () => {
    const { t } = translatorFor("en");
    const href = (a: Element) => a.getAttribute("href") ?? "";
    const hostedPolicies = () =>
      [...container.querySelectorAll("a")].filter((a) =>
        href(a).includes("isomux.com/hosted-"),
      );
    // How a link opens, not only where it goes: the buyer keeps the form.
    const opens = (a: Element) =>
      [href(a), a.getAttribute("target"), a.getAttribute("rel")].join(" ");

    // The enabling conditions: the Hosted page has its three policies, one of
    // them the privacy policy.
    serve({ [PROVIDERS]: providers("google", "email-link") });
    await render(createElement(SignInForm));
    expect(container.textContent).toContain(t("signIn.subheading"));
    expect(hostedPolicies()).toHaveLength(3);
    const privacy = hostedPolicies()
      .filter((a) => href(a).includes("privacy"))
      .map(opens);
    expect(privacy).toHaveLength(1);
    await act(async () => root?.unmount());
    container.remove();

    await render(createElement(SignInForm, { product: "enterprise" }));
    const text = container.textContent ?? "";
    expect(text).not.toContain(t("signIn.subheading"));
    expect(text).not.toContain("isomux.app");
    // The buyer gives an email here, so the policy that covers it is linked,
    // as on Hosted. The terms and refund policy are Hosted's: the enterprise
    // agreement governs.
    expect(hostedPolicies().map(opens)).toEqual(privacy);
    // The way out goes to the product page the buyer came from.
    expect([...container.querySelectorAll("a")].map(href)).toContain(
      "https://isomux.com/enterprise",
    );
  });

  test("a signed-in visitor is sent to /enterprise, and on Hosted's page to /", async () => {
    serve({
      "/api/session": () =>
        Response.json({
          signedIn: true,
          email: "it@acme.example",
          offices: null,
          enterprise: null,
        }),
    });
    await render(createElement(SignedInRedirect, { product: "enterprise" }));
    expect(routed).toEqual(["/enterprise"]);
    await act(async () => root?.unmount());
    container.remove();
    routed.length = 0;
    await render(createElement(SignedInRedirect));
    expect(routed).toEqual(["/"]);
  });
});

describe("the page a mailed enterprise link opens", () => {
  const token = () =>
    createSignInTokens({
      secret: "dom-test-secret-0123456789abcdef",
    }).create("it@acme.example");

  test("returns to /enterprise", async () => {
    const link = token();
    serve({});
    window.location.hash = `#token=${link}&product=enterprise`;
    await render(createElement(EmailLinkForm));
    await click(find("email-link-signin")!);
    expect(signInCalls).toEqual([
      ["email-link", { token: link, callbackUrl: "/enterprise" }],
    ]);
  });

  test("any other product value is Hosted", async () => {
    const link = token();
    serve({});
    window.location.hash = `#token=${link}&product=%2Fevil`;
    await render(createElement(EmailLinkForm));
    await click(find("email-link-signin")!);
    expect(signInCalls).toEqual([
      ["email-link", { token: link, callbackUrl: "/" }],
    ]);
  });

  test("of Hosted's policies only the privacy policy, and none before the fragment is read", async () => {
    const hostedLinks = (root: ParentNode) =>
      [...root.querySelectorAll("a")]
        .map((a) => a.getAttribute("href") ?? "")
        .filter((href) => href.includes("/hosted-"));
    // The prerendered first paint, before any effect reads the fragment.
    const shell = document.createElement("div");
    shell.innerHTML = renderToStaticMarkup(createElement(EmailLinkForm));
    expect(hostedLinks(shell)).toEqual([]);

    // The enabling condition: a Hosted link shows all three once it is read.
    serve({});
    window.location.hash = `#token=${token()}`;
    await render(createElement(EmailLinkForm));
    expect(hostedLinks(container)).toHaveLength(3);
    const privacy = hostedLinks(container).filter((href) =>
      href.includes("privacy"),
    );
    expect(privacy).toHaveLength(1);
    await act(async () => root?.unmount());
    container.remove();

    window.location.hash = `#token=${token()}&product=enterprise`;
    await render(createElement(EmailLinkForm));
    expect(find("email-link-signin")?.tagName ?? null).toBe("BUTTON");
    expect(hostedLinks(container)).toEqual(privacy);
  });

  test("without a token the way back is the enterprise sign-in page", async () => {
    serve({});
    window.location.hash = "#product=enterprise";
    await render(createElement(EmailLinkForm));
    expect(find("email-link-signin")?.tagName ?? null).toBeNull();
    const hrefs = [...container.querySelectorAll("a")].map((a) =>
      a.getAttribute("href"),
    );
    expect(hrefs).toContain("/enterprise/signin");
    expect(hrefs).not.toContain("/signin");
  });
});

describe("a failed sign-in that started on the enterprise page", () => {
  // Auth.js sends every failed sign-in to /signin (auth.ts, pages.signIn). A
  // sign-in that started from the enterprise page, or from an enterprise
  // link, in this tab is moved on to the enterprise sign-in page with the same
  // error. A Hosted sign-in started later in the same tab is not.
  const ERROR = "?error=CredentialsSignin&code=credentials";
  let replaced: string[] = [];
  let replaceSpy: { mockRestore: () => void } | null = null;

  beforeEach(() => {
    // Earlier tests in this file start sign-ins in this tab too.
    sessionStorage.clear();
    replaced = [];
    replaceSpy = spyOn(window.location, "replace").mockImplementation(
      (url: string | URL) => void replaced.push(String(url)),
    );
  });

  afterEach(() => {
    replaceSpy?.mockRestore();
    sessionStorage.clear();
    window.history.replaceState(null, "", "/signin");
  });

  async function unmount(): Promise<void> {
    await act(async () => root?.unmount());
    root = null;
    container.remove();
  }

  async function startFromEnterprisePage(): Promise<void> {
    window.history.replaceState(null, "", "/enterprise/signin");
    serve({ [PROVIDERS]: providers("google", "email-link") });
    await render(createElement(SignInForm, { product: "enterprise" }));
    await click(find("signin-google")!);
    await unmount();
  }

  async function startFromLink(product: string | null): Promise<void> {
    const link = createSignInTokens({
      secret: "dom-test-secret-0123456789abcdef",
    }).create("it@acme.example");
    window.history.replaceState(null, "", "/signin/email");
    window.location.hash =
      product === null ? `#token=${link}` : `#token=${link}&product=${product}`;
    serve({});
    await render(createElement(EmailLinkForm));
    await click(find("email-link-signin")!);
    await unmount();
    window.location.hash = "";
  }

  /** Where Hosted's page, opened with this query, moves the visitor. */
  async function landOnHostedPage(query: string): Promise<string[]> {
    window.history.replaceState(null, "", `/signin${query}`);
    serve({ [PROVIDERS]: providers("google", "email-link") });
    await render(createElement(SignInForm));
    return [...replaced, ...routed];
  }

  function expectMovedOn(moves: string[], query: string): void {
    expect(moves).toHaveLength(1);
    const target = new URL(moves[0], "http://localhost:3999");
    expect(target.pathname).toBe("/enterprise/signin");
    expect(target.search).toBe(query);
  }

  test.each([
    ERROR,
    "?error=rate_limited",
    "?error=GoogleRemoved",
    "?error=OAuthCallbackError",
  ])(
    "from the enterprise page: %s lands on the enterprise page",
    async (query) => {
      await startFromEnterprisePage();
      expectMovedOn(await landOnHostedPage(query), query);
    },
  );

  test("from an enterprise link: a used or expired link lands on the enterprise page", async () => {
    await startFromLink("enterprise");
    expectMovedOn(await landOnHostedPage(ERROR), ERROR);
  });

  test("a Hosted sign-in after an enterprise one stays on Hosted's page", async () => {
    // From Hosted's own page...
    await startFromEnterprisePage();
    window.history.replaceState(null, "", "/signin");
    serve({ [PROVIDERS]: providers("google", "email-link") });
    await render(createElement(SignInForm));
    await click(find("signin-google")!);
    await unmount();
    expect(await landOnHostedPage(ERROR)).toEqual([]);
    // The page shows the error itself.
    expect(
      container.querySelector('[role="alert"]')?.tagName ?? null,
    ).not.toBeNull();
    await unmount();

    // ...and from a Hosted link opened in the same tab.
    await startFromEnterprisePage();
    await startFromLink(null);
    expect(await landOnHostedPage(ERROR)).toEqual([]);
  });

  test("with no sign-in started in this tab, or no error, Hosted's page stays", async () => {
    expect(await landOnHostedPage(ERROR)).toEqual([]);
    await unmount();
    await startFromEnterprisePage();
    expect(await landOnHostedPage("")).toEqual([]);
  });

  test("the enterprise page shows the error itself and moves nowhere", async () => {
    await startFromEnterprisePage();
    window.history.replaceState(null, "", `/enterprise/signin${ERROR}`);
    serve({ [PROVIDERS]: providers("google", "email-link") });
    await render(createElement(SignInForm, { product: "enterprise" }));
    expect([...replaced, ...routed]).toEqual([]);
    expect(
      container.querySelector('[role="alert"]')?.textContent?.trim(),
    ).toBeTruthy();
  });
});

describe("a plan chosen on the Hosted page", () => {
  const PLANS = [
    { id: "office", label: "Entry", usd: 9, eur: 8 },
    { id: "poweruser", label: "Poweruser", usd: 19, eur: 17 },
  ].map(({ id, label, usd, eur }) => ({
    id,
    label,
    customerPrice: {
      amounts: { USD: usd, EUR: eur },
      billingPeriod: "month" as const,
    },
  }));
  const CHOSEN = PLANS[1];
  const SIGNUP = `/signup?plan=${CHOSEN.id}`;
  const FAILED = "error=CredentialsSignin&code=credentials";
  const devAuth = process.env.NEXT_PUBLIC_CONTROL_PLANE_DEV_AUTH;

  function clear(): void {
    localStorage.clear();
    sessionStorage.clear();
    document.cookie = `${LANGUAGE_COOKIE}=; Path=/; Max-Age=0`;
    if (devAuth === undefined)
      delete process.env.NEXT_PUBLIC_CONTROL_PLANE_DEV_AUTH;
    else process.env.NEXT_PUBLIC_CONTROL_PLANE_DEV_AUTH = devAuth;
    window.history.replaceState(null, "", "/signin");
  }
  // Earlier tests in this file start sign-ins in this tab too.
  beforeEach(clear);
  afterEach(clear);

  async function unmount(): Promise<void> {
    await act(async () => root?.unmount());
    root = null;
    container.remove();
  }

  /** The sign-in page at this address. */
  async function open(
    address: string,
    product: "hosted" | "enterprise" = "hosted",
  ): Promise<void> {
    window.history.replaceState(null, "", address);
    serve({
      [PROVIDERS]: providers("google", "email-link"),
      [REQUEST]: () => new Response("", { status: 200 }),
    });
    await render(createElement(SignInForm, { product, plans: PLANS }));
  }

  const newToken = () =>
    createSignInTokens({
      secret: "dom-test-secret-0123456789abcdef",
    }).create("user@example.com");

  /** The page a mailed link opens, at this query and fragment. */
  async function openLink(query: string, fragment: string): Promise<void> {
    window.history.replaceState(null, "", `/signin/email${query}#${fragment}`);
    serve({});
    await render(createElement(EmailLinkForm, { plans: PLANS }));
  }

  const planLine = () => find("signin-plan")?.textContent ?? null;
  const heading = () => container.querySelector("h1")?.textContent ?? "";

  /** Presses Google and gives the return target it named. */
  async function googleReturn(): Promise<unknown> {
    signInCalls.length = 0;
    await click(find("signin-google")!);
    expect(signInCalls.map((call) => call[0])).toEqual(["google"]);
    return (signInCalls[0][1] as { callbackUrl?: unknown }).callbackUrl;
  }

  test("the page names the plan and its price, and Google returns to the form with it", async () => {
    await open(`/signin?plan=${CHOSEN.id}`);
    expect(planLine() ?? "").toContain(CHOSEN.label);
    expect(planLine() ?? "").toContain(
      customerPriceLine("en", CHOSEN.customerPrice, null) as string,
    );
    // The name of the step the visitor is in, as the form's own heading.
    expect(heading()).toBe(translatorFor("en").t("signup.heading"));
    // They came from the plans.
    expect(find("see-plans")?.tagName ?? null).toBeNull();
    expect(await googleReturn()).toBe(SIGNUP);
  });

  test.each([
    ["no plan", "/signin"],
    ["a plan that is not on sale", "/signin?plan=nope"],
    ["an address as the plan", "/signin?plan=//evil.example"],
    ["a return address", "/signin?callbackUrl=https://evil.example/"],
  ])(
    "with %s it is the plain sign-in page, and returns home",
    async (_name, address) => {
      await open(address);
      expect(planLine()).toBeNull();
      expect(heading()).toBe(translatorFor("en").t("signIn.heading"));
      expect(find("see-plans")?.tagName ?? null).not.toBeNull();
      expect(await googleReturn()).toBe("/");
    },
  );

  // The plan is known only in the browser, seconds late on a slow phone. Its
  // line is in the prerendered page, so the form below does not move when the
  // plan or the way to the plans arrives (task 56da5f36). The heights are CSS,
  // which this DOM does not have: here is only what stands above the form.
  test("one line above the form waits for the plan from the first paint, and holds the plan or the way to the plans", async () => {
    const slots = (scope: ParentNode) => {
      const form = scope.querySelector('[data-testid="email-link-form"]')!;
      return [...scope.querySelectorAll('[data-testid="signin-slot"]')].map(
        (slot) => ({
          aboveForm: Boolean(
            slot.compareDocumentPosition(form) &
            Node.DOCUMENT_POSITION_FOLLOWING,
          ),
          filled: (slot.textContent ?? "").trim() !== "",
          holds: ["signin-plan", "see-plans"].filter(
            (id) => slot.querySelector(`[data-testid="${id}"]`) !== null,
          ),
        }),
      );
    };
    const shell = document.createElement("div");
    shell.innerHTML = renderToStaticMarkup(
      createElement(SignInForm, { plans: PLANS }),
    );
    expect(slots(shell)).toEqual([
      { aboveForm: true, filled: false, holds: [] },
    ]);
    // Nor anywhere else: a visitor with a plan must not be offered the plans.
    expect(
      shell.querySelector('[data-testid="see-plans"]')?.tagName ?? null,
    ).toBeNull();

    for (const [address, content] of [
      [`/signin?plan=${CHOSEN.id}`, "signin-plan"],
      ["/signin", "see-plans"],
      ["/signin?plan=nope", "see-plans"],
    ]) {
      await open(address);
      expect([address, slots(container)]).toEqual([
        address,
        [{ aboveForm: true, filled: true, holds: [content] }],
      ]);
      await unmount();
    }
  });

  test("the plan line and the way to the plans are in each language, and the plans page is too", async () => {
    const seen: string[][] = [];
    for (const [language, hosted] of [
      ["en", "https://isomux.com/hosted"],
      ["es", "https://isomux.com/es/hosted"],
      ["ca", "https://isomux.com/ca/hosted"],
      ["zh", "https://isomux.com/zh/hosted"],
    ]) {
      document.cookie = `${LANGUAGE_COOKIE}=${language}; Path=/`;
      await open("/signin");
      const link = find("see-plans")?.querySelector("a") ?? null;
      expect([language, link?.getAttribute("href") ?? null]).toEqual([
        language,
        hosted,
      ]);
      const words = [
        find("see-plans")!.textContent ?? "",
        link!.textContent ?? "",
      ];
      await unmount();
      await open(`/signin?plan=${CHOSEN.id}`);
      words.push(
        planLine() ?? "",
        container.querySelector(".auth-sub")?.textContent ?? "",
      );
      await unmount();
      for (const text of words) expect(text.trim()).not.toBe("");
      seen.push(words);
    }
    // Four languages, four wordings of each; the plan line has one price form
    // for Spanish and Catalan.
    expect(
      [0, 1, 2, 3].map(
        (index) => new Set(seen.map((words) => words[index])).size,
      ),
    ).toEqual([4, 4, 3, 4]);
  });

  test("the developer sign-in returns to the form with the plan", async () => {
    process.env.NEXT_PUBLIC_CONTROL_PLANE_DEV_AUTH = "1";
    await open(`/signin?plan=${CHOSEN.id}`);
    await type(find("dev-email") as HTMLInputElement, "user@example.com");
    await click(find("dev-submit")!);
    expect(signInCalls).toEqual([
      ["dev", { email: "user@example.com", callbackUrl: SIGNUP }],
    ]);
  });

  test("the request for an email link carries the plan and the stored visit source", async () => {
    captureSignupSource(
      "https://cloud.isomux.com/signin?utm_source=newsletter&landing_path=%2Fhosted",
      "",
      localStorage,
      Date.now(),
    );
    await open(`/signin?plan=${CHOSEN.id}`);
    await type(
      find("email-link-address") as HTMLInputElement,
      "user@example.com",
    );
    await click(
      find("email-link-form")!.querySelector(
        'button[type="submit"]',
      ) as HTMLElement,
    );
    const posts = calls.filter((c) => c.url === REQUEST);
    expect(posts).toHaveLength(1);
    expect(JSON.parse(posts[0].body ?? "null")).toEqual({
      email: "user@example.com",
      plan: CHOSEN.id,
      utm_source: "newsletter",
      landing_path: "/hosted",
    });
  });

  test("a plan beats a consent page kept from before", async () => {
    const consent = "/oauth/authorize?client_id=x";
    recordConsentReturn(consent);
    // The enabling condition: without a plan the sign-in returns there.
    await open("/signin");
    expect(await googleReturn()).toBe(consent);
    await unmount();
    await open(`/signin?plan=${CHOSEN.id}`);
    expect(await googleReturn()).toBe(SIGNUP);
  });

  test("the enterprise page takes no plan", async () => {
    await open(`/enterprise/signin?plan=${CHOSEN.id}`, "enterprise");
    expect(planLine()).toBeNull();
    expect(find("see-plans")?.tagName ?? null).toBeNull();
    // So no line waits for one.
    expect(find("signin-slot")?.tagName ?? null).toBeNull();
    expect(await googleReturn()).toBe("/enterprise");
  });

  // Auth.js sends a failed sign-in to /signin with an error and no plan.
  test("after a failed sign-in the page still has the plan, until a sign-in without one starts", async () => {
    await open(`/signin?plan=${CHOSEN.id}`);
    await googleReturn();
    await unmount();

    await open(`/signin?${FAILED}`);
    expect(planLine() ?? "").toContain(CHOSEN.label);
    expect(await googleReturn()).toBe(SIGNUP);
    await unmount();

    // A visit that is no failed sign-in is plain, and so is what it starts.
    await open("/signin");
    expect(planLine()).toBeNull();
    expect(await googleReturn()).toBe("/");
    await unmount();

    await open(`/signin?${FAILED}`);
    expect(planLine()).toBeNull();
    expect(await googleReturn()).toBe("/");
  });

  test.each([
    ["a plan", `/signin?plan=${CHOSEN.id}`, SIGNUP],
    ["a plan that is not on sale", "/signin?plan=nope", "/"],
  ])(
    "a visitor who is already signed in, with %s, is moved on",
    async (_name, address, target) => {
      window.history.replaceState(null, "", address);
      serve({
        "/api/session": () =>
          Response.json({
            signedIn: true,
            email: "user@example.com",
            offices: null,
            enterprise: null,
          }),
      });
      await render(createElement(SignedInRedirect, { plans: PLANS }));
      expect(routed).toEqual([target]);
    },
  );

  test.each([
    ["a plan", `?plan=${CHOSEN.id}`, "", SIGNUP],
    ["a plan that is not on sale", "?plan=nope", "", "/"],
    [
      "a plan on an enterprise link",
      `?plan=${CHOSEN.id}`,
      "&product=enterprise",
      "/enterprise",
    ],
  ])("a mailed link with %s", async (_name, query, extra, target) => {
    const token = newToken();
    await openLink(query, `token=${token}${extra}`);
    await click(find("email-link-signin")!);
    expect(signInCalls).toEqual([
      ["email-link", { token, callbackUrl: target }],
    ]);
  });

  test("a mailed link that is no longer good keeps the plan on the way to a new one", async () => {
    // Pressed, and refused by the server.
    await openLink(`?plan=${CHOSEN.id}`, `token=${newToken()}`);
    await click(find("email-link-signin")!);
    await unmount();
    await open(`/signin?${FAILED}`);
    expect(planLine() ?? "").toContain(CHOSEN.label);
    await unmount();

    // Cut short by the mail client, so there is no token to press.
    await openLink(`?plan=${CHOSEN.id}`, "");
    expect(find("email-link-signin")?.tagName ?? null).toBeNull();
    const back = container.querySelector('[role="alert"] a');
    expect(back?.getAttribute("href")).toBe(`/signin?plan=${CHOSEN.id}`);
  });

  // The tests above hand the plans to each part; these are the pages the
  // visitor opens, with the plans this site sells.
  test("the pages themselves know the plans on sale", async () => {
    const plan = ON_SALE[ON_SALE.length - 1].id;
    const target = `/signup?plan=${plan}`;
    window.history.replaceState(null, "", `/signin?plan=${plan}`);
    serve({
      "/api/session": () => Response.json({ signedIn: false }),
      [PROVIDERS]: providers("google"),
    });
    await render(await Promise.resolve(SignInPage()));
    expect(await googleReturn()).toBe(target);
    await unmount();

    serve({ "/api/session": () => Response.json({ signedIn: true }) });
    await render(await Promise.resolve(SignInPage()));
    expect(routed).toEqual([target]);
    await unmount();

    const token = newToken();
    signInCalls.length = 0;
    window.history.replaceState(
      null,
      "",
      `/signin/email?plan=${plan}#token=${token}`,
    );
    serve({});
    await render(await Promise.resolve(EmailLinkPage()));
    await click(find("email-link-signin")!);
    expect(signInCalls).toEqual([
      ["email-link", { token, callbackUrl: target }],
    ]);
  });
});
