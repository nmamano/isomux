// What the page measures of the member's microphone (task cfa90da8). One poll
// comes every 50 ms, as in google-live.ts.

import { describe, expect, it } from "bun:test";
import {
  LEVEL_WINDOW_MS,
  callNoise,
  micMeter,
  slicesSince,
  SLICE_MS,
  type CallNoise,
  type MicPoll,
  type MicSample,
} from "./mic-meter.ts";

const POLL_MS = 50;
// A shower is over the lowest level that counts as speech.
const SHOWER = 0.05;
const SPEECH = 0.3;

const sample = (over: Partial<MicSample> = {}): MicSample => ({
  loud: 0,
  track: { muted: false, readyState: "live" },
  audio: "running",
  memberMuted: false,
  ...over,
});

function meter(noise: CallNoise = callNoise()) {
  const poll = micMeter(noise);
  let now = 1_000;
  // The last answer, and how long there was sound.
  return (over: Partial<MicSample>, ms = POLL_MS) => {
    const polls: MicPoll[] = [];
    for (let t = 0; t < ms; t += POLL_MS)
      polls.push(poll(sample(over), (now += POLL_MS)));
    return {
      ...polls.at(-1)!,
      soundMs: polls.filter(({ sound }) => sound).length * POLL_MS,
      levels: polls.flatMap(({ level }) => level ?? []),
    };
  };
}

describe("sound over the noise", () => {
  it("is speech in a quiet room, and not a whisper of the microphone itself", () => {
    const m = meter();
    expect(m({ loud: 0.015 }, 1_000).soundMs).toBe(0);
    expect(m({ loud: SPEECH }, 1_000).soundMs).toBe(1_000);
    expect(m({ loud: 0 }).sound).toBe(false);
  });

  it("is not the steady noise of the room, once in a call and not once in each session", () => {
    const noise = callNoise();
    const first = meter(noise);
    // It learns the noise.
    expect(first({ loud: SHOWER }, 5_000).soundMs).toBeGreaterThan(3_000);
    first({ loud: SHOWER }, 10_000);
    expect(first({ loud: SHOWER }, 3_000).soundMs).toBe(0);
    expect(meter(noise)({ loud: SHOWER }, 5_000).soundMs).toBe(0);
    // Speech is over it.
    expect(meter(noise)({ loud: SPEECH }, 1_000).soundMs).toBe(1_000);
    // Another call begins anew.
    expect(meter()({ loud: SHOWER }, 5_000).soundMs).toBeGreaterThan(3_000);
  });

  // The silence of a microphone that is off is not the room's.
  it.each<[string, Partial<MicSample>]>([
    ["the member's own mute", { memberMuted: true }],
    ["a muted track", { track: { muted: true, readyState: "live" } }],
    ["a stopped AudioContext", { audio: "suspended" }],
  ])("does not come back after %s", (_what, off) => {
    const m = meter();
    m({ loud: SHOWER }, 15_000);
    expect(m({ loud: 0, ...off }, 5_000).soundMs).toBe(0);
    expect(m({ loud: SHOWER }, 5_000).soundMs).toBe(0);
  });

  it("is nothing while the member's own mute is on", () => {
    expect(meter()({ loud: SPEECH, memberMuted: true }, 500).soundMs).toBe(0);
  });
});

describe("the slices of a poll", () => {
  const RATE = 48_000;
  const NOW = 90_000;
  // The analyser of the call. The loudness rises by 0.01 with each slice.
  function samples(rate = RATE): Float32Array {
    const size = (rate * SLICE_MS) / 1_000;
    const all = new Float32Array(32_768);
    for (let i = 0; i < all.length; i++) {
      const slice = Math.ceil((all.length - i) / size);
      all[i] = (i % 2 ? 1 : -1) * (1 - slice * 0.01);
    }
    return all;
  }

  it("are all the sound that is there of a second, oldest first, each with its loudness and its end", () => {
    const slices = slicesSince(samples(), RATE, NOW, 1_000);
    expect(slices).toHaveLength(13);
    for (const [i, { at, loud }] of slices.entries()) {
      const ago = slices.length - 1 - i;
      expect(at).toBeCloseTo(NOW - ago * SLICE_MS, 6);
      expect(loud).toBeCloseTo(1 - (ago + 1) * 0.01, 5);
    }
  });

  it("reach further back at a lower rate", () => {
    const slices = slicesSince(samples(16_000), 16_000, NOW, 1_000);
    expect(slices).toHaveLength(20);
    expect(slices[0].loud).toBeCloseTo(0.8, 5);
  });

  // The noise level rises with each one.
  it.each([
    [0, 1],
    [30, 1],
    [50, 1],
    [70, 1],
    [90, 2],
    [100, 2],
    [240, 5],
  ])("after %i ms are %i", (since, count) => {
    const slices = slicesSince(samples(), RATE, NOW, since);
    expect(slices).toHaveLength(count);
    expect(slices.at(-1)!.at).toBe(NOW);
  });
});

// For the server log: an echo can be too quiet to count as sound.
it("tells how loud it is and the noise, also below the limit, and nothing while it is off", () => {
  const m = meter();
  m({ loud: 0.004 }, 5_000);
  const quiet = m({ loud: 0.015 }).heard!;
  expect(quiet).toMatchObject({ loud: 0.015, sound: false });
  expect(quiet.noise).toBeGreaterThan(0.0035);
  expect(quiet.noise).toBeLessThan(0.0045);
  expect(m({ loud: SPEECH }).heard).toMatchObject({
    loud: SPEECH,
    sound: true,
  });
  for (const off of [
    { memberMuted: true },
    { track: { muted: true, readyState: "live" } },
    { audio: "interrupted" },
  ])
    expect({ off, heard: m({ loud: SPEECH, ...off }).heard }).toEqual({
      off,
      heard: null,
    });
});

it("tells a microphone that works from one that the phone took away", () => {
  const m = meter();
  for (const [over, mic] of [
    [{}, "ok"],
    [{ track: { muted: true, readyState: "live" } }, "muted"],
    [{ track: { muted: false, readyState: "ended" } }, "ended"],
    [{ audio: "suspended" }, "suspended"],
    // An iPhone, for a phone call or a locked screen.
    [{ audio: "interrupted" }, "suspended"],
    [{ memberMuted: true }, "ok"],
    [{}, "ok"],
  ] as [Partial<MicSample>, string][])
    expect({ over, mic: m(over).mic as string }).toEqual({ over, mic });
});

it("gives the loudest sound of each 30 s, and only when it changed", () => {
  const m = meter();
  const window = (loud: number) => m({ loud }, LEVEL_WINDOW_MS).levels;
  expect(m({ loud: 0 }, LEVEL_WINDOW_MS - 1_000).levels).toEqual([]);
  expect(m({ loud: 0 }, 2_000).levels).toEqual(["zero"]);
  expect(window(0)).toEqual([]);
  // Very weak, but not nothing: one reading is enough.
  m({ loud: 0.001 });
  expect(window(0)).toEqual(["low"]);
  m({ loud: SPEECH });
  expect(m({ loud: 0.001 }, LEVEL_WINDOW_MS).levels).toEqual(["loud"]);
  // Into the window in which there was no speech at all.
  expect(m({ loud: 0.001 }, LEVEL_WINDOW_MS).levels).toEqual(["low"]);
  expect(window(0.001)).toEqual([]);
});
