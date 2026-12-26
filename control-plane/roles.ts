// Who may connect, how many of them at once, and what each one may touch.
//
// The control plane's connection ceiling used to be a client-side promise: the
// web app capped its own pool at four and nothing capped the number of pools,
// so the worst case was (however many instances the platform decided to run)
// times four against a hard engine limit, with nothing reserved for the
// provisioner - the component that holds the keys and runs revocations. That
// was recorded as a dated finding with an expiry (R-2026-08-11-1) and this file
// is what closes it.
//
// THE ENFORCEMENT LIVES IN THE ENGINE, in two catalog columns:
//
//   rolconnlimit  bounds the number of backends a role may hold at once. It is
//                 checked when a backend is created, so the aggregate is a
//                 property of the database rather than of anybody's good
//                 behaviour, and one role cannot spend another's budget.
//   rolconfig     carries statement_timeout and idle_in_transaction_session_
//                 timeout, so every new session inherits both without the
//                 connection string having to ask. `Store` reads them back and
//                 refuses to run if either is missing - moving where they come
//                 from does not move who is responsible for proving them.
//
// Measured on the suites branch 2026-08-11, all four on a real Neon engine:
// role-level bounds are reported by a fresh session on the DIRECT endpoint AND
// through the POOLED one (the pooled endpoint refuses the `options` channel the
// bounds used to travel in, which is why they moved); a CONNECTION LIMIT is
// enforced with SQLSTATE 53300 and leaves other roles connecting normally; and
// under 80 concurrent statements against a role capped at 10, the pooler held
// server backends at exactly 10 and QUEUED the rest - 80 statements served,
// zero failures, 32s of wall clock for 320s of work. Pooled CLIENT sessions are
// not charged against the limit; server backends are.
//
// ROLES ARE CREATED IN SQL, NOT THROUGH THE NEON API. Measured the same day: an
// API-created role arrives as a member of `neon_superuser` - owner-equivalent
// by construction - and our own owner cannot ALTER it at all (42501 on both a
// connection limit and a role SET), so it can carry neither half of the posture.
// A SQL-created role arrives with zero memberships and is ours to govern.

/** The web tier's login role. Serverless, pooled endpoint, internet-facing. */
export const WEB_ROLE = "cp_web";
/** The provisioner's login role. One always-on machine, direct endpoint. */
export const PROVISIONER_ROLE = "cp_provisioner";

/**
 * What each role may hold open at once, as an engine-enforced budget.
 *
 * These are NOT predictions about how many processes will exist. A budget is
 * what the engine will allow whatever the platform does, which is the whole
 * difference between this posture and the client-side one it replaces: no
 * number here has to be right about how many web instances run to be true.
 *
 * WEB is generous rather than tight because exceeding it is not an error under
 * the pooled endpoint - it is a queue (measured, above). It is a throughput
 * knob, and raising it is one ALTER ROLE with no deployment.
 *
 * PROVISIONER is sized so a REDEPLOY DEGRADES INSIDE THE BUDGET rather than
 * needing a multiplier that could exceed it: the machine's pool is capped at
 * PROVISIONER_POOL below, so two machines overlapping during a deploy is ten
 * backends, inside twelve, with two to spare. Without that pool cap the
 * provisioner would inherit pg's default of ten and an overlap would need
 * twenty.
 *
 * THERE IS NO OWNER BUDGET, and the reason is a provider limit rather than a
 * choice. The project's owner role cannot be capped: `ALTER ROLE ... CONNECTION
 * LIMIT` against it is refused with 42501 from every identity available to us,
 * including after `set role neon_superuser` (measured 2026-08-11). Locking it
 * out instead - transfer ownership to a capped role, revoke CONNECT - was
 * measured and rejected as UNENTERABLE: no role is a member of the owner, no
 * grant of it carries admin option, and creating that membership is refused
 * 42501, so the transferred state could never be handed back (measured
 * 2026-08-11). Manager ruling R-2026-08-11-3 therefore reclassifies the owner
 * as MANUAL BREAK-GLASS, outside the aggregate: after the deployment rotation
 * its DSN is deployed nowhere, and it is used for migrations, bootstrap and
 * operator tooling only.
 */
export const WEB_BUDGET = 40;
export const PROVISIONER_BUDGET = 12;

/** What one provisioner process may hold, so an overlap fits inside its budget. */
export const PROVISIONER_POOL = { max: 5, idleTimeoutMillis: 10_000 };

/**
 * The ceiling the budgets are measured against, and why it is not 901.
 *
 * `max_connections` reads 901 and `superuser_reserved_connections` reads 7, so
 * 894 is what non-superuser roles can actually occupy - and every role here is
 * non-superuser. Measured on the suites branch 2026-08-11 against a compute
 * that had just COLD-STARTED at the minimum autoscaling size (the API reported
 * the endpoint inactive before the run), so this is the smallest ceiling the
 * configuration can present rather than the value at whatever size happened to
 * be serving. `max_connections` is a postmaster-level setting and cannot move
 * while a compute runs.
 *
 * PROVED FOR THE 0.25-2 CU ENDPOINT CONFIGURATION MEASURED 2026-08-11. The
 * ceiling follows the endpoint's autoscaling maximum, so any change to that
 * configuration invalidates this number and the posture must be re-measured
 * before the change, not after.
 */
export const MEASURED_MAX_CONNECTIONS = 901;
export const MEASURED_SUPERUSER_RESERVED = 7;
export const USABLE_CEILING =
  MEASURED_MAX_CONNECTIONS - MEASURED_SUPERUSER_RESERVED;

/**
 * The worst case for the DEPLOYED AUTOMATED CONSUMERS, which is what this
 * posture is scoped to (R-2026-08-11-3).
 *
 * Each term is a separate role's `rolconnlimit`, so no term can borrow from
 * another and neither tier can spend the other's reserve. What the number does
 * NOT cover is stated rather than implied: the owner role, which no design of
 * ours can cap, and the two provider login roles that already hold CONNECT on
 * this database and are Neon's rather than ours. Every aggregate claim here is
 * a claim about roles WE create - which was true of every option considered,
 * including the one that tried to cap the owner.
 */
export const WORST_CASE_AGGREGATE = WEB_BUDGET + PROVISIONER_BUDGET;

/** What is left unallocated after the two deployed budgets. */
export const UNALLOCATED_RESERVE = USABLE_CEILING - WORST_CASE_AGGREGATE;

/**
 * The two bounds, as role configuration.
 *
 * The values are the store's, and this module does not get to disagree with it:
 * `GOVERNED_SETTINGS` in store.ts is the single statement of what the build
 * guarantees, and the read-back compares against that. What lives here is only
 * the decision to write them onto the ROLE.
 */
export type Bound = readonly [name: string, value: string];

/** A table and the verbs a role may use on it. */
export interface TableGrant {
  table: string;
  verbs: readonly ("select" | "insert" | "update" | "delete")[];
  /** UPDATE on these columns only, for a role that must not hold it on the
   * table. A separate field rather than "update" in `verbs`, so a reader that
   * does not know it grants less, never the whole table. */
  updateColumns?: readonly string[];
  /** Why, in one line. A grant nobody can justify is a grant to remove. */
  because: string;
}

/** Every privilege a grant names: `table:verb` for a table grant and
 * `table(column):update` for a column grant. */
export function grantKeys(grant: TableGrant): string[] {
  return [
    ...grant.verbs.map((verb) => `${grant.table}:${verb}`),
    ...(grant.updateColumns ?? []).map(
      (column) => `${grant.table}(${column}):update`,
    ),
  ];
}

/**
 * WHAT THE WEB MAY DO, derived from its call graph rather than from a habit.
 *
 * Every entry below was traced from `web/lib/services.server.ts` and the app's
 * route handlers through the modules they reach, to the store method or raw
 * statement that names the table, and the trace is written down as
 * `WEB_REACHABLE`. `webMatrixAgainstReachable` compares the two in both
 * directions, so the matrix is EXACT, as the provisioner's is. The absences are the interesting part and are
 * listed at the bottom of this comment, because an absence is what a privilege
 * boundary actually is.
 *
 * NOT GRANTED to the web, and each one is a property rather than an oversight:
 *   create_intents  - the latch that stops us buying a box twice. Only the
 *                     provisioner writes it; the internet-facing tier cannot
 *                     read or touch it.
 *   stripe_events   - the billing event journal. Its only writer is the
 *                     reconciler. It runs on the provisioner so Stripe can
 *                     update the cache without an operator-held listener.
 *   schema_meta writes - the web reads the database identity row and nothing
 *                     else writes there from a runtime; the owner writes it.
 *   operations UPDATE - the web may ASK for work (insert) and read it back. It
 *                     cannot lease, complete, re-drive or flag an operation:
 *                     driving the machine is the provisioner's job, and this is
 *                     that sentence expressed as a grant.
 *   instance_liveness writes, provider_assets UPDATE, attention_reasons INSERT
 *                   - all provisioner verbs. The web reads them to render.
 *   DELETE, anywhere - nothing in this build deletes a row. Confirmed by
 *                     search: there is no `delete from` in product code.
 *
 * EVERY REDEPLOY CONVERGES the deployed database to exactly this matrix and
 * `PROVISIONER_GRANTS` (`convergeMatrix`, run by deploy.sh). A grant added here
 * reaches the database before the release that needs it starts. A grant removed
 * here follows the migration rule: stop using it in one deploy and remove it in
 * a later one, because the previous release still serves while the grants
 * converge, and deploy.sh's rollback does not grant it back.
 */
export const WEB_GRANTS: readonly TableGrant[] = [
  {
    table: "accounts",
    verbs: ["select", "insert", "update"],
    because:
      "sign-in binds a Google subject to an account and creates one on first arrival; " +
      "the account page changes its email and removes its Google subject",
  },
  {
    table: "name_reservations",
    verbs: ["select", "insert", "update"],
    because:
      "signup reserves the office name before it reaches Stripe, and then " +
      "persists the Checkout session onto the reservation and advances its " +
      "generation (recordOrdinaryCheckoutSession and its expiry siblings). " +
      "The missing UPDATE was measured live 2026-08-24: session created at " +
      "Stripe, persist refused with 42501, customer saw a 500",
  },
  {
    table: "instances",
    verbs: ["select", "insert", "update"],
    because:
      "signup creates the instance row; acknowledging attention refreshes its summary",
  },
  {
    table: "provider_assets",
    verbs: ["select", "insert"],
    because: "signup creates the asset row; progress and requests read it",
  },
  {
    table: "operations",
    verbs: ["select", "insert"],
    because:
      "the three customer verbs enqueue work and the pages read its progress",
  },
  {
    table: "attention_reasons",
    verbs: ["select", "update"],
    because:
      "the ops floor lists open reasons and records that a human saw them",
  },
  {
    table: "audit_events",
    verbs: ["select", "insert"],
    because:
      "every customer verb appends an audit row; the ops floor reads them",
  },
  {
    table: "instance_liveness",
    verbs: ["select"],
    because: "the progress projection reports whether the box is answering",
  },
  {
    table: "sequences",
    verbs: ["select", "update"],
    because:
      "the audit sequence is bumped per event, and runtime open asserts its row exists",
  },
  {
    table: "subscriptions",
    verbs: ["select"],
    because:
      "progress and the cancel pages read subscription state; webhooks are its only writer",
  },
  {
    table: "reinstatement_attempts",
    verbs: ["select", "insert", "update"],
    because:
      "the signed-in owner opens a retained-office Checkout and progress reads its fence",
  },
  {
    table: "schema_meta",
    verbs: ["select"],
    because:
      "the store open proves the database identity row before serving (boot.ts)",
  },
  {
    table: "welcome_mails",
    verbs: ["select"],
    updateColumns: ["opted_out_at", "next_due_at", "version", "updated_at"],
    because:
      "the unsubscribe link in a welcome mail opts the account out; it cannot start, move or resend a step",
  },
  {
    table: "status_customers",
    verbs: ["select", "insert"],
    updateColumns: ["link_generation", "version", "updated_at"],
    because:
      "an operator opens a customer's first critical issue and can re-make its private status link",
  },
  {
    table: "incidents",
    verbs: ["select", "insert"],
    updateColumns: ["status", "resolved_at", "version", "updated_at"],
    because:
      "an operator opens a critical issue and a final update resolves it; nothing else on it changes",
  },
  {
    table: "incident_updates",
    verbs: ["select", "insert"],
    because:
      "the hourly updates of a critical issue; no update or delete, so a posted update never changes",
  },
  {
    table: "incident_keys",
    verbs: ["select"],
    updateColumns: [
      "key_hash",
      "rotated_at",
      "rotated_by",
      "version",
      "updated_at",
    ],
    because:
      "the incident write key is checked on each keyed call and rotated by an operator; its one row is seeded",
  },
  {
    table: "enterprise_accounts",
    verbs: ["select", "insert", "update"],
    because:
      "a company's IT sets up its enterprise account on the storefront, signs the agreement, " +
      "changes the seat count and makes a new secret",
  },
  {
    table: "mail_relay_keys",
    verbs: ["select", "insert", "update"],
    because:
      "the office page makes a Hosted office's mail relay key and revokes the one before it; " +
      "the mail relay checks a key",
  },
  {
    table: "mail_relay_days",
    verbs: ["select", "insert", "update"],
    because:
      "the mail relay counts each office's mails per day against the office and relay-wide daily caps",
  },
  {
    table: "app_grants",
    verbs: ["select", "insert"],
    updateColumns: ["last_used_at", "refresh_idle_until", "revoked_at"],
    because:
      "an account lets an app use the Isomux Cloud MCP, the MCP checks the grant on each call, " +
      "and the account page lists and revokes the grants",
  },
  {
    table: "app_codes",
    verbs: ["select", "insert"],
    updateColumns: ["used_at"],
    because:
      "the consent makes an authorization code and the token endpoint spends it once",
  },
  {
    table: "app_tokens",
    verbs: ["select", "insert"],
    updateColumns: ["rotated_at"],
    because:
      "the token endpoint issues and rotates an app's tokens, and the MCP checks an access token",
  },
  {
    table: "enterprise_offices",
    verbs: ["select", "insert", "update"],
    because:
      "the enterprise account page lists the offices that joined and counts the seats in use; " +
      "an office joins and reports its members through the seat service, and IT renames " +
      "and removes an office",
  },
  {
    table: "enterprise_seat_changes",
    verbs: ["select", "insert"],
    because:
      "every change of the seat count is recorded where it is made, and the account page " +
      "shows the next invoice from that history",
  },
  {
    table: "enterprise_invoices",
    verbs: ["select"],
    because: "the ops floor lists the enterprise invoices held for an operator",
  },
];

/**
 * WHAT THE PROVISIONER MAY DO.
 *
 * EXACT, not merely sufficient. Every entry below is a verb the deployed
 * command's own call graph reaches (`PROVISIONER_REACHABLE`), and every verb
 * that call graph reaches is below. `provisionerMatrixAgainstReachable` compares
 * the two sets at table-and-verb precision in both directions, so a grant
 * nobody can reach is a failing test rather than a comment nobody re-reads.
 *
 * THE MATRIX WAS BOTH TOO NARROW AND TOO WIDE, and the narrow half was measured
 * live. On 2026-08-12 the G3 forward probe REFUSED: the authenticated seam call
 * (`deploy/probe.ts` -> `mint-seam.ts` `fetchInvite` -> `signup.ts`
 * `instanceOwnedBy` -> `reservationForInstance`) reads `name_reservations`, and
 * that read was withheld. The same read sits on the REAL invite path, so the
 * first genuine customer invite would have failed the same way. It is granted
 * here as SELECT and no more: the seam validates tenant ownership from the
 * reservation row before it may answer even a refusal.
 *
 * Four verbs came off in the same pass because no committed path of the
 * deployed command reaches them - see the `via` lines below for where each one
 * actually lives.
 *
 * Still not granted, and each is a property rather than an oversight:
 * `instances` INSERT and `name_reservations` INSERT (rows created at signup, by
 * the web), accounts UPDATE (reconciliation can establish an account but never
 * edit one), and DELETE anywhere. `name_reservations` UPDATE is held on the four
 * columns the Checkout poll writes and no others: the poll may move a
 * reservation's Checkout state, not its name, owner or instance. The provisioner may write `stripe_events` and
 * the subscription cache because it now serves the deployed Stripe listener;
 * it reads `schema_meta` to classify a first-seen subscription's cancellation
 * policy at the recorded cutover.
 */
export const PROVISIONER_GRANTS: readonly TableGrant[] = [
  {
    table: "subscriptions",
    verbs: ["select", "insert", "update"],
    because:
      "the lifecycle cadence reads subscriptions; webhook reconciliation creates and updates the cache from fetched Stripe truth",
  },
  {
    table: "accounts",
    verbs: ["select", "insert"],
    because:
      "webhook reconciliation finds or establishes the account named by fetched Stripe metadata",
  },
  {
    table: "stripe_events",
    verbs: ["select", "insert"],
    because:
      "webhook reconciliation checks and claims each Stripe event id for durable deduplication",
  },
  {
    table: "schema_meta",
    verbs: ["select"],
    because:
      "webhook reconciliation reads the cancellation-policy cutover when it first caches a subscription",
  },
  {
    table: "reinstatement_attempts",
    verbs: ["select", "update"],
    because:
      "the lifecycle tick expires Checkout before deletion and records fetched truth",
  },
  {
    table: "certificate_credentials",
    verbs: ["select", "insert", "update"],
    because:
      "the renewal seam authenticates one-office credentials and revokes them at service end",
  },
  {
    table: "mail_relay_keys",
    verbs: ["select", "insert", "update"],
    because:
      "the installer issues a new office's mail relay key and revokes the one before it",
  },
  {
    table: "instances",
    verbs: ["select", "update"],
    because: "the tick drives an instance's service state and goal forward",
  },
  {
    table: "provider_assets",
    verbs: ["select", "update"],
    because:
      "the tick reads the asset and reconciles its state against the provider",
  },
  {
    table: "operations",
    verbs: ["select", "insert", "update"],
    because:
      "leasing, completing, re-driving and enqueueing follow-on work is the loop itself",
  },
  {
    table: "create_intents",
    verbs: ["select", "insert", "update"],
    because:
      "the latch opens one intent and the create coordinator records its provider outcome",
  },
  {
    table: "instance_liveness",
    verbs: ["select", "insert", "update"],
    because: "the liveness watch claims a box, checks it and records the rung",
  },
  {
    table: "attention_reasons",
    verbs: ["select", "insert", "update"],
    because:
      "the loop raises and clears the reasons a human is asked to look at",
  },
  {
    table: "audit_events",
    verbs: ["insert"],
    because: "every operation the loop takes is appended to the audit log",
  },
  {
    table: "name_reservations",
    verbs: ["select"],
    updateColumns: [
      "checkout_state",
      "checkout_next_check_at",
      "updated_at",
      "version",
    ],
    because:
      "the invite seam proves the caller owns the office from the reservation row; " +
      "the Checkout poll defers, expires and reconciles a pending Checkout. " +
      "The missing UPDATE was measured live 2026-10-08: 42501 on every poll pass",
  },
  {
    table: "sequences",
    verbs: ["select", "update"],
    because:
      "the audit sequence is bumped per event, and runtime open asserts its row exists",
  },
  {
    table: "welcome_mails",
    verbs: ["select", "insert", "update"],
    because:
      "the tick starts an office's welcome series when it first goes live, and the send pass advances it",
  },
  {
    table: "first_paid_checkouts",
    verbs: ["select", "insert"],
    because:
      "the paid-create latch records each office's first paid checkout with its signup source; " +
      "its on conflict (subscription_id) arbiter needs SELECT on the key",
  },
  {
    table: "enterprise_accounts",
    verbs: ["select", "update"],
    because:
      "the enterprise invoice pass reads the signed accounts, stores the Stripe customer " +
      "it makes and when to look at the account again",
  },
  {
    table: "enterprise_seat_changes",
    verbs: ["select"],
    because: "an invoice's amount comes from the history of the seat count",
  },
  {
    table: "enterprise_invoices",
    verbs: ["select", "insert", "update"],
    because:
      "the invoice pass claims each due period with its amount and records each step in Stripe",
  },
];

/** One verb the deployed command reaches, and the committed path that reaches
 * it. `via` is prose for a reader; the pair is what the comparison uses. */
export interface ReachableVerb {
  table: string;
  verb: "select" | "insert" | "update" | "delete";
  /** The columns an UPDATE writes, when the grant is per column. A
   * `select ... for update` needs UPDATE on one of them. */
  columns?: readonly string[];
  via: string;
}

/**
 * WHAT THE DEPLOYED COMMAND'S CALL GRAPH ACTUALLY REACHES.
 *
 * Hand-maintained, and deliberately so: this is the audit's answer written
 * down, not a scan's. A scan of the repository would report every verb any
 * module can issue, and the whole point of the exercise is that the deployed
 * machine runs ONE command (`cli.ts` `cmdRun`) which registers a subset of the
 * handlers - so the question is what THAT command reaches, which no import
 * graph answers.
 *
 * Audited verb by verb 2026-08-12, from `cmdRun` outward through the tick loop,
 * the liveness watch, the mint seam and the handlers `cmdRun` registers. The
 * citations are where each verb is issued; they are load-bearing, because the
 * next person to widen the matrix has to show a line like these.
 *
 * Automatic provisioning reaches the paid-create latch and its outcome write.
 * It updates the placeholder provider asset written by signup; it cannot INSERT
 * one under the deployed role, so an unexpected missing-asset branch fails
 * closed with a database privilege error.
 */
export const PROVISIONER_REACHABLE: readonly ReachableVerb[] = [
  {
    table: "subscriptions",
    verb: "select",
    via: "lifecycle-tick.ts cancelledSubscriptions and the transactional subscription re-read (FOR UPDATE in the payment arm); payment-notice.ts paymentNoticeHandler re-reads the subscription before it mails, and paymentReminderHandler re-reads it through lifecycle-tick.ts loadPaymentLifecycleInputs (no lock); certificate-credentials.ts liveWithSubscription, from the certificate-contact watch; stripe/subscription-refresh.ts refreshLinkedSubscriptions reads the due linked rows",
  },
  {
    table: "subscriptions",
    verb: "insert",
    via: "stripe/reconcile.ts insertFirstRow creates the cache from a fetched Stripe subscription",
  },
  {
    table: "subscriptions",
    verb: "update",
    via:
      "stripe/reconcile.ts applies fetched Stripe truth through the subscription CAS setters; " +
      "plan-price-check.ts sweepPlanPrices writes plan_mismatch_since, from cli.ts runLifecycleCadence; " +
      "stripe/subscription-refresh.ts refreshLinkedSubscriptions writes stripe_refresh_at and applies " +
      "through reconcile.ts applyRefreshedSubscription, from cli.ts runLifecycleCadence",
  },
  {
    table: "accounts",
    verb: "select",
    via: "stripe/reconcile.ts ensureRow reads the account named by fetched Stripe metadata through getAccount, and stripe/billing-store.ts ensureAccount reads by email when that id does not exist; payment-notice.ts paymentNoticeHandler and paymentReminderHandler read the address they mail",
  },
  {
    table: "accounts",
    verb: "insert",
    via: "stripe/billing-store.ts ensureAccount establishes an account for a first subscription event whose account id does not exist yet",
  },
  {
    table: "stripe_events",
    verb: "select",
    via: "stripe/reconcile.ts eventSeen checks durable delivery deduplication before applying an event",
  },
  {
    table: "stripe_events",
    verb: "insert",
    via: "stripe/reconcile.ts claimEvent records an applied or ignored delivery in the event journal",
  },
  {
    table: "schema_meta",
    verb: "select",
    via: "stripe/reconcile.ts policyForFirstRow reads the cancellation-policy cutover for a first subscription event",
  },
  {
    table: "schema_meta",
    verb: "select",
    via: "boot.ts proveDatabaseIdentity, from openStoreForRuntime, reads the database identity row",
  },
  {
    table: "reinstatement_attempts",
    verb: "select",
    via: "expire_checkout handler reads the attempt and its Stripe session identity",
  },
  {
    table: "reinstatement_attempts",
    verb: "update",
    via: "expire_checkout handler records fetched expired or complete truth",
  },
  {
    table: "certificate_credentials",
    verb: "select",
    via: "authenticateCertificateCredential, from the renewal seam; applyCertificateContactAttention, from the certificate-contact watch",
  },
  {
    table: "certificate_credentials",
    verb: "insert",
    via: "issueCertificateCredential, before the hosted installer runs",
  },
  {
    table: "certificate_credentials",
    verb: "update",
    via: "authenticate/revoke certificate credential, from the renewal seam and lifecycle",
  },
  {
    table: "mail_relay_keys",
    verb: "select",
    via: "mail-relay:replaceMailRelayKey: its revoke UPDATE filters on instance_id and status, which needs SELECT on them",
  },
  {
    table: "mail_relay_keys",
    verb: "insert",
    via: "mail-relay:issueMailRelayKey -> replaceMailRelayKey, before the hosted installer runs",
  },
  {
    table: "mail_relay_keys",
    verb: "update",
    via: "mail-relay:replaceMailRelayKey revokes the office's active key, from issueMailRelayKey",
  },
  {
    table: "instances",
    verb: "select",
    via: "store.listInstances / getInstance, from the tick loop and the liveness watch",
  },
  {
    table: "instances",
    verb: "update",
    via:
      "store.ts Store.casInstance, from tick.ts Ticker.finish and Ticker.syncPlan, " +
      "and cli.ts runLifecycleCadence -> abandoned-office.ts sweepAbandonedOffices",
  },
  {
    table: "provider_assets",
    verb: "select",
    via: "store.assetForInstance / getAsset, from access decisions and the tick",
  },
  {
    table: "provider_assets",
    verb: "update",
    via: "store.casAsset, from handlers.ts reconcileAssets",
  },
  {
    table: "operations",
    verb: "select",
    via: "store.dueOperations / liveOperations / getOperation / operationsFor",
  },
  {
    table: "operations",
    verb: "insert",
    via: "store.ts Store.enqueue, from tick.ts Ticker.enqueue and Ticker.finish",
  },
  {
    table: "operations",
    verb: "update",
    via:
      "store.tryLease / renewLease / casOperation / flagDeadline; " +
      "stripe/suspension.ts cancelPendingSuspension, from the webhook and the refresh",
  },
  {
    table: "create_intents",
    verb: "select",
    via: "store.getIntent, from the create latch",
  },
  {
    table: "create_intents",
    verb: "insert",
    via: "create-latch.ts migrateLegacyIntents imports old latches; armOnce inserts the paid-create latch",
  },
  {
    table: "create_intents",
    verb: "update",
    via: "create-coordinator.ts settleOutcome records the provider result",
  },
  {
    table: "instance_liveness",
    verb: "select",
    via: "liveness-watch.ts, reading the rung it recorded",
  },
  {
    table: "instance_liveness",
    verb: "insert",
    via: "liveness-watch.ts, claiming a box",
  },
  {
    table: "instance_liveness",
    verb: "update",
    via: "liveness-watch.ts, recording the check",
  },
  {
    table: "attention_reasons",
    verb: "select",
    via: "store.openReasons, from the run loop's announcements",
  },
  {
    table: "attention_reasons",
    verb: "insert",
    via: "store.insertReason, via raiseAttentionIn",
  },
  {
    table: "attention_reasons",
    verb: "update",
    via: "store.ts Store.clearReason",
  },
  {
    table: "audit_events",
    verb: "insert",
    via: "store.appendAudit, on every operation the loop takes",
  },
  {
    table: "sequences",
    verb: "select",
    via: "store.nextSeq, and the runtime open's audit-seed assertion",
  },
  {
    table: "sequences",
    verb: "update",
    via: "store.nextSeq, bumping the audit sequence per event",
  },
  {
    table: "name_reservations",
    verb: "select",
    via:
      "mint-seam.ts fetchInvite -> signup.ts instanceOwnedBy -> " +
      "signup.ts reservationForInstance; the same read the 2026-08-12 " +
      "probe (deploy/probe.ts main) was refused; payment-notice.ts " +
      "paymentNoticeHandler and paymentReminderHandler -> signup.ts " +
      "reservationForInstance (the office page the mail links)",
  },
  {
    table: "name_reservations",
    verb: "update",
    columns: ["checkout_next_check_at", "updated_at", "version"],
    via:
      "cli.ts runLifecycleCadence -> stripe/checkout-poll.ts pollPendingCheckouts " +
      "-> signup.ts deferOrdinaryCheckoutPoll, while the session is open; " +
      "abandoned-office.ts sweepAbandonedOffices locks the row (select ... for update)",
  },
  {
    table: "name_reservations",
    verb: "update",
    columns: [
      "checkout_state",
      "checkout_next_check_at",
      "updated_at",
      "version",
    ],
    via:
      "stripe/checkout-poll.ts pollPendingCheckouts -> signup.ts " +
      "recordTerminalOrdinarySession, and stripe/reconcile.ts " +
      "applyPolledCheckout (select ... for update, then the reconciled mark)",
  },
  {
    table: "welcome_mails",
    verb: "select",
    via:
      "tick.ts Ticker.finish -> store.recordFirstLive (the account's earlier rows); " +
      "cli.ts cmdRun watch -> welcome-mail-watch.ts watchWelcomeMail -> " +
      "store.dueWelcomeMails; store.workSchedule's welcome clause",
  },
  {
    table: "welcome_mails",
    verb: "insert",
    via: "tick.ts Ticker.finish -> store.recordFirstLive, at provisioning -> live",
  },
  {
    table: "welcome_mails",
    verb: "update",
    via: "welcome-mail-watch.ts watchWelcomeMail -> store.advanceWelcomeMail",
  },
  {
    table: "first_paid_checkouts",
    verb: "select",
    via:
      "provisioning-start.ts startProvisioningIn -> recordFirstPaidCheckout: the " +
      "on conflict (subscription_id) arbiter reads the key",
  },
  {
    table: "first_paid_checkouts",
    verb: "insert",
    via:
      "provisioning-start.ts startProvisioningIn -> recordFirstPaidCheckout " +
      "(insert ... on conflict do nothing), from the webhook, the poll and the sweep",
  },
  {
    table: "enterprise_accounts",
    verb: "select",
    via:
      "enterprise-invoices.ts invoiceEnterprises lists the signed standard accounts, " +
      "ensureEnterpriseCustomer reads one; store.workSchedule asks whether one is due",
  },
  {
    table: "enterprise_accounts",
    verb: "update",
    via:
      "enterprise-invoices.ts ensureEnterpriseCustomer stores stripe_customer_id; " +
      "invoiceEnterprises sets next_invoice_at",
  },
  {
    table: "enterprise_seat_changes",
    verb: "select",
    via: "enterprise-invoices.ts invoiceEnterprises -> historyOf",
  },
  {
    table: "enterprise_invoices",
    verb: "select",
    via:
      "enterprise-invoices.ts invoiceEnterprises -> claim reads the period's row, and the " +
      "on conflict (enterprise_id, period) arbiter reads the key",
  },
  {
    table: "enterprise_invoices",
    verb: "insert",
    via: "enterprise-invoices.ts invoiceEnterprises -> claim (insert ... on conflict do nothing)",
  },
  {
    table: "enterprise_invoices",
    verb: "update",
    via: "enterprise-invoices.ts invoiceEnterprises: the Stripe invoice id, finalized, sent, held",
  },
];

/**
 * WHAT THE WEB APP'S CALL GRAPH ACTUALLY REACHES.
 *
 * The web's half of `PROVISIONER_REACHABLE`, and hand-maintained for the same
 * reason. Audited verb by verb 2026-10-20, from every control-plane name a
 * shipped app file uses (`AUDITED_WEB_SURFACES`) through the modules it
 * reaches, to the statement. Every `via` starts at the pinned name, written
 * `<module>:<name>`, so `web-reachability.test.ts` can check that each pinned
 * name is either cited here or listed in `WEB_TABLE_FREE`.
 *
 * Only `web/lib/services.server.ts` can hold a store (`web-boundary.test.ts`),
 * so every verb below starts in it. The 2026-08-24 signup outage is the case
 * this list exists for: the facade started to call
 * `signup:recordOrdinaryCheckoutSession`, the grant did not follow, and the
 * customer got a 500 after Stripe had created the session.
 */
export const WEB_REACHABLE: readonly ReachableVerb[] = [
  {
    table: "accounts",
    verb: "select",
    via:
      "identityForSignIn -> signup:bindGoogleSubject, signup:accountForEmailSignIn " +
      "(accountByGoogleSubject, accountByAddress, and the removed Google mark " +
      "before it creates an account); continueSignup -> " +
      "stripe/billing-store:getAccount; dropUnpaidOffice, for an office with no " +
      "recorded session -> stripe/billing-store:getAccount; ops:opsFloor, ops:opsInstance, " +
      "ops:acknowledgeInstance -> operator.ts isOperator; accountIsOperator -> " +
      "operator:isOperator, a plain select outside a transaction; accountSettings -> " +
      "stripe/billing-store:getAccount; emailChangeRefusalFor, changeAccountEmailFor " +
      "-> signup:emailChangeRefusal, signup:changeAccountEmail (getAccount, " +
      "accountByAddress); stripeCustomersFor -> signup:stripeCustomersForAccount; " +
      "removeGoogleSignInFor -> signup:removeGoogleSignIn (getAccount); " +
      "sessionEpochFor -> signup:sessionEpoch, on every session read",
  },
  {
    table: "accounts",
    verb: "insert",
    via:
      "identityForSignIn -> signup:bindGoogleSubject, signup:accountForEmailSignIn, " +
      "signup:accountForDevSignIn -> stripe/billing-store.ts ensureAccount",
  },
  {
    table: "accounts",
    verb: "update",
    via:
      "identityForSignIn -> signup:bindGoogleSubject -> stripe/billing-store.ts " +
      "casAccount binds the Google subject and clears a matching removed Google " +
      "mark; ops:opsFloor, ops:opsInstance and " +
      "ops:acknowledgeInstance -> operator.ts isOperator, whose select ... for " +
      "share inside a transaction needs UPDATE on the row it locks; " +
      "changeAccountEmailFor -> signup:changeAccountEmail and removeGoogleSignInFor " +
      "-> signup:removeGoogleSignIn -> stripe/billing-store.ts casAccount write " +
      "the email and clear the Google subject (leaving its removed Google mark), " +
      "each raising the session epoch",
  },
  {
    table: "name_reservations",
    verb: "select",
    via:
      "signupPageState and officesForAccount -> signup:reservationsForAccount; " +
      "continueSignup, dropUnpaidOffice, officeRouteForAccount, and signUpOffice " +
      "after a refused code -> signup:reservationByName; " +
      "reinstateOffice -> signup:instanceOwnedBy; signup:reserveOffice admission count, " +
      "its locked read of a held name (select ... for update) and its one-unpaid-office " +
      "bound; signupPageState -> signup:heldUnpaidReservation; continueSignup, " +
      "signUpOffice and dropUnpaidOffice -> signup:reservationIsDead; hostedPortalFor -> " +
      "signup:reservationForInstance " +
      "(the office page Stripe's portal returns to)",
  },
  {
    table: "name_reservations",
    verb: "insert",
    via: "signUpOffice -> signup:reserveOffice inserts the reservation",
  },
  {
    table: "name_reservations",
    verb: "update",
    via:
      "continueSignup, signUpOffice and dropUnpaidOffice -> openReservedCheckout -> " +
      "signup:recordOrdinaryCheckoutSession, signup:recordTerminalOrdinarySession, " +
      "signup:advanceExpiredOrdinaryCheckout; the 42501 of 2026-08-24; " +
      "dropUnpaidOffice -> signup:recordTerminalOrdinarySession; " +
      "signUpOffice -> signup:reserveOffice takes over a dead reservation, and " +
      "locks the held row it reads",
  },
  {
    table: "instances",
    verb: "select",
    via:
      "reinstateOffice -> store:getInstance; signup:reserveOffice reads a held " +
      "instance; progress:projectionFor (store.progressRows); ops:opsFloor " +
      "(store.listInstances)",
  },
  {
    table: "instances",
    verb: "insert",
    via: "signUpOffice -> signup:reserveOffice -> store.createInstance",
  },
  {
    table: "instances",
    verb: "update",
    via:
      "acknowledgeOpsInstance -> ops:acknowledgeInstance -> attention-ack.ts " +
      "acknowledgeAttentionIn -> store.refreshAttentionSummary; signUpOffice -> " +
      "signup:reserveOffice retires a taken-over office (store.casInstance); " +
      "saveCustomerKeyFor -> requests:saveCustomerKey locks the row (select ... " +
      "for update) and stores the key (store.casInstance)",
  },
  {
    table: "provider_assets",
    verb: "select",
    via:
      "progress:projectionFor (store.progressRows); requests:requestRestart and " +
      "requests:requestInvite -> store.assetForInstance; " +
      "reinstatement:prepareReinstatementCheckout eligibility",
  },
  {
    table: "provider_assets",
    verb: "insert",
    via: "signUpOffice -> signup:reserveOffice -> store.createAsset placeholder",
  },
  {
    table: "operations",
    verb: "select",
    via:
      "progress:projectionFor (store.progressRows, store.getOperation); requests:" +
      "requestInvite, requests:confirmHandoff, requests:requestRestart -> " +
      "store.operationsFor / activeOperation; ops:opsFloor (store.overdueOperations); " +
      "signup:reserveOffice, signupPageState -> signup:heldUnpaidReservation, and " +
      "continueSignup, signUpOffice and dropUnpaidOffice -> signup:reservationIsDead " +
      "read whether a create exists",
  },
  {
    table: "operations",
    verb: "insert",
    via:
      "requests:requestInvite, requests:confirmHandoff, requests:requestRestart -> " +
      "requests.ts openCustomerOperation -> store.enqueue",
  },
  {
    table: "attention_reasons",
    verb: "select",
    via:
      "progress:projectionFor (store.progressRows); ops:opsFloor " +
      "(store.openReasons); ops:opsInstance (store.allReasons)",
  },
  {
    table: "attention_reasons",
    verb: "update",
    via:
      "acknowledgeOpsInstance -> ops:acknowledgeInstance -> " +
      "store.acknowledgeReasons records that a human saw them",
  },
  {
    table: "audit_events",
    verb: "select",
    via: "opsInstance -> ops:opsInstance -> store.auditEvents",
  },
  {
    table: "audit_events",
    verb: "insert",
    via:
      "store.appendAudit, from signup:reserveOffice, requests:requestInvite, " +
      "cancel:requestCancel, cancel:requestUncancel, " +
      "reinstatement:prepareReinstatementCheckout, ops:acknowledgeInstance, " +
      "signup:changeAccountEmail, signup:removeGoogleSignIn, " +
      "enterprise:createEnterprise, enterprise:signAgreement, " +
      "enterprise:changeSeats, enterprise:renewSecret, enterprise:recordSeats, " +
      "enterprise:renameOffice, enterprise:removeOffice, " +
      "app-access:createGrant, app-access:refreshTokens (a reused refresh token), " +
      "app-access:revokeToken, app-access:revokeGrantFor, app-access:recordAppCall",
  },
  {
    table: "instance_liveness",
    verb: "select",
    via: "progress:projectionFor (store.progressRows) reports whether the box answers",
  },
  {
    table: "sequences",
    verb: "select",
    via:
      "openedStore -> store:openRuntime asserts the audit seed row; " +
      "store.nextSeq returns the bumped value",
  },
  {
    table: "sequences",
    verb: "update",
    via:
      "store.nextSeq, from store.appendAudit and requests.ts openCustomerOperation " +
      "(requests:requestInvite) and cancel:requestCancel's request key; " +
      "signup:changeAccountEmail and signup:removeGoogleSignIn audit rows; " +
      "the enterprise:createEnterprise, enterprise:signAgreement, " +
      "enterprise:changeSeats, enterprise:renewSecret, enterprise:recordSeats, " +
      "enterprise:renameOffice and enterprise:removeOffice audit rows; " +
      "the app-access audit rows (app.granted, app.revoked, app.call)",
  },
  {
    table: "enterprise_accounts",
    verb: "select",
    via:
      "enterprise:enterpriseFor reads the account page; enterprise:hasEnterprise " +
      "reads whether the account has one (the landing); enterprise:createEnterprise's " +
      "on conflict (account_id) arbiter reads the key; enterprise:signAgreement, " +
      "enterprise:changeSeats and enterprise:renewSecret read the row for update; " +
      "enterprise:recordSeats reads the row by id (the secret check), then for update, " +
      "and enterprise:renameOffice and enterprise:removeOffice lock it; " +
      "enterprise-invoices:enterprisePortalUrl and its ensureEnterpriseCustomer read the account",
  },
  {
    table: "enterprise_accounts",
    verb: "insert",
    via: "enterprise:createEnterprise (insert ... on conflict do nothing)",
  },
  {
    table: "enterprise_accounts",
    verb: "update",
    via:
      "enterprise:signAgreement, enterprise:changeSeats, enterprise:renewSecret and " +
      "enterprise:recordSeats (a check-in over N raises it) " +
      "update the row they lock with select ... for update; " +
      "enterprise-invoices:enterprisePortalUrl stores the Stripe customer it makes",
  },
  {
    table: "enterprise_offices",
    verb: "select",
    via:
      "enterprise:enterpriseFor lists the offices; enterprise:changeSeats counts " +
      "the seats in use; enterprise:recordSeats counts the other offices and reads " +
      "the caller's row; enterprise:renameOffice and enterprise:removeOffice find the office",
  },
  {
    table: "enterprise_offices",
    verb: "insert",
    via: "enterprise:recordSeats (insert ... on conflict do update): an office joins",
  },
  {
    table: "enterprise_offices",
    verb: "update",
    via:
      "enterprise:recordSeats records the members and rejoins a removed office (the " +
      "on conflict do update); enterprise:renameOffice sets the name; " +
      "enterprise:removeOffice sets removed_at",
  },
  {
    table: "mail_relay_keys",
    verb: "select",
    via:
      "mail-relay:makeMailRelayKey reads the office's active key; " +
      "mail-relay:relayMail looks up the bearer's key",
  },
  {
    table: "mail_relay_keys",
    verb: "insert",
    via: "mail-relay:makeMailRelayKey stores the new key's hash",
  },
  {
    table: "mail_relay_keys",
    verb: "update",
    via: "mail-relay:makeMailRelayKey revokes the key before it",
  },
  {
    table: "mail_relay_days",
    verb: "select",
    via: "mail-relay:relayMail reads the day's total of all offices and the office's count (insert ... on conflict ... returning)",
  },
  {
    table: "mail_relay_days",
    verb: "insert",
    via: "mail-relay:relayMail counts the day's first mail",
  },
  {
    table: "mail_relay_days",
    verb: "update",
    via: "mail-relay:relayMail counts each next mail (on conflict do update)",
  },
  {
    table: "app_grants",
    verb: "select",
    via:
      "app-access:exchangeCode, refreshTokens, revokeToken, resolveAccessToken and " +
      "revokeGrantFor read the grant; app-access:grantsForAccount lists them",
  },
  {
    table: "app_grants",
    verb: "insert",
    via: "app-access:createGrant stores the consent",
  },
  {
    table: "app_grants",
    verb: "update",
    columns: ["last_used_at", "refresh_idle_until", "revoked_at"],
    via:
      "app-access:exchangeCode and refreshTokens move the idle end; app-access:resolveAccessToken sets last_used_at; " +
      "app-access:revokeToken, revokeGrantFor and a reused refresh token set revoked_at",
  },
  {
    table: "app_codes",
    verb: "select",
    via: "app-access:exchangeCode looks up the code",
  },
  {
    table: "app_codes",
    verb: "insert",
    via: "app-access:createGrant stores the code's hash",
  },
  {
    table: "app_codes",
    verb: "update",
    columns: ["used_at"],
    via: "app-access:exchangeCode marks the code used",
  },
  {
    table: "app_tokens",
    verb: "select",
    via: "app-access:refreshTokens, revokeToken and resolveAccessToken look up a token",
  },
  {
    table: "app_tokens",
    verb: "insert",
    via: "app-access:exchangeCode and refreshTokens store the new tokens' hashes",
  },
  {
    table: "app_tokens",
    verb: "update",
    columns: ["rotated_at"],
    via: "app-access:refreshTokens marks the used refresh token rotated",
  },
  {
    table: "subscriptions",
    verb: "select",
    via:
      "signupPageState, continueSignup and dropUnpaidOffice -> stripe/billing-store:" +
      "subscriptionForInstance; cancel:requestCancel and requests:requestRestart " +
      "-> reinstatement.ts currentSubscriptionForInstance; progress:projectionFor; " +
      "stripeCustomersFor -> signup:stripeCustomersForAccount; signup:reserveOffice, " +
      "signupPageState -> signup:heldUnpaidReservation, and continueSignup, " +
      "signUpOffice and dropUnpaidOffice -> signup:reservationIsDead read whether a " +
      "reservation is paid; " +
      "enterprise-invoices:hostedPortalUrl -> reinstatement.ts " +
      "currentSubscriptionForInstance reads the office's customer",
  },
  {
    table: "reinstatement_attempts",
    verb: "select",
    via:
      "reinstatement.ts currentSubscriptionForInstance (stripe/billing-store:" +
      "subscriptionForInstance), also from enterprise-invoices:hostedPortalUrl; " +
      "progress:projectionFor (attemptForClosedSubscription); " +
      "reinstatement:prepareReinstatementCheckout (attemptById)",
  },
  {
    table: "reinstatement_attempts",
    verb: "insert",
    via: "reinstateOffice -> reinstatement:prepareReinstatementCheckout opens the attempt",
  },
  {
    table: "reinstatement_attempts",
    verb: "update",
    via:
      "reinstateOffice -> reinstatement:prepareReinstatementCheckout (next generation), " +
      "reinstatement:recordReinstatementSession, " +
      "reinstatement:recordFetchedExpiredReinstatementSession, " +
      "reinstatement:recordReinstatementCheckoutFailure",
  },
  {
    table: "schema_meta",
    verb: "select",
    via: "openedStore -> boot:proveDatabaseIdentity reads the database identity row",
  },
  {
    table: "welcome_mails",
    verb: "select",
    via: "unsubscribeWelcomeMail -> store:unsubscribeWelcomeMail finds the token's account",
  },
  {
    table: "welcome_mails",
    verb: "update",
    columns: ["opted_out_at", "next_due_at", "version", "updated_at"],
    via: "unsubscribeWelcomeMail -> store:unsubscribeWelcomeMail opts the account out",
  },
  {
    table: "status_customers",
    verb: "select",
    via:
      "incidents:statusListFor, incidents:statusIncidentFor check the link; " +
      "incidents:opsIncidents, incidents:openIncident, incidents:remakeStatusLink",
  },
  {
    table: "status_customers",
    verb: "insert",
    via: "incidents:openIncident creates the customer of its first issue",
  },
  {
    table: "status_customers",
    verb: "update",
    columns: ["link_generation", "version", "updated_at"],
    via: "incidents:remakeStatusLink kills the old link",
  },
  {
    table: "incidents",
    verb: "select",
    via:
      "incidents:statusListFor, incidents:statusIncidentFor, incidents:opsIncidents, " +
      "incidents:openIncident, incidents:postUpdateAsOperator, incidents:postUpdateWithKey, " +
      "incidents:incidentsWithKey",
  },
  {
    table: "incidents",
    verb: "insert",
    via: "incidents:openIncident",
  },
  {
    table: "incidents",
    verb: "update",
    columns: ["status", "resolved_at", "version", "updated_at"],
    via: "incidents:postUpdateAsOperator, incidents:postUpdateWithKey resolve on a final update",
  },
  {
    table: "incident_updates",
    verb: "select",
    via:
      "incidents:statusListFor, incidents:statusIncidentFor, incidents:opsIncidents, " +
      "incidents:postUpdateAsOperator, incidents:postUpdateWithKey, incidents:incidentsWithKey",
  },
  {
    table: "incident_updates",
    verb: "insert",
    via:
      "incidents:openIncident (the first update), incidents:postUpdateAsOperator, " +
      "incidents:postUpdateWithKey",
  },
  {
    table: "incident_keys",
    verb: "select",
    via:
      "incidents:postUpdateWithKey, incidents:incidentsWithKey check the key; " +
      "incidents:opsIncidents shows when it was rotated",
  },
  {
    table: "incident_keys",
    verb: "update",
    columns: ["key_hash", "rotated_at", "rotated_by", "version", "updated_at"],
    via: "incidents:rotateIncidentKey",
  },
  {
    table: "enterprise_seat_changes",
    verb: "select",
    via: "enterprise:enterpriseFor reads the history for the next invoice",
  },
  {
    table: "enterprise_seat_changes",
    verb: "insert",
    via:
      "enterprise:createEnterprise, enterprise:changeSeats and enterprise:recordSeats " +
      "(the raise) record each change of N",
  },
  {
    table: "enterprise_invoices",
    verb: "select",
    via: "ops:opsFloor -> enterprise-invoices:heldEnterpriseInvoices",
  },
];

/**
 * EVERY CONTROL-PLANE RUNTIME NAME A SHIPPED WEB FILE USES, per module.
 *
 * The premise of `WEB_REACHABLE`, pinned to the real app: `web-reachability.test.ts`
 * reads every shipped file under `web/` and requires the names it uses from
 * each control-plane module to equal this list. A new import fails that test
 * until it is audited: cited in a `WEB_REACHABLE` entry, or listed in
 * `WEB_TABLE_FREE` with a reason.
 */
export const AUDITED_WEB_SURFACES: Readonly<Record<string, readonly string[]>> =
  {
    "app-access": [
      "APP_SCOPES",
      "createGrant",
      "exchangeCode",
      "grantsForAccount",
      "recordAppCall",
      "refreshTokens",
      "resolveAccessToken",
      "revokeGrantFor",
      "revokeToken",
    ],
    boot: ["DATABASE_IDENTITY_ENV", "proveDatabaseIdentity"],
    cancel: ["requestCancel", "requestUncancel"],
    "client-metadata": ["fetchClientMetadata", "redirectMatches"],
    incidents: [
      "incidentsWithKey",
      "openIncident",
      "opsIncidents",
      "postUpdateAsOperator",
      "postUpdateWithKey",
      "remakeStatusLink",
      "rotateIncidentKey",
      "statusIncidentFor",
      "statusListFor",
      "statusToken",
    ],
    enterprise: [
      "AGREEMENT",
      "MAX_COMPANY_LENGTH",
      "MAX_OFFICE_NAME_LENGTH",
      "MAX_SEATS",
      "changeSeats",
      "createEnterprise",
      "enterpriseFor",
      "hasEnterprise",
      "recordSeats",
      "removeOffice",
      "renameOffice",
      "renewSecret",
      "signAgreement",
    ],
    "enterprise-invoices": ["enterprisePortalUrl", "hostedPortalUrl"],
    "enterprise-billing": [
      "ADDED_SEAT_MONTH_USD",
      "MIN_SEATS",
      "MONTHLY_SEAT_USD",
      "YEARLY_SEAT_USD",
      "periodTotalUsd",
      "quoteSeatChange",
      "renewalDate",
    ],
    "mail-relay": ["makeMailRelayKey", "relayMail"],
    "mint-client": ["fetchInviteFromSeam", "seamConfigFrom"],
    "office-name": [
      "finishedOfficeName",
      "isOfficeNameCode",
      "typedOfficeName",
      "typingProblem",
      "validateOfficeName",
    ],
    operator: ["isOperator"],
    ops: ["acknowledgeInstance", "opsFloor", "opsInstance"],
    plans: ["PLANS", "planById", "planByProviderProduct", "resolveStripePrice"],
    progress: ["projectionFor"],
    reinstatement: [
      "prepareReinstatementCheckout",
      "recordFetchedExpiredReinstatementSession",
      "recordReinstatementCheckoutFailure",
      "recordReinstatementSession",
      "reinstatementSessionKey",
    ],
    report: ["credentialValues", "redactLogText"],
    requests: [
      "confirmHandoff",
      "requestInvite",
      "requestRestart",
      "saveCustomerKey",
    ],
    signup: [
      "GoogleSignInRemoved",
      "OFFICE_DOMAIN",
      "SubjectBindingConflict",
      "accountForDevSignIn",
      "accountForEmailSignIn",
      "advanceExpiredOrdinaryCheckout",
      "bindGoogleSubject",
      "changeAccountEmail",
      "checkoutInputsFor",
      "emailChangeRefusal",
      "heldUnpaidReservation",
      "instanceOwnedBy",
      "nameTakenRefusal",
      "originIsTrusted",
      "recordOrdinaryCheckoutSession",
      "recordTerminalOrdinarySession",
      "removeGoogleSignIn",
      "reservationByName",
      "reservationForInstance",
      "reservationIsDead",
      "reservationsForAccount",
      "reserveOffice",
      "sessionEpoch",
      "stripeCustomersForAccount",
      "validateSignup",
    ],
    store: ["Store"],
    "stripe/billing-store": ["getAccount", "subscriptionForInstance"],
    "stripe/checkout": [
      "CheckoutCreationError",
      "couponRefusalReason",
      "endCheckoutSession",
      "openCheckout",
      "verifyFullDiscount",
    ],
    "stripe/client": ["StripeClient"],
    "stripe/customer-email": ["updateCustomerEmail"],
    "stripe/mode": ["resolveStripeMode", "stripeKeyFromEnv"],
    "stripe/reader": ["LiveStripeReader"],
  };

/** The Store methods the facade calls on its own store. Every other store
 * call happens inside a module named in `AUDITED_WEB_SURFACES`. */
export const AUDITED_WEB_STORE_CALLS: readonly string[] = [
  "close",
  "getInstance",
  "openRuntime",
  "unsubscribeWelcomeMail",
];

/**
 * The audited names that reach no table, and why.
 *
 * Keyed `<module>:<name>` like the citations in `WEB_REACHABLE`, so a name is
 * in exactly one of the two places and the reason is never optional.
 */
export const WEB_TABLE_FREE: Readonly<Record<string, string>> = {
  "boot:DATABASE_IDENTITY_ENV": "the name of an environment variable",
  "app-access:APP_SCOPES": "the scopes an app may be granted, a constant",
  "client-metadata:fetchClientMetadata":
    "fetches an app's client metadata document over HTTPS; no database",
  "client-metadata:redirectMatches": "compares two redirect URIs",
  "enterprise:AGREEMENT":
    "the standard agreement's version, PDF path and hash, a constant",
  "enterprise:MAX_COMPANY_LENGTH":
    "the company name's length bound, a constant",
  "enterprise:MAX_OFFICE_NAME_LENGTH":
    "the office name's length bound, a constant",
  "enterprise:MAX_SEATS": "the seat count's sanity bound, a constant",
  "enterprise-billing:ADDED_SEAT_MONTH_USD": "a price, a constant",
  "enterprise-billing:MIN_SEATS": "a seat count, a constant",
  "enterprise-billing:MONTHLY_SEAT_USD": "a price, a constant",
  "enterprise-billing:YEARLY_SEAT_USD": "a price, a constant",
  "enterprise-billing:periodTotalUsd": "multiplies a seat count by a price",
  "enterprise-billing:quoteSeatChange":
    "computes a seat change's cost from its arguments",
  "enterprise-billing:renewalDate": "date math on its arguments",
  "incidents:statusToken":
    "derives a customer's status link from the secret, its id and its generation",
  "mint-client:fetchInviteFromSeam":
    "an HTTP call to the provisioner's invite seam; the seam's reads are the provisioner's verbs",
  "mint-client:seamConfigFrom":
    "reads the seam address and credential from the environment",
  "office-name:finishedOfficeName": "rewrites its argument",
  "office-name:isOfficeNameCode": "a lookup in a constant",
  "office-name:typedOfficeName": "rewrites its argument",
  "office-name:typingProblem": "checks its argument against the name rule",
  "office-name:validateOfficeName": "checks its argument against the name rule",
  "plans:PLANS": "the plan catalog, a constant",
  "plans:planById": "a lookup in the plan catalog",
  "plans:planByProviderProduct": "a lookup in the plan catalog",
  "plans:resolveStripePrice": "maps a plan to its configured Stripe price",
  "reinstatement:reinstatementSessionKey":
    "derives an idempotency key from its arguments",
  "report:credentialValues":
    "lists credential values to redact from a log line",
  "report:redactLogText": "redacts a log line",
  "signup:GoogleSignInRemoved": "an error class",
  "signup:OFFICE_DOMAIN": "the office host suffix, a constant",
  "signup:SubjectBindingConflict": "an error class",
  "signup:checkoutInputsFor":
    "builds Checkout arguments from rows the caller read",
  "signup:nameTakenRefusal": "builds a refusal from its argument",
  "signup:originIsTrusted": "compares two origins",
  "signup:validateSignup": "validates the form without touching anything",
  "store:Store":
    "the class; the facade's calls on it are pinned as store:<method>",
  "store:close": "ends the pool after a failed identity proof",
  "stripe/checkout:CheckoutCreationError": "an error class",
  "stripe/checkout:couponRefusalReason": "formats a refusal sentence",
  "stripe/checkout:endCheckoutSession":
    "ends a Stripe Checkout session and reads it back; it writes nothing to the store",
  "stripe/checkout:openCheckout":
    "creates a Stripe Checkout session; it writes nothing to the store (stripe/checkout.ts)",
  "stripe/checkout:verifyFullDiscount":
    "reads one coupon from Stripe over HTTP; no database",
  "stripe/client:StripeClient": "HTTP to Stripe",
  "stripe/customer-email:updateCustomerEmail":
    "writes the Stripe customer's email; it writes nothing to the store",
  "stripe/mode:resolveStripeMode": "reads the Stripe mode from the environment",
  "stripe/mode:stripeKeyFromEnv": "reads the Stripe key from the environment",
  "stripe/reader:LiveStripeReader": "reads Checkout sessions from Stripe",
};

/**
 * WHAT THE AUDIT WALKED, as the roster it walked.
 *
 * `PROVISIONER_REACHABLE` is a claim about the verbs a particular set of
 * registered handlers and a particular set of non-handler surfaces can reach.
 * That set is the load-bearing half of the claim and it is not visible in the
 * verb list, so it is written down here and PINNED TO THE REAL ONE:
 * `cmdrun-reachability.test.ts` builds the actual roster through
 * `run-roster.ts` and requires it to equal these names, and reads the actual
 * `cmdRun` body and requires its call surface to equal the third list. A
 * handler or a surface added without an audit entry is a failing test rather
 * than a 42501 in production - which is what the previous version, a `via`
 * string nobody could check, could not offer (reviewer finding, 2026-08-12).
 *
 * Audited again for automatic provisioning on 2026-08-21. Provider handlers
 * register only when the process holds the required provider means.
 *
 * `set_dns` added 2026-08-21. It reads the instance and asset rows and raises
 * and clears attention, which is a SUBSET of what `verify_https` and
 * `remove_dns` already reach: attention_reasons SELECT/INSERT/UPDATE -
 * clearing is an UPDATE, not a delete - instances SELECT/UPDATE through the
 * attention summary, `sequences` UPDATE through the audit sequence, and
 * audit_events INSERT. The matrix already carries every one, so no term of it
 * depends on this handler. Its Cloudflare writes are not database verbs.
 *
 * `restart_for_updates` reads the instance and its operations and writes its
 * own operation and audit rows, which every handler here already does, so the
 * matrix covers it.
 */
export const AUDITED_HANDLER_KINDS = [
  "wait_for_ssh",
  "wait_for_package_manager",
  "first_contact",
  "install_customer_key",
  "arm_revocation",
  "set_dns",
  "repoint_dns",
  "run_installer",
  "restart_for_updates",
  "verify_https",
  "mint_invite",
  "revoke_access",
  "remove_dns",
] as const;

/** Registered ONLY when provider credentials exist. Every handler is audited
 * against the matrix; adding one must update its grants and citations. */
export const AUDITED_PROVIDER_HANDLER_KINDS = [
  "create_instance",
  "wait_for_address",
  "reboot",
  "power_off",
  "power_on",
  "cancel_asset",
] as const;

/** Registered only when the provisioner has test-mode Stripe access. */
export const AUDITED_STRIPE_HANDLER_KINDS = ["expire_checkout"] as const;

/**
 * Registered only when the provisioner holds the Resend key. Audited
 * 2026-11-10 (task 6eb1e7d6): `payment_notice` reads instances, subscriptions
 * and accounts (the address) and writes its own operation row and audit rows,
 * a subset of what the matrix already grants for the welcome series and the
 * webhook path. Its mail is not a database verb. 2026-12-01 (task 5f4c2004):
 * `payment_reminder` reads the same tables plus the operations and provider
 * assets the lifecycle tick's payment arm reads (loadPaymentLifecycleInputs),
 * and writes its own operation row and audit rows.
 */
export const AUDITED_MAIL_HANDLER_KINDS = [
  "payment_notice",
  "payment_reminder",
] as const;

/**
 * EVERYTHING `cmdRun` CALLS that is not a handler, as the names in its body.
 *
 * The handlers are the loop's work; these are the surfaces around it - the
 * open with the identity proof and the legacy intent migration inside it, the
 * state marker, the health reporter, the invite seam, the liveness watch and the
 * post-tick exit code - and each one can reach the database as
 * surely as a handler can. `mint_invite`'s seam is the proof: the verb the
 * 2026-08-12 run was refused is reached from `startMintSeam`, not from a
 * handler.
 *
 * The test reads `cli.ts` as TEXT rather than importing it, because `cli.ts`
 * runs `main()` at import. A call in `cmdRun` that is not named here fails that
 * test with the offending name.
 */
export const AUDITED_CMDRUN_SURFACES = [
  "openStoreForRuntime",
  "readAndRefreshMarker",
  // Reads only the release identity baked into the image. It cannot reach the
  // database, but it is still part of cmdRun's audited non-handler surface.
  "readReleaseIdentity",
  "deploymentIdOf",
  "InviteHold",
  // In-memory latency hint only. It reaches no table; durable scheduling is the
  // fallback when the route is absent or the signal is missed.
  "DriveWake",
  "certificateTargetFromEnv",
  "CertificateService",
  "obtainCertificateWithLego",
  // Reads environment values for the lego error redaction. No table.
  "credentialValues",
  // The DNS challenge leftover reap (task 0f37f6e6): a journal directory and
  // Cloudflare calls. `reapDnsOrphans` takes the renewal slot and calls only
  // the reaper. No table.
  "CloudflareDns",
  "dnsHookIntentsDir",
  "challengeDns.reapOrphans",
  "certificateService.reapDnsOrphans",
  "Bun.spawn",
  "Promise.all",
  "Response",
  "Error",
  "path.join",
  "text",
  "startMintSeam",
  "resolveStripeMode",
  "stripeKeyFromEnv",
  "stripeWebhookSecretFromEnv",
  "StripeClient",
  "LiveStripeReader",
  "WebhookProcessor",
  "wake.signal",
  "bindAddressOf",
  "healthReport",
  "makeTicker",
  // The two halves of the deployed process's answer to "do I have provider
  // means" (D4, 2026-08-12). Audited and named here like every other call in
  // that body, and neither reaches the database: the constant is a list of
  // kinds, and `handles` is a lookup in the ticker's own handler map.
  "PROVIDER_DEPENDENT_KINDS.every",
  "running.handles",
  "driveTicks",
  "scheduleCapabilities",
  "runLifecycleCadence",
  "watchLiveness",
  "watchCertificateContact",
  // The welcome series send pass (welcome-mail-watch.ts), which driveTicks
  // runs in its own guard like the two passes above, and the flag-and-key check that turns its schedule clause on. The key is
  // read from the environment.
  "watchWelcomeMail",
  "welcomeMailConfigured",
  // The enterprise invoice pass (enterprise-invoices.ts), in its own guard
  // like the passes above, on the webhook's Stripe client.
  "invoiceEnterprises",
  // The pass's clock. No table.
  "store.now",
  "exitCodeFor",
] as const;

/**
 * WHAT EACH `cli.ts` FUNCTION THAT `cmdRun` REACHES CALLS, by function.
 *
 * The list above pins `cmdRun`'s own body and stops at the names it calls. The
 * Checkout poll was added inside `runLifecycleCadence`, a name on that list,
 * and it wrote `name_reservations`, which the matrix did not grant: 42501 on
 * every poll pass in production, 2026-10-08. So the test follows every function
 * in `cli.ts` that `cmdRun` reaches, and a new call in any of them fails with
 * that function's name. A call into another module is the audit's job from
 * there.
 *
 * Audited 2026-10-08 against `PROVISIONER_REACHABLE`: the sweeps and the
 * lifecycle tick read and write instances, operations, attention_reasons,
 * audit_events, sequences, subscriptions and reinstatement_attempts (both
 * `for update`), and read provider_assets and name_reservations; the poll is
 * cited in the matrix; `healthReport` runs `select 1`; `exitCodeFor` reads
 * instances. `makeTicker`'s handlers are pinned by the roster test.
 *
 * `sweepPlanPrices` added 2026-11-09 (task 644649b3): it reads subscriptions
 * and instances, writes subscriptions.plan_mismatch_since, and raises and
 * clears attention, all within the grants above.
 */
export const AUDITED_CMDRUN_HELPER_SURFACES: Readonly<
  Record<string, readonly string[]>
> = {
  bindAddressOf: [],
  deploymentIdOf: [],
  exitCodeFor: ["some", "store.listInstances"],
  healthReport: [
    "deps.cadenceHealthy",
    "deps.lastTickAt",
    "deps.providerConfigured",
    "deps.store.sqlGet",
  ],
  makeAdapter: [
    "ContaboAdapter",
    "ContaboHttp",
    "TokenProvider",
    "credentialsFromEnv",
  ],
  makeTicker: [
    "CloudflareDns",
    "CreateCoordinator",
    "CreateLatch",
    "IntentJournal",
    "LiveStripeReader",
    "StripeClient",
    "Ticker",
    "adapter.cancel",
    "adapter.get",
    "adapter.powerOff",
    "adapter.powerOn",
    "adapter.reboot",
    "certificateTargetFromEnv",
    "makeAdapter",
    "path.join",
    "prepareCreateRun",
    "reconcileFn",
    // The payment-suspension mail's sender: one Resend POST, no database verb.
    "resendPaymentNoticeSender",
    "resolveStripeMode",
    "silently",
    "stripeKeyFromEnv",
    "tickerHandlerRoster",
  ],
  openStoreForRuntime: [
    "Store.openRuntime",
    "databaseUrl",
    "fs.mkdirSync",
    "migrateLegacyIntents",
    "openStores.add",
    "proveDatabaseIdentity",
    "store.close",
  ],
  reconcileFn: ["adapter.get", "makeAdapter"],
  runLifecycleCadence: [
    // "candidate(s)" and "subscription(s)" in the problem lines.
    "candidate",
    "subscription",
    "lifecycleTick",
    "pollPendingCheckouts",
    "refreshLinkedSubscriptions",
    "reporter.problem",
    "running.handles",
    "store.now",
    "sweepAbandonedOffices",
    "sweepCustomerKeyInstalls",
    "sweepCustomerKeyRetention",
    "sweepCustomerKeyWarnings",
    "sweepProvisioningStalls",
    "sweepProvisioningStarts",
    "sweepPlanPrices",
  ],
  scheduleCapabilities: ["PROVIDER_DEPENDENT_KINDS.every", "ticker.handles"],
};

export interface RolePosture {
  role: string;
  budget: number;
  grants: readonly TableGrant[];
}

export function runtimeRoles(): RolePosture[] {
  return [
    { role: WEB_ROLE, budget: WEB_BUDGET, grants: WEB_GRANTS },
    {
      role: PROVISIONER_ROLE,
      budget: PROVISIONER_BUDGET,
      grants: PROVISIONER_GRANTS,
    },
  ];
}

/**
 * PostgreSQL identifiers cannot be bind parameters in DDL. Production uses the
 * literal roster above; tests can supply a collision-free roster, of any size,
 * through an explicit function argument. Every name is therefore validated
 * before it is interpolated: lower-case identifier syntax, PostgreSQL's 63-byte
 * limit, no duplicates, and no collision with the owner role. An empty roster
 * is refused: a run over no roles would report a governed posture it never
 * applied.
 */
const IDENTIFIER = /^[a-z][a-z0-9_]*$/;

export function assertIdentifier(name: string): string {
  if (!IDENTIFIER.test(name) || Buffer.byteLength(name, "utf8") > 63) {
    throw new Error(
      "a role or table name in the governance statements is not a plain " +
        "lower-case identifier, which is the only shape this module builds",
    );
  }
  return name;
}

export function validateRuntimeRoster(
  roster: readonly RolePosture[],
  ownerRole: string,
): readonly RolePosture[] {
  const owner = assertIdentifier(ownerRole);
  const seen = new Set<string>();
  if (roster.length === 0) {
    throw new Error("the runtime roster names no role");
  }
  for (const entry of roster) {
    const role = assertIdentifier(entry.role);
    if (role === owner)
      throw new Error("a runtime role cannot be the owner role");
    if (seen.has(role)) throw new Error("runtime role names must be unique");
    seen.add(role);
  }
  return roster;
}

/** A setting value this module will write into a statement: a plain interval as
 * Postgres renders one, and nothing else. */
const SETTING_VALUE = /^[0-9]+(us|ms|s|min|h|d)?$/;

/**
 * PHASE ONE: the roles themselves, and what every session of them inherits.
 *
 * SEPARATE FROM THE GRANTS, and the reason is an ordering a fresh database
 * forces: a grant names a TABLE, and on an empty database there are no tables
 * to name. So role creation and role configuration - which depend on nothing -
 * run first, the schema is built by the owner, and the matrix is applied to the
 * tables that now exist. Each phase is one transaction.
 *
 * A PASSWORD IS NOT SET HERE, and the roles are created NOLOGIN. A credential is
 * generated by the deploy step that also writes it to the provider, in one
 * process, so no password is ever produced by a program with nowhere to put it -
 * and a half-applied posture leaves a role that cannot connect rather than one
 * that can connect ungoverned.
 *
 * THE ROLE CONFIGURATION CONVERGES rather than accumulating. `ALTER ROLE ... SET`
 * replaces the setting it names and leaves every other entry standing, so a
 * rerun after a matrix change would leave a stale entry behind - and
 * `Store.openRuntime` would then refuse the very role this program had just
 * declared governed, because it requires EXACTLY the governed pair. `RESET ALL`
 * first makes the destination the whole of the answer. That is safe for these
 * two roles because this build owns them outright; it is NOT done to the owner,
 * whose configuration may carry things we did not put there (see
 * `ownerConfigIsAcceptable`).
 */
export function rolePostureStatements(args: {
  ownerRole: string;
  bounds: readonly Bound[];
  roster?: readonly RolePosture[];
}): string[] {
  const owner = assertIdentifier(args.ownerRole);
  const roster = validateRuntimeRoster(args.roster ?? runtimeRoles(), owner);
  const out: string[] = [];

  const setBounds = (role: string): void => {
    for (const [name, value] of args.bounds) {
      if (!SETTING_VALUE.test(value)) {
        throw new Error(
          "a governed bound's value is not a plain interval, and this module " +
            "writes nothing it cannot recognise into a statement",
        );
      }
      out.push(`alter role ${role} set ${assertIdentifier(name)} = '${value}'`);
    }
  };

  for (const { role, budget } of roster) {
    const named = assertIdentifier(role);
    out.push(
      `do $$ begin if not exists (select 1 from pg_roles where rolname = ` +
        `'${named}') then create role ${named} nologin; end if; end $$`,
    );
    // Converge: the pair below becomes the WHOLE of this role's configuration.
    out.push(`alter role ${named} reset all`);
    setBounds(named);
    if (!Number.isInteger(budget) || budget < 1) {
      throw new Error("a connection budget must be a positive whole number");
    }
    out.push(`alter role ${named} connection limit ${budget}`);
  }

  // THE OWNER GETS BOUNDS AND NO CAP, AND NO `RESET ALL`. Not an omission: the
  // statement that would cap it is refused by the provider (42501, measured
  // 2026-08-11), and erasing its configuration wholesale could remove something
  // the provider or an operator put there. Its acceptable starting states are
  // checked before this runs.
  setBounds(owner);
  return out;
}

/**
 * PHASE TWO: the exact table matrix, applied CONVERGENTLY.
 *
 * `GRANT` only ever adds, so a rerun after a verb is removed from the matrix
 * would leave the wider privilege standing in the catalog while the tests in
 * this repo went on asserting it was absent - a boundary that exists in prose
 * and not in the database. So each role's privileges are REVOKED first and then
 * granted exactly, which makes the matrix a destination rather than a floor.
 *
 * The revoke is scoped to the two roles this build owns: nothing here touches
 * the owner's privileges or anyone else's.
 */
export function grantMatrixStatements(
  roster: readonly RolePosture[] = runtimeRoles(),
): string[] {
  const out: string[] = [];
  for (const { role, grants } of roster) {
    const named = assertIdentifier(role);
    out.push(
      `revoke all privileges on all tables in schema public from ${named}`,
    );
    out.push(
      `revoke all privileges on all sequences in schema public from ${named}`,
    );
    out.push(`revoke all privileges on schema public from ${named}`);
    out.push(`grant usage on schema public to ${named}`);
    for (const grant of grants) {
      const table = assertIdentifier(grant.table);
      if (grant.verbs.length > 0) {
        out.push(`grant ${grant.verbs.join(", ")} on ${table} to ${named}`);
      }
      if (grant.updateColumns) {
        if (grant.updateColumns.length === 0) {
          throw new Error(
            "a column grant names no column; leave updateColumns out instead",
          );
        }
        const columns = grant.updateColumns.map(assertIdentifier).join(", ");
        out.push(`grant update (${columns}) on ${table} to ${named}`);
      }
    }
  }
  return out;
}

/**
 * May this program touch the owner's role configuration?
 *
 * The owner is not ours the way the two runtime roles are: its configuration
 * can carry provider or operator defaults, and converging it to our pair would
 * erase them silently. So the acceptable starting states are enumerated - it
 * carries nothing, or it already carries exactly what we would set - and
 * anything else REFUSES BEFORE ANY MUTATION rather than being overwritten.
 */
export function ownerConfigIsAcceptable(
  config: readonly string[],
  bounds: readonly Bound[],
): boolean {
  if (config.length === 0) return true;
  return boundsAreExact(config, bounds);
}

/** What the catalog says about one role, as small integers and booleans. */
export interface RoleFacts {
  present: boolean;
  connectionLimit: number;
  boundsExact: boolean;
  canLogin: boolean;
  memberships: number;
  writeGrants: number;
}

/** The one query behind `roleFacts`, kept here so the posture instrument and
 * the tests read the catalog the same way. */
export function roleFactsSql(): string {
  return (
    "select r.rolname as role, r.rolconnlimit as connection_limit, " +
    "r.rolcanlogin as can_login, coalesce(r.rolconfig, '{}') as config, " +
    "(select count(*) from pg_auth_members m where m.member = r.oid) as memberships, " +
    "(select count(*) from information_schema.table_privileges p " +
    " where p.grantee = r.rolname and p.privilege_type in " +
    " ('INSERT', 'UPDATE', 'DELETE')) as write_grants " +
    "from pg_roles r where r.rolname = any($1)"
  );
}

/** Do a role's `rolconfig` entries carry EXACTLY the governed bounds? */
export function boundsAreExact(
  config: readonly string[],
  bounds: readonly Bound[],
): boolean {
  const want = new Set(bounds.map(([name, value]) => `${name}=${value}`));
  const have = new Set(config);
  if (want.size !== have.size) return false;
  for (const entry of want) if (!have.has(entry)) return false;
  return true;
}

/**
 * Read the posture back out of the catalog.
 *
 * The instrument half, and it is deliberately separate from the statements that
 * put the posture there: a program that reports what it just asked for is
 * reporting its own intent. Everything returned is a boolean or a small
 * integer - no role is named back, because a role name is the username half of
 * a connection string.
 *
 * It validates no name: the names go to the catalog as a bind parameter, never
 * into the statement. Every caller has validated the roster against the owner
 * before it mutated anything.
 */
export async function readRolePosture(
  query: (sql: string, args: unknown[]) => Promise<Record<string, unknown>[]>,
  bounds: readonly Bound[],
  ownerRole: string,
  roster: readonly RolePosture[] = runtimeRoles(),
): Promise<Map<string, RoleFacts>> {
  const wanted = [...roster.map((r) => r.role), ownerRole];
  const rows = (await query(roleFactsSql(), [wanted])) as {
    role: string;
    connection_limit: number;
    can_login: boolean;
    config: string[] | null;
    memberships: string;
    write_grants: string;
  }[];
  const out = new Map<string, RoleFacts>();
  for (const role of wanted) {
    const row = rows.find((r) => r.role === role);
    out.set(role, {
      present: row !== undefined,
      connectionLimit: row?.connection_limit ?? 0,
      boundsExact: boundsAreExact(row?.config ?? [], bounds),
      canLogin: row?.can_login === true,
      memberships: Number(row?.memberships ?? -1),
      writeGrants: Number(row?.write_grants ?? -1),
    });
  }
  return out;
}

/**
 * What the catalog ACTUALLY grants each role, table by table and verb by verb.
 *
 * The read-back that matters. Counting write grants tells you a number moved;
 * it does not tell you whether the number is the matrix. This compares the two
 * sets and reports what is missing and what is EXCESS - and excess is the
 * interesting direction, because `GRANT` only adds and a matrix that has been
 * narrowed leaves the wider privilege behind unless something revokes it.
 */
export function matrixSql(): string {
  // A column grant is not in table_privileges. column_privileges lists a table
  // grant once per column too, so only the column rows no table grant covers
  // are added. table_privileges is read ONCE: as a correlated subquery the
  // view ran again for every column row, 1.8 s per call against 80 ms
  // (measured 2026-10-19).
  return (
    "with t as materialized (select grantee, table_name, privilege_type " +
    "from information_schema.table_privileges " +
    "where grantee = any($1) and table_schema = 'public') " +
    "select grantee as role, table_name as table, privilege_type as verb, " +
    "null::text as column from t " +
    "union all " +
    "select c.grantee, c.table_name, c.privilege_type, c.column_name " +
    "from information_schema.column_privileges c " +
    "where c.grantee = any($1) and c.table_schema = 'public' " +
    "and not exists (select 1 from t where t.grantee = c.grantee " +
    " and t.table_name = c.table_name and t.privilege_type = c.privilege_type)"
  );
}

/** One row of `matrixSql`. `column` is null for a table grant. */
export interface MatrixRow {
  role: string;
  table: string;
  verb: string;
  column?: string | null;
}

/** The key `grantKeys` gives the same privilege. */
function rowKey(row: {
  table: string;
  verb: string;
  column?: string | null;
}): string {
  const verb = row.verb.toLowerCase();
  return row.column
    ? `${row.table}(${row.column}):${verb}`
    : `${row.table}:${verb}`;
}

export interface MatrixVerdict {
  missing: number;
  excess: number;
  exact: boolean;
}

/**
 * Is the provisioner's matrix EXACTLY what its call graph reaches?
 *
 * Both directions, at table-and-verb precision, and the names come back so a
 * failure says which entry rather than only how many. "Is everything the code
 * touches granted" is the weaker question, and it is the one that let four
 * unreachable verbs sit in the matrix while the one the seam needed was
 * missing: it can only ever find the narrow half.
 *
 *   missing - the call graph reaches it and the matrix does not carry it. This
 *             is a 42501 on a live path, which is what happened on 2026-08-12.
 *   excess  - the matrix carries it and no committed path of the deployed
 *             command reaches it. Not an outage, and still a boundary that says
 *             something untrue about what the machine can do.
 */
export function provisionerMatrixAgainstReachable(
  grants: readonly TableGrant[] = PROVISIONER_GRANTS,
  reachable: readonly ReachableVerb[] = PROVISIONER_REACHABLE,
): MatrixAgainstReachable {
  return matrixAgainstReachable(grants, reachable);
}

export interface MatrixAgainstReachable {
  missing: string[];
  excess: string[];
  exact: boolean;
}

function matrixAgainstReachable(
  grants: readonly TableGrant[],
  reachable: readonly ReachableVerb[],
): MatrixAgainstReachable {
  const granted = new Set(grants.flatMap(grantKeys));
  const needed = new Set(
    reachable.flatMap((r) =>
      r.columns
        ? r.columns.map((column) => `${r.table}(${column}):${r.verb}`)
        : [`${r.table}:${r.verb}`],
    ),
  );
  const missing = [...needed].filter((e) => !granted.has(e)).sort();
  const excess = [...granted].filter((e) => !needed.has(e)).sort();
  return {
    missing,
    excess,
    exact: missing.length === 0 && excess.length === 0,
  };
}

/**
 * Is the web's matrix EXACTLY what its call graph reaches? The same two
 * directions as `provisionerMatrixAgainstReachable`, against `WEB_REACHABLE`.
 * MISSING here is the 2026-08-24 signup outage.
 */
export function webMatrixAgainstReachable(
  grants: readonly TableGrant[] = WEB_GRANTS,
  reachable: readonly ReachableVerb[] = WEB_REACHABLE,
): MatrixAgainstReachable {
  return matrixAgainstReachable(grants, reachable);
}

export function judgeMatrix(
  rows: readonly MatrixRow[],
  role: string,
  grants: readonly TableGrant[],
): MatrixVerdict {
  const want = new Set(grants.flatMap(grantKeys));
  const have = new Set<string>();
  for (const row of rows) {
    if (row.role !== role) continue;
    have.add(rowKey(row));
  }
  let missing = 0;
  for (const entry of want) if (!have.has(entry)) missing++;
  let excess = 0;
  for (const entry of have) if (!want.has(entry)) excess++;
  return { missing, excess, exact: missing === 0 && excess === 0 };
}

/**
 * EVERY table privilege Postgres can grant, not just the four this build uses.
 *
 * The sweep has to ask about all of them or it is not a boundary check. A
 * PUBLIC `truncate` is a verb the web tier can exercise and the matrix forbids,
 * and a sweep that only asked about the four granted verbs would report `exact`
 * while the role could empty a table. `references` and `trigger` are the same
 * shape, and `maintain` arrived in Postgres 17. Verified accepted by
 * `has_table_privilege` on both engines this build runs against (Postgres 18,
 * measured 2026-08-11); an engine that does not know one of these names makes
 * the sweep throw, which refuses rather than passes.
 *
 * The MATRIX stays the four verbs it grants - so the other four are always
 * excess, which is the point.
 */
export const ALL_VERBS = [
  "select",
  "insert",
  "update",
  "delete",
  "truncate",
  "references",
  "trigger",
  "maintain",
] as const;

/** What a role may effectively do to the SCHEMA, and to any sequence in it. */
export function schemaPrivilegeSql(): string {
  return (
    "select r.role as role, " +
    "has_schema_privilege(r.role, 'public', 'USAGE') as usage, " +
    "has_schema_privilege(r.role, 'public', 'CREATE') as create " +
    "from unnest($1::text[]) as r(role)"
  );
}

/** Sequences are granted to nobody by this build, and the schema has none - so
 * this proves the absence rather than assuming it. */
export function sequencePrivilegeSql(): string {
  return (
    "select count(*)::int as held from unnest($1::text[]) as r(role), " +
    "(select c.oid::regclass::text as name from pg_class c " +
    " join pg_namespace n on n.oid = c.relnamespace " +
    " where n.nspname = 'public' and c.relkind = 'S') as s, " +
    "unnest(array['USAGE', 'SELECT', 'UPDATE']) as v(verb) " +
    "where has_sequence_privilege(r.role, s.name, v.verb)"
  );
}

/**
 * What a role can ACTUALLY do, rather than what was granted to it directly.
 *
 * `information_schema.table_privileges` lists grants whose grantee is the role
 * itself, and a boundary read only through it can be defeated without touching
 * the role at all: a privilege held by PUBLIC is one every role has, and the
 * matrix check would go on reporting `exact` while the web tier could delete
 * rows it may only read. `has_table_privilege` answers the question the
 * boundary is actually about - can this role do this - and it accounts for
 * PUBLIC and for memberships, which is why the sweep is over every table and
 * every verb rather than over the matrix's own entries.
 */
export function effectivePrivilegeSql(): string {
  // has_table_privilege is false for a privilege held on columns only. So each
  // column is asked too, for the verbs Postgres grants per column, wherever the
  // table-level privilege is absent.
  return (
    "select r.role as role, t.name as table, v.verb as verb, " +
    "null::text as column, " +
    "has_table_privilege(r.role, t.name, v.verb) as allowed " +
    "from unnest($1::text[]) as r(role), unnest($2::text[]) as t(name), " +
    "unnest($3::text[]) as v(verb) " +
    "union all " +
    "select r.role, t.name, v.verb, a.attname::text, " +
    "has_column_privilege(r.role, t.name, a.attname::text, v.verb) " +
    "from unnest($1::text[]) as r(role), unnest($2::text[]) as t(name), " +
    "unnest($3::text[]) as v(verb), pg_attribute a " +
    "where a.attrelid = to_regclass(t.name) and a.attnum > 0 " +
    "and not a.attisdropped " +
    "and lower(v.verb) in ('select', 'insert', 'update', 'references') " +
    "and not has_table_privilege(r.role, t.name, v.verb)"
  );
}

export interface EffectiveRow {
  role: string;
  table: string;
  verb: string;
  /** Null for the table-level answer. */
  column?: string | null;
  allowed: boolean;
}

/**
 * Compare what a role CAN do against what the matrix says it may.
 *
 * `excess` is the direction that matters: a verb the role can exercise and the
 * matrix does not carry is the boundary being wrong, whatever the grant tables
 * say about who granted it.
 */
export function judgeEffective(
  rows: readonly EffectiveRow[],
  role: string,
  grants: readonly TableGrant[],
): MatrixVerdict {
  const want = new Set(grants.flatMap(grantKeys));
  let missing = 0;
  let excess = 0;
  for (const row of rows) {
    if (row.role !== role) continue;
    const key = rowKey(row);
    if (row.allowed && !want.has(key)) excess++;
    if (!row.allowed && want.has(key)) missing++;
  }
  return { missing, excess, exact: missing === 0 && excess === 0 };
}

/** What the catalog says about a role that ALREADY EXISTS under one of our
 * names, before this build takes it over. */
export function roleIdentitySql(): string {
  return (
    "select r.rolname as role, r.rolcanlogin as can_login, " +
    "coalesce(r.rolconfig, '{}') as config, " +
    // BOTH DIRECTIONS. Counting only the roles this one belongs to misses the
    // half that hands OUR privileges to somebody else: a role that a STRANGER
    // is a member of gives them everything the matrix is about to grant it.
    // Not every incoming edge is a stranger, though - see the next column.
    "(select count(*)::int from pg_auth_members m where m.member = r.oid) as belongs_to, " +
    "(select count(*)::int from pg_auth_members m where m.roleid = r.oid) as members_of_it, " +
    // THE OWNER'S OWN MEMBERSHIP IS NOT A THIRD PARTY, and on a managed
    // provider it is not optional either. Postgres 16+ grants a NON-SUPERUSER
    // creator ADMIN OPTION in the role it creates, so on Neon - whose owner is
    // not a superuser - every role this build creates has the owner as a
    // member from the moment it exists (measured on the suites branch
    // 2026-08-12: one member each, the owner, with admin option). A local
    // container whose owner IS a superuser records no such row, which is why
    // no rehearsal here could see it.
    //
    // It is what LETS a non-superuser owner manage the role afterwards - ALTER
    // and DROP both need it - and it grants nothing, because the owner already
    // owns every table the matrix names. So it is excluded from the predicate
    // while `members_of_it` stays reported, and any OTHER member still refuses.
    // BY OID, against the AUTHENTICATED role. The name of the owner is never
    // an argument to this query: `current_user` is resolved to an oid by the
    // engine and the comparison is oid against oid, so nothing a caller could
    // pass decides which member is exempt (reviewer ruling, 2026-08-12).
    "(select count(*)::int from pg_auth_members m " +
    " where m.roleid = r.oid and m.member <> " +
    "   (select o.oid from pg_roles o where o.rolname = current_user)) " +
    " as members_other_than_owner, " +
    // CLUSTER-WIDE OWNERSHIP. `pg_class` is one database's relations; these
    // names are global, and a role owning a schema, a database, a function or
    // anything in another database is not an inert residue. `pg_shdepend` is
    // the shared catalog that records owner dependencies across the cluster
    // (readable on this provider, measured 2026-08-11).
    "(select count(*)::int from pg_shdepend d where d.refobjid = r.oid " +
    " and d.deptype = 'o') as owns_anything, " +
    "(select count(*)::int from pg_database d where d.datdba = r.oid) as owns_databases, " +
    "(select count(*)::int from pg_namespace n where n.nspowner = r.oid) as owns_schemas, " +
    "(select count(*)::int from pg_class c where c.relowner = r.oid) as owns_relations, " +
    "(select count(*)::int from pg_proc p where p.proowner = r.oid) as owns_routines, " +
    "(select count(*)::int from pg_type t where t.typowner = r.oid) as owns_types, " +
    "(select count(*)::int from pg_stat_activity a where a.usename = r.rolname) as backends " +
    "from pg_roles r where r.rolname = any($1)"
  );
}

export interface RoleIdentity {
  role: string;
  can_login: boolean;
  config: string[] | null;
  belongs_to: number;
  /** Reported, never the predicate: on a managed provider the owner is always
   * one of these. */
  members_of_it: number;
  /** The count that decides. Anything but the owner is a third party holding
   * what this build is about to grant. */
  members_other_than_owner: number;
  owns_anything: number;
  owns_databases: number;
  owns_schemas: number;
  owns_relations: number;
  owns_routines: number;
  owns_types: number;
  backends: number;
}

/**
 * May this build take over a role that is already there?
 *
 * ONLY IF IT IS OUR OWN INERT RESIDUE. These are GLOBAL names in a production
 * cluster, and `create if absent` followed by `reset all` and a fresh grant set
 * would silently adopt somebody else's role - including one a different system
 * is authenticating as. So a pre-existing role must look like what a previous
 * run of this program leaves behind and nothing else: it cannot log in, belongs
 * to nothing, owns nothing, has NO MEMBER OTHER THAN THE OWNER, and has nobody
 * connected as it. Anything else refuses before the transaction opens.
 *
 * The owner exemption is narrow and one-directional. `belongs_to` - our role
 * being a member of something else - stays zero-tolerance, because that is the
 * direction that hands our privileges outward.
 */
export function residueIsInert(identity: RoleIdentity): boolean {
  const counts = [
    identity.belongs_to,
    // NOT `members_of_it`: see `roleIdentitySql`. The owner's own admin
    // membership is created by Postgres itself when a non-superuser creates a
    // role, and refusing on it would mean this build could never re-run
    // against the provider it deploys on - a check that fails on its own
    // correct state is not a check (measured, and ruled 2026-08-12).
    identity.members_other_than_owner,
    identity.owns_anything,
    identity.owns_databases,
    identity.owns_schemas,
    identity.owns_relations,
    identity.owns_routines,
    identity.owns_types,
    identity.backends,
  ];
  // A count this build could not read is not a zero. Anything unreadable
  // arrives as a negative or a NaN and refuses, rather than passing because the
  // question could not be asked.
  if (counts.some((n) => !Number.isInteger(n) || n !== 0)) return false;
  return identity.can_login === false;
}

/**
 * How many runtime roles are EXACTLY governed, from catalog facts.
 *
 * The predicate behind the bootstrap report's evidence line. "Has some limit
 * and some configuration" would count a role carrying the wrong cap and a stale
 * setting, which is precisely the state a report is supposed to distinguish.
 */
export function governedRoleCount(
  posture: ReadonlyMap<string, RoleFacts>,
  roster: readonly RolePosture[] = runtimeRoles(),
): number {
  let exact = 0;
  for (const { role, budget } of roster) {
    const facts = posture.get(role);
    if (
      facts?.present === true &&
      facts.connectionLimit === budget &&
      facts.boundsExact
    ) {
      exact++;
    }
  }
  return exact;
}

/**
 * The verdict a gate exits on.
 *
 * Separated from the command that collects the claims so it can be tested
 * directly: the failure this guards against is a program that PRINTS a false
 * predicate and exits zero, which is a gate that has become a formality. Any
 * false claim is a failure, and the names come back so the transcript says
 * which.
 */
export function failedClaims(
  claims: readonly (readonly [string, boolean])[],
): string[] {
  return claims.filter(([, ok]) => !ok).map(([name]) => name);
}

/** The inequality, as one line a transcript can carry. */
export function postureLine(): string {
  return (
    `deployed_worst_case ${WEB_BUDGET}+${PROVISIONER_BUDGET}=` +
    `${WORST_CASE_AGGREGATE} usable ${USABLE_CEILING} reserve ${UNALLOCATED_RESERVE} ` +
    `owner_uncapped_break_glass true`
  );
}
