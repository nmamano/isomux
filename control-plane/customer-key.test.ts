// The server administrator key after the payment (task 82efc8d6): saved once,
// put on the server by one path whenever it comes, and never a silent dead end.
//
// The store, the ticker, the install handler and the sweeps are real. The box
// is a simulator behind the process seam, and the other setup steps are fakes:
// what is under test is the key's way through them. `drive` runs a sweep only
// when the work schedule asks for a pass, as the provisioner's loop does, so a
// key the schedule does not see is a key that never installs here either.

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import pg from "pg";
import {
  CUSTOMER_KEY_PAID_GRACE_MS,
  CUSTOMER_KEY_WARNING_LEAD_MS,
  CUSTOMER_KEY_WARNING_REASON,
  sweepCustomerKeyInstalls,
  sweepCustomerKeyWarnings,
} from "./customer-key.ts";
import {
  CUSTOMER_KEY_ATTENTION_SOURCE,
  type ServerKeyState,
} from "./customer-key-state.ts";
import { ACCESS_WINDOW_MS } from "./access-window-policy.ts";
import { sweepCustomerKeyRetention } from "./access-retention.ts";
import { raiseAttention } from "./attention.ts";
import { installCustomerKeyHandler } from "./handlers.ts";
import { LIFECYCLE_REASON, lifecycleOperationId } from "./lifecycle.ts";
import type { OperationKind } from "./operations.ts";
import { projectionFor } from "./progress.ts";
import {
  runIdForSignup,
  sweepProvisioningStarts,
} from "./provisioning-start.ts";
import {
  PROVISIONING_STALL_MS,
  PROVISIONING_STALL_REASON,
  sweepProvisioningStalls,
} from "./provisioning-stall.ts";
import { checkReinstatementEligibility } from "./reinstatement.ts";
import { Reporter } from "./report.ts";
import {
  confirmHandoff,
  requestInvite,
  saveCustomerKey,
  type RefusalCode,
} from "./requests.ts";
import { PROVISIONER_GRANTS, WEB_GRANTS } from "./roles.ts";
import { saveRun } from "./run-record.ts";
import { accountForDevSignIn, reserveOffice } from "./signup.ts";
import type { Exec, ExecResult } from "./ssh.ts";
import { Store, type OperationStatus } from "./store.ts";
import {
  insertSubscription,
  type SubscriptionRow,
} from "./stripe/billing-store.ts";
import {
  dropLeastPrivilegedRoles,
  leastPrivilegedDsn,
} from "./testing/least-privilege.ts";
import {
  openRuntimeTestStoreOn,
  openTestStoreOn,
  PG_TEST_HOOK_TIMEOUT_MS,
  releaseTestStores,
  TEST_DATABASE_URL,
  testDsn,
} from "./testing/pg.ts";
import { Ticker, type Handler } from "./tick.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const START = Date.parse("2027-01-04T09:00:00Z");

const temps: string[] = [];
const admin = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 2 });
admin.on("error", () => {});

afterEach(async () => {
  await releaseTestStores();
  for (const dir of temps.splice(0))
    fs.rmSync(dir, { recursive: true, force: true });
}, PG_TEST_HOOK_TIMEOUT_MS);
afterAll(async () => {
  await dropLeastPrivilegedRoles();
}, PG_TEST_HOOK_TIMEOUT_MS);

/** One valid Ed25519 public blob per fill byte. */
function blobOf(fill: number): string {
  const name = Buffer.from("ssh-ed25519");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(name.length);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(32);
  return Buffer.concat([length, name, size, Buffer.alloc(32, fill)]).toString(
    "base64",
  );
}
const keyLine = (fill: number) => `ssh-ed25519 ${blobOf(fill)}`;
const KEY = keyLine(1);
const OTHER_KEY = keyLine(2);

/** The box: its files, its authorized keys and the unit systemd has loaded. */
class Box implements Exec {
  readonly files = new Map<string, string>();
  readonly keys: string[] = [];
  /** The cleanup service as of the last daemon-reload. */
  loadedService = "";
  calls = 0;
  /** Paths whose upload the box refuses. */
  refuseUpload: RegExp | null = null;
  timerActive = true;

  async run(
    argv: string[],
    opts: { stdin?: string } = {},
  ): Promise<ExecResult> {
    this.calls++;
    const ok = (stdout = ""): ExecResult => ({ code: 0, stdout, stderr: "" });
    const stdin = opts.stdin ?? "";
    if (argv.includes("/dev/stdin")) {
      const file = argv.at(-1)!;
      if (this.refuseUpload?.test(file))
        return { code: 1, stdout: "", stderr: "refused" };
      this.files.set(file, stdin);
      return ok();
    }
    if (stdin.includes("RESULT: customer key installed")) {
      const [, , blob] = argv.slice(argv.indexOf("--") + 1);
      const had = this.keys.includes(blob);
      if (!had) this.keys.push(blob);
      return ok(
        `RESULT: customer key installed\nCUSTOMER-KEY: ${had ? "existing" : "added"}\n`,
      );
    }
    if (stdin.includes("daemon-reload")) {
      this.loadedService = this.unit(".service");
      return ok();
    }
    if (stdin.includes("systemctl show")) {
      const at = /^OnCalendar=(.*)$/m.exec(this.unit(".timer"))?.[1] ?? "";
      return ok(
        [
          "UnitFileState=enabled",
          `ActiveState=${this.timerActive ? "active" : "inactive"}`,
          "Persistent=yes",
          "NextElapseUSecRealtime=Mon 2027-01-11 09:00:00 UTC",
          `TimersCalendar={ OnCalendar=${at} ; next_elapse=soon }`,
          "",
        ].join("\n"),
      );
    }
    throw new Error(`the box simulator does not know: ${argv.join(" ")}`);
  }

  private unit(suffix: string): string {
    for (const [file, body] of this.files)
      if (file.endsWith(suffix)) return body;
    return "";
  }

  /** The key and the cleanup that must know it. */
  has(blob: string): { onServer: boolean; inCleanup: boolean } {
    return {
      onServer: this.keys.includes(blob),
      inCleanup: this.loadedService.includes(blob),
    };
  }
}

/** The setup chain as a `live` order runs it, without the key. */
const CHAIN: OperationKind[] = [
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
];

async function bed() {
  const clock = { at: START };
  const now = () => clock.at;
  const dsn = await testDsn();
  const store = await openTestStoreOn(dsn, now);
  const account = await accountForDevSignIn(store, "buyer@example.com");
  const reserved = await reserveOffice(
    store,
    { accountId: account.id, officeName: "acme", plan: "office" },
    { now },
  );
  if (!reserved.ok) throw new Error(reserved.reason);
  const instanceId = reserved.reservation.instance_id;
  const accountId = account.id;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cp-customer-key-"));
  temps.push(dir);
  const box = new Box();

  const link = async () => {
    const asset = (await store.assetForInstance(instanceId))!;
    if (asset.provider_id === null)
      await store.casAsset(asset.id, asset.version, {
        provider_id: "203474835",
        asset_state: "active",
        ipv4: "192.0.2.10",
      });
  };
  /** Our own key's run record, as the create prepares it. */
  const prepareRun = () => {
    const runId = runIdForSignup(instanceId);
    saveRun(dir, {
      runId,
      state: "reachable",
      host: "acme.isomux.app",
      instanceId: "203474835",
      ipv4: "192.0.2.10",
      loginUser: "root",
      privateKeyPath: path.join(dir, "key"),
      publicKeyPath: path.join(dir, "key.pub"),
      algorithm: "ssh-ed25519",
      blob: blobOf(200),
      knownHostsFile: path.join(dir, "known_hosts"),
      expiry: "20270111090000Z",
    });
  };
  prepareRun();

  const fakes: Handler[] = CHAIN.map((kind) => ({
    kind,
    run: async () => {
      if (kind === "create_instance") await link();
      return { kind: "done" };
    },
  }));
  const silent = new Reporter({ out: () => {}, err: () => {} });
  const ticker = new Ticker({
    store,
    holder: "test",
    handlers: [
      ...fakes,
      installCustomerKeyHandler({
        exec: box,
        reporter: silent,
        runsDir: dir,
        keysDir: dir,
      }),
    ],
  });

  const instance = async () => (await store.getInstance(instanceId))!;
  const patch = async (
    fields: Parameters<Store["casInstance"]>[2],
  ): Promise<void> => {
    const row = await instance();
    expect(await store.casInstance(row.id, row.version, fields)).not.toBeNull();
  };
  const operations = async (kind: OperationKind) =>
    (await store.operationsFor(instanceId)).filter((op) => op.kind === kind);
  const schedule = () =>
    store.workSchedule(store.now(), 0, 0, {
      providerConfigured: false,
      provisioningConfigured: true,
      checkoutConfigured: false,
      cadenceConfigured: true,
      livenessConfigured: false,
      staleProvisioningMs: PROVISIONING_STALL_MS,
      staleProvisioningReason: PROVISIONING_STALL_REASON,
    });
  const sweep = async () => {
    await sweepProvisioningStarts(store, (kind) => ticker.handles(kind));
    await sweepProvisioningStalls(store);
    await sweepCustomerKeyInstalls(store, (kind) => ticker.handles(kind));
    await sweepCustomerKeyWarnings(store);
  };
  const view = async () =>
    (await projectionFor(store, { accountId, instanceId }))!;
  let ops = 0;
  const op = (
    kind: OperationKind,
    status: OperationStatus = "succeeded",
    evidence: unknown = {},
  ) =>
    store.enqueue({
      id: `op-seed-${kind}-${ops++}`,
      instance_id: instanceId,
      kind,
      status,
      // Parked, so a seeded active row is a fact and not work for the ticker.
      next_attempt_at: status === "succeeded" ? undefined : now() + 365 * DAY,
      inactivity_deadline_at: now() + 365 * DAY,
      absolute_deadline_at: now() + 365 * DAY,
      evidence,
    });

  return {
    store,
    dsn,
    clock,
    now,
    box,
    accountId,
    instanceId,
    reservation: reserved.reservation,
    ceiling: START + ACCESS_WINDOW_MS,
    link,
    instance,
    patch,
    operations,
    schedule,
    sweep,
    view,
    state: async (): Promise<ServerKeyState> => (await view()).serverKey.state,
    warnings: async () =>
      (await store.openReasons(instanceId)).filter(
        (r) => r.source_op_id === CUSTOMER_KEY_ATTENTION_SOURCE,
      ),
    save: (publicKey: string, over: { accountId?: string } = {}) =>
      saveCustomerKey(store, { accountId, instanceId, publicKey, ...over }),
    pay: (status = "active", over: Partial<SubscriptionRow> = {}) =>
      store.tx(() =>
        insertSubscription(store, {
          id: "sub-1",
          account_id: accountId,
          instance_id: instanceId,
          stripe_customer_id: "cus-1",
          status,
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
          ...over,
        }),
      ),
    op,
    /** An office that finished its setup, as rows; `drive` runs the setup. */
    serve: async () => {
      await link();
      for (const step of CHAIN) await op(step);
      await patch({
        service_state: "live",
        run_id: runIdForSignup(instanceId),
      });
    },
    /** One pass of the provisioner's loop, 5 seconds apart. */
    pass: async () => {
      await ticker.once();
      if ((await schedule()).cadenceDue) await sweep();
      clock.at += 5_000;
    },
    /** Passes until nothing is due, or until `stop`. Fails on a hot loop. */
    drive: async (stop?: () => Promise<boolean>) => {
      for (let i = 0; i < 60; i++) {
        if (stop && (await stop())) return;
        await ticker.once();
        const s = await schedule();
        if (s.cadenceDue) await sweep();
        else if (!stop && !s.tickDue) {
          const open = await store.liveOperations();
          if (open.every((op) => op.next_attempt_at > now() + DAY)) return;
        }
        clock.at += 5_000;
      }
      throw new Error("the provisioner did not come to rest in 60 passes");
    },
  };
}
type Bed = Awaited<ReturnType<typeof bed>>;

const isServing = async (b: Bed) =>
  (await b.instance()).service_state === "live";

/** The key is usable: on the server, in the cleanup, and named by its row. */
async function expectInstalled(b: Bed, blob = blobOf(1)): Promise<void> {
  expect(b.box.has(blob)).toEqual({ onServer: true, inCleanup: true });
  const row = await b.instance();
  expect(row.customer_ssh_key_fingerprint).toStartWith("SHA256:");
  const view = await b.view();
  expect(view.serverKey).toEqual({ state: "installed", deadline: null });
  expect(view.sshTarget).toBe(`root@${row.name}`);
}

describe("saving the key", () => {
  // The page shows the key box exactly when a save would succeed: one table,
  // read through the page's projection and through the save itself.
  const shapes: {
    name: string;
    state: ServerKeyState;
    code?: RefusalCode;
    set: (b: Bed) => Promise<unknown>;
  }[] = [
    {
      name: "nobody paid",
      state: "none",
      code: "key_not_paid",
      set: async () => {},
    },
    {
      name: "the payment is past due",
      state: "none",
      code: "key_not_paid",
      set: (b) => b.pay("past_due"),
    },
    {
      name: "the subscription ended",
      state: "none",
      code: "key_not_paid",
      set: (b) => b.pay("canceled", { ended_at: START }),
    },
    {
      name: "paid, and no server is ordered yet",
      state: "needed",
      set: (b) => b.pay(),
    },
    {
      name: "paid, and the order is in flight",
      state: "needed",
      set: async (b) => {
        await b.pay("trialing");
        await b.op("create_instance", "ambiguous");
        // The enabling condition: our own access is unknown at this point.
        expect((await b.view()).access.state).toBe("needs_attention");
      },
    },
    {
      name: "the office serves",
      state: "needed",
      set: async (b) => {
        await b.pay();
        await b.link();
        await b.op("first_contact");
        await b.op("verify_https");
        await b.patch({ service_state: "live" });
      },
    },
    {
      name: "another key is saved and not on the server yet",
      state: "installing",
      code: "key_already_saved",
      set: async (b) => {
        await b.pay();
        await b.patch({ customer_ssh_key: KEY });
      },
    },
    {
      name: "another key is installed",
      state: "installed",
      code: "key_already_saved",
      set: async (b) => {
        await b.pay();
        await b.link();
        await b.patch({
          customer_ssh_key: KEY,
          customer_ssh_key_fingerprint: "SHA256:installed",
        });
      },
    },
    {
      name: "another key is installed and our access is removed",
      state: "installed",
      code: "key_already_saved",
      set: async (b) => {
        await b.pay();
        await b.link();
        await b.op("revoke_access");
        await b.patch({ customer_ssh_key_fingerprint: "SHA256:installed" });
      },
    },
    {
      name: "an operator removes our access now, and no key was saved",
      state: "none",
      code: "key_window_closed",
      set: async (b) => {
        await b.pay();
        await b.link();
        await b.op("revoke_access", "running");
      },
    },
    {
      name: "the window closed and no key was ever saved",
      state: "missed",
      code: "key_window_closed",
      set: async (b) => {
        await b.pay();
        b.clock.at = b.ceiling;
      },
    },
    {
      name: "the window closed on a saved key that never reached the server",
      state: "missed",
      set: async (b) => {
        await b.pay();
        await b.patch({ customer_ssh_key: KEY });
        b.clock.at = b.ceiling;
        expect(await sweepCustomerKeyRetention(b.store)).toBe(1);
      },
    },
    {
      name: "the window closed on an office that had its invite, from before this step",
      state: "none",
      code: "key_window_closed",
      set: async (b) => {
        await b.pay();
        await b.link();
        await b.op("mint_invite");
        b.clock.at = b.ceiling;
      },
    },
    {
      name: "the window closed on an unpaid office",
      state: "none",
      set: async (b) => {
        b.clock.at = b.ceiling;
      },
    },
    {
      name: "the office is deleted",
      state: "none",
      set: async (b) => {
        await b.pay();
        await b.patch({ service_state: "deprovisioned" });
      },
    },
  ];

  test.each(shapes)("$name: the page says $state", async (shape) => {
    const b = await bed();
    await shape.set(b);
    const before = await b.instance();
    expect((await b.view()).serverKey).toEqual({
      state: shape.state,
      deadline: shape.state === "needed" ? b.ceiling : null,
    });

    const out = await b.save(OTHER_KEY);
    expect(out.ok).toBe(shape.state === "needed");
    if (out.ok) {
      expect(out.alreadySaved).toBe(false);
      expect((await b.instance()).customer_ssh_key).toBe(OTHER_KEY);
      expect(await b.state()).toBe("installing");
      return;
    }
    if (shape.code) expect(out.code).toBe(shape.code);
    // A refusal writes nothing over what the office has.
    expect(await b.instance()).toEqual(before);
  });

  test("the last instant of the window still takes a key", async () => {
    const b = await bed();
    await b.pay();
    b.clock.at = b.ceiling - 1;
    expect(await b.state()).toBe("needed");
    expect(await b.save(KEY)).toEqual({ ok: true, alreadySaved: false });
  });

  test("only the office's own account can save, and only one public key line", async () => {
    const b = await bed();
    await b.pay();
    const other = await accountForDevSignIn(b.store, "other@example.com");
    const before = await b.instance();
    expect(await b.save(KEY, { accountId: other.id })).toMatchObject({
      ok: false,
      code: "not_yours",
    });
    for (const bad of [
      "-----BEGIN OPENSSH PRIVATE KEY-----",
      `command="reboot" ${KEY}`,
      `${KEY}\n${OTHER_KEY}`,
    ])
      expect(await b.save(bad)).toMatchObject({
        ok: false,
        code: "key_invalid",
      });
    expect(await b.instance()).toEqual(before);
    // The same office and key, from its owner: the refusals above were theirs.
    expect((await b.save(KEY)).ok).toBe(true);
  });

  test("the audit row counts the save with the fingerprint, and holds no key", async () => {
    const b = await bed();
    await b.pay();
    await b.save(`${KEY} me@laptop`);
    const rows = (await b.store.auditEvents()).filter(
      (row) => row.action === "save_customer_key",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor: `account:${b.accountId}`,
      instance_id: b.instanceId,
      outcome: "succeeded",
    });
    expect(rows[0].detail).toContain("SHA256:");
    expect(JSON.stringify(await b.store.auditEvents())).not.toContain(
      blobOf(1),
    );
  });

  // A lost answer: the browser sends the key it already sent. It must hear
  // "saved" at every later moment, also when the row no longer holds the line.
  test("the same key again is saved, before and after the install, the handoff and the end of the window", async () => {
    const b = await bed();
    await b.pay();
    expect(await b.save(KEY)).toEqual({ ok: true, alreadySaved: false });
    const again = { ok: true, alreadySaved: true } as const;
    expect(await b.save(`${KEY} another-comment`)).toEqual(again);

    await b.serve();
    await b.drive();
    await expectInstalled(b);
    expect(await b.save(KEY)).toEqual(again);

    await b.op("revoke_access");
    await b.patch({ customer_ssh_key: null });
    expect(await b.save(KEY)).toEqual(again);
    expect(await b.save(OTHER_KEY)).toMatchObject({
      ok: false,
      code: "key_already_saved",
    });
    b.clock.at = b.ceiling + DAY;
    expect(await b.save(KEY)).toEqual(again);
  });

  // As the deployed web role, from two processes. The row is locked by a third
  // session until both saves wait on it, so neither read a row the other wrote.
  test("two different keys at once: one is saved, and the other hears that one is", async () => {
    const b = await bed();
    await b.pay();
    const app = `ck_save_${process.pid}`;
    const web = `${await leastPrivilegedDsn({ dsn: b.dsn, grants: WEB_GRANTS })}&application_name=${app}`;
    const tabs = await Promise.all([
      openRuntimeTestStoreOn(web, b.now),
      openRuntimeTestStoreOn(web, b.now),
    ]);
    const waiting = async () =>
      Number(
        (
          await admin.query<{ n: string }>(
            "select count(*)::text as n from pg_stat_activity " +
              "where application_name = $1 and wait_event_type = 'Lock'",
            [app],
          )
        ).rows[0].n,
      );
    let saves: ReturnType<typeof saveCustomerKey>[] = [];
    let blocked = 0;
    await b.store.tx(async () => {
      await b.store.sqlGet(
        "select id from instances where id = $1 for update",
        [b.instanceId],
      );
      saves = [KEY, OTHER_KEY].map((publicKey, i) =>
        saveCustomerKey(tabs[i], {
          accountId: b.accountId,
          instanceId: b.instanceId,
          publicKey,
        }),
      );
      for (const save of saves) save.catch(() => {});
      const end = Date.now() + 2_000;
      while (blocked < 2 && Date.now() < end) {
        await Bun.sleep(10);
        blocked = await waiting();
      }
    });
    expect(blocked).toBe(2);
    const outs = await Promise.all(saves);
    const won = outs.findIndex((out) => out.ok);
    expect(outs[won]).toEqual({ ok: true, alreadySaved: false });
    expect(outs[1 - won]).toMatchObject({
      ok: false,
      code: "key_already_saved",
    });
    expect((await b.instance()).customer_ssh_key).toBe([KEY, OTHER_KEY][won]);
  });
});

describe("one path puts the key on the server", () => {
  const moments: [string, (b: Bed) => Promise<void>][] = [
    ["before the server exists", async () => {}],
    [
      "during setup",
      (b) =>
        b.drive(async () => (await b.operations("arm_revocation")).length > 0),
    ],
    [
      "two days after the office serves",
      async (b) => {
        await b.drive();
        expect(await isServing(b)).toBe(true);
        b.clock.at += 2 * DAY;
      },
    ],
  ];

  test.each(moments)("a key saved %s", async (_when, reach) => {
    const b = await bed();
    await b.pay();
    await reach(b);
    expect(b.box.keys).toEqual([]);
    expect((await b.save(KEY)).ok).toBe(true);
    await b.drive();

    await expectInstalled(b);
    expect(await isServing(b)).toBe(true);
    expect(await b.store.openReasons(b.instanceId)).toEqual([]);
    // The same steps in each case, each once: a late install does not start
    // the timer step or the installer again on a serving office.
    const rows = await b.store.operationsFor(b.instanceId);
    expect(
      rows
        .filter((op) => op.kind !== "install_customer_key")
        .map((o) => o.kind),
    ).toEqual(CHAIN);
    expect(rows.every((op) => op.status === "succeeded")).toBe(true);
    const [install, ...more] = await b.operations("install_customer_key");
    expect(more).toEqual([]);
    const [armed] = await b.operations("arm_revocation");
    expect(install.created_at).toBeGreaterThanOrEqual(armed.updated_at);
    const s = await b.schedule();
    expect({ tick: s.tickDue, cadence: s.cadenceDue }).toEqual({
      tick: false,
      cadence: false,
    });
  });

  test("the fingerprint waits for the cleanup timer to know the key, and nothing opens the office before it", async () => {
    const b = await bed();
    await b.pay();
    await b.serve();
    b.box.refuseUpload = /\.service$/;
    await b.save(KEY);
    for (let i = 0; i < 4; i++) await b.pass();

    // The enabling condition: the key itself is there already.
    expect(b.box.has(blobOf(1))).toEqual({ onServer: true, inCleanup: false });
    expect((await b.instance()).customer_ssh_key_fingerprint).toBeNull();
    const view = await b.view();
    expect(view.serverKey.state).toBe("installing");
    expect(view.handoff.canMint).toBe(false);
    const ask = { accountId: b.accountId, instanceId: b.instanceId };
    expect(await requestInvite(b.store, ask)).toMatchObject({
      ok: false,
      code: "key_not_installed",
    });
    expect(await confirmHandoff(b.store, ask)).toMatchObject({
      ok: false,
      code: "key_not_installed",
    });

    // The units arrive, but systemd does not run the timer.
    b.box.refuseUpload = null;
    b.box.timerActive = false;
    b.clock.at += 10 * MINUTE;
    for (let i = 0; i < 2; i++) await b.pass();
    expect(b.box.has(blobOf(1)).inCleanup).toBe(true);
    expect((await b.instance()).customer_ssh_key_fingerprint).toBeNull();

    b.box.timerActive = true;
    b.clock.at += 10 * MINUTE;
    await b.drive();
    await expectInstalled(b);
    expect((await b.view()).handoff.canMint).toBe(true);
    expect((await requestInvite(b.store, ask)).ok).toBe(true);
  });

  test("a key our revocation cleared during the install ends it with no more work on the box", async () => {
    const b = await bed();
    await b.pay();
    await b.serve();
    await b.save(KEY);
    await b.drive(async () => b.box.has(blobOf(1)).onServer);
    expect((await b.instance()).customer_ssh_key_fingerprint).toBeNull();
    // What a proven revoke_access leaves: its row, and no stored key. The
    // ceiling passes too, so the order of the two checks shows.
    await b.op("revoke_access");
    await b.patch({ customer_ssh_key: null });
    b.clock.at = b.ceiling + MINUTE;
    const calls = b.box.calls;
    await b.pass();

    const [install] = await b.operations("install_customer_key");
    expect(install.status).toBe("succeeded");
    expect(JSON.parse(install.evidence)).toMatchObject({ skipped: true });
    expect(b.box.calls).toBe(calls);
    expect((await b.instance()).customer_ssh_key_fingerprint).toBeNull();
  });

  test("an install that meets the end of the window fails once, without touching the box", async () => {
    const b = await bed();
    await b.pay();
    await b.serve();
    await b.save(KEY);
    await b.sweep();
    expect((await b.operations("install_customer_key"))[0].status).toBe(
      "pending",
    );
    b.clock.at = b.ceiling;
    const calls = b.box.calls;
    await b.pass();
    await b.pass();
    const installs = await b.operations("install_customer_key");
    expect(installs.map((op) => op.status)).toEqual(["failed"]);
    expect(b.box.calls).toBe(calls);
    expect(await b.state()).toBe("missed");
  });

  test.each([
    ["revoke_access", "running"],
    ["revoke_access", "succeeded"],
    ["install_customer_key", "failed"],
    ["install_customer_key", "running"],
  ] as const)(
    "a %s that is %s opens no install, and wakes no pass",
    async (kind, status) => {
      const b = await bed();
      await b.pay();
      await b.serve();
      await b.save(KEY);
      // The enabling condition: without the row below, this pass would open it.
      expect((await b.schedule()).cadenceDue).toBe(true);
      await b.op(kind, status);
      expect((await b.schedule()).cadenceDue).toBe(false);
      expect(await sweepCustomerKeyInstalls(b.store, () => true)).toBe(0);
    },
  );

  test("an old reservation that stored its key at sign-up pays, gets it installed, and is never asked for one", async () => {
    const b = await bed();
    await b.patch({ customer_ssh_key: KEY });
    // Unpaid: there is nothing of ours in progress to show.
    expect(await b.state()).toBe("none");
    await b.pay();
    const seen = new Set<ServerKeyState>();
    await b.drive(async () => {
      seen.add(await b.state());
      return seen.has("installed") && (await isServing(b));
    });
    expect([...seen]).toEqual(["installing", "installed"]);
    await expectInstalled(b);
  });
});

// Setup restarts a new server once (restart-for-updates.test.ts). Without a
// wait, the install would meet a box that is down and warn an operator.
describe("a key while setup restarts the server", () => {
  const RESTARTING = {
    phase: "restarting",
    bootId: "0f3c1f0a-6f5b-4c55-9d5e-1b7a3c2d4e01",
  };
  const settingUp = async () => {
    const b = await bed();
    await b.pay();
    await b.link();
    for (const step of CHAIN.slice(0, CHAIN.indexOf("restart_for_updates")))
      await b.op(step);
    await b.patch({ run_id: runIdForSignup(b.instanceId) });
    return b;
  };

  test.each([
    ["before the key is on the server", "running", false],
    ["before the key is on the server", "ambiguous", false],
    ["after the key is on the server", "running", true],
  ] as const)(
    "a restart that begins %s (%s) holds the install, warns nobody, and the install then ends",
    async (_when, status, keyFirst) => {
      const b = await settingUp();
      if (keyFirst) {
        await b.save(KEY);
        await b.drive(async () => b.box.has(blobOf(1)).onServer);
        expect(b.box.has(blobOf(1)).inCleanup).toBe(false);
      }
      await b.op("restart_for_updates", status, RESTARTING);
      if (!keyFirst) await b.save(KEY);

      const calls = b.box.calls;
      // Past the 3 minutes in which an install with no progress warns.
      for (let i = 0; i < 9; i++) {
        await b.pass();
        b.clock.at += 25_000;
      }
      expect(b.box.calls).toBe(calls);
      const [install] = await b.operations("install_customer_key");
      expect(install.status).toBe("running");
      expect(await b.store.openReasons(b.instanceId)).toEqual([]);

      await b.store.sqlRun(
        "update operations set status = 'succeeded' where kind = $1",
        ["restart_for_updates"],
      );
      await b.drive();
      await expectInstalled(b);
      // "existing" would mean that the wait lost the install's place.
      const [ended] = await b.operations("install_customer_key");
      expect(JSON.parse(ended.evidence)).toMatchObject({ line: "added" });
      expect(await b.store.openReasons(b.instanceId)).toEqual([]);
    },
  );

  test("the step alone holds nothing: a key installs while it still waits for an update run", async () => {
    const b = await settingUp();
    await b.op("restart_for_updates", "running");
    await b.save(KEY);
    await b.drive();
    await expectInstalled(b);
  });
});

describe("nobody saves a key", () => {
  test("the office serves with no open work, an operator hears it 3 days before the end, and the end is not silent", async () => {
    const b = await bed();
    await b.pay();
    await b.drive();
    expect(await isServing(b)).toBe(true);
    const warnAt = b.ceiling - CUSTOMER_KEY_WARNING_LEAD_MS;
    // The wait is no operation: monitoring reads those as stuck setups.
    expect(await b.store.liveOperations()).toEqual([]);
    let s = await b.schedule();
    expect([s.cadenceDue, s.nextDueAt]).toEqual([false, warnAt]);

    b.clock.at = warnAt - 1;
    expect((await b.schedule()).cadenceDue).toBe(false);
    expect(await sweepCustomerKeyWarnings(b.store)).toBe(0);
    b.clock.at = warnAt;
    expect((await b.schedule()).cadenceDue).toBe(true);
    expect(await sweepCustomerKeyWarnings(b.store)).toBe(1);
    expect(await b.warnings()).toHaveLength(1);
    expect((await b.warnings())[0]).toMatchObject({
      reason: CUSTOMER_KEY_WARNING_REASON,
      severity: "warning",
    });
    expect((await b.instance()).attention_state).toBe("needs_operator");
    expect(await sweepCustomerKeyWarnings(b.store)).toBe(0);
    expect((await b.schedule()).cadenceDue).toBe(false);
    // The customer has something to do, so the page does not say that we do.
    let view = await b.view();
    expect(view.serverKey).toEqual({ state: "needed", deadline: b.ceiling });
    expect(view.attention).toEqual([]);

    b.clock.at = b.ceiling + DAY;
    view = await b.view();
    expect(view.serverKey).toEqual({ state: "missed", deadline: null });
    expect(await b.save(KEY)).toMatchObject({
      ok: false,
      code: "key_window_closed",
    });
    expect(await sweepCustomerKeyWarnings(b.store)).toBe(0);
    expect(await b.warnings()).toHaveLength(1);
    expect(await b.store.liveOperations()).toEqual([]);
    s = await b.schedule();
    expect(s.cadenceDue).toBe(false);

    // The office ends, and the warning with it.
    await b.patch({ service_state: "deprovisioned" });
    expect((await b.schedule()).cadenceDue).toBe(true);
    expect(await sweepCustomerKeyWarnings(b.store)).toBe(1);
    expect(await b.warnings()).toEqual([]);
  });

  test("a real problem still shows beside the warning the page leaves out", async () => {
    const b = await bed();
    await b.pay();
    await b.serve();
    b.clock.at = b.ceiling - CUSTOMER_KEY_WARNING_LEAD_MS;
    await b.sweep();
    // A source the page shows: it leaves out what it does not know.
    const failed = await b.op("mint_invite", "failed");
    await raiseAttention(b.store, {
      instanceId: b.instanceId,
      sourceOpId: failed.id,
      reasonClass: "operation_condition",
      reason: "something else",
      severity: "critical",
    });
    expect(await b.store.openReasons(b.instanceId)).toHaveLength(2);
    expect((await b.view()).attention.map((a) => a.severity)).toEqual([
      "critical",
    ]);
  });

  test("a key in the last days clears the warning when it is installed, not when it is saved", async () => {
    const b = await bed();
    await b.pay();
    await b.serve();
    b.clock.at = b.ceiling - CUSTOMER_KEY_WARNING_LEAD_MS;
    await b.sweep();
    await b.save(KEY);
    await sweepCustomerKeyWarnings(b.store);
    expect(await b.warnings()).toHaveLength(1);
    await b.drive();
    await expectInstalled(b);
    expect(await b.warnings()).toEqual([]);
  });

  // The window counts from the form, and an unpaid reservation can live for
  // days: the customer who has just paid is on the page with the key.
  test.each([
    ["4 days left", 3 * DAY, 4 * DAY - CUSTOMER_KEY_WARNING_LEAD_MS],
    ["2 days left", 5 * DAY, CUSTOMER_KEY_PAID_GRACE_MS],
    ["half an hour left", 7 * DAY - 30 * MINUTE, 30 * MINUTE],
  ])(
    "a payment with %s warns after the grace, and never after the window",
    async (_left, paidAfter, warnsAfter) => {
      const b = await bed();
      b.clock.at = START + paidAfter;
      const paidAt = b.clock.at;
      await b.pay();
      await b.link();
      await b.op("create_instance");
      const s = await b.schedule();
      expect([s.cadenceDue, s.nextDueAt]).toEqual([false, paidAt + warnsAfter]);
      b.clock.at = paidAt + warnsAfter - 1;
      expect(await sweepCustomerKeyWarnings(b.store)).toBe(0);
      b.clock.at++;
      expect((await b.schedule()).cadenceDue).toBe(true);
      expect(await sweepCustomerKeyWarnings(b.store)).toBe(1);
    },
  );

  test("only a paid office with no way in is warned about", async () => {
    const b = await bed();
    b.clock.at = b.ceiling - MINUTE;
    await b.link();
    await b.op("create_instance");
    const expectWarned = async (what: string, warned: boolean) => {
      await sweepCustomerKeyWarnings(b.store);
      expect([what, (await b.warnings()).length]).toEqual([
        what,
        warned ? 1 : 0,
      ]);
      const s = await b.schedule();
      expect([what, s.cadenceDue]).toEqual([what, false]);
    };
    // The cadence is quiet for an unpaid office only if its Checkout is alive.
    await b.store.sqlRun(
      "update name_reservations set checkout_state = 'pending', " +
        "checkout_session_id = 'cs-1', updated_at = $1",
      [b.now()],
    );
    await expectWarned("unpaid", false);
    await b.pay();
    await b.store.sqlRun("update subscriptions set created_at = $1", [START]);
    await expectWarned("paid", true);
    await b.store.sqlRun("update subscriptions set status = 'past_due'");
    await expectWarned("past due", false);
    await b.store.sqlRun("update subscriptions set status = 'active'");
    await expectWarned("paid again", true);
    // An office from before this step: its owner is in already.
    await b.op("mint_invite");
    await expectWarned("had an invite", false);
  });
});

// A closed office restarts only when its owner can still reach the server.
describe("the restart of a closed office", () => {
  test.each([
    ["with a key saved after it served", true],
    ["whose owner never saved one", false],
  ])("%s", async (_name, saves) => {
    const b = await bed();
    await b.pay();
    await b.serve();
    if (saves) {
      await b.save(KEY);
      await b.drive();
    }
    b.clock.at = b.ceiling + DAY;
    await sweepCustomerKeyRetention(b.store);
    const endedAt = b.now();
    await b.store.sqlRun(
      "update subscriptions set status = 'canceled', ended_at = $1, canceled_at = $1, " +
        "cancellation_reason = 'cancellation_requested', cancellation_policy = 'launch'",
      [endedAt],
    );
    await b.patch({ service_state: "suspended" });
    await b.store.enqueue({
      id: lifecycleOperationId("power_off", "sub-1", endedAt),
      instance_id: b.instanceId,
      kind: "power_off",
      status: "succeeded",
      inactivity_deadline_at: 0,
      absolute_deadline_at: 0,
      evidence: { reason: LIFECYCLE_REASON, poweredOffAt: endedAt },
    });
    b.clock.at += MINUTE;
    const closed = (await b.store.sqlGet<SubscriptionRow>(
      "select * from subscriptions",
    ))!;
    const out = await checkReinstatementEligibility(b.store, {
      reservation: b.reservation,
      closed,
      now: b.now(),
    });
    expect(out).toMatchObject(
      saves ? { ok: true } : { ok: false, code: "no_customer_access" },
    );
  });
});

// The deployed provisioner holds rows, not the schema: a verb its matrix does
// not grant is a refusal on every pass in production.
test("the sweeps run as the deployed provisioner role", async () => {
  const b = await bed();
  await b.pay();
  await b.serve();
  const provisioner = await openRuntimeTestStoreOn(
    await leastPrivilegedDsn({ dsn: b.dsn, grants: PROVISIONER_GRANTS }),
    b.now,
  );
  b.clock.at = b.ceiling - MINUTE;
  await b.store.sqlRun("update subscriptions set created_at = $1", [START]);
  expect(await sweepCustomerKeyWarnings(provisioner)).toBe(1);
  await b.save(KEY);
  expect(await sweepCustomerKeyInstalls(provisioner, () => true)).toBe(1);
  expect(await sweepCustomerKeyInstalls(provisioner, () => true)).toBe(0);
  await b.patch({ customer_ssh_key_fingerprint: "SHA256:installed" });
  expect(await sweepCustomerKeyWarnings(provisioner)).toBe(1);
  expect(await b.store.openReasons(b.instanceId)).toEqual([]);
});
