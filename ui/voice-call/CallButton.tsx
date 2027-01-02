// The button that calls an agent (task d49f6630), beside the composer's mic,
// in a browser that can call. While the member has no Google key that a call
// can use, a press opens Integrations > Voice, which says what is missing
// (tasks 997aa51e, 49d3a134).

import { useCallback, useContext, useEffect, useRef, useState } from "react";
import type { AgentInfo, LogEntry } from "../../shared/types.ts";
import {
  voiceKeySourceUsable,
  type VoiceStatusRes,
} from "../../shared/voice.ts";
import { apiFetch } from "../api.ts";
import { PhoneIcon } from "../components/PhoneIcon.tsx";
import { useI18n } from "../i18n.tsx";
import { canUse, takesMessage, useAgentWrite } from "../hooks/useCan.ts";
import { useSelfUser } from "../hooks/useSelfUser.ts";
import { secondaryBorder, secondaryFill } from "../components/dialog-styles.ts";
import { OfficeLinkOpener } from "../office-link.tsx";
import { onManagedEnvSaved } from "../connections-events.ts";
import { isWorkingState, useFeatures } from "../store.tsx";
import { browserCanCall, startCall, useActiveCall } from "./active-call.ts";

type CallAccess = "hidden" | "setup" | "ready";

// What a press does for this member on this page.
function useCallAccess(agentWorks: boolean): CallAccess {
  const self = useSelfUser();
  const { llmConnected } = useFeatures();
  const canCall =
    llmConnected &&
    self !== null &&
    // The call route refuses the others, and their pack can hide the tab.
    canUse(self, "voice", "write") &&
    browserCanCall();
  const keyMissing = useGoogleKeyMissing(canCall, agentWorks);
  if (!canCall) return "hidden";
  return keyMissing ? "setup" : "ready";
}

// False until the office says so, and after a failed read: a call has to start
// inside the press, which cannot wait for the answer. The call bar then tells
// of a missing key.
//
// A new key counts with no page reload. It can come from another tab or
// window, from this page, or through the agent of this chat: the key is read
// again at each of these, and the last answer stays until then.
function useGoogleKeyMissing(read: boolean, agentWorks: boolean): boolean {
  const [missing, setMissing] = useState(false);
  // The newest read: only its answer counts.
  const newest = useRef<object | null>(null);
  const readKey = useCallback(() => {
    const mine = (newest.current = {});
    apiFetch<VoiceStatusRes | undefined>("GET", "/api/voice").then(
      (status) => {
        // A page that is not JSON (a sign-in proxy) gives no status.
        if (newest.current === mine && status?.keys)
          setMissing(!voiceKeySourceUsable(status.keys.google?.source ?? null));
      },
      () => {},
    );
  }, []);
  useEffect(() => {
    if (!read) return;
    const onVisibility = () => {
      if (document.visibilityState !== "hidden") readKey();
    };
    readKey();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", readKey);
    const offSaved = onManagedEnvSaved(readKey);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", readKey);
      offSaved();
      newest.current = null;
      setMissing(false);
    };
  }, [read, readKey]);
  // The agent starts or stops work. With a key, its turns ask for nothing.
  const worked = useRef(agentWorks);
  useEffect(() => {
    if (worked.current === agentWorks) return;
    worked.current = agentWorks;
    if (missing) readKey();
  }, [agentWorks, missing, readKey]);
  return missing;
}

// `hidden` draws nothing. A caller that leaves the button out instead loses
// what it knows of the key, and reads it again.
export function CallButton({
  agent,
  log,
  hidden = false,
}: {
  agent: AgentInfo;
  log: readonly LogEntry[];
  hidden?: boolean;
}) {
  const { t } = useI18n();
  const call = useActiveCall();
  const access = useCallAccess(isWorkingState(agent.state));
  // What the member says goes to the agent as a message.
  const canSend = takesMessage(useAgentWrite(agent.id));
  const openLink = useContext(OfficeLinkOpener);
  const running = call !== null && call.view.phase !== "ended";
  // One call at a time. The bar has this one's buttons.
  if (hidden || access === "hidden" || running) return null;
  const setup = access === "setup";
  if (setup && !openLink) return null;
  const label = setup ? t("call.setUp") : t("call.start", { name: agent.name });
  return (
    <button
      type="button"
      data-call-start=""
      data-call-setup={setup ? "" : undefined}
      disabled={!canSend}
      onClick={() => {
        if (setup)
          openLink?.({ page: "integrations", tab: "voice", voiceRow: "calls" });
        else startCall(agent, log);
      }}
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
