// POST /api/signin/email: who may ask for a link, how often, and where the link
// points.
//
// Every dependency is passed in except the origin check, which is the real one:
// the route sends mail on behalf of whoever posts to it, so a cross-site post is
// a mail-bomb by proxy, and a link built from anything but the deployment's own
// origin sends a customer's token to another host.

import { beforeEach, describe, expect, test } from "bun:test";
import { createLimiter, type Limiter } from "./rate-limit.server";
import {
  handleSignInLinkRequest,
  type SignInLinkDeps,
} from "./signin-link-request.server";
import { createSignInTokens } from "./signin-link.server";
import { LANGUAGE_COOKIE, SUPPORTED_LANGUAGES } from "./i18n/languages";
import { translatorFor } from "./i18n/translate";
import { SUPPORT_EMAIL } from "./support-email";
import {
  decodeSignupSource,
  SIGNUP_SOURCE_FRAGMENT_KEY,
} from "./signup-source";
import { PLANS } from "../../plans";

const ORIGIN = "https://hosted.example.com";
const CONTAINER = "http://localhost:3000";
const KEY = "re_route_test_key_51c0d2";
const SECRET = "route-test-secret-0123456789abcdef";

beforeEach(() => {
  // Read per request by the real origin check. Set per test: other files in
  // the same process set it too.
  process.env.AUTH_URL = ORIGIN;
});

type Mail = Parameters<SignInLinkDeps["sendMail"]>[0];

function wide(): Limiter {
  return createLimiter({ limit: 1000, windowMs: 600_000, maxKeys: 100 });
}

function harness(over: Partial<SignInLinkDeps> = {}) {
  const mails: Mail[] = [];
  const keys: string[] = [];
  const tokens = createSignInTokens({ secret: SECRET });
  const deps: SignInLinkDeps = {
    apiKey: KEY,
    tokens,
    ipLimiter: wide(),
    addressLimiter: wide(),
    sendMail: async (mail, auth) => {
      mails.push(mail);
      keys.push(auth.apiKey);
      return { ok: true };
    },
    ...over,
  };
  return { deps, mails, keys, tokens };
}

let address = 10;

function post(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`${CONTAINER}/api/signin/email`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      "x-forwarded-for": `198.51.100.${address++}`,
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("a request that gets a link", () => {
  test("mails one link to the normalized address, on the deployment origin, token in the fragment only", async () => {
    const { deps, mails, keys, tokens } = harness();
    const response = await handleSignInLinkRequest(
      post({ email: "  User@Proton.ME " }),
      deps,
    );
    expect(response.status).toBe(200);
    expect(mails.length).toBe(1);
    expect(keys).toEqual([KEY]);
    const [mail] = mails;
    expect(mail.to).toBe("user@proton.me");
    const link = new URL(mail.link);
    // The deployment origin, not the container origin the request URL carries.
    expect(link.origin).toBe(ORIGIN);
    expect(link.pathname).toBe("/signin/email");
    // Nothing in the query here: a query reaches the proxy log, the server log
    // and a Referer; a fragment reaches none of them. Only a plan or a language
    // may ride there (below).
    expect(link.search).toBe("");
    const fragment = new URLSearchParams(link.hash.slice(1));
    const token = fragment.get("token") ?? "";
    expect(tokens.redeem(token)).toEqual({
      ok: true,
      email: "user@proton.me",
    });
  });

  test("the mail is in the visitor's language: the cookie first, then Accept-Language", async () => {
    const { deps, mails } = harness();
    await handleSignInLinkRequest(
      post({ email: "a@example.com" }, { "accept-language": "es-ES,es;q=0.9" }),
      deps,
    );
    await handleSignInLinkRequest(
      post(
        { email: "b@example.com" },
        { "accept-language": "es-ES", cookie: `${LANGUAGE_COOKIE}=ca` },
      ),
      deps,
    );
    expect(mails.map((m) => m.language)).toEqual(["es", "ca"]);
  });
});

describe("the product a link signs in to", () => {
  // The enterprise sign-in page asks for a link that returns to /enterprise.
  // The product rides in the fragment beside the token, which it does not
  // change: it only picks a path from a fixed table, so any other value is
  // Hosted.
  async function linkFor(body: Record<string, unknown>) {
    const { deps, mails, tokens } = harness();
    const response = await handleSignInLinkRequest(
      post({ email: "it@acme.example", ...body }),
      deps,
    );
    expect(response.status).toBe(200);
    expect(mails).toHaveLength(1);
    const [mail] = mails;
    const link = new URL(mail.link);
    expect(link.origin).toBe(ORIGIN);
    expect(link.pathname).toBe("/signin/email");
    expect(link.search).toBe("");
    const fragment = new URLSearchParams(link.hash.slice(1));
    expect(tokens.redeem(fragment.get("token") ?? "")).toEqual({
      ok: true,
      email: "it@acme.example",
    });
    return { fragment, mail };
  }

  test("enterprise: the link and the mail name it", async () => {
    const { fragment, mail } = await linkFor({ product: "enterprise" });
    expect(fragment.get("product")).toBe("enterprise");
    expect(mail.product).toBe("enterprise");
  });

  test.each([
    ["absent", {}],
    ["hosted", { product: "hosted" }],
    ["another case", { product: "Enterprise" }],
    ["a path", { product: "/enterprise" }],
    ["a list", { product: ["enterprise"] }],
    ["a number", { product: 1 }],
  ] as [string, Record<string, unknown>][])(
    "%s: the Hosted link, token alone, and the Hosted mail",
    async (_name, body) => {
      const { fragment, mail } = await linkFor(body);
      expect([...fragment.keys()]).toEqual(["token"]);
      expect(mail.product).toBe("hosted");
    },
  );
});

// The link can open in another browser, so it carries what the visitor brought
// from the Hosted page (task 4a606f6b). The plan and the language are values
// from a fixed list and ride in the query. The visit source is free text from
// whoever posts here, and the mail goes to any address they name: it rides
// encoded, so our mail shows none of their words.
describe("what a Hosted link carries to the signup", () => {
  const PLAN = PLANS[PLANS.length - 1].id;
  const SOURCE = {
    utm_source: "Your-account-is-locked",
    utm_campaign: "launch-week",
    ref_host: "news.example.org",
    landing_path: "/es/hosted",
  };

  async function linkFor(
    body: Record<string, unknown>,
    headers: Record<string, string> = {},
  ) {
    const { deps, mails, tokens } = harness();
    const response = await handleSignInLinkRequest(
      post({ email: "user@example.com", ...body }, headers),
      deps,
    );
    expect(response.status).toBe(200);
    expect(mails).toHaveLength(1);
    const link = new URL(mails[0].link);
    expect([link.origin, link.pathname]).toEqual([ORIGIN, "/signin/email"]);
    const fragment = new URLSearchParams(link.hash.slice(1));
    expect(tokens.redeem(fragment.get("token") ?? "")).toEqual({
      ok: true,
      email: "user@example.com",
    });
    return {
      text: mails[0].link,
      query: Object.fromEntries(link.searchParams),
      keys: [...fragment.keys()].sort(),
      source: decodeSignupSource(fragment.get(SIGNUP_SOURCE_FRAGMENT_KEY)),
    };
  }

  test("the plan, the chosen language, and the source with none of its words", async () => {
    const link = await linkFor(
      { plan: PLAN, ...SOURCE },
      { cookie: `${LANGUAGE_COOKIE}=ca` },
    );
    expect(link.query).toEqual({ plan: PLAN, lang: "ca" });
    expect(link.keys).toEqual(["source", "token"]);
    expect(link.source).toEqual({
      utmSource: SOURCE.utm_source,
      utmCampaign: SOURCE.utm_campaign,
      referrerHost: SOURCE.ref_host,
      landingPath: SOURCE.landing_path,
    });
    for (const value of Object.values(SOURCE))
      expect([value, decodeURIComponent(link.text).includes(value)]).toEqual([
        value,
        false,
      ]);
  });

  test.each([
    ["an unknown plan", { plan: "nope" }],
    ["a list of plans", { plan: [PLAN] }],
    ["a path as the plan", { plan: `${PLAN}&callbackUrl=//evil.example` }],
    ["a refused source", { utm_source: "someone@example.com" }],
    ["a source that is no text", { utm_source: ["x"], landing_path: 5 }],
    ["a return address", { callbackUrl: "https://evil.example/" }],
  ] as [string, Record<string, unknown>][])(
    "%s is left out of the link",
    async (_name, body) => {
      const { query, keys } = await linkFor(body);
      expect(query).toEqual({});
      expect(keys).toEqual(["token"]);
    },
  );

  test("a language the browser only prefers is not made a choice", async () => {
    // ?lang= becomes a cookie for a year in the browser that opens the link.
    const { query } = await linkFor(
      { plan: PLAN },
      { "accept-language": "es-ES,es;q=0.9" },
    );
    expect(query).toEqual({ plan: PLAN });
  });

  test("an enterprise link carries none of it", async () => {
    const { query, keys } = await linkFor(
      { product: "enterprise", plan: PLAN, ...SOURCE },
      { cookie: `${LANGUAGE_COOKIE}=ca` },
    );
    expect(query).toEqual({});
    expect(keys).toEqual(["product", "token"]);
  });
});

describe("a request that is refused", () => {
  test("a post from another site, or with no origin, sends nothing", async () => {
    const { deps, mails } = harness();
    const foreign = await handleSignInLinkRequest(
      post({ email: "a@example.com" }, { origin: "https://evil.example.net" }),
      deps,
    );
    const request = post({ email: "a@example.com" });
    request.headers.delete("origin");
    const missing = await handleSignInLinkRequest(request, deps);
    expect([foreign.status, missing.status]).toEqual([403, 403]);
    expect(mails.length).toBe(0);
  });

  test("without a mail key or a signing secret the route is unavailable, sends nothing, and names support in the visitor's language", async () => {
    for (const missing of [{ apiKey: undefined }, { tokens: undefined }]) {
      const { deps, mails } = harness(missing);
      for (const { code } of SUPPORTED_LANGUAGES) {
        const response = await handleSignInLinkRequest(
          post(
            { email: "a@example.com" },
            { cookie: `${LANGUAGE_COOKIE}=${code}` },
          ),
          deps,
        );
        const body = await response.text();
        const label = [Object.keys(missing)[0], code];
        expect([...label, response.status]).toEqual([...label, 503]);
        // The body is the visitor's language, and says where to write.
        expect([...label, body]).toEqual([
          ...label,
          translatorFor(code).t("signIn.emailUnavailable", {
            support: SUPPORT_EMAIL,
          }),
        ]);
        expect([...label, body.includes(SUPPORT_EMAIL)]).toEqual([
          ...label,
          true,
        ]);
      }
      expect(mails.length).toBe(0);
    }
  });

  test("a body that is not one address is a 400 and sends nothing", async () => {
    const { deps, mails } = harness();
    for (const body of [
      { email: "not-an-address" },
      { email: ["a@example.com"] },
      {},
      "not json",
    ]) {
      const response = await handleSignInLinkRequest(post(body), deps);
      expect(response.status).toBe(400);
    }
    expect(mails.length).toBe(0);
  });

  test("one client past its quota is refused, whatever address it asks for", async () => {
    const { deps, mails } = harness({
      ipLimiter: createLimiter({ limit: 2, windowMs: 600_000, maxKeys: 100 }),
    });
    const ip = { "x-forwarded-for": "203.0.113.7" };
    const statuses: number[] = [];
    for (const email of ["a@example.com", "b@example.com", "c@example.com"]) {
      statuses.push(
        (await handleSignInLinkRequest(post({ email }, ip), deps)).status,
      );
    }
    expect(statuses).toEqual([200, 200, 429]);
    expect(mails.map((m) => m.to)).toEqual(["a@example.com", "b@example.com"]);
    // Another client is not affected.
    const other = await handleSignInLinkRequest(
      post({ email: "c@example.com" }),
      deps,
    );
    expect(other.status).toBe(200);
  });

  test("one address past its quota is refused from every client, however it is written", async () => {
    const { deps, mails } = harness({
      addressLimiter: createLimiter({
        limit: 2,
        windowMs: 600_000,
        maxKeys: 100,
      }),
    });
    const statuses: number[] = [];
    // A fresh client address per request: only the address quota can refuse.
    for (const email of [
      "victim@example.com",
      "Victim@Example.com",
      " VICTIM@example.COM",
    ]) {
      statuses.push(
        (await handleSignInLinkRequest(post({ email }), deps)).status,
      );
    }
    expect(statuses).toEqual([200, 200, 429]);
    expect(mails.length).toBe(2);
    const another = await handleSignInLinkRequest(
      post({ email: "someone@example.com" }),
      deps,
    );
    expect(another.status).toBe(200);
  });

  test("a mail the sender refuses or cannot deliver is a 502", async () => {
    for (const sendMail of [
      async () => ({ ok: false as const, reason: "provider said no" }),
      async () => {
        throw new TypeError("fetch failed");
      },
    ]) {
      const { deps } = harness({ sendMail });
      const response = await handleSignInLinkRequest(
        post({ email: "a@example.com" }),
        deps,
      );
      expect(response.status).toBe(502);
    }
  });
});
