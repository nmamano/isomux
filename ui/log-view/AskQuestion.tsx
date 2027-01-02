// The question of a messaging app on the card of a draft (messaging.question):
// Gmail asks the member before it sends. In the app's own words, which quote
// the email: plain text, no mark and no link, and the browser translates none.

import { useI18n } from "../i18n.tsx";
import { noTranslate } from "../no-translate.ts";
import { GMAIL_APP } from "../../shared/gmail.ts";
import type { AskMemberWire } from "../../shared/types.ts";

export function AskQuestion({
  messaging,
  isMobile,
}: {
  messaging: AskMemberWire["messaging"];
  isMobile: boolean;
}) {
  const { t } = useI18n();
  const question = messaging?.question;
  if (!question) return null;
  const fontSize = isMobile ? 13 : 12;
  return (
    <>
      {messaging?.app === GMAIL_APP && (
        <div style={{ marginTop: 8, color: "var(--text-dim)", fontSize }}>
          {t("asks.googleAsks")}
        </div>
      )}
      <div
        data-ask-question=""
        {...noTranslate()}
        style={{
          marginTop: 4,
          padding: "8px 10px",
          borderRadius: 8,
          border: "1px solid var(--border-medium)",
          background: "var(--bg-surface-solid)",
          color: "var(--text-primary)",
          fontSize,
          lineHeight: 1.5,
          overflowWrap: "anywhere",
        }}
      >
        <div style={{ fontWeight: 600 }}>{question.title}</div>
        <div
          style={{
            marginTop: 4,
            whiteSpace: "pre-wrap",
            maxHeight: 240,
            overflowY: "auto",
          }}
        >
          {question.text}
        </div>
      </div>
    </>
  );
}
