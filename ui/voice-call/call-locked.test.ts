// A call behind the lock of a phone (task fa2ece93): the page looks at the
// microphone and at the call only once a second, and Google's events come at
// once. The whole way from the microphone is active-call-locked.dom.test.tsx.

import { describe, expect, it } from "bun:test";
import { desk, text } from "../test-support/voice-call-desk.ts";
import {
  JOIN_WAIT_MS,
  NO_WORDS_MS,
  TONE_ECHO_MS,
  WORDS_LATE_MS,
} from "./call.ts";
import type { MicSound } from "./mic-meter.ts";
import { TONE_MS } from "./wait-tone.ts";

type Desk = ReturnType<typeof desk>;

const ANSWER = "You have milk and two eggs. ".repeat(12).trim();
const NOISE = 0.004;
const quiet: MicSound = { loud: NOISE, noise: NOISE, sound: false };
const loud = (level: number): MicSound => ({
  loud: level,
  noise: NOISE,
  sound: true,
});

async function started(): Promise<Desk> {
  const d = desk();
  await d.start();
  return d;
}

// An answer sounds, and goes on for as long as nobody stops it.
async function reads(d: Desk): Promise<Desk> {
  await d.turn(null, text(ANSWER));
  await d.run(JOIN_WAIT_MS);
  await d.plays(8, 500);
  return d;
}

const heard = (d: Desk) => d.noted.filter((event) => event.name === "heard");

describe.each(["poll", "tick"] as const)("when the %s comes first", (first) => {
  it("finds a session that is deaf", async () => {
    const d = await started();
    await d.locked(2 * NO_WORDS_MS, () => loud(0.1), first);
    expect(d.notes("replace")).toEqual(["replace deaf"]);
  });

  // It goes on for a moment after the voice.
  it("does not take the voice's own sound for a member whom nobody hears", async () => {
    const d = await reads(await started());
    let sounded = -Infinity;
    await d.locked(
      30_000,
      (at) => {
        if (d.reading.sounding()) sounded = at;
        return at - sounded <= 200 ? loud(0.05) : quiet;
      },
      first,
    );
    expect(d.notes("replace", "noWords")).toEqual([]);
    // When the tick comes first, the sound is too old for a hold.
    expect(d.reading.pauses).toBeLessThanOrEqual(1);
    expect(d.reading.paused).toBe(false);
  });

  // Too quiet for the meter, but Google writes it down.
  it("knows the voice's own words also late in the second", async () => {
    const d = await reads(await started());
    await d.locked(3_000, () => quiet, first);
    const start = d.now();
    await d.locked(
      1_000,
      (at) => {
        if (at === start + 900) d.voice.events.onHearing("");
        return quiet;
      },
      first,
    );
    d.voice.events.onWords("milk and");
    expect(d.notes("words")).toEqual(["words echo"]);
    expect(d.reading.stopped).toBe(false);
  });

  it("logs for an echo that its sound ended with the hold, and nothing of it for the next turn", async () => {
    const d = await reads(await started());
    await d.locked(1_000, () => quiet, first);
    const start = d.now();
    await d.locked(
      2_000,
      (at) => {
        const t = at - start;
        if (t === 600) d.voice.events.onHearing("");
        if (t === 850) d.voice.events.onWords("milk and two eggs");
        if (t === 900) d.voice.events.onHearing("");
        if (t === 1_400) d.voice.events.onWords("");
        return t > 350 && t <= 600 ? loud(0.05) : quiet;
      },
      first,
    );
    const [, second] = heard(d);
    expect(second).toMatchObject({ sound: 0 });
    expect(second.peak).toBeLessThan(0.05);
  });

  it("logs the sound after a hold, not from before it", async () => {
    const d = await reads(await started());
    await d.locked(1_000, () => quiet, first);
    const start = d.now();
    await d.locked(
      2_000,
      (at) => {
        const t = at - start;
        if (t === 700) d.voice.events.onHearing("");
        return t > 400 && t <= 700 ? loud(0.05) : quiet;
      },
      first,
    );
    d.voice.events.onWords("milk and two eggs");
    const [{ sound, after }] = heard(d);
    expect(sound).toBeWithin(0.29, 0.41);
    expect(after).toBe(0);
  });
});

// The loudspeaker plays the tone into the microphone, and the page is told a
// second later.
describe("the call's own tone", () => {
  async function toned(): Promise<Desk> {
    const d = await started();
    await d.ask("Clean up the list");
    d.agent(true);
    for (let t = 0; d.tones.length === 0 && t < 5_000; t += 100)
      await d.run(100);
    expect(d.toneSounds()).toBe(true);
    return d;
  }
  const peak = (d: Desk) => {
    d.voice.events.onHearing("");
    d.voice.events.onWords("And bread");
    return heard(d).at(-1)!.peak;
  };

  it("is still the tone when it is told after its end", async () => {
    const d = await toned();
    const [tone] = d.tones;
    await d.run(TONE_MS + TONE_ECHO_MS + 100);
    d.voice.events.onLoud(loud(0.5), tone + TONE_MS);
    d.voice.events.onLoud(quiet, d.now());
    expect(peak(d)).toBe(NOISE);
  });

  it("is not what was heard before it", async () => {
    const d = await toned();
    d.voice.events.onLoud(loud(0.1), d.tones[0] - 100);
    expect(peak(d)).toBe(0.1);
  });
});

// Not the lock's own: the limit is there for a turn that never ends.
it("lets an answer go on when the member's turn has no end and no sound", async () => {
  const d = await reads(await started());
  await d.locked(1_000, () => quiet);
  d.voice.events.onHearing("");
  expect(d.reading.paused).toBe(true);
  await d.locked(WORDS_LATE_MS + 1_000, () => quiet);
  expect(d.reading.paused).toBe(false);
});
