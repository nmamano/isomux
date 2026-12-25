// The button that calls an agent (task d49f6630), beside the composer's mic.
// It shows for a member who picked Google in Integrations > Voice, in a
// browser that can call. The press finds a missing key, as the mic's does.

import type { AgentInfo, LogEntry } from "../../shared/types.ts";
import type { UserView } from "../user-merge.ts";
import { PhoneIcon } from "../components/PhoneIcon.tsx";
import { useI18n } from "../i18n.tsx";
import { useSelfUser } from "../hooks/useSelfUser.ts";
import { secondaryBorder, secondaryFill } from "../components/dialog-styles.ts";
import { useFeatures } from "../store.tsx";
import { browserCanCall, startCall, useActiveCall } from "./active-call.ts";

// Whether this member can call from this page.
export function useCanCall(): boolean {
  const self: UserView | null = useSelfUser();
  const { llmConnected } = useFeatures();
  return (
    llmConnected &&
    (self?.voiceInput === "google" || self?.voiceOutput === "google") &&
    browserCanCall()
  );
}

export function CallButton({
  agent,
  log,
}: {
  agent: AgentInfo;
  log: readonly LogEntry[];
}) {
  const { t } = useI18n();
  const call = useActiveCall();
  const canCall = useCanCall();
  const running = call !== null && call.view.phase !== "ended";
  // One call at a time. The bar has this one's buttons.
  if (!canCall || running) return null;
  const label = t("call.start", { name: agent.name });
  return (
    <button
      type="button"
      data-call-start=""
      onClick={() => startCall(agent, log)}
      title={label}
      aria-label={label}
      // The mic's place and look (ComposerMic in ui/log-view/composer-parts.tsx).
      style={{
        flexShrink: 0,
        alignSelf: "flex-end",
        width: 36,
        height: 36,
        marginTop: -9,
        borderRadius: 6,
        border: secondaryBorder,
        background: secondaryFill,
        color: "var(--text-muted)",
        cursor: "pointer",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 0,
      }}
    >
      <PhoneIcon />
    </button>
  );
}
