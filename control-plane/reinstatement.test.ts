import { afterEach, describe, expect, test } from "bun:test";
import {
  CUSTOMER_CANCELLATION_REASON,
  GRACE_MS,
  LIFECYCLE_REASON,
  PAYMENT_LIFECYCLE_REASON,
  RETENTION_MS,
  lifecycleOperationId,
  paymentOperationId,
  phaseAt,
} from "./lifecycle.ts";
import { suspensionOperationId } from "./stripe/dunning.ts";
import { lifecycleTick } from "./lifecycle-tick.ts";
import {
  attemptById,
  checkoutExpiryOperationId,
  checkReinstatementEligibility,
  prepareReinstatementCheckout,
  recordReinstatementCheckoutFailure,
  recordReinstatementSession,
  REINSTATEMENT_REFUSAL_WORDS,
  type PreparedReinstatement,
} from "./reinstatement.ts";
import { stopSignupsIn } from "./signup-gate-admin.ts";
import { reinstateOffice } from "./web/lib/services.server.ts";
import { translatorFor } from "./web/lib/i18n/translate.ts";
import { es as spanishCatalog } from "./web/lib/i18n/es.ts";
import { en as englishCatalog } from "./web/lib/i18n/en.ts";
import { SUPPORT_EMAIL } from "./web/lib/support-email.ts";
import { accountForDevSignIn, reserveOffice } from "./signup.ts";
import {
  ensureAccount,
  insertSubscription,
  type SubscriptionRow,
} from "./stripe/billing-store.ts";
import {
  openTestStore,
  PG_TEST_HOOK_TIMEOUT_MS,
  releaseTestStores,
} from "./testing/pg.ts";
import type { Store } from "./store.ts";
import {
  checkoutExpiryHandler,
  raiseRefundRequired,
} from "./reinstatement-operations.ts";
import { StripeClient } from "./stripe/client.ts";
import { RemoteBudget, type HandlerContext } from "./tick.ts";
import { CANCELLATION_POLICY_CUTOVER_KEY } from "./bootstrap.ts";
import {
  applyEventAtReadVersion,
  markSubscriptionsRefreshed,
} from "./testing/stripe-apply.ts";

afterEach(releaseTestStores, PG_TEST_HOOK_TIMEOUT_MS);
const ENDED = Date.parse("2027-01-01T00:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

function clock(at: number) {
  const value = { at };
  return { now: () => value.at, set: (next: number) => (value.at = next) };
}

async function fixture(at = ENDED + 1): Promise<{
  store: Store;
  c: ReturnType<typeof clock>;
  instanceId: string;
  reservation: Awaited<ReturnType<typeof reserveOffice>> & { ok: true };
}> {
  const c = clock(at);
  const store = await openTestStore(c.now);
  const account = await accountForDevSignIn(store, "same@example.test");
  const reservation = await reserveOffice(
    store,
    {
      accountId: account.id,
      officeName: `retained-${crypto.randomUUID().slice(0, 6)}`,
      plan: "office",
    },
    { now: c.now },
  );
  if (!reservation.ok) throw new Error(reservation.reason);
  const instanceId = reservation.reservation.instance_id;
  const inst = (await store.getInstance(instanceId))!;
  await store.casInstance(inst.id, inst.version, {
    service_state: "suspended",
    customer_ssh_key_fingerprint: "SHA256:customer",
    ssh_login_user: "isomux",
  });
  const asset = (await store.assetForInstance(instanceId))!;
  await store.casAsset(asset.id, asset.version, {
    provider_id: "provider-retained",
    asset_state: "active",
  });
  await store.tx(async () => {
    const a = await ensureAccount(store, {
      id: account.id,
      email: account.email,
    });
    await store.sqlRun(
      "update accounts set stripe_customer_id='cus-same' where id=$1",
      [a.id],
    );
    await insertSubscription(store, {
      id: "sub-old",
      account_id: a.id,
      instance_id: instanceId,
      stripe_customer_id: "cus-same",
      status: "canceled",
      current_period_end: ENDED,
      cancel_at_period_end: 1,
      ended_at: ENDED,
      canceled_at: ENDED - 1,
      cancellation_reason: CUSTOMER_CANCELLATION_REASON,
      cancellation_policy: "launch",
      discount_percent_off: null,
      discount_coupon_id: null,
      discount_ends_at: null,
      ever_full_discount: 0,
      latest_invoice_id: null,
      payment_failures: 0,
      exhaustion_observed_at: null,
      coupon_grace_until: null,
      episode_id: null,
      last_event_id: null,
      last_event_created: null,
    });
  });
  const powerOff = lifecycleOperationId("power_off", "sub-old", ENDED);
  await store.enqueue({
    id: powerOff,
    instance_id: instanceId,
    kind: "power_off",
    inactivity_deadline_at: 0,
    absolute_deadline_at: 0,
    evidence: { reason: LIFECYCLE_REASON },
  });
  await store.sqlRun(
    "update operations set status='succeeded', evidence=$1 where id=$2",
    [
      JSON.stringify({ reason: LIFECYCLE_REASON, poweredOffAt: ENDED }),
      powerOff,
    ],
  );
  return { store, c, instanceId, reservation };
}

describe("retained-office reinstatement", () => {
  test("reinstatement selects the requested office when the account has two", async () => {
    const f = await fixture();
    const second = await reserveOffice(f.store, {
      accountId: f.reservation.account.id,
      officeName: `second-${crypto.randomUUID().slice(0, 6)}`,
      plan: "office",
    });
    if (!second.ok) throw new Error(second.reason);

    expect(
      await prepareReinstatementCheckout(
        f.store,
        f.reservation.account.id,
        second.reservation.instance_id,
        f.c.now(),
      ),
    ).toEqual({
      ok: false,
      kind: "customer",
      code: "subscription_not_found",
      reason: REINSTATEMENT_REFUSAL_WORDS.subscription_not_found,
    });
  });

  test("the customer boundary and Stripe technical expiry are distinct", () => {
    expect(
      phaseAt(
        {
          endedAt: ENDED,
          cancellationReason: CUSTOMER_CANCELLATION_REASON,
          poweredOffAt: ENDED,
          assetGone: false,
          cancellationPolicy: "launch",
          reinstatement: {
            state: "pending",
            attemptId: "a",
            fenceExpiresAt: ENDED + RETENTION_MS,
            expiryProven: false,
          },
        },
        ENDED + RETENTION_MS,
      ).phase,
    ).toBe("checkout_expiry_due");
  });

  test("access proof is the fingerprint, never ssh_login_user", async () => {
    const f = await fixture();
    const inst = (await f.store.getInstance(f.instanceId))!;
    await f.store.casInstance(inst.id, inst.version, {
      customer_ssh_key_fingerprint: null,
      ssh_login_user: "isomux",
    });
    const closed = (await f.store.sqlGet<SubscriptionRow>(
      "select * from subscriptions where id='sub-old'",
    ))!;
    expect(
      await checkReinstatementEligibility(f.store, {
        reservation: f.reservation.reservation,
        closed,
        now: f.c.now(),
      }),
    ).toMatchObject({ ok: false, code: "no_customer_access" });
  });

  // The exact boundary is "a retention period that has ended" below.
  test("any deletion row refuses before Checkout", async () => {
    const f = await fixture();
    const closed = (await f.store.sqlGet<SubscriptionRow>(
      "select * from subscriptions where id='sub-old'",
    ))!;
    await f.store.enqueue({
      id: "ever-existed",
      instance_id: f.instanceId,
      kind: "remove_dns",
      inactivity_deadline_at: 0,
      absolute_deadline_at: 0,
    });
    await f.store.sqlRun(
      "update operations set status='failed' where id='ever-existed'",
    );
    expect(
      await checkReinstatementEligibility(f.store, {
        reservation: f.reservation.reservation,
        closed,
        now: f.c.now(),
      }),
    ).toMatchObject({ ok: false, code: "deletion_started" });
  });

  test("attempt generations change only after fetched expiry", async () => {
    const f = await fixture();
    const first = await prepareReinstatementCheckout(
      f.store,
      f.reservation.reservation.account_id,
      f.instanceId,
      f.c.now(),
    );
    expect(first).toMatchObject({ ok: true, generation: 1 });
    if (!first.ok) return;
    expect(first.stripeExpiresAt).toBe(f.c.now() + 30 * 60_000 + 5_000);
    await recordReinstatementSession(f.store, first, "cs_1");
    const replay = await prepareReinstatementCheckout(
      f.store,
      first.account.id,
      f.instanceId,
      f.c.now(),
    );
    expect(replay).toMatchObject({ ok: true, generation: 1 });
    await f.store.sqlRun(
      "update reinstatement_attempts set state='expired' where id=$1",
      [first.attemptId],
    );
    const replacement = await prepareReinstatementCheckout(
      f.store,
      first.account.id,
      f.instanceId,
      f.c.now(),
    );
    expect(replacement).toMatchObject({ ok: true, generation: 2 });
  });

  test("failed Checkout creation advances to a fresh durable generation", async () => {
    const f = await fixture();
    const first = await prepareReinstatementCheckout(
      f.store,
      f.reservation.reservation.account_id,
      f.instanceId,
      f.c.now(),
    );
    if (!first.ok) throw new Error(first.reason);
    expect(
      await recordReinstatementCheckoutFailure(
        f.store,
        first,
        "injected create refusal",
      ),
    ).toBe(true);
    f.c.set(f.c.now() + 1_000);
    const replacement = await prepareReinstatementCheckout(
      f.store,
      first.account.id,
      f.instanceId,
      f.c.now(),
    );
    expect(replacement).toMatchObject({ ok: true, generation: 2 });
    if (!replacement.ok) return;
    expect(replacement.stripeExpiresAt).toBeGreaterThan(first.stripeExpiresAt);
  });

  test("linkage wins before boundary: closure is visible and deletion does not open", async () => {
    const f = await fixture();
    const prepared = await prepareReinstatementCheckout(
      f.store,
      f.reservation.reservation.account_id,
      f.instanceId,
      f.c.now(),
    );
    if (!prepared.ok) throw new Error(prepared.reason);
    await recordReinstatementSession(f.store, prepared, "cs_link");
    await f.store.tx(() =>
      applyEventAtReadVersion(f.store, {
        eventId: "evt-link",
        eventType: "checkout.session.completed",
        eventCreated: f.c.now(),
        now: f.c.now(),
        subscription: {
          id: "sub-new",
          customerId: "cus-same",
          status: "active",
          currentPeriodEnd: ENDED + 60_000,
          cancelAtPeriodEnd: false,
          endedAt: null,
          canceledAt: null,
          cancellationReason: null,
          discount: null,
          latestInvoiceId: null,
          metadata: {
            isomux_account: prepared.account.id,
            isomux_email: prepared.account.email,
            isomux_instance: f.instanceId,
            isomux_reinstatement: prepared.attemptId,
          },
          livemode: false,
        },
      }),
    );
    f.c.set(ENDED + RETENTION_MS);
    await lifecycleTick(f.store, f.c.now());
    expect((await attemptById(f.store, prepared.attemptId))?.state).toBe(
      "accepted",
    );
    expect(
      await f.store.sqlGet<{ instance_id: string | null }>(
        "select instance_id from subscriptions where id='sub-new'",
      ),
    ).toEqual({ instance_id: f.instanceId });
    expect(
      (await f.store.operationsFor(f.instanceId)).some(
        (op) => op.kind === "power_on",
      ),
    ).toBe(true);
    await f.store.tx(() =>
      applyEventAtReadVersion(f.store, {
        eventId: "evt-old-late",
        eventType: "customer.subscription.deleted",
        eventCreated: f.c.now(),
        now: f.c.now(),
        subscription: {
          id: "sub-old",
          customerId: "cus-same",
          status: "canceled",
          currentPeriodEnd: ENDED,
          cancelAtPeriodEnd: true,
          endedAt: ENDED,
          canceledAt: ENDED - 1,
          cancellationReason: CUSTOMER_CANCELLATION_REASON,
          discount: null,
          latestInvoiceId: null,
          metadata: {},
          livemode: false,
        },
      }),
    );
    expect((await f.store.getInstance(f.instanceId))?.subscription_state).toBe(
      "active",
    );
    expect(
      (await f.store.operationsFor(f.instanceId)).filter((op) =>
        ["cancel_asset", "remove_dns"].includes(op.kind),
      ),
    ).toHaveLength(0);
  });

  test("deletion gate wins first: later linkage cannot attach and raises refund attention", async () => {
    const f = await fixture();
    const prepared = await prepareReinstatementCheckout(
      f.store,
      f.reservation.reservation.account_id,
      f.instanceId,
      f.c.now(),
    );
    if (!prepared.ok) throw new Error(prepared.reason);
    await recordReinstatementSession(f.store, prepared, "cs_late");
    f.c.set(ENDED + RETENTION_MS);
    await lifecycleTick(f.store, f.c.now());
    expect(
      (await f.store.operationsFor(f.instanceId)).some(
        (op) => op.kind === "expire_checkout",
      ),
    ).toBe(true);
    expect(
      (await f.store.operationsFor(f.instanceId)).some(
        (op) => op.kind === "cancel_asset",
      ),
    ).toBe(false);
    await f.store.sqlRun(
      "update reinstatement_attempts set state='expired' where id=$1",
      [prepared.attemptId],
    );
    await lifecycleTick(f.store, f.c.now());
    expect(
      (await f.store.operationsFor(f.instanceId)).some(
        (op) => op.kind === "cancel_asset",
      ),
    ).toBe(true);
    // The webhook transaction cannot half-link after the deletion transaction.
    await f.store.tx(() =>
      applyEventAtReadVersion(f.store, {
        eventId: "evt-late",
        eventType: "checkout.session.completed",
        eventCreated: f.c.now(),
        now: f.c.now(),
        subscription: {
          id: "sub-late",
          customerId: "cus-same",
          status: "active",
          currentPeriodEnd: ENDED + 60_000,
          cancelAtPeriodEnd: false,
          endedAt: null,
          canceledAt: null,
          cancellationReason: null,
          discount: null,
          latestInvoiceId: null,
          metadata: {
            isomux_account: prepared.account.id,
            isomux_email: prepared.account.email,
            isomux_instance: f.instanceId,
            isomux_reinstatement: prepared.attemptId,
          },
          livemode: false,
        },
      }),
    );
    expect(
      await f.store.sqlGet<{ instance_id: string | null }>(
        "select instance_id from subscriptions where id='sub-late'",
      ),
    ).toEqual({ instance_id: null });
    expect(
      (await f.store.openReasons(f.instanceId)).some((r) =>
        r.reason.includes("refund or reconcile"),
      ),
    ).toBe(true);
  });

  test("incomplete subscription truth waits without false incidents, then active truth links and clears", async () => {
    const f = await fixture();
    const prepared = await prepareReinstatementCheckout(
      f.store,
      f.reservation.reservation.account_id,
      f.instanceId,
      f.c.now(),
    );
    if (!prepared.ok) throw new Error(prepared.reason);
    await recordReinstatementSession(f.store, prepared, "cs_sca");
    const snapshot = {
      id: "sub-sca",
      customerId: "cus-same",
      currentPeriodEnd: ENDED + 60_000,
      cancelAtPeriodEnd: false,
      endedAt: null,
      canceledAt: null,
      cancellationReason: null,
      discount: null,
      latestInvoiceId: null,
      metadata: {
        isomux_account: prepared.account.id,
        isomux_email: prepared.account.email,
        isomux_instance: f.instanceId,
        isomux_reinstatement: prepared.attemptId,
      },
      livemode: false,
    };
    await f.store.tx(() =>
      applyEventAtReadVersion(f.store, {
        eventId: "evt-sca-incomplete",
        eventType: "customer.subscription.created",
        eventCreated: f.c.now(),
        now: f.c.now(),
        subscription: { ...snapshot, status: "incomplete" },
      }),
    );
    expect(
      await f.store.sqlGet<{ instance_id: string | null }>(
        "select instance_id from subscriptions where id='sub-sca'",
      ),
    ).toEqual({ instance_id: null });
    expect(await f.store.openReasons(f.instanceId)).toHaveLength(0);

    const attempt = (await attemptById(f.store, prepared.attemptId))!;
    await f.store.tx(() =>
      raiseRefundRequired(f.store, attempt, "injected stale incident"),
    );
    await f.store.tx(() =>
      applyEventAtReadVersion(f.store, {
        eventId: "evt-sca-active",
        eventType: "customer.subscription.updated",
        eventCreated: f.c.now() + 1,
        now: f.c.now() + 1,
        subscription: { ...snapshot, status: "active" },
      }),
    );
    expect(
      await f.store.sqlGet<{ instance_id: string | null }>(
        "select instance_id from subscriptions where id='sub-sca'",
      ),
    ).toEqual({ instance_id: f.instanceId });
    expect(await f.store.openReasons(f.instanceId)).toHaveLength(0);
  });

  test.each([
    ["paid", "refund or reconcile"],
    ["unpaid", "monitor and reconcile"],
    ["no_payment_required", "confirm and close"],
  ])(
    "completed Checkout records %s operator evidence",
    async (paymentStatus, words) => {
      const f = await fixture();
      const prepared = await prepareReinstatementCheckout(
        f.store,
        f.reservation.reservation.account_id,
        f.instanceId,
        f.c.now(),
      );
      if (!prepared.ok) throw new Error(prepared.reason);
      await recordReinstatementSession(f.store, prepared, "cs_complete");
      const op = await f.store.enqueue({
        id: `op-checkout_expire-${prepared.attemptId}`,
        instance_id: f.instanceId,
        kind: "expire_checkout",
        inactivity_deadline_at: f.c.now() + 60_000,
        absolute_deadline_at: f.c.now() + 60_000,
        evidence: { attempt: prepared.attemptId },
      });
      const instance = (await f.store.getInstance(f.instanceId))!;
      const asset = (await f.store.assetForInstance(f.instanceId))!;
      const client = new StripeClient({
        key: "sk_test_abcdefghijklmnopqrstuvwxyz",
        mode: "test",
        attempts: 1,
        fetchImpl: async () =>
          new Response(JSON.stringify({ error: { message: "not open" } }), {
            status: 400,
            headers: { "content-type": "application/json" },
          }),
      });
      const ctx: HandlerContext = {
        store: f.store,
        op,
        instance,
        asset,
        fence: { id: op.id, version: op.version, holder: "test" },
        budget: new RemoteBudget(
          f.c.now() + 300_000,
          f.c.now() + 300_000,
          f.c.now,
        ),
        now: f.c.now(),
        report: () => {},
        audit: async () => {},
      };
      const result = await checkoutExpiryHandler({
        client,
        reader: {
          getCheckoutSession: async () => ({
            kind: "ok",
            object: {
              id: "cs_complete",
              subscriptionId: "sub-late",
              customerId: "cus-same",
              status: "complete",
              paymentStatus,
              paymentMethodCollection: "always",
              metadata: {},
              livemode: false,
            },
          }),
          getSubscription: async () => ({ kind: "absent" }),
          getInvoice: async () => ({ kind: "absent" }),
        },
      }).run(ctx);
      expect(result.kind).toBe("done");
      const reason = (await f.store.openReasons(f.instanceId))[0];
      expect(reason?.reason).toContain(words);
      const audits = await f.store.auditEvents();
      expect(
        audits.some((a) =>
          a.detail?.includes(`paymentStatus=${paymentStatus}`),
        ),
      ).toBe(true);
    },
  );

  test.each([
    ["accepted expiry", true, "expired", "done"],
    ["fetched expiry", false, "expired", "done"],
    ["still open", false, "open", "retry"],
    ["unreadable truth", false, null, "retry"],
  ] as const)(
    "expiry operation handles %s without guessing",
    async (_label, expireAccepted, fetchedStatus, expectedKind) => {
      const f = await fixture();
      const prepared = await prepareReinstatementCheckout(
        f.store,
        f.reservation.reservation.account_id,
        f.instanceId,
        f.c.now(),
      );
      if (!prepared.ok) throw new Error(prepared.reason);
      await recordReinstatementSession(f.store, prepared, "cs_expiry_shape");
      const op = await f.store.enqueue({
        id: `op-checkout_expire-${prepared.attemptId}`,
        instance_id: f.instanceId,
        kind: "expire_checkout",
        inactivity_deadline_at: f.c.now() + 60_000,
        absolute_deadline_at: f.c.now() + 60_000,
        evidence: { attempt: prepared.attemptId },
      });
      const client = new StripeClient({
        key: "sk_test_abcdefghijklmnopqrstuvwxyz",
        mode: "test",
        attempts: 1,
        fetchImpl: async () =>
          expireAccepted
            ? new Response(
                JSON.stringify({
                  status: "expired",
                  payment_status: "unpaid",
                }),
                { status: 200 },
              )
            : new Response(JSON.stringify({ error: { message: "not open" } }), {
                status: 400,
                headers: { "content-type": "application/json" },
              }),
      });
      const result = await checkoutExpiryHandler({
        client,
        reader: {
          getCheckoutSession: async () =>
            fetchedStatus === null
              ? { kind: "unavailable", reason: "injected read failure" }
              : {
                  kind: "ok",
                  object: {
                    id: "cs_expiry_shape",
                    subscriptionId: null,
                    customerId: "cus-same",
                    status: fetchedStatus,
                    paymentStatus: "unpaid",
                    paymentMethodCollection: "always",
                    metadata: {},
                    livemode: false,
                  },
                },
          getSubscription: async () => ({ kind: "absent" }),
          getInvoice: async () => ({ kind: "absent" }),
        },
      }).run({
        store: f.store,
        op,
        instance: (await f.store.getInstance(f.instanceId))!,
        asset: (await f.store.assetForInstance(f.instanceId))!,
        fence: { id: op.id, version: op.version, holder: "test" },
        budget: new RemoteBudget(
          f.c.now() + 300_000,
          f.c.now() + 300_000,
          f.c.now,
        ),
        now: f.c.now(),
        report: () => {},
        audit: async () => {},
      });
      expect(result.kind).toBe(expectedKind);
      expect((await attemptById(f.store, prepared.attemptId))?.state).toBe(
        expectedKind === "done" ? "expired" : "pending",
      );
      expect((await f.store.openReasons(f.instanceId)).length).toBe(
        expectedKind === "retry" ? 1 : 0,
      );
    },
  );

  test("an attempt with no Checkout session resolves safely at the boundary", async () => {
    const f = await fixture();
    const prepared = await prepareReinstatementCheckout(
      f.store,
      f.reservation.reservation.account_id,
      f.instanceId,
      f.c.now(),
    );
    if (!prepared.ok) throw new Error(prepared.reason);
    const op = await f.store.enqueue({
      id: `op-checkout_expire-${prepared.attemptId}`,
      instance_id: f.instanceId,
      kind: "expire_checkout",
      inactivity_deadline_at: f.c.now() + 60_000,
      absolute_deadline_at: f.c.now() + 60_000,
      evidence: { attempt: prepared.attemptId },
    });
    const client = new StripeClient({
      key: "sk_test_abcdefghijklmnopqrstuvwxyz",
      mode: "test",
      fetchImpl: async () => {
        throw new Error("Stripe must not be called without a session id");
      },
    });
    const result = await checkoutExpiryHandler({
      client,
      reader: {
        getCheckoutSession: async () => ({ kind: "absent" }),
        getSubscription: async () => ({ kind: "absent" }),
        getInvoice: async () => ({ kind: "absent" }),
      },
    }).run({
      store: f.store,
      op,
      instance: (await f.store.getInstance(f.instanceId))!,
      asset: (await f.store.assetForInstance(f.instanceId))!,
      fence: { id: op.id, version: op.version, holder: "test" },
      budget: new RemoteBudget(
        f.c.now() + 300_000,
        f.c.now() + 300_000,
        f.c.now,
      ),
      now: f.c.now(),
      report: () => {},
      audit: async () => {},
    });
    expect(result.kind).toBe("done");
    expect((await attemptById(f.store, prepared.attemptId))?.state).toBe(
      "expired",
    );
  });

  test("cancel -> reinstate -> cancel starts a fresh timeline with fresh ids", async () => {
    const f = await fixture();
    const prepared = await prepareReinstatementCheckout(
      f.store,
      f.reservation.reservation.account_id,
      f.instanceId,
      f.c.now(),
    );
    if (!prepared.ok) throw new Error(prepared.reason);
    await recordReinstatementSession(f.store, prepared, "cs_second_cancel");
    await f.store.sqlRun(
      "insert into schema_meta (key, value) values ($1, $2) on conflict (key) do update set value=excluded.value",
      [CANCELLATION_POLICY_CUTOVER_KEY, String(ENDED - 1)],
    );
    await f.store.tx(() =>
      applyEventAtReadVersion(f.store, {
        eventId: "evt-second-live",
        eventType: "checkout.session.completed",
        eventCreated: f.c.now(),
        now: f.c.now(),
        subscription: {
          id: "sub-second",
          customerId: "cus-same",
          status: "active",
          currentPeriodEnd: ENDED + 2 * RETENTION_MS,
          cancelAtPeriodEnd: false,
          endedAt: null,
          canceledAt: null,
          cancellationReason: null,
          discount: null,
          latestInvoiceId: null,
          metadata: {
            isomux_account: prepared.account.id,
            isomux_email: prepared.account.email,
            isomux_instance: f.instanceId,
            isomux_reinstatement: prepared.attemptId,
          },
          livemode: false,
        },
      }),
    );
    expect(
      await f.store.sqlGet<{ instance_id: string | null }>(
        "select instance_id from subscriptions where id='sub-second'",
      ),
    ).toEqual({ instance_id: f.instanceId });
    const secondEnd = ENDED + RETENTION_MS / 2;
    f.c.set(secondEnd);
    await f.store.sqlRun(
      "update subscriptions set status='canceled', ended_at=$1, cancellation_reason=$2 where id='sub-second'",
      [secondEnd, CUSTOMER_CANCELLATION_REASON],
    );
    // Provider truth for the second episode says the box is live again.
    const inst = (await f.store.getInstance(f.instanceId))!;
    await f.store.casInstance(inst.id, inst.version, { service_state: "live" });
    const secondTick = await lifecycleTick(f.store, f.c.now());
    expect(secondTick.opened).toBe(1);
    expect(
      (await f.store.operationsFor(f.instanceId)).some(
        (op) =>
          op.id === lifecycleOperationId("power_off", "sub-second", secondEnd),
      ),
    ).toBe(true);
  });
});

// ------------------------------------------------- the office page's request
//
// reinstateOffice is what /api/reinstate calls. A refusal the customer may read
// goes out with its code, so the page can word it; any other refusal becomes
// an opaque failure with a reference. That holds for BOTH prepare calls: the
// first, and the one after Stripe says the earlier session expired.

describe("the office page's reinstate request", () => {
  const STORE_SLOT = Symbol.for("isomux.control-plane.web.store");
  const realFetch = globalThis.fetch;

  afterEach(() => {
    delete (globalThis as { [STORE_SLOT]?: unknown })[STORE_SLOT];
    globalThis.fetch = realFetch;
    delete process.env.AUTH_URL;
    delete process.env.CONTROL_PLANE_ENTRY_PRICE_ID;
    delete process.env.CONTROL_PLANE_STRIPE_MODE;
    delete process.env.STRIPE_TEST_SECRET_KEY;
  });

  /** The facade over this fixture's store, with Stripe answering every read of
   * the earlier session as `status`, after running `meanwhile` - a change that
   * lands while the facade waits on Stripe. */
  async function facadeOver(
    f: Awaited<ReturnType<typeof fixture>>,
    stripe?: {
      status: string;
      meanwhile?: () => Promise<void>;
      /** The answer to every read of a coupon. */
      coupon?: () => Response;
    },
  ): Promise<string[]> {
    (globalThis as { [STORE_SLOT]?: { opening?: Promise<Store> } })[
      STORE_SLOT
    ] = { opening: Promise.resolve(f.store) };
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
      calls.push(`${init?.method ?? "GET"} ${new URL(requestUrl).pathname}`);
      if (!stripe) return new Response("unexpected", { status: 400 });
      if (stripe.coupon && calls.at(-1)!.startsWith("GET /v1/coupons/"))
        return stripe.coupon();
      await stripe.meanwhile?.();
      return new Response(
        JSON.stringify({
          id: "cs_earlier",
          status: stripe.status,
          url: null,
          expires_at: Math.floor((f.c.now() + 60_000) / 1000),
          livemode: false,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;
    return calls;
  }

  /** An attempt whose Checkout session is already open at Stripe. */
  async function withEarlierSession(f: Awaited<ReturnType<typeof fixture>>) {
    const prepared = await prepareReinstatementCheckout(
      f.store,
      f.reservation.reservation.account_id,
      f.instanceId,
      f.c.now(),
    );
    if (!prepared.ok) throw new Error(prepared.reason);
    await recordReinstatementSession(f.store, prepared, "cs_earlier");
  }

  const tooLate = async (f: Awaited<ReturnType<typeof fixture>>) => {
    f.c.set(ENDED + RETENTION_MS);
  };
  const noStripeCustomer = async (f: Awaited<ReturnType<typeof fixture>>) => {
    await f.store.sqlRun(
      "update accounts set stripe_customer_id=null where id=$1",
      [f.reservation.reservation.account_id],
    );
  };

  /** reinstateOffice for the fixture's office, in Spanish, with the server
   * log captured. */
  async function reinstate(f: Awaited<ReturnType<typeof fixture>>) {
    const logged: string[] = [];
    const realError = console.error;
    console.error = (...parts: unknown[]) => {
      logged.push(parts.map(String).join(" "));
    };
    try {
      const result = await reinstateOffice(
        "es",
        f.reservation.reservation.account_id,
        f.instanceId,
      );
      return { result, logged };
    } finally {
      console.error = realError;
    }
  }

  test.each([
    ["the first prepare", false],
    ["the prepare after the earlier session expired", true],
  ] as const)(
    "a customer refusal from %s goes to the page with its code, and logs nothing",
    async (_name, afterExpiry) => {
      const f = await fixture();
      let calls: string[];
      if (afterExpiry) {
        await withEarlierSession(f);
        calls = await facadeOver(f, {
          status: "expired",
          meanwhile: () => tooLate(f),
        });
      } else {
        await tooLate(f);
        calls = await facadeOver(f);
      }
      const { result, logged } = await reinstate(f);
      // With an earlier session, Stripe was asked about it, so this is the
      // second prepare's refusal.
      expect(calls).toEqual(
        afterExpiry ? ["GET /v1/checkout/sessions/cs_earlier"] : [],
      );
      expect(result).toEqual({
        ok: false,
        code: "too_late",
        reason: REINSTATEMENT_REFUSAL_WORDS.too_late,
      });
      expect(logged.filter((l) => l.includes("customer-error"))).toEqual([]);
    },
  );

  test.each([
    ["the first prepare", false],
    ["the prepare after the earlier session expired", true],
  ] as const)(
    "a configuration refusal from %s reaches the customer as a translated failure with a reference, and no code",
    async (_name, afterExpiry) => {
      const f = await fixture();
      let calls: string[];
      if (afterExpiry) {
        await withEarlierSession(f);
        calls = await facadeOver(f, {
          status: "expired",
          meanwhile: () => noStripeCustomer(f),
        });
      } else {
        await noStripeCustomer(f);
        calls = await facadeOver(f);
      }
      const { result, logged } = await reinstate(f);
      expect(calls).toEqual(
        afterExpiry ? ["GET /v1/checkout/sessions/cs_earlier"] : [],
      );
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(Object.keys(result).sort()).toEqual(["ok", "reason"]);
      expect(result.reason).toStartWith(
        `${translatorFor("es").t("errors.paymentsConfiguration", { support: SUPPORT_EMAIL })} `,
      );
      const reference = /PAY-[0-9A-F]{10}/.exec(result.reason)?.[0];
      expect(reference).toBeDefined();
      // Support finds the internal reason, and who it happened to, by the
      // reference the customer pastes.
      const line = logged.find((l) => l.includes(reference!));
      expect(line).toBeDefined();
      expect(line).toContain("we could not prove the original Stripe customer");
      expect(line).toContain(`account=${f.reservation.reservation.account_id}`);
      expect(line).toContain(`instance=${f.instanceId}`);
    },
  );

  // The office keeps the code it was set up with, and there is no field to
  // change it in, so only support can help (task b736939a).
  test("a promotional code that no longer works sends the reader to support, with a reference", async () => {
    const f = await fixture();
    await f.store.sqlRun(
      "update name_reservations set coupon_id='LAUNCH 50' where instance_id=$1",
      [f.instanceId],
    );
    await withEarlierSession(f);
    const calls = await facadeOver(f, {
      status: "expired",
      coupon: () => Response.json({ error: {} }, { status: 404 }),
    });
    const { result, logged } = await reinstate(f);
    expect(calls).toEqual([
      "GET /v1/checkout/sessions/cs_earlier",
      "GET /v1/coupons/LAUNCH%2050",
    ]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(Object.keys(result).sort()).toEqual(["ok", "reason"]);
    expect(result.reason).toStartWith(
      `${translatorFor("es").t("errors.couponRefusedHeld", { support: SUPPORT_EMAIL })} `,
    );
    const reference = /PAY-[0-9A-F]{10}/.exec(result.reason)?.[0];
    expect(reference).toBeDefined();
    const line = logged.find((l) => l.includes(reference!));
    expect(line).toContain("LAUNCH 50");
    expect(line).toContain("no such coupon");
    expect(line).toContain(`instance=${f.instanceId}`);
  });

  test("a stop of new sign-ups does not hold it back: the payment page is made", async () => {
    const f = await fixture();
    await f.store.tx(() =>
      stopSignupsIn(f.store, { by: "sre", reason: "full" }),
    );
    const calls = await facadeOver(f, { status: "open" });
    await reinstate(f);
    expect(calls).toContain("POST /v1/checkout/sessions");
  });

  test("a payment Stripe already completed is still being reconciled, in the reader's language", async () => {
    const f = await fixture();
    await withEarlierSession(f);
    const calls = await facadeOver(f, { status: "complete" });
    const result = await reinstateOffice(
      "es",
      f.reservation.reservation.account_id,
      f.instanceId,
    );
    expect(calls).toEqual(["GET /v1/checkout/sessions/cs_earlier"]);
    // Read from the Spanish catalog itself, so a translator that fell back to
    // English could not pass.
    const spanish = (spanishCatalog as Record<string, string>)[
      "errors.reinstatementReconciling"
    ];
    expect(result).toMatchObject({ ok: false, reason: spanish });
    expect(typeof spanish).toBe("string");
    expect(spanish).not.toBe(
      (englishCatalog as Record<string, string>)[
        "errors.reinstatementReconciling"
      ],
    );
  });
});

// WHO MAY READ A REFUSAL is decided where the refusal is written. A refusal
// about this deployment ("configuration") must never reach the customer as
// words, and carries no code; one about their request ("customer") does, with
// the code the office page words it by.
describe("each prepare refusal says who may read it", () => {
  type Fixture = Awaited<ReturnType<typeof fixture>>;
  const cases: [
    string,
    /** Arranges the refusal; returns the account that asks, if not the owner. */
    (f: Fixture) => Promise<string | void>,
    Extract<PreparedReinstatement, { ok: false }>,
  ][] = [
    [
      "another account's office",
      async (f) =>
        (await accountForDevSignIn(f.store, "other@example.test")).id,
      {
        ok: false,
        kind: "customer",
        code: "office_not_found",
        reason: REINSTATEMENT_REFUSAL_WORDS.office_not_found,
      },
    ],
    [
      "a retention period that has ended",
      async (f) => {
        f.c.set(ENDED + RETENTION_MS);
      },
      {
        ok: false,
        kind: "customer",
        code: "too_late",
        reason: REINSTATEMENT_REFUSAL_WORDS.too_late,
      },
    ],
    [
      "an office already reinstated",
      async (f) => {
        const first = await prepareReinstatementCheckout(
          f.store,
          f.reservation.account.id,
          f.instanceId,
          f.c.now(),
        );
        if (!first.ok) throw new Error(first.reason);
        await f.store.sqlRun(
          "update reinstatement_attempts set state='accepted' where id=$1",
          [first.attemptId],
        );
      },
      {
        ok: false,
        kind: "customer",
        code: "already_reinstated",
        reason: REINSTATEMENT_REFUSAL_WORDS.already_reinstated,
      },
    ],
    [
      "an account with no Stripe customer",
      async (f) => {
        await f.store.sqlRun(
          "update accounts set stripe_customer_id=null where id=$1",
          [f.reservation.account.id],
        );
      },
      {
        ok: false,
        kind: "configuration",
        reason: "we could not prove the original Stripe customer",
      },
    ],
    [
      "a retained plan that is no longer offered",
      async (f) => {
        await f.store.sqlRun(
          "update name_reservations set plan='retired-plan' where instance_id=$1",
          [f.instanceId],
        );
      },
      {
        ok: false,
        kind: "configuration",
        reason: "this retained plan is no longer configured",
      },
    ],
  ];
  for (const [label, arrange, expected] of cases) {
    test(`${label} is a ${expected.kind} refusal${"code" in expected ? ` with code ${expected.code}` : ", with no code"}`, async () => {
      const f = await fixture();
      const asker = (await arrange(f)) ?? f.reservation.account.id;
      const prepared = await prepareReinstatementCheckout(
        f.store,
        asker,
        f.instanceId,
        f.c.now(),
      );
      expect(prepared).toEqual(expected);
      // toEqual skips an undefined property; a configuration refusal must not
      // carry the key at all.
      expect(Object.keys(prepared).sort()).toEqual(
        Object.keys(expected).sort(),
      );
    });
  }
});

// A subscription Stripe ended (task 4f950673; Nil, 2026-12-05): the hosted
// promise is that restarting the subscription before the deletion date brings
// the same office back. The box was powered off by dunning.ts's end arm
// (episode end-<subscription>); the payment lifecycle names the date, and the
// reinstatement's fence is that same date.
describe("restarting a subscription Stripe ended", () => {
  const OFF = ENDED + 60 * 60_000;
  const SENT = OFF + 60_000;
  /** The payment deletion date: 14 days after the mail went out. */
  const DUE = SENT + RETENTION_MS;
  const EPE = "end-sub-old";

  async function endedFixture(
    over: {
      reason?: string | null;
      powerOffStatus?: "succeeded" | "pending";
      suspensionSubscription?: string;
    } = {},
  ) {
    const f = await fixture(SENT + DAY);
    // The signup's 7-day key window falls due inside these timelines and would
    // wake the schedule on its own; these cases read only the payment arm.
    await f.store.sqlRun(
      "update instances set access_window_expires_at = null where id = $1",
      [f.instanceId],
    );
    // The same office, but its subscription ended by Stripe and its box went
    // off through the payment lifecycle, not the cancellation one.
    await f.store.sqlRun(
      "delete from operations where instance_id = $1 and kind = 'power_off'",
      [f.instanceId],
    );
    await f.store.sqlRun(
      "update subscriptions set cancellation_reason = $1, cancellation_policy = 'legacy', " +
        "cancel_at_period_end = 0, episode_state = 'suspension_requested', episode_id = $2 " +
        "where id = 'sub-old'",
      [over.reason === undefined ? "payment_disputed" : over.reason, EPE],
    );
    const stamp = {
      reason: "dunning",
      subscription: over.suspensionSubscription ?? "sub-old",
      episode: EPE,
    };
    await f.store.enqueue({
      id: suspensionOperationId(EPE),
      instance_id: f.instanceId,
      kind: "power_off",
      status: over.powerOffStatus ?? "succeeded",
      inactivity_deadline_at: 0,
      absolute_deadline_at: 0,
      evidence:
        (over.powerOffStatus ?? "succeeded") === "succeeded"
          ? { ...stamp, poweredOff: true, poweredOffAt: OFF }
          : stamp,
    });
    await f.store.enqueue({
      id: paymentOperationId("payment_notice", EPE),
      instance_id: f.instanceId,
      kind: "payment_notice",
      status: "succeeded",
      inactivity_deadline_at: 0,
      absolute_deadline_at: 0,
      evidence: {
        reason: PAYMENT_LIFECYCLE_REASON,
        subscription: "sub-old",
        episode: EPE,
        deletesAt: OFF + RETENTION_MS,
        ended: true,
        sent: true,
        sentAt: SENT,
      },
    });
    // The operator's billing row, raised by the end arm itself: the end event
    // applied (the power-off above already exists, so it opens nothing more).
    await f.store.tx(() =>
      applyEventAtReadVersion(f.store, {
        eventId: "evt-end",
        eventType: "customer.subscription.deleted",
        eventCreated: OFF - 60_000,
        now: f.c.now(),
        subscription: {
          id: "sub-old",
          customerId: "cus-same",
          status: "canceled",
          currentPeriodEnd: ENDED,
          cancelAtPeriodEnd: false,
          endedAt: ENDED,
          canceledAt: ENDED - 1,
          cancellationReason:
            over.reason === undefined ? "payment_disputed" : over.reason,
          discount: null,
          latestInvoiceId: null,
          metadata: {},
          livemode: false,
        },
      }),
    );
    return f;
  }

  const closedOf = async (store: Store) =>
    (await store.sqlGet<SubscriptionRow>(
      "select * from subscriptions where id='sub-old'",
    ))!;
  const eligibleAt = async (
    f: Awaited<ReturnType<typeof endedFixture>>,
    now: number,
  ) =>
    checkReinstatementEligibility(f.store, {
      reservation: f.reservation.reservation,
      closed: await closedOf(f.store),
      now,
    });
  const schedule = (store: Store, now: number) =>
    store.workSchedule(now, GRACE_MS, RETENTION_MS, {
      providerConfigured: false,
      provisioningConfigured: true,
      checkoutConfigured: true,
      cadenceConfigured: true,
      livenessConfigured: false,
      staleProvisioningMs: 30 * 60_000,
      staleProvisioningReason: "stalled",
    });
  const deletionRows = async (store: Store, instanceId: string) =>
    (await store.operationsFor(instanceId))
      .filter((op) => ["cancel_asset", "remove_dns"].includes(op.kind))
      .map((op) => op.id);

  test.each(["payment_disputed", "payment_failed", null])(
    "ended (%p): eligible until the deletion date, which is the attempt's fence",
    async (reason) => {
      const f = await endedFixture({ reason });
      expect(await eligibleAt(f, f.c.now())).toMatchObject({ ok: true });
      expect(await eligibleAt(f, DUE - 1)).toMatchObject({ ok: true });
      expect(await eligibleAt(f, DUE)).toMatchObject({
        ok: false,
        code: "too_late",
      });
      const prepared = await prepareReinstatementCheckout(
        f.store,
        f.reservation.reservation.account_id,
        f.instanceId,
        f.c.now(),
      );
      expect(prepared).toMatchObject({ ok: true });
      if (!prepared.ok) return;
      // Not ended_at + 14 days: the date the payment lifecycle deletes at.
      expect(ENDED + RETENTION_MS).not.toBe(DUE);
      expect(
        (await attemptById(f.store, prepared.attemptId))?.fence_expires_at,
      ).toBe(DUE);
    },
  );

  test("no proven power-off for THIS subscription, no restart", async () => {
    for (const over of [
      { powerOffStatus: "pending" as const },
      { suspensionSubscription: "sub-other" },
    ]) {
      await releaseTestStores();
      const f = await endedFixture(over);
      expect([over, await eligibleAt(f, f.c.now())]).toMatchObject([
        over,
        { ok: false, code: "power_off_not_proven" },
      ]);
    }
  });

  test("a restart Stripe accepts brings the same office back: powered on, never deleted, the billing row cleared, the schedule idle", async () => {
    const f = await endedFixture();
    const prepared = await prepareReinstatementCheckout(
      f.store,
      f.reservation.reservation.account_id,
      f.instanceId,
      f.c.now(),
    );
    if (!prepared.ok) throw new Error(prepared.reason);
    await recordReinstatementSession(f.store, prepared, "cs_end");
    await f.store.tx(() =>
      applyEventAtReadVersion(f.store, {
        eventId: "evt-restart",
        eventType: "checkout.session.completed",
        eventCreated: f.c.now(),
        now: f.c.now(),
        subscription: {
          id: "sub-new",
          customerId: "cus-same",
          status: "active",
          currentPeriodEnd: DUE + 30 * DAY,
          cancelAtPeriodEnd: false,
          endedAt: null,
          canceledAt: null,
          cancellationReason: null,
          discount: null,
          latestInvoiceId: null,
          metadata: {
            isomux_account: prepared.account.id,
            isomux_email: prepared.account.email,
            isomux_instance: f.instanceId,
            isomux_reinstatement: prepared.attemptId,
          },
          livemode: false,
        },
      }),
    );
    expect((await attemptById(f.store, prepared.attemptId))?.state).toBe(
      "accepted",
    );
    expect(
      (await f.store.operationsFor(f.instanceId)).some(
        (op) => op.kind === "power_on",
      ),
    ).toBe(true);

    f.c.set(DUE + DAY);
    // Both subscriptions were refreshed: the billing row alone decides below.
    await markSubscriptionsRefreshed(f.store);
    // The open billing row of a reinstated office is work: the schedule wakes
    // the pass that clears it.
    expect((await schedule(f.store, f.c.now())).cadenceDue).toBe(true);
    await lifecycleTick(f.store, f.c.now());
    expect(await deletionRows(f.store, f.instanceId)).toEqual([]);
    expect(
      (await f.store.openReasons(f.instanceId))
        .filter((r) => r.source_op_id === "sub-old")
        .map((r) => r.reason),
    ).toEqual([]);
    expect((await schedule(f.store, f.c.now())).cadenceDue).toBe(false);

    // A late event for the old subscription (Stripe retries a failed delivery
    // for days) must not raise its row again on the reinstated office: the
    // warning is raised once per subscription, ever.
    await f.store.tx(() =>
      applyEventAtReadVersion(f.store, {
        eventId: "evt-old-late",
        eventType: "invoice.payment_failed",
        eventCreated: f.c.now(),
        now: f.c.now(),
        subscription: {
          id: "sub-old",
          customerId: "cus-same",
          status: "canceled",
          currentPeriodEnd: ENDED,
          cancelAtPeriodEnd: false,
          endedAt: ENDED,
          canceledAt: ENDED - 1,
          cancellationReason: "payment_disputed",
          discount: null,
          latestInvoiceId: null,
          metadata: {},
          livemode: false,
        },
      }),
    );
    // The enabling condition: the late event was applied, not skipped.
    expect(
      (await f.store.sqlGet<{ last_event_id: string }>(
        "select last_event_id from subscriptions where id = 'sub-old'",
      ))!.last_event_id,
    ).toBe("evt-old-late");
    expect(
      (await f.store.openReasons(f.instanceId))
        .filter((r) => r.source_op_id === "sub-old")
        .map((r) => r.reason),
    ).toEqual([]);
  });

  test("a restart left unpaid at the date: its Checkout is expired first, then the deletion opens", async () => {
    const f = await endedFixture();
    const prepared = await prepareReinstatementCheckout(
      f.store,
      f.reservation.reservation.account_id,
      f.instanceId,
      f.c.now(),
    );
    if (!prepared.ok) throw new Error(prepared.reason);
    await recordReinstatementSession(f.store, prepared, "cs_unpaid");
    const expiry = checkoutExpiryOperationId(prepared.attemptId);

    f.c.set(DUE - 1);
    await lifecycleTick(f.store, f.c.now());
    expect(await f.store.getOperation(expiry)).toBeNull();
    expect(await deletionRows(f.store, f.instanceId)).toEqual([]);

    f.c.set(DUE);
    expect((await schedule(f.store, f.c.now())).cadenceDue).toBe(true);
    await lifecycleTick(f.store, f.c.now());
    expect((await f.store.getOperation(expiry))?.kind).toBe("expire_checkout");
    expect(await deletionRows(f.store, f.instanceId)).toEqual([]);
    expect((await schedule(f.store, f.c.now())).cadenceDue).toBe(false);

    // The expiry proven, as its handler leaves it.
    await f.store.sqlRun(
      "update operations set status = 'succeeded', version = version + 1 where id = $1",
      [expiry],
    );
    await f.store.sqlRun(
      "update reinstatement_attempts set state = 'expired', version = version + 1 where id = $1",
      [prepared.attemptId],
    );
    expect((await schedule(f.store, f.c.now())).cadenceDue).toBe(true);
    await lifecycleTick(f.store, f.c.now());
    expect((await deletionRows(f.store, f.instanceId)).sort()).toEqual(
      [
        paymentOperationId("cancel_asset", EPE),
        paymentOperationId("remove_dns", EPE),
      ].sort(),
    );
  });
});
