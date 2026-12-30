// What the microphone measured in each turn of the member, as numbers for the
// server log (task fa2ece93): they show whether a turn was the member, an echo
// of the reading, or a noise. No sound and no words come in here.

import {
  MAX_CALL_REPORT_SECONDS,
  type TurnNumbers,
} from "../../shared/voice.ts";
import type { MicSound } from "./mic-meter.ts";

// One measurement counts for this long at most: a hidden page measures only
// once a second.
export const SAMPLE_MS = 100;
// Google's sign of a turn comes a little after its sound: this much before the
// sign belongs to the turn too, but nothing of the turn before.
export const BEFORE_MS = 1_000;

export interface TurnMeter {
  // Each measurement, also between turns. Not of the call's own tone.
  sample(now: number, sound: MicSound): void;
  // voiceMs: how long ago the reading first sounded, or null when it did not.
  // held: it waits already.
  began(now: number, voiceMs: number | null, held: boolean): void;
  // The reading waits from now on. It goes on only when the turn has ended.
  held(): void;
  // The numbers of the turn at its first end, finite, in their limits and
  // rounded. Null after that, until the next turn.
  take(): TurnNumbers | null;
}

interface Turn {
  voiceMs: number | null;
  noise: number;
  peak: number;
  soundMs: number;
  // Null until the reading is held.
  heldMs: number | null;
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
  let noise = 0;
  // Since the last turn, for the sound before the next sign.
  let before: { at: number; loud: number; soundMs: number }[] = [];

  return {
    sample(now, { loud, noise: level, sound }) {
      const soundMs = sound ? Math.min(now - measuredAt, SAMPLE_MS) : 0;
      measuredAt = now;
      noise = level;
      if (!turn) {
        before = before.filter(({ at }) => now - at < BEFORE_MS);
        before.push({ at: now, loud, soundMs });
        return;
      }
      if (loud > turn.peak) turn.peak = loud;
      turn.soundMs += soundMs;
      if (turn.heldMs !== null) turn.heldMs += soundMs;
    },
    began(now, voiceMs, held) {
      turn = { voiceMs, noise, peak: 0, soundMs: 0, heldMs: held ? 0 : null };
      for (const { at, loud, soundMs } of before) {
        if (now - at >= BEFORE_MS) continue;
        if (loud > turn.peak) turn.peak = loud;
        turn.soundMs += soundMs;
      }
      before = [];
    },
    held() {
      if (turn) turn.heldMs ??= 0;
    },
    take() {
      if (!turn) return null;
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
