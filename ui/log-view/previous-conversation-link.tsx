// The link to the previous conversation (task cf2a3311): its line, and the
// context that makes the carried reply's label that link. Apart from
// previous-conversation.tsx, which imports ChatTranscript, so LogEntryCard
// does not import it back.

import { createContext } from "react";
import { useI18n } from "../i18n.tsx";

/** The link to the conversation before the one shown, for the carried
 *  reply's label (LogEntryCard). null: no previous conversation, the label
 *  stays as it was. */
export const PreviousConversationContext = createContext<{
  title: string;
  open: () => void;
} | null>(null);

/** The link line. Alone at the top of a conversation it reads "Last
 *  conversation"; as the carried reply's label (inline) it reads "From the
 *  previous conversation". */
export function PreviousConversationLink({
  title,
  onOpen,
  isMobile,
  inline = false,
}: {
  title: string;
  onOpen: () => void;
  isMobile?: boolean;
  inline?: boolean;
}) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      data-previous-conversation=""
      onClick={onOpen}
      style={{
        display: "block",
        maxWidth: "100%",
        padding: 0,
        margin: inline ? "4px 0 -4px" : "0 0 12px",
        border: "none",
        background: "none",
        color: "var(--accent-text)",
        cursor: "pointer",
        font: "inherit",
        fontSize: isMobile ? 13 : 11,
        fontWeight: 600,
        textAlign: "left",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
      }}
    >
      {t(inline ? "logView.previousConversation" : "logView.lastConversation", {
        title,
      })}
    </button>
  );
}
