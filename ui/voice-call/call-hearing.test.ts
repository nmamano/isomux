// A call whose session or microphone does not work (task cfa90da8): how the
// page tells a deaf session from a member who speaks for long, from a noise and
// from the voice's own echo, what it does then, and what the server log gets.
// The rest of the call is call.test.ts.

import { describe, expect, it } from "bun:test";
import { CALL_EVENTS, CALL_NUMBERS } from "../../shared/voice.ts";
import {
  desk,
  microtasks,
  SAID_MS,
  SENT_MS,
  text,
  user,
} from "../test-support/voice-call-desk.ts";
import {
  ECHO_HOLDS,
  ECHO_START_MS,
  HOLD_AFTER_MS,
  HOLD_MAX_MS,
  JOIN_WAIT_MS,
  MEMBER_DONE_MS,
  MIC_GONE_MS,
  NO_WORDS_MS,
  REPLACE_RETRY_MS,
  SOUND_FORGET_MS,
  VOICE_QUIET_MS,
  WORDS_LATE_MS,
} from "./call.ts";

type Desk = ReturnType<typeof desk>;

const LONG = "You have milk and two eggs. ".repeat(12).trim();

async function started(opts?: Parameters<typeof desk>[0]): Promise<Desk> {
  const d = desk(opts);
  await d.start();
  return d;
}

// An answer sounds, and goes on for as long as nobody stops it.
async function reads(d: Desk, answer = LONG): Promise<Desk> {
  await d.turn(null, text(answer));
  await d.run(JOIN_WAIT_MS);
  expect(d.reading.text).toBe(answer);
  await d.plays(4, 300);
  return d;
}

const held = (d: Desk) => d.reading.paused;

describe("a session that hears nothing", () => {
  // Google writes the words only when the member has finished: 30 s of speech
  // gave one sign at its start, and the words at its end.
  it("is not one in which a turn began: the member can speak for long", async () => {
    const d = await started();
    d.begins();
    await d.sound(30_000, () => expect(d.call.view.activity).toBe("listening"));
    expect(d.connects).toHaveLength(1);
    d.voice.events.onWords("A long story");
    await d.run(SENT_MS);
    expect(d.texts()).toEqual(["A long story"]);
  });

  it("is replaced while the member still speaks, and the bar says so when the new one hears nothing either", async () => {
    const d = await started({ holdLater: true });
    await d.sound(NO_WORDS_MS - 500);
    expect(d.connects).toHaveLength(1);
    await d.sound(1_000);
    expect(d.connects).toHaveLength(2);
    // It takes a while to open, and has not listened yet.
    await d.sound(3_000);
    await d.connects[1].open();
    await d.sound(200);
    expect(d.voice).toBe(d.connects[1].voice);
    await d.sound(NO_WORDS_MS - 700);
    expect(d.call.view.activity).toBe("listening");
    await d.sound(1_000);
    expect(d.call.view.activity).toBe("noWords");
    expect(d.notes("replace", "swap", "noWords")).toEqual([
      "replace deaf",
      "swap",
      "noWords",
    ]);

    // The first sign that the member is heard, not only their words.
    d.begins();
    await d.run(100);
    expect(d.call.view.activity).toBe("listening");
  });

  it("stays when no new one opens: the bar says so, and words that come late take the line away", async () => {
    const d = await started({ holdLater: true });
    await d.sound(NO_WORDS_MS + 500);
    expect(d.call.view.activity).toBe("listening");
    await d.connects[1].fail(new Error("no"));
    await d.run(200);
    expect(d.call.view).toMatchObject({ phase: "live", activity: "noWords" });
    d.voice.events.onWords("Are you there");
    await d.run(100);
    expect(d.call.view.activity).toBe("listening");
    await d.run(SENT_MS);
    expect(d.texts()).toEqual(["Are you there"]);
  });

  it("is not replaced later for sound from before a new one failed to open", async () => {
    const d = await started({ holdLater: true });
    await d.sound(NO_WORDS_MS + 500);
    await d.connects[1].fail(new Error("no"));
    await d.run(REPLACE_RETRY_MS + 5_000);
    expect(d.connects).toHaveLength(2);
  });

  // "Hello? ... Can you hear me?"
  it("is found by short calls with pauses between them", async () => {
    const d = await started();
    const calls = async (n: number) => {
      for (let i = 0; i < n; i++) {
        await d.sound(1_000);
        await d.run(3_000);
      }
    };
    const enough = Math.ceil(NO_WORDS_MS / 1_000) + 1;
    await calls(enough);
    expect(d.connects).toHaveLength(2);
    expect(d.call.view.activity).toBe("listening");
    await calls(enough);
    expect(d.call.view.activity).toBe("noWords");
  });

  it("is not found by keys and taps, or by sounds that are far apart", async () => {
    const taps = await started();
    taps.agent(true);
    for (let i = 0; i < 100; i++) {
      await taps.sound(200);
      await taps.run(1_200);
    }
    expect(taps.connects).toHaveLength(1);

    for (const [pause, connects] of [
      [SOUND_FORGET_MS + 1_000, 1],
      [SOUND_FORGET_MS - 2_000, 2],
    ]) {
      const d = await started();
      await d.sound(NO_WORDS_MS - 1_000);
      await d.run(pause);
      await d.sound(NO_WORDS_MS - 1_000);
      expect({ pause, connects: d.connects.length }).toEqual({
        pause,
        connects,
      });
    }
  });

  // A cough is a turn with no words. It was heard.
  it.each(["", "Thank you"])(
    "counts only the sound since the last turn: %p",
    async (words) => {
      const d = await started();
      await d.sound(NO_WORDS_MS - 1_000);
      await d.speak(words, 300);
      await d.sound(NO_WORDS_MS - 1_000);
      expect(d.connects).toHaveLength(1);
      await d.sound(1_500);
      expect(d.connects).toHaveLength(2);
    },
  );

  // Without this one bad session more makes the whole call deaf.
  it("is replaced again every 30 s while there is new sound, and the line stays", async () => {
    const d = await started();
    const speaksUntil = async (done: () => boolean) => {
      for (let i = 0; i < 40 && !done(); i++) {
        await d.sound(1_000);
        await d.run(1_000);
      }
      expect(done()).toBe(true);
      return d.now();
    };
    const replaced = await speaksUntil(() => d.connects.length === 2);
    const told = await speaksUntil(() => d.call.view.activity === "noWords");
    expect(d.connects).toHaveLength(2);
    const again = await speaksUntil(() => {
      expect(d.call.view.activity).toBe("noWords");
      return d.connects.length === 3;
    });
    expect(again - replaced).toBeGreaterThanOrEqual(REPLACE_RETRY_MS - 2_000);
    expect(again - told).toBeLessThanOrEqual(REPLACE_RETRY_MS + 4_000);
    await d.run(200);
    expect(d.voice).toBe(d.connects[2].voice);
    expect(d.call.view.activity).toBe("noWords");
    // Nobody speaks: nothing to try it with.
    await d.run(REPLACE_RETRY_MS + 10_000);
    expect(d.connects).toHaveLength(3);
  });

  it("goes at once also when its planned successor waits for a quiet moment", async () => {
    const d = await started({ holdLater: true });
    // Not begun yet, so the moment does not come.
    await d.asked("What is left", "You have milk");
    d.voice.events.onReplace();
    await d.connects[1].open();
    await d.run(3_000);
    expect(d.voice).toBe(d.connects[0].voice);
    await d.sound(NO_WORDS_MS + 500);
    expect(d.voice).toBe(d.connects[1].voice);
    expect(d.connects).toHaveLength(2);
  });

  // The provider ends the old one soon, and the call with it.
  it.each(["before", "after"])(
    "is still replaced as the provider asked %s it was found, when that failed once and the member is heard again",
    async (when) => {
      const d = await started({ holdLater: true });
      if (when === "before") d.voice.events.onReplace();
      await d.sound(NO_WORDS_MS + 500);
      if (when === "after") d.voice.events.onReplace();
      expect(d.connects).toHaveLength(2);
      await d.connects[1].fail(new Error("no"));
      await d.ask("Can you hear me now");
      await d.run(REPLACE_RETRY_MS + 1_000);
      expect(d.connects).toHaveLength(3);
    },
  );

  // With a used-up key each new one fails as soon as it is there.
  it("is not replaced over and over when each new one asks for it at once", async () => {
    const d = await started();
    d.agent(true);
    d.voice.events.onReplace();
    await d.run(1_000);
    expect(d.connects).toHaveLength(2);
    for (let i = 0; i < 5; i++) {
      d.voice.events.onReplace();
      await d.run(5_000);
    }
    expect(d.connects).toHaveLength(2);
    await d.run(10_000);
    expect(d.connects).toHaveLength(3);
  });

  it.each(["is deaf", "heard the member and is then asked to go"])(
    "is replaced with no wait when it took over a moment ago and %s",
    async (what) => {
      const d = await started();
      d.voice.events.onReplace();
      await d.run(MEMBER_DONE_MS);
      expect(d.voice).toBe(d.connects[1].voice);
      if (what === "is deaf") await d.sound(NO_WORDS_MS + 500);
      else {
        await d.ask("Can you hear me now");
        expect(d.connects).toHaveLength(2);
        d.voice.events.onReplace();
      }
      expect(d.connects).toHaveLength(3);
    },
  );

  // It hears after all, and only it has the start of the sentence.
  it("keeps the member's turn when that begins before the new one is open", async () => {
    const d = await started({ holdLater: true });
    await d.sound(NO_WORDS_MS + 500);
    expect(d.connects).toHaveLength(2);
    d.begins();
    await d.connects[1].open();
    await d.sound(2_000);
    expect(d.voice).toBe(d.connects[0].voice);
    d.voice.events.onWords("Can you hear me now");
    await d.run(SENT_MS);
    expect(d.texts()).toEqual(["Can you hear me now"]);
  });
});

describe("a turn that began and then gave nothing", () => {
  const LATE = WORDS_LATE_MS + 500;

  it("does not keep the next turn from holding what is read out", async () => {
    const d = await started();
    d.begins();
    await d.run(LATE);
    await reads(d);
    expect(held(d)).toBe(false);
    d.begins();
    expect(held(d)).toBe(true);
  });

  it("makes the session a deaf one when it held much sound, and not when it held little", async () => {
    for (const [ms, connects] of [
      [NO_WORDS_MS + 1_000, 2],
      [1_000, 1],
    ]) {
      const d = await started();
      d.begins();
      await d.sound(ms);
      expect(d.connects).toHaveLength(1);
      await d.run(LATE);
      expect({ ms, connects: d.connects.length }).toEqual({ ms, connects });
    }
  });

  // With the real Google the words of a long turn came up to 2 s late.
  it("is waited for a little longer before a new session takes over", async () => {
    const d = await started();
    d.begins();
    await d.sound(NO_WORDS_MS + 1_000);
    await d.run(LATE + 1_000);
    expect(d.connects).toHaveLength(2);
    expect(d.voice).toBe(d.connects[0].voice);
    d.voice.events.onWords("A long story");
    await d.run(SENT_MS);
    expect(d.texts()).toEqual(["A long story"]);
    await d.run(MEMBER_DONE_MS);
    expect(d.voice).toBe(d.connects[1].voice);
  });

  it("gives the words that were written so far, and later only the rest", async () => {
    const d = await started();
    d.begins();
    d.voice.events.onHearing("Look in the fridge");
    await d.run(LATE + SENT_MS);
    expect(d.texts()).toEqual(["Look in the fridge"]);
    expect(d.notes("words")).toEqual(["words late"]);
    d.voice.events.onWords("Look in the fridge and in the cellar");
    await d.run(SENT_MS);
    expect(d.texts()).toEqual(["Look in the fridge", "and in the cellar"]);
  });

  it("gives those words also when the next turn begins right after", async () => {
    const d = await started();
    d.begins();
    d.voice.events.onHearing("Look in the fridge");
    await d.run(LATE);
    await d.speak("and in the cellar");
    await d.run(SENT_MS);
    expect(d.texts().join(" ")).toBe("Look in the fridge and in the cellar");
  });

  // Google can leave one open and go on with the next.
  it("gives the words that were written so far also when the next turn begins without its end", async () => {
    const d = await started();
    d.begins();
    d.voice.events.onHearing("Look in the fridge");
    await d.run(300);
    // A turn of its own: words that it repeats are said twice.
    await d.speak("Look in the fridge again");
    await d.run(SENT_MS);
    expect(d.texts().join(" ")).toBe(
      "Look in the fridge Look in the fridge again",
    );
  });

  // The reading is somewhere else by then.
  it("is still an echo when its words come late", async () => {
    const d = await started();
    const start = "The milk is in the fridge door behind the juice. ";
    await reads(d, start + "There is bread on the shelf. ".repeat(20).trim());
    await d.plays(start.length - 2);
    d.begins();
    await d.run(LATE);
    expect(held(d)).toBe(false);
    await d.plays(400);
    d.voice.events.onWords("in the fridge door behind the juice");
    await d.run(SENT_MS);
    expect(d.texts()).toEqual([]);
    expect(d.reading.stopped).toBe(false);
  });
});

describe("sound over a reading, with no sign that the session hears it", () => {
  // The mic hears the voice, so its sound stops with the voice.
  const echoes = (d: Desk, ms: number) =>
    d.run(ms, () => {
      if (d.reading.sounding()) d.voice.events.onSound(d.now());
    });

  it("holds the reading and replaces the session, and the member's words then end the reading", async () => {
    const d = await reads(await started({ holdLater: true }));
    await d.sound(HOLD_AFTER_MS - 300);
    expect(held(d)).toBe(false);
    await d.sound(600);
    expect(held(d)).toBe(true);
    expect(d.connects).toHaveLength(1);
    await d.sound(900);
    expect(d.connects).toHaveLength(2);
    await d.sound(1_500);
    await d.connects[1].open();
    await d.sound(300);
    expect(d.voice).toBe(d.connects[1].voice);
    expect(held(d)).toBe(true);
    await d.speak("Stop reading");
    expect(d.readings[0].stopped).toBe(true);
    await d.run(SENT_MS);
    expect(d.sent).toMatchObject([
      { text: "Stop reading", heard: expect.any(String) },
    ]);
    expect(d.notes("hold", "replace", "cut")).toEqual([
      "hold sound",
      "replace deaf",
      "cut",
    ]);
  });

  it("lets it go on when the member is done, not in a pause of theirs", async () => {
    const d = await reads(await started());
    await d.sound(4_000);
    await d.run(MEMBER_DONE_MS - 500);
    expect(held(d)).toBe(true);
    await d.sound(1_000);
    await d.run(MEMBER_DONE_MS - 500);
    expect(held(d)).toBe(true);
    await d.run(1_000);
    expect([held(d), d.reading.stopped]).toEqual([false, false]);
    expect(d.notes("goOn")).toEqual(["goOn quiet"]);
  });

  it("does not let it go on because the new session takes over between two words", async () => {
    const d = await reads(await started({ holdLater: true }));
    await d.sound(3_000);
    expect(d.connects).toHaveLength(2);
    await d.run(200);
    await d.connects[1].open();
    await d.run(300);
    expect(d.voice).toBe(d.connects[1].voice);
    expect(held(d)).toBe(true);
    await d.run(MEMBER_DONE_MS);
    expect(held(d)).toBe(false);
  });

  it("goes on soon when the sound was the voice's own, and that reading is not held for it again", async () => {
    const d = await reads(await started());
    await echoes(d, HOLD_AFTER_MS + 300);
    expect(held(d)).toBe(true);
    await echoes(d, 1_300);
    expect(held(d)).toBe(false);
    await echoes(d, 4 * NO_WORDS_MS);
    expect(d.reading.pauses).toBe(1);
    // A turn of the member still holds it.
    d.begins();
    expect(held(d)).toBe(true);
    d.voice.events.onWords("");
    await d.tells();
    await d.run(3_000);
    // The voice in the mic says nothing about the session.
    expect(d.connects).toHaveLength(1);
    expect(d.call.view.activity).toBe("listening");
  });

  // "Wait, stop" and then silence looks like an echo, so one alone must not
  // take the member's voice away.
  it("holds the next answers too, until it was the voice's own in several", async () => {
    const d = await started();
    for (let i = 1; i <= ECHO_HOLDS + 2; i++) {
      await reads(d, `${LONG} ${i}`);
      await echoes(d, HOLD_AFTER_MS + 2_000);
      expect({ i, pauses: d.reading.pauses }).toEqual({
        i,
        pauses: i <= ECHO_HOLDS ? 1 : 0,
      });
      await d.tells();
    }
  });

  it("in a loud room goes on after a limit, and holds nothing more until the member is heard", async () => {
    const d = await reads(await started());
    await d.sound(HOLD_AFTER_MS + 300);
    expect(held(d)).toBe(true);
    await d.sound(HOLD_MAX_MS - 1_000, () => expect(held(d)).toBe(true));
    await d.sound(1_500);
    expect(held(d)).toBe(false);
    expect(d.notes("goOn")).toEqual(["goOn limit"]);
    await d.sound(5_000);
    await d.tells();
    await reads(d, `${LONG} two`);
    await d.sound(HOLD_AFTER_MS + 3_000);
    expect(d.reading.pauses).toBe(0);

    await d.speak("Louder, please");
    await d.run(SENT_MS);
    const [{ id }] = d.sent;
    await d.turn(user({ clientMessageId: id }), text(LONG));
    await d.plays(4, 300);
    await d.sound(HOLD_AFTER_MS + 300);
    expect(held(d)).toBe(true);
  });
});

// The browser's echo cancelling needs a moment after the voice starts: on a real
// call the mic gave "es" of the voice's "Yes" (task fa2ece93). A member's own
// short word at that time must still stop the voice.
describe("one short turn over the start of an answer", () => {
  // The turn begins when the voice has sounded for `ms` and is at `at`.
  const over = async (
    answer: string,
    at: number,
    ms: number,
    heard: string,
  ) => {
    const d = await started();
    await d.turn(null, text(answer));
    await d.run(JOIN_WAIT_MS);
    await d.plays(at, ms);
    await d.speak(heard);
    await d.run(SENT_MS);
    const { stopped, paused } = d.readings[0];
    return { sent: d.texts(), stopped, paused };
  };
  const YES = "Yes, I hear you. Lock the phone now and keep talking to me.";

  it.each([
    ["in its first second", 8, 600],
    ["while that word still sounds", 1, 200],
    ["at the end of that time", 20, ECHO_START_MS - 200],
  ])("is the end of the voice's word, %s", async (_, at, ms) => {
    expect(await over(YES, at, ms, "es")).toEqual({
      sent: [],
      stopped: false,
      paused: false,
    });
  });

  it.each([
    ["the end of a word, but later", YES, 20, ECHO_START_MS + 200, "es"],
    ["the end of a word that comes later", `Okay. ${YES}`, 4, 600, "es"],
    ["the start of a word", "Now I lock the phone.", 6, 600, "No"],
    ["the end of a word, and more", "Uno, dos, tres.", 4, 600, "No, wait"],
    ["no part of a word", "Nothing new so far.", 8, 600, "Stop"],
    // Spanish: "no" is the end of a word that starts many answers.
    ["less than half of a word", "Bueno, lo miro ahora.", 6, 600, "No"],
    ["one letter", YES, 8, 600, "s"],
    // A word of one character: "yes" over "Good, ...".
    ["one character", "좋네, 바로 할게요.", 3, 600, "네"],
  ])("is the member's: %s", async (_, answer, at, ms, heard) => {
    expect(await over(answer, at, ms, heard)).toMatchObject({
      sent: [heard],
      stopped: true,
    });
  });
});

describe("a microphone that does not work", () => {
  it.each(["muted", "ended", "suspended"] as const)(
    "is on the bar before all else, and holds what is read out until it is back: %s",
    async (state) => {
      const d = await reads(await started());
      d.voice.events.onMic(state);
      await d.run(MIC_GONE_MS - 300);
      expect(d.call.view.activity).toBe("speaking");
      expect(held(d)).toBe(false);
      await d.run(600);
      expect(d.call.view.activity).toBe("noMic");
      expect(held(d)).toBe(true);
      await d.run(HOLD_MAX_MS + 5_000);
      expect([held(d), d.reading.stopped]).toEqual([true, false]);
      d.agent(false, true);
      await d.run(200);
      expect(d.call.view.activity).toBe("noMic");

      d.voice.events.onMic("ok");
      await d.run(200);
      expect(d.call.view.activity).not.toBe("noMic");
      await d.run(MEMBER_DONE_MS);
      expect(held(d)).toBe(false);
      expect(d.notes("mic", "hold", "goOn")).toEqual([
        `mic ${state}`,
        "hold mic",
        "mic ok",
        "goOn mic",
      ]);
    },
  );

  it("starts no reading, and tells what waited when it is back", async () => {
    const d = await started();
    d.voice.events.onMic("ended");
    await d.run(MIC_GONE_MS + 200);
    await d.turn(null, text("The build is done."));
    await d.run(5_000);
    expect(d.said()).toEqual([]);
    d.voice.events.onMic("ok");
    await d.run(SAID_MS);
    expect(d.said()).toEqual(["The build is done."]);
  });

  // Some phones take it away for a moment when the sound changes its way out.
  it("is not told for a moment without it", async () => {
    const d = await reads(await started());
    const seen = new Set<string>();
    d.voice.events.onMic("muted");
    await d.run(MIC_GONE_MS - 300, () => seen.add(d.call.view.activity));
    d.voice.events.onMic("ok");
    await d.run(MIC_GONE_MS + 500, () => seen.add(d.call.view.activity));
    expect([...seen]).toEqual(["speaking"]);
    expect(d.reading.pauses).toBe(0);
  });

  // They only want to listen.
  it("does not matter while the member's own mute is on", async () => {
    const d = await reads(await started());
    d.call.setMuted(true);
    d.voice.events.onMic("muted");
    await d.run(MIC_GONE_MS + 2_000);
    expect(d.call.view.activity).toBe("speaking");
    expect(held(d)).toBe(false);
    d.call.setMuted(false);
    await d.run(MIC_GONE_MS + 300);
    expect(d.call.view.activity).toBe("noMic");
    expect(held(d)).toBe(true);
  });

  // A session that takes over with one that works says nothing about it.
  it("is over when the next session takes over and does not complain", async () => {
    const d = await started({ holdLater: true });
    d.voice.events.onMic("ended");
    await d.run(MIC_GONE_MS + 200);
    expect(d.call.view.activity).toBe("noMic");
    d.voice.events.onReplace();
    await d.connects[1].open();
    await d.run(3_000);
    expect(d.voice).toBe(d.connects[1].voice);
    expect(d.call.view.activity).toBe("listening");
  });
});

// It must tell a deaf session from an echo, and a message that the office
// refused from one that never was.
describe("what the server log gets", () => {
  it("is each step of a call, in order", async () => {
    const d = await started();
    await d.asked("What is left", "You have milk");
    await d.tells();
    await d.run(VOICE_QUIET_MS + 200);
    d.call.hangUp();
    expect(d.notes("start", "live", "turn", "words", "sent")).toEqual([
      "start",
      "live",
      "turn",
      "words sent",
      "sent",
    ]);
    expect(d.notes("read", "readEnd", "end")).toEqual([
      "read",
      "readEnd whole",
      "end hungUp",
    ]);
  });

  it("says what became of the words and of the reading", async () => {
    const d = await reads(await started());
    await d.speak("", 300);
    await d.speak("You have milk and two eggs", 300);
    expect(d.notes("words")).toEqual(["words empty", "words echo"]);
    d.answers.push(
      () => Promise.reject(new Error("no")),
      () => Promise.reject(new Error("no")),
    );
    await d.speak("Stop it now", 300);
    await d.run(SENT_MS + 2_000);
    expect(d.drafts).toEqual(["Stop it now"]);
    expect(d.notes("words").at(-1)).toBe("words sent");
    // An echo does not hold the same reading again.
    expect(d.notes("hold", "goOn", "cut")).toEqual([
      "hold turn",
      "goOn turn",
      "hold turn",
      "goOn turn",
      "cut",
    ]);
    expect(d.notes("sent")).toEqual([]);
    expect(d.notes("sendFailed").length).toBeGreaterThan(0);
  });

  it("is what the session that the member talks to tells about itself", async () => {
    const d = await started({ holdLater: true });
    const [old] = d.connects;
    old.voice.events.onLevel("low");
    old.voice.events.onGoogleError("limit");
    old.voice.events.onLink(false);
    old.voice.events.onLink(true);
    d.call.setMuted(true);
    d.call.setMuted(false);
    old.voice.events.onReplace();
    await microtasks();
    await d.connects[1].fail(new Error("no"));
    expect(
      d.notes("level", "googleError", "link", "mute", "replace", "openFailed"),
    ).toEqual([
      "level low",
      "googleError limit",
      "link down",
      "link up",
      "mute on",
      "mute off",
      "replace asked",
      "openFailed",
    ]);
  });

  // The server refuses a whole report for one event that is not in the set.
  it("has only names, reasons and numbers of the closed set", async () => {
    const d = await reads(await started());
    // A microphone can give anything.
    for (const loud of [Infinity, 3, NaN])
      d.voice.events.onLoud({ loud, noise: loud, sound: true }, d.now());
    await d.speak("Stop it now", 300);
    await d.sound(3 * NO_WORDS_MS);
    d.call.hangUp();
    expect(d.noted.length).toBeGreaterThan(5);
    expect(d.notes("heard")).toHaveLength(1);
    for (const event of d.noted) {
      const reasons: readonly string[] = CALL_EVENTS[event.name];
      const { name, ...rest } = event;
      if (name in CALL_NUMBERS) {
        const numbers: Record<string, { max: number; optional?: boolean }> =
          CALL_NUMBERS[name as keyof typeof CALL_NUMBERS];
        // As the server gets it.
        const got = JSON.parse(JSON.stringify(rest)) as Record<string, unknown>;
        expect(Object.keys(got).filter((key) => !(key in numbers))).toEqual([]);
        for (const [key, { max, optional }] of Object.entries(numbers)) {
          if (optional && !(key in got)) continue;
          expect({ key, type: typeof got[key] }).toEqual({
            key,
            type: "number",
          });
          expect(got[key]).toBeGreaterThanOrEqual(0);
          expect(got[key]).toBeLessThanOrEqual(max);
        }
        continue;
      }
      expect({ name, keys: Object.keys(rest) }).toEqual({
        name,
        keys: reasons.length > 0 ? ["reason"] : [],
      });
      if ("reason" in event) expect(reasons).toContain(event.reason);
    }
  });
});
