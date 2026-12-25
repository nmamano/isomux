// The button that calls an agent (task d49f6630), beside the composer's mic,
// in a browser that can call. Until the member has picked Google in
// Integrations > Voice and has a key, a press opens that tab, which says what
// is missing (task 997aa51e).

import { useContext, useEffect, useState } from "react";
import type { AgentInfo, LogEntry } from "../../shared/types.ts";
import {
  voiceKeySourceUsable,
  type VoiceStatusRes,
} from "../../shared/voice.ts";
import { apiFetch } from "../api.ts";
import { PhoneIcon } from "../components/PhoneIcon.tsx";
import { useI18n } from "../i18n.tsx";
import { canUse } from "../hooks/useCan.ts";
import { useSelfUser } from "../hooks/useSelfUser.ts";
import { secondaryBorder, secondaryFill } from "../components/dialog-styles.ts";
import { OfficeLinkOpener } from "../office-link.tsx";
import { useFeatures } from "../store.tsx";
import { browserCanCall, startCall, useActiveCall } from "./active-call.ts";

type CallAccess = "hidden" | "setup" | "ready";

// What a press does for this member on this page.
function useCallAccess(): CallAccess {
  const self = useSelfUser();
  const { llmConnected } = useFeatures();
  const canCall =
    llmConnected &&
    self !== null &&
    // The call route refuses the others, and their pack can hide the tab.
    canUse(self, "voice", "write") &&
    browserCanCall();
  const picked =
    self?.voiceInput === "google" || self?.voiceOutput === "google";
  const keyMissing = useGoogleKeyMissing(canCall && picked);
  if (!canCall) return "hidden";
  return picked && !keyMissing ? "ready" : "setup";
}

// False until the office says so, and after a failed read: a call has to start
// inside the press, which cannot wait for the answer. The call bar then tells
// of a missing key. Never cached: a key added in Variables counts at the next
// open of the chat.
function useGoogleKeyMissing(read: boolean): boolean {
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    if (!read) return;
    let live = true;
    apiFetch<VoiceStatusRes | undefined>("GET", "/api/voice").then(
      (status) => {
        // A page that is not JSON (a sign-in proxy) gives no status.
        if (live && status?.keys)
          setMissing(!voiceKeySourceUsable(status.keys.google?.source ?? null));
      },
      () => {},
    );
    return () => {
      live = false;
      setMissing(false);
    };
  }, [read]);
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
  const access = useCallAccess();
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
      onClick={() => {
        if (setup)
          openLink?.({ page: "integrations", tab: "voice", forCalls: true });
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
