// The ladder. Pure decisions, so every branch is a unit test rather than a month
// of waiting or a test clock.

import { describe, expect, test } from "bun:test";
import type { SubscriptionRow } from "./billing-store.ts";
import {
  COUPON_HOLD_MS,
  decide,
  decideHoldExpiry,
  observedExhaustion,
  suspensionOperationId,
} from "./dunning.ts";
import type { InvoiceSnapshot, SubscriptionSnapshot } from "./shapes.ts";

const CUSTOMER = "cancellation_requested";

const NOW = 1_770_000_000_000;

function row(over: Partial<SubscriptionRow> = {}): SubscriptionRow {
  return {
    id: "sub_1",
    account_id: "acct-1",
    instance_id: "inst-1",
    stripe_customer_id: "cus_1",
    status: "active",
    current_period_end: null,
    cancel_at_period_end: 0,
    ended_at: null,
    canceled_at: null,
    cancellation_reason: null,
    cancellation_policy: "launch",
    discount_percent_off: null,
    discount_coupon_id: null,
    discount_ends_at: null,
    ever_full_discount: 0,
    latest_invoice_id: null,
    currency: null,
    item_price_state: null,
    item_price_amount: null,
    item_price_currency: null,
    plan_mismatch_since: null,
    stripe_refresh_at: null,
    payment_failures: 0,
    exhaustion_observed_at: null,
    coupon_grace_until: null,
    episode_id: null,
    episode_state: "none",
    last_event_id: null,
    last_event_created: null,
    version: 1,
    created_at: NOW,
    updated_at: NOW,
    ...over,
  };
}

function snapshot(
  over: Partial<SubscriptionSnapshot> = {},
): SubscriptionSnapshot {
  return {
    id: "sub_1",
    customerId: "cus_1",
    status: "active",
    currentPeriodEnd: null,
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

function invoice(over: Partial<InvoiceSnapshot> = {}): InvoiceSnapshot {
  return {
    id: "in_1",
    subscriptionId: "sub_1",
    customerId: "cus_1",
    status: "open",
    amountDue: 550,
    attemptCount: 1,
    nextPaymentAttempt: NOW + 3 * 86_400_000,
    paid: false,
    livemode: false,
    ...over,
  };
}

function failure(args: {
  row: SubscriptionRow | null;
  subscription: SubscriptionSnapshot;
  invoice?: InvoiceSnapshot;
  eventId?: string;
}) {
  return decide({
    row: args.row,
    subscription: args.subscription,
    invoice: args.invoice ?? null,
    eventId: args.eventId ?? "evt_1",
    eventType: "invoice.payment_failed",
    eventCreated: NOW,
    now: NOW,
  });
}

describe("the exhaustion predicate", () => {
  test("an unpaid invoice with no next attempt, on an unpaid subscription", async () => {
    expect(
      observedExhaustion(
        invoice({ nextPaymentAttempt: null }),
        snapshot({ status: "past_due" }),
      ),
    ).toBe(true);
  });

  test("a scheduled retry is not exhaustion", async () => {
    expect(
      observedExhaustion(invoice(), snapshot({ status: "past_due" })),
    ).toBe(false);
  });

  test("a paid invoice is never exhaustion, whatever the schedule says", async () => {
    expect(
      observedExhaustion(
        invoice({ paid: true, nextPaymentAttempt: null }),
        snapshot({ status: "past_due" }),
      ),
    ).toBe(false);
  });

  test("a draft invoice is not exhaustion: it was never attempted", async () => {
    expect(
      observedExhaustion(
        invoice({ status: "draft", nextPaymentAttempt: null }),
        snapshot({ status: "past_due" }),
      ),
    ).toBe(false);
  });

  test("no invoice at all is not exhaustion", async () => {
    expect(observedExhaustion(null, snapshot({ status: "past_due" }))).toBe(
      false,
    );
  });

  test("an uncollectible invoice counts even if the subscription reads active", async () => {
    expect(
      observedExhaustion(
        invoice({ status: "uncollectible", nextPaymentAttempt: null }),
        snapshot({ status: "active" }),
      ),
    ).toBe(true);
  });
});

describe("the ordinary ladder", () => {
  test("a first failure opens an episode and suspends nothing", async () => {
    const d = failure({
      row: row(),
      subscription: snapshot({ status: "past_due" }),
      invoice: invoice(),
    });
    expect(d.episode).toMatchObject({
      episode_state: "open",
      episode_id: "dun-evt_1",
      payment_failures: 1,
    });
    expect(d.suspension).toBeNull();
  });

  test("further failures count up while Stripe is still retrying", async () => {
    const d = failure({
      row: row({
        episode_state: "open",
        episode_id: "dun-evt_1",
        payment_failures: 2,
      }),
      subscription: snapshot({ status: "past_due" }),
      invoice: invoice({ attemptCount: 3 }),
    });
    expect(d.episode.payment_failures).toBe(3);
    expect(d.suspension).toBeNull();
    expect(d.episode.episode_state).toBeUndefined();
  });

  test("exhaustion requests suspension for the OPEN episode's id", async () => {
    const d = failure({
      row: row({
        episode_state: "open",
        episode_id: "dun-evt_1",
        payment_failures: 3,
      }),
      subscription: snapshot({ status: "past_due" }),
      invoice: invoice({ nextPaymentAttempt: null }),
      eventId: "evt_9",
    });
    expect(d.episode).toMatchObject({
      episode_state: "suspension_requested",
      exhaustion_observed_at: NOW,
    });
    // The episode's id, NOT this event's: a second exhaustion event for the same
    // episode must derive the same operation id.
    expect(d.suspension).toEqual({ episodeId: "dun-evt_1" });
    expect(suspensionOperationId("dun-evt_1")).toBe("op-power_off-dun-evt_1");
  });

  test("a second exhaustion event for the same episode asks for nothing more", async () => {
    const d = failure({
      row: row({
        episode_state: "suspension_requested",
        episode_id: "dun-evt_1",
        payment_failures: 4,
        exhaustion_observed_at: NOW - 1000,
      }),
      subscription: snapshot({ status: "past_due" }),
      invoice: invoice({ nextPaymentAttempt: null }),
      eventId: "evt_10",
    });
    expect(d.suspension).toBeNull();
    // The first observation's timestamp stands; it is when Stripe gave up, not
    // when we heard about it again.
    expect(d.episode.exhaustion_observed_at).toBe(NOW - 1000);
  });

  test("exhaustion on the very first event we see opens and requests at once", async () => {
    const d = failure({
      row: null,
      subscription: snapshot({ status: "past_due" }),
      invoice: invoice({ nextPaymentAttempt: null }),
      eventId: "evt_first",
    });
    expect(d.episode).toMatchObject({
      episode_state: "suspension_requested",
      episode_id: "dun-evt_first",
    });
    expect(d.suspension).toEqual({ episodeId: "dun-evt_first" });
  });
});

describe("the couponed diversion", () => {
  test("a lapsed 100%-off account holds on its FIRST failure instead of entering the ladder", async () => {
    const d = failure({
      row: row({ ever_full_discount: 1 }),
      subscription: snapshot({ status: "past_due", discount: null }),
      // Stripe is still retrying: nothing about exhaustion has been observed.
      invoice: invoice(),
    });
    expect(d.episode).toMatchObject({
      episode_state: "coupon_hold",
      coupon_grace_until: NOW + COUPON_HOLD_MS,
    });
    expect(d.suspension).toBeNull();
    expect(d.attention).toMatchObject({ kind: "raise", severity: "warning" });
  });

  test("a still-comped subscription is not a lapse", async () => {
    const d = failure({
      row: row({ ever_full_discount: 1 }),
      subscription: snapshot({
        status: "past_due",
        discount: { couponId: "co_full", percentOff: 100, endsAt: null },
      }),
      invoice: invoice(),
    });
    expect(d.episode.episode_state).toBe("open");
  });

  test("an account that was never comped goes straight into the ladder", async () => {
    const d = failure({
      row: row({ ever_full_discount: 0 }),
      subscription: snapshot({ status: "past_due" }),
      invoice: invoice(),
    });
    expect(d.episode.episode_state).toBe("open");
  });

  test("ever_full_discount is sticky once a full discount has been seen", async () => {
    const first = decide({
      row: row(),
      subscription: snapshot({
        discount: { couponId: "co_full", percentOff: 100, endsAt: null },
      }),
      eventId: "evt_1",
      eventType: "customer.subscription.updated",
      eventCreated: NOW,
      now: NOW,
    });
    expect(first.stripeOwned.ever_full_discount).toBe(1);
    const later = decide({
      row: row({ ever_full_discount: 1 }),
      subscription: snapshot({ discount: null }),
      eventId: "evt_2",
      eventType: "customer.subscription.updated",
      eventCreated: NOW,
      now: NOW,
    });
    // The discount is gone; the memory of it is not.
    expect(later.stripeOwned.discount_percent_off).toBeNull();
    expect(later.stripeOwned.ever_full_discount).toBe(1);
  });

  test("exhaustion during the hold is RECORDED but does not suspend", async () => {
    const d = failure({
      row: row({
        ever_full_discount: 1,
        episode_state: "coupon_hold",
        episode_id: "dun-evt_1",
        coupon_grace_until: NOW + COUPON_HOLD_MS,
      }),
      subscription: snapshot({ status: "past_due" }),
      invoice: invoice({ nextPaymentAttempt: null }),
    });
    expect(d.episode.exhaustion_observed_at).toBe(NOW);
    expect(d.suspension).toBeNull();
    expect(d.episode.episode_state).toBeUndefined();
  });
});

describe("recovery", () => {
  test("an authoritative return to active closes the episode and clears attention", async () => {
    const d = decide({
      row: row({
        status: "past_due",
        episode_state: "suspension_requested",
        episode_id: "dun-evt_1",
        payment_failures: 4,
        exhaustion_observed_at: NOW - 1000,
      }),
      subscription: snapshot({ status: "active" }),
      eventId: "evt_ok",
      eventType: "customer.subscription.updated",
      eventCreated: NOW,
      now: NOW,
    });
    expect(d.episode).toEqual({
      episode_state: "none",
      episode_id: null,
      payment_failures: 0,
      exhaustion_observed_at: null,
      coupon_grace_until: null,
    });
    expect(d.attention).toEqual({ kind: "clear" });
  });

  test("a healthy subscription with no episode is left alone", async () => {
    const d = decide({
      row: row(),
      subscription: snapshot({ status: "active" }),
      eventId: "evt_ok",
      eventType: "customer.subscription.updated",
      eventCreated: NOW,
      now: NOW,
    });
    expect(d.episode).toEqual({});
    expect(d.attention).toEqual({ kind: "none" });
  });
});

// A subscription Stripe ended for a reason other than the customer's own
// cancellation (task 4f950673; Nil, 2026-12-05: "Power off, email the deletion
// date, delete after 14 days"): a dispute, a failed-payment cancel seen late,
// or no reason. The box is powered off once, under an id that does not depend
// on which event saw the end, and an operator is told. The payment lifecycle
// owns it from the proven power-off on (payment-lifecycle*.test.ts).
describe("a subscription Stripe ended", () => {
  const ENDED_AT = NOW - 60_000;
  const ended = (reason: string | null): SubscriptionSnapshot =>
    snapshot({
      status: "canceled",
      endedAt: ENDED_AT,
      canceledAt: ENDED_AT,
      cancellationReason: reason,
    });
  const see = (
    r: SubscriptionRow,
    s: SubscriptionSnapshot,
    over: Partial<Parameters<typeof decide>[0]> = {},
  ) =>
    decide({
      row: r,
      subscription: s,
      invoice: null,
      eventId: "evt_end",
      eventType: "customer.subscription.deleted",
      eventCreated: NOW,
      now: NOW,
      ...over,
    });

  test.each(["payment_disputed", "payment_failed", null])(
    "ended (%p) with no episode open: one power-off under an id derived from the subscription, and a warning",
    (reason) => {
      const d = see(row({ status: "active" }), ended(reason));
      expect(d.suspension).toEqual({ episodeId: "end-sub_1" });
      expect(suspensionOperationId(d.suspension!.episodeId)).toBe(
        "op-power_off-end-sub_1",
      );
      expect(d.episode).toMatchObject({
        episode_state: "suspension_requested",
        episode_id: "end-sub_1",
      });
      expect(d.attention).toMatchObject({ kind: "raise", severity: "warning" });
      expect(d.resume).toBe(false);
      expect(d.stripeOwned.status).toBe("canceled");
      // Any event that sees the end asks for the same power-off: the operations
      // primary key then opens it once.
      for (const eventType of [
        "invoice.payment_failed",
        "customer.subscription.updated",
      ]) {
        expect(
          see(row({ status: "active" }), ended(reason), {
            eventId: "evt_other",
            eventType,
          }).suspension,
        ).toEqual({ episodeId: "end-sub_1" });
      }
    },
  );

  test.each(["open", "coupon_hold"] as const)(
    "ended with a dunning episode %s: that episode's own power-off, and a warning (no longer attention-only)",
    (state) => {
      const d = see(
        row({ status: "past_due", episode_state: state, episode_id: "dun-1" }),
        ended("payment_failed"),
      );
      expect(d.suspension).toEqual({ episodeId: "dun-1" });
      expect(d.episode).toMatchObject({
        episode_state: "suspension_requested",
      });
      // The episode keeps its identity: its derived ids stay the same.
      expect(d.episode.episode_id ?? "dun-1").toBe("dun-1");
      expect(d.attention).toMatchObject({ kind: "raise", severity: "warning" });
    },
  );

  test("ended after a dunning suspension: no second power-off, and the operator is still told", () => {
    const d = see(
      row({
        status: "unpaid",
        episode_state: "suspension_requested",
        episode_id: "dun-1",
      }),
      ended("payment_failed"),
    );
    expect(d.suspension).toBeNull();
    expect(d.attention).toMatchObject({ kind: "raise", severity: "warning" });
  });

  // The stale-dunning order (formal/provisioning gap-stale-dunning): Stripe
  // cancels with payment_failed, and both events the processor applies fetch
  // the subscription as canceled, in either order. The dispute (gap-dispute)
  // arrives as a deleted event and a later update.
  test.each([
    [
      "payment_failed",
      "customer.subscription.deleted",
      "invoice.payment_failed",
    ],
    [
      "payment_failed",
      "invoice.payment_failed",
      "customer.subscription.deleted",
    ],
    [
      "payment_disputed",
      "customer.subscription.deleted",
      "customer.subscription.updated",
    ],
  ])(
    "ended (%s), seen by %s then %s: opens on the first, asks nothing more on the second, and words both raises alike",
    (reason, firstType, secondType) => {
      const before = row({ status: "past_due" });
      const first = see(before, ended(reason), {
        eventId: "evt_a",
        eventType: firstType,
      });
      expect(first.suspension).toEqual({ episodeId: "end-sub_1" });
      // The row as applyEvent leaves it after the first event.
      const after = row({
        ...before,
        ...first.stripeOwned,
        ...first.episode,
      } as Partial<SubscriptionRow>);
      expect(after.episode_state).toBe("suspension_requested");
      const second = see(after, ended(reason), {
        eventId: "evt_b",
        eventType: secondType,
      });
      expect(second.suspension).toBeNull();
      // raiseAttentionIn dedupes on (source, sentence): one row per end.
      expect(second.attention).toEqual(first.attention);
    },
  );

  test.each(["none", "open", "coupon_hold", "suspension_requested"] as const)(
    "a customer's own cancellation (episode %s) is the cancellation machine's: no power-off here, nobody raised",
    (state) => {
      const d = see(
        row({
          status: state === "none" ? "active" : "past_due",
          episode_state: state,
          episode_id: state === "none" ? null : "dun-1",
        }),
        ended(CUSTOMER),
      );
      expect(d.stripeOwned.status).toBe("canceled");
      expect(d.suspension).toBeNull();
      expect(d.attention).toEqual({ kind: "none" });
    },
  );

  test.each(["none", "open"] as const)(
    "an end seen on an office that is already gone (episode %s) powers nothing off and raises nothing",
    (state) => {
      const r = row({
        status: state === "none" ? "active" : "past_due",
        episode_state: state,
        episode_id: state === "none" ? null : "dun-1",
      });
      // The enabling condition: the same end on a live office does act.
      expect(
        see(r, ended("payment_disputed"), { officeGone: false }).suspension,
      ).not.toBeNull();
      const d = see(r, ended("payment_disputed"), { officeGone: true });
      expect(d.stripeOwned.status).toBe("canceled");
      expect(d.suspension).toBeNull();
      expect(d.attention).toEqual({ kind: "none" });
    },
  );

  test("incomplete_expired with an episode open is still a human's call", () => {
    const d = see(
      row({ status: "past_due", episode_state: "open", episode_id: "dun-1" }),
      snapshot({ status: "incomplete_expired" }),
    );
    expect(d.suspension).toBeNull();
    expect(d.attention).toMatchObject({ kind: "raise", severity: "critical" });
  });
});

describe("the hold expiring", () => {
  test("with exhaustion observed and still unpaid, it requests suspension", async () => {
    const d = decideHoldExpiry(
      row({
        status: "past_due",
        episode_state: "coupon_hold",
        episode_id: "dun-evt_1",
        coupon_grace_until: NOW - 1,
        exhaustion_observed_at: NOW - 86_400_000,
      }),
      NOW,
    );
    expect(d.episode).toEqual({ episode_state: "suspension_requested" });
    expect(d.suspension).toEqual({ episodeId: "dun-evt_1" });
  });

  test("without exhaustion evidence it resumes the ordinary ladder and WAITS", async () => {
    // The calendar is not evidence that Stripe gave up. This is the branch that
    // must not suspend.
    const d = decideHoldExpiry(
      row({
        status: "past_due",
        episode_state: "coupon_hold",
        episode_id: "dun-evt_1",
        coupon_grace_until: NOW - 1,
        exhaustion_observed_at: null,
      }),
      NOW,
    );
    expect(d.episode).toEqual({
      episode_state: "open",
      coupon_grace_until: null,
    });
    expect(d.suspension).toBeNull();
    expect(d.attention).toMatchObject({ kind: "raise" });
  });

  test("a subscription that got paid in the meantime just closes its episode", async () => {
    const d = decideHoldExpiry(
      row({
        status: "active",
        episode_state: "coupon_hold",
        episode_id: "dun-evt_1",
        coupon_grace_until: NOW - 1,
        exhaustion_observed_at: NOW - 10,
      }),
      NOW,
    );
    expect(d.episode.episode_state).toBe("none");
    expect(d.suspension).toBeNull();
  });

  test("a hold that has not expired does nothing", async () => {
    const d = decideHoldExpiry(
      row({
        status: "past_due",
        episode_state: "coupon_hold",
        episode_id: "dun-evt_1",
        coupon_grace_until: NOW + 1,
        exhaustion_observed_at: NOW,
      }),
      NOW,
    );
    expect(d.episode).toEqual({});
    expect(d.suspension).toBeNull();
  });

  test("a row that is not on a hold does nothing", async () => {
    const d = decideHoldExpiry(
      row({ episode_state: "open", coupon_grace_until: NOW - 1 }),
      NOW,
    );
    expect(d.episode).toEqual({});
  });
});
