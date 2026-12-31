// The model catalog the transport reads for the picker and for each turn (E4a).

import { afterEach, describe, expect, it } from "bun:test";
import { discoverOpenCodeModels, keptCatalog } from "./catalog.ts";
import { OpenCodeTransport } from "./transport.ts";
import { OPENCODE_EFFORT_CATALOG_UNAVAILABLE } from "./transport-failures.ts";
import {
  FAKE_CWD,
  fakeOpenCode,
  fakeSupervisor,
  fixtureTurn,
  modelRow,
} from "./fake-opencode-v2.ts";
import type { NormalizedEvent } from "../types.ts";
import { EFFORT_LEVELS } from "../../../shared/types.ts";
import { expectRejection } from "../../test-support/expect-rejection.ts";
import {
  cleanups,
  setup,
  kinds,
  until,
  closeTransports,
} from "./transport-fixture.ts";

afterEach(closeTransports);

describe("OpenCode 2 model catalog (E4a)", () => {
  const CANARY = "CATALOG_SECRET_CANARY";

  it("lists the enabled models with their limits, free flag and supported efforts", async () => {
    const fake = fakeOpenCode({
      models: () => [
        modelRow("gate", "gate-model", {
          name: "Gate model",
          settings: { apiKey: CANARY },
          variants: [
            { id: "low", settings: {} },
            { id: "high", settings: {} },
            { id: "none", settings: {} },
            { id: "thinking", settings: {} },
          ],
          limit: { context: 262_144, input: 200_000, output: 65_536 },
        }),
        modelRow("gate", "free", {
          cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
        }),
        modelRow("gate", "no-cost", { cost: [] }),
        modelRow("gate", "tiered", {
          cost: [
            { input: 0, output: 0, cache: { read: 0, write: 0 } },
            { input: 1, output: 2, cache: { read: 0, write: 0 } },
          ],
        }),
        modelRow("gate", "disabled", { enabled: false }),
        modelRow("gate", "deprecated", { status: "deprecated" }),
      ],
    });
    cleanups.push(fake.restore);
    const { supervisor } = fakeSupervisor();
    const models = await discoverOpenCodeModels(supervisor, FAKE_CWD);
    expect(
      fake.calls("GET", /^\/api\/model$/)[0].query.get("location[directory]"),
    ).toBe(FAKE_CWD);
    const byId = new Map(models.map((m) => [m.id, m]));
    expect([...byId.keys()].sort()).toEqual([
      "gate/free",
      "gate/gate-model",
      "gate/no-cost",
      "gate/tiered",
    ]);
    expect(byId.get("gate/gate-model")).toMatchObject({
      contextLimit: 262_144,
      inputLimit: 200_000,
      supportedEfforts: EFFORT_LEVELS.filter(({ level }) =>
        ["low", "high", "none"].includes(level),
      ).map(({ level }) => ({ level })),
    });
    expect(byId.get("gate/gate-model")!.label).toContain("Gate model");
    expect(byId.get("gate/free")?.isFree).toBe(true);
    expect(byId.get("gate/no-cost")?.isFree).toBeUndefined();
    expect(byId.get("gate/tiered")?.isFree).toBeUndefined();
    expect(JSON.stringify(models)).not.toContain(CANARY);
  });

  it("drops the house-provider prefix from the label and keeps providers apart", async () => {
    const fake = fakeOpenCode({
      models: () => [
        modelRow("opencode", "big-pickle", { name: "Big Pickle" }),
        modelRow("gate", "big-pickle", { name: "Big Pickle" }),
      ],
    });
    cleanups.push(fake.restore);
    const models = await discoverOpenCodeModels(
      fakeSupervisor().supervisor,
      FAKE_CWD,
    );
    const label = (id: string) => models.find((m) => m.id === id)?.label;
    expect(label("opencode/big-pickle")).toBe("Big Pickle");
    expect(label("gate/big-pickle")).toContain("Big Pickle");
    expect(label("gate/big-pickle")).not.toBe("Big Pickle");
  });

  // Task 8b6ffd30 (GitHub #80): OpenCode names a model by its provider's own
  // key, verbatim, and OpenRouter's keys hold a slash ("meta-llama/...") or
  // start with the provider's own name ("openrouter/auto", 2.2.5). The id
  // is "<providerID>/<model key>"; only the model key may hold "/" and "~".
  it("keeps a model key that holds a slash, verbatim, and drops path-like or malformed keys", async () => {
    const longKey = (length: number) => `${"a".repeat(length - 2)}/b`;
    const withoutModelId = (provider: string, key: string) => {
      const row = modelRow(provider, key);
      delete row.modelID;
      return row;
    };
    const fake = fakeOpenCode({
      models: () => [
        modelRow("openrouter", "meta-llama/llama-3.1-70b", {
          name: "Llama 3.1 70B",
        }),
        // A key that starts with its own provider id: no prefix strip.
        modelRow("openrouter", "openrouter/auto"),
        // The same through the id field, for a row without modelID.
        withoutModelId("openrouter", "openrouter/free"),
        // OpenRouter's alias keys.
        modelRow("openrouter", "~openai/gpt-sol-latest"),
        modelRow("gate", longKey(128)),
        // Dropped: over 128, an empty or path-like segment, a character
        // outside the set, and "/" or "~" in the provider id.
        modelRow("gate", longKey(129)),
        modelRow("gate", "/lead"),
        modelRow("gate", "trail/"),
        modelRow("gate", "double//slash"),
        modelRow("gate", "dot/./segment"),
        modelRow("gate", "dotdot/../segment"),
        modelRow("gate", ".."),
        modelRow("gate", "bad/sp ace"),
        modelRow("open/router", "model"),
        modelRow("~gate", "model"),
      ],
    });
    cleanups.push(fake.restore);
    const models = await discoverOpenCodeModels(
      fakeSupervisor().supervisor,
      FAKE_CWD,
    );
    expect(models.map((m) => m.id).sort()).toEqual(
      [
        "openrouter/meta-llama/llama-3.1-70b",
        "openrouter/openrouter/auto",
        "openrouter/openrouter/free",
        "openrouter/~openai/gpt-sol-latest",
        `gate/${longKey(128)}`,
      ].sort(),
    );
    const llama = models.find(
      (m) => m.id === "openrouter/meta-llama/llama-3.1-70b",
    )!.label;
    expect(llama).toContain("Llama 3.1 70B");
    expect(llama).toContain("openrouter");
  });

  // The picked id reaches OpenCode split at the FIRST slash, and the turn
  // finds the model's variants in the catalog under the same id.
  it("sends a slashed model key whole as the model id, with its catalog variant", async () => {
    const h = setup({
      fake: {
        models: () => [modelRow("openrouter", "openrouter/auto")],
        turns: [fixtureTurn("text-reasoning")],
      },
      transport: { model: "openrouter/openrouter/auto", effort: "high" },
    });
    const turn = await h.turn();
    expect(turn.end?.status).toBe("completed");
    expect(h.fake.calls("POST", /\/model$/).at(-1)?.body).toEqual({
      model: {
        providerID: "openrouter",
        id: "openrouter/auto",
        variant: "high",
      },
    });
    expect(kinds(turn.events, "system_text")).toEqual([]);
  });

  it("keeps no empty or failed load: the next caller loads again", async () => {
    let loads = 0;
    const fake = fakeOpenCode({
      models: () => {
        loads++;
        return loads === 1 ? [] : [modelRow("provider", "model")];
      },
    });
    cleanups.push(fake.restore);
    const lease = fakeSupervisor();
    // An empty list is a server whose catalog has not loaded yet.
    await expectRejection(
      discoverOpenCodeModels(lease.supervisor, FAKE_CWD),
      /./,
    );
    expect(
      (await discoverOpenCodeModels(lease.supervisor, FAKE_CWD)).map(
        (m) => m.id,
      ),
    ).toEqual(["provider/model"]);
    // The load that worked serves the next turn.
    await keptCatalog(
      lease.supervisor,
      await lease.supervisor.acquire(),
      FAKE_CWD,
    );
    expect(loads).toBe(2);
    expect(lease.releases()).toBe(2);
  });

  it("releases the discovery lease when the request fails", async () => {
    const fake = fakeOpenCode({ status: { catalog: 500 } });
    cleanups.push(fake.restore);
    const lease = fakeSupervisor();
    await expectRejection(
      discoverOpenCodeModels(lease.supervisor, FAKE_CWD),
      /./,
    );
    expect(lease.releases()).toBe(1);
  });

  it("loads one catalog per server and folder for the turns, and again for a listing and after a replacement", async () => {
    let serverKey = "server-1";
    const fake = fakeOpenCode({
      turns: [
        fixtureTurn("text-reasoning"),
        fixtureTurn("text-reasoning"),
        fixtureTurn("text-reasoning"),
        fixtureTurn("text-reasoning"),
      ],
    });
    cleanups.push(fake.restore);
    const lease = fakeSupervisor({ serverKey: () => serverKey });
    const send = async (cwd: string) => {
      const transport = new OpenCodeTransport({
        cwd,
        model: "provider/model",
        effort: "high",
        systemPrompt: "system",
        supervisor: lease.supervisor,
        sessionId: `ses_${cwd.replaceAll("/", "")}`,
      });
      cleanups.push(() => transport.close());
      const events: NormalizedEvent[] = [];
      await transport.send([{ type: "text", text: "go" }], (e) =>
        events.push(e),
      );
      await until(() => events.some((e) => e.kind === "turn_completed"));
    };
    const loads = () =>
      fake
        .calls("GET", /^\/api\/model$/)
        .map((r) => r.query.get("location[directory]"));
    await send("/a");
    await send("/a");
    expect(loads()).toEqual(["/a"]);
    await discoverOpenCodeModels(lease.supervisor, "/a");
    expect(loads()).toEqual(["/a", "/a"]);
    await send("/b");
    serverKey = "server-2";
    await send("/a");
    expect(loads()).toEqual(["/a", "/a", "/b", "/a"]);
  });

  it("runs a turn at the model's default effort with a notice when the catalog is empty, and loads again next turn", async () => {
    let failures = 1;
    const h = setup({
      fake: {
        turns: [fixtureTurn("text-reasoning"), fixtureTurn("text-reasoning")],
        models: () => (failures-- > 0 ? [] : [modelRow("provider", "model")]),
      },
    });
    const first = await h.turn();
    expect(first.end?.status).toBe("completed");
    expect(kinds(first.events, "system_text")).toEqual([
      { kind: "system_text", text: OPENCODE_EFFORT_CATALOG_UNAVAILABLE },
    ]);
    expect(h.fake.calls("POST", /\/model$/)[0].body).toEqual({
      model: { providerID: "provider", id: "model" },
    });
    const second = await h.turn();
    expect(kinds(second.events, "system_text")).toEqual([]);
    expect(h.fake.calls("POST", /\/model$/)[1].body).toEqual({
      model: { providerID: "provider", id: "model", variant: "high" },
    });
  });
});
