// Read aloud on Google or OpenAI (task 29f0c0b1), through SpeakButton: with the
// member's voiceOutput on one of them, POST /api/voice/speak streams PCM and the
// page plays it as it comes. Stop ends it all and one reply plays at a time. A
// failure lets the sound that came play to its end, then shows a line that
// offers the browser voices, never silence.
import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import { setUpDomTestFile, stubGlobal } from "../test-support/dom.ts";
import { dataChips } from "../test-support/data-values.ts";

setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const { SpeakButton } = await import("./SpeakButton.tsx");
const { asMember, onLanguage, selfUserRecord, withOfficeVoice } =
  await import("../test-support/language-fixture.tsx");
const { setApiShim } = await import("../api.ts");
const { createElement, Fragment } = await import("react");
const { DEFAULT_VOICE_NAMES, SPEECH_SAMPLE_RATE, MAX_SPEAK_WEIGHT } =
  await import("../../shared/voice.ts");
const { splitSpeechChunks } = await import("../voice-output.ts");
const { setRecording, setRecordingRules } =
  await import("../recording-mode.ts");

type VoiceOutput = import("../../shared/voice.ts").VoiceOutput;
type VoiceName = import("../../shared/voice.ts").VoiceName;

// --- the office's side: one call per part ---------------------------------------

class SpeakCall {
  readonly text: string;
  readonly provider: unknown;
  readonly voice: unknown;
  readonly signal: AbortSignal | null | undefined;
  private controller!: ReadableStreamDefaultController<Uint8Array>;
  private settle!: (res: Response) => void;
  readonly answer: Promise<Response>;
  constructor(init: RequestInit | undefined) {
    const body = JSON.parse(init?.body as string) as Record<string, string>;
    this.text = body.text;
    this.provider = body.provider;
    this.voice = body.voice;
    this.signal = init?.signal;
    this.answer = new Promise((resolve, reject) => {
      this.settle = resolve;
      this.signal?.addEventListener("abort", () => {
        const aborted = new DOMException("aborted", "AbortError");
        reject(aborted);
        try {
          this.controller.error(aborted);
        } catch {
          // Already ended.
        }
      });
    });
  }
  start() {
    this.settle(
      new Response(
        new ReadableStream<Uint8Array>({
          start: (c) => void (this.controller = c),
        }),
      ),
    );
  }
  send(bytes: Uint8Array) {
    this.controller.enqueue(bytes);
  }
  end() {
    this.controller.close();
  }
  cut() {
    this.controller.error(new TypeError("network error"));
  }
  refuse(res: Response) {
    this.settle(res);
  }
}

let speakCalls: SpeakCall[] = [];
let patches: unknown[] = [];
let browserTexts: string[] = [];
let browserCancels = 0;

const failure = (status: number, code: string, extra = {}) =>
  Response.json({ error: { code, message: "x", ...extra } }, { status });

// PCM samples as the route sends them: 16-bit little-endian.
const pcm = (samples: number[]) => {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  samples.forEach((s, i) => view.setInt16(i * 2, s, true));
  return bytes;
};
const seconds = (n: number) => new Uint8Array(n * SPEECH_SAMPLE_RATE * 2);

// --- the browser's side -----------------------------------------------------------

// happy-dom's EventTarget calls the on<type> property itself, bun's does not.
// This one calls each listener once, whichever a file gets.
class Emitter {
  private listeners: [string, (e: Event) => void][] = [];
  addEventListener(type: string, listener: (e: Event) => void) {
    this.listeners.push([type, listener]);
  }
  removeEventListener(type: string, listener: (e: Event) => void) {
    this.listeners = this.listeners.filter(
      ([t, l]) => t !== type || l !== listener,
    );
  }
  protected emit(type: string, handler: ((e: Event) => void) | null) {
    const e = new Event(type);
    handler?.(e);
    for (const [t, listener] of [...this.listeners])
      if (t === type) listener(e);
  }
}

class FakeSource extends Emitter {
  buffer: FakeBuffer | null = null;
  onended: ((e: Event) => void) | null = null;
  startsAt = Infinity;
  stopped = false;
  over = false;
  constructor(private readonly context: FakeAudioContext) {
    super();
  }
  get endsAt() {
    return this.startsAt + (this.buffer?.duration ?? 0);
  }
  connect() {}
  disconnect() {}
  start(when = 0) {
    // A start in the past plays at once.
    this.startsAt = Math.max(when, this.context.currentTime);
    this.context.sources.push(this);
  }
  stop() {
    this.stopped = true;
    this.finish();
  }
  finish() {
    if (this.over) return;
    this.over = true;
    this.emit("ended", this.onended);
  }
}

class FakeBuffer {
  private readonly data: Float32Array;
  readonly duration: number;
  constructor(
    channels: number,
    readonly length: number,
    readonly sampleRate: number,
  ) {
    if (length === 0 || channels !== 1)
      throw new DOMException("bad buffer", "NotSupportedError");
    this.data = new Float32Array(length);
    this.duration = length / sampleRate;
  }
  getChannelData() {
    return this.data;
  }
  copyToChannel(from: Float32Array) {
    this.data.set(from);
  }
}

let contexts: FakeAudioContext[] = [];
class FakeAudioContext extends Emitter {
  currentTime = 0;
  state = "suspended";
  onstatechange: ((e: Event) => void) | null = null;
  destination = {};
  sources: FakeSource[] = [];
  readonly sampleRate: number;
  constructor(options: { sampleRate?: number } = {}) {
    super();
    this.sampleRate = options.sampleRate ?? 48_000;
    contexts.push(this);
    // A browser reports "suspended" at first, also for a context made in a tap.
    queueMicrotask(() => {
      if (this.state === "suspended") this.become("running");
    });
  }
  become(state: string) {
    if (this.state === state || this.state === "closed") return;
    this.state = state;
    this.emit("statechange", this.onstatechange);
  }
  async resume() {
    await Promise.resolve();
    this.become("running");
  }
  close() {
    this.become("closed");
    return Promise.resolve();
  }
  createBuffer(channels: number, length: number, rate: number) {
    return new FakeBuffer(channels, length, rate);
  }
  createBufferSource() {
    return new FakeSource(this);
  }
  createGain() {
    return { gain: { value: 1 }, connect() {}, disconnect() {} };
  }
  // What is heard, in order.
  get heard() {
    return [...this.sources].sort((a, b) => a.startsAt - b.startsAt);
  }
}

function install(opts: { speechSynthesis: boolean }) {
  stubGlobal("AudioContext", FakeAudioContext);
  stubGlobal("fetch", (input: unknown, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.includes("/api/voice/speak"))
      return Promise.resolve(Response.json({}));
    const call = new SpeakCall(init);
    speakCalls.push(call);
    return call.answer;
  });
  stubGlobal(
    "SpeechSynthesisUtterance",
    class {
      lang = "";
      voice = null;
      onend = null;
      onerror = null;
      constructor(public text: string) {}
    },
  );
  stubGlobal(
    "speechSynthesis",
    opts.speechSynthesis
      ? {
          getVoices: () => [],
          speak: (u: { text: string }) => void browserTexts.push(u.text),
          cancel: () => void browserCancels++,
          addEventListener() {},
          removeEventListener() {},
        }
      : undefined,
  );
}

// The page's timers are fake, so that they run with the audio clock (play).
const realImmediate = setImmediate;
beforeEach(() => {
  speakCalls = [];
  patches = [];
  contexts = [];
  browserTexts = [];
  browserCancels = 0;
  jest.useFakeTimers();
  setApiShim(async (method, path, body) => {
    if (method === "PATCH" && path === "/api/me/preferences")
      patches.push(body);
    return undefined;
  });
});
afterEach(() => {
  jest.useRealTimers();
  setApiShim(null);
  delete (navigator as { audioSession?: unknown }).audioSession;
});

async function settle() {
  for (let i = 0; i < 3; i++)
    await act(async () => {
      await new Promise<void>((r) => realImmediate(() => r()));
    });
}

// Lets the audio clock and the page's timers run on together.
async function play(secs: number) {
  for (let i = 0; i < secs; i++) {
    await act(async () => {
      for (const context of contexts) {
        if (context.state !== "running") continue;
        context.currentTime += 1;
        for (const source of context.heard)
          if (source.endsAt <= context.currentTime) source.finish();
      }
      jest.advanceTimersByTime(1000);
      await new Promise<void>((r) => realImmediate(() => r()));
    });
  }
  await settle();
}

const during = async (fn: () => void) => {
  await act(async () => fn());
  await settle();
};

// --- the page ---------------------------------------------------------------------

// `member` (asMember) signs in a member instead of the owner; with
// withOfficeVoice as its state, the office has a default.
function page(
  texts: string[],
  voiceOutput: VoiceOutput | undefined,
  voiceName?: VoiceName,
  member?: Partial<ReturnType<typeof asMember>>,
) {
  const self = {
    ...selfUserRecord(null),
    ...member?.record,
    voiceOutput,
    voiceName,
  };
  return onLanguage(
    null,
    createElement(
      Fragment,
      null,
      ...texts.map((text, i) =>
        createElement(
          "div",
          { key: i, "data-reply": String(i) },
          createElement(SpeakButton, { getText: () => text }),
        ),
      ),
    ),
    { ...member?.state, users: new Map([[self.name.toLowerCase(), self]]) },
  );
}

function buttonOf(container: HTMLElement, reply = 0): HTMLButtonElement {
  const button = container.querySelector(`[data-reply="${reply}"] button`);
  if (!(button instanceof HTMLButtonElement)) throw new Error("no button");
  return button;
}

// The stop icon is the square; the speak icon has none.
const isStopShown = (button: HTMLButtonElement) =>
  button.querySelector("rect") !== null;

// Clicks Speak and lets the answer start.
async function speaking(
  text: string,
  voiceName?: VoiceName,
  opts: { speechSynthesis: boolean; engine?: VoiceOutput } = {
    speechSynthesis: true,
  },
) {
  install(opts);
  const view = render(page([text], opts.engine ?? "google", voiceName));
  const button = buttonOf(view.container);
  fireEvent.click(button);
  await settle();
  const alert = () => view.container.querySelector('[role="alert"]');
  return { view, button, alert };
}

const longReply = "This sentence is part of a long reply. ".repeat(300).trim();

// --- tests --------------------------------------------------------------------------

it("shows read aloud without speechSynthesis unless the member is on the browser voices", () => {
  install({ speechSynthesis: false });
  for (const [voiceOutput, shown] of [
    [undefined, false],
    ["browser", false],
    ["google", true],
    ["openai", true],
  ] as const) {
    const view = render(page(["Hi."], voiceOutput));
    expect({
      voiceOutput,
      shown: view.container.querySelector("button") !== null,
    }).toEqual({ voiceOutput, shown });
    view.unmount();
  }
});

// Task d1333d7b. Which of the two wins is shared/voice.test.ts.
describe("the office's default", () => {
  it("reads aloud for a member who has not picked, with the voice of its engine", async () => {
    install({ speechSynthesis: true });
    const office = {
      state: withOfficeVoice({ voiceOutput: "openai", voiceName: "cedar" }),
    };
    for (const [own, name, sent] of [
      [undefined, undefined, ["openai", "cedar"]],
      // A name the member kept from another engine does not hide the office's.
      [undefined, "Puck", ["openai", "cedar"]],
      ["google", "Puck", ["google", "Puck"]],
      ["browser", undefined, null],
    ] as const) {
      speakCalls = [];
      browserTexts = [];
      const view = render(page(["Hello."], own, name, office));
      fireEvent.click(buttonOf(view.container));
      await settle();
      expect({
        own,
        name,
        sent: speakCalls.map((c) => [c.provider, c.voice]),
        browser: browserTexts.length,
      }).toEqual({
        own,
        name,
        sent: sent ? [[...sent]] : [],
        browser: sent ? 0 : 1,
      });
      view.unmount();
    }
  });

  // One change by an owner reaches a member who is listening. The button of
  // the new engine cannot stop the sound of the old one.
  it("a change of engine stops what is read aloud, from the browser, between engines and back", async () => {
    install({ speechSynthesis: true });
    const on = (voiceOutput?: VoiceOutput) =>
      page(["Hello."], undefined, undefined, {
        state: withOfficeVoice(voiceOutput ? { voiceOutput } : {}),
      });
    const view = render(on());
    fireEvent.click(buttonOf(view.container));
    expect(browserTexts).toHaveLength(1);
    expect(isStopShown(buttonOf(view.container))).toBe(true);
    const cancelled = browserCancels;
    view.rerender(on("google"));
    await settle();
    expect(browserCancels).toBeGreaterThan(cancelled);
    expect(isStopShown(buttonOf(view.container))).toBe(false);

    for (const [i, next] of (["openai", undefined] as const).entries()) {
      fireEvent.click(buttonOf(view.container));
      await settle();
      await during(() => speakCalls[i].start());
      await during(() => speakCalls[i].send(seconds(2)));
      expect(contexts[i].sources).toHaveLength(1);
      view.rerender(on(next));
      await settle();
      expect({
        next,
        silent:
          contexts[i].state === "closed" || contexts[i].sources[0].stopped,
        aborted: speakCalls[i].signal?.aborted,
        stop: isStopShown(buttonOf(view.container)),
      }).toEqual({ next, silent: true, aborted: true, stop: false });
    }
    view.unmount();
  });
});

describe("playing", () => {
  // iOS plays only audio a tap started. At another rate the browser resamples
  // each piece on its own, which clicks at the joins.
  it("makes its audio context inside the click, at the rate of the speech", () => {
    install({ speechSynthesis: true });
    const view = render(page(["Hello there."], "google"));
    fireEvent.click(buttonOf(view.container));
    // No await: the click handler itself made it.
    expect(contexts.map((c) => c.sampleRate)).toEqual([SPEECH_SAMPLE_RATE]);
    view.unmount();
  });

  // The record holds one voice name: the other engine's gives the default.
  it("asks the member's engine for the reply in its voice, or in its default one", async () => {
    for (const [engine, picked, sent] of [
      ["google", "Puck", "Puck"],
      ["google", undefined, DEFAULT_VOICE_NAMES.google],
      ["google", "cedar", DEFAULT_VOICE_NAMES.google],
      ["openai", "cedar", "cedar"],
      ["openai", undefined, DEFAULT_VOICE_NAMES.openai],
      ["openai", "Puck", DEFAULT_VOICE_NAMES.openai],
    ] as const) {
      speakCalls = [];
      const { view } = await speaking("Hello there.", picked, {
        speechSynthesis: true,
        engine,
      });
      expect(speakCalls.map((c) => [c.text, c.provider, c.voice])).toEqual([
        ["Hello there.", engine, sent],
      ]);
      view.unmount();
    }
    expect(browserTexts).toEqual([]);
  });

  // The network cuts the bytes anywhere, also inside a sample.
  it("plays the samples as they come, one after the other, wherever the bytes are cut", async () => {
    const { view, button } = await speaking("Hello.");
    const samples = [0, 16384, -16384, 32767, -32768, 1, -1, 256, 8192];
    const bytes = pcm(samples);
    const [call] = speakCalls;
    await during(() => call.start());
    let at = 0;
    for (const size of [1, 2, 3, 1, 1, 7, 3]) {
      await during(() => call.send(bytes.slice(at, at + size)));
      at += size;
      // Heard at once: the stream is still open.
      if (at === 3) expect(contexts[0].sources.length).toBeGreaterThan(0);
    }
    expect(at).toBe(bytes.length);
    await during(() => call.end());

    const heard = contexts[0].heard;
    const values = heard.flatMap((s) => [...s.buffer!.getChannelData()]);
    expect(values).toHaveLength(samples.length);
    values.forEach((v, i) =>
      expect(Math.abs(v - samples[i] / 32768)).toBeLessThan(1e-4),
    );
    for (let i = 1; i < heard.length; i++)
      expect(Math.abs(heard[i].startsAt - heard[i - 1].endsAt)).toBeLessThan(
        1e-6,
      );
    expect(isStopShown(button)).toBe(true);
    await play(2);
    expect(isStopShown(button)).toBe(false);
    expect(contexts[0].state).toBe("closed");
    view.unmount();
  });

  it("keeps Stop until the last sound was heard, not until it arrived", async () => {
    const { view, button, alert } = await speaking("Hello.");
    await during(() => speakCalls[0].start());
    await during(() => {
      speakCalls[0].send(seconds(10));
      speakCalls[0].end();
    });
    await play(8);
    expect(isStopShown(button)).toBe(true);
    await play(4);
    expect(isStopShown(button)).toBe(false);
    expect(alert()).toBeNull();
    view.unmount();
  });

  it("goes on after a gap: late sound plays from now, and nothing overlaps", async () => {
    const { view, button } = await speaking("Hello.");
    await during(() => speakCalls[0].start());
    await during(() => speakCalls[0].send(seconds(1)));
    await play(5);
    expect(isStopShown(button)).toBe(true);
    const now = contexts[0].currentTime;
    await during(() => {
      speakCalls[0].send(seconds(1));
      speakCalls[0].send(seconds(1));
      speakCalls[0].end();
    });
    const late = contexts[0].heard.filter((s) => s.startsAt >= now);
    expect(late.reduce((sum, s) => sum + s.buffer!.duration, 0)).toBe(2);
    for (let i = 1; i < late.length; i++)
      expect(late[i].startsAt).toBeGreaterThanOrEqual(
        late[i - 1].endsAt - 1e-6,
      );
    await play(4);
    expect(isStopShown(button)).toBe(false);
    view.unmount();
  });

  // An iPhone on silent mutes a page unless its audio session says playback.
  it("takes the audio session for the time it plays", async () => {
    const audioSession = { type: "auto" };
    Object.defineProperty(navigator, "audioSession", {
      value: audioSession,
      configurable: true,
    });
    const { view, button } = await speaking("Hello.");
    expect(audioSession.type).toBe("playback");
    fireEvent.click(button);
    await settle();
    expect(audioSession.type).toBe("auto");
    view.unmount();
  });
});

describe("a reply longer than one request", () => {
  // Google sends sound about seven times faster than it plays, so the parts
  // wait: a member who stops early has not bought the rest.
  it("asks for the next part when little sound is left, and plays the parts in order", async () => {
    const { view, button } = await speaking(longReply);
    const parts = splitSpeechChunks(longReply, MAX_SPEAK_WEIGHT.google);
    expect(parts.length).toBe(3);
    const [first] = speakCalls;
    await during(() => first.start());
    // Little sound is left, but the first part still comes.
    await during(() => first.send(seconds(1)));
    expect(speakCalls).toHaveLength(1);
    await during(() => {
      first.send(seconds(59));
      // Half a sample at the end of a part is not the start of the next one.
      first.send(new Uint8Array([7]));
      first.end();
    });
    await play(20);
    expect(speakCalls).toHaveLength(1);
    await play(15);
    expect(speakCalls).toHaveLength(2);

    await during(() => speakCalls[1].start());
    await during(() => {
      speakCalls[1].send(seconds(10));
      speakCalls[1].end();
    });
    // 35 s are left: 25 of the first part and 10 of the second.
    expect(speakCalls).toHaveLength(2);
    await play(10);
    expect(speakCalls).toHaveLength(3);
    await during(() => speakCalls[2].start());
    await during(() => {
      speakCalls[2].send(seconds(5));
      speakCalls[2].end();
    });

    expect(speakCalls.map((c) => c.text)).toEqual(parts);
    const heard = contexts[0].heard;
    expect(heard.map((s) => s.buffer!.duration)).toEqual([1, 59, 10, 5]);
    expect(heard[2].buffer!.getChannelData()[0]).toBe(0);
    for (let i = 1; i < heard.length; i++)
      expect(heard[i].startsAt).toBeGreaterThanOrEqual(
        heard[i - 1].endsAt - 1e-6,
      );
    await play(25);
    expect(isStopShown(button)).toBe(true);
    await play(10);
    expect(isStopShown(button)).toBe(false);
    expect(contexts).toHaveLength(1);
    expect(speakCalls).toHaveLength(3);
    view.unmount();
  });
});

it("cuts a long reply at the limit of the engine that reads it", async () => {
  for (const engine of ["google", "openai"] as const) {
    speakCalls = [];
    const { view } = await speaking(longReply, undefined, {
      speechSynthesis: true,
      engine,
    });
    expect(speakCalls.map((c) => c.text)).toEqual([
      splitSpeechChunks(longReply, MAX_SPEAK_WEIGHT[engine])[0],
    ]);
    view.unmount();
  }
});

describe("the end of a playback", () => {
  // Every way out: the sound stops now, and the office stops its call.
  it("Stop, another reply, leaving the page and a taken audio device end the sound and the request", async () => {
    for (const way of ["stop", "other", "unmount", "device"] as const) {
      speakCalls = [];
      contexts = [];
      install({ speechSynthesis: true });
      const view = render(page(["First.", "Second."], "google"));
      const first = buttonOf(view.container, 0);
      fireEvent.click(first);
      await settle();
      await during(() => speakCalls[0].start());
      await during(() => speakCalls[0].send(seconds(10)));
      const [context] = contexts;
      expect({ way, sounds: context.sources.length > 0 }).toEqual({
        way,
        sounds: true,
      });
      if (way === "stop") fireEvent.click(first);
      if (way === "other") fireEvent.click(buttonOf(view.container, 1));
      if (way === "unmount") view.unmount();
      // A phone call takes the device; iOS calls the state "interrupted".
      if (way === "device") act(() => context.become("interrupted"));
      await settle();
      expect({
        way,
        state: context.state,
        aborted: speakCalls[0].signal?.aborted,
        stopShown: way !== "unmount" && isStopShown(first),
      }).toEqual({ way, state: "closed", aborted: true, stopShown: false });
      if (way === "other") {
        expect(speakCalls.map((c) => c.text)).toEqual(["First.", "Second."]);
        expect(isStopShown(buttonOf(view.container, 1))).toBe(true);
      } else expect(speakCalls).toHaveLength(1);
      view.unmount();
      await settle();
    }
  });
});

describe("failures", () => {
  it("with no key: an error line with Variables in a new tab and a switch to browser voices", async () => {
    const { view, button } = await speaking("Hello.", undefined, {
      speechSynthesis: false,
    });
    await during(() => speakCalls[0].refuse(failure(409, "voice_key_missing")));
    const alert = view.getByRole("alert");
    const link = alert.querySelector('a[href="/integrations/variables"]');
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(isStopShown(button)).toBe(false);
    fireEvent.click(alert.querySelector('[data-voice-action="use-browser"]')!);
    await settle();
    expect(patches).toEqual([{ voiceOutput: "browser" }]);
    view.unmount();
  });

  // Nil at sign-off of task a1d3fa5f (task 93191798): the line links to
  // Variables only for a member who can read it, and sends a member who cannot
  // add the key (no environment write) to an owner. A refused key keeps its
  // line and loses only the link.
  it("the key line links to Variables with environment read, and names an owner without environment write", async () => {
    const lineFor = async (
      key: "missing" | "rejected",
      environment?: "read" | "write" | "none",
      engine: VoiceOutput = "google",
    ) => {
      speakCalls = [];
      install({ speechSynthesis: false });
      const view = render(
        page(["Hello."], engine, undefined, asMember(environment)),
      );
      fireEvent.click(buttonOf(view.container));
      await settle();
      await during(() =>
        speakCalls[0].refuse(
          key === "missing"
            ? failure(409, "voice_key_missing")
            : failure(502, "voice_provider_failed", { keyRejected: true }),
        ),
      );
      const alert = view.getByRole("alert");
      // The line itself: the switch to browser voices is there in every case.
      const span = alert.querySelector("span")!;
      const row = {
        environment: environment ?? "no pack",
        text: span.textContent.trim(),
        // The variable's name is Data (AGENTS.md "UI rules", task ea76bd44).
        data: dataChips(span),
        link: alert.querySelector('a[href="/integrations/variables"]') !== null,
        useBrowser:
          alert.querySelector('[data-voice-action="use-browser"]') !== null,
      };
      view.unmount();
      return row;
    };

    const full = await lineFor("missing");
    const writer = await lineFor("missing", "write");
    const reader = await lineFor("missing", "read");
    const without = await lineFor("missing", "none");
    expect(full).toMatchObject({
      link: true,
      useBrowser: true,
      data: ["GEMINI_VOICE_API_KEY"],
    });
    expect(writer).toEqual({ ...full, environment: "write" });
    expect(reader.link).toBe(true);
    expect(reader.text).not.toBe(full.text);
    expect(reader.data).toEqual(["GEMINI_VOICE_API_KEY"]);
    expect(without).toEqual({ ...reader, environment: "none", link: false });

    // OpenAI's lines name OpenAI and its variable.
    for (const environment of [undefined, "read"] as const) {
      const google = await lineFor("missing", environment);
      const openai = await lineFor("missing", environment, "openai");
      expect(openai.data).toEqual(["OPENAI_VOICE_API_KEY"]);
      expect(openai.text).toContain("OpenAI");
      expect(openai.text).not.toContain("Google");
      expect(google.text).not.toContain("OpenAI");
    }

    const refused = await lineFor("rejected");
    expect(refused.link).toBe(true);
    expect(refused.data).toEqual([]);
    expect(await lineFor("rejected", "none")).toEqual({
      ...refused,
      environment: "none",
      link: false,
    });
  });

  // A used-up quota is not an outage: the member can add credit or wait.
  it("words a used-up quota, a refused text and an outage differently, each with the browser voices", async () => {
    for (const [engine, other] of [
      ["google", "OpenAI"],
      ["openai", "Google"],
    ] as const) {
      const lines: string[] = [];
      for (const answer of [
        failure(502, "voice_provider_failed", { quotaReached: true }),
        failure(502, "voice_provider_rejected", { status: 404 }),
        failure(502, "voice_provider_failed", { status: 503 }),
      ]) {
        speakCalls = [];
        const { view, button, alert } = await speaking("Hello.", undefined, {
          speechSynthesis: true,
          engine,
        });
        await during(() => speakCalls[0].refuse(answer));
        lines.push(alert()!.querySelector("span")!.textContent.trim());
        expect(
          alert()!.querySelector('[data-voice-action="use-browser"]'),
        ).not.toBeNull();
        expect(isStopShown(button)).toBe(false);
        view.unmount();
      }
      expect(new Set(lines).size).toBe(3);
      expect(lines.join()).not.toContain(other);
    }
  });

  // Minutes of good sound can wait in the queue when the network fails.
  it("after some sound, the sound that came plays to its end before the error line", async () => {
    const reachPart2 = async () => {
      await during(() => speakCalls[0].end());
      await play(12);
      expect(speakCalls).toHaveLength(2);
    };
    const quota = failure(502, "voice_provider_failed", { quotaReached: true });
    for (const [name, fail] of [
      ["the stream breaks", () => during(() => speakCalls[0].cut())],
      [
        "the next part is refused",
        async () => {
          await reachPart2();
          await during(() => speakCalls[1].refuse(quota));
        },
      ],
      [
        "the next part breaks",
        async () => {
          await reachPart2();
          await during(() => speakCalls[1].start());
          await during(() => speakCalls[1].cut());
        },
      ],
    ] as const) {
      speakCalls = [];
      contexts = [];
      const { view, button, alert } = await speaking(longReply);
      await during(() => speakCalls[0].start());
      await during(() => speakCalls[0].send(seconds(40)));
      await fail();
      const asked = speakCalls.length;
      await play(5);
      expect({
        name,
        stopShown: isStopShown(button),
        error: alert() !== null,
        state: contexts[0].state,
      }).toEqual({ name, stopShown: true, error: false, state: "running" });
      await play(40);
      expect({
        name,
        stopShown: isStopShown(button),
        error: alert() !== null,
        state: contexts[0].state,
        cutShort: contexts[0].sources.some((s) => s.stopped),
      }).toEqual({
        name,
        stopShown: false,
        error: true,
        state: "closed",
        cutShort: false,
      });
      expect(speakCalls).toHaveLength(asked);
      view.unmount();
      await settle();
    }
  });

  it("a Stop while the last sound plays after a failure leaves no error line", async () => {
    const { view, button, alert } = await speaking("Hello.");
    await during(() => speakCalls[0].start());
    await during(() => speakCalls[0].send(seconds(10)));
    await during(() => speakCalls[0].cut());
    fireEvent.click(button);
    await play(15);
    expect([isStopShown(button), alert()]).toEqual([false, null]);
    view.unmount();
  });

  it("a browser that cannot make an audio context shows the error line", async () => {
    install({ speechSynthesis: true });
    stubGlobal(
      "AudioContext",
      class {
        constructor() {
          throw new DOMException("no device", "NotSupportedError");
        }
      },
    );
    const view = render(page(["Hello."], "google"));
    fireEvent.click(buttonOf(view.container));
    await settle();
    expect(view.container.querySelector('[role="alert"]')).not.toBeNull();
    expect(isStopShown(buttonOf(view.container))).toBe(false);
    view.unmount();
  });
});

it("the line under the button scrolls into view, unless the button itself is out of view", async () => {
  install({ speechSynthesis: true });
  const scrolled: Element[] = [];
  const original = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this);
  };
  try {
    for (const [top, scrolls] of [
      [window.innerHeight - 40, true],
      [-200, false],
      [window.innerHeight + 200, false],
    ] as const) {
      scrolled.length = 0;
      speakCalls = [];
      const view = render(page(["Hello."], "google"));
      const button = buttonOf(view.container);
      button.closest<HTMLElement>("[data-chat-export]")!.getBoundingClientRect =
        () => new DOMRect(0, top, 24, 24);
      fireEvent.click(button);
      await settle();
      await during(() =>
        speakCalls[0].refuse(failure(502, "voice_provider_failed")),
      );
      expect(scrolled).toEqual(scrolls ? [view.getByRole("alert")] : []);
      view.unmount();
    }
  } finally {
    Element.prototype.scrollIntoView = original;
  }
});

// Recording mode (task 6e08239a): a demo video records the sound too, so
// read aloud speaks the stand-ins, on Google and on the browser voices.
it("speaks the stand-ins while recording mode is on", async () => {
  install({ speechSynthesis: true });
  setRecordingRules({
    officeHosts: [],
    otherOffices: [],
    words: [{ word: "Acme", standIn: "Client" }],
  });
  setRecording(true);
  try {
    for (const voiceOutput of ["google", "browser"] as const) {
      const view = render(page(["Acme signed today."], voiceOutput));
      fireEvent.click(buttonOf(view.container));
      await settle();
      const said =
        voiceOutput === "google" ? speakCalls.map((c) => c.text) : browserTexts;
      expect(said).toHaveLength(1);
      expect(said[0]).not.toContain("Acme");
      expect(said[0]).toContain("Client");
      view.unmount();
    }
  } finally {
    setRecording(false);
  }
});

// Task 5ea0e610: a reply with nothing to read aloud (only code or images)
// disables Speak, on Google and on the browser voices, since a click did
// nothing. Stop is never taken away: a reply that is speaking keeps it.
it("disables Speak on a reply with nothing to read aloud, and never disables Stop", async () => {
  install({ speechSynthesis: true });
  const codeOnly = "```ts\nconst a = 1;\n```\n\n![shot](https://x.test/a.png)";
  for (const voiceOutput of ["google", "browser"] as const) {
    const view = render(page([codeOnly, "Hello there."], voiceOutput));
    expect({
      voiceOutput,
      silent: buttonOf(view.container, 0).disabled,
      words: buttonOf(view.container, 1).disabled,
    }).toEqual({ voiceOutput, silent: true, words: false });
    // A click on the silent reply reads nothing.
    fireEvent.click(buttonOf(view.container, 0));
    await settle();
    expect({
      voiceOutput,
      stop: isStopShown(buttonOf(view.container, 0)),
    }).toEqual({ voiceOutput, stop: false });

    // The reply that speaks changes to one with nothing to read: Stop stays.
    fireEvent.click(buttonOf(view.container, 1));
    await settle();
    expect(isStopShown(buttonOf(view.container, 1))).toBe(true);
    view.rerender(page([codeOnly, codeOnly], voiceOutput));
    await settle();
    const stop = buttonOf(view.container, 1);
    expect({
      voiceOutput,
      stop: isStopShown(stop),
      disabled: stop.disabled,
    }).toEqual({ voiceOutput, stop: true, disabled: false });
    view.unmount();
  }
});
