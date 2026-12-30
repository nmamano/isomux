// What reads the agent's text out on a call (task 349e8c60), over a fake
// office, a fake AudioContext and a fake browser voice. The context keeps what
// it was given to play, so a test hears it: heard() is the sound that came out.
// The clock moves only in run().

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { SPEECH_SAMPLE_RATE } from "../../shared/voice.ts";
import {
  createSpeaker,
  FIRST_SOUND_MS,
  MAX_SENTENCE_WEIGHT,
  resampler,
  STANDSTILL_MS,
  type Speaker,
} from "./speaker.ts";

const RATE = 48_000;
const TICK_MS = 100;

// --- the browser ------------------------------------------------------------

// `type` reaches both a listener and the on... property.
function tell(target: EventTarget, type: string, extra: object = {}) {
  const event = Object.assign(new Event(type), extra);
  target.dispatchEvent(event);
  const on = (target as unknown as Record<string, unknown>)[`on${type}`];
  if (typeof on === "function") on.call(target, event);
}

class FakeUtterance extends EventTarget {
  lang = "";
  voice: unknown = null;
  volume = 1;
  constructor(readonly text = "") {
    super();
  }
}

// The browser's own voice. `works`: it says each text, at 15 letters a second.
class FakeSpeech {
  works = true;
  voices: { name: string; lang: string; default: boolean }[] = [
    { name: "Eva", lang: "es-ES", default: true },
    { name: "Tom", lang: "en-US", default: false },
  ];
  // Aloud, and what was said to its end.
  given: FakeUtterance[] = [];
  said: string[] = [];
  private queue: { u: FakeUtterance; left: number; began: boolean }[] = [];
  getVoices() {
    return this.voices;
  }
  speak(u: FakeUtterance) {
    if (u.volume > 0 && u.text.trim()) this.given.push(u);
    this.queue.push({ u, left: (u.text.length / 15) * 1_000, began: false });
  }
  // As Chrome: the text that is cancelled ends with an error, a moment later.
  cancel() {
    for (const { u } of this.queue.splice(0))
      queueMicrotask(() => tell(u, "error", { error: "interrupted" }));
  }
  get speaking() {
    return this.queue.length > 0;
  }
  // A member hears it now.
  get audible() {
    const [first] = this.queue;
    return Boolean(first?.began && first.u.volume && first.u.text.trim());
  }
  pass(ms: number) {
    const [first] = this.queue;
    if (!first || !this.works) return;
    if (!first.began) {
      first.began = true;
      tell(first.u, "start");
    }
    first.left -= ms;
    if (first.left > 0) return;
    this.queue.shift();
    if (this.given.includes(first.u)) this.said.push(first.u.text);
    tell(first.u, "end");
  }
}

interface Played {
  at: number;
  from: number;
  samples: Float32Array;
  until: number;
}

class FakeSource extends EventTarget {
  buffer: FakeBuffer | null = null;
  played: Played | null = null;
  done = false;
  constructor(private readonly audio: FakeAudio) {
    super();
  }
  connect<T>(next: T): T {
    return next;
  }
  disconnect() {}
  start(when = 0, offset = 0, duration = Infinity) {
    if (this.played) throw new Error("a source starts once");
    const { samples, sampleRate } = this.buffer!;
    // The browser would resample each piece alone, which clicks.
    expect(sampleRate).toBe(this.audio.sampleRate);
    const from = Math.round(offset * sampleRate);
    const length = Math.min(
      samples.length - from,
      Math.round(duration * sampleRate),
    );
    const at = Math.max(when, this.audio.currentTime);
    this.played = { at, from, samples, until: at + length / sampleRate };
    this.audio.sources.push(this);
  }
  stop(when = 0) {
    if (!this.played) throw new Error("not started");
    const at = Math.max(when, this.audio.currentTime);
    this.played.until = Math.min(this.played.until, at);
  }
}

class FakeBuffer {
  readonly samples: Float32Array;
  constructor(
    readonly length: number,
    readonly sampleRate: number,
  ) {
    this.samples = new Float32Array(length);
  }
  get duration() {
    return this.length / this.sampleRate;
  }
  copyToChannel(from: Float32Array, _channel: number, at = 0) {
    this.samples.set(from, at);
  }
  getChannelData() {
    return this.samples;
  }
}

// It has no suspend(): the microphone's meter runs on the same context.
class FakeAudio {
  state = "running";
  // The browser lets the page start the sound again.
  resumes = false;
  currentTime = 7;
  readonly sampleRate = RATE;
  destination = {};
  sources: FakeSource[] = [];
  async resume() {
    if (this.resumes) this.state = "running";
  }
  createBuffer(channels: number, length: number, rate: number) {
    expect(channels).toBe(1);
    return new FakeBuffer(length, rate);
  }
  createBufferSource() {
    return new FakeSource(this);
  }
  pass(seconds: number) {
    if (this.state !== "running") return;
    this.currentTime += seconds;
    for (const source of this.sources) {
      if (source.done || source.played!.until > this.currentTime) continue;
      source.done = true;
      tell(source, "ended");
    }
  }
}

// --- the office ---------------------------------------------------------------

// `seconds` of sound as voice.speak sends it. It rises evenly from 0 to 0.8, so
// each sample tells its place in the reading.
const TOP = 0.8;
function rising(seconds: number): Uint8Array<ArrayBuffer> {
  const samples = new Int16Array(seconds * SPEECH_SAMPLE_RATE);
  for (let i = 0; i < samples.length; i++)
    samples[i] = Math.round((i / samples.length) * TOP * 32767);
  return new Uint8Array(samples.buffer);
}

interface Request {
  url: string;
  body: Record<string, unknown>;
  signal: AbortSignal | null;
  push(bytes: Uint8Array<ArrayBuffer>): void;
  close(): void;
  cut(): void;
}

type Answer = "sound" | "nothing" | "unreachable" | Response;
const refused = () =>
  Response.json(
    { error: { code: "voice_provider_failed", quotaReached: true } },
    { status: 502 },
  );

const SHORT = "You have milk and two eggs.";

function desk(answer: Answer = "sound", speech = new FakeSpeech()) {
  let now = 1_000;
  const audio = new FakeAudio();
  const requests: Request[] = [];
  const state = { answer };
  const speaker: Speaker = createSpeaker({
    audio: audio as unknown as AudioContext,
    now: () => now,
    speech: speech as unknown as SpeechSynthesis,
    voice: () => "Puck",
    locale: () => "en-US",
    fetch: (url, init) => {
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      let over = false;
      const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
        start: (c) => void (controller = c),
        cancel: () => void (over = true),
      });
      const once = (run: () => void) => {
        if (!over) run();
        over = true;
      };
      const signal = init.signal ?? null;
      const { promise, resolve, reject } = Promise.withResolvers<Response>();
      const gone = () => new DOMException("aborted", "AbortError");
      signal?.addEventListener("abort", () => {
        once(() => controller.error(gone()));
        reject(gone());
      });
      requests.push({
        url,
        body: JSON.parse(String(init.body)) as Record<string, unknown>,
        signal,
        push: (bytes) => {
          if (!over) controller.enqueue(bytes);
        },
        close: () => once(() => controller.close()),
        cut: () => once(() => controller.error(new Error("cut"))),
      });
      if (state.answer === "sound") resolve(new Response(body));
      else if (state.answer === "unreachable") reject(new TypeError("down"));
      else if (state.answer !== "nothing") resolve(state.answer.clone());
      return promise;
    },
  });
  const d = {
    speaker,
    audio,
    speech,
    requests,
    state,
    get request() {
      return requests.at(-1)!;
    },
    async run(ms: number, each?: () => void) {
      for (let t = 0; t < ms; t += TICK_MS) {
        now += TICK_MS;
        audio.pass(TICK_MS / 1_000);
        speech.pass(TICK_MS);
        // The network's part.
        await new Promise<void>((resolve) => setImmediate(resolve));
        speaker.tick();
        each?.();
      }
    },
    read(text: string) {
      const ends: boolean[] = [];
      // The length of the sound, each time it is told.
      const loaded: number[] = [];
      let browser = 0;
      let gaps = 0;
      const reading = speaker.read(text, {
        onBrowserVoice: () => void browser++,
        onLoaded: (seconds) => void loaded.push(seconds),
        onGap: () => void gaps++,
        onEnd: (whole) => void ends.push(whole),
      });
      return {
        reading,
        ends,
        loaded,
        browser: () => browser,
        gaps: () => gaps,
      };
    },
    // The sound that came out from this time on: every sample of it, and 0
    // where there was none.
    heard(since = 7): Float32Array {
      const out = new Float32Array(
        Math.round((audio.currentTime - since) * RATE),
      );
      for (const { played } of audio.sources) {
        const { at, from, samples, until } = played!;
        const first = Math.round((at - since) * RATE);
        const length = Math.round((until - at) * RATE);
        for (let i = 0; i < length; i++)
          if (first + i >= 0 && first + i < out.length)
            out[first + i] += samples[from + i];
      }
      return out;
    },
  };
  return d;
}

// The places in the reading (0 to 1) where a stretch of sound begins and ends,
// and the biggest step from one sample to the next. A click or a gap is a step.
function stretch(sound: Float32Array) {
  const first = sound.findIndex((v) => Math.abs(v) > 0.002);
  const last = sound.findLastIndex((v) => Math.abs(v) > 0.002);
  if (first < 0) return null;
  let step = 0;
  // Not the last samples: the sound falls from the top to nothing there.
  for (let i = first + 1; i < last - 40; i++)
    step = Math.max(step, Math.abs(sound[i] - sound[i - 1]));
  return {
    from: sound[first] / TOP,
    to: sound[last - 40] / TOP,
    seconds: (last - first) / RATE,
    step,
  };
}

const g = globalThis as Record<string, unknown>;
const realUtterance = g.SpeechSynthesisUtterance;
beforeAll(() => void (g.SpeechSynthesisUtterance = FakeUtterance));
afterAll(() => {
  if (realUtterance === undefined) delete g.SpeechSynthesisUtterance;
  else g.SpeechSynthesisUtterance = realUtterance;
});

// --- the provider's voice -----------------------------------------------------

describe("a reading in the member's voice", () => {
  it("asks for the whole text once, and plays every piece as one sound, wherever the network cuts it", async () => {
    const d = desk();
    const { reading, ends, browser } = d.read(SHORT);
    await d.run(300);
    expect(d.requests).toHaveLength(1);
    expect(d.request.url).toBe("/api/voice/speak");
    expect(d.request.body).toEqual({
      text: SHORT,
      provider: "google",
      voice: "Puck",
    });
    expect([reading.sounding(), reading.position()]).toEqual([false, 0]);

    const sound = rising(3);
    // Also in the middle of a sample, and in tiny pieces.
    for (let at = 0, i = 0; at < sound.length; i++) {
      const size = [4_801, 1, 9_600, 3, 20_001][i % 5];
      d.request.push(sound.slice(at, at + size));
      at += size;
    }
    d.request.close();
    await d.run(1_500);
    expect([reading.sounding(), ends]).toEqual([true, []]);
    await d.run(2_500);
    expect([reading.sounding(), ends, browser()]).toEqual([false, [true], 0]);
    const { from, to, seconds, step } = stretch(d.heard())!;
    expect(from).toBeLessThan(0.02);
    expect(to).toBeGreaterThan(0.99);
    expect(Math.abs(seconds - 3)).toBeLessThan(0.05);
    expect(step).toBeLessThan(0.001);
  });

  // A slow network. The sound that comes late follows what was heard.
  it("goes on after the sound ran out, with nothing lost and no long wait", async () => {
    const d = desk();
    const { reading, ends } = d.read(SHORT);
    await d.run(200);
    const sound = rising(4);
    d.request.push(sound.slice(0, 48_000));
    await d.run(3_000);
    expect([reading.sounding(), ends]).toEqual([false, []]);
    const late = d.audio.currentTime;
    d.request.push(sound.slice(48_000));
    d.request.close();
    await d.run(500);
    expect(reading.sounding()).toBe(true);
    await d.run(3_500);
    expect(ends).toEqual([true]);
    const { from, to, step } = stretch(d.heard(late))!;
    expect(Math.abs(from - 1 / 4)).toBeLessThan(0.01);
    expect(to).toBeGreaterThan(0.99);
    expect(step).toBeLessThan(0.001);
  });

  // It ends an echo's window and what the agent is told, so it must not run
  // ahead of the sound.
  it("knows its place in the text: too low while the length is not known, and right after that", async () => {
    // 300 letters in 20 s, as English is read.
    const text = "milk and bread ".repeat(20).trim();
    const d = desk();
    const { reading } = d.read(text);
    await d.run(200);
    const sound = rising(20);
    d.request.push(sound.slice(0, 480_000));
    let last = 0;
    await d.run(6_000, () => {
      const at = reading.position();
      expect(at).toBeGreaterThanOrEqual(last);
      last = at;
    });
    expect(last).toBeGreaterThan(30);
    expect(last).toBeLessThanOrEqual(90);
    d.request.push(sound.slice(480_000));
    d.request.close();
    await d.run(4_000);
    // 10 s of the 20 s.
    expect(reading.position()).toBeGreaterThan(135);
    expect(reading.position()).toBeLessThanOrEqual(150);

    // A Chinese character takes the time of about two letters, or more.
    const zh = desk();
    const slow = zh.read("牛奶和两个鸡蛋都在冰箱里".repeat(5)).reading;
    await zh.run(200);
    zh.request.push(rising(5));
    await zh.run(4_000);
    expect(slow.position()).toBeGreaterThan(8);
    expect(slow.position()).toBeLessThanOrEqual(18);
  });

  it("is silent at once when it pauses, and goes on from just before that place with nothing lost", async () => {
    const d = desk();
    const { reading, ends } = d.read(`${SHORT} ${SHORT}`);
    await d.run(200);
    const sound = rising(4);
    d.request.push(sound.slice(0, 100_000));
    await d.run(1_500);
    reading.pause();
    const paused = d.audio.currentTime;
    // The rest arrives while it waits, and a wait has no limit.
    d.request.push(sound.slice(100_000));
    d.request.close();
    await d.run(300);
    const at = reading.position();
    expect(at).toBeGreaterThan(5);
    await d.run(FIRST_SOUND_MS + STANDSTILL_MS + 1_000);
    expect(reading.sounding()).toBe(false);
    expect(reading.position()).toBe(at);
    expect(ends).toEqual([]);
    const before = stretch(d.heard())!;
    expect(stretch(d.heard(paused + 0.05))).toBeNull();

    const resumed = d.audio.currentTime;
    reading.resume();
    await d.run(1_000);
    expect(reading.sounding()).toBe(true);
    await d.run(4_000);
    expect(ends).toEqual([true]);
    const after = stretch(d.heard(resumed))!;
    expect(after.from).toBeLessThan(before.to);
    expect(after.from).toBeGreaterThan(before.to - 0.5 / 4);
    expect(after.to).toBeGreaterThan(0.99);
    expect(after.step).toBeLessThan(0.001);
  });

  // The member begins to speak between the request and the sound.
  it("makes no sound when it was paused before its first one, and is still read in the same voice", async () => {
    const d = desk();
    const { reading, ends, browser } = d.read(SHORT);
    await d.run(200);
    reading.pause();
    d.request.push(rising(2));
    d.request.close();
    await d.run(FIRST_SOUND_MS + 2_000);
    expect([stretch(d.heard()), reading.position()]).toEqual([null, 0]);
    reading.resume();
    await d.run(3_000);
    expect([ends, browser()]).toEqual([[true], 0]);
    expect(stretch(d.heard())!.from).toBeLessThan(0.02);
  });

  it("is over at once when it is stopped: no sound, no request, and no end to tell", async () => {
    const d = desk();
    const { reading, ends } = d.read(SHORT);
    await d.run(200);
    d.request.push(rising(5));
    await d.run(1_000);
    expect(stretch(d.heard())).not.toBeNull();
    reading.stop();
    const stopped = d.audio.currentTime;
    expect(d.request.signal!.aborted).toBe(true);
    await d.run(FIRST_SOUND_MS + STANDSTILL_MS);
    expect(stretch(d.heard(stopped + 0.05))).toBeNull();
    expect([reading.sounding(), ends, d.speech.given.length]).toEqual([
      false,
      [],
      0,
    ]);
    // The next one is read.
    const next = d.read("And bread.");
    await d.run(200);
    d.request.push(rising(1));
    d.request.close();
    await d.run(2_000);
    expect([d.request.body.text, next.ends]).toEqual(["And bread.", [true]]);
  });
});

// For the server log: is a cut in the sound the network's or the provider's
// (task b8ae3a53)?
describe("what a reading tells about its sound", () => {
  it("is its whole length, once, as soon as all of it is there", async () => {
    const d = desk();
    const { reading, loaded, gaps, ends } = d.read(SHORT);
    await d.run(200);
    const sound = rising(3);
    d.request.push(sound.slice(0, 50_000));
    await d.run(500);
    d.request.push(sound.slice(50_000));
    await d.run(200);
    expect(loaded).toEqual([]);
    // Also while it is held.
    reading.pause();
    d.request.close();
    await d.run(200);
    expect(loaded).toHaveLength(1);
    expect(Math.abs(loaded[0] - 3)).toBeLessThan(0.01);
    reading.resume();
    await d.run(4_000);
    expect([loaded.length, gaps(), ends]).toEqual([1, 0, [true]]);
  });

  it.each<[string, (d: ReturnType<typeof desk>, stop: () => void) => void]>([
    ["breaks off", (d) => d.request.cut()],
    [
      "is stopped",
      (d, stop) => {
        stop();
        d.request.push(rising(1));
        d.request.close();
      },
    ],
  ])("is no length when it %s", async (_what, happens) => {
    const d = desk();
    const { reading, loaded, gaps } = d.read(SHORT);
    await d.run(200);
    d.request.push(rising(1));
    await d.run(500);
    expect(reading.sounding()).toBe(true);
    happens(d, () => reading.stop());
    await d.run(3_000);
    expect([loaded, gaps()]).toEqual([[], 0]);
  });

  it("is no length when there is no sound", async () => {
    const d = desk();
    const { loaded, browser } = d.read(SHORT);
    await d.run(200);
    d.request.close();
    await d.run(200);
    expect([loaded, browser()]).toEqual([[], 1]);
  });

  it("is a gap when a piece comes after the sound ran out: once, however many there are", async () => {
    const d = desk();
    const { reading, gaps, ends } = d.read(SHORT);
    // The first piece is late too, and nothing sounds before it.
    await d.run(2_000);
    d.request.push(rising(1));
    await d.run(800);
    expect([reading.sounding(), gaps()]).toEqual([true, 0]);
    d.request.push(rising(1));
    await d.run(1_000);
    expect([reading.sounding(), gaps()]).toEqual([true, 0]);
    await d.run(1_000);
    expect(reading.sounding()).toBe(false);
    d.request.push(rising(1));
    await d.run(100);
    expect(gaps()).toBe(1);
    await d.run(2_000);
    d.request.push(rising(1));
    d.request.close();
    await d.run(3_000);
    expect([gaps(), ends]).toEqual([1, [true]]);
  });

  it("is no gap when the member held it, or when only the end of the answer is late", async () => {
    const d = desk();
    const { reading, gaps, ends } = d.read(SHORT);
    await d.run(200);
    d.request.push(rising(1));
    await d.run(500);
    reading.pause();
    await d.run(2_000);
    d.request.push(rising(1));
    await d.run(200);
    reading.resume();
    await d.run(3_000);
    // All was heard, and the request is still open.
    expect([reading.sounding(), ends]).toEqual([false, []]);
    d.request.close();
    await d.run(500);
    expect([gaps(), ends]).toEqual([0, [true]]);
  });
});

// The call waits for the end of each reading, so one with no end would make it
// silent for good.
describe("a reading that stops coming", () => {
  it.each([
    ["the connection breaks", (d: ReturnType<typeof desk>) => d.request.cut()],
    ["nothing more arrives", () => {}],
    [
      "the browser stops the sound",
      (d: ReturnType<typeof desk>) => {
        d.audio.state = "interrupted";
        d.request.push(rising(9));
        d.request.close();
      },
    ],
  ])("ends as not whole when %s", async (_what, happens) => {
    const d = desk();
    const { reading, ends, browser } = d.read(SHORT.repeat(8));
    await d.run(200);
    d.request.push(rising(2));
    await d.run(1_000);
    happens(d);
    expect(ends).toEqual([]);
    await d.run(2 * STANDSTILL_MS + 1_000);
    expect(ends).toEqual([false]);
    expect(reading.sounding()).toBe(false);
    // About 2 s of a text that takes 15 s: a break is not its end.
    expect(reading.position()).toBeGreaterThan(0);
    expect(reading.position()).toBeLessThanOrEqual(30);
    // It does not begin again in another voice.
    expect([browser(), d.speech.given.length]).toEqual([0, 0]);
  });

  it("plays what arrived before the break, and asks again for the next text", async () => {
    const d = desk();
    const { ends } = d.read(SHORT);
    await d.run(200);
    d.request.push(rising(2));
    await d.run(500);
    d.request.cut();
    await d.run(4_000);
    expect(ends).toEqual([false]);
    expect(stretch(d.heard())!.seconds).toBeGreaterThan(1.9);
    d.read("And bread.");
    await d.run(200);
    expect(d.requests).toHaveLength(2);
  });
});

// A phone call takes the sound away and does not give it back.
it("starts the sound again when the browser had stopped it before the reading", async () => {
  const d = desk();
  d.audio.state = "interrupted";
  d.audio.resumes = true;
  const { ends } = d.read(SHORT);
  await d.run(200);
  d.request.push(rising(1));
  d.request.close();
  await d.run(2_000);
  expect(ends).toEqual([true]);
  expect(stretch(d.heard())!.to).toBeGreaterThan(0.99);
});

// --- the browser's voice ------------------------------------------------------

const LONG =
  "You have milk. There are two eggs in the door! Do you need bread too? I can put it on the list.";
const letters = (text: string) => text.replace(/\s+/g, "");

describe("the browser's own voice", () => {
  it.each<[string, Answer, number]>([
    ["refuses", refused(), 1_000],
    ["cannot be reached", "unreachable", 1_000],
    ["does not answer in time", "nothing", FIRST_SOUND_MS + 1_000],
    ["sends no sound in time", "sound", FIRST_SOUND_MS + 1_000],
    ["answers with nothing", new Response(new Uint8Array()), 1_000],
  ])(
    "reads the whole text when the office %s, and every text after it",
    async (_what, answer, within) => {
      const d = desk(answer);
      const { reading, ends, browser } = d.read(LONG);
      await d.run(within, () => {
        if (d.speech.audible) expect(reading.sounding()).toBe(true);
      });
      expect(browser()).toBe(1);
      expect(d.speech.given.length).toBeGreaterThan(0);
      if (typeof answer === "string" && answer !== "unreachable")
        expect(d.request.signal!.aborted).toBe(true);
      // A late sound does not come in between.
      d.request.push(rising(2));
      await d.run(12_000);
      expect(ends).toEqual([true]);
      expect(letters(d.speech.said.join(""))).toBe(letters(LONG));
      expect(stretch(d.heard())).toBeNull();
      const [first] = d.speech.given;
      expect(first.lang).toBe("en-US");
      expect(first.voice).toEqual(d.speech.voices[1]);

      // One call does not go back and forth between two voices.
      d.state.answer = "sound";
      const next = d.read("And bread.");
      await d.run(3_000);
      expect([d.requests.length, next.ends]).toEqual([1, [true]]);
      expect(d.speech.said.at(-1)).toBe("And bread.");
    },
  );

  // Chrome's own pause() ends the text on Android.
  it("pauses and goes on with the sentence that it was in, and knows its place", async () => {
    const d = desk(refused());
    const { reading, ends } = d.read(LONG);
    const second = LONG.indexOf("There");
    const third = LONG.indexOf("Do you");
    while (d.speech.said.length < 1) await d.run(100);
    await d.run(1_000);
    const at = reading.position();
    expect(at).toBeGreaterThanOrEqual(second - 1);
    expect(at).toBeLessThan(third);
    reading.pause();
    expect([reading.sounding(), d.speech.speaking]).toEqual([false, false]);
    await d.run(30_000);
    expect([d.speech.audible, ends, d.speech.said.length]).toEqual([
      false,
      [],
      1,
    ]);
    reading.resume();
    await d.run(300);
    expect(reading.sounding()).toBe(true);
    await d.run(12_000);
    expect(ends).toEqual([true]);
    expect(letters(d.speech.said.join(""))).toBe(letters(LONG));
  });

  // The member speaks while the office refuses.
  it("does not begin in a pause", async () => {
    const d = desk(refused());
    const { reading, ends } = d.read(LONG);
    reading.pause();
    await d.run(20_000, () => expect(d.speech.audible).toBe(false));
    expect([reading.position(), ends]).toEqual([0, []]);
    reading.resume();
    await d.run(12_000);
    expect(ends).toEqual([true]);
    expect(letters(d.speech.said.join(""))).toBe(letters(LONG));
  });

  it("is silent at once when it is stopped, with no end to tell", async () => {
    const d = desk(refused());
    const { reading, ends } = d.read(LONG);
    await d.run(1_500);
    expect(d.speech.audible).toBe(true);
    reading.stop();
    expect(d.speech.speaking).toBe(false);
    const { length } = d.speech.given;
    await d.run(30_000);
    expect([ends, d.speech.given.length]).toEqual([[], length]);
  });

  // Some voices of Chrome stop in a long text.
  it("gets a long sentence in parts, with no word lost", async () => {
    const d = desk(refused());
    const text = `${"milk and bread and ".repeat(40)}eggs`;
    const { ends } = d.read(text);
    await d.run(65_000);
    expect(ends).toEqual([true]);
    for (const { text: part } of d.speech.given)
      expect(part.length).toBeLessThanOrEqual(MAX_SENTENCE_WEIGHT);
    expect(d.speech.said.join(" ").split(/\s+/)).toEqual(text.split(" "));
  });

  it("ends as not whole when it makes no sound either, or stops in the middle", async () => {
    const mute = new FakeSpeech();
    mute.works = false;
    // It knows no English: it would read it in a Spanish voice.
    const foreign = new FakeSpeech();
    foreign.voices.splice(1);
    for (const [name, speech] of [
      ["mute", mute],
      ["foreign", foreign],
    ] as const) {
      const d = desk(refused(), speech);
      const { reading, ends } = d.read(LONG);
      await d.run(2 * FIRST_SOUND_MS + 1_000);
      expect({ name, ends, at: reading.position() }).toEqual({
        name,
        ends: [false],
        at: 0,
      });
      expect({ name, said: speech.said }).toEqual({ name, said: [] });
    }

    const d = desk(refused());
    const { reading, ends } = d.read(LONG);
    while (d.speech.said.length < 1) await d.run(100);
    await d.run(500);
    expect(d.speech.audible).toBe(true);
    d.speech.works = false;
    await d.run(30_000);
    expect(ends).toEqual([false]);
    expect(reading.position()).toBeGreaterThan(0);
  });

  it("is tried when the browser does not list its voices yet, and a browser with none ends the reading", async () => {
    const early = new FakeSpeech();
    early.voices = [];
    const d = desk(refused(), early);
    const { ends } = d.read(SHORT);
    await d.run(4_000);
    expect(ends).toEqual([true]);
    expect(early.given[0].lang).toBe("en-US");

    let now = 0;
    const none = createSpeaker({
      audio: new FakeAudio() as unknown as AudioContext,
      now: () => now,
      fetch: async () => refused(),
      speech: null,
      voice: () => "Puck",
      locale: () => "en-US",
    });
    none.prime();
    const over: boolean[] = [];
    none.read(SHORT, {
      onBrowserVoice() {},
      onLoaded() {},
      onGap() {},
      onEnd: (whole) => void over.push(whole),
    });
    for (let i = 0; i < 2 * (FIRST_SOUND_MS / TICK_MS) && !over.length; i++) {
      now += TICK_MS;
      await new Promise<void>((resolve) => setImmediate(resolve));
      none.tick();
    }
    expect(over).toEqual([false]);
  });

  // An iPhone lets it speak later only when its first text came from a tap.
  it("is woken inside the press with a text that nobody hears", async () => {
    const d = desk(refused());
    d.speaker.prime();
    expect(d.speech.speaking).toBe(true);
    expect(d.speech.given).toEqual([]);
    const { ends } = d.read(SHORT);
    await d.run(5_000);
    expect([ends, d.speech.said]).toEqual([[true], [SHORT]]);
  });
});

// --- the rest -----------------------------------------------------------------

it("the end of the call ends the reading, in either voice", async () => {
  const own = desk();
  const first = own.read(SHORT);
  await own.run(200);
  own.request.push(rising(5));
  await own.run(1_000);
  own.speaker.close();
  const closed = own.audio.currentTime;
  expect(own.request.signal!.aborted).toBe(true);
  await own.run(1_000);
  expect([stretch(own.heard(closed + 0.05)), first.ends]).toEqual([null, []]);

  const browser = desk(refused());
  browser.read(LONG);
  await browser.run(1_500);
  expect(browser.speech.audible).toBe(true);
  browser.speaker.close();
  expect(browser.speech.speaking).toBe(false);
});

describe("sound at another rate", () => {
  const SECONDS = 0.5;
  const tone = (rate: number, i: number) =>
    0.5 * Math.sin((2 * Math.PI * 440 * i) / rate);
  const all = (rate: number, sizes: number[]) => {
    const samples = Float32Array.from({ length: 24_000 * SECONDS }, (_, i) =>
      tone(24_000, i),
    );
    const next = resampler(24_000, rate);
    const out: number[] = [];
    for (let at = 0, i = 0; at < samples.length; i++) {
      const size = sizes[i % sizes.length];
      out.push(...next(samples.slice(at, at + size)));
      at += size;
    }
    out.push(...next(null));
    return out;
  };

  // The rates of a computer, of a CD, of a headset, and the provider's own.
  it.each([48_000, 44_100, 16_000, 24_000])(
    "is the same tone at %d, and the same however it was cut",
    (rate) => {
      const whole = all(rate, [Infinity]);
      const cut = all(rate, [1, 7, 480, 3, 2_401]);
      expect(cut.length).toBe(whole.length);
      expect(Math.abs(whole.length - rate * SECONDS)).toBeLessThanOrEqual(2);
      let apart = 0;
      let off = 0;
      for (let i = 0; i < whole.length; i++) {
        apart = Math.max(apart, Math.abs(cut[i] - whole[i]));
        // Not the edges, where the tone begins and ends at once.
        if (i > 50 && i < whole.length - 50)
          off = Math.max(off, Math.abs(whole[i] - tone(rate, i)));
      }
      expect(apart).toBeLessThan(1e-6);
      expect(off).toBeLessThan(0.01);
    },
  );
});
