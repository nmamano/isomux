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
  GOOGLE_CALL_MODEL,
  MAX_CALL_LANGUAGE_CHARS,
  MAX_CALL_REPORT_EVENTS,
  MAX_CALL_REPORT_SECONDS,
  MAX_OFFER_SDP_CHARS,
  type VoiceProvider,
} from "../../../shared/voice.ts";
import {
  agentCapabilities,
  apiCapabilities,
  appCapabilities,
  runCapabilities,
  userCapabilities,
} from "../../policy/capabilities.ts";
import {
  captureConsole,
  linesOf,
  restoreConsole,
} from "../../test-support/console-lines.ts";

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
    reply?: Partial<
      Record<Step["name"], (init: RequestInit) => Response | Promise<Response>>
    >;
  } = {},
) {
  const steps: Step[] = [];
  const keyCalls: [string | null, VoiceProvider][] = [];
  // Each start of an agent's session, with the requests made before it.
  const woken: [string, number][] = [];
  const handlers = voiceCallHandlers({
    keyFor: (userId, provider) => {
      keyCalls.push([userId, provider]);
      return opts.key === undefined
        ? { name: "GEMINI_VOICE_API_KEY", source: "member_variable", key: KEY }
        : opts.key;
    },
    agentName: (id) => (id === "agent-1" ? "Zanzibar" : null),
    wakeForCall: (id) => void woken.push([id, steps.length]),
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
  // The report goes nowhere but into the server's log.
  const report = (body: unknown, extra: Partial<RouteHandlerContext> = {}) =>
    handlers["agents.callReport"]({
      identity: member,
      params: { id: "agent-1" },
      body,
      rawBody: "",
      query: new URLSearchParams(),
      req: new Request("http://localhost/api/agents/agent-1/call-report", {
        method: "POST",
      }),
      ...extra,
    });
  return { run, report, steps, keyCalls, woken };
}

let lines: string[] = [];
afterEach(restoreConsole);

// No secret in what the caller gets, or in the server's log.
function expectNoSecrets(result: unknown) {
  const shown = JSON.stringify(result) + lines.join("\n");
  for (const secret of [KEY, "tok+/=&", "tok%2B", "offerSecretD49f"])
    expect({ secret, shown: shown.includes(secret) }).toEqual({
      secret,
      shown: false,
    });
}

const base = { userId: "u-member", role: "member" } as const;
// Everyone but a member in their own session.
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

describe("agents.call: refusals before Google", () => {
  it("takes a member's own session only, whatever the body", async () => {
    for (const identity of others)
      for (const body of [{ offerSdp: OFFER }, {}]) {
        const { run, steps, keyCalls, woken } = setup();
        const res = await run(body, { identity });
        expect({ scope: identity.scope, res }).toMatchObject({
          scope: identity.scope,
          res: { kind: "error", status: 403, code: "call_not_supported" },
        });
        expect([steps.length, keyCalls.length, woken]).toEqual([0, 0, []]);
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
      const { run, steps, woken } = setup();
      expect(await run(null, { body, params: { id: "gone" } })).toMatchObject({
        kind: "error",
        status: 422,
        code: "invalid_request",
      });
      expect([steps.length, woken]).toEqual([0, []]);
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
      const { run, steps, keyCalls, woken } = setup({ key });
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
      expect([steps.length, woken]).toEqual([0, []]);
    }
  });
});

describe("agents.call: the call at Google", () => {
  it("makes the session with the member's key, trades the offer, and gives back the answer alone", async () => {
    lines = captureConsole();
    const { run, steps, woken } = setup();
    const res = await run();
    expect(res).toMatchObject({ kind: "json" });
    // The agent starts beside the call, not after it.
    expect(woken).toEqual([["agent-1", 0]]);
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
      system_instruction: expect.stringMatching(/\S/),
    });
    expect(token.url.href).toBe(`${INTERACTIONS}/int-1/auth_tokens`);
    expect(new Headers(token.init.headers).get("x-goog-api-key")).toBe(KEY);
    expect(webrtc.url.pathname).toEndWith("/interactions/int-1:webrtc");
    expect(webrtc.url.searchParams.get("auth_token")).toBe(TOKEN);
    expect(webrtc.body).toEqual({ offer_sdp: OFFER });
    // The key is not in an address: addresses end up in logs.
    for (const { url } of steps) expect(url.href).not.toContain(KEY);
    expectNoSecrets(res);
  });

  // The member's words come out in this language (task 9c3f2999).
  it("gives Google the member's language, and a call without a usable one starts as if it had none", async () => {
    const createOf = async (body: object) => {
      const { run, steps } = setup();
      expect(await run({ offerSdp: OFFER, ...body })).toMatchObject({
        kind: "json",
      });
      expect(steps.map(({ name }) => name)).toEqual([
        "create",
        "token",
        "webrtc",
      ]);
      return steps[0].body;
    };
    const plain = await createOf({});
    expect(plain).not.toHaveProperty("generation_config");
    const longest = "x".repeat(MAX_CALL_LANGUAGE_CHARS);
    for (const [language, sent] of [
      ["ca-ES", "ca-ES"],
      [" en-US ", "en-US"],
      [longest, longest],
    ])
      expect(await createOf({ language })).toEqual({
        ...plain,
        generation_config: {
          transcription_config: { language_codes: [sent] },
        },
      });
    for (const language of ["", "  ", `${longest}x`, 5, null, ["ca-ES"]])
      expect({ language, create: await createOf({ language }) }).toEqual({
        language,
        create: plain,
      });
  });

  it("a language that Google refuses does not stop the call, and the log says so once", async () => {
    lines = captureConsole();
    const { run, steps } = setup({
      reply: {
        create: ({ body }) =>
          String(body).includes("ca-ES") ? refusal(400)() : good.create(),
      },
    });
    const res = await run({ offerSdp: OFFER, language: "ca-ES" });
    expect(res).toMatchObject({ kind: "json", body: { answerSdp: ANSWER } });
    expect(steps.map(({ name }) => name)).toEqual([
      "create",
      "create",
      "token",
      "webrtc",
    ]);
    // All but the language is the same.
    const { generation_config: hint, ...rest } = steps[0].body;
    expect(hint).toBeDefined();
    expect(steps[1].body).toEqual(rest);
    const own = linesOf(lines, "[voice]");
    expect(own).toEqual([expect.stringContaining("400")]);
    expect(own[0]).not.toContain("ca-ES");
    expectNoSecrets(res);
  });

  it("when the create without the language fails too, its failure is the answer", async () => {
    lines = captureConsole();
    const replies = [refusal(400), refusal(429)];
    const { run, steps } = setup({
      reply: { create: () => replies[steps.length - 1]() },
    });
    expect(await run({ offerSdp: OFFER, language: "ca-ES" })).toMatchObject({
      kind: "error",
      status: 502,
      code: "voice_provider_failed",
      detail: { quotaReached: true },
    });
    expect(steps.map(({ name }) => name)).toEqual(["create", "create"]);
  });

  const refusal = (status: number, reason?: string) => () =>
    Response.json(
      { error: { message: GOOGLE_WORDS, details: [{ reason }] } },
      { status },
    );

  it("tells a refused key, a used-up quota, a refused request and an outage apart, at each step", async () => {
    lines = captureConsole();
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
    const cases = (["create", "token", "webrtc"] as const).flatMap((step) =>
      [undefined, "ca-ES"].map((language) => ({ step, language })),
    );
    for (const { step, language } of cases)
      for (const [what, reply, expected] of rows) {
        // The last request carries the session's token, not the member's key:
        // Google refuses the token there, and the key is good.
        const aboutKey = expected.detail?.keyRejected === true;
        const wantedRes = step === "webrtc" && aboutKey ? failed : expected;
        lines.length = 0;
        const { run, steps } = setup({ reply: { [step]: reply } });
        const res = await run({ offerSdp: OFFER, language });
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
        // Only a refused request can be about the language.
        const again = step === "create" && what === "400" && language;
        const creates = steps.filter(({ name }) => name === "create").length;
        expect({ step, what, language, creates }).toEqual({
          step,
          what,
          language,
          creates: again ? 2 : 1,
        });
        expectNoSecrets(res);
      }
  });

  it("stops the request at Google when the member's browser goes away", async () => {
    lines = captureConsole();
    for (const [step, at] of [
      ["create", 1],
      // Google refused the language.
      ["create", 2],
      ["webrtc", 3],
    ] as const) {
      const gone = new AbortController();
      const reached = Promise.withResolvers<void>();
      const { run, steps } = setup({
        reply: {
          [step]: (init: RequestInit) =>
            new Promise<Response>((resolve, reject) => {
              if (steps.length < at) return resolve(refusal(400)());
              init.signal!.addEventListener("abort", () =>
                reject(new Error("aborted")),
              );
              reached.resolve();
            }),
        },
      });
      const res = run(undefined, {
        body: { offerSdp: OFFER, language: "ca-ES" },
        req: new Request("http://localhost/api/agents/agent-1/call", {
          method: "POST",
          signal: gone.signal,
        }),
      });
      await Promise.race([reached.promise, res]);
      expect(steps).toHaveLength(at);
      gone.abort();
      expect(await res).toMatchObject({ kind: "error", status: 502 });
    }
  });
});

describe("agents.callReport", () => {
  const start = { at: 0, name: "start" };
  const good = { callId: "1a2b3c4d", events: [start] };
  const turn = { name: "heard", sound: 0.6, peak: 0.1, noise: 0.004 };
  const event = (over: object) => ({
    ...good,
    events: [start, { at: 1, name: "turn", ...over }],
  });

  it("writes one line with the call, the agent, and each event with its time", async () => {
    lines = captureConsole();
    const res = await setup().report({
      callId: "1a2b3c4d",
      events: [
        start,
        { at: 62.25, name: "hold", reason: "sound" },
        { at: 63, name: "loaded", seconds: 17.5 },
        { at: MAX_CALL_REPORT_SECONDS, name: "end", reason: "hungUp" },
      ],
    });
    expect(res).toMatchObject({ kind: "json" });
    const own = linesOf(lines, "[voice]");
    expect(own).toEqual([expect.any(String)]);
    const [line] = own;
    expect(line).not.toContain("\n");
    // In this order.
    const parts = ["1a2b3c4d", "agent-1", "start", "62.", "hold", "sound"];
    parts.push("63", "loaded", "17.5");
    parts.push(String(MAX_CALL_REPORT_SECONDS), "end", "hungUp");
    let from = 0;
    for (const part of parts) {
      const at = line.indexOf(part, from);
      expect({ part, line, found: at >= 0 }).toMatchObject({ found: true });
      from = at + part.length;
    }
  });

  it("writes each number of a turn with its name, and leaves out one that is not there", async () => {
    lines = captureConsole();
    const all = { voice: 0.8, sound: 0.6, after: 0, peak: 0.082, noise: 0.004 };
    const least = { sound: 0, peak: 1, noise: 0 };
    const res = await setup().report({
      ...good,
      events: [
        { at: 13.4, name: "heard", ...all },
        // The order of the page does not matter.
        {
          at: 20,
          name: "heard",
          ...Object.fromEntries(Object.entries(least).reverse()),
        },
      ],
    });
    expect(res).toMatchObject({ kind: "json" });
    const [line] = linesOf(lines, "[voice]");
    const [first, second] = line.replaceAll('"', "").split("; ");
    const pairs = (numbers: object) => Object.entries(numbers).flat().join(" ");
    expect(first).toEndWith(`13.4 heard ${pairs(all)}`);
    expect(second).toBe(`20 heard ${pairs(least)}`);
  });

  it("takes as many events as the page sends at once", async () => {
    lines = captureConsole();
    const events = Array(MAX_CALL_REPORT_EVENTS).fill(start);
    expect(await setup().report({ ...good, events })).toMatchObject({
      kind: "json",
    });
    expect(linesOf(lines, "[voice]")).toEqual([expect.any(String)]);
  });

  it("takes a member's own session only, and an agent that is there", async () => {
    lines = captureConsole();
    const { report } = setup();
    for (const identity of others)
      for (const body of [good, {}])
        expect({
          scope: identity.scope,
          res: await report(body, { identity }),
        }).toMatchObject({
          scope: identity.scope,
          res: { kind: "error", status: 403, code: "call_not_supported" },
        });
    expect(await report(good, { params: { id: "gone\nagent" } })).toMatchObject(
      { kind: "error", status: 404 },
    );
    expect(linesOf(lines, "[voice]")).toEqual([]);
  });

  // A member's words could get in through any of them.
  it.each<[string, unknown]>([
    ["no body", undefined],
    ["a list", [good]],
    ["one more field", { ...good, words: "SECRET" }],
    ["no call id", { events: [start] }],
    ["another kind of call id", { ...good, callId: "SECRET words" }],
    ["a call id with a line end", { ...good, callId: "1a2b3c4d\n" }],
    ["no list of events", { ...good, events: "SECRET" }],
    ["no event", { ...good, events: [] }],
    [
      "too many events",
      { ...good, events: Array(MAX_CALL_REPORT_EVENTS + 1).fill(start) },
    ],
    ["an event that is no object", { ...good, events: [null] }],
    ["an unknown name", event({ name: "SECRET" })],
    ["a name of every object", event({ name: "constructor" })],
    ["a name that is a list", event({ name: ["turn"] })],
    ["an unknown reason", event({ name: "hold", reason: "SECRET" })],
    ["another name's reason", event({ name: "hold", reason: "hungUp" })],
    ["a missing reason", event({ name: "hold" })],
    ["a reason where there is none", event({ reason: "SECRET" })],
    ["one more field in an event", event({ text: "SECRET" })],
    ["a length where there is none", event({ seconds: 2 })],
    [
      "a length beside a reason",
      event({ name: "hold", reason: "sound", seconds: 2 }),
    ],
    ["a missing length", event({ name: "loaded" })],
    ["a length that is text", event({ name: "loaded", seconds: "SECRET" })],
    ["a length below zero", event({ name: "loaded", seconds: -1 })],
    ["a length that is no number", event({ name: "loaded", seconds: NaN })],
    [
      "a length too long",
      event({ name: "loaded", seconds: MAX_CALL_REPORT_SECONDS + 1 }),
    ],
    [
      "a reason beside a length",
      event({ name: "loaded", seconds: 2, reason: "SECRET" }),
    ],
    ["a turn without its numbers", event({ name: "heard" })],
    ["a turn with a number missing", event({ ...turn, noise: undefined })],
    ["a number that is text", event({ ...turn, after: "SECRET" })],
    ["a number that is a list", event({ ...turn, peak: [0.1] })],
    [
      "a number that may be absent, but is null",
      event({ ...turn, voice: null }),
    ],
    ["a number below zero", event({ ...turn, sound: -0.1 })],
    ["a number that is none", event({ ...turn, noise: NaN })],
    ["a loudness over the most", event({ ...turn, peak: 1.01 })],
    [
      "a time in a turn too long",
      event({ ...turn, voice: MAX_CALL_REPORT_SECONDS + 1 }),
    ],
    ["another event's number", event({ ...turn, seconds: 2 })],
    [
      "a turn's number in another event",
      event({ name: "loaded", seconds: 2, peak: 0.1 }),
    ],
    ["a reason beside the numbers", event({ ...turn, reason: "SECRET" })],
    ["words beside the numbers", event({ ...turn, words: "SECRET" })],
    ["no time", event({ at: undefined })],
    ["a time that is text", event({ at: "SECRET" })],
    ["a time before the start", event({ at: -1 })],
    ["a time that is no number", event({ at: Number.NaN })],
    ["a time too late", event({ at: MAX_CALL_REPORT_SECONDS + 1 })],
  ])("refuses the whole report and writes nothing: %s", async (_what, body) => {
    lines = captureConsole();
    const res = await setup().report(body);
    expect(res).toMatchObject({
      kind: "error",
      status: 422,
      code: "invalid_request",
    });
    expect(linesOf(lines, "[voice]")).toEqual([]);
    expect(JSON.stringify(res) + lines.join("\n")).not.toContain("SECRET");
  });
});
