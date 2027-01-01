// The control-plane schema: the tables, their DDL and the late indexes.
import { INCIDENTS_DDL, INCIDENT_TABLES } from "./incidents-ddl.ts";
import { ENTERPRISE_DDL, ENTERPRISE_TABLES } from "./enterprise-ddl.ts";
import { MAIL_RELAY_DDL, MAIL_RELAY_TABLES } from "./mail-relay-ddl.ts";
import { APP_ACCESS_DDL, APP_ACCESS_TABLES } from "./app-access-ddl.ts";
import { SIGNUP_GATE_DDL, SIGNUP_GATE_TABLES } from "./signup-gate-ddl.ts";
import { SUBSCRIPTION_PLAN_PRICE_DDL } from "./subscription-plan-price-ddl.ts";

/**
 * EVERY TABLE `SCHEMA` CREATES, and the ONE list of them.
 *
 * It lives beside the statements that create them because three things have to
 * agree about this roster and a second copy is how they stop agreeing: the
 * open-time check that refuses a database of the wrong shape, the bootstrap's
 * schema-ready and zero-user-data evidence, and the grant matrix's sweeps.
 * `bootstrap.ts` re-exports it as `EXPECTED_TABLES` rather than keeping its own.
 *
 * These are literals from this file and never input, which is why callers may
 * interpolate them into a count query without a quoting helper.
 */
export const PRODUCT_TABLES = [
  "accounts",
  "attention_reasons",
  "audit_events",
  "certificate_credentials",
  "create_intents",
  "instance_liveness",
  "instances",
  "name_reservations",
  "operations",
  "provider_assets",
  "reinstatement_attempts",
  "schema_meta",
  "sequences",
  "stripe_events",
  "subscriptions",
  "welcome_mails",
  "first_paid_checkouts",
  ...INCIDENT_TABLES,
  ...ENTERPRISE_TABLES,
  ...MAIL_RELAY_TABLES,
  ...APP_ACCESS_TABLES,
  ...SIGNUP_GATE_TABLES,
] as const;

/**
 * The welcome series table (WelcomeMailRow). SCHEMA creates it on a new
 * database and migrateWelcomeMailsTable on an existing one, from this one text.
 */
export const WELCOME_MAILS_DDL = `
create table if not exists welcome_mails (
  instance_id text primary key,
  account_id text not null,
  live_at bigint not null,
  tips integer not null,
  next_step integer not null default 0,
  next_due_at bigint,
  unsubscribe_token text not null unique,
  opted_out_at bigint,
  version integer not null default 0,
  created_at bigint not null,
  updated_at bigint not null
);
create index if not exists welcome_mails_account_id on welcome_mails (account_id);
`;

/**
 * One row per subscription whose payment opened its office's create: the first
 * paid checkout, with the signup source its reservation carried. SCHEMA creates
 * it on a new database and migrateSignupAttribution on an existing one, from
 * this one text. No account id, email or office name.
 */
export const FIRST_PAID_CHECKOUTS_DDL = `
create table if not exists first_paid_checkouts (
  subscription_id text primary key,
  instance_id text not null,
  reservation_id text not null,
  plan text not null,
  coupon_id text,
  utm_source text,
  utm_campaign text,
  referrer_host text,
  landing_path text,
  paid_at bigint not null
);
`;

// `source_op_id` is NOT NULL with an empty-string sentinel on purpose: NULLs
// compare distinct in a unique index on both engines, so a nullable column would
// let the same reason be raised twice for the same instance.
export const SCHEMA = `
create table if not exists schema_meta (
  key text primary key,
  value text not null
);
create table if not exists sequences (
  name text primary key,
  value bigint not null
);
create table if not exists instances (
  id text primary key,
  run_id text,
  name text not null,
  plan text not null,
  region text not null,
  service_state text not null check (
    service_state in ('provisioning', 'live', 'suspended', 'deprovisioned')
  ),
  goal text not null check (
    goal in ('first_contact', 'installed', 'live', 'handed_off')
  ),
  subscription_state text not null default 'none',
  attention_state text not null default 'clear' check (
    attention_state in ('clear', 'needs_operator')
  ),
  attention_reason text,
  attention_severity text check (
    attention_severity is null or attention_severity in ('info', 'warning', 'critical')
  ),
  attention_raised_at bigint,
  acknowledged_at bigint,
  acknowledged_by text,
  access_window_expires_at bigint,
  customer_ssh_key text,
  customer_ssh_key_fingerprint text,
  ssh_login_user text,
  certificate_contact_next_check_at bigint,
  certificate_contact_claim_until bigint,
  certificate_contact_claim_holder text,
  certificate_contact_version integer,
  version integer not null,
  created_at bigint not null,
  updated_at bigint not null
);
create table if not exists provider_assets (
  id text primary key,
  instance_id text not null,
  provider text not null,
  provider_id text,
  intent_id text,
  asset_state text not null check (
    asset_state in ('none', 'order_pending', 'order_ambiguous', 'active',
                    'cancel_scheduled', 'cancelled', 'absent')
  ),
  ipv4 text,
  service_ends_at text,
  host_key_fingerprint text,
  next_reconcile_at bigint not null,
  version integer not null,
  created_at bigint not null,
  updated_at bigint not null
);
create unique index if not exists provider_assets_provider_id_unique
  on provider_assets (provider_id) where provider_id is not null;
create table if not exists operations (
  id text primary key,
  instance_id text not null,
  kind text not null,
  status text not null check (
    status in ('pending', 'running', 'succeeded', 'failed', 'ambiguous')
  ),
  attempt integer not null,
  next_attempt_at bigint not null,
  lease_until bigint,
  lease_holder text,
  inactivity_deadline_at bigint not null,
  absolute_deadline_at bigint not null,
  evidence text not null,
  evidence_at bigint not null,
  inactivity_flagged integer not null default 0,
  absolute_flagged integer not null default 0,
  version integer not null,
  created_at bigint not null,
  updated_at bigint not null
);
create unique index if not exists operations_one_active
  on operations (instance_id, kind)
  where status in ('pending', 'running', 'ambiguous');
create table if not exists create_intents (
  intent_id text primary key,
  state text not null check (
    state in ('intended', 'created', 'rejected', 'ambiguous')
  ),
  latched_at bigint not null,
  plan text not null,
  region text not null,
  provider_id text,
  reason text,
  version integer not null
);
create table if not exists attention_reasons (
  id text primary key,
  instance_id text not null,
  source_op_id text not null default '',
  reason_class text not null check (
    reason_class in ('inactivity_deadline', 'absolute_deadline', 'operation_condition')
  ),
  reason text not null,
  severity text not null check (severity in ('info', 'warning', 'critical')),
  raised_at bigint not null,
  cleared_at bigint,
  acknowledged_at bigint,
  acknowledged_by text,
  version integer not null default 1
);
create unique index if not exists attention_reasons_open
  on attention_reasons (instance_id, source_op_id, reason)
  where cleared_at is null;
create table if not exists audit_events (
  seq bigint primary key,
  ts bigint not null,
  actor text not null,
  instance_id text,
  action text not null,
  target text not null,
  outcome text not null,
  detail text
);
-- One-office outbound renewal identities. Only hashes are stored. Several
-- active rows may exist briefly during an explicit rotation; every row remains
-- bound to the immutable instance and name reservation.
create table if not exists certificate_credentials (
  id text primary key,
  instance_id text not null,
  token_hash text not null unique,
  status text not null check (status in ('active', 'revoked')),
  created_at bigint not null,
  -- The last status report from the box. A renew call does not stamp it.
  last_used_at bigint,
  revoked_at bigint,
  version integer not null
);
create index if not exists certificate_credentials_instance
  on certificate_credentials (instance_id, status);
-- Billing (slice 3). Two column families with DIFFERENT WRITERS, which is what
-- keeps the design's "webhooks are the only writer of subscription state"
-- literally true rather than roughly true:
--   STRIPE-OWNED (status, current_period_end, cancel_at_period_end, the three
--   discount columns, ever_full_discount, latest_invoice_id) are written only by
--   webhook reconciliation, from a freshly fetched Stripe object.
--   OURS (payment_failures, exhaustion_observed_at, coupon_grace_until,
--   episode_id, episode_state) is dunning bookkeeping. Only reconciliation and
--   the coupon-hold deadline tick touch it.
-- last_event_id / last_event_created are EVIDENCE. Nothing reads them to decide
-- whether to apply an event: ordering is settled by re-fetching the object,
-- because Stripe timestamps have one-second resolution and two same-second
-- snapshots would otherwise regress each other.
-- is_operator (slice 5) is the ops floor's ONLY authority. A column rather than a
-- hardcoded email, because an email is a display string that changes and a
-- deployment cannot audit who holds a constant. It is written by the operator
-- CLI and by nothing else: no sign-in path, no web route and no environment
-- variable touches it, which is what makes "sign-in cannot self-assign" a
-- property of the writer set rather than of a check somebody could forget.
create table if not exists accounts (
  id text primary key,
  email text not null,
  google_subject text,
  stripe_customer_id text,
  is_operator integer not null default 0,
  session_epoch integer not null default 0,
  removed_google_subject_hash text,
  version integer not null,
  created_at bigint not null,
  updated_at bigint not null
);
create unique index if not exists accounts_email on accounts (email);
create table if not exists subscriptions (
  id text primary key,
  account_id text not null,
  instance_id text,
  stripe_customer_id text not null,
  status text not null,
  current_period_end bigint,
  cancel_at_period_end integer not null default 0,
  -- Slice 5, and all three are STRIPE-OWNED like the columns above them.
  -- ended_at is the instant service actually ended, and it is the cancellation
  -- timeline's anchor: measured 2026-08-10 on API 2026-07-29.dahlia, a terminal
  -- subscription carries it and it equals the item period end exactly. The
  -- period end is a PROJECTION until then; ended_at is the proven fact.
  -- cancellation_reason is the discriminator between a customer cancellation
  -- ("cancellation_requested") and a dunning one ("payment_failed", observed
  -- 2026-08-09) - the two walk completely different machines.
  ended_at bigint,
  canceled_at bigint,
  cancellation_reason text,
  cancellation_policy text not null default 'launch' check (
    cancellation_policy in ('legacy', 'launch')
  ),
  discount_percent_off integer,
  discount_coupon_id text,
  discount_ends_at bigint,
  ever_full_discount integer not null default 0,
  latest_invoice_id text,
  -- Stripe-owned: the currency the subscription pays in, Stripe's lower-case
  -- code. Null on a row from before the column; plans.ts chargedCurrency reads
  -- that as EUR.
  currency text,
  payment_failures integer not null default 0,
  exhaustion_observed_at bigint,
  coupon_grace_until bigint,
  episode_id text,
  episode_state text not null default 'none' check (
    episode_state in ('none', 'open', 'coupon_hold', 'suspension_requested')
  ),
  last_event_id text,
  last_event_created bigint,
  version integer not null,
  created_at bigint not null,
  updated_at bigint not null
);
create table if not exists reinstatement_attempts (
  id text primary key,
  account_id text not null,
  reservation_id text not null,
  instance_id text not null,
  closed_subscription_id text not null unique,
  closed_ended_at bigint not null,
  new_subscription_id text unique,
  checkout_session_id text,
  checkout_generation integer not null default 0,
  accepted_at bigint not null,
  fence_expires_at bigint not null,
  stripe_expires_at bigint not null,
  state text not null check (
    state in ('opening', 'pending', 'accepted', 'expired', 'attention')
  ),
  version integer not null,
  created_at bigint not null,
  updated_at bigint not null
);
create table if not exists stripe_events (
  id text primary key,
  type text not null,
  created bigint not null,
  received_at bigint not null,
  subscription_id text,
  outcome text not null,
  detail text
);
-- Signup (slice 4a). The office name is unique across accounts, and THIS TABLE
-- IS WHERE THAT IS DECIDED: name is the primary key, so a second account taking
-- a name is refused by a failed INSERT rather than by a SELECT in front of one.
-- Two connections can both read "absent" in the same instant; only one can
-- insert.
--
-- id is the durable identity everything derived hangs off - the instance id and
-- both Stripe idempotency keys are computed from it once, at insert, and read
-- back from the row on every retry. Deriving them from a timestamp instead
-- would make a future release-and-reissue path depend on two reservations never
-- sharing a millisecond.
--
-- (No backticks anywhere in this string: SCHEMA is a template literal, and one
-- would end it. Same mechanism as the install.sh heredoc defect.)
-- account_id has a non-unique late index: one account can own several offices,
-- while the name primary key remains the global collision boundary.
-- Liveness (slice 4b). A NEW TABLE, which is why it needs no migration and no
-- entry in the column check in store.ts: an older database gains an empty one,
-- and an office with no row has simply never been probed - which is not
-- ambiguous state, it is the absence of a reading.
create table if not exists instance_liveness (
  instance_id text primary key,
  rung text not null,
  strikes integer not null default 0,
  checked_at bigint,
  next_check_at bigint not null,
  claim_until bigint,
  claim_holder text,
  version integer not null,
  created_at bigint not null,
  updated_at bigint not null
);
create table if not exists name_reservations (
  name text primary key,
  id text not null unique,
  account_id text not null,
  instance_id text not null,
  plan text not null,
  coupon_id text,
  checkout_session_id text,
  checkout_generation integer,
  checkout_expires_at bigint,
  checkout_state text check (
    checkout_state in ('opening', 'pending', 'reconciled', 'expired')
  ),
  checkout_next_check_at bigint,
  utm_source text,
  utm_campaign text,
  referrer_host text,
  landing_path text,
  version integer not null,
  created_at bigint not null,
  updated_at bigint not null
);
${WELCOME_MAILS_DDL}
${FIRST_PAID_CHECKOUTS_DDL}
${INCIDENTS_DDL}
${ENTERPRISE_DDL}
${MAIL_RELAY_DDL}
${APP_ACCESS_DDL}
${SIGNUP_GATE_DDL}
${SUBSCRIPTION_PLAN_PRICE_DDL}`;

/**
 * Indexes over columns THIS build added, created after the column check rather
 * than with the tables.
 *
 * An index names a column, so creating one on a database that predates the
 * column fails with a raw engine error - which is precisely the "fails
 * somewhere in the middle" outcome store.ts's check exists to replace with a
 * sentence naming the database. Order is the fix: refuse by name first, index
 * after.
 */
export const LATE_INDEXES = `
-- One Google identity, one account. Partial rather than plain because
-- google_subject is null for every account created by the CLI or by a dev
-- sign-in, and NULLs compare distinct on both engines - a plain unique index
-- would permit exactly one of them.
create unique index if not exists accounts_google_subject
  on accounts (google_subject) where google_subject is not null;
create index if not exists name_reservations_account_id
  on name_reservations (account_id);
`;
