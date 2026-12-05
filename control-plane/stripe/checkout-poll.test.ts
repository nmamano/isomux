import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { Store } from "../store.ts";
import { PROVISIONER_GRANTS, type TableGrant } from "../roles.ts";
import {
  freshDsn,
  openTestStore,
  openTestStoreOn,
  PG_TEST_HOOK_TIMEOUT_MS,
  releaseTestStores,
  TARGET_IS_LOCAL,
} from "../testing/pg.ts";
import {
  dropLeastPrivilegedRoles,
  leastPrivilegedDsn,
} from "../testing/least-privilege.ts";
import {
  advanceExpiredOrdinaryCheckout,
  CHECKOUT_POLL_INTERVAL_MS,
  deferOrdinaryCheckoutPoll,
  recordOrdinaryCheckoutSession,
  recordTerminalOrdinarySession,
  reserveOffice,
  reservationByName,
  UNPAID_OPENING_HOLD_MS,
} from "../signup.ts";
import { ensureAccount, getSubscription, listEvents } from "./billing-store.ts";
import { pollPendingCheckouts } from "./checkout-poll.ts";
import type { ReadResult, StripeObjectReader } from "./reader.ts";
import { continueSignup } from "../web/lib/services.server.ts";
import { translatorFor } from "../web/lib/i18n/translate.ts";
import { SUPPORT_EMAIL } from "../web/lib/support-email.ts";
import type {
  InvoiceSnapshot,
  SessionSnapshot,
  SubscriptionSnapshot,
} from "./shapes.ts";
import {
  applyEventAtReadVersion,
  applyPolledCheckoutAtReadVersion,
} from "../testing/stripe-apply.ts";

const NOW = 1_777_000_000_000;
const STORE_SLOT = Symbol.for("isomux.control-plane.web.store");
const realFetch = globalThis.fetch;

async function tempStore(): Promise<Store> {
  return openTestStore(() => NOW);
}

afterEach(async () => {
  delete (globalThis as { [STORE_SLOT]?: unknown })[STORE_SLOT];
  globalThis.fetch = realFetch;
  delete process.env.AUTH_URL;
  delete process.env.CONTROL_PLANE_ENTRY_PRICE_ID;
  delete process.env.CONTROL_PLANE_STRIPE_MODE;
  delete process.env.STRIPE_TEST_SECRET_KEY;
  await releaseTestStores();
}, PG_TEST_HOOK_TIMEOUT_MS);

class FakeReader implements StripeObjectReader {
  sessions = new Map<string, SessionSnapshot>();
  subscriptions = new Map<string, SubscriptionSnapshot>();
  throws = new Set<string>();
  unavailable = new Set<string>();

  async getCheckoutSession(id: string): Promise<ReadResult<SessionSnapshot>> {
    if (this.throws.has(id)) throw new Error(`bad ${id}`);
    if (this.unavailable.has(id)) {
      return { kind: "unavailable", reason: "temporary" };
    }
    const object = this.sessions.get(id);
    return object ? { kind: "ok", object } : { kind: "absent" };
  }

  async getSubscription(id: string): Promise<ReadResult<SubscriptionSnapshot>> {
    const object = this.subscriptions.get(id);
    return object ? { kind: "ok", object } : { kind: "absent" };
  }

  async getInvoice(): Promise<ReadResult<InvoiceSnapshot>> {
    return { kind: "absent" };
  }
}

function session(
  id: string,
  status: string,
  subscriptionId: string | null = null,
  paymentStatus: string | null = null,
): SessionSnapshot {
  return {
    id,
    subscriptionId,
    customerId: "cus_1",
    status,
    paymentStatus,
    paymentMethodCollection: "always",
    url: status === "open" ? `https://checkout.test/${id}` : null,
    expiresAt: NOW + 60_000,
    metadata: {},
    livemode: false,
  };
}

function subscription(
  id: string,
  instanceId: string,
  status = "active",
): SubscriptionSnapshot {
  return {
    id,
    customerId: "cus_1",
    status,
    currentPeriodEnd: NOW + 2_592_000_000,
    cancelAtPeriodEnd: false,
    endedAt: null,
    canceledAt: null,
    cancellationReason: null,
    discount: null,
    latestInvoiceId: null,
    metadata: {
      isomux_account: "acct-1",
      isomux_email: "a@example.com",
      isomux_instance: instanceId,
    },
    livemode: false,
  };
}

/** A reservation with a recorded session, due for the poll. One account holds
 * one live unpaid reservation, so a second office needs its own account. */
async function pending(
  store: Store,
  officeName: string,
  sessionId: string,
  accountId = "acct-1",
  email = "a@example.com",
) {
  await store.tx(() => ensureAccount(store, { id: accountId, email }));
  const made = await reserveOffice(
    store,
    { accountId, officeName, plan: "office" },
    { newId: () => officeName, now: () => NOW },
  );
  if (!made.ok) throw new Error(made.reason);
  expect(
    await recordOrdinaryCheckoutSession(store, made.reservation, {
      id: sessionId,
      expiresAt: NOW + 60_000,
    }),
  ).toBe(true);
  await store.sqlRun(
    "update name_reservations set checkout_next_check_at=$1 where id=$2",
    [NOW, made.reservation.id],
  );
  return made.reservation;
}

describe("pending ordinary Checkout polling", () => {
  test("an open session stays pending and is deferred", async () => {
    const store = await tempStore();
    const reservation = await pending(store, "alpha", "cs_open");
    const reader = new FakeReader();
    reader.sessions.set("cs_open", session("cs_open", "open"));

    expect(await pollPendingCheckouts(store, reader, NOW)).toMatchObject({
      examined: 1,
      open: 1,
      expired: 0,
      reconciled: 0,
    });
    expect(await reservationByName(store, "alpha")).toMatchObject({
      checkout_state: "pending",
      checkout_session_id: "cs_open",
    });
    expect(
      (await reservationByName(store, "alpha"))!.checkout_next_check_at,
    ).toBeGreaterThan(NOW);
    expect(await store.openReasons(reservation.instance_id)).toEqual([]);
  });

  test("a fetched expired session becomes terminal without attention", async () => {
    const store = await tempStore();
    const reservation = await pending(store, "bravo", "cs_expired");
    const reader = new FakeReader();
    reader.sessions.set("cs_expired", session("cs_expired", "expired"));

    expect(
      await advanceExpiredOrdinaryCheckout(store, reservation.id),
    ).toBeNull();

    expect(await pollPendingCheckouts(store, reader, NOW)).toMatchObject({
      expired: 1,
      failed: 0,
    });
    expect(await reservationByName(store, "bravo")).toMatchObject({
      checkout_state: "expired",
      checkout_next_check_at: null,
    });
    expect(await store.openReasons(reservation.instance_id)).toEqual([]);
    const next = await advanceExpiredOrdinaryCheckout(store, reservation.id);
    expect(next).toMatchObject({
      checkout_generation: 2,
      checkout_state: "opening",
      checkout_session_id: null,
    });
  });

  test("a payment-page refusal reaches the customer in their own language", async () => {
    // THE ACTUAL CALLER PATH, not a render: `continueSignup` is what the
    // /api/signup route calls, and the language it is given is the one
    // `languageForRequest()` resolved from the request.
    const store = await tempStore();
    await pending(store, "unreachable", "cs_stuck");
    (
      globalThis as {
        [STORE_SLOT]?: { opening?: Promise<Store> };
      }
    )[STORE_SLOT] = { opening: Promise.resolve(store) };
    process.env.AUTH_URL = "https://cloud.example.test";
    process.env.CONTROL_PLANE_ENTRY_PRICE_ID = "price_entry";
    process.env.CONTROL_PLANE_STRIPE_MODE = "test";
    process.env.STRIPE_TEST_SECRET_KEY = "sk_test_NOT_A_REAL_KEY_ONLY_A_SHAPE";
    // Stripe cannot say whether the session is still usable.
    globalThis.fetch = (async () =>
      new Response("upstream is down", {
        status: 503,
      })) as unknown as typeof fetch;

    const reasons = new Set<string>();
    for (const language of ["en", "es", "ca"] as const) {
      const reason = translatorFor(language).t(
        "errors.checkoutSessionUnavailable",
      );
      reasons.add(reason);
      expect(await continueSignup(language, "acct-1", "unreachable")).toEqual({
        ok: false,
        reason,
      });
    }
    // Three languages, three different sentences: the translator was used.
    expect(reasons.size).toBe(3);
  });

  test("an open session with no URL reaches the customer as a translated refusal with a reference", async () => {
    // Stripe can answer a session that is neither expired nor complete and
    // still carry no URL. The diagnostic belongs in our log under the
    // reference; the customer reads the checkout refusal in their language.
    const store = await tempStore();
    await pending(store, "no-url", "cs_nourl");
    (
      globalThis as {
        [STORE_SLOT]?: { opening?: Promise<Store> };
      }
    )[STORE_SLOT] = { opening: Promise.resolve(store) };
    process.env.AUTH_URL = "https://cloud.example.test";
    process.env.CONTROL_PLANE_ENTRY_PRICE_ID = "price_entry";
    process.env.CONTROL_PLANE_STRIPE_MODE = "test";
    process.env.STRIPE_TEST_SECRET_KEY = "sk_test_NOT_A_REAL_KEY_ONLY_A_SHAPE";
    const calls: string[] = [];
    globalThis.fetch = (async (
      url: string | URL | Request,
      init?: RequestInit,
    ) => {
      const requestUrl =
        typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      const path = new URL(requestUrl).pathname;
      calls.push(`${init?.method ?? "GET"} ${path}`);
      return new Response(
        JSON.stringify({
          id: "cs_nourl",
          status: "open",
          url: null,
          expires_at: Math.floor((NOW + 60_000) / 1000),
          livemode: false,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;
    const logged: string[] = [];
    const realError = console.error;
    console.error = (...parts: unknown[]) => {
      logged.push(parts.map(String).join(" "));
    };
    try {
      for (const language of ["en", "es"] as const) {
        logged.length = 0;
        const result = await continueSignup(language, "acct-1", "no-url");
        expect(result.ok).toBe(false);
        const reason = "reason" in result ? result.reason : "";
        const refusal = translatorFor(language).t(
          "errors.checkoutReservedConfiguration",
          { support: SUPPORT_EMAIL },
        );
        expect(reason).toStartWith(`${refusal} `);
        const reference = /PAY-[0-9A-F]{10}/.exec(reason)?.[0];
        expect(reference).toBeDefined();
        expect(reason).not.toContain("no URL");
        // Support finds the diagnostic by the reference the customer pastes.
        expect(
          logged.some(
            (line) => line.includes(`${reference}`) && line.includes("no URL"),
          ),
        ).toBe(true);
      }
    } finally {
      console.error = realError;
    }
    // The existing session was read, and no new session was opened.
    expect(calls).toEqual([
      "GET /v1/checkout/sessions/cs_nourl",
      "GET /v1/checkout/sessions/cs_nourl",
    ]);
  });

  /** continueSignup's configuration, and a Stripe that answers every call
   * like a fresh session would. `before` runs ahead of each answer, as
   * another request running between our reads would. */
  function stripeFor(store: Store, before?: (path: string) => Promise<void>) {
    (
      globalThis as {
        [STORE_SLOT]?: { opening?: Promise<Store> };
      }
    )[STORE_SLOT] = { opening: Promise.resolve(store) };
    process.env.AUTH_URL = "https://cloud.example.test";
    process.env.CONTROL_PLANE_ENTRY_PRICE_ID = "price_entry";
    process.env.CONTROL_PLANE_STRIPE_MODE = "test";
    process.env.STRIPE_TEST_SECRET_KEY = "sk_test_NOT_A_REAL_KEY_ONLY_A_SHAPE";
    const calls: string[] = [];
    globalThis.fetch = (async (url: string | URL | Request) => {
      const requestUrl =
        typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      const path = new URL(requestUrl).pathname;
      calls.push(path);
      await before?.(path);
      const body =
        path === "/v1/checkout/sessions/cs_old"
          ? {
              id: "cs_old",
              status: "expired",
              expires_at: Math.floor(NOW / 1000),
              livemode: false,
            }
          : path === "/v1/customers"
            ? { id: "cus_new", livemode: false }
            : {
                id: "cs_new",
                url: "https://checkout.stripe.test/cs_new",
                expires_at: Math.floor((NOW + 86_400_000) / 1000),
                payment_method_collection: "always",
                livemode: false,
              };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    return calls;
  }

  // Once a reservation's Checkout is over, its name and admission place are
  // free (task 9ed7430a), so Continue may not re-arm it: that would hold a
  // name past the admission count and the one-unpaid-office bound. The
  // customer signs up again, which takes the name over afresh.
  test.each([
    [
      "the poll has marked its session expired",
      async (store: Store) => {
        await pending(store, "returning", "cs_old");
        const reader = new FakeReader();
        reader.sessions.set("cs_old", session("cs_old", "expired"));
        await pollPendingCheckouts(store, reader, NOW);
      },
    ],
    [
      "it recorded no session for the whole hold",
      async (store: Store) => {
        await store.tx(() =>
          ensureAccount(store, { id: "acct-1", email: "a@example.com" }),
        );
        const made = await reserveOffice(
          store,
          { accountId: "acct-1", officeName: "returning", plan: "office" },
          { now: () => NOW - UNPAID_OPENING_HOLD_MS },
        );
        if (!made.ok) throw new Error(made.reason);
      },
    ],
  ])(
    "Continue refuses a reservation whose checkout is over: %s",
    async (_, arrange) => {
      const store = await tempStore();
      await arrange(store);
      const before = await reservationByName(store, "returning");
      expect(before?.account_id).toBe("acct-1");
      const calls = stripeFor(store);

      const result = await continueSignup("en", "acct-1", "returning");
      expect(result.ok).toBe(false);
      expect("officeName" in result).toBe(false);
      expect(calls).toEqual([]);
      expect(await reservationByName(store, "returning")).toEqual(before);
    },
  );

  test("Continue never adopts a name another account took over while Stripe answered", async () => {
    const store = await tempStore();
    const mine = await pending(store, "contested", "cs_old");
    await store.tx(() =>
      ensureAccount(store, { id: "acct-2", email: "b@example.com" }),
    );
    let takeover: Awaited<ReturnType<typeof reserveOffice>> | undefined;
    const calls = stripeFor(store, async (path) => {
      if (path !== "/v1/checkout/sessions/cs_old" || takeover) return;
      // While Continue waits on Stripe, the poll marks the session expired
      // and a second account signs up for the released name.
      await recordTerminalOrdinarySession(store, mine.id, "cs_old");
      takeover = await reserveOffice(store, {
        accountId: "acct-2",
        officeName: "contested",
        plan: "office",
      });
    });

    const result = await continueSignup("en", "acct-1", "contested");
    expect(takeover).toMatchObject({ ok: true });
    if (!takeover?.ok) return;
    expect(result).toEqual({
      ok: false,
      reason: translatorFor("en").t("errors.checkoutSessionUnavailable"),
    });
    expect(calls).toEqual(["/v1/checkout/sessions/cs_old"]);
    expect(await reservationByName(store, "contested")).toEqual(
      takeover.reservation,
    );
  });

  test("Continue opens the next generation when Stripe reports pending as expired", async () => {
    const store = await tempStore();
    const reservation = await pending(store, "remote-expiry", "cs_old");
    (
      globalThis as {
        [STORE_SLOT]?: { opening?: Promise<Store> };
      }
    )[STORE_SLOT] = { opening: Promise.resolve(store) };
    process.env.AUTH_URL = "https://cloud.example.test";
    process.env.CONTROL_PLANE_ENTRY_PRICE_ID = "price_entry";
    process.env.CONTROL_PLANE_STRIPE_MODE = "test";
    process.env.STRIPE_TEST_SECRET_KEY = "sk_test_NOT_A_REAL_KEY_ONLY_A_SHAPE";
    const calls: string[] = [];
    globalThis.fetch = (async (url: string | URL | Request) => {
      const requestUrl =
        typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      const path = new URL(requestUrl).pathname;
      calls.push(path);
      const body =
        path === "/v1/checkout/sessions/cs_old"
          ? {
              id: "cs_old",
              status: "expired",
              expires_at: Math.floor(NOW / 1000),
              livemode: false,
            }
          : path === "/v1/customers"
            ? { id: "cus_new", livemode: false }
            : {
                id: "cs_new",
                url: "https://checkout.stripe.test/cs_new",
                expires_at: Math.floor((NOW + 86_400_000) / 1000),
                payment_method_collection: "always",
                livemode: false,
              };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    expect(await continueSignup("en", "acct-1", "remote-expiry")).toEqual({
      ok: true,
      checkoutUrl: "https://checkout.stripe.test/cs_new",
      instanceId: reservation.instance_id,
    });
    expect(calls).toEqual([
      "/v1/checkout/sessions/cs_old",
      "/v1/customers",
      "/v1/checkout/sessions",
    ]);
    expect(await reservationByName(store, "remote-expiry")).toMatchObject({
      checkout_generation: 2,
      checkout_state: "pending",
      checkout_session_id: "cs_new",
    });
  });

  test("an unavailable session writes no terminal or subscription truth", async () => {
    const store = await tempStore();
    await pending(store, "blocked", "cs_unavailable");
    const reader = new FakeReader();
    reader.unavailable.add("cs_unavailable");

    expect(await pollPendingCheckouts(store, reader, NOW)).toMatchObject({
      failed: 1,
      reconciled: 0,
      expired: 0,
    });
    expect(await reservationByName(store, "blocked")).toMatchObject({
      checkout_state: "pending",
      checkout_session_id: "cs_unavailable",
    });
    expect(await getSubscription(store, "sub_unavailable")).toBeNull();
  });

  test("an absent session becomes terminal instead of polling forever", async () => {
    const store = await tempStore();
    await pending(store, "missing", "cs_absent");
    const reader = new FakeReader();

    expect(await pollPendingCheckouts(store, reader, NOW)).toMatchObject({
      expired: 1,
      failed: 0,
    });
    expect(await reservationByName(store, "missing")).toMatchObject({
      checkout_state: "expired",
      checkout_next_check_at: null,
    });
  });

  test("a legacy reservation adopts generation one when its session is recorded", async () => {
    const store = await tempStore();
    await store.tx(() =>
      ensureAccount(store, { id: "acct-1", email: "a@example.com" }),
    );
    const made = await reserveOffice(
      store,
      { accountId: "acct-1", officeName: "legacy", plan: "office" },
      { newId: () => "legacy", now: () => NOW },
    );
    if (!made.ok) throw new Error(made.reason);
    await store.sqlRun(
      "update name_reservations set checkout_generation=null, checkout_state=null where id=$1",
      [made.reservation.id],
    );
    expect(
      await recordOrdinaryCheckoutSession(store, made.reservation, {
        id: "cs_legacy",
        expiresAt: NOW + 60_000,
      }),
    ).toBe(true);
    expect(await reservationByName(store, "legacy")).toMatchObject({
      checkout_generation: 1,
      checkout_state: "pending",
      checkout_session_id: "cs_legacy",
    });
  });

  test("paid completion creates and links the row without a fake event", async () => {
    const store = await tempStore();
    const reservation = await pending(store, "charlie", "cs_paid");
    const reader = new FakeReader();
    reader.sessions.set(
      "cs_paid",
      session("cs_paid", "complete", "sub_paid", "paid"),
    );
    reader.subscriptions.set(
      "sub_paid",
      subscription("sub_paid", reservation.instance_id),
    );

    expect(await pollPendingCheckouts(store, reader, NOW)).toMatchObject({
      reconciled: 1,
      failed: 0,
    });
    expect(await getSubscription(store, "sub_paid")).toMatchObject({
      instance_id: reservation.instance_id,
      status: "active",
      episode_state: "none",
      last_event_id: null,
      last_event_created: null,
    });
    expect(await listEvents(store)).toEqual([]);
    expect(
      (await store.operationsFor(reservation.instance_id)).filter(
        (op) => op.kind === "create_instance",
      ),
    ).toHaveLength(1);
    expect((await pollPendingCheckouts(store, reader, NOW)).examined).toBe(0);
  });

  test("past_due completion caches truth but opens no dunning episode", async () => {
    const store = await tempStore();
    const reservation = await pending(store, "delta", "cs_late");
    const reader = new FakeReader();
    reader.sessions.set(
      "cs_late",
      session("cs_late", "complete", "sub_late", "paid"),
    );
    reader.subscriptions.set(
      "sub_late",
      subscription("sub_late", reservation.instance_id, "past_due"),
    );

    await pollPendingCheckouts(store, reader, NOW);
    expect(await getSubscription(store, "sub_late")).toMatchObject({
      status: "past_due",
      episode_state: "none",
      episode_id: null,
      payment_failures: 0,
    });
  });

  test("complete but unpaid never opens provisioning", async () => {
    const store = await tempStore();
    const reservation = await pending(store, "echo", "cs_unpaid");
    const reader = new FakeReader();
    reader.sessions.set(
      "cs_unpaid",
      session("cs_unpaid", "complete", "sub_unpaid", "unpaid"),
    );
    reader.subscriptions.set(
      "sub_unpaid",
      subscription("sub_unpaid", reservation.instance_id),
    );

    await pollPendingCheckouts(store, reader, NOW);
    expect(await store.operationsFor(reservation.instance_id)).toEqual([]);
    expect(await getSubscription(store, "sub_unpaid")).toBeNull();
  });

  test("completion without a subscription id remains pending", async () => {
    const store = await tempStore();
    await pending(store, "juliet", "cs_no_sub");
    const reader = new FakeReader();
    reader.sessions.set(
      "cs_no_sub",
      session("cs_no_sub", "complete", null, "paid"),
    );

    expect(await pollPendingCheckouts(store, reader, NOW)).toMatchObject({
      failed: 1,
      reconciled: 0,
    });
    expect(await reservationByName(store, "juliet")).toMatchObject({
      checkout_state: "pending",
    });
  });

  test("one thrown candidate does not stop the next customer", async () => {
    const store = await tempStore();
    await pending(store, "foxtrot", "cs_bad");
    const good = await pending(
      store,
      "golf",
      "cs_good",
      "acct-2",
      "b@example.com",
    );
    const reader = new FakeReader();
    reader.throws.add("cs_bad");
    reader.sessions.set(
      "cs_good",
      session("cs_good", "complete", "sub_good", "paid"),
    );
    reader.subscriptions.set(
      "sub_good",
      subscription("sub_good", good.instance_id),
    );

    expect(await pollPendingCheckouts(store, reader, NOW)).toMatchObject({
      examined: 2,
      reconciled: 1,
      failed: 1,
    });
  });

  test("webhook first makes the poll a no-op", async () => {
    const store = await tempStore();
    const reservation = await pending(store, "hotel", "cs_race_webhook");
    const fetchedSession = session(
      "cs_race_webhook",
      "complete",
      "sub_race_webhook",
      "paid",
    );
    const fetchedSubscription = subscription(
      "sub_race_webhook",
      reservation.instance_id,
    );
    await store.tx(() =>
      applyEventAtReadVersion(store, {
        eventId: "evt_race_webhook",
        eventType: "checkout.session.completed",
        eventCreated: NOW,
        subscription: fetchedSubscription,
        session: fetchedSession,
        now: NOW,
      }),
    );
    const reader = new FakeReader();
    reader.sessions.set(fetchedSession.id, fetchedSession);
    reader.subscriptions.set(fetchedSubscription.id, fetchedSubscription);
    expect((await pollPendingCheckouts(store, reader, NOW)).examined).toBe(0);
    expect(
      (await store.operationsFor(reservation.instance_id)).filter(
        (op) => op.kind === "create_instance",
      ),
    ).toHaveLength(1);
  });

  test("poll first and a later webhook still open one create", async () => {
    const store = await tempStore();
    const reservation = await pending(store, "india", "cs_race_poll");
    const fetchedSession = session(
      "cs_race_poll",
      "complete",
      "sub_race_poll",
      "paid",
    );
    const fetchedSubscription = subscription(
      "sub_race_poll",
      reservation.instance_id,
    );
    const reader = new FakeReader();
    reader.sessions.set(fetchedSession.id, fetchedSession);
    reader.subscriptions.set(fetchedSubscription.id, fetchedSubscription);
    await pollPendingCheckouts(store, reader, NOW);

    await store.tx(() =>
      applyEventAtReadVersion(store, {
        eventId: "evt_after_poll",
        eventType: "checkout.session.completed",
        eventCreated: NOW + 1,
        subscription: fetchedSubscription,
        session: fetchedSession,
        now: NOW + 1,
      }),
    );
    expect(
      (await store.operationsFor(reservation.instance_id)).filter(
        (op) => op.kind === "create_instance",
      ),
    ).toHaveLength(1);
    expect(await listEvents(store)).toHaveLength(1);
  });

  test("a cancellation the webhooks apply during the poll's fetch is not overwritten, and opens no create", async () => {
    // The poll race the TLA+ model found (formal/provisioning, gap-poll-race):
    // the poll fetches the subscription (active); meanwhile the webhooks link
    // the row and apply the customer's cancellation; then the poll applies the
    // active it fetched. It must refuse that older snapshot (task be694469).
    const store = await tempStore();
    const reservation = await pending(store, "juliet", "cs_race_cancel");
    const fetchedSession = session(
      "cs_race_cancel",
      "complete",
      "sub_race_cancel",
      "paid",
    );
    const active = subscription("sub_race_cancel", reservation.instance_id);
    const cancelled: SubscriptionSnapshot = {
      ...active,
      status: "canceled",
      endedAt: NOW - 1000,
      canceledAt: NOW - 1000,
      cancellationReason: "cancellation_requested",
    };
    class RacingReader extends FakeReader {
      override async getSubscription(
        id: string,
      ): Promise<ReadResult<SubscriptionSnapshot>> {
        const answer = await super.getSubscription(id);
        for (const [eventId, eventType, snap] of [
          ["evt_created", "customer.subscription.created", active],
          ["evt_deleted", "customer.subscription.deleted", cancelled],
        ] as const) {
          await store.tx(() =>
            applyEventAtReadVersion(store, {
              eventId,
              eventType,
              eventCreated: NOW,
              subscription: snap,
              now: NOW,
            }),
          );
        }
        return answer;
      }
    }
    const reader = new RacingReader();
    reader.sessions.set(fetchedSession.id, fetchedSession);
    reader.subscriptions.set(active.id, active);

    const summary = await pollPendingCheckouts(store, reader, NOW);
    // The enabling condition: the webhooks linked and cancelled the row.
    expect(await listEvents(store)).toHaveLength(2);
    expect(summary).toMatchObject({ examined: 1, reconciled: 0, failed: 0 });
    const row = await getSubscription(store, active.id);
    expect([row?.status, row?.instance_id]).toEqual([
      "canceled",
      reservation.instance_id,
    ]);
    expect(
      (await store.operationsFor(reservation.instance_id)).filter(
        (op) => op.kind === "create_instance",
      ),
    ).toHaveLength(0);
  });
});

// THE ROLE THE DEPLOYED POLL RUNS AS. Every case above runs as the owner, which
// can write anything, and that is how the poll shipped on 2026-08-23 writing a
// table cp_provisioner could only read: 42501 on every pass in production,
// found 2026-10-08. These cases run the same poll on a store opened by a role
// holding exactly the provisioner's matrix. LOCAL ENGINE ONLY: they create a
// login role.
const privileged = TARGET_IS_LOCAL ? describe : describe.skip;

privileged("the poll as the provisioner's role", () => {
  const roleStores: Store[] = [];

  afterEach(async () => {
    for (const store of roleStores.splice(0)) await store.close();
  }, PG_TEST_HOOK_TIMEOUT_MS);

  afterAll(async () => {
    await dropLeastPrivilegedRoles();
  }, PG_TEST_HOOK_TIMEOUT_MS);

  /** An owner store for the signup rows, and a store on the same schema opened
   * by a role holding exactly `grants`. */
  async function bed(grants: readonly TableGrant[]) {
    const dsn = await freshDsn();
    const owner = await openTestStoreOn(dsn, () => NOW);
    const open = await pending(owner, "lima", "cs_lp_open");
    const gone = await pending(
      owner,
      "mike",
      "cs_lp_gone",
      "acct-2",
      "b@example.com",
    );
    const paid = await pending(
      owner,
      "november",
      "cs_lp_paid",
      "acct-3",
      "c@example.com",
    );
    const role = await Store.openRuntime(
      await leastPrivilegedDsn({ dsn, grants }),
      () => NOW,
    );
    roleStores.push(role);
    const reader = new FakeReader();
    reader.sessions.set("cs_lp_open", session("cs_lp_open", "open"));
    reader.sessions.set(
      "cs_lp_paid",
      session("cs_lp_paid", "complete", "sub_lp_paid", "paid"),
    );
    reader.subscriptions.set(
      "sub_lp_paid",
      subscription("sub_lp_paid", paid.instance_id),
    );
    return { owner, role, reader, open, gone, paid };
  }

  test("defers, expires and reconciles with the deployed matrix", async () => {
    const { owner, role, reader, paid } = await bed(PROVISIONER_GRANTS);
    const lines: string[] = [];
    expect(
      await pollPendingCheckouts(role, reader, NOW, (l) => lines.push(l)),
    ).toEqual({ examined: 3, open: 1, expired: 1, reconciled: 1, failed: 0 });
    expect(lines).toEqual([]);
    expect(await reservationByName(owner, "lima")).toMatchObject({
      checkout_state: "pending",
      checkout_next_check_at: NOW + CHECKOUT_POLL_INTERVAL_MS,
    });
    expect(await reservationByName(owner, "mike")).toMatchObject({
      checkout_state: "expired",
      checkout_next_check_at: null,
    });
    expect(await reservationByName(owner, "november")).toMatchObject({
      checkout_state: "reconciled",
    });
    expect(
      (await owner.operationsFor(paid.instance_id)).filter(
        (op) => op.kind === "create_instance",
      ),
    ).toHaveLength(1);
  });

  test("each poll write is refused 42501 without the reservation columns", async () => {
    const withheld = PROVISIONER_GRANTS.map((grant) =>
      grant.table === "name_reservations"
        ? { ...grant, updateColumns: [] }
        : grant,
    );
    const { owner, role, reader, open, gone, paid } = await bed(withheld);
    const code = (work: Promise<unknown>) =>
      work.then(
        () => "no refusal",
        (err: { code?: string }) => err.code,
      );
    expect(
      await code(deferOrdinaryCheckoutPoll(role, open.id, "cs_lp_open", NOW)),
    ).toBe("42501");
    expect(
      await code(recordTerminalOrdinarySession(role, gone.id, "cs_lp_gone")),
    ).toBe("42501");
    const fetched = await reader.getCheckoutSession("cs_lp_paid");
    const sub = await reader.getSubscription("sub_lp_paid");
    if (fetched.kind !== "ok" || sub.kind !== "ok") throw new Error("fixture");
    expect(
      await code(
        role.tx(() =>
          applyPolledCheckoutAtReadVersion(role, {
            reservationId: paid.id,
            subscription: sub.object,
            session: fetched.object,
            now: NOW,
          }),
        ),
      ),
    ).toBe("42501");
    expect(await pollPendingCheckouts(role, reader, NOW)).toMatchObject({
      examined: 3,
      failed: 3,
    });
    for (const name of ["lima", "mike", "november"]) {
      expect(await reservationByName(owner, name)).toMatchObject({
        checkout_state: "pending",
        checkout_next_check_at: NOW,
      });
    }
  });
});
