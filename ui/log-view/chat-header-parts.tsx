// The small parts that the desktop and the phone chat header share.
import { useEffect, useState } from "react";
import type {
  AgentInfo,
  AgentState,
  PendingPromptKind,
} from "../../shared/types.ts";
import { useI18n } from "../i18n.tsx";
import { noTranslate } from "../no-translate.ts";
import { PENDING_PROMPT_LABEL } from "../pending-prompt.ts";
import {
  STATE_LABEL_KEYS,
  escalationColor,
  formatElapsed,
} from "./ActivityIndicator.tsx";

// Header label for an agent parked on a two-step prompt. It
// sits where the activity indicator would be if a turn were running - which is
// blank for a parked agent, since `waiting_for_response` has no STATE_LABEL_KEYS
// entry, so a parked agent rendered identically to one that had simply finished
// its turn. Static, with no elapsed timer: the wait ends when a human or agent
// answers, and counting up would imply the agent is working on something.
export function PendingPromptLabel({ kind }: { kind: PendingPromptKind }) {
  const { t } = useI18n();
  return (
    <span
      style={{
        fontSize: 11,
        fontWeight: 600,
        color: "var(--orange-text)",
        whiteSpace: "nowrap",
      }}
    >
      {t(PENDING_PROMPT_LABEL[kind])}
    </span>
  );
}

// The agent's model is gone from its engine's list (AgentInfo.goneModel). An
// SVG, not a glyph: iOS draws glyphs through the emoji font.
export function GoneModelMark({
  model,
  onClick,
}: {
  model: string;
  onClick: () => void;
}) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      data-gone-model
      onClick={onClick}
      title={t("logView.goneModelTitle", { model })}
      style={{
        display: "inline-flex",
        alignItems: "center",
        padding: 0,
        border: "none",
        background: "none",
        color: "var(--orange-text)",
        cursor: "pointer",
        lineHeight: 1,
        flexShrink: 0,
      }}
    >
      <svg
        width="13"
        height="13"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
        <line x1="12" y1="9" x2="12" y2="13" />
        <line x1="12" y1="17" x2="12.01" y2="17" />
      </svg>
    </button>
  );
}

export function HeaderTimer({
  state,
  stateChangedAt,
  phone = false,
}: {
  state: AgentState;
  stateChangedAt?: number;
  /** Only the time: the status light says the state, and the agent's name
   * needs the width. */
  phone?: boolean;
}) {
  const { t } = useI18n();
  const labelKey = STATE_LABEL_KEYS[state];
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(id);
  }, []);
  const elapsedMs = stateChangedAt ? now - stateChangedAt : 0;
  const baseColor =
    state === "waiting_for_response"
      ? "var(--purple-text)"
      : "var(--green-text)";
  const color = escalationColor(elapsedMs, baseColor);
  return (
    <>
      {!phone && <span style={{ color: "var(--text-ghost)" }}>&middot;</span>}
      <span
        style={{
          color,
          fontSize: 12,
          display: "inline-flex",
          whiteSpace: "nowrap",
          flexShrink: 0,
        }}
      >
        {!phone && labelKey && t(labelKey)}
        <span
          {...noTranslate()}
          style={{
            width: phone ? undefined : "5ch",
            marginLeft: phone ? undefined : "0.35em",
            textAlign: "right",
            fontVariantNumeric: "tabular-nums",
          }}
        >
          {formatElapsed(elapsedMs)}
        </span>
      </span>
    </>
  );
}

export function showAgentSubscriptionUsageIndicator(
  agentType: AgentInfo["agentType"],
): boolean {
  return agentType !== "opencode";
}
