// The first-use prompt of an app on the member's computer, as an ask
// (server/computer-prompts.ts, task 1557fc23): the companion's three answers,
// sent at once to the card's own route. The card closes when the companion
// says the prompt settled, at the computer or here; the first answer wins.

import { useState } from "react";

import type { AskMemberWire, ComputerAskPrompt } from "../../shared/types.ts";
import { apiFetch, ApiError } from "../api.ts";
import { useI18n, type UiTranslator } from "../i18n.tsx";
import { useAppState, useDispatch } from "../store.tsx";
import { timeSince } from "../../shared/i18n/time.ts";
import {
  dialogSaveBtn,
  filledSecondaryBtn,
} from "../components/dialog-styles.ts";
import { AskAboutButton } from "./AskAboutButton.tsx";
import { AskIdChip } from "./AskIdChip.tsx";
import { Data } from "../components/Data.tsx";

const ANSWERS = ["session", "always", "deny"] as const;
type Answer = (typeof ANSWERS)[number];

// The card's title, which the collapsed stack shows too.
export function computerAskTitle(
  t: UiTranslator["t"],
  computer: ComputerAskPrompt,
): string {
  return t("cards.computerPrompt.title", { computer: computer.computerName });
}

const hintStyle = {
  fontSize: 12,
  color: "var(--text-secondary)",
  margin: "0 0 8px",
} as const;

export function ComputerAskCard({
  entry,
  computer,
  isMobile,
  onFocusAgent,
  onChatAgent,
}: {
  entry: AskMemberWire;
  computer: ComputerAskPrompt;
  isMobile: boolean;
  onFocusAgent?: (agentId: string) => void;
  onChatAgent?: (agentId: string) => void;
}) {
  const { t, rich, language } = useI18n();
  const dispatch = useDispatch();
  const { agents } = useAppState();
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const agent = agents.find((a) => a.id === entry.agentId);
  const since = timeSince(language, entry.createdAt);
  const age = since.kind === "now" ? t("common.justNow") : since.text;

  async function answer(choice: Answer) {
    setBusy(true);
    setError(null);
    try {
      await apiFetch(
        "POST",
        `/api/asks/${encodeURIComponent(entry.id)}/computer-answer`,
        { answer: choice, updatedAt: entry.updatedAt },
      );
      // The card closes when the companion says the prompt settled.
      setSent(true);
    } catch (caught) {
      // 404: the card closed elsewhere; the push removes it too. Offline:
      // the card closed, and the prompt waits on the computer.
      if (caught instanceof ApiError && caught.status === 404) {
        dispatch({ type: "ask_removed", id: entry.id });
        return;
      }
      setError(
        caught instanceof ApiError && caught.code === "computer_offline"
          ? t("cards.computerPrompt.offline")
          : t("cards.computerPrompt.failed"),
      );
      setBusy(false);
    }
  }

  const fontSize = isMobile ? 14 : 13;
  const label: Record<Answer, string> = {
    session: t("cards.computerPrompt.session"),
    always: t("cards.computerPrompt.always"),
    deny: t("cards.computerPrompt.deny"),
  };

  return (
    <div
      data-ask={entry.id}
      data-computer-prompt={computer.promptId}
      style={{
        padding: isMobile ? "9px 10px 10px 11px" : "8px 10px 9px 11px",
        borderRadius: 8,
        background: "var(--bg-subtle)",
        border: "1px solid var(--border-light)",
        borderLeft: "3px solid var(--accent)",
        marginBottom: 6,
        fontFamily: "var(--font-ui)",
        fontSize,
      }}
    >
      <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
        <div
          style={{
            flex: 1,
            minWidth: 0,
            fontWeight: 650,
            color: "var(--text-primary)",
            marginBottom: 4,
            overflowWrap: "break-word",
          }}
        >
          {computerAskTitle(t, computer)}
        </div>
        {!isMobile && <AskIdChip id={entry.id} isMobile={isMobile} />}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-end",
            flexShrink: 0,
          }}
        >
          <span
            style={{ color: "var(--text-ghost)", fontSize: isMobile ? 12 : 11 }}
          >
            {age}
          </span>
          {isMobile && <AskIdChip id={entry.id} isMobile={isMobile} />}
        </div>
      </div>
      <p
        style={{
          margin: "0 0 6px",
          color: "var(--text-primary)",
          overflowWrap: "anywhere",
        }}
      >
        {rich("cards.computerPrompt.wants", {
          agent: <Data>{agent?.name ?? entry.agentId}</Data>,
          app: <Data>{computer.app}</Data>,
        })}
      </p>
      <p style={hintStyle}>{t("cards.computerPrompt.reach")}</p>
      {computer.whole && (
        <p
          style={{
            ...hintStyle,
            fontWeight: 650,
            color: "var(--text-primary)",
          }}
        >
          {t("cards.computerPrompt.whole")}
        </p>
      )}
      {error && (
        <p role="alert" style={{ ...hintStyle, color: "var(--red-text)" }}>
          {error}
        </p>
      )}
      {sent ? (
        <p role="status" style={hintStyle}>
          {t("cards.computerPrompt.sent")}
        </p>
      ) : (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {ANSWERS.map((choice) => (
            <button
              key={choice}
              type="button"
              data-computer-answer={choice}
              style={choice === "deny" ? filledSecondaryBtn : dialogSaveBtn}
              disabled={busy}
              onClick={() => void answer(choice)}
            >
              {label[choice]}
            </button>
          ))}
          <AskAboutButton
            entry={entry}
            style={filledSecondaryBtn}
            disabled={busy}
            onFocusAgent={onFocusAgent}
            onChatAgent={onChatAgent}
          />
        </div>
      )}
    </div>
  );
}
