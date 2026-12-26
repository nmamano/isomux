// Reads the agent's text out on a call, word for word (task 349e8c60): with the
// member's voice through the office server (voice.speak), and with the
// browser's own voice when that fails. A live model was tried for this. It
// leaves parts out, and answers a text that asks a question.
//
// The sound goes through the call's own AudioContext: Firefox takes only sound
// of the microphone's rate out of the microphone's signal.
// Time comes from deps.now() and tick(), so tests drive it.

import {
  SENTENCE_END,
  SPEECH_SAMPLE_RATE,
  speechWeight,
  type VoiceName,
  type VoiceSpeakReq,
} from "../../shared/voice.ts";
import { pickVoice } from "../browser-voices.ts";
import { splitSpeechChunks } from "../voice-output.ts";
import type { Reading, ReadingEvents } from "./call.ts";

// The first sound of the provider, or of the browser's voice, comes in this
// time. Later, a reading that stands still for as long is over.
export const FIRST_SOUND_MS = 4_000;
export const STANDSTILL_MS = 4_000;
// The most that the browser's voice gets as one sentence: some voices of Chrome
// stop in a long one.
export const MAX_SENTENCE_WEIGHT = 200;
// A paused reading goes on from a little before its pause.
export const GO_BACK_SECONDS = 0.3;
// speechWeight a second, on the low side: English was read at 14 to 15, Chinese
// (a character weighs 2) at about 9. It places the reading in its text until
// the length of the sound is known.
export const WEIGHT_A_SECOND = 9;

// Sound that starts from silence starts this much later, so that a small
// network delay after it makes no gap.
const LEAD_SECONDS = 0.1;
// The browser's voice has this long for one sentence, at half the usual speed.
const SENTENCE_MS_A_WEIGHT = 200;
const SENTENCE_EXTRA_MS = 5_000;
// How many samples make one new one (resampler). Even.
const TAPS = 16;
// The sign that the member was heard: short, low and well under the voice.
const TONE_HZ = 520;
const TONE_LEVEL = 0.05;
const TONE_SECONDS = 0.16;

export interface SpeakerDeps {
  // The one of the microphone's meter. The press started it. Each reading takes
  // the one of its start: a phone can make the call get a new one.
  readonly audio: AudioContext;
  now(): number;
  fetch(url: string, init: RequestInit): Promise<Response>;
  // Null where the browser has none.
  speech: SpeechSynthesis | null;
  // The member's voice at Google, and the language for the browser's voice.
  voice(): VoiceName;
  locale(): string;
}

export interface Speaker {
  // Call inside the press: an iPhone lets the browser's voice speak only when
  // its first text came from a tap.
  prime(): void;
  // One at a time.
  read(text: string, events: ReadingEvents): Reading;
  tone(): void;
  tick(): void;
  close(): void;
}

interface EngineEvents {
  // No sound came: the other engine can take the text.
  onNothing(): void;
  onEnd(whole: boolean): void;
}

// One text at one engine. After its end, position() still tells how far it came.
interface Engine {
  tick(now: number): void;
  sounding(): boolean;
  position(): number;
  pause(): void;
  resume(): void;
  stop(): void;
}

export function createSpeaker(deps: SpeakerDeps): Speaker {
  // From the first text that the browser's voice took: the voice does not go
  // back and forth within a call.
  let browserReads = false;
  // Of the last text; it does nothing after its end.
  let current: Engine | null = null;

  return {
    prime() {
      if (!deps.speech) return;
      const nothing = new SpeechSynthesisUtterance("");
      nothing.volume = 0;
      deps.speech.speak(nothing);
    },
    read(text, events) {
      let paused = false;
      const byBrowser = () => {
        browserReads = true;
        events.onBrowserVoice();
        return browserEngine(deps, text, paused, events);
      };
      let engine = browserReads
        ? byBrowser()
        : providerEngine(deps, text, {
            onNothing: () => {
              engine = current = byBrowser();
            },
            onEnd: (whole) => events.onEnd(whole),
          });
      current = engine;
      return {
        sounding: () => engine.sounding(),
        position: () => engine.position(),
        pause() {
          paused = true;
          engine.pause();
        },
        resume() {
          paused = false;
          engine.resume();
        },
        stop: () => engine.stop(),
      };
    },
    tone() {
      const { audio } = deps;
      const at = audio.currentTime;
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.connect(gain);
      gain.connect(audio.destination);
      osc.type = "sine";
      osc.frequency.setValueAtTime(TONE_HZ, at);
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(TONE_LEVEL, at + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + TONE_SECONDS);
      osc.start(at);
      osc.stop(at + TONE_SECONDS);
    },
    tick: () => current?.tick(deps.now()),
    close: () => current?.stop(),
  };
}

// ----- the member's voice at the provider -----

function providerEngine(
  deps: SpeakerDeps,
  text: string,
  events: EngineEvents,
): Engine {
  const { audio } = deps;
  const request = new AbortController();
  const upsample = resampler(SPEECH_SAMPLE_RATE, audio.sampleRate);
  const pieces: { buffer: AudioBuffer; at: number }[] = [];
  const sources = new Set<AudioBufferSourceNode>();
  // Seconds of sound that are there. loaded: no more comes; broken: and some
  // of it is missing.
  let seconds = 0;
  let loaded = false;
  let broken = false;
  let ended = false;
  // When the start of the text sounds, in the time of `audio`. Null while it is
  // paused: then it waits at pausedAt.
  let zero: number | null = null;
  let pausedAt = 0;
  let paused = false;
  // The last change of played(), or of the pause.
  let stoodAt = 0;
  let stoodSince = deps.now();

  const played = () =>
    zero === null
      ? pausedAt
      : Math.min(Math.max(0, audio.currentTime - zero), seconds);

  function start(piece: { buffer: AudioBuffer; at: number }, from: number) {
    const source = audio.createBufferSource();
    source.buffer = piece.buffer;
    source.connect(audio.destination);
    const skip = Math.max(0, from - piece.at);
    source.onended = () => sources.delete(source);
    sources.add(source);
    source.start(zero! + piece.at + skip, skip);
  }

  function silence() {
    for (const source of sources) {
      source.onended = null;
      source.stop();
    }
    sources.clear();
  }

  function add(samples: Float32Array<ArrayBuffer>) {
    if (ended || samples.length === 0) return;
    const buffer = audio.createBuffer(1, samples.length, audio.sampleRate);
    buffer.copyToChannel(samples, 0);
    const piece = { buffer, at: seconds };
    pieces.push(piece);
    if (!paused) {
      // The first one, or one that comes after the sound ran out.
      if (zero === null || audio.currentTime > zero + seconds)
        zero = audio.currentTime + LEAD_SECONDS - seconds;
      start(piece, seconds);
    }
    seconds += samples.length / audio.sampleRate;
  }

  function finish(tell: () => void) {
    if (ended) return;
    pausedAt = played();
    ended = true;
    zero = null;
    silence();
    request.abort();
    tell();
  }

  async function load() {
    try {
      const res = await deps.fetch("/api/voice/speak", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text,
          provider: "google",
          voice: deps.voice(),
        } satisfies VoiceSpeakReq),
        credentials: "same-origin",
        signal: request.signal,
      });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const reader = res.body.getReader();
      const samples = pcmReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (ended) return;
        if (done) break;
        add(upsample(samples(value)));
      }
      add(upsample(null));
    } catch {
      broken = true;
    }
    loaded = true;
    if (seconds === 0) finish(() => events.onNothing());
  }
  // A phone call can have stopped the context.
  if (audio.state !== "running") void audio.resume().catch(() => {});
  void load();

  return {
    tick(now) {
      if (ended) return;
      const at = played();
      if (paused || at !== stoodAt) {
        stoodAt = at;
        stoodSince = now;
      }
      if (paused) return;
      if (loaded && at >= seconds) finish(() => events.onEnd(!broken));
      else if (at === 0 && now - stoodSince >= FIRST_SOUND_MS)
        finish(() => events.onNothing());
      else if (at > 0 && now - stoodSince >= STANDSTILL_MS)
        finish(() => events.onEnd(false));
    },
    sounding() {
      const at = played();
      return !ended && !paused && at > 0 && at < seconds;
    },
    position() {
      const at = played();
      if (at === 0) return 0;
      if (loaded && !broken) return Math.floor((at / seconds) * text.length);
      const weight = speechWeight(text) || 1;
      return Math.min(
        text.length,
        Math.ceil(((at * WEIGHT_A_SECOND) / weight) * text.length),
      );
    },
    pause() {
      if (ended || paused) return;
      pausedAt = played();
      paused = true;
      zero = null;
      silence();
    },
    resume() {
      if (ended || !paused) return;
      paused = false;
      if (seconds === 0) return;
      const from = Math.max(0, pausedAt - GO_BACK_SECONDS);
      zero = audio.currentTime + LEAD_SECONDS - from;
      for (const piece of pieces)
        if (piece.at + piece.buffer.duration > from) start(piece, from);
    },
    stop: () => finish(() => {}),
  };
}

// 16-bit little-endian samples from bytes that the network can cut anywhere.
function pcmReader(): (bytes: Uint8Array) => Float32Array<ArrayBuffer> {
  let half: number | null = null;
  return (chunk) => {
    let bytes = chunk;
    if (half !== null) {
      bytes = new Uint8Array(chunk.length + 1);
      bytes[0] = half;
      bytes.set(chunk, 1);
    }
    half = bytes.length % 2 === 1 ? bytes[bytes.length - 1] : null;
    const samples = new Float32Array(Math.floor(bytes.length / 2));
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    for (let i = 0; i < samples.length; i++)
      samples[i] = view.getInt16(i * 2, true) / 32768;
    return samples;
  };
}

// The sound at another rate. It keeps its state from piece to piece: the
// browser resamples each buffer on its own, which can click where they join.
// Each new sample is a weighted sum of the TAPS old ones around it (a windowed
// sinc). null: the end, which gives the last samples.
export function resampler(
  from: number,
  to: number,
): (samples: Float32Array | null) => Float32Array<ArrayBuffer> {
  let rest = new Float32Array(TAPS / 2 - 1);
  // The next new sample, in steps of 1/to second after rest[0].
  let step = (TAPS / 2 - 1) * to;
  const weights = new Map<number, Float32Array>();
  const cutoff = Math.min(1, to / from);
  const weightsAt = (phase: number) => {
    let row = weights.get(phase);
    if (row) return row;
    row = new Float32Array(TAPS);
    let sum = 0;
    for (let i = 0; i < TAPS; i++) {
      const x = i - (TAPS / 2 - 1) - phase / to;
      const angle = Math.PI * x * cutoff;
      const sinc = angle === 0 ? 1 : Math.sin(angle) / angle;
      row[i] = sinc * Math.cos((Math.PI * x) / TAPS) ** 2;
      sum += row[i];
    }
    for (let i = 0; i < TAPS; i++) row[i] /= sum;
    weights.set(phase, row);
    return row;
  };
  return (samples) => {
    const more = samples ?? new Float32Array(TAPS / 2);
    const all = new Float32Array(rest.length + more.length);
    all.set(rest);
    all.set(more, rest.length);
    const out: number[] = [];
    for (;;) {
      const base = Math.floor(step / to);
      if (base + TAPS / 2 >= all.length) break;
      const row = weightsAt(step % to);
      let sum = 0;
      for (let i = 0; i < TAPS; i++)
        sum += row[i] * all[base - (TAPS / 2 - 1) + i];
      out.push(sum);
      step += from;
    }
    const used = Math.min(all.length, Math.floor(step / to) - (TAPS / 2 - 1));
    rest = all.slice(used);
    step -= used * to;
    return Float32Array.from(out);
  };
}

// ----- the browser's own voice -----

// Sentence by sentence: pause() of the browser ends the speech on Android, so a
// pause cancels the sentence, and it is read again.
function browserEngine(
  deps: SpeakerDeps,
  text: string,
  startsPaused: boolean,
  events: Pick<EngineEvents, "onEnd">,
): Engine {
  const { speech } = deps;
  const sentences = text
    .split(SENTENCE_END)
    .flatMap((part) => splitSpeechChunks(part, MAX_SENTENCE_WEIGHT));
  const total = sentences.reduce((sum, { length }) => sum + length, 0);
  let next = 0;
  let before = 0;
  let paused = startsPaused;
  let ended = false;
  let sounded = false;
  // The sentence that is read now. Kept: Safari drops the events of an
  // utterance that nothing holds.
  let saying: SpeechSynthesisUtterance | null = null;
  let askedAt = 0;
  let beganAt: number | null = null;
  // Characters, at the end.
  let stoppedAt = 0;

  function reached(): number {
    if (!sounded) return 0;
    const sentence = sentences[next] ?? "";
    const inside =
      beganAt === null || !saying
        ? 0
        : (((deps.now() - beganAt) / 1000) *
            WEIGHT_A_SECOND *
            sentence.length) /
          (speechWeight(sentence) || 1);
    const chars = before + Math.min(inside, sentence.length);
    return Math.max(1, Math.floor((chars / total) * text.length));
  }

  function finish(tell: () => void) {
    if (ended) return;
    stoppedAt = reached();
    ended = true;
    drop();
    tell();
  }

  function drop() {
    if (!saying) return;
    saying = null;
    speech?.cancel();
  }

  const brokeOff = () => finish(() => events.onEnd(false));

  function say() {
    if (!speech) return;
    const lang = deps.locale();
    const voices = speech.getVoices();
    const voice = pickVoice(voices, lang);
    const utterance = new SpeechSynthesisUtterance(sentences[next]);
    utterance.lang = lang;
    if (voice) utterance.voice = voice;
    utterance.onstart = () => {
      if (saying !== utterance) return;
      beganAt = deps.now();
      sounded = true;
    };
    utterance.onend = () => {
      if (saying !== utterance) return;
      saying = null;
      // A browser that sends no start event.
      sounded = true;
      before += sentences[next].length;
      next += 1;
      // The next one goes in tick(), and the end too.
    };
    utterance.onerror = () => {
      if (saying === utterance) brokeOff();
    };
    saying = utterance;
    askedAt = deps.now();
    beganAt = null;
    speech.speak(utterance);
  }

  return {
    tick(at) {
      if (ended || paused) return;
      if (!saying) {
        const known = speech?.getVoices() ?? [];
        // Never one language in the voice of another.
        if (!speech || (known.length > 0 && !pickVoice(known, deps.locale())))
          brokeOff();
        else if (next >= sentences.length) finish(() => events.onEnd(true));
        else say();
        return;
      }
      const limit =
        beganAt === null
          ? FIRST_SOUND_MS
          : SENTENCE_EXTRA_MS +
            speechWeight(sentences[next]) * SENTENCE_MS_A_WEIGHT;
      if (at - (beganAt ?? askedAt) >= limit) brokeOff();
    },
    sounding: () => !ended && !paused && saying !== null && beganAt !== null,
    position: () => (ended ? stoppedAt : reached()),
    pause() {
      if (ended) return;
      paused = true;
      drop();
    },
    resume() {
      paused = false;
    },
    stop: () => finish(() => {}),
  };
}
