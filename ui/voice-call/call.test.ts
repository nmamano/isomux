// A call with an agent (task d49f6630): what goes to the agent, what the voice
// says and when, when the voice session is replaced and when the call ends.
// VoiceCall gets a fake voice, a fake office and a clock that moves only in
// run(), one tick at a time, so a time limit is exact.

import { describe, expect, it } from "bun:test";
import type { LogEntry, LogEntryMetadata } from "../../shared/types.ts";
import type { LogPart } from "../../shared/i18n/log-message.ts";
import { NO_UPDATE } from "../../shared/no-update.ts";
import type { Redactor } from "../../shared/recording-redact.ts";
import { MAX_CALL_SAID_CHARS } from "../../shared/voice.ts";
import { setShownRedactor } from "../shorten.ts";
import {
  CallStartError,
  CUT_MARK,
  EXCHANGES_PER_SESSION,
  HEARD_LAG_MS,
  JOIN_WAIT_MS,
  MAX_HEARD_CHARS,
  MAX_SPOKEN_CHARS,
  MEMBER_QUIET_MS,
  NO_WORDS_MS,
  NOISE_AFTER_MS,
  QUICK_WORD_CHARS,
  QUICK_WORD_CHARS_CJK,
  QUICK_WORD_END_MS,
  QUICK_WORD_SOUND_MS,
  RESEND_AFTER_MS,
  SILENCE_ENDS_MS,
  TICK_MS,
  TURN_SETTLE_MS,
  UPDATE_AFTER_MS,
  VOICE_OPEN_MS,
  VOICE_QUIET_MS,
  VoiceCall,
  WORDS_SETTLE_MS,
  type CallView,
  type OfficeLine,
  type VoiceSession,
  type VoiceSessionEvents,
} from "./call.ts";

const CODE = "`only code`";
const lineOf = (kind: OfficeLine) => `<line ${kind}>`;
// Long enough that words the member said have gone to the agent.
const SENT_MS = Math.max(MEMBER_QUIET_MS, WORDS_SETTLE_MS) + 300;
// Long enough that an answer that ended a turn is said.
const SAID_MS = TURN_SETTLE_MS + MEMBER_QUIET_MS + VOICE_QUIET_MS + 300;

class FakeVoice implements VoiceSession {
  activated = 0;
  ended = 0;
  muted = false;
  silent = false;
  said: string[] = [];
  constructor(readonly events: VoiceSessionEvents) {}
  activate() {
    this.activated++;
  }
  say(text: string) {
    this.said.push(text);
  }
  setMuted(muted: boolean) {
    this.muted = muted;
  }
  setSilent(silent: boolean) {
    this.silent = silent;
  }
  end() {
    this.ended++;
  }
}

interface Connect {
  voice: FakeVoice;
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
  const sent: {
    text: string;
    id: string;
    at: number;
    heard?: string;
    said?: string;
  }[] = [];
  const drafts: string[] = [];
  // What the office answers each send, in order; then it takes every one.
  const answers: (() => Promise<void>)[] = [];
  let shown: CallView | null = null;

  const call = new VoiceCall({
    now: () => now,
    newId: () => `m${++ids}`,
    connect: (events) => {
      const voice = new FakeVoice(events);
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
    send: (words, id, heard, said) => {
      sent.push({ text: words, id, at: now, heard, said });
      return answers.shift()?.() ?? Promise.resolve();
    },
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
    sent,
    drafts,
    answers,
    now: () => now,
    texts: () => sent.map((m) => m.text),
    // The session that the member hears now.
    get voice(): FakeVoice {
      const live = connects
        .map((c) => c.voice)
        .filter((v) => v.activated > 0 && v.ended === 0);
      expect(live).toHaveLength(1);
      return live[0];
    },
    // All that any session was given to say, with the spaces between joined
    // entries evened out.
    said: () =>
      connects
        .flatMap((c) => c.voice.said)
        .map((words) => words.replace(/\s+/g, " ").trim()),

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
    sound(who: "member" | "voice", ms: number) {
      const { voice } = d;
      return d.run(ms, () => voice.events.onSound(who));
    },
    // One turn of the member's voice, with its words.
    async speak(words: string, ms = 800) {
      const { voice } = d;
      voice.events.onSound("member");
      voice.events.onHearing(words.split(" ")[0]);
      await d.run(ms, () => voice.events.onSound("member"));
      voice.events.onWords(words);
      await microtasks();
    },
    // The voice says something by itself, at once.
    quickWord(words: string) {
      const { events } = d.voice;
      events.onVoiceTurn("open");
      events.onVoiceWords(words, true);
      events.onVoiceTurn("closed");
    },
    // One turn of the voice, with its words.
    async voiceTells(words: string, ms = 1_000) {
      const { voice } = d;
      voice.events.onVoiceTurn("open");
      voice.events.onVoiceWords(words.split(" ")[0], false);
      await d.run(ms, () => voice.events.onSound("voice"));
      voice.events.onVoiceWords(words, true);
      voice.events.onVoiceTurn("closed");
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
    // The member asks, the agent answers, the voice tells it.
    async exchange(question: string, answer: string) {
      const id = await d.ask(question);
      await d.turn(user({ clientMessageId: id }), text(answer));
      expect(d.said().at(-1)).toBe(answer);
      await d.voiceTells(answer);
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
    await d.sound("member", SENT_MS + 500);
    expect(d.sent).toEqual([]);
    d.voice.events.onWords("then that");
    await d.run(SENT_MS);
    expect(d.texts()).toEqual(["First this then that"]);
  });

  // The written words can come a while after the sound.
  it("go as one message when two parts are written down late, one after the other", async () => {
    const d = desk();
    await d.start();
    await d.sound("member", 800);
    await d.run(MEMBER_QUIET_MS + 500);
    d.voice.events.onWords("Look in the fridge");
    await d.run(WORDS_SETTLE_MS - 300);
    d.voice.events.onWords("and in the cellar");
    await d.run(SENT_MS);
    expect(d.texts()).toEqual(["Look in the fridge and in the cellar"]);
  });

  it("go to the agent when they talk over the voice", async () => {
    const d = desk();
    await d.start();
    await d.exchange("What is left", "There is milk and there are two eggs");
    d.voice.events.onVoiceWords("There is", false);
    await d.sound("voice", 500);
    d.voice.events.onSound("voice");
    await d.speak("Wait, is the cheese gone");
    await d.run(SENT_MS);
    expect(d.texts().at(-1)).toBe("Wait, is the cheese gone");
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
  it("does not go to the agent when it began while the voice sounded", async () => {
    const d = desk();
    await d.start();
    const id = await d.ask("What is left");
    await d.turn(
      user({ clientMessageId: id }),
      text("The milk is in the fridge door behind the juice"),
    );
    const { voice } = d;
    // What the voice says itself, and what it was given to say.
    for (const [says, heard] of [
      ["Sure, I am checking the kitchen list", "checking the kitchen list"],
      ["It is behind", "the milk is in the fridge door"],
      ["Got it", "got it"],
    ]) {
      voice.events.onVoiceWords(says, false);
      voice.events.onSound("voice");
      await d.run(300, () => voice.events.onSound("voice"));
      voice.events.onSound("voice");
      await d.speak(heard);
      voice.events.onVoiceWords(says, true);
      await d.run(SENT_MS + 500);
      expect({ heard, sent: d.texts() }).toEqual({
        heard,
        sent: ["What is left"],
      });
    }
    // The same mic still takes the member's own words.
    await d.ask("Thank you, that helps");
  });

  // "The red one or the blue one?" - "The blue one."
  it("does not take a member's answer for an echo when it began after the voice had ended", async () => {
    const d = desk();
    await d.start();
    await d.voiceTells("Do you want the red one or the blue one");
    await d.run(500);
    await d.speak("The blue one");
    await d.run(SENT_MS);
    expect(d.texts()).toEqual(["The blue one"]);

    // A short answer can come sooner.
    await d.voiceTells("Shall I say yes or no");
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

  // Google loses a text that comes while the voice begins another one.
  it("goes to the voice one at a time", async () => {
    const d = desk();
    await d.start();
    const answered = (id: string, answer: string) => {
      d.entry(user({ clientMessageId: id }));
      d.agent(true);
      d.entry(text(answer));
      d.agent(false);
    };
    answered(await d.ask("Milk"), "Milk is on the list.");
    await d.run(TURN_SETTLE_MS + 700);
    expect(d.said()).toEqual(["Milk is on the list."]);
    // The next one is ready before the voice has begun.
    d.call.typed("typed");
    answered("typed", "So are the eggs.");
    await d.run(300);
    expect(d.said()).toEqual(["Milk is on the list."]);
    await d.voiceTells("Milk is on the list.", 2_000);
    expect(d.said()).toEqual(["Milk is on the list."]);
    await d.run(SAID_MS);
    expect(d.said()).toEqual(["Milk is on the list.", "So are the eggs."]);
  });

  it("waits until neither side speaks", async () => {
    const d = desk();
    await d.start();
    const id = await d.ask("What is left");
    d.entry(user({ clientMessageId: id }));
    d.agent(true);
    d.entry(text("Milk."));
    d.agent(false);
    d.voice.events.onVoiceWords("One second", false);
    await d.sound("voice", 1_500);
    expect(d.said()).toEqual([]);
    d.voice.events.onVoiceWords("One second", true);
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
    const fan = () => voice.events.onSound("member");
    await d.run(NOISE_AFTER_MS - 1_000, fan);
    expect(d.said()).toEqual([]);
    await d.run(SAID_MS + 1_000, fan);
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
        await d.voiceTells("Milk is on the list");
        await d.exchange("And eggs", "Eggs too");
      }
  });

  it("is cut at the limit, with the mark that tells the voice so", async () => {
    const d = desk();
    await d.start();
    d.call.typed("typed");
    const fits = "a".repeat(MAX_SPOKEN_CHARS);
    await d.turn(user({ clientMessageId: "typed" }), text(fits));
    expect(d.said()).toEqual([fits]);

    const long = "word ".repeat(MAX_SPOKEN_CHARS).trim();
    d.call.typed("typed-2");
    await d.turn(user({ clientMessageId: "typed-2" }), text(long));
    const cut = d.voice.said[1];
    expect(cut.endsWith(CUT_MARK)).toBe(true);
    const kept = cut.slice(0, -CUT_MARK.length);
    expect(long.startsWith(kept)).toBe(true);
    expect(kept.length).toBeLessThanOrEqual(MAX_SPOKEN_CHARS);
    expect(kept.length).toBeGreaterThan(MAX_SPOKEN_CHARS / 2);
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
// words' answer can follow it, so both go to the voice as one text; it never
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
    d.voice.events.onSound("member");
    d.voice.events.onHearing("And");
    d.agent(false);
    await d.run(800, () => d.voice.events.onSound("member"));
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
    expect(d.voice.said).toEqual([`${FIRST}\n\n${SECOND}`]);
    await d.voiceTells("The fridge is fine, and I am in the office");
    await d.run(JOIN_WAIT_MS + SAID_MS);
    expect(d.voice.said).toHaveLength(1);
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
    expect(d.voice.said).toEqual([`${FIRST}\n\n${SECOND}`]);
  });

  it("is told alone after the wait, and the newer answer after it", async () => {
    const d = await crossed();
    begins(d);
    await untilOf(d, JOIN_WAIT_MS - 300);
    expect(d.said()).toEqual([]);
    await d.run(800);
    expect(d.said()).toEqual([FIRST]);
    await d.voiceTells(FIRST);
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
      await d.voiceTells(FIRST);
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
    await d.voiceTells("One moment", 500);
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
    expect(d.voice.said).toEqual([`${FIRST}\n\n${SECOND}`]);
  });

  // Google leaves an answer out when it comes behind "something went wrong" in
  // one text.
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
    expect(d.voice.said).toEqual([lineOf("failed")]);
    await d.voiceTells("Something went wrong");
    await d.run(SAID_MS);
    expect(d.voice.said).toEqual([lineOf("failed"), SECOND]);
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
    expect(d.voice.said).toHaveLength(1);
    expect(d.voice.said[0]).toEndWith(`${CUT_MARK}\n\n${SECOND}`);
  });
});

// The agent has its whole answer in the chat. The next message says how much
// of it the member heard.
describe("what the member heard of an answer they cut", () => {
  const ANSWER = "You have milk and two eggs";

  // The voice begins `told`, one piece after `gap` more ms of sound, and the
  // member cuts it `last` ms after the last piece. No written words yet.
  async function cut(
    d: ReturnType<typeof desk>,
    pieces: string[],
    { gap = HEARD_LAG_MS + 500, last = 500 } = {},
  ) {
    const { events } = d.voice;
    events.onVoiceTurn("open");
    for (const [i, piece] of pieces.entries()) {
      events.onVoiceWords(piece, false);
      await d.sound("voice", i < pieces.length - 1 ? gap : last);
    }
    events.onVoiceTurn("cut");
    events.onVoiceWords(pieces.at(-1)!, true);
    events.onVoiceTurn("closed");
  }
  async function answered(answer = ANSWER) {
    const d = desk();
    await d.start();
    const id = await d.ask("What is left");
    await d.turn(user({ clientMessageId: id }), text(answer));
    expect(d.said()).toEqual([answer]);
    return d;
  }
  const heardOf = (d: ReturnType<typeof desk>) => d.sent.map((m) => m.heard);

  // The written words come before their sound.
  it("is what was written a while before the cut, and only the next message says it", async () => {
    const d = await answered();
    await cut(d, ["You have milk", ANSWER]);
    await d.ask("Wait, no cheese");
    await d.ask("Thank you");
    expect(heardOf(d)).toEqual([undefined, "You have milk", undefined]);

    const soon = await answered();
    await cut(soon, ["You have milk"]);
    await soon.ask("Wait, no cheese");
    expect(heardOf(soon)).toEqual([undefined, ""]);
  });

  it("is nothing to say for an answer told to its end, for a quick word and for an office line", async () => {
    const whole = await answered();
    await whole.voiceTells(ANSWER);
    await whole.ask("Thank you");
    expect(heardOf(whole)).toEqual([undefined, undefined]);

    const quick = desk();
    await quick.start();
    await quick.ask("What is left");
    await cut(quick, ["One second"], { last: HEARD_LAG_MS + 500 });
    await quick.ask("In the small fridge");
    expect(heardOf(quick)).toEqual([undefined, undefined]);

    const line = desk();
    await line.start();
    const id = await line.ask("What is left");
    await line.turn(user({ clientMessageId: id }), error());
    expect(line.said()).toEqual([lineOf("failed")]);
    await cut(line, ["Something went"], { last: HEARD_LAG_MS + 500 });
    await line.ask("Try again");
    expect(heardOf(line)).toEqual([undefined, undefined]);
  });

  // A door or a cough stops the voice too.
  it("waits for the next words when a noise cut the voice, and is dropped when a newer answer is told first", async () => {
    const noise = await answered();
    await cut(noise, ["You have milk", ANSWER]);
    await noise.run(5_000);
    await noise.ask("Sorry, go on");
    expect(heardOf(noise)).toEqual([undefined, "You have milk"]);

    const newer = await answered();
    await cut(newer, ["You have milk", ANSWER]);
    await newer.turn(null, text("The build is done"));
    await newer.voiceTells("The build is done");
    await newer.ask("Thank you");
    expect(heardOf(newer)).toEqual([undefined, undefined]);
  });

  it("is nothing for an answer that the voice had not begun, and all its parts for one in several", async () => {
    const early = await answered();
    await early.ask("Wait, no cheese");
    expect(heardOf(early)).toEqual([undefined, ""]);

    const parts = await answered();
    parts.voice.events.onVoiceTurn("open");
    parts.voice.events.onVoiceWords("You have milk", true);
    await parts.sound("voice", 500);
    await cut(parts, ["and two eggs"], { last: HEARD_LAG_MS + 500 });
    await parts.ask("Wait, no cheese");
    expect(heardOf(parts)[1]).toBe("You have milk and two eggs");
  });

  it("is said of an answer that a lost session cut, and not of one whose turn stayed open", async () => {
    const lost = await answered();
    lost.voice.events.onVoiceTurn("open");
    lost.voice.events.onVoiceWords("You have milk", false);
    lost.voice.events.onReplace();
    await lost.sound("voice", HEARD_LAG_MS + 500);
    lost.connects[0].voice.events.onLost();
    await lost.run(1_000);
    expect(lost.voice).toBe(lost.connects[1].voice);
    await lost.ask("Are you there");
    expect(heardOf(lost)).toEqual([undefined, "You have milk"]);

    const open = await answered();
    open.voice.events.onVoiceTurn("open");
    open.voice.events.onVoiceWords(ANSWER, true);
    await open.sound("voice", HEARD_LAG_MS + 500);
    await open.run(VOICE_OPEN_MS + 500);
    open.voice.events.onVoiceTurn("cut");
    await open.ask("Thank you");
    expect(heardOf(open)).toEqual([undefined, undefined]);
  });

  it("is the end of a long part, within the limit of the message", async () => {
    const told = Array.from({ length: 200 }, (_, i) => `word${i}`).join(" ");
    const d = await answered(told);
    await cut(d, [told], { last: HEARD_LAG_MS + 500 });
    await d.ask("Stop, that is enough");
    const heard = d.sent[1].heard!;
    expect(heard.length).toBeLessThanOrEqual(MAX_HEARD_CHARS);
    expect(heard.length).toBeGreaterThan(MAX_HEARD_CHARS / 2);
    expect(told).toEndWith(heard);
  });
});

// Google does not always end the voice's quick word. A text that it gets then
// is lost or comes out as nonsense.
describe("a turn of the voice that does not end", () => {
  async function openTurn(opts?: Parameters<typeof desk>[0]) {
    const d = desk(opts);
    await d.start();
    const id = await d.ask("What is left");
    d.voice.events.onVoiceTurn("open");
    d.voice.events.onVoiceWords("One second", false);
    await d.sound("voice", 600);
    return { d, id, old: d.voice };
  }
  const answer = (d: ReturnType<typeof desk>, id: string) => {
    d.entry(user({ clientMessageId: id }));
    d.agent(true);
    d.entry(text("Milk."));
    d.agent(false);
  };

  it("holds the answer until it ends", async () => {
    const { d, id, old } = await openTurn();
    answer(d, id);
    await d.run(VOICE_OPEN_MS - 300);
    expect(d.said()).toEqual([]);
    old.events.onVoiceWords("One second", true);
    old.events.onVoiceTurn("closed");
    await d.run(500);
    expect(old.said).toEqual(["Milk."]);
    expect(d.connects).toHaveLength(1);
  });

  it("is left behind for a new session, which tells the answer; with nothing to tell it stays", async () => {
    const { d, id, old } = await openTurn();
    await d.run(VOICE_OPEN_MS + 3_000);
    expect(d.connects).toHaveLength(1);
    answer(d, id);
    await d.run(SAID_MS);
    expect(d.connects).toHaveLength(2);
    expect(old.said).toEqual([]);
    expect(old.ended).toBe(1);
    expect(d.voice.said).toEqual(["Milk."]);
  });

  it("is not left while the member speaks", async () => {
    const { d, id, old } = await openTurn({ holdLater: true });
    answer(d, id);
    await d.run(VOICE_OPEN_MS + 500);
    old.events.onSound("member");
    old.events.onHearing("And");
    await d.connects[1].open();
    await d.run(800, () => old.events.onSound("member"));
    expect([old.ended, d.connects[1].voice.activated]).toEqual([0, 0]);
    old.events.onWords("And the cheese");
    await d.run(SENT_MS + 500);
    expect(d.texts().at(-1)).toBe("And the cheese");
    expect([old.ended, d.connects[1].voice.activated]).toEqual([1, 1]);
  });

  it("gets the answer after all when the new session does not open", async () => {
    const { d, id, old } = await openTurn({ holdLater: true });
    answer(d, id);
    await d.run(VOICE_OPEN_MS + SAID_MS);
    expect(d.connects).toHaveLength(2);
    expect(old.said).toEqual([]);
    await d.connects[1].fail(new Error("no"));
    await d.run(1_000);
    expect(old.said).toEqual(["Milk."]);
    expect(d.call.view.phase).toBe("live");
  });
});

// The voice alone knows nothing. It may say that it heard, and no more.
describe("a quick word that goes on", () => {
  const says = async (d: ReturnType<typeof desk>, words: string, ms = 500) => {
    d.voice.events.onVoiceTurn("open");
    d.voice.events.onVoiceWords(words, false);
    await d.sound("voice", ms);
  };

  it.each([
    ["is long", "w".repeat(QUICK_WORD_CHARS + 1), 300],
    [
      "is long in a script with no spaces",
      "冷".repeat(QUICK_WORD_CHARS_CJK + 1),
      300,
    ],
    ["sounds long", "Hmm", QUICK_WORD_SOUND_MS + 300],
  ])(
    "is not heard any more when it %s, and a new session follows",
    async (_what, words, ms) => {
      const d = desk({ holdLater: true });
      await d.start();
      // An answer from before these words does not excuse it.
      await d.exchange("Who are you", "I am your agent.");
      await d.ask("What is left");
      const old = d.voice;
      await says(d, words, ms);
      expect(old.silent).toBe(true);
      await d.run(VOICE_OPEN_MS + 1_000);
      expect(d.connects).toHaveLength(2);
      await d.connects[1].open();
      await d.run(3_000);
      expect(d.voice).toBe(d.connects[1].voice);
      expect(d.voice.silent).toBe(false);
      // The new one can do it too, and is left also when its turn ends.
      await d.ask("And the cheese");
      await says(d, words, ms);
      expect(d.voice.silent).toBe(true);
      d.voice.events.onVoiceTurn("closed");
      expect(d.voice.silent).toBe(false);
      await d.run(500);
      expect(d.connects).toHaveLength(3);
    },
  );

  it("is left alone when it is short, and so is an answer of any length", async () => {
    const d = desk();
    await d.start();
    const id = await d.ask("What is left");
    await says(d, "w".repeat(QUICK_WORD_CHARS));
    d.voice.events.onVoiceWords("w".repeat(QUICK_WORD_CHARS), true);
    d.voice.events.onVoiceTurn("closed");
    await d.turn(user({ clientMessageId: id }), text("Milk and more."));
    expect(d.said()).toEqual(["Milk and more."]);
    await says(d, "milk ".repeat(QUICK_WORD_CHARS), 2 * QUICK_WORD_SOUND_MS);
    expect(d.voice.silent).toBe(false);
    expect(d.connects).toHaveLength(1);
  });

  // Its own sound in the mic, or a "yes, yes" that does not stop it.
  it.each([
    ["the voice's own words", "milk and eggs"],
    ["the member", "Yes, yes"],
  ])("is not an answer that goes on over words of %s", async (_who, over) => {
    const d = desk();
    await d.start();
    const id = await d.ask("What is left");
    const answer = `Milk and eggs ${"and juice ".repeat(QUICK_WORD_CHARS)}`;
    await d.turn(user({ clientMessageId: id }), text(answer));
    expect(d.said()).toEqual([answer.trim()]);
    await says(d, "Milk and eggs");
    d.voice.events.onSound("voice");
    await d.speak(over, 300);
    d.voice.events.onVoiceWords(answer, false);
    await d.sound("voice", 500);
    expect(d.voice.silent).toBe(false);
    expect(d.connects).toHaveLength(1);
  });
});

// The voice says "Let me see." by itself after the member's words. The message
// carries it, so that the chat matches what they heard.
describe("the quick word that a message carries", () => {
  const saidOf = (d: ReturnType<typeof desk>) => d.sent.map((m) => m.said);

  it("is the one after its words, also when the voice began just before they were written", async () => {
    const d = desk();
    await d.start();
    await d.speak("What is left");
    d.quickWord("Let me see.");
    await d.run(SENT_MS);
    await d.ask("And the cheese");

    const { events } = d.voice;
    events.onSound("member");
    events.onHearing("");
    await d.sound("member", 800);
    events.onVoiceTurn("open");
    events.onVoiceWords("Okay", false);
    events.onHearing("Then buy");
    events.onWords("Then buy some");
    events.onVoiceWords("Okay.", true);
    events.onVoiceTurn("closed");
    await d.run(SENT_MS);
    expect(saidOf(d)).toEqual(["Let me see.", undefined, "Okay."]);
  });

  it("is both quick words when a pause cut the sentence in two", async () => {
    const d = desk();
    await d.start();
    await d.speak("Look in the fridge");
    d.quickWord("One second.");
    await d.run(MEMBER_QUIET_MS - 400);
    await d.speak("and in the cellar");
    d.quickWord("Got it.");
    await d.run(SENT_MS);
    expect(d.sent.map((m) => [m.text, m.said])).toEqual([
      ["Look in the fridge and in the cellar", "One second. Got it."],
    ]);
  });

  // The words of an answer can still come after the member's own.
  it.each([
    ["is still being written", false],
    ["has a written part that ended", true],
  ])(
    "is not the end of an answer that the member cut while it %s",
    async (_, done) => {
      const d = desk();
      await d.start();
      const id = await d.ask("What is left");
      const answer = "You have milk and two eggs";
      await d.turn(user({ clientMessageId: id }), text(answer));
      const { events } = d.voice;
      events.onVoiceTurn("open");
      events.onVoiceWords("You have milk", done);
      await d.sound("voice", 1_000);
      events.onSound("member");
      events.onHearing("");
      events.onVoiceTurn("cut");
      events.onWords("Wait, no cheese");
      events.onVoiceWords(done ? "and two eggs" : answer, true);
      events.onVoiceTurn("closed");
      d.quickWord("Okay.");
      await d.run(SENT_MS);
      expect(d.sent.slice(1).map((m) => [m.text, m.said])).toEqual([
        ["Wait, no cheese", "Okay."],
      ]);
    },
  );

  it("does not go with the next words when it was about an echo or came after its message went", async () => {
    const echo = desk();
    await echo.start();
    await echo.exchange("What is left", "There is milk in the fridge door");
    const { events } = echo.voice;
    events.onVoiceTurn("open");
    events.onVoiceWords("It is milk in the fridge door", false);
    await echo.sound("voice", 500);
    events.onSound("voice");
    await echo.speak("milk in the fridge door", 300);
    events.onVoiceTurn("closed");
    echo.quickWord("Sure.");
    await echo.run(SENT_MS);
    // Enabling: it was an echo.
    expect(echo.texts()).toEqual(["What is left"]);
    await echo.ask("Thank you");
    expect(saidOf(echo)).toEqual([undefined, undefined]);

    const late = desk();
    await late.start();
    await late.ask("What is left");
    late.quickWord("One second.");
    await late.run(500);
    await late.ask("And the cheese");
    // It began before the next words, and its end is written after them.
    const { events: more } = late.voice;
    more.onVoiceTurn("open");
    more.onVoiceWords("Let me", false);
    await late.run(300);
    more.onSound("member");
    more.onHearing("");
    more.onVoiceTurn("cut");
    more.onVoiceWords("Let me check that.", true);
    more.onVoiceTurn("closed");
    more.onWords("And two eggs");
    await late.run(SENT_MS + QUICK_WORD_END_MS);
    expect(late.sent.map((m) => [m.text, m.said])).toEqual([
      ["What is left", undefined],
      ["And the cheese", undefined],
      ["And two eggs", undefined],
    ]);
  });

  it("holds the words back only while its own text has no end, and not for long", async () => {
    // How long after the member's words the message goes.
    const delay = async (
      written: string | null,
      later?: (d: ReturnType<typeof desk>) => void,
    ) => {
      const d = desk();
      await d.start();
      await d.speak("What is left");
      const from = d.now();
      if (written !== null) {
        d.voice.events.onVoiceTurn("open");
        d.voice.events.onVoiceWords(written, false);
      }
      if (later) {
        await d.run(SENT_MS);
        expect(d.sent).toEqual([]);
        later(d);
      }
      await d.run(3_000);
      expect(d.sent).toHaveLength(1);
      return { ms: d.sent[0].at - from, said: d.sent[0].said };
    };
    const { ms } = await delay(null);
    for (const said of ["Let me see.", "让我看看。", "Shall I?"])
      expect(await delay(said)).toEqual({ ms, said });
    const open = await delay("Let me take a look");
    expect(open.said).toBe("Let me take a look");
    expect(open.ms).toBeGreaterThan(ms);
    expect(open.ms).toBeLessThanOrEqual(
      Math.max(ms, WORDS_SETTLE_MS) + QUICK_WORD_END_MS,
    );
    for (const [whole, done] of [
      ["Let me take a look at that.", false],
      ["Let me take a look at that", true],
    ] as const)
      expect(
        await delay("Let me take a look", (d) =>
          d.voice.events.onVoiceWords(whole, done),
        ),
      ).toEqual({ ms: SENT_MS + TICK_MS, said: whole });
  });

  it.each([
    ["Let me see.<start_of_turn>speaker 0: Look", "Let me see."],
    ["Let me see.\n- See.", "Let me see."],
    ["  Okay. ", "Okay."],
    ["<noise>", undefined],
    ["...", undefined],
    ["- ", undefined],
  ])("is only words that the voice said: %j", async (written, said) => {
    const d = desk();
    await d.start();
    await d.speak("What is left");
    d.quickWord(written);
    await d.run(SENT_MS + QUICK_WORD_END_MS);
    expect(d.sent).toHaveLength(1);
    expect(d.sent[0].said).toBe(said);
  });

  it("is cut between words where the voice was made silent, and is never too long for the message", async () => {
    const d = desk({ holdLater: true });
    await d.start();
    await d.speak("What is left");
    const long = `Let me take a look ${"at everything ".repeat(10)}`.trim();
    d.quickWord(long);
    await d.run(SENT_MS + QUICK_WORD_END_MS);
    const kept = d.sent[0].said!.replace(/\.\.\.$/, "");
    expect(d.sent[0].said!.length).toBeLessThanOrEqual(QUICK_WORD_CHARS);
    expect(kept.length).toBeGreaterThan(QUICK_WORD_CHARS / 2);
    expect(long).toStartWith(`${kept} `);

    const short = "Let me look at that for you now.";
    for (let i = 0; i < 10; i++) {
      await d.speak(`part${i}`, 300);
      d.quickWord(short);
      await d.run(300);
    }
    await d.run(SENT_MS + QUICK_WORD_END_MS);
    expect(d.sent).toHaveLength(2);
    // Enabling: they do not fit.
    expect(10 * short.length).toBeGreaterThan(MAX_CALL_SAID_CHARS);
    expect(d.sent[1].said!.length).toBeLessThanOrEqual(MAX_CALL_SAID_CHARS);
    expect(d.sent[1].said).toStartWith(`${short} ${short}`);
  });
});

// A cut does not go through a word that recording mode hides, so it can move
// past the limit of the message.
it("sends the member's words without a quick word that is too long for the message", async () => {
  const hides: Redactor = (words) => words;
  hides.spans = (words) => [
    { from: 0, to: words.length - 1, standIn: "hidden" },
  ];
  setShownRedactor(hides);
  try {
    const d = desk();
    await d.start();
    for (let i = 0; i < 10; i++) {
      await d.speak(`part${i}`, 300);
      d.quickWord("Let me look at that for you now.");
      await d.run(300);
    }
    await d.run(SENT_MS + QUICK_WORD_END_MS);
    expect(d.sent).toHaveLength(1);
    expect(d.sent[0].text).toEndWith("part9");
    expect(d.sent[0].said).toBeUndefined();
  } finally {
    setShownRedactor(null);
  }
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
    await d.voiceTells("It is sorting the list");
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
    await d.voiceTells("One second");
    await d.run(UPDATE_AFTER_MS - 5_000);
    expect(d.said()).toEqual([]);
    await d.run(6_000);
    expect(d.said()).toEqual(["I am sorting it."]);

    d.entry(tool());
    d.entry(text(NO_UPDATE));
    await d.run(UPDATE_AFTER_MS + 2_000);
    d.agent(false);
    await d.run(SAID_MS);
    expect(d.said()).toHaveLength(1);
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

    d.agent(true);
    d.entry(tool());
    d.entry(result());
    await d.run(500);
    d.agent(false, true);
    await d.run(SAID_MS);
    expect(d.said()).toEqual([lineOf("prompt"), lineOf("prompt")]);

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
    // The member hears the old one until the switch, and it still works.
    expect([old.ended, fresh.activated]).toEqual([0, 0]);
    old.events.onVoiceWords("Anything else", false);
    old.events.onSound("voice");
    await d.connects[1].open();
    await d.run(500, () => old.events.onSound("voice"));
    expect([old.ended, fresh.activated]).toEqual([0, 0]);
    old.events.onVoiceWords("Anything else", true);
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
    expect(fresh.said).toEqual(["Answer next."]);
    await d.run(3_000);
    expect(d.connects).toHaveLength(2);
  });

  // Each turn of either side costs the whole session again.
  it("comes also when only one side talks: words with no answer yet, or answers to typed messages", async () => {
    const words = desk();
    await words.start();
    words.agent(true);
    for (let i = 0; i < EXCHANGES_PER_SESSION; i++)
      await words.ask(`Also ${NUMBERS[i]}`);
    await words.run(3_000);
    expect(words.connects).toHaveLength(2);

    const answers = desk();
    await answers.start();
    for (let i = 0; i < EXCHANGES_PER_SESSION; i++) {
      answers.call.typed(`typed${i}`);
      await answers.turn(
        user({ clientMessageId: `typed${i}` }),
        text(`Answer ${NUMBERS[i]}.`),
      );
      await answers.voiceTells(`Answer ${NUMBERS[i]}.`);
    }
    await answers.run(3_000);
    expect(answers.connects).toHaveLength(2);
  });

  // On a slow connection. What was given to the old session is lost with it.
  it("waits for a voice that is slow to begin the answer it was given", async () => {
    const d = desk({ holdLater: true });
    await d.start();
    const [old] = d.connects;
    const id = await d.ask("What is left");
    old.voice.events.onReplace();
    await d.turn(user({ clientMessageId: id }), text("Milk."));
    expect(old.voice.said).toEqual(["Milk."]);
    await d.connects[1].open();
    await d.run(3_000);
    expect(old.voice.ended).toBe(0);
    await d.voiceTells("Milk.");
    await d.run(3_000);
    expect([old.voice.ended, d.connects[1].voice.activated]).toEqual([1, 1]);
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
    await d.run(SENT_MS + 1_000);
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
    expect(old.voice.said).toEqual(["The build is done."]);
    await d.voiceTells("The build is done.");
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
      await d.run(ms, () => voice.events.onSound("member"));
    };
    await noise(NO_WORDS_MS - 1_000);
    expect(d.connects).toHaveLength(1);
    await noise(1_500);
    await d.run(2_000);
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
    const { voice } = d;
    voice.events.onVoiceTurn("open");
    await d.run(2 * NO_WORDS_MS, () => {
      voice.events.onSound("voice");
      voice.events.onSound("member");
    });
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
  old.events.onSound("member");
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
    d.answers.push(refuse);
    await d.speak("Buy milk");
    d.quickWord("Got it.");
    await d.run(SENT_MS + RESEND_AFTER_MS + 500);
    expect(d.texts()).toEqual(["Buy milk", "Buy milk"]);
    expect(d.sent.map((m) => m.said)).toEqual(["Got it.", "Got it."]);
    expect(d.sent[1].id).toBe(d.sent[0].id);
    await d.run(SAID_MS + 3_000);
    expect([d.sent.length, d.drafts, d.said()]).toEqual([2, [], []]);
  });

  it("goes into the draft after the second refusal, and the voice says so", async () => {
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
      voice.events.onSound("member");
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

  it("does not send the voice's own words that the mic was hearing", async () => {
    const d = desk();
    await d.start();
    await d.exchange("What is left", "There is milk and there are two eggs");
    const before = d.texts();
    d.voice.events.onVoiceWords("There is milk and there are", false);
    await d.sound("voice", 500);
    d.voice.events.onSound("member");
    d.voice.events.onHearing("milk and there are");
    d.call.hangUp();
    await microtasks();
    expect(d.texts()).toEqual(before);
  });

  it("closes a new session that waited for its moment, too", async () => {
    const d = desk({ holdLater: true });
    await d.start();
    d.connects[0].voice.events.onReplace();
    d.connects[0].voice.events.onSound("voice");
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
    await d.voiceTells("Are you there");
    await d.run(SILENCE_ENDS_MS - 1_000);
    expect(d.call.view.phase).toBe("live");
    const { voice } = d;
    await d.run(2_000);
    expect(d.call.view).toMatchObject({
      phase: "ended",
      end: { kind: "silence" },
    });
    expect(voice.ended).toBe(1);
  });

  // A fan would hold the call, and its price, open for hours.
  it("is not held off by a noise with no words", async () => {
    const d = desk();
    await d.start();
    for (let t = 0; t < SILENCE_ENDS_MS + 30_000; t += 1_000) {
      if (d.call.view.phase === "ended") break;
      await d.sound("member", 1_000);
    }
    expect(d.call.view).toMatchObject({
      phase: "ended",
      end: { kind: "silence" },
    });
  });
});

it("the bar says who does what", async () => {
  const d = desk();
  await d.start();
  expect(d.call.view).toMatchObject({ activity: "listening", working: false });
  d.agent(true);
  expect(d.call.view).toMatchObject({ activity: "working", working: true });
  await d.sound("voice", 500);
  expect(d.call.view).toMatchObject({ activity: "speaking", working: true });
  await d.run(VOICE_QUIET_MS + 300);
  expect(d.call.view.activity).toBe("working");
  d.agent(false);
  await d.run(500);
  expect(d.call.view).toMatchObject({ activity: "listening", working: false });
});
