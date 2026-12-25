// A call with an agent (task d49f6630), with no DOM and no provider: what goes
// to the agent, what the voice says and when, and when the voice session is
// replaced or the call ends. ui/voice-call/google-live.ts is the voice, and
// ui/voice-call/active-call.ts connects both to the page and the office.
// Time comes from deps.now() and tick(), so tests drive it.

import { isNoUpdateReply } from "../../shared/no-update.ts";
import type { LogEntry } from "../../shared/types.ts";
import {
  MAX_CALL_HEARD_CHARS,
  MAX_CALL_SAID_CHARS,
} from "../../shared/voice.ts";
import type { MicProblem } from "../mic-permission.ts";
import { shortenKeepingWords } from "../shorten.ts";
import type { VoiceFailureKind } from "../voice-errors.ts";
import { repeatsVoice, wordsOf } from "./echo.ts";

// How often the page calls tick().
export const TICK_MS = 100;
// The member is quiet this long before their words go to the agent, so a
// sentence that a pause cut in two goes as one message.
export const MEMBER_QUIET_MS = 1000;
// And this long after the last written words.
export const WORDS_SETTLE_MS = 600;
// The voice is quiet this long before it gets something new to say.
export const VOICE_QUIET_MS = 700;
// Sound this long with no written words is noise, not the member.
export const NOISE_AFTER_MS = 4_000;
// Sound this long with no written words: the session is replaced, once.
export const NO_WORDS_MS = 8_000;
// During a turn, an update is said only after this much silence.
export const UPDATE_AFTER_MS = 20_000;
// No speech from either side and no work by the agent: the call ends.
export const SILENCE_ENDS_MS = 120_000;
// Google bills the whole session again on each turn.
export const EXCHANGES_PER_SESSION = 4;
// A refused message is sent again once, after this.
export const RESEND_AFTER_MS = 1_000;
// The most text the voice is given for one answer. CUT_MARK ends a cut one:
// the voice then says that the rest is in the chat.
export const MAX_SPOKEN_CHARS = 2_000;
export const CUT_MARK = " [...]";
// A turn's end counts after this, when its last entries are in.
export const TURN_SETTLE_MS = 300;
// An answer that is ready while newer words are with the agent waits this long
// for the newer answer, so that both are told as one.
export const JOIN_WAIT_MS = 6_000;
// The provider can leave a turn of the voice open. After this much silence in
// one, a new session takes over: an answer given to an open turn is lost.
export const VOICE_OPEN_MS = 1_500;
// The voice's written words come this long before their sound.
export const HEARD_LAG_MS = 2_000;
export const MAX_HEARD_CHARS = MAX_CALL_HEARD_CHARS;
// By itself the voice says only a quick word. More than this is something it
// made up, and is made silent. CJK: a text with Chinese, Japanese or Korean
// letters.
export const QUICK_WORD_CHARS = 48;
export const QUICK_WORD_CHARS_CJK = 20;
export const QUICK_WORD_SOUND_MS = 4_000;
// The member's words wait this much longer for the end of a quick word that is
// still being written, so that the chat shows all of it.
export const QUICK_WORD_END_MS = 1_000;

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
  end: CallEnd | null;
}

// One session with the voice provider.
export interface VoiceSession {
  // The member is heard, and the voice is audible, from here on.
  activate(): void;
  // The agent's answer (or a line of the office's), for the voice to tell.
  say(text: string): void;
  setMuted(muted: boolean): void;
  // The voice's own sound, off or on.
  setSilent(silent: boolean): void;
  end(): void;
}

export interface VoiceSessionEvents {
  // Sound above the noise, from the member's mic or from the voice.
  onSound(who: "member" | "voice"): void;
  // The member's words so far, while their turn goes on. "" when it begins
  // before any word is written.
  onHearing(text: string): void;
  // A whole turn of the member.
  onWords(text: string): void;
  // What the voice says, as written words: the text of its turn so far, then
  // once more with done.
  onVoiceWords(text: string, done: boolean): void;
  // A turn of the voice begins and ends. cut: the member spoke over it; a
  // "closed" can follow.
  onVoiceTurn(state: "open" | "closed" | "cut"): void;
  // The connection is broken and can come back, or is back.
  onLink(up: boolean): void;
  // The provider asks for a new connection.
  onReplace(): void;
  // The connection ended for good.
  onLost(): void;
}

// A line that is not the agent's, in the member's language. failed: a turn
// ended with an error, a limit or no text. onScreen: the answer has nothing to
// read out (only code). prompt: the agent needs an OK on the screen. notSent:
// the words did not reach the agent and are in the draft.
export type OfficeLine = "failed" | "onScreen" | "prompt" | "notSent";

export interface CallDeps {
  now(): number;
  newId(): string;
  // Resolves when the session is ready to take sound.
  connect(events: VoiceSessionEvents): Promise<VoiceSession>;
  // The member's words to the agent, marked as spoken. Rejects when the office
  // did not take them; a second call with the same id is safe. heard: the
  // member spoke over an answer, and these are about the last words of it that
  // they heard ("": almost nothing). said: the voice's quick word after these
  // words, for the chat.
  send(
    text: string,
    clientMessageId: string,
    heard?: string,
    said?: string,
  ): Promise<void>;
  // Puts words that could not be sent into the agent's draft.
  draft(text: string): void;
  // An answer as it is read out: no code, no markdown, recording mode's
  // stand-ins. "" when nothing is left to say.
  speakable(text: string): string;
  line(kind: OfficeLine): string;
  // After each change of `view`.
  onChange(): void;
}

// The voice says one thing at a time: it gets this long to begin.
const VOICE_STARTS_MS = 1_500;
// A turn that began and then gave no words and no sound for this long is over.
const WORDS_LATE_MS = 3_000;
// The quick word comes about 1.5 s after the member stops.
const QUICK_WORD_MS = 2_500;
// A failed replacement is tried again after this.
const REPLACE_RETRY_MS = 30_000;
// A transcript is an echo only when it began while the voice sounded; a
// longer one also when it began this soon after.
const ECHO_TAIL_MS = 300;
const ECHO_TAIL_WORDS = 3;
// The voice's texts an echo is compared with.
const SPOKEN_KEPT = 6;

// What the agent's current turn holds so far.
interface Turn {
  // It ran before the call, so who started it is not known.
  before: boolean;
  mine: boolean;
  others: boolean;
  // The messages of this page that it holds.
  ids: string[];
  // It ran a tool.
  tools: boolean;
  // The text entries after the last tool step.
  texts: { id: string; text: string }[];
  // The newest text, also from before a tool step.
  newest: { id: string; text: string } | null;
  // The ids of the updates that the voice has said.
  said: Set<string>;
  noUpdate: boolean;
  error: boolean;
  interrupted: boolean;
  // When the turn went quiet; null while it runs or waits for an answer.
  endedAt: number | null;
}

function newTurn(before = false): Turn {
  return {
    before,
    mine: false,
    others: false,
    ids: [],
    tools: false,
    texts: [],
    newest: null,
    said: new Set(),
    noUpdate: false,
    error: false,
    interrupted: false,
    endedAt: null,
  };
}

interface Outgoing {
  id: string;
  text: string;
  heard?: string;
  said?: string;
  tried: boolean;
  // Set after a failure: when to try again.
  retryAt: number | null;
}

// What the voice was given and has not told to the end.
interface Telling {
  // The agent's words, not a line of the office.
  answer: boolean;
  // The voice's turn for it began.
  opened: boolean;
  // Its written words so far, each time that they grew.
  heard: { at: number; text: string }[];
  // The words of its earlier transcripts.
  before: string;
}

// One voice session of the call.
interface Line {
  // Null while it opens.
  session: VoiceSession | null;
  // Turns of the member, and texts given to the voice.
  exchanges: number;
  answers: number;
  // The provider asked for a new connection, or no words come back.
  replace: boolean;
  lost: boolean;
  // Its connection is broken and can come back.
  linkDown: boolean;
  // It was given something to say since the member's last words.
  told: boolean;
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

function quickWordLimit(text: string): number {
  return CJK.test(text) ? QUICK_WORD_CHARS_CJK : QUICK_WORD_CHARS;
}

// A quick word as the chat shows it. Google's text can end in a tag of its own
// or a line with a dash. Of one that was made silent, only what was heard.
function quickWordText(text: string): string {
  const own = text
    .trim()
    .split(/[<\n]/, 1)[0]
    .replace(/[\s-]+$/, "");
  return /[\p{L}\p{N}]/u.test(own) ? cutAtWord(own, quickWordLimit(own)) : "";
}

function cutAtWord(text: string, max: number): string {
  return shortenKeepingWords(text, max, { breakAfter: 0, mark: "..." });
}

const INTERRUPTED = /^systemEntries\.interrupted/;
// Before the turn in which the agent writes the note for its next session.
const HANDOFF_NOTE = /^systemEntries\.(autoHandoff|settingHandoff)\.writing/;

export class VoiceCall {
  view: CallView = {
    phase: "connecting",
    liveAt: null,
    activity: "listening",
    working: false,
    muted: false,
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

  // The voice's side.
  private voiceAt = -Infinity;
  private saidAt = -Infinity;
  private spoken: string[] = [];
  private transcriptOpen = false;
  private voiceOpen = false;
  private openedAt = -Infinity;
  // The first sound of the voice's open turn.
  private turnSoundAt: number | null = null;
  // What the voice said by itself since the words that wait to be sent.
  private quickWords: string[] = [];
  private quickWordOpen = false;
  // The voice's open turn is not a quick word for the words to come: it was
  // given something to say, or its message went without the rest of it. It
  // stays so when the member cuts it: its last words can come late.
  private notQuickWord = false;
  private silent = false;
  private telling: Telling | null = null;
  // Of the last answer that was cut, for the member's next message.
  private heard: string | undefined;
  // What waits for the voice: the office's lines, and the ends of the agent's
  // turns in order.
  private lines: string[] = [];
  private answers: { text: string; line: boolean }[] = [];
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
    this.flushWords(now);
    this.retrySend(now);
    this.settleTurn(now);
    if (this.active) {
      this.checkWords(now);
      this.settleTelling(now);
      this.speak(now);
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
    if (asks) this.lines.push(this.deps.line("prompt"));
    this.show();
  }

  entry(entry: LogEntry): void {
    if (this.ended || this.seen.has(entry.id)) return;
    this.seen.add(entry.id);
    // A subagent's steps are not the agent's own.
    if (entry.metadata?.subagent) return;
    if (entry.kind === "user_message") {
      // The next turn's message can come before its first state change.
      if (this.turn.endedAt !== null) this.finishTurn();
      const id = entry.metadata?.clientMessageId;
      if (typeof id === "string" && this.mine.has(id)) {
        this.turn.mine = true;
        this.turn.ids.push(id);
      } else this.turn.others = true;
      return;
    }
    if (isSystemEntry(entry, HANDOFF_NOTE)) {
      this.finishTurn();
      this.turn.others = true;
      return;
    }
    const turn = this.turn;
    if (isSystemEntry(entry, INTERRUPTED)) turn.interrupted = true;
    switch (entry.kind) {
      case "text":
        if (isNoUpdateReply(entry)) turn.noUpdate = true;
        else if (entry.content.trim()) {
          turn.newest = { id: entry.id, text: entry.content };
          turn.texts.push(turn.newest);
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

  typed(clientMessageId: string): void {
    this.mine.add(clientMessageId);
    this.livelyAt = this.deps.now();
    this.unanswered.set(clientMessageId, this.livelyAt);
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
    this.keepHearing();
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
      answers: 0,
      replace: false,
      lost: false,
      linkDown: false,
      told: false,
    };
    this.opening = line;
    // Only the active session is heard.
    const heard =
      <A extends unknown[]>(run: (...args: A) => void) =>
      (...args: A) => {
        if (line === this.active && !this.ended) run(...args);
      };
    const events: VoiceSessionEvents = {
      onSound: heard((who) => this.sound(who)),
      onHearing: heard((text) => this.hears(text)),
      onWords: heard((text) => this.hearsTurn(text)),
      onVoiceWords: heard((text, done) => this.voiceSays(text, done)),
      onVoiceTurn: heard((state) => this.voiceTurn(state)),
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
    this.keepHearing();
    this.cutTelling();
    this.voiceOpen = this.silent = false;
    this.quickWordOpen = this.notQuickWord = false;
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
  // In the place of a stuck one, it takes over what waits to be said too.
  private replaceSession(now: number): void {
    const { active, opening } = this;
    const stuck = this.stuck(now);
    if (opening?.session) {
      if (opening.lost) this.openFailed({ kind: "connection" });
      else if (this.quiet(now) || (stuck && !this.memberSpeaks(now)))
        this.activate(opening);
      return;
    }
    if (
      stuck ||
      active!.replace ||
      Math.max(active!.exchanges, active!.answers) >= EXCHANGES_PER_SESSION
    )
      this.openNext();
  }

  private openNext(): void {
    if (!this.opening && this.deps.now() >= this.replaceNotBefore) this.open();
  }

  // Neither side speaks, and nothing waits to be sent or said.
  private quiet(now: number): boolean {
    return (
      !this.memberSpeaks(now) &&
      this.voiceQuiet(now) &&
      now - this.wordsAt >= QUICK_WORD_MS &&
      this.words.length === 0 &&
      !this.waiting() &&
      !this.telling
    );
  }

  private waiting(): boolean {
    return this.lines.length > 0 || this.answers.length > 0;
  }

  // The voice's turn does not end, and nothing said to it now is told.
  private stuck(now: number): boolean {
    return (
      this.voiceOpen && (this.silent || (this.waiting() && this.turnQuiet(now)))
    );
  }

  private turnQuiet(now: number): boolean {
    return now - Math.max(this.voiceAt, this.openedAt) >= VOICE_OPEN_MS;
  }

  // ----- the member -----

  private sound(who: "member" | "voice"): void {
    const now = this.deps.now();
    if (who === "voice") {
      if (this.silent) return;
      if (this.voiceOpen) {
        this.turnSoundAt ??= now;
        if (now - this.turnSoundAt > QUICK_WORD_SOUND_MS) this.quickWordEnds();
        if (this.silent) return;
      }
      this.voiceAt = now;
      this.livelyAt = now;
      return;
    }
    if (this.view.muted) return;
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
    if (!words) return;
    this.active!.told = false;
    if (this.isEcho(words, began)) return;
    // Spoken just before the voice began: it does not begin any more.
    if (this.telling && !this.telling.opened) this.cutTelling();
    this.heardAt = this.wordsAt = this.livelyAt = now;
    this.words.push(words);
  }

  // The session goes, and the member's turn has no end yet.
  private keepHearing(): void {
    const { hearing, turnBegan } = this;
    this.hearing = "";
    this.turnBegan = null;
    if (!hearing || this.isEcho(hearing, turnBegan!)) return;
    this.wordsAt = this.deps.now();
    this.words.push(hearing);
  }

  // The turn began with the sound, before its first written word.
  private beginsTurn(now: number): void {
    // Those so far belong to an echo, or to words that are sent.
    if (this.turnBegan === null && this.words.length === 0)
      this.takeQuickWords();
    this.turnBegan ??=
      now - this.soundAt < MEMBER_QUIET_MS ? this.soundSince : now;
  }

  private wordsCame(): void {
    this.soundSince = this.deps.now();
    this.noWords = false;
    this.noWordsReplaced = false;
  }

  private isEcho(words: string, began: number): boolean {
    const after = began - this.voiceAt;
    const tail = wordsOf(words).length >= ECHO_TAIL_WORDS ? ECHO_TAIL_MS : 0;
    return after <= tail && repeatsVoice(words, this.spoken);
  }

  private memberSpeaks(now: number): boolean {
    // The words of a turn come a while after its sound.
    if (
      this.turnBegan !== null &&
      now - Math.max(this.heardAt, this.soundAt) < WORDS_LATE_MS
    )
      return true;
    if (now - this.soundAt >= MEMBER_QUIET_MS) return false;
    // A fan or a tap is sound with no words.
    return now - this.soundSince < NOISE_AFTER_MS;
  }

  // The voice's own sound in the mic is not a member with no words.
  private trackSound(now: number): void {
    if (now - this.voiceAt < VOICE_QUIET_MS) this.soundSince = now;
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
      (this.quickWordGoesOn() &&
        now - this.wordsAt < WORDS_SETTLE_MS + QUICK_WORD_END_MS)
    )
      return;
    this.sendWords();
  }

  private takeQuickWords(): string[] {
    if (this.quickWordOpen) this.notQuickWord = true;
    this.quickWordOpen = false;
    return this.quickWords.splice(0);
  }

  // Its written words have no end yet.
  private quickWordGoesOn(): boolean {
    return (
      this.quickWordOpen &&
      !this.silent &&
      !/[.!?…。！？]$/.test(quickWordText(this.quickWords.at(-1)!))
    );
  }

  private sendWords(): void {
    const text = this.words.splice(0).join(" ");
    if (!text) return;
    const id = this.deps.newId();
    this.mine.add(id);
    this.unanswered.set(id, this.deps.now());
    const { heard } = this;
    this.heard = undefined;
    const said = cutAtWord(
      this.takeQuickWords().map(quickWordText).filter(Boolean).join(" "),
      MAX_CALL_SAID_CHARS,
    );
    this.outgoing.push({
      id,
      text,
      heard,
      // A longer one is refused, and the words with it: the cut can move
      // behind a word that recording mode hides.
      said: (said.length <= MAX_CALL_SAID_CHARS && said) || undefined,
      tried: false,
      retryAt: null,
    });
    this.sendNext();
  }

  // One at a time, so the words arrive in order.
  private sendNext(): void {
    const next = this.outgoing[0];
    if (!next || this.sending || next.retryAt !== null) return;
    this.sending = true;
    this.deps.send(next.text, next.id, next.heard, next.said).then(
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

  private retrySend(now: number): void {
    const next = this.outgoing[0];
    if (next?.retryAt == null || now < next.retryAt) return;
    next.retryAt = null;
    this.sendNext();
  }

  // ----- the voice -----

  private voiceSays(text: string, done: boolean): void {
    if (this.transcriptOpen) this.spoken.pop();
    this.remember(text);
    this.transcriptOpen = !done;
    const { telling } = this;
    if (telling?.opened) {
      const whole = telling.before + text;
      telling.heard.push({ at: this.deps.now(), text: whole });
      if (done) telling.before = `${whole} `;
    }
    if (!this.notQuickWord) {
      if (this.quickWordOpen) this.quickWords.pop();
      this.quickWords.push(text);
      this.quickWordOpen = !done;
    }
    if (text.length > quickWordLimit(text)) this.quickWordEnds();
  }

  private voiceTurn(state: "open" | "closed" | "cut"): void {
    if (state === "open") {
      this.voiceOpen = true;
      this.openedAt = this.deps.now();
      this.turnSoundAt = null;
      this.notQuickWord = this.telling !== null;
      if (this.telling) this.telling.opened = true;
      return;
    }
    if (state === "cut") this.cutTelling();
    else if (this.telling?.opened) this.telling = null;
    this.voiceOpen = false;
    this.setSilent(false);
  }

  // The turn goes past a quick word. What was given to the voice may.
  private quickWordEnds(): void {
    const line = this.active!;
    if (line.told || this.telling?.opened || !this.voiceOpen) return;
    this.setSilent(true);
    line.replace = true;
  }

  private setSilent(silent: boolean): void {
    if (this.silent === silent) return;
    this.silent = silent;
    this.active!.session!.setSilent(silent);
  }

  // Told to the end, with a turn that stays open.
  private settleTelling(now: number): void {
    if (this.telling?.opened && this.turnQuiet(now)) this.telling = null;
  }

  private cutTelling(): void {
    const { telling } = this;
    this.telling = null;
    if (!telling?.answer) return;
    const sounded = this.deps.now() - HEARD_LAG_MS;
    const text =
      telling.heard.findLast(({ at }) => at <= sounded)?.text.trim() ?? "";
    this.heard =
      text.length <= MAX_HEARD_CHARS
        ? text
        : // Not from the middle of a word.
          text.slice(-MAX_HEARD_CHARS).replace(/^\S{0,30}\s+/, "");
  }

  private remember(text: string): void {
    this.spoken.push(text);
    if (this.spoken.length > SPOKEN_KEPT) this.spoken.shift();
  }

  private voiceQuiet(now: number): boolean {
    return (
      now - this.voiceAt >= VOICE_QUIET_MS &&
      (now - this.saidAt >= VOICE_STARTS_MS || this.voiceAt > this.saidAt)
    );
  }

  private speak(now: number): void {
    if (this.memberSpeaks(now) || !this.voiceQuiet(now) || this.words.length)
      return;
    // An open turn, unless no new session can take its place now.
    if (
      this.voiceOpen &&
      !(this.stuck(now) && !this.opening && now < this.replaceNotBefore)
    )
      return;
    let text: string | null | undefined = this.lines.shift();
    let answer = text === undefined;
    if (answer) {
      if (this.answers.length === 0) text = this.update(now);
      else if (this.newerAnswerComes(now)) return;
      else {
        // The voice can leave out an answer that follows a line in one text.
        const [{ line }] = this.answers;
        const other = this.answers.findIndex((part) => part.line !== line);
        const parts = this.answers.splice(0, other < 0 ? Infinity : other);
        answer = !line;
        text = parts.map((part) => part.text).join("\n\n");
      }
    }
    if (!text) return;
    const line = this.active!;
    line.answers += 1;
    line.told = true;
    this.telling = { answer, opened: false, heard: [], before: "" };
    // It is about an answer from before this one.
    if (answer) this.heard = undefined;
    this.setSilent(false);
    // Under the voice's own transcript, which may still be open.
    this.transcriptOpen = false;
    this.remember(text);
    this.saidAt = this.livelyAt = now;
    line.session!.say(text);
  }

  // Newer words are with the agent, in a turn that has not turned into work.
  private newerAnswerComes(now: number): boolean {
    if (this.turn.tools || this.unanswered.size === 0) return false;
    const since = Math.max(this.answersSince, ...this.unanswered.values());
    return now - since < JOIN_WAIT_MS;
  }

  // The newest text of a long turn, after a long silence.
  private update(now: number): string | null {
    if (!this.working || !this.readable()) return null;
    const since = Math.max(
      this.voiceAt,
      this.heardAt,
      this.saidAt,
      this.workingSince,
    );
    if (now - since < UPDATE_AFTER_MS) return null;
    const { newest, texts, said } = this.turn;
    if (!newest || said.has(newest.id)) return null;
    // The older ones are old news.
    for (const { id } of [...texts, newest]) said.add(id);
    return this.cut(this.deps.speakable(newest.text)) || null;
  }

  private cut(text: string): string {
    const whole = text.trim();
    return whole.length <= MAX_SPOKEN_CHARS
      ? whole
      : whole.slice(0, MAX_SPOKEN_CHARS) + CUT_MARK;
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

  private finishTurn(): void {
    const turn = this.turn;
    const readable = this.readable();
    this.turn = newTurn();
    this.answered(turn.ids);
    if (!readable || turn.interrupted) return;
    if (turn.error) {
      this.lineWaits("failed");
      return;
    }
    const left = turn.texts.filter(({ id }) => !turn.said.has(id));
    if (left.length > 0) {
      const text = this.cut(
        this.deps.speakable(left.map((t) => t.text).join("\n\n")),
      );
      if (text) this.answerWaits(text);
      else this.lineWaits("onScreen");
      return;
    }
    if (turn.mine && !turn.noUpdate && turn.texts.length === 0)
      this.lineWaits("failed");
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
