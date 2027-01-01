// An operator's new order for an office whose order the provider refused
// (README.md, "Order again after a refusal").
//
// It orders nothing itself: it opens a create_instance operation with the next
// intent id, and the tick loop sends the order through the latch
// (create-latch.ts). The refused intent stays as it is.
//
// The rule is never two servers. So every earlier order must be exactly
// "rejected": an order with no answer, or an unclear one, may have a server.

import { clearAttentionIn } from "./attention.ts";
import { deadlinesFor } from "./operations.ts";
import type { ProviderAdapter } from "./provider.ts";
import {
  createOperationId,
  PROVISIONING_STATUSES,
} from "./provisioning-start.ts";
import { createIntentId } from "./run-preparation.ts";
import { reservationByName } from "./signup.ts";
import type { OperationRow, Store } from "./store.ts";
import type { SubscriptionRow } from "./stripe/billing-store.ts";
import type { StripeObjectReader } from "./stripe/reader.ts";

export interface OrderAgainDeps {
  store: Store;
  find: ProviderAdapter["find"];
  getSubscription: StripeObjectReader["getSubscription"];
}

export interface OrderAgainPlan {
  officeName: string;
  instanceId: string;
  hostname: string;
  /** The number of the new order: 2 after one refusal. */
  attempt: number;
  /** Every earlier order, oldest first. */
  refused: { intentId: string; operationId: string; reason: string | null }[];
  intentId: string;
  operationId: string;
  plan: string;
  region: string;
  subscriptionId: string;
  accessWindowEndsAt: number;
}

export type OrderAgainRefusalCode =
  /** No office has this name. */
  | "no_office"
  | "not_provisioning"
  /** The asset row names a server, is not "none", or is missing. */
  | "has_server"
  /** The office has no create operation at all. */
  | "no_refused_order"
  /** An order that is not exactly refused: unanswered, unclear, created, no
   * intent row, or an intent row for the next order already. */
  | "order_unresolved"
  /** A live operation of any kind, or a lease that still runs. */
  | "operation_live"
  /** Not exactly one paid subscription, or it is cancelled or will be. */
  | "not_paid"
  | "window_closing"
  /** find() gave a match, exact or unproven. */
  | "provider_has_order"
  | "provider_unclear"
  | "stripe_unclear"
  /** The office is not in the state that the plan was made from. */
  | "plan_changed";

export interface OrderAgainRefusal {
  kind: "refused";
  code: OrderAgainRefusalCode;
  reason: string;
}

/** The access window is set at the sign-up and nothing moves it. After it, our
 * key cannot set the server up and the customer cannot get the invite. */
export const ORDER_AGAIN_MIN_WINDOW_MS = 24 * 60 * 60_000;

const LIVE = ["pending", "running", "ambiguous"];

interface Case {
  plan: OrderAgainPlan;
  runId: string;
  orders: OperationRow[];
  subscription: SubscriptionRow;
}

/** What an order would do, or why there can be none. Writes nothing. */
export async function planOrderAgain(
  deps: OrderAgainDeps,
  officeName: string,
): Promise<OrderAgainRefusal | { kind: "ready"; plan: OrderAgainPlan }> {
  const found = await caseFor(deps.store, officeName);
  if ("kind" in found) return found;
  const { plan, subscription } = found;

  for (const { intentId } of plan.refused) {
    let box;
    try {
      box = await deps.find(intentId);
    } catch (err) {
      return refuse(
        "provider_unclear",
        `the provider cannot show that order ${intentId} made no server: ${messageOf(err)}`,
      );
    }
    if (box)
      return refuse(
        "provider_has_order",
        `the provider has server ${box.providerId} for the refused order ${intentId}`,
      );
  }

  const at = `subscription ${subscription.id}`;
  let fresh;
  try {
    fresh = await deps.getSubscription(subscription.id);
  } catch (err) {
    return refuse("stripe_unclear", `cannot read ${at}: ${messageOf(err)}`);
  }
  if (fresh.kind !== "ok")
    return refuse(
      "stripe_unclear",
      fresh.kind === "absent"
        ? `Stripe has no ${at}`
        : `cannot read ${at}: ${fresh.reason}`,
    );
  const now = fresh.object;
  if (
    now.id !== subscription.id ||
    now.customerId !== subscription.stripe_customer_id
  )
    return refuse(
      "stripe_unclear",
      `Stripe's ${at} is not the one in our records`,
    );
  // canceledAt is set while a cancellation is booked, for a custom date too.
  if (
    !PROVISIONING_STATUSES.includes(now.status) ||
    now.endedAt !== null ||
    now.cancelAtPeriodEnd ||
    now.canceledAt !== null
  )
    return refuse(
      "not_paid",
      `${at} is not paid or is cancelled at Stripe (${now.status})`,
    );
  return { kind: "ready", plan };
}

/** Open the order of this plan, in one transaction. */
export async function orderAgain(
  store: Store,
  plan: OrderAgainPlan,
  args: { by: string; reason: string },
): Promise<OrderAgainRefusal | { kind: "ordered"; plan: OrderAgainPlan }> {
  return store.tx(async () => {
    // Two runs, and a cancellation from Stripe, wait here for each other. The
    // sweep that opens first orders takes the same lock first.
    await store.sqlGet(
      "select id from subscriptions where id = $1 for update",
      [plan.subscriptionId],
    );
    const found = await caseFor(store, plan.officeName);
    if ("kind" in found) return found;
    if (orderOf(found.plan) !== orderOf(plan))
      return refuse(
        "plan_changed",
        `${plan.officeName} changed after the plan was made; run the command again`,
      );

    for (const order of found.orders) {
      // A process that died between the refusal and the tick's finish left its
      // lease. Without this, a holder that only hung could still raise
      // attention for the old order.
      if (
        order.lease_holder !== null &&
        !(await store.casOperation(
          { id: order.id, version: order.version, holder: order.lease_holder },
          { lease_until: null, lease_holder: null },
        ))
      )
        throw new Error(`operation ${order.id} moved while ordering again`);
    }

    const deadlines = deadlinesFor("create_instance");
    await store.enqueue({
      id: plan.operationId,
      instance_id: plan.instanceId,
      kind: "create_instance",
      inactivity_deadline_at: store.now() + deadlines.inactivityMs,
      absolute_deadline_at: store.now() + deadlines.absoluteMs,
      evidence: { runId: found.runId, intentId: plan.intentId },
    });
    // The new order raises its own, so a second refusal is not silent.
    const refused = new Set(found.orders.map((order) => order.id));
    for (const open of await store.openReasons(plan.instanceId)) {
      if (refused.has(open.source_op_id))
        await clearAttentionIn(store, plan.instanceId, open.id, args.by);
    }
    await store.appendAudit({
      actor: args.by,
      instance_id: plan.instanceId,
      action: "order_again",
      target: plan.operationId,
      outcome: "started",
      detail: JSON.stringify({
        reason: args.reason,
        intent: plan.intentId,
        refused: plan.refused.map((order) => order.intentId),
      }),
    });
    return { kind: "ordered", plan };
  });
}

/** Which order a plan is, for the comparison inside the transaction. */
function orderOf(plan: OrderAgainPlan): string {
  return JSON.stringify([
    plan.instanceId,
    plan.attempt,
    plan.refused.map((order) => order.intentId),
    plan.subscriptionId,
  ]);
}

/** The part that our own rows decide. */
async function caseFor(
  store: Store,
  officeName: string,
): Promise<OrderAgainRefusal | Case> {
  const reservation = await reservationByName(store, officeName);
  if (!reservation)
    return refuse("no_office", `no office is named ${officeName}`);
  const instanceId = reservation.instance_id;
  const instance = await store.getInstance(instanceId);
  const runId = instance?.run_id;
  if (!instance || !runId || instance.service_state !== "provisioning")
    return refuse(
      "not_provisioning",
      `${officeName} is not in setup (${instance?.service_state ?? "no instance row"})`,
    );
  const asset = await store.assetForInstance(instanceId);
  if (!asset || asset.provider_id !== null || asset.asset_state !== "none")
    return refuse(
      "has_server",
      `${officeName} may have a server (${asset ? `${asset.asset_state}, ${asset.provider_id ?? "no id"}` : "no asset row"})`,
    );

  const operations = await store.operationsFor(instanceId);
  const orders = operations.filter((op) => op.kind === "create_instance");
  if (orders.length === 0)
    return refuse("no_refused_order", `${officeName} has no order yet`);
  const refused: OrderAgainPlan["refused"] = [];
  for (const [i, order] of orders.entries()) {
    const intentId = createIntentId(instanceId, i + 1);
    const intent = await store.getIntent(intentId);
    if (
      intent?.state !== "rejected" ||
      intent.provider_id !== null ||
      sentIntentOf(order, intentId) !== intentId
    )
      return refuse(
        "order_unresolved",
        `order ${intentId} was not refused (${intent?.state ?? "not sent"}, operation ${order.status}), so it may make a server`,
      );
    refused.push({ intentId, operationId: order.id, reason: intent.reason });
  }
  const attempt = orders.length + 1;
  const intentId = createIntentId(instanceId, attempt);
  if (await store.getIntent(intentId))
    return refuse("order_unresolved", `order ${intentId} exists already`);
  const busy = operations.find(
    (op) =>
      LIVE.includes(op.status) ||
      (op.kind === "create_instance" && (op.lease_until ?? 0) > store.now()),
  );
  if (busy) return refuse("operation_live", `operation ${busy.id} still runs`);
  const failed = orders.every((order) => order.status === "failed");
  if (!failed)
    return refuse("order_unresolved", `an order of ${officeName} did not fail`);

  const linked = await store.sqlAll<SubscriptionRow>(
    "select * from subscriptions where instance_id = $1",
    [instanceId],
  );
  const paid = linked.filter(
    (row) =>
      PROVISIONING_STATUSES.includes(row.status) && row.ended_at === null,
  );
  const [subscription] = paid;
  if (
    !subscription ||
    paid.length !== 1 ||
    subscription.cancel_at_period_end !== 0 ||
    subscription.canceled_at !== null
  )
    return refuse(
      "not_paid",
      `${officeName} has no paid subscription, or it is cancelled`,
    );

  const accessWindowEndsAt = instance.access_window_expires_at ?? 0;
  if (accessWindowEndsAt - store.now() < ORDER_AGAIN_MIN_WINDOW_MS)
    return refuse(
      "window_closing",
      `less than 24 hours are left to set ${officeName} up (until ${new Date(accessWindowEndsAt).toISOString()}); refund the customer`,
    );

  return {
    plan: {
      officeName,
      instanceId,
      hostname: instance.name,
      attempt,
      refused,
      intentId,
      operationId: createOperationId(instanceId, attempt),
      plan: instance.plan,
      region: instance.region,
      subscriptionId: subscription.id,
      accessWindowEndsAt,
    },
    runId,
    orders,
    subscription,
  };
}

/** The intent that an operation says it used; `expected` when it names none. */
function sentIntentOf(order: OperationRow, expected: string): unknown {
  return (
    (JSON.parse(order.evidence) as { intentId?: unknown }).intentId ?? expected
  );
}

function refuse(
  code: OrderAgainRefusalCode,
  reason: string,
): OrderAgainRefusal {
  return { kind: "refused", code, reason };
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
