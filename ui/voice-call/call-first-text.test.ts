import { describe, expect, it } from "bun:test";
import {
  CODE,
  lineOf,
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
import { MEMBER_DONE_MS, TURN_SETTLE_MS, VOICE_QUIET_MS } from "./call.ts";

// An agent that needs a tool writes a short line first (CALL_NOTE). The call
// reads the first text after the member's words when it comes, and not at the
// turn's end, so the wait is not silent.
describe("the first text after the member's words", () => {
  const LINE = "Let me look.";
  const ANSWER = "You have milk.";
  const NEWER = "At home.";
  // A text that can be read is given to read in this time.
  const SOON_MS = VOICE_QUIET_MS + 300;
  type Desk = ReturnType<typeof desk>;
  // A text with a chat-only part, and what a call reads of it.
  const marked = (content: string, callText: string): Entry => ({
    ...text(content),
    metadata: { callText },
  });

  // The agent works on the member's words, and they are done speaking.
  async function works() {
    const d = desk();
    await d.start();
    const id = await d.ask("What is left");
    d.entry(user({ clientMessageId: id }));
    d.agent(true);
    await d.run(MEMBER_DONE_MS);
    return d;
  }
  // The first text is given to read, and it makes no sound yet.
  async function begun(first: string) {
    const d = await works();
    d.entry(text(first));
    await d.run(SOON_MS);
    expect(d.said()).toEqual([first]);
    return d;
  }

  it("is read when it comes, and what follows it at the end, each once", async () => {
    // What comes in the turn, step by step, with what is told by then. Then
    // what is told after the turn's end.
    const rows: [string, [Entry[], string[]][], string[]][] = [
      ["the whole answer", [[[text(ANSWER)], [ANSWER]]], [ANSWER]],
      [
        "an answer in two parts",
        [
          [[text(ANSWER)], [ANSWER]],
          [[text("And eggs.")], [ANSWER]],
        ],
        [ANSWER, "And eggs."],
      ],
      [
        "two parts at the same time",
        [[[text(ANSWER), text("And eggs.")], [`${ANSWER} And eggs.`]]],
        [`${ANSWER} And eggs.`],
      ],
      [
        "a line before a tool",
        [
          [[text(LINE)], [LINE]],
          [[tool(), result(), text(ANSWER)], [LINE]],
        ],
        [LINE, ANSWER],
      ],
      [
        "a line that comes with its tool call",
        [[[text(LINE), tool()], [LINE]]],
        [LINE, lineOf("failed")],
      ],
      [
        "a text after a tool, with no line before it",
        [
          [[tool(), result()], []],
          [[text(ANSWER)], [ANSWER]],
        ],
        [ANSWER],
      ],
      ["only code", [[[text(CODE)], []]], [lineOf("onScreen")]],
      [
        "words after code",
        [
          [[text(CODE)], []],
          [[text(ANSWER)], [ANSWER]],
        ],
        [ANSWER],
      ],
      [
        "an answer with a part that is chat only",
        [[[marked(`${ANSWER} And https://a.example`, ANSWER)], [ANSWER]]],
        [ANSWER],
      ],
      [
        "the same after a tool",
        [
          [[text(LINE)], [LINE]],
          [
            [
              tool(),
              result(),
              marked(`${ANSWER} And https://a.example`, ANSWER),
            ],
            [LINE],
          ],
        ],
        [LINE, ANSWER],
      ],
      [
        "only a chat-only part",
        [[[marked("- milk", "")], []]],
        [lineOf("onScreen")],
      ],
      [
        "words after a text that is chat only",
        [
          [[marked("- milk", "")], []],
          [[text(ANSWER)], [ANSWER]],
        ],
        [ANSWER],
      ],
    ];
    for (const [what, steps, end] of rows) {
      const d = await works();
      for (const [n, [entries, told]] of steps.entries()) {
        for (const e of entries) d.entry(e);
        await d.run(SOON_MS);
        expect({ what, n, said: d.said() }).toEqual({ what, n, said: told });
        await d.tellsAny();
        await d.run(SOON_MS);
      }
      d.agent(false);
      await d.run(SAID_MS);
      expect({ what, said: d.said() }).toEqual({ what, said: end });
      await d.tellsAny();
      await d.run(SAID_MS);
      expect({ what, count: d.readings.length }).toEqual({
        what,
        count: end.length,
      });
    }
  });

  it("waits until the member has finished, and is left out when the answer is there by then", async () => {
    const rest = [tool(), result(), text(ANSWER)];
    const rows: [string, Entry[], boolean, string[]][] = [
      ["the tool runs", [tool()], true, [LINE]],
      ["the answer is there, in a turn that goes on", rest, true, [ANSWER]],
      ["the turn is over", rest, false, [ANSWER]],
    ];
    for (const [when, entries, runs, said] of rows) {
      const d = await works();
      const { events } = d.voice;
      d.begins();
      d.entry(text(LINE));
      await d.run(1_500, () => events.onSound(d.now()));
      for (const e of entries) d.entry(e);
      if (!runs) d.agent(false);
      await d.run(1_500, () => events.onSound(d.now()));
      expect({ when, said: d.said() }).toEqual({ when, said: [] });
      // It was no word.
      events.onWords("");
      await d.run(SAID_MS);
      await d.tells();
      await d.run(SAID_MS);
      expect({ when, said: d.said() }).toEqual({ when, said });
    }
  });

  // The turn has run a tool, so the office puts the words into it.
  it("is the next one when newer words join the turn, with the part of the answer that came before them", async () => {
    const d = await begun(LINE);
    await d.tells();
    d.entry(tool());
    d.entry(result());
    d.entry(text(ANSWER));
    const id = await d.ask("And in the cellar");
    d.entry(user({ clientMessageId: id }));
    await d.run(SAID_MS);
    expect(d.said()).toEqual([LINE]);
    d.entry(text("I look there too."));
    await d.run(SOON_MS);
    expect(d.said()).toEqual([LINE, `${ANSWER} I look there too.`]);
    await d.tells();
    d.entry(tool());
    d.entry(text("Wine."));
    d.agent(false);
    await d.run(SAID_MS);
    expect(d.said().slice(2)).toEqual(["Wine."]);
  });

  it("is old when newer words join the turn before it could be read", async () => {
    const d = await works();
    d.begins();
    d.entry(text(LINE));
    d.entry(tool());
    const id = await d.ask("And in the cellar");
    d.entry(user({ clientMessageId: id }));
    await d.run(SAID_MS);
    expect(d.said()).toEqual([]);
    d.entry(text("Wine."));
    await d.run(SOON_MS);
    expect(d.said()).toEqual(["Wine."]);
  });

  it("is read again when the member spoke before it sounded and the turn goes on, and not when they heard some of it", async () => {
    const d = await begun(LINE);
    d.entry(tool());
    await d.ask("In the small fridge");
    expect(d.sent[1].heard).toBeUndefined();
    await d.run(SAID_MS);
    expect(d.said()).toEqual([LINE, LINE]);
    await d.plays(6);
    await d.ask("I mean the white one");
    expect(d.sent[2].heard).toBe("Let");
    await d.run(SAID_MS);
    expect(d.said()).toEqual([LINE, LINE]);
  });

  // The office's line about the prompt took its place.
  it("is not read again after the OK when the member spoke before it sounded, with a prompt on the screen", async () => {
    const d = await begun(LINE);
    d.agent(false, true);
    await d.ask("What is it");
    await d.run(SAID_MS);
    await d.tells();
    d.agent(true);
    d.entry(tool());
    await d.run(SAID_MS);
    expect(d.said()).toEqual([LINE, lineOf("prompt")]);
  });

  // It is read, with no sound yet, when the turn ends. Then the member speaks,
  // and the next turn answers them. "": the agent learns that an answer was not
  // heard. A text that is no answer goes with no word about it.
  const bye = () => [tool(), system("systemEntries.callEnding"), result()];
  const stop = () => system("systemEntries.interrupted");
  const ends = (d: Desk) => d.agent(false);
  const clears = (d: Desk) => {
    d.call.chatCleared();
    d.agent(false);
  };
  const over: [string, Entry[], (d: Desk) => void, "" | undefined, string[]][] =
    [
      ["it was the answer", [], ends, "", [NEWER]],
      ["it was a part of the answer", [text("And eggs.")], ends, "", [NEWER]],
      [
        "a tool ran after it",
        [tool(), result(), text("Two eggs.")],
        ends,
        "",
        [NEWER],
      ],
      ["the turn was stopped", [stop()], ends, undefined, [NEWER]],
      [
        "the turn failed",
        [error()],
        ends,
        undefined,
        [lineOf("failed"), NEWER],
      ],
      ["the chat was cleared", [], clears, undefined, [NEWER]],
      ["the agent ended the call", bye(), ends, "", [NEWER]],
      ["the agent ended the call and its session", bye(), clears, "", [NEWER]],
    ];
  it.each(over)(
    "is not told again when the member spoke before it sounded and its turn was over: %s",
    async (_what, entries, end, heard, told) => {
      const d = await begun(ANSWER);
      for (const e of entries) d.entry(e);
      end(d);
      await d.run(TURN_SETTLE_MS + 300);
      expect(d.said()).toEqual([ANSWER]);
      const id = await d.ask("And where are you");
      expect(d.readings[0].stopped).toBe(true);
      expect(d.sent[1].heard).toBe(heard);
      await d.turn(user({ clientMessageId: id }), text(NEWER));
      for (const _ of told) {
        await d.tells();
        await d.run(SOON_MS);
      }
      expect(d.said().slice(1)).toEqual(told);
    },
  );

  // The newer words stop a turn that has run no tool (CALL_WORDS_NOTE).
  it("is not told when newer words stopped its turn before it sounded", async () => {
    const d = await begun(LINE);
    const id = await d.ask("I mean the small fridge");
    d.entry(stop());
    d.agent(false);
    await d.run(SAID_MS);
    await d.turn(user({ clientMessageId: id }), text(ANSWER));
    expect(d.said()).toEqual([LINE, ANSWER]);
  });
});
