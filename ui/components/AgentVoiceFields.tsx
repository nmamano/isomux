// An agent's own voice (task 0aa92b5d), in the Looks part of its settings and
// in the new-agent dialog. An agent can have a voice for each provider; the
// field shows the one for the provider that this viewer hears.

import { useId } from "react";
import {
  changedAgentVoices,
  isVoiceProvider,
  VOICE_NAMES,
  type AgentVoiceNames,
} from "../../shared/voice.ts";
import { useCan } from "../hooks/useCan.ts";
import { useAgentVoice, useVoiceChoice } from "../hooks/useVoiceChoice.ts";
import { useI18n } from "../i18n.tsx";
import { useFeatures } from "../store.tsx";
import { DialogSelect } from "./ChevronSelect.tsx";
import { dialogHint, dialogInput } from "./dialog-styles.ts";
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
  // Calls use Google, also for a viewer whose own browser reads aloud.
  const output = useVoiceChoice()?.voiceOutput;
  const provider = isVoiceProvider(output) ? output : "google";
  return (
    <fieldset className="outfit-options">
      <legend id={id}>{t("dialogs.agent.voice")}</legend>
      <div className="agent-settings-fields">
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
              aria-labelledby={id}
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
              <option value="">
                {t("dialogs.agent.voice.none", {
                  voice: voiceOf(provider, undefined),
                })}
              </option>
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
      <p style={{ ...dialogHint, margin: "6px 0 0" }}>
        {t("dialogs.agent.voice.hint", {
          // A catalog value never carries a lone angle bracket (ruling 19).
          place: `${t("common.integrations")} > ${t("integrations.tabs.voice")}`,
        })}
      </p>
    </fieldset>
  );
}
