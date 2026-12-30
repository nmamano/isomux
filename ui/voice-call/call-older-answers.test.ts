// The member spoke again before an answer was read (task 64774c51): the call
// reads only the answer to their last words, and the agent learns what they
// did not hear. An answer goes only when a message to the agent says so.

import { describe, expect, it } from "bun:test";
import {
  lineOf,
  SAID_MS,
  SENT_MS,
  text,
  tool,
  result,
  error,
  user,
  desk,
} from "../test-support/voice-call-desk.ts";
import {
  JOIN_WAIT_MS,
  MAX_HEARD_CHARS,
  MAX_SPOKEN_CHARS,
  MEMBER_QUIET_MS,
  RESEND_AFTER_MS,
  TURN_SETTLE_MS,
} from "./call.ts";

type Desk = ReturnType<typeof desk>;
const ANSWER = "You have milk and two eggs";
const NEWER = "At home.";
const heardOf = (d: Desk) => d.sent.map((m) => m.heard);
const refuse = () => Promise.reject(new Error("503"));

// A turn of the agent, with no time between its parts.
function turnAtOnce(
  d: Desk,
  first: ReturnType<typeof user> | null,
  ...rest: ReturnType<typeof text>[]
) {
  if (first) d.entry(first);
  d.agent(true);
  for (const e of rest) d.entry(e);
  d.agent(false);
}
// The member speaks, and this happens while they do.
async function speaksWhile(d: Desk, words: string, happens: () => void) {
  const { events } = d.voice;
  d.begins();
  happens();
  await d.run(1_500, () => events.onSound(d.now()));
  events.onWords(words);
  await d.run(SENT_MS);
}
// The agent answers the last message, and all that is told then is read.
async function answersLast(d: Desk, answer = NEWER) {
  const from = d.readings.length;
  turnAtOnce(d, user({ clientMessageId: d.sent.at(-1)!.id }), text(answer));
  for (let i = 0; i < 4; i++) {
    await d.run(JOIN_WAIT_MS + SAID_MS);
    await d.tellsAny();
  }
  return d.said().slice(from);
}

describe("an answer that was ready before the member's newer words", () => {
  // As on Nil's call of 2026-12-25, which read all three in one go.
  it("is not read: of three answers, only the one to the last words is", async () => {
    const d = desk();
    await d.start();
    let id = await d.ask("What was lost");
    for (const [answer, next] of [
      ["Three messages were lost.", "Let me say something"],
      ["Go ahead, I'm listening.", "Why did you read all that"],
    ]) {
      await speaksWhile(d, next, () =>
        turnAtOnce(d, user({ clientMessageId: id }), text(answer)),
      );
      id = d.sent.at(-1)!.id;
    }
    expect(d.texts()).toHaveLength(3);
    // Each message says that the answer before it was not heard.
    expect(heardOf(d)).toEqual([undefined, "", ""]);
    expect(await answersLast(d)).toEqual([NEWER]);
    await d.ask("Thank you");
    expect(d.sent.at(-1)!.heard).toBeUndefined();
  });

  it("is still read after a sound that gave the agent no words", async () => {
    const sounds: [string, (d: Desk) => Promise<void>][] = [
      ["an echo", (d) => d.speak("milk and two eggs", 500)],
      ["a turn with no words", (d) => d.speak("", 500)],
      ["a noise", (d) => d.sound(1_000)],
    ];
    for (const [what, sound] of sounds) {
      const d = desk();
      await d.start();
      await d.asked("What is left", ANSWER);
      await d.plays(ANSWER.length - 4);
      turnAtOnce(d, null, text("The build is done."));
      await d.run(TURN_SETTLE_MS + 100);
      await sound(d);
      await d.tells();
      await d.run(SENT_MS + SAID_MS);
      expect({ what, said: d.said() }).toEqual({
        what,
        said: [ANSWER, "The build is done."],
      });
      await d.tells();
      await d.ask("Thank you");
      expect({ what, heard: heardOf(d) }).toEqual({
        what,
        heard: [undefined, undefined],
      });
    }
  });

  it("goes, and the office's lines around it stay", async () => {
    const d = desk();
    await d.start();
    const id = await d.ask("Try it again");
    await speaksWhile(d, "Where are you", () => {
      turnAtOnce(d, null, text("The build is done."));
      turnAtOnce(d, user({ clientMessageId: id }), error());
      turnAtOnce(d, null, text("The tests are green."));
    });
    expect(heardOf(d)).toEqual([undefined, ""]);
    expect(await answersLast(d)).toEqual([lineOf("failed"), NEWER]);
  });

  it("goes also when it waits behind the one that the member spoke over", async () => {
    const d = desk();
    await d.start();
    await d.asked("What is left", ANSWER);
    await d.plays("You have milk ".length);
    turnAtOnce(d, null, text("The build is done."));
    await d.run(TURN_SETTLE_MS + 100);
    await d.ask("Where are you");
    expect(heardOf(d)).toEqual([undefined, "You have milk"]);
    expect(await answersLast(d)).toEqual([NEWER]);
  });

  // The page knows that a turn is over only TURN_SETTLE_MS after its end.
  it("goes also when its turn ends just before the words go", async () => {
    const d = desk();
    await d.start();
    const id = await d.ask("What is left");
    d.entry(user({ clientMessageId: id }));
    d.agent(true);
    d.entry(tool());
    await d.speak("Where are you");
    await d.run(MEMBER_QUIET_MS - 200);
    expect(d.sent).toHaveLength(1);
    d.entry(text(ANSWER));
    d.agent(false);
    await d.run(SENT_MS);
    expect(heardOf(d)).toEqual([undefined, ""]);
    expect(await answersLast(d)).toEqual([NEWER]);
  });
});

describe("a message with an older answer that the office refuses for good", () => {
  // Two answers are ready when the member speaks.
  async function skips(d: Desk) {
    await speaksWhile(d, "Where are you", () => {
      turnAtOnce(d, null, text("The build is done."));
      turnAtOnce(d, null, text("The tests are green."));
    });
  }

  // The words are in the draft, so they made nothing old.
  it("gives the answers back, before the ones that came later", async () => {
    const d = desk();
    await d.start();
    d.answers.push(refuse, refuse);
    await skips(d);
    expect(heardOf(d)).toEqual([""]);
    turnAtOnce(d, null, text("The site is up."));
    await d.run(RESEND_AFTER_MS + SAID_MS);
    expect(d.drafts).toEqual(["Where are you"]);
    await d.tells();
    await d.run(SAID_MS);
    expect(d.said()).toEqual([
      lineOf("notSent"),
      "The build is done. The tests are green. The site is up.",
    ]);
    // They were heard after all.
    await d.tells();
    await d.ask("Thank you");
    expect(d.sent.at(-1)!.heard).toBeUndefined();
  });

  it("hands them on to the message behind it, which then says that they were not heard", async () => {
    const d = desk();
    await d.start();
    const slow = Promise.withResolvers<void>();
    d.answers.push(() => slow.promise, refuse);
    await skips(d);
    await d.speak("At home or not");
    await d.run(SENT_MS);
    expect(d.sent).toHaveLength(1);
    slow.reject(new Error("503"));
    await d.run(RESEND_AFTER_MS + 500);
    expect(d.drafts).toEqual(["Where are you"]);
    expect(d.sent.slice(1).map((m) => [m.text, m.heard])).toEqual([
      ["Where are you", ""],
      ["At home or not", ""],
    ]);
    await answersLast(d);
    expect(d.said()).toEqual([lineOf("notSent"), NEWER]);
  });

  it("gives them back too when the message behind it is refused as well", async () => {
    const d = desk();
    await d.start();
    const slow = Promise.withResolvers<void>();
    d.answers.push(() => slow.promise, refuse, refuse, refuse);
    await skips(d);
    await d.speak("At home or not");
    await d.run(SENT_MS);
    slow.reject(new Error("503"));
    for (let i = 0; i < 4; i++) {
      await d.run(2 * RESEND_AFTER_MS + SAID_MS);
      await d.tellsAny();
    }
    expect(d.drafts).toEqual(["Where are you", "At home or not"]);
    expect(d.said()).toEqual([
      lineOf("notSent"),
      lineOf("notSent"),
      "The build is done. The tests are green.",
    ]);
  });

  it("hands its quote on too, but not to a message with a newer one", async () => {
    for (const newer of [false, true]) {
      const d = desk();
      await d.start();
      await d.asked("What is left", ANSWER);
      await d.plays("You have milk ".length);
      const slow = Promise.withResolvers<void>();
      d.answers.push(() => slow.promise, refuse);
      await d.ask("Where are you");
      if (newer) {
        // The agent says more by itself, and they speak over that too.
        await d.turn(null, text("The build is done"));
        await d.run(JOIN_WAIT_MS);
        await d.plays("The build ".length);
      }
      await d.speak("At home or not");
      await d.run(SENT_MS);
      slow.reject(new Error("503"));
      await d.run(RESEND_AFTER_MS + 500);
      expect({ newer, last: d.sent.at(-1) }).toMatchObject({
        newer,
        last: {
          text: "At home or not",
          heard: newer ? "The build" : "You have milk",
        },
      });
    }
  });
});

describe("what a message says about an answer that was not read", () => {
  // An answer of the agent is ready, and the member speaks before it is read.
  async function skipped(d: Desk) {
    await speaksWhile(d, "Where are you", () =>
      turnAtOnce(d, null, text("The site is up.")),
    );
    return d.sent.at(-1)!.heard;
  }
  const LONG = "word ".repeat(MAX_SPOKEN_CHARS).trim();

  // "Nothing after it" is then true for all that was not read.
  it("is the end of what they last heard of the agent's own words", async () => {
    const rows: [string, (d: Desk) => Promise<void>, string][] = [
      ["nothing was read", async () => {}, ""],
      ["read whole", (d) => d.exchange("What is left", ANSWER), ANSWER],
      [
        "broken off",
        async (d) => {
          await d.asked("What is left", ANSWER);
          await d.plays("You have milk ".length);
          d.reading.end(false);
          await d.run(SAID_MS);
          expect(d.reading.text).toBe(lineOf("rest"));
          await d.tells();
        },
        "You have milk",
      ],
      [
        "an office line after it",
        async (d) => {
          await d.exchange("What is left", ANSWER);
          await d.turn(user({ clientMessageId: await d.ask("More") }), error());
          expect(d.reading.text).toBe(lineOf("failed"));
          await d.tells();
        },
        ANSWER,
      ],
      [
        "an older session of the agent",
        async (d) => {
          await d.exchange("What is left", ANSWER);
          d.call.chatCleared();
        },
        "",
      ],
    ];
    for (const [what, before, heard] of rows) {
      const d = desk();
      await d.start();
      await before(d);
      expect({ what, heard: await skipped(d) }).toEqual({ what, heard });
    }
  });

  // The office's line about the rest is in the text that is read.
  it("ends with the agent's words when a long answer was read up to the line about the rest, or into it", async () => {
    for (const into of [false, true]) {
      const d = desk();
      await d.start();
      await d.asked("Read it to me", "short");
      await d.tells();
      await d.turn(user({ clientMessageId: await d.ask("More") }), text(LONG));
      expect(d.reading.text).toEndWith(lineOf("rest"));
      if (into) await d.plays(d.reading.text.length - 2);
      else await d.tells();
      const heard = (await skipped(d))!;
      expect(heard.length).toBeLessThanOrEqual(MAX_HEARD_CHARS);
      expect(heard.length).toBeGreaterThan(MAX_HEARD_CHARS / 2);
      expect({ into, words: [...new Set(heard.split(/\s+/))] }).toEqual({
        into,
        words: ["word"],
      });
    }
  });

  it("is about the line before it when they cut the answer before its first word", async () => {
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
    d.entry(text(ANSWER));
    d.agent(false);
    await d.run(SAID_MS);
    await d.plays(2);
    await d.ask("Where are you");
    expect(heardOf(d)).toEqual([undefined, "Let me look."]);
  });

  // The new session of the agent never wrote those words.
  it("is nothing when the chat was cleared before the words went", async () => {
    const d = desk();
    await d.start();
    await d.asked("What is left", ANSWER);
    await d.plays("You have milk ".length);
    await d.speak("Where are you");
    d.call.chatCleared();
    await d.run(SENT_MS);
    expect(d.sent).toHaveLength(2);
    expect(heardOf(d)).toEqual([undefined, undefined]);
  });
});

// The words found no next step in the turn that ran, so the office starts the
// next turn with them, tells the agent, and marks their entry.
describe("an answer that came after the newer words went", () => {
  // The turn has run a tool, and the newer words wait in the office.
  async function waits() {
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
    await d.ask("Where are you");
    return d;
  }
  const next = (d: Desk, marked: boolean, clientMessageId = d.sent[1].id) =>
    user({ clientMessageId, ...(marked ? { lastAnswerUnread: true } : {}) });

  it("is not read when the entry of those words says that the agent knows, and is told with the newer answer when it does not", async () => {
    // Before and after the page counts the turn as over.
    for (const pause of [0, TURN_SETTLE_MS + 200])
      for (const marked of [true, false]) {
        const d = await waits();
        d.entry(text(ANSWER));
        d.agent(false);
        await d.run(pause);
        await d.turn(next(d, marked), text(NEWER));
        await d.tells();
        await d.run(JOIN_WAIT_MS + SAID_MS);
        expect({ pause, marked, said: d.said().slice(1) }).toEqual({
          pause,
          marked,
          said: [marked ? NEWER : `${ANSWER} ${NEWER}`],
        });
      }
  });

  it("is read when the mark is on the message of someone else", async () => {
    const d = await waits();
    d.entry(text(ANSWER));
    d.agent(false);
    await d.turn(next(d, true, "of-another-page"), text("For Mia."));
    await d.run(JOIN_WAIT_MS);
    expect(d.said().slice(1)).toEqual([ANSWER]);
  });

  it("leaves the office's line about that turn", async () => {
    const d = await waits();
    d.entry(error());
    d.agent(false);
    await d.turn(next(d, true), text(NEWER));
    await d.tells();
    await d.run(SAID_MS);
    expect(d.said().slice(1)).toEqual([lineOf("failed"), NEWER]);
  });

  // The start of it was read while its turn still ran.
  it("goes on when it already sounds, and what follows it is not read", async () => {
    const d = desk();
    await d.start();
    const id = await d.ask("What is left");
    d.entry(user({ clientMessageId: id }));
    d.agent(true);
    d.entry(tool());
    await d.ask("Where are you");
    d.entry(text(ANSWER));
    await d.run(SAID_MS);
    await d.plays(9);
    d.entry(text("And bread."));
    d.agent(false);
    d.entry(next(d, true));
    d.agent(true);
    d.entry(text(NEWER));
    d.agent(false);
    expect(d.readings[0].stopped).toBe(false);
    await d.tells();
    await d.run(SAID_MS);
    expect(d.said()).toEqual([ANSWER, NEWER]);
  });
});
