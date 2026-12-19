// What the open-time schema check can actually see, and what it refuses.
//
// The check exists to stop this build running against a database of the wrong
// shape. It used to ask `information_schema.columns`, which shows a role only
// the objects it holds a privilege on - so on the deployment it matters for, a
// least-privileged runtime role, it inspected the tables it was granted and
// SILENTLY SKIPPED every other one. `stripe_events` was granted to neither
// runtime role at the time, so the column it checks there was never checked in
// production at all. The same clause skipped a table that was not there, because
// "zero columns" and "no such table" are the same answer from that view.
//
// Every case below is therefore run AS A LEAST-PRIVILEGED ROLE, because that is
// the session whose answer was wrong. The owner sees everything and would pass
// either implementation.
//
// LOCAL ENGINE ONLY: these create roles and mutilate schemas.

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import pg from "pg";
import { PROVISIONER_GRANTS, type TableGrant } from "./roles.ts";
import {
  migrateHostedCancellationPolicy,
  migrateMultiOfficeReservations,
  migrateSignupAttribution,
  migrateWelcomeMailsTable,
} from "./bootstrap.ts";
import { PRODUCT_TABLES, Store } from "./store.ts";
import {
  LOCAL_DATABASE_URL,
  TARGET_IS_LOCAL,
  quoteIdentifier,
  freshDsn,
  PG_TEST_HOOK_TIMEOUT_MS,
  releaseTestStores,
} from "./testing/pg.ts";
import {
  dropLeastPrivilegedRoles,
  leastPrivilegedDsn,
  schemaOf,
} from "./testing/least-privilege.ts";

const suite = TARGET_IS_LOCAL ? describe : describe.skip;

const admin = new pg.Pool({
  connectionString: LOCAL_DATABASE_URL,
  max: 2,
  connectionTimeoutMillis: 5_000,
});
admin.on("error", () => {});

afterEach(async () => {
  await releaseTestStores();
}, PG_TEST_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await dropLeastPrivilegedRoles();
  await admin.end().catch(() => {});
}, PG_TEST_HOOK_TIMEOUT_MS);

/** A bootstrapped schema, and a DSN for a role holding exactly the
 * provisioner's matrix on it. Both come back: the tests mutilate the schema
 * through the owner and then open as the role. */
async function bootstrappedAndRole(
  grants: readonly TableGrant[] = PROVISIONER_GRANTS,
): Promise<{
  ownerDsn: string;
  roleDsn: string;
  schema: string;
}> {
  // FRESH, and dropped rather than recycled: these cases drop columns and
  // tables, and a recycled schema would carry the damage into whatever test
  // took it next.
  const ownerDsn = await freshDsn();
  await (await Store.open(ownerDsn)).close();
  const roleDsn = await leastPrivilegedDsn({ dsn: ownerDsn, grants });
  return { ownerDsn, roleDsn, schema: schemaOf(ownerDsn) };
}

/** "opened", or the refusal's message. A store that opens is closed. */
async function openOrRefusal(dsn: string): Promise<string> {
  return await Store.openRuntime(dsn).then(
    async (store) => {
      await store.close();
      return "opened";
    },
    (err: Error) => err.message,
  );
}

/**
 * The provisioner's matrix MINUS `stripe_events`, so the no-privilege case has
 * a table to stand on.
 *
 * It used to use the production matrix directly, because `stripe_events` was
 * granted to neither runtime role. That stopped being true on 2026-08-20, when
 * the provisioner began serving the Stripe webhook and was granted the event
 * journal - and the case silently changed meaning, because its "role cannot
 * read this" premise now failed. Deriving the grant set here keeps the property
 * under test (the catalog answers for a table the session cannot read) from
 * depending on which tables a production role happens to hold this month.
 */
const GRANTS_WITHOUT_STRIPE_EVENTS = PROVISIONER_GRANTS.filter(
  (grant) => grant.table !== "stripe_events",
);

suite("the schema check reads the catalog, not the privilege view", () => {
  test("a least-privileged role refuses the legacy account uniqueness constraint", async () => {
    const { ownerDsn, roleDsn } = await bootstrappedAndRole();
    const owner = new pg.Pool({ connectionString: ownerDsn, max: 1 });
    owner.on("error", () => {});
    try {
      await owner.query(
        "alter table name_reservations add constraint legacy_one_office unique (account_id)",
      );
      await expect(Store.openRuntime(roleDsn)).rejects.toThrow(
        /multi-office owner migration/,
      );
    } finally {
      await owner.end().catch(() => {});
    }
  });

  test("the multi-office migration preserves rows and is idempotent", async () => {
    const ownerDsn = await freshDsn();
    const store = await Store.open(ownerDsn);
    await store.sqlRun(
      "insert into accounts (id, email, version, created_at, updated_at) " +
        "values ('acct-existing', 'existing@example.com', 1, 1, 1)",
    );
    await store.sqlRun(
      "insert into name_reservations " +
        "(name, id, account_id, instance_id, plan, version, created_at, updated_at) " +
        "values ('test-nil', 'res-existing', 'acct-existing', 'inst-existing', 'office', 1, 1, 1)",
    );
    await store.sqlRun(
      "alter table name_reservations add constraint legacy_one_office unique (account_id)",
    );
    await store.close();

    await migrateMultiOfficeReservations(ownerDsn);
    await migrateMultiOfficeReservations(ownerDsn);

    const migrated = await Store.open(ownerDsn);
    expect(
      await migrated.sqlAll<{ name: string }>(
        "select name from name_reservations order by name",
      ),
    ).toEqual([{ name: "test-nil" }]);
    await migrated.sqlRun(
      "insert into name_reservations " +
        "(name, id, account_id, instance_id, plan, version, created_at, updated_at) " +
        "values ('test-nil-two', 'res-second', 'acct-existing', 'inst-second', 'office', 1, 2, 2)",
    );
    await expect(
      migrated.sqlRun(
        "insert into name_reservations " +
          "(name, id, account_id, instance_id, plan, version, created_at, updated_at) " +
          "values ('test-nil', 'res-collision', 'acct-existing', 'inst-third', 'office', 1, 3, 3)",
      ),
    ).rejects.toMatchObject({ code: "23505" });
    await migrated.close();
  });

  // THE ONE THAT WAS VOID. Under the privilege view, a role holding nothing on
  // `stripe_events` saw zero columns for it and skipped the check - which was
  // the deployed provisioner's own situation until it began serving the Stripe
  // webhook. The catalog answers for a table the session cannot read a single
  // row of, which is what makes the check mean something in production.
  test("a table the role holds NO privilege on is still inspected", async () => {
    const { ownerDsn, roleDsn, schema } = await bootstrappedAndRole(
      GRANTS_WITHOUT_STRIPE_EVENTS,
    );
    // Proof of the premise, not an assumption: this role cannot select from it.
    const asRole = new pg.Pool({ connectionString: roleDsn, max: 1 });
    asRole.on("error", () => {});
    try {
      const refusal = await asRole.query("select 1 from stripe_events").then(
        () => null,
        (err: unknown) => err,
      );
      expect(refusal).toEqual(expect.objectContaining({ code: "42501" }));
    } finally {
      await asRole.end().catch(() => {});
    }

    await admin.query(
      `alter table ${quoteIdentifier(schema)}.stripe_events drop column type`,
    );
    await expect(Store.openRuntime(roleDsn)).rejects.toThrow(
      /stripe_events has no type column/,
    );
    // And the owner, whose privilege view showed the column all along, refuses
    // for the same reason - the check no longer depends on who is asking.
    await expect(Store.openRuntime(ownerDsn)).rejects.toThrow(
      /stripe_events has no type column/,
    );
  });

  // One schema, each column renamed away and back: the check reads names, so a
  // renamed column is a missing one. owner-migrations.test.ts owns the repair.
  test("each pinned column refuses by name when it is missing", async () => {
    const { roleDsn, schema } = await bootstrappedAndRole();
    for (const [table, column] of [
      ["operations", "absolute_flagged"],
      ["accounts", "is_operator"],
      ["accounts", "session_epoch"],
      ["accounts", "removed_google_subject_hash"],
      ["instances", "customer_ssh_key"],
      ["instances", "certificate_contact_next_check_at"],
      ["name_reservations", "checkout_session_id"],
      ["name_reservations", "utm_source"],
      ["name_reservations", "utm_campaign"],
      ["name_reservations", "referrer_host"],
      ["name_reservations", "landing_path"],
      ["subscriptions", "ended_at"],
      ["subscriptions", "canceled_at"],
      ["subscriptions", "cancellation_reason"],
      ["subscriptions", "cancellation_policy"],
      ["subscriptions", "stripe_refresh_at"],
    ]) {
      const t = `${quoteIdentifier(schema)}.${table}`;
      await admin.query(`alter table ${t} rename column ${column} to gone`);
      const refusal = await openOrRefusal(roleDsn);
      await admin.query(`alter table ${t} rename column gone to ${column}`);
      expect([column, refusal]).toEqual([
        column,
        expect.stringContaining(`${table} has no ${column} column`),
      ]);
    }
    // Every rename was undone, so the same schema opens again.
    expect(await openOrRefusal(roleDsn)).toBe("opened");
  });

  test("runtime refuses a missing welcome series table until the owner migration", async () => {
    const { ownerDsn, roleDsn, schema } = await bootstrappedAndRole();
    await admin.query(
      `drop table ${quoteIdentifier(schema)}.welcome_mails cascade`,
    );
    const refusal = await Store.openRuntime(roleDsn).then(
      () => "opened",
      (err: Error) => err.message,
    );
    expect(refusal).toContain("has no welcome_mails table");
    await migrateWelcomeMailsTable(ownerDsn);
    await migrateWelcomeMailsTable(ownerDsn);
    const store = await Store.openRuntime(roleDsn);
    await store.close();
  });

  // Both halves of the signup source schema, each missing on its own: the
  // columns on a database that has the table, and the table on one that has
  // the columns. The migration repairs either and is a no-op the second time.
  test("runtime refuses a missing signup source schema until the owner migration", async () => {
    const { ownerDsn, roleDsn, schema } = await bootstrappedAndRole();
    const q = quoteIdentifier(schema);
    await admin.query(
      `alter table ${q}.name_reservations drop column utm_source, ` +
        "drop column utm_campaign, drop column referrer_host, drop column landing_path",
    );
    expect(await openOrRefusal(roleDsn)).toContain(
      "name_reservations has no utm_source column",
    );
    await migrateSignupAttribution(ownerDsn);
    expect(await openOrRefusal(roleDsn)).toBe("opened");

    await admin.query(`drop table ${q}.first_paid_checkouts cascade`);
    expect(await openOrRefusal(roleDsn)).toContain(
      "has no first_paid_checkouts table",
    );
    await migrateSignupAttribution(ownerDsn);
    await migrateSignupAttribution(ownerDsn);
    expect(await openOrRefusal(roleDsn)).toBe("opened");
  });

  test("runtime separately refuses a missing provider-ID unique index", async () => {
    const { roleDsn, schema } = await bootstrappedAndRole();
    await admin.query(
      `drop index ${quoteIdentifier(schema)}.provider_assets_provider_id_unique`,
    );
    await expect(Store.openRuntime(roleDsn)).rejects.toThrow(
      /no valid unique provider-ID index/,
    );
  });

  test("cancellation migration keeps its first cutover on a rerun", async () => {
    const { ownerDsn, schema } = await bootstrappedAndRole();
    await migrateHostedCancellationPolicy(ownerDsn, { cutover: 111 });
    await migrateHostedCancellationPolicy(ownerDsn, { cutover: 222 });
    const result = await admin.query<{ value: string }>(
      `select value from ${quoteIdentifier(schema)}.schema_meta ` +
        `where key = 'hosted_cancellation_policy_cutover_ms'`,
    );
    expect(result.rows[0]?.value).toBe("111");
  });

  // Every table in the roster, one at a time: a roster entry that is never
  // asked about is a boot that works and a first use that fails - the shape of
  // the 2026-08-12 incident, on `name_reservations`, a table with no required
  // column of its own. A missing table used to pass for everyone: it answers
  // zero columns exactly as an unprivileged one does.
  test("every table in the product roster is asked about", async () => {
    const { roleDsn, schema } = await bootstrappedAndRole();
    const q = quoteIdentifier(schema);
    for (const table of PRODUCT_TABLES) {
      await admin.query(`alter table ${q}.${table} rename to gone`);
      const refusal = await openOrRefusal(roleDsn);
      await admin.query(`alter table ${q}.gone rename to ${table}`);
      expect([table, refusal]).toEqual([
        table,
        expect.stringContaining(`has no ${table} table`),
      ]);
    }
    expect(await openOrRefusal(roleDsn)).toBe("opened");
  });

  // A VIEW IS NOT A TABLE. Something carrying the right name and the right
  // column names is not something a statement can write to, and a check that
  // accepted it would report a database this build can run against when it
  // cannot.
  test("a view wearing a required table's name refuses", async () => {
    const { roleDsn, schema } = await bootstrappedAndRole();
    const q = quoteIdentifier(schema);
    await admin.query(`drop table ${q}.stripe_events cascade`);
    await admin.query(
      `create view ${q}.stripe_events as select 'x'::text as id, 'y'::text as type`,
    );
    await expect(Store.openRuntime(roleDsn)).rejects.toThrow(
      /has no stripe_events table/,
    );
  });

  // The check runs on the runtime path, which may write NOTHING - not a table,
  // not an index, not the audit seed.
  test("a least-privileged role opens a current database, and the check writes nothing", async () => {
    const { roleDsn, schema } = await bootstrappedAndRole();
    const before = await admin.query<{ n: string }>(
      "select count(*)::text as n from pg_class c join pg_namespace n " +
        "on n.oid = c.relnamespace where n.nspname = $1",
      [schema],
    );
    const store = await Store.openRuntime(roleDsn);
    await store.close();
    const after = await admin.query<{ n: string }>(
      "select count(*)::text as n from pg_class c join pg_namespace n " +
        "on n.oid = c.relnamespace where n.nspname = $1",
      [schema],
    );
    expect(after.rows[0]?.n).toBe(before.rows[0]?.n);
  });
});
