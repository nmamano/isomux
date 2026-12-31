// How the transport words a failed provider turn (T10): the provider's refusal,
// the sign-in, and a model that is gone or not served. Usage limits:
// transport-usage-limit.test.ts. A lost server: transport-deadlines.test.ts.

import { afterEach, describe, expect, it } from "bun:test";
import {
  OPENCODE_AUTH_FAILURE,
  openCodeModelGoneFailure,
  openCodeModelUnavailableFailure,
} from "./transport-failures.ts";
import { discoverOpenCodeModels } from "./catalog.ts";
import {
  drivenClock,
  FAKE_CWD,
  fixtureTurn,
  modelRow,
  settleUntil,
  type FakeTurn,
} from "./fake-opencode-v2.ts";
import { providerRefusal } from "../provider-text.ts";
import {
  editedTurn,
  failingTurn,
  terminalIndex,
} from "../../test-support/opencode-turn-edits.ts";
import { setup, english, closeTransports } from "./transport-fixture.ts";

afterEach(closeTransports);

describe("OpenCode 2 failures (T10)", () => {
  it("quotes the provider's refusal for a 4xx other than 401", async () => {
    const h = setup({
      fake: { turns: [fixtureTurn("probe-invalid-request-400")] },
    });
    const { end } = await h.turn();
    expect(end?.status).toBe("failed");
    expect(english(end!.error!)).toContain(
      english(providerRefusal("provider", "probe bad request 500 tokens")),
    );
  });

  it("words the last failed step's error when the turn's end carries none", async () => {
    const h = setup({
      fake: {
        turns: [
          editedTurn("text-reasoning", (frames) => {
            const end = frames[terminalIndex(frames)];
            const { sessionID } = end.data;
            return [
              ...frames.slice(0, terminalIndex(frames)),
              {
                ...end,
                type: "session.step.failed",
                data: {
                  sessionID,
                  assistantMessageID: "msg_failed_step",
                  error: {
                    type: "provider.error",
                    message: "provider says no",
                    status: 422,
                  },
                },
              },
              { ...end, type: "session.execution.failed", data: { sessionID } },
            ];
          }),
        ],
      },
    });
    const { end } = await h.turn();
    expect(end?.status).toBe("failed");
    // MUTANT: only the end's own error counts, and the words are lost.
    expect(english(end!.error!)).toContain("provider says no");
  });

  it("never reads the provider's response body", async () => {
    const sunk: string[] = [];
    const h = setup({
      fake: {
        turns: [
          failingTurn({
            type: "provider.error",
            message: "provider says no",
            status: 422,
            response: { body: "BODY_SECRET_CANARY" },
          }),
        ],
      },
      transport: { safeErrorSink: (error) => sunk.push(JSON.stringify(error)) },
    });
    const { events, end } = await h.turn();
    // The enabling condition: the failure reached the chat and the sink.
    expect(end?.status).toBe("failed");
    expect(english(end!.error!)).toContain("provider says no");
    expect(sunk.length).toBeGreaterThan(0);
    expect(JSON.stringify(events)).not.toContain("BODY_SECRET_CANARY");
    expect(sunk.join("")).not.toContain("BODY_SECRET_CANARY");
  });

  it("keeps the model line for a 403 with no provider words, and offers the picker", async () => {
    const h = setup({
      // 2.1.4 sends a 403 as provider.auth: its classifier puts 401 and 403
      // together (2026-10-25).
      fake: { turns: [failingTurn({ type: "provider.auth", status: 403 })] },
    });
    const { end } = await h.turn();
    expect(end).toEqual({
      kind: "turn_completed",
      status: "failed",
      error: openCodeModelUnavailableFailure("provider/model"),
      pickModel: true,
      modelUnavailable: true,
    });
  });

  // @opencode/cli 2.2.5 lists a provider set up in config as "enabled" and
  // one found from an env key or a sign-in as "auto" (probe 2026-11-24,
  // task 8a55cf89). Both are connected: a model they lack is gone.
  for (const activation of ["enabled", "auto"]) {
    it(`names a model OpenCode cannot route as gone when its provider is ${activation}`, async () => {
      const h = setup({
        fake: {
          providers: () => [{ id: "provider", activation }],
          turns: [
            failingTurn({
              type: "provider.no-route",
              message: "Model unavailable: provider/model",
            }),
          ],
        },
      });
      const { end } = await h.turn();
      expect(end).toMatchObject({
        status: "failed",
        pickModel: true,
        goneModel: "provider/model",
        modelUnavailable: true,
      });
      expect(english(end!.error!)).toContain(
        english(openCodeModelGoneFailure("provider/model")),
      );
    });
  }

  // No row for the provider, or a row whose activation is not a connected
  // one ("disabled" is in 2.2.5's schema; an unknown value may come later).
  for (const [label, rows] of [
    ["has no row", [{ id: "other", activation: "enabled" }]],
    ["is disabled", [{ id: "provider", activation: "disabled" }]],
    ["has an unknown activation", [{ id: "provider", activation: "pending" }]],
  ] as const) {
    it(`offers the picker, not a gone model, when the provider ${label}`, async () => {
      const h = setup({
        fake: {
          providers: () => [...rows],
          turns: [
            failingTurn({
              type: "provider.no-route",
              message: "Model unavailable: provider/model",
            }),
          ],
        },
      });
      const { end } = await h.turn();
      expect(end).toMatchObject({ status: "failed", pickModel: true });
      expect(end?.goneModel).toBeUndefined();
      // Another model of a provider that is not connected fixes nothing.
      expect(end?.modelUnavailable).toBeUndefined();
    });
  }

  // Task 0387b8de: the provider refuses one free model that its catalog
  // still lists. Another model of the same provider can serve the turn; a
  // free usage limit is per server and refuses every model alike.
  describe("a model the provider will not serve now", () => {
    const refused = (type: string, status: number, message: string) =>
      setup({
        fake: { turns: [failingTurn({ type, status, message })] },
        transport: { model: "opencode/withdrawn-free" },
      });

    it("marks the provider's 'Model is unavailable' refusal, offers the picker, and still quotes it", async () => {
      // The words @opencode/cli 2.1.4 sent for nemotron-3-ultra-free
      // (2026-10-26), in another case too. Another model of the provider
      // serves the turn, so a member who chose this model gets the picker
      // (GitHub #100); the model is still listed, so it is not marked gone.
      for (const message of [
        "Upstream request failed: Model is unavailable.",
        "model is UNAVAILABLE",
      ]) {
        const { end } = await refused(
          "provider.invalid-request",
          400,
          message,
        ).turn();
        expect({
          message,
          status: end?.status,
          flag: end?.modelUnavailable,
          pickModel: end?.pickModel,
          goneModel: end?.goneModel,
        }).toEqual({
          message,
          status: "failed",
          flag: true,
          pickModel: true,
          goneModel: undefined,
        });
        expect(english(end!.error!)).toContain(
          english(providerRefusal("opencode", message)),
        );
      }
    });

    it("does not mark a free usage limit or another refusal", async () => {
      for (const [type, status, message] of [
        ["provider.free-limit", 429, "Free usage limit reached"],
        ["provider.invalid-request", 400, "probe bad request 500 tokens"],
        ["provider.rate-limit", 429, "Too many requests"],
      ] as const) {
        const { end } = await refused(type, status, message).turn();
        expect({
          type,
          status: end?.status,
          flag: end?.modelUnavailable,
          pickModel: end?.pickModel,
        }).toEqual({
          type,
          status: "failed",
          flag: undefined,
          pickModel: undefined,
        });
      }
    });
  });

  it("waits for a provider list that is still empty instead of reading it as a provider that is not connected (R4)", async () => {
    let reads = 0;
    const h = setup({
      fake: {
        // 2.1.4 lists no provider for its first seconds.
        providers: () =>
          ++reads === 1 ? [] : [{ id: "provider", activation: "enabled" }],
        turns: [
          failingTurn({
            type: "provider.no-route",
            message: "Model unavailable: provider/model",
          }),
        ],
      },
    });
    const { end } = await h.turn();
    // MUTANT: the empty list read as "not connected" offers the picker
    // without the gone model.
    expect(end).toMatchObject({
      status: "failed",
      pickModel: true,
      goneModel: "provider/model",
    });
    expect(reads).toBe(2);
  });

  // Tasks 462b9891 and 54416fed (GitHub #130, PR #136). OpenCode's own
  // providers can hide their paid models: from a server without
  // OPENCODE_API_KEY (measured on 2.6.6), and, as PR #136 reports, with a key
  // that has no balance or plan left. An unlisted model is then a hidden paid
  // one, or a free one that OpenCode removed, and nothing in OpenCode's
  // answers tells which. With a key the list can change while the server runs
  // (measured on 2.6.6 with a fake Console), so each row gives the list of the
  // server's start and the list after the failed prompt.
  describe("a model that OpenCode's own provider cannot route", () => {
    const free = (provider: string, id: string) =>
      modelRow(provider, id, {
        cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
      });
    const WANTED = "opencode/wanted";
    const wanted = modelRow("opencode", "wanted");
    const wantedFree = free("opencode", "wanted");
    const zenFree = free("opencode", "free-model");
    const zenPaid = modelRow("opencode", "paid-model");
    const goPaid = modelRow("opencode-go", "paid-model");
    const KEY = ["OPENCODE_API_KEY"];

    interface Case {
      name: string;
      model?: string;
      // The list of the server's start, and the list from then on when it
      // changed. An empty list is a load that fails.
      start: unknown[];
      now?: unknown[];
      launchVariables?: string[];
    }

    async function noRoute({ start, now, launchVariables, ...at }: Case) {
      const model = at.model ?? WANTED;
      const provider = model.split("/")[0];
      let reads = 0;
      const h = setup({
        fake: {
          models: () => (reads++ === 0 ? start : (now ?? start)),
          providers: () => [{ id: provider, activation: "enabled" }],
          turns: [
            failingTurn({
              type: "provider.no-route",
              message: `Model unavailable: ${model}`,
            }),
          ],
        },
        lease: { launchVariables: launchVariables ?? [] },
        transport: { model },
      });
      const { events, end } = await h.turn();
      const error = english(end!.error!);
      expect(end).toMatchObject({
        status: "failed",
        pickModel: true,
        modelUnavailable: true,
      });
      expect(error).toContain(`\`${model}\``);
      // A sign-in end would stop a seeded agent's move to a free model.
      expect(events.filter((e) => e.kind === "auth_needed")).toHaveLength(0);
      return {
        gone: end!.goneModel,
        unlisted: end!.unlistedModel,
        // What other agents of the member can share (task 454d4d15).
        outage: end!.outage,
        saysGone: error === openCodeModelGoneFailure(model),
        namesKey: error.includes("OPENCODE_API_KEY"),
        // Only a member who has a key goes to OpenCode's site, where its
        // balance and plan are.
        namesSite: error.includes("opencode.ai"),
        // The stops before the turn's end (task b353f52a): a key whose list
        // hides the paid models may have no balance or plan, and only that
        // starts the office fallback.
        stops: events
          .slice(0, events.indexOf(end!))
          .flatMap((e) =>
            e.kind === "usage_limit_stop"
              ? [e.keyCannotPay ?? "a usage limit"]
              : [],
          ),
      };
    }

    const goneEnd = (model: string) => ({
      gone: model,
      unlisted: undefined,
      outage: { reason: "model_gone" as const },
      saysGone: true,
      namesKey: false,
      namesSite: false,
      stops: [],
    });
    const unlistedEnd = (model: string) => ({
      gone: undefined,
      unlisted: model,
      saysGone: false,
    });

    const goneCases: Case[] = [
      {
        name: "another paid model of its provider is still listed",
        start: [zenFree, zenPaid, wanted],
        now: [zenFree, zenPaid],
        launchVariables: KEY,
      },
      {
        // A sign-in or a key in opencode.json, which the env does not show.
        name: "a server without the variable lists a paid model of its provider",
        start: [zenFree, zenPaid],
      },
      {
        name: "it was free at the server's start",
        start: [zenFree, wantedFree],
        now: [zenFree],
        launchVariables: KEY,
      },
      {
        name: "it is free and still listed",
        start: [zenFree, wantedFree],
      },
      {
        name: "it is free and only the current list has it",
        start: [zenFree],
        now: [zenFree, wantedFree],
        launchVariables: KEY,
      },
      {
        name: "the key does not serve its provider",
        model: "gate/wanted",
        start: [free("gate", "free-model")],
      },
    ];
    for (const row of goneCases)
      it(`calls the model gone when ${row.name}`, async () => {
        expect(await noRoute(row)).toEqual(goneEnd(row.model ?? WANTED));
      });

    // The free models of a list that loaded. Not those of OpenCode Go, which
    // needs its subscription for them too.
    const keyOutage = (reason: "key_missing" | "key_cannot_pay") => ({
      reason,
      freeModels: ["opencode/free-model"],
    });

    const withoutKeyCases: (Case & { shares: boolean })[] = [
      {
        name: "the list has only free models",
        start: [zenFree, free("opencode-go", "free-model")],
        shares: true,
      },
      // The list says nothing, so it cannot say that the model is gone, nor
      // which other models need the key.
      { name: "the list does not load", start: [], shares: false },
    ];
    for (const row of withoutKeyCases)
      it(`names the missing key, with no gone model, when ${row.name}`, async () => {
        expect(await noRoute(row)).toEqual({
          ...unlistedEnd(WANTED),
          outage: row.shares ? keyOutage("key_missing") : undefined,
          namesKey: true,
          namesSite: false,
          stops: [],
        });
      });

    // The list hides the paid models of one provider: the other one can still
    // have its own.
    const withKeyCases: Case[] = [
      {
        name: "the paid models went while the server ran",
        start: [zenFree, zenPaid, wanted],
        now: [zenFree],
      },
      { name: "the server started without them", start: [zenFree] },
      {
        name: "OpenCode Go still lists its own",
        start: [zenFree, goPaid],
      },
      {
        name: "OpenCode Go lists none and Zen does",
        model: "opencode-go/wanted",
        start: [zenFree, zenPaid],
      },
    ];
    for (const row of withKeyCases)
      it(`sends the member to check the key, with no gone model, when ${row.name}`, async () => {
        expect(await noRoute({ ...row, launchVariables: KEY })).toEqual({
          ...unlistedEnd(row.model ?? WANTED),
          outage: keyOutage("key_cannot_pay"),
          namesKey: true,
          namesSite: true,
          stops: ["hidden"],
        });
      });

    const unknownCases: Case[] = [
      {
        name: "the current list does not load",
        start: [zenFree, zenPaid, wanted],
        now: [],
        launchVariables: KEY,
      },
      {
        name: "the current list has no model of OpenCode's own providers",
        start: [zenFree, zenPaid, wanted],
        now: [modelRow("gate", "paid-model")],
        launchVariables: KEY,
      },
      {
        name: "the current list has the model as a paid one",
        start: [zenFree],
        now: [zenFree, zenPaid, wanted],
        launchVariables: KEY,
      },
      {
        // Paid models at the start show a sign-in to OpenCode.
        name: "the paid models went on a server without the variable",
        start: [zenFree, zenPaid, wanted],
        now: [zenFree],
      },
    ];
    for (const row of unknownCases)
      it(`blames neither the key nor OpenCode's list when ${row.name}`, async () => {
        expect(await noRoute(row)).toEqual({
          ...unlistedEnd(WANTED),
          outage: undefined,
          namesKey: false,
          namesSite: false,
          stops: [],
        });
      });
  });

  // Task 5b1032b7: the picker and the daily check replace the kept list, and
  // the failure still goes by what the server had before.
  describe("a free model that a newer list no longer has", () => {
    const zen = (id: string) =>
      modelRow("opencode", id, {
        cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
      });
    async function failAfterRefresh(
      error: Parameters<typeof failingTurn>[0],
      launchVariables: string[],
    ) {
      let rows = [zen("wanted"), zen("free-model")];
      const h = setup({
        fake: {
          models: () => rows,
          providers: () => [{ id: "opencode", activation: "enabled" }],
          turns: [failingTurn(error)],
        },
        lease: { launchVariables },
        transport: { model: "opencode/wanted" },
      });
      const { supervisor } = h.lease;
      await discoverOpenCodeModels(supervisor, FAKE_CWD);
      rows = [zen("free-model")];
      const clock = drivenClock();
      let listed: string[] | undefined;
      void discoverOpenCodeModels(supervisor, FAKE_CWD, {
        currentOnly: true,
        scheduler: clock.scheduler,
      }).then((models) => (listed = models.map((model) => model.id)));
      for (let step = 0; step < 60 && !listed; step++) {
        await settleUntil(() => listed !== undefined, 8);
        clock.advance(250);
      }
      // The condition: the kept list has lost the model.
      expect(listed).toEqual(["opencode/free-model"]);
      return h.turn();
    }

    for (const launchVariables of [["OPENCODE_API_KEY"], []])
      it(`is gone, ${launchVariables.length ? "with" : "without"} a key`, async () => {
        const { end } = await failAfterRefresh(
          { type: "provider.no-route", message: "Model unavailable" },
          launchVariables,
        );
        expect(end).toMatchObject({
          status: "failed",
          goneModel: "opencode/wanted",
          outage: { reason: "model_gone" },
        });
      });

    it("needs no key", async () => {
      const { events, end } = await failAfterRefresh(
        { type: "provider.auth", status: 401, message: "Refused canary." },
        [],
      );
      expect(end?.status).toBe("failed");
      expect(events.filter((e) => e.kind === "auth_needed")).toHaveLength(0);
      expect(english(end!.error!)).toContain("Refused canary.");
    });
  });

  // Task 10a09ec8: the sign-in line and its OPENCODE_API_KEY guidance only
  // when that key would fix the failure: a model of OpenCode's own providers
  // that is not free, on a server started without the key.
  describe("sign-in failures", () => {
    const models = () => [
      modelRow("opencode", "free-model", {
        cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
      }),
      modelRow("opencode", "paid-model"),
      modelRow("opencode-go", "go-model"),
      modelRow("anthropic", "claude"),
    ];
    const invalidKey = "Invalid API key for this request.";
    const auth = (message?: string) =>
      failingTurn({
        type: "provider.auth",
        status: 401,
        ...(message ? { message } : {}),
      });

    async function fail(
      turn: FakeTurn,
      model: string,
      launchVariables: string[] = [],
    ) {
      const h = setup({
        fake: { models, turns: [turn] },
        lease: { launchVariables },
        transport: { model },
      });
      const { events, end } = await h.turn();
      expect(end?.status).toBe("failed");
      return {
        end: end!,
        error: english(end!.error!),
        signIns: events.filter((e) => e.kind === "auth_needed").length,
        signalFirst: events.at(-2)?.kind === "auth_needed",
      };
    }

    it("asks for the key for a paid or unlisted model of OpenCode's providers on a server without it", async () => {
      for (const model of [
        "opencode/paid-model",
        "opencode/unlisted-model",
        "opencode-go/go-model",
      ]) {
        const result = await fail(auth(invalidKey), model);
        expect(result.signIns).toBe(1);
        expect(result.signalFirst).toBe(true);
        expect(result.error).toContain(OPENCODE_AUTH_FAILURE);
        expect(result.error).toContain(invalidKey);
        expect(result.end.pickModel).toBeUndefined();
        expect(result.end.outage).toEqual({
          reason: "key_missing",
          freeModels: ["opencode/free-model"],
        });
      }
    });

    it("shows a free model's or another provider's refusal as the provider's, not as missing sign-in", async () => {
      for (const model of ["opencode/free-model", "anthropic/claude"]) {
        const result = await fail(auth(invalidKey), model);
        expect(result.signIns).toBe(0);
        expect(result.error).not.toContain(OPENCODE_AUTH_FAILURE);
        expect(result.error).toContain(
          english(providerRefusal(model.split("/")[0], invalidKey)),
        );
        expect(result.end.outage).toBeUndefined();
      }
    });

    it("shows the provider's words when the server has the key", async () => {
      const result = await fail(auth(invalidKey), "opencode/paid-model", [
        "OPENCODE_API_KEY",
      ]);
      expect(result.signIns).toBe(0);
      expect(result.error).toContain(invalidKey);
      // A wrong key is no key without a balance.
      expect(result.end.outage).toBeUndefined();
    });

    it("offers the picker for a refusal that needs no key and has no words", async () => {
      const result = await fail(auth(), "anthropic/claude");
      expect(result.signIns).toBe(0);
      expect(result.end.pickModel).toBe(true);
      expect(result.error).toContain("`anthropic/claude`");
    });

    it("classifies the recorded 2.1.4 sign-in failure as authentication", async () => {
      const recorded = fixtureTurn("auth-error");
      const result = await fail(recorded, "opencode/paid-model");
      expect(result.signIns).toBe(1);
      expect(result.error).toContain("invalid gate credential");
    });
  });
});
