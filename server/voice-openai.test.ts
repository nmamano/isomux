// speakOpenAI (task 29f0c0b1): a live voice model reads one text in one
// WebSocket session, and its sound becomes a stream of PCM. The first audio
// decides, as for Google (voice-google.test.ts). OpenAI is a local WebSocket
// server that sends the events seen on its Realtime API (2026-12-24), so the
// handshake, the close codes and the aborts are those of Bun's own socket.

import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import type { ServerWebSocket } from "bun";
import { speakOpenAI, type SpeakOpenAIDeps } from "./voice-openai.ts";
import type { SpeechResult } from "./voice-speech.ts";
import {
  captureConsole,
  linesOf,
  restoreConsole,
} from "./test-support/console-lines.ts";
import { OPENAI_SPEAK_MODEL, SPEECH_SAMPLE_RATE } from "../shared/voice.ts";

const KEY = "sk-proj-VoIcEtEsTkEy29f0c0b1";
// What OpenAI's error text can hold: the key and the organization.
const SAID = `Incorrect API key provided: ${KEY} of org-isomux-private-77.`;

const PROXY_NAMES = ["HTTPS_PROXY", "https_proxy", "NO_PROXY", "no_proxy"];
const proxyEnv = PROXY_NAMES.map((name) => [name, process.env[name]] as const);
const clearProxyEnv = () => PROXY_NAMES.forEach((n) => delete process.env[n]);
let servers: { stop(force: boolean): unknown }[] = [];
let logged: string[] = [];
beforeEach(() => {
  clearProxyEnv();
  logged = captureConsole();
});
afterEach(() => {
  jest.useRealTimers();
  restoreConsole();
  clearProxyEnv();
  for (const [name, value] of proxyEnv)
    if (value !== undefined) process.env[name] = value;
  for (const server of servers) void server.stop(true);
  servers = [];
});

// Waits on a real timer, also in a test with fake ones: Bun.sleep hangs there.
// The sockets stay real too.
const realTimeout = setTimeout;
async function until(what: string, done: () => boolean) {
  for (let i = 0; i < 400; i++) {
    if (done()) return;
    await new Promise<void>((resolve) => void realTimeout(resolve, 5));
  }
  throw new Error(`never: ${what}`);
}

// --- OpenAI's side ------------------------------------------------------------

type Sent = Record<string, unknown> & { type: string };
interface Session {
  headers: Headers;
  got: Sent[];
  // Whether our side, or this one, closed the socket.
  over: boolean;
  send(event: object): void;
  close(code: number): void;
}
// What a session does: at its start, and when it is asked for the reading.
interface Script {
  open?(s: Session): void;
  read?(s: Session): void;
  // The handshake gets no answer.
  hang?: boolean;
}

const audio = (...bytes: number[]) => ({
  type: "response.output_audio.delta",
  delta: Buffer.from(bytes).toString("base64"),
});
const done = (status: string, details: object | null = null) => ({
  type: "response.done",
  response: { status, status_details: details },
});
const errorEvent = (type: string, code: string) => ({
  type: "error",
  error: { type, code, message: SAID },
});
const failedWith = (type: string, code: string) =>
  done("failed", { type: "failed", error: { type, code, message: SAID } });
const says =
  (...events: object[]): Script["read"] =>
  (s) =>
    events.forEach((e) => s.send(e));

// Each session takes the next script; the last one repeats.
function openai(scripts: Script[], timers: Partial<SpeakOpenAIDeps> = {}) {
  const sessions: Session[] = [];
  const opened: { url: string; proxy?: string }[] = [];
  // The types of the events that reached our side.
  const received: string[] = [];
  const scriptOf = (n: number) => scripts[Math.min(n, scripts.length - 1)];
  const server = Bun.serve<{ n: number; headers: Headers; session?: Session }>({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req, srv) {
      const n = Number(new URL(req.url).searchParams.get("n"));
      if (scriptOf(n).hang) return new Promise<Response>(() => {});
      srv.upgrade(req, { data: { n, headers: req.headers } });
      return undefined;
    },
    websocket: {
      open(ws) {
        const session = sessionOf(ws);
        ws.data.session = session;
        sessions.push(session);
        const { open } = scriptOf(ws.data.n);
        if (open) open(session);
        else session.send({ type: "session.created", session: {} });
      },
      message(ws, data) {
        const event = JSON.parse(String(data)) as Sent;
        ws.data.session!.got.push(event);
        if (event.type === "response.create")
          scriptOf(ws.data.n).read?.(ws.data.session!);
      },
      close(ws) {
        ws.data.session!.over = true;
      },
    },
  });
  const sessionOf = (ws: ServerWebSocket<{ headers: Headers }>): Session => ({
    headers: ws.data.headers,
    got: [],
    over: false,
    send: (event) => void ws.send(JSON.stringify(event)),
    close: (code) => ws.close(code, SAID),
  });
  servers.push(server);
  const deps: SpeakOpenAIDeps = {
    ...timers,
    openSocket: (url, { headers, proxy }) => {
      const n = opened.push({ url, ...(proxy ? { proxy } : {}) }) - 1;
      const local = `ws://127.0.0.1:${server.port}/?n=${n}`;
      const socket = new WebSocket(local, {
        headers,
      } as unknown as string[]);
      socket.addEventListener("message", ({ data }) => {
        received.push((JSON.parse(String(data)) as Sent).type);
      });
      return socket;
    },
  };
  return { deps, sessions, opened, received };
}

const say = (
  deps: SpeakOpenAIDeps,
  over: { text?: string; signal?: AbortSignal } = {},
) =>
  speakOpenAI(
    {
      key: KEY,
      text: over.text ?? "Read this.",
      voice: "cedar",
      signal: over.signal ?? new AbortController().signal,
    },
    deps,
  );

function audioOf(result: SpeechResult) {
  if (!result.ok) throw new Error(`no audio: ${result.failure}`);
  return result.audio;
}

// Every byte up to the end, and the error that ended it.
async function drain(from: ReadableStream<Uint8Array>) {
  const bytes: number[] = [];
  const reader = from.getReader();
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

const voiceLines = () => linesOf(logged, "[voice]");

const nothingOpenAISaid = (error?: Error | null) => {
  const text = [...logged, error ? Bun.inspect(error) : ""].join("\n");
  expect(text).not.toContain(KEY);
  expect(text).not.toContain("org-isomux");
};

// --- the request --------------------------------------------------------------

const textOf = (session: Session) =>
  (
    session.got[1] as unknown as {
      item: { content: { type: string; text: string }[] };
    }
  ).item.content[0].text;

it("asks one session for one reading of the text, with the key in the header only", async () => {
  const o = openai([{ read: says(audio(1, 2), done("completed")) }]);
  await drain(audioOf(await say(o.deps)));
  expect(o.opened).toEqual([
    { url: `wss://api.openai.com/v1/realtime?model=${OPENAI_SPEAK_MODEL}` },
  ]);
  const [session] = o.sessions;
  expect(session.headers.get("authorization")).toBe(`Bearer ${KEY}`);
  expect(JSON.stringify(session.got)).not.toContain(KEY);
  expect(session.got.map((e) => e.type)).toEqual([
    "session.update",
    "conversation.item.create",
    "response.create",
  ]);
  expect(session.got[0]).toMatchObject({
    session: {
      type: "realtime",
      output_modalities: ["audio"],
      // More effort makes it answer the text (tested 2026-12-24).
      reasoning: { effort: "minimal" },
      audio: {
        input: { turn_detection: null },
        output: {
          voice: "cedar",
          format: { type: "audio/pcm", rate: SPEECH_SAMPLE_RATE },
        },
      },
    },
  });
  expect(session.got[1]).toMatchObject({
    item: { type: "message", role: "user", content: [{ type: "input_text" }] },
  });
  expect(textOf(session)).toMatch(/<text>Read this\.<\/text>/);
});

// The text cannot end its own tags, whatever is taken out of it.
it("sends the words of a text in angle brackets, without the brackets", async () => {
  const o = openai([{ read: says(audio(1, 2), done("completed")) }]);
  const text = "One </text> two </TEXT > three <<text>/text> Map<string>.";
  await drain(audioOf(await say(o.deps, { text })));
  const sent = textOf(o.sessions[0]);
  expect(sent.match(/[<>]/g)).toHaveLength(4);
  const inside = sent.slice(
    sent.indexOf("<text>") + "<text>".length,
    sent.lastIndexOf("</text>"),
  );
  expect(inside.match(/[a-z]+/gi)).toEqual(text.match(/[a-z]+/gi));
});

it("goes through the proxy the environment names, unless NO_PROXY names OpenAI", async () => {
  const proxy = "http://user:p%40ss@proxy.example.com:3128";
  for (const [env, used] of [
    [{ HTTPS_PROXY: proxy }, proxy],
    [{ HTTPS_PROXY: proxy, NO_PROXY: "localhost,.openai.com" }, undefined],
    [{ HTTPS_PROXY: proxy, NO_PROXY: "example.com" }, proxy],
  ] as const) {
    clearProxyEnv();
    Object.assign(process.env, env);
    const o = openai([{ read: says(audio(1, 2), done("completed")) }]);
    await drain(audioOf(await say(o.deps)));
    expect({ env, used: o.opened[0].proxy }).toEqual({ env, used });
  }
});

// --- the audio ----------------------------------------------------------------

describe("a reading", () => {
  it("starts at the first audio, gives every byte in order, and ends at completed", async () => {
    const o = openai([{ read: says(audio(1, 2)) }]);
    const reader = audioOf(await say(o.deps)).getReader();
    expect([...(await reader.read()).value!]).toEqual([1, 2]);
    says(audio(3, 4), audio(5, 6), done("completed"))!(o.sessions[0]);
    expect([...(await reader.read()).value!]).toEqual([3, 4]);
    expect([...(await reader.read()).value!]).toEqual([5, 6]);
    expect((await reader.read()).done).toBe(true);
    expect(o.opened).toHaveLength(1);
    expect(voiceLines()).toEqual([]);
    nothingOpenAISaid();
  });

  it("closes the session when OpenAI has sent all, while the listener still has it to take", async () => {
    const o = openai([
      { read: says(audio(1, 2), audio(3, 4), done("completed")) },
    ]);
    const stream = audioOf(await say(o.deps));
    await until("the session is closed", () => o.sessions[0].over);
    expect(await drain(stream)).toEqual({ bytes: [1, 2, 3, 4], error: null });
  });
});

// --- failures -----------------------------------------------------------------

describe("a failure before the first audio", () => {
  // The kind the member reads, and how many sessions it took.
  for (const [name, script, failure, sessions] of [
    [
      "a bad key",
      {
        open: (s) => {
          s.send(errorEvent("invalid_request_error", "invalid_api_key"));
          s.close(3000);
        },
      },
      "keyRejected",
      1,
    ],
    [
      "a key with no credit",
      {
        open: (s) => {
          s.send(errorEvent("insufficient_quota", "credit_balance_exhausted"));
          s.close(1013);
        },
      },
      "quotaReached",
      1,
    ],
    [
      "a rate limit",
      { read: says(errorEvent("tokens", "rate_limit_exceeded")) },
      "quotaReached",
      1,
    ],
    [
      "a rate limit in the response",
      { read: says(failedWith("tokens", "rate_limit_exceeded")) },
      "quotaReached",
      1,
    ],
    [
      "a retired model",
      {
        open: (s) => {
          s.send(errorEvent("invalid_request_error", "model_not_found"));
          s.close(4004);
        },
      },
      "rejected",
      1,
    ],
    [
      "a filtered text",
      {
        read: says(
          done("incomplete", { type: "incomplete", reason: "content_filter" }),
        ),
      },
      "rejected",
      1,
    ],
    [
      "an outage event",
      { read: says(errorEvent("server_error", "server_error")) },
      "failed",
      2,
    ],
    [
      "an outage in the response",
      { read: says(failedWith("server_error", "server_error")) },
      "failed",
      2,
    ],
    ["a lost connection", { read: (s) => s.close(1011) }, "failed", 2],
    [
      "a completed reading with no sound",
      { read: says(done("completed")) },
      "failed",
      2,
    ],
  ] as [string, Script, string, number][]) {
    it(`${name} is ${failure} after ${sessions}`, async () => {
      const o = openai([script]);
      expect(await say(o.deps)).toEqual({ ok: false, failure } as SpeechResult);
      expect(o.opened).toHaveLength(sessions);
      await until("all closed", () => o.sessions.every((s) => s.over));
      expect(voiceLines()).toEqual([expect.stringContaining("OpenAI")]);
      nothingOpenAISaid();
    });
  }

  it("a second session after an outage reads the text, and the first one is closed", async () => {
    const o = openai([
      { read: says(errorEvent("server_error", "server_error")) },
      { read: says(audio(7, 8)) },
    ]);
    const stream = audioOf(await say(o.deps));
    // The second session is still open: the first closed on its own.
    await until("the first is closed", () => o.sessions[0].over);
    expect(o.sessions[1].over).toBe(false);
    says(done("completed"))!(o.sessions[1]);
    expect(await drain(stream)).toEqual({ bytes: [7, 8], error: null });
  });

  // After a refused session.update OpenAI goes on in its default voice, without
  // the rules (seen 2026-12-24).
  it("no sound that follows an error is heard", async () => {
    const o = openai([
      {
        read: says(
          errorEvent("invalid_request_error", "invalid_value"),
          audio(1, 2),
          done("completed"),
        ),
      },
    ]);
    expect(await say(o.deps)).toEqual({ ok: false, failure: "rejected" });
    expect(o.opened).toHaveLength(1);
  });
});

// --- a break after some sound --------------------------------------------------

const heardText = (delta: string) => ({
  type: "response.output_audio_transcript.delta",
  delta,
});
const [ONE, TWO, THREE, FOUR] = [
  "The first sentence is about the login form, and about the button that sends it to the office. ",
  "The second one says that the total is $1,284.50, up 12.5% from March, and that nobody has to act. ",
  "The third asks if you can look at the café list before Friday, because the printer needs it then! ",
  "The fourth one closes the reply, and it says that all of the tests are green on the last commit.",
];
const REPLY = ONE + TWO + THREE + FOUR;
// What the text between the tags is.
const askedOf = (session: Session) =>
  /<text>([^]*)<\/text>/.exec(textOf(session))![1];
const breaks = (said: string, end: Script["read"]): Script => ({
  read: (s) => {
    says(audio(1, 2), heardText(said), audio(3, 4))!(s);
    end?.(s);
  },
});
const theRest: Script = { read: says(audio(5, 6), done("completed")) };
// On fake timers, so a slow machine is not silence.
const SILENCE_MS = 250;

describe("a break after some sound", () => {
  for (const [name, end] of [
    ["an outage event", says(errorEvent("server_error", "server_error"))],
    [
      "an outage in the response",
      says(failedWith("server_error", "server_error")),
    ],
    [
      "the token limit",
      says(done("incomplete", { reason: "max_output_tokens" })),
    ],
    ["a cancel", says(done("cancelled", { reason: "client_cancelled" }))],
    ["a close with no end", (s) => s.close(1000)],
    ["a lost connection", (s) => s.close(1011)],
    ["silence", undefined],
  ] as [string, Script["read"]][]) {
    it(`${name}: a second session reads the rest, in the same stream`, async () => {
      jest.useFakeTimers();
      const o = openai(
        [
          breaks(ONE + TWO + THREE.slice(0, 20), end),
          { read: says(audio(5, 6)) },
        ],
        { silenceMs: SILENCE_MS },
      );
      const reader = audioOf(await say(o.deps, { text: REPLY })).getReader();
      const bytes: number[] = [];
      const readTo = async (length: number) => {
        while (bytes.length < length)
          bytes.push(...(await reader.read()).value!);
      };
      await readTo(4);
      // The others end with no help from the clock.
      if (!end) jest.advanceTimersByTime(SILENCE_MS);
      await readTo(6);
      expect(bytes).toEqual([1, 2, 3, 4, 5, 6]);
      expect(askedOf(o.sessions[1])).toBe(TWO + THREE + FOUR);
      // The second one is still open: the first closed on its own.
      await until("the first is closed", () => o.sessions[0].over);
      says(done("completed"))!(o.sessions[1]);
      expect((await reader.read()).done).toBe(true);
      expect(o.opened).toHaveLength(2);
      expect(voiceLines()).toEqual([expect.any(String)]);
      nothingOpenAISaid();
    });
  }

  // The transcript runs ahead of the sound, by a length that nobody promises:
  // the rest starts some letters before it, at the start of a sentence.
  const zh = "第一句话说的是登录表单的问题和它的解决办法。";
  const long = "\u{1F600}\uFB03".repeat(60) + " is one long word. ";
  for (const [name, text, said, rest] of [
    ["near the start", REPLY, ONE.slice(0, 50), REPLY],
    ["with no transcript", REPLY, "", REPLY],
    [
      "in the last sentence",
      REPLY,
      ONE + TWO + THREE + FOUR.slice(0, 20),
      THREE + FOUR,
    ],
    ["after the last word", REPLY, REPLY, FOUR],
    [
      "in other case, accents and marks",
      REPLY,
      (ONE + TWO + THREE + FOUR.slice(0, 20))
        .toUpperCase()
        .normalize("NFD")
        .replace(/[,.!]/g, ""),
      THREE + FOUR,
    ],
    ["in Chinese", zh.repeat(6), zh.repeat(5), zh.repeat(4)],
    [
      "after characters that change their length",
      long + REPLY,
      long + ONE + TWO + THREE.slice(0, 20),
      TWO + THREE + FOUR,
    ],
  ] as const) {
    it(`${name}: the rest starts where no word is lost`, async () => {
      const o = openai([breaks(said, (s) => s.close(1011)), theRest]);
      const stream = audioOf(await say(o.deps, { text }));
      expect(await drain(stream)).toEqual({
        bytes: [1, 2, 3, 4, 5, 6],
        error: null,
      });
      expect(askedOf(o.sessions[1])).toBe(rest);
    });
  }

  it("a transcript that came after the last sound is not counted as heard", async () => {
    const o = openai([
      breaks(ONE + TWO + THREE.slice(0, 20), (s) => {
        s.send(heardText(THREE.slice(20) + FOUR));
        s.close(1011);
      }),
      theRest,
    ]);
    await drain(audioOf(await say(o.deps, { text: REPLY })));
    expect(askedOf(o.sessions[1])).toBe(TWO + THREE + FOUR);
  });

  for (const [name, said, end] of [
    ["other words", "I cannot open pages.", (s) => s.close(1011)],
    ["words after the text", `${REPLY} And one more.`, (s) => s.close(1011)],
    ["a rate limit", ONE, says(errorEvent("tokens", "rate_limit_exceeded"))],
    [
      "a filtered text",
      ONE,
      says(done("incomplete", { reason: "content_filter" })),
    ],
  ] as [string, string, Script["read"]][]) {
    it(`${name}: all the sound that came, then an error, and no second session`, async () => {
      const o = openai([breaks(said, end), theRest]);
      const stream = audioOf(await say(o.deps, { text: REPLY }));
      // The end is here before the listener takes the sound.
      await until("closed", () => o.sessions[0].over);
      const { bytes, error } = await drain(stream);
      expect(bytes).toEqual([1, 2, 3, 4]);
      expect(error).not.toBeNull();
      expect(o.opened).toHaveLength(1);
      nothingOpenAISaid(error);
    });
  }

  it("a second break gives the sound of both, then an error", async () => {
    const o = openai([breaks(ONE, (s) => s.close(1011))]);
    const { bytes, error } = await drain(
      audioOf(await say(o.deps, { text: REPLY })),
    );
    expect(bytes).toEqual([1, 2, 3, 4, 1, 2, 3, 4]);
    expect(error).not.toBeNull();
    expect(o.opened).toHaveLength(2);
    await until("closed", () => o.sessions.every((s) => s.over));
    nothingOpenAISaid(error);
  });

  it("the rest is read also when the first sound took a second session", async () => {
    const o = openai([
      { read: (s) => s.close(1011) },
      breaks(ONE, (s) => s.close(1011)),
      theRest,
    ]);
    expect(await drain(audioOf(await say(o.deps, { text: REPLY })))).toEqual({
      bytes: [1, 2, 3, 4, 5, 6],
      error: null,
    });
    expect(o.opened).toHaveLength(3);
  });

  it("a slow first sound is not silence, nor is a long reading", async () => {
    jest.useFakeTimers();
    const o = openai(
      [
        { read: says({ type: "response.created" }) },
        { read: says(audio(9, 9), done("completed")) },
      ],
      { silenceMs: SILENCE_MS },
    );
    const result = say(o.deps);
    await until("the wait for the first sound", () =>
      o.received.includes("response.created"),
    );
    jest.advanceTimersByTime(2 * SILENCE_MS);
    const [session] = o.sessions;
    session.send(audio(1, 2));
    const reader = audioOf(await result).getReader();
    const heard = async () => [...((await reader.read()).value ?? [])];
    expect(await heard()).toEqual([1, 2]);
    // Each wait is inside the limit, and together they are past it.
    for (const piece of [
      [3, 4],
      [5, 6],
      [7, 8],
    ]) {
      jest.advanceTimersByTime(SILENCE_MS - 1);
      session.send(audio(...piece));
      expect(await heard()).toEqual(piece);
    }
    session.send(done("completed"));
    expect((await reader.read()).done).toBe(true);
    expect(o.opened).toHaveLength(1);
  });
});

// --- time limits --------------------------------------------------------------

describe("time limits", () => {
  it("no audio in time is a failure with no second session, at each step", async () => {
    for (const [name, script] of [
      ["no handshake", { hang: true }],
      ["no session", { open: () => {} }],
      ["no sound", { read: says({ type: "response.created" }) }],
    ] as [string, Script][]) {
      const o = openai([script], { firstAudioMs: 60 });
      expect({ name, result: await say(o.deps) }).toEqual({
        name,
        result: { ok: false, failure: "failed" },
      });
      expect(o.opened).toHaveLength(1);
      await until("closed", () => o.sessions.every((s) => s.over));
    }
  });

  it("an OpenAI that goes quiet after the first audio errors the stream and ends the session", async () => {
    const o = openai([{ read: says(audio(1, 2)) }], { stallMs: 40 });
    const { bytes, error } = await drain(audioOf(await say(o.deps)));
    expect(bytes).toEqual([1, 2]);
    expect(error).not.toBeNull();
    await until("closed", () => o.sessions[0].over);
  });

  it("a listener that does not read is not a stall", async () => {
    jest.useFakeTimers();
    const o = openai([{ read: says(audio(1, 2), audio(3, 4)) }], {
      stallMs: 40,
    });
    const stream = audioOf(await say(o.deps));
    jest.advanceTimersByTime(120);
    says(done("completed"))!(o.sessions[0]);
    expect(await drain(stream)).toEqual({ bytes: [1, 2, 3, 4], error: null });
  });
});

// --- Stop ---------------------------------------------------------------------

describe("Stop ends the session", () => {
  it("before the first audio, with no second session and nothing in the log", async () => {
    for (const [name, script] of [
      ["in the handshake", { hang: true }],
      ["before the sound", { read: () => {} }],
    ] as [string, Script][]) {
      const leave = new AbortController();
      const o = openai([script]);
      const result = say(o.deps, { signal: leave.signal });
      await until("asked", () =>
        script.hang
          ? o.opened.length === 1
          : (o.sessions[0]?.got.length ?? 0) === 3,
      );
      leave.abort();
      expect({ name, result: await result }).toEqual({
        name,
        result: { ok: false, failure: "failed" },
      });
      await until("closed", () => o.sessions.every((s) => s.over));
      expect(o.opened).toHaveLength(1);
      expect(voiceLines()).toEqual([]);
      nothingOpenAISaid();
    }
  });

  it("around a break: no session opens after it, and the open one is closed", async () => {
    for (const [name, sessions, lines] of [
      ["before the listener comes to the break", 1, []],
      ["while the second session has no sound", 2, [expect.any(String)]],
    ] as [string, number, string[]][]) {
      logged.length = 0;
      const leave = new AbortController();
      const o = openai([breaks(ONE, (s) => s.close(1011)), { read: () => {} }]);
      const reader = audioOf(
        await say(o.deps, { text: REPLY, signal: leave.signal }),
      ).getReader();
      await reader.read();
      await until("the break", () => o.sessions[0].over);
      await Bun.sleep(20);
      let last: Promise<unknown> | null = null;
      if (sessions === 2) {
        await reader.read();
        last = reader.read().catch(() => null);
        await until("asked", () => o.sessions[1]?.got.length === 3);
      }
      leave.abort();
      await (last ?? reader.read().catch(() => null));
      await until("closed", () => o.sessions.every((s) => s.over));
      expect({
        name,
        opened: o.opened.length,
        lines: voiceLines(),
      }).toEqual({ name, opened: sessions, lines });
      nothingOpenAISaid();
    }
  });

  it("a listener that has left opens no session", async () => {
    const o = openai([{ read: says(audio(1, 2), done("completed")) }]);
    expect(await say(o.deps, { signal: AbortSignal.abort() })).toEqual({
      ok: false,
      failure: "failed",
    });
    expect(o.opened).toHaveLength(0);
  });

  it("after the first audio, by the request's signal or by a cancel of the audio, and drops the sound that waits", async () => {
    for (const how of ["signal", "cancel"] as const) {
      const leave = new AbortController();
      const o = openai([{ read: says(audio(1, 2), audio(3, 4)) }]);
      const reader = audioOf(
        await say(o.deps, { signal: leave.signal }),
      ).getReader();
      expect([...(await reader.read()).value!]).toEqual([1, 2]);
      await Bun.sleep(20);
      expect({ how, over: o.sessions[0].over }).toEqual({ how, over: false });
      if (how === "signal") leave.abort();
      else await reader.cancel();
      const rest = await reader.read().catch(() => ({ value: undefined }));
      expect({ how, rest: rest.value }).toEqual({ how, rest: undefined });
      await until("closed", () => o.sessions[0].over);
      expect(voiceLines()).toEqual([]);
      nothingOpenAISaid();
    }
  });
});
