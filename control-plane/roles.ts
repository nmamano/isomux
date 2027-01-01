import type { RolePosture } from "./roles-audited.ts"; // Who may connect, how many of them at once, and what each one may touch.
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
  {
    table: "signup_gate",
    verbs: ["select"],
    because:
      "a sign-up is refused while an operator or a refused order stopped them",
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
 * deployed command reaches them - see the `via` lines in roles-reachable.ts for
 * where each one actually lives.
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
  {
    table: "signup_gate",
    verbs: ["select"],
    updateColumns: ["state", "changed_at", "changed_by", "reason"],
    because:
      "an order without a server stops new sign-ups, and the operator's command stops and " +
      "starts them; no insert or delete, so the one row is always there",
  },
];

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
