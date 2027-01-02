import { useState } from "react";
import type { AgentChoiceInteraction } from "../../shared/types.ts";
import { apiFetch } from "../api.ts";
import { useAgentWrite } from "../hooks/useCan.ts";
import { useI18n } from "../i18n.tsx";
import { choiceCardText } from "../../shared/i18n/log-message.ts";

export function ChoiceInteractionCard({
  interaction,
}: {
  interaction: AgentChoiceInteraction;
}) {
  const i18n = useI18n();
  const canWrite = useAgentWrite(interaction.agentId) === "all";
  const [submitting, setSubmitting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const text = choiceCardText(i18n, interaction);

  async function choose(value: string) {
    if (submitting) return;
    setSubmitting(value);
    setError(null);
    try {
      await apiFetch(
        "POST",
        `/api/agents/${interaction.agentId}/interactions/${interaction.id}/respond`,
        { value },
      );
    } catch {
      setSubmitting(null);
      setError(i18n.t("logView.interaction.failed"));
    }
  }

  return (
    <section
      aria-label={text.title}
      style={{
        margin: "12px 0 16px",
        padding: 16,
        border: "1px solid var(--border-strong)",
        borderRadius: 12,
        background: "var(--bg-surface)",
        boxShadow: "0 8px 24px rgba(0, 0, 0, 0.12)",
      }}
    >
      <div
        style={{
          color: "var(--text-primary)",
          fontSize: 14,
          fontWeight: 650,
          marginBottom: 10,
        }}
      >
        {text.title}
      </div>
      <div style={{ display: "grid", gap: 8 }}>
        {interaction.choices.map((choice, index) => (
          <button
            key={choice.value}
            type="button"
            disabled={submitting !== null || !canWrite}
            aria-current={choice.current ? "true" : undefined}
            onClick={() => void choose(choice.value)}
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              width: "100%",
              minHeight: 42,
              padding: "9px 12px",
              border: choice.current
                ? "1px solid var(--accent)"
                : "1px solid var(--border)",
              borderRadius: 9,
              color:
                submitting && submitting !== choice.value
                  ? "var(--text-hint)"
                  : "var(--text-primary)",
              background: choice.current ? "var(--bg-hover)" : "var(--bg-code)",
              cursor: submitting ? "wait" : "pointer",
              textAlign: "left",
            }}
          >
            <span>
              <span style={{ display: "block", fontWeight: 600 }}>
                {index + 1}. {text.choices[index]?.label}
              </span>
              {text.choices[index]?.description && (
                <span
                  style={{
                    display: "block",
                    // A choice that is off is dim as a whole.
                    color: canWrite ? "var(--text-secondary)" : "inherit",
                    fontSize: 12,
                    marginTop: 2,
                  }}
                >
                  {text.choices[index]?.description}
                </span>
              )}
            </span>
            {choice.current && (
              <span
                style={{
                  color: canWrite ? "var(--accent-text)" : "inherit",
                  fontSize: 11,
                  flexShrink: 0,
                }}
              >
                {i18n.t("logView.interaction.current")}
              </span>
            )}
          </button>
        ))}
      </div>
      {/* How to reply, for a member who can. */}
      {canWrite && (
        <div
          style={{
            color: "var(--text-secondary)",
            fontSize: 12,
            marginTop: 10,
          }}
        >
          {text.instruction}
        </div>
      )}
      {error && (
        <div
          role="alert"
          style={{ color: "var(--red-text)", fontSize: 12, marginTop: 8 }}
        >
          {error}
        </div>
      )}
    </section>
  );
}
