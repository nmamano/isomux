// voice.* handlers (tasks 4481e64b, 29f0c0b1): the transcribe route sends the
// clip to OpenAI and the speak route sends the text to Google, each with the
// caller's user's key for that provider. Both refuse before any call when it
// cannot succeed, and neither lets the key or the provider's error body reach
// a response or a log line. The providers are the injected fetch.

import { afterEach, describe, expect, it } from "bun:test";
import { voiceHandlers, type VoiceDeps } from "./voice.ts";
import type { RouteHandlerContext } from "../executor.ts";
import { type Identity } from "../../identity/index.ts";
import type { VoiceKey } from "../../voice-key.ts";
import {
  DEFAULT_VOICE_NAME,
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

function transcribeReq(fields: {
  audio?: File;
  language?: string;
  keywords?: string[];
}): Request {
  const form = new FormData();
  if (fields.audio) form.append("audio", fields.audio);
  if (fields.language !== undefined) form.append("language", fields.language);
  for (const k of fields.keywords ?? []) form.append("keywords", k);
  return new Request("http://localhost/api/voice/transcribe", {
    method: "POST",
    body: form,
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
      [undefined, DEFAULT_VOICE_NAME],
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
      "a".repeat(MAX_SPEAK_WEIGHT),
      "读".repeat(MAX_SPEAK_WEIGHT / 2),
    ]) {
      const { handlers, calls } = setup({ key: googleKey, reply: reading });
      expect((await speak(handlers, { text })).kind).toBe("response");
      expect(calls).toHaveLength(1);
    }
    for (const [name, body, code] of [
      ["empty", { text: "" }, "invalid_request"],
      ["blank", { text: "   " }, "invalid_request"],
      ["long", { text: "a".repeat(MAX_SPEAK_WEIGHT + 1) }, "invalid_request"],
      [
        "long in Chinese",
        { text: "读".repeat(MAX_SPEAK_WEIGHT / 2 + 1) },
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
