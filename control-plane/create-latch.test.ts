// The money path. Everything here is about one question: can a second paid
// create happen? The answer has to be no at every instruction boundary, so the
// tests are written as crash points and races rather than as happy paths.

import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { CreateCoordinator } from "./create-coordinator.ts";
import {
  CREATE_ARMED_PHASE,
  CreateLatch,
  CreatePermit,
  FenceLostError,
  LatchRefused,
  migrateLegacyIntents,
} from "./create-latch.ts";
import { IntentJournal } from "./intents.ts";
import { expectRejection } from "../server/test-support/expect-rejection.ts";
import { createInstanceHandler } from "./handlers.ts";
import { Reporter } from "./report.ts";
import { Store, type Fence } from "./store.ts";
import {
  openTestStore,
  openTestStoreOn,
  PG_TEST_HOOK_TIMEOUT_MS,
  releaseTestStores,
} from "./testing/pg.ts";
import { Ticker } from "./tick.ts";
import type {
  CreateOutcome,
  CreateRequest,
  FindResult,
  ProviderAdapter,
} from "./provider.ts";

const temps: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cp-latch-"));
  temps.push(dir);
  return dir;
}

afterEach(async () => {
  await releaseTestStores();
  for (const dir of temps.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, PG_TEST_HOOK_TIMEOUT_MS);

function fakeAdapter(
  overrides: Partial<ProviderAdapter> = {},
): ProviderAdapter & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async create(): Promise<CreateOutcome> {
      calls.push("create");
      return { outcome: "created", providerId: "999" };
    },
    async find(): Promise<FindResult | null> {
      calls.push("find");
      return null;
    },
    get: () => Promise.reject(new Error("not used")),
    reboot: () => Promise.reject(new Error("not used")),
    powerOff: () => Promise.reject(new Error("not used")),
    powerOn: () => Promise.reject(new Error("not used")),
    cancel: () => Promise.reject(new Error("not used")),
    ...overrides,
  };
}

interface Bed {
  store: Store;
  dir: string;
  instanceId: string;
  opId: string;
  fence: Fence;
}

async function bed(): Promise<Bed> {
  const dir = tempDir();
  const store = await openTestStore();
  await store.createInstance({
    id: "inst-1",
    run_id: null,
    name: "cp1.test.isomux.app",
    plan: "V153",
    region: "EU",
    service_state: "provisioning",
    goal: "live",
    access_window_expires_at: null,
  });
  const op = await store.enqueue({
    id: "op-create",
    instance_id: "inst-1",
    kind: "create_instance",
    inactivity_deadline_at: store.now() + 900_000,
    absolute_deadline_at: store.now() + 900_000,
  });
  const now = store.now();
  const leased = (await store.tryLease(
    op.id,
    op.version,
    "holder-a",
    now + 60_000,
    now,
  ))!;
  return {
    store,
    dir,
    instanceId: "inst-1",
    opId: op.id,
    fence: { id: op.id, version: leased.version, holder: "holder-a" },
  };
}

const REQ: CreateRequest = {
  intentId: "intent-1",
  plan: "V153",
  region: "EU",
  publicKeys: [
    {
      algorithm: "ssh-ed25519",
      blob: "AAAAC3NzaC1lZDI1NTE5AAAAIStubStubStubStubStubStubStubStubStubStub",
    },
  ],
};

describe("the latch", () => {
  test("the INSERT is the check: a second arm for the same intent is refused", async () => {
    const b = await bed();
    const latch = new CreateLatch(b.store);
    const first = await latch.armOnce(REQ, b.fence);
    expect(first.permit).toBeInstanceOf(CreatePermit);
    const next: Fence = {
      id: b.opId,
      version: first.armed.version,
      holder: "holder-a",
    };
    await expect(latch.armOnce(REQ, next)).rejects.toThrow(LatchRefused);
    expect(await b.store.listIntents()).toHaveLength(1);
  });

  test("a stale fence rolls the intent back, so nothing is latched and nothing was sent", async () => {
    const b = await bed();
    const stale: Fence = { ...b.fence, version: b.fence.version - 1 };
    await expect(new CreateLatch(b.store).armOnce(REQ, stale)).rejects.toThrow(
      FenceLostError,
    );
    // The rollback is the point: an intent latched against an operation we do
    // not hold would forbid a create that never reached the provider.
    expect(await b.store.getIntent("intent-1")).toBeNull();
    await new CreateLatch(b.store).armOnce(REQ, b.fence);
  });

  test("a refused latch insert leaves no quarantine state and a later tick re-arms", async () => {
    const b = await bed();
    const adapter = fakeAdapter();
    const originalSqlRun = b.store.sqlRun.bind(b.store);
    let insertAllowed = false;
    b.store.sqlRun = async (sql, args = []) => {
      if (!insertAllowed && sql.startsWith("insert into create_intents")) {
        throw Object.assign(new Error("permission denied for create_intents"), {
          code: "42501",
        });
      }
      await originalSqlRun(sql, args);
    };
    const ticker = new Ticker({
      store: b.store,
      handlers: [
        createInstanceHandler({
          exec: { run: () => Promise.reject(new Error("no ssh here")) },
          reporter: new Reporter({ out: () => {}, err: () => {} }),
          runsDir: b.dir,
          keysDir: b.dir,
          coordinator: new CreateCoordinator(
            adapter,
            new CreateLatch(b.store),
            b.store,
          ),
          createRequest: async () => REQ,
        }),
      ],
      holder: "permission-recovery",
    });
    await b.store.casOperation(b.fence, {
      lease_until: null,
      lease_holder: null,
    });

    await ticker.once();
    const refused = (await b.store.getOperation(b.opId))!;
    expect(refused.status).toBe("ambiguous");
    expect(await b.store.getIntent(REQ.intentId)).toBeNull();
    expect(JSON.parse(refused.evidence).phase).toBeUndefined();
    expect(adapter.calls).toEqual([]);

    insertAllowed = true;
    await b.store.sqlRun(
      "update operations set next_attempt_at=0, lease_until=null, lease_holder=null where id=$1",
      [b.opId],
    );
    await ticker.once();
    expect(adapter.calls).toContain("create");
    expect(adapter.calls).not.toContain("find");
  });

  test("two contenders on one pre-read: one winner row, one call, no partial loser", async () => {
    const b = await bed();
    // The second contender holds its OWN operation, so its fence is valid and
    // only the intent's primary key can refuse it. One fence shared by both
    // would let the operation's version check pick the winner instead.
    await b.store.createInstance({
      id: "inst-2",
      run_id: null,
      name: "cp2.test.isomux.app",
      plan: "V153",
      region: "EU",
      service_state: "provisioning",
      goal: "live",
      access_window_expires_at: null,
    });
    const op2 = await b.store.enqueue({
      id: "op-create-2",
      instance_id: "inst-2",
      kind: "create_instance",
      inactivity_deadline_at: b.store.now() + 900_000,
      absolute_deadline_at: b.store.now() + 900_000,
    });
    const leased2 = (await b.store.tryLease(
      op2.id,
      op2.version,
      "holder-b",
      b.store.now() + 60_000,
      b.store.now(),
    ))!;
    const fence2: Fence = {
      id: op2.id,
      version: leased2.version,
      holder: "holder-b",
    };
    const adapter = fakeAdapter();
    const latch = new CreateLatch(b.store);
    const coordinator = new CreateCoordinator(adapter, latch, b.store);
    // ONE pre-read shared by both contenders, no serialising read between them.
    const results = await Promise.allSettled([
      coordinator.armAndCreate(REQ, b.fence),
      coordinator.armAndCreate(REQ, fence2),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const lost = results.find((r) => r.status === "rejected");
    expect((lost as PromiseRejectedResult).reason).toBeInstanceOf(LatchRefused);
    expect(adapter.calls.filter((c) => c === "create")).toHaveLength(1);
    const intents = await b.store.listIntents();
    expect(intents).toHaveLength(1);
    expect(intents[0]?.state).toBe("created");
    // The loser left nothing behind: exactly one arming was ever audited.
    const arms = (await b.store.auditEvents()).filter(
      (e) => e.action === "arm_create",
    );
    expect(arms).toHaveLength(1);
  });
});

describe("the permit", () => {
  test("is single use", async () => {
    const b = await bed();
    const { permit } = await new CreateLatch(b.store).armOnce(REQ, b.fence);
    permit.consume();
    expect(() => permit.consume()).toThrow(LatchRefused);
  });

  test("cannot be minted from outside the latch", async () => {
    expect(() => CreatePermit.mint("intent-1", Symbol("forged"))).toThrow(
      /minted only by CreateLatch/,
    );
  });
});

/** A slice-1 journal record, as the old writer left it on disk. */
function legacyRecord(dir: string, intentId: string): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `${intentId}.json`),
    JSON.stringify({
      intentId,
      state: "intended",
      latchedAt: 1,
      plan: "V153",
      region: "EU",
    }),
    { mode: 0o600 },
  );
}

describe("the legacy journal can only veto", () => {
  test("a journal record forbids the create even with an empty database", async () => {
    const b = await bed();
    const journalDir = path.join(b.dir, "intents");
    legacyRecord(journalDir, "intent-1");
    const latch = new CreateLatch(b.store, new IntentJournal(journalDir));
    await expect(latch.armOnce(REQ, b.fence)).rejects.toThrow(LatchRefused);
    expect(await b.store.getIntent("intent-1")).toBeNull();
  });

  // A corrupt record and one the process cannot read (EACCES) both refuse:
  // an unreadable journal is not evidence that no call was made.
  test.each([["corrupt"], ["unreadable"]])(
    "a %s journal record throws rather than reading as absent",
    async (kind) => {
      const b = await bed();
      const journalDir = path.join(b.dir, "intents");
      fs.mkdirSync(journalDir, { recursive: true });
      const file = path.join(journalDir, "intent-1.json");
      if (kind === "corrupt") fs.writeFileSync(file, "{not json");
      else {
        legacyRecord(journalDir, "intent-1");
        fs.chmodSync(file, 0o000);
      }
      const latch = new CreateLatch(b.store, new IntentJournal(journalDir));
      try {
        await expectRejection(latch.armOnce(REQ, b.fence), /intent-1/);
      } finally {
        fs.chmodSync(file, 0o600);
      }
      expect(await b.store.getIntent("intent-1")).toBeNull();
      // The same latch arms an intent with no record: the refusal was this
      // record's, not the latch's.
      await latch.armOnce({ ...REQ, intentId: "intent-2" }, b.fence);
      expect((await b.store.getIntent("intent-2"))?.state).toBe("intended");
    },
  );
});

describe("legacy migration", () => {
  test("imports a readable record, and never deletes or rewrites it", async () => {
    const b = await bed();
    const dir = path.join(b.dir, "intents");
    legacyRecord(dir, "old-1");
    const before = fs.readFileSync(path.join(dir, "old-1.json"), "utf8");
    expect(await migrateLegacyIntents(b.store, dir)).toBe(1);
    expect((await b.store.getIntent("old-1"))?.state).toBe("intended");
    expect(fs.readFileSync(path.join(dir, "old-1.json"), "utf8")).toBe(before);
  });

  test("a corrupt record still forbids, using the id from the filename", async () => {
    const b = await bed();
    const dir = path.join(b.dir, "intents");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "old-2.json"), "garbage");
    await migrateLegacyIntents(b.store, dir);
    const row = await b.store.getIntent("old-2");
    expect(row?.state).toBe("ambiguous");
    expect(row?.reason).toBe("legacy journal record unreadable");
  });

  test("an unrecognised state imports as ambiguous rather than being trusted", async () => {
    const b = await bed();
    const dir = path.join(b.dir, "intents");
    fs.mkdirSync(dir, { recursive: true });
    // Valid JSON, meaningless state. A legacy file is bytes on disk, and the
    // column's type is a claim about our own writes, not about theirs.
    fs.writeFileSync(
      path.join(dir, "old-4.json"),
      JSON.stringify({ intentId: "old-4", state: "probably-fine", plan: 7 }),
    );
    await migrateLegacyIntents(b.store, dir);
    const row = await b.store.getIntent("old-4");
    expect(row?.state).toBe("ambiguous");
    expect(row?.reason).toMatch(/not recognised/);
    // And a non-string plan does not travel into the row either.
    expect(row?.plan).toBe("unknown");
  });

  test("a directory that cannot be enumerated refuses to open the store", async () => {
    const b = await bed();
    const dir = path.join(b.dir, "locked");
    fs.mkdirSync(dir, { recursive: true });
    fs.chmodSync(dir, 0o000);
    try {
      await expect(migrateLegacyIntents(b.store, dir)).rejects.toThrow(
        /cannot be read/,
      );
    } finally {
      fs.chmodSync(dir, 0o700);
    }
  });

  test("an absent directory is simply nothing to import", async () => {
    const b = await bed();
    expect(await migrateLegacyIntents(b.store, path.join(b.dir, "nope"))).toBe(
      0,
    );
  });
});

describe("the outcome transaction", () => {
  test("losing the fence after the call rolls EVERYTHING back", async () => {
    const b = await bed();
    const store = b.store;
    const adapter = fakeAdapter({
      async create(): Promise<CreateOutcome> {
        // While we are at the remote seam, another holder adopts the lease.
        const op = (await store.getOperation(b.opId))!;
        await store.tryLease(
          op.id,
          op.version,
          "holder-b",
          store.now() + 60_000,
          store.now() + 999_999,
        );
        return { outcome: "created", providerId: "777" };
      },
    });
    const coordinator = new CreateCoordinator(
      adapter,
      new CreateLatch(store),
      store,
    );
    const settling = coordinator.armAndCreate(REQ, b.fence, async () => {
      await store.createAsset({
        id: "asset-should-not-exist",
        instance_id: b.instanceId,
        provider: "contabo",
        provider_id: "777",
        intent_id: "intent-1",
        asset_state: "active",
        ipv4: null,
        service_ends_at: null,
        host_key_fingerprint: null,
        next_reconcile_at: 0,
      });
    });
    let thrown: unknown;
    try {
      await settling;
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(FenceLostError);

    // The intent stays at `intended` and the operation stays armed: the state
    // whose only legal next act is find. And the settle callback's asset write
    // is gone with the rest.
    expect((await store.getIntent("intent-1"))?.state).toBe("intended");
    expect(JSON.parse((await store.getOperation(b.opId))!.evidence).phase).toBe(
      CREATE_ARMED_PHASE,
    );
    expect(await store.getAsset("asset-should-not-exist")).toBeNull();
  });

  test("an intent may never be written back to `intended`", async () => {
    const b = await bed();
    await new CreateLatch(b.store).armOnce(REQ, b.fence);
    const row = (await b.store.getIntent("intent-1"))!;
    await expect(
      b.store.casIntent("intent-1", row.version, { state: "intended" }),
    ).rejects.toThrow(/never be returned/);
  });
});

describe("restart after a real crash", () => {
  test("a persisted armed row can never reach adapter.create again", async () => {
    const b = await bed();
    // The child opens its own store on the same connection string: a real
    // second process, which is what makes losing it evidence.
    const dbPath = b.store.url;
    // Hand the row over unleased: the child process is the holder in this
    // story, and it is the one whose death has to be survivable.
    await b.store.casOperation(b.fence, {
      lease_until: null,
      lease_holder: null,
    });
    await b.store.close();

    // A REAL child process arms the create and dies inside the provider call.
    const child = Bun.spawn(
      [
        "bun",
        path.join(import.meta.dir, "fixtures", "arm-and-hang.ts"),
        dbPath,
        b.opId,
        "intent-1",
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    const reader = child.stdout.getReader();
    const decoder = new TextDecoder();
    let seen = "";
    while (!seen.includes("ARMED")) {
      const { value, done } = await reader.read();
      if (done) break;
      seen += decoder.decode(value);
    }
    expect(seen).toContain("ARMED");
    child.kill(9);
    await child.exited;

    // Everything below comes from the file. Nothing carries the capability.
    // The clock runs ahead of the dead holder's one-second lease, so the
    // restarted ticker may adopt the row without waiting it out.
    const store = await openTestStoreOn(dbPath, () => Date.now() + 2_000);
    expect((await store.getIntent("intent-1"))?.state).toBe("intended");
    expect(JSON.parse((await store.getOperation(b.opId))!.evidence).phase).toBe(
      CREATE_ARMED_PHASE,
    );

    const adapter = fakeAdapter({
      create(): Promise<CreateOutcome> {
        adapter.calls.push("create");
        throw new Error("a restart reached create; the latch did not hold");
      },
    });
    const coordinator = new CreateCoordinator(
      adapter,
      new CreateLatch(store),
      store,
    );
    const ticker = new Ticker({
      store,
      handlers: [
        createInstanceHandler({
          exec: { run: () => Promise.reject(new Error("no ssh here")) },
          reporter: new Reporter({ out: () => {}, err: () => {} }),
          runsDir: b.dir,
          keysDir: b.dir,
          coordinator,
          createRequest: async () => REQ,
        }),
      ],
      holder: "restarted",
    });

    for (let i = 0; i < 4; i++) await ticker.once();

    expect(adapter.calls).not.toContain("create");
    expect(adapter.calls.filter((c) => c === "find").length).toBeGreaterThan(0);
    expect(await store.listIntents()).toHaveLength(1);
    expect((await store.getInstance(b.instanceId))?.service_state).toBe(
      "provisioning",
    );
  }, 20_000);
});

describe("the armed phase is defence in depth, and it is pinned", () => {
  test("evidence alone forces find-only, even with no intent row at all", async () => {
    const b = await bed();
    // The operation says it armed; the intent row is not there. That pairing is
    // reachable if a settle transaction rolled back after the call, and it must
    // read as "the paid call may have happened" rather than as "nothing
    // happened yet". The intent-state clause cannot help here, so this is what
    // holds the phase clause up.
    await b.store.casOperation(b.fence, {
      evidence: { phase: CREATE_ARMED_PHASE, intentId: "intent-1" },
    });
    expect(await b.store.getIntent("intent-1")).toBeNull();

    const adapter = fakeAdapter({
      create(): Promise<CreateOutcome> {
        adapter.calls.push("create");
        throw new Error("reached create with an armed operation");
      },
    });
    const ticker = new Ticker({
      store: b.store,
      handlers: [
        createInstanceHandler({
          exec: { run: () => Promise.reject(new Error("no ssh here")) },
          reporter: new Reporter({ out: () => {}, err: () => {} }),
          runsDir: b.dir,
          keysDir: b.dir,
          coordinator: new CreateCoordinator(
            adapter,
            new CreateLatch(b.store),
            b.store,
          ),
          createRequest: async () => REQ,
        }),
      ],
      holder: "restarted",
    });
    await b.store.casOperation(
      { ...b.fence, version: (await b.store.getOperation(b.opId))!.version },
      { lease_until: null, lease_holder: null },
    );
    await ticker.once();
    expect(adapter.calls).not.toContain("create");
    expect(adapter.calls).toContain("find");
  });
});

describe("adoption never certifies a box it cannot name", () => {
  async function adoptWith(
    b: Bed,
    found: { providerId: string; confidence: "exact" | "unproven" } | null,
    prepare?: (store: Store) => Promise<void> | void,
  ) {
    await b.store.casOperation(b.fence, {
      status: "ambiguous",
      evidence: { phase: "quarantine", intentId: "intent-1" },
      lease_until: null,
      lease_holder: null,
    });
    await prepare?.(b.store);
    const adapter = fakeAdapter({
      find: () => Promise.resolve(found),
    });
    const ticker = new Ticker({
      store: b.store,
      handlers: [
        createInstanceHandler({
          exec: { run: () => Promise.reject(new Error("no ssh here")) },
          reporter: new Reporter({ out: () => {}, err: () => {} }),
          runsDir: b.dir,
          keysDir: b.dir,
          coordinator: new CreateCoordinator(
            adapter,
            new CreateLatch(b.store),
            b.store,
          ),
          createRequest: async () => REQ,
        }),
      ],
      holder: "adopter",
    });
    await ticker.once();
    return (await b.store.getOperation(b.opId))!;
  }

  test("an exact match with no provider id does not advance the chain", async () => {
    const b = await bed();
    const op = await adoptWith(b, { providerId: "", confidence: "exact" });
    expect(op.status).toBe("ambiguous");
    expect((await b.store.getInstance(b.instanceId))?.attention_state).toBe(
      "needs_operator",
    );
  });

  test("a conflicting existing asset is never silently replaced", async () => {
    const b = await bed();
    const op = await adoptWith(
      b,
      { providerId: "999", confidence: "exact" },
      async (store) => {
        await store.createAsset({
          id: "asset-existing",
          instance_id: "inst-1",
          provider: "contabo",
          provider_id: "111",
          intent_id: null,
          asset_state: "active",
          ipv4: null,
          service_ends_at: null,
          host_key_fingerprint: null,
          next_reconcile_at: 0,
        });
      },
    );
    // Two boxes for one instance is the failure class the create path exists to
    // prevent: it raises a human rather than picking one.
    expect(op.status).toBe("ambiguous");
    expect((await b.store.assetForInstance("inst-1"))?.provider_id).toBe("111");
    expect(
      (await b.store.openReasons("inst-1")).map((r) => r.source_op_id),
    ).toEqual([b.opId]);
  });

  test("a held provider ID commits create evidence and persists attention", async () => {
    const b = await bed();
    await b.store.createInstance({
      id: "inst-held",
      run_id: null,
      name: "held.test.isomux.app",
      plan: "V153",
      region: "EU",
      service_state: "live",
      goal: "live",
      access_window_expires_at: null,
    });
    await b.store.createAsset({
      id: "asset-held",
      instance_id: "inst-held",
      provider: "contabo",
      provider_id: "999",
      intent_id: "older-intent",
      asset_state: "active",
      ipv4: null,
      service_ends_at: null,
      host_key_fingerprint: null,
      next_reconcile_at: 0,
    });
    const adapter = fakeAdapter();
    const ticker = new Ticker({
      store: b.store,
      handlers: [
        createInstanceHandler({
          exec: { run: () => Promise.reject(new Error("no ssh here")) },
          reporter: new Reporter({ out: () => {}, err: () => {} }),
          runsDir: b.dir,
          keysDir: b.dir,
          coordinator: new CreateCoordinator(
            adapter,
            new CreateLatch(b.store),
            b.store,
          ),
          createRequest: async () => REQ,
        }),
      ],
      holder: "creator",
    });

    await b.store.casOperation(b.fence, {
      lease_until: null,
      lease_holder: null,
    });
    await ticker.once();

    expect((await b.store.getIntent(REQ.intentId))?.state).toBe("created");
    expect((await b.store.getOperation(b.opId))?.status).toBe("ambiguous");
    expect(await b.store.assetForInstance(b.instanceId)).toBeNull();
    // The office that holds the provider id is the one a person must look at,
    // and the reason is the instance's own (no source operation), so it
    // persists past this operation.
    expect(
      (await b.store.openReasons("inst-held")).map((r) => r.source_op_id),
    ).toEqual([""]);
  });
});

describe("one call site", () => {
  test("adapter.create is called from exactly one file", async () => {
    const dir = import.meta.dir;
    const hits: string[] = [];
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith(".ts") || name.endsWith(".test.ts")) continue;
      const body = fs.readFileSync(path.join(dir, name), "utf8");
      // Specific to the adapter seam: an ordinary `.create(` elsewhere (a store
      // row, a key secret) is not the thing being bounded here.
      if (/\badapter\.create\(/.test(body)) hits.push(name);
    }
    expect(hits).toEqual(["create-coordinator.ts"]);
  });
});

describe("a rejected create raises its operator in the settle transaction", () => {
  // A rejection reason that every redaction step changes: the office name, an
  // email, a long token, and a length past the one-line cut. If the settle
  // and the tick's finish build the reason in two different ways, the
  // attention rows stop matching and the operator sees two rows.
  const OFFICE = "cp1.test.isomux.app";
  const EMAIL = "owner@example.com";
  const TOKEN = "Zk9" + "a1B2c3D4e5".repeat(5);
  const REJECTION =
    `order refused for ${OFFICE} (contact ${EMAIL}, ref ${TOKEN}) ` +
    "detail ".repeat(100);

  function rejectingTicker(
    b: Bed,
    adapter: ProviderAdapter,
    store: Store = b.store,
  ): Ticker {
    return new Ticker({
      store,
      handlers: [
        createInstanceHandler({
          exec: { run: () => Promise.reject(new Error("no ssh here")) },
          reporter: new Reporter({ out: () => {}, err: () => {} }),
          runsDir: b.dir,
          keysDir: b.dir,
          coordinator: new CreateCoordinator(
            adapter,
            new CreateLatch(store),
            store,
          ),
          createRequest: async () => REQ,
        }),
      ],
      holder: "creator",
    });
  }

  async function unlease(b: Bed): Promise<void> {
    await b.store.casOperation(b.fence, {
      lease_until: null,
      lease_holder: null,
    });
  }

  async function opReasons(b: Bed) {
    return (await b.store.openReasons(b.instanceId)).filter(
      (r) => r.source_op_id === b.opId,
    );
  }

  test("a crash after the settle and before the finish still leaves one critical row", async () => {
    const b = await bed();
    await unlease(b);
    let rejected = false;
    let finishCrashed = 0;
    const adapter = fakeAdapter({
      async create(): Promise<CreateOutcome> {
        rejected = true;
        return { outcome: "rejected", reason: REJECTION };
      },
    });
    // The tick's finish is the only write after the provider answers that
    // clears the lease. Fail it, as a crash or a lost lease between the two
    // transactions would: the settle has committed, the finish never does.
    const realCas = b.store.casOperation.bind(b.store);
    b.store.casOperation = (async (fence, patch) => {
      if (rejected && "lease_holder" in patch) {
        finishCrashed++;
        throw new Error("crash between settle and finish");
      }
      return realCas(fence, patch);
    }) as Store["casOperation"];

    await rejectingTicker(b, adapter).once();

    // The condition the test is about: the settle committed a terminal
    // operation, and the finish wrote nothing.
    expect(finishCrashed).toBe(1);
    const op = (await b.store.getOperation(b.opId))!;
    expect(op.status).toBe("failed");
    expect(op.lease_holder).toBe("creator");
    expect((await b.store.getIntent(REQ.intentId))?.state).toBe("rejected");

    const rows = await opReasons(b);
    expect(
      rows.map((r) => ({ cls: r.reason_class, severity: r.severity })),
    ).toEqual([{ cls: "operation_condition", severity: "critical" }]);
    for (const secret of [OFFICE, EMAIL, TOKEN]) {
      expect(rows[0].reason).not.toContain(secret);
    }
    expect((await b.store.getInstance(b.instanceId))?.attention_state).toBe(
      "needs_operator",
    );
  });

  test("with no crash, the settle and the finish leave exactly one row", async () => {
    const b = await bed();
    await unlease(b);
    const adapter = fakeAdapter({
      create: () =>
        Promise.resolve({ outcome: "rejected", reason: REJECTION } as const),
    });

    await rejectingTicker(b, adapter).once();

    // The finish committed: the lease is gone and the operation is terminal.
    const op = (await b.store.getOperation(b.opId))!;
    expect(op.status).toBe("failed");
    expect(op.lease_holder).toBeNull();
    expect(
      (await opReasons(b)).map((r) => ({
        cls: r.reason_class,
        severity: r.severity,
      })),
    ).toEqual([{ cls: "operation_condition", severity: "critical" }]);
  });

  test("a settle that loses its fence leaves no row and the op armed", async () => {
    const b = await bed();
    await unlease(b);
    const store = b.store;
    let stolen = false;
    const adapter = fakeAdapter({
      async create(): Promise<CreateOutcome> {
        // While we are at the remote seam, another holder adopts the lease.
        const op = (await store.getOperation(b.opId))!;
        stolen = !!(await store.tryLease(
          op.id,
          op.version,
          "holder-b",
          store.now() + 60_000,
          store.now() + 999_999,
        ));
        return { outcome: "rejected", reason: REJECTION };
      },
    });

    await rejectingTicker(b, adapter).once();

    expect(stolen).toBe(true);
    expect((await store.getIntent(REQ.intentId))?.state).toBe("intended");
    const op = (await store.getOperation(b.opId))!;
    expect(op.lease_holder).toBe("holder-b");
    expect(JSON.parse(op.evidence).phase).toBe(CREATE_ARMED_PHASE);
    expect(await opReasons(b)).toEqual([]);
  });
});
