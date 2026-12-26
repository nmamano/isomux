// Applying one Stripe event: the ONLY writer of the subscription cache.
//
// Everything here runs inside a transaction the CALLER owns, and the caller has
// already fetched the objects. That split is deliberate: the fetch is network
// I/O, and holding a write transaction open across it would keep its row locks
// and its connection for as long as one slow Stripe response takes. So the order is
// fetch-then-transaction, and the first thing this file does inside the
// transaction is RE-CHECK the event id, because a concurrent delivery of the same
// event could have landed while we were fetching.
//
// What commits together, or not at all: the event-id claim, the subscription
// cache, the instance's mirrored subscription state, the dunning episode
// transition, the suspension enqueue, the attention raise or clear, and the audit
// rows. A throw anywhere rolls back the claim too, so Stripe's redelivery of that
// event still has work to do.

import { isUniqueViolation, type Store } from "../store.ts";
import { raiseAttentionIn } from "../attention.ts";
import { CANCELLATION_POLICY_CUTOVER_KEY } from "../bootstrap.ts";
import { applyBillingAttention } from "./billing-attention.ts";
import {
  casEpisodeBookkeeping,
  casCancellationPolicy,
  casStripeOwnedSubscription,
  claimEvent,
  ensureAccount,
  eventSeen,
  getAccount,
  getSubscription,
  insertSubscription,
  type StripeOwnedPatch,
  type SubscriptionRow,
} from "./billing-store.ts";
import { decide, ownedFrom } from "./dunning.ts";
import { GONE_STATES, PAYMENT_AFTER_DELETION } from "../lifecycle.ts";
import { requestResume } from "../resume.ts";
import { cancelPendingSuspension, requestSuspension } from "./suspension.ts";
import type {
  InvoiceSnapshot,
  SessionSnapshot,
  SubscriptionSnapshot,
} from "./shapes.ts";

import {
  META_ACCOUNT,
  META_EMAIL,
  META_INSTANCE,
  META_REINSTATEMENT,
} from "./metadata.ts";
import {
  attemptById,
  checkReinstatementEligibility,
  checkoutExpiryOperationId,
  currentSubscriptionForInstance,
  requestReinstatementPowerOn,
  type ReinstatementAttemptRow,
} from "../reinstatement.ts";
import {
  clearRefundRequired,
  raiseRefundRequired,
} from "../reinstatement-operations.ts";
import { reservationForInstance } from "../signup.ts";
import { startProvisioningIn } from "../provisioning-start.ts";

export const WEBHOOK_ACTOR = "stripe-webhook";
export const REFRESH_ACTOR = "subscription-refresh";

/**
 * The row moved after the caller read its version and before the snapshot
 * fetched after that read was applied. Nothing was written: the snapshot may
 * be older than what the row holds now, so the caller fetches again (a
 * webhook answers 500 so Stripe redelivers; the poll and the refresh retry
 * later).
 */
export class StaleStripeSnapshot extends Error {
  constructor(subscriptionId: string) {
    super(
      `subscription ${subscriptionId} moved after its version was read; ` +
        `the fetched snapshot may be older than the row, so nothing was applied`,
    );
    this.name = "StaleStripeSnapshot";
  }
}

export interface ReconcileInput {
  eventId: string;
  eventType: string;
  /** Milliseconds. Stored as evidence only. */
  eventCreated: number;
  subscription: SubscriptionSnapshot;
  /** The row version read (readSubscriptionVersion) BEFORE the subscription
   * was fetched; null when no row existed then. */
  expectedVersion: number | null;
  invoice?: InvoiceSnapshot | null;
  /** The fetched Checkout session, for the events that carry one. Linkage comes
   * from here or from the subscription's own metadata - never from a redirect. */
  session?: SessionSnapshot | null;
  now: number;
}

export type ReconcileOutcome =
  | {
      kind: "applied";
      subscriptionId: string;
      suspensionOpId: string | null;
      /** Set when this recovery also turned a suspended box back on. Null is the
       * normal answer: most recoveries have nothing to resume. */
      resumeOpId: string | null;
      note: string;
    }
  | { kind: "duplicate"; subscriptionId: string | null };

export interface PolledCheckoutInput {
  reservationId: string;
  subscription: SubscriptionSnapshot;
  /** As in ReconcileInput: read before the subscription was fetched. */
  expectedVersion: number | null;
  session: SessionSnapshot;
  now: number;
}

/** The single fetched-truth writer used by webhook and poll reconciliation. */
async function applyFetchedStripeTruth(
  store: Store,
  input: Pick<ReconcileInput, "subscription" | "session">,
  row: SubscriptionRow,
  stripeOwned: StripeOwnedPatch,
  actor: string,
  detail: string,
): Promise<{
  current: SubscriptionRow;
  linkage: Awaited<ReturnType<typeof linkageFrom>>;
}> {
  const linkage = await linkageFrom(store, input, row);
  const current = await casStripeOwnedSubscription(store, row.id, row.version, {
    ...stripeOwned,
    ...linkage.patch,
  });
  if (!current) {
    // A writer committed after this transaction read the row: the snapshot
    // may be older than what the row holds now.
    throw new StaleStripeSnapshot(row.id);
  }
  if (linkage.blockedInstanceId) {
    await raiseAttentionIn(store, {
      instanceId: linkage.blockedInstanceId,
      reasonClass: "operation_condition",
      sourceOpId: "",
      reason: `subscription ${current.id} was refused linkage to an instance that still contains prior-customer data`,
      severity: "critical",
      actor,
      detail,
    });
  }
  return { current, linkage };
}

/**
 * Apply a fetched ordinary-signup Checkout without inventing a Stripe event.
 * MUST be called inside `store.tx`.
 *
 * This is deliberately narrower than `applyEvent`: Stripe-owned subscription
 * truth and the existing linkage guards run, but dunning episodes do not.
 */
export async function applyPolledCheckout(
  store: Store,
  input: PolledCheckoutInput,
  report: (line: string) => void = () => {},
): Promise<SubscriptionRow> {
  if (!store.inTransaction()) {
    throw new Error("applyPolledCheckout must run inside a transaction");
  }
  const reservation = await store.sqlGet<{
    id: string;
    checkout_session_id: string | null;
    checkout_state: string | null;
  }>(
    "select id, checkout_session_id, checkout_state from name_reservations " +
      "where id=$1 for update",
    [input.reservationId],
  );
  if (
    !reservation ||
    reservation.checkout_state !== "pending" ||
    reservation.checkout_session_id !== input.session.id
  ) {
    throw new Error(
      "the ordinary Checkout generation moved before reconciliation",
    );
  }

  const common = {
    subscription: input.subscription,
    session: input.session,
  };
  const { row, inserted } = await ensureRow(store, common, report);
  if (!inserted) assertFresh(row, input.expectedVersion);
  const { current: afterOwned } = await applyFetchedStripeTruth(
    store,
    common,
    row,
    ownedFrom(input.subscription, row),
    "checkout-poll",
    `session=${input.session.id}; observed=${new Date(input.now).toISOString()}`,
  );
  await mirrorToInstance(store, afterOwned);
  if (
    input.session.status === "complete" &&
    input.session.paymentStatus === "paid"
  ) {
    await startProvisioningIn(store, afterOwned);
  }
  const marked = await store.sqlGet<{ id: string }>(
    "update name_reservations set checkout_state='reconciled', " +
      "checkout_next_check_at=null, updated_at=$1, version=version+1 " +
      "where id=$2 and checkout_session_id=$3 and checkout_state='pending' returning id",
    [input.now, input.reservationId, input.session.id],
  );
  if (!marked) {
    throw new Error(
      "the ordinary Checkout generation moved while it was reconciled",
    );
  }
  await store.appendAudit({
    actor: "checkout-poll",
    instance_id: afterOwned.instance_id,
    action: "checkout.session.completed",
    target: afterOwned.id,
    outcome: "succeeded",
    detail: `session=${input.session.id}; observed=${new Date(input.now).toISOString()}`,
  });
  return afterOwned;
}

/**
 * Is the linked office already gone (deprovisioned, or its provider asset
 * cancelled or absent)? An end Stripe reports for such an office has nothing
 * to power off, and nobody to tell.
 */
async function officeGone(
  store: Store,
  instanceId: string | null,
): Promise<boolean> {
  if (!instanceId) return false;
  const instance = await store.getInstance(instanceId);
  if (instance?.service_state === "deprovisioned") return true;
  const asset = await store.assetForInstance(instanceId);
  return !!asset && GONE_STATES.has(asset.asset_state);
}

/**
 * Apply one event. MUST be called inside `store.tx`.
 *
 * Returns `duplicate` without writing anything when the event id is already in
 * the ledger, which is the durable dedupe: the id is a primary key, claimed in
 * this same transaction.
 */
export async function applyEvent(
  store: Store,
  input: ReconcileInput,
  report: (line: string) => void = () => {},
): Promise<ReconcileOutcome> {
  if (!store.inTransaction()) {
    throw new Error("applyEvent must run inside a transaction");
  }
  const already = await eventSeen(store, input.eventId);
  if (already) {
    return { kind: "duplicate", subscriptionId: already.subscription_id };
  }

  const { row, inserted } = await ensureRow(store, input, report);
  if (!inserted) assertFresh(row, input.expectedVersion);
  const decision = decide({
    officeGone: await officeGone(store, row.instance_id),
    row,
    subscription: input.subscription,
    invoice: input.invoice ?? null,
    eventId: input.eventId,
    eventType: input.eventType,
    eventCreated: input.eventCreated,
    now: input.now,
  });

  const { current, suspensionOpId, resumeOpId } = await applyDecision(
    store,
    input,
    row,
    decision,
    WEBHOOK_ACTOR,
    `event=${input.eventId}; observed=${new Date(input.now).toISOString()}`,
    report,
  );

  // Checkout is the latency edge. The cadence is the guarantee: it calls the
  // same gate from reconciled subscription state, including delayed settlement.
  // A fully discounted Checkout session was observed on 2026-08-09 to report
  // payment_status=paid too.
  if (
    input.eventType === "checkout.session.completed" &&
    input.session?.status === "complete" &&
    input.session.paymentStatus === "paid"
  ) {
    await startProvisioningIn(store, current);
  }

  await claimEvent(store, {
    id: input.eventId,
    type: input.eventType,
    created: input.eventCreated,
    subscription_id: current.id,
    outcome: "applied",
    detail: decision.note,
  });
  await store.appendAudit({
    actor: WEBHOOK_ACTOR,
    instance_id: current.instance_id,
    action: input.eventType,
    target: current.id,
    outcome: "succeeded",
    detail: decision.note,
  });

  return {
    kind: "applied",
    subscriptionId: current.id,
    suspensionOpId,
    resumeOpId,
    note: decision.note,
  };
}

export interface RefreshedSubscriptionInput {
  subscription: SubscriptionSnapshot;
  /** The latest invoice, fetched when the subscription is in an unpaid status
   * and names one. */
  invoice: InvoiceSnapshot | null;
  /** As in ReconcileInput: read before the subscription was fetched. */
  expectedVersion: number;
  now: number;
}

export type RefreshOutcome =
  | { kind: "changed"; subscriptionId: string; note: string }
  | { kind: "unchanged"; subscriptionId: string };

/** What decide() sees as the event type of a refresh: not a Stripe type, so
 * no branch keyed on one (the failure count, the Checkout start) fires. The
 * fetched object is the same truth a customer.subscription.updated carries. */
export const REFRESH_EVENT_TYPE = "isomux.subscription.refresh";

/**
 * Apply a subscription the refresh fetched (stripe/subscription-refresh.ts).
 * MUST be called inside `store.tx`.
 *
 * The same decision and effects as applyEvent, so a refresh does what a missed
 * event would have done, with no event: no ledger row, last_event_* kept, no
 * Checkout start, actor REFRESH_ACTOR. A refresh that changes nothing writes
 * nothing, so a daily pass leaves the version and the audit trail alone.
 */
export async function applyRefreshedSubscription(
  store: Store,
  input: RefreshedSubscriptionInput,
  report: (line: string) => void = () => {},
): Promise<RefreshOutcome> {
  if (!store.inTransaction()) {
    throw new Error("applyRefreshedSubscription must run inside a transaction");
  }
  const row = await getSubscription(store, input.subscription.id);
  // The refresh only fetches rows it read, and rows are never deleted.
  if (!row) throw new StaleStripeSnapshot(input.subscription.id);
  assertFresh(row, input.expectedVersion);
  const decision = decide({
    officeGone: await officeGone(store, row.instance_id),
    row,
    subscription: input.subscription,
    invoice: input.invoice,
    // Names a dunning episode a refresh opens; never written as an event id.
    eventId: `refresh-${row.id}-${input.now}`,
    eventType: REFRESH_EVENT_TYPE,
    eventCreated: input.now,
    now: input.now,
  });
  const {
    last_event_id: _eventId,
    last_event_created: _eventCreated,
    ...stripeOwned
  } = decision.stripeOwned;
  void _eventId;
  void _eventCreated;
  if (
    !patchChanges(row, stripeOwned) &&
    !patchChanges(row, decision.episode) &&
    !decision.suspension &&
    !decision.resume
  ) {
    return { kind: "unchanged", subscriptionId: row.id };
  }

  const { current } = await applyDecision(
    store,
    { subscription: input.subscription, session: null, now: input.now },
    row,
    { ...decision, stripeOwned },
    REFRESH_ACTOR,
    `refresh; observed=${new Date(input.now).toISOString()}`,
    report,
  );
  await store.appendAudit({
    actor: REFRESH_ACTOR,
    instance_id: current.instance_id,
    action: "subscription.refreshed",
    target: current.id,
    outcome: "succeeded",
    detail: decision.note,
  });
  return { kind: "changed", subscriptionId: current.id, note: decision.note };
}

/** Does writing `patch` change any column of `row`? */
function patchChanges(row: SubscriptionRow, patch: object): boolean {
  const current = row as unknown as Record<string, unknown>;
  return Object.entries(patch).some(
    ([key, value]) => value !== undefined && current[key] !== value,
  );
}

/** A row that moved since its version was read refuses the snapshot. */
function assertFresh(
  row: SubscriptionRow,
  expectedVersion: number | null,
): void {
  if (row.version !== expectedVersion) throw new StaleStripeSnapshot(row.id);
}

/**
 * Everything a fetched snapshot's decision writes, shared by the webhook and
 * the refresh: the fetched truth and linkage, the cancellation-policy reset,
 * the episode, the instance mirror, the suspension and resume requests, and the
 * billing attention. The caller owns the ledger, the Checkout start and its
 * own audit row.
 */
async function applyDecision(
  store: Store,
  input: Pick<ReconcileInput, "subscription" | "session" | "now">,
  row: SubscriptionRow,
  decision: Pick<
    ReturnType<typeof decide>,
    "stripeOwned" | "episode" | "suspension" | "resume" | "attention"
  >,
  actor: string,
  detail: string,
  report: (line: string) => void,
): Promise<{
  current: SubscriptionRow;
  suspensionOpId: string | null;
  resumeOpId: string | null;
}> {
  const { current: afterOwned, linkage } = await applyFetchedStripeTruth(
    store,
    input,
    row,
    decision.stripeOwned,
    actor,
    detail,
  );

  let current: SubscriptionRow = afterOwned;
  let reinstatement: ReinstatementAttemptRow | null = null;
  if (linkage.reinstatementAttemptId) {
    await store.sqlRun(
      "update reinstatement_attempts set new_subscription_id=$1, state='accepted', updated_at=$2, version=version+1 where id=$3",
      [current.id, store.now(), linkage.reinstatementAttemptId],
    );
    reinstatement = await attemptById(store, linkage.reinstatementAttemptId);
  }
  if (
    row.cancel_at_period_end === 1 &&
    !input.subscription.cancelAtPeriodEnd &&
    input.subscription.endedAt === null
  ) {
    const reset = await casCancellationPolicy(
      store,
      current.id,
      current.version,
      {
        cancellation_policy: "launch",
      },
    );
    if (!reset)
      throw new Error(
        `subscription ${current.id} moved while its cancellation policy was reset`,
      );
    current = reset;
  }
  if (Object.keys(decision.episode).length > 0) {
    const afterEpisode = await casEpisodeBookkeeping(
      store,
      current.id,
      current.version,
      decision.episode,
    );
    if (!afterEpisode) {
      throw new Error(
        `subscription ${current.id} moved while its dunning episode was being written`,
      );
    }
    current = afterEpisode;
  }

  // `row`, not `current`: the recovery has just cleared the episode's id.
  if (decision.resume && row.episode_id && current.instance_id) {
    const cancelled = await cancelPendingSuspension(store, {
      instanceId: current.instance_id,
      subscriptionId: current.id,
      episodeId: row.episode_id,
      now: input.now,
      actor,
    });
    if (cancelled) {
      report(`suspension cancelled for ${current.instance_id}: paid in time`);
    }
  }

  await mirrorToInstance(store, current);

  const suspensionOpId = decision.suspension
    ? await requestSuspension(
        store,
        current,
        decision.suspension.episodeId,
        input.now,
        actor,
      )
    : null;
  // The resume is a REQUEST that re-checks its own predicates against rows this
  // function cannot see - including the one that matters most, that a
  // cancellation-retention box is never powered back on. A refusal is the normal
  // outcome and is not an error: most recoveries have no suspended box.
  let resumeOpId: string | null = null;
  if (decision.resume) {
    const asked = await requestResume(store, current, input.now, actor);
    if (asked.ok) {
      resumeOpId = asked.operationId;
      report(
        `resume requested for ${current.instance_id}: ${asked.operationId}`,
      );
    } else if (asked.code === "deletion_started" && current.instance_id) {
      // The customer paid after the payment deletion started, so nothing can
      // give the server back. Only a person can refund: raised once, and only
      // an operator resolves it (`attention --resolve`).
      await raiseAttentionIn(store, {
        instanceId: current.instance_id,
        sourceOpId: PAYMENT_AFTER_DELETION,
        reasonClass: "operation_condition",
        reason:
          "the customer paid after this office's payment deletion started, so " +
          "the server cannot be restored; refund the payment in Stripe",
        severity: "critical",
        actor,
        detail: `subscription=${current.id}; status=${current.status}; observed=${new Date(input.now).toISOString()}`,
        once: true,
      });
      report(`payment after deletion on ${current.instance_id}: refund needed`);
    }
  }
  if (reinstatement) {
    const powerOn = await requestReinstatementPowerOn(
      store,
      reinstatement,
      current,
      store.now(),
    );
    if (powerOn) resumeOpId = powerOn;
    else
      await raiseRefundRequired(
        store,
        reinstatement,
        `subscription=${current.id}; power-on predicates failed; observed=${new Date(store.now()).toISOString()}`,
      );
  }
  await applyBillingAttention(store, current, decision.attention, actor);
  return { current, suspensionOpId, resumeOpId };
}

/**
 * Record an event we understand but that changes nothing, so a redelivery is not
 * reprocessed and the ledger shows what arrived.
 */
export async function recordIgnoredEvent(
  store: Store,
  args: {
    eventId: string;
    eventType: string;
    eventCreated: number;
    note: string;
  },
): Promise<"recorded" | "duplicate"> {
  if (!store.inTransaction()) {
    throw new Error("recordIgnoredEvent must run inside a transaction");
  }
  if (await eventSeen(store, args.eventId)) return "duplicate";
  try {
    // The read above cannot decide this on its own: two deliveries of one event
    // can both find it unseen, and the primary key is what settles which of
    // them records it. RECOVERABLE because the claim is the only write in this
    // transaction, so the loser can answer exactly what it answered when the
    // previous engine serialised the two - "duplicate" - instead of failing a
    // delivery that has nothing left to do.
    await store.recoverable(() =>
      claimEvent(store, {
        id: args.eventId,
        type: args.eventType,
        created: args.eventCreated,
        subscription_id: null,
        outcome: "ignored",
        detail: args.note,
      }),
    );
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    if (!(await eventSeen(store, args.eventId))) throw err;
    return "duplicate";
  }
  return "recorded";
}

// ----------------------------------------------------------------- helpers

/**
 * The first row for a subscription, when two deliveries may both be making it.
 *
 * Both can read absent under read committed, and the primary key is what
 * decides. The loser reads the winner's row back and reports it as NOT
 * inserted: its snapshot was fetched before the winner's row existed, so the
 * stale guard refuses it and the loser fetches again.
 */
async function insertFirstRow(
  store: Store,
  row: Parameters<typeof insertSubscription>[1],
): Promise<{ row: SubscriptionRow; inserted: boolean }> {
  try {
    return {
      row: await store.recoverable(() => insertSubscription(store, row)),
      inserted: true,
    };
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const winner = await getSubscription(store, row.id);
    if (!winner) throw err;
    return { row: winner, inserted: false };
  }
}

/** The cache row for this subscription, created from the FETCHED object if this
 * is the first event we have applied for it. `inserted` is true only when this
 * transaction made the row. */
async function ensureRow(
  store: Store,
  input: Pick<ReconcileInput, "subscription" | "session">,
  report: (line: string) => void,
): Promise<{ row: SubscriptionRow; inserted: boolean }> {
  const existing = await getSubscription(store, input.subscription.id);
  if (existing) return { row: existing, inserted: false };
  // ...and if two deliveries for one subscription both read absent here, the
  // primary key settles it below, where the loser reads the winner's row back.

  const meta = {
    ...input.subscription.metadata,
    ...(input.session?.metadata ?? {}),
  };
  const email = meta[META_EMAIL];
  const accountId = meta[META_ACCOUNT];
  // The account id is the server's own record of who opened Checkout. The email
  // is a copy of a field the customer can change before the first event lands,
  // so it never decides the owner: an existing id wins, and an unknown id only
  // creates its own row.
  let account = accountId ? await getAccount(store, accountId) : null;
  if (!account && accountId && email) {
    account = await ensureAccount(store, { id: accountId, email });
    if (account.id !== accountId) {
      throw new Error(
        `subscription ${input.subscription.id} names account ${accountId}, ` +
          `which does not exist, and its email belongs to account ${account.id}`,
      );
    }
  }
  if (!account) {
    // An event for a subscription that carries none of our metadata - a manually
    // created test object, or a Stripe-generated fixture. It is still cached,
    // under an account that says plainly that nobody claimed it. Slice 4's signup
    // always sets the metadata, so this stays an exercise-time shape.
    const synthetic = `acct-unattributed-${input.subscription.customerId}`;
    report(
      `subscription ${input.subscription.id} carries no Isomux metadata; ` +
        `caching it under an unattributed account`,
    );
    account = await ensureAccount(store, {
      id: synthetic,
      email: `${input.subscription.customerId}+unattributed@stripe.test`,
    });
  }

  return insertFirstRow(store, {
    id: input.subscription.id,
    account_id: account.id,
    instance_id: null,
    stripe_customer_id: input.subscription.customerId,
    // Deliberately a placeholder: the very next statement in applyEvent writes
    // the fetched status through the Stripe-owned setter, so there is exactly one
    // code path that ever decides what `status` says.
    status: "unknown",
    current_period_end: null,
    cancel_at_period_end: 0,
    ended_at: null,
    canceled_at: null,
    cancellation_reason: null,
    cancellation_policy: await policyForFirstRow(store, input.subscription),
    discount_percent_off: null,
    discount_coupon_id: null,
    discount_ends_at: null,
    ever_full_discount: 0,
    latest_invoice_id: null,
    // Written with the rest of the fetched truth by the Stripe-owned setter.
    currency: null,
    payment_failures: 0,
    exhaustion_observed_at: null,
    coupon_grace_until: null,
    episode_id: null,
    last_event_id: null,
    last_event_created: null,
  });
}

/**
 * The instance this subscription pays for, when something authoritative says so.
 *
 * Never unset: a link is asserted by a fetched object, and its absence in a later
 * object is not a statement that the link is gone.
 */
async function policyForFirstRow(
  store: Store,
  snapshot: SubscriptionSnapshot,
): Promise<"legacy" | "launch"> {
  const cutover = await store.sqlGet<{ value: string }>(
    "select value from schema_meta where key = $1",
    [CANCELLATION_POLICY_CUTOVER_KEY],
  );
  const instant = Number(cutover?.value);
  if (!Number.isFinite(instant)) return "legacy";
  const anchors = [snapshot.canceledAt, snapshot.endedAt].filter(
    (value): value is number => value !== null,
  );
  const anchor = anchors.length > 0 ? Math.min(...anchors) : null;
  return anchor !== null && anchor < instant ? "legacy" : "launch";
}

/** Stripe statuses of a subscription whose first invoice was never paid. */
export const NEVER_PAID: ReadonlySet<string> = new Set([
  "incomplete",
  "incomplete_expired",
]);

async function linkageFrom(
  store: Store,
  input: Pick<ReconcileInput, "subscription" | "session">,
  row: SubscriptionRow,
): Promise<{
  patch: { instance_id?: string };
  blockedInstanceId: string | null;
  reinstatementAttemptId: string | null;
}> {
  if (row.instance_id)
    return { patch: {}, blockedInstanceId: null, reinstatementAttemptId: null };
  const meta = {
    ...input.subscription.metadata,
    ...(input.session?.metadata ?? {}),
  };
  const instanceId = meta[META_INSTANCE];
  if (!instanceId)
    return { patch: {}, blockedInstanceId: null, reinstatementAttemptId: null };
  const attemptId = meta[META_REINSTATEMENT];
  if (attemptId) {
    // This lock is shared with lifecycleTick. It makes linkage-versus-deletion
    // one serial answer rather than two successful half-transactions.
    const attempt = await store.sqlGet<ReinstatementAttemptRow>(
      "select * from reinstatement_attempts where id = $1 for update",
      [attemptId],
    );
    const reservation = await reservationForInstance(store, instanceId);
    const closed = attempt
      ? await getSubscription(store, attempt.closed_subscription_id)
      : null;
    const now = store.now();
    const noActivePower = attempt
      ? !(await store.operationsFor(attempt.instance_id)).some(
          (op) =>
            ["power_on", "power_off"].includes(op.kind) &&
            ["pending", "running", "ambiguous"].includes(op.status),
        )
      : false;
    const expiryStarted = attempt
      ? await store.getOperation(checkoutExpiryOperationId(attempt.id))
      : null;
    const eligibility =
      attempt && reservation && closed
        ? await checkReinstatementEligibility(store, {
            reservation,
            closed,
            now,
          })
        : null;
    const terminalRefusal =
      !attempt ||
      !reservation ||
      !closed ||
      attempt.state !== "pending" ||
      attempt.instance_id !== instanceId ||
      attempt.account_id !== row.account_id ||
      expiryStarted !== null ||
      now >= attempt.fence_expires_at ||
      eligibility?.ok !== true;
    const healthyStatus = ["active", "trialing"].includes(
      input.subscription.status,
    );
    if (!terminalRefusal && healthyStatus && noActivePower) {
      await clearRefundRequired(store, attempt);
      return {
        patch: { instance_id: instanceId },
        blockedInstanceId: null,
        reinstatementAttemptId: attempt.id,
      };
    }
    if (attempt && terminalRefusal) {
      await raiseRefundRequired(
        store,
        attempt,
        `subscription=${row.id}; linkage predicates failed; paymentStatus=${input.session?.paymentStatus ?? "unknown"}; observed=${new Date(now).toISOString()}`,
      );
    }
    return {
      patch: {},
      // The retained instance belongs to this same account. The generic
      // prior-customer-data incident is for cross-customer linkage only.
      blockedInstanceId: null,
      reinstatementAttemptId: null,
    };
  }
  // A subscription whose first payment never succeeded stays unlinked: the
  // office page reads a linked row as paid and would stop offering payment.
  // Stripe never moves a subscription back into these statuses, so the first
  // fetched paid status links it here.
  if (NEVER_PAID.has(input.subscription.status))
    return { patch: {}, blockedInstanceId: null, reinstatementAttemptId: null };
  // Subscription history is independent of the asset row. An INNER JOIN here
  // would fail open when the retained instance had no provider_assets row.
  const priorCancellation = await store.sqlGet<{ id: string }>(
    "select id from subscriptions where instance_id = $1 " +
      "and (cancel_at_period_end = 1 or ended_at is not null) limit 1",
    [instanceId],
  );
  const asset = await store.assetForInstance(instanceId);
  const forbidden =
    priorCancellation !== null ||
    asset?.asset_state === "cancel_scheduled" ||
    asset?.asset_state === "cancelled";
  return forbidden
    ? { patch: {}, blockedInstanceId: instanceId, reinstatementAttemptId: null }
    : {
        patch: { instance_id: instanceId },
        blockedInstanceId: null,
        reinstatementAttemptId: null,
      };
}

/** Slice 2 left `instances.subscription_state` as a stub column. This is the only
 * writer of it. */
async function mirrorToInstance(
  store: Store,
  sub: SubscriptionRow,
): Promise<void> {
  if (!sub.instance_id) return;
  const current = await currentSubscriptionForInstance(store, sub.instance_id);
  if (current?.id !== sub.id) return;
  const inst = await store.getInstance(sub.instance_id);
  if (!inst || inst.subscription_state === sub.status) return;
  if (
    !(await store.casInstance(inst.id, inst.version, {
      subscription_state: sub.status,
    }))
  ) {
    throw new Error(
      `instance ${inst.id} moved while its subscription state was being mirrored`,
    );
  }
}
