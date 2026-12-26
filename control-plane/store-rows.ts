// The rows of the control-plane store and the values their columns take.

export type Clock = () => number;

/** What a statement may be bound to. Deliberately narrow: times are integers,
 * booleans are 0/1, and JSON arrives already serialised. */
export type SqlArgs = (string | number | null)[];

/** Identifies a leaseholder's claim on a row: only this holder, at this
 * version, may write. Produced by the lease/headroom check immediately before
 * acting, never carried over from an earlier read. */
export interface Fence {
  id: string;
  version: number;
  holder: string;
}

export type ServiceState =
  "provisioning" | "live" | "suspended" | "deprovisioned";

export type OperationStatus =
  "pending" | "running" | "succeeded" | "failed" | "ambiguous";

/** Statuses that hold the one-active slot for an (instance, kind) pair. */
export const ACTIVE_STATUSES: OperationStatus[] = [
  "pending",
  "running",
  "ambiguous",
];

export type Severity = "info" | "warning" | "critical";

/**
 * What CONDITION an attention row is about, so that clearing can be about the
 * condition rather than about whichever operation happened to raise it.
 *
 * Keying only on the source operation is what let evidence progress erase a
 * failed revocation: the operation was making progress, the revocation still had
 * not happened.
 */
export type ReasonClass =
  "inactivity_deadline" | "absolute_deadline" | "operation_condition";

export const SEVERITY_RANK: Record<Severity, number> = {
  info: 1,
  warning: 2,
  critical: 3,
};

/**
 * The provider_assets rows reconcile still polls. An absent asset (the provider
 * answered 404) on an office whose data end is recorded has nothing left to
 * tell us. While the office is not deprovisioned, polling continues, so a 404
 * the provider takes back still clears the lifecycle alert it raised.
 */
export const STILL_RECONCILED =
  "not (provider_assets.asset_state = 'absent' and exists (select 1 from instances ri " +
  "where ri.id = provider_assets.instance_id and ri.service_state = 'deprovisioned'))";

export interface InstanceRow {
  id: string;
  run_id: string | null;
  name: string;
  plan: string;
  region: string;
  service_state: ServiceState;
  goal: string;
  subscription_state: string;
  attention_state: "clear" | "needs_operator";
  attention_reason: string | null;
  attention_severity: Severity | null;
  attention_raised_at: number | null;
  acknowledged_at: number | null;
  acknowledged_by: string | null;
  access_window_expires_at: number | null;
  customer_ssh_key: string | null;
  customer_ssh_key_fingerprint: string | null;
  ssh_login_user: string | null;
  certificate_contact_next_check_at: number | null;
  certificate_contact_claim_until: number | null;
  certificate_contact_claim_holder: string | null;
  certificate_contact_version: number | null;
  version: number;
  created_at: number;
  updated_at: number;
}

export interface AssetRow {
  id: string;
  instance_id: string;
  provider: string;
  provider_id: string | null;
  intent_id: string | null;
  asset_state: string;
  ipv4: string | null;
  service_ends_at: string | null;
  host_key_fingerprint: string | null;
  next_reconcile_at: number;
  version: number;
  created_at: number;
  updated_at: number;
}

export interface OperationRow {
  id: string;
  instance_id: string;
  kind: string;
  status: OperationStatus;
  attempt: number;
  next_attempt_at: number;
  lease_until: number | null;
  lease_holder: string | null;
  inactivity_deadline_at: number;
  absolute_deadline_at: number;
  evidence: string;
  evidence_at: number;
  /** Flagged separately, because a crossed ABSOLUTE ceiling stays crossed while
   * an inactivity flag is cleared by the next piece of evidence. One column
   * would make the absolute condition flap. */
  inactivity_flagged: number;
  absolute_flagged: number;
  version: number;
  created_at: number;
  updated_at: number;
}

export interface IntentRow {
  intent_id: string;
  state: "intended" | "created" | "rejected" | "ambiguous";
  latched_at: number;
  plan: string;
  region: string;
  provider_id: string | null;
  reason: string | null;
  version: number;
}

export interface AttentionReasonRow {
  id: string;
  instance_id: string;
  source_op_id: string;
  reason_class: ReasonClass;
  reason: string;
  severity: Severity;
  raised_at: number;
  cleared_at: number | null;
  acknowledged_at: number | null;
  acknowledged_by: string | null;
  version: number;
}

/**
 * Where an office is on the probe ladder, and how many consecutive checks have
 * failed.
 *
 * `strikes` is a COUNT, not a flag, because the design's threshold is three
 * consecutive failures and a single flap is not an outage. It is persisted
 * rather than recomputed because there is nothing to recompute it from: a probe
 * leaves no other trace.
 *
 * `next_check_at` plus `claim_until`/`claim_holder` are what stop two
 * overlapping ticks probing the same office and counting one outage twice. The
 * claim is taken by the same UPDATE that tests whether the row is due, so there
 * is no read-then-act window between the two.
 */
export interface LivenessRow {
  instance_id: string;
  rung: string;
  strikes: number;
  checked_at: number | null;
  next_check_at: number;
  claim_until: number | null;
  claim_holder: string | null;
  version: number;
  created_at: number;
  updated_at: number;
}

// A welcome row is due only at a step whose copy Nil approved
// (WELCOME_MAILS_APPROVED; a test passes its own count): a series waits at the
// first mail past them and goes on when the copy ships. A whole number from
// the code, never input, so it goes in the SQL as a literal.
export function welcomeStepSendable(approved: number): string {
  if (!Number.isInteger(approved) || approved < 0) {
    throw new Error(`not a count of approved welcome mails: ${approved}`);
  }
  return `next_step < ${approved}`;
}

/**
 * One office's welcome series (welcome-mail-watch.ts). The row is created when
 * the office first goes from provisioning to live, so `live_at` is the only
 * record of that moment. `next_due_at` null means the series is over.
 * `tips` 0 marks a later office of an account that already had a series: it
 * gets the first mail only. An opt-out covers every row of the account.
 */
export interface WelcomeMailRow {
  instance_id: string;
  account_id: string;
  live_at: number;
  tips: number;
  next_step: number;
  next_due_at: number | null;
  unsubscribe_token: string;
  opted_out_at: number | null;
  version: number;
  created_at: number;
  updated_at: number;
}

export interface AuditRow {
  seq: number;
  ts: number;
  actor: string;
  instance_id: string | null;
  action: string;
  target: string;
  outcome: string;
  detail: string | null;
}

/** JSON text from one progress read. Keeping the wire shape here avoids
 * importing customer projection policy into the Store. */
export interface ProgressRows {
  reservation: string | null;
  instance: string | null;
  operations: string;
  asset: string | null;
  attention: string;
  liveness: string | null;
  subscription: string | null;
  /** The reservation is unpaid and its Checkout is over (reservation-hold.ts). */
  checkout_over: boolean | null;
}

export interface WorkSchedule {
  /** A provider reconciliation or claimable operation can run now. */
  tickDue: boolean;
  cadenceDue: boolean;
  livenessDue: boolean;
  /** Earliest actionable scheduled time across every class. */
  nextDueAt: number | null;
}

export interface WorkScheduleOptions {
  providerConfigured: boolean;
  provisioningConfigured: boolean;
  checkoutConfigured: boolean;
  cadenceConfigured: boolean;
  livenessConfigured: boolean;
  /** The welcome series may send (welcomeMailConfigured). Absent means no. */
  welcomeMailConfigured?: boolean;
  /** How many welcome mails have approved copy. Absent means
   * WELCOME_MAILS_APPROVED. */
  welcomeMailsApproved?: number;
  enterpriseInvoicesConfigured?: boolean;
  staleProvisioningMs: number;
  staleProvisioningReason: string;
}
