// speakGoogle (task 29f0c0b1): one streamed request to Google's Interactions
// API becomes a stream of PCM. The first audio decides: a failure before it is
// a plain result with its kind, a later one errors the stream, and a stream
// that Google ends without status "completed" is never a success. Google is
// the injected fetch; the event shapes are those of its streaming guide.

import { afterEach, describe, expect, it } from "bun:test";
import {
  speakGoogle,
  type SpeakGoogleDeps,
  type SpeakGoogleResult,
} from "./voice-google.ts";
import { VOICE_SPEAK_MODEL } from "../shared/voice.ts";

const KEY = "AIzaVoIcEtEsTkEy29f0c0b1";
// What Google's error text can hold: the key and the project.
const SAID = `API key not valid: ${KEY} of project isomux-private-77`;

let restoreConsole: (() => void) | null = null;
afterEach(() => {
  restoreConsole?.();
  restoreConsole = null;
});
function captureConsole(): string[] {
  const lines: string[] = [];
  const methods = ["log", "info", "warn", "error", "debug"] as const;
  const originals = methods.map((m) => console[m]);
  for (const m of methods)
    console[m] = (...args: unknown[]) => {
      lines.push(args.map((a) => Bun.inspect(a)).join(" "));
    };
  restoreConsole = () => methods.forEach((m, i) => (console[m] = originals[i]));
  return lines;
}

// --- Google's side ------------------------------------------------------------

const event = (type: string, data: object) =>
  `event: ${type}\ndata: ${JSON.stringify({ ...data, event_type: type })}\n\n`;
const created = event("interaction.created", {
  interaction: { id: "v1_x", status: "in_progress" },
});
const audioEvent = (...bytes: number[]) =>
  event("step.delta", {
    index: 0,
    delta: {
      type: "audio",
      data: Buffer.from(bytes).toString("base64"),
      mime_type: "audio/l16",
    },
  });
const ended = (status: string) =>
  event("interaction.completed", {
    interaction: {
      id: "v1_x",
      status,
      ...(status === "completed" ? {} : { error: { message: SAID } }),
    },
  });
const inBandError = (code: string) =>
  event("error", { error: { code, message: SAID } });
const DONE = "event: done\ndata: [DONE]\n\n";

interface GoogleCall {
  url: string;
  init: RequestInit;
  // Whether our side ended the call: the request's signal, or the body.
  ended(): boolean;
  push(text: string | Uint8Array<ArrayBuffer>): void;
  close(): void;
  cut(): void;
}

// A 200 whose body the test writes. As in a real fetch, an abort errors it.
function streaming(calls: GoogleCall[], url: string, init: RequestInit) {
  let cancelled = false;
  let over = false;
  let controller!: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>>;
  const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start: (c) => void (controller = c),
    cancel: () => void (cancelled = true),
  });
  const once = (fn: () => void) => {
    if (over || cancelled) return;
    over = true;
    fn();
  };
  init.signal?.addEventListener("abort", () =>
    once(() => controller.error(new DOMException("aborted", "AbortError"))),
  );
  calls.push({
    url,
    init,
    ended: () => cancelled || init.signal?.aborted === true,
    push: (text) => {
      if (over || cancelled) return;
      controller.enqueue(
        typeof text === "string" ? new TextEncoder().encode(text) : text,
      );
    },
    close: () => once(() => controller.close()),
    cut: () => once(() => controller.error(new Error(SAID))),
  });
  return new Response(body, {
    headers: { "Content-Type": "text/event-stream" },
  });
}

type Answer = "stream" | "unreachable" | "silence" | Response;

// Each request takes the next answer; the last one repeats.
function google(answers: Answer[] = ["stream"], timers = {}) {
  const calls: GoogleCall[] = [];
  let asked = 0;
  const deps: SpeakGoogleDeps = {
    ...timers,
    fetch: (url, init) => {
      const answer = answers[Math.min(asked++, answers.length - 1)];
      if (answer === "stream")
        return Promise.resolve(streaming(calls, url, init));
      if (answer === "unreachable") return Promise.reject(new Error(SAID));
      if (answer === "silence")
        return new Promise((_, reject) =>
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          ),
        );
      return Promise.resolve(answer.clone());
    },
  };
  return { deps, calls, asked: () => asked };
}

const say = (
  deps: SpeakGoogleDeps,
  over: { text?: string; signal?: AbortSignal } = {},
) =>
  speakGoogle(
    {
      key: KEY,
      text: over.text ?? "Read this.",
      voice: "Puck",
      signal: over.signal ?? new AbortController().signal,
    },
    deps,
  );

// A stream answer that says `text` and then ends.
async function saying(text: string, end: "close" | "cut" | "open" = "close") {
  const g = google();
  const result = say(g.deps);
  await Bun.sleep(0);
  g.calls[0].push(text);
  if (end !== "open") g.calls[0][end]();
  return { ...g, result: await result };
}

function audioOf(result: SpeakGoogleResult) {
  if (!result.ok) throw new Error(`no audio: ${result.failure}`);
  return result.audio;
}

// Every byte up to the end, and the error that ended it.
async function drain(audio: ReadableStream<Uint8Array>) {
  const bytes: number[] = [];
  const reader = audio.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return { bytes, error: null };
      bytes.push(...value);
    }
  } catch (error) {
    return { bytes, error: error as Error };
  }
}

// --- the request --------------------------------------------------------------

it("asks for one streamed, unstored reading, with the key in the header only", async () => {
  const { calls } = await saying(
    created + audioEvent(1, 2) + ended("completed"),
  );
  expect(calls).toHaveLength(1);
  const { url, init } = calls[0];
  expect(url).toBe(
    "https://generativelanguage.googleapis.com/v1beta/interactions",
  );
  expect(init.method).toBe("POST");
  expect(new Headers(init.headers).get("x-goog-api-key")).toBe(KEY);
  expect(init.body as string).not.toContain(KEY);
  expect(JSON.parse(init.body as string)).toMatchObject({
    model: VOICE_SPEAK_MODEL,
    store: false,
    stream: true,
    response_format: { type: "audio" },
    generation_config: { speech_config: [{ voice: "Puck" }] },
    input: [
      { type: "user_input", content: [{ type: "text", text: "Read this." }] },
    ],
  });
});

// Google performs <sigh> and <short pause> and drops the words (tested
// 2026-12-22), so no angle bracket reaches it; the words do.
it("sends the words of a text in angle brackets, without the brackets", async () => {
  const g = google();
  const result = say(g.deps, { text: "Keep <sigh> and Map<string, number>." });
  await Bun.sleep(0);
  g.calls[0].push(audioEvent(1, 2) + ended("completed"));
  g.calls[0].close();
  await result;
  const sent = (
    JSON.parse(g.calls[0].init.body as string) as {
      input: { content: { text: string }[] }[];
    }
  ).input[0].content[0].text;
  expect(sent).not.toMatch(/[<>]/);
  expect(sent.match(/\w+/g)).toEqual([
    "Keep",
    "sigh",
    "and",
    "Map",
    "string",
    "number",
  ]);
});

// --- the audio ----------------------------------------------------------------

describe("a reading", () => {
  const wire =
    created +
    audioEvent(1, 2, 3) +
    event("interaction.status_update", { status: "in_progress" }) +
    audioEvent(4, 5, 6, 7) +
    event("step.stop", { index: 0 }) +
    ended("completed") +
    DONE;

  // The network cuts the events anywhere, also inside a line.
  it("gives every audio byte in order, wherever the network cuts the events", async () => {
    for (const [name, text] of [
      ["LF", wire],
      ["CRLF", wire.replaceAll("\n", "\r\n")],
    ])
      for (const size of [1, 7, 64, wire.length * 2]) {
        const g = google();
        const result = say(g.deps);
        await Bun.sleep(0);
        const bytes = new TextEncoder().encode(text);
        for (let i = 0; i < bytes.length; i += size)
          g.calls[0].push(bytes.slice(i, i + size));
        g.calls[0].close();
        expect({
          name,
          size,
          ...(await drain(audioOf(await result))),
        }).toEqual({
          name,
          size,
          bytes: [1, 2, 3, 4, 5, 6, 7],
          error: null,
        });
      }
  });

  it("starts at the first audio, while Google still sends", async () => {
    const g = google();
    let settled = false;
    const result = say(g.deps).finally(() => (settled = true));
    await Bun.sleep(0);
    g.calls[0].push(created);
    await Bun.sleep(10);
    expect(settled).toBe(false);
    g.calls[0].push(audioEvent(1, 2));
    const reader = audioOf(await result).getReader();
    expect([...(await reader.read()).value!]).toEqual([1, 2]);
    g.calls[0].push(audioEvent(3, 4) + ended("completed"));
    g.calls[0].close();
    expect([...(await reader.read()).value!]).toEqual([3, 4]);
    expect((await reader.read()).done).toBe(true);
  });
});

// --- failures -----------------------------------------------------------------

const errorBody = (status: number, reason?: string) => ({
  error: {
    code: status,
    message: SAID,
    status: "X",
    ...(reason
      ? {
          details: [
            { "@type": "type.googleapis.com/google.rpc.Help" },
            { "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason },
          ],
        }
      : {}),
  },
});
const http = (status: number, body: unknown = errorBody(status)) =>
  Response.json(body, { status });

// Google puts the error object in an array on a streamed request.
it("names each refusal before the first audio, asks again only after an outage, and logs nothing Google said", async () => {
  const badKey = errorBody(400, "API_KEY_INVALID");
  const rows: [string, Answer, string, number][] = [
    ["bad key", http(400, badKey), "keyRejected", 1],
    ["bad key in an array", http(400, [badKey]), "keyRejected", 1],
    ["401", http(401), "keyRejected", 1],
    ["403", http(403), "keyRejected", 1],
    ["429", http(429), "quotaReached", 1],
    ["429 in an array", http(429, [errorBody(429)]), "quotaReached", 1],
    ["another 400", http(400), "rejected", 1],
    ["another 400 in an array", http(400, [errorBody(400)]), "rejected", 1],
    ["a retired model", http(404), "rejected", 1],
    ["400, not JSON", new Response(SAID, { status: 400 }), "rejected", 1],
    ["503", http(503), "failed", 2],
    ["500, not JSON", new Response(SAID, { status: 500 }), "failed", 2],
    ["unreachable", "unreachable", "failed", 2],
  ];
  for (const [name, answer, failure, requests] of rows) {
    const lines = captureConsole();
    const g = google([answer]);
    const result = await say(g.deps);
    restoreConsole?.();
    expect({ name, asked: g.asked(), result }).toMatchObject({
      name,
      asked: requests,
      result: { ok: false, failure },
    });
    if (answer instanceof Response)
      expect({ name, result }).toMatchObject({
        name,
        result: { status: answer.status },
      });
    const everything = JSON.stringify(result) + lines.join("\n");
    expect({ name, leak: everything.includes("isomux-private") }).toEqual({
      name,
      leak: false,
    });
    expect({ name, leak: everything.includes(KEY) }).toEqual({
      name,
      leak: false,
    });
  }
});

it("reads the text when the second request after an outage works", async () => {
  for (const first of ["unreachable", http(503)] as const) {
    const g = google([first, "stream"]);
    const result = say(g.deps);
    while (g.calls.length === 0) await Bun.sleep(1);
    g.calls[0].push(audioEvent(1, 2) + ended("completed"));
    g.calls[0].close();
    expect(await drain(audioOf(await result))).toEqual({
      bytes: [1, 2],
      error: null,
    });
    expect(g.asked()).toBe(2);
  }
});

// The 200 is already out, so the event decides, not the HTTP status.
it("a stream that fails before any audio is a failure, and a quota is named and costs no second request", async () => {
  for (const [wire, failure] of [
    [created + inBandError("resource_exhausted"), "quotaReached"],
    [created + inBandError("gateway_timeout"), "failed"],
    [created + ended("failed"), "failed"],
    [created + ended("incomplete"), "failed"],
    // Completed, but there is nothing to hear.
    [created + ended("completed") + DONE, "failed"],
    [created, "failed"],
  ] as const) {
    const lines = captureConsole();
    const g = google();
    const result = say(g.deps);
    let answered = 0;
    let settled = false;
    void result.finally(() => (settled = true)).catch(() => {});
    // Any further request gets the same stream.
    while (!settled) {
      for (; answered < g.calls.length; answered++) {
        g.calls[answered].push(wire);
        g.calls[answered].close();
      }
      await Bun.sleep(1);
    }
    restoreConsole?.();
    expect({ wire, result: await result }).toMatchObject({
      wire,
      result: { ok: false, failure },
    });
    if (failure === "quotaReached") expect(g.asked()).toBe(1);
    expect(lines.join("\n")).not.toContain("isomux-private");
  }
});

// Bun writes the message of an error that ends a response body to the server
// log, so the stream's error must carry none of Google's text.
it("after the first audio, every end but completed gives the audio that came and then a clean error", async () => {
  const heard = created + audioEvent(1, 2) + audioEvent(3, 4);
  for (const [name, wire, end] of [
    ["incomplete", heard + ended("incomplete") + DONE, "close"],
    ["failed", heard + ended("failed"), "close"],
    ["cancelled", heard + ended("cancelled"), "close"],
    ["in-band error", heard + inBandError("gateway_timeout"), "close"],
    ["no completed event", heard, "close"],
    ["cut off", heard, "cut"],
  ] as const) {
    const lines = captureConsole();
    const g = google();
    const result = say(g.deps);
    await Bun.sleep(0);
    g.calls[0].push(wire);
    const reading = drain(audioOf(await result));
    // A cut drops what the body still holds, so let the reader take it first.
    await Bun.sleep(5);
    g.calls[0][end]();
    const { bytes, error } = await reading;
    restoreConsole?.();
    expect({ name, bytes, failed: error instanceof Error }).toEqual({
      name,
      bytes: [1, 2, 3, 4],
      failed: true,
    });
    const told = Bun.inspect(error) + lines.join("\n");
    expect({ name, leak: told.includes("isomux-private") }).toEqual({
      name,
      leak: false,
    });
    // One request: audio was already heard.
    expect(g.asked()).toBe(1);
  }
});

// --- time limits --------------------------------------------------------------

describe("time limits", () => {
  it("no audio in time is a failure that ends the call and is not asked again, also while other events come", async () => {
    for (const answer of ["silence", "stream"] as const) {
      const g = google([answer], { firstAudioMs: 60 });
      const result = say(g.deps);
      const beat = setInterval(
        () =>
          g.calls[0]?.push(
            event("interaction.status_update", { status: "in_progress" }),
          ),
        10,
      );
      try {
        expect({ answer, result: await result }).toMatchObject({
          answer,
          result: { ok: false, failure: "failed" },
        });
      } finally {
        clearInterval(beat);
      }
      expect({ answer, asked: g.asked() }).toEqual({ answer, asked: 1 });
      if (answer === "stream") expect(g.calls[0].ended()).toBe(true);
    }
  });

  it("a Google that goes quiet after the first audio errors the stream and ends the call", async () => {
    const g = google(["stream"], { stallMs: 60 });
    const result = say(g.deps);
    await Bun.sleep(0);
    g.calls[0].push(audioEvent(1, 2));
    const { bytes, error } = await drain(audioOf(await result));
    expect(bytes).toEqual([1, 2]);
    expect(error).toBeInstanceOf(Error);
    expect(g.calls[0].ended()).toBe(true);
  });

  // The phone's network, not Google, is slow: nobody waits on Google then.
  it("a listener that does not read is not a stall", async () => {
    const g = google(["stream"], { stallMs: 40, firstAudioMs: 40 });
    const result = say(g.deps);
    await Bun.sleep(0);
    g.calls[0].push(audioEvent(1, 2));
    const audio = audioOf(await result);
    await Bun.sleep(200);
    // Also between two reads: the wait for the first one is over.
    const reader = audio.getReader();
    expect((await reader.read()).value).toEqual(new Uint8Array([1, 2]));
    reader.releaseLock();
    await Bun.sleep(200);
    g.calls[0].push(audioEvent(3, 4) + ended("completed"));
    g.calls[0].close();
    expect(await drain(audio)).toEqual({ bytes: [3, 4], error: null });
  });
});

// --- Stop ---------------------------------------------------------------------

describe("Stop ends the call to Google", () => {
  it("before the first audio, and no second request follows", async () => {
    const stop = new AbortController();
    const g = google();
    const result = say(g.deps, { signal: stop.signal });
    await Bun.sleep(0);
    g.calls[0].push(created);
    stop.abort();
    const outcome = await result.catch(() => ({ ok: false }));
    expect(outcome.ok).toBe(false);
    expect(g.calls[0].ended()).toBe(true);
    await Bun.sleep(20);
    expect(g.asked()).toBe(1);
  });

  it("after it, by the request's signal or by a cancel of the audio", async () => {
    for (const how of ["signal", "cancel"] as const) {
      const stop = new AbortController();
      const g = google();
      const result = say(g.deps, { signal: stop.signal });
      await Bun.sleep(0);
      g.calls[0].push(audioEvent(1, 2));
      const audio = audioOf(await result);
      expect({ how, ended: g.calls[0].ended() }).toEqual({ how, ended: false });
      if (how === "signal") stop.abort();
      else await audio.cancel();
      await Bun.sleep(5);
      expect({ how, ended: g.calls[0].ended() }).toEqual({ how, ended: true });
    }
  });
});
