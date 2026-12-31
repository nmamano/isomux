// What to tell a person when browser speech recognition stops with an error.
//
// "not-allowed" is not here: useComposerVoice asks mic-permission.ts for it.
//
// The words live in the catalog (internal-docs/i18n-loop.md, ruling 7); this
// module maps the browser's error code to a key. The translator arrives as the
// first argument, because this runs from an event handler and is not a
// component (ruling 18).

import { isIsomuxApp } from "../shared/in-app-view.ts";
import type { PlainMessageKey, Translator } from "../shared/i18n/translate.ts";

const VOICE_INPUT_ERROR_KEYS: Record<string, PlainMessageKey> = {
  "service-not-allowed": "logView.voice.blocked",
  "audio-capture": "logView.voice.noMicrophone",
  network: "logView.voice.network",
  "language-not-supported": "logView.voice.language",
};

export function voiceInputErrorMessage(
  i18n: Translator,
  code: string,
): string | null {
  if (code === "no-speech" || code === "aborted") return null;
  // The iPhone gives one code for its Speech Recognition switch and for a
  // language it does not know.
  if (code === "service-not-allowed" && isIsomuxApp(navigator.userAgent))
    return i18n.t("logView.voice.phoneRecognizer");
  return i18n.t(VOICE_INPUT_ERROR_KEYS[code] ?? "logView.voice.failed");
}
