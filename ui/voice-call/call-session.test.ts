// The sessions of a call: a new live session, a lost link, a message that the
// office refuses, another conversation of the agent, and the end of a call.
import { describe, expect, it } from "bun:test";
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
  RESEND_AFTER_MS,
  SILENCE_ENDS_MS,
  TICK_MS,
  TURN_SETTLE_MS,
  UPDATE_AFTER_MS,
} from "./call.ts";

const NUMBERS = ["one", "two", "three", "four", "five", "six"];

describe("a new session in a running call", () => {
  it("comes after the last exchange a session may hold, at a quiet moment, and takes over whole", async () => {
    const d = desk({ holdLater: true });
    await d.start();
    d.call.setMuted(false);
    for (let i = 1; i < EXCHANGES_PER_SESSION; i++)
      await d.exchange(`Question ${NUMBERS[i]}`, `Answer ${NUMBERS[i]}.`);
    await d.run(3_000);
    expect(d.connects).toHaveLength(1);
    await d.exchange("Question last", "Answer last.");
    await d.run(3_000);
    expect(d.connects).toHaveLength(2);

    const [old, fresh] = d.connects.map((c) => c.voice);
    d.call.setMuted(true);
    // The old one listens until the switch, which waits for the end of what is
    // read out, also before its first sound.
    await d.turn(null, text("Anything else"));
    await d.connects[1].open();
    await d.run(2_000);
    expect([old.ended, fresh.activated]).toEqual([0, 0]);
    await d.plays(4, 2_000);
    expect([old.ended, fresh.activated]).toEqual([0, 0]);
    await d.tells();
    await d.run(2_000);
    expect([old.ended, fresh.activated, fresh.muted]).toEqual([1, 1, true]);
    d.call.setMuted(false);
    expect([d.call.view.muted, fresh.muted]).toEqual([false, false]);

    // The old one is not heard any more, and the count starts again.
    const before = d.sent.length;
    old.events.onWords("a late echo of the old line");
    old.events.onLost();
    await d.run(SENT_MS);
    expect(d.sent).toHaveLength(before);
    expect(d.call.view.phase).toBe("live");
    await d.exchange("Question next", "Answer next.");
    await d.run(3_000);
    expect(d.connects).toHaveLength(2);
  });

  // Each turn of the member costs the whole session again.
  it("comes also when no answer comes between the member's words", async () => {
    const d = desk();
    await d.start();
    d.agent(true);
    for (let i = 0; i < EXCHANGES_PER_SESSION; i++)
      await d.ask(`Also ${NUMBERS[i]}`);
    await d.run(3_000);
    expect(d.connects).toHaveLength(2);
  });

  // What is read out does not go through the session.
  it("leaves what is read out alone when the old one is lost: it goes on, and only words over it end it", async () => {
    const reads = async () => {
      const d = desk({ holdLater: true });
      await d.start();
      await d.asked("What is left", "You have milk and two eggs");
      d.voice.events.onReplace();
      await d.connects[1].open();
      await d.plays("You have milk ".length);
      return d;
    };
    const quiet = await reads();
    quiet.connects[0].voice.events.onLost();
    await quiet.tells();
    expect(quiet.voice).toBe(quiet.connects[1].voice);
    expect(quiet.readings).toHaveLength(1);

    // Their turn had no words, so it is not known whose sound it was.
    const held = await reads();
    held.begins();
    expect(held.reading.paused).toBe(true);
    held.connects[0].voice.events.onLost();
    await held.run(300);
    expect(held.reading.paused).toBe(false);

    const over = await reads();
    over.begins();
    over.voice.events.onHearing("Wait, no cheese");
    over.connects[0].voice.events.onLost();
    expect(over.readings[0].stopped).toBe(true);
    await over.run(SENT_MS);
    expect(over.sent.at(-1)).toMatchObject({
      text: "Wait, no cheese",
      heard: "You have milk",
    });
  });

  it("waits until nothing waits to be said or sent", async () => {
    const d = desk({ holdLater: true });
    await d.start();
    const [old] = d.connects;
    old.voice.events.onReplace();
    await microtasks();
    expect(d.connects).toHaveLength(2);
    await d.speak("What is left");
    await d.connects[1].open();
    // The words are not sent yet.
    await d.run(300);
    const fresh = d.connects[1].voice;
    expect(fresh.activated).toBe(0);
    d.call.setMuted(true);
    await d.run(MEMBER_DONE_MS + 300);
    expect(d.texts()).toEqual(["What is left"]);
    expect([old.voice.ended, fresh.activated]).toEqual([1, 1]);
    // The switch keeps a Mute pressed while the new one waited.
    expect(fresh.muted).toBe(true);
  });

  it("is asked for by the provider: one connect at a time, and a failed one is tried again after 30 s", async () => {
    const d = desk({ holdLater: true });
    await d.start();
    const [old] = d.connects;
    old.voice.events.onReplace();
    old.voice.events.onReplace();
    await d.run(1_000);
    expect(d.connects).toHaveLength(2);
    await d.connects[1].fail(new Error("no"));
    old.voice.events.onReplace();
    await d.run(28_000);
    expect(d.connects).toHaveLength(2);
    expect(d.call.view.phase).toBe("live");
    // The old session serves the call meanwhile.
    await d.turn(null, text("The build is done."));
    expect(old.voice.ended).toBe(0);
    expect(d.said()).toEqual(["The build is done."]);
    await d.tells();
    await d.run(3_000);
    expect(d.connects).toHaveLength(3);
    await d.connects[2].open();
    await d.run(2_000);
    expect(d.voice).toBe(d.connects[2].voice);
  });

  it("takes over when the old one is lost meanwhile, and the call ends when it fails too", async () => {
    for (const opens of [true, false]) {
      const d = desk({ holdLater: true });
      await d.start();
      d.connects[0].voice.events.onReplace();
      await d.run(300);
      const { liveAt } = d.call.view;
      expect(liveAt).toBeNumber();
      d.connects[0].voice.events.onLost();
      await d.run(1_000);
      // Nobody hears the member until the next one opens.
      expect(d.call.view).toMatchObject({ phase: "reconnecting", liveAt });
      if (opens) await d.connects[1].open();
      else await d.connects[1].fail(new Error("no"));
      await d.run(2_000);
      if (opens) {
        expect(d.call.view).toMatchObject({ phase: "live", liveAt });
        expect(d.connects[1].voice.activated).toBe(1);
        await d.ask("Are you still there");
      } else {
        expect(d.call.view).toMatchObject({
          phase: "ended",
          end: { kind: "connection" },
        });
      }
    }
  });
});

// The connection can go while the member speaks.
it("the words of a turn that a lost session cut off still go, when the next session takes over", async () => {
  const d = desk({ holdLater: true });
  await d.start();
  const old = d.voice;
  old.events.onReplace();
  await d.connects[1].open();
  old.events.onSound(d.now());
  old.events.onHearing("Buy milk and");
  old.events.onLost();
  expect(d.call.view.phase).toBe("live");
  expect(d.voice).toBe(d.connects[1].voice);
  await d.run(SENT_MS);
  expect(d.texts()).toEqual(["Buy milk and"]);
});

// The link of a session breaks and can come back by itself.
describe("the link to the voice", () => {
  const down = { phase: "reconnecting" } as const;
  const up = { phase: "live" } as const;

  it("shows reconnecting while it is down, and the call keeps the time it went live", async () => {
    const d = desk({ hold: 1 });
    await d.start();
    await d.run(700);
    expect(d.call.view).toMatchObject({ phase: "connecting", liveAt: null });
    await d.connects[0].open();
    const liveAt = d.now();
    expect(d.call.view).toMatchObject({ ...up, liveAt });
    for (let i = 0; i < 2; i++) {
      d.voice.events.onLink(false);
      await d.run(1_000);
      expect(d.call.view).toMatchObject({ ...down, liveAt });
      d.voice.events.onLink(true);
      await d.run(1_000);
      expect(d.call.view).toMatchObject({ ...up, liveAt });
    }
  });

  it("is still connecting when it goes down before the call was ever live", async () => {
    const d = desk({ hold: 1 });
    await d.start();
    d.connects[0].voice.events.onLink(false);
    await d.connects[0].open();
    await d.run(500);
    expect(d.call.view).toMatchObject({ phase: "connecting", liveAt: null });
    d.connects[0].voice.events.onLink(true);
    const liveAt = d.now();
    await d.run(TICK_MS);
    expect(d.call.view).toMatchObject({ ...up, liveAt });
  });

  it("counts only for the session that the member talks to, also when it broke before that", async () => {
    const d = desk({ holdLater: true });
    await d.start();
    const [old] = d.connects;
    old.voice.events.onReplace();
    await d.run(300);
    const next = d.connects[1].voice.events;
    next.onLink(false);
    await d.run(300);
    expect(d.call.view).toMatchObject(up);

    old.voice.events.onLost();
    await d.connects[1].open();
    await d.run(300);
    expect(d.connects[1].voice.activated).toBe(1);
    expect(d.call.view).toMatchObject(down);
    next.onLink(true);
    await d.run(300);
    expect(d.call.view).toMatchObject(up);
    old.voice.events.onLink(false);
    await d.run(300);
    expect(d.call.view).toMatchObject(up);
  });

  // Two sessions overlap: the member is heard the whole time.
  it("shows no reconnecting when a planned session takes over", async () => {
    const d = desk({ holdLater: true });
    await d.start();
    const phases = new Set<string>();
    const see = () => void phases.add(d.call.view.phase);
    d.voice.events.onReplace();
    await d.run(1_000, see);
    await d.connects[1].open();
    await d.run(3_000, see);
    see();
    expect(d.connects[1].voice.activated).toBe(1);
    expect([...phases]).toEqual(["live"]);
  });
});

describe("the end of a call", () => {
  it("sends the words that wait, also the ones of a turn that is not finished", async () => {
    // Each way that a running call ends while the member speaks.
    const ends: [string, (d: ReturnType<typeof desk>) => void][] = [
      ["hungUp", (d) => d.call.hangUp()],
      ["connection", (d) => d.voice.events.onLost()],
    ];
    for (const [kind, end] of ends) {
      const d = desk();
      await d.start();
      const { voice } = d;
      await d.speak("Buy milk");
      voice.events.onSound(d.now());
      voice.events.onHearing("and two eggs");
      end(d);
      await microtasks();
      await d.run(SENT_MS);
      expect({ kind, sent: d.texts() }).toEqual({
        kind,
        sent: ["Buy milk and two eggs"],
      });
      expect(d.call.view).toMatchObject({
        phase: "ended",
        working: false,
        end: { kind },
      });
      expect(voice.ended).toBe(1);
      // The answer comes in the chat only.
      await d.turn(user({ clientMessageId: d.sent[0].id }), text("Done."));
      expect(d.said()).toEqual([]);
    }
  });

  // No tick comes after it, so nothing else would stop the sound.
  it("ends what is read out, and tells the agent what the member spoke over", async () => {
    for (const [words, last] of [
      // The voice itself, in the mic.
      ["You have milk", { text: "What is left" }],
      ["Never mind", { text: "Never mind", heard: "You have milk" }],
    ] as const) {
      const d = desk();
      await d.start();
      await d.asked("What is left", "You have milk and two eggs");
      await d.plays("You have milk ".length);
      d.begins();
      d.voice.events.onHearing(words);
      d.call.hangUp();
      await microtasks();
      expect(d.readings[0].stopped).toBe(true);
      expect(d.sent.at(-1)).toMatchObject(last);
    }
    const d = desk();
    await d.start();
    await d.asked("What is left", "You have milk and two eggs");
    d.voice.events.onLost();
    expect(d.readings[0].stopped).toBe(true);
  });

  it("closes a new session that waited for its moment, too", async () => {
    const d = desk({ holdLater: true });
    await d.start();
    d.begins();
    d.connects[0].voice.events.onReplace();
    await d.connects[1].open();
    d.call.hangUp();
    expect(d.connects.map((c) => c.voice.ended)).toEqual([1, 1]);
  });

  it("still tries a refused message again, and puts it into the draft after that", async () => {
    const d = desk();
    await d.start();
    d.answers.push(
      () => Promise.reject(new Error("503")),
      () => Promise.reject(new Error("503")),
    );
    await d.speak("Buy milk");
    d.call.hangUp();
    await d.run(RESEND_AFTER_MS + 1_000);
    expect(d.sent.map((m) => m.id)).toEqual([d.sent[0].id, d.sent[0].id]);
    expect(d.drafts).toEqual(["Buy milk"]);
    expect(d.said()).toEqual([]);
  });

  // The page stops its ticks at the end.
  it("sends a refused message at once that still waited for its second try", async () => {
    const d = desk();
    await d.start();
    d.answers.push(() => Promise.reject(new Error("503")));
    await d.ask("Buy milk");
    d.call.hangUp();
    await microtasks();
    expect(d.sent.map((m) => m.id)).toEqual([d.sent[0].id, d.sent[0].id]);
    expect(d.drafts).toEqual([]);
  });

  it("comes by itself after 2 minutes with no speech and no work", async () => {
    const d = desk();
    await d.start();
    await d.ask("Clean up the list");
    // Work, however long, holds the call.
    d.agent(true);
    await d.run(SILENCE_ENDS_MS + 10_000);
    expect(d.call.view).toMatchObject({ phase: "live", working: true });
    d.agent(false);
    await d.run(SILENCE_ENDS_MS - 1_000);
    expect(d.call.view.phase).toBe("live");
    // So does speech of either side.
    await d.ask("Are you there");
    await d.run(SILENCE_ENDS_MS - SENT_MS - 1_000);
    expect(d.call.view.phase).toBe("live");
    const { voice } = d;
    await d.run(2_000);
    expect(d.call.view).toMatchObject({
      phase: "ended",
      end: { kind: "silence" },
    });
    expect(voice.ended).toBe(1);
  });

  it("does not come in a reading that takes longer than that, or soon after it", async () => {
    const d = desk();
    await d.start();
    await d.turn(null, text("A long story"));
    await d.tells(SILENCE_ENDS_MS + 30_000);
    await d.run(SILENCE_ENDS_MS - 1_000);
    expect(d.call.view.phase).toBe("live");
    await d.run(2_000);
    expect(d.call.view.end).toEqual({ kind: "silence" });
  });

  // A fan would hold the call, and its price, open for hours.
  it("is not held off by a noise with no words", async () => {
    const d = desk();
    await d.start();
    for (let t = 0; t < SILENCE_ENDS_MS + 30_000; t += 1_000) {
      if (d.call.view.phase === "ended") break;
      await d.sound(1_000);
    }
    expect(d.call.view).toMatchObject({
      phase: "ended",
      end: { kind: "silence" },
    });
  });
});

// Each change of the agent's session first empties the chat, while the turn
// that caused it may still run (resetChat in server/agent-manager.ts).
describe("a session of the agent that changes in the call", () => {
  const HELLO = "I'm back on the call with you.";
  const OWN = "The build is done.";
  const BRIEF = "Goal: the shopping list";
  const FAILED = lineOf("failed");
  // The agent's note to its next session.
  const note = () => user({ sender_agent_id: "agent-1", handoff: true });
  type Desk = ReturnType<typeof desk>;

  // The turn that runs is cut, and the new session's chat begins.
  function changes(d: Desk, line?: string) {
    d.call.chatCleared();
    d.agent(false);
    if (line) d.entry(system(line));
  }
  // The member asks, and the agent works on it.
  async function works(d: Desk, ...entries: Entry[]) {
    const id = await d.ask("Hand yourself off");
    d.entry(user({ clientMessageId: id }));
    d.agent(true);
    for (const e of entries) d.entry(e);
  }
  // The voice still reads what comes later.
  async function goesOn(d: Desk) {
    await d.tellsAny();
    await d.exchange("And eggs", "Eggs too");
    await d.turn(null, text(OWN));
    expect(d.reading.text).toBe(OWN);
  }

  it("is heard from its first answer on when the agent hands itself off, and nothing went wrong", async () => {
    // The note can come at once or after a while, and before or after the
    // agent works.
    for (const pause of [0, SAID_MS])
      for (const noteFirst of [true, false]) {
        const d = desk();
        await d.start();
        await works(d, text("I hand off now."), tool());
        changes(d, "systemEntries.handedOff");
        await d.run(pause);
        if (noteFirst) d.entry(note());
        d.agent(true);
        if (!noteFirst) d.entry(note());
        await d.run(3_000);
        d.entry(text(HELLO));
        d.agent(false);
        await d.run(SAID_MS);
        expect({ pause, noteFirst, said: d.said() }).toEqual({
          pause,
          noteFirst,
          said: [HELLO],
        });
        await goesOn(d);
      }
  });

  it("tells of its first turn what the agent's own turns tell, and an answer to other people only when the member's words are in it", async () => {
    const other = user({ sender_agent_id: "a-2" });
    const mine = user({ clientMessageId: "typed" });
    const rows: [string, Entry[], string[]][] = [
      ["an error", [error()], [FAILED]],
      ["no text", [tool(), result()], []],
      ["no update", [text(NO_UPDATE)], []],
      ["another agent's message", [other, text(HELLO)], []],
      ["the member's too", [other, mine, text(HELLO)], [HELLO]],
    ];
    for (const [what, rest, said] of rows) {
      const d = desk();
      await d.start();
      await works(d, tool());
      d.call.typed("typed");
      changes(d, "systemEntries.handedOff");
      await d.turn(note(), ...rest);
      await d.run(JOIN_WAIT_MS);
      expect({ what, said: d.said() }).toEqual({ what, said });
      await goesOn(d);
    }
  });

  it("answers the member's words that started an automatic handoff", async () => {
    const d = desk();
    await d.start();
    const id = await d.ask("What is left");
    await d.turn(
      system("systemEntries.autoHandoff.writingTokens"),
      text(BRIEF),
    );
    changes(d, "systemEntries.autoHandoff.doneTokens");
    d.entry(note());
    await d.turn(user({ clientMessageId: id }), text("Two eggs."));
    expect(d.said()).toEqual(["Two eggs."]);
    await goesOn(d);
  });

  it("is heard after a change of the agent's settings, but not the cut answer or the note", async () => {
    const d = desk();
    await d.start();
    await works(d, tool(), result(), text("Eggs are"));
    changes(d);
    await d.turn(system("systemEntries.settingHandoff.writing"), text(BRIEF));
    changes(d, "systemEntries.handedOff");
    await d.turn(note(), text(HELLO));
    expect(d.said()).toEqual([HELLO]);
    await goesOn(d);
  });

  it("says nothing by itself after a clear, and the member's next words get their tone and their answer", async () => {
    // The first text of an answer sounds at once, in the place of the tone.
    const cuts: [Entry[], string[]][] = [
      [[], []],
      [[tool()], []],
      [[tool(), result(), text("Eggs are")], ["Eggs are"]],
      [[error()], []],
    ];
    for (const [cut, [entries, said]] of cuts.entries()) {
      const d = desk();
      await d.start();
      await works(d, ...entries);
      await d.run(SAID_MS);
      const before = d.tones.length;
      changes(d);
      await d.run(SAID_MS);
      expect({ cut, before, said: d.said() }).toEqual({
        cut,
        before: said.length > 0 ? 0 : 1,
        said,
      });
      await d.ask("What is left");
      await d.run(SAID_MS);
      expect({ cut, tones: d.tones.length }).toEqual({
        cut,
        tones: before + 1,
      });
      await goesOn(d);
    }
  });

  it("does not take away what a turn told that had just ended", async () => {
    const rows: [string, Entry[], string][] = [
      ["an answer", [text("Milk.")], "Milk."],
      ["an error", [error()], FAILED],
      ["no text", [tool(), result()], FAILED],
    ];
    for (const [what, entries, line] of rows) {
      const d = desk();
      await d.start();
      await works(d, ...entries);
      d.agent(false);
      await d.run(TURN_SETTLE_MS - 100);
      d.call.chatCleared();
      await d.run(SAID_MS);
      expect({ what, said: d.said() }).toEqual({ what, said: [line] });
      await goesOn(d);
    }
  });

  describe("with a handoff that the member typed while the agent worked", () => {
    // The office writes this line, and the note's turn comes with none.
    const waiting = () => [
      user({ username: "Ann", starts: "nothing" }),
      system("commands.handoff.waiting"),
    ];

    it("is heard, and so is the answer before it, but not the note between them", async () => {
      for (const pause of [0, SAID_MS]) {
        const d = desk();
        await d.start();
        await works(d, ...waiting(), tool(), result(), text("Milk."));
        d.agent(false);
        await d.run(pause);
        d.agent(true);
        d.entry(text(BRIEF));
        await d.run(SAID_MS);
        await d.tells();
        // Long enough for an update during the turn, too.
        await d.run(UPDATE_AFTER_MS + 2_000);
        d.agent(false);
        await d.run(SAID_MS);
        expect({ pause, said: d.said() }).toEqual({ pause, said: ["Milk."] });
        changes(d, "systemEntries.handedOff");
        await d.turn(note(), text(HELLO));
        expect({ pause, last: d.said().slice(1) }).toEqual({
          pause,
          last: [HELLO],
        });
        await goesOn(d);
      }
    });

    it("tells the agent's own next turn when the handoff does not come", async () => {
      const rows: [string, (d: Desk) => void][] = [
        [
          "canceled",
          (d) => {
            d.entry(system("systemEntries.handoff.canceled"));
            d.entry(system("systemEntries.interrupted"));
            d.agent(false);
          },
        ],
        [
          "failed",
          (d) => {
            d.agent(false);
            d.agent(true);
            d.entry(error());
            d.entry(system("systemEntries.handoff.failed"));
            d.agent(false);
          },
        ],
        ["cleared", (d) => changes(d)],
        [
          "cleared just after the turn",
          (d) => {
            d.agent(false);
            d.call.chatCleared();
          },
        ],
      ];
      for (const [how, stop] of rows) {
        const d = desk();
        await d.start();
        await works(d, ...waiting(), text(NO_UPDATE));
        stop(d);
        await d.run(SAID_MS);
        await d.turn(null, text(OWN));
        expect({ how, said: d.said() }).toEqual({ how, said: [OWN] });
        await goesOn(d);
      }
    });
  });
});
