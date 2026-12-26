// A call with an agent (task d49f6630), with no DOM and no provider: what goes
// to the agent, what is read out and when, and when the live session is
// replaced or the call ends. ui/voice-call/google-live.ts listens to the
// member, ui/voice-call/speaker.ts reads out, and ui/voice-call/active-call.ts
// connects them to the page and the office.
// Time comes from deps.now() and tick(), so tests drive it.

import { isNoUpdateReply } from "../../shared/no-update.ts";
import type { LogEntry } from "../../shared/types.ts";
import {
  MAX_CALL_HEARD_CHARS,
  MAX_SPEAK_WEIGHT,
  speechWeight,
} from "../../shared/voice.ts";
import type { MicProblem } from "../mic-permission.ts";
import type { VoiceFailureKind } from "../voice-errors.ts";
import { repeatsVoice, wordsOf } from "./echo.ts";

// How often the page calls tick().
export const TICK_MS = 100;
// The member is quiet this long before their words go to the agent, so a
// sentence that a pause cut in two goes as one message.
export const MEMBER_QUIET_MS = 1000;
// And this long after the last written words.
export const WORDS_SETTLE_MS = 600;
// Nothing sounds, not even the tone, until the member has been quiet this long:
// people pause for 1 to 2 s inside a paragraph.
export const MEMBER_DONE_MS = 2_200;
// The quiet between two readings.
export const VOICE_QUIET_MS = 700;
// Sound this long with no written words is noise, not the member.
export const NOISE_AFTER_MS = 4_000;
// Sound this long with no written words: the session is replaced, once.
export const NO_WORDS_MS = 8_000;
// During a turn, a text after the first one is said only after this much
// silence.
export const UPDATE_AFTER_MS = 20_000;
// No speech from either side and no work by the agent: the call ends.
export const SILENCE_ENDS_MS = 120_000;
// Google bills the whole session again on each turn.
export const EXCHANGES_PER_SESSION = 4;
// A refused message is sent again once, after this.
export const RESEND_AFTER_MS = 1_000;
// The most that is read of one answer. Then a line says that the rest is in the
// chat.
export const MAX_SPOKEN_CHARS = 2_000;
// A turn's end counts after this, when its last entries are in.
export const TURN_SETTLE_MS = 300;
// An answer that comes after the member's newest words went, and is not the
// answer to them, waits this long for that one, so that both are told as one.
export const JOIN_WAIT_MS = 6_000;
export const MAX_HEARD_CHARS = MAX_CALL_HEARD_CHARS;

// Why a call ended.
export type CallEnd =
  | { kind: "hungUp" }
  | { kind: "silence" }
  | { kind: "connection" }
  // The call did not start.
  | { kind: "voice"; failure: VoiceFailureKind }
  | { kind: "mic"; problem: MicProblem };

// What VoiceDeps.connect rejects with, when it knows why.
export class CallStartError extends Error {
  constructor(readonly end: CallEnd) {
    super(`call did not start: ${end.kind}`);
    this.name = "CallStartError";
  }
}

export interface CallView {
  // live: "Talk now" was shown. reconnecting: after that, the member is not
  // heard until the connection is back or a new session takes over.
  phase: "connecting" | "live" | "reconnecting" | "ended";
  // When the call was first live, on the clock of deps.now(). A reconnect does
  // not change it.
  liveAt: number | null;
  // What the bar says while live. prompt: the agent waits for an OK on the
  // screen. noWords: sound goes in and no words come back, also from a second
  // session.
  activity: "listening" | "working" | "speaking" | "prompt" | "noWords";
  // The agent works now, so Stop has something to stop.
  working: boolean;
  muted: boolean;
  // What reads: the member's voice at the provider, the browser's own in its
  // place, or nothing, because neither makes a sound.
  voice: "own" | "browser" | "none";
  end: CallEnd | null;
}

// One session with the provider, which only listens.
export interface VoiceSession {
  // The member is heard from here on.
  activate(): void;
  setMuted(muted: boolean): void;
  end(): void;
}

export interface VoiceSessionEvents {
  // Sound above the noise, from the member's mic.
  onSound(): void;
  // The member's words so far, while their turn goes on. "" when it begins
  // before any word is written.
  onHearing(text: string): void;
  // A whole turn of the member.
  onWords(text: string): void;
  // The connection is broken and can come back, or is back.
  onLink(up: boolean): void;
  // The provider asks for a new connection.
  onReplace(): void;
  // The connection ended for good.
  onLost(): void;
}

// One text that is read out, word for word.
export interface Reading {
  // Sound comes out now.
  sounding(): boolean;
  // About how many characters of the text have sounded. Rather too few than
  // too many; 0 until the first sound.
  position(): number;
  pause(): void;
  // Goes on where it stopped.
  resume(): void;
  // For good, with no onEnd.
  stop(): void;
}

export interface ReadingEvents {
  // The browser's own voice reads this one, in place of the provider's.
  onBrowserVoice(): void;
  // Once, and always within a limited time unless it is paused. whole: false
  // when it broke off, or made no sound at all.
  onEnd(whole: boolean): void;
}

// A line that is not the agent's, in the member's language. failed: a turn
// ended with an error, a limit or no text. onScreen: the answer has nothing to
// read out (only code). prompt: the agent needs an OK on the screen. notSent:
// the words did not reach the agent and are in the draft. rest: the answer goes
// on in the chat.
export type OfficeLine = "failed" | "onScreen" | "prompt" | "notSent" | "rest";

export interface CallDeps {
  now(): number;
  newId(): string;
  // Resolves when the session is ready to take sound.
  connect(events: VoiceSessionEvents): Promise<VoiceSession>;
  // The member's words to the agent, marked as spoken. Rejects when the office
  // did not take them; a second call with the same id is safe. heard: an answer
  // was cut or not read, because the member spoke, and these are about the last
  // words of the agent that they heard ("": almost nothing on this call).
  send(text: string, clientMessageId: string, heard?: string): Promise<void>;
  read(text: string, events: ReadingEvents): Reading;
  // The short sign that the member was heard.
  tone(): void;
  // Puts words that could not be sent into the agent's draft.
  draft(text: string): void;
  // An answer as it is read out: no code, no markdown, recording mode's
  // stand-ins. "" when nothing is left to say.
  speakable(text: string): string;
  line(kind: OfficeLine): string;
  // After each change of `view`.
  onChange(): void;
}

// A turn that began and then gave no words and no sound for this long is over.
const WORDS_LATE_MS = 3_000;
// A failed replacement is tried again after this.
const REPLACE_RETRY_MS = 30_000;
// A transcript is an echo only when it began while the voice sounded; a
// longer one also when it began this soon after.
const ECHO_TAIL_MS = 300;
const ECHO_TAIL_WORDS = 3;
// An echo is compared with what sounded in the member's turn, and with this
// many characters around it: a "yes" or "stop" can stand elsewhere in an answer.
const ECHO_BEFORE_CHARS = 80;
const ECHO_AFTER_CHARS = 40;

// What the agent's current turn holds so far.
interface Turn {
  // It ran before the call, so who started it is not known.
  before: boolean;
  mine: boolean;
  others: boolean;
  // The messages of this page that it holds.
  ids: string[];
  // The first text after the member's words, which is read at once. ready: it is
  // there, and not read yet.
  first: "wanted" | "ready" | null;
  // It ran a tool.
  tools: boolean;
  // The text entries after the last tool step.
  texts: { id: string; text: string }[];
  // The newest text, also from before a tool step.
  newest: { id: string; text: string } | null;
  // The ids of the texts that were read while it ran.
  said: Set<string>;
  noUpdate: boolean;
  // A command of the engine: an end with no text is no failure.
  engineCommand: boolean;
  // The agent ended the call in it (agents.endCall), and has read no words of
  // the member since.
  ends: boolean;
  error: boolean;
  interrupted: boolean;
  // When the turn went quiet; null while it runs or waits for an answer.
  endedAt: number | null;
  // It is over, and its texts are not told.
  silent: boolean;
}

function newTurn(before = false): Turn {
  return {
    before,
    mine: false,
    others: false,
    ids: [],
    first: null,
    tools: false,
    texts: [],
    newest: null,
    said: new Set(),
    noUpdate: false,
    engineCommand: false,
    ends: false,
    error: false,
    interrupted: false,
    endedAt: null,
    silent: false,
  };
}

interface Outgoing {
  id: string;
  text: string;
  heard?: string;
  // The answers that it makes old: they are not read when the office takes it.
  skipped: Answer[];
  tried: boolean;
  // Set after a failure: when to try again.
  retryAt: number | null;
}

// What waits to be read in the place of a turn's end. line: of the office.
interface Answer {
  text: string;
  line: boolean;
}

// Texts of a turn that still runs, to read out now.
interface Update {
  turn: Turn;
  ids: string[];
  first: boolean;
}

// A text that is read out now.
interface Telling {
  text: string;
  // Of the office, not the agent's words.
  line: boolean;
  // Read while its turn ran.
  update: Update | null;
  reading: Reading | null;
  // A turn of the member began, and is not judged yet.
  paused: boolean;
  // A turn in it was its own echo: the next ones do not pause it.
  echoed: boolean;
}

// A place in a text that was read out.
interface Place {
  text: string;
  at: number;
}

// One voice session of the call.
interface Line {
  // Null while it opens.
  session: VoiceSession | null;
  // Turns of the member.
  exchanges: number;
  // The provider asked for a new connection, or no words come back.
  replace: boolean;
  lost: boolean;
  // Its connection is broken and can come back.
  linkDown: boolean;
}

function isSystemEntry(entry: LogEntry, keys: RegExp): boolean {
  return (
    entry.kind === "system" &&
    (entry.message ?? []).some(
      (part) => typeof part === "object" && keys.test(part.key),
    )
  );
}

const CJK =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

// Not from or to the middle of a word. A script with no spaces is cut anywhere.
function endAtWord(text: string, end: number): string {
  const part = text.slice(0, end);
  return end >= text.length || CJK.test(text)
    ? part.trim()
    : part.replace(/\S{0,30}$/, "").trim();
}

const INTERRUPTED = /^systemEntries\.interrupted/;
const CALL_ENDING = /^systemEntries\.callEnding$/;
// Before the turn in which the agent writes the note for its next session.
const HANDOFF_NOTE = /^systemEntries\.(autoHandoff|settingHandoff)\.writing/;
// A member typed /handoff while the agent works: the note's turn comes after
// this one, with no line of its own.
const HANDOFF_WAITS = /^commands\.handoff\.waiting$/;
const HANDOFF_CANCELED = /^systemEntries\.handoff\.canceled$/;

export class VoiceCall {
  view: CallView = {
    phase: "connecting",
    liveAt: null,
    activity: "listening",
    working: false,
    muted: false,
    voice: "own",
    end: null,
  };

  // The session that the member talks to, and the one that takes its place.
  private active: Line | null = null;
  private opening: Line | null = null;
  private replaceNotBefore = -Infinity;

  // The member's side. soundSince: the start of the sound that goes on now,
  // or of the wait for words in it.
  private soundSince = -Infinity;
  private soundAt = -Infinity;
  private turnBegan: number | null = null;
  private hearing = "";
  private heardAt = -Infinity;
  private wordsAt = -Infinity;
  private words: string[] = [];
  private noWordsReplaced = false;
  private noWords = false;

  // When the member last spoke, or may have.
  private spokeAt = -Infinity;
  // Where the reading was when the member's turn began.
  private turnPlace: Place | null = null;

  // What is read out. voiceAt: when it last sounded; saidAt: when the last
  // reading began or ended.
  private telling: Telling | null = null;
  private voiceAt = -Infinity;
  private saidAt = -Infinity;
  private lastPlace: Place | null = null;
  // The tone is to come, and it came with nothing read out since.
  private toneDue = false;
  private toned = false;
  // How far the member heard the agent's own words on this call, and whether
  // they spoke over an answer and the agent does not know it yet.
  private heardTo: Place | null = null;
  private spokenOver = false;
  // What waits to be read: the office's lines, and the ends of the agent's
  // turns in order.
  private lines: string[] = [];
  private answers: Answer[] = [];
  private answersSince = -Infinity;

  private outgoing: Outgoing[] = [];
  private sending = false;

  // The agent's side.
  private mine = new Set<string>();
  // Messages of this page with no finished turn yet, and when they were sent.
  private unanswered = new Map<string, number>();
  private seen = new Set<string>();
  private working = false;
  private workingSince = -Infinity;
  private prompt = false;
  private turn = newTurn();
  // The turn after this one is the note of a handoff that waits.
  private noteNext = false;
  // The agent ended the call: it is over when all is read out, unless the
  // member says more before that.
  private ending = false;

  // The last sign of life from anyone.
  private livelyAt = 0;

  constructor(private readonly deps: CallDeps) {}

  start(agent: { working: boolean; prompt: boolean }): void {
    this.working = agent.working;
    this.prompt = agent.prompt;
    this.turn = newTurn(agent.working || agent.prompt);
    this.livelyAt = this.workingSince = this.deps.now();
    if (agent.prompt) this.lines.push(this.deps.line("prompt"));
    this.open();
    this.show();
  }

  tick(): void {
    if (this.ended) return;
    const now = this.deps.now();
    this.trackSound(now);
    this.settlePause(now);
    this.flushWords(now);
    this.retrySend(now);
    this.settleTurn(now);
    if (this.active) {
      if (this.isOver(now)) {
        this.finish({ kind: "hungUp" });
        return;
      }
      this.checkWords(now);
      this.speak(now);
      this.sayHeard(now);
      this.replaceSession(now);
      if (this.working || this.sending || this.outgoing.length > 0)
        this.livelyAt = now;
      if (now - this.livelyAt >= SILENCE_ENDS_MS) {
        this.finish({ kind: "silence" });
        return;
      }
    }
    this.show();
  }

  agentChanged(agent: { working: boolean; prompt: boolean }): void {
    if (this.ended) return;
    const asks = agent.prompt && !this.prompt;
    const wasWorking = this.working;
    const ran = this.working || this.prompt;
    this.working = agent.working;
    this.prompt = agent.prompt;
    if (agent.working || agent.prompt) {
      // Work after a turn's end is the next turn. A parked agent goes on with
      // the same one.
      if (agent.working && !wasWorking) {
        this.workingSince = this.deps.now();
        if (this.turn.endedAt !== null) this.finishTurn();
      }
      this.turn.endedAt = null;
    } else if (ran) {
      // Only a change from work: a message can wait in the chat for its turn.
      this.turn.endedAt = this.deps.now();
    }
    // Also in another person's turn: the member's words wait behind it.
    if (asks) {
      this.lines.push(this.deps.line("prompt"));
      // That line takes its place: after the OK it would be old.
      if (this.turn.first === "ready") this.turn.first = null;
    }
    this.show();
  }

  entry(entry: LogEntry): void {
    if (this.ended || this.seen.has(entry.id)) return;
    this.seen.add(entry.id);
    // A subagent's steps are not the agent's own.
    if (entry.metadata?.subagent) return;
    if (entry.kind === "user_message") {
      const {
        clientMessageId: id,
        starts,
        lastAnswerUnread,
      } = entry.metadata ?? {};
      const mine = typeof id === "string" && this.mine.has(id);
      if (mine && (starts === "nothing" || starts === "handoffNote"))
        this.unanswered.delete(id);
      // No turn: the one that runs goes on as it was.
      if (starts === "nothing") return;
      // The next turn's message can come before its first state change.
      if (this.turn.endedAt !== null) this.finishTurn();
      if (starts === "handoffNote") this.turn.others = true;
      else if (mine) {
        this.turn.mine = true;
        this.turn.first = "wanted";
        this.turn.engineCommand = starts === "engineCommand";
        this.turn.ends = false;
        this.turn.ids.push(id);
        if (lastAnswerUnread) this.takeAnswers();
      } else if (!entry.metadata?.handoff) this.turn.others = true;
      // Else it is the agent's own note, which starts its new session.
      return;
    }
    if (isSystemEntry(entry, HANDOFF_NOTE)) {
      this.finishTurn();
      this.turn.others = true;
      return;
    }
    if (isSystemEntry(entry, HANDOFF_WAITS)) {
      // After a stop the office still waits for the turn whose end the page
      // saw: the next work is the note's, in the turn that is open here.
      if (this.turn.endedAt === null && !this.working && !this.prompt)
        this.turn.others = true;
      else this.noteNext = true;
    }
    if (isSystemEntry(entry, HANDOFF_CANCELED)) this.noteNext = false;
    const turn = this.turn;
    if (isSystemEntry(entry, INTERRUPTED)) turn.interrupted = true;
    if (isSystemEntry(entry, CALL_ENDING)) turn.ends = true;
    switch (entry.kind) {
      case "text":
        if (isNoUpdateReply(entry)) turn.noUpdate = true;
        else if (entry.content.trim()) {
          turn.newest = { id: entry.id, text: entry.content };
          turn.texts.push(turn.newest);
          if (turn.first === "wanted") turn.first = "ready";
          turn.error = false;
        }
        break;
      case "tool_call":
      case "tool_result":
        turn.tools = true;
        turn.texts = [];
        turn.noUpdate = false;
        turn.error = false;
        break;
      case "error":
        turn.error = true;
        break;
    }
  }

  // The office emptied the agent's chat: a handoff, a clear, or a past session
  // that a member opened. It does this while the turn still runs, and before
  // the new session's first entry.
  chatCleared(): void {
    if (this.ended) return;
    this.noteNext = false;
    // The new session did not write what the member heard.
    this.heardTo = null;
    this.spokenOver = false;
    this.finishTurn(this.turn.endedAt === null);
  }

  typed(clientMessageId: string): void {
    this.mine.add(clientMessageId);
    this.ending = false;
    this.livelyAt = this.deps.now();
    this.unanswered.set(clientMessageId, this.livelyAt);
  }

  // The office did not take it, or the page does not know. The member can send
  // it again.
  typedFailed(clientMessageId: string): void {
    this.unanswered.delete(clientMessageId);
  }

  setMuted(muted: boolean): void {
    if (this.ended) return;
    this.view = { ...this.view, muted };
    this.active?.session!.setMuted(muted);
    this.soundAt = -Infinity;
    this.deps.onChange();
  }

  hangUp(): void {
    this.finish({ kind: "hungUp" });
  }

  private get ended(): boolean {
    return this.view.phase === "ended";
  }

  private finish(end: CallEnd): void {
    if (this.ended) return;
    const kept = this.keepHearing();
    // The member asked for the end and heard all: no reason to show.
    if (end.kind === "connection" && this.ending && this.allRead())
      end = { kind: "hungUp" };
    if (kept) this.cutTelling();
    this.telling?.reading?.stop();
    this.telling = null;
    this.view = {
      ...this.view,
      phase: "ended",
      activity: "listening",
      working: false,
      end,
    };
    // No tick comes after the end: what waits goes now.
    for (const message of this.outgoing) message.retryAt = null;
    this.sendWords();
    this.sendNext();
    this.active?.session!.end();
    this.opening?.session?.end();
    this.deps.onChange();
  }

  private show(): void {
    if (this.ended) return;
    const now = this.deps.now();
    const activity = this.prompt
      ? "prompt"
      : now - this.voiceAt < VOICE_QUIET_MS
        ? "speaking"
        : this.noWords
          ? "noWords"
          : this.working
            ? "working"
            : "listening";
    const { view, active } = this;
    const heard = active !== null && !active.lost && !active.linkDown;
    const liveAt = view.liveAt ?? (heard ? now : null);
    const phase = heard
      ? "live"
      : liveAt === null
        ? "connecting"
        : "reconnecting";
    if (
      view.phase === phase &&
      view.activity === activity &&
      view.working === this.working
    )
      return;
    this.view = { ...view, phase, liveAt, activity, working: this.working };
    this.deps.onChange();
  }

  // ----- the voice session -----

  private open(): void {
    const line: Line = {
      session: null,
      exchanges: 0,
      replace: false,
      lost: false,
      linkDown: false,
    };
    this.opening = line;
    // Only the active session is heard.
    const heard =
      <A extends unknown[]>(run: (...args: A) => void) =>
      (...args: A) => {
        if (line === this.active && !this.ended) run(...args);
      };
    const events: VoiceSessionEvents = {
      onSound: heard(() => this.sound()),
      onHearing: heard((text) => this.hears(text)),
      onWords: heard((text) => this.hearsTurn(text)),
      onLink: (up) => {
        line.linkDown = !up;
        this.show();
      },
      onReplace: () => {
        line.replace = true;
        if (line === this.active && !this.ended) this.openNext();
      },
      onLost: () => {
        line.lost = true;
        if (line === this.active && !this.ended) this.activeLost();
        this.show();
      },
    };
    this.deps.connect(events).then(
      (session) => {
        if (this.ended || this.opening !== line) {
          session.end();
          return;
        }
        line.session = session;
        if (line.lost) this.openFailed({ kind: "connection" });
        else if (!this.active || this.active.lost) this.activate(line);
        this.show();
      },
      (error: unknown) => {
        if (this.ended || this.opening !== line) return;
        this.openFailed(
          error instanceof CallStartError ? error.end : { kind: "connection" },
        );
      },
    );
  }

  private activate(line: Line): void {
    const old = this.active;
    // What is read out goes on over the switch, unless they spoke over it.
    if (this.keepHearing()) this.cutTelling();
    this.active = line;
    this.opening = null;
    this.soundSince = this.soundAt = -Infinity;
    if (!old) this.livelyAt = this.deps.now();
    line.session!.setMuted(this.view.muted);
    line.session!.activate();
    old?.session!.end();
  }

  private openFailed(end: CallEnd): void {
    this.opening?.session?.end();
    this.opening = null;
    if (!this.active) this.finish(end);
    else if (this.active.lost) this.finish({ kind: "connection" });
    else this.replaceNotBefore = this.deps.now() + REPLACE_RETRY_MS;
  }

  // A session that takes its place, if any, takes over at once.
  private activeLost(): void {
    if (!this.opening || this.opening.lost) this.finish({ kind: "connection" });
    else if (this.opening.session) this.activate(this.opening);
  }

  // The new session opens at once, and waits for a quiet moment to take over.
  private replaceSession(now: number): void {
    const { active, opening } = this;
    if (opening?.session) {
      if (opening.lost) this.openFailed({ kind: "connection" });
      else if (this.quiet(now)) this.activate(opening);
      return;
    }
    if (active!.replace || active!.exchanges >= EXCHANGES_PER_SESSION)
      this.openNext();
  }

  private openNext(): void {
    if (!this.opening && this.deps.now() >= this.replaceNotBefore) this.open();
  }

  // Neither side speaks, and nothing waits to be sent or said.
  private quiet(now: number): boolean {
    return (
      this.memberDone(now) &&
      this.voiceQuiet(now) &&
      this.words.length === 0 &&
      this.allRead()
    );
  }

  private waiting(): boolean {
    return this.lines.length > 0 || this.answers.length > 0;
  }

  // ----- the member -----

  private sound(): void {
    if (this.view.muted) return;
    const now = this.deps.now();
    if (now - this.soundAt >= MEMBER_QUIET_MS) this.soundSince = now;
    this.soundAt = now;
  }

  private hears(text: string): void {
    const now = this.deps.now();
    this.beginsTurn(now);
    this.hearing = text.trim();
    this.heardAt = this.livelyAt = now;
    if (this.hearing) this.wordsCame();
  }

  private hearsTurn(text: string): void {
    const now = this.deps.now();
    this.beginsTurn(now);
    const began = this.turnBegan!;
    this.turnBegan = null;
    this.hearing = "";
    this.wordsCame();
    this.active!.exchanges += 1;
    const words = text.trim();
    if (!words) {
      this.goOn();
      return;
    }
    if (this.isEcho(words, began)) {
      if (this.telling) this.telling.echoed = true;
      this.goOn();
      return;
    }
    this.cutTelling();
    this.heardAt = this.wordsAt = this.livelyAt = now;
    this.words.push(words);
    this.ending = false;
    if (!this.toned) this.toneDue = true;
  }

  // The session goes, and the member's turn has no end yet. True when words of
  // theirs are kept.
  private keepHearing(): boolean {
    const { hearing, turnBegan } = this;
    this.hearing = "";
    this.turnBegan = null;
    if (!hearing || this.isEcho(hearing, turnBegan!)) return false;
    this.wordsAt = this.deps.now();
    this.words.push(hearing);
    this.ending = false;
    return true;
  }

  // The turn began with the sound, before its first written word. What is read
  // out waits at once, also before its first sound: whether the member speaks
  // over it shows only when their words are there.
  private beginsTurn(now: number): void {
    if (this.turnBegan !== null) return;
    this.turnBegan =
      now - this.soundAt < MEMBER_QUIET_MS ? this.soundSince : now;
    this.turnPlace = this.place();
    const { telling } = this;
    if (!telling || telling.paused || telling.echoed) return;
    telling.paused = true;
    telling.reading?.pause();
  }

  private wordsCame(): void {
    this.soundSince = this.deps.now();
    this.noWords = false;
    this.noWordsReplaced = false;
  }

  private isEcho(words: string, began: number): boolean {
    const { turnPlace } = this;
    if (!turnPlace) return false;
    const after = began - this.voiceAt;
    const tail = wordsOf(words).length >= ECHO_TAIL_WORDS ? ECHO_TAIL_MS : 0;
    if (after > tail) return false;
    const place = this.place();
    const end = place?.text === turnPlace.text ? place.at : turnPlace.at;
    return repeatsVoice(words, [
      turnPlace.text.slice(
        Math.max(0, turnPlace.at - ECHO_BEFORE_CHARS),
        end + ECHO_AFTER_CHARS,
      ),
    ]);
  }

  // The words of a turn come a while after its sound.
  private turnGoesOn(now: number): boolean {
    return (
      this.turnBegan !== null &&
      now - Math.max(this.heardAt, this.soundAt) < WORDS_LATE_MS
    );
  }

  private memberSpeaks(now: number): boolean {
    if (this.turnGoesOn(now)) return true;
    if (now - this.soundAt >= MEMBER_QUIET_MS) return false;
    // A fan or a tap is sound with no words.
    return now - this.soundSince < NOISE_AFTER_MS;
  }

  // MEMBER_QUIET_MS of the quiet is behind them when they no longer speak.
  private memberDone(now: number): boolean {
    return (
      !this.memberSpeaks(now) &&
      now - this.spokeAt >= MEMBER_DONE_MS - MEMBER_QUIET_MS
    );
  }

  private trackSound(now: number): void {
    if (this.telling?.reading?.sounding()) {
      this.voiceAt = this.livelyAt = now;
      this.lastPlace = this.place();
    }
    // The voice's own sound in the mic is not a member with no words.
    if (now - this.voiceAt < VOICE_QUIET_MS) this.soundSince = now;
    if (this.memberSpeaks(now)) this.spokeAt = now;
  }

  private checkWords(now: number): void {
    if (
      now - this.soundAt >= MEMBER_QUIET_MS ||
      now - this.soundSince < NO_WORDS_MS
    )
      return;
    if (this.noWordsReplaced) {
      this.noWords = true;
      return;
    }
    this.noWordsReplaced = true;
    this.soundSince = now;
    this.active!.replace = true;
  }

  private flushWords(now: number): void {
    if (
      this.words.length === 0 ||
      this.memberSpeaks(now) ||
      now - this.wordsAt < WORDS_SETTLE_MS ||
      // The answer of a turn that just ended counts as ready before them.
      this.turn.endedAt !== null
    )
      return;
    this.sendWords();
  }

  private sendWords(): void {
    const text = this.words.splice(0).join(" ");
    if (!text) return;
    const id = this.deps.newId();
    this.mine.add(id);
    this.unanswered.set(id, this.deps.now());
    const skipped = this.takeAnswers();
    const heard =
      this.spokenOver || skipped.length > 0 ? this.lastHeard() : undefined;
    this.spokenOver = false;
    this.outgoing.push({
      id,
      text,
      heard,
      skipped,
      tried: false,
      retryAt: null,
    });
    this.sendNext();
  }

  // The agent's answers that wait, to be read no more. The office's lines stay.
  private takeAnswers(): Answer[] {
    const taken = this.answers.filter(({ line }) => !line);
    this.answers = this.answers.filter(({ line }) => line);
    return taken;
  }

  // One at a time, so the words arrive in order.
  private sendNext(): void {
    const next = this.outgoing[0];
    if (!next || this.sending || next.retryAt !== null) return;
    this.sending = true;
    this.deps.send(next.text, next.id, next.heard).then(
      () => {
        this.sending = false;
        this.outgoing.shift();
        this.sendNext();
      },
      () => {
        this.sending = false;
        if (next.tried) {
          this.outgoing.shift();
          this.unanswered.delete(next.id);
          this.deps.draft(next.text);
          this.notTaken(next);
          if (!this.ended) this.lines.push(this.deps.line("notSent"));
        } else {
          next.tried = true;
          // No tick comes after the end.
          if (!this.ended) next.retryAt = this.deps.now() + RESEND_AFTER_MS;
        }
        this.sendNext();
      },
    );
  }

  // The agent does not learn from it what was not read: the message behind it
  // says so, or the answers are read.
  private notTaken({ heard, skipped }: Outgoing): void {
    const behind = this.outgoing[0];
    if (behind) {
      behind.skipped.unshift(...skipped);
      behind.heard ??= heard;
    } else this.answers.unshift(...skipped);
  }

  private retrySend(now: number): void {
    const next = this.outgoing[0];
    if (next?.retryAt == null || now < next.retryAt) return;
    next.retryAt = null;
    this.sendNext();
  }

  // ----- what is read out -----

  // The place that was reached in it, or in the last one.
  private place(): Place | null {
    const { telling } = this;
    const at = telling?.reading?.position() ?? 0;
    return telling && at > 0 ? { text: telling.text, at } : this.lastPlace;
  }

  // The member's turn held no words, or an echo.
  private goOn(): void {
    const { telling } = this;
    if (!telling?.paused) return;
    telling.paused = false;
    telling.reading?.resume();
  }

  // A turn with no end, no words and no sound does not hold it back for good.
  private settlePause(now: number): void {
    if (this.telling?.paused && !this.turnGoesOn(now)) this.goOn();
  }

  // The member spoke over it.
  private cutTelling(): void {
    const { telling } = this;
    if (!telling) return;
    const at = telling.reading?.position() ?? 0;
    this.telling = null;
    telling.reading?.stop();
    if (at === 0) {
      // Nothing of it was heard: it waits, for the newer answer too.
      if (telling.line) this.lines.unshift(telling.text);
      else if (telling.update) this.takeBack(telling.text, telling.update);
      else this.answers.unshift({ text: telling.text, line: false });
      return;
    }
    if (telling.line) return;
    this.spokenOver = true;
    this.heardUpTo(telling.text, at);
  }

  // Less than a word is nothing.
  private heardUpTo(text: string, at: number): void {
    if (endAtWord(text, at)) this.heardTo = { text, at };
  }

  // About the last words of the agent that the member heard.
  private lastHeard(): string {
    if (!this.heardTo) return "";
    const { text, at } = this.heardTo;
    // cut() ends a long answer with a line of the office.
    const rest = `\n\n${this.deps.line("rest")}`;
    const from = text.lastIndexOf(rest, at);
    const inRest = from >= 0 && at <= from + rest.length;
    const heard = endAtWord(text, inRest ? from : at);
    return heard.length <= MAX_HEARD_CHARS
      ? heard
      : // Not from the middle of a word.
        heard.slice(-MAX_HEARD_CHARS).replace(/^\S{0,30}\s+/, "");
  }

  // An update that made no sound yet. While its turn runs it can be due again;
  // after that it is told only as a part of the turn's answer.
  private takeBack(text: string, { turn, ids, first }: Update): void {
    for (const id of ids) turn.said.delete(id);
    if (turn === this.turn) {
      if (first && turn.first === null && !this.prompt) turn.first = "ready";
    } else if (
      !turn.silent &&
      this.unsaid(turn, turn.ends).some(({ id }) => ids.includes(id))
    )
      this.answers.unshift({ text, line: false });
  }

  private allRead(): boolean {
    return !this.telling && !this.waiting();
  }

  // The agent ended the call, and the member heard its last words.
  private isOver(now: number): boolean {
    return (
      this.ending &&
      this.allRead() &&
      this.voiceQuiet(now) &&
      this.memberDone(now) &&
      // Words with no end of the turn yet.
      !this.memberWaits()
    );
  }

  private voiceQuiet(now: number): boolean {
    return now - this.voiceAt >= VOICE_QUIET_MS;
  }

  private speak(now: number): void {
    if (
      this.telling ||
      this.words.length > 0 ||
      !this.memberDone(now) ||
      !this.voiceQuiet(now)
    )
      return;
    const line = this.lines.shift();
    if (line !== undefined) this.read(line, true);
    else if (this.answers.length === 0) {
      this.readUpdate(now);
    } else if (!this.newerAnswerComes(now)) {
      const part = this.nextAnswers();
      this.read(part.text, part.line);
    }
  }

  // The answers that wait, as one text, as far as one request takes them. An
  // office line among them is read by itself.
  private nextAnswers(): Answer {
    const first = this.answers.shift()!;
    let { text } = first;
    while (!first.line && this.answers[0]?.line === false) {
      const both = `${text}\n\n${this.answers[0].text}`;
      if (speechWeight(both) > MAX_SPEAK_WEIGHT.google) break;
      text = both;
      this.answers.shift();
    }
    return { text, line: first.line };
  }

  private read(
    text: string,
    line: boolean,
    update: Update | null = null,
  ): void {
    if (!text) return;
    const telling: Telling = {
      text,
      line,
      update,
      reading: null,
      paused: false,
      echoed: false,
    };
    this.telling = telling;
    this.toneDue = this.toned = false;
    this.saidAt = this.livelyAt = this.deps.now();
    telling.reading = this.deps.read(text, {
      onBrowserVoice: () => {
        if (this.telling === telling) this.setVoice("browser");
      },
      onEnd: (whole) => {
        if (this.telling === telling) this.told(telling, whole);
      },
    });
  }

  private told(telling: Telling, whole: boolean): void {
    const { text, line } = telling;
    const at = whole ? text.length : (telling.reading?.position() ?? 0);
    this.telling = null;
    this.saidAt = this.deps.now();
    if (at > 0) this.lastPlace = { text, at };
    if (!line) this.heardUpTo(text, at);
    if (whole) {
      if (this.view.voice === "none") this.setVoice("browser");
    } else if (at === 0) this.setVoice("none");
    // Only for an answer: a line that breaks off would ask for itself again.
    else if (!line) this.lines.unshift(this.deps.line("rest"));
  }

  private setVoice(voice: CallView["voice"]): void {
    if (this.ended || this.view.voice === voice) return;
    this.view = { ...this.view, voice };
    this.deps.onChange();
  }

  // Once for each wait, when the member is done and nothing is ready to read.
  private sayHeard(now: number): void {
    if (
      !this.toneDue ||
      this.telling ||
      this.words.length > 0 ||
      !this.memberDone(now)
    )
      return;
    this.toneDue = false;
    this.toned = true;
    this.deps.tone();
  }

  // The member's newest words are with the agent, in a turn that has not turned
  // into work.
  private newerAnswerComes(now: number): boolean {
    if (this.turn.tools || this.unanswered.size === 0) return false;
    const since = Math.max(this.answersSince, ...this.unanswered.values());
    return now - since < JOIN_WAIT_MS;
  }

  // While the turn runs: the first text after the member's words at once, and
  // later ones after a long silence.
  private readUpdate(now: number): void {
    const { turn } = this;
    if (!this.working || !this.readable()) return;
    const first = turn.first === "ready";
    const since = Math.max(
      this.voiceAt,
      this.heardAt,
      this.saidAt,
      this.workingSince,
    );
    if (!first && now - since < UPDATE_AFTER_MS) return;
    const texts = this.unsaid(turn, true);
    const text = this.spoken(texts);
    if (!text) {
      // Only code, for example: the next text can have words.
      if (first) turn.first = "wanted";
      return;
    }
    const ids = texts.map(({ id }) => id);
    for (const id of ids) turn.said.add(id);
    if (first) turn.first = null;
    this.read(text, false, { turn, ids, first });
  }

  // What was not read yet of the texts after the last tool step. older: when
  // there is none after it, the newest one from before it.
  private unsaid(turn: Turn, older: boolean): Turn["texts"] {
    const { texts, newest, said } = turn;
    const from = older && texts.length === 0 && newest ? [newest] : texts;
    return from.filter(({ id }) => !said.has(id));
  }

  // "" when they hold nothing to read out.
  private spoken(texts: Turn["texts"]): string {
    return this.cut(
      this.deps.speakable(texts.map(({ text }) => text).join("\n\n")),
    );
  }

  private cut(text: string): string {
    const whole = text.trim();
    return whole.length <= MAX_SPOKEN_CHARS
      ? whole
      : `${endAtWord(whole, MAX_SPOKEN_CHARS)}\n\n${this.deps.line("rest")}`;
  }

  // ----- the agent -----

  private readable(): boolean {
    const { mine, others, before } = this.turn;
    return mine || (!others && !before);
  }

  private settleTurn(now: number): void {
    const { endedAt } = this.turn;
    if (endedAt !== null && now - endedAt >= TURN_SETTLE_MS) this.finishTurn();
  }

  // cut: the agent's session changed while the turn ran, so its end never
  // comes. That is no failure, and only a goodbye is still told.
  private finishTurn(cut = false): void {
    const turn = this.turn;
    const readable = this.readable();
    this.turn = newTurn();
    this.turn.others = this.noteNext;
    this.noteNext = false;
    this.answered(turn.ids);
    // Nothing is read out after it, so the next words get their own tone.
    if (turn.mine && (turn.noUpdate || cut) && !turn.interrupted)
      this.toned = false;
    const failed = turn.error && !cut;
    const untold = !readable || turn.interrupted || (cut && !turn.ends);
    turn.silent = untold || failed;
    if (untold) return;
    // Words that this turn did not answer go to the agent first.
    if (turn.ends && !this.memberWaits()) this.ending = true;
    if (failed) {
      this.lineWaits("failed");
      return;
    }
    // An answer from before the tool call that ended the call is its last one.
    const left = this.unsaid(turn, turn.ends);
    if (left.length > 0) {
      const text = this.spoken(left);
      if (text) this.answerWaits(text);
      else this.lineWaits("onScreen");
      return;
    }
    if (
      turn.mine &&
      !turn.noUpdate &&
      !turn.engineCommand &&
      !turn.ends &&
      turn.texts.length === 0
    )
      this.lineWaits("failed");
  }

  // The member said or typed something that the agent has not answered.
  private memberWaits(): boolean {
    return (
      this.words.length > 0 ||
      this.unanswered.size > 0 ||
      (this.hearing !== "" && !this.isEcho(this.hearing, this.turnBegan!))
    );
  }

  private answerWaits(text: string, line = false): void {
    if (this.answers.length === 0) this.answersSince = this.deps.now();
    this.answers.push({ text, line });
  }

  // In the place of an answer, so it keeps the order.
  private lineWaits(kind: OfficeLine): void {
    this.answerWaits(this.deps.line(kind), true);
  }

  // Messages arrive in order: one from before these has no turn to come.
  private answered(ids: string[]): void {
    const sent = Math.max(
      ...ids.map((id) => this.unanswered.get(id) ?? -Infinity),
    );
    for (const [id, at] of this.unanswered)
      if (at <= sent) this.unanswered.delete(id);
  }
}
