// The sign-up stop (task 272f3cd3): who stops new sign-ups, what a stop keeps,
// and the operator's command. What a stop does to a visitor on the sign-up page
// is in web-drop-office.test.ts, which has the facade and a Stripe to answer it.
//
// An order runs through the real tick, handler, coordinator and Contabo
// adapter, as the provisioner's own role, against a Contabo that answers as
// each case says. LOCAL ENGINE ONLY where a case needs that role.

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DATABASE_IDENTITY_ENV } from "./boot.ts";
import { migrateSignupGateTable, writeDatabaseIdentity } from "./bootstrap.ts";
import { ContaboAdapter } from "./contabo/adapter.ts";
import { CONTABO_AUTH_URL, TokenProvider } from "./contabo/auth.ts";
import { ContaboHttp } from "./contabo/http.ts";
import { CreateCoordinator } from "./create-coordinator.ts";
import { CreateLatch } from "./create-latch.ts";
import { createInstanceHandler } from "./handlers.ts";
import { Reporter } from "./report.ts";
import { PROVISIONER_GRANTS } from "./roles.ts";
import { saveRun } from "./run-record.ts";
import { startSignups, stopSignupsIn } from "./signup-gate-admin.ts";
import { signupGate } from "./signup-gate.ts";
import {
  accountForDevSignIn,
  recordOrdinaryCheckoutSession,
  reservationByName,
  reserveOffice,
} from "./signup.ts";
import { Store } from "./store.ts";
import {
  dropLeastPrivilegedRoles,
  leastPrivilegedDsn,
} from "./testing/least-privilege.ts";
import {
  openRuntimeTestStoreOn,
  openTestStore,
  openTestStoreOn,
  PG_TEST_HOOK_TIMEOUT_MS,
  releaseTestStores,
  TARGET_IS_LOCAL,
  testDsn,
} from "./testing/pg.ts";
import { Ticker } from "./tick.ts";

const suite = TARGET_IS_LOCAL ? describe : describe.skip;

const temps: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cp-signup-gate-"));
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

const stop = (store: Store, reason = "full", by = "nil") =>
  store.tx(() => stopSignupsIn(store, { by, reason }));

async function signUp(store: Store, officeName: string) {
  const account = await accountForDevSignIn(store, `${officeName}@example.com`);
  return reserveOffice(store, {
    accountId: account.id,
    officeName,
    plan: "office",
  });
}

const gateAudits = async (store: Store) =>
  (await store.auditEvents())
    .filter((e) => /_signups$/.test(e.action))
    .map(({ action, actor, detail }) => ({
      action,
      actor,
      reason: JSON.parse(detail!).reason,
    }));

describe("the gate", () => {
  test("a new database is open; a stop refuses a new office and leaves nothing, and a start takes it", async () => {
    const store = await openTestStore();
    expect(await signupGate(store)).toEqual({
      state: "open",
      changedAt: null,
      changedBy: null,
      reason: null,
    });

    await stop(store);
    expect(await signUp(store, "acme")).toMatchObject({
      ok: false,
      kind: "customer",
      code: "office_limit",
    });
    expect(await reservationByName(store, "acme")).toBeNull();
    expect(await store.listInstances()).toEqual([]);

    await startSignups(store, { by: "nil", reason: "room again" });
    expect(await signUp(store, "acme")).toMatchObject({ ok: true });
  });

  test("a second stop keeps when, who and why of the first; only a change is audited", async () => {
    let now = 1_000;
    const store = await openTestStore(() => now);
    const first = {
      state: "stopped",
      changedAt: 1_000,
      changedBy: "nil",
      reason: "full",
    } as const;
    expect(await stop(store)).toEqual({ changed: true, gate: first });
    now = 2_000;
    expect(await stop(store, "other", "someone")).toEqual({
      changed: false,
      gate: first,
    });
    expect(await signupGate(store)).toEqual(first);

    const open = {
      state: "open",
      changedAt: 2_000,
      changedBy: "sre",
      reason: "room again",
    } as const;
    const start = () =>
      startSignups(store, { by: "sre", reason: "room again" });
    expect(await start()).toEqual({ changed: true, gate: open });
    now = 3_000;
    expect(await start()).toEqual({ changed: false, gate: open });
    expect(await gateAudits(store)).toEqual([
      { action: "stop_signups", actor: "nil", reason: "full" },
      { action: "start_signups", actor: "sre", reason: "room again" },
    ]);
  });

  test("a missing row is an error for each reader and writer, never open", async () => {
    const store = await openTestStore();
    await store.sqlRun("delete from signup_gate");
    const outcomes = await Promise.allSettled([
      signupGate(store),
      stop(store),
      startSignups(store, { by: "nil", reason: "x" }),
      signUp(store, "acme"),
    ]);
    expect(outcomes.map((o) => o.status)).toEqual(Array(4).fill("rejected"));
    expect(await reservationByName(store, "acme")).toBeNull();
  });

  // deploy.sh runs every migration on every deploy.
  test("the migration keeps a stop that is on", async () => {
    const dsn = await testDsn();
    const store = await openTestStoreOn(dsn);
    await stop(store);
    const before = await signupGate(store);
    await migrateSignupGateTable(dsn);
    expect(await signupGate(store)).toEqual(before);
    expect(before.state).toBe("stopped");
  });
});

// ------------------------------------------------------------------- orders

const INTENT = "intent-gate-1";
const INSTANCE = "inst-gate-1";
const OP = "op-gate-1";

type Reply = { status: number; body?: unknown } | "connection lost";

/** Contabo: one answer for its sign-in and one for an order. */
class FakeContabo {
  signIns = 0;
  orders = 0;
  auth: Reply = {
    status: 200,
    body: { access_token: "contabo-access-token", expires_in: 3600 },
  };
  order: Reply = { status: 201, body: { data: [{ instanceId: 7 }] } };
  /** Another actor's work, just before the order is answered. */
  during: (() => Promise<void>) | null = null;

  fetch = async (url: string, init: RequestInit) => {
    let reply: Reply;
    if (url === CONTABO_AUTH_URL) {
      this.signIns++;
      reply = this.auth;
    } else if (init.method === "POST" && url.endsWith("/compute/instances")) {
      this.orders++;
      await this.during?.();
      reply = this.order;
    } else throw new Error(`no answer for ${init.method} ${url}`);
    if (reply === "connection lost") throw new Error("socket hang up");
    const { status, body } = reply;
    return {
      ok: status < 300,
      status,
      json: () => Promise.resolve(body ?? null),
    };
  };
}

interface OrderBed {
  dsn: string;
  owner: Store;
  /** The provisioner's own store. */
  store: Store;
  contabo: FakeContabo;
  /** One tick of a provisioner that may order INSTANCE's server. */
  tick: () => Promise<void>;
}

async function orderBed(): Promise<OrderBed> {
  const dsn = await testDsn();
  const owner = await openTestStoreOn(dsn);
  const dir = tempDir();
  saveRun(dir, {
    runId: "run-gate-1",
    state: "prepared",
    host: "gate1.test.isomux.app",
    instanceId: null,
    ipv4: null,
    loginUser: "root",
    privateKeyPath: path.join(dir, "k"),
    publicKeyPath: path.join(dir, "k.pub"),
    algorithm: "ssh-ed25519",
    blob: "AAAA",
    knownHostsFile: path.join(dir, "known_hosts"),
  });
  await owner.createInstance({
    id: INSTANCE,
    run_id: "run-gate-1",
    name: "gate1.test.isomux.app",
    plan: "V153",
    region: "EU",
    service_state: "provisioning",
    goal: "live",
    access_window_expires_at: null,
  });
  // As the sign-up leaves it: the role that orders may not insert one.
  await owner.createAsset({
    id: "asset-gate-1",
    instance_id: INSTANCE,
    provider: "contabo",
    provider_id: null,
    intent_id: null,
    asset_state: "none",
    ipv4: null,
    service_ends_at: null,
    host_key_fingerprint: null,
    next_reconcile_at: owner.now() + 900_000,
  });
  await owner.enqueue({
    id: OP,
    instance_id: INSTANCE,
    kind: "create_instance",
    inactivity_deadline_at: owner.now() + 900_000,
    absolute_deadline_at: owner.now() + 900_000,
  });
  const store = await openRuntimeTestStoreOn(
    await leastPrivilegedDsn({ dsn, grants: PROVISIONER_GRANTS }),
  );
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
  const ticker = new Ticker({
    store,
    handlers: [
      createInstanceHandler({
        exec: { run: () => Promise.reject(new Error("no ssh here")) },
        reporter: new Reporter({ out: () => {}, err: () => {} }),
        runsDir: dir,
        keysDir: dir,
        coordinator: new CreateCoordinator(
          adapter,
          new CreateLatch(store),
          store,
        ),
        createRequest: async () => ({
          intentId: INTENT,
          plan: "V153",
          region: "EU",
          publicKeys: [],
        }),
      }),
    ],
    holder: "provisioner",
  });
  return {
    dsn,
    owner,
    store,
    contabo,
    tick: async () => void (await ticker.once()),
  };
}

const intentState = async (b: OrderBed) =>
  (await b.owner.getIntent(INTENT))?.state;

suite("an order without a server stops new sign-ups", () => {
  test.each<[string, Reply, "rejected" | "ambiguous", string]>([
    [
      "refused",
      { status: 400, body: { message: "order limit reached" } },
      "rejected",
      "order limit reached",
    ],
    [
      "answered with a server error",
      { status: 503, body: { message: "try later" } },
      "ambiguous",
      "try later",
    ],
    ["lost on the way", "connection lost", "ambiguous", "socket hang up"],
    ["accepted with no server id", { status: 201 }, "ambiguous", "instanceId"],
  ])("an order %s", async (_name, answer, intent, words) => {
    const b = await orderBed();
    b.contabo.order = answer;
    await b.tick();
    expect(await intentState(b)).toBe(intent);

    const gate = await signupGate(b.owner);
    expect(gate).toMatchObject({
      state: "stopped",
      changedBy: "control-plane",
    });
    // Enough for the operator to find the order.
    for (const part of [words, INTENT, INSTANCE])
      expect(gate.reason).toContain(part);
    const audit = (await b.owner.auditEvents()).filter(
      (e) => e.action === "stop_signups",
    );
    expect(audit.map((e) => e.instance_id)).toEqual([INSTANCE]);
    expect(await signUp(b.owner, "next")).toMatchObject({
      code: "office_limit",
    });
  });

  test("an order that got its server does not", async () => {
    const b = await orderBed();
    await b.tick();
    expect(await intentState(b)).toBe("created");
    expect((await signupGate(b.owner)).state).toBe("open");
  });

  test("a settle that loses its lease writes no stop either", async () => {
    const b = await orderBed();
    b.contabo.order = { status: 400 };
    b.contabo.during = async () => {
      const op = (await b.owner.getOperation(OP))!;
      const now = b.owner.now();
      const taken = await b.owner.tryLease(
        OP,
        op.version,
        "other",
        now + 1_000_000,
        now + 999_999,
      );
      expect(taken).not.toBeNull();
    };
    await b.tick();
    // The outcome rolled back, so the stop did too: one transaction.
    expect(b.contabo.orders).toBe(1);
    expect(await intentState(b)).toBe("intended");
    expect((await signupGate(b.owner)).state).toBe("open");
  });

  test("the provisioner dies right after the refusal is recorded: the stop is there", async () => {
    const b = await orderBed();
    b.contabo.order = { status: 400 };
    let dead = false;
    const realTx = b.store.tx.bind(b.store);
    b.store.tx = async (fn) => {
      if (dead) throw new Error("the process is gone");
      const out = await realTx(fn);
      dead = (await intentState(b)) === "rejected";
      return out;
    };
    await b.tick().catch(() => {});
    expect(dead).toBe(true);
    expect((await signupGate(b.owner)).state).toBe("stopped");
  });

  test("a refusal that meets a start in progress waits for it, and sign-ups end stopped", async () => {
    const b = await orderBed();
    await stop(b.owner, "the first stop");
    b.contabo.order = { status: 400, body: { message: "still full" } };

    // The operator's start, held between its gate row and its audit row.
    const operator = await openTestStoreOn(b.dsn);
    const held = Promise.withResolvers<number>();
    const go = Promise.withResolvers<void>();
    const realAppend = operator.appendAudit.bind(operator);
    operator.appendAudit = async (ev) => {
      const row = await operator.sqlGet<{ pid: number }>(
        "select pg_backend_pid() as pid",
      );
      held.resolve(row!.pid);
      await go.promise;
      return realAppend(ev);
    };
    const starting = startSignups(operator, { by: "sre", reason: "room" });
    starting.catch(held.reject);
    const pid = await held.promise;

    let settled = false;
    const ticking = b.tick().finally(() => (settled = true));
    const blocked = async () =>
      (await b.owner.sqlGet(
        "select 1 from pg_stat_activity where $1::int = any(pg_blocking_pids(pid))",
        [pid],
      )) !== null;
    while (!settled && !(await blocked())) await Bun.sleep(10);
    // Two writers that took the gate and the audit sequence in different
    // orders would deadlock here, and one of them would fail.
    go.resolve();
    expect(await starting).toMatchObject({ changed: true });
    await ticking;

    expect(await intentState(b)).toBe("rejected");
    const gate = await signupGate(b.owner);
    expect(gate.state).toBe("stopped");
    expect(gate.reason).toContain("still full");
  });
});

suite("a sign-in to Contabo that fails is not a refused order", () => {
  test.each<[string, Reply]>([
    ["answers an error", { status: 503 }],
    ["cannot be reached", "connection lost"],
  ])(
    "the sign-in %s: nothing is sent or latched, and the next attempt orders",
    async (_name, answer) => {
      const b = await orderBed();
      const works = b.contabo.auth;
      b.contabo.auth = answer;
      await b.tick();

      expect(b.contabo.signIns).toBe(1);
      expect(b.contabo.orders).toBe(0);
      expect(await b.owner.getIntent(INTENT)).toBeNull();
      expect((await signupGate(b.owner)).state).toBe("open");
      // No warning that an order may have happened.
      expect(await b.owner.openReasons(INSTANCE)).toEqual([]);
      const op = (await b.owner.getOperation(OP))!;
      expect(op).toMatchObject({ status: "running", attempt: 1 });
      const evidence = JSON.parse(op.evidence);
      expect(evidence.phase).toBeUndefined();
      expect(evidence.retry).toBeDefined();

      b.contabo.auth = works;
      await b.owner.sqlRun("update operations set next_attempt_at=0");
      await b.tick();
      expect(await intentState(b)).toBe("created");
      // The order used the token of its sign-in, so no second sign-in could
      // fail after the latch.
      expect(b.contabo).toMatchObject({ signIns: 2, orders: 1 });
    },
  );
});

// -------------------------------------------------------------- the command

const CLI = path.join(import.meta.dir, "cli.ts");
const IDENTITY = "hosted-identity-gate-0001";
/** Each CLI process takes about 1 s. */
const CASE_TIMEOUT_MS = 30_000;

/** Loaded before the CLI: Stripe has one page, and EXPIRE is the status it
 * gives to the request that ends it. */
const STRIPE_PRELOAD = `
let status = "open";
globalThis.fetch = async (url, init) => {
  const { pathname } = new URL(url);
  if (pathname === "/v1/checkout/sessions/cs_1/expire") {
    const code = Number(process.env.EXPIRE);
    if (code !== 200)
      return Response.json({ error: { message: "no right" } }, { status: code });
    status = "expired";
  } else if (pathname !== "/v1/checkout/sessions/cs_1" || init?.method === "POST")
    throw new Error("unexpected request " + pathname);
  return Response.json({
    id: "cs_1", status, url: null, livemode: false, payment_status: "unpaid",
    expires_at: Math.floor(Date.now() / 1000) + 3600,
  });
};
`;

suite("cli.ts signups, as the provisioner's container runs it", () => {
  async function bed() {
    const dsn = await testDsn();
    const owner = await openTestStoreOn(dsn);
    await writeDatabaseIdentity(dsn, IDENTITY);
    const roleDsn = await leastPrivilegedDsn({
      dsn,
      grants: PROVISIONER_GRANTS,
    });
    const home = tempDir();
    const preload = path.join(home, "stripe.ts");
    fs.writeFileSync(preload, STRIPE_PRELOAD);
    const cli = (argv: string[], env: Record<string, string> = {}) => {
      const run = Bun.spawnSync(
        ["bun", "--preload", preload, CLI, "signups", ...argv],
        {
          env: {
            PATH: process.env.PATH,
            HOME: home,
            CONTROL_PLANE_DB: roleDsn,
            [DATABASE_IDENTITY_ENV]: IDENTITY,
            ...env,
          },
        },
      );
      return {
        code: run.exitCode,
        out: run.stdout.toString() + run.stderr.toString(),
      };
    };
    return { owner, cli };
  }

  test(
    "stops, shows since when, who and why, and starts again",
    async () => {
      const { owner, cli } = await bed();
      const stopped = cli(["--stop", "--reason", "launch day", "--by", "sre"]);
      expect(stopped.code).toBe(0);
      const gate = await signupGate(owner);
      expect(gate).toMatchObject({
        state: "stopped",
        changedBy: "sre",
        reason: "launch day",
      });
      const again = cli(["--stop", "--reason", "another"]);
      const shown = cli([]);
      for (const run of [stopped, again, shown]) {
        expect(run.code).toBe(0);
        for (const part of [
          "launch day",
          "sre",
          new Date(gate.changedAt!).toISOString(),
        ])
          expect(run.out).toContain(part);
      }
      expect(await signupGate(owner)).toEqual(gate);

      expect(cli(["--start", "--by", "sre"]).code).toBe(0);
      expect(await signupGate(owner)).toMatchObject({
        state: "open",
        changedBy: "sre",
      });
    },
    CASE_TIMEOUT_MS,
  );

  test(
    "refuses flags that contradict each other, and changes nothing",
    async () => {
      const { owner, cli } = await bed();
      const before = await signupGate(owner);
      for (const argv of [
        ["--stop", "--start"],
        ["--end-checkouts"],
        ["--start", "--end-checkouts"],
      ])
        expect([argv, cli(argv).code]).toEqual([argv, 2]);
      expect(await signupGate(owner)).toEqual(before);
    },
    CASE_TIMEOUT_MS,
  );

  const KEY = { STRIPE_TEST_SECRET_KEY: "sk_test_NOT_A_REAL_KEY_ONLY_A_SHAPE" };
  test.each<[string, Record<string, string>, boolean]>([
    ["ends", { ...KEY, EXPIRE: "200" }, true],
    ["does not end", { ...KEY, EXPIRE: "403" }, false],
    ["cannot be reached for want of a key", {}, false],
  ])(
    "--end-checkouts, and the payment page %s: the exit code says so, and the stop stays",
    async (_name, env, ends) => {
      const { owner, cli } = await bed();
      const made = await signUp(owner, "acme");
      if (!made.ok) throw new Error(made.reason);
      await recordOrdinaryCheckoutSession(owner, made.reservation, {
        id: "cs_1",
        expiresAt: owner.now() + 3_600_000,
      });
      const run = cli(["--stop", "--end-checkouts"], env);
      expect(run.code === 0).toBe(ends);
      if ("EXPIRE" in env) expect(run.out).toContain("acme");
      expect((await signupGate(owner)).state).toBe("stopped");
      expect((await reservationByName(owner, "acme"))?.checkout_state).toBe(
        ends ? "expired" : "pending",
      );
    },
    CASE_TIMEOUT_MS,
  );
});
