// A command that is typed in a call, and a call that the agent ends.
import { describe, expect, it } from "bun:test";
import type { LogEntryMetadata } from "../../shared/types.ts";
import { NO_UPDATE } from "../../shared/no-update.ts";
import {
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
  microtasks,
  desk,
} from "../test-support/voice-call-desk.ts";
import {
  EXCHANGES_PER_SESSION,
  JOIN_WAIT_MS,
  MEMBER_DONE_MS,
  TICK_MS,
  TURN_SETTLE_MS,
  UPDATE_AFTER_MS,
  VOICE_QUIET_MS,
  WORDS_LATE_MS,
} from "./call.ts";

const NUMBERS = ["one", "two", "three", "four", "five", "six"];

// A typed command is a message that waits for its answer until the chat shows
// it. metadata.starts says what its entry starts.
describe("a command that is typed in a call", () => {
  const BRIEF = "Goal: the shopping list";
  const HELLO = "I'm back on the call with you.";
  const OWN = "The build is done.";
  const FAILED = lineOf("failed");
  type Desk = ReturnType<typeof desk>;
  type Starts = LogEntryMetadata["starts"];

  // The office takes a command that this page sent.
  function types(d: Desk, starts?: Starts, id = "command") {
    d.call.typed(id);
    d.entry(user({ clientMessageId: id, starts }));
  }
  // Somebody else's turn, or one of the agent's own, says this.
  const others = (d: Desk, words: string) =>
    d.turn(user({ username: "Mia" }), text(words));
  const agents = (d: Desk, words: string) => d.turn(null, text(words));
  // The note's turn runs and ends, and the next session says its first words.
  async function handsOff(d: Desk) {
    d.agent(true);
    d.entry(text(BRIEF));
    await d.run(UPDATE_AFTER_MS + 2_000);
    d.agent(false);
    d.call.chatCleared();
    await d.run(SAID_MS);
    await d.turn(
      user({ sender_agent_id: "agent-1", handoff: true }),
      text(HELLO),
    );
  }

  it("does not hold back the answer of the turn that runs, and that answer is still told", async () => {
    const d = desk();
    await d.start();
    const id = await d.ask("What is left");
    d.entry(user({ clientMessageId: id }));
    d.agent(true);
    types(d, "nothing");
    // Another member's command does not make it their turn either.
    d.entry(user({ username: "Mia", starts: "nothing" }));
    d.entry(text("Milk."));
    d.agent(false);
    await d.run(SAID_MS);
    expect(d.said()).toEqual(["Milk."]);
  });

  it("leaves an older question of the member waiting for its answer", async () => {
    const d = desk();
    await d.start();
    const first = await d.ask("What is left");
    d.entry(user({ clientMessageId: first }));
    d.agent(true);
    const second = await d.ask("And bread");
    types(d, "nothing");
    d.entry(text("Milk."));
    d.agent(false);
    await d.run(SAID_MS);
    // The newer answer is still to come, so both are told as one.
    expect(d.said()).toEqual([]);
    await d.turn(user({ clientMessageId: second }), text("Bread too."));
    expect(d.said()).toEqual(["Milk. Bread too."]);
  });

  it("makes no turn the member's: not the one that runs, and not the next one", async () => {
    const running = desk();
    await running.start();
    running.entry(user({ username: "Mia" }));
    running.agent(true);
    types(running, "nothing");
    running.entry(text("Not for you."));
    running.agent(false);
    await running.run(JOIN_WAIT_MS + SAID_MS);
    expect(running.said()).toEqual([]);
    await running.exchange("What is left", "Two eggs.");

    // Nothing went wrong either, and the agent's own turns are still told.
    for (const who of ["me", "Mia"])
      for (const own of [false, true]) {
        const d = desk();
        await d.start();
        if (who === "me") types(d, "nothing");
        else d.entry(user({ username: who, starts: "nothing" }));
        await d.run(JOIN_WAIT_MS + SAID_MS);
        if (own) await agents(d, OWN);
        else await others(d, "Not for you.");
        expect({ who, own, said: d.said() }).toEqual({
          who,
          own,
          said: own ? [OWN] : [],
        });
      }
  });

  it("does not end a turn whose last text is still to come", async () => {
    const d = desk();
    await d.start();
    const id = await d.ask("What is left");
    d.entry(user({ clientMessageId: id }));
    d.agent(true);
    d.agent(false);
    types(d, "nothing");
    d.entry(text("Milk."));
    await d.run(SAID_MS);
    expect(d.said()).toEqual(["Milk."]);
  });

  it("does not keep the call open that the agent ends in the same turn", async () => {
    const d = desk();
    await d.start();
    const id = await d.ask("Bye");
    d.entry(user({ clientMessageId: id }));
    d.agent(true);
    types(d, "nothing");
    d.entry(system("systemEntries.callEnding"));
    d.entry(text("Goodbye."));
    d.agent(false);
    await d.run(SAID_MS);
    await d.tells();
    await d.run(SAID_MS);
    expect(d.call.view).toMatchObject({
      phase: "ended",
      end: { kind: "hungUp" },
    });
  });

  it("/handoff in a turn: its answer is told with no wait, and the note after it is not", async () => {
    const d = desk();
    await d.start();
    const id = await d.ask("What is left");
    d.entry(user({ clientMessageId: id }));
    d.agent(true);
    types(d, "nothing");
    d.entry(system("commands.handoff.waiting"));
    d.entry(text("Milk."));
    d.agent(false);
    await d.run(SAID_MS);
    expect(d.said()).toEqual(["Milk."]);
    await d.tells();
    await handsOff(d);
    expect(d.said()).toEqual(["Milk.", HELLO]);
  });

  // The office waits for a stopped turn to end after the page saw it stop.
  it("/handoff just after a stop: the note is not told, and the next session is", async () => {
    const d = desk();
    await d.start();
    const id = await d.ask("What is left");
    await d.turn(
      user({ clientMessageId: id }),
      system("systemEntries.interrupted"),
    );
    types(d, "nothing");
    d.entry(system("commands.handoff.waiting"));
    await handsOff(d);
    expect(d.said()).toEqual([HELLO]);
  });

  it("/handoff to an idle agent, by this member or another: the note is not told, and the next session is with no wait", async () => {
    for (const who of ["me", "Mia"])
      for (const pause of [0, SAID_MS]) {
        const d = desk();
        await d.start();
        const id = await d.ask("What is left");
        d.entry(user({ clientMessageId: id }));
        d.agent(true);
        d.entry(text("Milk."));
        d.agent(false);
        await d.run(pause);
        if (who === "me") types(d, "handoffNote");
        else d.entry(user({ username: who, starts: "handoffNote" }));
        await d.run(SAID_MS);
        await d.tells();
        await handsOff(d);
        expect({ who, pause, said: d.said() }).toEqual({
          who,
          pause,
          said: ["Milk.", HELLO],
        });
      }
  });

  it("of the engine: its text and its failure are told, and an end with nothing to say is no failure", async () => {
    const rows: [string, Entry[], string[]][] = [
      ["no text", [], []],
      ["only tools", [tool(), result()], []],
      ["a text", [text("Compacted.")], ["Compacted."]],
      ["an error", [error()], [FAILED]],
    ];
    for (const [what, entries, said] of rows) {
      const d = desk();
      await d.start();
      d.call.typed("command");
      await d.turn(
        user({ clientMessageId: "command", starts: "engineCommand" }),
        ...entries,
      );
      expect({ what, said: d.said() }).toEqual({ what, said });
      if (said.length > 0) await d.tells();
      // An ordinary message after it still says that it failed.
      d.call.typed("next");
      await d.turn(user({ clientMessageId: "next" }));
      expect({ what, last: d.said().slice(said.length) }).toEqual({
        what,
        last: [FAILED],
      });
    }
  });
});

// The agent ends the call with a route (agents.endCall), which leaves one entry
// in the chat. The page finds it in the turn, reads the turn's text out and
// hangs up.
describe("the agent ends the call", () => {
  const BYE = "Goodbye, talk to you soon.";
  const MORE = "Wait, one more thing";
  const ending = () => system("systemEntries.callEnding");
  const endCall = () => [tool(), ending(), result()];
  type Desk = ReturnType<typeof desk>;
  const isLive = (d: Desk) =>
    expect(d.call.view).toMatchObject({ phase: "live", end: null });
  const isOver = (d: Desk) => {
    expect(d.call.view).toMatchObject({
      phase: "ended",
      end: { kind: "hungUp" },
    });
    expect(d.connects.map((c) => c.voice.ended)).toEqual(
      d.connects.map(() => 1),
    );
  };
  // Long enough for a call that is over to end.
  const OVER_MS = VOICE_QUIET_MS + 300;
  // Longer than anything that the end can wait for.
  const LONG_MS = 12_000;

  // The member asks for the end, and the agent does it with these words. They
  // are given to read, with no sound yet.
  async function goodbye(d: Desk, ...rest: Entry[]) {
    const before = d.readings.length;
    const id = await d.ask("Okay, end the call");
    await d.turn(user({ clientMessageId: id }), ...endCall(), ...rest);
    expect(d.readings).toHaveLength(before + 1);
  }
  // What a call that goes on must still be able to do.
  async function endsAfterAll(d: Desk) {
    isLive(d);
    await goodbye(d, text(BYE));
    expect(d.reading.text).toBe(BYE);
    await d.tells();
    await d.run(OVER_MS);
    isOver(d);
  }
  // The next turn answers the member's words, and the call goes on.
  async function goesOn(d: Desk, id: string) {
    await d.turn(user({ clientMessageId: id }), text("Go on."));
    expect(d.reading.text).toEndWith("Go on.");
    await d.tells();
    await d.run(LONG_MS);
    await endsAfterAll(d);
  }

  it("when its goodbye was read to the end, and not before", async () => {
    const d = desk();
    await d.start();
    await goodbye(d, text(BYE));
    await d.run(3_000);
    isLive(d);
    await d.plays(BYE.length);
    isLive(d);
    // The last sound is still on its way to the ear.
    await d.tells(TICK_MS);
    await d.run(VOICE_QUIET_MS - 200);
    isLive(d);
    await d.run(OVER_MS);
    isOver(d);
    expect(d.said()).toEqual([BYE]);
  });

  it("also when it starts on something else meanwhile", async () => {
    const d = desk();
    await d.start();
    await goodbye(d, text(BYE));
    d.entry(user({ username: "Mia", clientMessageId: "x" }));
    d.agent(true);
    d.entry(tool());
    await d.tells();
    await d.run(OVER_MS);
    isOver(d);
  });

  it("after an answer that it wrote before it ended the call, or a goodbye after it, read once", async () => {
    const answer = "Milk is on the list. Goodbye.";
    const before = [text(answer), ...endCall()];
    const after = [...endCall(), text(answer)];
    for (const [order, entries] of Object.entries({ before, after }))
      for (const longTurn of [false, true]) {
        const d = desk();
        await d.start();
        const id = await d.ask("Add milk and end the call");
        d.entry(user({ clientMessageId: id }));
        d.agent(true);
        for (const e of entries) {
          d.entry(e);
          // It is read as soon as it is there, and the turn goes on.
          if (longTurn && e.kind === "text") {
            await d.run(SAID_MS);
            await d.tells();
            await d.run(OVER_MS);
            isLive(d);
          }
        }
        d.agent(false);
        if (!longTurn) {
          await d.run(SAID_MS);
          isLive(d);
          await d.tells();
        }
        await d.run(TURN_SETTLE_MS + OVER_MS);
        expect({ order, longTurn, said: d.said() }).toEqual({
          order,
          longTurn,
          said: [answer],
        });
        isOver(d);
      }
  });

  it("not when the tool call after its answer did something else", async () => {
    const d = desk();
    await d.start();
    const id = await d.ask("Add milk");
    await d.turn(
      user({ clientMessageId: id }),
      text("I add milk to the list."),
      tool(),
      system("systemEntries.other"),
      result(),
    );
    expect(d.said()).toEqual([lineOf("failed")]);
    await d.tells();
    await d.run(LONG_MS);
    await endsAfterAll(d);
  });

  // No line that something went wrong, and no tone: nothing is to come.
  it("as soon as the member is done when the turn has nothing to read", async () => {
    for (const rest of [[], [text(NO_UPDATE)]]) {
      const d = desk();
      await d.start();
      await d.speak("Okay, end the call");
      const quietSince = d.now();
      await d.run(SENT_MS);
      d.entry(user({ clientMessageId: d.sent[0].id }));
      d.agent(true);
      for (const e of [...endCall(), ...rest]) d.entry(e);
      d.agent(false);
      // They can pause inside a sentence.
      await d.run(quietSince + MEMBER_DONE_MS - 2 * TICK_MS - d.now());
      isLive(d);
      await d.run(500);
      isOver(d);
      expect([d.said(), d.tones]).toEqual([[], []]);
    }
  });

  // The member asked for the end, and hears that something else went wrong.
  it("after the office's line when the turn failed", async () => {
    const d = desk();
    await d.start();
    await goodbye(d, error());
    expect(d.reading.text).toBe(lineOf("failed"));
    isLive(d);
    await d.tells();
    await d.run(OVER_MS);
    isOver(d);
  });

  it("after the line about the rest when the goodbye breaks off", async () => {
    const d = desk();
    await d.start();
    await goodbye(d, text(BYE));
    await d.plays(9);
    d.reading.end(false);
    await d.run(LONG_MS);
    isLive(d);
    expect(d.reading.text).toBe(lineOf("rest"));
    await d.tells();
    await d.run(OVER_MS);
    isOver(d);
  });

  it("also when no voice can read the goodbye", async () => {
    const d = desk();
    await d.start();
    await goodbye(d, text(BYE));
    d.reading.end(false);
    await d.run(OVER_MS);
    isOver(d);
    expect(d.said()).toEqual([BYE]);
  });

  it.each([
    ["the voice itself", "talk to you"],
    ["no words", ""],
  ])("after a goodbye that waited for %s in the mic", async (_what, words) => {
    const d = desk();
    await d.start();
    await goodbye(d, text(BYE));
    const { reading, voice } = d;
    await d.plays("Goodbye, talk to you".length);
    d.begins();
    await d.run(5_000, () => voice.events.onSound(d.now()));
    expect(reading.paused).toBe(true);
    isLive(d);
    voice.events.onWords(words);
    await d.tells();
    isLive(d);
    await d.run(MEMBER_DONE_MS + OVER_MS);
    isOver(d);
    expect(d.texts()).toEqual(["Okay, end the call"]);
    expect(d.said()).toEqual([BYE]);
  });

  // The agent ends the call, and has not read these words. The next turn, or
  // the rest of this one, answers them. The call goes on until the agent ends
  // it again.
  const unread: [string, (d: Desk) => Promise<string>][] = [
    [
      "said just before it",
      async (d) => {
        const id = await d.ask(MORE);
        for (const e of [...endCall(), text(BYE)]) d.entry(e);
        d.agent(false);
        return id;
      },
    ],
    [
      "said after it",
      async (d) => {
        for (const e of endCall()) d.entry(e);
        const id = await d.ask(MORE);
        d.entry(text(BYE));
        d.agent(false);
        return id;
      },
    ],
    [
      "said as the turn ends, and not sent yet",
      async (d) => {
        for (const e of [...endCall(), text(BYE)]) d.entry(e);
        await d.speak(MORE);
        d.agent(false);
        await d.run(SENT_MS);
        return d.sent.at(-1)!.id;
      },
    ],
    [
      "typed after it",
      async (d) => {
        for (const e of endCall()) d.entry(e);
        d.call.typed("typed");
        d.entry(text(BYE));
        d.agent(false);
        return "typed";
      },
    ],
  ];
  it.each(unread)(
    "not when it has words to read in its next turn: %s",
    async (_, more) => {
      const d = desk();
      await d.start();
      const id = await d.ask("Okay, end the call");
      d.entry(user({ clientMessageId: id }));
      d.agent(true);
      await goesOn(d, await more(d));
    },
  );

  it("not when the same turn goes on with newer words of the member", async () => {
    const d = desk();
    await d.start();
    const id = await d.ask("Okay, end the call");
    d.entry(user({ clientMessageId: id }));
    d.agent(true);
    for (const e of endCall()) d.entry(e);
    const next = await d.ask(MORE);
    d.entry(user({ clientMessageId: next }));
    d.entry(text("Go on."));
    d.agent(false);
    await d.run(SAID_MS);
    await d.tells();
    await d.run(LONG_MS);
    expect(d.said()).toEqual(["Go on."]);
    await endsAfterAll(d);
  });

  const overIt: [string, (d: Desk) => Promise<string>][] = [
    ["before its first sound", (d) => d.ask(MORE)],
    [
      "over it",
      async (d) => {
        await d.plays(9);
        return d.ask(MORE);
      },
    ],
    [
      "just after it",
      async (d) => {
        await d.tells();
        await d.run(300);
        return d.ask(MORE);
      },
    ],
    [
      "just after it, written down late",
      async (d) => {
        await d.tells();
        await d.run(300);
        await d.sound(1_500);
        d.voice.events.onWords(MORE);
        await d.run(SENT_MS);
        return d.sent.at(-1)!.id;
      },
    ],
    [
      "typed over it",
      async (d) => {
        await d.plays(9);
        d.call.typed("typed");
        await d.tells();
        return "typed";
      },
    ],
  ];
  it.each(overIt)(
    "not when the member adds something to the goodbye: %s",
    async (_, more) => {
      const d = desk();
      await d.start();
      await goodbye(d, text(BYE));
      await goesOn(d, await more(d));
    },
  );

  // The provider can leave a turn of the member open. The page does not wait
  // for its end for good.
  it.each(["after the goodbye", "over it"])(
    "not when words of the member are heard and their turn has no end: %s",
    async (when) => {
      const d = desk();
      await d.start();
      await goodbye(d, text(BYE));
      if (when === "over it") await d.plays(9);
      else {
        await d.tells();
        await d.run(300);
      }
      const { events } = d.voice;
      events.onSound(d.now());
      events.onHearing("Wait, one more");
      await d.run(WORDS_LATE_MS + SENT_MS);
      expect(d.texts().at(-1)).toBe("Wait, one more");
      expect(d.readings.at(-1)!.stopped).toBe(when === "over it");
      await d.run(LONG_MS);
      isLive(d);
      await goesOn(d, d.sent.at(-1)!.id);
    },
  );

  // The member says goodbye too. The agent ends the call again, with no text.
  it("with nothing more said when it ends the call again after the member's own goodbye", async () => {
    const d = desk();
    await d.start();
    await goodbye(d, text(BYE));
    await d.tells();
    await d.run(300);
    const id = await d.ask("Bye bye");
    isLive(d);
    await d.turn(user({ clientMessageId: id }), ...endCall());
    expect(d.said()).toEqual([BYE]);
    isOver(d);
  });

  it("not from a turn of another person, one that the member stopped, or one from before the call", async () => {
    const other = user({ username: "Mia", clientMessageId: "x" });
    const stop = system("systemEntries.interrupted");
    const rows: [string, (d: Desk) => Promise<void>][] = [
      ["another person", (d) => d.turn(other, ...endCall(), text(BYE))],
      [
        "stopped",
        async (d) => {
          const id = await d.ask("Okay, end the call");
          await d.turn(user({ clientMessageId: id }), ...endCall(), stop);
        },
      ],
      [
        "before the call",
        async (d) => {
          for (const e of [...endCall(), text(BYE)]) d.entry(e);
          d.agent(false);
          await d.run(SAID_MS);
        },
      ],
    ];
    for (const [row, turn] of rows) {
      const d = desk();
      await d.start({ working: row === "before the call", prompt: false });
      await turn(d);
      await d.run(LONG_MS);
      expect({ row, said: d.said() }).toEqual({ row, said: [] });
      await endsAfterAll(d);
    }
  });

  it("also when it changes its session in the same turn, after its goodbye if there is one", async () => {
    const rows: [Entry[], string[]][] = [
      [[text(BYE), ...endCall(), tool()], [BYE]],
      [[...endCall(), tool()], []],
      [[text(BYE), ...endCall(), error()], [BYE]],
    ];
    for (const [entries, said] of rows) {
      const d = desk();
      await d.start();
      const id = await d.ask("End the call and hand yourself off");
      d.entry(user({ clientMessageId: id }));
      d.agent(true);
      for (const e of entries) d.entry(e);
      isLive(d);
      d.call.chatCleared();
      d.agent(false);
      d.entry(system("systemEntries.handedOff"));
      // The new session works on something else meanwhile.
      d.entry(user({ sender_agent_id: "agent-1", handoff: true }));
      d.agent(true);
      d.entry(tool());
      if (said.length > 0) {
        await d.run(SAID_MS);
        isLive(d);
        await d.tells();
      }
      await d.run(SAID_MS);
      expect(d.said()).toEqual(said);
      isOver(d);
    }
  });

  // The new session came at the last exchange that the old one may hold.
  it("in the session that it has, when a new one waits to take over", async () => {
    const d = desk();
    await d.start();
    for (const word of NUMBERS.slice(0, EXCHANGES_PER_SESSION - 1))
      await d.exchange(word, `The answer to ${word}`);
    await goodbye(d, text(BYE));
    await d.tells();
    await d.run(OVER_MS);
    isOver(d);
    expect(d.connects.map((c) => c.voice.activated)).toEqual([1, 0]);
  });

  it("when a new session took over in the goodbye, unless the old one cut the member's words off", async () => {
    for (const words of ["", "Wait, one more"]) {
      const d = desk({ holdLater: true });
      await d.start();
      await goodbye(d, text(BYE));
      const { events } = d.voice;
      events.onReplace();
      await d.connects[1].open();
      await d.plays(9);
      if (words) {
        d.begins();
        events.onHearing(words);
      }
      events.onLost();
      isLive(d);
      if (words) {
        await d.run(SENT_MS);
        expect(d.texts().at(-1)).toBe(words);
        await goesOn(d, d.sent.at(-1)!.id);
      } else {
        await d.tells();
        await d.run(OVER_MS);
        isOver(d);
        expect(d.said()).toEqual([BYE]);
      }
    }
  });

  // The member asked for the end, so a reason on the bar is noise, unless
  // something of the call is lost.
  it("as asked when the connection goes after the goodbye, and as a lost connection before that", async () => {
    const lost = async (before: (d: Desk) => Promise<void>) => {
      const d = desk();
      await d.start();
      await before(d);
      isLive(d);
      d.voice.events.onLost();
      await microtasks();
      expect(d.call.view.phase).toBe("ended");
      return d;
    };
    isOver(
      await lost(async (d) => {
        await goodbye(d, text(BYE));
        await d.tells();
      }),
    );

    const connection = { kind: "connection" } as const;
    const inIt = await lost(async (d) => {
      await goodbye(d, text(BYE));
      await d.plays(9);
    });
    expect(inIt.call.view.end).toEqual(connection);
    expect(inIt.readings.at(-1)!.stopped).toBe(true);

    // The goodbye waits until the member is done.
    const early = await lost(async (d) => {
      const id = await d.ask("Okay, end the call");
      d.entry(user({ clientMessageId: id }));
      d.agent(true);
      for (const e of [...endCall(), text(BYE)]) d.entry(e);
      d.agent(false);
      await d.run(TURN_SETTLE_MS + 200);
    });
    expect(early.said()).toEqual([]);
    expect(early.call.view.end).toEqual(connection);

    const words = await lost(async (d) => {
      await goodbye(d, text(BYE));
      await d.tells();
      d.voice.events.onHearing("Wait, one more");
    });
    expect(words.call.view.end).toEqual(connection);
    expect(words.texts().at(-1)).toBe("Wait, one more");
  });
});
