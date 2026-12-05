// The refresh of linked subscriptions from Stripe (task be694469), over a real
// store and a fake Stripe. Found by the TLA+ provisioning model
// (formal/provisioning, gap-dropped-end): once a subscription is linked, a
// missed customer.subscription.deleted left the cache saying active for good.
//
// What is held here:
//   - a refresh does what the missed event would have done (the customer's
//     cancellation reaches the lifecycle, Stripe's own end suspends, a
//     recovery resumes, exhaustion suspends), under its own actor;
//   - a refresh that sees nothing new writes nothing;
//   - a 404 is never read as a cancellation (no event names the subscription,
//     so it is a key or account problem, and inferring an end would power off
//     every office);
//   - a Stripe outage costs one GET per retry delay, not one per row;
//   - every row a pass examines leaves the due set, so the cadence cannot spin;
//   - a snapshot read against an old version is refused (the stale guard).

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { Store } from "../store.ts";
import { PROVISIONER_GRANTS } from "../roles.ts";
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
import { applyEventAtReadVersion } from "../testing/stripe-apply.ts";
import {
  CUSTOMER_CANCELLATION_REASON,
  GRACE_MS,
  lifecycleOperationId,
  RETENTION_MS,
} from "../lifecycle.ts";
import { lifecycleTick } from "../lifecycle-tick.ts";
import { resumeOperationId } from "../resume.ts";
import {
  ensureAccount,
  getSubscription,
  insertSubscription,
  listEvents,
  readSubscriptionVersion,
  type SubscriptionRow,
} from "./billing-store.ts";
import { suspensionOperationId } from "./dunning.ts";
import {
  applyEvent,
  applyRefreshedSubscription,
  REFRESH_ACTOR,
  StaleStripeSnapshot,
  WEBHOOK_ACTOR,
} from "./reconcile.ts";
import type { ReadResult, StripeObjectReader } from "./reader.ts";
import {
  MalformedStripeObject,
  type InvoiceSnapshot,
  type SessionSnapshot,
  type SubscriptionSnapshot,
} from "./shapes.ts";
import {
  REFRESH_RETRY_MS,
  refreshLinkedSubscriptions,
  SUBSCRIPTION_REFRESH_BATCH,
  SUBSCRIPTION_REFRESH_BUDGET_MS,
  SUBSCRIPTION_REFRESH_INTERVAL_MS,
} from "./subscription-refresh.ts";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2027-02-01T10:00:00Z");
/** The instant Stripe ended the subscription, before NOW. */
const ENDED = NOW - DAY;

afterEach(async () => {
  await releaseTestStores();
}, PG_TEST_HOOK_TIMEOUT_MS);

function clock(start: number) {
  const state = { t: start };
  return { now: () => state.t, set: (t: number) => (state.t = t) };
}

// --------------------------------------------------------------- fake Stripe

class FakeStripe implements StripeObjectReader {
  readonly subscriptions = new Map<string, SubscriptionSnapshot>();
  readonly invoices = new Map<string, InvoiceSnapshot>();
  /** Subscription ids whose GET answers unavailable. */
  readonly unavailable = new Set<string>();
  /** Invoice ids whose GET answers unavailable. */
  readonly unavailableInvoices = new Set<string>();
  /** Subscription ids whose GET throws a malformed-object refusal. */
  readonly malformed = new Set<string>();
  readonly calls: string[] = [];
  /** Runs inside each subscription GET, before it answers: what another
   * writer does while this fetch is in flight. */
  onSubscription: (id: string) => Promise<void> | void = () => {};

  async getSubscription(id: string): Promise<ReadResult<SubscriptionSnapshot>> {
    this.calls.push(`subscription:${id}`);
    await this.onSubscription(id);
    if (this.malformed.has(id)) {
      throw new MalformedStripeObject(`subscription ${id} is malformed`);
    }
    if (this.unavailable.has(id)) {
      return { kind: "unavailable", reason: "fake Stripe is unreachable" };
    }
    const object = this.subscriptions.get(id);
    return object ? { kind: "ok", object } : { kind: "absent" };
  }

  async getInvoice(id: string): Promise<ReadResult<InvoiceSnapshot>> {
    this.calls.push(`invoice:${id}`);
    if (this.unavailableInvoices.has(id)) {
      return { kind: "unavailable", reason: "fake Stripe is unreachable" };
    }
    const object = this.invoices.get(id);
    return object ? { kind: "ok", object } : { kind: "absent" };
  }

  async getCheckoutSession(id: string): Promise<ReadResult<SessionSnapshot>> {
    this.calls.push(`session:${id}`);
    return { kind: "absent" };
  }

  subscriptionGets(): string[] {
    return this.calls.filter((c) => c.startsWith("subscription:"));
  }
}

function snapshot(
  id: string,
  over: Partial<SubscriptionSnapshot> = {},
): SubscriptionSnapshot {
  return {
    id,
    customerId: `cus_${id}`,
    status: "active",
    currentPeriodEnd: NOW + 20 * DAY,
    cancelAtPeriodEnd: false,
    endedAt: null,
    canceledAt: null,
    cancellationReason: null,
    discount: null,
    latestInvoiceId: null,
    metadata: {},
    livemode: false,
    ...over,
  };
}

function exhaustedInvoice(id: string, subscriptionId: string): InvoiceSnapshot {
  return {
    id,
    subscriptionId,
    customerId: `cus_${subscriptionId}`,
    status: "open",
    amountDue: 550,
    attemptCount: 4,
    nextPaymentAttempt: null,
    paid: false,
    livemode: false,
  };
}

// ------------------------------------------------------------------ fixtures

/** A live office with an active provider asset. */
async function office(
  store: Store,
  instanceId: string,
  serviceState: "live" | "suspended" | "deprovisioned" = "live",
): Promise<void> {
  await store.createInstance({
    id: instanceId,
    run_id: null,
    name: `${instanceId}.test.isomux.app`,
    plan: "V153",
    region: "EU",
    service_state: serviceState,
    goal: "live",
    access_window_expires_at: null,
  });
  await store.createAsset({
    id: `asset-${instanceId}`,
    instance_id: instanceId,
    provider: "contabo",
    provider_id: `prov-${instanceId}`,
    intent_id: null,
    asset_state: "active",
    ipv4: "169.58.97.2",
    service_ends_at: null,
    host_key_fingerprint: null,
    next_reconcile_at: NOW + 365 * DAY,
  });
}

/** A cached subscription row, linked unless instanceId is null. */
async function row(
  store: Store,
  id: string,
  instanceId: string | null,
  over: Partial<Parameters<typeof insertSubscription>[1]> = {},
): Promise<void> {
  await store.tx(async () => {
    const account = await ensureAccount(store, {
      id: `acct-${id}`,
      email: `${id}@example.test`,
    });
    await insertSubscription(store, {
      id,
      account_id: account.id,
      instance_id: instanceId,
      stripe_customer_id: `cus_${id}`,
      status: "active",
      current_period_end: NOW + 20 * DAY,
      cancel_at_period_end: 0,
      ended_at: null,
      canceled_at: null,
      cancellation_reason: null,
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
      ...over,
    });
  });
}

/** A linked row whose cache already holds exactly `snap`, written the way
 * production writes it (one applied event). */
async function cachedFromEvent(
  store: Store,
  snap: SubscriptionSnapshot,
  instanceId: string,
): Promise<SubscriptionRow> {
  await office(store, instanceId);
  await row(store, snap.id, instanceId);
  await store.tx(() =>
    applyEventAtReadVersion(store, {
      eventId: `evt_seed_${snap.id}`,
      eventType: "customer.subscription.updated",
      eventCreated: NOW - DAY,
      subscription: snap,
      now: NOW - DAY,
    }),
  );
  const cached = (await getSubscription(store, snap.id))!;
  // The enabling condition: the cache says what Stripe says.
  expect(cached.status).toBe(snap.status);
  expect(cached.instance_id).toBe(instanceId);
  return cached;
}

async function auditBy(store: Store, actor: string): Promise<number> {
  return (await store.sqlGet<{ n: number }>(
    "select count(*)::int as n from audit_events where actor = $1",
    [actor],
  ))!.n;
}

async function refreshAt(store: Store, id: string): Promise<number | null> {
  const r = await store.sqlGet<{ stripe_refresh_at: string | null }>(
    "select stripe_refresh_at from subscriptions where id = $1",
    [id],
  );
  return r?.stripe_refresh_at == null ? null : Number(r.stripe_refresh_at);
}

async function setRefreshAt(
  store: Store,
  id: string,
  at: number | null,
): Promise<void> {
  await store.sqlRun(
    "update subscriptions set stripe_refresh_at = $1 where id = $2",
    [at, id],
  );
}

// ------------------------------------------------------- what a refresh does

describe("a refresh does what the missed event would have done", () => {
  test("a missed customer cancellation reaches the lifecycle, which then powers the office off", async () => {
    const c = clock(NOW);
    const store = await openTestStore(c.now);
    await cachedFromEvent(
      store,
      snapshot("sub_1", {
        cancelAtPeriodEnd: true,
        canceledAt: ENDED - 10 * DAY,
        cancellationReason: CUSTOMER_CANCELLATION_REASON,
      }),
      "inst-1",
    );
    const powerOff = lifecycleOperationId("power_off", "sub_1", ENDED);
    // Without the refresh the lifecycle sees nothing to do, however late it is.
    c.set(ENDED + GRACE_MS);
    await lifecycleTick(store, c.now());
    expect(await store.getOperation(powerOff)).toBeNull();
    c.set(NOW);

    const stripe = new FakeStripe();
    stripe.subscriptions.set(
      "sub_1",
      snapshot("sub_1", {
        status: "canceled",
        endedAt: ENDED,
        canceledAt: ENDED - 10 * DAY,
        cancellationReason: CUSTOMER_CANCELLATION_REASON,
      }),
    );
    const eventsBefore = (await listEvents(store)).length;
    const summary = await refreshLinkedSubscriptions(store, stripe, NOW);
    expect(summary).toMatchObject({ examined: 1, changed: 1, failed: 0 });

    const after = (await getSubscription(store, "sub_1"))!;
    expect(after.status).toBe("canceled");
    expect(after.ended_at).toBe(ENDED);
    // No invented Stripe event: the ledger and the last-event evidence stay.
    expect((await listEvents(store)).length).toBe(eventsBefore);
    expect(after.last_event_id).toBe("evt_seed_sub_1");
    expect(await auditBy(store, REFRESH_ACTOR)).toBeGreaterThan(0);

    c.set(ENDED + GRACE_MS);
    await lifecycleTick(store, c.now());
    expect((await store.getOperation(powerOff))?.kind).toBe("power_off");
  });

  test("an end Stripe made for a failed payment requests the suspension, under the refresh's actor", async () => {
    const store = await openTestStore(() => NOW);
    await cachedFromEvent(store, snapshot("sub_1"), "inst-1");
    const webhookAudits = await auditBy(store, WEBHOOK_ACTOR);
    const stripe = new FakeStripe();
    stripe.subscriptions.set(
      "sub_1",
      snapshot("sub_1", {
        status: "canceled",
        endedAt: ENDED,
        canceledAt: ENDED,
        cancellationReason: "payment_failed",
      }),
    );

    expect(await refreshLinkedSubscriptions(store, stripe, NOW)).toMatchObject({
      changed: 1,
      failed: 0,
    });
    const op = await store.getOperation(suspensionOperationId("end-sub_1"));
    expect(op?.kind).toBe("power_off");
    expect(
      (await store.openReasons("inst-1")).map((r) => r.severity),
    ).toContain("warning");
    // Every row this pass wrote names the refresh, none the webhook.
    expect(await auditBy(store, WEBHOOK_ACTOR)).toBe(webhookAudits);
    expect(await auditBy(store, REFRESH_ACTOR)).toBeGreaterThan(0);
  });

  test("exhaustion seen through the latest invoice requests the dunning suspension", async () => {
    const store = await openTestStore(() => NOW);
    await office(store, "inst-1");
    await row(store, "sub_1", "inst-1", {
      status: "past_due",
      latest_invoice_id: "in_9",
      payment_failures: 2,
      episode_id: "dun-evt_1",
      episode_state: "open",
    });
    const stripe = new FakeStripe();
    stripe.subscriptions.set(
      "sub_1",
      snapshot("sub_1", { status: "unpaid", latestInvoiceId: "in_9" }),
    );
    stripe.invoices.set("in_9", exhaustedInvoice("in_9", "sub_1"));

    expect(await refreshLinkedSubscriptions(store, stripe, NOW)).toMatchObject({
      changed: 1,
      failed: 0,
    });
    expect(stripe.calls).toContain("invoice:in_9");
    expect(
      (await store.getOperation(suspensionOperationId("dun-evt_1")))?.kind,
    ).toBe("power_off");
    expect((await getSubscription(store, "sub_1"))?.episode_state).toBe(
      "suspension_requested",
    );
  });

  test("a healthy subscription costs one GET: no invoice is fetched", async () => {
    const store = await openTestStore(() => NOW);
    await cachedFromEvent(
      store,
      snapshot("sub_1", { latestInvoiceId: "in_1" }),
      "inst-1",
    );
    const stripe = new FakeStripe();
    stripe.subscriptions.set(
      "sub_1",
      snapshot("sub_1", { latestInvoiceId: "in_1" }),
    );
    await refreshLinkedSubscriptions(store, stripe, NOW);
    expect(stripe.calls).toEqual(["subscription:sub_1"]);
  });

  test("a recovery after a dunning suspension closes the episode and resumes the office", async () => {
    const store = await openTestStore(() => NOW);
    const episode = "dun-evt_9";
    await office(store, "inst-1", "suspended");
    await store.enqueue({
      id: suspensionOperationId(episode),
      instance_id: "inst-1",
      kind: "power_off",
      status: "succeeded",
      inactivity_deadline_at: 0,
      absolute_deadline_at: 0,
      evidence: {
        reason: "dunning",
        subscription: "sub_1",
        episode,
        poweredOff: true,
        poweredOffAt: NOW - 3 * DAY,
      },
    });
    await row(store, "sub_1", "inst-1", {
      status: "unpaid",
      payment_failures: 4,
      exhaustion_observed_at: NOW - 3 * DAY,
      episode_id: episode,
      episode_state: "suspension_requested",
    });
    const stripe = new FakeStripe();
    stripe.subscriptions.set("sub_1", snapshot("sub_1"));

    expect(await refreshLinkedSubscriptions(store, stripe, NOW)).toMatchObject({
      changed: 1,
      failed: 0,
    });
    const after = (await getSubscription(store, "sub_1"))!;
    expect([after.status, after.episode_state, after.payment_failures]).toEqual(
      ["active", "none", 0],
    );
    expect((await store.getOperation(resumeOperationId(episode)))?.kind).toBe(
      "power_on",
    );
    const resumeAudit = await store.sqlGet<{ actor: string }>(
      "select actor from audit_events where target = $1",
      [resumeOperationId(episode)],
    );
    expect(resumeAudit?.actor).toBe(REFRESH_ACTOR);
  });
});

describe("what a refresh leaves alone", () => {
  test("a refresh that sees nothing new writes nothing but its next due time", async () => {
    const store = await openTestStore(() => NOW);
    const snap = snapshot("sub_1", {
      latestInvoiceId: "in_1",
      currency: "usd",
    });
    const before = await cachedFromEvent(store, snap, "inst-1");
    const audits = await store.sqlGet<{ n: number }>(
      "select count(*)::int as n from audit_events",
    );
    const stripe = new FakeStripe();
    stripe.subscriptions.set("sub_1", snap);

    expect(await refreshLinkedSubscriptions(store, stripe, NOW)).toMatchObject({
      examined: 1,
      changed: 0,
      unchanged: 1,
      failed: 0,
    });
    const after = (await getSubscription(store, "sub_1"))!;
    expect(after.version).toBe(before.version);
    expect(
      await store.sqlGet<{ n: number }>(
        "select count(*)::int as n from audit_events",
      ),
    ).toEqual(audits);
    expect(await refreshAt(store, "sub_1")).toBe(
      NOW + SUBSCRIPTION_REFRESH_INTERVAL_MS,
    );
  });

  test("a subscription Stripe does not know is not read as cancelled", async () => {
    const store = await openTestStore(() => NOW);
    const before = await cachedFromEvent(store, snapshot("sub_1"), "inst-1");
    const stripe = new FakeStripe(); // knows no subscription at all
    const lines: string[] = [];

    expect(
      await refreshLinkedSubscriptions(store, stripe, NOW, (l) =>
        lines.push(l),
      ),
    ).toMatchObject({ examined: 1, changed: 0, failed: 1 });
    const after = (await getSubscription(store, "sub_1"))!;
    expect([after.status, after.ended_at, after.version]).toEqual([
      "active",
      null,
      before.version,
    ]);
    expect((await store.operationsFor("inst-1")).map((o) => o.kind)).toEqual(
      [],
    );
    expect(lines.length).toBeGreaterThan(0);
    expect(await refreshAt(store, "sub_1")).toBe(
      NOW + SUBSCRIPTION_REFRESH_INTERVAL_MS,
    );
  });

  test("ended, never-paid and unlinked rows are not fetched", async () => {
    const store = await openTestStore(() => NOW);
    await office(store, "inst-1");
    await office(store, "inst-2");
    await row(store, "sub_canceled", "inst-1", {
      status: "canceled",
      ended_at: ENDED,
      canceled_at: ENDED,
      cancellation_reason: "payment_failed",
    });
    await row(store, "sub_expired", "inst-2", {
      status: "incomplete_expired",
    });
    await row(store, "sub_unlinked", null);
    await row(store, "sub_later", "inst-2");
    await setRefreshAt(store, "sub_later", NOW + 1);
    const stripe = new FakeStripe();

    expect(await refreshLinkedSubscriptions(store, stripe, NOW)).toMatchObject({
      examined: 0,
    });
    expect(stripe.calls).toEqual([]);
    expect(await refreshAt(store, "sub_later")).toBe(NOW + 1);
  });
});

describe("an office that is gone", () => {
  // Isomux PM's ruling (task be694469): no box depends on a deprovisioned
  // office's subscription status, and an old row there (one Stripe no longer
  // knows, say) would log a failure on every pass. A suspended office still
  // has a box, so its row is still fetched.
  test("a deprovisioned office's row is not fetched and does not wake the cadence; a suspended one's is", async () => {
    const store = await openTestStore(() => NOW);
    await office(store, "inst-gone", "deprovisioned");
    await office(store, "inst-off", "suspended");
    await row(store, "sub_gone", "inst-gone");
    // The enabling condition: the gone office's row is linked and active.
    expect(await getSubscription(store, "sub_gone")).toMatchObject({
      instance_id: "inst-gone",
      status: "active",
      stripe_refresh_at: null,
    });
    const idle = await cadenceSchedule(store, NOW);
    expect([idle.cadenceDue, idle.nextDueAt]).toEqual([false, null]);

    await row(store, "sub_off", "inst-off");
    expect((await cadenceSchedule(store, NOW)).cadenceDue).toBe(true);
    const stripe = new FakeStripe();
    stripe.subscriptions.set("sub_gone", snapshot("sub_gone"));
    stripe.subscriptions.set("sub_off", snapshot("sub_off"));
    expect(await refreshLinkedSubscriptions(store, stripe, NOW)).toMatchObject({
      examined: 1,
      failed: 0,
    });
    expect(stripe.subscriptionGets()).toEqual(["subscription:sub_off"]);
    expect(await refreshAt(store, "sub_gone")).toBeNull();
  });
});

// ------------------------------------------------ outages, errors, the budget

describe("a pass is bounded", () => {
  test("the first unavailable answer ends the pass and defers every due row by the retry delay", async () => {
    const store = await openTestStore(() => NOW);
    await office(store, "inst-1");
    for (const id of ["sub_a", "sub_b", "sub_c"]) {
      await row(store, id, "inst-1");
    }
    await row(store, "sub_later", "inst-1");
    await setRefreshAt(store, "sub_later", NOW + 2 * REFRESH_RETRY_MS);
    const stripe = new FakeStripe();
    for (const id of ["sub_a", "sub_b", "sub_c", "sub_later"]) {
      stripe.unavailable.add(id);
    }

    await refreshLinkedSubscriptions(store, stripe, NOW);
    expect(stripe.subscriptionGets()).toHaveLength(1);
    for (const id of ["sub_a", "sub_b", "sub_c"]) {
      expect([id, await refreshAt(store, id)]).toEqual([
        id,
        NOW + REFRESH_RETRY_MS,
      ]);
    }
    // A row that was not due keeps its own time.
    expect(await refreshAt(store, "sub_later")).toBe(
      NOW + 2 * REFRESH_RETRY_MS,
    );
  });

  test("an unavailable invoice is an outage too: nothing is applied without it", async () => {
    const store = await openTestStore(() => NOW);
    await office(store, "inst-1");
    await row(store, "sub_1", "inst-1", {
      status: "past_due",
      latest_invoice_id: "in_9",
      payment_failures: 2,
      episode_id: "dun-evt_1",
      episode_state: "open",
    });
    const before = (await getSubscription(store, "sub_1"))!;
    const stripe = new FakeStripe();
    stripe.subscriptions.set(
      "sub_1",
      snapshot("sub_1", { status: "unpaid", latestInvoiceId: "in_9" }),
    );
    stripe.unavailableInvoices.add("in_9");

    await refreshLinkedSubscriptions(store, stripe, NOW);
    expect(stripe.calls).toContain("invoice:in_9");
    const after = (await getSubscription(store, "sub_1"))!;
    expect([after.status, after.version]).toEqual(["past_due", before.version]);
    expect(await refreshAt(store, "sub_1")).toBe(NOW + REFRESH_RETRY_MS);
  });

  test("a row whose fetch throws is counted, deferred, and does not stop the next row", async () => {
    const store = await openTestStore(() => NOW);
    await cachedFromEvent(store, snapshot("sub_a"), "inst-a");
    await cachedFromEvent(store, snapshot("sub_b"), "inst-b");
    const stripe = new FakeStripe();
    stripe.malformed.add("sub_a");
    stripe.malformed.add("sub_b");
    // Whichever row the pass takes first throws; the other is still examined.
    stripe.onSubscription = (id) => {
      if (stripe.subscriptionGets().length === 2) {
        stripe.malformed.delete(id);
        stripe.subscriptions.set(id, snapshot(id, { status: "past_due" }));
      }
    };

    expect(await refreshLinkedSubscriptions(store, stripe, NOW)).toMatchObject({
      examined: 2,
      changed: 1,
      failed: 1,
    });
    for (const id of ["sub_a", "sub_b"]) {
      expect([id, await refreshAt(store, id)]).toEqual([
        id,
        NOW + SUBSCRIPTION_REFRESH_INTERVAL_MS,
      ]);
    }
  });

  test("at most one batch of rows per pass; the rest stay due", async () => {
    const store = await openTestStore(() => NOW);
    await office(store, "inst-1");
    const total = SUBSCRIPTION_REFRESH_BATCH + 3;
    for (let i = 0; i < total; i++) await row(store, `sub_${i}`, "inst-1");
    const stripe = new FakeStripe(); // every GET answers absent: cheap, no write

    await refreshLinkedSubscriptions(store, stripe, NOW);
    expect(stripe.subscriptionGets()).toHaveLength(SUBSCRIPTION_REFRESH_BATCH);
    const stillDue = await store.sqlGet<{ n: number }>(
      "select count(*)::int as n from subscriptions where stripe_refresh_at is null",
    );
    expect(stillDue).toEqual({ n: 3 });
  });

  test("a pass stops between rows once its time budget is spent (the store's clock)", async () => {
    const c = clock(NOW);
    const store = await openTestStore(c.now);
    await office(store, "inst-1");
    for (const id of ["sub_a", "sub_b", "sub_c"]) {
      await row(store, id, "inst-1");
    }
    const stripe = new FakeStripe();
    stripe.onSubscription = () => {
      c.set(c.now() + SUBSCRIPTION_REFRESH_BUDGET_MS + 1);
    };

    await refreshLinkedSubscriptions(store, stripe, NOW);
    expect(stripe.subscriptionGets()).toHaveLength(1);
  });
});

// --------------------------------------------------------------- stale guard

describe("a snapshot applies only against the version read before its fetch", () => {
  test("a row that moved during the refresh's fetch refuses the snapshot", async () => {
    const store = await openTestStore(() => NOW);
    await cachedFromEvent(store, snapshot("sub_1"), "inst-1");
    const stripe = new FakeStripe();
    // The fetch returns what Stripe said before the newer write committed.
    stripe.subscriptions.set("sub_1", snapshot("sub_1"));
    stripe.onSubscription = async () => {
      await store.tx(() =>
        applyEventAtReadVersion(store, {
          eventId: "evt_newer",
          eventType: "customer.subscription.deleted",
          eventCreated: NOW,
          subscription: snapshot("sub_1", {
            status: "canceled",
            endedAt: ENDED,
            canceledAt: ENDED,
            cancellationReason: CUSTOMER_CANCELLATION_REASON,
          }),
          now: NOW,
        }),
      );
    };

    expect(await refreshLinkedSubscriptions(store, stripe, NOW)).toMatchObject({
      examined: 1,
      stale: 1,
      changed: 0,
    });
    expect((await getSubscription(store, "sub_1"))?.status).toBe("canceled");
    expect(await refreshAt(store, "sub_1")).toBe(
      NOW + SUBSCRIPTION_REFRESH_INTERVAL_MS,
    );
  });

  test("applyRefreshedSubscription refuses an old version and writes nothing", async () => {
    const store = await openTestStore(() => NOW);
    const before = await cachedFromEvent(store, snapshot("sub_1"), "inst-1");
    const err = await store
      .tx(() =>
        applyRefreshedSubscription(store, {
          subscription: snapshot("sub_1", { status: "past_due" }),
          invoice: null,
          expectedVersion: before.version - 1,
          now: NOW,
        }),
      )
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(err instanceof StaleStripeSnapshot).toBe(true);
    const after = (await getSubscription(store, "sub_1"))!;
    expect([after.status, after.version]).toEqual(["active", before.version]);
  });

  test("applyEvent refuses an old version: no claim, no status, no effect", async () => {
    const store = await openTestStore(() => NOW);
    const before = await cachedFromEvent(store, snapshot("sub_1"), "inst-1");
    const events = (await listEvents(store)).length;
    const err = await store
      .tx(() =>
        applyEvent(store, {
          eventId: "evt_old_snapshot",
          eventType: "customer.subscription.updated",
          eventCreated: NOW,
          subscription: snapshot("sub_1", {
            status: "canceled",
            endedAt: ENDED,
            canceledAt: ENDED,
            cancellationReason: "payment_failed",
          }),
          expectedVersion: before.version - 1,
          now: NOW,
        }),
      )
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(err instanceof StaleStripeSnapshot).toBe(true);
    expect((await listEvents(store)).length).toBe(events);
    const after = (await getSubscription(store, "sub_1"))!;
    expect([after.status, after.version]).toEqual(["active", before.version]);
    expect((await store.operationsFor("inst-1")).map((o) => o.kind)).toEqual(
      [],
    );
  });

  test("applyEvent read against 'no row' refuses once a row exists", async () => {
    const store = await openTestStore(() => NOW);
    const before = await cachedFromEvent(store, snapshot("sub_1"), "inst-1");
    const err = await store
      .tx(() =>
        applyEvent(store, {
          eventId: "evt_from_before_the_row",
          eventType: "customer.subscription.updated",
          eventCreated: NOW,
          subscription: snapshot("sub_1", { status: "past_due" }),
          expectedVersion: null,
          now: NOW,
        }),
      )
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(err instanceof StaleStripeSnapshot).toBe(true);
    expect((await getSubscription(store, "sub_1"))?.version).toBe(
      before.version,
    );
  });

  test("applyEvent at the version read before the fetch applies (control)", async () => {
    const store = await openTestStore(() => NOW);
    await cachedFromEvent(store, snapshot("sub_1"), "inst-1");
    const expectedVersion = await readSubscriptionVersion(store, "sub_1");
    const outcome = await store.tx(() =>
      applyEvent(store, {
        eventId: "evt_current",
        eventType: "customer.subscription.updated",
        eventCreated: NOW,
        subscription: snapshot("sub_1", { status: "past_due" }),
        expectedVersion,
        now: NOW,
      }),
    );
    expect(outcome.kind).toBe("applied");
    expect((await getSubscription(store, "sub_1"))?.status).toBe("past_due");
  });
});

// ------------------------------------------------------------- work schedule

async function cadenceSchedule(
  store: Store,
  now: number,
  stripeConfigured = true,
) {
  return store.workSchedule(now, GRACE_MS, RETENTION_MS, {
    // Off, so the office's provider reconcile time is not a due time here.
    providerConfigured: false,
    provisioningConfigured: true,
    checkoutConfigured: stripeConfigured,
    cadenceConfigured: true,
    livenessConfigured: false,
    staleProvisioningMs: 30 * 60_000,
    staleProvisioningReason: "stalled",
  });
}

describe("the work schedule wakes the cadence for a due refresh", () => {
  test("a due linked row wakes the cadence only when Stripe is configured", async () => {
    const store = await openTestStore(() => NOW);
    await office(store, "inst-1");
    await row(store, "sub_1", "inst-1");
    expect((await cadenceSchedule(store, NOW)).cadenceDue).toBe(true);
    const off = await cadenceSchedule(store, NOW, false);
    expect([off.cadenceDue, off.nextDueAt]).toEqual([false, null]);
  });

  test("a refresh due later is the next due time, and not due now", async () => {
    const store = await openTestStore(() => NOW);
    await office(store, "inst-1");
    await row(store, "sub_1", "inst-1");
    await setRefreshAt(store, "sub_1", NOW + 1234);
    const schedule = await cadenceSchedule(store, NOW);
    expect([schedule.cadenceDue, schedule.nextDueAt]).toEqual([
      false,
      NOW + 1234,
    ]);
  });

  test("unlinked and never-paid rows do not wake it", async () => {
    const store = await openTestStore(() => NOW);
    await office(store, "inst-1");
    await row(store, "sub_unlinked", null);
    await row(store, "sub_expired", "inst-1", {
      status: "incomplete_expired",
    });
    const schedule = await cadenceSchedule(store, NOW);
    expect([schedule.cadenceDue, schedule.nextDueAt]).toEqual([false, null]);
  });

  test("after a pass that examined every due row, nothing is due: the cadence cannot spin", async () => {
    const store = await openTestStore(() => NOW);
    // One row per outcome: unchanged, changed, absent, throws, stale.
    for (const id of [
      "sub_same",
      "sub_moved",
      "sub_gone",
      "sub_bad",
      "sub_raced",
    ]) {
      await cachedFromEvent(store, snapshot(id), `inst-${id}`);
    }
    const stripe = new FakeStripe();
    stripe.subscriptions.set("sub_same", snapshot("sub_same"));
    stripe.subscriptions.set(
      "sub_moved",
      snapshot("sub_moved", { status: "past_due" }),
    );
    stripe.malformed.add("sub_bad");
    stripe.subscriptions.set("sub_raced", snapshot("sub_raced"));
    stripe.onSubscription = async (id) => {
      if (id !== "sub_raced") return;
      await store.sqlRun(
        "update subscriptions set version = version + 1 where id = $1",
        [id],
      );
    };
    expect((await cadenceSchedule(store, NOW)).cadenceDue).toBe(true);

    expect(await refreshLinkedSubscriptions(store, stripe, NOW)).toMatchObject({
      examined: 5,
      changed: 1,
      unchanged: 1,
      stale: 1,
      failed: 2,
    });
    const schedule = await cadenceSchedule(store, NOW);
    expect([schedule.cadenceDue, schedule.nextDueAt]).toEqual([
      false,
      NOW + SUBSCRIPTION_REFRESH_INTERVAL_MS,
    ]);
  });
});

// ---------------------------------------------------------------- the role

// The deployed cadence runs as cp_provisioner. Every case above runs as the
// owner, which can write anything (the Checkout poll shipped once writing a
// table its role could only read). LOCAL ENGINE ONLY: it creates a login role.
const privileged = TARGET_IS_LOCAL ? describe : describe.skip;

privileged("the refresh as the provisioner's role", () => {
  afterAll(async () => {
    await dropLeastPrivilegedRoles();
  }, PG_TEST_HOOK_TIMEOUT_MS);

  test("a changing, an unchanged and a failed row all write with the deployed matrix", async () => {
    const dsn = await freshDsn();
    const owner = await openTestStoreOn(dsn, () => NOW);
    await cachedFromEvent(owner, snapshot("sub_same"), "inst-same");
    await cachedFromEvent(
      owner,
      snapshot("sub_end", {
        cancelAtPeriodEnd: true,
        canceledAt: ENDED - DAY,
        cancellationReason: CUSTOMER_CANCELLATION_REASON,
      }),
      "inst-end",
    );
    await cachedFromEvent(owner, snapshot("sub_paid"), "inst-paid");
    await cachedFromEvent(owner, snapshot("sub_gone"), "inst-gone");
    const role = await Store.openRuntime(
      await leastPrivilegedDsn({ dsn, grants: PROVISIONER_GRANTS }),
      () => NOW,
    );
    try {
      const stripe = new FakeStripe();
      stripe.subscriptions.set("sub_same", snapshot("sub_same"));
      stripe.subscriptions.set(
        "sub_end",
        snapshot("sub_end", {
          status: "canceled",
          endedAt: ENDED,
          canceledAt: ENDED - DAY,
          cancellationReason: CUSTOMER_CANCELLATION_REASON,
        }),
      );
      stripe.subscriptions.set(
        "sub_paid",
        snapshot("sub_paid", {
          status: "canceled",
          endedAt: ENDED,
          canceledAt: ENDED,
          cancellationReason: "payment_failed",
        }),
      );
      const lines: string[] = [];
      expect(
        await refreshLinkedSubscriptions(role, stripe, NOW, (l) =>
          lines.push(l),
        ),
      ).toMatchObject({ examined: 4, changed: 2, unchanged: 1, failed: 1 });
      // The one failure is the absent row, not a refused grant.
      expect(lines.join("\n")).not.toContain("42501");
      expect((await getSubscription(owner, "sub_end"))?.ended_at).toBe(ENDED);
      expect(
        (await owner.getOperation(suspensionOperationId("end-sub_paid")))?.kind,
      ).toBe("power_off");
    } finally {
      await role.close();
    }
  });
});
