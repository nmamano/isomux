// The mic and read aloud (tasks 4481e64b, 29f0c0b1): what each uses, the
// limits the recorder and the transcribe route share, and the route wire
// shapes. Browser stays the default. With Google or OpenAI, the browser
// records a clip and the office server sends it on with the member's key for
// that provider (server/voice-key.ts, server/routes/handlers/voice.ts).

import type { EnvVariableSource } from "./types.ts";

export const VOICE_INPUTS = ["browser", "google", "openai"] as const;
export type VoiceInput = (typeof VOICE_INPUTS)[number];

export function isVoiceInput(value: unknown): value is VoiceInput {
  return (VOICE_INPUTS as readonly unknown[]).includes(value);
}

// The provider that writes down what this mic records; null for the browser's
// own recognizer, which records no clip.
export function recordingProvider(input: VoiceInput): VoiceProvider | null {
  return input === "browser" ? null : input;
}

// OpenAI's file limit for /v1/audio/transcriptions. Google takes more.
export const MAX_VOICE_AUDIO_BYTES = 25 * 1024 * 1024;

// The recorder stops itself here and transcribes what it has. OpenAI's docs
// name no duration cap (2026-10-21), but its transcribe models were reported
// to refuse clips over 1400 s, so this stays under that.
export const VOICE_MAX_RECORDING_MS = 20 * 60 * 1000;

// The file types OpenAI's speech-to-text guide lists (2026-10-21). OpenAI
// reads the type from the file name, so the route forwards only these.
export const VOICE_AUDIO_EXTENSIONS = [
  "mp3",
  "mp4",
  "mpeg",
  "mpga",
  "m4a",
  "wav",
  "webm",
] as const;
export type VoiceAudioExtension = (typeof VOICE_AUDIO_EXTENSIONS)[number];

export const VOICE_TRANSCRIBE_MODEL = "gpt-transcribe";
export const GOOGLE_TRANSCRIBE_MODEL = "gemini-transcribe-1";

// The variable the voice routes spend. OPENAI_API_KEY counts only when it is
// set anyway: setting it makes Codex agents sign in with it (Nil,
// 2026-10-21), so the Voice tab asks for the voice key only.
export const VOICE_KEY_NAME = "OPENAI_VOICE_API_KEY";
export const FALLBACK_VOICE_KEY_NAME = "OPENAI_API_KEY";

// Google's key (task 29f0c0b1), in the same way: a member who
// sets GEMINI_API_KEY for an agent needs no second key.
export const GOOGLE_VOICE_KEY_NAME = "GEMINI_VOICE_API_KEY";
export const FALLBACK_GOOGLE_VOICE_KEY_NAME = "GEMINI_API_KEY";

export const VOICE_PROVIDERS = ["google", "openai"] as const;
export type VoiceProvider = (typeof VOICE_PROVIDERS)[number];

export function isVoiceProvider(value: unknown): value is VoiceProvider {
  return (VOICE_PROVIDERS as readonly unknown[]).includes(value);
}

// The names each provider's key is read from, in order.
export const VOICE_KEY_NAMES = {
  openai: [VOICE_KEY_NAME, FALLBACK_VOICE_KEY_NAME],
  google: [GOOGLE_VOICE_KEY_NAME, FALLBACK_GOOGLE_VOICE_KEY_NAME],
} as const satisfies Record<VoiceProvider, readonly [string, string]>;
export type VoiceKeyName = (typeof VOICE_KEY_NAMES)[VoiceProvider][number];

// Whether a key from this source can reach the provider: a secret's value stays
// with the secret proxy, so the voice routes cannot send it.
export function voiceKeySourceUsable(
  source: EnvVariableSource | null,
): boolean {
  return (
    source !== null && source !== "member_secret" && source !== "office_secret"
  );
}

// GET /api/voice (voice.status). For each provider, which variable holds the
// caller's key and where it comes from; null when none is set. A secret source
// is reported as such: the voice routes cannot use a secret's value.
export interface VoiceKeyStatus {
  source: EnvVariableSource;
  name: VoiceKeyName;
}
export interface VoiceStatusRes {
  keys: Record<VoiceProvider, VoiceKeyStatus | null>;
}

// POST /api/voice/transcribe (voice.transcribe): form data with `audio`, and
// optionally `provider` (a VoiceProvider, "openai" when absent), `language`
// and any number of `keywords`.
export interface VoiceTranscribeRes {
  text: string;
}

// Read aloud: the browser's own voices, or a provider's through the office
// server.
export const VOICE_OUTPUTS = ["browser", "google", "openai"] as const;
export type VoiceOutput = (typeof VOICE_OUTPUTS)[number];

export function isVoiceOutput(value: unknown): value is VoiceOutput {
  return (VOICE_OUTPUTS as readonly unknown[]).includes(value);
}

// Each provider's voices: Google's speech generation guide (2026-12-22), and
// OpenAI's realtime guide (2026-12-24), which advises the first two. The UI
// shows the names as they are. No name is in both lists: a record holds one
// name, of either provider.
const GOOGLE_VOICE_NAMES = [
  "Achernar",
  "Achird",
  "Algenib",
  "Algieba",
  "Alnilam",
  "Aoede",
  "Autonoe",
  "Callirrhoe",
  "Charon",
  "Despina",
  "Enceladus",
  "Erinome",
  "Fenrir",
  "Gacrux",
  "Iapetus",
  "Kore",
  "Laomedeia",
  "Leda",
  "Orus",
  "Puck",
  "Pulcherrima",
  "Rasalgethi",
  "Sadachbia",
  "Sadaltager",
  "Schedar",
  "Sulafat",
  "Umbriel",
  "Vindemiatrix",
  "Zephyr",
  "Zubenelgenubi",
] as const;
const OPENAI_VOICE_NAMES = [
  "marin",
  "cedar",
  "alloy",
  "ash",
  "ballad",
  "coral",
  "echo",
  "sage",
  "shimmer",
  "verse",
] as const;
export const VOICE_NAMES = {
  google: GOOGLE_VOICE_NAMES,
  openai: OPENAI_VOICE_NAMES,
} as const satisfies Record<VoiceProvider, readonly string[]>;
export type VoiceNameOf<P extends VoiceProvider> =
  (typeof VOICE_NAMES)[P][number];
export type VoiceName = VoiceNameOf<VoiceProvider>;

export function isVoiceNameOf<P extends VoiceProvider>(
  provider: P,
  value: unknown,
): value is VoiceNameOf<P> {
  return (VOICE_NAMES[provider] as readonly unknown[]).includes(value);
}

export function isVoiceName(value: unknown): value is VoiceName {
  return VOICE_PROVIDERS.some((provider) => isVoiceNameOf(provider, value));
}

export const DEFAULT_VOICE_NAMES = {
  google: "Sulafat",
  openai: "marin",
} as const satisfies { [P in VoiceProvider]: VoiceNameOf<P> };

// The voice a provider speaks with: the first of the names that is one of the
// provider's, or the provider's default. In order: the agent's name for that
// provider, the member's own, the office's.
export function voiceNameFor<P extends VoiceProvider>(
  provider: P,
  ...names: (VoiceName | undefined)[]
): VoiceNameOf<P> {
  for (const name of names) if (isVoiceNameOf(provider, name)) return name;
  return DEFAULT_VOICE_NAMES[provider];
}

// An agent's own voice, for calls and read aloud (task 0aa92b5d): a name for
// each provider, because its listeners can use different ones. A provider
// without a name speaks with the listener's voice.
export type AgentVoiceNames = { [P in VoiceProvider]?: VoiceNameOf<P> };

// A change of it: null clears a provider's name, an absent one stays.
export type AgentVoiceChange = {
  [P in VoiceProvider]?: VoiceNameOf<P> | null;
};

// The names in stored fields: one that the provider does not have is left out,
// so it reads as not picked.
export function agentVoiceNamesOf(value: unknown): AgentVoiceNames {
  const names = (value ?? {}) as Record<string, unknown>;
  return Object.fromEntries(
    VOICE_PROVIDERS.filter((p) => isVoiceNameOf(p, names[p])).map((p) => [
      p,
      names[p],
    ]),
  );
}

export function changedAgentVoices(
  before: AgentVoiceNames | undefined,
  change: AgentVoiceChange,
): AgentVoiceNames {
  return agentVoiceNamesOf(
    Object.fromEntries(
      VOICE_PROVIDERS.map((p) => [
        p,
        change[p] === undefined ? before?.[p] : change[p],
      ]),
    ),
  );
}

// What turns `before` into `after`; null when they are the same.
export function agentVoiceChange(
  before: AgentVoiceNames | undefined,
  after: AgentVoiceNames | undefined,
): AgentVoiceChange | null {
  const changed = VOICE_PROVIDERS.filter((p) => before?.[p] !== after?.[p]);
  return changed.length > 0
    ? Object.fromEntries(changed.map((p) => [p, after?.[p] ?? null]))
    : null;
}

// What a member picked, or the office's default (Integrations > Voice, task
// d1333d7b). Absent: not picked, or no default.
export interface VoiceChoice {
  voiceInput?: VoiceInput;
  voiceOutput?: VoiceOutput;
  voiceName?: VoiceName;
}

// What the mic and read aloud use for a member.
export type ResolvedVoice = Required<VoiceChoice>;

// A change of a VoiceChoice: null clears a field, an absent one stays.
export type VoiceChange = {
  [K in keyof ResolvedVoice]?: ResolvedVoice[K] | null;
};

export function changedVoice(
  before: VoiceChoice,
  change: VoiceChange,
): VoiceChoice {
  const next = <K extends keyof VoiceChoice>(key: K) =>
    change[key] === undefined ? before[key] : change[key];
  return voiceChoiceOf({
    voiceInput: next("voiceInput"),
    voiceOutput: next("voiceOutput"),
    voiceName: next("voiceName"),
  });
}

// The choice in stored or sent fields: an unknown value is left out, so it
// reads as not picked.
export function voiceChoiceOf(
  value: Partial<Record<keyof VoiceChoice, unknown>>,
): VoiceChoice {
  return {
    ...(isVoiceInput(value.voiceInput) ? { voiceInput: value.voiceInput } : {}),
    ...(isVoiceOutput(value.voiceOutput)
      ? { voiceOutput: value.voiceOutput }
      : {}),
    ...(isVoiceName(value.voiceName) ? { voiceName: value.voiceName } : {}),
  };
}

// The office default as it applies to a member: an engine whose key does not
// reach them is left out. The voice name stays, because a call can use it.
export function officeVoiceFor(
  office: VoiceChoice,
  usable: Record<VoiceProvider, boolean>,
): VoiceChoice {
  const { voiceInput, voiceOutput, voiceName } = office;
  return {
    ...(isVoiceProvider(voiceInput) && usable[voiceInput]
      ? { voiceInput }
      : {}),
    ...(isVoiceProvider(voiceOutput) && usable[voiceOutput]
      ? { voiceOutput }
      : {}),
    ...(voiceName ? { voiceName } : {}),
  };
}

// The member's own pick, else the office default that applies to them, else
// the browser. Each field on its own.
export function resolveVoice(
  own: VoiceChoice,
  office: VoiceChoice | undefined,
): ResolvedVoice {
  const voiceOutput = own.voiceOutput ?? office?.voiceOutput ?? "browser";
  return {
    voiceInput: own.voiceInput ?? office?.voiceInput ?? "browser",
    voiceOutput,
    // The browser's voices have no name here: the name waits for an engine.
    voiceName:
      voiceOutput === "browser"
        ? (own.voiceName ?? office?.voiceName ?? DEFAULT_VOICE_NAMES.google)
        : voiceNameFor(voiceOutput, own.voiceName, office?.voiceName),
  };
}

export const VOICE_SPEAK_MODEL = "gemini-3.8-flash-lite-tts";
// It reads when the first one refuses for its limit: each has its own 10
// requests a minute and 100 a day on a new paid key (read on Google's limits
// page, 2026-12-25).
export const VOICE_SPEAK_SECOND_MODEL = "gemini-3.8-flash-tts";
export const OPENAI_SPEAK_MODEL = "gpt-realtime-2.1";

// Cents (US) for a minute of speech, shown beside each engine on
// Integrations > Voice. Google: $12 for a million audio tokens at 25 a second,
// from 2027-01-01 (half until then), and gemini-transcribe-1; OpenAI:
// gpt-transcribe, and $64 for a million audio tokens at 20 a second, with the
// text tokens. From the providers' pricing pages, read 2026-12-22 and 24.
export const VOICE_CENTS_PER_MINUTE = {
  readAloud: { google: 1.8, openai: 9 },
  mic: { google: 0.32, openai: 0.45 },
  // A call with an agent: the live session that listens (GOOGLE_CALL_MODEL) and
  // the read-aloud of the answers. Measured 2026-12-25 on calls of 3 to 4
  // minutes: 0.7 to 1.1, the most with an answer read for half of the time.
  call: { google: 1.1 },
} as const;

// The most one speech request may weigh (speechWeight). Google stops a request
// at 16,384 audio tokens, about 11 minutes: English fills about 1.6 tokens a
// character, Chinese about 5. OpenAI's live model loses its place in a long
// text that repeats itself.
export const MAX_SPEAK_WEIGHT = {
  google: 4096,
  openai: 1000,
} as const satisfies Record<VoiceProvider, number>;

const DOUBLE_WEIGHT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

// How much of a request a text takes: 1 for each character, 2 for a Chinese,
// Japanese or Korean one, which is about a syllable.
export function speechWeight(text: string): number {
  let weight = 0;
  for (const char of text) weight += DOUBLE_WEIGHT.test(char) ? 2 : 1;
  return weight;
}

// Where a text splits into its sentences: after ". " and the like, and after a
// Chinese or Japanese mark with its closing quote, where no space follows. A
// space stays with the text before it.
export const SENTENCE_END =
  /(?<=[.!?] )|(?<=[。！？][”’」』）]*)(?![”’」』）。！？ ])|(?<=[。！？][”’」』）]* )/;

// What voice.speak streams: 16-bit little-endian mono PCM at 24 kHz, no header.
export const SPEECH_SAMPLE_RATE = 24_000;
export const SPEECH_CONTENT_TYPE = `audio/pcm;rate=${SPEECH_SAMPLE_RATE};channels=1`;

// POST /api/voice/speak (voice.speak); the answer streams SPEECH_CONTENT_TYPE.
export interface VoiceSpeakReq {
  text: string;
  // "google" when absent.
  provider?: VoiceProvider;
  // One of the provider's voices.
  voice?: VoiceName;
}

// A call with an agent (task d49f6630): the browser's sound goes to Google over
// WebRTC, and the office server does the handshake with the member's key.
export const GOOGLE_CALL_MODEL = "gemini-live-1";

// A browser's offer for one audio track and one data channel is about 3 KB.
export const MAX_OFFER_SDP_CHARS = 64 * 1024;

// AgentCallReq.language. A longer one is no language tag.
export const MAX_CALL_LANGUAGE_CHARS = 35;

// SendMessageReq.callHeard.
export const MAX_CALL_HEARD_CHARS = 200;

// POST /api/agents/:id/call (agents.call).
export interface AgentCallReq {
  offerSdp: string;
  // The language the member speaks (BCP 47). Without it, Google guesses one for
  // each turn.
  language?: string;
}
export interface AgentCallRes {
  answerSdp: string;
}

// What the page tells the server log about a call (task cfa90da8). Each event
// has one of these names and, where the list is not empty, one of its reasons.
// The set is closed, so no word of a member and no part of an answer fits in.
export const CALL_EVENTS = {
  start: [],
  live: [],
  // A phone that locks its screen hides the page.
  page: ["hidden", "shown"],
  // A new session is asked for, takes over, or did not open.
  replace: ["exchanges", "asked", "deaf"],
  swap: [],
  openFailed: [],
  lost: [],
  link: ["down", "up"],
  mic: ["ok", "muted", "ended", "suspended"],
  // The loudest sound of the microphone in the last 30 s.
  level: ["zero", "low", "loud"],
  mute: ["on", "off"],
  // The call comes back after the page was away; what the page did for its sound
  // and microphone; and the call waits for the member's press.
  back: [],
  woke: ["ready", "newMic", "newSound", "newBoth", "press"],
  stopped: [],
  googleError: ["limit", "auth", "server", "failed", "other"],
  // Google hears that the member begins; then what became of the words.
  turn: [],
  words: ["sent", "echo", "empty", "late"],
  // What the microphone measured in a turn of the member, once, when it ends.
  heard: [],
  noWords: [],
  read: [],
  // The first sound of a reading comes out.
  sound: [],
  // All sound of a reading is there, of the provider's voice.
  loaded: [],
  // The sound of a reading ran out before the next piece of it came.
  gap: [],
  // aside: the page went away, and the rest is read later.
  readEnd: ["whole", "broken", "aside"],
  // Why a reading waits, and why it goes on.
  hold: ["turn", "sound", "mic"],
  goOn: ["turn", "quiet", "limit", "mic"],
  cut: [],
  voice: ["browser", "none"],
  // A message of the member at the office.
  sent: [],
  sendFailed: [],
  end: ["hungUp", "silence", "connection", "voice", "mic"],
} as const;
export type CallEventName = keyof typeof CALL_EVENTS;
export type CallReason<N extends CallEventName> =
  (typeof CALL_EVENTS)[N][number];
export const MAX_CALL_REPORT_SECONDS = 24 * 60 * 60;
const SECONDS = { max: MAX_CALL_REPORT_SECONDS };
const LOUDNESS = { max: 1 };
// The numbers that an event carries, from 0 to max, and no other event has any.
export const CALL_NUMBERS = {
  loaded: { seconds: SECONDS },
  heard: {
    // From the first sound of the reading to the turn. Absent when nothing was
    // read.
    voice: { ...SECONDS, optional: true },
    // Sound over the noise in the turn, and the part of it while the reading
    // was held. Absent with no hold.
    sound: SECONDS,
    after: { ...SECONDS, optional: true },
    // RMS: the loudest moment, also when it is not over the noise, and the
    // noise when the turn began.
    peak: LOUDNESS,
    noise: LOUDNESS,
  },
} as const;
export interface TurnNumbers {
  voice?: number;
  sound: number;
  after?: number;
  peak: number;
  noise: number;
}
interface CallEventNumbers {
  loaded: { seconds: number };
  heard: TurnNumbers;
}
export type CallEvent = {
  [N in CallEventName]: N extends keyof CallEventNumbers
    ? { name: N } & CallEventNumbers[N]
    : (typeof CALL_EVENTS)[N] extends readonly []
      ? { name: N }
      : { name: N; reason: CallReason<N> };
}[CallEventName];
// at: seconds since the start of the call.
export type CallReportEvent = CallEvent & { at: number };

// POST /api/agents/:id/call-report (agents.callReport).
export interface CallReportReq {
  // 8 hex characters, for all reports of one call.
  callId: string;
  events: CallReportEvent[];
}
export const MAX_CALL_REPORT_EVENTS = 100;
