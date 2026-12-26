// The projection's three promises: it does not invent progress, it does not
// hand raw evidence to a browser, and it does not show one account another
// account's office.

import { afterEach, describe, expect, test } from "bun:test";
import { Store, type OperationStatus } from "./store.ts";
import {
  openTestStore,
  PG_TEST_HOOK_TIMEOUT_MS,
  releaseTestStores,
} from "./testing/pg.ts";
import { acknowledgeAttention } from "./attention-ack.ts";
import { raiseAttention } from "./attention.ts";
import { DECLARED_UNIMPLEMENTED_KINDS } from "./operations.ts";
import { ladderFor, projectionFor } from "./progress.ts";
import {
  accountForDevSignIn,
  recordOrdinaryCheckoutSession,
  recordTerminalOrdinarySession,
  reserveOffice,
} from "./signup.ts";
import {
  CUSTOMER_CANCELLATION_REASON,
  LIFECYCLE_REASON,
  lifecycleOperationId,
} from "./lifecycle.ts";

async function tempStore(now?: () => number): Promise<Store> {
  return await openTestStore(now);
}

afterEach(async () => {
  await releaseTestStores();
}, PG_TEST_HOOK_TIMEOUT_MS);

async function signedUp(
  store: Store,
  over: { email?: string; name?: string } = {},
) {
  const account = await accountForDevSignIn(
    store,
    over.email ?? "a@example.com",
  );
  const out = await reserveOffice(store, {
    accountId: account.id,
    officeName: over.name ?? "acme",
    plan: "office",
  });
  if (!out.ok) throw new Error(`signup failed: ${out.reason}`);
  return out;
}

async function signedUpAccountId(store: Store): Promise<string> {
  return (await store.sqlGet<{ account_id: string }>(
    "select account_id from name_reservations limit 1",
  ))!.account_id;
}

async function addOp(
  store: Store,
  instanceId: string,
  kind: string,
  status: OperationStatus,
  evidence: unknown = {},
): Promise<void> {
  const id = `op-${kind}-${await store.nextSeq("audit")}`;
  await store.enqueue({
    id,
    instance_id: instanceId,
    kind,
    inactivity_deadline_at: store.now() + 60_000,
    absolute_deadline_at: store.now() + 120_000,
    evidence,
  });
  if (status !== "pending") {
    await store.sqlRun("update operations set status = $1 where id = $2", [
      status,
      id,
    ]);
  }
}

/** The adoption the exercise helper performs: an existing box linked to a
 * signed-up instance, with no create_instance row anywhere. */
async function adopt(store: Store, instanceId: string): Promise<void> {
  const asset = (await store.assetForInstance(instanceId))!;
  await store.tx(async () => {
    await store.casAsset(asset.id, asset.version, {
      provider_id: "203474835",
      ipv4: "169.58.97.2",
      asset_state: "active",
    });
  });
}

describe("the ladder is walked, not written down", () => {
  test("each goal yields exactly its chain", async () => {
    expect(ladderFor("first_contact")).toEqual([
      "create_instance",
      "wait_for_address",
      "wait_for_ssh",
      "first_contact",
      "arm_revocation",
    ]);
    expect(ladderFor("installed")).toEqual([
      "create_instance",
      "wait_for_address",
      "wait_for_ssh",
      "first_contact",
      "arm_revocation",
      "wait_for_package_manager",
      "set_dns",
      "run_installer",
    ]);
    // A HOSTED OFFICE STOPS AT verify_https. Slice 4b: minting before the
    // customer asks would put a live credential wherever the provisioner's
    // output goes, so `live` ends at verified-live and the dashboard's request
    // is what opens the mint.
    expect(ladderFor("live")).toEqual([
      "create_instance",
      "wait_for_address",
      "wait_for_ssh",
      "first_contact",
      "arm_revocation",
      "wait_for_package_manager",
      "set_dns",
      "run_installer",
      "restart_for_updates",
      "verify_https",
    ]);
    // The OPERATOR's deliberate one-command flow still mints and revokes: it is
    // invoked interactively, and its invite goes to the reporter with the
    // redacted-transcript contract.
    expect(ladderFor("handed_off")).toEqual([
      ...ladderFor("live"),
      "mint_invite",
      "revoke_access",
    ]);
  });

  test("no ladder can contain a kind nothing drives, or a suspension", async () => {
    for (const goal of [
      "first_contact",
      "installed",
      "live",
      "handed_off",
    ] as const) {
      const ladder = ladderFor(goal);
      for (const kind of DECLARED_UNIMPLEMENTED_KINDS) {
        expect(ladder).not.toContain(kind);
      }
      expect(ladder).not.toContain("power_off");
    }
  });

  test("a signup's goal is live, so no revoke step is promised", async () => {
    const store = await tempStore();
    const { reservation, account } = await signedUp(store);
    const view = (await projectionFor(store, {
      accountId: account.id,
      instanceId: reservation.instance_id,
    }))!;
    expect(view.steps.map((s) => s.kind)).not.toContain("revoke_access");
  });
});

describe("it does not invent progress", () => {
  // The office page offers Continue only while the checkout can be paid; once
  // it is over, the name is free and a new signup takes it (task 9ed7430a).
  test("a reservation whose checkout is over says so; a live or paid one does not", async () => {
    const store = await tempStore();
    const { reservation, account } = await signedUp(store);
    const view = async () =>
      (await projectionFor(store, {
        accountId: account.id,
        instanceId: reservation.instance_id,
      }))!.checkoutOver;
    expect(await view()).toBe(false);

    expect(
      await recordOrdinaryCheckoutSession(store, reservation, {
        id: "cs-over",
        expiresAt: store.now() + 86_400_000,
      }),
    ).toBe(true);
    expect(await view()).toBe(false);
    expect(
      await recordTerminalOrdinarySession(store, reservation.id, "cs-over"),
    ).toBe(true);
    expect(await view()).toBe(true);

    // A create operation means it is paid, whatever the checkout says.
    await addOp(store, reservation.instance_id, "create_instance", "pending");
    expect(await view()).toBe(false);
  });

  test("a fresh signup shows every step waiting and is not ready", async () => {
    const store = await tempStore();
    const { reservation, account } = await signedUp(store);
    const sqlGet = store.sqlGet.bind(store);
    let statements = 0;
    store.sqlGet = async <T>(sql: string, args = []) => {
      statements++;
      return sqlGet<T>(sql, args);
    };
    const view = (await projectionFor(store, {
      accountId: account.id,
      instanceId: reservation.instance_id,
    }))!;
    expect(statements).toBe(1);
    expect(view.origin).toBe("created");
    expect(view.steps.every((s) => s.state === "waiting")).toBe(true);
    expect(view.ready).toBe(false);
  });

  test("statuses map to states, and ambiguous is checking rather than failed", async () => {
    const store = await tempStore();
    const { reservation, account } = await signedUp(store);
    const id = reservation.instance_id;
    await addOp(store, id, "wait_for_ssh", "succeeded");
    await addOp(store, id, "first_contact", "failed");
    await addOp(store, id, "arm_revocation", "ambiguous");
    await addOp(store, id, "wait_for_package_manager", "running");
    const view = (await projectionFor(store, {
      accountId: account.id,
      instanceId: id,
    }))!;
    const byKind = new Map(view.steps.map((s) => [s.kind, s.state]));
    expect(byKind.get("wait_for_ssh")).toBe("done");
    expect(byKind.get("first_contact")).toBe("failed");
    expect(byKind.get("arm_revocation")).toBe("checking");
    expect(byKind.get("wait_for_package_manager")).toBe("active");
    expect(byKind.get("run_installer")).toBe("waiting");
  });

  test("step timings use one operation run and only settle at a terminal status", async () => {
    const store = await tempStore(() => 10_000);
    const { reservation, account } = await signedUp(store);
    const id = reservation.instance_id;
    await addOp(store, id, "wait_for_ssh", "succeeded");
    await addOp(store, id, "arm_revocation", "ambiguous");
    await store.sqlRun(
      "update operations set created_at = $1, updated_at = $2 where instance_id = $3 and kind = $4",
      [8_000, 9_500, id, "wait_for_ssh"],
    );
    await store.sqlRun(
      "update operations set created_at = $1, updated_at = $2 where instance_id = $3 and kind = $4",
      [8_000, 9_500, id, "arm_revocation"],
    );

    const view = (await projectionFor(store, {
      accountId: account.id,
      instanceId: id,
    }))!;
    const byKind = new Map(view.steps.map((step) => [step.kind, step]));
    expect(byKind.get("create_instance")).toMatchObject({
      startedAt: null,
      finishedAt: null,
      elapsedMs: null,
    });
    expect(byKind.get("arm_revocation")).toMatchObject({
      startedAt: 8_000,
      finishedAt: null,
      elapsedMs: null,
    });
    expect(byKind.get("wait_for_ssh")).toMatchObject({
      startedAt: 8_000,
      finishedAt: 9_500,
      elapsedMs: 1_500,
    });
    expect(view.asOf).toBe(10_000);
  });

  test("a backwards terminal clock jump cannot produce a negative duration", async () => {
    const store = await tempStore(() => 10_000);
    const { reservation, account } = await signedUp(store);
    const id = reservation.instance_id;
    await addOp(store, id, "wait_for_ssh", "succeeded");
    await store.sqlRun(
      "update operations set created_at = $1, updated_at = $2 where instance_id = $3 and kind = $4",
      [9_000, 8_000, id, "wait_for_ssh"],
    );
    const view = (await projectionFor(store, {
      accountId: account.id,
      instanceId: id,
    }))!;
    expect(
      view.steps.find((step) => step.kind === "wait_for_ssh")?.elapsedMs,
    ).toBe(0);
  });

  test("ready rests on a succeeded verify_https, not on how far the ladder got", async () => {
    const store = await tempStore();
    const { reservation, account } = await signedUp(store);
    const id = reservation.instance_id;
    await addOp(store, id, "verify_https", "running", { rung: "tls" });
    const running = (await projectionFor(store, {
      accountId: account.id,
      instanceId: id,
    }))!;
    expect(running.ready).toBe(false);
    await store.sqlRun(
      "update operations set status = 'succeeded' where kind = $1",
      ["verify_https"],
    );
    const done = (await projectionFor(store, {
      accountId: account.id,
      instanceId: id,
    }))!;
    expect(done.ready).toBe(true);
  });
});

// An office from before this step has no row for it and never gets one. The
// CLI's `finish` opens the HTTPS check without it too.
test("the restart step shows during setup, and not on an office that passed it by", async () => {
  const store = await tempStore();
  const { reservation, account } = await signedUp(store);
  const id = reservation.instance_id;
  const read = async () => {
    const view = (await projectionFor(store, {
      accountId: account.id,
      instanceId: id,
    }))!;
    expect(view.steps.at(-1)?.kind).toBe("verify_https");
    return view.steps.find((s) => s.kind === "restart_for_updates")?.state;
  };
  await addOp(store, id, "run_installer", "running");
  expect(await read()).toBe("waiting");
  for (const status of ["running", "succeeded"] as const) {
    await store.sqlRun("delete from operations where kind = 'verify_https'");
    await addOp(store, id, "verify_https", status);
    expect([status, await read()]).toEqual([status, undefined]);
  }
  await addOp(store, id, "restart_for_updates", "succeeded");
  expect(await read()).toBe("done");
});

describe("a deleted office", () => {
  test("is ended: not ready, with no SSH command and no attention", async () => {
    const store = await tempStore();
    const { reservation, account } = await signedUp(store);
    const id = reservation.instance_id;
    await addOp(store, id, "verify_https", "succeeded");
    await store.sqlRun(
      "update instances set customer_ssh_key_fingerprint = $1, ssh_login_user = $2 where id = $3",
      ["SHA256:test", "owner", id],
    );
    await raiseAttention(store, {
      instanceId: id,
      sourceOpId: "lifecycle-promise-broken",
      reasonClass: "operation_condition",
      reason: "the provider asset is gone before the promised date",
      severity: "critical",
      actor: "lifecycle",
    });
    const read = async () =>
      (await projectionFor(store, { accountId: account.id, instanceId: id }))!;

    // The same rows before the box is gone: the fixture is a ready office.
    const live = await read();
    expect(live).toMatchObject({ ready: true, ended: false });
    // Only the login: the page builds the command, so a server that still
    // sends "ssh owner@host" would render "ssh -i <key> ssh owner@host".
    expect(live.sshTarget).toBe(`owner@${live.hostname}`);
    expect(live.attention).toHaveLength(1);

    await store.sqlRun(
      "update instances set service_state = 'deprovisioned' where id = $1",
      [id],
    );
    const gone = await read();
    expect(gone).toMatchObject({
      ready: false,
      ended: true,
      sshTarget: null,
      attention: [],
    });
  });
});

describe("the adopted path", () => {
  test("an adopted run never shows a waiting create step beside real progress", async () => {
    const store = await tempStore();
    const { reservation, account } = await signedUp(store);
    const id = reservation.instance_id;
    await adopt(store, id);
    await addOp(store, id, "wait_for_ssh", "succeeded");
    await addOp(store, id, "run_installer", "running", { phase: "running" });
    const view = (await projectionFor(store, {
      accountId: account.id,
      instanceId: id,
    }))!;
    expect(view.origin).toBe("adopted");
    expect(view.steps.map((s) => s.kind)).not.toContain("create_instance");
    expect(view.steps.find((s) => s.kind === "wait_for_ssh")?.state).toBe(
      "done",
    );
  });

  test("a cancel-scheduled box is still an adopted box", async () => {
    const store = await tempStore();
    const { reservation, account } = await signedUp(store);
    const id = reservation.instance_id;
    await adopt(store, id);
    await addOp(store, id, "wait_for_ssh", "succeeded");
    // What the provider says about BILLING is not what we say about whether a
    // box exists: the first reconcile against a cancel-scheduled box moves the
    // asset state, and the office does not become un-adopted.
    const asset = (await store.assetForInstance(id))!;
    await store.tx(async () => {
      await store.casAsset(asset.id, asset.version, {
        asset_state: "cancel_scheduled",
      });
    });
    const view = (await projectionFor(store, {
      accountId: account.id,
      instanceId: id,
    }))!;
    expect(view.origin).toBe("adopted");
    expect(view.steps.map((s) => s.kind)).not.toContain("create_instance");
  });

  test("a linked asset with no operations is still a created office", async () => {
    const store = await tempStore();
    const { reservation, account } = await signedUp(store);
    await adopt(store, reservation.instance_id);
    const view = (await projectionFor(store, {
      accountId: account.id,
      instanceId: reservation.instance_id,
    }))!;
    expect(view.origin).toBe("created");
    expect(view.steps[0].kind).toBe("create_instance");
    expect(view.steps[0].state).toBe("waiting");
  });

  test("a real create row keeps the create step, adopted or not", async () => {
    const store = await tempStore();
    const { reservation, account } = await signedUp(store);
    const id = reservation.instance_id;
    await adopt(store, id);
    await addOp(store, id, "create_instance", "succeeded");
    await addOp(store, id, "wait_for_ssh", "running");
    const view = (await projectionFor(store, {
      accountId: account.id,
      instanceId: id,
    }))!;
    expect(view.origin).toBe("created");
    expect(view.steps[0].kind).toBe("create_instance");
    expect(view.steps[0].state).toBe("done");
  });

  test("an operation outside the goal's chain is shown, not hidden", async () => {
    const store = await tempStore();
    const { reservation, account } = await signedUp(store);
    const id = reservation.instance_id;
    await addOp(store, id, "revoke_access", "running");
    const view = (await projectionFor(store, {
      accountId: account.id,
      instanceId: id,
    }))!;
    expect(view.steps.map((s) => s.kind)).not.toContain("revoke_access");
    expect(view.otherOperations.map((s) => s.kind)).toEqual(["revoke_access"]);
    expect(view.otherOperations[0].state).toBe("active");
  });
});

describe("evidence never reaches the browser raw", () => {
  test("hostile and unlisted evidence fields are dropped", async () => {
    const store = await tempStore();
    const { reservation, account } = await signedUp(store);
    const id = reservation.instance_id;
    await addOp(store, id, "run_installer", "running", {
      phase: "running",
      step: "install service; cat /root/.ssh/id_ed25519",
      detail: "sk_test_hostile_fixture_value",
      last: "ssh: connect to host 169.58.97.2 port 22: Connection refused",
      runId: "run-20260809-abcd",
      surprise: "a field a future handler added",
    });
    await addOp(store, id, "wait_for_package_manager", "running", {
      busy: "Unable to acquire the dpkg frontend lock, held by pid 900 (unattended-upgr)",
    });
    const view = (await projectionFor(store, {
      accountId: account.id,
      instanceId: id,
    }))!;
    const serialised = JSON.stringify(view);
    expect(serialised).not.toContain("sk_test_");
    expect(serialised).not.toContain("id_ed25519");
    expect(serialised).not.toContain("Connection refused");
    expect(serialised).not.toContain("dpkg frontend lock");
    expect(serialised).not.toContain("run-20260809-abcd");
    expect(serialised).not.toContain("a field a future handler added");
    // The one allowlisted field still comes through, mapped to our words.
    expect(view.steps.find((s) => s.kind === "run_installer")?.detail).toBe(
      "installer running",
    );
  });

  test("an oversized or unparseable marker is dropped rather than trimmed", async () => {
    const store = await tempStore();
    const { reservation, account } = await signedUp(store);
    const id = reservation.instance_id;
    await addOp(store, id, "run_installer", "running", {
      step: "x".repeat(10_000),
    });
    const big = (await projectionFor(store, {
      accountId: account.id,
      instanceId: id,
    }))!;
    expect(
      big.steps.find((s) => s.kind === "run_installer")?.detail,
    ).toBeNull();

    await store.sqlRun("update operations set evidence = $1 where kind = $2", [
      "not json at all",
      "run_installer",
    ]);
    const broken = (await projectionFor(store, {
      accountId: account.id,
      instanceId: id,
    }))!;
    expect(
      broken.steps.find((s) => s.kind === "run_installer")?.detail,
    ).toBeNull();
  });

  test("a well-formed marker and a liveness rung become our own words", async () => {
    const store = await tempStore();
    const { reservation, account } = await signedUp(store);
    const id = reservation.instance_id;
    await addOp(store, id, "run_installer", "running", {
      step: "install-service",
    });
    await addOp(store, id, "verify_https", "running", { rung: "tls" });
    const view = (await projectionFor(store, {
      accountId: account.id,
      instanceId: id,
    }))!;
    expect(view.steps.find((s) => s.kind === "run_installer")?.detail).toBe(
      "step: install-service",
    );
    expect(view.steps.find((s) => s.kind === "verify_https")?.detail).toBe(
      "waiting for the certificate",
    );
  });

  test("finished progress details disappear, but failed details remain", async () => {
    const store = await tempStore();
    const { reservation, account } = await signedUp(store);
    const id = reservation.instance_id;
    await addOp(store, id, "run_installer", "succeeded", {
      step: "install-services",
    });
    await addOp(store, id, "wait_for_ssh", "succeeded", { probes: 4 });
    const finished = (await projectionFor(store, {
      accountId: account.id,
      instanceId: id,
    }))!;
    expect(
      finished.steps.find((s) => s.kind === "run_installer")?.detail,
    ).toBeNull();
    expect(
      finished.steps.find((s) => s.kind === "wait_for_ssh")?.detail,
    ).toBeNull();

    // The count of tries to reach the server is for the operator: no status
    // shows it.
    for (const status of ["running", "failed"]) {
      await store.sqlRun(
        "update operations set status = $1 where instance_id = $2 and kind in ('run_installer', 'wait_for_ssh')",
        [status, id],
      );
      const view = (await projectionFor(store, {
        accountId: account.id,
        instanceId: id,
      }))!;
      const detail = (kind: string) =>
        view.steps.find((s) => s.kind === kind)?.detail;
      expect([status, detail("run_installer")]).toEqual([
        status,
        "step: install-services",
      ]);
      expect([status, detail("wait_for_ssh")]).toEqual([status, null]);
    }
  });
});

describe("attention", () => {
  test("renders by class and severity, never as the operator's own words", async () => {
    const store = await tempStore();
    const { reservation, account } = await signedUp(store);
    const id = reservation.instance_id;
    await addOp(store, id, "run_installer", "running");
    await raiseAttention(store, {
      instanceId: id,
      sourceOpId: "op-run_installer-1",
      reasonClass: "inactivity_deadline",
      reason:
        "systemd reports OnCalendar=2026-09-08 12:00:00 UTC for /root/secret-timer",
      severity: "warning",
      actor: "tick",
    });
    const view = (await projectionFor(store, {
      accountId: account.id,
      instanceId: id,
    }))!;
    expect(view.attention).toHaveLength(1);
    expect(view.attention[0].reasonClass).toBe("inactivity_deadline");
    expect(view.attention[0].severity).toBe("warning");
    expect(JSON.stringify(view)).not.toContain("secret-timer");
    expect(JSON.stringify(view)).not.toContain("OnCalendar");
  });

  test("acknowledging is not clearing: the condition still renders", async () => {
    const store = await tempStore();
    const { reservation, account } = await signedUp(store);
    const id = reservation.instance_id;
    await addOp(store, id, "run_installer", "running");
    await raiseAttention(store, {
      instanceId: id,
      sourceOpId: "op-run_installer-1",
      reasonClass: "absolute_deadline",
      reason: "the installer passed its ceiling",
      severity: "critical",
      actor: "tick",
    });
    await acknowledgeAttention(store, id, "Nil");
    const view = (await projectionFor(store, {
      accountId: account.id,
      instanceId: id,
    }))!;
    expect(view.attention).toHaveLength(1);
    expect(view.attention[0].acknowledged).toBe(true);
  });
});

describe("tenant scope", () => {
  test("another account's instance projects to null, as does an unknown one", async () => {
    const store = await tempStore();
    const mine = await signedUp(store);
    const theirs = await signedUp(store, {
      email: "b@example.com",
      name: "beta",
    });
    expect(
      await projectionFor(store, {
        accountId: mine.account.id,
        instanceId: theirs.reservation.instance_id,
      }),
    ).toBeNull();
    expect(
      await projectionFor(store, {
        accountId: mine.account.id,
        instanceId: "inst-nope",
      }),
    ).toBeNull();
  });
});

describe("what the page is allowed to claim about our key", () => {
  const NOW = 1_700_000_000_000;

  async function frozen() {
    const store = await tempStore(() => NOW);
    const { reservation, account } = await signedUp(store);
    const read = async () =>
      (await projectionFor(store, {
        accountId: account.id,
        instanceId: reservation.instance_id,
      }))!.access;
    return { store, id: reservation.instance_id, read };
  }

  /** The ceiling signup wrote, moved to a chosen instant. Rewriting the row
   * directly is the only way: the store refuses to update that column, which is
   * the property that makes it worth trusting. */
  async function ceilingAt(
    store: Store,
    id: string,
    at: number,
  ): Promise<void> {
    await store.sqlRun(
      "update instances set access_window_expires_at = $1 where id = $2",
      [at, id],
    );
  }

  test("a fresh reservation has no box, so no key is claimed", async () => {
    const { store, id, read } = await frozen();
    // Pristine is what earns the claim: the placeholder asset untouched.
    expect((await store.assetForInstance(id))?.asset_state).toBe("none");
    expect((await store.assetForInstance(id))?.provider_id).toBeNull();
    expect((await read()).state).toBe("not_started");
    expect((await read()).ceilingProven).toBe(false);
  });

  test("an AMBIGUOUS create is unknown access, never 'no key'", async () => {
    const { store, id, read } = await frozen();
    const asset = (await store.assetForInstance(id))!;
    await store.tx(async () => {
      await store.casAsset(asset.id, asset.version, {
        asset_state: "order_ambiguous",
      });
    });
    await addOp(store, id, "create_instance", "ambiguous");
    // A machine may exist carrying our key that we cannot yet name. That is
    // unknown, and the page must not say there is no key.
    expect((await read()).state).toBe("needs_attention");
    expect((await store.assetForInstance(id))?.provider_id).toBeNull();
  });

  test("a create that has been ATTEMPTED at all stops the no-key claim", async () => {
    const { store, id, read } = await frozen();
    // The window the discriminator exists for: the operation row is open while
    // the asset is still the placeholder, so asset state alone would say
    // pristine.
    expect((await store.assetForInstance(id))?.asset_state).toBe("none");
    await addOp(store, id, "create_instance", "pending");
    expect((await read()).state).toBe("needs_attention");
  });

  test("an order_pending asset is unknown even with no create row read back", async () => {
    const { store, id, read } = await frozen();
    const asset = (await store.assetForInstance(id))!;
    await store.tx(async () => {
      await store.casAsset(asset.id, asset.version, {
        asset_state: "order_pending",
      });
    });
    expect((await read()).state).toBe("needs_attention");
  });

  test("an instance whose asset row is missing is unknown, not absent", async () => {
    const { store, id, read } = await frozen();
    await store.sqlRun("delete from provider_assets where instance_id = $1", [
      id,
    ]);
    expect((await read()).state).toBe("needs_attention");
  });

  test("a linked box before its ceiling holds a key", async () => {
    const { store, id, read } = await frozen();
    await adopt(store, id);
    await ceilingAt(store, id, NOW + 60_000);
    expect((await read()).state).toBe("held");
    // No first contact yet, so the instant is ours and not the box's: the page
    // may say a key is held and may NOT name a date.
    expect((await read()).ceilingProven).toBe(false);
    await addOp(store, id, "first_contact", "succeeded");
    expect((await read()).state).toBe("held");
    expect((await read()).ceilingProven).toBe(true);
  });

  test("with first contact proven, the exact ceiling is already past", async () => {
    const { store, id, read } = await frozen();
    await adopt(store, id);
    await addOp(store, id, "first_contact", "succeeded");
    await ceilingAt(store, id, NOW + 1);
    expect((await read()).state).toBe("held");
    await ceilingAt(store, id, NOW);
    expect((await read()).state).toBe("gone");
    await ceilingAt(store, id, NOW - 1);
    expect((await read()).state).toBe("gone");
  });

  test("a crossed ceiling without proven first contact is neither held nor gone", async () => {
    const { store, id, read } = await frozen();
    await adopt(store, id);
    await addOp(store, id, "first_contact", "failed");
    await ceilingAt(store, id, NOW - 1);
    expect((await read()).state).toBe("needs_attention");
  });

  test("an enqueued or failed revocation is not proof", async () => {
    const { store, id, read } = await frozen();
    await adopt(store, id);
    await ceilingAt(store, id, NOW + 60_000);
    await addOp(store, id, "revoke_access", "running");
    expect((await read()).state).toBe("held");
    await store.sqlRun(
      "update operations set status = 'failed' where kind = $1",
      ["revoke_access"],
    );
    expect((await read()).state).toBe("held");
  });

  test("a SUCCEEDED revocation means the key is gone, whatever the ceiling says", async () => {
    const { store, id, read } = await frozen();
    await adopt(store, id);
    await ceilingAt(store, id, NOW + 86_400_000);
    await addOp(store, id, "revoke_access", "succeeded");
    expect((await read()).state).toBe("gone");
    const view = (await projectionFor(store, {
      accountId: await signedUpAccountId(store),
      instanceId: id,
    }))!;
    // And the page cannot then say both things: the operation reads done too.
    expect(
      view.otherOperations.find((s) => s.kind === "revoke_access")?.state,
    ).toBe("done");
  });
});

describe("comped means an ACTIVE full discount", () => {
  test("an accepted attempt without a replacement keeps the latest subscription", async () => {
    const store = await tempStore(() => 10_000);
    const { reservation, account } = await signedUp(store);
    await store.sqlRun(
      "insert into subscriptions (id, account_id, instance_id, stripe_customer_id, " +
        "status, cancel_at_period_end, cancellation_policy, ever_full_discount, " +
        "payment_failures, episode_state, version, created_at, updated_at) " +
        "values ('sub-original', $1, $2, 'cus-1', 'active', 0, 'launch', 0, 0, 'none', 1, 1, 1)",
      [account.id, reservation.instance_id],
    );
    await store.sqlRun(
      "insert into reinstatement_attempts (id, account_id, reservation_id, instance_id, " +
        "closed_subscription_id, closed_ended_at, new_subscription_id, checkout_generation, " +
        "accepted_at, fence_expires_at, stripe_expires_at, state, version, created_at, updated_at) " +
        "values ('attempt-null', $1, $2, $3, 'closed-missing', 1, null, 1, 2, 3, 3, 'accepted', 1, 1, 1)",
      [account.id, reservation.id, reservation.instance_id],
    );
    const view = (await projectionFor(store, {
      accountId: account.id,
      instanceId: reservation.instance_id,
    }))!;
    expect(view.subscription?.status).toBe("active");
  });

  async function withDiscount(
    store: Store,
    instanceId: string,
    percent: number | null,
    endsAt: number | null,
  ): Promise<void> {
    await store.sqlRun(
      "insert into subscriptions (id, account_id, instance_id, stripe_customer_id, " +
        "status, cancel_at_period_end, discount_percent_off, discount_ends_at, " +
        "ever_full_discount, payment_failures, episode_state, version, created_at, updated_at) " +
        "values ('sub_1', 'acct', $1, 'cus_1', 'active', 0, $2, $3, 1, 0, 'none', 1, $4, $5)",
      [instanceId, percent, endsAt, store.now(), store.now()],
    );
  }

  test("the boundary is exact, and a frozen clock is what proves it", async () => {
    // The clock has to be FROZEN for this to mean anything: with a real one,
    // "ends exactly now" has already passed by the time the projection reads
    // it, and `>=` would pass the test while being wrong.
    const NOW = 1_700_000_000_000;
    const store = await tempStore(() => NOW);
    const { reservation, account } = await signedUp(store);
    await withDiscount(store, reservation.instance_id, 100, null);
    const read = async () =>
      (await projectionFor(store, {
        accountId: account.id,
        instanceId: reservation.instance_id,
      }))!.subscription!.comped;

    // A discount with no end is comped.
    expect(await read()).toBe(true);
    await store.sqlRun("update subscriptions set discount_ends_at = $1", [
      NOW - 1,
    ]);
    expect(await read()).toBe(false);
    // Ending AT this instant is over: the discount does not cover it.
    await store.sqlRun("update subscriptions set discount_ends_at = $1", [NOW]);
    expect(await read()).toBe(false);
    await store.sqlRun("update subscriptions set discount_ends_at = $1", [
      NOW + 1,
    ]);
    expect(await read()).toBe(true);
  });

  test("a partial discount is never comped, however live", async () => {
    const store = await tempStore();
    const { reservation, account } = await signedUp(store);
    await withDiscount(
      store,
      reservation.instance_id,
      50,
      store.now() + 60_000,
    );
    expect(
      (await projectionFor(store, {
        accountId: account.id,
        instanceId: reservation.instance_id,
      }))!.subscription?.comped,
    ).toBe(false);
  });
});

describe("who scheduled the end", () => {
  // The page shows "Keep my office" only for "customer", so every other reason
  // (a dispute, a failed payment, none, one Stripe adds later) must not read as
  // "customer". Null once the subscription has ended or no end is scheduled.
  test("each reason maps to who scheduled the end, and only a running scheduled end has one", async () => {
    const NOW = 1_700_000_000_000;
    const store = await tempStore(() => NOW);
    const { reservation, account } = await signedUp(store);
    await store.sqlRun(
      "insert into subscriptions (id, account_id, instance_id, stripe_customer_id, " +
        "status, current_period_end, cancel_at_period_end, cancellation_policy, " +
        "ever_full_discount, payment_failures, episode_state, version, created_at, updated_at) " +
        "values ('sub_1', $1, $2, 'cus_1', 'active', $3, 0, 'launch', 0, 0, 'none', 1, $4, $4)",
      [account.id, reservation.instance_id, NOW + 86_400_000, NOW],
    );
    const cases: [number, string | null, number | null, string | null][] = [
      [1, "cancellation_requested", null, "customer"],
      [1, "payment_disputed", null, "dispute"],
      [1, "payment_failed", null, "other"],
      [1, null, null, "other"],
      [1, "a_reason_stripe_adds_later", null, "other"],
      [0, null, null, null],
      [0, "payment_disputed", null, null],
      [1, "payment_disputed", NOW - 1000, null],
      [1, "cancellation_requested", NOW - 1000, null],
    ];
    const seen: unknown[] = [];
    for (const [scheduled, reason, endedAt] of cases) {
      await store.sqlRun(
        "update subscriptions set cancel_at_period_end = $1, cancellation_reason = $2, " +
          "ended_at = $3, status = $4 where id = 'sub_1'",
        [scheduled, reason, endedAt, endedAt === null ? "active" : "canceled"],
      );
      const view = (await projectionFor(store, {
        accountId: account.id,
        instanceId: reservation.instance_id,
      }))!;
      // The row under test is the one the view read.
      expect(view.subscription?.cancelAtPeriodEnd).toBe(scheduled === 1);
      expect(view.subscription?.endedAt).toBe(endedAt);
      seen.push([
        scheduled,
        reason,
        endedAt,
        view.subscription?.scheduledEndBy,
      ]);
    }
    expect(seen).toEqual(cases);
  });
});

describe("the price the office shows", () => {
  async function tierWith(
    currency: string | null | "no subscription",
    endedAt: number | null = null,
  ) {
    const store = await tempStore();
    const { reservation, account } = await signedUp(store);
    if (currency !== "no subscription") {
      await store.sqlRun(
        "insert into subscriptions (id, account_id, instance_id, stripe_customer_id, " +
          "status, cancel_at_period_end, ever_full_discount, payment_failures, " +
          "episode_state, version, created_at, updated_at) " +
          "values ('sub_1', $1, $2, 'cus_1', 'active', 0, 0, 0, 'none', 1, $3, $3)",
        [account.id, reservation.instance_id, store.now()],
      );
      if (currency !== null)
        await store.sqlRun("update subscriptions set currency = $1", [
          currency,
        ]);
      if (endedAt !== null)
        await store.sqlRun(
          "update subscriptions set status = 'canceled', ended_at = $1",
          [endedAt],
        );
    }
    const view = (await projectionFor(store, {
      accountId: account.id,
      instanceId: reservation.instance_id,
    }))!;
    return view.tier;
  }

  test("is in the currency the subscription pays in", async () => {
    expect((await tierWith("usd")).currency).toBe("USD");
    expect((await tierWith("eur")).currency).toBe("EUR");
  });

  test("a subscription cached before the column existed paid in euros", async () => {
    const tier = await tierWith(null);
    expect(tier.currency).toBe("EUR");
    expect(tier.customerPrice?.amounts.EUR).toBe(8);
  });

  // Nil, 2026-11-07: a euro subscriber keeps the euro price while the
  // subscription lasts. One that has ended pays nothing; coming back
  // (reinstatement) sells the dollar price, so the card shows that.
  test("an ended subscription shows the dollar list price", async () => {
    for (const currency of ["eur", null, "usd"]) {
      const tier = await tierWith(currency, 1_700_000_000_000);
      // The enabling condition: the plan itself is known and priced.
      expect([currency, tier.label]).toEqual([currency, "Entry"]);
      expect([currency, tier.currency]).toEqual([currency, null]);
    }
  });

  test("before Checkout is done, no currency is claimed", async () => {
    const tier = await tierWith("no subscription");
    // The enabling condition: the plan itself is known and priced.
    expect(tier.label).toBe("Entry");
    expect(tier.currency).toBeNull();
  });
});

describe("reinstatement eligibility", () => {
  test("a suspended phase publishes a real non-phase refusal", async () => {
    const NOW = 1_700_000_000_000;
    const endedAt = NOW - 1_000;
    const store = await tempStore(() => NOW);
    const { reservation, account } = await signedUp(store);
    const instanceId = reservation.instance_id;
    await adopt(store, instanceId);
    const instance = (await store.getInstance(instanceId))!;
    await store.casInstance(instance.id, instance.version, {
      service_state: "suspended",
    });
    await store.sqlRun(
      "insert into subscriptions (id, account_id, instance_id, stripe_customer_id, " +
        "status, cancel_at_period_end, ended_at, cancellation_reason, cancellation_policy, " +
        "ever_full_discount, payment_failures, episode_state, version, created_at, updated_at) " +
        "values ('sub_cancelled', $1, $2, 'cus_1', 'canceled', 0, $3, $4, 'launch', 0, 0, 'none', 1, $3, $3)",
      [account.id, instanceId, endedAt, CUSTOMER_CANCELLATION_REASON],
    );
    const powerOff = await store.enqueue({
      id: lifecycleOperationId("power_off", "sub_cancelled", endedAt),
      instance_id: instanceId,
      kind: "power_off",
      inactivity_deadline_at: NOW + 60_000,
      absolute_deadline_at: NOW + 120_000,
      evidence: { reason: LIFECYCLE_REASON, poweredOffAt: endedAt },
    });
    await store.sqlRun(
      "update operations set status = 'succeeded' where id = $1",
      [powerOff.id],
    );

    const view = (await projectionFor(store, {
      accountId: account.id,
      instanceId,
    }))!;
    expect(view.lifecycle?.phase).toBe("suspended");
    expect(view.lifecycle?.reinstate).toEqual({
      allowed: false,
      code: "no_customer_access",
      reason: expect.any(String),
    });
  });
});

// ------------------------------------------------------------- slice 4b

describe("the handoff panel", () => {
  async function ready(
    store: Store,
  ): Promise<{ instanceId: string; accountId: string }> {
    const out = await signedUp(store);
    const instanceId = out.reservation.instance_id;
    await adopt(store, instanceId);
    await addOp(store, instanceId, "first_contact", "succeeded");
    await addOp(store, instanceId, "verify_https", "succeeded");
    return { instanceId, accountId: await signedUpAccountId(store) };
  }

  test("a live office with our key held may mint, and nothing has yet", async () => {
    const store = await tempStore();
    const { instanceId, accountId } = await ready(store);
    const keyless = (await projectionFor(store, { accountId, instanceId }))!;
    expect(keyless.access.state).toBe("held");
    expect(keyless.handoff.canMint).toBe(false);
    // The owner's key is on the server: now the invite may be asked for.
    await store.sqlRun(
      "update instances set customer_ssh_key_fingerprint = 'SHA256:installed'",
    );
    const view = (await projectionFor(store, { accountId, instanceId }))!;
    expect(view.handoff.canMint).toBe(true);
    expect(view.handoff.invite).toEqual({
      state: "none",
      operationId: null,
      mintedAt: null,
    });
    expect(view.handoff.revocation.state).toBe("none");
    expect(view.handoff.revocation.customerConfirmed).toBe(false);
  });

  test("a running mint is visible as itself, with the id to collect it by", async () => {
    const store = await tempStore();
    const { instanceId, accountId } = await ready(store);
    await addOp(store, instanceId, "mint_invite", "running", {
      via: "dashboard",
    });
    const view = (await projectionFor(store, { accountId, instanceId }))!;
    expect(view.handoff.invite.state).toBe("active");
    expect(view.handoff.invite.operationId).toContain("mint_invite");
    // Nothing claims a link exists until one does.
    expect(view.handoff.invite.mintedAt).toBeNull();
  });

  test("a proven revocation closes minting and reports it as theirs", async () => {
    const store = await tempStore();
    const { instanceId, accountId } = await ready(store);
    await addOp(store, instanceId, "revoke_access", "succeeded", {
      via: "dashboard",
    });
    const view = (await projectionFor(store, { accountId, instanceId }))!;
    expect(view.access.state).toBe("gone");
    expect(view.handoff.canMint).toBe(false);
    expect(view.handoff.revocation.state).toBe("done");
    expect(view.handoff.revocation.customerConfirmed).toBe(true);
  });

  test("a revocation nobody asked for is shown but not called confirmation", async () => {
    // An operator- or chain-opened row is real history and renders as a
    // revocation; describing it as the customer's confirmation would put words
    // in their mouth about the one act the access window turns on.
    const store = await tempStore();
    const { instanceId, accountId } = await ready(store);
    await addOp(store, instanceId, "revoke_access", "running");
    const view = (await projectionFor(store, { accountId, instanceId }))!;
    expect(view.handoff.revocation.state).toBe("active");
    expect(view.handoff.revocation.customerConfirmed).toBe(false);
    expect(view.handoff.revocation.confirmedAt).toBeNull();
  });

  test("an ambiguous revocation stays visible rather than reading as done", async () => {
    const store = await tempStore();
    const { instanceId, accountId } = await ready(store);
    await addOp(store, instanceId, "revoke_access", "ambiguous", {
      via: "dashboard",
    });
    const view = (await projectionFor(store, { accountId, instanceId }))!;
    expect(view.handoff.revocation.state).toBe("checking");
    // And our key is still reported as HELD: an unproven removal is not a
    // removal, whatever the customer asked for.
    expect(view.access.state).toBe("held");
  });
});

describe("liveness and restart", () => {
  test("no reading is null rather than an invented healthy one", async () => {
    const store = await tempStore();
    const out = await signedUp(store);
    const view = (await projectionFor(store, {
      accountId: await signedUpAccountId(store),
      instanceId: out.reservation.instance_id,
    }))!;
    expect(view.liveness).toBeNull();
    expect(view.restart).toEqual({
      state: "none",
      active: false,
      lastRequestedAt: null,
    });
  });

  test("strikes cross into unreachable at three, in our words", async () => {
    const store = await tempStore();
    const out = await signedUp(store);
    const instanceId = out.reservation.instance_id;
    await store.ensureLiveness(instanceId, store.now());
    const claimed = (await store.claimLiveness(
      instanceId,
      "h",
      0,
      store.now(),
    ))!;
    await store.recordLiveness(instanceId, claimed.version, "h", {
      rung: "tls",
      strikes: 3,
      checkedAt: store.now(),
      nextAt: store.now() + 60_000,
    });
    const view = (await projectionFor(store, {
      accountId: await signedUpAccountId(store),
      instanceId,
    }))!;
    expect(view.liveness).toMatchObject({
      rung: "tls",
      strikes: 3,
      unreachable: true,
      words: "waiting for the certificate",
    });
  });

  test("an active restart is reported active, so the button cannot double-fire", async () => {
    const store = await tempStore();
    const out = await signedUp(store);
    const instanceId = out.reservation.instance_id;
    await addOp(store, instanceId, "reboot", "running", { via: "dashboard" });
    const view = (await projectionFor(store, {
      accountId: await signedUpAccountId(store),
      instanceId,
    }))!;
    expect(view.restart).toMatchObject({ state: "active", active: true });
  });

  test("a finished restart is no longer active", async () => {
    const store = await tempStore();
    const out = await signedUp(store);
    const instanceId = out.reservation.instance_id;
    await addOp(store, instanceId, "reboot", "succeeded", { via: "dashboard" });
    const view = (await projectionFor(store, {
      accountId: await signedUpAccountId(store),
      instanceId,
    }))!;
    expect(view.restart).toMatchObject({ state: "done", active: false });
  });
});

test("the customer's view never carries an invite or anything URL-shaped", async () => {
  // Belt and braces beside invite-persistence.test.ts: that one watches what is
  // STORED, this one watches what is SENT. A future field that helpfully
  // surfaced "the link we minted" would fail here.
  const store = await tempStore();
  const out = await signedUp(store);
  const instanceId = out.reservation.instance_id;
  await adopt(store, instanceId);
  await addOp(store, instanceId, "first_contact", "succeeded");
  await addOp(store, instanceId, "verify_https", "succeeded");
  await addOp(store, instanceId, "mint_invite", "succeeded", {
    phase: "minted",
    minted: true,
    via: "dashboard",
  });
  const view = (await projectionFor(store, {
    accountId: await signedUpAccountId(store),
    instanceId,
  }))!;
  const json = JSON.stringify(view);
  expect(json).not.toMatch(/https?:\/\/\S*\/(?:i|invite)\//);
  expect(json).not.toContain("sealed");
  // It may say a link EXISTS, which is the point of the panel.
  expect(view.handoff.invite.mintedAt).not.toBeNull();
});

// A subscription Stripe ended (task 4f950673). The office page shows the
// payment machine's timeline - the suspension and the deletion date - from
// the same functions the tick acts on, never the customer-cancel wording and
// never a grace week. The view is keyed on the end's power-off: a canceled
// row with no such row (an end before this rule, a legacy row) keeps today's
// view.
describe("an office whose subscription Stripe ended", () => {
  const NOW = Date.parse("2027-03-10T10:00:00Z");
  const DAY = 24 * 60 * 60 * 1000;
  const RETENTION = 14 * DAY;
  const ENDED_AT = NOW - 2 * DAY;

  async function endedOffice(
    reason: string | null,
    serviceState: "live" | "suspended",
  ) {
    const store = await tempStore(() => NOW);
    const { reservation, account } = await signedUp(store);
    const instanceId = reservation.instance_id;
    await adopt(store, instanceId);
    const instance = (await store.getInstance(instanceId))!;
    await store.casInstance(instance.id, instance.version, {
      service_state: serviceState,
      customer_ssh_key_fingerprint: "SHA256:customer",
    });
    // Policy legacy: the grace-week policy, which this path never applies.
    await store.sqlRun(
      "insert into subscriptions (id, account_id, instance_id, stripe_customer_id, " +
        "status, cancel_at_period_end, ended_at, cancellation_reason, cancellation_policy, " +
        "ever_full_discount, payment_failures, episode_state, version, created_at, updated_at) " +
        "values ('sub_ended', $1, $2, 'cus_1', 'canceled', 0, $3, $4, 'legacy', 0, 0, " +
        "'suspension_requested', 1, $3, $3)",
      [account.id, instanceId, ENDED_AT, reason],
    );
    return { store, instanceId, accountId: account.id };
  }

  async function dunningPowerOff(
    store: Store,
    instanceId: string,
    over: {
      episode: string;
      subscription?: string;
      poweredOffAt?: number;
    },
  ): Promise<void> {
    const stamp = {
      reason: "dunning",
      subscription: over.subscription ?? "sub_ended",
      episode: over.episode,
    };
    await store.enqueue({
      id: `op-power_off-${over.episode}`,
      instance_id: instanceId,
      kind: "power_off",
      inactivity_deadline_at: NOW + 60_000,
      absolute_deadline_at: NOW + 120_000,
      evidence: stamp,
    });
    if (over.poweredOffAt !== undefined) {
      await store.sqlRun(
        "update operations set status = 'succeeded', evidence = $1 where id = $2",
        [
          JSON.stringify({
            ...stamp,
            poweredOff: true,
            poweredOffAt: over.poweredOffAt,
          }),
          `op-power_off-${over.episode}`,
        ],
      );
    }
  }

  const view = async (s: {
    store: Store;
    instanceId: string;
    accountId: string;
  }) =>
    (await projectionFor(s.store, {
      accountId: s.accountId,
      instanceId: s.instanceId,
    }))!;

  test.each([
    ["the end's own power-off", "end-sub_ended"],
    ["an open dunning episode's power-off (the fold)", "dun-evt_1"],
  ])(
    "while %s is still running: being powered off, the earliest date, no grace, no customer-cancel claim",
    async (_label, episode) => {
      const s = await endedOffice("payment_disputed", "live");
      await dunningPowerOff(s.store, s.instanceId, { episode });
      const v = await view(s);
      expect(v.subscription?.customerCancelled).toBe(false);
      // The true policy, not a stand-in (agreed design D).
      expect(v.subscription?.cancellationPolicy).toBe("legacy");
      expect(v.lifecycle).toMatchObject({
        phase: "power_off_due",
        graceEnd: null,
        // Before the power-off is proven, 14 days from the end: the earliest
        // the deletion can be. The real date is never earlier.
        retentionEnd: ENDED_AT + RETENTION,
        poweredOff: false,
      });
    },
  );

  test("after a proven power-off and the mail: suspended, the date the machine deletes at, and the restart offered", async () => {
    const s = await endedOffice("payment_failed", "suspended");
    const off = NOW - DAY;
    const sentAt = off + 60_000;
    await dunningPowerOff(s.store, s.instanceId, {
      episode: "dun-evt_1",
      poweredOffAt: off,
    });
    await s.store.enqueue({
      id: "op-payment_notice-payment-dun-evt_1",
      instance_id: s.instanceId,
      kind: "payment_notice",
      inactivity_deadline_at: NOW + 60_000,
      absolute_deadline_at: NOW + 120_000,
      evidence: {},
    });
    await s.store.sqlRun(
      "update operations set status = 'succeeded', evidence = $1 where id = $2",
      [
        JSON.stringify({
          reason: "payment",
          subscription: "sub_ended",
          episode: "dun-evt_1",
          deletesAt: off + RETENTION,
          sent: true,
          sentAt,
        }),
        "op-payment_notice-payment-dun-evt_1",
      ],
    );
    const v = await view(s);
    expect(v.lifecycle).toEqual({
      phase: "suspended",
      graceEnd: null,
      retentionEnd: sentAt + RETENTION,
      poweredOff: true,
      reinstate: { allowed: true, reason: null },
    });
  });

  test.each([
    ["no power-off at all", null],
    ["a power-off for another subscription", "sub_other"],
  ])(
    "a canceled row with %s keeps today's view",
    async (_label, otherSubscription) => {
      const s = await endedOffice("payment_disputed", "live");
      if (otherSubscription)
        await dunningPowerOff(s.store, s.instanceId, {
          episode: "end-sub_other",
          subscription: otherSubscription,
        });
      const v = await view(s);
      // The enabling condition: the ended subscription is the one shown.
      expect(v.subscription?.endedAt).toBe(ENDED_AT);
      expect(v.lifecycle).toBeNull();
    },
  );
});
