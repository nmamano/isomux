// Usage limits of the OpenCode plans behind OPENCODE_API_KEY (task 7357b4b9).
// @opencode/cli 2.4.4 names each limit by its error type: provider.go-limit
// (the OpenCode Go usage limit), provider.budget-limit (a workspace budget:
// paid models paused), provider.model-budget-limit (one model's budget) and
// the ChatGPT limits. The member reads OpenCode's own sentence for each, and
// a plan limit is a usage limit stop that carries the reset when OpenCode
// gives one: the body's "resetsAt", else retryAfterMs, as OpenCode's own TUI
// reads it, bounded to 45 days. A free or quota refusal of 2.1.4 (429) is one
// too, with no reset. Other failures:
// transport-provider-failure.test.ts.
import { afterEach, describe, expect, it } from "bun:test";
import { OpenCodeTransport } from "./transport.ts";
import { FAKE_CWD, fakeOpenCode, fakeSupervisor } from "./fake-opencode-v2.ts";
import type { NormalizedEvent } from "../types.ts";
import { failingTurn } from "../../test-support/opencode-turn-edits.ts";
import { providerRefusal } from "../provider-text.ts";
import { translatorFor } from "../../../shared/i18n/translate.ts";
import {
  renderLogText,
  type LogText,
} from "../../../shared/i18n/log-message.ts";

const english = (text: LogText) => renderLogText(translatorFor("en"), text);

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
// OpenCode's words, as a fixture: the test checks that they reach the
// member, not what they say.
const GO_LIMIT = "OpenCode Go weekly usage limit reached.";

// One turn on a fresh transport for `model` that fails with `error`: its
// events, and the wall clock around it (the transport reads Date.now()).
async function failedTurn(
  model: string,
  error: Record<string, unknown>,
  {
    safeErrorSink,
    launchVariables = [],
  }: {
    safeErrorSink?: (error: unknown) => void;
    launchVariables?: string[];
  } = {},
) {
  const fake = fakeOpenCode({ turns: [failingTurn(error)] });
  cleanups.push(fake.restore);
  const lease = fakeSupervisor({ launchVariables });
  const transport = new OpenCodeTransport({
    cwd: FAKE_CWD,
    model,
    effort: "high",
    systemPrompt: "system",
    supervisor: lease.supervisor,
    ...(safeErrorSink ? { safeErrorSink } : {}),
  });
  cleanups.push(() => transport.close());
  const events: NormalizedEvent[] = [];
  const before = Date.now();
  await transport.send([{ type: "text", text: "go" }], (event) =>
    events.push(event),
  );
  const deadline = Date.now() + 3_000;
  while (
    !events.some((e) => e.kind === "turn_completed") &&
    Date.now() < deadline
  )
    await Bun.sleep(2);
  const after = Date.now();
  const end = events.find(
    (e): e is Extract<NormalizedEvent, { kind: "turn_completed" }> =>
      e.kind === "turn_completed",
  );
  const stops = events.filter(
    (e): e is Extract<NormalizedEvent, { kind: "usage_limit_stop" }> =>
      e.kind === "usage_limit_stop",
  );
  return { events, end, stops, before, after };
}

const goLimit = (extra: Record<string, unknown> = {}) => ({
  type: "provider.go-limit",
  message: GO_LIMIT,
  status: 402,
  ...extra,
});
const body = (fields: Record<string, unknown>) => ({
  body: JSON.stringify({
    type: "error",
    error: { type: "GoUsageLimitError", message: GO_LIMIT, ...fields },
  }),
});

describe("OpenCode plan usage limits", () => {
  // [model, error type, HTTP status, a usage limit stop]. A plan limit stops
  // only on the providers OPENCODE_API_KEY signs in to; one model's budget
  // leaves the other models, so it is a refusal only, as a rate limit is
  // (task 2008c993).
  for (const [model, type, status, stops] of [
    ["opencode-go/kimi-k2", "provider.go-limit", 402, true],
    ["opencode/big-pickle", "provider.budget-limit", 402, true],
    ["opencode-go/kimi-k2", "provider.budget-limit", 402, true],
    ["opencode/big-pickle", "provider.model-budget-limit", 402, false],
    ["provider/model", "provider.go-limit", 402, false],
    ["openai/gpt-5", "provider.chatgpt-limit", 402, false],
    ["openai/gpt-5", "provider.chatgpt-workspace-limit", 402, false],
    ["opencode/big-pickle", "provider.quota", 429, true],
    ["opencode-go/kimi-k2", "provider.free-limit", 429, true],
    ["opencode/big-pickle", "provider.rate-limit", 429, false],
    ["provider/model", "provider.quota", 429, false],
    ["provider/model", "provider.free-limit", 429, false],
  ] as const) {
    it(`${type} on ${model}: the provider's words${stops ? ", and a usage limit stop" : ", and no stop"}`, async () => {
      const {
        events,
        end,
        stops: seen,
      } = await failedTurn(model, {
        type,
        message: GO_LIMIT,
        status,
      });
      expect(end?.status).toBe("failed");
      // The member reads the refusal line with OpenCode's sentence, not
      // the generic failure line.
      expect(english(end!.error!)).toContain(
        english(providerRefusal(model.split("/")[0], GO_LIMIT)),
      );
      // No reset time: the refusal names none.
      expect(seen.map((s) => s.resetsAtMs)).toStrictEqual(
        stops ? [undefined] : [],
      );
      if (stops)
        expect(events.map((e) => e.kind).slice(-2)).toEqual([
          "usage_limit_stop",
          "turn_completed",
        ]);
    });
  }

  // Task a5c551e4: the free usage limit is marked apart from a plan quota,
  // with whether the server launched with OPENCODE_API_KEY (the office's
  // notice is for agents without one). The key can come from the service's
  // own env, which only the lease knows.
  it("marks a free usage limit, and whether the server has a key, on the stop", async () => {
    const stop = async (type: string, launchVariables: string[]) => {
      const { stops } = await failedTurn(
        "opencode/free-model",
        { type, status: 429, message: "Limit." },
        { launchVariables },
      );
      return stops.map((s) => s.freeLimit);
    };
    expect(await stop("provider.free-limit", [])).toStrictEqual([
      { keyless: true },
    ]);
    expect(
      await stop("provider.free-limit", ["OPENCODE_API_KEY"]),
    ).toStrictEqual([{ keyless: false }]);
    expect(await stop("provider.quota", [])).toStrictEqual([undefined]);
  });

  it("takes the reset from the body's resetsAt, before retryAfterMs", async () => {
    const resetsAt = new Date(Date.now() + 3 * DAY + 18 * HOUR).toISOString();
    const { stops } = await failedTurn(
      "opencode-go/kimi-k2",
      goLimit({ response: body({ resetsAt }), retryAfterMs: 2 * HOUR }),
    );
    expect(stops.map((s) => s.resetsAtMs)).toEqual([Date.parse(resetsAt)]);
  });

  it("takes the reset from retryAfterMs when the body names none", async () => {
    const { stops, before, after } = await failedTurn(
      "opencode-go/kimi-k2",
      goLimit({ response: body({}), retryAfterMs: 2 * HOUR }),
    );
    expect(stops).toHaveLength(1);
    const at = stops[0].resetsAtMs!;
    expect(at).toBeGreaterThanOrEqual(before + 2 * HOUR);
    expect(at).toBeLessThanOrEqual(after + 2 * HOUR);
  });

  // A reset OpenCode does not give, or one out of bounds, is no reset: the
  // stop still holds (no retry loop), and names no time.
  for (const [label, extra] of [
    ["neither is given", { response: body({}) }],
    [
      "the body's resetsAt is past 45 days and no retryAfterMs",
      {
        response: body({
          resetsAt: new Date(Date.now() + 60 * DAY).toISOString(),
        }),
      },
    ],
    [
      "the body's resetsAt is in the past",
      {
        response: body({
          resetsAt: new Date(Date.now() - HOUR).toISOString(),
        }),
      },
    ],
    ["retryAfterMs is past 45 days", { retryAfterMs: 46 * DAY }],
    ["retryAfterMs is not a number", { retryAfterMs: "7200000" }],
  ] as const) {
    it(`a stop with no reset when ${label}`, async () => {
      const { stops } = await failedTurn("opencode-go/kimi-k2", goLimit(extra));
      expect(stops.map((s) => s.resetsAtMs)).toStrictEqual([undefined]);
    });
  }

  it("falls back to retryAfterMs when the body's resetsAt is out of bounds", async () => {
    const { stops, before, after } = await failedTurn(
      "opencode-go/kimi-k2",
      goLimit({
        response: body({
          resetsAt: new Date(Date.now() + 60 * DAY).toISOString(),
        }),
        retryAfterMs: HOUR,
      }),
    );
    expect(stops).toHaveLength(1);
    const at = stops[0].resetsAtMs!;
    expect(at).toBeGreaterThanOrEqual(before + HOUR);
    expect(at).toBeLessThanOrEqual(after + HOUR);
  });

  // Only the reset leaves the body: no other text of it reaches the
  // events or the error sink.
  it("reads nothing else of the body", async () => {
    const resetsAt = new Date(Date.now() + DAY).toISOString();
    const sunk: string[] = [];
    const { events, stops } = await failedTurn(
      "opencode-go/kimi-k2",
      goLimit({
        response: body({ resetsAt, workspace: "BODY_SECRET_CANARY" }),
      }),
      { safeErrorSink: (error) => sunk.push(JSON.stringify(error)) },
    );
    // The enabling condition: the body was read for its reset.
    expect(stops.map((s) => s.resetsAtMs)).toEqual([Date.parse(resetsAt)]);
    expect(sunk.length).toBeGreaterThan(0);
    expect(JSON.stringify(events)).not.toContain("BODY_SECRET_CANARY");
    expect(sunk.join("")).not.toContain("BODY_SECRET_CANARY");
  });
});
