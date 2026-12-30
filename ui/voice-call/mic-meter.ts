// What the page itself measures of the member's microphone in a call (task
// cfa90da8): whether it works, whether there is sound over the noise, and how
// loud it is. google-live.ts polls it; no browser object comes in here.

import type { CallReason } from "../../shared/voice.ts";

export type MicState = CallReason<"mic">;

// The noise of the room. One for the whole call: a new session must not count
// the same noise as sound again.
export interface CallNoise {
  level: number;
}
export function callNoise(): CallNoise {
  return { level: 0 };
}

export interface MicSample {
  // The loudness (RMS) of one slice.
  loud: number;
  track: { muted: boolean; readyState: string };
  // AudioContext.state. An iPhone also has "interrupted".
  audio: string;
  // The member's own mute is on.
  memberMuted: boolean;
}

export interface MicSound {
  // The loudness (RMS), and the level of the noise.
  loud: number;
  noise: number;
  // It is above the noise.
  sound: boolean;
}

export interface MicPoll {
  mic: MicState;
  // Sound above the noise.
  sound: boolean;
  // Only when it changed.
  level: CallReason<"level"> | null;
  // Null when the microphone does not work or the member muted it.
  heard: MicSound | null;
}

// One measurement. The limits below are for about this long.
export const SLICE_MS = 50;

export interface Slice {
  // When it ended.
  at: number;
  // The loudness (RMS).
  loud: number;
}

// The newest sound in `samples`, which end now, as slices of SLICE_MS, oldest
// first: the last sinceMs of it, as far as they reach. A hidden page measures
// only once a second, and samples hold less than that. sinceMs is rounded to
// whole slices, and there is always one.
export function slicesSince(
  samples: Float32Array,
  rate: number,
  now: number,
  sinceMs: number,
): Slice[] {
  const size = Math.floor((rate * SLICE_MS) / 1_000);
  const count = Math.min(
    Math.round(sinceMs / SLICE_MS),
    Math.floor(samples.length / size),
  );
  const slices: Slice[] = [];
  for (let ago = Math.max(count, 1) - 1; ago >= 0; ago--) {
    const end = samples.length - ago * size;
    let sum = 0;
    for (let i = end - size; i < end; i++) sum += samples[i] * samples[i];
    slices.push({ at: now - ago * SLICE_MS, loud: Math.sqrt(sum / size) });
  }
  return slices;
}

export const LEVEL_WINDOW_MS = 30_000;
// The loudness that counts as speech, in a quiet room. In a loud one the mic
// must be this many times over the noise.
const MEMBER_LEVEL = 0.02;
const OVER_NOISE = 3;
// Per slice: the noise level doubles in about 3 s of sound with no pause.
const NOISE_RISE = 1.012;
const NOISE_START = 0.002;

function stateOf({ track, audio }: MicSample): MicState {
  if (track.readyState !== "live") return "ended";
  if (track.muted) return "muted";
  return audio === "running" ? "ok" : "suspended";
}

// One for each session. Call it for each slice, in order. now: its end.
export function micMeter(
  noise: CallNoise,
): (sample: MicSample, now: number) => MicPoll {
  let told: MicPoll["level"] = null;
  let peak = 0;
  let from: number | null = null;
  return (sample, now) => {
    const { loud } = sample;
    const mic = stateOf(sample);
    // The silence of a microphone that is off is not the room's.
    if (mic !== "ok" || sample.memberMuted) {
      from = null;
      return { mic, sound: false, level: null, heard: null };
    }
    noise.level = Math.min(
      Math.max(loud, NOISE_START),
      Math.max(noise.level, NOISE_START) * NOISE_RISE,
    );
    if (from === null) {
      from = now;
      peak = 0;
    }
    peak = Math.max(peak, loud);
    let level: MicPoll["level"] = null;
    if (now - from >= LEVEL_WINDOW_MS) {
      const heard = peak === 0 ? "zero" : peak < MEMBER_LEVEL ? "low" : "loud";
      if (heard !== told) level = told = heard;
      from = now;
      peak = 0;
    }
    const sound = loud > Math.max(MEMBER_LEVEL, noise.level * OVER_NOISE);
    return { mic, sound, level, heard: { loud, noise: noise.level, sound } };
  };
}
