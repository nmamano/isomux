// Read aloud through Google (task 29f0c0b1): one streamed request reads one
// text, and its audio comes out as raw PCM (SPEECH_CONTENT_TYPE).

import { VOICE_SPEAK_MODEL, type VoiceName } from "../shared/voice.ts";

const GOOGLE_INTERACTIONS =
  "https://generativelanguage.googleapis.com/v1beta/interactions";
const FIRST_AUDIO_MS = 20_000;
const STALL_MS = 15_000;

// keyRejected: the member fixes the key. quotaReached: the key's request
// limit or its prepaid credit is used up. rejected: a request that Retry cannot
// fix. failed: an outage.
export type SpeechFailure =
  "keyRejected" | "quotaReached" | "rejected" | "failed";

export interface SpeakGoogleRequest {
  key: string;
  text: string;
  voice: VoiceName;
  // Ends the call to Google, before or after the first audio.
  signal: AbortSignal;
}

export interface SpeakGoogleDeps {
  // Google is reached only through this, so tests stub it.
  fetch(url: string, init: RequestInit): Promise<Response>;
  // How long the first audio may take, and each wait on Google after it.
  firstAudioMs?: number;
  stallMs?: number;
}

export type SpeakGoogleResult =
  | { ok: true; audio: ReadableStream<Uint8Array<ArrayBuffer>> }
  | { ok: false; failure: SpeechFailure; status?: number };

// What ends a reading early. The text goes into the server log through Bun
// when it ends a response body, so it never holds Google's words.
class SpeechError extends Error {
  constructor(
    readonly failure: SpeechFailure,
    readonly status?: number,
    // An outage that a second request may get past.
    readonly retry = false,
  ) {
    super("Google ended the reading early");
    this.name = "SpeechError";
  }
}

// Resolves at the first audio, so a failure before it is a plain result. A
// later one errors the stream. Google is read only as fast as the listener
// takes the audio, so nothing heard is lost to an error that comes after it.
export async function speakGoogle(
  request: SpeakGoogleRequest,
  deps: SpeakGoogleDeps,
): Promise<SpeakGoogleResult> {
  const call = new AbortController();
  const stop = () => call.abort();
  if (request.signal.aborted) stop();
  else request.signal.addEventListener("abort", stop, { once: true });
  const release = () => request.signal.removeEventListener("abort", stop);
  const failed = (caught: unknown): SpeechError => {
    release();
    call.abort();
    const error =
      caught instanceof SpeechError ? caught : new SpeechError("failed");
    if (!request.signal.aborted)
      console.error(
        `[voice] Google speech ended early: ${error.failure}` +
          (error.status === undefined ? "" : ` (HTTP ${error.status})`),
      );
    return error;
  };

  // One limit for both requests: a second one gets what is left of it.
  const late = setTimeout(stop, deps.firstAudioMs ?? FIRST_AUDIO_MS);
  let next: () => Promise<AudioBytes | null>;
  let first: AudioBytes | null;
  try {
    const start = async () => {
      next = await openReading(request, deps, call.signal);
      first = await next();
      if (!first) throw new SpeechError("failed");
    };
    try {
      await start();
    } catch (caught) {
      const again =
        !call.signal.aborted &&
        (!(caught instanceof SpeechError) || caught.retry);
      if (!again) throw caught;
      await start();
    }
  } catch (caught) {
    const { failure, status } = failed(caught);
    return { ok: false, failure, ...(status === undefined ? {} : { status }) };
  } finally {
    clearTimeout(late);
  }

  const audio = new ReadableStream<AudioBytes>(
    {
      async pull(controller) {
        // Runs only while the listener waits for audio, so a slow listener is
        // not a stall.
        const stall = setTimeout(stop, deps.stallMs ?? STALL_MS);
        try {
          const bytes = first ?? (await next());
          first = null;
          if (bytes) {
            controller.enqueue(bytes);
          } else {
            release();
            controller.close();
          }
        } catch (caught) {
          controller.error(failed(caught));
        } finally {
          clearTimeout(stall);
        }
      },
      cancel() {
        release();
        call.abort();
      },
    },
    { highWaterMark: 0 },
  );
  return { ok: true, audio };
}

type AudioBytes = Uint8Array<ArrayBuffer>;

// Sends the request. The result gives the next audio, or null at a good end.
// It throws a SpeechError for what Google says, and anything else for a
// network failure.
async function openReading(
  { key, text, voice }: SpeakGoogleRequest,
  deps: SpeakGoogleDeps,
  signal: AbortSignal,
): Promise<() => Promise<AudioBytes | null>> {
  const res = await deps.fetch(GOOGLE_INTERACTIONS, {
    method: "POST",
    headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: VOICE_SPEAK_MODEL,
      store: false,
      stream: true,
      input: [
        {
          type: "user_input",
          // Google performs "<sigh>" and drops the word (tested 2026-12-22).
          content: [{ type: "text", text: text.replace(/[<>]/g, " ") }],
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
async function refusalOf(res: Response): Promise<SpeechError> {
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
