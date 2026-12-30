// The tone of a call that comes back while the member waits for the agent (task
// 8297f70b): when, when not, and a loudspeaker that plays it into the
// microphone. The first tone, for the member's words: call.test.ts.

import { describe, expect, it } from "bun:test";
import { NO_UPDATE } from "../../shared/no-update.ts";
import {
  desk,
  lineOf,
  SAID_MS,
  text,
  tool,
  user,
} from "../test-support/voice-call-desk.ts";
import {
  MIC_GONE_MS,
  NO_WORDS_MS,
  NOISE_AFTER_MS,
  TICK_MS,
  TONE_AFTER_VOICE_MS,
  TONE_ECHO_MS,
  TONE_EVERY_MS,
  TURN_SETTLE_MS,
  WORDS_LATE_MS,
} from "./call.ts";
import { TONE_MS } from "./wait-tone.ts";

type Desk = ReturnType<typeof desk>;

// The member asked, and the agent works on it with nothing to say yet.
async function works(): Promise<Desk> {
  const d = desk();
  await d.start();
  const id = await d.ask("Clean up the list");
  d.entry(user({ clientMessageId: id }));
  d.agent(true);
  d.entry(tool());
  return d;
}

// Up to the start of the next tone.
async function toTone(d: Desk, each?: () => void): Promise<void> {
  const { length } = d.tones;
  for (let t = 0; d.tones.length === length; t += TICK_MS) {
    expect(t).toBeLessThan(4 * TONE_EVERY_MS);
    await d.run(TICK_MS, each);
  }
}

// How many come in this time.
async function tonesIn(d: Desk, ms: number, each?: () => void) {
  const { length } = d.tones;
  await d.run(ms, each);
  return d.tones.length - length;
}

const gaps = (times: number[]) =>
  times.slice(1).map((time, i) => time - times[i]);

describe("while the member waits", () => {
  it("comes back until the turn ends, and not for the agent's next turn, which nobody asked for", async () => {
    const d = await works();
    await toTone(d);
    expect(await tonesIn(d, 5 * TONE_EVERY_MS)).toBe(5);
    expect(gaps(d.tones)).toEqual(Array(5).fill(TONE_EVERY_MS));

    d.entry(text(NO_UPDATE));
    d.agent(false);
    await d.run(TURN_SETTLE_MS + TICK_MS);
    d.agent(true);
    d.entry(tool());
    expect(d.call.view.activity).toBe("working");
    expect(await tonesIn(d, 5 * TONE_EVERY_MS)).toBe(0);
  });

  it("comes back after a line that was read, while the same turn goes on", async () => {
    const d = await works();
    d.entry(text("On it."));
    await d.run(SAID_MS);
    // It has no sound yet, and then it takes longer than the time between two.
    await d.run(2 * TONE_EVERY_MS);
    await d.tells(2 * TONE_EVERY_MS);
    expect([d.said(), d.tones]).toEqual([["On it."], []]);
    const ended = d.now();
    d.entry(tool());
    await d.run(TONE_AFTER_VOICE_MS + 2 * TONE_EVERY_MS + 2 * TICK_MS);
    const after = d.tones[0] - ended;
    expect(after).toBeGreaterThanOrEqual(TONE_AFTER_VOICE_MS);
    expect(after).toBeLessThanOrEqual(TONE_AFTER_VOICE_MS + 2 * TICK_MS);
    expect(gaps(d.tones)).toEqual([TONE_EVERY_MS, TONE_EVERY_MS]);
  });

  it("does not come for another person's turn, and does when the member's message waits behind it", async () => {
    const d = desk();
    await d.start();
    d.entry(user({ username: "Mia", clientMessageId: "x" }));
    d.agent(true);
    d.entry(tool());
    expect(await tonesIn(d, 3 * TONE_EVERY_MS)).toBe(0);
    await d.ask("And the milk?");
    await toTone(d);
    expect(await tonesIn(d, 3 * TONE_EVERY_MS)).toBe(3);
  });

  it("comes for a message that they typed", async () => {
    const d = desk();
    await d.start();
    await d.run(10_000);
    d.call.typed("t1");
    const typed = d.now();
    d.entry(user({ clientMessageId: "t1" }));
    d.agent(true);
    d.entry(tool());
    await toTone(d);
    const after = d.tones[0] - typed;
    expect(after).toBeGreaterThanOrEqual(TONE_EVERY_MS);
    expect(after).toBeLessThanOrEqual(TONE_EVERY_MS + 2 * TICK_MS);
    expect(await tonesIn(d, 2 * TONE_EVERY_MS)).toBe(2);
  });

  // Each of these has its own words on the bar, and is not "it works".
  it.each<[string, (d: Desk) => Promise<void>, (d: Desk) => void]>([
    [
      "the agent waits for an OK on the screen",
      async (d) => {
        d.agent(false, true);
        await d.run(SAID_MS);
        expect(d.reading.text).toBe(lineOf("prompt"));
        await d.tells();
      },
      (d) => d.agent(true),
    ],
    [
      "the microphone gives nothing",
      async (d) => {
        d.voice.events.onMic("muted");
        await d.run(MIC_GONE_MS);
      },
      (d) => d.voice.events.onMic("ok"),
    ],
    [
      "the connection is broken",
      async (d) => d.voice.events.onLink(false),
      (d) => d.voice.events.onLink(true),
    ],
  ])("does not come while %s, and comes back after it", async (_, off, on) => {
    const d = await works();
    await toTone(d);
    await off(d);
    expect(await tonesIn(d, 3 * TONE_EVERY_MS)).toBe(0);
    on(d);
    await toTone(d);
  });
});

describe("a tone that sounds now ends at once", () => {
  it.each<[string, (d: Desk) => void]>([
    ["the member begins to speak", (d) => d.begins()],
    // The sign of the start can be missing.
    ["the member's words come", (d) => d.voice.events.onWords("Stop")],
    ["the page goes away", (d) => d.hide()],
    ["the call ends", (d) => d.call.hangUp()],
  ])("when %s", async (_, event) => {
    const d = await works();
    await toTone(d);
    expect(d.toneSounds()).toBe(true);
    event(d);
    expect(d.toneSounds()).toBe(false);
  });

  it("when the answer is read", async () => {
    const d = await works();
    await toTone(d);
    d.entry(text("The list is clean."));
    await d.run(TICK_MS);
    expect(d.reading.text).toBe("The list is clean.");
    expect([d.now() - d.tones[0] < TONE_MS, d.toneSounds()]).toEqual([
      true,
      false,
    ]);
  });
});

describe("the loudspeaker plays the tone into the microphone", () => {
  // A long wait, and an answer that comes while a tone sounds.
  async function wait(inMic: boolean) {
    const d = await works();
    const mic = () => {
      if (inMic && d.toneInMic(TONE_ECHO_MS)) d.voice.events.onSound(d.now());
    };
    const start = d.now();
    // Its sum is well over what makes a session count as deaf.
    const tones = Math.ceil((3 * NO_WORDS_MS) / TONE_MS);
    for (let i = 0; i < tones; i++) await toTone(d, mic);
    await d.run(3 * TICK_MS, mic);
    d.entry(text("The list is clean."));
    const ready = d.now();
    while (d.readings.length === 0 && d.now() - ready < 10_000)
      await d.run(TICK_MS, mic);
    return {
      tones: d.tones.map((at) => at - start),
      read: d.now() - ready,
      sessions: d.connects.length,
    };
  }

  it("the tone goes on, the answer comes no later, and the session does not count as deaf", async () => {
    const quiet = await wait(false);
    expect(quiet).toMatchObject({ read: TICK_MS, sessions: 1 });
    expect(await wait(true)).toEqual(quiet);
  });

  // A keyboard: short sounds that never stop count as noise. A gap in them would
  // make the next one the member.
  it("a noise that went on before the tone is still a noise after it", async () => {
    const d = await works();
    let n = 0;
    const keys = () => {
      if (n++ % 5 === 0) d.voice.events.onSound(d.now());
    };
    await d.run(NOISE_AFTER_MS, keys);
    await toTone(d, keys);
    const { length } = d.tones;
    expect(await tonesIn(d, 4 * TONE_EVERY_MS, keys)).toBe(4);
    expect(gaps(d.tones.slice(length - 1))).toEqual(
      Array(4).fill(TONE_EVERY_MS),
    );
    await d.run(TONE_MS + TONE_ECHO_MS + 3 * TICK_MS, keys);
    d.entry(text("The list is clean."));
    await d.run(TICK_MS, keys);
    expect(d.said()).toEqual(["The list is clean."]);
  });

  // The provider can take it for the member. Each time would hold an answer back
  // for seconds.
  it.each<[string, (d: Desk) => void]>([
    ["ends with no words", (d) => d.voice.events.onWords("")],
    ["never ends", () => {}],
  ])(
    "comes back no more after a turn that began in it and %s, until the member speaks or types",
    async (_, end) => {
      const d = await works();
      await toTone(d);
      const inTone = async () => {
        await d.run(3 * TICK_MS);
        d.begins();
        await d.run(5 * TICK_MS);
        end(d);
        return tonesIn(d, WORDS_LATE_MS + 5 * TONE_EVERY_MS);
      };
      expect(await inTone()).toBe(0);
      await d.ask("Take your time");
      await toTone(d);
      expect(await tonesIn(d, 2 * TONE_EVERY_MS)).toBe(2);
      expect(await inTone()).toBe(0);
      d.call.typed("t1");
      expect(await tonesIn(d, 3 * TONE_EVERY_MS)).toBeGreaterThan(1);
    },
  );

  // What was written of their turn goes to the agent with no end of it.
  it("comes back after words of the member that were cut off with their session", async () => {
    const d = await works();
    await toTone(d);
    d.begins();
    d.voice.events.onWords("");
    expect(await tonesIn(d, 3 * TONE_EVERY_MS)).toBe(0);
    d.begins();
    d.voice.events.onHearing("And the milk");
    d.voice.events.onReplace();
    await d.run(TICK_MS);
    d.voice.events.onLost();
    await d.run(SAID_MS);
    expect(d.texts()).toEqual(["Clean up the list", "And the milk"]);
    await toTone(d);
  });

  // Their words went when they stopped, and the end of the turn comes later.
  it("comes back after words that began in it, also when the turn then ends with no more of them", async () => {
    const d = await works();
    await toTone(d);
    d.begins();
    d.voice.events.onHearing("Take your time");
    await d.run(WORDS_LATE_MS + SAID_MS);
    expect(d.texts()).toEqual(["Clean up the list", "Take your time"]);
    d.voice.events.onWords("Take your time");
    await toTone(d);
    expect(await tonesIn(d, 2 * TONE_EVERY_MS)).toBe(2);
  });

  it("comes back after a cough between two of them", async () => {
    const d = await works();
    await toTone(d);
    await d.run(TONE_MS + TONE_ECHO_MS + 3 * TICK_MS);
    d.begins();
    d.voice.events.onWords("");
    await toTone(d);
    expect(await tonesIn(d, 2 * TONE_EVERY_MS)).toBe(2);
  });
});
