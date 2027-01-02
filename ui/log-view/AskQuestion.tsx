// The question of a messaging app on the card of a draft (messaging.question):
// Gmail asks the member before it sends. In the app's own words, which quote
// the email: plain text, no mark and no link, and the browser translates none.

import { useI18n } from "../i18n.tsx";
import { noTranslate } from "../no-translate.ts";
import { GMAIL_APP } from "../../shared/gmail.ts";
import type { AskMemberWire } from "../../shared/types.ts";

// The ask's prompt as the card draws it. While Google asks, its box holds the
// address, the subject and the text, so the card's own copy of them goes, with
// the heading's colon. Only a note on the address stays, under that address. A
// prompt in another form than draftPrompt() of server/gmail/replies.ts writes
// stays whole.
export function promptBesideQuestion({
  prompt,
  messaging,
}: Pick<AskMemberWire, "prompt" | "messaging">): string {
  if (!messaging?.question || messaging.app !== GMAIL_APP) return prompt;
  const reply = /^(.+):\n\n(> To: .*\n)(> (?!Subject: ).*\n)?> Subject: /.exec(
    prompt,
  );
  if (!reply) return prompt;
  const [, heading, to, note] = reply;
  return note ? `${heading}\n\n${to}${note.trimEnd()}` : heading;
}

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
            maxHeight: 360,
            overflowY: "auto",
          }}
        >
          {question.text}
        </div>
      </div>
    </>
  );
}
