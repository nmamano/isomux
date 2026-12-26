// A customer who pays while the dunning power-off is on its way (task
// 4ba2d321): the payment cancels a power-off that never ran, and a power-off
// that already started ends with the server on again. All of it goes through
// the real webhook writer, the real ticker and the pass the work schedule
// wakes; Stripe and the provider are fakes. No case calls the pass directly,
// because a pass that nothing wakes repairs nothing.

import { afterEach, describe, expect, test } from "bun:test";
import {
  CUSTOMER_CANCELLATION_REASON,
  GRACE_MS,
  LIFECYCLE_REASON,
  lifecycleOperationId,
  PAYMENT_LIFECYCLE_REASON,
  paymentOperationId,
  RETENTION_MS,
} from "./lifecycle.ts";
import { lifecycleTick } from "./lifecycle-tick.ts";
import { powerOnHandler, resumeOperationId } from "./resume.ts";
import { RemoteTimeoutError } from "./ssh.ts";
import type { Store } from "./store.ts";
import { ensureAccount, insertSubscription } from "./stripe/billing-store.ts";
import type { StripeObjectReader } from "./stripe/reader.ts";
import { suspensionOperationId } from "./stripe/dunning.ts";
import type { InvoiceSnapshot, SubscriptionSnapshot } from "./stripe/shapes.ts";
import { refreshLinkedSubscriptions } from "./stripe/subscription-refresh.ts";
import { openerStamp, powerOffHandler } from "./stripe/suspension.ts";
import {
  openTestStore,
  openTestStoreOn,
  PG_TEST_HOOK_TIMEOUT_MS,
  releaseTestStores,
  testDsn,
} from "./testing/pg.ts";
import {
  applyEventAtReadVersion,
  markSubscriptionsRefreshed,
} from "./testing/stripe-apply.ts";
import { LEASE_MS, Ticker } from "./tick.ts";

afterEach(async () => {
  await releaseTestStores();
}, PG_TEST_HOOK_TIMEOUT_MS);

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const START = Date.parse("2027-03-01T10:00:00Z");
const FAILED = "evt_failed";
const EP = `dun-${FAILED}`;
const OFF = suspensionOperationId(EP);
const ON = resumeOperationId(EP);

function snapshot(
  over: Partial<SubscriptionSnapshot> = {},
): SubscriptionSnapshot {
  return {
    id: "sub_1",
    customerId: "cus_1",
    status: "active",
    currentPeriodEnd: START + 20 * DAY,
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

/** An unpaid invoice Stripe will not try again. */
const EXHAUSTED: InvoiceSnapshot = {
  id: "in_1",
  subscriptionId: "sub_1",
  customerId: "cus_1",
  status: "open",
  amountDue: 550,
  attemptCount: 4,
  nextPaymentAttempt: null,
  paid: false,
  livemode: false,
};

async function linkedSubscription(store: Store, id: string): Promise<void> {
  await store.tx(async () => {
    const account = await ensureAccount(store, {
      id: "acct-1",
      email: "owner@example.test",
    });
    await insertSubscription(store, {
      id,
      account_id: account.id,
      instance_id: "inst-1",
      stripe_customer_id: "cus_1",
      status: "active",
      current_period_end: START + 20 * DAY,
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
    });
  });
  // Else the daily refresh is due work of its own and hides the arm under test.
  await markSubscriptionsRefreshed(store);
}

/** A live office on a paid subscription, its server on, and the parts that act
 * on it: Stripe's events, the ticker and the schedule. */
class Office {
  /** The server, as the provider sees it. */
  on = true;
  /** What the provider was asked, in order. */
  readonly calls: string[] = [];
  /** Runs inside the provider's power-off, after the server went off. */
  duringPowerOff: () => Promise<void> = async () => {};
  private events = 0;
  readonly ticker: Ticker;

  constructor(
    readonly store: Store,
    readonly clock: { t: number },
  ) {
    this.ticker = new Ticker({
      store,
      holder: "test",
      now: () => clock.t,
      handlers: [
        powerOffHandler({
          powerOff: async () => {
            this.calls.push("off");
            this.on = false;
            await this.duringPowerOff();
          },
        }),
        powerOnHandler({
          powerOn: async () => {
            this.calls.push("on");
            this.on = true;
          },
        }),
        // The suspension mail an unpaid office gets; its text is not under test.
        {
          kind: "payment_notice",
          timeoutIsRetryable: false,
          run: async (ctx) => ({
            kind: "done",
            evidence: { ...openerStamp(ctx.op.evidence), sentAt: ctx.now },
          }),
        },
      ],
    });
  }

  static async open(dsn?: string): Promise<Office> {
    const clock = { t: START };
    const store = await (dsn
      ? openTestStoreOn(dsn, () => clock.t)
      : openTestStore(() => clock.t));
    await store.createInstance({
      id: "inst-1",
      run_id: null,
      name: "cp2.test.isomux.app",
      plan: "V153",
      region: "EU",
      service_state: "live",
      goal: "live",
      access_window_expires_at: null,
    });
    await store.createAsset({
      id: "asset-1",
      instance_id: "inst-1",
      provider: "contabo",
      provider_id: "203474835",
      intent_id: null,
      asset_state: "active",
      ipv4: "169.58.97.2",
      service_ends_at: null,
      host_key_fingerprint: null,
      next_reconcile_at: 0,
    });
    await linkedSubscription(store, "sub_1");
    return new Office(store, clock);
  }

  /** One webhook event whose fetched subscription is `sub`. */
  async event(
    sub: SubscriptionSnapshot,
    invoice: InvoiceSnapshot | null = null,
    eventId = `evt_${++this.events}`,
  ) {
    return this.store.tx(() =>
      applyEventAtReadVersion(this.store, {
        eventId,
        eventType: invoice ? "invoice.payment_failed" : "invoice.paid",
        eventCreated: this.clock.t,
        subscription: sub,
        invoice,
        now: this.clock.t,
      }),
    );
  }

  /** Stripe stops its retries: the power-off is asked. */
  async retriesEnd(eventId = FAILED) {
    await this.event(
      snapshot({ status: "past_due", latestInvoiceId: "in_1" }),
      EXHAUSTED,
      eventId,
    );
    expect(await this.status(suspensionOperationId(`dun-${eventId}`))).toBe(
      "pending",
    );
  }

  pays(over: Partial<SubscriptionSnapshot> = {}) {
    return this.event(snapshot(over));
  }

  async status(opId: string): Promise<string | null> {
    return (await this.store.getOperation(opId))?.status ?? null;
  }

  async serviceState(): Promise<string> {
    return (await this.store.getInstance("inst-1"))!.service_state;
  }

  async powerOns(): Promise<string[]> {
    return (await this.store.operationsFor("inst-1"))
      .filter((op) => op.kind === "power_on")
      .map((op) => op.id);
  }

  schedule() {
    return this.store.workSchedule(this.clock.t, GRACE_MS, RETENTION_MS, {
      providerConfigured: false,
      provisioningConfigured: true,
      checkoutConfigured: true,
      cadenceConfigured: true,
      livenessConfigured: false,
      staleProvisioningMs: 30 * MINUTE,
      staleProvisioningReason: "stalled",
    });
  }

  /**
   * Run only what the schedule names, as the drive loop does after its first
   * pass, until nothing is due within the hour. A state that stays due after
   * its pass is the loop that never rests, and fails here.
   */
  async drive(): Promise<void> {
    for (let pass = 0; pass < 25; pass++) {
      const due = await this.schedule();
      if (due.tickDue) await this.ticker.once();
      if (due.cadenceDue) {
        expect((await lifecycleTick(this.store, this.clock.t)).failed).toBe(0);
      }
      if (due.tickDue || due.cadenceDue) {
        this.clock.t += 5_000;
        continue;
      }
      if (due.nextDueAt === null || due.nextDueAt > this.clock.t + 60 * MINUTE)
        return;
      this.clock.t = Math.max(due.nextDueAt, this.clock.t + 5_000);
    }
    throw new Error("the schedule never went idle");
  }

  /** Suspended for non-payment, and unpaid. */
  async suspend(): Promise<void> {
    await this.retriesEnd();
    await this.ticker.once();
    expect([await this.serviceState(), this.on]).toEqual(["suspended", false]);
  }

  /** The state a payment leaves when it lands during the power-off: suspended,
   * paid, the episode closed and no resume asked. */
  async strand(over: Partial<SubscriptionSnapshot> = {}): Promise<void> {
    this.duringPowerOff = async () => {
      this.duringPowerOff = async () => {};
      await this.pays(over);
    };
    await this.suspend();
    expect(await this.powerOns()).toEqual([]);
  }

  async put(
    id: string,
    kind: string,
    evidence: object,
    status: "succeeded" | "failed" | "running" = "succeeded",
  ): Promise<void> {
    await this.store.enqueue({
      id,
      instance_id: "inst-1",
      kind,
      status,
      inactivity_deadline_at: this.clock.t + DAY,
      absolute_deadline_at: this.clock.t + DAY,
      evidence,
    });
  }
}

describe("a payment before the power-off ran cancels it", () => {
  test.each(["the webhook", "the daily refresh"])(
    "seen by %s: the server never goes off",
    async (via) => {
      const o = await Office.open();
      await o.retriesEnd();

      if (via === "the webhook") {
        await o.pays();
      } else {
        const stripe: StripeObjectReader = {
          getSubscription: async () => ({ kind: "ok", object: snapshot() }),
          getInvoice: async () => ({ kind: "absent" }),
          getCheckoutSession: async () => ({ kind: "absent" }),
        };
        await o.store.sqlRun("update subscriptions set stripe_refresh_at = 0");
        expect(
          await refreshLinkedSubscriptions(o.store, stripe, o.clock.t),
        ).toMatchObject({ changed: 1, failed: 0 });
      }
      await o.drive();

      expect(o.calls).toEqual([]);
      expect(await o.serviceState()).toBe("live");
      const off = (await o.store.getOperation(OFF))!;
      expect(off.status).toBe("failed");
      // The office page reads a "dunning" power-off of a subscription as proof
      // that its end switched the server off. This one never did.
      expect(JSON.parse(off.evidence).reason).not.toBe("dunning");
      expect(await o.powerOns()).toEqual([]);
      expect(await o.store.openReasons("inst-1")).toEqual([]);
    },
  );

  test("the deadline alerts of the cancelled power-off close with it", async () => {
    const o = await Office.open();
    await o.retriesEnd();
    // The ticker's claims stood still for an hour, and the deadlines passed.
    o.clock.t += 60 * MINUTE;
    await o.ticker.evaluateDeadlines();
    expect(
      (await o.store.openReasons("inst-1")).filter(
        (r) => r.source_op_id === OFF,
      ),
    ).toHaveLength(2);

    await o.pays();
    expect(await o.store.openReasons("inst-1")).toEqual([]);
    expect(await o.store.overdueOperations()).toEqual([]);
  });

  test("an event that is not a payment leaves the power-off waiting", async () => {
    const o = await Office.open();
    await o.retriesEnd();
    await o.event(
      snapshot({ status: "unpaid", latestInvoiceId: "in_1" }),
      EXHAUSTED,
    );
    expect(await o.status(OFF)).toBe("pending");
    await o.drive();
    expect([await o.serviceState(), o.on]).toEqual(["suspended", false]);
  });

  test("the next unpaid invoice suspends as usual, and paying it brings the server back", async () => {
    const o = await Office.open();
    await o.retriesEnd();
    await o.pays();
    await o.drive();
    o.clock.t += 30 * DAY;

    await o.retriesEnd("evt_failed_2");
    await o.drive();
    expect([await o.serviceState(), o.on]).toEqual(["suspended", false]);
    await o.pays();
    await o.drive();
    expect([await o.serviceState(), o.on]).toEqual(["live", true]);
    expect(o.calls).toEqual(["off", "on"]);
  });
});

describe("a payment after the power-off started: it finishes, and the server comes back", () => {
  test("paid while the provider works on it", async () => {
    const o = await Office.open();
    await o.strand();
    expect((await o.schedule()).cadenceDue).toBe(true);

    await o.drive();
    expect(o.calls).toEqual(["off", "on"]);
    expect([await o.serviceState(), o.on]).toEqual(["live", true]);
    expect(await o.powerOns()).toEqual([ON]);
  });

  test.each([
    ["the provider refused it once", new Error("503"), "running"],
    ["its answer never came", new RemoteTimeoutError("no answer"), "ambiguous"],
  ] as const)("paid when %s", async (_label, error, status) => {
    const o = await Office.open();
    o.duringPowerOff = async () => {
      o.duringPowerOff = async () => {};
      throw error;
    };
    await o.retriesEnd();
    await o.ticker.once();
    expect(await o.status(OFF)).toBe(status);

    // The server may be off already, so the payment must not stop the retry.
    await o.pays();
    expect(await o.status(OFF)).toBe(status);
    await o.drive();
    expect(o.calls).toEqual(["off", "off", "on"]);
    expect([await o.serviceState(), o.on]).toEqual(["live", true]);
  });

  test.each([
    ["on a trial", { status: "trialing" }],
    [
      "until the end of a period the customer already cancelled",
      {
        cancelAtPeriodEnd: true,
        canceledAt: START - DAY,
        cancellationReason: CUSTOMER_CANCELLATION_REASON,
      },
    ],
  ])("a subscription that runs %s counts as paid", async (_label, over) => {
    const o = await Office.open();
    await o.strand(over);
    await o.drive();
    expect([await o.serviceState(), o.on]).toEqual(["live", true]);
  });
});

describe("the payment and the ticker reach the same power-off at once", () => {
  /** Wait until a session waits for a lock that `pid` holds. */
  async function blockedBy(watch: Store, pid: number): Promise<void> {
    for (let i = 0; i < 150; i++) {
      const row = await watch.sqlGet<{ n: number }>(
        "select count(*)::int as n from pg_stat_activity where $1 = any(pg_blocking_pids(pid))",
        [pid],
      );
      if (row!.n > 0) return;
      await Bun.sleep(20);
    }
    throw new Error("nothing waited for the open transaction");
  }

  /** Run `first` and keep its transaction open until `second` waits for it. */
  async function overlap<A, B>(
    a: Store,
    watch: Store,
    first: () => Promise<A>,
    second: () => Promise<B>,
  ): Promise<[A, B]> {
    const pid = Promise.withResolvers<number>();
    const gate = Promise.withResolvers<void>();
    const one = a.tx(async () => {
      const result = await first();
      pid.resolve(
        (await a.sqlGet<{ pid: number }>("select pg_backend_pid() as pid"))!
          .pid,
      );
      await gate.promise;
      return result;
    });
    one.catch(pid.reject);
    const holder = await pid.promise;
    const two = second();
    try {
      await blockedBy(watch, holder);
    } finally {
      gate.resolve();
    }
    return [await one, await two];
  }

  test("the payment first: the ticker loses its claim and the provider is not called", async () => {
    const dsn = await testDsn();
    const o = await Office.open(dsn);
    const hook = await openTestStoreOn(dsn, () => o.clock.t);
    const watch = await openTestStoreOn(dsn, () => o.clock.t);
    await o.retriesEnd();

    const [paid, tick] = await overlap(
      hook,
      watch,
      () =>
        applyEventAtReadVersion(hook, {
          eventId: "evt_paid",
          eventType: "invoice.paid",
          eventCreated: o.clock.t,
          subscription: snapshot(),
          now: o.clock.t,
        }),
      () => o.ticker.once(),
    );
    expect(paid.kind).toBe("applied");
    expect(tick.leased).toBe(0);
    await o.drive();
    expect(o.calls).toEqual([]);
    expect([await o.serviceState(), await o.status(OFF)]).toEqual([
      "live",
      "failed",
    ]);
  }, 20_000);

  test("the ticker first: the payment leaves the claimed power-off alone", async () => {
    const dsn = await testDsn();
    const o = await Office.open(dsn);
    const ticker = await openTestStoreOn(dsn, () => o.clock.t);
    const watch = await openTestStoreOn(dsn, () => o.clock.t);
    await o.retriesEnd();
    const op = (await o.store.getOperation(OFF))!;

    const [leased, paid] = await overlap(
      ticker,
      watch,
      () =>
        ticker.tryLease(
          op.id,
          op.version,
          "other",
          o.clock.t + LEASE_MS,
          o.clock.t,
        ),
      () => o.pays(),
    );
    expect(leased?.status).toBe("running");
    expect(paid.kind).toBe("applied");
    // The holder may be inside the provider's call: its fence must still hold.
    expect(await o.store.getOperation(OFF)).toMatchObject({
      status: "running",
      lease_holder: "other",
      version: leased!.version,
    });
  }, 20_000);
});

describe("which suspended offices the schedule brings back", () => {
  const OLD_END = START - 2 * DAY;

  /** The power-off a cancellation ran. Rows from before the stamp name no
   * subscription. */
  const cancelRow = (o: Office, subscription: string, stamped = true) =>
    o.put(
      lifecycleOperationId("power_off", subscription, OLD_END),
      "power_off",
      {
        reason: LIFECYCLE_REASON,
        ...(stamped ? { subscription } : {}),
        poweredOffAt: OLD_END,
      },
    );

  /** The office was cancelled on sub_old and restarted on sub_1. */
  async function restarted(o: Office, state: string): Promise<void> {
    await linkedSubscription(o.store, "sub_old");
    await o.store.sqlRun(
      "update subscriptions set status = 'canceled', ended_at = $1, " +
        "cancellation_reason = $2 where id = 'sub_old'",
      [OLD_END, CUSTOMER_CANCELLATION_REASON],
    );
    await o.store.sqlRun(
      "insert into reinstatement_attempts (id, account_id, reservation_id, instance_id, " +
        "closed_subscription_id, closed_ended_at, new_subscription_id, accepted_at, " +
        "fence_expires_at, stripe_expires_at, state, version, created_at, updated_at) " +
        "values ('att-1', 'acct-1', 'res-1', 'inst-1', 'sub_old', $1::bigint, 'sub_1', $1::bigint, " +
        "$2::bigint, $2::bigint, $3, 1, $1::bigint, $1::bigint)",
      [OLD_END, OLD_END + RETENTION_MS, state],
    );
  }

  // Each row starts from the same stranded office (paid during the power-off),
  // so a row that stays off does so for the one fact it adds.
  test.each<[string, (o: Office) => Promise<unknown>, "on" | "off"]>([
    ["paid, and nothing else", async () => {}, "on"],
    [
      "the customer then cancelled at once",
      (o) =>
        o.event(
          snapshot({
            status: "canceled",
            endedAt: START,
            canceledAt: START,
            cancellationReason: CUSTOMER_CANCELLATION_REASON,
          }),
        ),
      "off",
    ],
    [
      "a cancellation of this subscription started",
      (o) => cancelRow(o, "sub_1"),
      "off",
    ],
    [
      "a cancellation that names no subscription started",
      (o) => cancelRow(o, "sub_1", false),
      "off",
    ],
    [
      "restarted earlier: the cancellation row is the old subscription's",
      async (o) => {
        await restarted(o, "accepted");
        await cancelRow(o, "sub_old");
      },
      "on",
    ],
    [
      "restarted earlier, and then this subscription's cancellation started",
      async (o) => {
        await restarted(o, "accepted");
        await cancelRow(o, "sub_old");
        await cancelRow(o, "sub_1");
      },
      "off",
    ],
    [
      "a restart that was never accepted",
      async (o) => {
        await restarted(o, "attention");
        await cancelRow(o, "sub_old");
      },
      "off",
    ],
    [
      "the deletion for non-payment started: the server",
      (o) =>
        o.put(paymentOperationId("cancel_asset", EP), "cancel_asset", {
          reason: PAYMENT_LIFECYCLE_REASON,
          episode: EP,
        }),
      "off",
    ],
    [
      "the deletion for non-payment started: the address",
      (o) =>
        o.put(paymentOperationId("remove_dns", EP), "remove_dns", {
          reason: PAYMENT_LIFECYCLE_REASON,
          episode: EP,
        }),
      "off",
    ],
    [
      "the next payment failed",
      (o) =>
        o.event(
          snapshot({ status: "past_due", latestInvoiceId: "in_2" }),
          { ...EXHAUSTED, id: "in_2", nextPaymentAttempt: START + 3 * DAY },
          "evt_failed_2",
        ),
      "off",
    ],
    [
      "its resume was tried and failed",
      (o) =>
        o.put(ON, "power_on", { reason: "dunning", episode: EP }, "failed"),
      "off",
    ],
    ...(["cancelled", "absent"] as const).map(
      (state): [string, (o: Office) => Promise<unknown>, "off"] => [
        `the server is gone at the provider (${state})`,
        async (o) => {
          const asset = (await o.store.getAsset("asset-1"))!;
          await o.store.casAsset(asset.id, asset.version, {
            asset_state: state,
          });
        },
        "off",
      ],
    ),
    [
      "Stripe ended it, and another subscription of the office is healthy",
      async (o) => {
        await o.event(
          snapshot({
            status: "canceled",
            endedAt: START,
            canceledAt: START,
            cancellationReason: "payment_disputed",
          }),
        );
        await linkedSubscription(o.store, "sub_2");
      },
      "off",
    ],
  ])("%s", async (_label, arrange, server) => {
    const o = await Office.open();
    await o.strand();
    await arrange(o);
    await o.drive();
    expect({
      server: o.on ? "on" : "off",
      state: await o.serviceState(),
    }).toEqual(
      server === "on"
        ? { server: "on", state: "live" }
        : { server: "off", state: "suspended" },
    );
    // Not even for a moment, on an office that must stay off.
    expect(o.calls.filter((call) => call === "on")).toHaveLength(
      server === "on" ? 1 : 0,
    );
  });

  test("a restarted office that is suspended and unpaid lets the loop rest", async () => {
    // Past the 14 days of the old cancellation, whose deletion never opens.
    const o = await Office.open();
    await restarted(o, "accepted");
    await cancelRow(o, "sub_old");
    o.clock.t += 20 * DAY;
    await o.suspend();
    await o.drive();
    expect(o.on).toBe(false);
  });

  test("a restarted office that pays after the power-off comes back at the payment", async () => {
    // The usual order. Only the old cancellation row of the first subscription
    // stood in the way, for good.
    const o = await Office.open();
    await restarted(o, "accepted");
    await cancelRow(o, "sub_old");
    await o.suspend();
    const paid = await o.pays();
    expect(paid).toMatchObject({ kind: "applied", resumeOpId: ON });
    await o.drive();
    expect([await o.serviceState(), o.on]).toEqual(["live", true]);
  });

  test.each<[string, string, string]>([
    ["the restart was never accepted", "attention", "sub_old"],
    ["the cancellation is the new subscription's", "accepted", "sub_1"],
  ])(
    "a payment after the power-off opens nothing when %s",
    async (_label, state, cancelled) => {
      // The payment asks requestResume directly, with no schedule before it.
      const o = await Office.open();
      await restarted(o, state);
      await o.suspend();
      await cancelRow(o, cancelled);
      expect(await o.pays()).toMatchObject({
        kind: "applied",
        resumeOpId: null,
      });
      await o.drive();
      expect([await o.serviceState(), o.on]).toEqual(["suspended", false]);
    },
  );

  test.each(["succeeds", "fails"])(
    "a power-on that still runs is waited for, and it %s",
    async (end) => {
      // One active row per office and kind: a second power-on cannot open while
      // the one of an earlier episode runs.
      const o = await Office.open();
      const earlier = resumeOperationId("dun-evt_earlier");
      await o.put(earlier, "power_on", { reason: "dunning" }, "running");
      const later = o.clock.t + 6 * 60 * MINUTE;
      await o.store.sqlRun(
        "update operations set next_attempt_at = $1 where id = $2",
        [later, earlier],
      );
      await o.suspend();

      // The payment applies; it does not fail on the second row.
      expect((await o.pays()).kind).toBe("applied");
      await o.drive();
      expect(await o.powerOns()).toEqual([earlier]);

      if (end === "fails") {
        await o.store.sqlRun(
          "update operations set status = 'failed', version = version + 1 where id = $1",
          [earlier],
        );
      } else {
        o.clock.t = later;
      }
      await o.drive();
      expect([await o.serviceState(), o.on]).toEqual(["live", true]);
      // Only a power-on that failed gets a second one, of this episode.
      expect(await o.status(ON)).toBe(end === "fails" ? "succeeded" : null);
    },
  );
});
