// A call with an agent (task d49f6630): its start, what goes to the agent, the
// tone, a long turn and a prompt on the screen. What is read out:
// call-readings.test.ts. The first text after the member's words:
// call-first-text.test.ts. The sessions and the end of a call:
// call-session.test.ts. A session or a microphone that does not work:
// call-hearing.test.ts.

import { describe, expect, it } from "bun:test";
import { NO_UPDATE } from "../../shared/no-update.ts";
import {
  lineOf,
  SENT_MS,
  SAID_MS,
  text,
  tool,
  result,
  user,
  desk,
} from "../test-support/voice-call-desk.ts";
import {
  CallStartError,
  JOIN_WAIT_MS,
  MEMBER_DONE_MS,
  MEMBER_QUIET_MS,
  RESEND_AFTER_MS,
  UPDATE_AFTER_MS,
  VOICE_QUIET_MS,
  WORDS_SETTLE_MS,
} from "./call.ts";

describe("the start of a call", () => {
  it("shows connecting until the voice is ready, then goes live", async () => {
    const d = desk({ hold: 1 });
    await d.start();
    expect(d.call.view).toMatchObject({ phase: "connecting", end: null });
    expect(d.connects[0].voice.activated).toBe(0);
    await d.connects[0].open();
    expect(d.call.view).toMatchObject({ phase: "live", activity: "listening" });
    expect(d.connects[0].voice.activated).toBe(1);
  });

  it("ends with the reason that connect gives, and with the connection when it gives none", async () => {
    const mic = { kind: "mic", problem: "denied" } as never;
    for (const [why, end] of [
      [new CallStartError(mic), mic],
      [new Error("socket"), { kind: "connection" }],
    ] as const) {
      const d = desk({ hold: 1 });
      await d.start();
      await d.connects[0].fail(why);
      expect(d.call.view).toMatchObject({ phase: "ended", end });
    }
  });

  // The microphone and Google's bill stay open otherwise.
  it("closes a session that opens after the member hung up", async () => {
    const d = desk({ hold: 1 });
    await d.start();
    d.call.hangUp();
    await d.connects[0].open();
    expect(d.call.view).toMatchObject({
      phase: "ended",
      end: { kind: "hungUp" },
    });
    const { voice } = d.connects[0];
    expect([voice.ended, voice.activated]).toEqual([1, 0]);
  });
});

describe("the member's words", () => {
  it("go as one message when a short pause cut the sentence in two, and as two after a long one", async () => {
    const d = desk();
    await d.start();
    await d.speak("Look in the fridge");
    await d.run(MEMBER_QUIET_MS - 400);
    expect(d.sent).toEqual([]);
    await d.speak("and tell me what is left");
    await d.run(SENT_MS);
    expect(d.texts()).toEqual(["Look in the fridge and tell me what is left"]);

    await d.ask("Also buy milk");
    expect(d.texts().slice(1)).toEqual(["Also buy milk"]);
    expect(d.sent[1].id).not.toBe(d.sent[0].id);
  });

  it("wait while the member goes on speaking after a finished part", async () => {
    const d = desk();
    await d.start();
    await d.speak("First this");
    await d.sound(SENT_MS + 500);
    expect(d.sent).toEqual([]);
    d.voice.events.onWords("then that");
    await d.run(SENT_MS);
    expect(d.texts()).toEqual(["First this then that"]);
  });

  // The written words can come a while after the sound.
  it("go as one message when two parts are written down late, one after the other", async () => {
    const d = desk();
    await d.start();
    await d.sound(800);
    await d.run(MEMBER_QUIET_MS + 500);
    d.voice.events.onWords("Look in the fridge");
    await d.run(WORDS_SETTLE_MS - 300);
    d.voice.events.onWords("and in the cellar");
    await d.run(SENT_MS);
    expect(d.texts()).toEqual(["Look in the fridge and in the cellar"]);
  });

  // A slow office answer must not turn "do X" and "no, do Y" around.
  it("go in the order they were said: the second message waits for the first one's answer", async () => {
    const d = desk();
    await d.start();
    const first = Promise.withResolvers<void>();
    d.answers.push(() => first.promise);
    await d.ask("Book the train");
    await d.speak("No, book the bus");
    await d.run(SENT_MS);
    expect(d.texts()).toEqual(["Book the train"]);
    first.resolve();
    await d.run(300);
    expect(d.texts()).toEqual(["Book the train", "No, book the bus"]);
  });
});

describe("the voice heard through the mic", () => {
  it("does not go to the agent when it began while the voice sounded, or just after with several words", async () => {
    const d = desk();
    await d.start();
    const answer = "The milk is in the fridge door behind the juice";
    await d.asked("What is left", answer);
    await d.plays(answer.length - 10);
    await d.speak("the milk is in the fridge door");
    await d.tells();
    await d.run(100);
    await d.speak("door behind the juice");
    await d.run(SENT_MS + 500);
    expect(d.texts()).toEqual(["What is left"]);
    // The same mic still takes the member's own words.
    await d.ask("Thank you, that helps");
  });

  // "The red one or the blue one?" - "The blue one."
  it("does not take a member's answer for an echo when it began after the voice had ended", async () => {
    const d = desk();
    await d.start();
    await d.turn(null, text("Do you want the red one or the blue one"));
    await d.tells();
    await d.run(500);
    await d.speak("The blue one");
    await d.run(SENT_MS);
    expect(d.texts()).toEqual(["The blue one"]);

    // A short answer can come sooner.
    await d.turn(null, text("Shall I say yes or no"));
    await d.run(JOIN_WAIT_MS);
    await d.tells();
    await d.run(200);
    await d.speak("Yes");
    await d.run(SENT_MS);
    expect(d.texts()).toEqual(["The blue one", "Yes"]);
  });
});

// People stop for a second or two inside a paragraph.
describe("while the member talks", () => {
  // One paragraph of about 20 s.
  async function paragraph(d: ReturnType<typeof desk>, during?: () => void) {
    for (const [i, [part, pause]] of (
      [
        ["So I was looking at the page this morning", 1_000],
        ["and people do not read all of that", 1_500],
        ["and what I would like is", 2_000],
        ["something with a picture at the top", 1_200],
        ["and then the prices at the end", 0],
      ] as const
    ).entries()) {
      await d.speak(part, 3_000);
      if (i === 1) during?.();
      await d.run(pause);
    }
  }

  it("nothing sounds in the pauses of a paragraph, and one tone comes after it", async () => {
    const d = desk();
    await d.start();
    await paragraph(d);
    const ended = d.now();
    expect([d.tones, d.said()]).toEqual([[], []]);
    d.agent(true);
    await d.run(15_000);
    expect(d.tones).toHaveLength(1);
    const after = d.tones[0] - ended;
    expect(after).toBeGreaterThan(2_000);
    expect(after).toBeLessThanOrEqual(MEMBER_DONE_MS + 300);
    expect(d.said()).toEqual([]);
    expect(d.texts().join(" ")).toEndWith("and then the prices at the end");
  });

  it("an office line that is ready in a paragraph waits for its end, and an answer is not read after it", async () => {
    const d = desk();
    await d.start();
    await paragraph(d, () => {
      d.agent(false, true);
      d.agent(true);
      d.entry(text("The build is done"));
      d.agent(false);
    });
    expect([d.tones, d.said()]).toEqual([[], []]);
    await d.run(MEMBER_DONE_MS + 300);
    expect(d.said()).toEqual([lineOf("prompt")]);
    await d.tells();
    await d.run(JOIN_WAIT_MS + SAID_MS);
    expect(d.said()).toEqual([lineOf("prompt")]);
    // The agent learns it once, with the first words that went after it.
    const told = d.sent.map((m) => m.heard).filter((h) => h !== undefined);
    expect(told).toEqual([""]);
  });
});

// The sign that the member was heard. No word is made up for it.
describe("the tone", () => {
  it("comes once in a wait, also when the member says more, and again after something was read", async () => {
    const d = desk();
    await d.start();
    const id = await d.ask("What is left");
    await d.run(3_000);
    expect(d.tones).toHaveLength(1);
    await d.ask("In the small fridge");
    await d.run(5_000);
    expect(d.tones).toHaveLength(1);
    await d.turn(user({ clientMessageId: id }), text("Milk."));
    await d.run(JOIN_WAIT_MS);
    await d.tells();
    await d.run(3_000);
    expect(d.tones).toHaveLength(1);
    await d.ask("And eggs");
    await d.run(3_000);
    expect(d.tones).toHaveLength(2);
  });

  it("does not come when the answer is there by then, nor after it", async () => {
    const d = desk();
    await d.start();
    const id = await d.ask("What is left");
    await d.turn(user({ clientMessageId: id }), text("Milk."));
    expect(d.said()).toEqual(["Milk."]);
    await d.tells();
    await d.run(5_000);
    expect(d.tones).toEqual([]);
  });

  it("does not come after a noise, an empty turn or an echo", async () => {
    const d = desk();
    await d.start();
    await d.sound(1_500);
    await d.run(4_000);
    await d.speak("");
    await d.run(4_000);
    await d.turn(null, text("The build is done and it is green"));
    await d.plays(18);
    await d.speak("The build is done");
    await d.tells();
    await d.run(5_000);
    expect(d.tones).toEqual([]);
    // The same member is heard.
    await d.ask("Thank you");
    await d.run(3_000);
    expect(d.tones).toHaveLength(1);
  });

  it("comes for the next words after a turn that had nothing to tell", async () => {
    const d = desk();
    await d.start();
    const id = await d.ask("Thank you");
    await d.run(2_000);
    await d.turn(user({ clientMessageId: id }), text(NO_UPDATE));
    await d.ask("One more thing");
    await d.run(2_000);
    expect(d.tones).toHaveLength(2);
    expect(d.said()).toEqual([]);
  });
});

it("the bar knows what reads: the member's voice, the browser's from its first text on, or nothing", async () => {
  const d = desk();
  await d.start();
  expect(d.call.view.voice).toBe("own");
  await d.turn(null, text("One"));
  d.reading.events.onBrowserVoice();
  expect(d.call.view.voice).toBe("browser");
  await d.tells();
  await d.turn(null, text("Two"));
  await d.tells();
  expect(d.call.view.voice).toBe("browser");
  // No sound at all. The next text is still tried.
  await d.turn(null, text("Three"));
  d.reading.end(false);
  expect(d.call.view.voice).toBe("none");
  await d.turn(null, text("Four"));
  await d.tells();
  expect(d.call.view.voice).toBe("browser");
  expect(d.said()).toEqual(["One", "Two", "Three", "Four"]);
});

describe("a turn that takes long", () => {
  // The agent works on it, and its first text was read to its end.
  async function works() {
    const d = desk();
    await d.start();
    const id = await d.ask("Clean up the list");
    d.entry(user({ clientMessageId: id }));
    d.agent(true);
    d.entry(text("On it."));
    await d.run(SAID_MS);
    expect(d.reading.text).toBe("On it.");
    await d.tells();
    // What was read before this point.
    const before = d.readings.length;
    return { d, said: () => d.said().slice(before) };
  }

  it("gives the newest text after 20 s with nothing said, and the end does not repeat it", async () => {
    const { d, said } = await works();
    d.entry(tool());
    d.entry(text("I read the list."));
    d.entry(tool());
    d.entry(text("I am sorting it."));
    d.entry(tool());
    await d.run(UPDATE_AFTER_MS - 500);
    expect(said()).toEqual([]);
    await d.run(1_000);
    expect(said()).toEqual(["I am sorting it."]);

    // Nothing new to tell: nothing more is said.
    await d.tells();
    await d.run(UPDATE_AFTER_MS + 2_000);
    expect(said()).toHaveLength(1);

    d.entry(result());
    d.entry(text("The list is clean."));
    d.agent(false);
    await d.run(SAID_MS);
    expect(said()).toEqual(["I am sorting it.", "The list is clean."]);
  });

  // With no tool step between them, both texts are parts of the answer.
  it("does not say the answer again when it already went as an update, and leaves no part of it out", async () => {
    const { d, said } = await works();
    d.entry(tool());
    d.entry(text("Two lines were double."));
    d.entry(text("The list is clean."));
    await d.run(UPDATE_AFTER_MS + 1_000);
    expect(said()).toEqual(["Two lines were double. The list is clean."]);
    await d.tells();
    d.entry(text("I kept a copy."));
    d.agent(false);
    await d.run(SAID_MS);
    expect(said().slice(1)).toEqual(["I kept a copy."]);
  });

  it("waits 20 s again with an update that the member spoke over before it sounded", async () => {
    const { d, said } = await works();
    d.entry(tool());
    d.entry(text("I am sorting it."));
    await d.run(UPDATE_AFTER_MS + 1_000);
    expect(said()).toEqual(["I am sorting it."]);
    await d.ask("Take your time");
    await d.run(UPDATE_AFTER_MS - 5_000);
    expect(said()).toHaveLength(1);
    await d.run(5_000);
    expect(said().slice(1)).toEqual(["I am sorting it."]);
  });

  it("counts the 20 s from the last speech of either side, and never tells NO_UPDATE", async () => {
    const { d, said } = await works();
    d.entry(tool());
    d.entry(text("I am sorting it."));
    await d.run(UPDATE_AFTER_MS - 5_000);
    await d.speak("Take your time");
    await d.run(UPDATE_AFTER_MS - 5_000);
    expect(said()).toEqual([]);
    await d.run(6_000);
    expect(said()).toEqual(["I am sorting it."]);
    await d.plays(5, 5_000);
    d.entry(tool());
    d.entry(text("Half of it is done."));
    await d.tells(5_000);
    await d.run(UPDATE_AFTER_MS - 1_000);
    expect(said()).toHaveLength(1);
    await d.run(2_000);
    expect(said().slice(1)).toEqual(["Half of it is done."]);
    await d.tells();

    d.entry(tool());
    d.entry(text(NO_UPDATE));
    await d.run(UPDATE_AFTER_MS + 2_000);
    d.agent(false);
    await d.run(SAID_MS);
    expect(said()).toHaveLength(2);
  });
});

describe("a prompt on the screen", () => {
  it("is announced once for each prompt, and does not end the turn that waits for it", async () => {
    const d = desk();
    await d.start();
    const id = await d.ask("Delete the old list");
    d.entry(user({ clientMessageId: id }));
    d.agent(true);
    d.entry(text("I will delete it."));
    // The agent stops first, and the prompt shows in the next frame.
    d.agent(false);
    d.agent(false, true);
    await d.run(SAID_MS);
    d.agent(false, true);
    await d.run(SAID_MS);
    expect(d.said()).toEqual([lineOf("prompt")]);
    expect(d.call.view.activity).toBe("prompt");
    await d.tells();

    // The line said it: the agent's words from before the OK are old now.
    d.agent(true);
    d.entry(tool());
    d.entry(result());
    await d.run(SAID_MS);
    d.agent(false, true);
    await d.run(SAID_MS);
    expect(d.said()).toEqual([lineOf("prompt"), lineOf("prompt")]);
    await d.tells();

    d.agent(true);
    d.entry(text("It is gone."));
    d.agent(false);
    await d.run(SAID_MS);
    expect(d.said().slice(2)).toEqual(["It is gone."]);
  });

  it("does not hold back the first text of the turn when that comes after the OK", async () => {
    const d = desk();
    await d.start();
    const id = await d.ask("Delete the old list");
    d.entry(user({ clientMessageId: id }));
    d.agent(true);
    d.entry(tool());
    d.agent(false, true);
    await d.run(SAID_MS);
    await d.tells();
    d.agent(true);
    d.entry(result());
    d.entry(text("It is gone. I check the other one."));
    await d.run(SAID_MS);
    expect(d.said()).toEqual([
      lineOf("prompt"),
      "It is gone. I check the other one.",
    ]);
  });

  // The member's words would wait behind it with no sign.
  it("is announced when it was open before the call, and when it is about another person's turn", async () => {
    const d = desk();
    await d.start({ working: false, prompt: true });
    await d.run(SAID_MS);
    expect(d.said()).toEqual([lineOf("prompt")]);

    const other = desk();
    await other.start();
    other.entry(user({ username: "Mia", clientMessageId: "x" }));
    other.agent(true);
    other.agent(false, true);
    await other.run(SAID_MS);
    expect(other.said()).toEqual([lineOf("prompt")]);
  });
});

describe("a message that the office refuses", () => {
  const refuse = () => Promise.reject(new Error("503"));

  it("is sent once more with the same id", async () => {
    const d = desk();
    await d.start();
    await d.turn(null, text("You have milk"));
    await d.plays(9);
    d.answers.push(refuse);
    await d.speak("Buy bread");
    await d.run(SENT_MS + RESEND_AFTER_MS + 500);
    const [first, second] = d.sent;
    expect(first).toMatchObject({ text: "Buy bread", heard: "You have" });
    expect(second).toEqual({ ...first, at: second.at });
    await d.run(SAID_MS + 3_000);
    expect([d.sent.length, d.drafts, d.readings.length]).toEqual([2, [], 1]);
  });

  it("goes into the draft after the second refusal, and a line says so", async () => {
    const d = desk();
    await d.start();
    d.answers.push(refuse, refuse);
    await d.ask("Buy milk");
    await d.run(RESEND_AFTER_MS + SAID_MS + 3_000);
    expect(d.sent).toHaveLength(2);
    expect(d.drafts).toEqual(["Buy milk"]);
    expect(d.said()).toEqual([lineOf("notSent")]);
  });
});

it("the bar says who does what", async () => {
  const d = desk();
  await d.start();
  expect(d.call.view).toMatchObject({ activity: "listening", working: false });
  d.agent(true);
  expect(d.call.view).toMatchObject({ activity: "working", working: true });
  // The line is about the screen. It has no sound yet.
  d.agent(false, true);
  d.agent(true);
  await d.run(500);
  expect(d.reading.text).toBe(lineOf("prompt"));
  expect(d.call.view.activity).toBe("working");
  await d.plays(3, 500);
  expect(d.call.view).toMatchObject({ activity: "speaking", working: true });
  // It waits for the member.
  d.begins();
  await d.run(VOICE_QUIET_MS + 300);
  expect(d.call.view.activity).toBe("working");
  d.agent(false);
  await d.run(500);
  expect(d.call.view).toMatchObject({ activity: "listening", working: false });
});
