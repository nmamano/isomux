// POST /api/signin/email: mail a sign-in link to an address.
//
// Every dependency is passed in, so the route's rules are testable without a
// mailer: app/api/signin/email/route.ts wires the real ones. The answer is the
// same for an address with an account and one without, because every address
// gets a link and the first sign-in makes the account.

import { translatorFor } from "./i18n/translate";
import type { SupportedLanguageCode } from "./i18n/languages";
import {
  createLimiter,
  languageCookieOf,
  languageOf,
  limitRequest,
  tooManyRequests,
  type Limiter,
} from "./rate-limit.server";
import { checkTrustedOrigin, plans } from "./services.server";
import { normalizeEmail, type SignInTokens } from "./signin-link.server";
import type { SendResult } from "./signin-mail.server";
import { SUPPORT_EMAIL } from "./support-email";
import { signInProductOf, type SignInProduct } from "./signin-product";
import { checkedPlan, signupStartQuery } from "./signup-start";
import {
  SIGNUP_SOURCE_FRAGMENT_KEY,
  encodeSignupSource,
  parseSignupSource,
} from "./signup-source";

export interface SignInLinkDeps {
  /** AUTH_RESEND_KEY; absent means the route answers 503. */
  apiKey: string | undefined;
  /** Null without AUTH_SECRET, which also makes the route answer 503. */
  tokens: SignInTokens | null;
  ipLimiter: Limiter;
  addressLimiter: Limiter;
  sendMail: (
    mail: {
      to: string;
      link: string;
      language: SupportedLanguageCode;
      product: SignInProduct;
    },
    deps: { apiKey: string },
  ) => Promise<SendResult>;
  now?: () => number;
}

const TEN_MINUTES = 10 * 60 * 1000;

/** Link requests per client address. */
export const linkIpLimiter = createLimiter({
  limit: 10,
  windowMs: TEN_MINUTES,
  maxKeys: 10_000,
});

/** Links per recipient, from every client together: one inbox cannot be
 * flooded from many networks. */
export const linkAddressLimiter = createLimiter({
  limit: 3,
  windowMs: TEN_MINUTES,
  maxKeys: 10_000,
});

export async function handleSignInLinkRequest(
  request: Request,
  deps: SignInLinkDeps,
): Promise<Response> {
  // Before anything is read: this route sends mail for whoever posts to it, so
  // a post from another site is a mail-bomb by proxy.
  const trusted = await checkTrustedOrigin(request.headers.get("origin"));
  if (!trusted.ok) return new Response(trusted.reason, { status: 403 });
  const language = languageOf(request.headers);
  const { t } = translatorFor(language);
  const text = (body: string, status: number) =>
    new Response(body, {
      status,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  const { apiKey, tokens } = deps;
  if (!apiKey || !tokens)
    return text(t("signIn.emailUnavailable", { support: SUPPORT_EMAIL }), 503);
  const now = deps.now?.() ?? Date.now();
  const limited = limitRequest(deps.ipLimiter, request, now);
  if (limited) return limited;

  const body: unknown = await request.json().catch(() => null);
  const fields =
    typeof body === "object" && body !== null
      ? (body as Record<string, unknown>)
      : {};
  const email = normalizeEmail(fields.email ?? null);
  // The enterprise sign-in page asks for a link that returns to /enterprise.
  const product = signInProductOf(fields.product);
  if (!email) return text(t("signIn.emailInvalid"), 400);
  const perAddress = deps.addressLimiter.take(email, now);
  if (!perAddress.allowed) {
    return tooManyRequests(request, perAddress.retryAfterSeconds);
  }

  const token = tokens.create(email, now);
  // The token rides in the fragment: a query would reach the proxy log, the
  // server log and a Referer, and a fragment reaches none of them.
  const fragment = new URLSearchParams({ token });
  let query = "";
  if (product !== "hosted") fragment.set("product", product);
  else {
    // The link can open in another browser, so it carries what the visitor
    // brought to the signup. The plan and the language are from fixed lists.
    // The source is free text from whoever posts here, and the mail goes to any
    // address they name: encoded, our mail shows none of their words.
    const text = (name: string) => {
      const value = fields[name];
      return typeof value === "string" ? value : null;
    };
    query = signupStartQuery({
      plan: checkedPlan(await plans(), fields.plan),
      // Only a chosen language: the link makes it a choice in the browser that
      // opens it.
      language: languageCookieOf(request.headers),
    });
    const source = encodeSignupSource(parseSignupSource(text));
    if (source) fragment.set(SIGNUP_SOURCE_FRAGMENT_KEY, source);
  }
  const link = `${trusted.origin}/signin/email${query}#${fragment}`;
  const sent = await deps
    .sendMail({ to: email, link, language, product }, { apiKey })
    .catch((): SendResult => ({ ok: false, reason: "the sender threw" }));
  if (!sent.ok) return text(t("signIn.emailFailed"), 502);
  return new Response(null, { status: 200 });
}
