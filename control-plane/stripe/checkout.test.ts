// Checkout: the comped branch and the order a checkout is opened in. The name
// rule is in office-name.test.ts.

import { describe, expect, test } from "bun:test";
import { StripeClient, formEncode, type FetchLike } from "./client.ts";
import {
  CheckoutCreationError,
  checkoutParams,
  verifyFullDiscount,
  openCheckout,
  type FullDiscount,
} from "./checkout.ts";
import { createOwnedCustomer } from "./test-clock.ts";

const TEST_KEY = "sk_test_NOT_A_REAL_KEY_ONLY_A_SHAPE";
const LIVE_SHAPE = "rk_live_NOT_A_REAL_KEY_ONLY_A_SHAPE";

/**
 * The only way to get a FullDiscount is to verify one, so even the params tests go
 * through the real check. That is the property: no test, and no caller, can
 * fabricate the value that unlocks `if_required`.
 */
async function verifiedFullDiscount(): Promise<FullDiscount> {
  const fetchImpl: FetchLike = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      id: "co_full",
      object: "coupon",
      percent_off: 100,
      valid: true,
      livemode: false,
    }),
  });
  const client = new StripeClient({ key: TEST_KEY, mode: "test", fetchImpl });
  const verdict = await verifyFullDiscount(client, "co_full");
  if (!verdict.ok)
    throw new Error(`fixture is not a full discount: ${verdict.reason}`);
  return verdict.discount;
}

const base = {
  accountId: "acct-1",
  email: "buyer@example.com",
  officeName: "acme",
  priceId: "price_1",
  successUrl: "https://cloud.isomux.com/welcome",
  cancelUrl: "https://isomux.com/hosted",
};

describe("the comped path", () => {
  test("every session is a Managed Payments session", () => {
    const encoded = formEncode(checkoutParams(base));
    expect(encoded).toContain("managed_payments%5Benabled%5D=true");
  });

  // Nil, 2026-11-06: one Price per plan, USD with a EUR currency option. Stripe
  // shows EUR to a euro-area buyer and USD to everyone else, so we name no
  // currency. Adaptive Pricing stays at Stripe's setting: managed payments
  // refuses adaptive_pricing[enabled]=false (test mode, 2026-11-06).
  test("Stripe picks the currency from the one price", async () => {
    for (const discount of [undefined, await verifiedFullDiscount()]) {
      const fields = new URLSearchParams(
        formEncode(checkoutParams({ ...base, discount })),
      );
      const comped = discount !== undefined;
      expect([comped, fields.getAll("line_items[0][price]")]).toEqual([
        comped,
        ["price_1"],
      ]);
      expect([
        comped,
        [...fields.keys()].filter((key) =>
          /currency|adaptive_pricing/.test(key),
        ),
      ]).toEqual([comped, []]);
    }
  });

  test("every session requires recorded terms acceptance", () => {
    const encoded = formEncode(checkoutParams(base));
    expect(encoded).toContain(
      "consent_collection%5Bterms_of_service%5D=required",
    );
  });

  test("merchant-of-record parameters stay under Stripe's control", () => {
    const encoded = formEncode(checkoutParams(base));
    // Stripe's update-checkout removal list, checked 2026-08-16. These are the
    // parameters most likely to be added by an ordinary Checkout integration.
    for (const parameter of [
      "automatic_tax",
      "tax_id_collection",
      "invoice_creation",
      "custom_text",
      "customer_update[address]",
      "customer_update[name]",
      "payment_method_types",
      "subscription_data[invoice_settings]",
      "payment_intent_data[statement_descriptor]",
      "payment_intent_data[statement_descriptor_suffix]",
    ]) {
      expect(encoded).not.toContain(encodeURIComponent(parameter));
    }
  });

  test("a VERIFIED full discount means if_required, so Checkout collects no card", async () => {
    const params = checkoutParams({
      ...base,
      discount: await verifiedFullDiscount(),
    });
    expect(params.payment_method_collection).toBe("if_required");
    expect(params["discounts[0][coupon]"]).toBe("co_full");
  });

  test("without a coupon the card is collected, stated explicitly", async () => {
    // NO TRIAL (ruling 1): the only reason a card is not collected is that a 100%
    // discount leaves nothing to charge. Relying on Stripe's default here would
    // make that silent.
    const params = checkoutParams(base);
    expect(params.payment_method_collection).toBe("always");
    expect(params["discounts[0][coupon]"]).toBeUndefined();
  });

  test("our metadata rides on the session AND the subscription", async () => {
    const params = checkoutParams({ ...base, instanceId: "inst-1" });
    const encoded = formEncode(params);
    for (const key of [
      "metadata%5Bisomux_account%5D=acct-1",
      "metadata%5Bisomux_office_name%5D=acme",
      "metadata%5Bisomux_instance%5D=inst-1",
      "subscription_data%5Bmetadata%5D%5Bisomux_account%5D=acct-1",
    ]) {
      expect(encoded).toContain(key);
    }
  });

  test("reinstatement identity and technical expiry ride on Checkout", () => {
    const params = checkoutParams({
      ...base,
      instanceId: "inst-retained",
      reinstatementAttemptId: "reinstate-sub-old",
      expiresAt: 1_800_000_000,
    });
    expect(params.expires_at).toBe(1_800_000_000);
    const encoded = formEncode(params);
    expect(encoded).toContain(
      "metadata%5Bisomux_reinstatement%5D=reinstate-sub-old",
    );
    expect(encoded).toContain(
      "subscription_data%5Bmetadata%5D%5Bisomux_reinstatement%5D=reinstate-sub-old",
    );
  });

  test("a pre-made customer replaces the email, never both", async () => {
    const withCustomer = checkoutParams({ ...base, customerId: "cus_clock" });
    expect(withCustomer.customer).toBe("cus_clock");
    expect(withCustomer.customer_email).toBeUndefined();
    const withoutCustomer = checkoutParams(base);
    expect(withoutCustomer.customer_email).toBe("buyer@example.com");
    expect(withoutCustomer.customer).toBeUndefined();
  });
});

describe("verifying a coupon before trusting it", () => {
  // A coupon ID IS NOT PROOF. The design lets Checkout skip collecting a card only
  // when nothing is owed, and a 50%-off or expired coupon has the same shape as a
  // full one. Everything below is a refusal that used to be a silent yes.
  function couponClient(body: unknown, status = 200) {
    const fetchImpl: FetchLike = async () => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    });
    return new StripeClient({
      key: TEST_KEY,
      mode: "test",
      fetchImpl,
      attempts: 1,
      sleep: async () => {},
    });
  }

  /** A coupon that Stripe answered for and that cannot be used. The signup form
   * shows every one of them at the code field, by this code. */
  const REFUSED = {
    ok: false,
    retryable: false,
    code: "coupon_refused",
  } as const;

  test("a partial discount is refused, and says what it saw", async () => {
    const verdict = await verifyFullDiscount(
      couponClient({
        id: "co_half",
        percent_off: 50,
        valid: true,
        livemode: false,
      }),
      "co_half",
    );
    expect(verdict).toMatchObject(REFUSED);
    if (!verdict.ok) expect(verdict.reason).toContain("50% off");
  });

  test("an amount-off coupon is refused", async () => {
    const verdict = await verifyFullDiscount(
      couponClient({
        id: "co_five",
        percent_off: null,
        amount_off: 500,
        valid: true,
        livemode: false,
      }),
      "co_five",
    );
    expect(verdict).toMatchObject(REFUSED);
    if (!verdict.ok) expect(verdict.reason).toContain("amount-off");
  });

  test("an expired or fully redeemed coupon is refused", async () => {
    const verdict = await verifyFullDiscount(
      couponClient({
        id: "co_old",
        percent_off: 100,
        valid: false,
        livemode: false,
      }),
      "co_old",
    );
    expect(verdict).toMatchObject(REFUSED);
    if (!verdict.ok) expect(verdict.reason).toContain("not valid");
  });

  test("a LIVE-mode coupon is refused outright", async () => {
    const verdict = await verifyFullDiscount(
      couponClient({
        id: "co_live",
        percent_off: 100,
        valid: true,
        livemode: true,
      }),
      "co_live",
    );
    expect(verdict).toMatchObject(REFUSED);
    if (!verdict.ok)
      expect(verdict.reason).toContain("does not match configured test mode");
  });

  test("a malformed coupon is refused rather than read optimistically", async () => {
    for (const body of [
      {},
      { id: "co_x", valid: true, livemode: false },
      { id: "co_y", percent_off: "100", valid: true, livemode: false },
    ]) {
      const verdict = await verifyFullDiscount(couponClient(body), "co_x");
      expect(verdict).toMatchObject(REFUSED);
    }
  });

  test("a missing coupon is refused and not retried", async () => {
    const verdict = await verifyFullDiscount(
      couponClient({ error: { type: "invalid_request_error" } }, 404),
      "co_nope",
    );
    expect(verdict).toMatchObject({
      ...REFUSED,
      reason: "no such coupon",
    });
  });

  test("an unavailable read is RETRYABLE, and no session may be built on it", async () => {
    const verdict = await verifyFullDiscount(
      couponClient({ error: { type: "api_error" } }, 503),
      "co_full",
    );
    expect(verdict).toMatchObject({ ok: false, retryable: true });
    // It says nothing about the coupon, so it must not read as a wrong code.
    expect(verdict).not.toHaveProperty("code");
  });
});

describe("creating the customer we own", () => {
  // Every other Stripe object in this flow is checked for mode and shape; the
  // customer was the arm that was not, and `String(body.id)` on a malformed response
  // produces the customer id "undefined".
  function customerClient(body: unknown, status = 200) {
    const requests: { url: string; body: string }[] = [];
    const fetchImpl: FetchLike = async (url, init) => {
      requests.push({
        url,
        body: typeof init?.body === "string" ? init.body : "",
      });
      return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => body,
      };
    };
    return {
      client: new StripeClient({
        key: TEST_KEY,
        mode: "test",
        fetchImpl,
        attempts: 1,
        sleep: async () => {},
      }),
      requests,
    };
  }

  test("a test-mode customer with an id is accepted, and carries the tag", async () => {
    const { client, requests } = customerClient({
      id: "cus_1",
      livemode: false,
    });
    const out = await createOwnedCustomer(
      client,
      { email: "a@example.com", label: "acme" },
      "k",
    );
    expect(out).toEqual({ ok: true, id: "cus_1" });
    expect(new URL(requests[0].url).pathname).toBe("/v1/customers");
    const sent = new URLSearchParams(requests[0].body);
    expect(sent.get("metadata[isomux_test]")).toBe("slice3");
    expect(sent.get("name")).toBe("cp3-acme");
  });

  test("a missing or non-boolean livemode is refused", async () => {
    for (const body of [{ id: "cus_1" }, { id: "cus_1", livemode: "false" }]) {
      const { client } = customerClient(body);
      const out = await createOwnedCustomer(
        client,
        { email: "a@e.com", label: "x" },
        "k",
      );
      expect(out).toMatchObject({ ok: false, retryable: false });
    }
  });

  test("a missing or non-string id is refused rather than stringified", async () => {
    for (const body of [
      { livemode: false },
      { id: 42, livemode: false },
      { id: "", livemode: false },
    ]) {
      const { client } = customerClient(body);
      const out = await createOwnedCustomer(
        client,
        { email: "a@e.com", label: "x" },
        "k",
      );
      expect(out).toMatchObject({
        ok: false,
        retryable: false,
        reason: "the customer Stripe returned has no id",
      });
    }
  });

  test("an unestablished creation is RETRYABLE, never assumed", async () => {
    const fetchImpl: FetchLike = async () => {
      throw new Error("connection reset");
    };
    const client = new StripeClient({
      key: TEST_KEY,
      mode: "test",
      fetchImpl,
      attempts: 1,
      sleep: async () => {},
    });
    const out = await createOwnedCustomer(
      client,
      { email: "a@e.com", label: "x" },
      "k",
    );
    expect(out).toMatchObject({ ok: false, retryable: true });
  });
});

describe("the order a checkout is opened in", () => {
  /** Answer each request in turn, and record which endpoints were reached. */
  function scriptedClient(
    answers: { status?: number; body: unknown }[],
    mode: "test" | "live" = "test",
  ) {
    const paths: string[] = [];
    let i = 0;
    const fetchImpl: FetchLike = async (url) => {
      paths.push(new URL(url).pathname);
      const answer = answers[Math.min(i, answers.length - 1)];
      i++;
      const status = answer.status ?? 200;
      return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => answer.body,
      };
    };
    return {
      client: new StripeClient({
        key: mode === "live" ? LIVE_SHAPE : TEST_KEY,
        mode,
        fetchImpl,
        attempts: 1,
        sleep: async () => {},
      }),
      paths,
    };
  }

  const opening = {
    accountId: "acct-1",
    email: "buyer@example.com",
    officeName: "acme",
    priceId: "price_1",
    label: "acme",
    successUrl: "https://cloud.isomux.com/welcome",
    cancelUrl: "https://isomux.com/hosted",
    idempotencyKeys: { customer: "kc", session: "ks" },
  };

  test("coupon, then customer, then session", async () => {
    const { client, paths } = scriptedClient([
      {
        body: { id: "co_full", percent_off: 100, valid: true, livemode: false },
      },
      { body: { id: "cus_1", livemode: false } },
      {
        body: {
          id: "cs_1",
          url: "https://checkout.stripe.com/c/pay/x",
          payment_method_collection: "if_required",
          livemode: false,
          expires_at: 1_800_000_000,
        },
      },
    ]);
    const out = await openCheckout(client, { ...opening, couponId: "co_full" });
    // What Stripe decided about collecting a card is reported, not assumed
    // from what was asked.
    expect(out).toMatchObject({
      ok: true,
      customerId: "cus_1",
      session: {
        id: "cs_1",
        paymentMethodCollection: "if_required",
        livemode: false,
      },
    });
    expect(paths).toEqual([
      "/v1/coupons/co_full",
      "/v1/customers",
      "/v1/checkout/sessions",
    ]);
  });

  test("an explicit live client opens a checkout from live objects", async () => {
    // Each object's mode check compares with the client's mode, not with false.
    const { client, paths } = scriptedClient(
      [
        {
          body: {
            id: "co_live",
            percent_off: 100,
            valid: true,
            livemode: true,
          },
        },
        { body: { id: "cus_live", livemode: true } },
        {
          body: {
            id: "cs_live",
            url: "https://checkout.stripe.com/c/pay/live-shape",
            livemode: true,
            expires_at: 1_800_000_000,
          },
        },
      ],
      "live",
    );
    const out = await openCheckout(client, { ...opening, couponId: "co_live" });
    expect(out).toMatchObject({
      ok: true,
      customerId: "cus_live",
      session: { id: "cs_live", livemode: true },
    });
    expect(paths).toHaveLength(3);
  });

  test("a session that reports live mode is refused before any URL is handed out", async () => {
    const { client } = scriptedClient([
      {
        body: {
          id: "cs_1",
          url: "https://checkout.stripe.com/c/pay/live",
          livemode: true,
          expires_at: 1_800_000_000,
        },
      },
    ]);
    await expect(
      openCheckout(client, { ...opening, customerId: "cus_clock" }),
    ).rejects.toThrow(/does not match configured test mode/);
  });

  test("a failed session create says whether it may have reached Stripe", async () => {
    for (const [status, ambiguous] of [
      [503, true],
      [400, false],
    ] as const) {
      const { client } = scriptedClient([
        { status, body: { error: { message: "injected" } } },
      ]);
      await expect(
        openCheckout(client, { ...opening, customerId: "cus_clock" }),
      ).rejects.toMatchObject({
        ambiguous,
      } satisfies Partial<CheckoutCreationError>);
    }
  });

  test("a REFUSED CUSTOMER creates no session", async () => {
    const { client, paths } = scriptedClient([
      { body: { id: "cus_live", livemode: true } },
    ]);
    const out = await openCheckout(client, opening);
    expect(out).toMatchObject({ ok: false, retryable: false });
    expect(out).not.toHaveProperty("code");
    expect(paths).toEqual(["/v1/customers"]);
  });

  test("a REFUSED COUPON creates no customer and no session", async () => {
    // The read-only check comes first for exactly this reason: a refusal here has
    // created nothing at all.
    const { client, paths } = scriptedClient([
      {
        body: { id: "co_half", percent_off: 50, valid: true, livemode: false },
      },
    ]);
    const out = await openCheckout(client, { ...opening, couponId: "co_half" });
    expect(out).toMatchObject({
      ok: false,
      retryable: false,
      code: "coupon_refused",
      // The command line tool prints this.
      reason: expect.stringMatching(/^--coupon co_half .*50% off/),
    });
    expect(paths).toEqual(["/v1/coupons/co_half"]);
  });

  test("a coupon Stripe cannot read now is no coupon refusal, and creates nothing", async () => {
    const { client, paths } = scriptedClient([
      { status: 403, body: { error: { message: "injected" } } },
    ]);
    const out = await openCheckout(client, { ...opening, couponId: "co_x" });
    expect(out).toMatchObject({ ok: false, retryable: true });
    expect(out).not.toHaveProperty("code");
    expect(paths).toEqual(["/v1/coupons/co_x"]);
  });

  test("a bad office name reaches Stripe not at all", async () => {
    const { client, paths } = scriptedClient([{ body: {} }]);
    const out = await openCheckout(client, { ...opening, officeName: "www" });
    expect(out).toMatchObject({ ok: false, retryable: false });
    expect(paths).toEqual([]);
  });

  test("a caller's own customer is used as-is, with no customer created", async () => {
    const { client, paths } = scriptedClient([
      {
        body: {
          id: "cs_1",
          payment_method_collection: "always",
          livemode: false,
          expires_at: 1_800_000_000,
        },
      },
    ]);
    const out = await openCheckout(client, {
      ...opening,
      customerId: "cus_clock",
    });
    expect(out.ok).toBe(true);
    expect(paths).toEqual(["/v1/checkout/sessions"]);
  });
});
