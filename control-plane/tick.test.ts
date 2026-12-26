// The scheduler: leases, fencing, the chain, and deadlines that flag rather
// than conclude. Handlers here are fakes - what is under test is the machinery
// around them.

import { afterEach, describe, expect, test } from "bun:test";
import { DEADLINES, nextKind } from "./operations.ts";
import { ObserverWriteFailed, RemoteTimeoutError } from "./ssh.ts";
import { Store } from "./store.ts";
import {
  openTestStore,
  PG_TEST_HOOK_TIMEOUT_MS,
  releaseTestStores,
} from "./testing/pg.ts";
import { ContaboAdapter } from "./contabo/adapter.ts";
import { ContaboHttp } from "./contabo/http.ts";
import { TokenProvider, type FetchLike } from "./contabo/auth.ts";
import { IndeterminateProviderError } from "./provider.ts";
import {
  auditOutcomeOf,
  LEASE_MS,
  LEASE_SAFETY_MS,
  LeaseHeadroomLost,
  RemoteBudget,
  Ticker,
  serviceStateAfter,
  type Handler,
  type HandlerContext,
  type HandlerResult,
} from "./tick.ts";
import { raiseAttention } from "./attention.ts";
import { repointDnsHandler, type HandlerDeps } from "./handlers.ts";
import { markSubscriptionsRefreshed } from "./testing/stripe-apply.ts";

async function tempStore(now: () => number): Promise<Store> {
  return await openTestStore(now);
}

afterEach(async () => {
  await releaseTestStores();
}, PG_TEST_HOOK_TIMEOUT_MS);

function clock(start = 1_000_000) {
  const state = { t: start };
  return {
    now: () => state.t,
    advance: (ms: number) => {
      state.t += ms;
    },
    state,
  };
}

/** The audit rows the reconcile loop's provider reads wrote. */
async function providerGetRows(store: Store) {
  return (await store.auditEvents()).filter((e) => e.action === "provider_get");
}

async function seed(store: Store, goal = "live"): Promise<string> {
  await store.createInstance({
    id: "inst-1",
    run_id: "run-1",
    name: "cp1.test.isomux.app",
    plan: "V153",
    region: "EU",
    service_state: "provisioning",
    goal,
    access_window_expires_at: null,
  });
  return "inst-1";
}

function fakeHandler(
  kind: Handler["kind"],
  run: (ctx: HandlerContext) => Promise<HandlerResult>,
  timeoutIsRetryable = false,
): Handler {
  return { kind, run, timeoutIsRetryable };
}

describe("the chain", () => {
  test("completion and the successor enqueue are one transaction", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    const ticker = new Ticker({
      store,
      handlers: [fakeHandler("first_contact", async () => ({ kind: "done" }))],
      holder: "a",
    });
    await ticker.enqueue(inst, "first_contact");
    await ticker.once();
    const kinds = (await store.operationsFor(inst)).map(
      (o) => `${o.kind}:${o.status}`,
    );
    // Sorted: the clock stands still, so the rows share one created_at.
    expect(kinds.sort()).toEqual([
      "arm_revocation:pending",
      "first_contact:succeeded",
    ]);
  });

  test("if the successor already exists, the completion rolls back whole", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    const ticker = new Ticker({
      store,
      handlers: [fakeHandler("first_contact", async () => ({ kind: "done" }))],
      holder: "a",
    });
    const first = await ticker.enqueue(inst, "first_contact");
    // Another holder already opened the successor: the partial unique index is
    // the arbiter, and this holder must lose the whole transaction. It is
    // parked in the future so this tick dispatches only the row under test.
    await store.enqueue({
      id: "op-arm-existing",
      instance_id: inst,
      kind: "arm_revocation",
      next_attempt_at: c.now() + 600_000,
      inactivity_deadline_at: c.now() + 600_000,
      absolute_deadline_at: c.now() + 600_000,
    });
    await ticker.once();
    expect((await store.getOperation(first.id))?.status).not.toBe("succeeded");
    expect(
      (await store.operationsFor(inst)).filter(
        (o) => o.kind === "arm_revocation",
      ),
    ).toHaveLength(1);
  });

  // The key install left the chain (task 82efc8d6). A row the old chain opened
  // still has the rest of the setup behind it; one the sweep opened has none,
  // and starting the steps after it again would run the installer on a serving
  // office.
  test.each([
    ["no arm_revocation row yet", null, ["pending"]],
    ["a succeeded arm_revocation", "succeeded", ["succeeded"]],
    ["a failed arm_revocation", "failed", ["failed"]],
  ] as const)(
    "a finished key install goes on only from the old chain: %s",
    async (_name, armed, expected) => {
      const c = clock();
      const store = await tempStore(c.now);
      const inst = await seed(store);
      const ticker = new Ticker({
        store,
        handlers: [
          fakeHandler("install_customer_key", async () => ({ kind: "done" })),
        ],
        holder: "a",
      });
      if (armed)
        await store.enqueue({
          id: "op-armed",
          instance_id: inst,
          kind: "arm_revocation",
          status: armed,
          inactivity_deadline_at: c.now(),
          absolute_deadline_at: c.now(),
        });
      const install = await ticker.enqueue(inst, "install_customer_key");
      await ticker.once();
      expect((await store.getOperation(install.id))?.status).toBe("succeeded");
      const others = (await store.operationsFor(inst)).filter(
        (op) => op.id !== install.id,
      );
      expect(others.map((op) => op.kind)).toEqual(["arm_revocation"]);
      expect(others.map((op) => op.status)).toEqual([...expected]);
    },
  );

  test("the goal decides where the chain stops", async () => {
    expect(nextKind("arm_revocation", "first_contact")).toBeNull();
    expect(nextKind("arm_revocation", "live")).toBe("wait_for_package_manager");
    expect(nextKind("wait_for_package_manager", "live")).toBe("set_dns");
    expect(nextKind("set_dns", "live")).toBe("run_installer");
    expect(nextKind("run_installer", "installed")).toBeNull();
    for (const goal of ["live", "handed_off"] as const) {
      expect(nextKind("run_installer", goal)).toBe("restart_for_updates");
      expect(nextKind("restart_for_updates", goal)).toBe("verify_https");
    }
    expect(nextKind("mint_invite", "live")).toBeNull();
    expect(nextKind("mint_invite", "handed_off")).toBe("revoke_access");
  });
});

describe("fencing", () => {
  test("a handler whose lease was adopted mid-act cannot record its result", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    const ticker = new Ticker({
      store,
      handlers: [
        fakeHandler("verify_https", async (ctx) => {
          // While we are "at the remote seam", the lease expires and another
          // holder adopts the row.
          const live = (await store.getOperation(ctx.op.id))!;
          await store.tryLease(
            live.id,
            live.version,
            "other",
            c.now() + LEASE_MS,
            c.now() + LEASE_MS + 1,
          );
          return { kind: "done" };
        }),
      ],
      holder: "a",
    });
    const op = await ticker.enqueue(inst, "verify_https");
    await ticker.once();
    // The result is dropped, not applied: acting on a lost lease is exactly what
    // the fence exists to stop.
    expect((await store.getOperation(op.id))?.status).not.toBe("succeeded");
    expect((await store.getOperation(op.id))?.lease_holder).toBe("other");
  });

  test("a row someone else holds is not dispatched at all", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    let ran = 0;
    const ticker = new Ticker({
      store,
      handlers: [
        fakeHandler("verify_https", async () => {
          ran++;
          return { kind: "done" };
        }),
      ],
      holder: "a",
    });
    const op = await ticker.enqueue(inst, "verify_https");
    await store.tryLease(
      op.id,
      op.version,
      "someone-else",
      c.now() + 60_000,
      c.now(),
    );
    await ticker.once();
    expect(ran).toBe(0);
  });

  test("the fence a handler receives carries the CURRENT holder and version", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    let seenFence: { version: number; holder: string } | null = null;
    const ticker = new Ticker({
      store,
      handlers: [
        fakeHandler("verify_https", async (ctx) => {
          seenFence = { version: ctx.fence.version, holder: ctx.fence.holder };
          return { kind: "waiting" };
        }),
      ],
      holder: "a",
    });
    const op = await ticker.enqueue(inst, "verify_https");
    await ticker.once();
    expect(seenFence!.holder).toBe("a");
    // The lease write bumped the version, so the pre-lease copy is already stale.
    expect(seenFence!.version).toBeGreaterThan(op.version);
  });
});

describe("remote timeouts", () => {
  test("are ambiguous by default: a killed child proves nothing", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    const ticker = new Ticker({
      store,
      handlers: [
        fakeHandler("revoke_access", async () => {
          throw new RemoteTimeoutError("killed");
        }),
      ],
      holder: "a",
    });
    const op = await ticker.enqueue(inst, "revoke_access");
    await ticker.once();
    expect((await store.getOperation(op.id))?.status).toBe("ambiguous");
    expect((await store.getInstance(inst))?.attention_state).toBe(
      "needs_operator",
    );
  });

  test("read-only work may opt down to a plain retry", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    const ticker = new Ticker({
      store,
      handlers: [
        fakeHandler(
          "verify_https",
          async () => {
            throw new RemoteTimeoutError("killed");
          },
          true,
        ),
      ],
      holder: "a",
    });
    const op = await ticker.enqueue(inst, "verify_https");
    await ticker.once();
    const after = (await store.getOperation(op.id))!;
    expect(after.status).toBe("running");
    expect(after.attempt).toBe(1);
    expect((await store.getInstance(inst))?.attention_state).toBe("clear");
  });
});

describe("deadlines flag, they do not conclude", () => {
  test("identical installer failures flag once, keep retrying, and clear only on done", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store, "installed");
    const attempts: { runId: string; verdict: string; step: string }[] = [];
    let done = false;
    let step = "configure_public_access";
    const ticker = new Ticker({
      store,
      holder: "a",
      handlers: [
        fakeHandler("run_installer", async () => {
          if (done) return { kind: "done" };
          attempts.push({
            runId: `run-${attempts.length}`,
            verdict: "exit 22",
            step,
          });
          return {
            kind: "retry",
            reason: "installer failed",
            evidence: { attempts: [...attempts] },
          };
        }),
      ],
    });
    const op = await ticker.enqueue(inst, "run_installer");
    for (let n = 1; n <= 5; n++) {
      await ticker.once();
      const row = (await store.getOperation(op.id))!;
      expect(row.attempt).toBe(n);
      expect(row.status).toBe("running");
      expect(row.next_attempt_at).toBeGreaterThan(c.now());
      expect(row.absolute_flagged).toBe(0);
      const reasons = (await store.openReasons(inst)).filter(
        (r) => r.reason_class === "operation_condition",
      );
      expect(reasons).toHaveLength(n < 3 ? 0 : 1);
      if (n >= 3) {
        expect(reasons[0].severity).toBe("critical");
        expect((await store.getInstance(inst))?.attention_state).toBe(
          "needs_operator",
        );
      }
      c.state.t = row.next_attempt_at;
    }
    step = "another_step";
    await ticker.once();
    expect(
      (await store.openReasons(inst)).filter(
        (r) => r.reason_class === "operation_condition",
      ),
    ).toHaveLength(1);
    c.state.t = op.absolute_deadline_at + 1;
    await ticker.evaluateDeadlines();
    expect(
      (await store.openReasons(inst)).some(
        (r) => r.reason_class === "absolute_deadline",
      ),
    ).toBe(true);
    done = true;
    await ticker.once();
    expect(await store.openReasons(inst)).toHaveLength(0);
  });

  test("installer-shaped failure evidence from another kind raises nothing", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    const attempts = [0, 1, 2].map((n) => ({
      runId: `run-${n}`,
      verdict: "exit 22",
      step: "configure_public_access",
    }));
    const ticker = new Ticker({
      store,
      holder: "a",
      handlers: [
        fakeHandler("verify_https", async () => ({
          kind: "retry",
          reason: "not yet",
          evidence: { attempts },
        })),
      ],
    });
    const op = await ticker.enqueue(inst, "verify_https");
    await ticker.once();
    expect((await store.getOperation(op.id))?.status).toBe("running");
    expect(await store.openReasons(inst)).toEqual([]);
  });

  for (const kind of ["retry", "ambiguous", "fatal"] as const) {
    test(`failure capture preserves ${kind}, replaces old evidence and keeps audits classified`, async () => {
      const c = clock();
      const store = await tempStore(c.now);
      const inst = await seed(store);
      const ticker = new Ticker({
        store,
        holder: "a",
        handlers: [
          fakeHandler("run_installer", async (ctx) => {
            ctx.recordFailure?.({
              step: "new",
              exit: 7,
              logTail: "diagnostic-marker",
            });
            return { kind, reason: "classified" };
          }),
        ],
      });
      const op = await ticker.enqueue(inst, "run_installer");
      await store.sqlRun("update operations set evidence = $1 where id = $2", [
        JSON.stringify({
          phase: "running",
          failure: { step: "old", logTail: "old-tail" },
        }),
        op.id,
      ]);
      await ticker.once();
      const row = (await store.getOperation(op.id))!;
      expect(JSON.parse(row.evidence)).toMatchObject({
        phase: "running",
        failure: { step: "new", exit: 7, logTail: "diagnostic-marker" },
      });
      expect(row.status).toBe(
        kind === "fatal"
          ? "failed"
          : kind === "ambiguous"
            ? "ambiguous"
            : "running",
      );
      expect(
        JSON.stringify(await store.sqlAll("select * from audit_events")),
      ).not.toContain("diagnostic-marker");
      expect(JSON.stringify(await store.openReasons(inst))).not.toContain(
        "diagnostic-marker",
      );
    });
  }

  test("handler failure evidence wins over a failed diagnostic command", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    const installerFailure = {
      step: "configure_public_access",
      exit: 22,
      logTail: "",
    };
    const ticker = new Ticker({
      store,
      holder: "a",
      handlers: [
        fakeHandler("run_installer", async (ctx) => {
          ctx.recordFailure?.({
            step: "run_installer",
            exit: 1,
            logTail: "tail could not be read",
          });
          return {
            kind: "retry",
            reason: "installer failed",
            evidence: { phase: "staged", failure: installerFailure },
          };
        }),
      ],
    });
    const op = await ticker.enqueue(inst, "run_installer");
    await ticker.once();
    expect(
      JSON.parse((await store.getOperation(op.id))!.evidence).failure,
    ).toEqual(installerFailure);
  });

  test("a blown inactivity deadline raises attention and keeps the operation alive", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    const ticker = new Ticker({
      store,
      handlers: [
        fakeHandler("run_installer", async () => ({ kind: "waiting" })),
      ],
      holder: "a",
    });
    const op = await ticker.enqueue(inst, "run_installer");
    c.advance(DEADLINES.run_installer.inactivityMs + 1000);
    await ticker.once();
    const after = (await store.getOperation(op.id))!;
    expect(after.inactivity_flagged).toBe(1);
    expect(after.absolute_flagged).toBe(0);
    expect(after.status).not.toBe("failed");
    expect(["pending", "running"]).toContain(after.status);
    const inst1 = (await store.getInstance(inst))!;
    expect(inst1.attention_state).toBe("needs_operator");
    expect(inst1.attention_reason).toMatch(/inactivity deadline/);
  });

  test("progress after a flag clears the attention it raised", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    let step = 0;
    const ticker = new Ticker({
      store,
      handlers: [
        fakeHandler("run_installer", async () => ({
          kind: "progress",
          evidence: { step: `s${step++}` },
        })),
      ],
      holder: "a",
    });
    const op = await ticker.enqueue(inst, "run_installer");
    c.advance(DEADLINES.run_installer.inactivityMs + 1000);
    await ticker.evaluateDeadlines();
    expect((await store.getInstance(inst))?.attention_state).toBe(
      "needs_operator",
    );
    await ticker.once();
    expect((await store.getOperation(op.id))?.inactivity_flagged).toBe(0);
    expect((await store.getInstance(inst))?.attention_state).toBe("clear");
  });

  test("waiting does not reset the inactivity deadline; progress does", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    let result: HandlerResult = { kind: "waiting" };
    const ticker = new Ticker({
      store,
      handlers: [fakeHandler("run_installer", async () => result)],
      holder: "a",
    });
    const op = await ticker.enqueue(inst, "run_installer");
    const seeded = (await store.getOperation(op.id))!.inactivity_deadline_at;
    c.advance(60_000);
    await ticker.once();
    expect((await store.getOperation(op.id))!.inactivity_deadline_at).toBe(
      seeded,
    );
    result = { kind: "progress", evidence: { step: "moved" } };
    c.advance(60_000);
    await ticker.once();
    expect(
      (await store.getOperation(op.id))!.inactivity_deadline_at,
    ).toBeGreaterThan(seeded);
  });

  test("an operation someone is acting on right now is not flagged", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    const ticker = new Ticker({ store, handlers: [], holder: "a" });
    const op = await ticker.enqueue(inst, "run_installer");
    c.advance(DEADLINES.run_installer.absoluteMs + 1000);
    await store.tryLease(
      op.id,
      op.version,
      "busy",
      c.now() + LEASE_MS,
      c.now(),
    );
    expect(await ticker.evaluateDeadlines()).toBe(0);
  });
});

describe("reconcile", () => {
  test("schedule excludes provider work this process cannot action", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    await store.createAsset({
      id: "asset-no-provider",
      instance_id: inst,
      provider: "contabo",
      provider_id: "provider-no-means",
      intent_id: null,
      asset_state: "active",
      ipv4: null,
      service_ends_at: null,
      host_key_fingerprint: null,
      next_reconcile_at: c.now() - 1,
    });
    const schedule = await store.workSchedule(c.now(), 0, 0, {
      providerConfigured: false,
      provisioningConfigured: false,
      checkoutConfigured: false,
      cadenceConfigured: false,
      livenessConfigured: false,
      staleProvisioningMs: 30 * 60_000,
      staleProvisioningReason: "stalled",
    });
    expect(schedule).toEqual({
      tickDue: false,
      cadenceDue: false,
      livenessDue: false,
      nextDueAt: null,
    });
  });

  test("schedule parks a retry and a foreign liveness claim at their timestamps", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    await store.casInstance(inst, (await store.getInstance(inst))!.version, {
      service_state: "live",
    });
    const ticker = new Ticker({ store, handlers: [], holder: "schedule" });
    const operation = await ticker.enqueue(inst, "run_installer");
    const retryAt = c.now() + 30_000;
    await store.sqlRun(
      "update operations set next_attempt_at = $1 where id = $2",
      [retryAt, operation.id],
    );
    await store.ensureLiveness(inst, c.now());
    const claimUntil = c.now() + 60_000;
    expect(
      await store.claimLiveness(inst, "other", claimUntil, c.now()),
    ).not.toBeNull();
    await store.sqlRun(
      "update instances set certificate_contact_next_check_at = $1 where id = $2",
      [claimUntil, inst],
    );
    const schedule = await store.workSchedule(c.now(), 0, 0, {
      providerConfigured: false,
      provisioningConfigured: false,
      checkoutConfigured: false,
      cadenceConfigured: false,
      livenessConfigured: true,
      staleProvisioningMs: 30 * 60_000,
      staleProvisioningReason: "stalled",
    });
    expect(schedule.tickDue).toBe(false);
    expect(schedule.livenessDue).toBe(false);
    expect(schedule.nextDueAt).toBe(retryAt);
    c.advance(30_000);
    expect(
      (
        await store.workSchedule(c.now(), 0, 0, {
          providerConfigured: false,
          provisioningConfigured: false,
          checkoutConfigured: false,
          cadenceConfigured: false,
          livenessConfigured: true,
          staleProvisioningMs: 30 * 60_000,
          staleProvisioningReason: "stalled",
        })
      ).tickDue,
    ).toBe(true);
  });

  test("schedule exposes missed-webhook Checkout recovery as cadence work", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    await store.sqlRun(
      "insert into name_reservations (name, id, account_id, instance_id, plan, " +
        "checkout_session_id, checkout_generation, checkout_state, checkout_next_check_at, " +
        "version, created_at, updated_at) values " +
        "('waiting', 'res-waiting', 'acct-waiting', 'inst-waiting', 'V153', " +
        "'cs-waiting', 1, 'pending', $1, 1, $2, $3)",
      [c.now(), c.now(), c.now()],
    );
    const enabled = await store.workSchedule(c.now(), 0, 0, {
      providerConfigured: false,
      provisioningConfigured: false,
      checkoutConfigured: true,
      cadenceConfigured: true,
      livenessConfigured: false,
      staleProvisioningMs: 30 * 60_000,
      staleProvisioningReason: "stalled",
    });
    expect(enabled.cadenceDue).toBe(true);
    await store.sqlRun(
      "insert into subscriptions (id, account_id, instance_id, stripe_customer_id, status, " +
        "version, created_at, updated_at) values " +
        "('sub-waiting', 'acct-waiting', 'inst-waiting', 'cus-waiting', 'active', 1, $1, $2)",
      [c.now(), c.now()],
    );
    // Refreshed: this case is about the Checkout poll, not the refresh.
    await markSubscriptionsRefreshed(store);
    expect(
      (
        await store.workSchedule(c.now(), 0, 0, {
          providerConfigured: false,
          provisioningConfigured: false,
          checkoutConfigured: true,
          cadenceConfigured: true,
          livenessConfigured: false,
          staleProvisioningMs: 30 * 60_000,
          staleProvisioningReason: "stalled",
        })
      ).cadenceDue,
    ).toBe(false);
    const disabled = await store.workSchedule(c.now(), 0, 0, {
      providerConfigured: false,
      provisioningConfigured: false,
      checkoutConfigured: false,
      cadenceConfigured: true,
      livenessConfigured: false,
      staleProvisioningMs: 30 * 60_000,
      staleProvisioningReason: "stalled",
    });
    expect(disabled.cadenceDue).toBe(false);
    expect(disabled.nextDueAt).toBeNull();
  });

  test("production-shaped idle wakes isolate provider work from other classes", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    for (const [id, kind] of [
      ["op-stuck-install", "run_installer"],
      ["op-stuck-https", "verify_https"],
    ] as const) {
      await store.enqueue({
        id,
        instance_id: inst,
        kind,
        inactivity_deadline_at: c.now() - 1,
        absolute_deadline_at: c.now() + 60_000,
      });
    }
    await store.sqlRun(
      "update operations set status = 'succeeded' where id = 'op-stuck-install'",
    );
    await store.sqlRun(
      "update operations set status = 'failed' where id = 'op-stuck-https'",
    );
    await store.createAsset({
      id: "asset-reconcile",
      instance_id: inst,
      provider: "contabo",
      provider_id: "provider-reconcile",
      intent_id: null,
      asset_state: "active",
      ipv4: null,
      service_ends_at: null,
      host_key_fingerprint: null,
      next_reconcile_at: c.now(),
    });
    let reconciled = 0;
    const ticker = new Ticker({
      store,
      handlers: [],
      holder: "probe",
      now: c.now,
      reconcile: async (_asset) => {
        reconciled++;
        return { assetState: "active" };
      },
    });
    let tickPasses = 0;
    let cadencePasses = 0;
    let livenessPasses = 0;
    for (let probe = 0; probe < 3; probe++) {
      c.advance(60_000);
      const schedule = await store.workSchedule(c.now(), 0, 0, {
        providerConfigured: true,
        provisioningConfigured: false,
        checkoutConfigured: false,
        cadenceConfigured: true,
        livenessConfigured: false,
        staleProvisioningMs: 30 * 60_000,
        staleProvisioningReason: "stalled",
      });
      if (schedule.tickDue) {
        tickPasses++;
        await ticker.once();
      }
      if (schedule.cadenceDue) cadencePasses++;
      if (schedule.livenessDue) livenessPasses++;
    }
    expect({ tickPasses, cadencePasses, livenessPasses }).toEqual({
      tickPasses: 3,
      cadencePasses: 0,
      livenessPasses: 0,
    });
    // Assert the work done in the logical minutes. Shared database load must
    // not turn a correct schedule into a wall-clock performance failure.
    expect(reconciled).toBe(3);
  });

  test("the wake probe sees a due asset and becomes idle after it is scheduled", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    const asset = await store.createAsset({
      id: "asset-probe",
      instance_id: inst,
      provider: "contabo",
      provider_id: "provider-probe",
      intent_id: null,
      asset_state: "active",
      ipv4: null,
      service_ends_at: null,
      host_key_fingerprint: null,
      next_reconcile_at: c.now(),
    });
    const read = () =>
      store.workSchedule(c.now(), 0, 0, {
        providerConfigured: true,
        provisioningConfigured: false,
        checkoutConfigured: false,
        cadenceConfigured: false,
        livenessConfigured: false,
        staleProvisioningMs: 30 * 60_000,
        staleProvisioningReason: "stalled",
      });
    expect((await read()).tickDue).toBe(true);
    await store.casAsset(asset.id, asset.version, {
      next_reconcile_at: c.now() + 60_000,
    });
    expect((await read()).tickDue).toBe(false);
  });

  test("a provider read with no truth advances the reconcile timestamp", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    await store.createAsset({
      id: "asset-no-truth",
      instance_id: inst,
      provider: "contabo",
      provider_id: "provider-no-truth",
      intent_id: null,
      asset_state: "active",
      ipv4: null,
      service_ends_at: null,
      host_key_fingerprint: null,
      next_reconcile_at: c.now(),
    });
    const ticker = new Ticker({
      store,
      handlers: [],
      now: c.now,
      reconcile: async () => null,
    });
    await ticker.once();
    expect((await store.assetForInstance(inst))?.next_reconcile_at).toBe(
      c.now() + 60_000,
    );
    // Nothing was read from a provider, so nothing is audited.
    expect(await providerGetRows(store)).toEqual([]);
  });

  test("moves the asset row toward what the provider says", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    await store.createAsset({
      id: "asset-1",
      instance_id: inst,
      provider: "contabo",
      provider_id: "203474835",
      intent_id: null,
      asset_state: "active",
      ipv4: null,
      service_ends_at: null,
      host_key_fingerprint: null,
      next_reconcile_at: c.now(),
    });
    const ticker = new Ticker({
      store,
      handlers: [],
      holder: "a",
      reconcile: async () => ({
        assetState: "cancel_scheduled",
        ipv4: "169.58.97.2",
        serviceEndsAt: "2026-08-29",
      }),
    });
    await ticker.once();
    const asset = (await store.getAsset("asset-1"))!;
    expect(asset.asset_state).toBe("cancel_scheduled");
    expect(asset.ipv4).toBe("169.58.97.2");
    expect(asset.next_reconcile_at).toBeGreaterThan(c.now());
    // The change is audited once: it names what moved, and the state
    // transition in our own terms, but carries no provider value.
    const rows = await providerGetRows(store);
    expect(rows).toHaveLength(1);
    expect(rows[0].outcome).toBe("succeeded");
    expect(rows[0].instance_id).toBe(inst);
    const detail = rows[0].detail ?? "";
    for (const part of [
      "asset_state",
      "active",
      "cancel_scheduled",
      "ipv4",
      "service_ends_at",
    ]) {
      expect(detail).toContain(part);
    }
    expect(detail).not.toContain("169.58.97.2");
    expect(detail).not.toContain("2026-08-29");
  });

  test("an absent asset stops being read once its office is deprovisioned", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    await store.createAsset({
      id: "asset-absent",
      instance_id: inst,
      provider: "contabo",
      provider_id: "provider-absent",
      intent_id: null,
      asset_state: "absent",
      ipv4: null,
      service_ends_at: null,
      host_key_fingerprint: null,
      next_reconcile_at: c.now(),
    });
    const reads: string[] = [];
    const ticker = new Ticker({
      store,
      handlers: [],
      now: c.now,
      reconcile: async (asset) => {
        reads.push(asset.id);
        return { assetState: "absent" };
      },
    });
    const schedule = () =>
      store.workSchedule(c.now(), 0, 0, {
        providerConfigured: true,
        provisioningConfigured: false,
        checkoutConfigured: false,
        cadenceConfigured: false,
        livenessConfigured: false,
        staleProvisioningMs: 30 * 60_000,
        staleProvisioningReason: "stalled",
      });

    // Before the data end a 404 can still be taken back, so it is read.
    expect((await schedule()).tickDue).toBe(true);
    await ticker.once();
    expect(reads).toEqual(["asset-absent"]);

    const instance = (await store.getInstance(inst))!;
    await store.casInstance(inst, instance.version, {
      service_state: "deprovisioned",
    });
    c.advance(10 * 60_000);
    expect(await schedule()).toMatchObject({
      tickDue: false,
      nextDueAt: null,
    });
    await ticker.once();
    expect(reads).toEqual(["asset-absent"]);
  });
});

describe("a provider poll is audited only when it fails or changes our row", () => {
  // The row the poll compares against. Every column the reconcile patch can
  // write holds a value, so "the provider left it out" and "the provider
  // agrees" are both expressible.
  const ROW = {
    asset_state: "active",
    ipv4: "192.0.2.10",
    service_ends_at: "2026-12-31",
  };

  async function pollOnce(truth: {
    assetState: string;
    ipv4?: string;
    serviceEndsAt?: string;
  }) {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    await store.createAsset({
      id: "asset-poll",
      instance_id: inst,
      provider: "contabo",
      provider_id: "provider-poll",
      intent_id: null,
      ...ROW,
      host_key_fingerprint: null,
      next_reconcile_at: c.now(),
    });
    let reads = 0;
    const ticker = new Ticker({
      store,
      handlers: [],
      now: c.now,
      reconcile: async () => {
        reads++;
        return truth;
      },
    });
    await ticker.once();
    const asset = (await store.getAsset("asset-poll"))!;
    // The poll ran and its answer was applied: the reconcile moved on.
    expect(reads).toBe(1);
    expect(asset.next_reconcile_at).toBe(c.now() + 60_000);
    return { inst, asset, rows: await providerGetRows(store) };
  }

  test("a poll that agrees with our row writes no audit row", async () => {
    for (const truth of [
      {
        assetState: ROW.asset_state,
        ipv4: ROW.ipv4,
        serviceEndsAt: ROW.service_ends_at,
      },
      // A field the provider leaves out is not written, so it is no change.
      { assetState: ROW.asset_state },
    ]) {
      const { asset, rows } = await pollOnce(truth);
      expect({
        asset_state: asset.asset_state,
        ipv4: asset.ipv4,
        service_ends_at: asset.service_ends_at,
      }).toEqual(ROW);
      expect(rows).toEqual([]);
    }
  });

  test("each changed column alone writes one row that names it", async () => {
    const cases = [
      {
        field: "asset_state",
        truth: {
          assetState: "cancel_scheduled",
          ipv4: ROW.ipv4,
          serviceEndsAt: ROW.service_ends_at,
        },
        applied: { asset_state: "cancel_scheduled" },
        hidden: [],
      },
      {
        field: "ipv4",
        truth: {
          assetState: ROW.asset_state,
          ipv4: "198.51.100.7",
          serviceEndsAt: ROW.service_ends_at,
        },
        applied: { ipv4: "198.51.100.7" },
        hidden: ["198.51.100.7"],
      },
      {
        field: "service_ends_at",
        truth: {
          assetState: ROW.asset_state,
          ipv4: ROW.ipv4,
          serviceEndsAt: "2027-01-15",
        },
        applied: { service_ends_at: "2027-01-15" },
        hidden: ["2027-01-15"],
      },
    ];
    const fields = cases.map((k) => k.field);
    for (const k of cases) {
      const { inst, asset, rows } = await pollOnce(k.truth);
      expect(asset).toMatchObject(k.applied);
      expect(rows.map((r) => [r.instance_id, r.outcome])).toEqual([
        [inst, "succeeded"],
      ]);
      const detail = rows[0].detail ?? "";
      expect(detail).toContain(k.field);
      for (const other of fields.filter((f) => f !== k.field)) {
        expect(detail).not.toContain(other);
      }
      for (const value of k.hidden) expect(detail).not.toContain(value);
    }
  });

  test("a refused poll writes one failed row and no provider text", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    await store.createAsset({
      id: "asset-refused",
      instance_id: inst,
      provider: "contabo",
      provider_id: "provider-refused",
      intent_id: null,
      ...ROW,
      host_key_fingerprint: null,
      next_reconcile_at: c.now(),
    });
    const ticker = new Ticker({
      store,
      handlers: [],
      now: c.now,
      reconcile: async () => {
        throw new Error("provider returned HTTP 400");
      },
    });
    await ticker.once();
    // The failure path ran: it rescheduled the read.
    expect((await store.getAsset("asset-refused"))?.next_reconcile_at).toBe(
      c.now() + 60_000,
    );
    const rows = await providerGetRows(store);
    expect(rows.map((r) => [r.instance_id, r.outcome, r.detail])).toEqual([
      [inst, "failed", null],
    ]);
  });
});

describe("enqueue", () => {
  test("an unknown kind cannot be enqueued", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    const ticker = new Ticker({ store, handlers: [], holder: "a" });
    await expect(
      ticker.enqueue(inst, "unknown_kind" as unknown as Handler["kind"]),
    ).rejects.toThrow(/does not drive it/);
  });
});

describe("the whole-handler remote budget", () => {
  test("a multi-call handler cannot begin a call after its budget is gone", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    const started: string[] = [];
    const ticker = new Ticker({
      store,
      handlers: [
        // arm_revocation is the shape that matters: five sequential children
        // under one lease. A per-child bound would let all five run.
        fakeHandler("arm_revocation", async (ctx) => {
          for (let i = 0; i < 5; i++) {
            ctx.budget.claim(`call-${i}`);
            started.push(`call-${i}`);
            // Each call burns most of the budget.
            c.advance(40_000);
          }
          return { kind: "done" };
        }),
      ],
      holder: "a",
      now: c.now,
    });
    const op = await ticker.enqueue(inst, "arm_revocation");
    await ticker.once();
    // The budget for arm_revocation is 150s, so four 40s calls exhaust it and
    // the fifth is refused BEFORE it starts.
    expect(started).toEqual(["call-0", "call-1", "call-2", "call-3"]);
    expect((await store.getOperation(op.id))?.status).toBe("ambiguous");
  });

  test("the budget is also capped by the lease, not just by the kind's bound", async () => {
    const now = 1_000_000;
    // Bound says 150s from now; the lease says only 30s remain after the safety
    // margin. The lease wins.
    const budget = new RemoteBudget(now + 150_000, now + 90_000, () => now);
    expect(budget.remaining()).toBe(30_000);
    const spent = new RemoteBudget(now + 150_000, now + 50_000, () => now);
    expect(() => spent.claim("x")).toThrow(LeaseHeadroomLost);
  });

  test("once the lease is SPENT, no remote work may begin at all", async () => {
    // This is the other half of the two-fence rule. An expired holder may still
    // record what it did (the store's version token decides that), but it may
    // not START anything new - and time is what says so, not the token.
    const now = 1_000_000;
    const expired = new RemoteBudget(now + 150_000, now - 1, () => now);
    expect(expired.remaining()).toBeLessThanOrEqual(0);
    expect(() => expired.claim("anything")).toThrow(LeaseHeadroomLost);
    // Even a lease that has not technically expired but is inside the safety
    // margin refuses: the margin exists so a call cannot outlive the lease.
    const marginal = new RemoteBudget(
      now + 150_000,
      now + LEASE_SAFETY_MS - 1,
      () => now,
    );
    expect(() => marginal.claim("anything")).toThrow(LeaseHeadroomLost);
  });
});

describe("the lease is long enough for what it authorises", () => {
  test("every kind's whole-handler budget plus the margin fits inside a lease", async () => {
    for (const [kind, d] of Object.entries(DEADLINES)) {
      expect(
        d.maxRemoteMs + LEASE_SAFETY_MS,
        `${kind} cannot be granted enough headroom by a ${LEASE_MS}ms lease`,
      ).toBeLessThanOrEqual(LEASE_MS);
    }
  });
});

describe("attention clearing is about the condition, not the operation", () => {
  test("progress does NOT clear an operation-condition reason", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    const ticker = new Ticker({
      store,
      handlers: [
        fakeHandler("revoke_access", async () => ({
          kind: "progress",
          evidence: { moved: true },
        })),
      ],
      holder: "a",
      now: c.now,
    });
    const op = await ticker.enqueue(inst, "revoke_access");
    await raiseAttention(store, {
      instanceId: inst,
      sourceOpId: op.id,
      reasonClass: "operation_condition",
      reason: "the box did not confirm our key was removed from disk",
      severity: "warning",
    });
    await ticker.once();
    // The operation moved; the revocation still has not happened.
    expect((await store.openReasons(inst)).map((r) => r.reason)).toEqual([
      "the box did not confirm our key was removed from disk",
    ]);
    expect((await store.getInstance(inst))?.attention_state).toBe(
      "needs_operator",
    );
  });

  test("terminal success clears the conditions the operation resolved", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    const ticker = new Ticker({
      store,
      handlers: [fakeHandler("revoke_access", async () => ({ kind: "done" }))],
      holder: "a",
      now: c.now,
    });
    const op = await ticker.enqueue(inst, "revoke_access");
    await raiseAttention(store, {
      instanceId: inst,
      sourceOpId: op.id,
      reasonClass: "operation_condition",
      reason: "the box did not confirm our key was removed from disk",
      severity: "warning",
    });
    await ticker.once();
    expect(await store.openReasons(inst)).toHaveLength(0);
    expect((await store.getInstance(inst))?.attention_state).toBe("clear");
  });

  test("a reason raised by ANOTHER operation is never touched", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    const ticker = new Ticker({
      store,
      handlers: [fakeHandler("verify_https", async () => ({ kind: "done" }))],
      holder: "a",
      now: c.now,
    });
    await ticker.enqueue(inst, "verify_https");
    await raiseAttention(store, {
      instanceId: inst,
      sourceOpId: "op-someone-else",
      reasonClass: "operation_condition",
      reason: "revocation failed",
      severity: "critical",
    });
    await ticker.once();
    expect((await store.openReasons(inst)).map((r) => r.reason)).toEqual([
      "revocation failed",
    ]);
  });
});

describe("absolute deadlines do not flap", () => {
  test("progress clears the inactivity flag and leaves the absolute one crossed", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    let step = 0;
    const ticker = new Ticker({
      store,
      handlers: [
        fakeHandler("run_installer", async () => ({
          kind: "progress",
          evidence: { step: `s${step++}` },
        })),
      ],
      holder: "a",
      now: c.now,
    });
    const op = await ticker.enqueue(inst, "run_installer");
    c.advance(DEADLINES.run_installer.absoluteMs + 1000);
    await ticker.evaluateDeadlines();
    const flagged = (await store.getOperation(op.id))!;
    expect(flagged.absolute_flagged).toBe(1);
    expect(flagged.inactivity_flagged).toBe(1);

    await ticker.once();
    const after = (await store.getOperation(op.id))!;
    // New evidence answers "nothing has happened lately". It does not un-cross
    // a ceiling that has been crossed.
    expect(after.inactivity_flagged).toBe(0);
    expect(after.absolute_flagged).toBe(1);
    const reasons = (await store.openReasons(inst)).map((r) => r.reason_class);
    expect(reasons).toEqual(["absolute_deadline"]);
    expect((await store.getInstance(inst))?.attention_state).toBe(
      "needs_operator",
    );
  });
});

describe("service state", () => {
  test("moves to live only at the proven boundary", async () => {
    expect(serviceStateAfter("verify_https")).toBe("live");
    expect(serviceStateAfter("run_installer")).toBeNull();
    expect(serviceStateAfter("first_contact")).toBeNull();

    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    const ticker = new Ticker({
      store,
      handlers: [
        fakeHandler("restart_for_updates", async () => ({ kind: "done" })),
        fakeHandler("verify_https", async () => ({ kind: "done" })),
      ],
      holder: "a",
      now: c.now,
    });
    await ticker.enqueue(inst, "restart_for_updates");
    await ticker.once();
    expect((await store.getInstance(inst))?.service_state).toBe("provisioning");
    c.advance(POLL);
    await ticker.once();
    expect((await store.getInstance(inst))?.service_state).toBe("live");
  });
});

// The welcome series (welcome-mail-watch.ts) counts from the moment an office
// FIRST goes live, and its row is the only record of that moment. It is written
// in the transaction that marks the office live, so it must never fail it.
describe("first live starts the welcome series", () => {
  async function reserve(store: Store, inst: string, account: string) {
    await store.sqlRun(
      "insert into name_reservations (name, id, account_id, instance_id, plan, " +
        "coupon_id, version, created_at, updated_at) " +
        "values ($1, $2, $3, $4, 'V153', null, 1, 0, 0)",
      [`name-${inst}`, `res-${inst}`, account, inst],
    );
  }

  function httpsTicker(store: Store, now: () => number): Ticker {
    return new Ticker({
      store,
      handlers: [
        fakeHandler("verify_https", async () => ({ kind: "done" })),
        fakeHandler("power_on", async () => ({ kind: "done" })),
      ],
      holder: "a",
      now,
    });
  }

  test("provisioning to live records the moment once, for the reserving account", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    await reserve(store, inst, "acct-1");
    const ticker = httpsTicker(store, c.now);
    await ticker.enqueue(inst, "verify_https");
    const wentLive = c.now();
    await ticker.once();
    expect((await store.getInstance(inst))?.service_state).toBe("live");
    const row = await store.getWelcomeMail(inst);
    expect(row).toMatchObject({
      instance_id: inst,
      account_id: "acct-1",
      live_at: wentLive,
      tips: 1,
      next_step: 0,
      next_due_at: wentLive,
      opted_out_at: null,
    });
    // 32 random bytes, base64url: 43 characters of the URL-safe alphabet.
    expect(row!.unsubscribe_token).toMatch(/^[A-Za-z0-9_-]{43,}$/);

    // A later live transition of the same office (suspended, then powered on)
    // is not a first: the row is untouched.
    await store.sqlRun(
      "update instances set service_state = 'suspended', version = version + 1 where id = $1",
      [inst],
    );
    c.advance(60_000);
    await ticker.enqueue(inst, "power_on");
    await ticker.once();
    expect((await store.getInstance(inst))?.service_state).toBe("live");
    expect(await store.getWelcomeMail(inst)).toEqual(row);
  });

  test("an office that was live before the series existed never starts one", async () => {
    // Suspended with no row: it went live before this build. Neither a power-on
    // nor a re-run HTTPS check may greet it as new.
    const c = clock();
    const store = await tempStore(c.now);
    await store.createInstance({
      id: "inst-old",
      run_id: null,
      name: "old.test.isomux.app",
      plan: "V153",
      region: "EU",
      service_state: "suspended",
      goal: "live",
      access_window_expires_at: null,
    });
    await reserve(store, "inst-old", "acct-old");
    const ticker = httpsTicker(store, c.now);
    await ticker.enqueue("inst-old", "power_on");
    await ticker.once();
    expect((await store.getInstance("inst-old"))?.service_state).toBe("live");
    await store.sqlRun(
      "update instances set service_state = 'suspended', version = version + 1 where id = $1",
      ["inst-old"],
    );
    c.advance(POLL);
    await ticker.enqueue("inst-old", "verify_https");
    await ticker.once();
    expect((await store.getInstance("inst-old"))?.service_state).toBe("live");
    expect(await store.getWelcomeMail("inst-old")).toBeNull();
  });

  test("an office with no reservation still goes live, with no series", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    const ticker = httpsTicker(store, c.now);
    const op = await ticker.enqueue(inst, "verify_https");
    await ticker.once();
    expect((await store.getOperation(op.id))?.status).toBe("succeeded");
    expect((await store.getInstance(inst))?.service_state).toBe("live");
    expect(await store.getWelcomeMail(inst)).toBeNull();
  });
});

const POLL = 6000;

describe("audit", () => {
  test("a handler's remote steps are recorded, started before the outcome", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    const ticker = new Ticker({
      store,
      handlers: [
        fakeHandler("verify_https", async (ctx) => {
          await ctx.audit("liveness_probe", "started");
          await ctx.audit("liveness_probe", "succeeded");
          return { kind: "done" };
        }),
      ],
      holder: "a",
      now: c.now,
    });
    await ticker.enqueue(inst, "verify_https");
    await ticker.once();
    const actions = (await store.auditEvents()).map(
      (e) => `${e.action}:${e.outcome}`,
    );
    expect(actions).toContain("liveness_probe:started");
    expect(actions).toContain("liveness_probe:succeeded");
    expect(actions.indexOf("liveness_probe:started")).toBeLessThan(
      actions.indexOf("liveness_probe:succeeded"),
    );
  });
});

describe("a failure to RECORD is not a failure to act", () => {
  test("an audit write that throws after the call is ambiguous, never a retry", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    const ticker = new Ticker({
      store,
      handlers: [
        // verify_https is the read-only kind, so a plain retry would be its
        // normal answer. Even here, failing to write down what happened must
        // not read as "the call failed".
        fakeHandler(
          "verify_https",
          async () => {
            throw new ObserverWriteFailed("disk full");
          },
          true,
        ),
      ],
      holder: "a",
      now: c.now,
    });
    const op = await ticker.enqueue(inst, "verify_https");
    await ticker.once();
    expect((await store.getOperation(op.id))?.status).toBe("ambiguous");
    expect((await store.getInstance(inst))?.attention_state).toBe(
      "needs_operator",
    );
  });
});

describe("reconcile losers re-read", () => {
  test("a losing writer DISCARDS its provider response instead of replaying it", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    await store.createAsset({
      id: "asset-1",
      instance_id: inst,
      provider: "contabo",
      provider_id: "203474835",
      intent_id: null,
      asset_state: "active",
      ipv4: null,
      service_ends_at: null,
      host_key_fingerprint: null,
      next_reconcile_at: c.now(),
    });
    const ticker = new Ticker({
      store,
      handlers: [],
      holder: "a",
      now: c.now,
      reconcile: async (asset) => {
        // Another ticker got a NEWER answer from the provider and wrote it
        // while our older request was still in flight.
        await store.casAsset(asset.id, asset.version, {
          asset_state: "cancelled",
          ipv4: "10.0.0.1",
        });
        // Ours is the stale one.
        return { assetState: "active", ipv4: "192.0.2.1" };
      },
    });
    await ticker.once();
    const asset = (await store.getAsset("asset-1"))!;
    // The winner's newer truth stands. Re-reading and re-applying our older
    // response on their version would be a blind retry wearing a fresh version
    // number, which is the trap this rule exists to close.
    expect(asset.asset_state).toBe("cancelled");
    expect(asset.ipv4).toBe("10.0.0.1");
    // Our response differed from the row we read, but we changed nothing, so
    // we record nothing: the winner audits its own change.
    expect(await providerGetRows(store)).toEqual([]);
  });

  test("a failed read does not push out a newer schedule set by someone else", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    await store.createAsset({
      id: "asset-3",
      instance_id: inst,
      provider: "contabo",
      provider_id: "203474835",
      intent_id: null,
      asset_state: "active",
      ipv4: null,
      service_ends_at: null,
      host_key_fingerprint: null,
      next_reconcile_at: c.now(),
    });
    const urgent = c.now() + 1_000;
    const ticker = new Ticker({
      store,
      handlers: [],
      holder: "a",
      now: c.now,
      reconcile: async (asset) => {
        // A successful reconcile elsewhere schedules an urgent re-check.
        await store.casAsset(asset.id, asset.version, {
          next_reconcile_at: urgent,
        });
        throw new Error("our own read failed");
      },
    });
    await ticker.once();
    expect((await store.getAsset("asset-3"))?.next_reconcile_at).toBe(urgent);
  });
});

describe("audit outcomes distinguish ambiguous from failed", () => {
  test("classification is by what the error establishes", async () => {
    expect(auditOutcomeOf(new RemoteTimeoutError("killed"))).toBe("ambiguous");
    expect(auditOutcomeOf(new ObserverWriteFailed("disk full"))).toBe(
      "ambiguous",
    );
    expect(auditOutcomeOf(new IndeterminateProviderError("?"))).toBe(
      "ambiguous",
    );
    // A refusal really did establish that nothing happened.
    expect(auditOutcomeOf(new Error("provider returned HTTP 400"))).toBe(
      "failed",
    );
  });
});

describe("a real faulted provider seam reaches the audit trail as ambiguous", () => {
  test("adapter.get through the ticker, with the transport failing", async () => {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    await store.createAsset({
      id: "asset-real",
      instance_id: inst,
      provider: "contabo",
      provider_id: "203474835",
      intent_id: null,
      asset_state: "active",
      ipv4: null,
      service_ends_at: null,
      host_key_fingerprint: null,
      next_reconcile_at: c.now(),
    });
    // The REAL adapter over a transport that drops the connection - not an
    // injected error class. The classification has to survive the whole path.
    const fetchImpl: FetchLike = (url) =>
      String(url).includes("/auth/")
        ? Promise.resolve({
            ok: true,
            status: 200,
            json: () =>
              Promise.resolve({ access_token: "t", expires_in: 3600 }),
          })
        : Promise.reject(new Error("socket hang up"));
    const adapter = new ContaboAdapter({
      http: new ContaboHttp({
        fetchImpl,
        tokens: new TokenProvider(
          { clientId: "c", clientSecret: "s", apiUser: "u", apiPassword: "p" },
          fetchImpl,
        ),
      }),
      imageId: "image-uuid",
      loginUser: "root",
    });
    const ticker = new Ticker({
      store,
      handlers: [],
      holder: "a",
      now: c.now,
      reconcile: async (asset) => {
        const view = await adapter.get(asset.provider_id!);
        return { assetState: view.assetState };
      },
    });
    await ticker.once();
    const rows = await providerGetRows(store);
    expect(rows.map((r) => [r.instance_id, r.outcome, r.detail])).toEqual([
      [inst, "ambiguous", null],
    ]);
  });
});

// Task 644649b3. An Entry box becomes a Poweruser box by a plan change in the
// provider's panel. The reconcile poll is where the control plane learns of it:
// the product code moves instances.plan (which the dashboard tier and the
// reinstatement price read), and a new IPv4 moves the office DNS.
describe("a plan change in the provider's panel", () => {
  const ASSET = "asset-plan";
  const PROVIDER_ID = "203474835";

  async function bedFor(opts: {
    serviceState?: string;
    ipv4?: string | null;
    truth: () => {
      assetState: string;
      ipv4?: string;
      product?: string;
      providerId?: string;
    };
  }) {
    const c = clock();
    const store = await tempStore(c.now);
    const inst = await seed(store);
    if (opts.serviceState && opts.serviceState !== "provisioning") {
      const row = (await store.getInstance(inst))!;
      await store.casInstance(inst, row.version, {
        service_state: opts.serviceState,
      } as never);
    }
    await store.createAsset({
      id: ASSET,
      instance_id: inst,
      provider: "contabo",
      provider_id: PROVIDER_ID,
      intent_id: null,
      asset_state: "active",
      ipv4: opts.ipv4 === undefined ? "192.0.2.10" : opts.ipv4,
      service_ends_at: null,
      host_key_fingerprint: null,
      next_reconcile_at: c.now(),
    });
    // once() reconciles and then dispatches due work, so a repoint_dns the
    // poll opens is leased in the same tick. A stand-in that keeps waiting
    // holds it open, so "one open re-point" stays observable.
    const ticker = new Ticker({
      store,
      handlers: [fakeHandler("repoint_dns", async () => ({ kind: "waiting" }))],
      holder: "a",
      now: c.now,
      reconcile: async () => opts.truth(),
    });
    /** One poll, due now. */
    const poll = async () => {
      await store.sqlRun(
        "update provider_assets set next_reconcile_at = $1 where id = $2",
        [c.now(), ASSET],
      );
      await ticker.once();
    };
    const audits = async (action: string) =>
      (await store.auditEvents()).filter((e) => e.action === action);
    const reasons = async (source: string) =>
      (await store.openReasons(inst)).filter((r) => r.source_op_id === source);
    const repoints = async () =>
      (await store.operationsFor(inst)).filter((o) => o.kind === "repoint_dns");
    /** The repoint_dns rows, each as open (not terminal) or its status. */
    const repointStates = async () =>
      (await repoints()).map((o) =>
        ["pending", "running", "ambiguous"].includes(o.status)
          ? "open"
          : o.status,
      );
    return {
      c,
      store,
      inst,
      ticker,
      poll,
      audits,
      reasons,
      repoints,
      repointStates,
    };
  }

  describe("the product code moves instances.plan", () => {
    test("a known product the instance is not on yet is written once and audited in our catalogue's codes", async () => {
      const b = await bedFor({
        serviceState: "live",
        truth: () => ({
          assetState: "active",
          ipv4: "192.0.2.10",
          product: "V155",
          providerId: PROVIDER_ID,
        }),
      });
      await b.poll();
      expect((await b.store.getInstance(b.inst))?.plan).toBe("V155");
      const rows = await b.audits("plan_sync");
      expect(rows).toHaveLength(1);
      expect(rows[0].instance_id).toBe(b.inst);
      expect(rows[0].detail ?? "").toContain("V153");
      expect(rows[0].detail ?? "").toContain("V155");
      expect(await b.reasons(`plan:${ASSET}`)).toEqual([]);
      // Level-triggered: the next poll sees the plan already right.
      await b.poll();
      expect(await b.audits("plan_sync")).toHaveLength(1);
      expect((await b.store.getInstance(b.inst))?.plan).toBe("V155");
    });

    test("a product equal to the plan, or no product at all, changes nothing", async () => {
      for (const product of ["V153", undefined]) {
        const b = await bedFor({
          serviceState: "live",
          truth: () => ({
            assetState: "active",
            ipv4: "192.0.2.10",
            product,
            providerId: PROVIDER_ID,
          }),
        });
        await b.poll();
        // The poll ran: the asset row moved on.
        expect(
          (await b.store.getAsset(ASSET))!.next_reconcile_at,
        ).toBeGreaterThan(b.c.now());
        expect([product, (await b.store.getInstance(b.inst))?.plan]).toEqual([
          product,
          "V153",
        ]);
        expect(await b.audits("plan_sync")).toEqual([]);
        expect(await b.reasons(`plan:${ASSET}`)).toEqual([]);
      }
    });

    test("an unknown product is not written: it raises attention once, and a known product later writes the plan and clears it", async () => {
      let product = "V999";
      const b = await bedFor({
        serviceState: "live",
        truth: () => ({
          assetState: "active",
          ipv4: "192.0.2.10",
          product,
          providerId: PROVIDER_ID,
        }),
      });
      await b.poll();
      await b.poll();
      expect((await b.store.getInstance(b.inst))?.plan).toBe("V153");
      const open = await b.reasons(`plan:${ASSET}`);
      expect(open).toHaveLength(1);
      expect(open[0].severity).toBe("warning");
      // The provider's code is not in the attention reason; the audit trail
      // may name it.
      expect(open[0].reason).not.toContain("V999");

      product = "V155";
      await b.poll();
      expect((await b.store.getInstance(b.inst))?.plan).toBe("V155");
      expect(await b.reasons(`plan:${ASSET}`)).toEqual([]);
    });
  });

  describe("a new IPv4 re-points the office DNS", () => {
    /** The box moved to a new address. null: the answer names no instance. */
    const moved =
      (providerId: string | null = PROVIDER_ID) =>
      () => ({
        assetState: "active",
        ipv4: "192.0.2.20",
        product: "V155",
        ...(providerId === null ? {} : { providerId }),
      });

    test.each(["live", "suspended"])(
      "a %s office gets one repoint_dns, an audit row and an attention item, none carrying the address",
      async (serviceState) => {
        const b = await bedFor({ serviceState, truth: moved() });
        await b.poll();
        expect((await b.store.getAsset(ASSET))?.ipv4).toBe("192.0.2.20");
        expect(await b.repointStates()).toEqual(["open"]);
        const rows = await b.audits("ipv4_changed");
        expect(rows).toHaveLength(1);
        const open = await b.reasons(`ipv4:${ASSET}`);
        expect(open).toHaveLength(1);
        expect(open[0].severity).toBe("warning");
        for (const text of [rows[0].detail ?? "", open[0].reason]) {
          expect(text).not.toContain("192.0.2.10");
          expect(text).not.toContain("192.0.2.20");
        }
        // The service state is not the re-point's to change.
        expect((await b.store.getInstance(b.inst))?.service_state).toBe(
          serviceState,
        );
      },
    );

    test.each([
      ["a provisioning office", "provisioning", PROVIDER_ID],
      ["an answer about another instance", "live", "999999999"],
      ["an answer that names no instance", "live", null],
    ])(
      "%s is reported but not re-pointed",
      async (_label, serviceState, providerId) => {
        const b = await bedFor({ serviceState, truth: moved(providerId) });
        await b.poll();
        expect((await b.store.getAsset(ASSET))?.ipv4).toBe("192.0.2.20");
        expect(await b.repoints()).toEqual([]);
        expect(await b.audits("ipv4_changed")).toHaveLength(1);
        expect(await b.reasons(`ipv4:${ASSET}`)).toHaveLength(1);
      },
    );

    test("the first address of a new box is not a change: set_dns owns it", async () => {
      const b = await bedFor({
        serviceState: "live",
        ipv4: null,
        truth: moved(),
      });
      await b.poll();
      expect((await b.store.getAsset(ASSET))?.ipv4).toBe("192.0.2.20");
      expect(await b.repoints()).toEqual([]);
      expect(await b.audits("ipv4_changed")).toEqual([]);
      expect(await b.reasons(`ipv4:${ASSET}`)).toEqual([]);
    });

    test("a second move while a re-point is still open adds none: the open one reads the newest address", async () => {
      let ipv4 = "192.0.2.20";
      const b = await bedFor({
        serviceState: "live",
        truth: () => ({
          assetState: "active",
          ipv4,
          product: "V155",
          providerId: PROVIDER_ID,
        }),
      });
      await b.poll();
      ipv4 = "192.0.2.30";
      await b.poll();
      expect((await b.store.getAsset(ASSET))?.ipv4).toBe("192.0.2.30");
      expect(await b.repointStates()).toEqual(["open"]);
      expect(await b.audits("ipv4_changed")).toHaveLength(2);
    });

    test("the asset write and the re-point commit together: a failed enqueue leaves the old address for the next poll", async () => {
      const b = await bedFor({ serviceState: "live", truth: moved() });
      const realEnqueue = b.store.enqueue.bind(b.store);
      let refuse = true;
      b.store.enqueue = async (row) => {
        if (refuse && row.kind === "repoint_dns") {
          throw new Error("injected enqueue failure");
        }
        return realEnqueue(row);
      };
      await b.poll().catch(() => {});
      // The enabling condition: the refusal really fired on a repoint_dns.
      expect(await b.repoints()).toEqual([]);
      // Rolled back whole: if the new address had committed alone, the next
      // poll would see no drift and the DNS would stay on the old address.
      expect((await b.store.getAsset(ASSET))?.ipv4).toBe("192.0.2.10");
      expect(await b.audits("ipv4_changed")).toEqual([]);

      refuse = false;
      await b.poll();
      expect((await b.store.getAsset(ASSET))?.ipv4).toBe("192.0.2.20");
      expect(await b.repointStates()).toEqual(["open"]);
    });

    test("the re-point writes the new address, and its success clears the move's attention", async () => {
      // An acknowledgement never clears a reason (attention-ack.ts): only the
      // condition does. The condition here is office DNS on the old address,
      // so the re-point that fixes it is what clears it. Left open, the office
      // would stay needs_operator for good, and a later move would raise
      // nothing new.
      const b = await bedFor({ serviceState: "live", truth: moved() });
      const writes: string[][] = [];
      const ticker = new Ticker({
        store: b.store,
        handlers: [
          repointDnsHandler({
            officeDns: {
              officeARecords: async () => [],
              removeOfficeARecords: async () => true,
              replaceOfficeARecords: async (host: string, ipv4: string) => {
                writes.push([host, ipv4]);
              },
            },
          } as unknown as HandlerDeps),
        ],
        holder: "dns",
        now: b.c.now,
        reconcile: async () => moved()(),
      });
      await b.store.sqlRun(
        "update provider_assets set next_reconcile_at = $1 where id = $2",
        [b.c.now(), ASSET],
      );
      await ticker.once();
      expect(writes).toEqual([["cp1.test.isomux.app", "192.0.2.20"]]);
      expect((await b.repoints()).map((o) => o.status)).toEqual(["succeeded"]);
      // The move was raised and audited first, then cleared by the fix.
      expect(await b.audits("ipv4_changed")).toHaveLength(1);
      expect(
        (await b.store.auditEvents()).some(
          (e) => e.action === "raise_attention" && e.target === `ipv4:${ASSET}`,
        ),
      ).toBe(true);
      expect(await b.reasons(`ipv4:${ASSET}`)).toEqual([]);
    });

    test("a poll that loses the asset CAS opens nothing: the winner owns the change", async () => {
      const b = await bedFor({ serviceState: "live", truth: moved() });
      // The loser shape from "reconcile losers re-read": another holder
      // writes the row while this poll's answer is in flight.
      const ticker = new Ticker({
        store: b.store,
        handlers: [],
        holder: "loser",
        now: b.c.now,
        reconcile: async (asset) => {
          await b.store.casAsset(asset.id, asset.version, {
            next_reconcile_at: b.c.now() + 60_000,
          });
          return moved()();
        },
      });
      await ticker.once();
      expect((await b.store.getAsset(ASSET))?.ipv4).toBe("192.0.2.10");
      expect(await b.repoints()).toEqual([]);
      expect(await b.audits("ipv4_changed")).toEqual([]);
      expect(await b.reasons(`ipv4:${ASSET}`)).toEqual([]);
    });
  });
});

describe("a retry leaves its reason, redacted, in the evidence and the journal", () => {
  // Task 2db7c3f5: a provider 500 was retried 11 times and left no trace.
  const customerKey = "ssh-ed25519 AAAAshortblob maria-laptop";
  const longToken = "b".repeat(43);
  const leaky = (marker: string) =>
    `${marker} at https://cp1.test.isomux.app for ops@example.com\n` +
    `with ${customerKey} and ${longToken}\n\tsecond line`;
  const secrets = [
    "cp1.test.isomux.app",
    "ops@example.com",
    "maria-laptop",
    "AAAAshortblob",
    longToken,
  ];

  async function bed(
    run: (ctx: HandlerContext) => Promise<HandlerResult>,
    kind: Handler["kind"] = "verify_https",
  ) {
    const c = clock();
    const store = await tempStore(c.now);
    await store.createInstance({
      id: "inst-1",
      run_id: "run-1",
      name: "cp1.test.isomux.app",
      plan: "V153",
      region: "EU",
      service_state: "provisioning",
      goal: "live",
      access_window_expires_at: null,
      customer_ssh_key: customerKey,
    });
    const lines: string[] = [];
    const ticker = new Ticker({
      store,
      handlers: [fakeHandler(kind, run)],
      holder: "a",
      report: (line) => lines.push(line),
    });
    const op = await ticker.enqueue("inst-1", kind);
    return { c, store, lines, ticker, op };
  }

  function expectClean(text: string) {
    for (const s of secrets) expect(text).not.toContain(s);
  }

  test("a thrown retry: evidence.retry and one journal line, both redacted, on top of the row's evidence", async () => {
    let calls = 0;
    const b = await bed(async () => {
      calls++;
      if (calls === 1) return { kind: "progress", evidence: { step: "s1" } };
      throw new Error(leaky(`boom-${calls}`));
    });
    await b.ticker.once();
    expect(calls).toBe(1);
    b.c.advance(10 * 60_000);
    await b.ticker.once();
    expect(calls).toBe(2);
    const after = (await b.store.getOperation(b.op.id))!;
    expect(after.attempt).toBe(1);
    const ev = JSON.parse(after.evidence) as {
      step?: string;
      retry?: { reason: string; attempt: number; at: number };
    };
    // The row's evidence is the base when the handler threw.
    expect(ev.step).toBe("s1");
    expect(ev.retry?.attempt).toBe(1);
    expect(ev.retry?.at).toBe(b.c.now());
    expect(ev.retry?.reason).toContain("boom-2");
    expect(ev.retry?.reason).toContain("second line");
    expect(ev.retry?.reason).not.toMatch(/[\n\r\t]/);
    expectClean(ev.retry!.reason);
    const mine = b.lines.filter((l) => l.includes("boom-"));
    expect(mine.length).toBe(1);
    expect(mine[0]).toContain(b.op.id);
    expect(mine[0]).not.toMatch(/[\n\r\t]/);
    expectClean(mine[0]);

    // The next retry replaces the last one in the evidence; the journal
    // keeps both.
    b.c.advance(60 * 60_000);
    await b.ticker.once();
    expect(calls).toBe(3);
    const again = (await b.store.getOperation(b.op.id))!;
    expect(again.attempt).toBe(2);
    const ev2 = JSON.parse(again.evidence) as typeof ev;
    expect(ev2.step).toBe("s1");
    expect(ev2.retry?.attempt).toBe(2);
    expect(ev2.retry?.reason).toContain("boom-3");
    expect(ev2.retry?.reason).not.toContain("boom-2");
    expect(b.lines.filter((l) => l.includes("boom-")).length).toBe(2);
  });

  test("a returned retry keeps the handler's evidence and adds the redacted reason", async () => {
    const b = await bed(async () => ({
      kind: "retry",
      reason: leaky("returned-marker"),
      evidence: { marker: "m1" },
    }));
    await b.ticker.once();
    const after = (await b.store.getOperation(b.op.id))!;
    expect(after.attempt).toBe(1);
    const ev = JSON.parse(after.evidence) as {
      marker?: string;
      retry?: { reason: string; attempt: number };
    };
    expect(ev.marker).toBe("m1");
    expect(ev.retry?.attempt).toBe(1);
    expect(ev.retry?.reason).toContain("returned-marker");
    expectClean(ev.retry!.reason);
    const mine = b.lines.filter((l) => l.includes("returned-marker"));
    expect(mine.length).toBe(1);
    expectClean(mine[0]);
  });

  test("a retry whose result loses the fence writes no journal line", async () => {
    const b = await bed(async (ctx) => {
      const live = (await b.store.getOperation(ctx.op.id))!;
      await b.store.tryLease(
        live.id,
        live.version,
        "other",
        b.c.now() + LEASE_MS,
        b.c.now() + LEASE_MS + 1,
      );
      return { kind: "retry", reason: "fenced-marker" };
    });
    await b.ticker.once();
    const after = (await b.store.getOperation(b.op.id))!;
    // The condition this case exists for: the result was not recorded.
    expect(after.lease_holder).toBe("other");
    expect(after.attempt).toBe(0);
    expect(JSON.parse(after.evidence)?.retry).toBeUndefined();
    expect(b.lines.filter((l) => l.includes("fenced-marker")).length).toBe(0);
  });

  test("ambiguous and fatal reasons reach attention and the audit trail redacted", async () => {
    for (const kind of ["ambiguous", "fatal"] as const) {
      const marker = `${kind}-marker`;
      const b = await bed(async () => ({ kind, reason: leaky(marker) }));
      await b.ticker.once();
      const reasons = (await b.store.openReasons("inst-1")).filter((r) =>
        r.reason.includes(marker),
      );
      // The condition: the reason was raised at all.
      expect(reasons.length).toBe(1);
      expectClean(reasons[0].reason);
      expect(reasons[0].reason).not.toMatch(/[\n\r\t]/);
      const inst = (await b.store.getInstance("inst-1"))!;
      expectClean(inst.attention_reason ?? "");
      const events = await b.store.auditEvents();
      const details = events
        .map((e) => e.detail ?? "")
        .filter((d) => d.includes(marker));
      expect(details.length).toBeGreaterThan(0);
      for (const d of details) expectClean(d);
      if (kind === "fatal") {
        const failed = events.find(
          (e) => e.action === "verify_https" && e.outcome === "failed",
        );
        expect(failed?.detail ?? "").toContain(marker);
      }
      await releaseTestStores();
    }
  });
});
