// A call with an agent (task d49f6630): what goes to the agent, what is read
// out and when, when the live session is replaced and when the call ends.
// VoiceCall gets a fake session, a fake speaker, a fake office and a clock that
// moves only in run(), one tick at a time, so a time limit is exact.

import { describe, expect, it } from "bun:test";
import type { LogEntry, LogEntryMetadata } from "../../shared/types.ts";
import type { LogPart } from "../../shared/i18n/log-message.ts";
import { NO_UPDATE } from "../../shared/no-update.ts";
import { MAX_SPEAK_WEIGHT, speechWeight } from "../../shared/voice.ts";
import {
  CallStartError,
  EXCHANGES_PER_SESSION,
  JOIN_WAIT_MS,
  MAX_HEARD_CHARS,
  MAX_SPOKEN_CHARS,
  MEMBER_DONE_MS,
  MEMBER_QUIET_MS,
  NO_WORDS_MS,
  NOISE_AFTER_MS,
  RESEND_AFTER_MS,
  SILENCE_ENDS_MS,
  TICK_MS,
  TURN_SETTLE_MS,
  UPDATE_AFTER_MS,
  VOICE_QUIET_MS,
  VoiceCall,
  WORDS_SETTLE_MS,
  type CallView,
  type OfficeLine,
  type Reading,
  type ReadingEvents,
  type VoiceSession,
  type VoiceSessionEvents,
} from "./call.ts";

const CODE = "`only code`";
const lineOf = (kind: OfficeLine) => `<line ${kind}>`;
// Long enough that words the member said have gone to the agent.
const SENT_MS = Math.max(MEMBER_QUIET_MS, WORDS_SETTLE_MS) + 300;
// Long enough that an answer that ended a turn is read.
const SAID_MS = TURN_SETTLE_MS + MEMBER_DONE_MS + 300;

class FakeSession implements VoiceSession {
  activated = 0;
  ended = 0;
  muted = false;
  constructor(readonly events: VoiceSessionEvents) {}
  activate() {
    this.activated++;
  }
  setMuted(muted: boolean) {
    this.muted = muted;
  }
  end() {
    this.ended++;
  }
}

// A text that is read out. It makes no sound until the test plays it.
class FakeReading implements Reading {
  at = 0;
  playing = false;
  paused = false;
  stopped = false;
  over = false;
  pauses = 0;
  constructor(
    readonly text: string,
    readonly events: ReadingEvents,
  ) {}
  sounding() {
    return this.playing && !this.paused && !this.stopped && !this.over;
  }
  position() {
    return this.at;
  }
  pause() {
    this.paused = true;
    this.pauses++;
  }
  resume() {
    this.paused = false;
  }
  stop() {
    this.stopped = true;
  }
  end(whole: boolean) {
    this.over = true;
    this.events.onEnd(whole);
  }
}

interface Connect {
  voice: FakeSession;
  open(): Promise<void>;
  fail(error: unknown): Promise<void>;
}

type Entry = Pick<LogEntry, "kind" | "content"> & {
  metadata?: LogEntryMetadata;
  message?: LogEntry["message"];
};
const text = (content: string): Entry => ({ kind: "text", content });
const tool = (): Entry => ({ kind: "tool_call", content: "Bash" });
const result = (): Entry => ({ kind: "tool_result", content: "ok" });
const error = (): Entry => ({ kind: "error", content: "boom" });
const user = (metadata?: LogEntryMetadata): Entry => ({
  kind: "user_message",
  content: "words",
  metadata,
});
const system = (key: string): Entry => ({
  kind: "system",
  content: "line",
  message: [{ key } as LogPart],
});

async function microtasks() {
  for (let i = 0; i < 12; i++) await Promise.resolve();
}

// hold: how many of the first connects wait for open() or fail(). Later ones
// open at once, unless holdLater.
function desk(opts: { hold?: number; holdLater?: boolean } = {}) {
  let now = 5_000_000;
  let ids = 0;
  let entries = 0;
  const connects: Connect[] = [];
  const readings: FakeReading[] = [];
  // When the tone came.
  const tones: number[] = [];
  const sent: { text: string; id: string; at: number; heard?: string }[] = [];
  const drafts: string[] = [];
  // What the office answers each send, in order; then it takes every one.
  const answers: (() => Promise<void>)[] = [];
  let shown: CallView | null = null;

  const call = new VoiceCall({
    now: () => now,
    newId: () => `m${++ids}`,
    connect: (events) => {
      const voice = new FakeSession(events);
      const { promise, resolve, reject } =
        Promise.withResolvers<VoiceSession>();
      connects.push({
        voice,
        open: async () => {
          resolve(voice);
          await microtasks();
        },
        fail: async (why) => {
          reject(why);
          await microtasks();
        },
      });
      const n = connects.length;
      const holds = n <= (opts.hold ?? 0) || (opts.holdLater && n > 1);
      if (!holds) resolve(voice);
      return promise;
    },
    send: (words, id, heard) => {
      sent.push({ text: words, id, at: now, heard });
      return answers.shift()?.() ?? Promise.resolve();
    },
    read: (words, events) => {
      // The speaker reads one text at a time.
      const last = readings.at(-1);
      expect(last === undefined || last.stopped || last.over).toBe(true);
      const reading = new FakeReading(words, events);
      readings.push(reading);
      return reading;
    },
    tone: () => void tones.push(now),
    draft: (words) => void drafts.push(words),
    // As the Speak button: code goes, the words stay.
    speakable: (words) => words.replaceAll(CODE, "").trim(),
    line: lineOf,
    onChange: () => {
      shown = structuredClone(call.view);
    },
  });

  // The bar shows only what onChange told it.
  const checkShown = () => {
    if (shown) expect(shown).toEqual(call.view);
  };

  const d = {
    call,
    connects,
    readings,
    tones,
    sent,
    drafts,
    answers,
    now: () => now,
    texts: () => sent.map((m) => m.text),
    // The session that the member talks to now.
    get voice(): FakeSession {
      const live = connects
        .map((c) => c.voice)
        .filter((v) => v.activated > 0 && v.ended === 0);
      expect(live).toHaveLength(1);
      return live[0];
    },
    // The text that is read out now.
    get reading(): FakeReading {
      const last = readings.at(-1);
      expect(last !== undefined && !last.stopped && !last.over).toBe(true);
      return last!;
    },
    // All that was given to read, with the spaces between joined entries
    // evened out.
    said: () => readings.map((r) => r.text.replace(/\s+/g, " ").trim()),

    async start(agent = { working: false, prompt: false }) {
      call.start(agent);
      await microtasks();
    },
    async run(ms: number, each?: () => void) {
      for (let t = 0; t < ms; t += TICK_MS) {
        now += TICK_MS;
        each?.();
        call.tick();
        await microtasks();
        checkShown();
      }
    },
    // Sound in the member's mic, with no words.
    sound(ms: number) {
      const { voice } = d;
      return d.run(ms, () => voice.events.onSound());
    },
    // The member begins to speak: sound, and no words yet.
    begins() {
      const { events } = d.voice;
      events.onSound();
      events.onHearing("");
    },
    // One turn of the member's voice. Its words come at its end.
    async speak(words: string, ms = 800) {
      const { voice } = d;
      d.begins();
      await d.run(ms, () => voice.events.onSound());
      voice.events.onWords(words);
      await microtasks();
    },
    // The reading sounds from where it is up to this place in its text.
    async plays(to: number, ms = 1_000) {
      const { reading } = d;
      const from = reading.at;
      reading.playing = true;
      const ticks = Math.ceil(ms / TICK_MS);
      let n = 0;
      await d.run(ms, () => {
        reading.at = from + Math.round(((to - from) * ++n) / ticks);
      });
      expect(reading.at).toBe(to);
    },
    // The reading sounds to its end.
    async tells(ms = 1_000) {
      const { reading } = d;
      await d.plays(reading.text.length, ms);
      reading.end(true);
      await microtasks();
    },
    entry(e: Entry, id = `e${++entries}`) {
      call.entry({ agentId: "agent-1", timestamp: now, ...e, id });
    },
    agent(working: boolean, prompt = false) {
      call.agentChanged({ working, prompt });
    },
    // The member says something, and it goes. Returns its message's id.
    async ask(words: string) {
      const before = sent.length;
      await d.speak(words);
      await d.run(SENT_MS);
      expect(sent).toHaveLength(before + 1);
      return sent[before].id;
    },
    // A whole turn of the agent, as a message to an idle agent makes it: the
    // chat shows the message first.
    async turn(first: Entry | null, ...rest: Entry[]) {
      if (first) d.entry(first);
      d.agent(true);
      for (const e of rest) d.entry(e);
      d.agent(false);
      await d.run(SAID_MS);
    },
    // The member asks, and the agent's answer is given to read.
    async asked(question: string, answer: string) {
      const id = await d.ask(question);
      await d.turn(user({ clientMessageId: id }), text(answer));
      expect(d.reading.text).toBe(answer);
    },
    // The same, and it is read to its end.
    async exchange(question: string, answer: string) {
      await d.asked(question, answer);
      await d.tells();
    },
  };
  return d;
}

const NUMBERS = ["one", "two", "three", "four", "five", "six"];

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

describe("what is read out at the end of a turn", () => {
  it("is the text after the last tool call, once", async () => {
    const d = desk();
    await d.start();
    const id = await d.ask("What is left");
    d.entry(user({ clientMessageId: id }));
    d.agent(true);
    d.entry(text("Let me look."));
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
    expect(d.said()).toEqual([]);
    d.agent(false);
    await d.run(SAID_MS + 2_000);
    expect(d.said()).toEqual(["You have milk. And two eggs."]);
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
    const turns: [string, Entry | null, boolean][] = [
      [
        "a message typed on this page",
        user({ clientMessageId: "typed" }),
        true,
      ],
      ["a turn the agent starts itself", null, true],
      [
        "another member's message",
        user({ username: "Mia", clientMessageId: "x" }),
        false,
      ],
      ["another agent's message", user({ sender_agent_id: "a-2" }), false],
    ];
    for (const [whose, first, read] of turns) {
      const d = desk();
      await d.start();
      d.call.typed("typed");
      if (first) d.entry(first);
      d.agent(true);
      d.entry(text("Here it is."));
      // Long enough for an update during the turn, too.
      await d.run(UPDATE_AFTER_MS + 2_000);
      d.agent(false);
      await d.run(SAID_MS);
      expect({ whose, said: d.said() }).toEqual({
        whose,
        said: read ? ["Here it is."] : [],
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
    await d.speak("I mean the small fridge", 1_500);
    expect(d.said()).toEqual([]);
    await d.run(JOIN_WAIT_MS + SENT_MS);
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
    const { voice } = d;
    const fan = () => voice.events.onSound();
    await d.run(NOISE_AFTER_MS - 1_000, fan);
    expect(d.said()).toEqual([]);
    await d.run(MEMBER_DONE_MS + 1_000, fan);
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

// The member speaks when an answer is ready and not told yet. Only the newest
// words' answer can follow it, so both are read as one text; it never
// waits for an answer that takes long or does not come.
describe("an answer that waits while newer words are with the agent", () => {
  const FIRST = "The fridge is fine.";
  const SECOND = "I am in the office.";

  // The first answer is ready, and the newer words have just gone.
  async function crossed() {
    const d = desk();
    await d.start();
    const first = await d.ask("How is the fridge");
    d.entry(user({ clientMessageId: first }));
    d.agent(true);
    d.entry(text(FIRST));
    d.voice.events.onSound();
    d.voice.events.onHearing("And");
    d.agent(false);
    await d.run(800, () => d.voice.events.onSound());
    d.voice.events.onWords("And where are you");
    await d.run(SENT_MS);
    expect(d.sent).toHaveLength(2);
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

  // The words found no next step in the running turn, so they start their own.
  it("waits its whole time also when the words were there long before it", async () => {
    const d = desk();
    await d.start();
    const first = await d.ask("How is the fridge");
    d.entry(user({ clientMessageId: first }));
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

  // The words came in two parts: the second part stops the first one's turn.
  it("still waits when newer words stopped the newer turn", async () => {
    const d = await crossed();
    begins(d);
    await d.ask("I mean which room");
    d.entry(system("systemEntries.interrupted"));
    d.agent(false);
    await d.run(800);
    begins(d);
    await untilOf(d, JOIN_WAIT_MS - 1_000);
    expect(d.said()).toEqual([]);
    d.entry(text(SECOND));
    d.agent(false);
    await d.run(SAID_MS);
    expect(d.readings.map((r) => r.text)).toEqual([`${FIRST}\n\n${SECOND}`]);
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

// Everything the agent wrote is read, unless the member speaks over it.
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
        voice.events.onSound();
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

  it("does not hold it with a noise that begins no turn", async () => {
    const d = await answered();
    const { voice, reading } = d;
    reading.playing = true;
    await d.run(3_000, () => voice.events.onSound());
    expect(reading.pauses).toBe(0);
  });

  // The words come between the request for the sound and the sound.
  it("puts it back when nothing of it sounded yet: it is told with the newer answer, or after noise at once", async () => {
    const d = await answered();
    // One more answer is ready behind it.
    await d.turn(null, text("The build is done."));
    d.begins();
    expect(d.reading.paused).toBe(true);
    await d.speak("And where are you");
    expect(d.readings[0].stopped).toBe(true);
    await d.run(SENT_MS);
    expect(d.sent).toHaveLength(2);
    // The agent need not know: it is told to the member yet.
    expect(d.sent[1].heard).toBeUndefined();
    await d.turn(user({ clientMessageId: d.sent[1].id }), text("At home."));
    expect(d.readings.map((r) => r.text)).toEqual([
      ANSWER,
      `${ANSWER}\n\nThe build is done.\n\nAt home.`,
    ]);

    const noise = await answered();
    await noise.speak("", 500);
    expect([noise.reading.paused, noise.readings.length]).toEqual([false, 1]);
  });

  it("puts an office line back too, before the answers that wait", async () => {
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
    await d.run(SAID_MS);
    await d.tells();
    await d.run(JOIN_WAIT_MS + SAID_MS);
    const line = lineOf("prompt");
    expect(d.said()).toEqual([line, line, "It is gone."]);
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

  it("an answer and an office line that are ready in a paragraph wait for its end", async () => {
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
    expect(d.said()).toEqual([lineOf("prompt"), "The build is done"]);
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
  it("gives the newest text after 20 s with nothing said, and the end does not repeat it", async () => {
    const d = desk();
    await d.start();
    const id = await d.ask("Clean up the list");
    const quietSince = d.now();
    d.entry(user({ clientMessageId: id }));
    d.agent(true);
    d.entry(text("I read the list."));
    d.entry(tool());
    d.entry(text("I am sorting it."));
    d.entry(tool());
    await d.run(UPDATE_AFTER_MS - (d.now() - quietSince) - SENT_MS - 500);
    expect(d.said()).toEqual([]);
    await d.run(2_500);
    expect(d.said()).toEqual(["I am sorting it."]);

    // Nothing new to tell: nothing more is said.
    await d.tells();
    await d.run(UPDATE_AFTER_MS + 2_000);
    expect(d.said()).toHaveLength(1);

    d.entry(result());
    d.entry(text("The list is clean."));
    d.agent(false);
    await d.run(SAID_MS);
    expect(d.said()).toEqual(["I am sorting it.", "The list is clean."]);
  });

  it("does not say the answer again when it already went as an update", async () => {
    const d = desk();
    await d.start();
    const id = await d.ask("Clean up the list");
    d.entry(user({ clientMessageId: id }));
    d.agent(true);
    d.entry(text("I look at the list."));
    d.entry(text("The list is clean."));
    await d.run(UPDATE_AFTER_MS + 1_000);
    expect(d.said()).toEqual(["The list is clean."]);
    await d.tells();
    // Nor what the update left out: it is old by now.
    d.entry(text("I kept a copy."));
    d.agent(false);
    await d.run(SAID_MS);
    expect(d.said()).toEqual(["The list is clean.", "I kept a copy."]);
  });

  it("counts the 20 s from the last speech of either side, and never tells NO_UPDATE", async () => {
    const d = desk();
    await d.start();
    const id = await d.ask("Clean up the list");
    d.entry(user({ clientMessageId: id }));
    d.agent(true);
    d.entry(text("I am sorting it."));
    await d.run(UPDATE_AFTER_MS - 5_000);
    await d.speak("Take your time");
    await d.run(UPDATE_AFTER_MS - 5_000);
    expect(d.said()).toEqual([]);
    await d.run(6_000);
    expect(d.said()).toEqual(["I am sorting it."]);
    await d.plays(5, 5_000);
    d.entry(tool());
    d.entry(text("Half of it is done."));
    await d.tells(5_000);
    await d.run(UPDATE_AFTER_MS - 1_000);
    expect(d.said()).toHaveLength(1);
    await d.run(2_000);
    expect(d.said().slice(1)).toEqual(["Half of it is done."]);
    await d.tells();

    d.entry(tool());
    d.entry(text(NO_UPDATE));
    await d.run(UPDATE_AFTER_MS + 2_000);
    d.agent(false);
    await d.run(SAID_MS);
    expect(d.said()).toHaveLength(2);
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

    d.agent(true);
    d.entry(tool());
    d.entry(result());
    await d.run(500);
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

  it("comes once when sound goes in and no words come back; then the bar says so until words come", async () => {
    const d = desk();
    await d.start();
    const noise = async (ms: number) => {
      const { voice } = d;
      await d.run(ms, () => voice.events.onSound());
    };
    await noise(NO_WORDS_MS - 1_000);
    expect(d.connects).toHaveLength(1);
    await noise(1_500);
    await d.run(MEMBER_DONE_MS + 500);
    expect(d.connects).toHaveLength(2);
    expect(d.voice).toBe(d.connects[1].voice);
    expect(d.call.view.activity).toBe("listening");

    await noise(NO_WORDS_MS + 500);
    expect(d.call.view.activity).toBe("noWords");
    await d.run(2_000);
    expect(d.connects).toHaveLength(2);
    await d.ask("Can you hear me now");
    expect(d.call.view.activity).toBe("listening");
  });

  it("does not come because the mic hears a long answer of the voice", async () => {
    const d = desk();
    await d.start();
    await d.turn(null, text("A long story."));
    const { voice, reading } = d;
    reading.playing = true;
    await d.run(2 * NO_WORDS_MS, () => voice.events.onSound());
    expect(reading.pauses).toBe(0);
    await d.tells();
    await d.run(3_000);
    expect(d.connects).toHaveLength(1);
    expect(d.call.view.activity).toBe("listening");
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
  old.events.onSound();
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
      voice.events.onSound();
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
    if (d.readings.at(-1)?.over === false) await d.tells();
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
    const cuts: Entry[][] = [
      [],
      [tool()],
      [tool(), result(), text("Eggs are")],
      [error()],
    ];
    for (const [cut, entries] of cuts.entries()) {
      const d = desk();
      await d.start();
      await works(d, ...entries);
      await d.run(SAID_MS);
      const before = d.tones.length;
      changes(d);
      await d.run(SAID_MS);
      expect({ cut, before, said: d.said() }).toEqual({
        cut,
        before: 1,
        said: [],
      });
      await d.ask("What is left");
      await d.run(SAID_MS);
      expect({ cut, tones: d.tones.length }).toEqual({ cut, tones: 2 });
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

  it("after an answer that it wrote before it ended the call, read once", async () => {
    const answer = "Milk is on the list. Goodbye.";
    for (const longTurn of [false, true]) {
      const d = desk();
      await d.start();
      const id = await d.ask("Add milk and end the call");
      d.entry(user({ clientMessageId: id }));
      d.agent(true);
      d.entry(text(answer));
      // The newest text of a long turn is read before its end.
      if (longTurn) {
        await d.run(UPDATE_AFTER_MS + 2_000);
        await d.tells();
        await d.run(OVER_MS);
        isLive(d);
      }
      for (const e of endCall()) d.entry(e);
      d.agent(false);
      if (!longTurn) {
        await d.run(SAID_MS);
        isLive(d);
        await d.tells();
      }
      await d.run(TURN_SETTLE_MS + OVER_MS);
      expect({ longTurn, said: d.said() }).toEqual({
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
    await d.run(5_000, () => voice.events.onSound());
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

  // The provider can leave a turn of the member open. The words are on the
  // page, and no agent has them.
  it.each(["after the goodbye", "over it"])(
    "not while words of the member are heard and their turn has no end: %s",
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
      events.onSound();
      events.onHearing("Wait, one more");
      // By then the goodbye no longer waits for them.
      await d.run(4_500);
      if (when === "over it") await d.tells();
      await d.run(LONG_MS);
      isLive(d);
      events.onWords(MORE);
      await d.run(SENT_MS);
      expect(d.texts().at(-1)).toBe(MORE);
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
