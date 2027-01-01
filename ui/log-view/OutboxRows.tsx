// The composer's outbox (task 51de8814): one row per attempt the server has
// not acknowledged yet, above the composer. A pending row says it is sending;
// a failed row says it was not sent, why, and offers Resend / Edit / Discard.

import { useI18n } from "../i18n.tsx";
import { reasonText } from "../error-text.ts";
import { sendFailureNode } from "../send-failure-node.tsx";
import {
  discardAttempt,
  resendAttempt,
  useOutbox,
  type OutboxAttempt,
} from "./outbox.ts";
import {
  armedConfirmLook,
  secondaryBorder,
  secondaryFill,
} from "../components/dialog-styles.ts";
import { useConfirmStep } from "../hooks/useConfirmStep.ts";

export function OutboxRows({
  agentId,
  isMobile,
  onEdit,
  readOnly = false,
}: {
  agentId: string;
  isMobile?: boolean;
  onEdit: (id: string) => void;
  // The member may not write here now: a row can only be discarded.
  readOnly?: boolean;
}) {
  const i18n = useI18n();
  const attempts = useOutbox(agentId);
  // Discard has no Undo, so it asks first. One row is armed at a time.
  const discardStep = useConfirmStep();
  if (attempts.length === 0) return null;

  const reason = (attempt: OutboxAttempt): string | null => {
    const error = attempt.error;
    if (!error) return null;
    if (error.kind === "interrupted")
      return i18n.t("logView.outbox.interrupted");
    return reasonText(i18n.t, error);
  };

  const button = (danger?: boolean) => ({
    padding: "2px 10px",
    borderRadius: 4,
    border: danger ? secondaryBorder : "1px solid var(--accent)",
    background: danger ? secondaryFill : "var(--accent-bg)",
    color: danger ? "var(--text-muted)" : "var(--accent-text)",
    fontSize: 11,
    fontWeight: 600,
    cursor: "pointer",
  });

  return (
    <div
      data-outbox
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 6,
        marginBottom: 8,
        maxHeight: isMobile ? 200 : 240,
        overflowY: "auto",
        // It scrolls by itself; in the composer's column others give way.
        flexShrink: 0,
      }}
    >
      {attempts.map((attempt) => {
        const failed = attempt.status === "failed";
        const why = reason(attempt);
        const attachmentCount = attempt.attachments?.length ?? 0;
        return (
          <div
            key={attempt.id}
            data-outbox-attempt={attempt.status}
            role={failed ? "alert" : "status"}
            style={{
              padding: "6px 10px",
              borderRadius: 8,
              background: failed
                ? "var(--red-bg, rgba(192,57,43,0.12))"
                : "var(--bg-hover)",
              border: `1px solid ${failed ? "var(--red, #c0392b)" : "var(--border-medium)"}`,
              fontSize: isMobile ? 13 : 12,
              fontFamily: "var(--font-ui)",
              color: "var(--text-secondary)",
            }}
          >
            <div
              style={{
                fontSize: isMobile ? 11 : 10,
                fontWeight: 600,
                color: failed ? "var(--red-text)" : "var(--text-muted)",
                marginBottom: 2,
                textTransform: "uppercase",
                letterSpacing: "0.05em",
              }}
            >
              {failed
                ? i18n.t("logView.outbox.notSent")
                : i18n.t("logView.outbox.sending")}
            </div>
            {attempt.text && (
              <div
                style={{
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                  lineHeight: 1.4,
                  maxHeight: isMobile ? "4.2em" : "3.5em",
                  overflow: "hidden",
                }}
              >
                {attempt.text}
              </div>
            )}
            {attachmentCount > 0 && (
              <div
                style={{
                  fontSize: isMobile ? 11 : 10,
                  color: "var(--text-muted)",
                  marginTop: attempt.text ? 4 : 0,
                  fontStyle: "italic",
                }}
              >
                {i18n.tn("logView.queue.attachments", attachmentCount)}
              </div>
            )}
            {failed && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 8,
                  marginTop: 6,
                }}
              >
                {why && (
                  <span
                    style={{
                      flex: 1,
                      minWidth: 0,
                      fontSize: isMobile ? 12 : 11,
                      color: "var(--red-text)",
                    }}
                  >
                    {sendFailureNode(why)}
                  </span>
                )}
                <button
                  data-outbox-action="resend"
                  disabled={readOnly}
                  style={button()}
                  onClick={() => resendAttempt(attempt.id)}
                >
                  {i18n.t("logView.outbox.resend")}
                </button>
                <button
                  data-outbox-action="edit"
                  disabled={readOnly}
                  style={button()}
                  onClick={() => onEdit(attempt.id)}
                >
                  {i18n.t("common.edit")}
                </button>
                <button
                  data-outbox-action="discard"
                  {...discardStep.bind(attempt.id)}
                  style={{
                    ...button(true),
                    ...(discardStep.armed === attempt.id
                      ? armedConfirmLook
                      : null),
                  }}
                  onClick={() =>
                    discardStep.confirm(attempt.id, () =>
                      discardAttempt(attempt.id),
                    )
                  }
                >
                  {i18n.t(
                    discardStep.armed === attempt.id
                      ? "common.confirmQuestion"
                      : "common.discard",
                  )}
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
