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
  SENTENCE_END,
  speechWeight,
  type CallEvent,
  type CallReason,
} from "../../shared/voice.ts";
import type { MicProblem } from "../mic-permission.ts";
import type { VoiceFailureKind } from "../voice-errors.ts";
import { endsWordOf, repeatsVoice, wordsOf } from "./echo.ts";
import type { MicSound, MicState } from "./mic-meter.ts";
import { turnMeter } from "./turn-numbers.ts";
import { TONE_MS } from "./wait-tone.ts";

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
// While the member waits for the agent, the tone comes back this often, from the
// start of one to the start of the next. After a reading it waits this long.
export const TONE_EVERY_MS = 5_000;
export const TONE_AFTER_VOICE_MS = 2_000;
// The microphone can hear the tone from the loudspeaker until this long after
// its end.
export const TONE_ECHO_MS = 500;
// The quiet between two readings.
export const VOICE_QUIET_MS = 700;
// Sound this long with no written words is noise, not the member.
export const NOISE_AFTER_MS = 4_000;
// Sound this long, pauses not counted, with no sign that the session hears it:
// the session is replaced. The same again in the new one: the bar says so.
export const NO_WORDS_MS = 5_000;
// A shorter sound is a key or a tap, and counts for nothing.
export const SOUND_RUN_MS = 300;
// After this long without sound the count starts again.
export const SOUND_FORGET_MS = 10_000;
// A failed replacement is tried again after this, and one that is deaf too.
export const REPLACE_RETRY_MS = 30_000;
// A turn that began and then gave no words and no sound for this long is over.
export const WORDS_LATE_MS = 3_000;
// Sound this long over a reading, with no sign that the session hears it, holds
// the reading.
export const HOLD_AFTER_MS = 1_500;
// Sound that is gone this soon after the hold can be the voice's own echo.
export const ECHO_GONE_MS = 500;
// After this many such holds the mic hears the voice: no more of them in the
// call.
export const ECHO_HOLDS = 3;
// A hold for sound ends after this: the room is loud.
export const HOLD_MAX_MS = 10_000;
// The microphone does not work for this long: the bar says so.
export const MIC_GONE_MS = 1_000;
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
// Away for this long: the call does not listen again without a press.
export const AUTO_BACK_MS = 600_000;
// A phone breaks a connection or a microphone track also a while after its page
// is shown again: this long, the call comes back from that too.
export const JUST_BACK_MS = 60_000;
// The call tries to come back for this long, and once each RETRY after a
// failure. A try that hangs is dropped after TRY.
export const BACK_LIMIT_MS = 15_000;
export const BACK_TRY_MS = 7_000;
export const BACK_RETRY_MS = 1_000;
// The same out of sight, where the network can be gone for minutes.
export const AWAY_RETRY_MS = 5_000;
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
  // heard until the connection is back or a new session takes over. stopped: the
  // page was away, and the call goes on only with a press (resume).
  phase: "connecting" | "live" | "reconnecting" | "stopped" | "ended";
  // When the call was first live, on the clock of deps.now(). A reconnect does
  // not change it.
  liveAt: number | null;
  // What the bar says while live. prompt: the agent waits for an OK on the
  // screen. noWords: sound goes in and no words come back, also from a second
  // session. noMic: the microphone gives no sound to the page.
  activity:
    "listening" | "working" | "speaking" | "prompt" | "noWords" | "noMic";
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
  // Sound above the noise, from the member's mic. at: when it was, on the clock
  // of deps.now(). A hidden page tells up to a second later.
  onSound(at: number): void;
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
  // The microphone, on each change. A session that takes over with one that
  // works says nothing.
  onMic(state: MicState): void;
  // Only for the report. Each measurement of the microphone while it works and
  // the member did not mute it.
  onLoud(sample: MicSound, at: number): void;
  onLevel(level: CallReason<"level">): void;
  onGoogleError(reason: CallReason<"googleError">): void;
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
  // All sound of the provider's voice is there. Not after a stop.
  onLoaded(seconds: number): void;
  // The sound ran out before the next piece came. Once at most, and not after a
  // stop.
  onGap(): void;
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
  // The time of day. The other clock can stand while a phone sleeps.
  wall(): number;
  // Gets the page's sound and microphone back after awayMs with none. press:
  // the browser wants a press for that. Waits while the browser asks the member
  // for the microphone, and rejects with a CallStartError when they refuse.
  wake(awayMs: number): Promise<CallReason<"woke">>;
  // The call stopped, so the microphone goes off, until resume().
  stopMic(): void;
  // The microphone that the call has can still give sound to a new session.
  micLive(): boolean;
  newId(): string;
  // Resolves when the session is ready to take sound.
  // signal: the call waits for it no more.
  connect(
    events: VoiceSessionEvents,
    signal: AbortSignal,
  ): Promise<VoiceSession>;
  // The member's words to the agent, marked as spoken. Rejects when the office
  // did not take them; a second call with the same id is safe. heard: an answer
  // was cut or not read, because the member spoke, and these are about the last
  // words of the agent that they heard ("": almost nothing on this call).
  send(text: string, clientMessageId: string, heard?: string): Promise<void>;
  read(text: string, events: ReadingEvents): Reading;
  // One soft note: the member was heard, or the agent still works.
  tone(): void;
  // Ends the note that sounds now.
  hush(): void;
  // Puts words that could not be sent into the agent's draft.
  draft(text: string): void;
  // An answer as it is read out: no code, no markdown, recording mode's
  // stand-ins. "" when nothing is left to say.
  speakable(text: string): string;
  line(kind: OfficeLine): string;
  // For the server log.
  note(event: CallEvent): void;
  // After each change of `view`.
  onChange(): void;
}

// A transcript is an echo only when it began while the voice sounded; a
// longer one also when it began this soon after.
const ECHO_TAIL_MS = 300;
const ECHO_TAIL_WORDS = 3;
// An echo is compared with what sounded in the member's turn, and with this
// many characters around it: a "yes" or "stop" can stand elsewhere in an answer.
const ECHO_BEFORE_CHARS = 80;
const ECHO_AFTER_CHARS = 40;
// A turn that begins this soon after the first sound of a reading can hold the
// end of one of its words.
export const ECHO_START_MS = 1_500;
// A shorter gap does not end a run of sound: speech has them between words.
const RUN_GAP_MS = 200;
// Nor does this one end the sound over a reading.
const OVER_GAP_MS = 500;
// The words of a long turn can come this long after the turn seems over: a
// deaf session is not left before that.
const LAST_WORDS_MS = 5_000;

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

// What the member says now, from the first sign of it at the provider to its
// words.
interface MemberTurn {
  began: number;
  // Where the reading was then.
  place: Place | null;
  // The words so far, without those of `taken`.
  said: string;
  // It gave nothing more for a while, since then. Its words can still come.
  late: number | null;
  // Words that already went on their way because it was late.
  taken: string;
  // It began while the microphone could hear the tone.
  inTone: boolean;
  // What had sounded of the reading when it began, in the first ECHO_START_MS
  // of it. Null at any other time.
  justSounded: string | null;
}

// Whether the session hears the member. replacing: it does not, and a new one
// opens. replaced: the new one has not shown yet that it hears. noWords: that
// one does not hear either, or did not open, and the bar says so.
type Hearing = "ok" | "replacing" | "replaced" | "noWords";

// Why a reading waits. sound: something sounds over it, with no sign that the
// session hears it; maybeEcho: the same, and it can still be the voice itself.
type Hold = "turn" | "maybeEcho" | "sound" | "mic";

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
  hold: { why: Hold; since: number } | null;
  // Its first sound, which is in the report. Null before it.
  soundedAt: number | null;
  // A turn in it was its own echo: the next ones do not hold it, and no sound
  // does.
  echoed: boolean;
  // A sound over it was its own: no sound holds it again.
  soundsOver: boolean;
}

// A place in a text that was read out.
interface Place {
  text: string;
  at: number;
}

// A moment on both clocks of CallDeps.
interface Moment {
  now: number;
  wall: number;
}

// Whether the call can go on in the page. away: the page is out of sight, and
// nobody is heard. returning: it gets its sound, its microphone and a new
// session. stopped: it waits for the member's press.
type Presence =
  | { at: "here" }
  // attempt: to get a new session out of sight, with the microphone that the
  // call has. Null when it only waits for the page. failed: one of them did.
  | { at: "away"; since: Moment; attempt: Attempt | null; failed: boolean }
  | {
      at: "returning";
      // How long there was no microphone.
      awayMs: number;
      // When it gives up. Null while the member may have a question of the
      // browser on the screen.
      until: number | null;
      attempt: Attempt;
    }
  | { at: "stopped" };

// One try to come back, from its last sign of progress; or the wait for the
// next one.
type Attempt =
  { step: "trying"; since: number } | { step: "waiting"; until: number };

// One voice session of the call.
interface Line {
  // Ends the try to open it.
  readonly aborter: AbortController;
  // Null while it opens.
  session: VoiceSession | null;
  // Turns of the member.
  exchanges: number;
  // Why it needs a successor.
  replace: CallReason<"replace"> | null;
  // It replaced another one and has not heard the member: when it asks for a
  // successor, that one waits until then. It could fail as fast.
  askFrom: number;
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

// The text from the start of the sentence that holds this place.
function fromSentence(text: string, at: number): string {
  let start = 0;
  for (const { length } of text.split(SENTENCE_END)) {
    if (start + length > at) break;
    start += length;
  }
  return text.slice(start);
}

// Whether it is time for the next try.
function isDue(attempt: Attempt, now: number): boolean {
  return attempt.step === "waiting"
    ? now >= attempt.until
    : now - attempt.since >= BACK_TRY_MS;
}

// No new session or press takes these away.
function endsReturn(end: CallEnd): boolean {
  return (
    end.kind === "mic" || (end.kind === "voice" && end.failure !== "failed")
  );
}

// The text after words that already went to the agent.
function withoutStart(text: string, taken: string): string {
  return taken && text.startsWith(taken)
    ? text.slice(taken.length).trim()
    : text;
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

  private presence: Presence = { at: "here" };
  // The page itself, on every device, and when it was last shown again.
  private hidden = false;
  private shownAt = -Infinity;
  // The last tick. A computer that sleeps has none.
  private tickedAt: Moment = { now: 0, wall: 0 };
  // livelyAt after a return out of sight, else null. While livelyAt still has
  // this value, nobody spoke and nothing was read since.
  private quietFrom: number | null = null;

  // The member's side. soundSince: the start of the sound that goes on now,
  // or of the wait for words in it.
  private soundSince = -Infinity;
  private soundAt = -Infinity;
  private memberTurn: MemberTurn | null = null;
  // Only for the report.
  private readonly turnMeter = turnMeter();
  private heardAt = -Infinity;
  private wordsAt = -Infinity;
  private words: string[] = [];

  // Whether they are heard. unheardMs: the sound since the last sign of it, as
  // the sum of its runs. run: the one that goes on, and how much of it is in
  // the sum.
  private hearing: Hearing = "ok";
  private unheardMs = 0;
  private run: { from: number; counted: number } | null = null;
  private replacedAt = -Infinity;
  // Sound over the reading, with no sign of hearing.
  private overSince: number | null = null;
  private echoHolds = 0;
  // A hold came to its limit: sound holds nothing until the next sign.
  private loudRoom = false;
  private mic: { state: MicState; since: number } = {
    state: "ok",
    since: -Infinity,
  };

  // When the member last spoke, or may have.
  private spokeAt = -Infinity;

  // What is read out. voiceAt: when it last sounded; saidAt: when the last
  // reading began or ended.
  private telling: Telling | null = null;
  private voiceAt = -Infinity;
  private saidAt = -Infinity;
  private lastPlace: Place | null = null;
  // The tone. toneDue: one is to come, for the member's last words. toneInMic:
  // from when until when the microphone can hear the last one, and whether a
  // sound went on before it. toneMisheard: the session took it for the member,
  // so it does not come back until their next words.
  private toneDue = false;
  private toneAt = -Infinity;
  private toneInMic = {
    from: -Infinity,
    until: -Infinity,
    overSound: false,
  };
  private toneMisheard = false;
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
    this.tickedAt = this.moment();
    if (agent.prompt) this.lines.push(this.deps.line("prompt"));
    this.deps.note({ name: "start" });
    this.open();
    this.show();
  }

  tick(): void {
    if (this.ended) return;
    const now = this.deps.now();
    if (this.slept()) this.stop();
    this.tickedAt = this.moment();
    this.trackSound(now);
    this.noteFirstSound();
    this.settleMemberTurn(now);
    this.holdForSound(now);
    this.settleHold(now);
    this.flushWords(now);
    this.retrySend(now);
    this.settleTurn(now);
    this.trackReturn(now);
    if (this.active && this.presence.at === "here") {
      if (this.isOver(now)) {
        this.finish({ kind: "hungUp" });
        return;
      }
      this.checkHearing(now);
      this.speak(now);
      this.playTone(now);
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
          const text = entry.metadata?.callText ?? entry.content;
          turn.newest = { id: entry.id, text };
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
    this.ending = this.toneMisheard = false;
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
    this.deps.note({ name: "mute", reason: muted ? "on" : "off" });
    this.muteSession();
    this.soundAt = -Infinity;
    this.run = this.overSince = null;
    // They get as long to see that it works again.
    this.mic.since = this.deps.now();
    this.deps.onChange();
  }

  hangUp(): void {
    this.finish({ kind: "hungUp" });
  }

  // pauses: this device lets no call go on in a page that is out of sight.
  pageHidden(pauses: boolean): void {
    this.hidden = true;
    if (this.ended) return;
    const { at } = this.presence;
    if (at === "returning" || (at === "here" && pauses)) this.goAway();
    this.show();
  }

  pageShown(): void {
    this.hidden = false;
    this.shownAt = this.deps.now();
    if (this.ended || this.presence.at !== "away") return;
    const awayMs = this.since(this.presence.since);
    if (awayMs >= AUTO_BACK_MS) this.stop();
    else this.comeBack(awayMs);
    this.show();
  }

  // The member's press on a stopped call. The page has asked for the microphone
  // in it.
  resume(): void {
    if (this.ended || this.presence.at !== "stopped") return;
    this.shownAt = this.deps.now();
    this.comeBack(0, true);
    this.show();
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
    this.hushTone();
    this.telling?.reading?.stop();
    this.telling = null;
    this.deps.note({ name: "end", reason: end.kind });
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
    this.dropOpening();
    this.deps.onChange();
  }

  private show(): void {
    if (this.ended) return;
    const now = this.deps.now();
    const activity = this.micGone(now)
      ? "noMic"
      : this.prompt
        ? "prompt"
        : now - this.voiceAt < VOICE_QUIET_MS
          ? "speaking"
          : this.hearing === "noWords"
            ? "noWords"
            : this.working
              ? "working"
              : "listening";
    const { view, active } = this;
    const heard =
      this.presence.at === "here" &&
      active !== null &&
      !active.lost &&
      !active.linkDown;
    const liveAt = view.liveAt ?? (heard ? now : null);
    if (view.liveAt === null && heard) this.deps.note({ name: "live" });
    const phase =
      this.presence.at === "stopped"
        ? "stopped"
        : heard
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

  // ----- a page that goes away and comes back -----

  private moment(): Moment {
    return { now: this.deps.now(), wall: this.deps.wall() };
  }

  // The device slept with the call in a page that is out of sight: as after
  // that time away, it does not listen again without a press.
  private slept(): boolean {
    const { at } = this.presence;
    return (
      this.hidden &&
      (at === "here" || at === "away") &&
      this.since(this.tickedAt) >= AUTO_BACK_MS
    );
  }

  private since(moment: Moment): number {
    return Math.max(
      this.deps.now() - moment.now,
      this.deps.wall() - moment.wall,
    );
  }

  // The old session stays, with no sound: the member's last words can still
  // come from it. tryAt: when the call tries to get a new one out of sight. Null
  // on a device where no call goes on there.
  private goAway(tryAt: number | null = null): void {
    this.leave({
      at: "away",
      since: this.moment(),
      attempt: tryAt === null ? null : { step: "waiting", until: tryAt },
      failed: false,
    });
  }

  private comeBack(awayMs: number, pressed = false): void {
    const now = this.deps.now();
    this.deps.note({ name: "back" });
    this.leave({
      at: "returning",
      awayMs,
      until: pressed ? null : now + BACK_LIMIT_MS,
      attempt: { step: "trying", since: now },
    });
    this.wakePage();
  }

  private stop(): void {
    this.leave({ at: "stopped" });
    this.keepHearing();
    this.active?.session!.end();
    this.active = null;
    this.deps.stopMic();
    this.deps.note({ name: "stopped" });
  }

  private leave(next: Presence): void {
    this.presence = next;
    this.hushTone();
    this.dropOpening();
    this.muteSession();
    this.setAside();
  }

  private dropOpening(): void {
    this.opening?.aborter.abort();
    this.opening?.session?.end();
    this.opening = null;
  }

  private muteSession(): void {
    this.active?.session!.setMuted(
      this.view.muted || this.presence.at !== "here",
    );
  }

  private trackReturn(now: number): void {
    const { presence } = this;
    if (presence.at === "away") {
      if (this.since(presence.since) >= AUTO_BACK_MS) this.stop();
      else if (presence.attempt && isDue(presence.attempt, now)) {
        this.dropOpening();
        // Nobody opens the microphone of a page that is out of sight.
        if (!this.deps.micLive()) presence.attempt = null;
        else {
          presence.attempt = { step: "trying", since: now };
          this.open();
        }
      }
      return;
    }
    if (presence.at === "here") {
      // The phone ended the track after all. Nobody opens the microphone of a
      // page that is out of sight again: that waits until it is shown.
      if (this.mic.state === "ended" && !this.hidden && this.justBack())
        this.comeBack(0);
      return;
    }
    if (presence.at === "stopped" || presence.until === null) return;
    if (now >= presence.until) this.stop();
    else if (isDue(presence.attempt, now)) {
      this.dropOpening();
      presence.attempt = { step: "trying", since: now };
      this.wakePage();
    }
  }

  // First the page's sound and microphone, then a new session: after a sleep,
  // the state of the old one proves nothing.
  private wakePage(): void {
    const { presence } = this;
    if (presence.at !== "returning") return;
    const { attempt } = presence;
    const isOld = () =>
      this.ended || this.presence !== presence || presence.attempt !== attempt;
    this.deps.wake(presence.awayMs).then(
      (woke) => {
        if (isOld()) return;
        this.deps.note({ name: "woke", reason: woke });
        if (woke === "press") this.stop();
        else {
          const now = this.deps.now();
          presence.until ??= now + BACK_LIMIT_MS;
          presence.attempt = { step: "trying", since: now };
          this.open();
        }
        this.show();
      },
      (error: unknown) => {
        if (isOld()) return;
        if (error instanceof CallStartError) this.finish(error.end);
        else this.stop();
        this.show();
      },
    );
  }

  private justBack(): boolean {
    return this.deps.now() - this.shownAt < JUST_BACK_MS;
  }

  // The session is gone, and no other one is there.
  private connectionGone(): void {
    if (!this.hidden && !this.justBack()) {
      this.finish({ kind: "connection" });
      return;
    }
    if (this.keepHearing()) this.cutTelling();
    if (!this.hidden) this.comeBack(0);
    else {
      // One that opened out of sight and broke at once is a failed try.
      const now = this.deps.now();
      const broke =
        this.quietFrom !== null && now - this.replacedAt < AWAY_RETRY_MS;
      this.goAway(broke ? now + AWAY_RETRY_MS : now);
    }
  }

  // The reading stops where it is, and nobody spoke over it. What is left of it
  // waits, from the start of its sentence. A reading that is only held would
  // not live through the sleep of a phone, which breaks off its sound.
  private setAside(): void {
    const { telling } = this;
    if (!telling) return;
    const at = telling.reading?.position() ?? 0;
    this.telling = null;
    this.deps.note({ name: "readEnd", reason: "aside" });
    telling.reading?.stop();
    this.saidAt = this.deps.now();
    if (at > 0) this.lastPlace = { text: telling.text, at };
    if (at === 0 || telling.line) {
      this.putBack(telling);
      return;
    }
    this.heardUpTo(telling.text, at);
    const text = fromSentence(telling.text, at);
    if (text.trim()) this.answers.unshift({ text, line: false });
  }

  // ----- the voice session -----

  private open(): void {
    const line: Line = {
      aborter: new AbortController(),
      session: null,
      exchanges: 0,
      replace: null,
      askFrom: -Infinity,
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
      onSound: heard((at) => this.sound(at)),
      onHearing: heard((text) => this.hears(text)),
      onWords: heard((text) => this.hearsTurn(text)),
      onLink: (up) => {
        if (line === this.active && !this.ended && line.linkDown === up)
          this.deps.note({ name: "link", reason: up ? "up" : "down" });
        line.linkDown = !up;
        this.show();
      },
      onReplace: () => {
        // The provider ends it soon, so no other reason takes this one's place.
        line.replace = "asked";
        if (line === this.active && !this.ended && this.presence.at === "here")
          this.openNext();
      },
      onMic: heard((state) => {
        this.mic = { state, since: this.deps.now() };
        this.deps.note({ name: "mic", reason: state });
      }),
      onLoud: heard((sample, at) => {
        if (!this.hearsTone(at)) this.turnMeter.sample(at, sample);
      }),
      onLevel: heard((level) =>
        this.deps.note({ name: "level", reason: level }),
      ),
      // Also of a session that is not in use yet.
      onGoogleError: (reason) => {
        if (!this.ended) this.deps.note({ name: "googleError", reason });
      },
      onLost: () => {
        line.lost = true;
        if (line === this.active && !this.ended) this.activeLost();
        this.show();
      },
    };
    this.deps.connect(events, line.aborter.signal).then(
      (session) => {
        if (this.ended || this.opening !== line) {
          session.end();
          return;
        }
        line.session = session;
        if (line.lost) this.openFailed({ kind: "connection" });
        else if (
          !this.active ||
          this.active.lost ||
          this.presence.at === "returning"
        )
          this.activate(line);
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
    const now = this.deps.now();
    // A sound that goes on is new to this session. One that nobody hears must
    // still count as going on.
    this.soundSince = now;
    this.forgetSound();
    this.replacedAt = now;
    if (this.hearing === "replacing") this.hearing = "replaced";
    // It tells when it has no sound from the microphone.
    this.mic = { state: "ok", since: now };
    if (old) {
      this.deps.note({ name: "swap" });
      line.askFrom = now + REPLACE_RETRY_MS;
    } else this.livelyAt = now;
    if (this.presence.at !== "here") {
      // As at the start of a call: what was before the sleep counts no more.
      const quiet = this.livelyAt === this.quietFrom;
      // A connection that breaks again and again must not keep a call that
      // nobody uses.
      if (this.presence.at !== "away" || !quiet) this.livelyAt = now;
      this.quietFrom = this.presence.at === "away" ? this.livelyAt : null;
      this.presence = { at: "here" };
      this.hearing = "ok";
      this.replaceNotBefore = -Infinity;
    }
    this.muteSession();
    line.session!.activate();
    old?.session!.end();
  }

  private openFailed(end: CallEnd): void {
    this.opening?.session?.end();
    this.opening = null;
    const { active, presence } = this;
    // Out of sight there can be a hundred of them: one is enough in the report.
    if (presence.at !== "away" || !presence.failed)
      this.deps.note({ name: "openFailed" });
    if (presence.at === "returning" || presence.at === "away") {
      if (presence.at === "away") presence.failed = true;
      const wait = presence.at === "away" ? AWAY_RETRY_MS : BACK_RETRY_MS;
      if (endsReturn(end)) this.finish(end);
      else
        presence.attempt = { step: "waiting", until: this.deps.now() + wait };
    } else if (!active) this.finish(end);
    else if (active.lost) this.connectionGone();
    else {
      this.replaceNotBefore = this.deps.now() + REPLACE_RETRY_MS;
      // For a deaf one, new sound asks again.
      if (active.replace === "deaf") active.replace = null;
      if (this.hearing === "replacing") this.nobodyHears();
    }
  }

  // A session that takes its place, if any, takes over at once.
  private activeLost(): void {
    this.deps.note({ name: "lost" });
    // Nothing to end. What it had written of the member's turn goes in tick().
    if (this.presence.at !== "here") return;
    const { opening } = this;
    // One that was on its way when the network went can hang. Out of sight the
    // call makes a new try.
    if (!opening || opening.lost || (this.hidden && !opening.session))
      this.connectionGone();
    else if (opening.session) this.activate(opening);
  }

  // The new session opens at once, and waits for a quiet moment to take over.
  // In the place of a deaf one it does not wait: nothing is lost.
  private replaceSession(now: number): void {
    const { opening } = this;
    const active = this.active!;
    if (opening?.session) {
      if (opening.lost) this.openFailed({ kind: "connection" });
      else if (!this.wordsCome(now) && (this.quiet(now) || this.isDeaf()))
        this.activate(opening);
      return;
    }
    if (active.exchanges >= EXCHANGES_PER_SESSION)
      active.replace ??= "exchanges";
    if (active.replace) this.openNext();
  }

  private openNext(): void {
    const now = this.deps.now();
    if (this.opening || now < this.replaceNotBefore) return;
    const { replace, askFrom } = this.active!;
    if (replace === "asked" && now < askFrom) return;
    // A deaf one was noted when it was found.
    if (replace && replace !== "deaf")
      this.deps.note({ name: "replace", reason: replace });
    this.open();
  }

  private isDeaf(): boolean {
    return this.hearing === "replacing" || this.hearing === "noWords";
  }

  // The session can still give the words of a turn. They would go with it.
  private wordsCome(now: number): boolean {
    const turn = this.memberTurn;
    return (
      turn !== null && (turn.late === null || now - turn.late < LAST_WORDS_MS)
    );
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

  private sound(at: number): void {
    if (this.view.muted) return;
    if (this.hearsTone(at)) return;
    this.noteVoice(this.deps.now());
    if (at - this.soundAt >= MEMBER_QUIET_MS) this.soundSince = at;
    if (at - this.soundAt >= SOUND_FORGET_MS) this.unheardMs = 0;
    if (at - this.soundAt > RUN_GAP_MS) this.run = null;
    this.soundAt = at;
    // The voice's own sound in the mic says nothing about the session.
    if (at - this.voiceAt < VOICE_QUIET_MS) {
      this.run = null;
      return;
    }
    this.run ??= { from: at, counted: 0 };
    const long = at - this.run.from;
    if (long < SOUND_RUN_MS) return;
    this.unheardMs += long - this.run.counted;
    this.run.counted = long;
  }

  // What the microphone heard then can be the tone from the loudspeaker.
  private hearsTone(at: number): boolean {
    const { from, until, overSound } = this.toneInMic;
    return at > from && at < until && !overSound;
  }

  private forgetSound(): void {
    this.unheardMs = 0;
    this.run = this.overSince = null;
  }

  // text: "" when the member begins.
  private hears(text: string): void {
    const now = this.deps.now();
    const open = this.memberTurn;
    // The next turn begins, and this one got no end.
    if (text === "" && open?.said && open.late === null)
      this.leaveTurn(open, now);
    const turn = this.beginsTurn(now, text === "");
    turn.said = withoutStart(text.trim(), turn.taken);
    turn.late = null;
    this.heardAt = this.livelyAt = now;
    this.isHeard();
    if (turn.said) this.soundSince = now;
  }

  private hearsTurn(text: string): void {
    const now = this.deps.now();
    const turn = this.beginsTurn(now);
    this.memberTurn = null;
    this.noteHeard();
    this.isHeard();
    this.soundSince = now;
    this.active!.exchanges += 1;
    turn.said = withoutStart(text.trim(), turn.taken);
    this.takeWords(turn, turn.late === null ? "sent" : "late");
  }

  // The words of a turn go to the agent, unless they are the voice's own.
  private takeWords(turn: MemberTurn, as: "sent" | "late"): void {
    const now = this.deps.now();
    const words = turn.said;
    if (!words) {
      if (!turn.taken) this.deps.note({ name: "words", reason: "empty" });
      this.gaveNoWords(turn);
      this.goOnAfterTurn();
      return;
    }
    turn.said = "";
    turn.taken = `${turn.taken} ${words}`.trim();
    if (this.isEcho(words, turn)) {
      this.deps.note({ name: "words", reason: "echo" });
      if (this.telling) this.telling.echoed = true;
      this.goOnAfterTurn();
      return;
    }
    this.deps.note({ name: "words", reason: as });
    this.cutTelling();
    this.heardAt = this.wordsAt = this.livelyAt = now;
    this.words.push(words);
    this.ending = this.toneMisheard = false;
    this.toneDue = true;
  }

  // The session goes, and the member's turn has no end yet. True when words of
  // theirs are kept.
  private keepHearing(): boolean {
    const turn = this.memberTurn;
    this.memberTurn = null;
    this.noteHeard();
    if (!turn?.said || this.isEcho(turn.said, turn)) return false;
    this.deps.note({ name: "words", reason: "late" });
    this.wordsAt = this.deps.now();
    this.words.push(turn.said);
    this.ending = this.toneMisheard = false;
    return true;
  }

  // The turn that goes on, or a new one: words that come late belong to the
  // turn that began before them. A new one began with the sound, before its
  // first written word. What is read out waits at once, also before its first
  // sound: whether the member speaks over it shows only when their words are
  // there.
  private beginsTurn(now: number, anew = false): MemberTurn {
    const open = this.memberTurn;
    if (open && !(anew && open.late !== null)) return open;
    this.noteVoice(now);
    const turn: MemberTurn = {
      began: now - this.soundAt < MEMBER_QUIET_MS ? this.soundSince : now,
      place: this.place(),
      said: "",
      late: null,
      taken: "",
      inTone: now < this.toneInMic.until,
      justSounded: this.justSounded(now),
    };
    this.memberTurn = turn;
    this.deps.note({ name: "turn" });
    const { telling } = this;
    this.turnMeter.began(
      now,
      telling?.soundedAt == null ? null : now - telling.soundedAt,
      Boolean(telling?.hold),
    );
    if (this.telling && !this.telling.echoed) this.hold("turn");
    return turn;
  }

  // A turn that gave no words and no sound for a while. What it has goes now:
  // its end may never come.
  private settleMemberTurn(now: number): void {
    const turn = this.memberTurn;
    if (turn && turn.late === null && !this.turnGoesOn(now))
      this.leaveTurn(turn, now);
  }

  private leaveTurn(turn: MemberTurn, now: number): void {
    turn.late = now;
    this.noteHeard();
    if (turn.said) this.takeWords(turn, "late");
    else this.gaveNoWords(turn);
  }

  // At the first end of a turn. Its words can still come late.
  private noteHeard(): void {
    const numbers = this.turnMeter.take(this.deps.now());
    if (numbers) this.deps.note({ name: "heard", ...numbers });
  }

  // It was the tone, not the member.
  private gaveNoWords(turn: MemberTurn): void {
    if (turn.inTone && !turn.taken) this.toneMisheard = true;
  }

  // The session hears the member.
  private isHeard(): void {
    this.hearing = "ok";
    this.active!.askFrom = -Infinity;
    this.loudRoom = false;
    this.forgetSound();
    this.hushTone();
  }

  private justSounded(now: number): string | null {
    const { telling } = this;
    const at = telling?.reading?.position() ?? 0;
    if (
      !telling ||
      telling.soundedAt === null ||
      now - telling.soundedAt > ECHO_START_MS ||
      at === 0
    )
      return null;
    // The word at the place counts whole.
    const rest = /^[\p{L}\p{M}\p{N}]*/u.exec(telling.text.slice(at))![0];
    return telling.text.slice(0, at) + rest;
  }

  private isEcho(
    words: string,
    { began, place: at, justSounded }: MemberTurn,
  ): boolean {
    if (!at) return false;
    const after = began - this.voiceAt;
    const tail = wordsOf(words).length >= ECHO_TAIL_WORDS ? ECHO_TAIL_MS : 0;
    if (after > tail) return false;
    if (justSounded !== null && endsWordOf(words, justSounded)) return true;
    const place = this.place();
    const end = place?.text === at.text ? place.at : at.at;
    return repeatsVoice(words, [
      at.text.slice(
        Math.max(0, at.at - ECHO_BEFORE_CHARS),
        end + ECHO_AFTER_CHARS,
      ),
    ]);
  }

  // The words of a turn come a while after its sound.
  private turnGoesOn(now: number): boolean {
    return (
      this.memberTurn?.late === null &&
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

  // Not only at a tick: that comes once a second in a hidden page, and sound and
  // Google's events come between two of them.
  private noteVoice(now: number): void {
    if (!this.telling?.reading?.sounding()) return;
    this.voiceAt = this.livelyAt = now;
    this.lastPlace = this.place();
  }

  private trackSound(now: number): void {
    this.noteVoice(now);
    // The voice's own sound in the mic is not a member with no words.
    if (now - this.voiceAt < VOICE_QUIET_MS) this.soundSince = now;
    if (this.memberSpeaks(now)) this.spokeAt = now;
  }

  // A session that hears gives a sign soon after the member begins, long before
  // their words. Much sound with no sign: it is deaf.
  private checkHearing(now: number): void {
    if (
      this.turnGoesOn(now) ||
      this.unheardMs < NO_WORDS_MS ||
      now - this.soundAt >= SOUND_FORGET_MS
    )
      return;
    if (this.hearing === "ok") this.replaceDeaf();
    else if (this.hearing === "replaced") this.nobodyHears();
    else if (
      this.hearing === "noWords" &&
      now - this.replacedAt >= REPLACE_RETRY_MS
    ) {
      this.replacedAt = now;
      this.replaceDeaf();
    }
  }

  private replaceDeaf(): void {
    if (this.hearing === "ok") this.hearing = "replacing";
    this.forgetSound();
    this.deps.note({ name: "replace", reason: "deaf" });
    this.active!.replace ??= "deaf";
    this.openNext();
    // The last one that failed was a moment ago.
    if (!this.opening && this.hearing === "replacing") this.nobodyHears();
  }

  private nobodyHears(): void {
    this.hearing = "noWords";
    this.forgetSound();
    this.deps.note({ name: "noWords" });
  }

  // The member did not mute it, and it gives nothing for a while.
  private micGone(now: number): boolean {
    return (
      this.mic.state !== "ok" &&
      !this.view.muted &&
      now - this.mic.since >= MIC_GONE_MS
    );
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
        this.deps.note({ name: "sent" });
        this.sendNext();
      },
      () => {
        this.sending = false;
        this.deps.note({ name: "sendFailed" });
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

  private hold(why: Hold): void {
    const { telling } = this;
    if (!telling) return;
    const { hold } = telling;
    if (!hold || why === "mic")
      this.deps.note({
        name: "hold",
        reason: why === "maybeEcho" ? "sound" : why,
      });
    if (!hold) {
      this.turnMeter.held(this.deps.now());
      telling.reading?.pause();
    }
    telling.hold = { why, since: hold?.since ?? this.deps.now() };
  }

  private goOn(reason: CallReason<"goOn">): void {
    const { telling } = this;
    if (!telling?.hold) return;
    telling.hold = null;
    this.overSince = null;
    this.deps.note({ name: "goOn", reason });
    telling.reading?.resume();
  }

  private noteFirstSound(): void {
    const { telling } = this;
    if (!telling || telling.soundedAt !== null || !telling.reading?.sounding())
      return;
    telling.soundedAt = this.deps.now();
    this.deps.note({ name: "sound" });
  }

  // The member's turn held no words, or an echo.
  private goOnAfterTurn(): void {
    if (this.telling?.hold?.why === "turn") this.goOn("turn");
  }

  // A session that hears the member gives a sign of it in half a second. Sound
  // over a reading with no sign is the voice's own, a noise, or a member whom
  // nobody hears. The hold shows which: the voice's own ends with it.
  private holdForSound(now: number): void {
    const { telling } = this;
    if (
      !telling?.reading?.sounding() ||
      this.turnGoesOn(now) ||
      now - this.soundAt >= OVER_GAP_MS
    ) {
      this.overSince = null;
      return;
    }
    this.overSince ??= now;
    if (
      now - this.overSince >= HOLD_AFTER_MS &&
      !telling.echoed &&
      !telling.soundsOver &&
      !this.loudRoom &&
      this.echoHolds < ECHO_HOLDS
    )
      this.hold("maybeEcho");
  }

  private settleHold(now: number): void {
    const { telling } = this;
    if (telling && telling.hold?.why !== "mic" && this.micGone(now))
      this.hold("mic");
    if (!telling?.hold) return;
    const { why, since } = telling.hold;
    const quietFor = now - this.soundAt;
    switch (why) {
      case "turn":
        // A turn with no end, no words and no sound does not hold it for good.
        if (!this.turnGoesOn(now)) this.goOn("turn");
        break;
      case "mic":
        if (!this.micGone(now) && this.memberDone(now)) this.goOn("mic");
        break;
      case "maybeEcho":
        if (this.soundAt > since + ECHO_GONE_MS) {
          this.hold("sound");
          if (this.hearing === "ok") this.replaceDeaf();
        } else if (now - since >= MEMBER_QUIET_MS) {
          telling.soundsOver = true;
          this.echoHolds += 1;
          this.goOn("quiet");
        }
        break;
      case "sound":
        // Not memberDone(): that one takes a long sound for a noise.
        if (quietFor >= MEMBER_DONE_MS) this.goOn("quiet");
        else if (now - since >= HOLD_MAX_MS) {
          this.loudRoom = true;
          this.goOn("limit");
        }
        break;
    }
  }

  // The member spoke over it.
  private cutTelling(): void {
    const { telling } = this;
    if (!telling) return;
    const at = telling.reading?.position() ?? 0;
    this.telling = null;
    this.deps.note({ name: "cut" });
    telling.reading?.stop();
    if (at === 0) {
      this.putBack(telling);
      return;
    }
    if (telling.line) return;
    this.spokenOver = true;
    this.heardUpTo(telling.text, at);
  }

  // Nothing of it was heard: it waits, for the newer answer too.
  private putBack({ text, line, update }: Telling): void {
    if (line) this.lines.unshift(text);
    else if (update) this.takeBack(text, update);
    else this.answers.unshift({ text, line: false });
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
      !this.voiceQuiet(now) ||
      this.micGone(now)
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
      hold: null,
      soundedAt: null,
      echoed: false,
      soundsOver: false,
    };
    this.telling = telling;
    this.deps.note({ name: "read" });
    this.toneDue = false;
    this.hushTone();
    this.saidAt = this.livelyAt = this.deps.now();
    telling.reading = this.deps.read(text, {
      onBrowserVoice: () => {
        if (this.telling === telling) this.setVoice("browser");
      },
      onLoaded: (seconds) => {
        if (this.telling === telling)
          this.deps.note({
            name: "loaded",
            seconds: Math.round(seconds * 10) / 10,
          });
      },
      onGap: () => {
        if (this.telling === telling) this.deps.note({ name: "gap" });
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
    this.deps.note({ name: "readEnd", reason: whole ? "whole" : "broken" });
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
    if (voice !== "own") this.deps.note({ name: "voice", reason: voice });
    this.deps.onChange();
  }

  // When the member is done and nothing is ready to read: once for their words,
  // and then again and again while the agent works on them.
  private playTone(now: number): void {
    if (
      this.telling ||
      this.words.length > 0 ||
      !this.memberDone(now) ||
      !(this.toneDue || this.toneComesBack(now))
    )
      return;
    this.toneDue = false;
    this.toneAt = now;
    this.toneInMic = {
      from: now,
      until: now + TONE_MS + TONE_ECHO_MS,
      overSound: now - this.soundAt < MEMBER_QUIET_MS,
    };
    this.deps.tone();
  }

  // Not for work that the member did not ask for, and only while the bar says
  // that the agent works.
  private toneComesBack(now: number): boolean {
    const { phase, activity } = this.view;
    return (
      phase === "live" &&
      activity === "working" &&
      this.unanswered.size > 0 &&
      !this.toneMisheard &&
      now - Math.max(this.toneAt, ...this.unanswered.values()) >=
        TONE_EVERY_MS &&
      now - Math.max(this.voiceAt, this.saidAt) >= TONE_AFTER_VOICE_MS
    );
  }

  private hushTone(): void {
    const now = this.deps.now();
    if (now - this.toneAt >= TONE_MS) return;
    const { toneInMic } = this;
    toneInMic.until = Math.min(toneInMic.until, now + TONE_ECHO_MS);
    this.deps.hush();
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
    // With no gap for a text that is only code or chat only.
    const readable = texts.filter(({ text }) => this.deps.speakable(text));
    return this.cut(
      this.deps.speakable(readable.map(({ text }) => text).join("\n\n")),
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
    const turn = this.memberTurn;
    return (
      this.words.length > 0 ||
      this.unanswered.size > 0 ||
      Boolean(turn?.said && !this.isEcho(turn.said, turn))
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
