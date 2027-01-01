// An operator's second order for an office whose order the provider refused
// (task 42de482e): when it is allowed, that it can never buy a second server,
// and that the setup goes on from it.
//
// Orders run through the real sign-up, gate, tick, handlers, coordinator and
// Contabo adapter, as the provisioner's own role, against a Contabo that
// answers as each case says. LOCAL ENGINE ONLY: that role exists only there.

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DATABASE_IDENTITY_ENV } from "./boot.ts";
import { writeDatabaseIdentity } from "./bootstrap.ts";
import { ContaboAdapter } from "./contabo/adapter.ts";
import { CONTABO_AUTH_URL, TokenProvider } from "./contabo/auth.ts";
import { ContaboHttp } from "./contabo/http.ts";
import { CreateCoordinator } from "./create-coordinator.ts";
import { CreateLatch } from "./create-latch.ts";
import { createInstanceHandler, waitForAddressHandler } from "./handlers.ts";
import { deadlinesFor } from "./operations.ts";
import {
  orderAgain,
  planOrderAgain,
  type OrderAgainDeps,
  type OrderAgainPlan,
  type OrderAgainRefusalCode,
} from "./order-again.ts";
import { sweepProvisioningStarts } from "./provisioning-start.ts";
import { Reporter } from "./report.ts";
import { PROVISIONER_GRANTS } from "./roles.ts";
import { prepareCreateRun } from "./run-preparation.ts";
import { startSignups } from "./signup-gate-admin.ts";
import { signupGate } from "./signup-gate.ts";
import { accountForDevSignIn, reserveOffice } from "./signup.ts";
import { SpawnExec } from "./ssh.ts";
import type { Store } from "./store.ts";
import { insertSubscription } from "./stripe/billing-store.ts";
import type { ReadResult } from "./stripe/reader.ts";
import type { SubscriptionSnapshot } from "./stripe/shapes.ts";
import {
  dropLeastPrivilegedRoles,
  leastPrivilegedDsn,
} from "./testing/least-privilege.ts";
import {
  openRuntimeTestStoreOn,
  openTestStoreOn,
  PG_TEST_HOOK_TIMEOUT_MS,
  releaseTestStores,
  TARGET_IS_LOCAL,
  testDsn,
} from "./testing/pg.ts";
import { LEASE_MS, Ticker } from "./tick.ts";

const suite = TARGET_IS_LOCAL ? describe : describe.skip;

const temps: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cp-order-again-"));
  temps.push(dir);
  return dir;
}

afterEach(async () => {
  await releaseTestStores();
  for (const dir of temps.splice(0))
    fs.rmSync(dir, { recursive: true, force: true });
}, PG_TEST_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await dropLeastPrivilegedRoles();
}, PG_TEST_HOOK_TIMEOUT_MS);

const OFFICE = "acme";
const SUB = "sub-acme";
const CUSTOMER = "cus-acme";
const HOUR = 3_600_000;
const BY = { by: "sre", reason: "Contabo raised the limit" };

type Reply = { status: number; body?: unknown } | "connection lost";
const REFUSED: Reply = {
  status: 400,
  body: { message: "order limit reached" },
};
const ACCEPTED: Reply = { status: 201, body: { data: [{ instanceId: 7 }] } };

/** Contabo: it answers each order with `order`, and lists `servers`. */
class FakeContabo {
  order: Reply = REFUSED;
  /** The display name of every order it got. */
  orders: string[] = [];
  servers: { instanceId: number; displayName: string }[] = [];
  /** An answer for the list, in place of the filtered servers. */
  list: Reply | null = null;

  fetch = async (url: string, init: RequestInit) => {
    const { pathname, searchParams } = new URL(url);
    let reply: Reply;
    if (url === CONTABO_AUTH_URL)
      reply = {
        status: 200,
        body: { access_token: "contabo-access-token", expires_in: 3600 },
      };
    else if (pathname !== "/v1/compute/instances")
      // One server, by its id.
      reply = {
        status: 200,
        body: {
          data: [
            {
              instanceId: Number(pathname.split("/").at(-1)),
              status: "running",
              ipConfig: { v4: { ip: "192.0.2.7" } },
            },
          ],
        },
      };
    else if (init.method === "POST") {
      this.orders.push(JSON.parse(String(init.body)).displayName);
      reply = this.order;
    } else {
      const data = this.servers.filter(
        (s) => s.displayName === searchParams.get("displayName"),
      );
      reply = this.list ?? {
        status: 200,
        body: { data, _pagination: { totalElements: data.length } },
      };
    }
    if (reply === "connection lost") throw new Error("socket hang up");
    const { status, body } = reply;
    return {
      ok: status < 300,
      status,
      json: () => Promise.resolve(body ?? null),
    };
  };
}

const PAID: SubscriptionSnapshot = {
  id: SUB,
  customerId: CUSTOMER,
  status: "active",
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
  endedAt: null,
  canceledAt: null,
  cancellationReason: null,
  discount: null,
  latestInvoiceId: null,
  metadata: {},
  livemode: false,
};

interface Bed {
  clock: { now: number };
  dsn: string;
  roleDsn: string;
  owner: Store;
  /** The tick loop's store. */
  store: Store;
  /** The operator command's store: another process, the same role. */
  operator: Store;
  instanceId: string;
  contabo: FakeContabo;
  /** What Stripe answers for the subscription; a throw is its error. */
  stripe: { read: () => ReadResult<SubscriptionSnapshot> };
  deps: OrderAgainDeps;
  tick: () => Promise<void>;
}

const paidRow = (
  store: Store,
  instanceId: string,
  accountId: string,
  id = SUB,
) =>
  store.tx(() =>
    insertSubscription(store, {
      id,
      account_id: accountId,
      instance_id: instanceId,
      stripe_customer_id: CUSTOMER,
      status: "active",
      current_period_end: null,
      cancel_at_period_end: 0,
      ended_at: null,
      canceled_at: null,
      cancellation_reason: null,
      discount_percent_off: null,
      discount_coupon_id: null,
      discount_ends_at: null,
      ever_full_discount: 0,
      latest_invoice_id: null,
      payment_failures: 0,
      exhaustion_observed_at: null,
      coupon_grace_until: null,
      episode_id: null,
      last_event_id: null,
      last_event_created: null,
    }),
  );

/** A paid office whose first order waits for the next tick. */
async function paidOffice(): Promise<Bed> {
  const clock = { now: Date.now() };
  const now = () => clock.now;
  const dsn = await testDsn();
  const owner = await openTestStoreOn(dsn, now);
  const roleDsn = await leastPrivilegedDsn({ dsn, grants: PROVISIONER_GRANTS });
  const store = await openRuntimeTestStoreOn(roleDsn, now);
  const operator = await openRuntimeTestStoreOn(roleDsn, now);
  const account = await accountForDevSignIn(owner, `${OFFICE}@example.com`);
  const signup = await reserveOffice(owner, {
    accountId: account.id,
    officeName: OFFICE,
    plan: "office",
  });
  if (!signup.ok) throw new Error(signup.reason);
  const instanceId = signup.reservation.instance_id;
  await paidRow(owner, instanceId, account.id);
  expect(await sweepProvisioningStarts(store, () => true)).toBe(1);

  const contabo = new FakeContabo();
  const adapter = new ContaboAdapter({
    http: new ContaboHttp({
      fetchImpl: contabo.fetch,
      tokens: new TokenProvider(
        { clientId: "c", clientSecret: "s", apiUser: "u", apiPassword: "p" },
        contabo.fetch,
      ),
    }),
    imageId: "image",
    loginUser: "root",
  });
  const dir = tempDir();
  const keys = {
    runsDir: path.join(dir, "runs"),
    keysDir: path.join(dir, "keys"),
  };
  const handlerDeps = {
    ...keys,
    exec: { run: () => Promise.reject(new Error("no ssh here")) },
    reporter: new Reporter({ out: () => {}, err: () => {} }),
    coordinator: new CreateCoordinator(adapter, new CreateLatch(store), store),
    createRequest: (instance: Parameters<typeof prepareCreateRun>[1]) =>
      prepareCreateRun(
        { ...keys, exec: new SpawnExec(), loginUser: "root" },
        instance,
      ),
    getCreatedAsset: (id: string) => adapter.get(id),
  };
  const ticker = new Ticker({
    store,
    handlers: [
      createInstanceHandler(handlerDeps),
      waitForAddressHandler(handlerDeps),
    ],
    holder: "provisioner",
  });
  const stripe: Bed["stripe"] = { read: () => ({ kind: "ok", object: PAID }) };
  return {
    clock,
    dsn,
    roleDsn,
    owner,
    store,
    operator,
    instanceId,
    contabo,
    stripe,
    deps: {
      store: operator,
      find: (intentId) => adapter.find(intentId),
      getSubscription: async () => stripe.read(),
    },
    tick: async () => {
      clock.now += 1_000;
      await ticker.once();
    },
  };
}

/** The same office after Contabo refused its order. */
async function refusedOffice(): Promise<Bed> {
  const b = await paidOffice();
  await b.tick();
  expect(b.contabo.orders).toEqual([stamp(b, 1)]);
  expect((await b.owner.getIntent(intent(b, 1)))?.state).toBe("rejected");
  expect(await openOps(b)).toEqual([await opId(b, 1)]);
  b.clock.now += 1_000;
  return b;
}

const uuid = (b: Bed) => b.instanceId.replace(/^inst-/, "");
const intent = (b: Bed, attempt: number) =>
  `intent-${uuid(b)}${attempt === 1 ? "" : `-r${attempt}`}`;
const stamp = (b: Bed, attempt: number) => `isomux-cp-${intent(b, attempt)}`;

const creates = async (b: Bed) =>
  (await b.owner.operationsFor(b.instanceId)).filter(
    (op) => op.kind === "create_instance",
  );
const opId = async (b: Bed, attempt: number) =>
  (await creates(b))[attempt - 1].id;
/** The operations that open attention names. */
const openOps = async (b: Bed) =>
  (await b.owner.openReasons(b.instanceId)).map((r) => r.source_op_id);

/** Everything an order could write. */
const rows = (b: Bed) =>
  Promise.all(
    [
      "operations",
      "create_intents",
      "attention_reasons",
      "audit_events",
      "instances",
      "provider_assets",
      "subscriptions",
    ].map((t) =>
      b.owner.sqlAll(
        `select row_to_json(t)::text as row from ${t} t order by 1`,
      ),
    ),
  );

async function ready(b: Bed): Promise<OrderAgainPlan> {
  const planned = await planOrderAgain(b.deps, OFFICE);
  if (planned.kind !== "ready")
    throw new Error(`no plan: ${planned.code} ${planned.reason}`);
  return planned.plan;
}

async function ordered(b: Bed): Promise<OrderAgainPlan> {
  const plan = await ready(b);
  const result = await orderAgain(b.operator, plan, BY);
  if (result.kind !== "ordered")
    throw new Error(`no order: ${result.code} ${result.reason}`);
  return plan;
}

const code = (r: { kind: string; code?: OrderAgainRefusalCode }) =>
  r.code ?? r.kind;

/** Waits until a session waits for a lock that `pid` holds, or `done()`. */
async function untilBlockedBy(b: Bed, pid: number, done: () => boolean) {
  const blocked = async () =>
    (await b.owner.sqlGet(
      "select 1 from pg_stat_activity where $1::int = any(pg_blocking_pids(pid))",
      [pid],
    )) !== null;
  while (!done() && !(await blocked())) await Bun.sleep(10);
}
const pidOf = async (store: Store) =>
  (await store.sqlGet<{ pid: number }>("select pg_backend_pid() as pid"))!.pid;

suite("an order after a refusal", () => {
  test("the plan changes nothing; the order then gets the office its server, and the setup goes on", async () => {
    const b = await refusedOffice();
    // Longer than the refused order's deadlines.
    b.clock.now += HOUR;
    const before = await rows(b);
    const refusedIntent = await b.owner.getIntent(intent(b, 1));
    const plan = await ready(b);
    expect(plan).toMatchObject({
      officeName: OFFICE,
      instanceId: b.instanceId,
      attempt: 2,
      refused: [{ intentId: intent(b, 1), operationId: await opId(b, 1) }],
      intentId: intent(b, 2),
      subscriptionId: SUB,
    });
    expect(plan.refused[0].reason).toContain("order limit reached");
    expect(await rows(b)).toEqual(before);

    expect(await orderAgain(b.operator, plan, BY)).toEqual({
      kind: "ordered",
      plan,
    });
    expect(await openOps(b)).toEqual([]);
    const opened = (await creates(b))[1];
    const limits = deadlinesFor("create_instance");
    expect(opened).toMatchObject({
      id: plan.operationId,
      status: "pending",
      inactivity_deadline_at: b.clock.now + limits.inactivityMs,
      absolute_deadline_at: b.clock.now + limits.absoluteMs,
    });
    const audit = (await b.owner.auditEvents()).filter(
      (e) => e.action === "order_again",
    );
    expect(audit.map((e) => [e.actor, e.instance_id])).toEqual([
      [BY.by, b.instanceId],
    ]);
    for (const part of [BY.reason, intent(b, 1), intent(b, 2)])
      expect(JSON.stringify(audit[0])).toContain(part);
    // The command itself orders nothing.
    expect(b.contabo.orders).toHaveLength(1);

    b.contabo.order = ACCEPTED;
    await b.tick();
    expect(b.contabo.orders).toEqual([stamp(b, 1), stamp(b, 2)]);
    expect(await b.owner.assetForInstance(b.instanceId)).toMatchObject({
      provider_id: "7",
    });
    await b.tick();
    expect(
      (await b.owner.operationsFor(b.instanceId)).map((o) => [
        o.kind,
        o.status,
      ]),
    ).toEqual([
      ["create_instance", "failed"],
      ["create_instance", "succeeded"],
      ["wait_for_address", "succeeded"],
      ["wait_for_ssh", "pending"],
    ]);
    expect(await openOps(b)).toEqual([]);
    expect(await b.owner.getIntent(intent(b, 1))).toEqual(refusedIntent);
    expect(b.contabo.orders).toHaveLength(2);
  });

  test("a second refusal tells a person again, by its own name, and a third order can follow", async () => {
    const b = await refusedOffice();
    // So that the next refusal is the one that stops sign-ups.
    await startSignups(b.owner, BY);
    await ordered(b);
    await b.tick();
    expect(b.contabo.orders).toEqual([stamp(b, 1), stamp(b, 2)]);
    expect(await openOps(b)).toEqual([await opId(b, 2)]);
    const gate = await signupGate(b.owner);
    expect(gate.state).toBe("stopped");
    expect(gate.reason).toContain(intent(b, 2));

    const plan = await ordered(b);
    expect(plan.attempt).toBe(3);
    expect(plan.refused.map((r) => r.intentId)).toEqual([
      intent(b, 1),
      intent(b, 2),
    ]);
    b.contabo.order = ACCEPTED;
    await b.tick();
    expect(b.contabo.orders).toEqual([1, 2, 3].map((n) => stamp(b, n)));
    expect(await openOps(b)).toEqual([]);
  });

  test("a second order with an unclear answer allows no third, and its server is found by its own name", async () => {
    const b = await refusedOffice();
    await ordered(b);
    b.contabo.order = "connection lost";
    await b.tick();
    expect(code(await planOrderAgain(b.deps, OFFICE))).toBe("order_unresolved");

    b.contabo.servers = [{ instanceId: 8, displayName: stamp(b, 2) }];
    b.clock.now += HOUR;
    await b.tick();
    expect(await b.owner.assetForInstance(b.instanceId)).toMatchObject({
      provider_id: "8",
    });
    expect(await b.owner.getIntent(intent(b, 1))).toMatchObject({
      state: "rejected",
      provider_id: null,
    });
    expect(b.contabo.orders).toHaveLength(2);
    expect(code(await planOrderAgain(b.deps, OFFICE))).toBe("has_server");
  });

  test("an operation that lost the id of its order sends none", async () => {
    const b = await refusedOffice();
    const plan = await ordered(b);
    await b.owner.sqlRun(
      "update operations set evidence = '{}' where id = $1",
      [plan.operationId],
    );
    b.contabo.order = ACCEPTED;
    await b.tick();
    expect(b.contabo.orders).toHaveLength(1);
    expect((await creates(b))[1].status).toBe("failed");
    expect(await openOps(b)).toEqual([plan.operationId]);
  });
});

// ------------------------------------------------------------------ refusals

/** One fact changes on an office that can be ordered again. */
const update = (sql: string) => (b: Bed) =>
  b.owner.sqlRun(sql.replaceAll(":i", `'${b.instanceId}'`));
const liveOperation = (kind: string) => (b: Bed) =>
  b.owner.enqueue({
    id: `op-${kind}-other`,
    instance_id: b.instanceId,
    kind,
    inactivity_deadline_at: b.clock.now + HOUR,
    absolute_deadline_at: b.clock.now + HOUR,
  });
const stripeSays = (patch: Partial<SubscriptionSnapshot>) => (b: Bed) => {
  b.stripe.read = () => ({ kind: "ok", object: { ...PAID, ...patch } });
};

type Case = [
  code: OrderAgainRefusalCode,
  what: string,
  change: (b: Bed) => unknown,
];

/** Facts in our own rows: the order reads them again in its transaction. */
const ROW_CASES: Case[] = [
  [
    "not_provisioning",
    "the office is suspended",
    update("update instances set service_state = 'suspended' where id = :i"),
  ],
  [
    "has_server",
    "it names a server",
    update(
      "update provider_assets set provider_id = '9' where instance_id = :i",
    ),
  ],
  [
    "has_server",
    "its server row waits for an order",
    update(
      "update provider_assets set asset_state = 'order_pending' where instance_id = :i",
    ),
  ],
  [
    "has_server",
    "it has no server row",
    update("delete from provider_assets where instance_id = :i"),
  ],
  ...(["intended", "ambiguous", "created"] as const).map((state): Case => [
    "order_unresolved",
    `its order is ${state}`,
    update(`update create_intents set state = '${state}'`),
  ]),
  [
    "order_unresolved",
    "its refused order names a server",
    update("update create_intents set provider_id = '9'"),
  ],
  [
    "order_unresolved",
    "its order has no record",
    update("delete from create_intents"),
  ],
  [
    "order_unresolved",
    "the next order has a record already",
    (b) =>
      b.owner.sqlRun(
        "insert into create_intents (intent_id, state, latched_at, plan, region, version) " +
          "values ($1, 'rejected', 1, 'V153', 'EU', 1)",
        [intent(b, 2)],
      ),
  ],
  [
    "operation_live",
    "another operation is live",
    liveOperation("expire_checkout"),
  ],
  [
    "operation_live",
    "the refused operation is live again",
    update("update operations set status = 'running' where instance_id = :i"),
  ],
  [
    "operation_live",
    "a process still holds the refused operation",
    (b) =>
      b.owner.sqlRun(
        "update operations set lease_holder = 'other', lease_until = $1 where instance_id = $2",
        [b.clock.now + 1_000, b.instanceId],
      ),
  ],
  [
    "not_paid",
    "it has no subscription",
    update("update subscriptions set instance_id = null"),
  ],
  [
    "not_paid",
    "a payment is late",
    update("update subscriptions set status = 'past_due'"),
  ],
  [
    "not_paid",
    "the customer cancelled",
    update("update subscriptions set cancel_at_period_end = 1"),
  ],
  [
    "not_paid",
    "the subscription ended",
    update("update subscriptions set ended_at = 1"),
  ],
  [
    "not_paid",
    "it has two paid subscriptions",
    async (b) => {
      const row = await b.owner.sqlGet<{ account_id: string }>(
        "select account_id from subscriptions",
      );
      await paidRow(b.owner, b.instanceId, row!.account_id, "sub-second");
    },
  ],
  [
    "window_closing",
    "less than a day of setup access is left",
    async (b) => {
      const row = (await b.owner.getInstance(b.instanceId))!;
      b.clock.now = row.access_window_expires_at! - 24 * HOUR;
      // A full day is enough.
      await ready(b);
      b.clock.now += 1;
    },
  ],
];

/** Facts that Contabo or Stripe says: only the plan asks for them. */
const REMOTE_CASES: Case[] = [
  [
    "provider_has_order",
    "Contabo has a server of the refused order",
    (b) => {
      b.contabo.servers = [{ instanceId: 9, displayName: stamp(b, 1) }];
    },
  ],
  [
    "provider_has_order",
    "Contabo has two servers of the refused order",
    (b) => {
      b.contabo.servers = [9, 10].map((instanceId) => ({
        instanceId,
        displayName: stamp(b, 1),
      }));
    },
  ],
  [
    "provider_unclear",
    "Contabo cannot list its servers",
    (b) => {
      b.contabo.list = { status: 503 };
    },
  ],
  [
    "provider_unclear",
    "Contabo's list is not complete",
    (b) => {
      b.contabo.list = { status: 200, body: { data: [] } };
    },
  ],
  [
    "stripe_unclear",
    "Stripe does not have the subscription",
    (b) => {
      b.stripe.read = () => ({ kind: "absent" });
    },
  ],
  [
    "stripe_unclear",
    "Stripe does not answer",
    (b) => {
      b.stripe.read = () => ({ kind: "unavailable", reason: "timeout" });
    },
  ],
  [
    "stripe_unclear",
    "Stripe's answer cannot be read",
    (b) => {
      b.stripe.read = () => {
        throw new Error("malformed");
      };
    },
  ],
  [
    "stripe_unclear",
    "Stripe answers with another subscription",
    stripeSays({ id: "sub-other" }),
  ],
  [
    "stripe_unclear",
    "Stripe names another customer",
    stripeSays({ customerId: "cus-other" }),
  ],
  [
    "not_paid",
    "a payment is late at Stripe",
    stripeSays({ status: "past_due" }),
  ],
  [
    "not_paid",
    "Stripe ends the subscription at the period end",
    stripeSays({ cancelAtPeriodEnd: true }),
  ],
  [
    "not_paid",
    "Stripe ends the subscription on a date",
    stripeSays({ canceledAt: 1 }),
  ],
  ["not_paid", "Stripe ended the subscription", stripeSays({ endedAt: 1 })],
];

suite("no order", () => {
  test.each(ROW_CASES)("%s: %s", async (expected, _what, change) => {
    const b = await refusedOffice();
    const plan = await ready(b);
    await change(b);
    const before = await rows(b);
    expect(code(await planOrderAgain(b.deps, OFFICE))).toBe(expected);
    // The fact changed after the plan: the order refuses too.
    expect(code(await orderAgain(b.operator, plan, BY))).toBe(expected);
    expect(await rows(b)).toEqual(before);
  });

  test.each(REMOTE_CASES)("%s: %s", async (expected, _what, change) => {
    const b = await refusedOffice();
    await ready(b);
    await change(b);
    const before = await rows(b);
    expect(code(await planOrderAgain(b.deps, OFFICE))).toBe(expected);
    expect(await rows(b)).toEqual(before);
  });

  test("no_office and no_refused_order: an unknown name, and an office that never ordered", async () => {
    const b = await refusedOffice();
    await ready(b);
    expect(code(await planOrderAgain(b.deps, "other"))).toBe("no_office");
    await b.owner.sqlRun("delete from operations");
    await b.owner.sqlRun("delete from create_intents");
    expect(code(await planOrderAgain(b.deps, OFFICE))).toBe("no_refused_order");
  });

  test("provider_has_order: each refused order is asked for, not only the last", async () => {
    const b = await refusedOffice();
    await ordered(b);
    await b.tick();
    await ready(b);
    for (const attempt of [1, 2]) {
      b.contabo.servers = [{ instanceId: 9, displayName: stamp(b, attempt) }];
      expect([attempt, code(await planOrderAgain(b.deps, OFFICE))]).toEqual([
        attempt,
        "provider_has_order",
      ]);
    }
  });
});

// --------------------------------------------------------------- other actors

suite("an order beside other work", () => {
  test("a plan from before another run's order never gives an order", async () => {
    const b = await refusedOffice();
    const old = await ready(b);
    await ordered(b);
    // The other run's order is open, then refused.
    expect(["operation_live", "order_unresolved"]).toContain(
      code(await orderAgain(b.operator, old, BY)),
    );
    await b.tick();
    expect(b.contabo.orders).toHaveLength(2);
    const before = await rows(b);
    expect(code(await orderAgain(b.operator, old, BY))).toBe("plan_changed");
    expect(await rows(b)).toEqual(before);
    // The office itself can be ordered again, from a new plan.
    expect((await ready(b)).attempt).toBe(3);
  });

  test("a plan for a subscription that another one replaced gives no order", async () => {
    const b = await refusedOffice();
    const plan = await ready(b);
    await b.owner.sqlRun("update subscriptions set id = 'sub-new'");
    expect(code(await orderAgain(b.operator, plan, BY))).toBe("plan_changed");
    expect(await creates(b)).toHaveLength(1);
  });

  test("two runs at the same time give one order", async () => {
    const b = await refusedOffice();
    const plan = await ready(b);
    // The first run, held inside its transaction.
    const held = Promise.withResolvers<number>();
    const go = Promise.withResolvers<void>();
    const append = b.operator.appendAudit.bind(b.operator);
    b.operator.appendAudit = async (ev) => {
      held.resolve(await pidOf(b.operator));
      await go.promise;
      return append(ev);
    };
    const first = orderAgain(b.operator, plan, BY);
    first.then(
      (r) => held.reject(new Error(`it did not wait: ${code(r)}`)),
      held.reject,
    );
    const pid = await held.promise;

    const other = await openRuntimeTestStoreOn(b.roleDsn, () => b.clock.now);
    let settled = false;
    const second = orderAgain(other, plan, BY).finally(() => (settled = true));
    second.catch(() => {});
    await untilBlockedBy(b, pid, () => settled);
    go.resolve();
    expect((await first).kind).toBe("ordered");
    expect((await second).kind).toBe("refused");

    b.contabo.order = ACCEPTED;
    await b.tick();
    await b.tick();
    expect(b.contabo.orders).toEqual([stamp(b, 1), stamp(b, 2)]);
    expect(await creates(b)).toHaveLength(2);
  });

  test("a cancellation that is not committed yet is waited for, and wins", async () => {
    const b = await refusedOffice();
    const plan = await ready(b);
    const stripeEvent = await openTestStoreOn(b.dsn);
    const held = Promise.withResolvers<number>();
    const go = Promise.withResolvers<void>();
    const cancelling = stripeEvent.tx(async () => {
      await stripeEvent.sqlRun(
        "update subscriptions set cancel_at_period_end = 1",
      );
      held.resolve(await pidOf(stripeEvent));
      await go.promise;
    });
    const pid = await held.promise;
    let settled = false;
    const ordering = orderAgain(b.operator, plan, BY).finally(
      () => (settled = true),
    );
    ordering.catch(() => {});
    await untilBlockedBy(b, pid, () => settled);
    go.resolve();
    await cancelling;
    expect(code(await ordering)).toBe("not_paid");
    expect(await creates(b)).toHaveLength(1);
  });

  test("a process that hangs after it recorded the refusal raises nothing for it later", async () => {
    const b = await paidOffice();
    // It hangs before the transaction that follows the refusal's.
    const hung = Promise.withResolvers<void>();
    const wake = Promise.withResolvers<void>();
    const realTx = b.store.tx.bind(b.store);
    b.store.tx = async (fn) => {
      if ((await b.owner.getIntent(intent(b, 1)))?.state === "rejected") {
        hung.resolve();
        await wake.promise;
      }
      return realTx(fn);
    };
    const ticking = b.tick();
    ticking.then(
      () => hung.reject(new Error("the tick did not hang")),
      hung.reject,
    );
    await hung.promise;
    expect(await openOps(b)).toEqual([await opId(b, 1)]);
    expect(code(await planOrderAgain(b.deps, OFFICE))).toBe("operation_live");

    b.clock.now += LEASE_MS + 1;
    await ordered(b);
    expect(await openOps(b)).toEqual([]);
    wake.resolve();
    await ticking;
    expect(await openOps(b)).toEqual([]);

    b.contabo.order = ACCEPTED;
    await b.tick();
    expect(b.contabo.orders).toEqual([stamp(b, 1), stamp(b, 2)]);
    expect(await b.owner.assetForInstance(b.instanceId)).toMatchObject({
      provider_id: "7",
    });
    expect(await openOps(b)).toEqual([]);
  });
});

// -------------------------------------------------------------- the command

const CLI = path.join(import.meta.dir, "cli.ts");
const IDENTITY = "hosted-identity-again-0001";

/** Loaded before the CLI: Contabo lists no server and Stripe has the paid
 * subscription. An order, or any other write, is an error. */
const PRELOAD = `
globalThis.fetch = async (url, init) => {
  const { host, pathname } = new URL(url);
  if (host.startsWith("auth."))
    return Response.json({ access_token: "contabo-access-token", expires_in: 3600 });
  if (init?.method && init.method !== "GET") throw new Error("a write to " + pathname);
  if (pathname === "/v1/compute/instances")
    return Response.json({ data: [], _pagination: { totalElements: 0 } });
  if (pathname === "/v1/subscriptions/${SUB}")
    return Response.json({
      id: "${SUB}", customer: "${CUSTOMER}", status: "active", livemode: false,
      cancel_at_period_end: false, ended_at: null, canceled_at: null, metadata: {},
    });
  throw new Error("unexpected request " + pathname);
};
`;

suite("cli.ts order-again, as the provisioner's container runs it", () => {
  // Six CLI processes, about 1 s each.
  test("shows the order and changes nothing; --order opens it once", async () => {
    const b = await refusedOffice();
    await writeDatabaseIdentity(b.dsn, IDENTITY);
    const home = tempDir();
    const preload = path.join(home, "fetch.ts");
    fs.writeFileSync(preload, PRELOAD);
    const cli = (...argv: string[]) => {
      const run = Bun.spawnSync(
        ["bun", "--preload", preload, CLI, "order-again", ...argv],
        {
          env: {
            PATH: process.env.PATH,
            HOME: home,
            CONTROL_PLANE_DB: b.roleDsn,
            [DATABASE_IDENTITY_ENV]: IDENTITY,
            STRIPE_TEST_SECRET_KEY: "sk_test_NOT_A_REAL_KEY_ONLY_A_SHAPE",
            CONTABO_CLIENT_ID: "c",
            CONTABO_CLIENT_SECRET: "s",
            CONTABO_API_USER: "u",
            CONTABO_API_PASSWORD: "p",
          },
        },
      );
      return {
        code: run.exitCode,
        out: run.stdout.toString() + run.stderr.toString(),
      };
    };
    const before = await rows(b);
    const shown = cli("--office", OFFICE);
    expect(shown).toMatchObject({ code: 0 });
    expect(cli("--order").code).toBe(2);
    expect(cli("--office", "other", "--order").code).toBe(1);
    expect(await rows(b)).toEqual(before);

    const made = cli("--office", OFFICE, "--order", "--by", "sre");
    expect(made).toMatchObject({ code: 0 });
    for (const { out } of [shown, made])
      for (const part of [OFFICE, intent(b, 2)]) expect(out).toContain(part);
    expect((await creates(b)).map((op) => op.status)).toEqual([
      "failed",
      "pending",
    ]);
    expect(cli("--office", OFFICE, "--order").code).toBe(1);
    expect(await creates(b)).toHaveLength(2);
  }, 30_000);
});
