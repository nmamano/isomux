// The fixture of the VoiceCall tests: a fake session, a fake speaker, a fake
// office and a clock that moves only in run(), one tick at a time, so a time
// limit is exact.

import { expect } from "bun:test";
import type { LogEntry, LogEntryMetadata } from "../../shared/types.ts";
import type { MicSound } from "../voice-call/mic-meter.ts";
import type { LogPart } from "../../shared/i18n/log-message.ts";
import type {
  CallEvent,
  CallEventName,
  CallReason,
} from "../../shared/voice.ts";
import {
  MEMBER_DONE_MS,
  MEMBER_QUIET_MS,
  TICK_MS,
  TURN_SETTLE_MS,
  VoiceCall,
  WORDS_SETTLE_MS,
  type CallView,
  type OfficeLine,
  type Reading,
  type ReadingEvents,
  type VoiceSession,
  type VoiceSessionEvents,
} from "../voice-call/call.ts";
import { TONE_MS } from "../voice-call/wait-tone.ts";

export const CODE = "`only code`";
export const lineOf = (kind: OfficeLine) => `<line ${kind}>`;
// Long enough that words the member said have gone to the agent.
export const SENT_MS = Math.max(MEMBER_QUIET_MS, WORDS_SETTLE_MS) + 300;
// Long enough that an answer that ended a turn is read.
export const SAID_MS = TURN_SETTLE_MS + MEMBER_DONE_MS + 300;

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

// The call asks the page for its sound and microphone back.
interface Wake {
  awayMs: number;
  answer(how: CallReason<"woke">): Promise<void>;
  fail(error: unknown): Promise<void>;
}

export type Entry = Pick<LogEntry, "kind" | "content"> & {
  metadata?: LogEntryMetadata;
  message?: LogEntry["message"];
};
export const text = (content: string): Entry => ({ kind: "text", content });
export const tool = (): Entry => ({ kind: "tool_call", content: "Bash" });
export const result = (): Entry => ({ kind: "tool_result", content: "ok" });
export const error = (): Entry => ({ kind: "error", content: "boom" });
export const user = (metadata?: LogEntryMetadata): Entry => ({
  kind: "user_message",
  content: "words",
  metadata,
});
export const system = (key: string): Entry => ({
  kind: "system",
  content: "line",
  message: [{ key } as LogPart],
});

export async function microtasks() {
  for (let i = 0; i < 12; i++) await Promise.resolve();
}

// hold: how many of the first connects wait for open() or fail(). Later ones
// open at once, unless holdLater. holdWakes: each wake waits for answer() or
// fail(); without it the page is ready at once.
export function desk(
  opts: { hold?: number; holdLater?: boolean; holdWakes?: boolean } = {},
) {
  let now = 5_000_000;
  // How far the time of day is ahead of that clock.
  let ahead = 0;
  // How often the call turned the microphone off.
  let micStops = 0;
  const wakes: Wake[] = [];
  let ids = 0;
  let entries = 0;
  const connects: Connect[] = [];
  const readings: FakeReading[] = [];
  // When the tone came.
  const tones: number[] = [];
  // When the newest one is over.
  let toneEnds = -Infinity;
  const sent: { text: string; id: string; at: number; heard?: string }[] = [];
  const drafts: string[] = [];
  // What goes to the server log.
  const noted: CallEvent[] = [];
  // What the office answers each send, in order; then it takes every one.
  const answers: (() => Promise<void>)[] = [];
  let shown: CallView | null = null;

  const call = new VoiceCall({
    now: () => now,
    wall: () => now + ahead,
    wake: (awayMs) => {
      const { promise, resolve, reject } =
        Promise.withResolvers<CallReason<"woke">>();
      wakes.push({
        awayMs,
        answer: async (how) => {
          resolve(how);
          await microtasks();
        },
        fail: async (why) => {
          reject(why);
          await microtasks();
        },
      });
      if (!opts.holdWakes) resolve("ready");
      return promise;
    },
    stopMic: () => void micStops++,
    micLive: () => true,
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
    tone: () => {
      tones.push(now);
      toneEnds = now + TONE_MS;
    },
    hush: () => {
      toneEnds = Math.min(toneEnds, now);
    },
    draft: (words) => void drafts.push(words),
    // As spokenText (ui/spoken-text.ts): code goes, the words stay, and a blank
    // line at the start is read as a stop.
    speakable: (words) => {
      const left = words.replaceAll(CODE, "");
      return /[\p{L}\p{N}]/u.test(left)
        ? left.replace(/^\n{2,}/, ". ").trim()
        : "";
    },
    line: lineOf,
    note: (event) => void noted.push(event),
    onChange: () => {
      shown = structuredClone(call.view);
    },
  });

  // The bar shows only what onChange told it.
  const checkShown = () => {
    if (shown) expect(shown).toEqual(call.view);
    // Never over a text that is read out.
    const last = readings.at(-1);
    if (last && !last.stopped && !last.over)
      expect(toneEnds).toBeLessThanOrEqual(now);
  };

  const d = {
    call,
    connects,
    wakes,
    micStops: () => micStops,
    readings,
    tones,
    toneSounds: () => now < toneEnds,
    // The tone as a loud room gives it back to the microphone: until `after`
    // from its end.
    toneInMic: (after: number) => now < toneEnds + after,
    sent,
    drafts,
    noted,
    // The notes with one of these names, as "name" or "name reason".
    notes: (...names: CallEventName[]) =>
      noted
        .filter(({ name }) => names.includes(name))
        .map((e) => ("reason" in e ? `${e.name} ${e.reason}` : e.name)),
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
    // Behind the lock of a phone the page's timers run once a second, in either
    // order, and a poll brings the sound of the last 650 ms. Google's events
    // come at once: mic() can give them. It tells what the microphone hears.
    async locked(
      ms: number,
      mic: (at: number) => MicSound,
      first: "poll" | "tick" = "poll",
    ) {
      let slices: { at: number; sample: MicSound }[] = [];
      for (let t = 50; t <= ms; t += 50) {
        now += 50;
        slices.push({ at: now, sample: mic(now) });
        await microtasks();
        if (t % 1_000 !== 0) continue;
        if (first === "tick") call.tick();
        for (const { at, sample } of slices.slice(-13)) {
          d.voice.events.onLoud(sample, at);
          if (sample.sound) d.voice.events.onSound(at);
        }
        slices = [];
        if (first === "poll") call.tick();
        await microtasks();
        checkShown();
      }
    },
    // The phone sleeps: only the time of day goes on, and no code runs.
    sleep(ms: number) {
      ahead += ms;
    },
    // The page goes out of sight. pauses: on an iPhone.
    hide(pauses = true) {
      call.pageHidden(pauses);
      checkShown();
    },
    async show() {
      call.pageShown();
      await microtasks();
      checkShown();
    },
    // The press on Continue.
    async press() {
      call.resume();
      await microtasks();
      checkShown();
    },
    // Sound in the member's mic, with no words. Each session that is live by
    // then hears it.
    sound(ms: number, each?: () => void) {
      return d.run(ms, () => {
        d.voice.events.onSound(now);
        each?.();
      });
    },
    // The member begins to speak: sound, and no words yet.
    begins() {
      const { events } = d.voice;
      events.onSound(now);
      events.onHearing("");
    },
    // One turn of the member's voice. Its words come at its end.
    async speak(words: string, ms = 800) {
      const { voice } = d;
      d.begins();
      await d.run(ms, () => voice.events.onSound(now));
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
    // The same, when something is given to read.
    async tellsAny() {
      const last = readings.at(-1);
      if (last && !last.stopped && !last.over) await d.tells();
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
