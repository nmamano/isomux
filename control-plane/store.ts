// The durable state behind the driver: instances, provider assets, typed
// operations, attention and the audit log.
//
// POSTGRES IS THE ENGINE, under both Bun and Node. The driver is `pg`, chosen
// because it is the one that runs on both: the deployed shape is a Next app
// under Node and a provisioner that may be either, and a Bun-only driver would
// put the store back where the port found it.
//
// The SQL stays constrained rather than idiomatic, for the same reason it was
// before - it is the part of this file that a second engine would have to
// agree with:
//
//   - times are BIGINT milliseconds since the epoch, never a date type. Bigint
//     because a ms epoch does not fit `integer`: the unported schema answers
//     22003 the moment one is bound. The driver is configured to hand int8
//     back as a JS number, which is safe because a ms epoch is far below
//     2^53;
//   - booleans are 0/1 integers;
//   - JSON travels as an already-serialised TEXT PARAMETER. No json() calls, no
//     jsonb, nothing another engine spells differently;
//   - no upserts, no rowid tricks, no identity columns. The audit log's event
//     id comes from a `sequences` row bumped in the same transaction;
//   - every mutation is ONE statement carrying a version predicate.
//
// Durability is not decoration here: `create_intents` is the latch that stops
// us buying a box twice, so `synchronous_commit` is left at its default `on`
// and nothing in this codebase turns it off. A commit that has not reached the
// disk is not a latch.
//
// EVERY METHOD THAT TOUCHES THE DATABASE IS ASYNC, including the readers.
// `now()` and `inTransaction()` stay synchronous, because neither reaches the
// database.

import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import pg from "pg";
import type { Pool, PoolClient, QueryResult } from "pg";
import { SUBSCRIPTION_REQUIRED_COLUMNS } from "./subscription-plan-price-ddl.ts";
import { REFRESH_DUE_AT_SQL, refreshDueSql } from "./stripe/refresh-due.ts";
import { invoiceDue } from "./enterprise-ddl.ts";
import { WELCOME_MAILS_APPROVED } from "./welcome-mail-copy.ts";
import {
  ASSET_GONE_REASON,
  CANCELLATION_DELETES_SQL,
  LIFECYCLE_ASSET_GONE,
  LIFECYCLE_PROVIDER_CANCEL,
  PAYING_SQL,
  PAYMENT_DELETION_EFFECTIVE_AT,
  PAYMENT_DELETION_HELD,
  PAYMENT_REMINDER_LEAD_MS,
  paymentScheduleSql,
  PROVIDER_CANCEL_REASON_PARTS,
} from "./lifecycle.ts";
import * as hold from "./reservation-hold.ts";
import {
  CUSTOMER_KEY_ATTENTION_SOURCE,
  CUSTOMER_KEY_PAID_GRACE_MS,
  CUSTOMER_KEY_WARNING_LEAD_MS,
  customerKeyInstallDueSql,
  customerKeyMissingSql,
  customerKeyWarnAtSql,
} from "./customer-key-sql.ts";
import { stalledSql, stallDueSql } from "./provisioning-stall-sql.ts";
import {
  CONNECT_TIMEOUT_MS,
  DATABASE_NAME,
  GOVERNED_SETTINGS,
  isUniqueViolation,
  type PoolLimits,
  redactConnectionDetails,
  StoreClosedError,
  TYPES,
  withGovernedOptions,
} from "./store-connection.ts";
import {
  type AssetRow,
  type AttentionReasonRow,
  type AuditRow,
  type Clock,
  type Fence,
  type InstanceRow,
  type IntentRow,
  type LivenessRow,
  type OperationRow,
  type OperationStatus,
  type ProgressRows,
  SEVERITY_RANK,
  type SqlArgs,
  STILL_RECONCILED,
  type WelcomeMailRow,
  welcomeStepSendable,
  type WorkSchedule,
  type WorkScheduleOptions,
} from "./store-rows.ts";
import { LATE_INDEXES, PRODUCT_TABLES, SCHEMA } from "./store-schema.ts";

export {
  type Clock,
  type SqlArgs,
  type Fence,
  type ServiceState,
  type OperationStatus,
  ACTIVE_STATUSES,
  type Severity,
  type ReasonClass,
  type InstanceRow,
  type AssetRow,
  type OperationRow,
  type IntentRow,
  type AttentionReasonRow,
  type LivenessRow,
  type WelcomeMailRow,
  type AuditRow,
  type ProgressRows,
  type WorkSchedule,
  type WorkScheduleOptions,
} from "./store-rows.ts";
export {
  PRODUCT_TABLES,
  WELCOME_MAILS_DDL,
  FIRST_PAID_CHECKOUTS_DDL,
} from "./store-schema.ts";
export {
  type PoolLimits,
  isUniqueViolation,
  DATABASE_NAME,
  GOVERNED_SETTINGS,
  withGovernedOptions,
  RedactedDatabaseError,
  CONNECT_TIMEOUT_CODE,
  StoreClosedError,
  redactConnectionDetails,
} from "./store-connection.ts";

/**
 * One open transaction, and WHOSE it is.
 *
 * The store no longer owns a single connection, so "am I in a transaction" is a
 * question about the CALLING FLOW rather than about the process. The frame
 * travels in async context, which is what routes a statement issued inside a
 * transaction body to that transaction's own connection and everything else to
 * the pool.
 *
 * `store` is part of the frame because two Stores are two databases: a
 * statement on one must never be routed onto the other's checked-out client,
 * and a transaction on a DIFFERENT store is not nesting - it cannot widen this
 * store's boundary. `parent` keeps that chain visible.
 */
interface TxFrame {
  store: Store;
  client: PoolClient;
  parent: TxFrame | null;
  /** Names savepoints apart, so nested or serial recovery scopes cannot
   * release each other's. */
  savepoints: number;
  /** Set when the connection can no longer be reasoned about - a savepoint
   * rollback that failed - or when Postgres turned our COMMIT into a ROLLBACK.
   * Either way the transaction must not report success. */
  failed: Error | null;
}

const TX_CONTEXT = new AsyncLocalStorage<TxFrame>();

/**
 * Read a transaction's failure through a call.
 *
 * Both checks below are live: `sqlRun("commit")` can set the field BETWEEN
 * them, which is the whole point of the second one. Reading the property
 * directly would let the type checker carry the first check's narrowing past
 * the commit and call the second one dead.
 */
function txFailure(frame: TxFrame): Error | null {
  return frame.failed;
}

export class Store {
  private closed = false;
  /** Set when close() begins, and never cleared: from then on a new checkout
   * is refused (StoreClosedError). */
  private closeBegan = false;
  /** The close in progress, which a second close() awaits. */
  private closing: Promise<void> | null = null;

  /** Inert on purpose: it assigns fields and touches nothing. Opening is
   * `Store.open`, so there is no path to a Store that skipped the schema
   * check. */
  private constructor(
    readonly url: string,
    readonly now: Clock,
    private readonly pool: Pool,
  ) {}

  /** What to call this database in a sentence. Fixed: see DATABASE_NAME. */
  describe(): string {
    return DATABASE_NAME;
  }

  /** This flow's open transaction on THIS store, if it has one. */
  private frame(): TxFrame | null {
    for (
      let f = TX_CONTEXT.getStore() ?? null;
      f !== null;
      f = f.parent ?? null
    ) {
      if (f.store === this) return f;
    }
    return null;
  }

  /**
   * Open the database and bring the schema up.
   *
   * The order below is the contract, not an implementation detail: the column
   * check comes before the indexes (an index names a column, so creating one on
   * an older database fails with a raw engine error instead of the sentence
   * that names the database), and the sequence seed comes last.
   *
   * A failure at any step CLOSES THE POOL and rethrows the original error
   * unwrapped. A half-opened Store must not escape: every caller of this class
   * is entitled to assume the schema check has run.
   */
  static async open(
    url: string,
    now: Clock = () => Date.now(),
    limits?: PoolLimits,
  ): Promise<Store> {
    const store = await Store.connect(url, now, limits);
    try {
      await store.sqlRun(SCHEMA);
      await store.assertSchemaIsCurrent();
      await store.sqlRun(LATE_INDEXES);
      await store.sqlRun(
        "insert into sequences (name, value) select 'audit', 0 " +
          "where not exists (select 1 from sequences where name = 'audit')",
      );
    } catch (err) {
      await store.discard();
      throw err;
    }
    return store;
  }

  /**
   * Open a database this process may USE but must not build.
   *
   * The two deployed components - the web tier and the provisioner - reach a
   * database that a bootstrap already prepared, and they hold a role that is
   * granted rows rather than the schema. That is not a convenience: measured
   * 2026-08-11, a role with USAGE and full DML still cannot run `create table
   * if not exists` on a table that already exists, because Postgres checks
   * CREATE on the schema during parse analysis and never reaches the
   * IF NOT EXISTS skip. So a runtime process that runs the schema statements
   * cannot be a least-privileged one, and the cheaper half of that trade is to
   * stop running them.
   *
   * IT WRITES NOTHING. No schema, no index, no audit seed - the seed is
   * ASSERTED instead, so a database that was never bootstrapped fails here
   * rather than at the first event that needs a sequence. A runtime process
   * migrating the database it connects to is a habit this build no longer has:
   * bringing a database up is `Store.open`, run by an operator's own role.
   */
  static async openRuntime(
    url: string,
    now: Clock = () => Date.now(),
    limits?: PoolLimits,
  ): Promise<Store> {
    const store = await Store.connect(url, now, limits);
    try {
      await store.assertSchemaIsCurrent();
      const seed = await store.sqlGet<{ name: string }>(
        "select name from sequences where name = 'audit'",
      );
      if (!seed) {
        throw new Error(
          `${DATABASE_NAME} has no audit sequence, so it has not been ` +
            `bootstrapped. A runtime process reads and writes rows; bringing a ` +
            `database up is a separate step run by an operator's own role.`,
        );
      }
    } catch (err) {
      await store.discard();
      throw err;
    }
    return store;
  }

  /**
   * Connect, and prove the two bounds are in effect - by whichever route this
   * database is supposed to deliver them.
   *
   * THE ROUTE IS READ FROM THE ENGINE, NOT FROM A CALLER. A session on a
   * managed branch says so itself (`neon.branch_id` is present on every Neon
   * session and on nothing else), and on that path the bounds MUST come from
   * the role: `rolconfig` must carry exactly the governed pair and the engine
   * must report both. There is no fallback there, and that absence is the
   * point - a fallback would answer a reverted `ALTER ROLE` by quietly
   * reinstating the client-side mechanism, which is the posture the deployment
   * moved away from, and nothing would look wrong.
   *
   * Everywhere else - a local container, CI - the older mechanism stands
   * unchanged: if the bounds are already in effect the session is kept, and
   * otherwise the pool is rebuilt with `withGovernedOptions` and the answer is
   * read back. A contributor's `bun test` needs no setup step it did not need
   * before.
   *
   * The first connection is a READ ONLY one either way, and it is the only
   * session that exists before the bounds are proved.
   */
  private static async connect(
    url: string,
    now: Clock,
    limits?: PoolLimits,
  ): Promise<Store> {
    const build = (connectionString: string): Pool => {
      const pool = new pg.Pool({
        connectionString,
        types: TYPES,
        connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
        ...(limits ?? {}),
      });
      // A pool emits an error when an IDLE connection dies with nobody awaiting
      // it - a server restart, a network drop. Unhandled, that is a
      // process-level crash on an event nothing was waiting for; the pool
      // discards the client and the next checkout makes a new one.
      pool.on("error", () => {});
      return pool;
    };

    let store = new Store(url, now, build(url));
    try {
      const managed = await store.onManagedBranch();
      if (managed) {
        await store.assertBoundsAreRoleConfiguration();
        await store.assertBoundsInEffect();
        return store;
      }
      if (await store.boundsAlreadyInEffect()) return store;
    } catch (err) {
      await store.discard();
      throw err;
    }

    // Unmanaged and ungoverned: the store builds the connection string it uses,
    // exactly as it did before role configuration existed.
    await store.discard();
    store = new Store(url, now, build(withGovernedOptions(url)));
    try {
      await store.assertBoundsInEffect();
    } catch (err) {
      await store.discard();
      throw err;
    }
    return store;
  }

  /** Close a pool that is being abandoned. A pool that will not close says
   * nothing about why the open failed, and the original error describes that
   * better than this one would. */
  private async discard(): Promise<void> {
    try {
      await this.pool.end();
    } catch {
      // Deliberately swallowed - see above.
    }
  }

  /**
   * Close the pool.
   *
   * IDEMPOTENT, which the engine handle was not: several callers close in a
   * `finally` and again in a test's teardown, and under a pool the second call
   * would reject rather than being harmless. Only a close AFTER A SUCCESSFUL
   * one is a no-op - a first close that fails is reported, and leaves the store
   * closeable again. A close() during another one awaits the same close.
   *
   * A statement queued before close() began is served first: `pool.end()`
   * leaves the pool's queue unserved, and an item there would wait out its
   * connect timeout and fail as one, with the database fine.
   */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closeBegan = true;
    this.closing ??= (async () => {
      while (this.pool.waitingCount > 0) {
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
      await this.pool.end();
    })();
    try {
      await this.closing;
    } catch (err) {
      this.closing = null;
      throw err;
    }
    this.closed = true;
  }

  // ------------------------------------------------------- raw statements
  //
  // The escape hatch, for the handful of callers whose SQL does not fit a typed
  // method - the create latch's INSERT, the name reservation, the billing
  // tables. Deliberately ugly names so `grep sql[A-Z]` finds every one of them,
  // and the web app's boundary test forbids them outright.
  //
  // They exist so that NOTHING outside this file holds an engine handle: `pool`
  // is private, so the whole codebase reaches the database through this class
  // and the engine can be replaced underneath it.
  //
  // All three route the same way: inside a transaction body the statement goes
  // to THAT transaction's checked-out connection, and outside one it goes to
  // the pool. That routing is the whole reason the transaction boundary
  // comments in this file still describe the wire: two transactions cannot
  // interleave onto one connection, because neither can reach the other's.

  private async query<T>(sql: string, args: SqlArgs): Promise<T[]> {
    const frame = this.frame();
    // A transaction's own client stays usable while close() waits for it; only
    // a new checkout from a closing pool is refused.
    if (!frame && this.closeBegan) throw new StoreClosedError();
    const on: Pick<PoolClient, "query"> = frame?.client ?? this.pool;
    // Arguments are passed ONLY when there are some. A parameter list, even an
    // empty one, puts the driver on the extended protocol, which refuses more
    // than one statement per message - and `SCHEMA` is deliberately one
    // multi-statement round trip.
    // THE BOUNDARY. Every statement in this class passes here, so this is where
    // a driver error stops being the driver's object and becomes one of ours:
    // scrubbed of every fragment of the connection string, carrying the code
    // and no cause.
    let answer;
    try {
      answer =
        args.length > 0
          ? await on.query<Record<string, unknown>>(sql, args)
          : await on.query<Record<string, unknown>>(sql);
    } catch (err) {
      throw redactConnectionDetails(err, this.url);
    }
    // A multi-statement simple query answers with one result per statement.
    const results = (Array.isArray(answer) ? answer : [answer]) as QueryResult<
      Record<string, unknown>
    >[];
    const last = results[results.length - 1];

    // A COMMIT ISSUED ON AN ABORTED TRANSACTION SUCCEEDS AND COMMITS NOTHING:
    // Postgres answers it with the command tag ROLLBACK. Without this check a
    // caller that swallowed a statement error would be told its writes landed,
    // which is the quietest way this engine can lose data. The tag is read
    // here, where every statement passes, rather than from a return value -
    // `sqlRun` stays void, so the failed-COMMIT injection seam still works by
    // patching it.
    if (
      frame &&
      /^\s*commit\s*;?\s*$/i.test(sql) &&
      last?.command !== "COMMIT"
    ) {
      frame.failed = new Error(
        `the transaction could not commit: Postgres answered COMMIT with ` +
          `${last?.command ?? "nothing"}, which means an earlier statement ` +
          `failed and its error was swallowed. Nothing in it was written.`,
      );
    }
    return (last?.rows ?? []) as T[];
  }

  async sqlAll<T>(sql: string, args: SqlArgs = []): Promise<T[]> {
    return this.query<T>(sql, args);
  }

  async sqlGet<T>(sql: string, args: SqlArgs = []): Promise<T | null> {
    return (await this.query<T>(sql, args))[0] ?? null;
  }

  async sqlRun(sql: string, args: SqlArgs = []): Promise<void> {
    await this.query<never>(sql, args);
  }

  /**
   * Refuse to run on a database written before this slice.
   *
   * `create table if not exists` is silent about a table that exists with the
   * WRONG columns, so an older development database would open cleanly and then
   * fail somewhere in the middle of a provisioning run with a raw engine error.
   * Failing at open, by name, is the difference between "move this database
   * aside" and a debugging session.
   *
   * It guards the required columns and the constraints whose presence changes
   * product behavior. SCHEMA runs `create table if not exists` first, but that
   * does not alter an existing table or remove its legacy account uniqueness.
   */
  /**
   * Refuse to hand back a Store whose stated bounds are not actually in effect.
   *
   * FAIL CLOSED, and first of the open steps, because everything after it
   * assumes a wedged lock cannot hold a connection for ever. The engine's own
   * answer is the evidence: a provider that accepts `options` and ignores it
   * looks identical to one that honours it until the day it matters.
   */
  /**
   * Is this session served by a managed branch?
   *
   * `neon.branch_id` is present on every session of the managed engine this
   * build deploys on and absent everywhere else, so it answers "is this a
   * deployment" without any configuration being trusted. This is the ONLY place
   * the store knows anything about the provider, and it is deliberately a
   * presence test rather than a value: which database this is remains
   * `boot.ts`'s question, and the id is never read here, compared here or
   * printed here.
   */
  private async onManagedBranch(): Promise<boolean> {
    const row = await this.sqlGet<{ v: string | null }>(
      "select current_setting('neon.branch_id', true) as v",
    );
    return (row?.v ?? "").length > 0;
  }

  /** Are both bounds already what this build asks for, without being asked? */
  private async boundsAlreadyInEffect(): Promise<boolean> {
    for (const [name, expected] of GOVERNED_SETTINGS) {
      const row = await this.sqlGet<{ value: string | null }>(
        `select current_setting('${name}', true) as value`,
      );
      if (row?.value !== expected) return false;
    }
    return true;
  }

  /**
   * Refuse a managed database whose ROLE does not carry the bounds.
   *
   * Reading them back from the session is not enough on this path: a session
   * can report the right answer because somebody put it in the connection
   * string, and the deployment's guarantee is that every session of that role
   * inherits it whether or not the caller asked. So the catalog is checked as
   * well as the session, and EXACTLY - an extra governed entry, a missing one
   * or a changed value all refuse, because "close enough" in a posture that
   * exists to be a number is not a posture.
   */
  private async assertBoundsAreRoleConfiguration(): Promise<void> {
    const row = await this.sqlGet<{ config: string[] | null }>(
      "select coalesce(rolconfig, '{}') as config from pg_roles " +
        "where rolname = current_user",
    );
    const config = row?.config ?? null;
    if (config === null) {
      throw new Error(
        `${DATABASE_NAME} did not report this role's configuration, so the ` +
          `bounds this build guarantees cannot be shown to come from the role. ` +
          `The store refuses to open rather than run on a bound it cannot ` +
          `account for.`,
      );
    }
    const want = GOVERNED_SETTINGS.map(([name, value]) => `${name}=${value}`);
    const same =
      config.length === want.length && want.every((e) => config.includes(e));
    if (!same) {
      throw new Error(
        `${DATABASE_NAME} is a managed database whose role does not carry ` +
          `exactly the ${want.length} governed settings this build guarantees. ` +
          `On a managed engine those bounds come from the role, so every ` +
          `session inherits them; a session that has them only because the ` +
          `caller asked is not the guarantee. The store refuses to open.`,
      );
    }
  }

  private async assertBoundsInEffect(): Promise<void> {
    for (const [name, expected] of GOVERNED_SETTINGS) {
      const row = await this.sqlGet<{ value: string }>(
        `select current_setting('${name}') as value`,
      );
      if (row?.value !== expected) {
        throw new Error(
          `${DATABASE_NAME} did not apply ${name}: this build asks for ` +
            `${expected} and the engine reports ${row?.value ?? "nothing"}. ` +
            `That bound is a guarantee this build makes, so the store refuses ` +
            `to open rather than run without it. Some managed providers drop ` +
            `connection options they do not recognise.`,
        );
      }
    }
  }

  /**
   * Is the database this session opens the shape this build expects?
   *
   * IT READS pg_class RATHER THAN information_schema, and that is a posture fix
   * rather than a style choice. `information_schema` shows a role only the
   * objects it holds a privilege on: measured 2026-08-12 on Postgres 18, a role
   * with NO privilege on a table sees ZERO of its columns there while
   * `pg_class`/`pg_attribute` show all of them and a SELECT is still refused
   * 42501. The check therefore used to be silently VOID on exactly the
   * deployment it matters for - a least-privileged runtime role skipped every
   * table it was not granted (`stripe_events` for both roles, and every table
   * outside each role's matrix), because "zero columns" was read as "not this
   * build's table" and waved through.
   *
   * The same clause hid a worse case for every caller: a table that is not
   * there at all also returns zero columns, so a MISSING TABLE passed. The
   * catalog read below cannot express that - the relation has to be there, and
   * every required column has to be a live one.
   *
   * EXISTENCE IS ASKED OF THE WHOLE ROSTER, not of the tables that happen to
   * carry a version column. The required-column list below names five tables;
   * checking existence only for those would leave eight - `name_reservations`,
   * `provider_assets`, `create_intents`, `instance_liveness`, `audit_events`,
   * `instances`, `schema_meta` and `sequences` - able to be absent while a
   * runtime process booted cleanly and failed at first use. That is exactly the
   * shape of the 2026-08-12 incident (a boot that worked and an invite path
   * that did not), so the roster is `PRODUCT_TABLES` and the column checks run
   * on top of it (reviewer finding, 2026-08-12).
   *
   * EVERY UNCERTAIN ANSWER REFUSES. A missing relation, a missing column, a
   * name that resolves to more than one relation, and a catalog row this build
   * cannot read all raise. There is no branch here that continues on a question
   * it could not answer, which is the property the old `cols.length > 0` guard
   * gave away.
   *
   * IT WRITES NOTHING, which is what lets `openRuntime` call it: two catalog
   * reads on the session's own resolution schema, and no DDL.
   */
  private async assertSchemaIsCurrent(): Promise<void> {
    const required: [string, string][] = [
      ["operations", "inactivity_flagged"],
      ["operations", "absolute_flagged"],
      ["attention_reasons", "reason_class"],
      ["attention_reasons", "version"],
      ["accounts", "stripe_customer_id"],
      ["accounts", "google_subject"],
      ["accounts", "is_operator"],
      ["accounts", "session_epoch"],
      ["accounts", "removed_google_subject_hash"],
      ...SUBSCRIPTION_REQUIRED_COLUMNS,
      ["stripe_events", "type"],
      ["instances", "customer_ssh_key"],
      ["instances", "customer_ssh_key_fingerprint"],
      ["instances", "ssh_login_user"],
      ["instances", "certificate_contact_next_check_at"],
      ["instances", "certificate_contact_claim_until"],
      ["instances", "certificate_contact_claim_holder"],
      ["instances", "certificate_contact_version"],
      ["name_reservations", "checkout_session_id"],
      ["name_reservations", "checkout_generation"],
      ["name_reservations", "checkout_expires_at"],
      ["name_reservations", "checkout_state"],
      ["name_reservations", "checkout_next_check_at"],
      ["name_reservations", "utm_source"],
      ["name_reservations", "utm_campaign"],
      ["name_reservations", "referrer_host"],
      ["name_reservations", "landing_path"],
    ];
    // THE WHOLE ROSTER, not the tables the column list happens to name.
    const tables: readonly string[] = PRODUCT_TABLES;
    // ORDINARY NAMED RELATIONS ONLY - 'r' and 'p'. A view, an index or a
    // composite type carrying one of these names is not the table the
    // statements will write to, and treating one as though it were is how a
    // check passes against something that cannot hold a row.
    //
    // Scoped to `current_schema()`, so it reads the same relation an
    // unqualified statement from this session will.
    const rows = await this.sqlAll<{
      table: unknown;
      relation: unknown;
      column: unknown;
    }>(
      "select c.relname as table, c.oid::text as relation, a.attname as column " +
        "from pg_class c " +
        "join pg_namespace n on n.oid = c.relnamespace " +
        "left join pg_attribute a on a.attrelid = c.oid " +
        "  and a.attnum > 0 and not a.attisdropped " +
        "where n.nspname = current_schema() " +
        // The list travels as ONE parameter and is split by the engine:
        // `SqlArgs` is scalars by design, and the alternative - interpolating
        // thirteen names - would put identifier building back into this file
        // for no gain. The names are literals in store-schema.ts and the
        // *-ddl.ts files, and carry no comma.
        "and c.relkind in ('r', 'p') " +
        "and c.relname = any(string_to_array($1, ','))",
      [tables.join(",")],
    );

    const relations = new Map<string, Set<string>>();
    const columns = new Map<string, Set<string>>();
    for (const row of rows) {
      // A row whose own identity cannot be read is an answer this build does
      // not get to interpret. It refuses rather than skipping the row, which
      // would silently shrink the set being checked.
      if (typeof row.table !== "string" || typeof row.relation !== "string") {
        throw new Error(
          `the catalog of the database at ${this.describe()} did not come ` +
            `back in a shape this build can read, so the schema it carries ` +
            `cannot be established. The store refuses to open.`,
        );
      }
      let oids = relations.get(row.table);
      if (!oids) relations.set(row.table, (oids = new Set()));
      oids.add(row.relation);
      if (typeof row.column === "string") {
        let names = columns.get(row.table);
        if (!names) columns.set(row.table, (names = new Set()));
        names.add(row.column);
      }
    }

    for (const table of tables) {
      const oids = relations.get(table);
      if (!oids || oids.size === 0) {
        throw new Error(
          `the database at ${this.describe()} has no ${table} table in the ` +
            `schema this session resolves names in, so it is not a database ` +
            `this build can run against. Bringing a database up is a separate ` +
            `step; the store refuses to open.`,
        );
      }
      if (oids.size > 1) {
        throw new Error(
          `the database at ${this.describe()} answers with more than one ` +
            `${table} relation in one schema, so which one a statement would ` +
            `reach is not decidable. The store refuses to open.`,
        );
      }
    }
    for (const [table, column] of required) {
      if (!columns.get(table)?.has(column)) {
        throw new Error(
          `the database at ${this.describe()} predates this version of the ` +
            `control plane: ${table} has no ${column} column. Apply this ` +
            `build's owner-role migration before starting a runtime process.`,
        );
      }
    }
    const accountConstraint = await this.sqlGet<{ name: string }>(
      "select con.conname as name from pg_constraint con " +
        "join pg_class rel on rel.oid = con.conrelid " +
        "join pg_namespace ns on ns.oid = rel.relnamespace " +
        "join pg_attribute attr on attr.attrelid = rel.oid " +
        "  and attr.attnum = con.conkey[1] " +
        "where ns.nspname = current_schema() " +
        "and rel.relname = 'name_reservations' and con.contype = 'u' " +
        "and cardinality(con.conkey) = 1 and attr.attname = 'account_id'",
    );
    if (accountConstraint) {
      throw new Error(
        `the database at ${this.describe()} still limits each account to one ` +
          `office. Apply this build's multi-office owner migration before ` +
          `starting a runtime process.`,
      );
    }
    const providerIdIndex = await this.sqlGet<{
      unique: boolean;
      valid: boolean;
    }>(
      "select i.indisunique as unique, i.indisvalid as valid " +
        "from pg_class c join pg_namespace n on n.oid = c.relnamespace " +
        "join pg_index i on i.indexrelid = c.oid " +
        "where n.nspname = current_schema() and c.relkind = 'i' " +
        "and c.relname = 'provider_assets_provider_id_unique'",
    );
    if (!providerIdIndex?.unique || !providerIdIndex.valid) {
      throw new Error(
        `the database at ${this.describe()} has no valid unique provider-ID ` +
          `index. Apply this build's owner-role migration before starting a ` +
          `runtime process.`,
      );
    }
  }

  /**
   * One write transaction, ON ITS OWN CONNECTION.
   *
   * The connection is checked out for the body's whole life, so every statement
   * the body issues - through the async context, not through a handle the
   * caller has to thread - lands inside these `begin`/`commit` brackets and
   * inside no others. That is what makes the transaction boundary comments in
   * this file true on the wire rather than true by convention, and it is why
   * the previous engine's rule ("a body may await only store calls, never
   * remote I/O and never a timer") is gone: a body that waits now holds one
   * connection out of the pool, which is a cost, not a correctness problem.
   *
   * Nesting is still a programming error rather than a silently-flattened
   * savepoint: every money and attention invariant in this file is stated as
   * "these statements commit together", and a nested call would quietly widen
   * someone else's boundary. A transaction on a DIFFERENT store is not nesting
   * and is allowed - it is a second database on a second connection, and it
   * cannot widen this one's boundary.
   *
   * Two CONCURRENT flows are also no longer an error, which is the point of the
   * engine: they take a connection each and commit independently. The old depth
   * counter could not tell that case from nesting, and refused both.
   *
   * `begin`, `commit` and `rollback` go through `sqlRun` like everything else,
   * so a test that needs to make a COMMIT fail has one seam to patch rather
   * than a private path it cannot reach.
   */
  async tx<T>(fn: () => Promise<T> | T): Promise<T> {
    if (this.frame()) throw new Error("nested transaction");
    // The second seam: a checkout is where a CONNECT failure surfaces, and a
    // connect failure is the one that carries the address and the role.
    if (this.closeBegan) throw new StoreClosedError();
    let client: PoolClient;
    try {
      client = await this.pool.connect();
    } catch (err) {
      throw redactConnectionDetails(err, this.url);
    }
    const frame: TxFrame = {
      store: this,
      client,
      parent: TX_CONTEXT.getStore() ?? null,
      savepoints: 0,
      failed: null,
    };
    // Set only when the ROLLBACK itself failed. A body that threw and rolled
    // back cleanly leaves a perfectly good connection, and discarding one on
    // every refused CAS would make every error path pay for a new one; a
    // rollback that could not run leaves the session in a state nobody can
    // describe, and that one must not go back into the pool.
    let poisoned: Error | undefined;
    try {
      // Everything, `begin` included, runs INSIDE the context: otherwise the
      // control statements would go to the pool and open a transaction on a
      // connection nobody is holding.
      return await TX_CONTEXT.run(frame, async () => {
        await this.sqlRun("begin");
        try {
          const out = await fn();
          // A body that returned normally on a connection we can no longer
          // reason about must not reach COMMIT.
          const beforeCommit = txFailure(frame);
          if (beforeCommit) throw beforeCommit;
          await this.sqlRun("commit");
          // And a COMMIT that Postgres turned into a ROLLBACK is a failure
          // whatever the body believed.
          const atCommit = txFailure(frame);
          if (atCommit) throw atCommit;
          return out;
        } catch (err) {
          try {
            await this.sqlRun("rollback");
          } catch (rollbackErr) {
            poisoned =
              rollbackErr instanceof Error
                ? rollbackErr
                : new Error(String(rollbackErr));
          }
          throw err;
        }
      });
    } finally {
      // `frame.failed` covers the same class from the other direction: a
      // savepoint rollback that could not run leaves a connection nobody can
      // describe. A COMMIT that came back ROLLBACK does not strictly need
      // discarding, and is discarded anyway - it is a bug path, and one
      // connection is a cheaper thing to be wrong about.
      client.release(poisoned ?? frame.failed ?? undefined);
    }
  }

  inTransaction(): boolean {
    return this.frame() !== null;
  }

  /**
   * Run a statement whose failure the caller INTENDS TO RECOVER FROM, without
   * losing the transaction around it.
   *
   * Postgres aborts the whole transaction on any statement error: every later
   * statement answers 25P02 until a rollback. The previous engine did not, and
   * two rules in this codebase are built on catching a failure and carrying on
   * - the name reservation, where the INSERT IS the uniqueness decision and the
   * conflicting row is read back inside the same transaction, and the
   * one-active operation index, where the refusal becomes a customer-facing
   * "already in progress". A savepoint is what keeps those exactly as they
   * were.
   *
   * DELIBERATELY EXPLICIT, one site at a time. Wrapping every statement in a
   * savepoint would make "this failure is expected" the default, and the
   * failures that are not expected are the ones that must take the transaction
   * down with them.
   *
   * Outside a transaction it just runs `fn`: a failed statement in autocommit
   * aborts nothing there is to abort.
   */
  async recoverable<T>(fn: () => Promise<T>): Promise<T> {
    const frame = this.frame();
    if (!frame) return fn();
    // Named from a counter on the frame, never from anything a caller passed,
    // so nested or serial scopes cannot release each other's.
    const name = `cp_sp_${++frame.savepoints}`;
    await this.sqlRun(`savepoint ${name}`);
    try {
      const out = await fn();
      await this.sqlRun(`release savepoint ${name}`);
      return out;
    } catch (err) {
      try {
        // Back to the instant before the statement, which un-aborts the
        // transaction, and then release: an un-released savepoint would pile up
        // on a retrying caller.
        await this.sqlRun(`rollback to savepoint ${name}`);
        await this.sqlRun(`release savepoint ${name}`);
      } catch (undoErr) {
        // The recovery itself failed, so what state this connection is in is no
        // longer knowable. The ORIGINAL error is what the caller gets - it
        // describes what actually went wrong - but the transaction must not be
        // allowed to commit, and the connection must not go back to the pool.
        frame.failed =
          undoErr instanceof Error ? undoErr : new Error(String(undoErr));
      }
      throw err;
    }
  }

  // ------------------------------------------------------------- sequences

  /** Portable monotonic id. An identity column would tie the audit sequence to
   * one engine's spelling, and it is bumped in the same transaction as the row
   * it numbers. */
  async nextSeq(name: string): Promise<number> {
    const row = await this.sqlGet<{ value: number }>(
      "update sequences set value = value + 1 where name = $1 returning value",
      [name],
    );
    if (!row) throw new Error(`no sequence named ${name}`);
    return row.value;
  }

  // ------------------------------------------------------------- instances

  async createInstance(
    row: Omit<
      InstanceRow,
      | "version"
      | "created_at"
      | "updated_at"
      | "attention_state"
      | "attention_reason"
      | "attention_severity"
      | "attention_raised_at"
      | "acknowledged_at"
      | "acknowledged_by"
      | "subscription_state"
      | "customer_ssh_key"
      | "customer_ssh_key_fingerprint"
      | "ssh_login_user"
      | "certificate_contact_next_check_at"
      | "certificate_contact_claim_until"
      | "certificate_contact_claim_holder"
      | "certificate_contact_version"
    > & {
      subscription_state?: string;
      customer_ssh_key?: string | null;
      customer_ssh_key_fingerprint?: string | null;
      ssh_login_user?: string | null;
    },
  ): Promise<InstanceRow> {
    const ts = this.now();
    await this.sqlRun(
      "insert into instances (id, run_id, name, plan, region, service_state, goal, " +
        "subscription_state, attention_state, access_window_expires_at, customer_ssh_key, customer_ssh_key_fingerprint, ssh_login_user, version, created_at, updated_at) " +
        "values ($1, $2, $3, $4, $5, $6, $7, $8, 'clear', $9, $10, $11, $12, 1, $13, $14)",
      [
        row.id,
        row.run_id,
        row.name,
        row.plan,
        row.region,
        row.service_state,
        row.goal,
        row.subscription_state ?? "none",
        row.access_window_expires_at,
        row.customer_ssh_key ?? null,
        row.customer_ssh_key_fingerprint ?? null,
        row.ssh_login_user ?? null,
        ts,
        ts,
      ],
    );
    const made = await this.getInstance(row.id);
    if (!made) throw new Error("instance insert did not land");
    return made;
  }

  async getInstance(id: string): Promise<InstanceRow | null> {
    return this.sqlGet<InstanceRow>("select * from instances where id = $1", [
      id,
    ]);
  }

  async listInstances(): Promise<InstanceRow[]> {
    return this.sqlAll<InstanceRow>(
      "select * from instances order by created_at",
    );
  }

  async customerKeysPastRetention(now: number): Promise<InstanceRow[]> {
    return this.sqlAll<InstanceRow>(
      "select * from instances where customer_ssh_key is not null " +
        "and access_window_expires_at is not null " +
        "and access_window_expires_at <= $1 order by access_window_expires_at",
      [now],
    );
  }

  /**
   * CAS on the version column. A loser re-reads; it never retries blind.
   *
   * `access_window_expires_at` is deliberately NOT in the patch surface, and is
   * rejected at runtime as well as in the type. It is written once, by
   * `createInstance`, and never again: the box carries that instant in an
   * authorized_keys option and a systemd timer, which we cannot reach
   * afterwards. Leaving it settable here would make the immutability a
   * convention in one caller rather than a property of the store, and any later
   * caller - or a cast - could reopen the race it exists to close.
   */
  async casInstance(
    id: string,
    expectedVersion: number,
    patch: Partial<
      Pick<
        InstanceRow,
        | "run_id"
        | "plan"
        | "service_state"
        | "goal"
        | "subscription_state"
        | "customer_ssh_key"
        | "customer_ssh_key_fingerprint"
        | "ssh_login_user"
      >
    >,
  ): Promise<InstanceRow | null> {
    if ("access_window_expires_at" in patch) {
      throw new Error(
        "the access-window ceiling is written once, with the instance row: it " +
          "cannot be updated, because the box already carries that instant",
      );
    }
    // The patch decides how many parameters there are, so the numbering is
    // built with the list rather than written out: each argument is pushed
    // first, and its 1-based position is what the placeholder names. Same
    // shape in every dynamic statement below.
    const sets: string[] = [];
    const args: SqlArgs = [];
    for (const [k, v] of Object.entries(patch)) {
      args.push(v);
      sets.push(`${k} = $${args.length}`);
    }
    args.push(this.now());
    sets.push(`updated_at = $${args.length}`);
    return this.sqlGet<InstanceRow>(
      `update instances set ${sets.join(", ")}, version = version + 1 ` +
        `where id = $${args.length + 1} and version = $${args.length + 2} ` +
        "returning *",
      [...args, id, expectedVersion],
    );
  }

  // --------------------------------------------------------------- assets

  async createAsset(
    row: Omit<AssetRow, "version" | "created_at" | "updated_at">,
  ): Promise<AssetRow> {
    const ts = this.now();
    await this.sqlRun(
      "insert into provider_assets (id, instance_id, provider, provider_id, intent_id, " +
        "asset_state, ipv4, service_ends_at, host_key_fingerprint, next_reconcile_at, " +
        "version, created_at, updated_at) values " +
        "($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 1, $11, $12)",
      [
        row.id,
        row.instance_id,
        row.provider,
        row.provider_id,
        row.intent_id,
        row.asset_state,
        row.ipv4,
        row.service_ends_at,
        row.host_key_fingerprint,
        row.next_reconcile_at,
        ts,
        ts,
      ],
    );
    const made = await this.getAsset(row.id);
    if (!made) throw new Error("asset insert did not land");
    return made;
  }

  async getAsset(id: string): Promise<AssetRow | null> {
    return this.sqlGet<AssetRow>(
      "select * from provider_assets where id = $1",
      [id],
    );
  }

  async assetForInstance(instanceId: string): Promise<AssetRow | null> {
    return this.sqlGet<AssetRow>(
      "select * from provider_assets where instance_id = $1 order by created_at limit 1",
      [instanceId],
    );
  }

  async assetForProviderId(providerId: string): Promise<AssetRow | null> {
    return this.sqlGet<AssetRow>(
      "select * from provider_assets where provider_id = $1",
      [providerId],
    );
  }

  async assetsDueForReconcile(now: number): Promise<AssetRow[]> {
    return this.sqlAll<AssetRow>(
      "select * from provider_assets where provider_id is not null " +
        `and next_reconcile_at <= $1 and ${STILL_RECONCILED} ` +
        "order by next_reconcile_at",
      [now],
    );
  }

  async casAsset(
    id: string,
    expectedVersion: number,
    patch: Partial<
      Pick<
        AssetRow,
        | "provider_id"
        | "asset_state"
        | "ipv4"
        | "service_ends_at"
        | "host_key_fingerprint"
        | "next_reconcile_at"
      >
    >,
  ): Promise<AssetRow | null> {
    const sets: string[] = [];
    const args: SqlArgs = [];
    for (const [k, v] of Object.entries(patch)) {
      args.push(v);
      sets.push(`${k} = $${args.length}`);
    }
    args.push(this.now());
    sets.push(`updated_at = $${args.length}`);
    return this.sqlGet<AssetRow>(
      `update provider_assets set ${sets.join(", ")}, version = version + 1 ` +
        `where id = $${args.length + 1} and version = $${args.length + 2} ` +
        "returning *",
      [...args, id, expectedVersion],
    );
  }

  // ----------------------------------------------------------- operations

  /**
   * Open an operation. The partial unique index is the arbiter: a second active
   * row for the same (instance, kind) is refused by the database, not by a
   * check in front of it.
   */
  async enqueue(row: {
    id: string;
    instance_id: string;
    kind: string;
    status?: OperationStatus;
    next_attempt_at?: number;
    inactivity_deadline_at: number;
    absolute_deadline_at: number;
    evidence?: unknown;
  }): Promise<OperationRow> {
    const ts = this.now();
    await this.sqlRun(
      "insert into operations (id, instance_id, kind, status, attempt, next_attempt_at, " +
        "lease_until, lease_holder, inactivity_deadline_at, absolute_deadline_at, " +
        "evidence, evidence_at, inactivity_flagged, absolute_flagged, version, created_at, updated_at) " +
        "values ($1, $2, $3, $4, 0, $5, null, null, $6, $7, $8, $9, 0, 0, 1, $10, $11)",
      [
        row.id,
        row.instance_id,
        row.kind,
        row.status ?? "pending",
        row.next_attempt_at ?? ts,
        row.inactivity_deadline_at,
        row.absolute_deadline_at,
        // Constraint from review: serialise here and bind as TEXT, so the
        // column stays text on any engine and no driver decides how to encode
        // it.
        JSON.stringify(row.evidence ?? {}),
        ts,
        ts,
        ts,
      ],
    );
    const made = await this.getOperation(row.id);
    if (!made) throw new Error("operation insert did not land");
    return made;
  }

  async getOperation(id: string): Promise<OperationRow | null> {
    return this.sqlGet<OperationRow>("select * from operations where id = $1", [
      id,
    ]);
  }

  async operationsFor(instanceId: string): Promise<OperationRow[]> {
    return this.sqlAll<OperationRow>(
      "select * from operations where instance_id = $1 order by created_at, id",
      [instanceId],
    );
  }

  /** The common customer progress rows in one statement and one transaction. */
  async progressRows(instanceId: string): Promise<ProgressRows> {
    const row = await this.sqlGet<ProgressRows>(
      "with accepted as (" +
        "select new_subscription_id from reinstatement_attempts " +
        "where instance_id = $1 and state = 'accepted' order by accepted_at desc limit 1" +
        "), current_subscription as (" +
        "select s.* from subscriptions s where s.id = (select new_subscription_id from accepted) " +
        "union all select s.* from subscriptions s where s.instance_id = $1 " +
        "and not exists (select 1 from accepted where new_subscription_id is not null) " +
        "order by created_at desc limit 1" +
        ") select " +
        "(select row_to_json(n)::text from name_reservations n where n.instance_id = $1) as reservation, " +
        "(select row_to_json(i)::text from instances i where i.id = $1) as instance, " +
        "coalesce((select json_agg(o order by o.created_at, o.id)::text from operations o where o.instance_id = $1), '[]') as operations, " +
        "(select row_to_json(a)::text from provider_assets a where a.instance_id = $1 order by a.created_at limit 1) as asset, " +
        "coalesce((select json_agg(r order by r.raised_at, r.id)::text from attention_reasons r where r.instance_id = $1 and r.cleared_at is null), '[]') as attention, " +
        "(select row_to_json(l)::text from instance_liveness l where l.instance_id = $1) as liveness, " +
        "(select row_to_json(s)::text from current_subscription s) as subscription, " +
        `(select ${hold.deadSql("n", "$2")} from name_reservations n where n.instance_id = $1) as checkout_over`,
      [instanceId, this.now() - hold.UNPAID_OPENING_HOLD_MS],
    );
    if (!row) throw new Error("progress read returned no row");
    return row;
  }

  async activeOperation(
    instanceId: string,
    kind: string,
  ): Promise<OperationRow | null> {
    return this.sqlGet<OperationRow>(
      "select * from operations where instance_id = $1 and kind = $2 " +
        "and status in ('pending', 'running', 'ambiguous')",
      [instanceId, kind],
    );
  }

  /**
   * Operations that crossed their ABSOLUTE ceiling and have not succeeded.
   *
   * Deliberately NOT a subset of `liveOperations`: a failed operation is the
   * one an operator most needs to see, and it is exactly the row that leaves
   * the live set. Succeeded work is excluded because a step that finished late
   * is history, not an alert.
   */
  async overdueOperations(): Promise<OperationRow[]> {
    return this.sqlAll<OperationRow>(
      "select * from operations where absolute_flagged = 1 and status != 'succeeded' " +
        "order by absolute_deadline_at",
    );
  }

  async liveOperations(): Promise<OperationRow[]> {
    return this.sqlAll<OperationRow>(
      "select * from operations where status in ('pending', 'running', 'ambiguous') " +
        "order by created_at",
    );
  }

  async dueOperations(now: number, limit: number): Promise<OperationRow[]> {
    return this.sqlAll<OperationRow>(
      "select * from operations where status in ('pending', 'running', 'ambiguous') " +
        "and next_attempt_at <= $1 and (lease_until is null or lease_until <= $2) " +
        "order by next_attempt_at limit $3",
      [now, now, limit],
    );
  }

  /**
   * One round trip tells the drive loop which independent work classes can act
   * now and when the next actionable class becomes due. A due timestamp alone
   * is not enough: capability and lease predicates keep an unserviceable row
   * from turning a past timestamp into a hot loop.
   */
  async workSchedule(
    now: number,
    lifecycleGraceMs: number,
    lifecycleRetentionMs: number,
    opts: WorkScheduleOptions,
  ): Promise<WorkSchedule> {
    const staleProvisioningBefore = now - opts.staleProvisioningMs;
    const payment = paymentScheduleSql({
      now: "$1",
      retention: "$3",
      enabled: "$10",
      effective: "$20",
      heldKey: "$21",
      reminderLead: "$22",
    });
    const row = await this.sqlGet<{
      tick_due: number;
      cadence_due: number;
      liveness_due: number;
      next_due_at: number | null;
    }>(
      `with ${payment.cte}, ` +
        "schedule as (" +
        "select " +
        "exists (select 1 from operations where status in ('pending', 'running', 'ambiguous') " +
        "and next_attempt_at <= $1 and (lease_until is null or lease_until <= $1)) as operation_due, " +
        "($4 = 1 and exists (select 1 from provider_assets where provider_id is not null " +
        `and next_reconcile_at <= $1 and ${STILL_RECONCILED})) as provider_due, ` +
        "($10 = 1 and (($5 = 1 and exists (select 1 from subscriptions s " +
        "join instances i on i.id = s.instance_id " +
        "join name_reservations n on n.instance_id = i.id " +
        "join provider_assets a on a.instance_id = i.id " +
        "where s.status in ('active', 'trialing') and i.service_state = 'provisioning' " +
        "and a.provider_id is null and a.asset_state = 'none' " +
        "and (i.run_id is null or i.run_id = 'run-' || regexp_replace(i.id, '^inst-', '')) " +
        "and not exists (select 1 from operations o where o.instance_id = i.id and o.kind = 'create_instance'))) " +
        "or ($6 = 1 and exists (select 1 from name_reservations n " +
        "left join subscriptions s on s.instance_id = n.instance_id " +
        "where n.checkout_state = 'pending' and n.checkout_session_id is not null " +
        "and n.checkout_next_check_at <= $1 and s.id is null)) " +
        // The subscription refresh: exactly the pass's own predicate.
        `or ($6 = 1 and exists (select 1 from subscriptions s where ${refreshDueSql("$1")})) ` +
        "or exists (select 1 from instances where customer_ssh_key is not null " +
        "and access_window_expires_at is not null and access_window_expires_at <= $1) " +
        "or exists (select 1 from subscriptions s join instances i on i.id = s.instance_id " +
        "left join provider_assets a on a.instance_id = i.id " +
        "where s.ended_at is not null and s.cancellation_reason = 'cancellation_requested' and (" +
        "(i.service_state not in ('suspended', 'deprovisioned') " +
        "and s.ended_at + case when s.cancellation_policy = 'launch' then 0 else $2 end <= $1 " +
        "and not exists (select 1 from operations o where o.id = " +
        "'op-power_off-cancel-' || s.id || '-' || s.ended_at::text)) " +
        `or (${CANCELLATION_DELETES_SQL} and s.ended_at + $3 <= $1) ` +
        "or (a.asset_state in ('cancelled', 'absent') and i.service_state != 'deprovisioned'))) " +
        // lifecycle-asset-gone work the next pass would do: assetGoneAction on
        // every linked subscription that isCustomerCancellation rejects
        // (decideLifecycle's non-terminal arm and the never-cancelled scan),
        // against the oldest asset, as assetForInstance reads it. A raise is
        // due until its open identity (key and sentence) exists, as
        // raiseAttentionIn dedups; a clear until no row with the key is open.
        // So a handled condition goes idle.
        "or exists (select 1 from subscriptions s join instances i on i.id = s.instance_id " +
        "left join lateral (select pa.asset_state from provider_assets pa " +
        "where pa.instance_id = i.id order by pa.created_at limit 1) a on true " +
        "where (s.ended_at is null or s.cancellation_reason is distinct from 'cancellation_requested') and (" +
        "(i.service_state != 'deprovisioned' and a.asset_state in ('cancelled', 'absent') " +
        "and not exists (select 1 from attention_reasons r where r.instance_id = i.id " +
        "and r.cleared_at is null and r.source_op_id = $12 and r.reason = $13)) " +
        "or ((i.service_state = 'deprovisioned' or a.asset_state is null " +
        "or a.asset_state not in ('cancelled', 'absent')) " +
        "and exists (select 1 from attention_reasons r where r.instance_id = i.id " +
        "and r.cleared_at is null and r.source_op_id = $12)))) " +
        // lifecycle-provider-cancel-scheduled work: the oldest asset is
        // cancel_scheduled while the office pays (active or trialing, not
        // cancelling). A raise is due until the open row carries exactly the
        // sentence providerCancelReason builds; a clear until no row with the
        // key is open once the condition is gone.
        "or exists (select 1 from instances i " +
        "left join lateral (select pa.id, pa.provider_id, pa.asset_state, pa.service_ends_at " +
        "from provider_assets pa where pa.instance_id = i.id order by pa.created_at limit 1) a on true " +
        "cross join lateral (select (a.asset_state = 'cancel_scheduled' and " +
        `${PAYING_SQL}) is true as live) c ` +
        "where (c.live and not exists (select 1 from attention_reasons r where r.instance_id = i.id " +
        "and r.cleared_at is null and r.source_op_id = $15 and r.reason = " +
        "$16::text || coalesce(a.provider_id, a.id) || $17::text || coalesce(a.service_ends_at, $18::text) || $19::text)) " +
        "or (not c.live and exists (select 1 from attention_reasons r where r.instance_id = i.id " +
        "and r.cleared_at is null and r.source_op_id = $15))) " +
        "or exists (select 1 from reinstatement_attempts r where r.state = 'opening' " +
        "and r.fence_expires_at <= $1 and not exists (select 1 from operations o where o.id = " +
        "'op-checkout_expire-' || r.id)) " +
        // The payment arm's work, as decidePaymentLifecycle decides it.
        `or ${payment.due} ` +
        // The customer key: exactly the two sweeps' rules (customer-key.ts).
        `or exists (select 1 from instances i where ${customerKeyInstallDueSql("i", "$1")}) ` +
        "or exists (select 1 from instances i left join attention_reasons r " +
        "on r.instance_id = i.id and r.cleared_at is null and r.source_op_id = $23 " +
        `where (${customerKeyMissingSql("i")} and ${customerKeyWarnAtSql("i", "$24", "$25")} <= $1) ` +
        "<> (r.id is not null)) " +
        // The provisioning stall: exactly sweepProvisioningStalls' raise and
        // clear rule, through the one predicate.
        `or exists (select 1 from instances i where ${stalledSql("i", "$7")} ` +
        "and not exists (select 1 from attention_reasons r where r.instance_id = i.id " +
        "and r.cleared_at is null and r.source_op_id = '' and r.reason = $8)) " +
        "or exists (select 1 from attention_reasons r join instances i on i.id = r.instance_id " +
        "where r.cleared_at is null and r.source_op_id = '' and r.reason = $8 " +
        `and not ${stalledSql("i", "$7")}) or ${hold.abandonedWakeSql("$1")})) as cadence_due, ` +
        "($11 = 1 and (exists (select 1 from instances i left join instance_liveness l on l.instance_id = i.id " +
        "where i.service_state = 'live' and ((l.instance_id is null or (l.next_check_at <= $1 " +
        "and (l.claim_until is null or l.claim_until <= $1))) or " +
        "((i.certificate_contact_next_check_at is null or i.certificate_contact_next_check_at <= $1) " +
        "and (i.certificate_contact_claim_until is null " +
        "or i.certificate_contact_claim_until <= $1)))) " +
        // The welcome series: exactly dueWelcomeMails' predicate, so a row the
        // pass handles is a row that woke it, and a handled row is idle.
        "or ($14 = 1 and exists (select 1 from welcome_mails where next_due_at <= $1 " +
        `and opted_out_at is null and ${welcomeStepSendable(opts.welcomeMailsApproved ?? WELCOME_MAILS_APPROVED)})) or ${invoiceDue(opts).due})) as liveness_due` +
        "), due_times as (" +
        "select case when lease_until is not null and lease_until > next_attempt_at " +
        "then lease_until else next_attempt_at end as due_at from operations " +
        "where status in ('pending', 'running', 'ambiguous') " +
        "union all select next_reconcile_at from provider_assets where $4 = 1 and provider_id is not null " +
        `and ${STILL_RECONCILED} ` +
        "union all select n.checkout_next_check_at from name_reservations n " +
        "left join subscriptions s on s.instance_id = n.instance_id " +
        "where $10 = 1 and $6 = 1 and n.checkout_state = 'pending' " +
        "and n.checkout_session_id is not null and n.checkout_next_check_at is not null and s.id is null " +
        `union all ${REFRESH_DUE_AT_SQL} and $10 = 1 and $6 = 1 ` +
        "union all select access_window_expires_at from instances where customer_ssh_key is not null " +
        "and $10 = 1 and access_window_expires_at is not null " +
        "union all select s.ended_at + case when s.cancellation_policy = 'launch' then 0 else $2 end " +
        "from subscriptions s join instances i on i.id = s.instance_id " +
        "where $10 = 1 and s.ended_at is not null and s.cancellation_reason = 'cancellation_requested' " +
        "and i.service_state not in ('suspended', 'deprovisioned') and not exists " +
        "(select 1 from operations o where o.id = 'op-power_off-cancel-' || s.id || '-' || s.ended_at::text) " +
        "union all select s.ended_at + $3 from subscriptions s join instances i on i.id = s.instance_id " +
        "where $10 = 1 and s.ended_at is not null and s.cancellation_reason = 'cancellation_requested' " +
        `and ${CANCELLATION_DELETES_SQL} ` +
        `${payment.times} ` +
        "union all select fence_expires_at from reinstatement_attempts r where $10 = 1 and state = 'opening' " +
        "and not exists (select 1 from operations o where o.id = 'op-checkout_expire-' || r.id) " +
        `union all select ${stallDueSql("i", "$9")} from instances i where $10 = 1 and i.service_state = 'provisioning' ` +
        "and not exists (select 1 from operations o where o.instance_id = i.id) " +
        "and not exists (select 1 from attention_reasons r where r.instance_id = i.id " +
        `and r.cleared_at is null and r.source_op_id = '' and r.reason = $8) ${hold.abandonedDueSql("$10")} ` +
        `union all select ${customerKeyWarnAtSql("i", "$24", "$25")} from instances i ` +
        `where $10 = 1 and ${customerKeyMissingSql("i")} ` +
        "and not exists (select 1 from attention_reasons r where r.instance_id = i.id " +
        "and r.cleared_at is null and r.source_op_id = $23) " +
        "union all select case when l.instance_id is null then $1 " +
        "when l.claim_until is not null and l.claim_until > l.next_check_at then l.claim_until " +
        "else l.next_check_at end from instances i left join instance_liveness l on l.instance_id = i.id " +
        "where $11 = 1 and i.service_state = 'live' " +
        "union all select case when certificate_contact_claim_until is not null and " +
        "(certificate_contact_next_check_at is null or " +
        "certificate_contact_claim_until > certificate_contact_next_check_at) " +
        "then certificate_contact_claim_until when certificate_contact_next_check_at is null " +
        "then $1 else certificate_contact_next_check_at end " +
        "from instances where $11 = 1 and service_state = 'live' " +
        "union all select next_due_at from welcome_mails where $11 = 1 and $14 = 1 " +
        `and opted_out_at is null and next_due_at is not null and ${welcomeStepSendable(opts.welcomeMailsApproved ?? WELCOME_MAILS_APPROVED)}${invoiceDue(opts).at}` +
        ") select case when operation_due or provider_due then 1 else 0 end as tick_due, " +
        "case when cadence_due then 1 else 0 end as cadence_due, " +
        "case when liveness_due then 1 else 0 end as liveness_due, " +
        "(select min(due_at) from due_times) as next_due_at from schedule",
      [
        now,
        lifecycleGraceMs,
        lifecycleRetentionMs,
        opts.providerConfigured ? 1 : 0,
        opts.provisioningConfigured ? 1 : 0,
        opts.checkoutConfigured ? 1 : 0,
        staleProvisioningBefore,
        opts.staleProvisioningReason,
        opts.staleProvisioningMs,
        opts.cadenceConfigured ? 1 : 0,
        opts.livenessConfigured ? 1 : 0,
        LIFECYCLE_ASSET_GONE,
        ASSET_GONE_REASON,
        opts.welcomeMailConfigured ? 1 : 0,
        LIFECYCLE_PROVIDER_CANCEL,
        PROVIDER_CANCEL_REASON_PARTS.before,
        PROVIDER_CANCEL_REASON_PARTS.between,
        PROVIDER_CANCEL_REASON_PARTS.unknownDate,
        PROVIDER_CANCEL_REASON_PARTS.after,
        PAYMENT_DELETION_EFFECTIVE_AT,
        PAYMENT_DELETION_HELD,
        PAYMENT_REMINDER_LEAD_MS,
        CUSTOMER_KEY_ATTENTION_SOURCE,
        CUSTOMER_KEY_WARNING_LEAD_MS,
        CUSTOMER_KEY_PAID_GRACE_MS,
      ],
    );
    if (!row) throw new Error("the work schedule query returned no row");
    return {
      tickDue: row.tick_due === 1,
      cadenceDue: row.cadence_due === 1,
      livenessDue: row.liveness_due === 1,
      nextDueAt: row.next_due_at,
    };
  }

  /**
   * Take the lease by CAS.
   *
   * Both predicates are load-bearing and neither implies the other: the version
   * fences a stale writer, and the lease predicate is what stops a second holder
   * adopting a lease that has not expired. Deliberately no SELECT in front of
   * it - the UPDATE is the arbiter, so two contenders holding the same pre-read
   * version cannot both win.
   */
  async tryLease(
    id: string,
    expectedVersion: number,
    holder: string,
    leaseUntil: number,
    now: number,
  ): Promise<OperationRow | null> {
    return this.sqlGet<OperationRow>(
      "update operations set lease_until = $1, lease_holder = $2, status = " +
        "case when status = 'pending' then 'running' else status end, " +
        "version = version + 1, updated_at = $3 " +
        "where id = $4 and version = $5 and (lease_until is null or lease_until <= $6) " +
        "returning *",
      [leaseUntil, holder, now, id, expectedVersion, now],
    );
  }

  /** Extend a lease we already hold. Fenced by holder AND version. */
  async renewLease(
    fence: Fence,
    leaseUntil: number,
  ): Promise<OperationRow | null> {
    return this.sqlGet<OperationRow>(
      "update operations set lease_until = $1, version = version + 1, updated_at = $2 " +
        "where id = $3 and version = $4 and lease_holder = $5 returning *",
      [leaseUntil, this.now(), fence.id, fence.version, fence.holder],
    );
  }

  /**
   * Any other write to an operation, fenced by holder and version.
   *
   * THERE ARE TWO BOUNDARIES HERE AND THEY ARE NOT THE SAME ONE.
   *
   *   TIME fences the right to BEGIN remote work. `RemoteBudget` caps itself by
   *   `lease_until - LEASE_SAFETY_MS`, so once the lease is spent no call can
   *   start. That is what "only the leaseholder acts" means.
   *
   *   The VERSION/HOLDER token fences whether a late RESULT may be recorded. If
   *   another holder adopted, or a deadline flag landed, or anything else
   *   touched the row, the version has moved and the old result is refused.
   *
   * So an expired holder that nobody has adopted yet may still write down what
   * it did while it legitimately held the lease. Requiring the lease to still be
   * live at write time would discard valid evidence without preventing a single
   * conflicting write - the version predicate already prevents those - and the
   * evidence is often the record of a real remote effect that the next holder
   * would otherwise have to rediscover.
   *
   * A losing holder gets null and must re-read. It must not retry the write.
   */
  async casOperation(
    fence: Fence,
    patch: Partial<{
      status: OperationStatus;
      attempt: number;
      next_attempt_at: number;
      lease_until: number | null;
      lease_holder: string | null;
      inactivity_deadline_at: number;
      absolute_deadline_at: number;
      evidence: unknown;
      evidence_at: number;
      inactivity_flagged: number;
      absolute_flagged: number;
    }>,
  ): Promise<OperationRow | null> {
    const sets: string[] = [];
    const args: SqlArgs = [];
    for (const [k, v] of Object.entries(patch)) {
      args.push(
        k === "evidence"
          ? JSON.stringify(v ?? {})
          : (v as string | number | null),
      );
      sets.push(`${k} = $${args.length}`);
    }
    args.push(this.now());
    sets.push(`updated_at = $${args.length}`);
    return this.sqlGet<OperationRow>(
      `update operations set ${sets.join(", ")}, version = version + 1 ` +
        `where id = $${args.length + 1} and version = $${args.length + 2} ` +
        `and lease_holder = $${args.length + 3} returning *`,
      [...args, fence.id, fence.version, fence.holder],
    );
  }

  /**
   * Mark an operation as having blown ONE of its deadlines. Version CAS,
   * deliberately without a holder predicate: the caller has already established
   * that nobody holds this row, and the version is what makes a concurrent
   * flagger re-read rather than double-raise. It writes no status - a deadline
   * flags, it never concludes.
   *
   * The two deadlines flag separately because they clear differently: new
   * evidence answers an inactivity flag, and nothing except the operation
   * finishing answers a crossed absolute ceiling.
   */
  async flagDeadline(
    id: string,
    expectedVersion: number,
    which: "inactivity" | "absolute",
    now: number = this.now(),
  ): Promise<OperationRow | null> {
    const column =
      which === "absolute" ? "absolute_flagged" : "inactivity_flagged";
    // The LEASE PREDICATE is in the SQL, not in a check the caller made
    // earlier. Reading "unleased" and then flagging is a check-then-act: a
    // holder can lease in between, and the flag would bump the version out from
    // under a fence that is already at a remote seam.
    return this.sqlGet<OperationRow>(
      `update operations set ${column} = 1, version = version + 1, ` +
        `updated_at = $1 where id = $2 and version = $3 and ${column} = 0 ` +
        "and (lease_until is null or lease_until <= $4) returning *",
      [now, id, expectedVersion, now],
    );
  }

  // -------------------------------------------------------------- intents

  async getIntent(intentId: string): Promise<IntentRow | null> {
    return this.sqlGet<IntentRow>(
      "select * from create_intents where intent_id = $1",
      [intentId],
    );
  }

  async listIntents(): Promise<IntentRow[]> {
    return this.sqlAll<IntentRow>(
      "select * from create_intents order by latched_at",
    );
  }

  /**
   * Record what a create turned out to do. It never relaxes the latch: there is
   * no statement anywhere that writes state='intended' except the INSERT in
   * create-latch.ts, so a row can never return to a state that permits a call.
   */
  async casIntent(
    intentId: string,
    expectedVersion: number,
    patch: Partial<Pick<IntentRow, "state" | "provider_id" | "reason">>,
  ): Promise<IntentRow | null> {
    if (patch.state === "intended") {
      throw new Error("an intent may never be returned to the intended state");
    }
    const sets: string[] = [];
    const args: SqlArgs = [];
    for (const [k, v] of Object.entries(patch)) {
      args.push(v);
      sets.push(`${k} = $${args.length}`);
    }
    return this.sqlGet<IntentRow>(
      `update create_intents set ${sets.join(", ")}, version = version + 1 ` +
        `where intent_id = $${args.length + 1} and version = $${args.length + 2} ` +
        "returning *",
      [...args, intentId, expectedVersion],
    );
  }

  // ------------------------------------------------------------ liveness

  async getLiveness(instanceId: string): Promise<LivenessRow | null> {
    return this.sqlGet<LivenessRow>(
      "select * from instance_liveness where instance_id = $1",
      [instanceId],
    );
  }

  /**
   * Create the row if this office has never been probed. Conditional INSERT
   * rather than a SELECT in front of one: two ticks starting together must not
   * both insert, and the primary key is what decides that.
   */
  async ensureLiveness(instanceId: string, dueAt: number): Promise<void> {
    const ts = this.now();
    try {
      await this.recoverable(() =>
        this.sqlRun(
          "insert into instance_liveness (instance_id, rung, strikes, checked_at, " +
            "next_check_at, claim_until, claim_holder, version, created_at, updated_at) " +
            "select $1, 'unknown', 0, null, $2, null, null, 1, $3, $4 " +
            "where not exists (select 1 from instance_liveness where instance_id = $5)",
          [instanceId, dueAt, ts, ts, instanceId],
        ),
      );
    } catch (err) {
      // THE `where not exists` IS NOT THE ARBITER, the primary key is. Under
      // read committed two first probes can both find the row absent in the
      // same instant, and one of them then loses to the key - so the conditional
      // insert is the fast path and this is the race. The previous engine's
      // single writer hid it: the loser re-evaluated its own condition after the
      // winner had committed and quietly did nothing.
      if (!isUniqueViolation(err)) throw err;
      // "Ensure" promises the row EXISTS, not that we made it. Only the row
      // being there discharges that; anything else is somebody else's failure
      // wearing this one's error code.
      if (!(await this.getLiveness(instanceId))) throw err;
    }
  }

  /**
   * Take the right to probe this office, if it is due and nobody else holds it.
   *
   * The due test and the claim are ONE statement on purpose. Reading "due" and
   * then claiming is a check-then-act: two ticks can both read due, both probe,
   * and both count the same failure - which is exactly the double-counted strike
   * this row exists to prevent. A caller that gets null does not probe.
   */
  async claimLiveness(
    instanceId: string,
    holder: string,
    claimUntil: number,
    now: number,
  ): Promise<LivenessRow | null> {
    return this.sqlGet<LivenessRow>(
      "update instance_liveness set claim_until = $1, claim_holder = $2, " +
        "version = version + 1, updated_at = $3 where instance_id = $4 " +
        "and next_check_at <= $5 and (claim_until is null or claim_until <= $6) " +
        "returning *",
      [claimUntil, holder, now, instanceId, now, now],
    );
  }

  /**
   * Write a probe's result, fenced by the version AND the holder that claimed
   * it. A holder that lost its claim writes nothing rather than adding its
   * strike on top of the winner's.
   */
  async recordLiveness(
    instanceId: string,
    expectedVersion: number,
    holder: string,
    patch: { rung: string; strikes: number; checkedAt: number; nextAt: number },
  ): Promise<LivenessRow | null> {
    return this.sqlGet<LivenessRow>(
      "update instance_liveness set rung = $1, strikes = $2, checked_at = $3, " +
        "next_check_at = $4, claim_until = null, claim_holder = null, " +
        "version = version + 1, updated_at = $5 where instance_id = $6 " +
        "and version = $7 and claim_holder = $8 returning *",
      [
        patch.rung,
        patch.strikes,
        patch.checkedAt,
        patch.nextAt,
        this.now(),
        instanceId,
        expectedVersion,
        holder,
      ],
    );
  }

  /**
   * Put off this office's next check without taking a reading: next_check_at
   * moves and the claim is released, while rung, strikes and checked_at stay
   * as they were. Fenced like recordLiveness.
   */
  async deferLiveness(
    instanceId: string,
    expectedVersion: number,
    holder: string,
    nextAt: number,
  ): Promise<LivenessRow | null> {
    return this.sqlGet<LivenessRow>(
      "update instance_liveness set next_check_at = $1, claim_until = null, " +
        "claim_holder = null, version = version + 1, updated_at = $2 " +
        "where instance_id = $3 and version = $4 and claim_holder = $5 " +
        "returning *",
      [nextAt, this.now(), instanceId, expectedVersion, holder],
    );
  }

  // ---------------------------------------------- certificate-contact checks

  /** Claim this live office's daily check without touching its lifecycle CAS. */
  async claimCertificateContactCheck(
    instanceId: string,
    holder: string,
    claimUntil: number,
    now: number,
  ): Promise<InstanceRow | null> {
    return this.sqlGet<InstanceRow>(
      "update instances set certificate_contact_claim_until = $1, " +
        "certificate_contact_claim_holder = $2, certificate_contact_version = " +
        "coalesce(certificate_contact_version, 0) + 1, updated_at = $3 where id = $4 " +
        "and service_state = 'live' and (certificate_contact_next_check_at is null " +
        "or certificate_contact_next_check_at <= $5) and " +
        "(certificate_contact_claim_until is null or certificate_contact_claim_until <= $6) " +
        "returning *",
      [claimUntil, holder, now, instanceId, now, now],
    );
  }

  /** Advance even after a failed check; tomorrow is the explicit retry cadence. */
  async completeCertificateContactCheck(
    instanceId: string,
    expectedVersion: number,
    holder: string,
    nextAt: number,
  ): Promise<InstanceRow | null> {
    return this.sqlGet<InstanceRow>(
      "update instances set certificate_contact_next_check_at = $1, " +
        "certificate_contact_claim_until = null, certificate_contact_claim_holder = null, " +
        "certificate_contact_version = certificate_contact_version + 1, updated_at = $2 " +
        "where id = $3 and certificate_contact_version = $4 " +
        "and certificate_contact_claim_holder = $5 returning *",
      [nextAt, this.now(), instanceId, expectedVersion, holder],
    );
  }

  // ------------------------------------------------------------ welcome mail

  /**
   * Start the welcome series of an office that has just gone from provisioning
   * to live. One statement, so it cannot fail the transition it runs in: an
   * office with no reservation inserts nothing, and a second call changes
   * nothing. A later office of the same account gets tips 0 and inherits the
   * account's opt-out.
   */
  async recordFirstLive(instanceId: string, now: number): Promise<void> {
    await this.sqlRun(
      "insert into welcome_mails (instance_id, account_id, live_at, tips, next_step, " +
        "next_due_at, unsubscribe_token, opted_out_at, version, created_at, updated_at) " +
        "select n.instance_id, n.account_id, $2, case when exists (select 1 from welcome_mails w " +
        "where w.account_id = n.account_id) then 0 else 1 end, 0, $2, $3, " +
        "(select min(w.opted_out_at) from welcome_mails w where w.account_id = n.account_id), " +
        "0, $2, $2 from name_reservations n where n.instance_id = $1 " +
        "order by n.created_at, n.name limit 1 on conflict (instance_id) do nothing",
      [instanceId, now, randomBytes(32).toString("base64url")],
    );
  }

  async getWelcomeMail(instanceId: string): Promise<WelcomeMailRow | null> {
    return this.sqlGet<WelcomeMailRow>(
      "select * from welcome_mails where instance_id = $1",
      [instanceId],
    );
  }

  /** The rows the send pass handles at `now`: the same predicate as the
   * schedule's welcome-mail clause, with the same count of approved mails. */
  async dueWelcomeMails(
    now: number,
    approved: number = WELCOME_MAILS_APPROVED,
  ): Promise<WelcomeMailRow[]> {
    return this.sqlAll<WelcomeMailRow>(
      "select * from welcome_mails where next_due_at <= $1 and opted_out_at is null " +
        `and ${welcomeStepSendable(approved)} order by next_due_at, instance_id`,
      [now],
    );
  }

  /** Move a row to its next step. Null when the version moved or the account
   * opted out since the read: the caller then does not send. */
  async advanceWelcomeMail(
    instanceId: string,
    expectedVersion: number,
    next: { next_step: number; next_due_at: number | null },
  ): Promise<WelcomeMailRow | null> {
    return this.sqlGet<WelcomeMailRow>(
      "update welcome_mails set next_step = $1, next_due_at = $2, version = version + 1, " +
        "updated_at = $3 where instance_id = $4 and version = $5 and opted_out_at is null " +
        "returning *",
      [
        next.next_step,
        next.next_due_at,
        this.now(),
        instanceId,
        expectedVersion,
      ],
    );
  }

  /** Opt out every row of the token's account. Returns the rows changed; an
   * unknown token changes none. A second opt-out keeps the first moment. */
  async unsubscribeWelcomeMail(token: string, now: number): Promise<number> {
    const rows = await this.sqlAll<{ instance_id: string }>(
      "update welcome_mails set opted_out_at = coalesce(opted_out_at, $2), " +
        "next_due_at = null, version = version + 1, updated_at = $2 " +
        "where account_id = (select account_id from welcome_mails where unsubscribe_token = $1) " +
        "returning instance_id",
      [token, now],
    );
    return rows.length;
  }

  // ------------------------------------------------------------- audit

  /**
   * Append one classified event. Must run inside a transaction: an audit row is
   * half of a state transition, not a log line that happens to be nearby.
   */
  async appendAudit(
    ev: Omit<AuditRow, "seq" | "ts"> & { ts?: number },
  ): Promise<AuditRow> {
    if (!this.inTransaction()) {
      throw new Error("appendAudit must run inside a transaction");
    }
    const seq = await this.nextSeq("audit");
    const ts = ev.ts ?? this.now();
    await this.sqlRun(
      "insert into audit_events (seq, ts, actor, instance_id, action, target, outcome, detail) " +
        "values ($1, $2, $3, $4, $5, $6, $7, $8)",
      [
        seq,
        ts,
        ev.actor,
        ev.instance_id,
        ev.action,
        ev.target,
        ev.outcome,
        ev.detail ?? null,
      ],
    );
    return { ...ev, seq, ts, detail: ev.detail ?? null };
  }

  async auditEvents(): Promise<AuditRow[]> {
    return this.sqlAll<AuditRow>("select * from audit_events order by seq");
  }

  // --------------------------------------------------------- attention

  async openReasons(instanceId: string): Promise<AttentionReasonRow[]> {
    return this.sqlAll<AttentionReasonRow>(
      "select * from attention_reasons where instance_id = $1 and cleared_at is null " +
        "order by raised_at",
      [instanceId],
    );
  }

  async allOpenReasons(): Promise<AttentionReasonRow[]> {
    return this.sqlAll<AttentionReasonRow>(
      "select * from attention_reasons where cleared_at is null " +
        "order by raised_at, id",
    );
  }

  async allReasons(instanceId: string): Promise<AttentionReasonRow[]> {
    return this.sqlAll<AttentionReasonRow>(
      "select * from attention_reasons where instance_id = $1 order by raised_at",
      [instanceId],
    );
  }

  async insertReason(row: Omit<AttentionReasonRow, "version">): Promise<void> {
    await this.sqlRun(
      "insert into attention_reasons (id, instance_id, source_op_id, reason_class, reason, " +
        "severity, raised_at, cleared_at, acknowledged_at, acknowledged_by, version) " +
        "values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 1)",
      [
        row.id,
        row.instance_id,
        row.source_op_id,
        row.reason_class,
        row.reason,
        row.severity,
        row.raised_at,
        row.cleared_at,
        row.acknowledged_at,
        row.acknowledged_by,
      ],
    );
  }

  /** Version CAS, like every other transition. A loser re-reads. */
  async clearReason(
    id: string,
    expectedVersion: number,
    at: number,
  ): Promise<AttentionReasonRow | null> {
    return this.sqlGet<AttentionReasonRow>(
      "update attention_reasons set cleared_at = $1, version = version + 1 " +
        "where id = $2 and version = $3 and cleared_at is null returning *",
      [at, id, expectedVersion],
    );
  }

  async acknowledgeReasons(
    instanceId: string,
    at: number,
    by: string,
  ): Promise<number> {
    // Acknowledging is NOT clearing: cleared_at is deliberately untouched, so
    // the instance keeps reporting needs_operator until the condition itself
    // goes away. Each row is a version CAS; a row that moved under us is left
    // for the caller to re-read rather than overwritten.
    const ack = (id: string, version: number) =>
      this.sqlGet<AttentionReasonRow>(
        "update attention_reasons set acknowledged_at = $1, acknowledged_by = $2, " +
          "version = version + 1 where id = $3 and version = $4 and cleared_at is null " +
          "returning *",
        [at, by, id, version],
      );

    let acked = 0;
    for (const row of await this.openReasons(instanceId)) {
      if (row.acknowledged_at !== null) continue;
      if (await ack(row.id, row.version)) {
        acked++;
        continue;
      }
      // A loser RE-READS and decides from current state rather than skipping.
      // The row may have been cleared (nothing to acknowledge), already
      // acknowledged by someone else (nothing to do), or simply moved.
      const fresh = await this.sqlGet<AttentionReasonRow>(
        "select * from attention_reasons where id = $1",
        [row.id],
      );
      if (!fresh || fresh.cleared_at !== null) continue;
      if (fresh.acknowledged_at !== null) continue;
      if (await ack(fresh.id, fresh.version)) acked++;
    }
    return acked;
  }

  /**
   * Rewrite the instance's persisted attention summary from its still-open
   * reasons.
   *
   * The columns are written, not computed at read time - the design wants
   * attention persisted so an operator-facing reason outlives the operation that
   * caused it. What is recomputed is only WHICH open reason the summary names,
   * which is how an installer deadline can never overwrite an open revocation
   * failure: it cannot reach that row, and the summary takes the highest
   * severity among everything still open.
   */
  async refreshAttentionSummary(
    instanceId: string,
    /** The version the CALLER read. Passing it in is what makes this a real
     * compare-and-swap rather than a read-and-write that happens to be inside a
     * transaction: a caller working from a stale copy loses here and has to
     * re-read, instead of silently overwriting whoever won. */
    expectedVersion: number,
  ): Promise<InstanceRow> {
    const open = await this.openReasons(instanceId);
    const inst = await this.getInstance(instanceId);
    if (!inst) throw new Error(`no instance ${instanceId} to summarise`);

    // A version CAS like every other transition. It runs inside a write
    // transaction, so a loser here means the row genuinely moved under us -
    // which must roll the transition back rather than overwrite the winner.
    const write = async (sql: string, args: SqlArgs): Promise<InstanceRow> => {
      const row = await this.sqlGet<InstanceRow>(sql, [
        ...args,
        this.now(),
        instanceId,
        expectedVersion,
      ]);
      if (!row) {
        throw new Error(
          `instance ${instanceId} moved while its attention summary was being ` +
            `written; refusing to overwrite the winner`,
        );
      }
      return row;
    };

    if (open.length === 0) {
      return write(
        "update instances set attention_state = 'clear', attention_reason = null, " +
          "attention_severity = null, attention_raised_at = null, acknowledged_at = null, " +
          "acknowledged_by = null, version = version + 1, updated_at = $1 " +
          "where id = $2 and version = $3 returning *",
        [],
      );
    }
    const worst = open.reduce((a, b) =>
      SEVERITY_RANK[b.severity] > SEVERITY_RANK[a.severity] ? b : a,
    );
    // Acknowledged only when EVERY open reason has been seen; a new reason
    // arriving after an ack puts the instance back to unacknowledged.
    const allAcked = open.every((r) => r.acknowledged_at !== null);
    const ackedAt = allAcked
      ? Math.max(...open.map((r) => r.acknowledged_at ?? 0))
      : null;
    const ackedBy = allAcked
      ? (open.find((r) => r.acknowledged_at === ackedAt)?.acknowledged_by ??
        null)
      : null;
    return write(
      "update instances set attention_state = 'needs_operator', attention_reason = $1, " +
        "attention_severity = $2, attention_raised_at = $3, acknowledged_at = $4, " +
        "acknowledged_by = $5, version = version + 1, updated_at = $6 " +
        "where id = $7 and version = $8 returning *",
      [worst.reason, worst.severity, worst.raised_at, ackedAt, ackedBy],
    );
  }
}
