// Which form the signup page shows a signed-in account. A paid account goes
// home unless it is setting up another office, and the office page's link to
// set an expired office up again names that office (task 9ed7430a).
//
// A signed-out visitor goes to sign in, with the plan, the language and the
// visit source the address carried, each checked (task 4a606f6b).

import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Session } from "next-auth";
import * as authModule from "../../auth";
import * as languageModule from "../../lib/i18n/request.server";
import * as servicesModule from "../../lib/services.server";
import type { SignupPageState } from "../../lib/services.server";
import type { CustomerPrice } from "../../../plans";
import { OFFICE_DOMAIN } from "../../../signup";
import { customerPriceLine } from "../../components/plan-copy";
import { translatorFor } from "../../lib/i18n/translate";

let pageState: SignupPageState = { kind: "new" };
let planOptions: {
  id: string;
  label: string;
  specification: string;
  customerPrice: CustomerPrice | null;
}[] = [];

// Outside a Next request `auth()` and `next/headers` throw, and the services
// need a database: the session, the language and the page state are
// stand-ins. A module mock outlives this file in Bun's shared test process, so
// the real exports are copied out first and put back when this file is done.
const realAuth = { ...authModule };
const realLanguage = { ...languageModule };
const realServices = { ...servicesModule };
const signedIn: Session = {
  accountId: "account-1",
  expires: new Date(Date.now() + 3_600_000).toISOString(),
};
let session: Session | null = signedIn;
await mock.module("../../auth", () => ({
  ...realAuth,
  auth: async () => session,
}));
await mock.module("../../lib/i18n/request.server", () => ({
  ...realLanguage,
  languageForRequest: async () => "en",
}));
await mock.module("../../lib/services.server", () => ({
  ...realServices,
  plans: async () => planOptions,
  signupPageState: async () => pageState,
}));
afterAll(async () => {
  await mock.module("../../auth", () => realAuth);
  await mock.module("../../lib/i18n/request.server", () => realLanguage);
  await mock.module("../../lib/services.server", () => realServices);
});

const { default: Signup } = await import("./page");

/** The page for these query parameters: where it redirected, or its HTML. */
async function visit(
  params: Record<string, string | string[]>,
): Promise<{ redirectedTo: string | null; html: string }> {
  try {
    const page = await Signup({ searchParams: Promise.resolve(params) });
    return { redirectedTo: null, html: renderToStaticMarkup(page) };
  } catch (err) {
    // next/navigation's redirect throws; its digest carries the target.
    const digest = (err as { digest?: unknown }).digest;
    if (typeof digest !== "string" || !digest.startsWith("NEXT_REDIRECT"))
      throw err;
    return { redirectedTo: digest.split(";")[2] ?? "", html: "" };
  }
}

beforeEach(() => {
  session = signedIn;
  pageState = { kind: "new" };
  planOptions = [];
});

test("a paid account goes home, unless a link names the office to set up", async () => {
  pageState = { kind: "paid" };
  expect(await visit({})).toEqual({ redirectedTo: "/", html: "" });

  const linked = await visit({ name: "acme" });
  expect(linked.redirectedTo).toBeNull();
  // The new-office form, with the name the link carried.
  expect(linked.html).toContain('name="signupIntent" value="new"');
  expect(linked.html).toContain('value="acme"');

  expect((await visit({ another: "1" })).redirectedTo).toBeNull();
});

// The Isomux Cloud MCP's create_office link names a plan (task 9889a8f9 S2):
// that radio is the one checked. A plan the page does not offer leaves the
// first one checked, as with no plan.
test("a link that names a plan checks that plan", async () => {
  planOptions = ["office", "team", "studio"].map((id) => ({
    id,
    label: id,
    specification: "spec",
    customerPrice: null,
  }));
  pageState = { kind: "paid" };
  const checked = async (params: Record<string, string>) => {
    const { html } = await visit(params);
    const radios = [...html.matchAll(/<input[^>]*name="plan"[^>]*>/g)].map(
      (m) => m[0],
    );
    expect(radios.length).toBe(3);
    return radios
      .filter((tag) => /\schecked(=|\s|\/|>)/.test(tag))
      .map((tag) => /value="([^"]*)"/.exec(tag)?.[1]);
  };

  expect(await checked({ another: "1", name: "acme", plan: "team" })).toEqual([
    "team",
  ]);
  expect(await checked({ another: "1" })).toEqual(["office"]);
  expect(await checked({ another: "1", plan: "nope" })).toEqual(["office"]);
});

const PLANS = [
  { id: "office", label: "Entry", usd: 9, eur: 8 },
  { id: "poweruser", label: "Poweruser", usd: 19, eur: 17 },
].map(({ id, label, usd, eur }) => ({
  id,
  label,
  specification: "spec",
  customerPrice: {
    amounts: { USD: usd, EUR: eur },
    billingPeriod: "month" as const,
  },
}));

const SOURCE = {
  utm_source: "newsletter",
  utm_campaign: "launch-week",
  ref_host: "t.co",
  landing_path: "/es/hosted",
};

test.each([
  ["nothing", {}, {}],
  [
    "a plan, a language and a source",
    { plan: "poweruser", lang: "es", ...SOURCE },
    { plan: "poweruser", lang: "es", ...SOURCE },
  ],
  [
    "values the app does not know, and a return address",
    {
      plan: "nope",
      lang: "fr",
      utm_source: "someone@example.com",
      ref_host: "https://evil.example/x",
      landing_path: "//evil.example?x=1",
      callbackUrl: "https://evil.example/",
      error: "words from a stranger",
    },
    // A path is kept without its query; it is data for Growth, never a link.
    { landing_path: "//evil.example" },
  ],
  [
    "a repeated plan",
    { plan: ["poweruser", "office"], lang: ["es", "ca"], utm_source: "x" },
    { utm_source: "x" },
  ],
] as [string, Record<string, string | string[]>, Record<string, string>][])(
  "signed out with %s: to the sign-in page with only what was checked",
  async (_name, params, carried) => {
    session = null;
    planOptions = PLANS;
    const { redirectedTo } = await visit(params);
    const target = new URL(redirectedTo ?? "", "https://app.example.com");
    expect([target.origin, target.pathname]).toEqual([
      "https://app.example.com",
      "/signin",
    ]);
    expect(Object.fromEntries(target.searchParams)).toEqual(carried);
  },
);

// useLanguage in the top bar writes the cookie from ?lang= after the page is
// drawn, so the server must read the parameter itself for that first page.
test("signed in, a supported ?lang= is the language of the page", async () => {
  const lang = async (params: Record<string, string>) =>
    /<main lang="([^"]*)"/.exec((await visit(params)).html)?.[1];
  expect(await lang({ lang: "ca" })).toBe("ca");
  expect(await lang({ lang: "fr" })).toBe("en");
  expect(await lang({})).toBe("en");
});

// An account may hold one unpaid office, so a visitor who now chose another
// plan is still offered the held one. The page says which office and plan they
// would pay for.
test("a signup in progress names the held office's address, plan and price, whatever plan the link names", async () => {
  planOptions = PLANS;
  pageState = { kind: "continue", officeName: "acme", plan: "office" };
  const { html } = await visit({ plan: "poweruser" });
  const held = html.slice(html.indexOf('data-testid="held-plan"'));
  // The enabling condition: the block is there, in the form that pays.
  expect(html).toContain('data-testid="held-plan"');
  expect(html).toContain('name="signupIntent" value="continue"');
  const text = held.replace(/<[^>]*>/g, "").replaceAll("&#x27;", "'");
  expect(text).toContain(`acme.${OFFICE_DOMAIN}`);
  expect(text).toContain("Entry");
  expect(text).toContain(
    customerPriceLine("en", PLANS[0].customerPrice, null) as string,
  );
  // The price shows here too, so the tax line does, before the payment.
  expect(held.indexOf('data-testid="tax-note"')).toBeGreaterThan(0);
  expect(held.indexOf('data-testid="tax-note"')).toBeLessThan(
    held.indexOf('data-testid="signup-submit"'),
  );
  expect(html).not.toContain("Poweruser");
});

// Any other plan's line there would be a wrong price above the pay button.
test("a held office on a plan no longer on sale names no plan and no price", async () => {
  planOptions = PLANS;
  pageState = { kind: "continue", officeName: "acme", plan: "retired" };
  const { html } = await visit({ plan: "poweruser" });
  expect(html).toContain(`acme.${OFFICE_DOMAIN}`);
  expect(html).toContain('name="signupIntent" value="continue"');
  expect(html).not.toContain('data-testid="tax-note"');
  for (const { label, customerPrice } of PLANS) {
    expect(html).not.toContain(label);
    expect(html).not.toContain(customerPriceLine("en", customerPrice, null));
  }
});

/** The hidden fields of the form that holds the element with this test id. */
function fieldsAround(html: string, testId: string): Record<string, string> {
  const form = [...html.matchAll(/<form[\s\S]*?<\/form>/g)]
    .map((match) => match[0])
    .filter((markup) => markup.includes(`data-testid="${testId}"`));
  expect(form.length).toBe(1);
  expect(form[0]).toMatch(/^<form[^>]*method="post"/);
  expect(form[0]).toMatch(/^<form[^>]*action="\/api\/signup"/);
  return Object.fromEntries(
    [...form[0].matchAll(/<input[^>]*>/g)].map(([tag]) => [
      /name="([^"]*)"/.exec(tag)?.[1],
      /value="([^"]*)"/.exec(tag)?.[1] ?? "",
    ]),
  );
}

// The way out of a held office (task 9dea2d4d). It opens the form with the plan
// the visitor came with, and the note that plans cannot change would deny it.
test("a held office can be let go for another name or plan", async () => {
  planOptions = PLANS;
  pageState = { kind: "continue", officeName: "acme", plan: "office" };
  const note = translatorFor("en").t("signup.planChangeNote");
  for (const [link, plan] of [
    [{ plan: "poweruser" }, "poweruser"],
    [{}, "office"],
    [{ plan: "nope" }, "office"],
    // Back from a refused drop.
    [{ plan: "poweruser", error: "try again" }, "poweruser"],
  ] as [Record<string, string>, string][]) {
    const { html } = await visit(link);
    expect(fieldsAround(html, "change-office")).toEqual({
      signupIntent: "change",
      officeName: "acme",
      plan,
    });
    // It is not the form that pays.
    expect(fieldsAround(html, "signup-submit")).toEqual({
      signupIntent: "continue",
      officeName: "acme",
    });
    expect(html).not.toContain(note);
  }

  // Only a held office has it. The new-office form keeps the note.
  pageState = { kind: "new" };
  const { html } = await visit({ plan: "poweruser" });
  expect(html).not.toContain('data-testid="change-office"');
  expect(html).toContain(note);
});
