// Voice handlers (opIds voice.status, voice.transcribe, voice.speak), tasks
// 4481e64b and 29f0c0b1. voice.transcribe sends a recorded clip to Google or
// OpenAI and returns the text; voice.speak sends reply text to Google and streams its
// audio (server/voice-google.ts). Each spends the caller's key for that
// provider (server/voice-key.ts). The key never leaves the server, and no
// response or log line carries a provider's error body (it can quote the key).
//
// The caller's user is whose key is spent: a member's own, an agent's
// manager's (identity.userId). Every refusal that a call cannot get past comes
// before a provider is reached.

import { fail, ok, type RouteHandler } from "../executor.ts";
import type { VoiceKey } from "../../voice-key.ts";
import {
  speakGoogle,
  transcribeGoogle,
  type SpeakGoogleResult,
} from "../../voice-google.ts";
import {
  DEFAULT_VOICE_NAME,
  GOOGLE_VOICE_KEY_NAME,
  isVoiceName,
  isVoiceProvider,
  MAX_SPEAK_WEIGHT,
  MAX_VOICE_AUDIO_BYTES,
  VOICE_AUDIO_EXTENSIONS,
  VOICE_KEY_NAMES,
  VOICE_PROVIDERS,
  VOICE_TRANSCRIBE_MODEL,
  SPEECH_CONTENT_TYPE,
  speechWeight,
  type VoiceAudioExtension,
  type VoiceKeyName,
  type VoiceProvider,
  type VoiceStatusRes,
  type VoiceTranscribeRes,
} from "../../../shared/voice.ts";

const OPENAI_API = "https://api.openai.com/v1";
// A 20-minute clip is the longest the recorder makes (VOICE_MAX_RECORDING_MS).
const OPENAI_TIMEOUT_MS = 120_000;
const MAX_KEYWORDS = 50;
const MAX_KEYWORD_CHARS = 100;

export interface VoiceDeps {
  keyFor(userId: string | null, provider: VoiceProvider): VoiceKey | null;
  keyStatus(userId: string | null): VoiceStatusRes;
  // The providers are reached only through this, so tests stub it.
  fetch(url: string, init: RequestInit): Promise<Response>;
}

type Ctx = Parameters<RouteHandler>[0];

function usableKey(
  deps: VoiceDeps,
  ctx: Ctx,
  provider: VoiceProvider,
): string | null {
  return deps.keyFor(ctx.identity.userId, provider)?.key ?? null;
}

export const keyMissing = (name: VoiceKeyName) =>
  fail(
    409,
    "voice_key_missing",
    `Set ${name} as a variable in Integrations > Variables.`,
  );

// Google's failure on the wire, in the shape of callOpenAI's.
export function googleFailed({
  failure,
  status,
}: Extract<SpeakGoogleResult, { ok: false }>) {
  const detail = status === undefined ? {} : { status };
  switch (failure) {
    case "keyRejected":
      return fail(502, "voice_provider_failed", "Google refused the key.", {
        ...detail,
        keyRejected: true,
      });
    case "quotaReached":
      return fail(
        502,
        "voice_provider_failed",
        "The Google key reached its limit.",
        { ...detail, quotaReached: true },
      );
    case "rejected":
      return fail(
        502,
        "voice_provider_rejected",
        "Google refused the request.",
        detail,
      );
    case "failed":
      return fail(
        502,
        "voice_provider_failed",
        "Google did not answer.",
        detail,
      );
  }
}

// OpenAI's answer, or the error result for it. Only the HTTP status crosses:
// a 401 is a refused key, which the member fixes in Variables; another 4xx is
// a request Retry cannot fix (bad audio, a retired model); the rest is an
// outage or a rate limit, which Retry can.
async function callOpenAI(
  deps: VoiceDeps,
  path: string,
  key: string,
  init: { body: BodyInit; contentType?: string },
): Promise<Response | ReturnType<typeof fail>> {
  let res: Response;
  try {
    res = await deps.fetch(`${OPENAI_API}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        ...(init.contentType ? { "Content-Type": init.contentType } : {}),
      },
      body: init.body,
      signal: AbortSignal.timeout(OPENAI_TIMEOUT_MS),
    });
  } catch {
    console.error(`[voice] OpenAI ${path} could not be reached`);
    return fail(502, "voice_provider_failed", "OpenAI could not be reached.");
  }
  if (res.ok) return res;
  // Drain without reading it into a log line.
  await res.body?.cancel().catch(() => {});
  const status = res.status;
  console.error(`[voice] OpenAI ${path} answered ${status}`);
  if (status === 401) {
    return fail(502, "voice_provider_failed", "OpenAI refused the key.", {
      status,
      keyRejected: true,
    });
  }
  if (status >= 400 && status < 500 && status !== 429) {
    return fail(502, "voice_provider_rejected", "OpenAI refused the request.", {
      status,
    });
  }
  return fail(502, "voice_provider_failed", "OpenAI did not answer.", {
    status,
  });
}

function extensionOf(name: string): VoiceAudioExtension | undefined {
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  return VOICE_AUDIO_EXTENSIONS.find((known) => known === extension);
}

function keywordsOf(form: FormData): string[] {
  return form
    .getAll("keywords")
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.trim())
    .filter((value) => value && value.length <= MAX_KEYWORD_CHARS)
    .slice(0, MAX_KEYWORDS);
}

export function voiceHandlers(deps: VoiceDeps): Record<string, RouteHandler> {
  return {
    "voice.status": (ctx) => ok(deps.keyStatus(ctx.identity.userId)),

    "voice.transcribe": async (ctx) => {
      let form: FormData;
      try {
        form = await ctx.req.formData();
      } catch {
        return fail(422, "invalid_request", "send the audio as form data");
      }
      const audio = form.get("audio");
      if (!(audio instanceof File)) {
        return fail(422, "invalid_request", "audio is required");
      }
      if (audio.size > MAX_VOICE_AUDIO_BYTES) {
        return fail(413, "audio_too_large", "audio is over 25 MB");
      }
      const extension = extensionOf(audio.name);
      if (!extension) {
        return fail(
          422,
          "unsupported_audio_format",
          `audio must be one of: ${VOICE_AUDIO_EXTENSIONS.join(", ")}`,
        );
      }
      const provider = form.get("provider") ?? "openai";
      if (!isVoiceProvider(provider)) {
        return fail(
          422,
          "invalid_request",
          `provider must be one of: ${VOICE_PROVIDERS.join(", ")}`,
        );
      }
      const key = usableKey(deps, ctx, provider);
      if (!key) return keyMissing(VOICE_KEY_NAMES[provider][0]);
      const language = form.get("language");
      const locale = typeof language === "string" ? language.trim() : "";
      const keywords = keywordsOf(form);

      if (provider === "google") {
        const result = await transcribeGoogle(
          {
            key,
            audio,
            extension,
            ...(locale ? { language: locale } : {}),
            keywords,
            signal: ctx.req.signal,
          },
          deps,
        );
        if (!result.ok) return googleFailed(result);
        return ok({ text: result.text } satisfies VoiceTranscribeRes);
      }

      const outbound = new FormData();
      outbound.append("model", VOICE_TRANSCRIBE_MODEL);
      outbound.append("file", audio, audio.name);
      const base = (locale.split(/[-_]/)[0] ?? "").toLowerCase();
      if (base) outbound.append("languages[]", base);
      for (const keyword of keywords) {
        outbound.append("keywords[]", keyword);
      }
      const res = await callOpenAI(deps, "/audio/transcriptions", key, {
        body: outbound,
      });
      if (!(res instanceof Response)) return res;
      let text: unknown;
      try {
        text = ((await res.json()) as { text?: unknown }).text;
      } catch {
        text = undefined;
      }
      if (typeof text !== "string") {
        console.error("[voice] OpenAI transcription had no text");
        return fail(502, "voice_provider_failed", "OpenAI sent no text.");
      }
      return ok({ text } satisfies VoiceTranscribeRes);
    },

    "voice.speak": async (ctx) => {
      const body = ctx.body as { text?: unknown; voice?: unknown } | undefined;
      const text = body?.text;
      if (
        typeof text !== "string" ||
        !text.trim() ||
        speechWeight(text) > MAX_SPEAK_WEIGHT
      ) {
        return fail(
          422,
          "invalid_request",
          `text must be 1 to ${MAX_SPEAK_WEIGHT} characters, a Chinese, Japanese or Korean one counted twice`,
        );
      }
      const voice = body?.voice ?? DEFAULT_VOICE_NAME;
      if (!isVoiceName(voice)) {
        return fail(422, "invalid_voice", "voice is not a Google voice");
      }
      const key = usableKey(deps, ctx, "google");
      if (!key) return keyMissing(GOOGLE_VOICE_KEY_NAME);

      const reading = await speakGoogle(
        { key, text, voice, signal: ctx.req.signal },
        deps,
      );
      if (!reading.ok) return googleFailed(reading);
      return {
        kind: "response",
        response: new Response(reading.audio, {
          headers: {
            "Content-Type": SPEECH_CONTENT_TYPE,
            "Cache-Control": "no-store",
          },
        }),
      };
    },
  };
}
