// Read aloud through the office server (task 29f0c0b1): one playback at a time
// across the page. POST /api/voice/speak streams PCM, which plays as it
// arrives. Stop, a playback on another reply, unmount and a lost audio device
// end it at once. A failure lets the sound that arrived play to its end first:
// minutes of it can wait, because the providers send faster than it plays.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  MAX_SPEAK_WEIGHT,
  SPEECH_SAMPLE_RATE,
  type VoiceName,
  type VoiceProvider,
  type VoiceSpeakReq,
} from "../../shared/voice.ts";
import { splitSpeechChunks } from "../voice-output.ts";
import { voiceFailureOf, type VoiceFailureKind } from "../voice-errors.ts";

// keyMissing and keyRejected link to the Variables tab; every error offers
// the browser voices.
export type SpeechError = {
  kind: Exclude<VoiceFailureKind, "tooLarge">;
};

// The next part of a long reply is asked for when less sound than this is left.
export const NEXT_PART_AT_SECONDS = 30;
// Sound that starts from silence starts this much later, so that a small
// network delay after it makes no gap.
const LEAD_SECONDS = 0.1;

export interface StreamedSpeech {
  speaking: boolean;
  error: SpeechError | null;
  // Call inside the click: iOS Safari plays only audio a tap started.
  // `voice` is one of the provider's.
  speak(text: string, provider: VoiceProvider, voice: VoiceName): void;
  stop(): void;
}

interface Playback {
  stop(): void;
}

let current: Playback | null = null;

// Ends what is read aloud on this page, by a provider or by the browser.
export function stopReadAloud(): void {
  current?.stop();
  if (typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
}

// An iPhone on silent mutes a page's sound, except in a "playback" session.
function setAudioSession(type: "playback" | "auto") {
  const { audioSession } = navigator as {
    audioSession?: { type: string };
  };
  if (audioSession) audioSession.type = type;
}

// Plays PCM pieces one after the other as they are added.
class SpeechQueue {
  private endsAt = 0;
  private waiting = 0;
  // The first half of a sample that the network cut in two.
  private half: number | null = null;

  constructor(
    private readonly context: AudioContext,
    private readonly onDrained: () => void,
  ) {}

  get secondsLeft(): number {
    return Math.max(0, this.endsAt - this.context.currentTime);
  }

  get drained(): boolean {
    return this.waiting === 0;
  }

  add(chunk: Uint8Array) {
    let bytes = chunk;
    if (this.half !== null) {
      bytes = new Uint8Array(chunk.length + 1);
      bytes[0] = this.half;
      bytes.set(chunk, 1);
      this.half = null;
    }
    if (bytes.length % 2 === 1) this.half = bytes[bytes.length - 1];
    const length = Math.floor(bytes.length / 2);
    if (length === 0) return;
    const buffer = this.context.createBuffer(1, length, SPEECH_SAMPLE_RATE);
    const samples = buffer.getChannelData(0);
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    for (let i = 0; i < length; i++)
      samples[i] = view.getInt16(i * 2, true) / 32768;

    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.context.destination);
    const now = this.context.currentTime;
    const startsAt = this.endsAt > now ? this.endsAt : now + LEAD_SECONDS;
    this.endsAt = startsAt + buffer.duration;
    this.waiting += 1;
    source.onended = () => {
      this.waiting -= 1;
      if (this.waiting === 0) this.onDrained();
    };
    source.start(startsAt);
  }

  // The next part starts at a whole sample.
  endPart() {
    this.half = null;
  }
}

export function useStreamedSpeech(): StreamedSpeech {
  const [speaking, setSpeaking] = useState(false);
  const [error, setError] = useState<SpeechError | null>(null);
  const mineRef = useRef<Playback | null>(null);

  const stop = useCallback(() => {
    mineRef.current?.stop();
  }, []);

  const speak = useCallback(
    (text: string, provider: VoiceProvider, voice: VoiceName) => {
      current?.stop();
      const parts = splitSpeechChunks(text, MAX_SPEAK_WEIGHT[provider]);
      if (parts.length === 0) return;

      let context: AudioContext;
      try {
        // The browser would resample each piece on its own at another rate,
        // which can click where they join.
        context = new AudioContext({ sampleRate: SPEECH_SAMPLE_RATE });
      } catch {
        setError({ kind: "failed" });
        return;
      }
      void context.resume().catch(() => {});
      setAudioSession("playback");

      const controller = new AbortController();
      let nextPart = 0;
      let loading = false;
      let failure: SpeechError | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let hasRun = false;
      let ended = false;

      const finish = (shown: SpeechError | null) => {
        if (ended) return;
        ended = true;
        controller.abort();
        clearTimeout(timer);
        context.onstatechange = null;
        void context.close().catch(() => {});
        setAudioSession("auto");
        if (current === playback) current = null;
        if (mineRef.current === playback) mineRef.current = null;
        setSpeaking(false);
        if (shown) setError(shown);
      };

      // What comes next, once no part is arriving: the end, or the next part.
      const advance = () => {
        if (ended || loading) return;
        if (failure || nextPart >= parts.length) {
          if (queue.drained) finish(failure);
          return;
        }
        clearTimeout(timer);
        const early = queue.secondsLeft - NEXT_PART_AT_SECONDS;
        if (early > 0) timer = setTimeout(advance, early * 1000);
        else void load(parts[nextPart++]);
      };
      const queue = new SpeechQueue(context, advance);

      const load = async (part: string) => {
        loading = true;
        try {
          const res = await fetch("/api/voice/speak", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              text: part,
              provider,
              voice,
            } satisfies VoiceSpeakReq),
            credentials: "same-origin",
            signal: controller.signal,
          });
          if (!res.ok || !res.body) {
            const kind = await voiceFailureOf(res);
            failure = { kind: kind === "tooLarge" ? "rejected" : kind };
          } else {
            const reader = res.body.getReader();
            for (;;) {
              const { done, value } = await reader.read();
              if (ended) return;
              if (done) break;
              queue.add(value);
            }
          }
        } catch {
          failure = { kind: "failed" };
        }
        queue.endPart();
        loading = false;
        advance();
      };

      // A phone call takes the audio device; iOS calls that "interrupted". The
      // state is "suspended" at first, before the context has run.
      context.onstatechange = () => {
        if (context.state === "running") hasRun = true;
        else if (hasRun) finish(null);
      };

      const playback: Playback = { stop: () => finish(null) };
      current = playback;
      mineRef.current = playback;
      setError(null);
      setSpeaking(true);
      advance();
    },
    [],
  );

  useEffect(() => () => mineRef.current?.stop(), []);

  return { speaking, error, speak, stop };
}
