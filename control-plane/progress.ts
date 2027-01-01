// What the customer is shown while their office is being built.
//
// A projection, and deliberately a narrow one. Three rules shape it:
//
//   IT MAY NOT INVENT PROGRESS. A step with no operation row is `waiting`,
//   never `done`. The ladder is derived by walking `nextKind` from the
//   instance's OWN goal rather than hand-copied, so it cannot drift from the
//   chain the machine will actually run - and so a goal of `live` does not
//   promise a revocation step nothing will ever enqueue.
//
//   RAW EVIDENCE NEVER CROSSES. Operation evidence is JSON we wrote, but some
//   of its fields carry remote output (an ssh failure, an apt reason, systemd's
//   answer), and a future handler can add more without anyone remembering this
//   file. So a step carries its kind, label, state and times, and nothing from
//   its evidence. Attention reasons get the same treatment for the same reason -
//   they are operator-facing strings and some interpolate remote text - so the
//   customer view carries the case, the class and the severity, never the
//   string.
//
//   IT IS READ-ONLY. Nothing here writes, enqueues or acts. The web app holds
//   no other verb.

import { accessForRows, windowIsOpen, type AccessView } from "./access.ts";
import {
  cancellationStateFrom,
  decidePaymentLifecycle,
  isCustomerCancellation,
  isEndedByStripe,
  latestDunningSuspension,
  PAYMENT_AFTER_DELETION,
  paymentDeletionDue,
  RETENTION_MS,
  scheduledEndBy,
  type LifecyclePhase,
  type ScheduledEndBy,
} from "./lifecycle.ts";
import {
  checkReinstatementEligibility,
  REFUND_REQUIRED,
  reinstatementFactsFor,
  type ReinstatementRefusal,
} from "./reinstatement.ts";
import { serverKeyFor, type ServerKeyView } from "./customer-key-state.ts";
import { LIVENESS_REASON, LIVENESS_STRIKES } from "./liveness.ts";
import { PROVISIONING_STALL_REASON } from "./provisioning-stall-sql.ts";
import {
  type Goal,
  type OperationKind,
  DECLARED_UNIMPLEMENTED_KINDS,
  nextKind,
} from "./operations.ts";
import type { SubscriptionRow } from "./stripe/billing-store.ts";
import {
  ACTIVE_STATUSES,
  type AssetRow,
  type AttentionReasonRow,
  type InstanceRow,
  type LivenessRow,
  type OperationRow,
  type ReasonClass,
  type ServiceState,
  type Severity,
  type Store,
} from "./store.ts";
import {
  chargedCurrency,
  planDisplayForProviderProduct,
  type ReservationRow,
} from "./signup.ts";

export type { AccessView };

export type StepState = "waiting" | "active" | "checking" | "done" | "failed";

export interface ProgressStep {
  kind: OperationKind;
  label: string;
  state: StepState;
  startedAt: number | null;
  finishedAt: number | null;
  elapsedMs: number | null;
}

/**
 * What an attention item is about, for the customer:
 *   office_down    - a live office does not answer our outside checks.
 *   office_problem - work on an office that is set up went wrong, or a payment
 *                    did not bring an office back.
 *   setup_slow, setup_overdue, setup_problem - the setup still runs.
 */
export type AttentionKind =
  | "office_down"
  | "office_problem"
  | "setup_slow"
  | "setup_overdue"
  | "setup_problem";

export interface AttentionView {
  kind: AttentionKind;
  /** Not read by this version's page. A tab opened before `kind` existed polls
   * this server, and its page fails on an item without it. */
  reasonClass: ReasonClass;
  severity: Severity;
  raisedAt: number;
  acknowledged: boolean;
  /** When the customer should email us. At or before the view's asOf: now. */
  emailAfter: number;
  /** office_down only: when a restart ended that did not bring the office
   * back. */
  restartedAt: number | null;
  /** Our English for the item, never the operator-facing reason string. */
  summary: string;
}

export interface SubscriptionView {
  status: string;
  currentPeriodEnd: number | null;
  cancelAtPeriodEnd: boolean;
  /** An ACTIVE full discount, per the design: comped is not a flag we keep.
   * "Active" is load-bearing - a cached 100% discount that has already ended is
   * not a reason to tell somebody they are not being charged. */
  comped: boolean;
  /** Set once service has actually ended. Null while it still runs, including
   * while a cancellation is merely SCHEDULED - which is why the page can say
   * "scheduled to end" without claiming it has. */
  endedAt: number | null;
  /** True only for the customer's own cancellation. A dunning cancellation ends
   * the same subscription and means something completely different. */
  customerCancelled: boolean;
  /** Who scheduled the end at the period end, while the subscription still
   * runs; null when none is scheduled. Keep my office shows only for
   * "customer". */
  scheduledEndBy: ScheduledEndBy | null;
  cancellationPolicy: "legacy" | "launch";
}

/**
 * The end-of-life timeline, as dates the customer can plan around.
 *
 * Only ever built from PROVEN instants. Before service ends there is no
 * timeline at all, because a scheduled cancellation is reversible and a page
 * that counted its grace week down from a projection would be counting down
 * something the customer can still cancel.
 *
 * `retentionEnd` is when we REQUEST permanent deletion (manager ruling
 * R-2026-08-10-3), not when the provider performs it. The copy says exactly
 * that, and a provider term that would end sooner raises attention instead of
 * shortening the promise.
 */
export interface LifecycleView {
  phase: LifecyclePhase;
  graceEnd: number | null;
  retentionEnd: number | null;
  poweredOff: boolean;
  reinstate:
    | { allowed: true; reason: null }
    | { allowed: false; code: ReinstatementRefusal; reason: string };
}

/**
 * The handoff, as the customer's own actions rather than as machine states.
 *
 * `invite` tracks the operation THEY opened, so a mint that is still running,
 * that failed, or that is ambiguous is visible as itself rather than as an
 * absent link. `operationId` is what the browser fetches the minted URL with;
 * it is an opaque row id and carries no material.
 *
 * `handoffConfirmed` is deliberately not a column. Confirmation IS the
 * revocation request: a customer who clicked has a revoke_access row, and one
 * that arrived any other way is not described as their confirmation.
 */
export interface HandoffView {
  /** Whether a mint may be opened right now: the window is open and the
   * customer's key is on the server, the two facts requests.ts checks. False
   * is not "the window closed"; `access` says that. */
  canMint: boolean;
  invite: {
    state: StepState | "none";
    operationId: string | null;
    /** Set only once a mint has SUCCEEDED, so the page can say a link was
     * produced without saying anything about the link. */
    mintedAt: number | null;
  };
  revocation: {
    state: StepState | "none";
    /** True only for a revocation the customer asked for. A row opened by an
     * operator or by the chain is still shown, but never described as their
     * confirmation. */
    customerConfirmed: boolean;
    confirmedAt: number | null;
  };
}

/** Where the office is on the probe ladder, and how many consecutive checks
 * have failed. Three strikes is the design's threshold for calling it
 * unreachable, and we never restart a ready office by ourselves. */
export interface LivenessView {
  rung: string;
  words: string;
  strikes: number;
  checkedAt: number | null;
  unreachable: boolean;
}

/**
 * The customer's restart, as a state rather than as a button that may or may
 * not work.
 *
 * Called RESTART and not reboot throughout the customer-facing surface. That is
 * not only copy: the web-boundary test forbids any file under web/ from
 * containing an operation kind, so the app literally cannot name `reboot`, and
 * a page therefore cannot ask for one by spelling it.
 */
export interface RestartView {
  state: StepState | "none";
  active: boolean;
  lastRequestedAt: number | null;
}

export interface ProgressView {
  /** Control-plane time when this view was projected. The browser advances
   * live timers from this anchor instead of trusting its own wall clock. */
  asOf: number;
  instanceId: string;
  officeName: string;
  hostname: string;
  sshTarget: string | null;
  plan: string;
  tier: import("./plans.ts").PlanDisplay;
  serviceState: ServiceState;
  goal: Goal;
  /**
   * Where this instance's box came from. `adopted` means an existing server was
   * linked to it rather than ordered - the create step is then omitted from the
   * ladder rather than left waiting forever beside real progress, and this field
   * is what lets the page say so instead of a step silently vanishing.
   */
  origin: "created" | "adopted";
  steps: ProgressStep[];
  /** Operations that are real but not part of this goal's chain - a revocation
   * driven by an operator, a billing suspension. Shown rather than hidden: they
   * happened. */
  otherOperations: ProgressStep[];
  ready: boolean;
  /** The box is gone (service_state deprovisioned). An ended office is never
   * ready, and its projection carries no SSH command and no attention: there
   * is nothing left for the customer to open, reach or check. */
  ended: boolean;
  attention: AttentionView[];
  access: AccessView;
  handoff: HandoffView;
  /** The server administrator key: what the customer still has to do. */
  serverKey: ServerKeyView;
  liveness: LivenessView | null;
  restart: RestartView;
  subscription: SubscriptionView | null;
  /** Unpaid with its Checkout over: Continue is refused, and a new signup for
   * the name takes it over. */
  checkoutOver: boolean;
  /** Null until the customer's cancellation has actually taken effect. */
  lifecycle: LifecycleView | null;
}

/** Human labels. Functional copy only; the provisioning actor is "Hosted Isomux
 * Provisioning" wherever an actor is named. */
const LABELS: Record<OperationKind, string> = {
  create_instance: "Ordering your server",
  wait_for_address: "Waiting for the server address",
  wait_for_ssh: "Waiting for the server to answer",
  first_contact: "Securing our temporary access",
  install_customer_key: "Installing your SSH key",
  arm_revocation: "Setting a timer for our access to expire",
  wait_for_package_manager: "Waiting for the server's package manager",
  set_dns: "Setting your office's address",
  run_installer: "Installing Isomux",
  restart_for_updates: "Finishing your server's updates",
  verify_https: "Checking your office over HTTPS",
  mint_invite: "Preparing your owner invite",
  revoke_access: "Removing our access",
  power_off: "Suspending the office",
  reboot: "Restarting your server",
  power_on: "Bringing your office back",
  expire_checkout: "Closing an unfinished reinstatement payment",
  cancel_asset: "Cancelling your server with the provider",
  remove_dns: "Removing your office's address",
  repoint_dns: "Updating your office's address",
  payment_notice: "Emailing you the deletion date",
  payment_reminder: "Emailing you a reminder of the deletion date",
};

/**
 * The chain, walked rather than written down.
 *
 * Starting at `create_instance` and following `nextKind` under the instance's
 * stored goal is what keeps this list honest: if the chain changes, this
 * changes with it, and a kind the chain never reaches cannot appear.
 */
export function ladderFor(goal: Goal): OperationKind[] {
  const ladder: OperationKind[] = ["create_instance"];
  let cursor: OperationKind | null = "create_instance";
  while (cursor) {
    const next: OperationKind | null = nextKind(cursor, goal);
    if (!next) break;
    if (ladder.includes(next)) {
      throw new Error(`the operation chain loops at ${next}`);
    }
    ladder.push(next);
    cursor = next;
  }
  return ladder;
}

function stateOf(op: OperationRow | undefined): StepState {
  if (!op) return "waiting";
  switch (op.status) {
    case "succeeded":
      return "done";
    case "failed":
      return "failed";
    case "ambiguous":
      return "checking";
    default:
      return "active";
  }
}

const RUNG_WORDS: Record<string, string> = {
  dns: "waiting for the name to resolve",
  "wrong-box": "the name points somewhere else",
  tcp: "waiting for the office to accept connections",
  tls: "waiting for the certificate",
  readyz: "waiting for the office to report ready",
  ok: "the office is serving",
  locked: "the office is locked by its owner",
};

/** Whether a problem of each operation is shown to the customer. False: only
 * we can act on it, and it changes nothing they can see. */
export const OPERATION_SHOWN: Record<OperationKind, boolean> = {
  create_instance: true,
  wait_for_address: true,
  wait_for_ssh: true,
  first_contact: true,
  install_customer_key: true,
  arm_revocation: true,
  wait_for_package_manager: true,
  set_dns: true,
  run_installer: true,
  restart_for_updates: true,
  verify_https: true,
  mint_invite: true,
  revoke_access: true,
  power_off: false,
  reboot: true,
  power_on: true,
  expire_checkout: false,
  cancel_asset: false,
  remove_dns: false,
  repoint_dns: false,
  payment_notice: false,
  payment_reminder: false,
};

/** How long a customer waits before they email us about anything but an office
 * that is down. */
const EMAIL_AFTER_MS = 12 * 60 * 60_000;

/** The same for an office that is down. Many of them answer again by
 * themselves within minutes. */
const DOWN_EMAIL_AFTER_MS = 15 * 60_000;

/** A restart ends when the provider accepts it, and the server then needs a
 * few minutes. Only a check at least this long after the end shows that the
 * restart did not help. */
const RESTART_SETTLE_MS = 5 * 60_000;

/** Conditions with no operation behind them that the customer still reads
 * about: they paid, and the payment brought no office back. */
function isPaidWithoutOffice(source: string): boolean {
  return (
    source === PAYMENT_AFTER_DELETION ||
    source.startsWith(`${REFUND_REQUIRED}:`)
  );
}

const SETUP_KINDS: Record<ReasonClass, AttentionKind> = {
  inactivity_deadline: "setup_slow",
  absolute_deadline: "setup_overdue",
  operation_condition: "setup_problem",
};

const ATTENTION_WORDS: Record<AttentionKind, string> = {
  office_down: "The office is not answering our checks.",
  office_problem: "A step for the office did not finish as expected.",
  setup_slow: "A setup step is taking longer than expected.",
  setup_overdue: "A setup step passed its time limit.",
  setup_problem: "A setup step did not go as expected.",
};

interface AttentionFacts {
  instance: InstanceRow;
  operations: OperationRow[];
  /** The newest operation of each kind. */
  byKind: Map<string, OperationRow>;
  ladder: OperationKind[];
  ready: boolean;
  access: AccessView;
  liveness: LivenessRow | null;
  now: number;
}

/** The case a reason is for the customer, or null when it is only for us. A
 * source we do not know is for us. */
function attentionKindOf(
  reason: AttentionReasonRow,
  facts: AttentionFacts,
): AttentionKind | null {
  const source = reason.source_op_id;
  if (source === "") {
    // Only live offices are checked, so nothing closes this reason while the
    // office is powered off.
    if (reason.reason === LIVENESS_REASON)
      return facts.instance.service_state === "live" ? "office_down" : null;
    return reason.reason === PROVISIONING_STALL_REASON ? "setup_problem" : null;
  }
  if (isPaidWithoutOffice(source)) return "office_problem";
  const op = facts.operations.find((row) => row.id === source);
  if (!op) return null;
  const kind = op.kind as OperationKind;
  if (!OPERATION_SHOWN[kind]) return null;
  // Only an operation's own success closes its reasons, so the reason of one
  // that a later one replaced stays open.
  if (facts.byKind.get(kind)?.id !== op.id) return null;
  return !facts.ready && facts.ladder.includes(kind)
    ? SETUP_KINDS[reason.reason_class]
    : "office_problem";
}

/** When the restart ended that did not bring a down office back, or null. */
function failedRestartAt(raisedAt: number, facts: AttentionFacts) {
  const restart = facts.byKind.get("reboot");
  if (restart?.status !== "succeeded") return null;
  const endedAt = restart.updated_at;
  const { liveness } = facts;
  return endedAt >= raisedAt &&
    liveness &&
    liveness.strikes > 0 &&
    (liveness.checked_at ?? 0) >= endedAt + RESTART_SETTLE_MS
    ? endedAt
    : null;
}

function attentionSummary(
  item: Pick<AttentionView, "kind" | "emailAfter" | "restartedAt">,
  facts: AttentionFacts,
): string {
  const words = [ATTENTION_WORDS[item.kind]];
  if (item.restartedAt !== null)
    words.push(
      "The last restart did not bring it back, and one more will probably not help.",
    );
  const down = item.kind === "office_down";
  if (down && facts.access.state === "gone")
    words.push("We cannot look inside the server.");
  // Our checks can fail on the way to an office that works.
  if (down)
    words.push(
      "If the office opens in a browser, ignore this: only our checks do not get through.",
    );
  words.push(
    item.emailAfter <= facts.now
      ? "Email us now."
      : down
        ? "We check the office again every minute. If this is still here after emailAfter, email us."
        : "We were told, and there is nothing to do now. If this is still here after emailAfter, email us.",
  );
  return words.join(" ");
}

/** One item per kind, the oldest first. A down office is the only item: the
 * others say to wait. */
function attentionViews(
  reasons: AttentionReasonRow[],
  facts: AttentionFacts,
): AttentionView[] {
  const items = new Map<AttentionKind, Omit<AttentionView, "summary">>();
  for (const reason of reasons) {
    const kind = attentionKindOf(reason, facts);
    if (!kind) continue;
    const seen = items.get(kind);
    const raisedAt = Math.min(reason.raised_at, seen?.raisedAt ?? Infinity);
    const down = kind === "office_down";
    const restartedAt = down ? failedRestartAt(raisedAt, facts) : null;
    items.set(kind, {
      kind,
      reasonClass: seen?.reasonClass ?? reason.reason_class,
      severity: seen?.severity === "critical" ? "critical" : reason.severity,
      raisedAt,
      // Acknowledging is NOT clearing (slice 2): a seen condition still renders.
      acknowledged:
        reason.acknowledged_at !== null && (seen?.acknowledged ?? true),
      // After a restart that did not help, a longer wait does not help.
      emailAfter: down
        ? Math.min(raisedAt + DOWN_EMAIL_AFTER_MS, restartedAt ?? Infinity)
        : raisedAt + EMAIL_AFTER_MS,
      restartedAt,
    });
  }
  const down = items.get("office_down");
  return (down ? [down] : [...items.values()]).map((item) => ({
    ...item,
    summary: attentionSummary(item, facts),
  }));
}

interface SubscriptionFacts {
  id: string;
  status: string;
  current_period_end: number | null;
  cancel_at_period_end: number;
  ended_at: number | null;
  cancellation_reason: string | null;
  cancellation_policy: "legacy" | "launch" | null;
  discount_percent_off: number | null;
  discount_ends_at: number | null;
}

function subscriptionViewOf(
  row: SubscriptionFacts,
  now: number,
): SubscriptionView {
  const discountLive =
    row.discount_ends_at === null || row.discount_ends_at > now;
  return {
    status: row.status,
    currentPeriodEnd: row.current_period_end,
    cancelAtPeriodEnd: row.cancel_at_period_end === 1,
    comped: row.discount_percent_off === 100 && discountLive,
    endedAt: row.ended_at,
    customerCancelled: isCustomerCancellation({
      endedAt: row.ended_at,
      cancellationReason: row.cancellation_reason,
    }),
    scheduledEndBy: scheduledEndBy({
      cancelAtPeriodEnd: row.cancel_at_period_end === 1,
      endedAt: row.ended_at,
      cancellationReason: row.cancellation_reason,
    }),
    cancellationPolicy:
      row.cancellation_policy === "launch" ? "launch" : "legacy",
  };
}

/** The timeline, from the SAME functions the machine decides with. A second
 * implementation here would eventually show the customer a date the tick does
 * not act on. */
async function lifecycleViewOf(
  store: Store,
  instanceId: string,
  reservation: ReservationRow,
  row: SubscriptionRow | null,
  operations: OperationRow[],
  asset: AssetRow | null,
  now: number,
): Promise<LifecycleView | null> {
  if (!row) return null;
  if (
    isEndedByStripe({
      status: row.status,
      endedAt: row.ended_at,
      cancellationReason: row.cancellation_reason,
    })
  ) {
    return paymentEndViewOf(
      store,
      instanceId,
      reservation,
      row,
      operations,
      asset,
      now,
    );
  }
  if (
    !isCustomerCancellation({
      endedAt: row.ended_at,
      cancellationReason: row.cancellation_reason,
    })
  ) {
    return null;
  }
  const subscriptionId = row.id;
  const reinstatement = await reinstatementFactsFor(store, subscriptionId, {
    lock: false,
  });
  const state = subscriptionId
    ? cancellationStateFrom(
        {
          id: subscriptionId,
          endedAt: row.ended_at,
          cancellationReason: row.cancellation_reason,
          cancellationPolicy: row.cancellation_policy,
        },
        operations,
        asset,
        now,
        reinstatement,
      )
    : null;
  if (!state) return null;
  const { timeline } = state;
  const eligibility = await checkReinstatementEligibility(store, {
    reservation,
    closed: row,
    now,
  });
  return {
    phase: timeline.phase,
    graceEnd: timeline.graceEnd,
    retentionEnd: timeline.retentionEnd,
    poweredOff:
      timeline.phase === "suspended" ||
      timeline.phase === "reinstatement_pending" ||
      timeline.phase === "checkout_expiry_due" ||
      timeline.phase === "deprovision_due",
    reinstate: eligibility.ok
      ? { allowed: true, reason: null }
      : { allowed: false, code: eligibility.code, reason: eligibility.reason },
  };
}

/**
 * The timeline of a subscription Stripe ended (a dispute, a failed-payment
 * cancel): the payment lifecycle's, from the same functions the tick decides
 * with. Keyed on the end's power-off - a dunning power_off for THIS
 * subscription, in any status - so an end with none (one before this rule, a
 * legacy row) keeps the plain view rather than claim a power-off nobody runs.
 * No grace week on this path, so graceEnd is always null.
 */
async function paymentEndViewOf(
  store: Store,
  instanceId: string,
  reservation: ReservationRow,
  row: SubscriptionRow,
  operations: OperationRow[],
  asset: AssetRow | null,
  now: number,
): Promise<LifecycleView | null> {
  if (!operations.some((op) => isDunningPowerOffFor(op, row.id))) return null;
  const eligibility = await checkReinstatementEligibility(store, {
    reservation,
    closed: row,
    now,
  });
  const reinstate: LifecycleView["reinstate"] = eligibility.ok
    ? { allowed: true, reason: null }
    : { allowed: false, code: eligibility.code, reason: eligibility.reason };
  const suspension = latestDunningSuspension(operations);
  const instance = await store.getInstance(instanceId);
  if (
    !instance ||
    !suspension ||
    suspension.subscription !== row.id ||
    suspension.poweredOffAt === null
  ) {
    // Not proven off yet: 14 days from the end is the earliest the deletion
    // can be, and the real date is never earlier.
    return {
      phase: "power_off_due",
      graceEnd: null,
      retentionEnd: row.ended_at! + RETENTION_MS,
      poweredOff: false,
      reinstate,
    };
  }
  const reinstatement = await reinstatementFactsFor(store, row.id, {
    lock: false,
  });
  const decision = decidePaymentLifecycle({
    instance,
    asset,
    operations,
    subscription: {
      id: row.id,
      status: row.status,
      endedAt: row.ended_at,
      cancellationReason: row.cancellation_reason,
    },
    reinstatement,
    now,
  });
  if (decision.phase === "serving") return null;
  return {
    phase: decision.phase,
    graceEnd: null,
    retentionEnd: paymentDeletionDue(operations, {
      ...suspension,
      poweredOffAt: suspension.poweredOffAt,
    }),
    poweredOff:
      decision.phase === "suspended" ||
      decision.phase === "reinstatement_pending" ||
      decision.phase === "checkout_expiry_due" ||
      decision.phase === "deprovision_due",
    reinstate,
  };
}

/** A dunning power_off stamped with this subscription, in any status. */
function isDunningPowerOffFor(
  op: OperationRow,
  subscriptionId: string,
): boolean {
  if (op.kind !== "power_off") return false;
  try {
    const ev = JSON.parse(op.evidence) as Record<string, unknown>;
    return ev.reason === "dunning" && ev.subscription === subscriptionId;
  } catch {
    return false;
  }
}

/**
 * Did this instance's box get ORDERED, or was an existing one linked to it?
 *
 * Decided from rows, never from a flag: no create_instance row, a provider
 * asset that is actually linked, and at least one operation that did run. A
 * fresh signup fails the second and third tests and is `created` with its
 * create step waiting, which is exactly true - nothing has been ordered yet.
 */
async function originOf(
  operations: OperationRow[],
  asset: AssetRow | null,
): Promise<"created" | "adopted"> {
  if (operations.some((op) => op.kind === "create_instance")) return "created";
  // LINKED MEANS IT HAS A PROVIDER ID, and nothing more. Requiring
  // asset_state 'active' looked equivalent and is not: asset state tracks the
  // PROVIDER'S lifecycle, so the first reconcile against a box with a cancel
  // date moved it to 'cancel_scheduled' and the create step reappeared as
  // waiting beside a running install. A live run is what showed it.
  const linked = !!asset && asset.provider_id !== null;
  if (!linked) return "created";
  return operations.length > 0 ? "adopted" : "created";
}

/**
 * The handoff panel's rows.
 *
 * `latest` per kind is already computed by the caller, and it is the right row
 * to describe: a retried mint opens a new row, and the newest one is where the
 * customer's link is coming from.
 */
function handoffFor(
  access: AccessView,
  keyInstalled: boolean,
  byKind: Map<string, OperationRow>,
  operations: OperationRow[],
): HandoffView {
  const mint = byKind.get("mint_invite");
  const revoke = byKind.get("revoke_access");
  // Their confirmation is a revocation THEY asked for. requests.ts stamps the
  // asking account into the evidence; a chain- or operator-opened row has no
  // stamp, so it renders as a revocation without being called their choice.
  const customerConfirmed = operations.some(
    (op) => op.kind === "revoke_access" && requestedByCustomer(op),
  );
  const confirmed = operations.find(
    (op) => op.kind === "revoke_access" && requestedByCustomer(op),
  );
  return {
    canMint: windowIsOpen(access) && keyInstalled,
    invite: {
      state: mint ? stateOf(mint) : "none",
      operationId: mint?.id ?? null,
      mintedAt: mint?.status === "succeeded" ? mint.evidence_at : null,
    },
    revocation: {
      state: revoke ? stateOf(revoke) : "none",
      customerConfirmed,
      confirmedAt: confirmed?.created_at ?? null,
    },
  };
}

/** Did the customer open this row? A stamp we wrote, read back as a boolean -
 * never as a string that could reach a page. */
function requestedByCustomer(op: OperationRow): boolean {
  try {
    const parsed: unknown = JSON.parse(op.evidence);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return false;
    return (parsed as Record<string, unknown>).via === "dashboard";
  } catch {
    return false;
  }
}

function livenessFor(row: LivenessRow | null): LivenessView | null {
  if (!row) return null;
  return {
    rung: row.rung,
    // Our words for the rung. An unknown rung would otherwise print a bare
    // machine token at a customer.
    words: RUNG_WORDS[row.rung] ?? "we could not classify the last check",
    strikes: row.strikes,
    checkedAt: row.checked_at,
    unreachable: row.strikes >= LIVENESS_STRIKES,
  };
}

function restartFor(byKind: Map<string, OperationRow>): RestartView {
  const op = byKind.get("reboot");
  const state = op ? stateOf(op) : "none";
  return {
    state,
    // "Active" is what the unique index would refuse a second row against, so
    // the button's availability and the machine's rule cannot disagree.
    active: !!op && ACTIVE_STATUSES.includes(op.status),
    lastRequestedAt: op?.created_at ?? null,
  };
}

function stepFor(
  kind: OperationKind,
  byKind: Map<string, OperationRow>,
): ProgressStep {
  const op = byKind.get(kind);
  const timing = timingFor(op);
  return {
    kind,
    label: LABELS[kind],
    state: stateOf(op),
    ...timing,
  };
}

function timingFor(
  op: OperationRow | undefined,
): Pick<ProgressStep, "startedAt" | "finishedAt" | "elapsedMs"> {
  if (!op) return { startedAt: null, finishedAt: null, elapsedMs: null };

  // `updated_at` means last write, not finished. Today finish() writes the
  // terminal status, lease release and evidence in one casOperation, and no
  // writer touches a terminal row afterwards. Keep that invariant here rather
  // than making the component infer it from a general-purpose timestamp.
  const finished = op.status === "succeeded" || op.status === "failed";
  const finishedAt = finished ? op.updated_at : null;
  return {
    startedAt: op.created_at,
    finishedAt,
    elapsedMs:
      finishedAt === null ? null : Math.max(finishedAt - op.created_at, 0),
  };
}

export interface ProgressArgs {
  accountId: string;
  instanceId: string;
}

/**
 * The signed-in account's view of one instance, or null.
 *
 * Null covers "no such instance" AND "not yours", and the caller answers 404 to
 * both: which of the two it was is not the asker's business.
 */
export async function projectionFor(
  store: Store,
  args: ProgressArgs,
): Promise<ProgressView | null> {
  const rows = await store.progressRows(args.instanceId);
  const parsed = <T>(text: string | null): T | null =>
    text === null ? null : (JSON.parse(text) as T);
  const reservation = parsed<ReservationRow>(rows.reservation);
  if (!reservation || reservation.account_id !== args.accountId) return null;
  const instance = parsed<InstanceRow>(rows.instance);
  if (!instance) return null;
  const asOf = store.now();

  const operations = JSON.parse(rows.operations) as OperationRow[];
  const asset = parsed<AssetRow>(rows.asset);
  // Latest row per kind: a retried step opens a new row, and the newest is the
  // one that describes where the machine is now.
  const byKind = new Map<string, OperationRow>();
  for (const op of operations) {
    const seen = byKind.get(op.kind);
    if (!seen || op.created_at >= seen.created_at) byKind.set(op.kind, op);
  }

  const goal = instance.goal as Goal;
  const origin = await originOf(operations, asset);
  const ladder = ladderFor(goal).filter(
    (kind) =>
      !(origin === "adopted" && kind === "create_instance") &&
      // An office that went past this step without a row never gets one: it
      // is older than the step, or the CLI's finish set it up.
      !(
        kind === "restart_for_updates" &&
        byKind.has("verify_https") &&
        !byKind.has(kind)
      ),
  );
  const inLadder = new Set<string>(ladder);
  const others = [...byKind.keys()]
    .filter((kind) => !inLadder.has(kind))
    .sort();

  const verifyHttps = byKind.get("verify_https");
  const access = accessForRows(instance, operations, asset, asOf);
  const subscriptionRow = parsed<SubscriptionRow>(rows.subscription);
  const livenessRow = parsed<LivenessRow>(rows.liveness);
  const liveness = livenessFor(livenessRow);
  const lifecycle = await lifecycleViewOf(
    store,
    instance.id,
    reservation,
    subscriptionRow,
    operations,
    asset,
    asOf,
  );

  const ended = instance.service_state === "deprovisioned";
  // The one terminal claim, and it rests on a SUCCEEDED probe rather than on
  // how far down the ladder we are. A probe that succeeded before the box was
  // deleted does not make a deleted office ready.
  const ready = !ended && verifyHttps?.status === "succeeded";
  const attention = attentionViews(
    JSON.parse(rows.attention) as AttentionReasonRow[],
    {
      instance,
      operations,
      byKind,
      ladder,
      ready,
      access,
      liveness: livenessRow,
      now: asOf,
    },
  );

  return {
    asOf,
    instanceId: instance.id,
    officeName: reservation.name,
    hostname: instance.name,
    sshTarget:
      !ended && instance.customer_ssh_key_fingerprint && instance.ssh_login_user
        ? `${instance.ssh_login_user}@${instance.name}`
        : null,
    plan: reservation.plan,
    // No currency before Checkout is done, and none once the subscription has
    // ended: reinstatement goes through Checkout on the USD Price, so a euro
    // customer who lapsed sees the dollar list price.
    tier: planDisplayForProviderProduct(
      instance.plan,
      subscriptionRow && subscriptionRow.ended_at === null
        ? chargedCurrency(subscriptionRow.currency)
        : null,
    ),
    serviceState: instance.service_state,
    goal,
    origin,
    steps: ladder.map((kind) => stepFor(kind, byKind)),
    otherOperations: others.map((kind) =>
      stepFor(kind as OperationKind, byKind),
    ),
    ready,
    ended,
    attention: ended ? [] : attention,
    access,
    handoff: handoffFor(
      access,
      instance.customer_ssh_key_fingerprint !== null,
      byKind,
      operations,
    ),
    serverKey: serverKeyFor(
      instance,
      operations,
      subscriptionRow?.status ?? null,
      asOf,
    ),
    liveness,
    restart: restartFor(byKind),
    checkoutOver: rows.checkout_over === true,
    subscription: subscriptionRow
      ? subscriptionViewOf(subscriptionRow, asOf)
      : null,
    lifecycle,
  };
}

/** Kinds the design names but nothing drives. Empty now; kept as the direct
 * alarm if a future declared operation is not placed in a ladder. */
export const NEVER_IN_LADDER: readonly string[] = DECLARED_UNIMPLEMENTED_KINDS;
