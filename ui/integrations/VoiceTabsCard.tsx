// The Voice page (task 6b3e5565): the office's default and the viewer's own
// choices on two tabs of one card, and under it, once for both tabs, the notes
// on Google and OpenAI. A note shows while either tab uses the engine it is
// about, so a tab change moves nothing.

import { useState } from "react";
import type { VoiceRow } from "../../shared/office-links.ts";
import { useI18n } from "../i18n.tsx";
import {
  ScopeTabsCard,
  type Scope,
  type ScopeTabsProps,
} from "./ScopeTabsCard.tsx";
import { VoiceSection, type VoiceUse } from "./VoiceSection.tsx";
import { hintText } from "./kit.tsx";
import { targetKey } from "./target.ts";

export function VoiceTabsCard({
  onGone,
  onVariables,
  voiceRow,
  ...tabs
}: ScopeTabsProps & {
  onGone: () => void;
  // The Variables link of a tab: it opens the same scope there.
  onVariables: (scope: Scope) => void;
  // The door from a chat's phone or mic button: the marked row is on the
  // Personal tab.
  voiceRow?: VoiceRow;
}) {
  const { t } = useI18n();
  const { target, role } = tabs;
  const [officeUse, setOfficeUse] = useState<VoiceUse | null>(null);
  const [personalUse, setPersonalUse] = useState<VoiceUse | null>(null);
  const uses = [officeUse, personalUse].filter((use) => use !== null);
  const note = (name: string, text: string, marginTop = 6) => (
    <p
      data-voice-note={name}
      style={{ ...hintText, margin: `${marginTop}px 0 0` }}
    >
      {text}
    </p>
  );
  return (
    <>
      <ScopeTabsCard
        {...tabs}
        page="voice"
        opensOn={voiceRow ? "personal" : undefined}
        who={(scope) =>
          scope === "office"
            ? t(
                role === "owner"
                  ? "integrations.voice.officeWho"
                  : "integrations.voice.officeWhoMember",
              )
            : null
        }
      >
        {(scope) =>
          scope === "office" ? (
            <VoiceSection
              target={{ kind: "office" }}
              onVariables={() => onVariables("office")}
              onUse={setOfficeUse}
            />
          ) : (
            <VoiceSection
              key={targetKey(target)}
              target={target}
              onGone={onGone}
              onVariables={() => onVariables("personal")}
              voiceRow={target.kind === "self" ? voiceRow : undefined}
              onUse={setPersonalUse}
            />
          )
        }
      </ScopeTabsCard>
      {/* Always: calls use Google, whatever the picks are. */}
      {note("google-free", t("integrations.voice.googleFree"), 12)}
      {uses.some((use) => use.voiceOutput === "google") &&
        note("google-limit", t("integrations.voice.googleLimit"))}
      {uses.some(
        (use) => use.voiceInput !== "browser" || use.voiceOutput !== "browser",
      ) && note("where", t("integrations.voice.where"))}
    </>
  );
}
