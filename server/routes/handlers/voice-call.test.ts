// agents.call (task d49f6630): the member's browser offers a WebRTC session,
// and the server makes the call at Google with the member's key. Every refusal
// that a call cannot get past comes before Google is reached, a Google failure
// has the shape of voice.speak's, and no answer or log line carries the key,
// the session's token, the offer or Google's words. Google is the injected
// fetch.

import { afterEach, describe, expect, it } from "bun:test";
import { voiceCallHandlers } from "./voice-call.ts";
import type { RouteHandlerContext } from "../executor.ts";
import type { Identity } from "../../identity/index.ts";
import type { VoiceKey } from "../../voice-key.ts";
import {
  DEFAULT_VOICE_NAMES,
  GOOGLE_CALL_MODEL,
  MAX_OFFER_SDP_CHARS,
  type VoiceName,
  type VoiceProvider,
} from "../../../shared/voice.ts";
import {
  agentCapabilities,
  apiCapabilities,
  appCapabilities,
  runCapabilities,
  userCapabilities,
} from "../../policy/capabilities.ts";

const KEY = "AIzaCaLlTeStKeYd49f6630";
const TOKEN = "auth_tokens/tok+/=&d49f6630";
const OFFER = "v=0\r\na=ice-pwd:offerSecretD49f\r\n";
const ANSWER = "v=0\r\na=setup:active\r\n";
const GOOGLE_WORDS = `Google said ${KEY} ${TOKEN}`;
const INTERACTIONS =
  "https://generativelanguage.googleapis.com/v1beta/interactions";

const member: Identity = {
  scope: "user",
  userId: "u-member",
  role: "member",
  capabilities: userCapabilities(),
};

interface Step {
  name: "create" | "token" | "webrtc";
  url: URL;
  init: RequestInit;
  body: Record<string, unknown>;
}

const good: Record<Step["name"], () => Response> = {
  create: () => Response.json({ id: "int-1", status: "in_progress" }),
  token: () => Response.json({ auth_token: TOKEN }),
  webrtc: () => Response.json({ answer_sdp: ANSWER }),
};

function setup(
  opts: {
    key?: VoiceKey | null;
    voice?: VoiceName | null;
    reply?: Partial<
      Record<Step["name"], (init: RequestInit) => Response | Promise<Response>>
    >;
  } = {},
) {
  const steps: Step[] = [];
  const keyCalls: [string | null, VoiceProvider][] = [];
  const handlers = voiceCallHandlers({
    keyFor: (userId, provider) => {
      keyCalls.push([userId, provider]);
      return opts.key === undefined
        ? { name: "GEMINI_VOICE_API_KEY", source: "member_variable", key: KEY }
        : opts.key;
    },
    agentName: (id) => (id === "agent-1" ? "Zanzibar" : null),
    voiceNameOf: (userId) =>
      userId !== "u-member"
        ? "Zephyr"
        : opts.voice === undefined
          ? "Puck"
          : (opts.voice ?? undefined),
    fetch: async (address, init) => {
      const url = new URL(address);
      const name = url.pathname.endsWith(":webrtc")
        ? "webrtc"
        : url.pathname.endsWith("/auth_tokens")
          ? "token"
          : "create";
      steps.push({
        name,
        url,
        init,
        body: init.body ? JSON.parse(String(init.body)) : {},
      });
      return await (opts.reply?.[name] ?? good[name])(init);
    },
  });
  const run = (
    body: unknown = { offerSdp: OFFER },
    extra: Partial<RouteHandlerContext> = {},
  ) =>
    handlers["agents.call"]({
      identity: member,
      params: { id: "agent-1" },
      body,
      rawBody: "",
      query: new URLSearchParams(),
      req: new Request("http://localhost/api/agents/agent-1/call", {
        method: "POST",
      }),
      ...extra,
    });
  return { run, steps, keyCalls };
}

const lines: string[] = [];
const methods = ["log", "info", "warn", "error", "debug"] as const;
const originals = methods.map((m) => console[m]);
function captureConsole() {
  lines.length = 0;
  for (const m of methods)
    console[m] = (...args: unknown[]) =>
      void lines.push(args.map((a) => Bun.inspect(a)).join(" "));
}
afterEach(() => methods.forEach((m, i) => (console[m] = originals[i])));

// No secret in what the caller gets, or in the server's log.
function expectNoSecrets(result: unknown) {
  const shown = JSON.stringify(result) + lines.join("\n");
  for (const secret of [KEY, "tok+/=&", "tok%2B", "offerSecretD49f"])
    expect({ secret, shown: shown.includes(secret) }).toEqual({
      secret,
      shown: false,
    });
}

describe("agents.call: refusals before Google", () => {
  it("takes a member's own session only, whatever the body", async () => {
    const base = { userId: "u-member", role: "member" } as const;
    const others: Identity[] = [
      {
        ...base,
        scope: "agent",
        agentId: "agent-9",
        capabilities: agentCapabilities(true),
      },
      {
        ...base,
        scope: "api",
        apiTokenId: "pat-1",
        apiTokenName: "Laptop",
        capabilities: apiCapabilities(),
      },
      {
        ...base,
        scope: "cron-run",
        cronjobId: "job-1",
        runId: "run-1",
        capabilities: runCapabilities(),
      },
      {
        ...base,
        scope: "app",
        appName: "hello",
        capabilities: appCapabilities(null),
      },
      { ...member, userId: null },
    ];
    for (const identity of others)
      for (const body of [{ offerSdp: OFFER }, {}]) {
        const { run, steps, keyCalls } = setup();
        const res = await run(body, { identity });
        expect({ scope: identity.scope, res }).toMatchObject({
          scope: identity.scope,
          res: { kind: "error", status: 403, code: "call_not_supported" },
        });
        expect([steps.length, keyCalls.length]).toEqual([0, 0]);
      }
  });

  it("answers 422 for an offer that is missing, empty or too long, and takes the longest one", async () => {
    for (const body of [
      undefined,
      {},
      { offerSdp: "" },
      { offerSdp: 5 },
      { offerSdp: "v".repeat(MAX_OFFER_SDP_CHARS + 1) },
    ]) {
      const { run, steps } = setup();
      expect(await run(null, { body, params: { id: "gone" } })).toMatchObject({
        kind: "error",
        status: 422,
        code: "invalid_request",
      });
      expect(steps).toHaveLength(0);
    }
    const { run } = setup();
    expect(
      await run({ offerSdp: "v".repeat(MAX_OFFER_SDP_CHARS) }),
    ).toMatchObject({ kind: "json" });
  });

  it("answers 404 for an agent that is gone, then 409 with no usable key", async () => {
    const secret = {
      name: "GEMINI_VOICE_API_KEY",
      source: "member_secret",
      key: null,
    } as const;
    for (const key of [null, secret]) {
      const { run, steps, keyCalls } = setup({ key });
      expect(
        await run(undefined, {
          params: { id: "gone" },
          body: { offerSdp: "v" },
        }),
      ).toMatchObject({ kind: "error", status: 404 });
      expect(await run()).toMatchObject({
        kind: "error",
        status: 409,
        code: "voice_key_missing",
      });
      expect(keyCalls.at(-1)).toEqual(["u-member", "google"]);
      expect(steps).toHaveLength(0);
    }
  });
});

describe("agents.call: the call at Google", () => {
  it("makes the session with the member's key, voice and agent, trades the offer, and gives back the answer alone", async () => {
    captureConsole();
    const { run, steps } = setup();
    const res = await run();
    expect(res).toMatchObject({ kind: "json" });
    expect((res as { body: unknown }).body).toEqual({ answerSdp: ANSWER });

    expect(steps.map((s) => [s.name, s.init.method])).toEqual([
      ["create", "POST"],
      ["token", "POST"],
      ["webrtc", "POST"],
    ]);
    const [create, token, webrtc] = steps;
    expect(create.url.href).toBe(INTERACTIONS);
    expect(new Headers(create.init.headers).get("x-goog-api-key")).toBe(KEY);
    // Google keeps no conversation.
    expect(create.body).toMatchObject({
      model: GOOGLE_CALL_MODEL,
      store: false,
      generation_config: { speech_config: [{ voice: "Puck" }] },
    });
    expect(JSON.stringify(create.body.system_instruction)).toContain(
      "Zanzibar",
    );
    expect(token.url.href).toBe(`${INTERACTIONS}/int-1/auth_tokens`);
    expect(new Headers(token.init.headers).get("x-goog-api-key")).toBe(KEY);
    expect(webrtc.url.pathname).toEndWith("/interactions/int-1:webrtc");
    expect(webrtc.url.searchParams.get("auth_token")).toBe(TOKEN);
    expect(webrtc.body).toEqual({ offer_sdp: OFFER });
    // The key is not in an address: addresses end up in logs.
    for (const { url } of steps) expect(url.href).not.toContain(KEY);
    expectNoSecrets(res);
  });

  // The record holds one name for read aloud and calls (task 29f0c0b1).
  it("speaks in Google's default voice when the member has none, or one of OpenAI", async () => {
    for (const voice of [null, "marin"] as const) {
      const { run, steps } = setup({ voice });
      expect(await run()).toMatchObject({ kind: "json" });
      expect({ voice, body: steps[0].body }).toMatchObject({
        voice,
        body: {
          generation_config: {
            speech_config: [{ voice: DEFAULT_VOICE_NAMES.google }],
          },
        },
      });
    }
  });

  const refusal = (status: number, reason?: string) => () =>
    Response.json(
      { error: { message: GOOGLE_WORDS, details: [{ reason }] } },
      { status },
    );

  it("tells a refused key, a used-up quota, a refused request and an outage apart, at each step", async () => {
    captureConsole();
    interface Answer {
      status: number;
      code: string;
      detail?: Record<string, unknown>;
    }
    const failed: Answer = { status: 502, code: "voice_provider_failed" };
    const rows: [string, () => Response, Answer][] = [
      ["401", refusal(401), { ...failed, detail: { keyRejected: true } }],
      [
        "400 with the key's reason",
        refusal(400, "API_KEY_INVALID"),
        { ...failed, detail: { keyRejected: true } },
      ],
      ["429", refusal(429), { ...failed, detail: { quotaReached: true } }],
      ["400", refusal(400), { status: 502, code: "voice_provider_rejected" }],
      ["500", refusal(500), failed],
      [
        "no network",
        () => {
          throw new Error(GOOGLE_WORDS);
        },
        failed,
      ],
      ["not JSON", () => new Response(`<html>${GOOGLE_WORDS}`), failed],
      ["an answer with nothing in it", () => Response.json({}), failed],
    ];
    for (const step of ["create", "token", "webrtc"] as const)
      for (const [what, reply, expected] of rows) {
        // The last request carries the session's token, not the member's key:
        // Google refuses the token there, and the key is good.
        const aboutKey = expected.detail?.keyRejected === true;
        const wantedRes = step === "webrtc" && aboutKey ? failed : expected;
        lines.length = 0;
        const { run, steps } = setup({ reply: { [step]: reply } });
        const res = await run();
        expect({ step, what, res }).toMatchObject({
          step,
          what,
          res: { kind: "error", ...wantedRes },
        });
        const { detail } = res as { detail?: Record<string, unknown> };
        const wanted: Record<string, unknown> = wantedRes.detail ?? {};
        expect({
          step,
          what,
          key: detail?.keyRejected,
          quota: detail?.quotaReached,
        }).toEqual({
          step,
          what,
          key: wanted.keyRejected as undefined,
          quota: wanted.quotaReached as undefined,
        });
        // Nothing goes on after the step that failed.
        expect(steps.at(-1)!.name).toBe(step);
        expectNoSecrets(res);
      }
  });

  it("stops the request at Google when the member's browser goes away", async () => {
    captureConsole();
    for (const step of ["create", "webrtc"] as const) {
      const gone = new AbortController();
      const reached = Promise.withResolvers<void>();
      const { run } = setup({
        reply: {
          [step]: (init: RequestInit) =>
            new Promise<Response>((_, reject) => {
              init.signal!.addEventListener("abort", () =>
                reject(new Error("aborted")),
              );
              reached.resolve();
            }),
        },
      });
      const res = run(undefined, {
        body: { offerSdp: OFFER },
        req: new Request("http://localhost/api/agents/agent-1/call", {
          method: "POST",
          signal: gone.signal,
        }),
      });
      await reached.promise;
      gone.abort();
      expect(await res).toMatchObject({ kind: "error", status: 502 });
    }
  });
});
