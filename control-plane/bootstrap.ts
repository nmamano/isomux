// Bring an empty database to schema-ready, and say so in booleans.
//
// The procedure is `Store.open` and nothing else: it runs SCHEMA, checks the
// catalog, creates the late indexes and seeds the audit sequence. What this
// module adds is the EVIDENCE, produced by the same command that did the work
// rather than by a query somebody runs afterwards and reports by hand.
//
// Two booleans, and each one answers a different question:
//
//   schema-ready    every table the schema names is present in the catalog.
//   zero-user-data  every one of those tables holds zero rows.
//
// The second is CONTENTS evidence and is deliberately not offered as identity
// evidence: an empty database proves nothing about WHICH database it is. That
// proof belongs to the caller.
//
// It does NOT go through cli.ts's `openStore`, which also imports the legacy
// intent journal from `~/.isomux-control-plane/intents`: a bootstrap that
// imported an operator box's local intent files would put rows a customer
// database has no business holding into the branch it is preparing.

import pg from "pg";
import { DATABASE_IDENTITY_KEY, DATABASE_IDENTITY_SHAPE } from "./boot.ts";
import {
  GOVERNED_SETTINGS,
  PRODUCT_TABLES,
  FIRST_PAID_CHECKOUTS_DDL,
  Store,
  WELCOME_MAILS_DDL,
  redactConnectionDetails,
} from "./store.ts";
import { INCIDENTS_DDL } from "./incidents-ddl.ts";
import { ENTERPRISE_DDL } from "./enterprise-ddl.ts";
import { MAIL_RELAY_DDL } from "./mail-relay-ddl.ts";
import { APP_ACCESS_DDL } from "./app-access-ddl.ts";
import { SIGNUP_GATE_DDL } from "./signup-gate-ddl.ts";
import { SUBSCRIPTION_PLAN_PRICE_DDL } from "./subscription-plan-price-ddl.ts";
import type { SqlArgs } from "./store.ts";
import {
  ALL_VERBS,
  type EffectiveRow,
  type MatrixRow,
  type MatrixVerdict,
  type RoleIdentity,
  boundsAreExact,
  effectivePrivilegeSql,
  judgeEffective,
  judgeMatrix,
  matrixSql,
  ownerConfigIsAcceptable,
  schemaPrivilegeSql,
  sequencePrivilegeSql,
  residueIsInert,
  roleIdentitySql,
  governedRoleCount,
  readRolePosture,
} from "./roles-readback.ts";
import type { RolePosture } from "./roles-audited.ts";
import {
  grantMatrixStatements,
  rolePostureStatements,
  runtimeRoles,
  validateRuntimeRoster,
} from "./roles.ts";

/**
 * Every table SCHEMA creates. The list is the check: a table missing from the
 * catalog is a schema that did not come up, whatever the open reported.
 *
 * ONE ROSTER, DEFINED WHERE THE TABLES ARE. It used to be a second copy here,
 * which meant the open-time check and this evidence could disagree about what a
 * complete database is - and a roster that can drift is a roster that will. The
 * name stays because a dozen callers use it.
 */
export const EXPECTED_TABLES = PRODUCT_TABLES;

/**
 * The tables a bootstrap EXPECTS to have rows, because the open writes them.
 *
 * `sequences` carries the audit seed, `schema_meta` the schema's own
 * bookkeeping, `incident_keys` its one empty key row and `signup_gate` its one
 * row that says sign-ups are open. None is user data,
 * and counting them as such would make zero-user-data false on every correct
 * bootstrap - which is the quietest way to make a boolean stop meaning
 * anything.
 */
const SEEDED = new Set([
  "sequences",
  "schema_meta",
  "incident_keys",
  "signup_gate",
]);

export type BootstrapResult = {
  schemaReady: boolean;
  zeroUserData: boolean;
  /** Both runtime roles carry their exact budget and exactly the governed
   * pair. A bootstrap that leaves either wrong is not a success. */
  governanceExact: boolean;
  missing: string[];
  counts: [string, number][];
  /** What the posture step did on the way in: how many statements it ran, and
   * how many roles the catalog then shows as governed (a limit AND bounds). */
  governance: { statements: number; roles: number };
};

/**
 * Run a list of statements as ONE transaction, or leave nothing behind.
 *
 * The reason is measured rather than theoretical: an earlier version sent each
 * statement as its own autocommit, a mid-list refusal (the owner's connection
 * limit, which this provider does not allow) left the runtime roles created and
 * the owner ungoverned, and the operator was left to work out which half had
 * landed. Production cannot be told that story. Postgres makes CREATE ROLE,
 * ALTER ROLE and GRANT transactional, so a coherent phase is one transaction
 * and a failure is a no-op.
 */
async function inTransaction(
  pool: pg.Pool,
  dsn: string,
  statements: readonly string[],
): Promise<number> {
  const client = await pool.connect().catch((err: unknown) => {
    throw redactConnectionDetails(err, dsn);
  });
  try {
    await client.query("begin");
    for (const statement of statements) await client.query(statement);
    await client.query("commit");
    return statements.length;
  } catch (err) {
    // The rollback's own failure must not replace the error that caused it.
    await client.query("rollback").catch(() => {});
    throw redactConnectionDetails(err, dsn);
  } finally {
    client.release();
  }
}

/** How an owner migration runs. Each one is a fresh session, so a setting here
 * applies to that migration only. */
export interface MigrationOptions {
  /** Fail a statement that waits longer than this for a lock, instead of
   * queueing it, and every query after it, behind an open transaction. */
  lockTimeoutMs?: number;
}

async function openPool(
  dsn: string,
  options: MigrationOptions = {},
): Promise<pg.Pool> {
  const pool = new pg.Pool({
    connectionString: dsn,
    connectionTimeoutMillis: 30_000,
    ...(options.lockTimeoutMs === undefined
      ? {}
      : { lock_timeout: options.lockTimeoutMs }),
  });
  pool.on("error", () => {});
  return pool;
}

/** Owner-role migration for the deployed database. Runtime roles cannot DDL. */
export async function migrateCustomerSshKeyColumns(
  dsn: string,
  options: MigrationOptions = {},
): Promise<void> {
  const pool = await openPool(dsn, options);
  try {
    await inTransaction(pool, dsn, [
      "alter table instances add column if not exists customer_ssh_key text",
      "alter table instances add column if not exists customer_ssh_key_fingerprint text",
      "alter table instances add column if not exists ssh_login_user text",
    ]);
  } finally {
    await pool.end().catch(() => {});
  }
}

/** Owner-role migration for per-office certificate-contact scheduling. */
export async function migrateCertificateContactColumns(
  dsn: string,
  options: MigrationOptions = {},
): Promise<void> {
  const pool = await openPool(dsn, options);
  try {
    await inTransaction(pool, dsn, [
      "alter table if exists instances add column if not exists certificate_contact_next_check_at bigint",
      "alter table if exists instances add column if not exists certificate_contact_claim_until bigint",
      "alter table if exists instances add column if not exists certificate_contact_claim_holder text",
      "alter table if exists instances add column if not exists certificate_contact_version integer",
    ]);
  } finally {
    await pool.end().catch(() => {});
  }
}

/** Owner-role migration for the welcome series table (welcome_mails). */
export async function migrateWelcomeMailsTable(
  dsn: string,
  options: MigrationOptions = {},
): Promise<void> {
  const pool = await openPool(dsn, options);
  try {
    await inTransaction(pool, dsn, [WELCOME_MAILS_DDL]);
  } finally {
    await pool.end().catch(() => {});
  }
}

/** Owner-role migration for the signup source: its columns on
 * name_reservations and the first_paid_checkouts table. */
export async function migrateSignupAttribution(
  dsn: string,
  options: MigrationOptions = {},
): Promise<void> {
  const pool = await openPool(dsn, options);
  try {
    await inTransaction(pool, dsn, [
      "alter table if exists name_reservations add column if not exists utm_source text",
      "alter table if exists name_reservations add column if not exists utm_campaign text",
      "alter table if exists name_reservations add column if not exists referrer_host text",
      "alter table if exists name_reservations add column if not exists landing_path text",
      FIRST_PAID_CHECKOUTS_DDL,
    ]);
  } finally {
    await pool.end().catch(() => {});
  }
}

/** Owner-role migration for the per-account session epoch (signup.ts
 * sessionEpoch). */
export async function migrateSessionEpochColumn(
  dsn: string,
  options: MigrationOptions = {},
): Promise<void> {
  const pool = await openPool(dsn, options);
  try {
    await inTransaction(pool, dsn, [
      "alter table if exists accounts add column if not exists session_epoch integer not null default 0",
    ]);
  } finally {
    await pool.end().catch(() => {});
  }
}

/** Owner-role migration for the mark a Google removal leaves (signup.ts
 * removeGoogleSignIn). */
export async function migrateRemovedGoogleColumn(
  dsn: string,
  options: MigrationOptions = {},
): Promise<void> {
  const pool = await openPool(dsn, options);
  try {
    await inTransaction(pool, dsn, [
      "alter table if exists accounts add column if not exists removed_google_subject_hash text",
    ]);
  } finally {
    await pool.end().catch(() => {});
  }
}

/** Owner-role migration for the currency a subscription pays in
 * (subscriptions.currency, task 8d87eb96). */
export async function migrateSubscriptionCurrencyColumn(
  dsn: string,
  options: MigrationOptions = {},
): Promise<void> {
  const pool = await openPool(dsn, options);
  try {
    await inTransaction(pool, dsn, [
      "alter table if exists subscriptions add column if not exists currency text",
    ]);
  } finally {
    await pool.end().catch(() => {});
  }
}

/** Owner-role migration for the price-against-plan check's subscriptions
 * columns (task 644649b3). The same text SCHEMA runs. */
export async function migrateSubscriptionItemPriceColumns(
  dsn: string,
  options: MigrationOptions = {},
): Promise<void> {
  const pool = await openPool(dsn, options);
  try {
    await inTransaction(pool, dsn, [SUBSCRIPTION_PLAN_PRICE_DDL]);
  } finally {
    await pool.end().catch(() => {});
  }
}

/** Owner-role migration for durable ordinary-signup Checkout recovery. */
export async function migratePendingCheckoutColumns(
  dsn: string,
  options: MigrationOptions = {},
): Promise<void> {
  const pool = await openPool(dsn, options);
  try {
    await inTransaction(pool, dsn, [
      "alter table if exists name_reservations add column if not exists checkout_session_id text",
      "alter table if exists name_reservations add column if not exists checkout_generation integer",
      "alter table if exists name_reservations add column if not exists checkout_expires_at bigint",
      "alter table if exists name_reservations add column if not exists checkout_state text " +
        "check (checkout_state in ('opening', 'pending', 'reconciled', 'expired'))",
      "alter table if exists name_reservations add column if not exists checkout_next_check_at bigint",
    ]);
  } finally {
    await pool.end().catch(() => {});
  }
}

/** Lift the legacy one-office constraint without changing any reservation row. */
export async function migrateMultiOfficeReservations(
  dsn: string,
  options: MigrationOptions = {},
): Promise<void> {
  const pool = await openPool(dsn, options);
  const client = await pool.connect().catch((err: unknown) => {
    throw redactConnectionDetails(err, dsn);
  });
  try {
    await client.query("begin");
    const table = await client.query<{ present: number }>(
      "select 1 as present from pg_class rel " +
        "join pg_namespace ns on ns.oid = rel.relnamespace " +
        "where ns.nspname = current_schema() " +
        "and rel.relname = 'name_reservations' and rel.relkind in ('r', 'p')",
    );
    if (!table.rows[0]?.present) {
      await client.query("commit");
      return;
    }
    const constraints = await client.query<{ name: string }>(
      "select con.conname as name from pg_constraint con " +
        "join pg_class rel on rel.oid = con.conrelid " +
        "join pg_namespace ns on ns.oid = rel.relnamespace " +
        "join pg_attribute attr on attr.attrelid = rel.oid " +
        "  and attr.attnum = con.conkey[1] " +
        "where ns.nspname = current_schema() " +
        "and rel.relname = 'name_reservations' and con.contype = 'u' " +
        "and cardinality(con.conkey) = 1 and attr.attname = 'account_id'",
    );
    if (constraints.rows.length > 1) {
      throw new Error(
        "more than one account-only name reservation constraint prevents migration",
      );
    }
    const constraint = constraints.rows[0]?.name;
    if (constraint) {
      const quoted = `"${constraint.replaceAll('"', '""')}"`;
      await client.query(
        `alter table name_reservations drop constraint ${quoted}`,
      );
    }
    await client.query(
      "create index if not exists name_reservations_account_id " +
        "on name_reservations (account_id)",
    );
    await client.query("commit");
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw redactConnectionDetails(err, dsn);
  } finally {
    client.release();
    await pool.end().catch(() => {});
  }
}

export const CANCELLATION_POLICY_CUTOVER_KEY =
  "hosted_cancellation_policy_cutover_ms";

/** Owner-role migration for cancellation policy and provider-ID ownership. */
export async function migrateHostedCancellationPolicy(
  dsn: string,
  {
    cutover = Date.now(),
    ...options
  }: MigrationOptions & { cutover?: number } = {},
): Promise<void> {
  const pool = await openPool(dsn, options);
  const client = await pool.connect().catch((err: unknown) => {
    throw redactConnectionDetails(err, dsn);
  });
  try {
    await client.query("begin");
    const tables = await client.query<{ subscriptions: string | null }>(
      "select to_regclass('subscriptions')::text as subscriptions",
    );
    if (!tables.rows[0]?.subscriptions) {
      await client.query("commit");
      return;
    }
    await client.query(
      "alter table subscriptions add column if not exists cancellation_policy " +
        "text not null default 'launch' check (cancellation_policy in ('legacy', 'launch'))",
    );
    const prior = await client.query<{ value: string }>(
      "select value from schema_meta where key = $1",
      [CANCELLATION_POLICY_CUTOVER_KEY],
    );
    if (prior.rowCount === 0) {
      await client.query(
        "update subscriptions set cancellation_policy = 'legacy' " +
          "where cancel_at_period_end = 1 or ended_at is not null",
      );
      await client.query(
        "insert into schema_meta (key, value) values ($1, $2)",
        [CANCELLATION_POLICY_CUTOVER_KEY, String(cutover)],
      );
    }
    const duplicates = await client.query<{
      provider_id: string;
      asset_ids: string;
    }>(
      "select provider_id, string_agg(id, ',' order by id) as asset_ids " +
        "from provider_assets where provider_id is not null group by provider_id " +
        "having count(*) > 1 order by provider_id",
    );
    if (duplicates.rows.length > 0) {
      const detail = duplicates.rows
        .map((row) => `${row.provider_id}: ${row.asset_ids}`)
        .join("; ");
      throw new Error(`duplicate provider assets prevent migration: ${detail}`);
    }
    await client.query(
      "create unique index if not exists provider_assets_provider_id_unique " +
        "on provider_assets (provider_id) where provider_id is not null",
    );
    await client.query("commit");
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw redactConnectionDetails(err, dsn);
  } finally {
    client.release();
    await pool.end().catch(() => {});
  }
}

/** Owner-role migration for the critical-issue status pages (incidents.ts):
 * four new tables and the empty write-key row. */
export async function migrateIncidentTables(
  dsn: string,
  options: MigrationOptions = {},
): Promise<void> {
  const pool = await openPool(dsn, options);
  try {
    await inTransaction(pool, dsn, [INCIDENTS_DDL]);
  } finally {
    await pool.end().catch(() => {});
  }
}

/** Owner-role migration for the enterprise accounts (enterprise.ts): the
 * tables, and one 0 -> N seat change at created_at for each account that has
 * none. An account whose N changed before the history existed gets its current
 * N as its first N. */
export async function migrateEnterpriseTables(
  dsn: string,
  options: MigrationOptions = {},
): Promise<void> {
  const pool = await openPool(dsn, options);
  try {
    await inTransaction(pool, dsn, [
      ENTERPRISE_DDL,
      "insert into enterprise_seat_changes (id, enterprise_id, at, from_seats, to_seats) " +
        "select 'backfill-' || a.id, a.id, a.created_at, 0, a.seats " +
        "from enterprise_accounts a where not exists " +
        "(select 1 from enterprise_seat_changes c where c.enterprise_id = a.id)",
    ]);
  } finally {
    await pool.end().catch(() => {});
  }
}

/** Owner-role migration for Hosted Isomux's mail relay (mail-relay.ts, task
 * 3be8a01f part 6): its two tables. */
export async function migrateMailRelayTables(
  dsn: string,
  options: MigrationOptions = {},
): Promise<void> {
  const pool = await openPool(dsn, options);
  try {
    await inTransaction(pool, dsn, [MAIL_RELAY_DDL]);
  } finally {
    await pool.end().catch(() => {});
  }
}

/** Owner-role migration for app access (app-access.ts, task 9889a8f9): the
 * OAuth grants, codes and tokens of the Isomux Cloud MCP. */
export async function migrateAppAccessTables(
  dsn: string,
  options: MigrationOptions = {},
): Promise<void> {
  const pool = await openPool(dsn, options);
  try {
    await inTransaction(pool, dsn, [APP_ACCESS_DDL]);
  } finally {
    await pool.end().catch(() => {});
  }
}

/** Owner-role migration for the sign-up stop (signup-gate.ts, task 272f3cd3):
 * its table and its one row. */
export async function migrateSignupGateTable(
  dsn: string,
  options: MigrationOptions = {},
): Promise<void> {
  const pool = await openPool(dsn, options);
  try {
    await inTransaction(pool, dsn, [SIGNUP_GATE_DDL]);
  } finally {
    await pool.end().catch(() => {});
  }
}

/**
 * Every owner-role migration, as its CLI command, in the order it shipped and
 * the order `migrate-all` runs them. deploy.sh runs `migrate-all` with the new
 * image on every redeploy, while the previous release still serves, so each
 * migration must be idempotent and must leave a schema the previous release
 * still reads and writes (control-plane README, "Deploying from main").
 */
export const OWNER_MIGRATIONS: readonly {
  command: `migrate-${string}`;
  run: (dsn: string, options?: MigrationOptions) => Promise<void>;
  /** What the command reports, before ": ready". */
  ready: string;
}[] = [
  {
    command: "migrate-customer-ssh-key",
    run: migrateCustomerSshKeyColumns,
    ready: "customer SSH key columns",
  },
  {
    command: "migrate-hosted-cancellation",
    run: migrateHostedCancellationPolicy,
    ready: "hosted cancellation policy schema",
  },
  {
    command: "migrate-multi-office",
    run: migrateMultiOfficeReservations,
    ready: "multi-office reservation schema",
  },
  {
    command: "migrate-pending-checkouts",
    run: migratePendingCheckoutColumns,
    ready: "pending Checkout recovery schema",
  },
  {
    command: "migrate-certificate-contact",
    run: migrateCertificateContactColumns,
    ready: "certificate-contact schedule columns",
  },
  {
    command: "migrate-welcome-mails",
    run: migrateWelcomeMailsTable,
    ready: "welcome series table",
  },
  {
    command: "migrate-session-epoch",
    run: migrateSessionEpochColumn,
    ready: "session epoch column",
  },
  {
    command: "migrate-removed-google",
    run: migrateRemovedGoogleColumn,
    ready: "removed Google sign-in column",
  },
  {
    command: "migrate-signup-attribution",
    run: migrateSignupAttribution,
    ready: "signup source schema",
  },
  {
    command: "migrate-incidents",
    run: migrateIncidentTables,
    ready: "critical-issue status tables",
  },
  {
    command: "migrate-subscription-currency",
    run: migrateSubscriptionCurrencyColumn,
    ready: "subscription currency column",
  },
  {
    command: "migrate-subscription-item-price",
    run: migrateSubscriptionItemPriceColumns,
    ready: "subscription item price columns",
  },
  {
    command: "migrate-enterprise",
    run: migrateEnterpriseTables,
    ready: "enterprise account tables",
  },
  {
    command: "migrate-mail-relay",
    run: migrateMailRelayTables,
    ready: "mail relay tables",
  },
  {
    command: "migrate-app-access",
    run: migrateAppAccessTables,
    ready: "app access tables",
  },
  {
    command: "migrate-signup-gate",
    run: migrateSignupGateTable,
    ready: "sign-up stop table",
  },
];

/**
 * Write the database identity that `boot.ts` proves at startup.
 *
 * OWNER ONLY, and checked here rather than left to the grants: a role that
 * was granted a write on `schema_meta` is still not the owner, and its write
 * would make the identity something a runtime could forge. The session must
 * hold the privileges of the table's owner. Replacing an existing value is
 * allowed on purpose - a restored copy carries its source's row, and the target must get
 * its own before any runtime is pointed at it. The value is never printed;
 * the answer says only what happened to the row.
 */
export class IdentityWriteRefused extends Error {}

export async function writeDatabaseIdentity(
  dsn: string,
  value: string,
): Promise<"written" | "replaced" | "unchanged"> {
  if (!DATABASE_IDENTITY_SHAPE.test(value)) {
    throw new IdentityWriteRefused(
      "the database identity is not a valid identity value",
    );
  }
  const pool = await openPool(dsn);
  const client = await pool.connect().catch((err: unknown) => {
    throw redactConnectionDetails(err, dsn);
  });
  try {
    await client.query("begin");
    const table = await client.query<{ owner: boolean | null }>(
      "select (select pg_has_role(current_user, c.relowner, 'USAGE') " +
        "from pg_class c where c.oid = to_regclass('schema_meta')) as owner",
    );
    const owner = table.rows[0]?.owner ?? null;
    if (owner === null) {
      throw new IdentityWriteRefused(
        "this database has no schema yet; run bootstrap before writing its identity",
      );
    }
    if (!owner) {
      throw new IdentityWriteRefused(
        "only the database owner writes the database identity, and this " +
          "session's role is not the owner of schema_meta",
      );
    }
    const prior = await client.query<{ value: string }>(
      "select value from schema_meta where key = $1 for update",
      [DATABASE_IDENTITY_KEY],
    );
    let outcome: "written" | "replaced" | "unchanged";
    if (prior.rowCount === 0) {
      await client.query(
        "insert into schema_meta (key, value) values ($1, $2)",
        [DATABASE_IDENTITY_KEY, value],
      );
      outcome = "written";
    } else if (prior.rows[0].value === value) {
      outcome = "unchanged";
    } else {
      await client.query("update schema_meta set value = $2 where key = $1", [
        DATABASE_IDENTITY_KEY,
        value,
      ]);
      outcome = "replaced";
    }
    await client.query("commit");
    return outcome;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    // Our own refusals carry no connection detail and keep their sentence.
    if (err instanceof IdentityWriteRefused) throw err;
    throw redactConnectionDetails(err, dsn);
  } finally {
    client.release();
    await pool.end().catch(() => {});
  }
}

/** The owner's name and its current role configuration, read before anything
 * is written. */
async function ownerState(
  pool: pg.Pool,
  dsn: string,
): Promise<{ owner: string; config: string[] }> {
  try {
    const row = await pool.query<{ owner: string; config: string[] | null }>(
      "select current_user as owner, rolconfig as config from pg_roles " +
        "where rolname = current_user",
    );
    return {
      owner: row.rows[0]?.owner ?? "",
      config: row.rows[0]?.config ?? [],
    };
  } catch (err) {
    throw redactConnectionDetails(err, dsn);
  }
}

/**
 * Refuse before mutating if a role name is not ours to take.
 *
 * `cp_web` and `cp_provisioner` are CLUSTER-GLOBAL in production, so a role
 * that is already there might be a previous run's inert residue or might be
 * somebody else's live identity - and `create if absent` followed by
 * `reset all` cannot tell the difference.
 *
 * It is not repaired here. A live same-named role is a state somebody has to
 * look at, and quietly overwriting it is how a posture change becomes an
 * incident.
 */
async function preflight(
  pool: pg.Pool,
  dsn: string,
  roster: readonly RolePosture[] = runtimeRoles(),
): Promise<void> {
  let identities: RoleIdentity[];
  try {
    identities = (
      await pool.query<RoleIdentity>(roleIdentitySql(), [
        roster.map((entry) => entry.role),
      ])
    ).rows;
  } catch (err) {
    throw redactConnectionDetails(err, dsn);
  }
  for (const identity of identities) {
    if (!residueIsInert(identity)) {
      throw new Error(
        "refusing to govern: a role with one of this build's names already " +
          "exists and is not an inert residue of a previous run - it can log " +
          "in, belongs to a role, has a member OTHER than the owner that " +
          "created it, owns an object, or has a live session. The owner's own " +
          "membership is not one of these: a non-superuser creator is granted " +
          "it by Postgres itself. These names are cluster-global, so taking " +
          "one over could adopt another system's identity. Resolve it by hand " +
          "first.",
      );
    }
  }
}

/**
 * PHASE ONE: create and govern the roles. Safe on an EMPTY database.
 *
 * It names no table, so it runs before a schema exists - which is the ordering
 * a fresh bootstrap needs, because a grant on a table that has not been created
 * is a refusal and not a warning.
 *
 * It REFUSES BEFORE MUTATING if the owner's configuration carries anything we
 * did not put there: converging the owner's settings would erase a provider or
 * operator default silently, and a posture that quietly deletes somebody else's
 * configuration is not one to run against production.
 */
export async function applyRolePosture(
  dsn: string,
  roster: readonly RolePosture[] = runtimeRoles(),
): Promise<number> {
  const pool = await openPool(dsn);
  try {
    await preflight(pool, dsn, roster);
    const { owner, config } = await ownerState(pool, dsn);
    if (!ownerConfigIsAcceptable(config, GOVERNED_SETTINGS)) {
      throw new Error(
        "refusing to govern: the owner role already carries configuration this " +
          "build did not put there, and converging it would erase settings " +
          "nobody here can account for. Resolve the role's configuration by " +
          "hand first.",
      );
    }
    // AWAITED, not returned bare: the `finally` below closes the pool, and a
    // bare `return` of a promise runs that finally before the transaction has
    // settled - which destroys the pool underneath the statements and shows up
    // as a connection timeout with no failing statement to point at.
    return await inTransaction(
      pool,
      dsn,
      rolePostureStatements({
        ownerRole: owner,
        bounds: GOVERNED_SETTINGS,
        roster,
      }),
    );
  } finally {
    await pool.end().catch(() => {});
  }
}

/** PHASE TWO: the exact table matrix. Needs the schema to exist. */
export async function applyGrantMatrix(
  dsn: string,
  roster: readonly RolePosture[] = runtimeRoles(),
): Promise<number> {
  const pool = await openPool(dsn);
  try {
    const { owner } = await ownerState(pool, dsn);
    validateRuntimeRoster(roster, owner);
    return await inTransaction(pool, dsn, grantMatrixStatements(roster));
  } finally {
    await pool.end().catch(() => {});
  }
}

/**
 * CONVERGE THE RUNTIME GRANTS OF A DEPLOYED DATABASE TO THIS BUILD'S MATRIX, in
 * one transaction. deploy.sh runs it on every redeploy, after the owner
 * migrations, through `cli.ts regovern`.
 *
 * IT IS NOT `bootstrapDatabase`. That one is written for a database this
 * build has not governed yet: it requires the owner to carry NOTHING, and a
 * deployed owner carries the governed pair, while its runtime roles can log in.
 *
 * ANY BEFORE-MATRIX IS ACCEPTED, and the destination is exact. Two matrix
 * changes between deploys, a reverted change, a deploy of an older commit and a
 * restored older dump all leave a known matrix that is not this build's, and
 * each one converges. A privilege granted by hand and not in the matrix is
 * revoked, and the result names it.
 *
 * EVERY STRUCTURAL PRECONDITION IS READ BEFORE ANY STATEMENT: the deployed
 * identities (no membership, no ownership, a readable backend count), their
 * budgets and bounds exact, the owner carrying exactly the governed pair,
 * PUBLIC holding nothing, and no privilege outside the table matrix. A drift
 * there refuses, because the matrix cannot describe it. The read-back
 * afterwards is DIRECT and EFFECTIVE, so what the caller reports is what the
 * engine says a role can do rather than what this function asked for.
 */
export interface ConvergeFacts {
  statements: number;
  /** Per role, the two read-backs after the transaction. */
  direct: [string, MatrixVerdict][];
  effective: [string, MatrixVerdict][];
  /** Per role: USAGE on the schema and NOT create. */
  schemaUsageOnly: [string, boolean][];
  /** Effective USAGE, SELECT or UPDATE on any sequence, over both roles. Zero
   * is the only acceptable answer; the schema has no sequences at all. */
  sequencePrivilegesHeld: number;
  /** Per role, after the transaction. A membership hands somebody everything
   * the matrix just granted, so acceptance says it rather than assuming it. */
  noMemberships: [string, boolean][];
  /** Per role, the login state is identical before and after the transaction. */
  loginUnchanged: [string, boolean][];
  exact: boolean;
}

/**
 * IS THE WHOLE POSTURE EXACT? Separated from the run that reads it, so the
 * verdict is a function a test can drive rather than a boolean assembled inside
 * a database call.
 *
 * The separation is the point: a run can only be observed in the states a
 * database can be put into, and "the transaction granted CREATE on the schema"
 * is not one of them - which would leave the FOLD, the step that decides
 * whether a fact counts, untested while every fact around it was checked. Every
 * field below has to be able to fail the verdict on its own.
 */
export function convergeIsExact(facts: {
  direct: readonly [string, MatrixVerdict][];
  effective: readonly [string, MatrixVerdict][];
  schemaUsageOnly: readonly [string, boolean][];
  sequencePrivilegesHeld: number;
  noMemberships: readonly [string, boolean][];
  loginUnchanged: readonly [string, boolean][];
}): boolean {
  return (
    [...facts.direct, ...facts.effective].every(([, v]) => v.exact) &&
    facts.schemaUsageOnly.every(([, ok]) => ok) &&
    facts.sequencePrivilegesHeld === 0 &&
    facts.noMemberships.every(([, ok]) => ok) &&
    facts.loginUnchanged.every(([, ok]) => ok)
  );
}

/**
 * Refuse to converge the grants unless the runtime identities are still the
 * identities this build governs.
 *
 * This differs from the fresh-govern preflight in exactly two facts. A deployed
 * role can log in, and it can have live backends. Neither makes a grant change
 * unsafe: PostgreSQL applies the committed ACL to an existing session's next
 * statement. Every other identity fact stays strict, because a membership or
 * ownership edge would let this transaction change a boundary outside the
 * matrix it reads.
 */
async function convergePreflight(
  pool: pg.Pool,
  dsn: string,
  roster: readonly RolePosture[],
): Promise<void> {
  let identities: RoleIdentity[];
  try {
    identities = (
      await pool.query<RoleIdentity>(roleIdentitySql(), [
        roster.map((entry) => entry.role),
      ])
    ).rows;
  } catch (err) {
    throw redactConnectionDetails(err, dsn);
  }
  if (identities.length !== roster.length) {
    throw new Error(
      "refusing to converge the matrix: a runtime role is missing from the " +
        "deployed posture",
    );
  }
  for (const identity of identities) {
    const zeroCounts = [
      identity.belongs_to,
      identity.members_other_than_owner,
      identity.owns_anything,
      identity.owns_databases,
      identity.owns_schemas,
      identity.owns_relations,
      identity.owns_routines,
      identity.owns_types,
    ];
    if (
      zeroCounts.some((count) => !Number.isInteger(count) || count !== 0) ||
      !Number.isInteger(identity.backends) ||
      identity.backends < 0
    ) {
      throw new Error(
        "refusing to converge the matrix: a runtime role is not exactly the " +
          "deployed identity this posture was approved for - it belongs to " +
          "another role, has a member other than its owner, owns an object, " +
          "or its live backend count is unreadable",
      );
    }
  }

  let held: number;
  try {
    const rows = await pool.query<EffectiveRow>(effectivePrivilegeSql(), [
      ["public"],
      [...EXPECTED_TABLES],
      [...ALL_VERBS],
    ]);
    held = rows.rows.filter((row) => row.allowed).length;
  } catch (err) {
    throw redactConnectionDetails(err, dsn);
  }
  if (held > 0) {
    throw new Error(
      "refusing to converge the matrix: PUBLIC holds privileges on this " +
        "build's tables, so every role would have them whatever the matrix " +
        "grants. This build does not edit the public ACL - resolve it by hand " +
        "first.",
    );
  }
}

/**
 * The posture that is NOT a table grant, read from the engine.
 *
 * A matrix read alone cannot see it, and it is exactly the class G2's evidence
 * checked: a role with CREATE on the schema can make itself a table the matrix
 * has never heard of, and a sequence privilege is a write the table sweep does
 * not cover. So it is proved BEFORE the change as a precondition and AFTER it
 * as acceptance - the second is not implied by the first, because a transaction
 * that touched more than it meant to is the thing acceptance exists to catch.
 */
async function readNonTablePosture(
  ask: <T extends pg.QueryResultRow>(
    sql: string,
    args?: unknown[],
  ) => Promise<T[]>,
  roles: readonly string[],
): Promise<{
  schemaUsageOnly: [string, boolean][];
  sequencePrivilegesHeld: number;
}> {
  const schemaRows = await ask<{
    role: string;
    usage: boolean;
    create: boolean;
  }>(schemaPrivilegeSql(), [roles]);
  const schemaUsageOnly: [string, boolean][] = roles.map((role) => {
    const row = schemaRows.find((r) => r.role === role);
    return [role, row?.usage === true && row.create === false];
  });
  const held = await ask<{ held: number }>(sequencePrivilegeSql(), [roles]);
  return {
    schemaUsageOnly,
    sequencePrivilegesHeld: Number(held[0]?.held ?? -1),
  };
}

export type ConvergeResult = ConvergeFacts & {
  /** False when the catalog already held exactly the matrix: nothing written. */
  moved: boolean;
  /** What the transaction added and removed, as `role table verb`, or
   * `role table update(column)` for a column grant. Read from the catalog
   * before and after, not from the statements. */
  granted: string[];
  revoked: string[];
};

/** One direct privilege as the diff names it. */
function diffKey(row: MatrixRow): string {
  const verb = row.verb.toLowerCase();
  return row.column
    ? `${row.role} ${row.table} ${verb}(${row.column})`
    : `${row.role} ${row.table} ${verb}`;
}

/**
 * Production converges to the literal roster. Tests pass one with
 * collision-free names: the names are cluster-global, so a suite that governs
 * `cp_web` collides with every other process on the same cluster.
 */
export async function convergeMatrix(
  dsn: string,
  roster: readonly RolePosture[] = runtimeRoles(),
): Promise<ConvergeResult> {
  const pool = await openPool(dsn);
  const ask = async <T extends pg.QueryResultRow>(
    sql: string,
    args: unknown[] = [],
  ): Promise<T[]> => {
    try {
      return (await pool.query<T>(sql, args)).rows;
    } catch (err) {
      throw redactConnectionDetails(err, dsn);
    }
  };
  try {
    const { owner, config } = await ownerState(pool, dsn);
    validateRuntimeRoster(roster, owner);
    // The deployed identities retain every governed membership and ownership
    // boundary, and PUBLIC holds nothing on this build's tables. LOGIN and live
    // backends are expected here; this step preserves rather than owns them.
    await convergePreflight(pool, dsn, roster);
    if (!boundsAreExact(config, GOVERNED_SETTINGS)) {
      throw new Error(
        "refusing to converge the matrix: the owner role does not already " +
          "carry exactly the governed bounds. A governed database is the only " +
          "thing this step knows how to change, and a database in any other " +
          "state is a governance run rather than an incremental one.",
      );
    }
    const posture = await readRolePosture(
      (sql, args) => ask(sql, args),
      GOVERNED_SETTINGS,
      owner,
      roster,
    );
    for (const { role, budget } of roster) {
      const facts = posture.get(role);
      if (
        !facts?.present ||
        facts.connectionLimit !== budget ||
        !facts.boundsExact ||
        facts.memberships !== 0
      ) {
        throw new Error(
          "refusing to converge the matrix: a runtime role is not exactly the " +
            "role this posture was approved for - its budget, its bounds, its " +
            "memberships have moved. Changing what it may " +
            "touch while what it IS has drifted is not an incremental step.",
        );
      }
    }
    const roleNames = roster.map((r) => r.role);
    const nonTableBefore = await readNonTablePosture(ask, roleNames);
    if (
      !nonTableBefore.schemaUsageOnly.every(([, ok]) => ok) ||
      nonTableBefore.sequencePrivilegesHeld !== 0
    ) {
      throw new Error(
        "refusing to converge the matrix: a runtime role holds something " +
          "outside the table matrix - CREATE on the schema, or a sequence " +
          "privilege. A role that can create a table can make one this matrix " +
          "has never heard of, so changing what it may touch while that is " +
          "true would be a boundary stated about the wrong thing.",
      );
    }

    // DIRECT AND EFFECTIVE, both, and read only to decide and to report: any
    // before-matrix is a state this step can converge from. Exact on both
    // means there is nothing to write, and nothing is written - a re-grant of
    // the same matrix would still rewrite every ACL row.
    const before = await ask<MatrixRow>(matrixSql(), [roleNames]);
    const beforeEffective = await ask<EffectiveRow>(effectivePrivilegeSql(), [
      roleNames,
      [...EXPECTED_TABLES],
      [...ALL_VERBS],
    ]);
    const alreadyExact = roster.every(
      ({ role, grants }) =>
        judgeMatrix(before, role, grants).exact &&
        judgeEffective(beforeEffective, role, grants).exact,
    );
    const statements = alreadyExact
      ? 0
      : await inTransaction(pool, dsn, grantMatrixStatements(roster));

    const after = await ask<MatrixRow>(matrixSql(), [roleNames]);
    const effectiveRows = await ask<EffectiveRow>(effectivePrivilegeSql(), [
      roleNames,
      [...EXPECTED_TABLES],
      [...ALL_VERBS],
    ]);
    const direct: [string, MatrixVerdict][] = [];
    const effective: [string, MatrixVerdict][] = [];
    for (const { role, grants } of roster) {
      direct.push([role, judgeMatrix(after, role, grants)]);
      effective.push([role, judgeEffective(effectiveRows, role, grants)]);
    }
    const beforeKeys = new Set(before.map(diffKey));
    const afterKeys = new Set(after.map(diffKey));
    const granted = [...afterKeys].filter((k) => !beforeKeys.has(k)).sort();
    const revoked = [...beforeKeys].filter((k) => !afterKeys.has(k)).sort();
    // THE WHOLE POSTURE AFTER, not the half this transaction meant to move.
    // Acceptance that only re-reads what was written cannot see a transaction
    // that did more than it intended.
    const nonTableAfter = await readNonTablePosture(ask, roleNames);
    const afterPosture = await readRolePosture(
      (sql, args) => ask(sql, args),
      GOVERNED_SETTINGS,
      owner,
      roster,
    );
    const noMemberships: [string, boolean][] = roleNames.map((role) => [
      role,
      afterPosture.get(role)?.memberships === 0,
    ]);
    const loginUnchanged: [string, boolean][] = roleNames.map((role) => [
      role,
      afterPosture.get(role)?.canLogin === posture.get(role)?.canLogin,
    ]);
    const facts = {
      direct,
      effective,
      schemaUsageOnly: nonTableAfter.schemaUsageOnly,
      sequencePrivilegesHeld: nonTableAfter.sequencePrivilegesHeld,
      noMemberships,
      loginUnchanged,
    };
    return {
      statements,
      ...facts,
      exact: convergeIsExact(facts),
      moved: !alreadyExact,
      granted,
      revoked,
    };
  } finally {
    await pool.end().catch(() => {});
  }
}

/**
 * Empty database to schema-ready, in the one order that works.
 *
 * ROLES, THEN OWNER MIGRATIONS, THEN SCHEMA, THEN GRANTS. The roles have to
 * exist before the schema
 * because on a managed engine `Store.open` refuses to open unless the
 * connecting role already carries the governed bounds; the grants have to come
 * after the schema because a grant names a table. On a fresh database the
 * pre-schema migration is a no-op and reruns after Store.open to record its
 * cutover. On an upgrade it repairs the old shape before Store.open applies the
 * fail-closed runtime gate.
 *
 * If the schema step fails, the roles created by phase one are left behind:
 * NOLOGIN, with no grants and no password, so they can reach nothing. That
 * residue is disclosed rather than cleaned up, because a rollback that dropped
 * roles a previous successful run had created would be worse than the residue.
 */
export async function bootstrapDatabase(
  dsn: string,
  roster: readonly RolePosture[] = runtimeRoles(),
): Promise<BootstrapResult> {
  const posture = await applyRolePosture(dsn, roster);
  // UPGRADES FIRST. Store.open asserts the current runtime schema, so an owner
  // migration placed after it can run only on databases that do not need it.
  // This also lets the migration name duplicate provider IDs before SCHEMA
  // attempts to create the unique index.
  await migrateHostedCancellationPolicy(dsn);
  await migrateMultiOfficeReservations(dsn);
  await migratePendingCheckoutColumns(dsn);
  await migrateCertificateContactColumns(dsn);
  await migrateWelcomeMailsTable(dsn);
  await migrateSessionEpochColumn(dsn);
  await migrateRemovedGoogleColumn(dsn);
  await migrateSubscriptionCurrencyColumn(dsn);
  await migrateSubscriptionItemPriceColumns(dsn);
  const store = await Store.open(dsn);
  try {
    // A fresh database had no tables for the pre-open migration to alter.
    // Store.open has created them now; this rerun records the immutable cutover.
    await migrateHostedCancellationPolicy(dsn);
    await migrateMultiOfficeReservations(dsn);
    await migratePendingCheckoutColumns(dsn);
    await migrateCertificateContactColumns(dsn);
    await migrateWelcomeMailsTable(dsn);
    await migrateSessionEpochColumn(dsn);
    await migrateRemovedGoogleColumn(dsn);
    await migrateSubscriptionCurrencyColumn(dsn);
    await migrateSubscriptionItemPriceColumns(dsn);
    // INSIDE the try, so a failing grant phase closes the store's pool on the
    // way out instead of leaking it. It used to sit above the try, which left a
    // pool open on every failed bootstrap.
    const granted = await applyGrantMatrix(dsn, roster);
    // COUNTED EXACTLY, not loosely. Counting roles that carry "some limit and
    // some configuration" would print `governed-roles: 2` for a role with the
    // wrong cap and a stale setting - and this report is acceptance evidence,
    // so a count that cannot distinguish those is not evidence of anything.
    // Each role has to carry ITS budget and exactly the governed pair.
    const owner = await store.sqlGet<{ owner: string }>(
      "select current_user as owner",
    );
    if (!owner?.owner) throw new Error("database owner role was not reported");
    const posture2 = await readRolePosture(
      (sql, args) => store.sqlAll(sql, args as SqlArgs),
      GOVERNED_SETTINGS,
      owner.owner,
      roster,
    );
    const exact = governedRoleCount(posture2, roster);
    const governance = { statements: posture + granted, roles: exact };
    const present = new Set(
      (
        await store.sqlAll<{ tablename: string }>(
          "select tablename from pg_tables where schemaname = current_schema()",
        )
      ).map((r) => r.tablename),
    );
    const missing = EXPECTED_TABLES.filter((t) => !present.has(t));
    const counts: [string, number][] = [];
    for (const table of EXPECTED_TABLES) {
      if (!present.has(table)) continue;
      const row = await store.sqlGet<{ c: number }>(
        `select count(*)::int as c from ${table}`,
      );
      counts.push([table, row?.c ?? 0]);
    }
    return {
      schemaReady: missing.length === 0,
      zeroUserData: counts.every(([t, c]) => c === 0 || SEEDED.has(t)),
      governanceExact: exact === roster.length,
      missing,
      counts,
      governance,
    };
  } finally {
    await store.close();
  }
}

/** The transcript half. Booleans first, then the evidence behind them. */
export function reportBootstrap(result: BootstrapResult): void {
  console.log(`governance-statements: ${result.governance.statements}`);
  console.log(`governed-roles-exact: ${result.governance.roles}`);
  console.log(`governance-exact: ${result.governanceExact}`);
  console.log(`schema-ready: ${result.schemaReady}`);
  console.log(`zero-user-data: ${result.zeroUserData}`);
  if (result.missing.length > 0) {
    console.log(`missing tables: ${result.missing.join(" ")}`);
  }
  for (const [table, count] of result.counts) {
    console.log(`  ${table}: ${count} rows`);
  }
}
