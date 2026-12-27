// Read aloud and the mic through Google (task 29f0c0b1). One streamed request
// reads one text, and its audio comes out as raw PCM (SPEECH_CONTENT_TYPE).
// One request writes down one clip.

import {
  GOOGLE_TRANSCRIBE_MODEL,
  VOICE_SPEAK_MODEL,
  VOICE_SPEAK_SECOND_MODEL,
  type VoiceAudioExtension,
  type VoiceNameOf,
} from "../shared/voice.ts";
import {
  SpeechError,
  streamSpeech,
  type NextAudio,
  type SpeechFailed,
  type SpeechLimits,
  type SpeechResult,
} from "./voice-speech.ts";

export const GOOGLE_INTERACTIONS =
  "https://generativelanguage.googleapis.com/v1beta/interactions";
// A 20-minute clip is the longest the recorder makes; 16 minutes took 9 s.
const TRANSCRIBE_MS = 120_000;

export interface SpeakGoogleRequest {
  key: string;
  text: string;
  voice: VoiceNameOf<"google">;
  // Ends the call to Google, before or after the first audio.
  signal: AbortSignal;
}

export interface SpeakGoogleDeps extends SpeechLimits {
  // Google is reached only through this, so tests stub it.
  fetch(url: string, init: RequestInit): Promise<Response>;
}

// A reading that the first model refuses for its limit goes to the second one,
// before any sound. The next reading asks the first one again: its limit for a
// minute is soon over.
export function speakGoogle(
  request: SpeakGoogleRequest,
  deps: SpeakGoogleDeps,
): Promise<SpeechResult> {
  const open = async (signal: AbortSignal) => {
    try {
      return await openReading(VOICE_SPEAK_MODEL, request, deps, signal);
    } catch (caught) {
      if (!(caught instanceof SpeechError) || caught.failure !== "quotaReached")
        throw caught;
      console.log(
        `[voice] Google speech: ${VOICE_SPEAK_MODEL} is at its limit, asking ${VOICE_SPEAK_SECOND_MODEL}`,
      );
      return openReading(VOICE_SPEAK_SECOND_MODEL, request, deps, signal);
    }
  };
  return streamSpeech(open, {
    engine: "Google",
    signal: request.signal,
    firstAudioMs: deps.firstAudioMs,
    stallMs: deps.stallMs,
  });
}

async function openReading(
  model: string,
  { key, text, voice }: SpeakGoogleRequest,
  deps: SpeakGoogleDeps,
  signal: AbortSignal,
): Promise<NextAudio> {
  const res = await deps.fetch(GOOGLE_INTERACTIONS, {
    method: "POST",
    headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      store: false,
      stream: true,
      input: [
        {
          type: "user_input",
          // Google performs "<sigh>" and drops the word (tested 2026-12-22),
          // and drops "[laughs]" (2026-12-25).
          content: [{ type: "text", text: text.replace(/[<>[\]]/g, " ") }],
        },
      ],
      response_format: { type: "audio" },
      generation_config: { speech_config: [{ voice }] },
    }),
    signal,
  });
  if (!res.ok) throw await refusalOf(res);
  if (!res.body) throw new SpeechError("failed", res.status);
  const events = readEvents(res.body);
  return async () => {
    for (;;) {
      const { done, value } = await events.next();
      // Google ends every reading with interaction.completed.
      if (done) throw new Error("no end");
      const { event_type, delta, interaction, error } = value;
      if (event_type === "step.delta") {
        if (delta?.type !== "audio" || !delta.data) continue;
        return new Uint8Array(Buffer.from(delta.data, "base64"));
      }
      if (event_type === "error") {
        throw new SpeechError(
          isQuotaCode(error?.code) ? "quotaReached" : "failed",
        );
      }
      if (event_type === "interaction.completed") {
        // Also comes with "failed", "incomplete" and other statuses.
        if (interaction?.status !== "completed")
          throw new SpeechError("failed");
        await events.return();
        return null;
      }
    }
  };
}

interface GoogleEvent {
  event_type?: string;
  delta?: { type?: string; data?: string };
  interaction?: { status?: string };
  error?: { code?: unknown };
}

// The JSON of each server-sent event. The network can cut the text anywhere.
async function* readEvents(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<GoogleEvent, void, void> {
  const decoder = new TextDecoder();
  let rest = "";
  let data = "";
  for await (const chunk of body) {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
    rest = lines.pop()!;
    for (const raw of lines) {
      const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
      if (line.startsWith("data:")) {
        data += line.slice("data:".length).trim();
      } else if (line === "") {
        const event = data;
        data = "";
        if (event && event !== "[DONE]") yield JSON.parse(event) as GoogleEvent;
      }
    }
  }
}

// No Google page names the code of a used-up quota inside a stream. The HTTP
// answer has RESOURCE_EXHAUSTED; the other names are a guess (2026-12-22).
function isQuotaCode(code: unknown): boolean {
  return (
    typeof code === "string" &&
    /resource_?exhausted|rate_?limit|quota/i.test(code)
  );
}

// Google's refusal, from the HTTP status and the machine-readable reason only:
// its message can hold the key. On a streamed request the error comes in an
// array.
export async function refusalOf(res: Response): Promise<SpeechError> {
  const { status } = res;
  let reasons: unknown[] = [];
  try {
    const body = (await res.json()) as unknown;
    const { error } = (Array.isArray(body) ? body[0] : body) as {
      error?: { details?: { reason?: unknown }[] };
    };
    reasons = (error?.details ?? []).map((detail) => detail.reason);
  } catch {
    // Not Google's JSON: the status decides.
  }
  if (status === 401 || status === 403 || reasons.includes("API_KEY_INVALID"))
    return new SpeechError("keyRejected", status);
  if (status === 429) return new SpeechError("quotaReached", status);
  if (status >= 400 && status < 500) return new SpeechError("rejected", status);
  return new SpeechError("failed", status, true);
}

export interface TranscribeGoogleRequest {
  key: string;
  audio: Blob;
  // The clip's file type, which gives Google the MIME type.
  extension: VoiceAudioExtension;
  // The language the member speaks (BCP 47), when known.
  language?: string;
  // Names to expect in the clip.
  keywords: readonly string[];
  // Ends the call to Google.
  signal: AbortSignal;
}

export interface TranscribeGoogleDeps {
  fetch(url: string, init: RequestInit): Promise<Response>;
  // How long the whole call may take.
  timeoutMs?: number;
}

// A clip with no words gives "".
export type TranscribeGoogleResult = { ok: true; text: string } | SpeechFailed;

// The names of Google's list (its transcription guide, 2026-12-23). An mp4
// clip holds the same audio as an m4a file.
const AUDIO_MIME_TYPES: Record<VoiceAudioExtension, string> = {
  mp3: "audio/mp3",
  mp4: "audio/m4a",
  mpeg: "audio/mpeg",
  mpga: "audio/mpeg",
  m4a: "audio/m4a",
  wav: "audio/wav",
  webm: "audio/webm",
};

// One request, and no second one: the page keeps the clip for Retry. Google's
// default mode writes the words as they were said; its "smart" mode rewrites
// them and follows spoken instructions.
export async function transcribeGoogle(
  request: TranscribeGoogleRequest,
  deps: TranscribeGoogleDeps,
): Promise<TranscribeGoogleResult> {
  const { key, audio, extension, language, keywords } = request;
  const signal = AbortSignal.any([
    request.signal,
    AbortSignal.timeout(deps.timeoutMs ?? TRANSCRIBE_MS),
  ]);
  try {
    const data = Buffer.from(await audio.arrayBuffer()).toString("base64");
    const res = await deps.fetch(GOOGLE_INTERACTIONS, {
      method: "POST",
      headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: GOOGLE_TRANSCRIBE_MODEL,
        store: false,
        input: [
          { type: "audio", data, mime_type: AUDIO_MIME_TYPES[extension] },
        ],
        generation_config: {
          transcription_config: {
            ...(language ? { language_codes: [language] } : {}),
            custom_vocabulary: keywords,
          },
        },
      }),
      signal,
    });
    if (!res.ok) throw await refusalOf(res);
    const text = transcriptOf(await res.json());
    if (text === null) throw new SpeechError("failed", res.status);
    return { ok: true, text };
  } catch (caught) {
    const { failure, status } =
      caught instanceof SpeechError ? caught : new SpeechError("failed");
    if (!request.signal.aborted)
      console.error(
        `[voice] Google transcription failed: ${failure}` +
          (status === undefined ? "" : ` (HTTP ${status})`),
      );
    return { ok: false, failure, ...(status === undefined ? {} : { status }) };
  }
}

interface GoogleTranscript {
  status?: string;
  steps?: { type?: string; content?: { type?: string; text?: unknown }[] }[];
  usage?: { total_output_tokens?: number };
}

// The text, or null for an answer that does not hold one. A silent clip has no
// steps and no output: anything else without a text would lose words.
function transcriptOf(answer: unknown): string | null {
  const { status, steps, usage } = (answer ?? {}) as GoogleTranscript;
  if (status !== "completed") return null;
  const text = (steps ?? [])
    .flatMap((step) =>
      step.type === "model_output" ? (step.content ?? []) : [],
    )
    .map(({ type, text }) =>
      type === "text" && typeof text === "string" ? text : "",
    )
    .join("");
  if (text) return text;
  return !steps && !usage?.total_output_tokens ? "" : null;
}
