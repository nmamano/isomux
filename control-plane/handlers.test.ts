// The poll-once handlers, against a fake process seam.
//
// A live run cannot be made to crash between two chosen instructions on demand,
// which is exactly where the interesting behaviour is: the installer's
// persisted-runId-before-launch ordering, the known_hosts remove-then-record
// ordering, and the rule that a tick result about somebody else's generation is
// never our verdict.

import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  firstContactHandler,
  armRevocationHandler,
  mintInviteHandler,
  installCustomerKeyHandler,
  revokeAccessHandler,
  runInstallerHandler,
  repointDnsHandler,
  setDnsHandler,
  verifyHttpsHandler,
  waitForPackageManagerHandler,
  waitForAddressHandler,
  waitForSshHandler,
  type HandlerDeps,
} from "./handlers.ts";
import { createHash } from "node:crypto";
import { MAIL_RELAY_KEY_REMOTE_PATH } from "./driver.ts";
import { Reporter, type Sink } from "./report.ts";
import { saveRun, type RunRecord } from "./run-record.ts";
import { Store } from "./store.ts";
import {
  openTestStore,
  PG_TEST_HOOK_TIMEOUT_MS,
  releaseTestStores,
} from "./testing/pg.ts";
import {
  ObserverWriteFailed,
  RemoteTimeoutError,
  SshClient,
  type ExecResult,
  type Exec,
  type ExecOptions,
} from "./ssh.ts";
import { RemoteBudget, Ticker, type HandlerContext } from "./tick.ts";
import { raiseAttentionIn } from "./attention.ts";

const temps: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cp-handlers-"));
  temps.push(dir);
  return dir;
}

describe("wait_for_address", () => {
  test("writes provider truth to the asset and its prepared run mirror", async () => {
    const b = await bed(new FakeExec(() => OK));
    await b.store.sqlRun(
      "update provider_assets set ipv4=null where id='asset-1'",
    );
    saveRun(b.dir, {
      ...b.rec,
      state: "prepared",
      instanceId: "203474835",
      ipv4: null,
    });
    const result = await waitForAddressHandler({
      ...b.deps,
      getCreatedAsset: async () => ({
        assetState: "active",
        powerState: "running",
        ipv4: "169.58.97.9",
        raw: null,
      }),
    }).run(await b.ctx({}));
    expect(result.kind).toBe("done");
    expect((await b.store.assetForInstance("inst-1"))?.ipv4).toBe(
      "169.58.97.9",
    );
    expect(
      JSON.parse(fs.readFileSync(path.join(b.dir, "run-1.json"), "utf8")),
    ).toMatchObject({
      state: "reachable",
      ipv4: "169.58.97.9",
    });
  });
});

afterEach(async () => {
  await releaseTestStores();
  for (const dir of temps.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, PG_TEST_HOOK_TIMEOUT_MS);

class FakeExec implements Exec {
  readonly calls: { argv: string[]; stdin?: string }[] = [];
  constructor(
    private readonly responder: (
      argv: string[],
      stdin?: string,
    ) => ExecResult | Promise<ExecResult>,
  ) {}
  async run(argv: string[], opts?: ExecOptions): Promise<ExecResult> {
    this.calls.push({ argv, stdin: opts?.stdin });
    return this.responder(argv, opts?.stdin);
  }
}

const OK: ExecResult = { code: 0, stdout: "", stderr: "" };

describe("failed SSH command diagnostics", () => {
  // Diagnostics are redacted, never audited, and never change the verdict:
  // a capture that works, is absent or throws gives the same outcome, for a
  // command that fails and for a transport that throws.
  for (const factory of [
    waitForPackageManagerHandler,
    firstContactHandler,
    installCustomerKeyHandler,
    armRevocationHandler,
    runInstallerHandler,
    revokeAccessHandler,
  ]) {
    test(`${factory.name} keeps its outcome whatever the failure capture does`, async () => {
      let transport = false;
      const b = await bed(
        new FakeExec(() => {
          if (transport) throw new RemoteTimeoutError("transport unavailable");
          return {
            code: 9,
            stdout: "diagnostic-marker password=small",
            stderr: "",
          };
        }),
      );
      const outcome = async (
        capture: "absent" | "works" | "throws",
        evidence: unknown[],
      ): Promise<string> => {
        const ctx = await b.ctx({ phase: "" });
        ctx.instance.access_window_expires_at =
          ctx.instance.created_at + 60_000;
        ctx.instance.customer_ssh_key = validKey();
        if (capture !== "absent")
          ctx.recordFailure = (v) => {
            evidence.push(v);
            if (capture === "throws") throw new Error("capture unavailable");
          };
        try {
          return (await factory(b.deps).run(ctx)).kind;
        } catch (err) {
          return `throw:${err instanceof Error ? err.constructor.name : "unknown"}`;
        }
      };

      const failed: string[] = [];
      for (const capture of ["absent", "works", "throws"] as const) {
        const evidence: unknown[] = [];
        failed.push(await outcome(capture, evidence));
        if (capture === "works") {
          expect(evidence.length).toBeGreaterThan(0);
          expect(JSON.stringify(evidence)).toContain("diagnostic-marker");
          expect(JSON.stringify(evidence)).not.toContain("small");
        }
      }
      expect(new Set(failed).size).toBe(1);

      transport = true;
      const thrown: string[] = [];
      for (const capture of ["works", "throws"] as const) {
        const evidence: unknown[] = [];
        thrown.push(await outcome(capture, evidence));
        expect(evidence).toHaveLength(1);
        expect(evidence[0]).toMatchObject({ exit: null, logTail: "" });
      }
      expect(new Set(thrown).size).toBe(1);
      expect(b.audits.join("\n")).not.toContain("diagnostic-marker");
      expect(b.audits.join("\n")).not.toContain("transport unavailable");
    });
  }
});

function validKey(): string {
  const name = Buffer.from("ssh-ed25519");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(name.length);
  return `ssh-ed25519 ${Buffer.concat([length, name, Buffer.alloc(32, 9)]).toString("base64")}`;
}

interface Bed {
  dir: string;
  store: Store;
  deps: HandlerDeps;
  lines: string[];
  reporter: Reporter;
  rec: RunRecord;
  audits: string[];
  ctx(evidence: unknown, budget?: RemoteBudget): Promise<HandlerContext>;
}

async function bed(exec: Exec): Promise<Bed> {
  const dir = tempDir();
  const store = await openTestStore();
  const lines: string[] = [];
  const audits: string[] = [];
  const sink: Sink = {
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
  };
  const reporter = new Reporter(sink);
  const rec: RunRecord = {
    runId: "run-1",
    state: "reachable",
    host: "cp1.test.isomux.app",
    instanceId: "203474835",
    ipv4: "169.58.97.2",
    loginUser: "root",
    privateKeyPath: path.join(dir, "key"),
    publicKeyPath: path.join(dir, "key.pub"),
    algorithm: "ssh-ed25519",
    blob: "AAAAC3NzaC1lZDI1NTE5AAAAITESTBLOB",
    knownHostsFile: path.join(dir, "run-1.known_hosts"),
    expiry: "20260809180423Z",
  };
  saveRun(dir, rec);
  const installer = path.join(dir, "install.sh");
  fs.writeFileSync(installer, "#!/bin/bash\necho installer\n");
  await store.createInstance({
    id: "inst-1",
    run_id: "run-1",
    name: "cp1.test.isomux.app",
    plan: "V153",
    region: "EU",
    service_state: "provisioning",
    goal: "live",
    access_window_expires_at: Date.parse("2026-08-09T18:04:23Z"),
  });
  await store.sqlRun(
    "insert into name_reservations (name, id, account_id, instance_id, plan, coupon_id, version, created_at, updated_at) " +
      "values ('cp1', 'reservation-inst-1', 'account-inst-1', 'inst-1', 'monthly', null, 1, $1, $1)",
    [store.now()],
  );
  await store.createAsset({
    id: "asset-1",
    instance_id: "inst-1",
    provider: "contabo",
    provider_id: "203474835",
    intent_id: null,
    asset_state: "active",
    ipv4: "169.58.97.2",
    service_ends_at: null,
    host_key_fingerprint: null,
    next_reconcile_at: 0,
  });
  const deps: HandlerDeps = {
    exec,
    reporter,
    runsDir: dir,
    keysDir: dir,
    installerPath: installer,
    certificateEndpoint:
      "https://certificates.test/internal/certificates/renew",
  };
  return {
    dir,
    store,
    deps,
    lines,
    reporter,
    rec,
    audits,
    async ctx(
      evidence: unknown,
      budget?: RemoteBudget,
    ): Promise<HandlerContext> {
      const nonce = Math.random().toString(36).slice(2);
      const op = await store.enqueue({
        id: `op-${nonce}`,
        instance_id: "inst-1",
        // Unique per context: the one-active index is real, and these fakes are
        // exercising handlers rather than the chain.
        kind: `scratch-${nonce}`,
        inactivity_deadline_at: 0,
        absolute_deadline_at: 0,
        evidence,
      });
      // Leased, because that is what a handler always receives - and the mint
      // now writes through its fence, which an unleased row would refuse.
      const leased = (await store.tryLease(
        op.id,
        op.version,
        "holder-a",
        Date.now() + 300_000,
        Date.now(),
      ))!;
      return {
        store,
        op: leased,
        instance: (await store.getInstance("inst-1"))!,
        asset: await store.getAsset("asset-1"),
        fence: { id: leased.id, version: leased.version, holder: "holder-a" },
        budget:
          budget ??
          new RemoteBudget(Date.now() + 60_000, Date.now() + 300_000, () =>
            Date.now(),
          ),
        now: 1_000_000,
        report: (l) => lines.push(l),
        audit: (action, outcome, detail) => {
          audits.push(`${action}:${outcome}${detail ? `:${detail}` : ""}`);
          return Promise.resolve();
        },
      };
    },
  };
}

describe("wait_for_ssh", () => {
  test("removes the pin FIRST and records that it did SECOND", async () => {
    const exec = new FakeExec(() => OK);
    const b = await bed(exec);
    fs.writeFileSync(b.rec.knownHostsFile, "stale pin from a previous life\n");
    const result = await waitForSshHandler(b.deps).run(await b.ctx({}));
    // The removal has happened; the evidence recording it is only now being
    // returned. A crash here repeats a harmless removal - the other order could
    // skip it and leave the stale pin in place.
    expect(fs.existsSync(b.rec.knownHostsFile)).toBe(false);
    expect(exec.calls).toHaveLength(0);
    expect(result).toMatchObject({ kind: "progress" });
    expect(
      (result as { evidence: { pinReset: boolean } }).evidence.pinReset,
    ).toBe(true);
  });

  test("promotes only the probe that authenticated", async () => {
    let authenticates = false;
    const exec = new FakeExec((argv) => {
      // Emulate accept-new: ssh writes the host key when it connects.
      const kh = argv
        .find((a) => a.startsWith("UserKnownHostsFile="))
        ?.slice("UserKnownHostsFile=".length);
      if (!authenticates) {
        if (kh) fs.writeFileSync(kh, "the box being destroyed\n");
        return { code: 255, stdout: "", stderr: "Connection timed out" };
      }
      if (kh) fs.writeFileSync(kh, "169.58.97.2 ssh-ed25519 AAAAHOSTKEY\n");
      return OK;
    });
    const b = await bed(exec);
    // A probe that did not authenticate leaves no pin and no probe file.
    const refused = await waitForSshHandler(b.deps).run(
      await b.ctx({ pinReset: true, probes: 0 }),
    );
    expect(refused.kind).toBe("progress");
    expect(fs.existsSync(b.rec.knownHostsFile)).toBe(false);
    expect(
      fs.readdirSync(b.dir).filter((f) => f.includes("known_hosts")),
    ).toEqual([]);

    authenticates = true;
    const result = await waitForSshHandler(b.deps).run(
      await b.ctx({ pinReset: true, probes: 0 }),
    );
    expect(result.kind).toBe("done");
    expect(fs.readFileSync(b.rec.knownHostsFile, "utf8")).toContain(
      "AAAAHOSTKEY",
    );
  });
});

describe("wait_for_package_manager", () => {
  test("asks for one check, not a loop, carries the reason, and ends on ready", async () => {
    let stdout = "RESULT: busy (kernel lock on /var/lib/dpkg/lock-frontend)\n";
    const exec = new FakeExec(() => ({ code: 0, stdout, stderr: "" }));
    const b = await bed(exec);
    const result = await waitForPackageManagerHandler(b.deps).run(
      await b.ctx({}),
    );
    expect(exec.calls[0]?.argv).toContain("once");
    expect(result).toMatchObject({ kind: "progress" });
    // Same reason next time: still busy, but no new evidence, so the inactivity
    // deadline is allowed to run down.
    const again = await waitForPackageManagerHandler(b.deps).run(
      await b.ctx({
        busy: "RESULT: busy (kernel lock on /var/lib/dpkg/lock-frontend)",
      }),
    );
    expect(again.kind).toBe("waiting");
    stdout = "RESULT: ready\n";
    expect(
      (await waitForPackageManagerHandler(b.deps).run(await b.ctx({}))).kind,
    ).toBe("done");
  });
});

describe("first_contact", () => {
  test("refuses an existing prelaunch ceiling over seven days before touching the box", async () => {
    const exec = new FakeExec(() => OK);
    const b = await bed(exec);
    const instance = (await b.store.getInstance("inst-1"))!;
    await b.store.sqlRun(
      "update instances set access_window_expires_at = $1 where id = $2",
      [instance.created_at + 30 * 24 * 60 * 60 * 1000, instance.id],
    );
    const result = await firstContactHandler(b.deps).run(await b.ctx({}));
    expect(result).toMatchObject({ kind: "fatal" });
    expect(exec.calls).toHaveLength(0);
  });
});

describe("install_customer_key", () => {
  test("a skipped key completes without touching the box", async () => {
    const exec = new FakeExec(() => OK);
    const b = await bed(exec);
    const result = await installCustomerKeyHandler(b.deps).run(await b.ctx({}));
    expect(result).toEqual({ kind: "done", evidence: { skipped: true } });
    expect(exec.calls).toHaveLength(0);
    expect((await b.store.getInstance("inst-1"))?.ssh_login_user).toBe("root");
  });

  test("installs, records the fingerprint, and retains the key until revocation", async () => {
    const exec = new FakeExec(() => ({
      code: 0,
      stdout: "RESULT: customer key installed\n",
      stderr: "",
    }));
    const b = await bed(exec);
    const before = (await b.store.getInstance("inst-1"))!;
    await b.store.casInstance(before.id, before.version, {
      customer_ssh_key: validKey(),
    });
    const result = await installCustomerKeyHandler(b.deps).run(await b.ctx({}));
    expect(result).toEqual({
      kind: "done",
      evidence: { installed: true, line: "added" },
    });
    const after = await b.store.getInstance("inst-1");
    expect(after?.customer_ssh_key).toBe(validKey());
    expect(after?.customer_ssh_key_fingerprint).toStartWith("SHA256:");
    expect(
      b.audits.find((line) => line.startsWith("install_customer_ssh_key:")),
    ).toStartWith("install_customer_ssh_key:succeeded:SHA256:");
  });
});

describe("revoke_access", () => {
  test("clears the stored key only after removal is proven", async () => {
    for (const proven of [true, false]) {
      const exec = new FakeExec((argv, stdin) =>
        stdin?.includes("RESULT: removed")
          ? {
              code: 0,
              stdout: "RESULT: removed\nCUSTOMER-KEY: present\n",
              stderr: "",
            }
          : proven
            ? {
                code: 255,
                stdout: "",
                stderr: "Permission denied (publickey).",
              }
            : // Our key still authenticates: removal is not proven.
              OK,
      );
      const b = await bed(exec);
      fs.writeFileSync(b.rec.privateKeyPath, "private");
      fs.writeFileSync(b.rec.publicKeyPath, "public");
      const before = (await b.store.getInstance("inst-1"))!;
      await b.store.casInstance(before.id, before.version, {
        customer_ssh_key: validKey(),
        customer_ssh_key_fingerprint: "SHA256:test",
        ssh_login_user: "root",
      });
      const result = await revokeAccessHandler(b.deps).run(await b.ctx({}));
      const after = await b.store.getInstance("inst-1");
      expect(after?.customer_ssh_key_fingerprint).toBe("SHA256:test");
      if (proven) {
        expect(result).toEqual({
          kind: "done",
          evidence: { proven: true, customerKey: "present" },
        });
        expect(after?.customer_ssh_key).toBeNull();
        expect(fs.existsSync(b.rec.privateKeyPath)).toBe(false);
      } else {
        expect(result.kind).toBe("ambiguous");
        expect(after?.customer_ssh_key).toBe(validKey());
        expect(fs.existsSync(b.rec.privateKeyPath)).toBe(true);
      }
    }
  });

  test("re-reads and retries once when the instance CAS loses", async () => {
    const exec = new FakeExec((argv, stdin) =>
      stdin?.includes("RESULT: removed")
        ? {
            code: 0,
            stdout: "RESULT: removed\nCUSTOMER-KEY: present\n",
            stderr: "",
          }
        : { code: 255, stdout: "", stderr: "Permission denied (publickey)." },
    );
    const b = await bed(exec);
    fs.writeFileSync(b.rec.privateKeyPath, "private");
    fs.writeFileSync(b.rec.publicKeyPath, "public");
    const before = (await b.store.getInstance("inst-1"))!;
    await b.store.casInstance(before.id, before.version, {
      customer_ssh_key: validKey(),
    });
    const realCas = b.store.casInstance.bind(b.store);
    let calls = 0;
    b.store.casInstance = async (...args) => {
      calls++;
      return calls === 1 ? null : realCas(...args);
    };
    const result = await revokeAccessHandler(b.deps).run(await b.ctx({}));
    expect(result.kind).toBe("done");
    expect(calls).toBe(2);
    expect((await b.store.getInstance("inst-1"))?.customer_ssh_key).toBeNull();
    expect(fs.existsSync(b.rec.privateKeyPath)).toBe(false);
  });

  test("destroys our private key even when both clearing CAS attempts lose", async () => {
    const exec = new FakeExec((argv, stdin) =>
      stdin?.includes("RESULT: removed")
        ? { code: 0, stdout: "RESULT: removed\n", stderr: "" }
        : { code: 255, stdout: "", stderr: "Permission denied (publickey)." },
    );
    const b = await bed(exec);
    fs.writeFileSync(b.rec.privateKeyPath, "private");
    fs.writeFileSync(b.rec.publicKeyPath, "public");
    b.store.casInstance = async () => null;
    const result = await revokeAccessHandler(b.deps).run(await b.ctx({}));
    expect(result.kind).toBe("ambiguous");
    expect(fs.existsSync(b.rec.privateKeyPath)).toBe(false);
  });

  test("the tick leaves the instance-level missing-key warning open", async () => {
    const exec = new FakeExec((argv, stdin) =>
      stdin?.includes("RESULT: removed")
        ? {
            code: 0,
            stdout: "RESULT: removed\nCUSTOMER-KEY: missing\n",
            stderr: "",
          }
        : { code: 255, stdout: "", stderr: "Permission denied (publickey)." },
    );
    const b = await bed(exec);
    fs.writeFileSync(b.rec.privateKeyPath, "private");
    fs.writeFileSync(b.rec.publicKeyPath, "public");
    const before = (await b.store.getInstance("inst-1"))!;
    await b.store.casInstance(before.id, before.version, {
      customer_ssh_key: validKey(),
    });
    const ticker = new Ticker({
      store: b.store,
      handlers: [revokeAccessHandler(b.deps)],
      holder: "tick-holder",
    });
    await ticker.enqueue("inst-1", "revoke_access");
    await ticker.once();
    // A missing customer key does not block revocation, and raises one
    // instance-level reason that the operation's success does not clear.
    expect((await b.store.getInstance("inst-1"))?.customer_ssh_key).toBeNull();
    const op = (await b.store.operationsFor("inst-1")).find(
      (row) => row.kind === "revoke_access",
    );
    expect(op?.status).toBe("succeeded");
    expect(JSON.parse(op!.evidence)).toMatchObject({
      proven: true,
      customerKey: "missing",
    });
    const reasons = await b.store.openReasons("inst-1");
    expect(reasons).toHaveLength(1);
    expect(reasons[0]?.source_op_id).toBe("");
    const audits = await b.store.auditEvents();
    expect(
      audits.some((row) => row.action === "observe_customer_ssh_key"),
    ).toBe(true);
  });
});

// repoint_dns (task 644649b3) is the same Cloudflare write for a live office
// whose provider address moved, so both kinds answer to one table.
describe.each([
  ["set_dns", setDnsHandler],
  ["repoint_dns", repointDnsHandler],
] as const)("%s owns the office and wildcard A records", (kind, handlerFor) => {
  test("is registered under its own kind", () => {
    expect(handlerFor({} as HandlerDeps).kind).toBe(kind);
  });

  test("retries without an address because reconcile is its only source", async () => {
    const b = await bed(new FakeExec(() => OK));
    await b.store.sqlRun(
      "update provider_assets set ipv4 = null where instance_id = 'inst-1'",
    );
    const writes: unknown[] = [];
    const result = await handlerFor({
      ...b.deps,
      officeDns: {
        officeARecords: async () => [],
        removeOfficeARecords: async () => true,
        replaceOfficeARecords: async (...args) => {
          writes.push(args);
        },
      },
    }).run(await b.ctx({}));
    expect(result.kind).toBe("retry");
    expect(writes).toEqual([]);
    expect(await b.store.openReasons("inst-1")).toEqual([]);
  });

  test("success clears the missing-writer attention and audits the resolution", async () => {
    const b = await bed(new FakeExec(() => OK));
    const ctx = await b.ctx({});
    // A missing writer raises attention and retries instead of doing nothing.
    expect((await handlerFor(b.deps).run(ctx)).kind).toBe("retry");
    expect(await b.store.openReasons("inst-1")).toHaveLength(1);
    const result = await handlerFor({
      ...b.deps,
      officeDns: {
        officeARecords: async () => [],
        removeOfficeARecords: async () => true,
        replaceOfficeARecords: async () => {},
      },
    }).run(ctx);
    expect(result.kind).toBe("done");
    expect(await b.store.openReasons("inst-1")).toHaveLength(0);
    expect(
      (await b.store.auditEvents()).some(
        (event) => event.action === "clear_attention",
      ),
    ).toBe(true);
  });

  test("replaces both exact names with the reconciled asset address", async () => {
    const b = await bed(new FakeExec(() => OK));
    const calls: unknown[] = [];
    const result = await handlerFor({
      ...b.deps,
      officeDns: {
        officeARecords: async () => [],
        removeOfficeARecords: async () => true,
        replaceOfficeARecords: async (...args) => {
          calls.push(args);
        },
      },
    }).run(await b.ctx({}));
    expect(result).toMatchObject({
      kind: "done",
      evidence: {
        host: "cp1.test.isomux.app",
        wildcard: "*.cp1.test.isomux.app",
        ipv4: "169.58.97.2",
      },
    });
    expect(calls.map((args) => (args as unknown[]).slice(0, 2))).toEqual([
      ["cp1.test.isomux.app", "169.58.97.2"],
    ]);
  });

  // Task 644649b3. The write resolves an address move (ipv4:<asset id>) only
  // for the address it wrote. A poll that moves the address again while the
  // write is in flight finds this op still open and opens none of its own,
  // so if this op closed as done the records would stay on a stale address
  // with nothing open to report it.
  test("an address that moves during the write is not resolved: the op retries and the move stays open", async () => {
    const b = await bed(new FakeExec(() => OK));
    await b.store.tx(() =>
      raiseAttentionIn(b.store, {
        instanceId: "inst-1",
        reasonClass: "operation_condition",
        sourceOpId: "ipv4:asset-1",
        reason: "address moved",
        severity: "warning",
      }),
    );
    const written: string[] = [];
    const result = await handlerFor({
      ...b.deps,
      officeDns: {
        officeARecords: async () => [],
        removeOfficeARecords: async () => true,
        replaceOfficeARecords: async (_host: string, ipv4: string) => {
          written.push(ipv4);
          // The reconcile on another holder commits the next move now.
          await b.store.sqlRun(
            "update provider_assets set ipv4 = '192.0.2.99', version = version + 1 where id = 'asset-1'",
          );
        },
      },
    }).run(await b.ctx({}));
    // The enabling condition: the write went out with the address read at
    // the start, and the row moved under it.
    expect(written).toEqual(["169.58.97.2"]);
    expect((await b.store.getAsset("asset-1"))?.ipv4).toBe("192.0.2.99");
    expect(result.kind).toBe("retry");
    expect(
      (await b.store.openReasons("inst-1")).map((r) => r.source_op_id),
    ).toContain("ipv4:asset-1");
  });

  test("a write at the current address resolves the move", async () => {
    const b = await bed(new FakeExec(() => OK));
    await b.store.tx(() =>
      raiseAttentionIn(b.store, {
        instanceId: "inst-1",
        reasonClass: "operation_condition",
        sourceOpId: "ipv4:asset-1",
        reason: "address moved",
        severity: "warning",
      }),
    );
    const result = await handlerFor({
      ...b.deps,
      officeDns: {
        officeARecords: async () => [],
        removeOfficeARecords: async () => true,
        replaceOfficeARecords: async () => {},
      },
    }).run(await b.ctx({}));
    expect(result.kind).toBe("done");
    expect(await b.store.openReasons("inst-1")).toEqual([]);
  });

  test("a hung Cloudflare call ends at the remote budget and is audited ambiguous", async () => {
    const b = await bed(new FakeExec(() => OK));
    const begin = Date.now();
    const budget = new RemoteBudget(begin + 150, begin + 300_000, () =>
      Date.now(),
    );
    const result = await handlerFor({
      ...b.deps,
      officeDns: hungOfficeDns(),
    }).run(await b.ctx({}, budget));
    expect(result.kind).toBe("retry");
    expect(JSON.stringify(result)).not.toContain(UNBOUNDED);
    expect(Date.now() - begin).toBeLessThan(1000);
    // An aborted batch may have acted, whatever error the transport threw.
    expect(b.audits.some((a) => a.endsWith(":ambiguous"))).toBe(true);
  });
});

const UNBOUNDED = "no signal ended this call";
/** Every call waits on its signal, and rejects with a plain transport error
 * when it aborts. Without a signal it fails late with UNBOUNDED. */
function hungOfficeDns() {
  const hang = (signal?: AbortSignal) =>
    new Promise<never>((_resolve, reject) => {
      const late = setTimeout(() => reject(new Error(UNBOUNDED)), 1500);
      signal?.addEventListener("abort", () => {
        clearTimeout(late);
        reject(new Error("socket reset"));
      });
    });
  return {
    officeARecords: (_host: string, signal?: AbortSignal) => hang(signal),
    replaceOfficeARecords: (
      _host: string,
      _ipv4: string,
      signal?: AbortSignal,
    ) => hang(signal),
    removeOfficeARecords: (_host: string, signal?: AbortSignal) => hang(signal),
  };
}

describe("verify_https includes app wildcard readiness", () => {
  const dns = (a: string[], aaaa: string[] = []) => ({
    a,
    aaaa,
    absent: a.length === 0 && aaaa.length === 0,
  });

  // Which answers are ready is wildcard-dns.test.ts's table; here, one wrong
  // answer through the handler.
  test("a wrong wildcard answer blocks with one attention reason and never probes HTTPS", async () => {
    const b = await bed(new FakeExec(() => OK));
    let livenessCalls = 0;
    const result = await verifyHttpsHandler({
      ...b.deps,
      resolveDns: async () => dns(["169.58.97.3"]),
      probeHttps: async () => {
        livenessCalls++;
        return { rung: "ok", detail: "ok" };
      },
    }).run(await b.ctx({}));
    expect(result.kind).toBe("progress");
    expect(livenessCalls).toBe(0);
    const open = await b.store.openReasons("inst-1");
    expect(open).toHaveLength(1);
    // The address it should have, so the operator can fix the record.
    expect(open[0].reason).toContain("169.58.97.2");
    await b.store.close();
  });

  test("an unchanged refusal waits, while a changed answer is progress", async () => {
    const b = await bed(new FakeExec(() => OK));
    const handler = verifyHttpsHandler({
      ...b.deps,
      resolveDns: async () => dns([]),
      probeHttps: async () => ({ rung: "ok", detail: "ok" }),
    });
    const first = await handler.run(await b.ctx({}));
    const ev = (first as { evidence: unknown }).evidence;
    expect(first.kind).toBe("progress");
    expect((await handler.run(await b.ctx(ev))).kind).toBe("waiting");
    const moved = verifyHttpsHandler({
      ...b.deps,
      resolveDns: async () => dns(["169.58.97.3"]),
      probeHttps: async () => ({ rung: "ok", detail: "ok" }),
    });
    expect((await moved.run(await b.ctx(ev))).kind).toBe("progress");
    await b.store.close();
  });

  test("a resolver failure retries, records the failed read, and never probes HTTPS", async () => {
    const b = await bed(new FakeExec(() => OK));
    let livenessCalls = 0;
    const result = await verifyHttpsHandler({
      ...b.deps,
      resolveDns: async () => {
        throw new Error("SERVFAIL");
      },
      probeHttps: async () => {
        livenessCalls++;
        return { rung: "ok", detail: "ok" };
      },
    }).run(await b.ctx({}));
    expect(result).toMatchObject({ kind: "retry" });
    expect(livenessCalls).toBe(0);
    expect(b.audits).toEqual(["dns_probe:started", "dns_probe:failed"]);
    await b.store.close();
  });

  test("a missing asset address retries without blaming DNS or opening attention", async () => {
    const b = await bed(new FakeExec(() => OK));
    let dnsCalls = 0;
    const ctx = await b.ctx({});
    const result = await verifyHttpsHandler({
      ...b.deps,
      resolveDns: async () => {
        dnsCalls++;
        return dns(["169.58.97.2"]);
      },
    }).run({ ...ctx, asset: null });
    expect(result).toMatchObject({ kind: "retry" });
    expect(dnsCalls).toBe(0);
    expect(await b.store.openReasons("inst-1")).toHaveLength(0);
    await b.store.close();
  });

  test("a correct wildcard clears its reason and advances into the distinct HTTPS rung", async () => {
    const b = await bed(new FakeExec(() => OK));
    const blocked = verifyHttpsHandler({
      ...b.deps,
      resolveDns: async () => dns([]),
      probeHttps: async () => ({ rung: "ok", detail: "ok" }),
    });
    const firstCtx = await b.ctx({});
    const first = await blocked.run(firstCtx);
    expect(first.kind).toBe("progress");
    expect(await b.store.openReasons("inst-1")).toHaveLength(1);
    await b.store.tx(() =>
      raiseAttentionIn(b.store, {
        instanceId: "inst-1",
        sourceOpId: firstCtx.op.id,
        reasonClass: "operation_condition",
        reason:
          "the wildcard DNS record *.cp1.test.isomux.app needs an IPv4 address",
        severity: "warning",
      }),
    );
    expect(await b.store.openReasons("inst-1")).toHaveLength(2);

    const ready = verifyHttpsHandler({
      ...b.deps,
      resolveDns: async () => dns(["169.58.97.2"]),
      probeHttps: async () => ({ rung: "tls", detail: "waiting for TLS" }),
    });
    const result = await ready.run({
      ...firstCtx,
      op: {
        ...firstCtx.op,
        evidence: JSON.stringify((first as { evidence: unknown }).evidence),
      },
    });
    expect(result).toMatchObject({
      kind: "progress",
      evidence: { rung: "tls" },
    });
    expect(await b.store.openReasons("inst-1")).toHaveLength(0);
    // It completes only once the office HTTPS passes too.
    const done = await verifyHttpsHandler({
      ...b.deps,
      resolveDns: async () => dns(["169.58.97.2"]),
      probeHttps: async () => ({ rung: "ok", detail: "ok" }),
    }).run(await b.ctx({ rung: "tls" }));
    expect(done.kind).toBe("done");
    await b.store.close();
  });
});

describe("run_installer", () => {
  test("the last failure survives every retry phase and success; the next failure replaces it", async () => {
    for (const confirmed of [false, true]) {
      let tick =
        "state=finished runId=install-old exit=22 step=configure_public_access";
      let runId = "install-old";
      const exec = new FakeExec((_argv, stdin) => {
        if (stdin?.includes(" tick")) return { ...OK, stdout: tick };
        if (stdin?.includes(" tail ")) return { ...OK, stdout: "HTTP 403" };
        if (stdin?.includes(" launch "))
          return {
            ...OK,
            stdout: confirmed
              ? `CONFIRMED ${runId}`
              : "UNCONFIRMED publication timed out",
          };
        return OK;
      });
      const b = await bed(exec);
      const handler = runInstallerHandler(b.deps);
      let evidence: Record<string, unknown> = {
        phase: "running",
        runId,
        attempts: [],
      };
      const advance = async () => {
        const result = await handler.run(await b.ctx(evidence));
        evidence = result.evidence as Record<string, unknown>;
        return result.kind;
      };
      expect(await advance()).toBe("retry");
      const failure = evidence.failure;
      expect(failure).toMatchObject({ exit: 22, logTail: "HTTP 403" });
      expect(await advance()).toBe("progress");
      expect(evidence.phase).toBe("launching");
      expect(evidence.failure).toEqual(failure);
      runId = evidence.runId as string;
      tick = "state=none";
      expect(await advance()).toBe("progress");
      expect(evidence.phase).toBe(
        confirmed ? "running" : "awaiting_publication",
      );
      expect(evidence.failure).toEqual(failure);
      if (!confirmed) {
        expect(await advance()).toBe("waiting");
        expect(evidence.failure).toEqual(failure);
      }
      tick = `state=running runId=${runId} pid=123 step=download`;
      expect(await advance()).toBe("progress");
      expect(evidence.failure).toEqual(failure);
      expect(await advance()).toBe("waiting");
      expect(evidence.failure).toEqual(failure);
      const running = evidence;
      tick = `state=finished runId=${runId} exit=0 step=done`;
      expect(await advance()).toBe("done");
      expect(evidence.failure).toEqual(failure);
      evidence = running;
      tick = `state=finished runId=${runId} exit=9 step=download`;
      expect(await advance()).toBe("retry");
      expect(evidence.failure).toMatchObject({ exit: 9, step: "download" });
      expect(evidence.failure).not.toEqual(failure);
    }
  });

  test("failed generation captures its own redacted tail and a failed tail read still retries", async () => {
    for (const mode of ["ok", "failed", "timeout", "observer"] as const) {
      const token = "a".repeat(43);
      const exec = new FakeExec((_argv, stdin) => {
        if (stdin?.includes(" tick"))
          return {
            code: 0,
            stdout:
              "state=finished runId=install-1 exit=22 step=configure_public_access",
            stderr: "",
          };
        if (stdin?.includes(" tail ")) {
          if (mode === "timeout") throw new RemoteTimeoutError("timed out");
          return {
            code: mode === "failed" ? 1 : 0,
            stdout: `HTTP 403\nhttps://office.test/i/secret\n${token}`,
            stderr: "",
          };
        }
        return OK;
      });
      const b = await bed(exec);
      const ctx = await b.ctx({
        phase: "running",
        runId: "install-1",
        attempts: [],
      });
      if (mode === "observer") {
        const audit = ctx.audit.bind(ctx);
        ctx.audit = async (action, outcome, detail) => {
          if (action === "installer_failure_tail" && outcome === "succeeded")
            throw new Error("store unavailable");
          await audit(action, outcome, detail);
        };
      }
      const result = await runInstallerHandler(b.deps).run(ctx);
      expect(result.kind).toBe("retry");
      const ev = result.evidence as {
        failure: { step: string; exit: number; logTail: string };
        attempts: unknown[];
      };
      expect(ev.failure.exit).toBe(22);
      expect(ev.failure.step).toBe("configure_public_access");
      expect(ev.attempts).toHaveLength(1);
      expect(ev.failure.logTail).not.toContain(token);
      expect(ev.failure.logTail).not.toContain("/i/secret");
      expect(ev.failure.logTail.includes("HTTP 403")).toBe(mode === "ok");
      expect(
        exec.calls.find((c) => c.stdin?.includes(" tail "))?.argv.at(-1),
      ).toBe("install-1");
      expect(b.audits.join("\n")).not.toContain("HTTP 403");
    }
  });

  test("staging command failure removes a token-shaped enrollment credential without changing the throw", async () => {
    let token = "";
    const exec = new FakeExec((_argv, stdin) => {
      if (stdin?.startsWith('{"endpoint"')) {
        token = (JSON.parse(stdin) as { token: string }).token;
        return { code: 9, stdout: `upload failed ${token}`, stderr: "" };
      }
      return OK;
    });
    const b = await bed(exec);
    const ctx = await b.ctx({});
    const captured: unknown[] = [];
    ctx.recordFailure = (v) => {
      captured.push(v);
    };
    let failure: unknown;
    try {
      await runInstallerHandler(b.deps).run(ctx);
    } catch (err) {
      failure = err;
    }
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toMatch(/installing/);
    expect(token).not.toBe("");
    expect(captured).toHaveLength(1);
    expect(JSON.stringify(captured)).not.toContain(token);
    expect(b.audits.join("\n")).not.toContain(token);
  });

  function installerExec(tickOut: string, launchOut = "") {
    return new FakeExec((argv, stdin) => {
      // A file upload runs `install -m ... /dev/stdin <path>` as the remote
      // command; the wrapper's launch and tick arrive as script bodies.
      if (argv.includes("install")) return OK;
      if (stdin?.includes(" launch ")) {
        return { code: 0, stdout: launchOut, stderr: "" };
      }
      if (stdin?.includes(" tick")) {
        return { code: 0, stdout: tickOut, stderr: "" };
      }
      return OK;
    });
  }

  test("staging does not launch anything", async () => {
    const exec = installerExec("state=none");
    const b = await bed(exec);
    const result = await runInstallerHandler(b.deps).run(await b.ctx({}));
    expect((result as { evidence: { phase: string } }).evidence.phase).toBe(
      "staged",
    );
    // Every remote call this phase makes is a file upload. Matching on the
    // stdin text would not do: the wrapper's own source contains the word
    // "launch", and it travels as the payload of an upload.
    expect(
      exec.calls.every(
        (c) => c.argv.includes("install") || c.stdin?.includes("install -d"),
      ),
    ).toBe(true);
  });

  test("the runId is persisted BEFORE any launch is issued", async () => {
    const exec = installerExec("state=none");
    const b = await bed(exec);
    const result = await runInstallerHandler(b.deps).run(
      await b.ctx({ phase: "staged", attempts: [] }),
    );
    const ev = (result as { evidence: { phase: string; runId: string } })
      .evidence;
    expect(ev.phase).toBe("launching");
    expect(ev.runId).toBeTruthy();
    // Nothing remote happened on the tick that allocated it. A crash here leaves
    // a runId and no generation, which the next tick resolves by ticking.
    expect(exec.calls).toHaveLength(0);
  });

  test("a crash after the launch is resolved by the wrapper, not by a second installer", async () => {
    // The box already has the generation: our launch DID reach it before we
    // died, and the wrapper says so rather than starting a second run.
    const exec = installerExec(
      "state=none",
      "FAILED generation install-1 already exists",
    );
    const b = await bed(exec);
    const result = await runInstallerHandler(b.deps).run(
      await b.ctx({ phase: "launching", runId: "install-1", attempts: [] }),
    );
    const ev = (result as { evidence: { phase: string; runId: string } })
      .evidence;
    expect(ev.phase).toBe("running");
    expect(ev.runId).toBe("install-1");
    const launches = exec.calls.filter((c) => c.stdin?.includes("launch"));
    expect(launches).toHaveLength(1);
  });

  test("an unconfirmed launch is never relaunched", async () => {
    const exec = installerExec(
      "state=none",
      "UNCONFIRMED publication timed out; resolve with tick, do not relaunch",
    );
    const b = await bed(exec);
    const first = await runInstallerHandler(b.deps).run(
      await b.ctx({ phase: "launching", runId: "install-1", attempts: [] }),
    );
    expect((first as { evidence: { phase: string } }).evidence.phase).toBe(
      "awaiting_publication",
    );

    const exec2 = installerExec("state=none");
    const b2 = await bed(exec2);
    const second = await runInstallerHandler(b2.deps).run(
      await b2.ctx({
        phase: "awaiting_publication",
        runId: "install-1",
        attempts: [],
      }),
    );
    expect(second.kind).toBe("waiting");
    expect(exec2.calls.some((c) => c.stdin?.includes("launch"))).toBe(false);
  });

  test("a tick about another generation is never our verdict", async () => {
    const exec = installerExec(
      "state=finished runId=install-OTHER exit=0 step=done",
    );
    const b = await bed(exec);
    const result = await runInstallerHandler(b.deps).run(
      await b.ctx({ phase: "running", runId: "install-1", attempts: [] }),
    );
    expect(result.kind).toBe("ambiguous");
    expect((result as { reason: string }).reason).toMatch(/not ours/);
  });

  test("a crashed predecessor left in `current` does not block the retry's launch", async () => {
    // Live case, 2026-08-09: after a crash the box's `current` still points at
    // the DEAD generation. Treating that as "not our verdict" and stopping would
    // wedge the retry forever - our generation has simply not published yet, and
    // the wrapper is what decides whether launching it is safe.
    const exec = installerExec(
      "state=crashed runId=install-OLD step=install-browser",
      "CONFIRMED install-NEW",
    );
    const b = await bed(exec);
    const result = await runInstallerHandler(b.deps).run(
      await b.ctx({ phase: "launching", runId: "install-NEW", attempts: [] }),
    );
    const ev = (result as { evidence: { phase: string; runId: string } })
      .evidence;
    expect(ev.phase).toBe("running");
    expect(ev.runId).toBe("install-NEW");
    expect(
      exec.calls.filter((c) => c.stdin?.includes(" launch ")),
    ).toHaveLength(1);
  });

  test("a crashed generation re-stages, so the retry allocates a FRESH runId", async () => {
    const exec = installerExec(
      "state=crashed runId=install-1 step=install-browser",
    );
    const b = await bed(exec);
    const result = await runInstallerHandler(b.deps).run(
      await b.ctx({ phase: "running", runId: "install-1", attempts: [] }),
    );
    expect(result.kind).toBe("retry");
    const ev = (result as { evidence: { phase: string; attempts: unknown[] } })
      .evidence;
    expect(ev.phase).toBe("staged");
    // The old generation's verdict is archived, not overwritten.
    expect(ev.attempts).toEqual([
      { runId: "install-1", verdict: "crashed", step: "install-browser" },
    ]);
  });
});

describe("mint_invite", () => {
  const URL = "https://cp1.test.isomux.app/i/abc123secret";

  test("the URL reaches the operator and nothing durable", async () => {
    const exec = new FakeExec(() => ({
      code: 0,
      stdout: `${URL}\n`,
      stderr: "",
    }));
    const b = await bed(exec);
    const ctx = await b.ctx({ phase: "minting" });
    const result = await mintInviteHandler(b.deps).run(ctx);
    expect(result.kind).toBe("done");
    expect(b.lines.join("\n")).toContain(URL);

    // Not in the evidence, not in what the handler audits, not in any audit
    // row, not in the redacted transcript.
    expect(
      JSON.stringify((result as { evidence: unknown }).evidence),
    ).not.toContain("abc123secret");
    expect(b.audits.length).toBeGreaterThan(0);
    expect(b.audits.join("\n")).not.toContain("abc123secret");
    expect(JSON.stringify(await b.store.auditEvents())).not.toContain(
      "abc123secret",
    );
    expect(b.reporter.transcript.join("\n")).not.toContain("abc123secret");
  });

  test("a failure carries no remote output", async () => {
    const exec = new FakeExec(() => ({
      code: 1,
      stdout: URL,
      stderr: `failed after ${URL}`,
    }));
    const b = await bed(exec);
    const ctx = await b.ctx({ phase: "minting" });
    const captured: unknown[] = [];
    ctx.recordFailure = (failure) => {
      captured.push(failure);
    };
    const result = await mintInviteHandler(b.deps).run(ctx);
    expect(captured).toHaveLength(0);
    expect(result.kind).toBe("retry");
    expect((result as { reason: string }).reason).toBe(
      "minting the invite failed",
    );
  });
});

/**
 * Slice 4b, and the property the whole invite seam rests on: a customer's link
 * goes to the provisioner's memory, and a process that cannot deliver it mints
 * NOTHING rather than falling back to printing it.
 */
describe("mint_invite for the dashboard", () => {
  const URL = "https://cp1.test.isomux.app/i/dashboardsecret";

  function held(): {
    calls: { op: string; instance: string; url: string }[];
    hold(op: string, instance: string, url: string): void;
  } {
    const calls: { op: string; instance: string; url: string }[] = [];
    return {
      calls,
      hold(op, instance, url) {
        calls.push({ op, instance, url });
      },
    };
  }

  test("the URL goes to the hold, and NEVER to the operator", async () => {
    const exec = new FakeExec(() => ({
      code: 0,
      stdout: `${URL}\n`,
      stderr: "",
    }));
    const b = await bed(exec);
    const deliver = held();
    const ctx = await b.ctx({ phase: "minting", via: "dashboard" });
    const result = await mintInviteHandler({ ...b.deps, deliver }).run(ctx);

    expect(result.kind).toBe("done");
    expect(deliver.calls).toHaveLength(1);
    expect(deliver.calls[0]).toMatchObject({
      op: ctx.op.id,
      instance: "inst-1",
      url: URL,
    });
    // The operator's terminal and the redacted transcript both stay clean: this
    // credential belongs to the customer, and a journal on our side is not
    // theirs.
    expect(b.lines.join("\n")).not.toContain("dashboardsecret");
    expect(b.reporter.transcript.join("\n")).not.toContain("dashboardsecret");
    expect(
      JSON.stringify((result as { evidence: unknown }).evidence),
    ).not.toContain("dashboardsecret");
  });

  test("no delivery channel: fatal, and nothing is minted at all", async () => {
    const exec = new FakeExec(() => ({
      code: 0,
      stdout: `${URL}\n`,
      stderr: "",
    }));
    const b = await bed(exec);
    const result = await mintInviteHandler(b.deps).run(
      await b.ctx({ via: "dashboard" }),
    );
    expect(result.kind).toBe("fatal");
    // BEFORE the remote call, which is the point: a URL that exists has to go
    // somewhere, so the refusal happens while there is still nothing to place.
    expect(exec.calls).toHaveLength(0);
    expect(b.lines.join("\n")).not.toContain("dashboardsecret");
  });

  test("the stamp survives the recovery marker, so a retry cannot leak", async () => {
    // The marker write REPLACES the evidence. If it dropped `via`, the next
    // attempt would read an operator row and print a customer's link.
    const exec = new FakeExec(() => ({
      code: 0,
      stdout: `${URL}\n`,
      stderr: "",
    }));
    const b = await bed(exec);
    const deliver = held();
    const ctx = await b.ctx({ via: "dashboard" });
    await mintInviteHandler({ ...b.deps, deliver }).run(ctx);
    const after = (await b.store.getOperation(ctx.op.id))!;
    expect(JSON.parse(after.evidence).via).toBe("dashboard");
  });
});

describe("mint_invite after an unrecorded attempt", () => {
  const URL2 = "https://cp1.test.isomux.app/i/second-link";

  // The NORMAL path is one invocation and one link. Only an invocation that
  // ENTERS with a marker is recovery: a link may already be in the operator's
  // hands (killed between printing and recording, or a re-mint), so it says
  // one more line, the warning, beside the one new link.
  test("the normal path prints one link; a recovery prints it and one warning", async () => {
    const exec = new FakeExec(() => ({
      code: 0,
      stdout: `${URL2}\n`,
      stderr: "",
    }));
    const b = await bed(exec);
    const printed = async (evidence: unknown) => {
      const from = b.lines.length;
      const ctx = await b.ctx(evidence);
      expect(ctx.op.attempt).toBe(0);
      const result = await mintInviteHandler(b.deps).run(ctx);
      expect(result.kind).toBe("done");
      const lines = b.lines.slice(from);
      expect(lines.filter((l) => l.includes(URL2))).toHaveLength(1);
      return { ctx, lines: lines.length };
    };
    const normal = await printed({});
    // The marker was persisted through the fence in THIS invocation.
    const after = (await b.store.getOperation(normal.ctx.op.id))!;
    expect(after.version).toBeGreaterThan(normal.ctx.op.version);
    for (const marker of [{ phase: "minting" }, { minted: true }]) {
      expect((await printed(marker)).lines).toBe(normal.lines + 1);
    }
  });
});

describe("every ssh child is recorded", () => {
  const box = {
    host: "h",
    user: "root",
    identityFile: "/tmp/k",
    knownHostsFile: "/tmp/kh",
  };

  test.each([
    [
      "two commands leave two started/outcome pairs",
      false,
      [
        "started:script",
        "succeeded:script",
        "started:script",
        "succeeded:script",
      ],
    ],
    // "failed" would be a claim that nothing happened on the box, and a killed
    // child has not earned it.
    [
      "a timeout is recorded as ambiguous, never as failed",
      true,
      ["started:script", "ambiguous:script"],
    ],
  ])("%s", async (_name, timesOut, expected) => {
    const exec = new FakeExec(() => {
      if (timesOut) throw new RemoteTimeoutError("killed");
      return OK;
    });
    const recorded: string[] = [];
    const ssh = new SshClient(box, exec, "yes", undefined, (phase, kind) => {
      recorded.push(`${phase}:${kind}`);
    });
    for (let i = 0; i < (timesOut ? 1 : 2); i++)
      await ssh.script("true\n").catch(() => undefined);
    expect(recorded).toEqual(expected);
  });

  test("a call whose recording fails is recorded as ambiguous, and reported unrecorded", async () => {
    const recorded: string[] = [];
    let firstSucceeded = true;
    const ssh = new SshClient(
      box,
      new FakeExec(() => OK),
      "yes",
      undefined,
      (phase, kind) => {
        if (phase === "succeeded" && firstSucceeded) {
          firstSucceeded = false;
          throw new Error("disk full");
        }
        recorded.push(`${phase}:${kind}`);
      },
    );
    let thrown: unknown;
    try {
      await ssh.script("true\n");
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(ObserverWriteFailed);
    expect(recorded).toEqual(["started:script", "ambiguous:script"]);
  });
});

// Task 3be8a01f part 6b: the provisioner gives a new box its mail relay key in
// the installer's first phase, in the same transaction as the certificate
// credential, staged root-only for install.sh's seed_mail_relay step.
describe("run_installer: the new box's mail relay key", () => {
  const sha = (k: string) => createHash("sha256").update(k).digest("hex");

  function relayExec(fail = false) {
    return new FakeExec((argv, stdin) => {
      if (fail && argv.includes(MAIL_RELAY_KEY_REMOTE_PATH))
        return { code: 9, stdout: `upload failed ${stdin ?? ""}`, stderr: "" };
      return OK;
    });
  }

  /** The key staged by one phase-"" run (the content of the 0600 upload). */
  function staged(exec: FakeExec): string[] {
    return exec.calls
      .filter((c) => c.argv.includes(MAIL_RELAY_KEY_REMOTE_PATH))
      .map((c) => {
        const i = c.argv.indexOf(MAIL_RELAY_KEY_REMOTE_PATH);
        expect(c.argv.slice(i - 7, i)).toEqual([
          "-m",
          "0600",
          "-o",
          "root",
          "-g",
          "root",
          "/dev/stdin",
        ]);
        expect(c.stdin?.endsWith("\n")).toBe(true);
        return (c.stdin ?? "").trimEnd();
      });
  }

  const activeKeys = (b: Bed) =>
    b.store.sqlAll<{ key_hash: string }>(
      "select key_hash from mail_relay_keys where instance_id = 'inst-1' and status = 'active'",
    );

  test("phase '' stages one key, root 0600, whose hash is the office's one active key; it is audited as run-installer", async () => {
    const exec = relayExec();
    const b = await bed(exec);
    const result = await runInstallerHandler(b.deps).run(await b.ctx({}));
    expect(result.kind).toBe("progress");
    const keys = staged(exec);
    expect(keys.length).toBe(1);
    expect(keys[0]).toMatch(/^imr_[A-Za-z0-9_-]{43}$/);
    expect(await activeKeys(b)).toEqual([{ key_hash: sha(keys[0]) }]);
    const made = (await b.store.auditEvents()).filter(
      (row) => row.action === "mail_relay.key_made",
    );
    expect(made.map((row) => [row.actor, row.instance_id])).toEqual([
      ["run-installer", "inst-1"],
    ]);
    // Never in evidence, an argv, the operator's lines or the audit.
    const key = keys[0].slice(4);
    expect(JSON.stringify(result)).not.toContain(key);
    expect(JSON.stringify(exec.calls.map((c) => c.argv))).not.toContain(key);
    expect(b.lines.join("\n")).not.toContain(key);
    expect(b.audits.join("\n")).not.toContain(key);
    expect(JSON.stringify(await b.store.auditEvents())).not.toContain(key);
  });

  test("a retry of phase '' stages a new key and leaves only it active", async () => {
    const exec = relayExec();
    const b = await bed(exec);
    await runInstallerHandler(b.deps).run(await b.ctx({}));
    await runInstallerHandler(b.deps).run(await b.ctx({}));
    const keys = staged(exec);
    expect(keys.length).toBe(2);
    expect(keys[1]).not.toBe(keys[0]);
    expect(await activeKeys(b)).toEqual([{ key_hash: sha(keys[1]) }]);
  });

  test("a failed upload of the key keeps the key out of the recorded failure and the audit", async () => {
    const exec = relayExec(true);
    const b = await bed(exec);
    const ctx = await b.ctx({});
    const captured: unknown[] = [];
    ctx.recordFailure = (v) => {
      captured.push(v);
    };
    let failure: unknown;
    try {
      await runInstallerHandler(b.deps).run(ctx);
    } catch (err) {
      failure = err;
    }
    expect(failure).toBeInstanceOf(Error);
    const keys = staged(exec);
    expect(keys.length).toBe(1);
    const key = keys[0].slice(4);
    expect(captured).toHaveLength(1);
    expect(JSON.stringify(captured)).not.toContain(key);
    expect(String((failure as Error).message)).not.toContain(key);
    expect(b.audits.join("\n")).not.toContain(key);
    expect(b.lines.join("\n")).not.toContain(key);
  });

  test("the certificate credential and the relay key are one transaction: a refused key insert keeps the box's credentials as they were", async () => {
    const exec = relayExec();
    const b = await bed(exec);
    await runInstallerHandler(b.deps).run(await b.ctx({}));
    const credentials = () =>
      b.store.sqlAll<{ id: string; status: string }>(
        "select id, status from certificate_credentials where instance_id = 'inst-1' order by id",
      );
    const before = await credentials();
    // The enabling condition: the first run made an active credential.
    expect(before.filter((r) => r.status === "active").length).toBe(1);
    const keysBefore = await activeKeys(b);
    const real = b.store.sqlRun.bind(b.store);
    b.store.sqlRun = async (sql, args) => {
      if (/insert into mail_relay_keys/i.test(sql))
        throw new Error("refused by the test");
      return real(sql, args);
    };
    let failure: unknown;
    try {
      await runInstallerHandler(b.deps).run(await b.ctx({}));
    } catch (err) {
      failure = err;
    } finally {
      b.store.sqlRun = real;
    }
    expect(failure).toBeInstanceOf(Error);
    expect(await credentials()).toEqual(before);
    expect(await activeKeys(b)).toEqual(keysBefore);
    // Nothing new reached the box.
    expect(staged(exec).length).toBe(1);
  });
});
