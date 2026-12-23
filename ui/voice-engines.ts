// The names of the mic and read-aloud engines, as every page shows them.

import type { PlainMessageKey } from "../shared/i18n/translate.ts";
import type { VoiceOutput } from "../shared/voice.ts";

export const VOICE_ENGINE_LABEL: Record<VoiceOutput, PlainMessageKey> = {
  browser: "integrations.voice.browser",
  openai: "integrations.voice.openai",
  google: "integrations.voice.google",
};
