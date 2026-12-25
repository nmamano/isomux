// voice.* handlers (tasks 4481e64b, 29f0c0b1): the transcribe route sends the
// clip to the provider the form names (OpenAI when it names none) and the
// speak route sends the text to the one the body names (Google when it names
// none), each with the caller's user's key for that provider. Both refuse before any call when it
// cannot succeed, and neither lets the key or the provider's error body reach
// a response or a log line. The providers are the injected fetch, and for
// read aloud on OpenAI a local WebSocket server (server/voice-openai.test.ts
// has the reading itself).

import { afterEach, describe, expect, it } from "bun:test";
import { voiceHandlers, type VoiceDeps } from "./voice.ts";
import type { RouteHandlerContext } from "../executor.ts";
import { type Identity } from "../../identity/index.ts";
import type { VoiceKey } from "../../voice-key.ts";
import {
  DEFAULT_VOICE_NAMES,
  GOOGLE_TRANSCRIBE_MODEL,
  MAX_SPEAK_WEIGHT,
  MAX_VOICE_AUDIO_BYTES,
  SPEECH_CONTENT_TYPE,
  VOICE_TRANSCRIBE_MODEL,
  type VoiceProvider,
  type VoiceStatusRes,
} from "../../../shared/voice.ts";
import {
  userCapabilities,
  agentCapabilities,
} from "../../policy/capabilities.ts";

const KEY = "sk-proj-VoIcEtEsTkEy4481e64b";
const OPENAI_URL = "https://api.openai.com/v1/audio/transcriptions";

const member: Identity = {
  scope: "user",
  userId: "u-member",
  role: "member",
  capabilities: userCapabilities(),
};

function ctx(
  identity: Identity,
  req: Request,
  body: unknown = undefined,
): RouteHandlerContext {
  return {
    identity,
    params: {},
    body,
    rawBody: "",
    query: new URLSearchParams(),
    req,
  };
}

function transcribeReq(
  fields: {
    provider?: string | File;
    audio?: File;
    language?: string;
    keywords?: string[];
  },
  signal?: AbortSignal,
): Request {
  const form = new FormData();
  if (fields.provider !== undefined) form.append("provider", fields.provider);
  if (fields.audio) form.append("audio", fields.audio);
  if (fields.language !== undefined) form.append("language", fields.language);
  for (const k of fields.keywords ?? []) form.append("keywords", k);
  return new Request("http://localhost/api/voice/transcribe", {
    method: "POST",
    body: form,
    signal,
  });
}

const clip = (name = "clip.webm", bytes = new Uint8Array([1, 2, 3, 4])) =>
  new File([bytes], name, { type: "audio/webm" });

interface Call {
  url: string;
  init: RequestInit;
}

function setup(opts: {
  key?: VoiceKey | null;
  reply?: (init: RequestInit) => Promise<Response>;
  status?: VoiceStatusRes;
  openSocket?: VoiceDeps["openSocket"];
}) {
  const calls: Call[] = [];
  const keyCalls: [string | null, VoiceProvider][] = [];
  const statusCalls: (string | null)[] = [];
  const deps: VoiceDeps = {
    keyStatus: (userId) => {
      statusCalls.push(userId);
      return opts.status ?? { keys: { openai: null, google: null } };
    },
    keyFor: (userId, provider) => {
      keyCalls.push([userId, provider]);
      return opts.key === undefined
        ? { name: "OPENAI_VOICE_API_KEY", source: "member_variable", key: KEY }
        : opts.key;
    },
    fetch: (url, init) => {
      calls.push({ url, init });
      return opts.reply
        ? opts.reply(init)
        : Promise.resolve(Response.json({ text: "Hello there." }));
    },
    openSocket: opts.openSocket,
  };
  return { handlers: voiceHandlers(deps), calls, keyCalls, statusCalls };
}

let restoreConsole: (() => void) | null = null;
afterEach(() => {
  restoreConsole?.();
  restoreConsole = null;
});

// Every console line a handler writes, so a test can say none carries the key.
function captureConsole(): string[] {
  const lines: string[] = [];
  const methods = ["log", "info", "warn", "error", "debug"] as const;
  const originals = methods.map((m) => console[m]);
  for (const m of methods) {
    console[m] = (...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    };
  }
  restoreConsole = () => methods.forEach((m, i) => (console[m] = originals[i]));
  return lines;
}

async function forwardedForm(call: Call): Promise<FormData> {
  expect(call.init.body).toBeInstanceOf(FormData);
  return call.init.body as FormData;
}

describe("voice.transcribe: refusals before OpenAI", () => {
  it("answers 409 voice_key_missing with no key, or with a secret source", async () => {
    for (const key of [
      null,
      { name: "OPENAI_VOICE_API_KEY", source: "member_secret", key: null },
      { name: "OPENAI_VOICE_API_KEY", source: "office_secret", key: null },
    ] as const) {
      const { handlers, calls } = setup({ key });
      const res = await handlers["voice.transcribe"](
        ctx(member, transcribeReq({ audio: clip() })),
      );
      expect({ key, res }).toMatchObject({
        key,
        res: { kind: "error", status: 409, code: "voice_key_missing" },
      });
      expect(calls).toHaveLength(0);
    }
  });

  it("answers 422 with no audio file", async () => {
    const { handlers, calls } = setup({});
    const res = await handlers["voice.transcribe"](
      ctx(member, transcribeReq({ language: "en" })),
    );
    expect(res).toMatchObject({
      kind: "error",
      status: 422,
      code: "invalid_request",
    });
    expect(calls).toHaveLength(0);
  });

  it("answers 413 audio_too_large over OpenAI's file limit, and takes one exactly at it", async () => {
    const over = setup({});
    const res = await over.handlers["voice.transcribe"](
      ctx(
        member,
        transcribeReq({
          audio: clip("long.webm", new Uint8Array(MAX_VOICE_AUDIO_BYTES + 1)),
        }),
      ),
    );
    expect(res).toMatchObject({
      kind: "error",
      status: 413,
      code: "audio_too_large",
    });
    expect(over.calls).toHaveLength(0);

    const atLimit = setup({});
    const okRes = await atLimit.handlers["voice.transcribe"](
      ctx(
        member,
        transcribeReq({
          audio: clip("long.webm", new Uint8Array(MAX_VOICE_AUDIO_BYTES)),
        }),
      ),
    );
    expect(okRes).toMatchObject({ kind: "json" });
    expect(atLimit.calls).toHaveLength(1);
  });

  // OpenAI reads the format from the file name, so a name it does not list
  // would come back as a provider 400 the member cannot fix by retrying.
  it("answers 422 unsupported_audio_format for a name OpenAI does not read", async () => {
    for (const name of ["clip.ogg", "clip", "clip.webm.exe"]) {
      const { handlers, calls } = setup({});
      const res = await handlers["voice.transcribe"](
        ctx(member, transcribeReq({ audio: clip(name) })),
      );
      expect({ name, res }).toMatchObject({
        name,
        res: { kind: "error", status: 422, code: "unsupported_audio_format" },
      });
      expect(calls).toHaveLength(0);
    }
  });
});

describe("voice.transcribe: the OpenAI call", () => {
  it("sends the clip with the caller's key, model, language and keywords, and returns the text", async () => {
    const { handlers, calls, keyCalls } = setup({});
    const bytes = new Uint8Array([9, 8, 7, 6, 5]);
    const res = await handlers["voice.transcribe"](
      ctx(
        member,
        transcribeReq({
          audio: clip("dictation.mp4", bytes),
          language: "es-ES",
          keywords: [" Isomux Main ", "Reviewer 2"],
        }),
      ),
    );
    expect(res).toMatchObject({ kind: "json", body: { text: "Hello there." } });
    expect(keyCalls).toEqual([["u-member", "openai"]]);
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call.url).toBe(OPENAI_URL);
    expect(call.init.method).toBe("POST");
    expect(new Headers(call.init.headers).get("authorization")).toBe(
      `Bearer ${KEY}`,
    );
    const form = await forwardedForm(call);
    expect(form.get("model")).toBe(VOICE_TRANSCRIBE_MODEL);
    expect(form.getAll("languages[]")).toEqual(["es"]);
    expect(form.getAll("keywords[]")).toEqual(["Isomux Main", "Reviewer 2"]);
    const file = form.get("file");
    expect(file).toBeInstanceOf(File);
    expect((file as File).name).toBe("dictation.mp4");
    expect([...new Uint8Array(await (file as File).arrayBuffer())]).toEqual([
      ...bytes,
    ]);
  });

  it("sends no language when none is given, and the lowercased base of one", async () => {
    const none = setup({});
    await none.handlers["voice.transcribe"](
      ctx(member, transcribeReq({ audio: clip() })),
    );
    expect((await forwardedForm(none.calls[0])).getAll("languages[]")).toEqual(
      [],
    );

    const upper = setup({});
    await upper.handlers["voice.transcribe"](
      ctx(member, transcribeReq({ audio: clip(), language: "ZH-Hans-CN" })),
    );
    expect((await forwardedForm(upper.calls[0])).getAll("languages[]")).toEqual(
      ["zh"],
    );
  });

  it("keeps at most 50 keywords and drops blank and over-long ones", async () => {
    const { handlers, calls } = setup({});
    const many = Array.from({ length: 60 }, (_, i) => `Agent ${i}`);
    await handlers["voice.transcribe"](
      ctx(
        member,
        transcribeReq({
          audio: clip(),
          keywords: ["   ", "x".repeat(101), "y".repeat(100), ...many],
        }),
      ),
    );
    const sent = (await forwardedForm(calls[0])).getAll("keywords[]");
    expect(sent).toHaveLength(50);
    expect(sent[0]).toBe("y".repeat(100));
    expect(sent).not.toContain("x".repeat(101));
    expect(sent).not.toContain("");
  });

  // A client from before the field sends none (the tests above).
  it("takes the provider openai by name", async () => {
    const { handlers, calls, keyCalls } = setup({});
    const res = await handlers["voice.transcribe"](
      ctx(member, transcribeReq({ provider: "openai", audio: clip() })),
    );
    expect(res).toMatchObject({ kind: "json", body: { text: "Hello there." } });
    expect(keyCalls).toEqual([["u-member", "openai"]]);
    expect(calls.map((c) => c.url)).toEqual([OPENAI_URL]);
  });

  // An agent's call spends its manager's key: identity.userId is the manager.
  it("spends the agent's manager's key", async () => {
    const { handlers, keyCalls, calls } = setup({});
    const agent: Identity = {
      scope: "agent",
      userId: "u-manager",
      agentId: "a-1",
      role: "member",
      capabilities: agentCapabilities(false),
    };
    const res = await handlers["voice.transcribe"](
      ctx(agent, transcribeReq({ audio: clip() })),
    );
    expect(res).toMatchObject({ kind: "json" });
    expect(keyCalls).toEqual([["u-manager", "openai"]]);
    expect(calls).toHaveLength(1);
  });
});

describe("voice.transcribe: OpenAI failures", () => {
  // OpenAI's 401 message quotes part of the key it refused.
  const echo = `Incorrect API key provided: ${KEY}.`;

  // Retry cannot fix a 4xx other than 401 and 429, so the UI must be able to
  // tell it from an outage.
  it("maps each failure class, and leaks neither key nor body", async () => {
    for (const [status, code, keyRejected] of [
      [401, "voice_provider_failed", true],
      [429, "voice_provider_failed", undefined],
      [500, "voice_provider_failed", undefined],
      [400, "voice_provider_rejected", undefined],
      [404, "voice_provider_rejected", undefined],
    ] as const) {
      const lines = captureConsole();
      const { handlers } = setup({
        reply: () =>
          Promise.resolve(
            Response.json({ error: { message: echo } }, { status }),
          ),
      });
      const res = await handlers["voice.transcribe"](
        ctx(member, transcribeReq({ audio: clip() })),
      );
      expect({ status, res }).toMatchObject({
        status,
        res: { kind: "error", status: 502, code, detail: { status } },
      });
      const detail = (res as { detail?: Record<string, unknown> }).detail;
      expect({ status, keyRejected: detail?.keyRejected }).toEqual({
        status,
        keyRejected,
      });
      const everything = JSON.stringify(res) + lines.join("\n");
      expect(everything).not.toContain(KEY);
      expect(everything).not.toContain("Incorrect API key");
      restoreConsole?.();
      restoreConsole = null;
    }
  });

  it("a network failure is voice_provider_failed, and its message does not leak", async () => {
    const lines = captureConsole();
    const { handlers } = setup({
      reply: () => Promise.reject(new Error(`socket hang up ${KEY}`)),
    });
    const res = await handlers["voice.transcribe"](
      ctx(member, transcribeReq({ audio: clip() })),
    );
    expect(res).toMatchObject({
      kind: "error",
      status: 502,
      code: "voice_provider_failed",
    });
    expect(JSON.stringify(res) + lines.join("\n")).not.toContain(KEY);
  });
});

// The mic on Google. The request itself, its limits and every answer are
// server/voice-google.test.ts; here, what the route adds: who gets the clip,
// whose key, the refusals before Google, and the wire shape of a failure.
describe("voice.transcribe: provider google", () => {
  const googleKey: VoiceKey = {
    name: "GEMINI_VOICE_API_KEY",
    source: "member_variable",
    key: KEY,
  };
  const written = () =>
    Promise.resolve(
      Response.json({
        status: "completed",
        steps: [
          {
            type: "model_output",
            content: [{ type: "text", text: "Hello there." }],
          },
        ],
        usage: { total_output_tokens: 3 },
      }),
    );
  const onGoogle = (
    handlers: ReturnType<typeof voiceHandlers>,
    fields: Parameters<typeof transcribeReq>[0],
    signal?: AbortSignal,
  ) =>
    handlers["voice.transcribe"](
      ctx(member, transcribeReq({ provider: "google", ...fields }, signal)),
    );

  it("sends the clip to Google only, with the caller's Google key, the language as given and the cleaned keywords", async () => {
    const { handlers, calls, keyCalls } = setup({
      key: googleKey,
      reply: written,
    });
    const bytes = new Uint8Array([0, 255, 128, 7, 10]);
    const res = await onGoogle(handlers, {
      audio: clip("dictation.MP4", bytes),
      language: "es-ES",
      keywords: [" Isomux Main ", "  ", "x".repeat(101), "Reviewer 2"],
    });
    expect(res).toMatchObject({ kind: "json", body: { text: "Hello there." } });
    expect(keyCalls).toEqual([["u-member", "google"]]);
    expect(calls).toHaveLength(1);
    expect(new URL(calls[0].url).hostname).toBe(
      "generativelanguage.googleapis.com",
    );
    expect(new Headers(calls[0].init.headers).get("x-goog-api-key")).toBe(KEY);
    expect(JSON.parse(calls[0].init.body as string)).toMatchObject({
      model: GOOGLE_TRANSCRIBE_MODEL,
      input: [
        {
          type: "audio",
          data: Buffer.from(bytes).toString("base64"),
          mime_type: "audio/m4a",
        },
      ],
      generation_config: {
        transcription_config: {
          language_codes: ["es-ES"],
          custom_vocabulary: ["Isomux Main", "Reviewer 2"],
        },
      },
    });
  });

  // The page reads invalid_request as a clip that Retry cannot help.
  it("answers 422 for a provider it does not know, and asks for no key", async () => {
    for (const [name, provider] of [
      ["another case", "Google"],
      ["empty", ""],
      ["the browser", "browser"],
      ["a file", new File(["google"], "google")],
    ] as const) {
      const { handlers, calls, keyCalls } = setup({ reply: written });
      const res = await handlers["voice.transcribe"](
        ctx(member, transcribeReq({ provider, audio: clip() })),
      );
      expect({ name, res }).toMatchObject({
        name,
        res: { kind: "error", status: 422, code: "invalid_request" },
      });
      expect({ name, keyCalls, calls }).toEqual({
        name,
        keyCalls: [],
        calls: [],
      });
    }
  });

  // An agent reads the message, so it names the variable to set.
  it("refuses before Google: no key, a secret, a clip over the limit, a format it does not take", async () => {
    const long = clip("long.webm", new Uint8Array(MAX_VOICE_AUDIO_BYTES + 1));
    for (const [name, key, audio, status, code] of [
      ["no key", null, clip(), 409, "voice_key_missing"],
      [
        "a secret",
        { ...googleKey, source: "member_secret", key: null },
        clip(),
        409,
        "voice_key_missing",
      ],
      ["too large", googleKey, long, 413, "audio_too_large"],
      ["ogg", googleKey, clip("a.ogg"), 422, "unsupported_audio_format"],
    ] as const) {
      const { handlers, calls } = setup({ key, reply: written });
      const res = await onGoogle(handlers, { audio });
      expect({ name, res }).toMatchObject({
        name,
        res: { kind: "error", status, code },
      });
      if (status === 409)
        expect((res as { message: string }).message).toContain(
          "GEMINI_VOICE_API_KEY",
        );
      expect(calls).toHaveLength(0);
    }
  });

  it("answers each failure with its kind, and nothing Google said", async () => {
    const echo = `API key not valid: ${KEY}`;
    for (const [status, code, flags] of [
      [403, "voice_provider_failed", { keyRejected: true }],
      [429, "voice_provider_failed", { quotaReached: true }],
      [503, "voice_provider_failed", {}],
      [400, "voice_provider_rejected", {}],
    ] as const) {
      const lines = captureConsole();
      const { handlers, calls } = setup({
        key: googleKey,
        reply: () =>
          Promise.resolve(
            Response.json({ error: { message: echo } }, { status }),
          ),
      });
      const res = await onGoogle(handlers, { audio: clip() });
      restoreConsole?.();
      expect({ status, res }).toMatchObject({
        status,
        res: { kind: "error", status: 502, code },
      });
      expect((res as { detail?: unknown }).detail).toEqual({
        status,
        ...flags,
      });
      expect(calls).toHaveLength(1);
      const everything = JSON.stringify(res) + lines.join("\n");
      expect(everything).not.toContain(KEY);
      expect(everything).not.toContain("not valid");
    }
  });

  it("a caller that leaves ends the call to Google", async () => {
    const leave = new AbortController();
    const { handlers, calls } = setup({
      key: googleKey,
      reply: (init) =>
        new Promise((_, reject) =>
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          ),
        ),
    });
    const res = onGoogle(handlers, { audio: clip() }, leave.signal);
    for (let i = 0; calls.length === 0 && i < 500; i++) await Bun.sleep(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].init.signal?.aborted).toBe(false);
    leave.abort();
    expect(calls[0].init.signal?.aborted).toBe(true);
    expect(await res).toMatchObject({ kind: "error" });
  });
});

describe("voice.status", () => {
  it("answers the caller's own key status", async () => {
    const status: VoiceStatusRes = {
      keys: {
        openai: null,
        google: { name: "GEMINI_API_KEY", source: "office_variable" },
      },
    };
    const { handlers, calls, statusCalls } = setup({ status });
    expect(
      await handlers["voice.status"](
        ctx(member, new Request("http://localhost/api/voice")),
      ),
    ).toEqual({ kind: "json", body: status });
    expect(statusCalls).toEqual(["u-member"]);
    expect(calls).toHaveLength(0);
  });
});

// Read aloud (voice.speak): text in, Google's PCM out as it comes. The stream
// itself and every Google failure are server/voice-google.test.ts; here, what
// the route adds: its refusals, whose key, and the wire shape of a failure.
describe("voice.speak", () => {
  const sse = (...events: object[]) =>
    events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
  const audio = (...bytes: number[]) => ({
    event_type: "step.delta",
    delta: { type: "audio", data: Buffer.from(bytes).toString("base64") },
  });
  const completed = {
    event_type: "interaction.completed",
    interaction: { status: "completed" },
  };
  const reading = () =>
    Promise.resolve(new Response(sse(audio(1, 2), audio(3, 4), completed)));
  const googleKey: VoiceKey = {
    name: "GEMINI_VOICE_API_KEY",
    source: "member_variable",
    key: KEY,
  };
  const speak = (
    handlers: ReturnType<typeof voiceHandlers>,
    body: unknown,
    signal?: AbortSignal,
  ) =>
    handlers["voice.speak"](
      ctx(
        member,
        new Request("http://localhost/api/voice/speak", {
          method: "POST",
          signal,
        }),
        body,
      ),
    );
  const responseOf = (res: Awaited<ReturnType<typeof speak>>): Response => {
    if (res.kind !== "response") throw new Error(`not a stream: ${res.kind}`);
    return res.response;
  };
  const sentVoice = (call: Call) =>
    (
      JSON.parse(call.init.body as string) as {
        generation_config: { speech_config: { voice: string }[] };
      }
    ).generation_config.speech_config[0].voice;

  it("streams the reading with the caller's Google key, in the voice asked for or the default one", async () => {
    for (const [voice, sent] of [
      ["Puck", "Puck"],
      [undefined, DEFAULT_VOICE_NAMES.google],
    ]) {
      const { handlers, calls, keyCalls } = setup({
        key: googleKey,
        reply: reading,
      });
      const res = responseOf(await speak(handlers, { text: "Hi.", voice }));
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe(SPEECH_CONTENT_TYPE);
      expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([
        1, 2, 3, 4,
      ]);
      expect(keyCalls).toEqual([["u-member", "google"]]);
      expect(calls).toHaveLength(1);
      expect(new Headers(calls[0].init.headers).get("x-goog-api-key")).toBe(
        KEY,
      );
      expect(sentVoice(calls[0])).toBe(sent!);
    }
  });

  // The limit is a weight: a Chinese or Japanese character is twice the audio.
  it("takes text up to the limit and refuses the rest, an unknown voice and an OpenAI one, before Google", async () => {
    for (const text of [
      "a".repeat(MAX_SPEAK_WEIGHT.google),
      "读".repeat(MAX_SPEAK_WEIGHT.google / 2),
    ]) {
      const { handlers, calls } = setup({ key: googleKey, reply: reading });
      expect((await speak(handlers, { text })).kind).toBe("response");
      expect(calls).toHaveLength(1);
    }
    for (const [name, body, code] of [
      ["empty", { text: "" }, "invalid_request"],
      ["blank", { text: "   " }, "invalid_request"],
      [
        "long",
        { text: "a".repeat(MAX_SPEAK_WEIGHT.google + 1) },
        "invalid_request",
      ],
      [
        "long in Chinese",
        { text: "读".repeat(MAX_SPEAK_WEIGHT.google / 2 + 1) },
        "invalid_request",
      ],
      ["not a string", { text: 7 }, "invalid_request"],
      ["no text", {}, "invalid_request"],
      ["no such voice", { text: "Hi.", voice: "robot" }, "invalid_voice"],
      ["an OpenAI voice", { text: "Hi.", voice: "marin" }, "invalid_voice"],
    ] as const) {
      const { handlers, calls } = setup({ key: googleKey, reply: reading });
      expect({ name, res: await speak(handlers, body) }).toMatchObject({
        name,
        res: { kind: "error", status: 422, code },
      });
      expect(calls).toHaveLength(0);
    }
  });

  // An agent reads the message, so it names the variable to set.
  it("answers 409 voice_key_missing with no key or a secret source, before Google", async () => {
    for (const key of [
      null,
      { ...googleKey, source: "office_secret", key: null },
    ] as const) {
      const { handlers, calls } = setup({ key, reply: reading });
      const res = await speak(handlers, { text: "Hi." });
      expect({ key, res }).toMatchObject({
        key,
        res: { kind: "error", status: 409, code: "voice_key_missing" },
      });
      expect((res as { message: string }).message).toContain(
        "GEMINI_VOICE_API_KEY",
      );
      expect(calls).toHaveLength(0);
    }
  });

  it("answers a failure before the first audio as a JSON error with its kind", async () => {
    for (const [status, code, flags] of [
      [403, "voice_provider_failed", { keyRejected: true }],
      [429, "voice_provider_failed", { quotaReached: true }],
      [503, "voice_provider_failed", {}],
      [404, "voice_provider_rejected", {}],
    ] as const) {
      captureConsole();
      const { handlers } = setup({
        key: googleKey,
        reply: () =>
          Promise.resolve(
            Response.json({ error: { message: "x" } }, { status }),
          ),
      });
      const res = await speak(handlers, { text: "Hi." });
      restoreConsole?.();
      expect({ status, res }).toMatchObject({
        status,
        res: { kind: "error", status: 502, code },
      });
      expect((res as { detail?: unknown }).detail).toEqual({
        status,
        ...flags,
      });
    }
  });

  // The caller's connection closes: the request's signal aborts, and Bun
  // cancels the body.
  it("a caller that leaves ends the call to Google", async () => {
    for (const how of ["signal", "body"] as const) {
      const leave = new AbortController();
      let bodyCancelled = false;
      const { handlers, calls } = setup({
        key: googleKey,
        reply: () =>
          Promise.resolve(
            new Response(
              new ReadableStream({
                start: (c) =>
                  c.enqueue(new TextEncoder().encode(sse(audio(1, 2)))),
                cancel: () => void (bodyCancelled = true),
              }),
            ),
          ),
      });
      const res = responseOf(
        await speak(handlers, { text: "Hi." }, leave.signal),
      );
      const over = () =>
        bodyCancelled || calls[0].init.signal?.aborted === true;
      expect({ how, over: over() }).toEqual({ how, over: false });
      if (how === "signal") leave.abort();
      else await res.body!.cancel();
      await Bun.sleep(5);
      expect({ how, over: over() }).toEqual({ how, over: true });
    }
  });
});

describe("voice.speak: provider openai", () => {
  const openaiKey: VoiceKey = {
    name: "OPENAI_VOICE_API_KEY",
    source: "member_variable",
    key: KEY,
  };
  const speak = (
    handlers: ReturnType<typeof voiceHandlers>,
    body: object,
    signal?: AbortSignal,
  ) =>
    handlers["voice.speak"](
      ctx(
        member,
        new Request("http://localhost/api/voice/speak", {
          method: "POST",
          signal,
        }),
        { provider: "openai", ...body },
      ),
    );
  let server: { stop(force: boolean): unknown } | null = null;
  afterEach(() => {
    void server?.stop(true);
    server = null;
  });

  const audio = {
    type: "response.output_audio.delta",
    delta: Buffer.from([1, 2, 3, 4]).toString("base64"),
  };
  const completed = {
    type: "response.done",
    response: { status: "completed" },
  };
  // OpenAI answers each request for a reading with `events`.
  function openai(events: object[] = [audio, completed]) {
    const seen = { auth: [] as (string | null)[], voices: [] as string[] };
    let closed = 0;
    const local = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req, srv) {
        seen.auth.push(req.headers.get("authorization"));
        srv.upgrade(req);
        return undefined;
      },
      websocket: {
        open: (ws) => void ws.send(JSON.stringify({ type: "session.created" })),
        message(ws, data) {
          const event = JSON.parse(String(data)) as {
            type: string;
            session?: { audio: { output: { voice: string } } };
          };
          if (event.session) seen.voices.push(event.session.audio.output.voice);
          if (event.type === "response.create")
            for (const e of events) ws.send(JSON.stringify(e));
        },
        close: () => void closed++,
      },
    });
    server = local;
    const openSocket: VoiceDeps["openSocket"] = (_url, { headers }) =>
      new WebSocket(`ws://127.0.0.1:${local.port}/`, {
        headers,
      } as unknown as string[]);
    return { openSocket, seen, closed: () => closed };
  }

  it("streams the reading with the caller's OpenAI key, in the voice asked for or the default one, and sends Google nothing", async () => {
    for (const [voice, sent] of [
      ["cedar", "cedar"],
      [undefined, DEFAULT_VOICE_NAMES.openai],
    ]) {
      const { openSocket, seen } = openai();
      const { handlers, calls, keyCalls } = setup({
        key: openaiKey,
        openSocket,
      });
      const res = await speak(handlers, { text: "Hi.", voice });
      if (res.kind !== "response") throw new Error(`not a stream: ${res.kind}`);
      expect(res.response.headers.get("content-type")).toBe(
        SPEECH_CONTENT_TYPE,
      );
      expect([...new Uint8Array(await res.response.arrayBuffer())]).toEqual([
        1, 2, 3, 4,
      ]);
      expect(keyCalls).toEqual([["u-member", "openai"]]);
      expect(seen).toEqual({ auth: [`Bearer ${KEY}`], voices: [sent!] });
      expect(calls).toHaveLength(0);
    }
  });

  it("takes text up to OpenAI's own limit, and refuses the rest, a Google voice and an unknown provider before any call", async () => {
    const { openSocket, seen } = openai();
    const { handlers, calls, keyCalls } = setup({ key: openaiKey, openSocket });
    const limit = MAX_SPEAK_WEIGHT.openai;
    for (const text of ["a".repeat(limit), "读".repeat(limit / 2)])
      expect((await speak(handlers, { text })).kind).toBe("response");
    expect(seen.auth).toHaveLength(2);
    keyCalls.length = 0;
    for (const [name, body, code] of [
      ["long", { text: "a".repeat(limit + 1) }, "invalid_request"],
      [
        "long in Chinese",
        { text: "读".repeat(limit / 2 + 1) },
        "invalid_request",
      ],
      ["a Google voice", { text: "Hi.", voice: "Puck" }, "invalid_voice"],
      ["a retired voice", { text: "Hi.", voice: "nova" }, "invalid_voice"],
      [
        "no such provider",
        { text: "Hi.", provider: "grok" },
        "invalid_request",
      ],
      ["the browser", { text: "Hi.", provider: "browser" }, "invalid_request"],
      ["a null provider", { text: "Hi.", provider: null }, "invalid_request"],
    ] as const)
      expect({ name, res: await speak(handlers, body) }).toMatchObject({
        name,
        res: { kind: "error", status: 422, code },
      });
    expect([seen.auth.length, calls.length, keyCalls.length]).toEqual([
      2, 0, 0,
    ]);
  });

  it("answers 409 voice_key_missing with no key or a secret source, and names OpenAI's variable", async () => {
    for (const key of [
      null,
      { ...openaiKey, source: "office_secret", key: null },
    ] as const) {
      const { openSocket, seen } = openai();
      const res = await speak(setup({ key, openSocket }).handlers, {
        text: "Hi.",
      });
      expect(res).toMatchObject({
        kind: "error",
        status: 409,
        code: "voice_key_missing",
      });
      expect((res as { message: string }).message).toContain(
        "OPENAI_VOICE_API_KEY",
      );
      expect(seen.auth).toHaveLength(0);
    }
  });

  it("answers a failure before the first audio as a JSON error with its kind, and nothing OpenAI said", async () => {
    const said = `Incorrect API key provided: ${KEY}`;
    const error = (type: string, code: string) => ({
      type: "error",
      error: { type, code, message: said },
    });
    for (const [event, code, flags] of [
      [
        error("invalid_request_error", "invalid_api_key"),
        "voice_provider_failed",
        { keyRejected: true },
      ],
      [
        error("tokens", "rate_limit_exceeded"),
        "voice_provider_failed",
        { quotaReached: true },
      ],
      [error("server_error", "server_error"), "voice_provider_failed", {}],
      [
        error("invalid_request_error", "invalid_value"),
        "voice_provider_rejected",
        {},
      ],
    ] as const) {
      const lines = captureConsole();
      const { openSocket } = openai([event]);
      const res = await speak(setup({ key: openaiKey, openSocket }).handlers, {
        text: "Hi.",
      });
      restoreConsole?.();
      expect(res).toMatchObject({ kind: "error", status: 502, code });
      expect((res as { detail?: unknown }).detail).toEqual(flags);
      expect((res as { message: string }).message).toContain("OpenAI");
      expect(JSON.stringify(res) + lines.join("\n")).not.toContain(KEY);
    }
  });

  it("a caller that leaves ends the session at OpenAI", async () => {
    for (const how of ["signal", "body"] as const) {
      const leave = new AbortController();
      const { openSocket, closed } = openai([audio]);
      const res = await speak(
        setup({ key: openaiKey, openSocket }).handlers,
        { text: "Hi." },
        leave.signal,
      );
      if (res.kind !== "response") throw new Error(`not a stream: ${res.kind}`);
      expect({ how, closed: closed() }).toEqual({ how, closed: 0 });
      if (how === "signal") leave.abort();
      else await res.response.body!.cancel();
      for (let i = 0; i < 200 && closed() === 0; i++) await Bun.sleep(5);
      expect({ how, closed: closed() }).toEqual({ how, closed: 1 });
    }
  });
});
