// Read aloud through a provider (task 29f0c0b1): the part that every provider
// shares. A provider opens one reading of one text (voice-google.ts,
// voice-openai.ts); here it becomes a stream of raw PCM (SPEECH_CONTENT_TYPE)
// with its time limits, its one retry and its end.

const FIRST_AUDIO_MS = 20_000;
const STALL_MS = 15_000;

// keyRejected: the member fixes the key. quotaReached: the key's request
// limit or its prepaid credit is used up. rejected: a request that Retry cannot
// fix. failed: an outage.
export type SpeechFailure =
  "keyRejected" | "quotaReached" | "rejected" | "failed";

// What ends a reading early. The text goes into the server log through Bun
// when it ends a response body, so it never holds a provider's words.
export class SpeechError extends Error {
  constructor(
    readonly failure: SpeechFailure,
    readonly status?: number,
    // An outage that a second request may get past.
    readonly retry = false,
    // For the server log: a code, never a provider's sentence.
    readonly reason?: string,
  ) {
    super("The reading ended early");
    this.name = "SpeechError";
  }
}

export type SpeechFailed = {
  ok: false;
  failure: SpeechFailure;
  status?: number;
};
export type SpeechResult =
  { ok: true; audio: ReadableStream<Uint8Array<ArrayBuffer>> } | SpeechFailed;

export type AudioBytes = Uint8Array<ArrayBuffer>;

// The next audio of a reading, or null at a good end. It throws a SpeechError
// for what the provider says, and anything else for a network failure.
export type NextAudio = () => Promise<AudioBytes | null>;

export interface SpeechLimits {
  // How long the first audio may take, and each wait on the provider after it.
  firstAudioMs?: number;
  stallMs?: number;
}

export interface StreamSpeechOptions extends SpeechLimits {
  // The provider's name in the server log.
  engine: string;
  // The listener's: it ends the reading before or after the first audio.
  signal: AbortSignal;
}

// Resolves at the first audio, so a failure before it is a plain result. A
// later one errors the stream. The provider is read only as fast as the
// listener takes the audio, so nothing heard is lost to an error that comes
// after it. `open` ends its reading when its signal aborts.
export async function streamSpeech(
  open: (signal: AbortSignal) => Promise<NextAudio>,
  { engine, signal, firstAudioMs, stallMs }: StreamSpeechOptions,
): Promise<SpeechResult> {
  const call = new AbortController();
  const stop = () => call.abort();
  if (signal.aborted) stop();
  else signal.addEventListener("abort", stop, { once: true });
  const release = () => signal.removeEventListener("abort", stop);
  const failed = (caught: unknown): SpeechError => {
    release();
    call.abort();
    const error =
      caught instanceof SpeechError ? caught : new SpeechError("failed");
    if (!signal.aborted)
      console.error(
        `[voice] ${engine} speech ended early: ${error.failure}` +
          (error.status === undefined ? "" : ` (HTTP ${error.status})`) +
          (error.reason === undefined ? "" : ` (${error.reason})`),
      );
    return error;
  };

  // One limit for both requests: a second one gets what is left of it.
  const late = setTimeout(stop, firstAudioMs ?? FIRST_AUDIO_MS);
  let next: NextAudio;
  let first: AudioBytes | null;
  try {
    const start = async () => {
      next = await open(call.signal);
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
        const stall = setTimeout(stop, stallMs ?? STALL_MS);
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
