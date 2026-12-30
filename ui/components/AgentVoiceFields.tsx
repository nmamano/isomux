// An agent's own voice (task 0aa92b5d), in the Looks part of its settings and
// in the new-agent dialog: a name for each provider that has named voices.

import { useId } from "react";
import {
  changedAgentVoices,
  VOICE_NAMES,
  VOICE_PROVIDERS,
  type AgentVoiceNames,
} from "../../shared/voice.ts";
import { useCan } from "../hooks/useCan.ts";
import { useAgentVoice } from "../hooks/useVoiceChoice.ts";
import { useI18n } from "../i18n.tsx";
import { useFeatures } from "../store.tsx";
import { VOICE_ENGINE_LABEL } from "../voice-engines.ts";
import { DialogSelect } from "./ChevronSelect.tsx";
import { dialogHint, dialogInput, dialogLabel } from "./dialog-styles.ts";
import { VoiceSampleButton } from "./SpeakButton.tsx";

export function AgentVoiceFields({
  name,
  value,
  onChange,
}: {
  // The agent's name, which a sample says.
  name: string;
  value: AgentVoiceNames;
  onChange: (value: AgentVoiceNames) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const voiceOf = useAgentVoice();
  // The office refuses a sample to a permission pack without voice, and the
  // demo has no office behind it.
  const canSpeak = useCan("voice", "write");
  const { llmConnected } = useFeatures();
  return (
    <fieldset className="outfit-options">
      <legend>{t("dialogs.agent.voice")}</legend>
      <div className="agent-settings-fields">
        {VOICE_PROVIDERS.map((provider) => (
          <div key={provider}>
            <label
              htmlFor={`${id}-${provider}`}
              style={{
                ...dialogLabel,
                fontWeight: 400,
                color: "var(--text-secondary)",
              }}
            >
              {t(VOICE_ENGINE_LABEL[provider])}
            </label>
            {/* It wraps for the line of a sample that fails. */}
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                gap: 8,
              }}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                <DialogSelect
                  id={`${id}-${provider}`}
                  data-agent-voice={provider}
                  value={value[provider] ?? ""}
                  onChange={(e) =>
                    onChange(
                      changedAgentVoices(value, {
                        [provider]: e.target.value || null,
                      }),
                    )
                  }
                  style={{ ...dialogInput, cursor: "pointer" }}
                >
                  <option value="">{t("dialogs.agent.voice.none")}</option>
                  {VOICE_NAMES[provider].map((voice) => (
                    <option key={voice} value={voice}>
                      {voice}
                    </option>
                  ))}
                </DialogSelect>
              </div>
              {canSpeak && llmConnected && (
                <VoiceSampleButton
                  text={t("dialogs.agent.voice.sampleText", { name })}
                  provider={provider}
                  // With no pick, the voice that this viewer hears.
                  voice={voiceOf(provider, value)}
                />
              )}
            </div>
          </div>
        ))}
      </div>
      <p style={{ ...dialogHint, margin: "6px 0 0" }}>
        {t("dialogs.agent.voice.hint")}
      </p>
    </fieldset>
  );
}
