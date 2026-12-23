// The restore list of the spawn dialog (EditAgentDialog).

import type { KilledAgentSummary } from "../../shared/types.ts";
import { useI18n } from "../i18n.tsx";
import { useAppState } from "../store.tsx";
import { dialogLabel } from "./dialog-styles.ts";
import { noTranslate } from "../no-translate.ts";
import { groupKilledAgentsByRoom } from "../agent-groups.ts";
import { ENGINE_ACCENT } from "../engine-options.ts";

// The agents that left, to revive at this desk.
export function RestoreAgents({
  reviving,
  error,
  onRevive,
}: {
  // The agent whose revive runs.
  reviving: string | null;
  error: string | null;
  onRevive: (agent: KilledAgentSummary) => void;
}) {
  const { t } = useI18n();
  const { killedAgents, rooms } = useAppState();
  if (killedAgents.length === 0) return null;
  return (
    <section
      className="agent-settings-group agent-restore-section"
      style={{
        paddingTop: 16,
        paddingBottom: 14,
        borderTop: "1px solid var(--border)",
      }}
    >
      <h4 className="agent-settings-group-title">
        {t("dialogs.agent.group.restore")}
      </h4>
      <label style={dialogLabel}>{t("dialogs.agent.revive")}</label>
      {/* Grouped by room (AGENTS.md "UI rules"): one row per room,
          its name first, as the task assignee chips do. */}
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        {groupKilledAgentsByRoom(killedAgents, rooms).map((group) => (
          <div
            key={group.roomId}
            data-revive-group={group.roomId}
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              gap: 6,
            }}
          >
            <span
              {...noTranslate()}
              style={{
                fontSize: 11,
                color: "var(--text-hint)",
                fontFamily: "var(--font-ui)",
                marginRight: 2,
              }}
            >
              {group.roomName}
            </span>
            {group.agents.map((killedAgent) => {
              const isThisReviving = reviving === killedAgent.id;
              return (
                <button
                  key={killedAgent.id}
                  {...noTranslate()}
                  type="button"
                  disabled={reviving !== null}
                  title={killedAgent.topic ?? undefined}
                  onClick={() => onRevive(killedAgent)}
                  style={{
                    // A tint of the engine color, so the chip shows
                    // against the dialog's own surface.
                    background: `color-mix(in srgb, ${ENGINE_ACCENT[killedAgent.agentType]} 22%, transparent)`,
                    border: `1.5px solid ${ENGINE_ACCENT[killedAgent.agentType]}`,
                    borderRadius: 999,
                    padding: "5px 10px",
                    fontSize: 12,
                    color: "var(--text-primary)",
                    cursor: "pointer",
                  }}
                >
                  {isThisReviving
                    ? t("dialogs.agent.reviving")
                    : killedAgent.name}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      {error && (
        <p
          style={{
            margin: "8px 0 0",
            fontSize: 12,
            color: "var(--red-text)",
          }}
        >
          {error}
        </p>
      )}
    </section>
  );
}
