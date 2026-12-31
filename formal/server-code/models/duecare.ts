// What the Hosted control plane decides about one office when its customer stops to pay, pays again, cancels, or Stripe ends the subscription:
// the real decision functions decide and decideHoldExpiry (control-plane/stripe/dunning.ts), decideLifecycle and decidePaymentLifecycle
// (control-plane/lifecycle.ts), and the real requestSuspension, requestResume and openerStamp on a small store in memory.
// formal/provisioning/Provisioning.tla has two of the rules as liveness properties: EndedStops, and PaidGetsBox for a customer who has a box
// already. Here they are rules of the states in which nothing is left to do.
// Left to formal/provisioning, because the rules sit in SQL transactions: AtMostOneBox, NoBoxWithoutCharge, KeysOnlyToOwnBox,
// OneChargePerOffice, NoOrphanBox and NoOrphanCharge (the create latch, the leases, the linkage and the checkout), and the stale guard.
// So a webhook here always applies what Stripe says now.
import {
  decideLifecycle,
  decidePaymentLifecycle,
  RETENTION_MS,
} from "../../../control-plane/lifecycle.ts";
import { requestResume } from "../../../control-plane/resume.ts";
import {
  COUPON_HOLD_MS,
  decide,
  decideHoldExpiry,
} from "../../../control-plane/stripe/dunning.ts";
import {
  openerStamp,
  requestSuspension,
} from "../../../control-plane/stripe/suspension.ts";
import { modelClock } from "../stand-ins/clock.ts";

// The configuration.
const MAX_STEPS: number = 9;
const TRUTHS: string = "fails gives-up pays cancels disputed unpaid-end"; // what happens at Stripe
const MAX_TRUTHS: number = 3;
const LOST_EVENTS: number = 0; // events that never arrive
const COUPON: boolean = false; // the office had a full discount that ended
const TIMES: string = ""; // hold, retention: a period that can pass
const MAIL_FAILS: boolean = false;

type Truth =
  "fails" | "gives-up" | "pays" | "cancels" | "disputed" | "unpaid-end";
type Period = "hold" | "retention";
type Op = {
  id: string;
  instance_id: string;
  kind: string;
  status: string;
  evidence: string;
};
const DAY = 24 * 60 * 60 * 1000;
const START = Date.UTC(2027, 1, 1);
modelClock.now = START;
const now = () => modelClock.now;

// Stripe's own words.
let stripe = {
  status: "active",
  endedAt: null as number | null,
  reason: null as string | null,
  exhausted: false,
};
let row: any = {
  id: "sub_1",
  account_id: "acct",
  instance_id: "inst",
  stripe_customer_id: "cus",
  status: "active",
  current_period_end: START,
  cancel_at_period_end: 0,
  ended_at: null,
  canceled_at: null,
  cancellation_reason: null,
  discount_percent_off: null,
  discount_coupon_id: null,
  discount_ends_at: null,
  ever_full_discount: COUPON ? 1 : 0,
  latest_invoice_id: null,
  payment_failures: 0,
  exhaustion_observed_at: null,
  coupon_grace_until: null,
  episode_id: null,
  episode_state: "none",
  cancellation_policy: "launch",
  version: 1,
};
let instance = { id: "inst", service_state: "live" };
let asset = {
  id: "asset",
  instance_id: "inst",
  provider_id: "p",
  asset_state: "active",
  service_ends_at: null as string | null,
};
let ops: Op[] = [];
let box: "on" | "off" | "gone" = "on";
let told: Record<string, string> = {}; // open attention rows: the source and its severity
let steps = 0;
let truths = 0;
let events = 0;
let eventCount = 0;
let lost = 0;
let missed = false; // Stripe says something that no event brought
let offAt: number | null = null;
let mailedAt: number | null = null;
let faults = { early: false, unmailed: false, deletedPaid: false };
let seen = { resumed: false, held: false, deleted: false };

// The rows that requestSuspension and requestResume read and write.
const store: any = {
  inTransaction: () => true,
  appendAudit: async () => {},
  getInstance: async () => instance,
  operationsFor: async () => ops,
  getOperation: async (id: string) => ops.find((op) => op.id === id) ?? null,
  enqueue: async (op: any) => add(op.id, op.kind, op.evidence),
};
const add = (id: string, kind: string, evidence: object) => {
  if (!ops.some((op) => op.id === id))
    ops = [
      ...ops,
      {
        id,
        instance_id: "inst",
        kind,
        status: "pending",
        evidence: JSON.stringify(evidence),
      },
    ];
};
const attention = (
  source: string,
  action: { kind: string; severity?: string },
) => {
  if (action.kind === "raise") told = { ...told, [source]: action.severity! };
  if (action.kind === "clear") {
    const { [source]: _gone, ...rest } = told;
    told = rest;
  }
};
const snapshot = (): any => ({
  id: "sub_1",
  customerId: "cus",
  status: stripe.status,
  currentPeriodEnd: START,
  cancelAtPeriodEnd: false,
  endedAt: stripe.endedAt,
  canceledAt: stripe.endedAt,
  cancellationReason: stripe.reason,
  discount: null,
  latestInvoiceId: "in_1",
  metadata: {},
  livemode: false,
});
const invoice = (): any => ({
  id: "in_1",
  subscriptionId: "sub_1",
  customerId: "cus",
  status: "open",
  amountDue: 1,
  attemptCount: 1,
  nextPaymentAttempt: stripe.exhausted ? null : now() + DAY,
  paid: stripe.status === "active",
  livemode: false,
});

// applyDecision of control-plane/stripe/reconcile.ts, in its order, without its SQL.
const apply = (type: string) => {
  eventCount = eventCount + 1;
  const decision = decide({
    row,
    subscription: snapshot(),
    invoice: invoice(),
    eventId: `evt_${eventCount}`,
    eventType: type,
    eventCreated: now(),
    now: now(),
    officeGone:
      instance.service_state === "deprovisioned" ||
      ["cancelled", "absent"].includes(asset.asset_state),
  } as never);
  row = { ...row, ...decision.stripeOwned, ...decision.episode };
  if (decision.suspension)
    void requestSuspension(
      store,
      row,
      decision.suspension.episodeId,
      now(),
      "webhook",
    );
  if (decision.resume) {
    // A payment after the deletion started: a person refunds it (reconcile.ts, PAYMENT_AFTER_DELETION).
    void requestResume(store, row, now(), "webhook").then((asked) => {
      if (!asked.ok && asked.code === "deletion_started")
        told = { ...told, "payment-after-deletion": "critical" };
    });
  }
  attention("sub_1", decision.attention);
};
const subscription = () => ({
  id: "sub_1",
  status: row.status,
  endedAt: row.ended_at,
  cancellationReason: row.cancellation_reason,
  cancellationPolicy: "launch" as const,
});
const facts = () =>
  ({
    instance,
    asset,
    operations: ops,
    subscription: subscription(),
    reinstatement: null,
    now: now(),
  }) as never;
const decisions = () => [
  decidePaymentLifecycle(facts()),
  decideLifecycle(facts()),
];

const step = (possible: boolean, make: () => unknown) => {
  if (steps === MAX_STEPS || !possible) return;
  if (make() !== false) steps = steps + 1;
};
export const atStripe = (what: Truth) => {
  const live = stripe.endedAt === null;
  const possible =
    TRUTHS.split(" ").includes(what) &&
    truths < MAX_TRUTHS &&
    live &&
    (what === "fails"
      ? stripe.status === "active"
      : what === "gives-up" || what === "unpaid-end"
        ? stripe.status === "past_due"
        : what === "pays"
          ? stripe.status === "past_due"
          : true);
  step(possible && !(what === "gives-up" && stripe.exhausted), () => {
    truths = truths + 1;
    if (what === "fails")
      stripe = { ...stripe, status: "past_due", exhausted: false };
    else if (what === "gives-up") stripe = { ...stripe, exhausted: true };
    else if (what === "pays")
      stripe = { ...stripe, status: "active", exhausted: false };
    else
      stripe = {
        ...stripe,
        status: "canceled",
        endedAt: now(),
        reason:
          what === "cancels"
            ? "cancellation_requested"
            : what === "disputed"
              ? "payment_disputed"
              : "payment_failed",
      };
    events = events + 1;
  });
};
export const webhook = () =>
  step(events > 0, () => {
    events = events - 1;
    apply(
      stripe.status === "past_due"
        ? "invoice.payment_failed"
        : "customer.subscription.updated",
    );
    if (events === 0) missed = false;
  });
export const eventIsLost = () =>
  step(events > 0 && lost < LOST_EVENTS, () => {
    events = events - 1;
    lost = lost + 1;
    missed = true;
  });
// The daily refresh fetches what no event brought.
export const refresh = () =>
  step(missed && events === 0, () => {
    apply("isomux.subscription.refresh");
    missed = false;
  });
export const holdPass = () =>
  step(
    row.episode_state === "coupon_hold" && row.coupon_grace_until <= now(),
    () => {
      const decision = decideHoldExpiry(row, now());
      row = { ...row, ...decision.episode };
      if (decision.suspension)
        void requestSuspension(
          store,
          row,
          decision.suspension.episodeId,
          now(),
          "tick",
        );
      attention("sub_1", decision.attention);
      seen = { ...seen, held: true };
    },
  );
const changes = (decision: any) =>
  decision.finish ||
  decision.resume ||
  decision.open.some((op: any) => !ops.some((one) => one.id === op.id)) ||
  decision.attention.some(
    (action: any) =>
      (action.kind === "raise") !== action.key in told &&
      (action.kind === "raise" ? !(action.key in told) : action.key in told),
  );
// lifecycleTick of control-plane/lifecycle-tick.ts, in its order, without its SQL.
export const lifecyclePass = () =>
  step(decisions().some(changes), () => {
    for (const decision of decisions()) {
      for (const op of decision.open) add(op.id, op.kind, op.evidence);
      for (const action of decision.attention) attention(action.key, action);
      if (decision.finish)
        instance = { ...instance, service_state: "deprovisioned" };
      if (decision.resume)
        void requestResume(store, row, now(), "lifecycle-tick");
    }
  });
// The worker ends the oldest operation: the provider did it, or the mail went out.
export const work = (mail: boolean) => {
  const op = ops.find((one) => one.status === "pending");
  step(
    op !== undefined && (mail || (MAIL_FAILS && op.kind === "payment_notice")),
    () => {
      const done = (evidence: object) => {
        ops = ops.map((one) =>
          one === op
            ? {
                ...one,
                status: mail ? "succeeded" : "failed",
                evidence: JSON.stringify({
                  ...openerStamp(one.evidence),
                  ...evidence,
                }),
              }
            : one,
        );
      };
      if (op!.kind === "power_off") {
        if (box === "on") box = "off";
        offAt = now();
        instance = { ...instance, service_state: "suspended" };
        done({ poweredOff: true, poweredOffAt: now() });
      } else if (op!.kind === "power_on") {
        if (box === "off") box = "on";
        offAt = null;
        instance = { ...instance, service_state: "live" };
        seen = { ...seen, resumed: true };
        done({ poweredOn: true });
      } else if (op!.kind === "payment_notice") {
        if (mail) mailedAt = now();
        done(mail ? { sentAt: now() } : {});
      } else if (op!.kind === "cancel_asset") {
        const cancelled = !op!.id.includes("-payment-"); // the reason for which it was opened: a payment suspension has its own 14 days
        faults = {
          early:
            faults.early ||
            now() <
              (cancelled ? (row.ended_at ?? Infinity) : (offAt ?? Infinity)) +
                RETENTION_MS,
          unmailed:
            faults.unmailed ||
            (!cancelled &&
              (mailedAt === null || now() < mailedAt + RETENTION_MS)),
          deletedPaid:
            faults.deletedPaid ||
            (row.status === "active" && !("payment-after-deletion" in told)),
        };
        asset = { ...asset, asset_state: "cancelled" };
        box = "gone";
        seen = { ...seen, deleted: true };
        done({});
      } else done({});
    },
  );
};
export const passes = (period: Period) =>
  step(
    TIMES.split(" ").includes(period) &&
      (period === "hold"
        ? row.episode_state === "coupon_hold" && row.coupon_grace_until > now()
        : offAt !== null && now() < offAt + RETENTION_MS),
    () => {
      modelClock.now =
        now() + (period === "hold" ? COUPON_HOLD_MS : RETENTION_MS);
    },
  );

// Nothing is on its way, and no pass has anything to do.
const quiet = () =>
  events === 0 &&
  !missed &&
  !ops.some((op) => op.status === "pending") &&
  !(row.episode_state === "coupon_hold") &&
  !decisions().some(changes);
const isTold = () => Object.keys(told).length > 0;
export const endedStops = (): boolean =>
  !(quiet() && stripe.endedAt !== null) ||
  box !== "on" ||
  told["sub_1"] === "critical" ||
  "lifecycle-stray-rows" in told;
export const paidRuns = (): boolean =>
  !(quiet() && stripe.status === "active") || box === "on" || isTold();
export const promiseKept = (): boolean => !faults.early && !faults.unmailed;
export const paidKeepsData = (): boolean => !faults.deletedPaid;
