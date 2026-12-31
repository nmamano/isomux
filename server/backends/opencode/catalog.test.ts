// The OpenCode model list's provider origin (task ef863241), and the wait
// for a folder's plugins before the list is kept (task be6635ff).
//
// Seam: discoverOpenCodeModels and readProviderActivations over the fake
// OpenCode 2 server (fake-opencode-v2.ts). The live tier checks the real
// server's answer in adapter.live.test.ts.

import { afterEach, describe, expect, it } from "bun:test";
import {
  discoverOpenCodeModels,
  keptCatalog,
  OPENCODE_EVENT_STREAM_DEADLINE_MS,
  OPENCODE_LIST_POLL_MS,
  readProviderActivations,
} from "./catalog.ts";
import {
  builtinPluginRow,
  drivenClock,
  FAKE_CWD,
  fakeOpenCode,
  fakeSupervisor,
  modelRow,
  ourPluginRow,
  settleUntil,
  type FakeOptions,
} from "./fake-opencode-v2.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

// Task ef863241: the model list says, per model, whether its provider is set
// up in OpenCode config (GET /api/provider activation "enabled") or found by
// OpenCode itself from an env key or a sign-in ("auto"). Only a listing that
// asks for it reads the providers; the kept catalog stays as it is.
describe("OpenCode 2 model list: provider origin", () => {
  const CANARY = "PROVIDER_SECRET_CANARY";
  const PROVIDERS = [
    {
      id: "own",
      name: "Own",
      activation: "enabled",
      settings: { apiKey: CANARY },
    },
    {
      id: "openai",
      name: "OpenAI",
      activation: "auto",
      settings: { apiKey: CANARY },
    },
  ];
  const MODELS = () => [
    modelRow("own", "llama"),
    modelRow("openai", "gpt"),
    // A provider the provider list does not name.
    modelRow("stray", "model"),
  ];
  const origin = (models: { id: string; providerFromConfig?: boolean }[]) =>
    Object.fromEntries(
      models.map((m) => [
        m.id,
        Object.hasOwn(m, "providerFromConfig")
          ? m.providerFromConfig
          : "absent",
      ]),
    );
  const providerReads = (fake: ReturnType<typeof fakeOpenCode>) =>
    fake.calls("GET", /^\/api\/provider$/);

  it("marks each model by its provider's activation, and leaves the kept catalog as it was", async () => {
    const fake = fakeOpenCode({ models: MODELS, providers: () => PROVIDERS });
    cleanups.push(fake.restore);
    const lease = fakeSupervisor();
    const listed = await discoverOpenCodeModels(lease.supervisor, FAKE_CWD, {
      providerOrigin: true,
    });
    expect(origin(listed)).toEqual({
      "own/llama": true,
      "openai/gpt": false,
      "stray/model": "absent",
    });
    expect(providerReads(fake)).toHaveLength(1);
    expect(providerReads(fake)[0].query.get("location[directory]")).toBe(
      FAKE_CWD,
    );
    expect(JSON.stringify(listed)).not.toContain(CANARY);
    // The catalog that this listing kept, as a turn reads it: no field, and
    // no read.
    const plain = await keptCatalog(
      lease.supervisor,
      await lease.supervisor.acquire(),
      FAKE_CWD,
    );
    expect(origin(plain)).toEqual({
      "own/llama": "absent",
      "openai/gpt": "absent",
      "stray/model": "absent",
    });
    expect(providerReads(fake)).toHaveLength(1);
    expect(fake.calls("GET", /^\/api\/model$/)).toHaveLength(1);
    expect(lease.releases()).toBe(1);
  });

  const failures: [string, FakeOptions][] = [
    ["an HTTP 500", { status: { provider: 500 } }],
    [
      "a body that is not JSON",
      {
        override: (route) =>
          route === "provider" ? new Response("not json") : undefined,
      },
    ],
    [
      "a refused connection",
      {
        override: (route) => {
          if (route === "provider") throw new TypeError("Unable to connect.");
          return undefined;
        },
      },
    ],
  ];
  for (const [name, options] of failures)
    it(`lists the models without the field after ${name} from the provider read`, async () => {
      const fake = fakeOpenCode({ models: MODELS, ...options });
      cleanups.push(fake.restore);
      const lease = fakeSupervisor();
      const listed = await discoverOpenCodeModels(lease.supervisor, FAKE_CWD, {
        providerOrigin: true,
      });
      // The condition: the provider route was asked, exactly once.
      expect(providerReads(fake)).toHaveLength(1);
      expect(origin(listed)).toEqual({
        "own/llama": "absent",
        "openai/gpt": "absent",
        "stray/model": "absent",
      });
      expect(lease.releases()).toBe(1);
    });

  // A pending read's state, for the cases that drive the clock by hand.
  function watch(read: Promise<Map<string, string> | null>) {
    const state: {
      value: Map<string, string> | null | "pending" | "rejected";
    } = { value: "pending" };
    read.then(
      (value) => (state.value = value),
      () => (state.value = "rejected"),
    );
    return state;
  }

  // The catalog read for the same folder already waited out the plugins, so
  // a 503 here is not asked again: the listing does not wait for it.
  it("asks once on a 503 and gives null, with no pause on the clock", async () => {
    const fake = fakeOpenCode({ status: { provider: 503 } });
    cleanups.push(fake.restore);
    const lease = await fakeSupervisor().supervisor.acquire();
    const clock = drivenClock();
    const state = watch(
      readProviderActivations(lease, FAKE_CWD, undefined, clock.scheduler),
    );
    await settleUntil(() => state.value !== "pending");
    expect(state.value).toBeNull();
    expect(providerReads(fake)).toHaveLength(1);
  });

  it("gives up on a provider read that never answers at the event-stream deadline", async () => {
    const fake = fakeOpenCode({ hold: { provider: "always" } });
    cleanups.push(fake.restore);
    const lease = await fakeSupervisor().supervisor.acquire();
    const clock = drivenClock();
    const state = watch(
      readProviderActivations(lease, FAKE_CWD, undefined, clock.scheduler),
    );
    await settleUntil(() => providerReads(fake).length === 1);
    expect(providerReads(fake)).toHaveLength(1);
    clock.advance(OPENCODE_EVENT_STREAM_DEADLINE_MS - 1);
    await settleUntil(() => state.value !== "pending", 20);
    expect(state.value).toBe("pending");
    clock.advance(1);
    await settleUntil(() => state.value !== "pending");
    expect(state.value).toBeNull();
  });

  it("gives up on a held provider read when the caller's signal aborts", async () => {
    const fake = fakeOpenCode({ hold: { provider: "always" } });
    cleanups.push(fake.restore);
    const lease = await fakeSupervisor().supervisor.acquire();
    const clock = drivenClock();
    const controller = new AbortController();
    const state = watch(
      readProviderActivations(
        lease,
        FAKE_CWD,
        controller.signal,
        clock.scheduler,
      ),
    );
    await settleUntil(() => providerReads(fake).length === 1);
    expect(providerReads(fake)).toHaveLength(1);
    controller.abort();
    await settleUntil(() => state.value !== "pending");
    expect(state.value).toBeNull();
  });
});

// Task be6635ff: 2.4.4 no longer waits for a folder's plugins before it
// answers GET /api/model (upstream #63814). Just after a start it lists no
// model, then the models of the plugins that loaded first (the built-in
// free ones), and the full list only once the folder's plugin activation
// ends. GET /api/plugin lists no row until that moment (core/src/plugin.ts:
// the inventory is set at the end of the activation). The catalog is kept
// per server, so a list read before that moment would stay short.
describe("OpenCode 2 model list: the folder's plugins", () => {
  const FREE = () => [
    modelRow("opencode", "free-a"),
    modelRow("opencode", "free-b"),
  ];
  const FULL = () => [...FREE(), modelRow("own", "llama")];
  const ids = (rows: { id: string }[]) => rows.map((row) => row.id).sort();
  const FULL_IDS = ids(
    FULL().map((row) => ({ id: `${row.providerID}/${row.modelID}` })),
  );
  // The rows of an activation that has ended: built-in plugins, ours, and
  // a folder plugin whose setup threw (2.4.4 lists it "failed", and the
  // activation still ends).
  const PUBLISHED = () => [
    builtinPluginRow("opencode.agent"),
    ourPluginRow(),
    {
      id: "folder-broken",
      source: {
        type: "local",
        path: `${FAKE_CWD}/.opencode/plugins/broken.js`,
      },
      features: { server: true },
      state: { status: "failed", error: { message: "setup threw" } },
    },
  ];

  type State = { value: { id: string }[] | "pending" | Error };
  function watch(load: Promise<{ id: string }[]>): State {
    const state: State = { value: "pending" };
    load.then(
      (value) => (state.value = value),
      (error: unknown) =>
        (state.value =
          error instanceof Error ? error : new Error(String(error))),
    );
    return state;
  }

  // A server whose answers follow the driven time: no model in the first
  // 300 ms, the free models before `activatedAt`, `models` after it, and
  // no plugin row before it.
  function server(activatedAt: number, models = FULL) {
    let now = 0;
    const fake = fakeOpenCode({
      models: () =>
        now < Math.min(300, activatedAt)
          ? []
          : now < activatedAt
            ? FREE()
            : models(),
      plugins: () => (now < activatedAt ? [] : PUBLISHED()),
    });
    cleanups.push(fake.restore);
    const clock = drivenClock();
    const reads = () => fake.calls("GET", /^\/api\/(model|plugin)$/).length;
    const modelReads = () => fake.calls("GET", /^\/api\/model$/).length;
    // Steps the clock one poll at a time, and lets each step's request
    // land, until the load settles or the time reaches `until`.
    async function drive(state: State, until: number) {
      await settleUntil(() => reads() > 0 || state.value !== "pending");
      while (state.value === "pending" && now < until) {
        const before = reads();
        now += OPENCODE_LIST_POLL_MS;
        clock.advance(OPENCODE_LIST_POLL_MS);
        await settleUntil(() => reads() > before || state.value !== "pending");
      }
    }
    return {
      fake,
      clock,
      modelReads,
      drive,
      pluginReads: () => fake.calls("GET", /^\/api\/plugin$/).length,
    };
  }

  it("keeps the full list, not the part OpenCode lists before the folder's plugins are active", async () => {
    const at = server(1_000);
    const { supervisor } = fakeSupervisor();
    const lease = await supervisor.acquire();
    const state = watch(
      keptCatalog(supervisor, lease, FAKE_CWD, at.clock.scheduler),
    );
    await at.drive(state, 10_000);
    expect(state.value).not.toBeInstanceOf(Error);
    expect(state.value).not.toBe("pending");
    // MUTANT: no wait for the plugin rows (the free models are kept).
    expect(ids(state.value as { id: string }[])).toEqual(FULL_IDS);
    // The condition: the load began before the activation ended (the first
    // plugin read listed no row).
    expect(at.pluginReads()).toBeGreaterThan(1);
    // The kept catalog answers the next caller with no new read.
    const reads = at.modelReads();
    const again = await keptCatalog(supervisor, lease, FAKE_CWD);
    expect(ids(again)).toEqual(FULL_IDS);
    expect(at.modelReads()).toBe(reads);
  });

  // The cap is the wait a turn gives the catalog.
  async function capped(activatedAt: number, models = FULL) {
    const at = server(activatedAt, models);
    const { supervisor } = fakeSupervisor();
    const lease = await supervisor.acquire();
    const state = watch(
      keptCatalog(supervisor, lease, FAKE_CWD, at.clock.scheduler),
    );
    await at.drive(
      state,
      OPENCODE_EVENT_STREAM_DEADLINE_MS - OPENCODE_LIST_POLL_MS,
    );
    const beforeCap = state.value;
    await at.drive(
      state,
      OPENCODE_EVENT_STREAM_DEADLINE_MS + OPENCODE_LIST_POLL_MS,
    );
    return { at, supervisor, lease, beforeCap, state };
  }

  it("fails at the cap when the folder's plugins never finish, and a later load tries again", async () => {
    const { at, supervisor, lease, beforeCap, state } = await capped(
      Number.POSITIVE_INFINITY,
    );
    expect(beforeCap).toBe("pending");
    expect(state.value).toBeInstanceOf(Error);
    // MUTANT: the short list is read and kept before the plugins finish.
    expect(at.modelReads()).toBe(0);
    // The failed load frees its slot: a load after the activation ends
    // gets the full list.
    const later = server(0);
    const listed = await keptCatalog(supervisor, lease, FAKE_CWD);
    expect(ids(listed)).toEqual(FULL_IDS);
    expect(later.modelReads()).toBeGreaterThan(0);
  });

  // The log must tell a folder whose plugins never finish from a server
  // that lists no model. Once the activation ended, 2.4.4's list is final
  // (core/src/plugin.ts), so an empty one fails at once and is not kept
  // (transport-catalog.test.ts: "keeps no empty or failed load"): a turn does not
  // wait the whole cap for a list that will stay empty.
  it("names the cause: plugins that never finish, or an empty list after they did", async () => {
    const plugins = await capped(Number.POSITIVE_INFINITY);
    const empty = await capped(0, () => []);
    expect(plugins.state.value).toBeInstanceOf(Error);
    // MUTANT: an empty list is asked again until the cap.
    expect(empty.beforeCap).toBeInstanceOf(Error);
    expect(empty.at.modelReads()).toBe(1);
    expect((plugins.state.value as Error).message).not.toBe(
      (empty.state.value as Error).message,
    );
  });
});
