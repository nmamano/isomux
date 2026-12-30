// The numbers of a member's turn in the server log (task fa2ece93). They must
// tell the member from an echo of the reading and from a noise.

import { describe, expect, it } from "bun:test";
import type { TurnNumbers } from "../../shared/voice.ts";
import { desk, text } from "../test-support/voice-call-desk.ts";
import {
  HOLD_AFTER_MS,
  JOIN_WAIT_MS,
  TONE_ECHO_MS,
  WORDS_LATE_MS,
} from "./call.ts";
import type { MicSound } from "./mic-meter.ts";
import { TONE_MS } from "./wait-tone.ts";
import { BEFORE_MS, turnMeter } from "./turn-numbers.ts";

const NOISE = 0.004;
const quiet: MicSound = { loud: NOISE, noise: NOISE, sound: false };
const loud = (level: number): MicSound => ({
  loud: level,
  noise: NOISE,
  sound: true,
});

// Seconds of sound can be off by the time between two measurements.
function near(seconds: number | undefined, wanted: number, off = 0.11) {
  expect(seconds).toBeNumber();
  expect(Math.abs(seconds! - wanted)).toBeLessThanOrEqual(off);
}

describe("the numbers of one turn", () => {
  function meter() {
    const m = turnMeter();
    let now = 5_000;
    m.sample(now, quiet);
    return {
      ...m,
      // The microphone measures this for so long.
      hears(sound: MicSound, ms: number, every = 50) {
        for (let t = 0; t < ms; t += every) m.sample((now += every), sound);
      },
      isOff: (ms: number) => void (now += ms),
      begins: (voiceMs: number | null = null, held = false) =>
        m.began(now, voiceMs, held),
      held: () => m.held(now),
      take: () => m.take(now),
      // Told now, and it was so long ago.
      tells: (sound: MicSound, ago: number) => m.sample(now - ago, sound),
    };
  }

  it("are its sound from before Google's sign, its loudest moment and the noise, and no reading", () => {
    const m = meter();
    m.hears(loud(0.1), 300);
    m.begins();
    m.hears(loud(0.2), 400);
    m.hears(loud(0.05), 300);
    m.hears(quiet, 1_000);
    const turn = m.take()!;
    near(turn.sound, 1);
    expect(turn).toStrictEqual({ sound: turn.sound, peak: 0.2, noise: NOISE });
  });

  it("tell the sound from before the hold from the sound after it", () => {
    const m = meter();
    m.hears(loud(0.1), 300);
    m.begins(1_234);
    m.held();
    m.hears(loud(0.1), 200);
    m.hears(quiet, 1_000);
    const turn = m.take()!;
    near(turn.sound, 0.5);
    near(turn.after, 0.2);
    expect(turn.voice).toBe(1.2);
  });

  it("tell a hold without sound from no hold", () => {
    const m = meter();
    m.begins(500);
    m.hears(loud(0.1), 200);
    expect(m.take()).not.toHaveProperty("after");
    m.begins(500);
    m.held();
    m.hears(quiet, 200);
    expect(m.take()).toMatchObject({ sound: 0, after: 0 });
  });

  it("count a hold from before the turn", () => {
    const m = meter();
    m.held();
    m.hears(quiet, 500);
    m.begins(500, true);
    m.hears(loud(0.1), 400);
    near(m.take()!.after, 0.4);
  });

  it("show how loud it was also when nothing was over the noise", () => {
    const m = meter();
    m.begins(500);
    m.hears({ ...quiet, loud: 0.0123456 }, 400);
    expect(m.take()).toMatchObject({ sound: 0, peak: 0.0123 });
  });

  it("take nothing from the turn before, and nothing from long before the sign", () => {
    const m = meter();
    // Its sound came before its sign too.
    m.hears(loud(0.5), 300);
    m.begins();
    m.hears(loud(0.5), 100);
    m.take();
    m.hears(loud(0.1), 100);
    m.begins();
    const next = m.take()!;
    near(next.sound, 0.1);
    expect(next.peak).toBe(0.1);

    m.hears(loud(0.5), 500);
    m.hears(quiet, BEFORE_MS + 100);
    m.begins();
    expect(m.take()).toMatchObject({ sound: 0, peak: NOISE });

    m.hears(loud(0.5), 500);
    m.isOff(BEFORE_MS + 100);
    m.begins();
    expect(m.take()).toMatchObject({ sound: 0, peak: 0 });
  });

  // A hidden page: nobody knows what was between two measurements.
  it("do not make a second of sound out of one measurement", () => {
    const m = meter();
    m.begins();
    m.hears(loud(0.1), 5_000, 1_000);
    near(m.take()!.sound, 0.5);
  });

  // A hidden page tells the sound of the last second in one go.
  it("put sound that is told late where it belongs", () => {
    const m = meter();
    m.isOff(500);
    m.begins(500);
    m.held();
    for (const ago of [150, 100, 50, 0]) m.tells(loud(0.1), ago);
    m.hears(loud(0.1), 400);
    const turn = m.take()!;
    near(turn.sound, 0.6);
    near(turn.after, 0.4, 0.06);

    // Of the turn that has ended.
    for (const ago of [100, 50, 0]) m.tells(loud(0.5), ago);
    m.begins();
    expect(m.take()).toMatchObject({ sound: 0, peak: 0 });

    // Too old for the sign, which came before it was told.
    m.isOff(2_000);
    m.begins();
    m.tells(loud(0.5), BEFORE_MS + 100);
    m.tells(quiet, 0);
    expect(m.take()).toMatchObject({ sound: 0, peak: NOISE });
  });

  it("are given once for each turn", () => {
    const m = meter();
    expect(m.take()).toBeNull();
    m.begins();
    expect(m.take()).not.toBeNull();
    m.hears(loud(0.1), 200);
    expect(m.take()).toBeNull();
  });
});

describe("what the server log gets of a turn", () => {
  type Desk = ReturnType<typeof desk>;
  const ANSWER = "You have milk and two eggs. ".repeat(12).trim();

  // The microphone measures this for so long.
  const mic = (d: Desk, sound: MicSound, ms: number) =>
    d.run(ms, () => {
      if (sound.sound) d.voice.events.onSound(d.now());
      d.voice.events.onLoud(sound, d.now());
    });
  const heard = (d: Desk): TurnNumbers[] =>
    d.noted.flatMap((event) => {
      if (event.name !== "heard") return [];
      const { name: _, ...numbers } = event;
      return [numbers];
    });

  // An answer sounds, for 0.5 s so far.
  async function reads(): Promise<Desk> {
    const d = desk();
    await d.start();
    await d.turn(null, text(ANSWER));
    await d.run(JOIN_WAIT_MS);
    await d.plays(8, 500);
    return d;
  }

  it("is the member who speaks over an answer: their sound goes on while it is held", async () => {
    const d = await reads();
    // Google's sign comes a little later than the sound.
    await mic(d, loud(0.1), 300);
    d.voice.events.onHearing("");
    await mic(d, loud(0.1), 800);
    d.voice.events.onWords("Stop it now");
    const [turn, ...more] = heard(d);
    expect(more).toEqual([]);
    near(turn.voice, 0.8);
    near(turn.sound, 1.1);
    near(turn.after, 0.8);
    expect(turn).toMatchObject({ peak: 0.1, noise: NOISE });
    expect(d.notes("turn", "heard", "words")).toEqual([
      "turn",
      "heard",
      "words sent",
    ]);
  });

  it("is an echo that ends with the voice, and the next turn over the same answer, which nothing holds", async () => {
    const d = await reads();
    await mic(d, loud(0.05), 300);
    d.voice.events.onHearing("");
    await mic(d, quiet, 1_200);
    d.voice.events.onWords("You have milk and two eggs");
    d.voice.events.onHearing("");
    await mic(d, loud(0.06), 300);
    d.voice.events.onWords("You have milk and two eggs");
    const [first, second] = heard(d);
    near(first.sound, 0.3);
    expect(first.after).toBe(0);
    near(second.sound, 0.3);
    expect(second.peak).toBe(0.06);
    expect(second).not.toHaveProperty("after");
    near(second.voice, 2);
  });

  it("has no time of the voice before its first sound, and none when nothing is read", async () => {
    const d = desk();
    await d.start();
    d.voice.events.onHearing("");
    await mic(d, loud(0.1), 300);
    d.voice.events.onWords("");
    await d.turn(null, text(ANSWER));
    await d.run(JOIN_WAIT_MS);
    expect(d.reading.sounding()).toBe(false);
    d.voice.events.onHearing("");
    await mic(d, loud(0.1), 300);
    d.voice.events.onWords("");
    const [nothing, waits] = heard(d);
    expect(Object.keys(nothing).sort()).toEqual(["noise", "peak", "sound"]);
    expect(waits).not.toHaveProperty("voice");
    near(waits.after, 0.3);
  });

  // A noise can be a turn that gives no words and never ends.
  it.each<[string, (d: Desk) => void | Promise<void>, string | null]>([
    [
      "the voice's own words",
      (d) => d.voice.events.onWords("You have milk and two eggs"),
      "words echo",
    ],
    ["no words", (d) => d.voice.events.onWords(""), "words empty"],
    ["no end", (d) => mic(d, quiet, WORDS_LATE_MS + 300), "goOn turn"],
    [
      "no end, and then late words",
      async (d) => {
        await mic(d, quiet, WORDS_LATE_MS + 300);
        d.voice.events.onWords("Stop it now");
      },
      "goOn turn",
    ],
    [
      "written words with no end",
      async (d) => {
        d.voice.events.onHearing("Stop it");
        await mic(d, quiet, WORDS_LATE_MS + 300);
        d.voice.events.onWords("Stop it now");
      },
      "words late",
    ],
    ["the end of the call", (d) => d.call.hangUp(), "end hungUp"],
    [
      "the end of the call after the voice's own words",
      (d) => {
        d.voice.events.onHearing("You have milk and two eggs");
        d.call.hangUp();
      },
      "end hungUp",
    ],
    [
      "a page that goes away and comes back",
      async (d) => {
        d.hide();
        await d.show();
        await d.run(200);
      },
      "swap",
    ],
  ])("comes once, before what it led to: %s", async (_what, ends, after) => {
    const d = await reads();
    d.voice.events.onHearing("");
    await mic(d, loud(0.1), 300);
    expect(heard(d)).toEqual([]);
    await ends(d);
    expect(heard(d)).toHaveLength(1);
    near(heard(d)[0].sound, 0.3);
    const notes = d.noted.map((e) =>
      "reason" in e ? `${e.name} ${e.reason}` : e.name,
    );
    expect(notes[notes.indexOf("heard") + 1]).toBe(after!);
  });

  it("counts a hold that a sound made before Google's sign", async () => {
    const d = await reads();
    await mic(d, loud(0.1), HOLD_AFTER_MS + 300);
    expect(d.notes("hold")).toEqual(["hold sound"]);
    d.voice.events.onHearing("");
    await mic(d, loud(0.1), 500);
    d.voice.events.onWords("Stop it now");
    expect(heard(d)[0].after).toBeGreaterThanOrEqual(0.4);
  });

  it("leaves out the call's own tone", async () => {
    const d = desk();
    await d.start();
    await d.ask("Clean up the list");
    d.agent(true);
    for (let t = 0; d.tones.length === 0 && t < 5_000; t += 100)
      await d.run(100);
    expect(d.toneSounds()).toBe(true);
    // The next one is not there yet.
    await d.run(TONE_MS + TONE_ECHO_MS, () => {
      if (d.toneInMic(TONE_ECHO_MS)) d.voice.events.onLoud(loud(0.5), d.now());
    });
    await mic(d, quiet, 100);
    d.voice.events.onHearing("");
    await mic(d, loud(0.1), 300);
    d.voice.events.onWords("And bread");
    const turn = heard(d).at(-1)!;
    expect(turn.peak).toBe(0.1);
    near(turn.sound, 0.3);
  });
});
