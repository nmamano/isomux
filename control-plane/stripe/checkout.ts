// Creating a Checkout session, and the two validations the design puts at that
// boundary.
//
// Checkout is the only place a customer's chosen office name arrives, and the
// design refuses a name that is not a DNS label or that shadows a hostname we
// serve centrally. Both are pure syntax rules, in ../office-name.ts.
//
// Cross-account UNIQUENESS is deliberately not here: it needs a durable
// reservation taken at signup, and signup is slice 4's web app. Nothing in this
// file, and nothing in the metadata it writes, makes a name unique - a second
// account can pass the same name and both sessions will be created. Slice 4 owns
// the reservation.
//
// This file writes NOTHING to the store. A Checkout session is a Stripe object and
// a redirect; the subscription row appears when a webhook reconciles a fetched
// subscription, never from a session or a success_url.

import type { FormValue, StripeClient } from "./client.ts";
import type { StripeObjectReader } from "./reader.ts";
import { validateOfficeName } from "../office-name.ts";
import { createOwnedCustomer } from "./test-clock.ts";
import {
  META_ACCOUNT,
  META_EMAIL,
  META_INSTANCE,
  META_REINSTATEMENT,
  META_OFFICE_NAME,
} from "./metadata.ts";

// --------------------------------------------------------- verified discounts

declare const fullDiscountBrand: unique symbol;

/**
 * A coupon PROVEN to be a live 100%-off discount in test mode.
 *
 * The brand is the point: `checkoutParams` asks for this type, and the only way to
 * obtain one is `verifyFullDiscount`, which fetches the coupon and checks it. A
 * coupon ID STRING IS NOT PROOF - a 50%-off or expired coupon carries the same
 * shape - and the design only permits Checkout to skip collecting a card when
 * nothing is owed. Before this type existed, any `--coupon` argument turned
 * `payment_method_collection` into `if_required` and a partially discounted signup
 * would have gone through with no payment method at all.
 */
export interface FullDiscount {
  readonly couponId: string;
  readonly [fullDiscountBrand]: true;
}

export type DiscountVerdict =
  | { ok: true; discount: FullDiscount }
  /** Stripe answered, and this is no live full discount. Retrying changes
   * nothing. The code lets the web app word it for the customer. */
  | { ok: false; retryable: false; code: "coupon_refused"; reason: string }
  /** We could not establish what the coupon is. NO session may be created. */
  | { ok: false; retryable: true; reason: string };

/**
 * Fetch a coupon and decide whether it is a full discount.
 *
 * Every refusal is explicit, including the ones that look like edge cases: an
 * amount-off coupon has no percentage, an expired or exhausted coupon reports
 * `valid: false`, and a coupon that reports live mode means this code is talking to
 * the wrong account.
 */
export async function verifyFullDiscount(
  client: StripeClient,
  couponId: string,
): Promise<DiscountVerdict> {
  const res = await client.get(`/v1/coupons/${encodeURIComponent(couponId)}`);
  if (res.kind === "ambiguous") {
    return {
      ok: false,
      retryable: true,
      reason: `could not read the coupon: ${res.reason}`,
    };
  }
  if (res.kind === "rejected") {
    return res.status === 404
      ? {
          ok: false,
          retryable: false,
          code: "coupon_refused",
          reason: "no such coupon",
        }
      : { ok: false, retryable: true, reason: res.reason };
  }
  const coupon = res.body;
  if (coupon.livemode !== (client.mode === "live")) {
    return {
      ok: false,
      retryable: false,
      code: "coupon_refused",
      reason: `the coupon does not match configured ${client.mode} mode`,
    };
  }
  if (coupon.valid !== true) {
    return {
      ok: false,
      retryable: false,
      code: "coupon_refused",
      reason: "the coupon is not valid (expired, or fully redeemed)",
    };
  }
  if (typeof coupon.percent_off !== "number" || coupon.percent_off !== 100) {
    const seen =
      typeof coupon.percent_off === "number"
        ? `${coupon.percent_off}% off`
        : typeof coupon.amount_off === "number"
          ? "an amount-off coupon"
          : "no percentage";
    return {
      ok: false,
      retryable: false,
      code: "coupon_refused",
      reason:
        `this is ${seen}, not a 100% discount, so Checkout must still collect a ` +
        `card; pass it as an ordinary discount or use a full-discount coupon`,
    };
  }
  // The brand is TYPE-ONLY - `declare const` has no runtime value - so the cast is
  // how the verified value is minted. Nothing ever reads the brand; it exists to
  // make this function the only place a FullDiscount can come from.
  return { ok: true, discount: { couponId } as unknown as FullDiscount };
}

export interface CheckoutArgs {
  accountId: string;
  email: string;
  officeName: string;
  priceId: string;
  successUrl: string;
  cancelUrl: string;
  /** A VERIFIED full discount. Its presence is what makes this the comped path,
   * and its type is what stops an unverified coupon id getting here. */
  discount?: FullDiscount;
  /** An existing Stripe customer - how a test-clock customer reaches Checkout.
   * Mutually exclusive with letting Checkout collect the email. */
  customerId?: string;
  /** Pre-linked instance, when the caller already has one. Slice 4 sets this from
   * the provisioning flow. */
  instanceId?: string;
  reinstatementAttemptId?: string;
  /** Seconds since epoch. Stripe's technical session expiry, not retention. */
  expiresAt?: number;
}

// NO `locale` PARAMETER, and that is a decision rather than an omission. The
// storefront speaks three languages, but the session's idempotency key is
// derived from stored state alone (checkoutKeysFor, reinstatementSessionKey),
// so every replay of one generation must send a byte-identical body - and a
// locale read from the request is the one input a language switch could change
// between a lost response and its retry, which Stripe refuses. Checkout follows
// the customer's own browser instead. (PM ruling, 2026-09-06. The fix, if the
// hosted page should ever follow our switch, is a locale stored with the
// generation.)

// NO `currency` AND NO `adaptive_pricing` PARAMETER (tasks 8d87eb96, d833bd68).
// Each plan sells through one USD-only Price. Adaptive Pricing cannot be
// switched off here: managed payments always enables it, and Stripe refuses
// adaptive_pricing[enabled]=false (test mode, 2026-11-06), so a buyer outside
// the US may see a converted local amount. The subscription stays in USD. What
// a customer pays in is read back from the subscription (shapes.ts), never
// from this session: subscriptions made on the old euro Prices pay EUR.

export interface CheckoutSessionCreated {
  id: string;
  url: string | null;
  /** Echoed back so the caller can RECORD what Stripe decided, rather than assume
   * that asking for `if_required` was honoured. */
  paymentMethodCollection: string | null;
  livemode: boolean;
  /** Milliseconds. Persisted before the URL is returned to the customer. */
  expiresAt: number;
}

/** Preserves whether a failed create might have reached Stripe. */
export class CheckoutCreationError extends Error {
  constructor(
    message: string,
    readonly ambiguous: boolean,
  ) {
    super(message);
  }
}

/**
 * Build the parameters for a Checkout session.
 *
 * Separated from the call so the shape is testable without a client, and so the
 * one interesting branch - the comped path - is a value rather than a mock
 * expectation.
 */
export function checkoutParams(args: CheckoutArgs): Record<string, FormValue> {
  const metadata: Record<string, FormValue> = {
    [META_ACCOUNT]: args.accountId,
    [META_EMAIL]: args.email,
    [META_OFFICE_NAME]: args.officeName,
    ...(args.instanceId ? { [META_INSTANCE]: args.instanceId } : {}),
    ...(args.reinstatementAttemptId
      ? { [META_REINSTATEMENT]: args.reinstatementAttemptId }
      : {}),
  };
  return {
    mode: "subscription",
    "managed_payments[enabled]": true,
    "line_items[0][price]": args.priceId,
    "line_items[0][quantity]": 1,
    success_url: args.successUrl,
    cancel_url: args.cancelUrl,
    consent_collection: { terms_of_service: "required" },
    ...(args.expiresAt ? { expires_at: args.expiresAt } : {}),
    // NO TRIAL (ruling 1): the card is charged at checkout. The only reason a
    // card is not collected is that a 100% discount leaves nothing to charge.
    // `if_required` ONLY behind a verified full discount: nothing is owed, so
    // Checkout has nothing to collect a card for. Anything less than 100% off still
    // charges today and still needs one.
    payment_method_collection: args.discount ? "if_required" : "always",
    ...(args.discount
      ? { "discounts[0][coupon]": args.discount.couponId }
      : {}),
    ...(args.customerId
      ? { customer: args.customerId }
      : { customer_email: args.email }),
    metadata,
    // Mirrored onto the subscription so `customer.subscription.*` events carry
    // the linkage too. An update that arrives before the session's own event must
    // still be able to establish the row.
    subscription_data: { metadata },
  };
}

/** Called by `openCheckout`, which has already validated the office name. */
async function createCheckoutSession(
  client: StripeClient,
  args: CheckoutArgs,
  idempotencyKey: string,
): Promise<CheckoutSessionCreated> {
  const res = await client.post(
    "/v1/checkout/sessions",
    checkoutParams(args),
    idempotencyKey,
  );
  if (res.kind !== "ok") {
    throw new CheckoutCreationError(
      `could not create a Checkout session: ${res.reason}`,
      res.kind === "ambiguous",
    );
  }
  const body = res.body;
  const livemode = body.livemode;
  if (livemode !== (client.mode === "live")) {
    // Defence in depth behind the key check.
    throw new Error(
      `the Checkout session does not match configured ${client.mode} mode; ` +
        "stopping before any URL is handed to anyone",
    );
  }
  if (typeof body.expires_at !== "number") {
    throw new Error("the Checkout session has no expiry");
  }
  return {
    id: String(body.id),
    url: typeof body.url === "string" ? body.url : null,
    paymentMethodCollection:
      typeof body.payment_method_collection === "string"
        ? body.payment_method_collection
        : null,
    livemode,
    expiresAt: body.expires_at * 1000,
  };
}

// ------------------------------------------------------- opening a checkout

/** How a refused coupon reads to an operator: in the CLI and in the web app's
 * log. A customer reads the words of its code. */
export function couponRefusalReason(couponId: string, reason: string): string {
  return `--coupon ${couponId} cannot be used as a full discount: ${reason}`;
}

export interface OpenCheckoutArgs extends Omit<
  CheckoutArgs,
  "discount" | "customerId"
> {
  /** An unverified coupon id, as a human typed it. Verified here or refused. */
  couponId?: string;
  /** A customer the caller already owns - a test-clock one, say. When absent, one
   * is created and TAGGED so cleanup can find it later. */
  customerId?: string;
  /** Names the created customer `cp3-<label>`. */
  label: string;
  idempotencyKeys: { customer: string; session: string };
}

export type OpenCheckoutResult =
  | { ok: true; session: CheckoutSessionCreated; customerId: string }
  | {
      ok: false;
      retryable: boolean;
      /** Set when the coupon is what was refused. */
      code?: "coupon_refused";
      reason: string;
    };

/**
 * The whole sequence, in the one order that leaves nothing behind:
 *
 *   1. VERIFY the coupon, if one was named. Read-only, so a refusal here has
 *      created nothing at all.
 *   2. CREATE the customer, tagged, and check what came back.
 *   3. CREATE the session.
 *
 * It lives here rather than in the CLI because the property worth testing is what
 * does NOT happen: a refused coupon must leave no customer, and a refused customer
 * must leave no session. That cannot be asserted about code that only exists inside
 * a command.
 */
export async function openCheckout(
  client: StripeClient,
  args: OpenCheckoutArgs,
): Promise<OpenCheckoutResult> {
  const verdict = validateOfficeName(args.officeName);
  if (!verdict.ok)
    return { ok: false, retryable: false, reason: verdict.reason };

  let discount: FullDiscount | undefined;
  if (args.couponId) {
    const coupon = await verifyFullDiscount(client, args.couponId);
    if (!coupon.ok) {
      return {
        ok: false,
        retryable: coupon.retryable,
        ...(coupon.retryable ? {} : { code: coupon.code }),
        reason: couponRefusalReason(args.couponId, coupon.reason),
      };
    }
    discount = coupon.discount;
  }

  let customerId = args.customerId;
  if (!customerId) {
    const created = await createOwnedCustomer(
      client,
      { email: args.email, label: args.label },
      args.idempotencyKeys.customer,
    );
    if (!created.ok) {
      return {
        ok: false,
        retryable: created.retryable,
        reason: created.reason,
      };
    }
    customerId = created.id;
  }

  const session = await createCheckoutSession(
    client,
    { ...args, discount, customerId },
    args.idempotencyKeys.session,
  );
  return { ok: true, session, customerId };
}

// -------------------------------------------------------- ending a checkout

export type CheckoutEnd =
  /** Expired, or Stripe has no such session: nobody can pay it. */
  | { kind: "over" }
  /** Completed before we could end it. */
  | { kind: "complete" }
  /** No proof that it is closed. The caller must change nothing. */
  | { kind: "unknown"; reason: string };

/**
 * End an open Checkout session, so that nobody can pay it.
 *
 * The verdict comes only from a read made AFTER the expire request: Stripe
 * refuses to expire a session that is complete or already expired, and an
 * ambiguous answer may have landed. The idempotency key is new for each call,
 * because Stripe replays a saved 500 for the same key, and ending a session
 * twice is harmless.
 */
export async function endCheckoutSession(
  client: StripeClient,
  reader: StripeObjectReader,
  sessionId: string,
): Promise<CheckoutEnd> {
  const ended = await client.post(
    `/v1/checkout/sessions/${encodeURIComponent(sessionId)}/expire`,
    {},
    `cp4-end-${sessionId}-${crypto.randomUUID()}`,
  );
  const read = await reader.getCheckoutSession(sessionId);
  if (read.kind === "absent") return { kind: "over" };
  if (read.kind === "unavailable")
    return {
      kind: "unknown",
      reason: `could not read the Checkout session after ending it: ${read.reason}`,
    };
  const { status } = read.object;
  if (status === "expired") return { kind: "over" };
  if (status === "complete") return { kind: "complete" };
  return {
    kind: "unknown",
    reason:
      `the Checkout session is still ${status ?? "unreadable"} after ending it` +
      (ended.kind === "ok" ? "" : `: ${ended.reason}`),
  };
}
