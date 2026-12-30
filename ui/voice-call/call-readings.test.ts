// What a call reads out at the end of a turn, an answer that waits for newer
// words, and a reading that the member or an error breaks off.
import { describe, expect, it } from "bun:test";
import { NO_UPDATE } from "../../shared/no-update.ts";
import { MAX_SPEAK_WEIGHT, speechWeight } from "../../shared/voice.ts";
import {
  CODE,
  lineOf,
  SENT_MS,
  SAID_MS,
  type Entry,
  text,
  tool,
  result,
  error,
  user,
  system,
  desk,
} from "../test-support/voice-call-desk.ts";
import {
  JOIN_WAIT_MS,
  MAX_HEARD_CHARS,
  MAX_SPOKEN_CHARS,
  MEMBER_DONE_MS,
  NO_WORDS_MS,
  NOISE_AFTER_MS,
  RESEND_AFTER_MS,
  TICK_MS,
  TURN_SETTLE_MS,
  UPDATE_AFTER_MS,
  VOICE_QUIET_MS,
} from "./call.ts";

describe("what is read out at the end of a turn", () => {
  it("is the text after the last tool call, once", async () => {
    const d = desk();
    await d.start();
    const id = await d.ask("What is left");
    d.entry(user({ clientMessageId: id }));
    d.agent(true);
    d.entry(text("Let me look."));
    await d.run(SAID_MS);
    await d.tells();
    d.entry(tool());
    d.entry(result());
    d.entry(text("You have milk."), "answer");
    d.entry(text("You have milk."), "answer");
    // A background helper's call is not the agent's own.
    d.entry({
      ...tool(),
      metadata: { subagent: { parentToolUseId: "t1" } },
    });
    d.entry(text("And two eggs."));
    await d.run(SAID_MS);
    expect(d.said()).toEqual(["Let me look."]);
    d.agent(false);
    await d.run(SAID_MS + 2_000);
    expect(d.said()).toEqual(["Let me look.", "You have milk. And two eggs."]);
  });

  // The office shows a queued message only once its turn runs.
  it("is read too when the message shows after the turn began", async () => {
    const d = desk();
    await d.start();
    const id = await d.ask("What is left");
    d.agent(true);
    d.entry(user({ clientMessageId: id }));
    d.entry(text("Milk."));
    d.agent(false);
    await d.run(SAID_MS);
    expect(d.said()).toEqual(["Milk."]);
  });

  // The office sends such frames for the queue and the member ids, also between
  // a message and the start of its turn (seen on a real call).
  it("is not disturbed by agent frames that change neither state nor prompt", async () => {
    const d = desk();
    await d.start();
    const id = await d.ask("What is left");
    d.entry(user({ clientMessageId: id }));
    d.agent(false);
    await d.run(TURN_SETTLE_MS + 500);
    d.agent(true);
    d.entry(text("Milk."));
    d.agent(true);
    await d.run(500);
    d.agent(false);
    d.agent(false);
    await d.run(SAID_MS);
    d.agent(false);
    await d.run(SAID_MS);
    expect(d.said()).toEqual(["Milk."]);
  });

  it("is of this page's messages and of the agent's own turns, not of other people's or of a turn from before the call", async () => {
    // read: at once, only after a while or at the end, or never.
    const turns: [string, Entry | null, "at once" | "later" | "never"][] = [
      [
        "a message typed on this page",
        user({ clientMessageId: "typed" }),
        "at once",
      ],
      ["a turn the agent starts itself", null, "later"],
      [
        "another member's message",
        user({ username: "Mia", clientMessageId: "x" }),
        "never",
      ],
      ["another agent's message", user({ sender_agent_id: "a-2" }), "never"],
    ];
    for (const [whose, first, read] of turns) {
      const d = desk();
      await d.start();
      d.call.typed("typed");
      if (first) d.entry(first);
      d.agent(true);
      d.entry(text("Here it is."));
      await d.run(SAID_MS);
      const soon = d.said();
      // Long enough for an update during the turn, too.
      await d.run(UPDATE_AFTER_MS + 2_000);
      d.agent(false);
      await d.run(SAID_MS);
      expect({ whose, soon, said: d.said() }).toEqual({
        whose,
        soon: read === "at once" ? ["Here it is."] : [],
        said: read === "never" ? [] : ["Here it is."],
      });
    }

    const d = desk();
    await d.start({ working: true, prompt: false });
    d.entry(text("From before."));
    await d.run(UPDATE_AFTER_MS + 2_000);
    d.agent(false);
    await d.run(SAID_MS);
    expect(d.said()).toEqual([]);
    await d.turn(null, text("The build is done."));
    expect(d.said()).toEqual(["The build is done."]);
  });

  it("counts an entry that comes just after the agent stopped", async () => {
    const d = desk();
    await d.start();
    const id = await d.ask("What is left");
    d.entry(user({ clientMessageId: id }));
    d.agent(true);
    d.agent(false);
    await d.run(TURN_SETTLE_MS - 100);
    d.entry(text("Milk."));
    await d.run(SAID_MS);
    expect(d.said()).toEqual(["Milk."]);
  });

  it("belongs to the turn that ended, when the next message shows before the agent starts again", async () => {
    const d = desk();
    await d.start();
    const id = await d.ask("What is left");
    d.entry(user({ username: "Mia", clientMessageId: "x" }));
    d.agent(true);
    d.entry(text("For Mia."));
    d.agent(false);
    await d.turn(user({ clientMessageId: id }), text("Milk."));
    expect(d.said()).toEqual(["Milk."]);
  });

  it("is read one at a time", async () => {
    const d = desk();
    await d.start();
    const answered = (id: string, answer: string) => {
      d.entry(user({ clientMessageId: id }));
      d.agent(true);
      d.entry(text(answer));
      d.agent(false);
    };
    answered(await d.ask("Milk"), "Milk is on the list.");
    await d.run(SAID_MS);
    expect(d.said()).toEqual(["Milk is on the list."]);
    // The next one is ready before the first one sounds.
    d.call.typed("typed");
    answered("typed", "So are the eggs.");
    await d.run(300);
    expect(d.said()).toEqual(["Milk is on the list."]);
    await d.tells(2_000);
    expect(d.said()).toEqual(["Milk is on the list."]);
    await d.run(SAID_MS);
    expect(d.said()).toEqual(["Milk is on the list.", "So are the eggs."]);
  });

  it("waits until the member has finished", async () => {
    const d = desk();
    await d.start();
    const id = await d.ask("What is left");
    d.entry(user({ clientMessageId: id }));
    d.agent(true);
    d.entry(text("Milk."));
    d.agent(false);
    // Their turn gives no words, so it drops no answer.
    await d.speak("", 1_500);
    expect(d.said()).toEqual([]);
    await d.run(SAID_MS);
    expect(d.said()).toEqual(["Milk."]);
  });

  it("does not wait for a noise that has no words", async () => {
    const d = desk();
    await d.start();
    const id = await d.ask("What is left");
    d.entry(user({ clientMessageId: id }));
    d.agent(true);
    d.entry(text("Milk."));
    d.agent(false);
    await d.sound(NOISE_AFTER_MS - 1_000);
    expect(d.said()).toEqual([]);
    // It can take the sound for a member whom the session does not hear, and
    // try a new one first.
    await d.sound(NO_WORDS_MS + MEMBER_DONE_MS + 1_500);
    expect(d.said()).toEqual(["Milk."]);
  });

  // The office starts the next queued message at once, and a message to an
  // idle agent shows before its turn.
  it.each(["turn first", "message first"])(
    "is not lost when the next turn starts at once: %s",
    async (order) => {
      const d = desk();
      await d.start();
      const first = await d.ask("What is left");
      const second = await d.ask("And in the cellar");
      d.entry(user({ clientMessageId: first }));
      d.agent(true);
      d.entry(text("Milk."));
      d.agent(false);
      if (order === "turn first") d.agent(true);
      d.entry(user({ clientMessageId: second }));
      if (order === "message first") d.agent(true);
      d.entry(tool());
      d.entry(text("Wine."));
      await d.run(SAID_MS);
      expect(d.said()).toEqual(["Milk."]);
      await d.tells();
      d.agent(false);
      await d.run(SAID_MS);
      expect(d.said()).toEqual(["Milk.", "Wine."]);
    },
  );

  // The office starts that turn, and its text is a note to the agent's next
  // session.
  it("is not the note that the agent writes for a handoff, and the answer before it is still told", async () => {
    for (const key of [
      "systemEntries.autoHandoff.writingTokens",
      "systemEntries.autoHandoff.writingPercent",
      "systemEntries.autoHandoff.writingCompaction",
      "systemEntries.settingHandoff.writing",
    ] as const)
      // The handoff can begin at once after the answer, or a while later.
      for (const pause of [0, SAID_MS]) {
        const d = desk();
        await d.start();
        const id = await d.ask("Buy milk");
        d.entry(user({ clientMessageId: id }));
        d.agent(true);
        d.entry(text("Milk is on the list"));
        d.agent(false);
        await d.run(pause);
        await d.turn(system(key), text("Goal: the shopping list"));
        expect({ key, pause, said: d.said() }).toEqual({
          key,
          pause,
          said: ["Milk is on the list"],
        });
        // The next session's turns are told again.
        await d.tells();
        await d.exchange("And eggs", "Eggs too");
      }
  });

  it("is cut at the limit, between words, and then says that the rest is in the chat", async () => {
    const d = desk();
    await d.start();
    d.call.typed("typed");
    const fits = "a".repeat(MAX_SPOKEN_CHARS);
    await d.turn(user({ clientMessageId: "typed" }), text(fits));
    expect(d.said()).toEqual([fits]);
    await d.tells();

    const long = "word ".repeat(MAX_SPOKEN_CHARS).trim();
    d.call.typed("typed-2");
    await d.turn(user({ clientMessageId: "typed-2" }), text(long));
    const [, kept] = /^([^]*)\n\n<line rest>$/.exec(d.reading.text)!;
    expect(kept.length).toBeLessThanOrEqual(MAX_SPOKEN_CHARS);
    expect(kept.length).toBeGreaterThan(MAX_SPOKEN_CHARS - 10);
    expect(new Set(kept.split(" "))).toEqual(new Set(["word"]));
  });

  it("is an office line for a failure or for code alone, and nothing for a turn with nothing to tell", async () => {
    const mine = () => user({ clientMessageId: "typed" });
    const rows: [string, (Entry | null)[], string[]][] = [
      ["an error", [mine(), error()], [lineOf("failed")]],
      ["no text at all", [mine(), tool(), result()], [lineOf("failed")]],
      ["text after an error", [mine(), error(), text("Milk.")], ["Milk."]],
      ["only code", [mine(), text(CODE)], [lineOf("onScreen")]],
      ["no update", [mine(), tool(), text(NO_UPDATE)], []],
      [
        "an interrupted turn",
        [mine(), text("I will"), system("systemEntries.interrupted")],
        [],
      ],
      // This line is about the turn before.
      [
        "the turn after an interrupted one",
        [mine(), system("systemEntries.previousInterrupted"), text("Milk.")],
        ["Milk."],
      ],
      ["an own turn with no text", [null, tool(), result()], []],
    ];
    for (const [what, [first, ...rest], said] of rows) {
      const d = desk();
      await d.start();
      if (first) d.call.typed("typed");
      await d.turn(first, ...(rest as Entry[]));
      await d.run(2_000);
      expect({ what, said: d.said() }).toEqual({ what, said });
      if (said.length) await d.tells();
      // The next turn is read as usual.
      await d.turn(null, text("Later."));
      expect({ what, last: d.said().at(-1) }).toEqual({ what, last: "Later." });
    }
  });

  it("says that a turn failed when the error came after some text", async () => {
    const d = desk();
    await d.start();
    d.call.typed("typed");
    await d.turn(
      user({ clientMessageId: "typed" }),
      text("I will look."),
      error(),
    );
    expect(d.said().at(-1)).toBe(lineOf("failed"));
  });
});

// The answer was not ready when the newer words went, and nothing told the agent
// that it is not read (call-older-answers.test.ts has the others). It is read as
// one text with the newer answer; it never waits for an answer that takes long
// or does not come.
describe("an answer that waits while newer words are with the agent", () => {
  const FIRST = "The fridge is fine.";
  const SECOND = "I am in the office.";

  // The newer words have just gone when the page hears of the first turn's end.
  async function crossed() {
    const d = desk();
    await d.start();
    const first = await d.ask("How is the fridge");
    d.entry(user({ clientMessageId: first }));
    d.agent(true);
    d.entry(text(FIRST));
    await d.speak("And where are you");
    for (let i = 0; i < 20 && d.sent.length < 2; i++) await d.run(TICK_MS);
    d.agent(false);
    await d.run(TURN_SETTLE_MS);
    expect(d.sent.map((m) => m.heard)).toEqual([undefined, undefined]);
    expect(d.said()).toEqual([]);
    return d;
  }
  type Crossed = Awaited<ReturnType<typeof crossed>>;
  const begins = (d: Crossed) => {
    d.entry(user({ clientMessageId: d.sent.at(-1)!.id }));
    d.agent(true);
  };
  const untilOf = (d: Crossed, ms: number) =>
    d.run(d.sent.at(-1)!.at + ms - d.now());

  it("is told with the newer answer, as one text in order", async () => {
    const d = await crossed();
    begins(d);
    await untilOf(d, JOIN_WAIT_MS - 1_000);
    expect(d.said()).toEqual([]);
    d.entry(text(SECOND));
    d.agent(false);
    await d.run(SAID_MS);
    expect(d.readings.map((r) => r.text)).toEqual([`${FIRST}\n\n${SECOND}`]);
    await d.tells();
    await d.run(JOIN_WAIT_MS + SAID_MS);
    expect(d.readings.map((r) => r.text)).toHaveLength(1);
  });

  // The words wait behind a turn that a typed message started.
  it("waits its whole time also when the words were there long before it", async () => {
    const d = desk();
    await d.start();
    d.call.typed("typed");
    d.entry(user({ clientMessageId: "typed" }));
    d.agent(true);
    d.entry(tool());
    d.entry(result());
    await d.ask("And where are you");
    await untilOf(d, JOIN_WAIT_MS + 1_000);
    d.entry(text(FIRST));
    d.agent(false);
    await d.run(500);
    begins(d);
    await d.run(JOIN_WAIT_MS - 2_000);
    expect(d.said()).toEqual([]);
    d.entry(text(SECOND));
    d.agent(false);
    await d.run(SAID_MS);
    expect(d.readings.map((r) => r.text)).toEqual([`${FIRST}\n\n${SECOND}`]);
  });

  it("is told alone after the wait, and the newer answer after it", async () => {
    const d = await crossed();
    begins(d);
    await untilOf(d, JOIN_WAIT_MS - 300);
    expect(d.said()).toEqual([]);
    await d.run(800);
    expect(d.said()).toEqual([FIRST]);
    await d.tells();
    d.entry(text(SECOND));
    d.agent(false);
    await d.run(SAID_MS);
    expect(d.said()).toEqual([FIRST, SECOND]);
  });

  it("is told after the wait when the newer turn has only begun to talk, and then its first text at once", async () => {
    const d = await crossed();
    begins(d);
    d.entry(text("Let me check."));
    await untilOf(d, JOIN_WAIT_MS - 300);
    expect(d.said()).toEqual([]);
    await d.run(800);
    expect(d.said()).toEqual([FIRST]);
    await d.tells();
    await d.run(VOICE_QUIET_MS + 300);
    expect(d.said()).toEqual([FIRST, "Let me check."]);
    await d.tells();
    d.entry(tool());
    d.entry(text(SECOND));
    d.agent(false);
    await d.run(SAID_MS);
    expect(d.said()).toEqual([FIRST, "Let me check.", SECOND]);
  });

  // What the newer turn does, and what is then told before the wait is over.
  const noAnswer: [string, (d: Crossed) => void, string[]][] = [
    [
      "runs a tool",
      (d) => {
        begins(d);
        d.entry(tool());
      },
      [FIRST],
    ],
    [
      "fails",
      (d) => {
        begins(d);
        d.entry(error());
        d.agent(false);
      },
      [FIRST, lineOf("failed")],
    ],
    [
      "is stopped",
      (d) => {
        begins(d);
        d.entry(text("I am"));
        d.entry(system("systemEntries.interrupted"));
        d.agent(false);
      },
      [FIRST],
    ],
    [
      "has nothing to tell",
      (d) => {
        begins(d);
        d.entry(text(NO_UPDATE));
        d.agent(false);
      },
      [FIRST],
    ],
  ];
  it.each(noAnswer)(
    "is told at once when the newer turn %s",
    async (_what, happens, told) => {
      const d = await crossed();
      happens(d);
      await untilOf(d, JOIN_WAIT_MS - 1_000);
      expect(d.said().join(" ")).toStartWith(FIRST);
      await d.tells();
      await d.run(SAID_MS);
      expect(d.said().join(" ")).toBe(told.join(" "));
    },
  );

  it("is told when the office does not take the newer words", async () => {
    const d = desk();
    await d.start();
    const first = await d.ask("How is the fridge");
    d.answers.push(
      () => Promise.reject(new Error("503")),
      () => Promise.reject(new Error("503")),
    );
    d.entry(user({ clientMessageId: first }));
    d.agent(true);
    d.entry(text(FIRST));
    await d.speak("And where are you");
    d.agent(false);
    await d.run(SENT_MS + RESEND_AFTER_MS + 1_000);
    expect(d.drafts).toEqual(["And where are you"]);
    await d.run(SAID_MS);
    await d.tells();
    await d.run(SAID_MS);
    expect(d.said().toSorted()).toEqual([lineOf("notSent"), FIRST].toSorted());
  });

  // The agent is told what was heard of its words, never of the office's.
  it("is not in one text with an office line, and the order stays", async () => {
    const d = desk();
    await d.start();
    const [a, b] = [await d.ask("Try it again"), await d.ask("Who are you")];
    for (const [id, end] of [
      [a, error()],
      [b, text(SECOND)],
    ] as const) {
      d.entry(user({ clientMessageId: id }));
      d.agent(true);
      d.entry(end);
      d.agent(false);
    }
    await d.run(1_000);
    expect(d.readings.map((r) => r.text)).toEqual([lineOf("failed")]);
    await d.tells();
    await d.run(SAID_MS);
    expect(d.readings.map((r) => r.text)).toEqual([lineOf("failed"), SECOND]);
  });

  it("leaves room for the newer answer when it is long itself", async () => {
    const d = desk();
    await d.start();
    const long = "word ".repeat(MAX_SPOKEN_CHARS);
    const [a, b] = [await d.ask("Read it to me"), await d.ask("Who are you")];
    for (const [id, answer] of [
      [a, long],
      [b, SECOND],
    ]) {
      d.entry(user({ clientMessageId: id }));
      d.agent(true);
      d.entry(text(answer));
      d.agent(false);
    }
    await d.run(SAID_MS);
    expect(d.readings).toHaveLength(1);
    expect(d.reading.text).toEndWith(`${lineOf("rest")}\n\n${SECOND}`);
  });

  // The office refuses a longer text (MAX_SPEAK_WEIGHT), and a Chinese
  // character counts twice.
  it("is told by itself when one request cannot take both", async () => {
    const d = desk();
    await d.start();
    const long = "牛奶。".repeat(MAX_SPOKEN_CHARS);
    const [a, b] = [await d.ask("Read it to me"), await d.ask("Read more")];
    for (const id of [a, b]) {
      d.entry(user({ clientMessageId: id }));
      d.agent(true);
      d.entry(text(long));
      d.agent(false);
    }
    await d.run(SAID_MS);
    await d.tells();
    await d.run(SAID_MS);
    expect(d.readings).toHaveLength(2);
    expect(d.readings[1].text).toBe(d.readings[0].text);
    for (const { text: part } of d.readings)
      expect(speechWeight(part)).toBeLessThanOrEqual(MAX_SPEAK_WEIGHT.google);
  });
});

describe("a member who speaks while an answer is read", () => {
  const ANSWER = "You have milk and two eggs";
  const heardOf = (d: ReturnType<typeof desk>) => d.sent.map((m) => m.heard);

  async function answered(answer = ANSWER) {
    const d = desk();
    await d.start();
    await d.asked("What is left", answer);
    return d;
  }

  it("holds it at once, before any word is written, and ends it with their words, however long it is", async () => {
    for (const answer of [ANSWER, `${ANSWER}, ${"and juice ".repeat(150)}`]) {
      const d = await answered(answer.trim());
      const { reading } = d;
      await d.plays("You have milk ".length);
      d.begins();
      expect([reading.paused, reading.stopped]).toEqual([true, false]);
      // It stays silent over a long turn.
      const { voice } = d;
      await d.run(6_000, () => {
        voice.events.onSound(d.now());
        expect(reading.paused).toBe(true);
      });
      voice.events.onWords("Wait, is the cheese gone");
      expect(reading.stopped).toBe(true);
      await d.run(SENT_MS);
      expect(d.texts().at(-1)).toBe("Wait, is the cheese gone");
      // It is over for good.
      await d.run(JOIN_WAIT_MS + 5_000);
      expect(d.readings).toHaveLength(1);
    }
  });

  // An echo, or a cough.
  it.each([
    ["the voice itself", "milk and two eggs"],
    ["no words", ""],
  ])("does not end it with %s: it goes on at once", async (_what, words) => {
    const d = await answered();
    const { reading } = d;
    await d.plays(ANSWER.length - 5);
    await d.speak(words, 500);
    expect([reading.paused, reading.stopped, reading.pauses]).toEqual([
      false,
      false,
      1,
    ]);
    await d.tells();
    await d.run(SENT_MS + SAID_MS);
    expect(d.texts()).toEqual(["What is left"]);
    expect(d.readings).toHaveLength(1);
  });

  // On a loudspeaker each echo would hold it again.
  it("is not held a second time by an echo, but still ends with their words", async () => {
    const d = await answered(`${ANSWER} ${"and juice ".repeat(20)}`.trim());
    const { reading } = d;
    await d.plays(ANSWER.length);
    await d.speak("milk and two eggs", 500);
    await d.plays(ANSWER.length + 20);
    await d.speak("and juice and juice", 500);
    expect([reading.pauses, reading.stopped]).toEqual([1, false]);
    await d.plays(ANSWER.length + 40);
    await d.speak("Stop, please", 500);
    expect(reading.stopped).toBe(true);
    await d.run(SENT_MS);
    expect(d.texts().slice(1)).toEqual(["Stop, please"]);
    // The next answer is held again.
    await d.turn(user({ clientMessageId: d.sent[1].id }), text("I stopped"));
    await d.plays(4);
    d.begins();
    expect(d.reading.paused).toBe(true);
  });

  // The whole answer holds many words. Only those that sound now can come back
  // through the mic.
  it("is heard when their word stands elsewhere in the answer", async () => {
    const filler = "the shelf is full of juice and bread and rice ";
    const answer = `Yes, ${filler.repeat(6)}so I can stop here`;
    for (const word of ["Yes", "Stop"]) {
      const d = await answered(answer);
      await d.plays(filler.length * 3);
      await d.speak(word, 300);
      await d.run(SENT_MS);
      expect({ word, last: d.texts().at(-1) }).toEqual({ word, last: word });
      expect(d.readings[0].stopped).toBe(true);
    }
  });

  // Google does not always end a turn.
  it("does not hold it for good when their turn gets no words and no end", async () => {
    const d = await answered();
    const { reading } = d;
    await d.plays(9);
    d.begins();
    await d.run(1_500);
    expect(reading.paused).toBe(true);
    await d.run(3_500);
    expect([reading.paused, reading.stopped]).toEqual([false, false]);
  });

  // The words come between the request for the sound and the sound.
  it("ends it also when nothing of it sounded yet, but a noise does not", async () => {
    const d = await answered();
    d.begins();
    expect(d.reading.paused).toBe(true);
    await d.ask("And where are you");
    expect(d.readings[0].stopped).toBe(true);
    expect(heardOf(d)).toEqual([undefined, ""]);
    await d.turn(user({ clientMessageId: d.sent[1].id }), text("At home."));
    await d.tells();
    await d.run(JOIN_WAIT_MS + SAID_MS);
    expect(d.said()).toEqual([ANSWER, "At home."]);

    const noise = await answered();
    await noise.speak("", 500);
    expect([noise.reading.paused, noise.readings.length]).toEqual([false, 1]);
  });

  it("puts an office line back, and the answer behind it is not read", async () => {
    const d = desk();
    await d.start();
    d.agent(true);
    d.agent(false, true);
    await d.run(SAID_MS);
    expect(d.said()).toEqual([lineOf("prompt")]);
    d.agent(true);
    d.entry(text("It is gone."));
    d.agent(false);
    await d.ask("What is it");
    expect(heardOf(d)).toEqual([""]);
    await d.run(SAID_MS);
    await d.tells();
    await d.run(JOIN_WAIT_MS + SAID_MS);
    const line = lineOf("prompt");
    expect(d.said()).toEqual([line, line]);
  });

  // The agent has its whole answer in the chat. The next message says how much
  // of it the member heard.
  it("tells the agent about the words that sounded, once, with the member's next message", async () => {
    const d = await answered();
    await d.plays("You have milk a".length);
    await d.ask("Wait, no cheese");
    await d.ask("Thank you");
    // Not half a word.
    expect(heardOf(d)).toEqual([undefined, "You have milk", undefined]);

    const soon = await answered();
    await soon.plays(2);
    await soon.ask("Wait, no cheese");
    expect(heardOf(soon)).toEqual([undefined, ""]);

    // No spaces to cut at.
    const cjk = await answered("牛奶和两个鸡蛋都在冰箱里");
    await cjk.plays(5);
    await cjk.ask("等一下");
    expect(heardOf(cjk)).toEqual([undefined, "牛奶和两个"]);
  });

  it("tells the agent nothing about an answer read to its end, or about an office line", async () => {
    const whole = await answered();
    await whole.tells();
    await whole.ask("Thank you");
    expect(heardOf(whole)).toEqual([undefined, undefined]);

    const line = desk();
    await line.start();
    const id = await line.ask("What is left");
    await line.turn(user({ clientMessageId: id }), error());
    expect(line.said()).toEqual([lineOf("failed")]);
    await line.plays(8);
    await line.ask("Try again");
    expect(line.readings[0].stopped).toBe(true);
    expect(heardOf(line)).toEqual([undefined, undefined]);
  });

  it("tells the agent the end of a long part, within the limit of the message", async () => {
    const told = Array.from({ length: 200 }, (_, i) => `word${i}`).join(" ");
    const d = await answered(told);
    const at = told.indexOf("word150 ");
    await d.plays(at);
    await d.ask("Stop, that is enough");
    const heard = d.sent[1].heard!;
    expect(heard.length).toBeLessThanOrEqual(MAX_HEARD_CHARS);
    expect(heard.length).toBeGreaterThan(MAX_HEARD_CHARS / 2);
    // Whole words, up to about the place.
    expect(told.split(" ")).toContain(heard.split(" ")[0]);
    expect(heard).toMatch(/ word1(48|49)$/);
  });
});

describe("a reading that breaks off", () => {
  it("is followed by the line about the rest, before the next answer", async () => {
    const d = desk();
    await d.start();
    await d.asked("What is left", "You have milk and two eggs");
    await d.plays(9);
    await d.turn(null, text("The build is done"));
    d.reading.end(false);
    await d.run(SAID_MS);
    expect(d.said().slice(1)).toEqual([lineOf("rest")]);
    await d.tells();
    await d.run(SAID_MS);
    expect(d.said().slice(1)).toEqual([lineOf("rest"), "The build is done"]);
    expect(d.call.view.voice).toBe("own");
  });

  // It would ask for itself without end.
  it("is not followed by that line when it was a line itself, or when nothing sounds", async () => {
    const d = desk();
    await d.start();
    await d.asked("What is left", "You have milk and two eggs");
    await d.plays(9);
    d.reading.end(false);
    await d.run(SAID_MS);
    await d.plays(5);
    d.reading.end(false);
    await d.run(10_000);
    expect(d.said().slice(1)).toEqual([lineOf("rest")]);

    const silent = desk();
    await silent.start();
    await silent.asked("What is left", "You have milk");
    silent.reading.end(false);
    await silent.run(10_000);
    expect(silent.readings).toHaveLength(1);
    expect(silent.call.view.voice).toBe("none");
  });
});

// The server log shows from it where the time went (task b8ae3a53).
describe("the sound of a reading in the log", () => {
  const story = (d: ReturnType<typeof desk>) =>
    d.notes("read", "sound", "loaded", "gap", "hold", "goOn", "readEnd");

  it("is the first moment that it sounds, once for each reading, also after a hold", async () => {
    const d = desk();
    await d.start();
    await d.asked("What is left", "You have milk and two eggs.");
    await d.run(1_000);
    expect(story(d)).toEqual(["read"]);
    await d.plays(10);
    expect(story(d)).toEqual(["read", "sound"]);
    d.begins();
    await d.run(TICK_MS);
    expect(d.reading.paused).toBe(true);
    // A turn with no words: the reading goes on.
    d.voice.events.onWords("");
    await d.run(SENT_MS);
    expect(d.reading.paused).toBe(false);
    await d.tells();
    expect(story(d)).toEqual([
      "read",
      "sound",
      "hold turn",
      "goOn turn",
      "readEnd whole",
    ]);
    await d.exchange("And bread", "No bread.");
    expect(story(d).slice(5)).toEqual(["read", "sound", "readEnd whole"]);
  });

  it("is not there when nothing sounded", async () => {
    const d = desk();
    await d.start();
    await d.asked("What is left", "Milk.");
    d.reading.end(false);
    await d.run(500);
    expect(story(d).slice(0, 2)).toEqual(["read", "readEnd broken"]);
  });

  it("has the length and the gap that the speaker tells", async () => {
    const d = desk();
    await d.start();
    await d.asked("What is left", "Milk.");
    d.reading.events.onGap();
    d.reading.events.onLoaded(3.84);
    expect(story(d)).toEqual(["read", "gap", "loaded"]);
    const last = d.noted.at(-1)!;
    expect("seconds" in last && Math.abs(last.seconds - 3.84)).toBeLessThan(
      0.06,
    );
  });
});
