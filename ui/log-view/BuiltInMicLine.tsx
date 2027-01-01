// The line of the built-in mic, above the composer: that it has not started
// yet, or what went wrong. Google's and OpenAI's: VoiceInputAlert.tsx.

import { useI18n } from "../i18n.tsx";
import type { ComposerVoice } from "../hooks/useComposerVoice.ts";

export function BuiltInMicLine({
  voice,
  isMobile,
  marginBottom = 8,
}: {
  voice: Pick<ComposerVoice, "waiting" | "error">;
  isMobile: boolean;
  marginBottom?: number;
}) {
  const { t } = useI18n();
  const text = voice.error ?? (voice.waiting && t("logView.voice.waiting"));
  if (!text) return null;
  return (
    <div
      role={voice.error ? "alert" : "status"}
      style={{
        marginBottom,
        color: voice.error ? "var(--red-text)" : "var(--text-muted)",
        fontSize: isMobile ? 12 : 11,
      }}
    >
      {text}
    </div>
  );
}
