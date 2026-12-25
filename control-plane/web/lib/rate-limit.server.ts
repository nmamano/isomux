// Per-IP limits on the storefront's abuse-prone routes: sign-in (start and
// callback share one quota) and checkout start (POST /api/signup).
//
// THE KEY IS THE X-Forwarded-For VALUE, WHOLE. The reverse proxy in front
// (control-plane/deploy/vps/hosted.caddy.example) replaces that header with the
// client address it resolved itself, and the storefront port is reachable only
// through it. That is the security boundary: keying on the whole string does not
// repair a proxy that passes a client-sent header through, and neither would
// picking one entry of a list. A missing or blank header shares one bucket
// rather than bypassing the limit.
//
// The counters live in this process's memory. The storefront runs as one
// process, so a restart or a redeploy starts every window afresh; for a limit
// whose job is to stop floods and scripted sign-in or checkout loops, that is
// acceptable. Expiry is lazy: there is no timer.

import { translatorFor } from "./i18n/translate";
import { RATE_LIMITED_SIGNIN_URL } from "./rate-limit-marker";
import {
  LANGUAGE_COOKIE,
  languageFromAcceptLanguage,
  languageFromCookie,
  type SupportedLanguageCode,
} from "./i18n/languages";

export interface LimiterOptions {
  /** Requests allowed per key within one window. */
  limit: number;
  /** Window length in milliseconds. */
  windowMs: number;
  /** Most keys tracked at once. */
  maxKeys: number;
}

export type LimitDecision =
  { allowed: true } | { allowed: false; retryAfterSeconds: number };

export interface Limiter {
  take: (key: string, now?: number) => LimitDecision;
  /** Whether `key` has used up its window, without counting a request. */
  over: (key: string, now?: number) => boolean;
}

/**
 * A fixed window per key. A window starts at a key's first request and covers
 * `windowMs`; a request at exactly `windowStart + windowMs` opens a new one.
 *
 * Bounded: at `maxKeys`, expired entries go first, and if every entry is still
 * live the oldest-inserted ones go. A flood of distinct addresses can therefore
 * forgive some earlier callers, but never grow the map.
 */
export function createLimiter({
  limit,
  windowMs,
  maxKeys,
}: LimiterOptions): Limiter {
  // Insertion order is what makes oldest-first eviction cheap.
  const windows = new Map<string, { count: number; start: number }>();

  return {
    over(key, now = Date.now()) {
      const current = windows.get(key);
      return (
        current !== undefined &&
        now - current.start < windowMs &&
        current.count >= limit
      );
    },
    take(key, now = Date.now()) {
      const current = windows.get(key);
      if (current && now - current.start < windowMs) {
        if (current.count >= limit) {
          return {
            allowed: false,
            retryAfterSeconds: Math.max(
              1,
              Math.ceil((current.start + windowMs - now) / 1000),
            ),
          };
        }
        current.count += 1;
        return { allowed: true };
      }
      windows.delete(key);
      if (windows.size >= maxKeys) {
        for (const [stale, entry] of windows) {
          if (now - entry.start >= windowMs) windows.delete(stale);
        }
        while (windows.size >= maxKeys) {
          const oldest = windows.keys().next();
          if (oldest.done) break;
          windows.delete(oldest.value);
        }
      }
      windows.set(key, { count: 1, start: now });
      return { allowed: true };
    },
  };
}

const TEN_MINUTES = 10 * 60 * 1000;
const MAX_KEYS = 10_000;

/** Sign-in start and callback together: one sign-in costs two requests. */
export const authLimiter = createLimiter({
  limit: 40,
  windowMs: TEN_MINUTES,
  maxKeys: MAX_KEYS,
});

/** POST /api/signup, which opens a Stripe Checkout session. */
export const signupLimiter = createLimiter({
  limit: 10,
  windowMs: TEN_MINUTES,
  maxKeys: MAX_KEYS,
});

/** The critical-issue routes (/api/ops/incidents/...), keyed or signed in.
 * The office reminder polls every 2 minutes; posts are a few an hour. */
export const incidentLimiter = createLimiter({
  limit: 60,
  windowMs: TEN_MINUTES,
  maxKeys: MAX_KEYS,
});

/** The enterprise account writes (/api/enterprise/...): set up, sign, change
 * the seat count, make a new secret. A person makes a few an hour. */
export const enterpriseLimiter = createLimiter({
  limit: 30,
  windowMs: TEN_MINUTES,
  maxKeys: MAX_KEYS,
});

/** POST /api/billing/portal, which opens a Stripe portal session for a Hosted
 * office: the same bound as the enterprise portal. */
export const billingPortalLimiter = createLimiter({
  limit: 30,
  windowMs: TEN_MINUTES,
  maxKeys: MAX_KEYS,
});

/** The seat service (/api/enterprise/v1/seats), per client address. A 429
 * refuses an office's add, and a company's offices may share one address,
 * so it is as wide as the per-secret quota: it only bounds the database load
 * of calls with made-up secrets. */
export const enterpriseSeatIpLimiter = createLimiter({
  limit: 600,
  windowMs: TEN_MINUTES,
  maxKeys: MAX_KEYS,
});

/** The seat service, per secret. Keyed on a hash of the whole bearer, never
 * on the enterprise id in it: an id key would let anyone who knows the id
 * use up a customer's quota and refuse its offices' adds. */
export const enterpriseSeatSecretLimiter = createLimiter({
  limit: 600,
  windowMs: TEN_MINUTES,
  maxKeys: MAX_KEYS,
});

/** The mail relay (/api/mail/v1/send), per client address. Each Hosted box
 * has its own address, and an office sends a few mails an hour: it bounds the
 * database load of calls with made-up keys (task 3be8a01f part 6). */
export const mailRelayIpLimiter = createLimiter({
  limit: 120,
  windowMs: TEN_MINUTES,
  maxKeys: MAX_KEYS,
});

/** The mail relay, per key, keyed on a hash of the whole bearer. A burst
 * bound under the office's daily cap (300, counted in the database). */
export const mailRelayKeyLimiter = createLimiter({
  limit: 60,
  windowMs: TEN_MINUTES,
  maxKeys: MAX_KEYS,
});

/** POST /api/mail-relay-key, per account: a person makes a key now and then. */
export const mailRelayMakeLimiter = createLimiter({
  limit: 30,
  windowMs: TEN_MINUTES,
  maxKeys: MAX_KEYS,
});

/** The Isomux Cloud MCP's OAuth endpoints (/oauth/token, /oauth/revoke) and
 * /mcp, per client address: it bounds the database load of made-up codes and
 * tokens. Every Claude and ChatGPT user calls from those companies'
 * addresses, so /mcp and /oauth/token count only a lookup that failed, and
 * refuse an address over the limit before the lookup; a call that needs no
 * lookup and a valid credential spend nothing. The per-grant and per-account
 * limits below are the real quotas (task 9889a8f9). */
export const appIpLimiter = createLimiter({
  limit: 6000,
  windowMs: TEN_MINUTES,
  maxKeys: MAX_KEYS,
});

/** The consent page (/oauth/authorize), per client address. It fetches the
 * app's client metadata document before anyone signs in; the person who
 * connects an app opens it from their own browser, a few times. */
export const appAuthorizePageLimiter = createLimiter({
  limit: 60,
  windowMs: TEN_MINUTES,
  maxKeys: MAX_KEYS,
});

/** The consent post, per signed-in account: a person allows an app now and
 * then. */
export const appConsentLimiter = createLimiter({
  limit: 30,
  windowMs: TEN_MINUTES,
  maxKeys: MAX_KEYS,
});

/** /mcp tool calls per grant: one app's burst. */
export const appGrantLimiter = createLimiter({
  limit: 120,
  windowMs: 60 * 1000,
  maxKeys: MAX_KEYS,
});

/** /mcp tool calls per account, over all its apps. */
export const appAccountLimiter = createLimiter({
  limit: 600,
  windowMs: TEN_MINUTES,
  maxKeys: MAX_KEYS,
});

export const UNKNOWN_CLIENT = "unknown";

export function clientKey(headers: Headers): string {
  const address = headers.get("x-forwarded-for")?.trim() ?? "";
  return address.length > 0 ? address : UNKNOWN_CLIENT;
}

/** The language the visitor chose with the switch or a link, or null. */
export function languageCookieOf(
  headers: Headers,
): SupportedLanguageCode | null {
  const cookie = headers.get("cookie") ?? "";
  for (const part of cookie.split(";")) {
    const [name, ...value] = part.trim().split("=");
    if (name === LANGUAGE_COOKIE) {
      const chosen = languageFromCookie(value.join("="));
      if (chosen) return chosen;
    }
  }
  return null;
}

// The same precedence as languageForRequest (cookie, then Accept-Language),
// read from the request itself so this file needs no request scope.
export function languageOf(headers: Headers): SupportedLanguageCode {
  return (
    languageCookieOf(headers) ??
    languageFromAcceptLanguage(headers.get("accept-language"))
  );
}

/**
 * The 429. A sign-in start comes from next-auth's client `signIn()`, which
 * reads the body as JSON and navigates to its `url` without looking at the
 * status (it marks itself with X-Auth-Return-Redirect): that request gets the
 * fixed sign-in URL, where the page shows the sentence. Every other request gets
 * the sentence as text, which the signup form shows as delivered.
 */
export function tooManyRequests(
  request: Request,
  retryAfterSeconds: number,
): Response {
  const headers = { "retry-after": String(retryAfterSeconds) };
  if (request.headers.has("x-auth-return-redirect")) {
    return Response.json(
      { url: RATE_LIMITED_SIGNIN_URL },
      { status: 429, headers },
    );
  }
  const { t } = translatorFor(languageOf(request.headers));
  return new Response(t("errors.rateLimited"), {
    status: 429,
    headers: { ...headers, "content-type": "text/plain; charset=utf-8" },
  });
}

/** A refusal for this request, or null when it may go on. */
export function limitRequest(
  limiter: Limiter,
  request: Request,
  now?: number,
): Response | null {
  const decision = limiter.take(clientKey(request.headers), now);
  return decision.allowed
    ? null
    : tooManyRequests(request, decision.retryAfterSeconds);
}

/** A refusal when the request's address has used up `limiter`, or null; it
 * counts nothing. For the routes that count only failed lookups. */
export function refuseIfOver(
  limiter: Limiter,
  request: Request,
  now?: number,
): Response | null {
  const key = clientKey(request.headers);
  if (!limiter.over(key, now)) return null;
  // Over the limit, take counts nothing and says when the window ends.
  const decision = limiter.take(key, now);
  return tooManyRequests(
    request,
    decision.allowed ? 1 : decision.retryAfterSeconds,
  );
}

/** Count one failed lookup against the request's address. */
export function spendFailure(limiter: Limiter, request: Request): void {
  limiter.take(clientKey(request.headers));
}

const COUNTED_AUTH_ACTIONS = ["signin", "callback"];

/** True for /api/auth/signin/<provider> and /api/auth/callback/<provider>.
 * csrf, session, providers and the rest do not count. */
export function isCountedAuthPath(pathname: string): boolean {
  const [api, auth, action, provider] = pathname.split("/").filter(Boolean);
  return (
    api === "api" &&
    auth === "auth" &&
    COUNTED_AUTH_ACTIONS.includes(action ?? "") &&
    !!provider
  );
}

/** Auth.js's route handler, with the sign-in quota in front of it. */
export function withAuthLimit<Args extends [Request, ...unknown[]]>(
  handler: (...args: Args) => Promise<Response>,
  limiter: Limiter = authLimiter,
): (...args: Args) => Promise<Response> {
  return async (...args) => {
    const [request] = args;
    if (isCountedAuthPath(new URL(request.url).pathname)) {
      const refusal = limitRequest(limiter, request);
      if (refusal) return refusal;
    }
    return handler(...args);
  };
}
