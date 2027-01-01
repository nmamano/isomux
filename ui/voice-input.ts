// Voice input helpers for the composer mic (task 4481e64b).

import { isIsomuxApp } from "../shared/in-app-view.ts";
import { shellTakesNow } from "./app-channel.ts";

// The recognizer of the browser, or of the phone in our app. The app says in
// its hello if it works there: a phone without one gives the page the same
// object, which then only fails.
export function builtInRecognizer(): SpeechRecognitionConstructor | undefined {
  return isIsomuxApp(navigator.userAgent) && !shellTakesNow("dictate")
    ? undefined
    : (window.SpeechRecognition ?? window.webkitSpeechRecognition);
}

// What the built-in recognizer needs for a language. missing: it has no model
// for the language, or the browser switched it off. download: it listens only
// after the browser has asked the member and fetched a model.
export type RecognizerModel = "ready" | "download" | "missing";

export async function recognizerModel(
  Recognition: SpeechRecognitionConstructor,
  locale: string,
): Promise<RecognizerModel> {
  // In our app the hello says if the phone's recognizer works.
  if (!Recognition.available || isIsomuxApp(navigator.userAgent))
    return "ready";
  const has = (processLocally: boolean) =>
    Recognition.available!({ langs: [locale], processLocally });
  try {
    if ((await has(false)) !== "unavailable") return "ready";
    const local = await has(true);
    if (local === "unavailable") return "missing";
    return local === "available" ? "ready" : "download";
  } catch {
    return "ready";
  }
}

// Recorder types in order of preference, with the file extension the
// transcribe route reads each one's format from.
const RECORDER_TYPES: ReadonlyArray<readonly [string, string]> = [
  ["audio/webm", "webm"],
  ["audio/mp4", "mp4"],
];

// The MediaRecorder type for a clip: webm first (Chrome, Firefox,
// Edge), then mp4 (Safari). Null when neither records here.
export function pickRecorderMimeType(
  isTypeSupported: (type: string) => boolean,
): string | null {
  for (const [type] of RECORDER_TYPES) {
    if (isTypeSupported(type)) return type;
  }
  return null;
}

// The file extension the transcribe route reads the clip's type from.
export function audioExtensionFor(mimeType: string): string {
  const base = (mimeType.split(";")[0] ?? "").trim().toLowerCase();
  return RECORDER_TYPES.find(([type]) => type === base)?.[1] ?? "webm";
}

// Whether the composer shows a working mic. Both sources need a secure
// context; Google and OpenAI need a recorder type, the browser its recognizer.
export function micAvailable(opts: {
  speechRecognition: boolean;
  recorded: boolean;
  secureContext: boolean;
  recorderMimeType: string | null;
}): boolean {
  if (!opts.secureContext) return false;
  return opts.recorded
    ? opts.recorderMimeType !== null
    : opts.speechRecognition;
}
