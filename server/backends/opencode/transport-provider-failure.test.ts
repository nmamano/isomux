// How the transport words a failed provider turn (T10): the provider's refusal,
// the sign-in, and a model that is gone or not served. Usage limits:
// transport-usage-limit.test.ts. A lost server: transport-deadlines.test.ts.

import { afterEach, describe, expect, it } from "bun:test";
import {
  OPENCODE_AUTH_FAILURE,
  openCodeModelGoneFailure,
  openCodeModelUnavailableFailure,
} from "./transport-failures.ts";
import {
  fixtureTurn,
  modelRow,
  type FakeOptions,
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

  // Task 462b9891 (GitHub #130), measured on 2.6.6: without OPENCODE_API_KEY
  // the "opencode" provider is still "enabled" and lists only its free
  // models, so an unlisted model is a paid one that needs the key, or a free
  // one that OpenCode removed. Nothing in OpenCode's answers tells which.
  describe("a model that OpenCode's own provider does not list", () => {
    const free = (provider: string, id: string) =>
      modelRow(provider, id, {
        cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
      });
    const freeOnly = () => [free("opencode", "free-model")];

    async function noRoute(options: {
      model?: string;
      models?: () => unknown[];
      launchVariables?: readonly string[];
      status?: FakeOptions["status"];
    }) {
      const model = options.model ?? "opencode/unlisted-model";
      const h = setup({
        fake: {
          models: options.models ?? freeOnly,
          providers: () => [{ id: model.split("/")[0], activation: "enabled" }],
          status: options.status,
          turns: [
            failingTurn({
              type: "provider.no-route",
              message: `Model unavailable: ${model}`,
            }),
          ],
        },
        lease: { launchVariables: [...(options.launchVariables ?? [])] },
        transport: { model },
      });
      const { events, end } = await h.turn();
      return {
        end: end!,
        error: english(end!.error!),
        signIns: events.filter((e) => e.kind === "auth_needed").length,
      };
    }

    for (const [label, options] of [
      ["the list has only free models", {}],
      // The list says nothing, so it cannot say that the model is gone.
      ["the list does not load", { status: { catalog: 500 } }],
    ] as const) {
      it(`names the missing key and offers the picker, with no gone model, when ${label}`, async () => {
        const { end, error, signIns } = await noRoute(options);
        expect(end).toMatchObject({
          status: "failed",
          pickModel: true,
          modelUnavailable: true,
          unlistedModel: "opencode/unlisted-model",
        });
        expect(end.goneModel).toBeUndefined();
        expect(error).toContain("opencode/unlisted-model");
        expect(error).toContain("OPENCODE_API_KEY");
        // A sign-in end would stop a seeded agent's move to a free model.
        expect(signIns).toBe(0);
      });
    }

    for (const [label, options] of [
      ["the server has the key", { launchVariables: ["OPENCODE_API_KEY"] }],
      [
        // A key in opencode.json or a sign-in, which the env does not show.
        "the list has a paid model of the provider",
        { models: () => [...freeOnly(), modelRow("opencode", "paid-model")] },
      ],
      [
        "the list that the server loaded at its start still has the model",
        { models: () => [...freeOnly(), free("opencode", "unlisted-model")] },
      ],
      [
        "the key does not serve the provider",
        { model: "gate/unlisted-model", models: () => [free("gate", "free")] },
      ],
    ] as const) {
      it(`still calls the model gone when ${label}`, async () => {
        const { end, error } = await noRoute(options);
        const model =
          "model" in options ? options.model : "opencode/unlisted-model";
        expect(end).toMatchObject({
          status: "failed",
          pickModel: true,
          modelUnavailable: true,
          goneModel: model,
        });
        expect(end.unlistedModel).toBeUndefined();
        expect(error).not.toContain("OPENCODE_API_KEY");
      });
    }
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
      }
    });

    it("shows the provider's words when the server has the key", async () => {
      const result = await fail(auth(invalidKey), "opencode/paid-model", [
        "OPENCODE_API_KEY",
      ]);
      expect(result.signIns).toBe(0);
      expect(result.error).toContain(invalidKey);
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
