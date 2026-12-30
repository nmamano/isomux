// What the microphone measured in each turn of the member, as numbers for the
// server log (task fa2ece93): they show whether a turn was the member, an echo
// of the reading, or a noise. No sound and no words come in here.

import {
  MAX_CALL_REPORT_SECONDS,
  type TurnNumbers,
} from "../../shared/voice.ts";
import type { MicSound } from "./mic-meter.ts";

// One measurement counts for this long at most: a hidden page misses a part of
// each second.
export const SAMPLE_MS = 100;
// Google's sign of a turn comes a little after its sound: this much before the
// sign belongs to the turn too, but nothing of the turn before.
export const BEFORE_MS = 1_000;

export interface TurnMeter {
  // Each measurement, also between turns, in order. Not of the call's own tone.
  // at: when it was. A hidden page gives it up to a second later: what is from
  // before a hold or a turn's end counts there, or nowhere.
  sample(at: number, sound: MicSound): void;
  // voiceMs: how long ago the reading first sounded, or null when it did not.
  // held: it waits already.
  began(now: number, voiceMs: number | null, held: boolean): void;
  // The reading waits from now on. It goes on only when the turn has ended.
  held(now: number): void;
  // The numbers of the turn at its first end, finite, in their limits and
  // rounded. Null after that, until the next turn.
  take(now: number): TurnNumbers | null;
}

interface Turn {
  began: number;
  voiceMs: number | null;
  noise: number;
  peak: number;
  soundMs: number;
  // Null until the reading is held. heldAt: from when on they count.
  heldMs: number | null;
  heldAt: number;
}

// The server refuses a whole report for one number out of its limits.
function seconds(ms: number): number {
  return Math.min(Math.round(ms / 100) / 10, MAX_CALL_REPORT_SECONDS);
}
function loudness(value: number): number {
  return Number(Math.min(Math.max(value || 0, 0), 1).toPrecision(3));
}

export function turnMeter(): TurnMeter {
  let turn: Turn | null = null;
  let measuredAt = -Infinity;
  // The end of the last turn.
  let endedAt = -Infinity;
  let noise = 0;
  // Since the last turn, for the sound before the next sign.
  let before: { at: number; loud: number; soundMs: number }[] = [];

  return {
    sample(at, { loud, noise: level, sound }) {
      const soundMs = sound ? Math.min(at - measuredAt, SAMPLE_MS) : 0;
      measuredAt = at;
      noise = level;
      if (at <= endedAt) return;
      if (!turn) {
        before = before.filter((one) => at - one.at < BEFORE_MS);
        before.push({ at, loud, soundMs });
        return;
      }
      if (turn.began - at >= BEFORE_MS) return;
      if (loud > turn.peak) turn.peak = loud;
      turn.soundMs += soundMs;
      if (turn.heldMs !== null && at > turn.heldAt) turn.heldMs += soundMs;
    },
    began(now, voiceMs, held) {
      turn = {
        began: now,
        voiceMs,
        noise,
        peak: 0,
        soundMs: 0,
        heldMs: held ? 0 : null,
        heldAt: now,
      };
      for (const { at, loud, soundMs } of before) {
        if (now - at >= BEFORE_MS) continue;
        if (loud > turn.peak) turn.peak = loud;
        turn.soundMs += soundMs;
      }
      before = [];
    },
    held(now) {
      if (!turn || turn.heldMs !== null) return;
      turn.heldMs = 0;
      turn.heldAt = now;
    },
    take(now) {
      if (!turn) return null;
      endedAt = now;
      const { voiceMs, heldMs, soundMs, peak } = turn;
      const numbers: TurnNumbers = {
        ...(voiceMs === null ? {} : { voice: seconds(voiceMs) }),
        sound: seconds(soundMs),
        ...(heldMs === null ? {} : { after: seconds(heldMs) }),
        peak: loudness(peak),
        noise: loudness(turn.noise),
      };
      turn = null;
      return numbers;
    },
  };
}
