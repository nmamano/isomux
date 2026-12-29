// The note of a call, over a fake AudioContext that keeps when each oscillator
// starts and stops. How it sounds is for an ear.

import { describe, expect, it } from "bun:test";
import { createWaitTone, TONE_MS } from "./wait-tone.ts";

const param = () => ({
  value: 1,
  setValueAtTime() {},
  linearRampToValueAtTime() {},
  exponentialRampToValueAtTime() {},
  setTargetAtTime() {},
  setValueCurveAtTime() {},
  cancelScheduledValues() {},
});
const node = () => ({ connect: <T>(next: T) => next, disconnect() {} });

class FakeAudio {
  currentTime = 7;
  destination = {};
  sounds: { from: number; to: number }[] = [];
  createGain() {
    return { ...node(), gain: param() };
  }
  createBiquadFilter() {
    return { ...node(), type: "", frequency: param(), Q: param() };
  }
  createOscillator() {
    const sound = { from: NaN, to: Infinity };
    return Object.assign(new EventTarget(), node(), {
      type: "sine",
      frequency: param(),
      detune: param(),
      start: (when = 0) => {
        sound.from = Math.max(when, this.currentTime);
        this.sounds.push(sound);
      },
      // The last call counts, as in a browser.
      stop: (when = 0) => void (sound.to = Math.max(when, this.currentTime)),
    });
  }
  // When the last sound is over, from now.
  get left() {
    return Math.max(...this.sounds.map(({ to }) => to)) - this.currentTime;
  }
}

function setup() {
  const deps = { audio: new FakeAudio() };
  const tone = createWaitTone(deps as unknown as { audio: AudioContext });
  return { deps, tone };
}

describe("the note", () => {
  it("lasts TONE_MS each time, and ends almost at once when it is stopped", () => {
    const { deps, tone } = setup();
    const { audio } = deps;
    tone.stop();
    expect(audio.sounds).toHaveLength(0);
    for (const _ of [1, 2]) {
      const { length } = audio.sounds;
      tone.play();
      expect(audio.sounds.length).toBeGreaterThan(length);
      expect(audio.left).toBeCloseTo(TONE_MS / 1_000, 2);
      audio.currentTime += 0.2;
      tone.stop();
      expect(audio.left).toBeLessThanOrEqual(0.1);
      audio.currentTime += 3;
    }
  });

  // A phone can make the call get a new context while one sounds.
  it("stops on the context where it plays, and plays on the one of now", () => {
    const { deps, tone } = setup();
    const old = deps.audio;
    tone.play();
    const next = (deps.audio = new FakeAudio());
    next.currentTime = 100;
    tone.stop();
    expect(old.left).toBeLessThanOrEqual(0.1);
    expect(next.sounds).toHaveLength(0);
    tone.play();
    expect(next.left).toBeCloseTo(TONE_MS / 1_000, 2);
  });
});
