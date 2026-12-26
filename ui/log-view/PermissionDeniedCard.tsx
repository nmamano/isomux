// A command that the permission check refused, with the button to run it.
import { useState } from "react";
import type { LogEntry } from "../../shared/types.ts";
import { errorText } from "../error-text.ts";
import { useI18n } from "../i18n.tsx";
import { commandForPermissionDenial } from "../../shared/permission-denial.ts";
import { isRunnableCommand } from "../../shared/runnable-command.ts";

// The refused card's Run (task 0faacc4e): POSTs the run of the refused
// command; rejects when the server refuses it.
export type RunDeniedCommand = (
  toolUseId: string,
  command: string,
) => Promise<void>;

// Compact card for a tool call auto-denied without an interactive prompt
// (metadata.permissionDenied on a system entry - auto-mode classifier, deny
// rule, dontAsk). Styled distinctly from both SystemMessage and the error
// block: a red-edged card, since the denial is a policy outcome the member
// should notice, not an agent failure. No Unicode glyph for the marker (iOS
// Safari emoji-renders glyphs, overriding CSS color).
export function PermissionDeniedCard({
  denial,
  turnEntries,
  onRunDeniedCommand,
  isMobile,
}: {
  denial: {
    toolUseId?: string;
    toolName?: string;
    message?: string;
    decisionReason?: string;
  };
  turnEntries?: LogEntry[];
  onRunDeniedCommand?: RunDeniedCommand;
  isMobile?: boolean;
}) {
  const { t } = useI18n();
  // Prefer the deciding component's human-readable reason; the message (what
  // the model was told) is the fallback and stays available on hover.
  const reason = denial.decisionReason || denial.message;
  const found = commandForPermissionDenial(denial, turnEntries);
  const command =
    found !== null && isRunnableCommand(found) && onRunDeniedCommand
      ? found
      : null;
  // The confirm is open; a Run is on its way; the last Run's refusal.
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    if (sending || !command || !denial.toolUseId || !onRunDeniedCommand) return;
    setSending(true);
    setError(null);
    try {
      await onRunDeniedCommand(denial.toolUseId, command);
      setConfirming(false);
    } catch (err) {
      setError(errorText(t, err));
      setConfirming(false);
    } finally {
      setSending(false);
    }
  };
  const button = {
    padding: isMobile ? "6px 14px" : "4px 12px",
    borderRadius: 6,
    fontSize: 12,
    fontFamily: "var(--font-ui)",
    cursor: "pointer",
    flexShrink: 0,
  } as const;
  const green = {
    border: "1px solid var(--green-border)",
    background: "var(--green-bg)",
    color: "var(--green-text)",
  } as const;
  return (
    <div
      style={{
        margin: "8px 0",
        padding: "5px 10px",
        borderLeft: "3px solid var(--red)",
        borderRadius: 4,
        background: "var(--bg-code)",
        fontSize: isMobile ? 13 : 12,
        display: "flex",
        gap: 6,
        alignItems: "baseline",
        flexWrap: "wrap",
      }}
      title={denial.message}
    >
      <span
        style={{ color: "var(--red-text)", fontWeight: 600, flexShrink: 0 }}
      >
        {t("cards.toolCall.denied")}
      </span>
      {denial.toolName && (
        <span
          style={{
            color: "var(--text-primary)",
            fontFamily: "'JetBrains Mono',monospace",
            fontWeight: 600,
            flexShrink: 0,
          }}
        >
          {denial.toolName}
        </span>
      )}
      {reason && (
        <span style={{ color: "var(--text-dim)", overflowWrap: "anywhere" }}>
          {reason}
        </span>
      )}
      {command && !confirming && (
        <button
          type="button"
          data-denied-run="open"
          onClick={() => {
            setError(null);
            setConfirming(true);
          }}
          style={{ ...button, ...green, marginLeft: "auto" }}
          title={t("cards.toolCall.runDeniedHint")}
        >
          {t("cards.toolCall.runDenied")}
        </button>
      )}
      {command && confirming && (
        <div
          data-denied-run-confirm=""
          style={{
            flexBasis: "100%",
            marginTop: 4,
            padding: "8px 10px",
            borderRadius: 8,
            background: "var(--bg-subtle)",
            border: "1px solid var(--border)",
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 8,
          }}
        >
          <span
            style={{
              flexBasis: "100%",
              color: "var(--text-primary)",
              fontSize: isMobile ? 14 : 12,
            }}
          >
            {t("cards.toolCall.runDeniedConfirm")}
          </span>
          <code
            style={{
              flex: "1 1 100%",
              minWidth: 0,
              fontFamily: "'JetBrains Mono',monospace",
              fontSize: 13,
              color: "var(--text-secondary)",
              whiteSpace: "pre-wrap",
              wordBreak: "break-all",
            }}
          >
            {command}
          </code>
          <button
            type="button"
            data-denied-run="cancel"
            onClick={() => setConfirming(false)}
            style={{
              ...button,
              marginLeft: "auto",
              border: "1px solid var(--border-medium)",
              background: "var(--btn-surface)",
              color: "var(--text-primary)",
            }}
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            data-denied-run="confirm"
            disabled={sending}
            onClick={() => void run()}
            style={{ ...button, ...green, fontWeight: 600 }}
          >
            {t(
              sending
                ? "cards.terminalCommand.running"
                : "cards.terminalCommand.run",
            )}
          </button>
        </div>
      )}
      {error && (
        <span
          role="alert"
          data-denied-run-error=""
          style={{
            flexBasis: "100%",
            color: "var(--red-text)",
            fontSize: isMobile ? 13 : 12,
          }}
        >
          {error}
        </span>
      )}
    </div>
  );
}
