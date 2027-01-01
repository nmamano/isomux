// A call with an agent on Google's live model (task d49f6630), which writes down
// what the member says. The server makes the session and trades the browser's
// WebRTC offer for Google's answer, so the member's key and the session's token
// never reach the browser.

import { GOOGLE_INTERACTIONS, refusalOf } from "./voice-google.ts";
import { SpeechError, type SpeechFailed } from "./voice-speech.ts";
import { GOOGLE_CALL_MODEL } from "../shared/voice.ts";

// For the three requests together. They take about 1 s.
const START_MS = 20_000;

export interface GoogleCallRequest {
  key: string;
  offerSdp: string;
  agentName: string;
  // The language the member speaks (BCP 47), when known.
  language?: string;
  signal: AbortSignal;
}

export type GoogleCallResult = { ok: true; answerSdp: string } | SpeechFailed;

// The model only listens: the page plays none of its sound (its written words
// of the member are what counts), and reads the agent's answers aloud itself.
// It answers each turn, and a short answer costs the least. The agent's name
// helps it to hear that name.
export function callInstructions(agentName: string): string {
  return `The user is on a voice call with ${JSON.stringify(agentName)}. You only listen. Each time the user has spoken, say "Okay" and nothing else, whatever they said or asked.`;
}

export async function startGoogleCall(
  { key, offerSdp, agentName, language, signal }: GoogleCallRequest,
  // Google is reached only through this, so tests stub it.
  deps: { fetch(url: string, init: RequestInit): Promise<Response> },
): Promise<GoogleCallResult> {
  const until = AbortSignal.any([signal, AbortSignal.timeout(START_MS)]);
  // One field of Google's JSON answer.
  const post = async (
    path: string,
    body: unknown,
    field: string,
    withKey = true,
  ): Promise<string> => {
    const res = await deps.fetch(GOOGLE_INTERACTIONS + path, {
      method: "POST",
      headers: {
        ...(withKey ? { "x-goog-api-key": key } : {}),
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: until,
    });
    if (!res.ok) {
      const refusal = await refusalOf(res);
      // Without the key, a refusal is about the session's token.
      if (!withKey && refusal.failure === "keyRejected")
        throw new SpeechError("failed", res.status);
      throw refusal;
    }
    const value = ((await res.json()) as Record<string, unknown>)[field];
    if (typeof value !== "string" || !value)
      throw new SpeechError("failed", res.status);
    return value;
  };
  const session = {
    model: GOOGLE_CALL_MODEL,
    store: false,
    system_instruction: callInstructions(agentName),
  };
  // Without a language, Google guesses one for each turn, and short English
  // turns came out as Catalan or German (task 9c3f2999). Google can refuse the
  // field, or the language; the call then starts without it.
  const create = async (): Promise<string> => {
    if (!language) return post("", session, "id");
    try {
      return await post(
        "",
        {
          ...session,
          generation_config: {
            transcription_config: { language_codes: [language] },
          },
        },
        "id",
      );
    } catch (caught) {
      if (!(caught instanceof SpeechError) || caught.failure !== "rejected")
        throw caught;
      console.error(
        `[voice] Google refused a call with the member's language (HTTP ${caught.status}), asking without it`,
      );
      return post("", session, "id");
    }
  };
  try {
    const id = encodeURIComponent(await create());
    const token = await post(`/${id}/auth_tokens`, {}, "auth_token");
    const answerSdp = await post(
      `/${id}:webrtc?auth_token=${encodeURIComponent(token)}`,
      { offer_sdp: offerSdp },
      "answer_sdp",
      false,
    );
    return { ok: true, answerSdp };
  } catch (caught) {
    const { failure, status } =
      caught instanceof SpeechError ? caught : new SpeechError("failed");
    if (!signal.aborted)
      console.error(
        `[voice] a call on Google did not start: ${failure}` +
          (status === undefined ? "" : ` (HTTP ${status})`),
      );
    return { ok: false, failure, ...(status === undefined ? {} : { status }) };
  }
}
