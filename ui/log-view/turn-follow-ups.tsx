// What shows under a finished turn in the chat.
import { useI18n } from "../i18n.tsx";

// Under the OpenCode free usage limit notice, for anyone but the agent's
// owner, who gets the sign-in cards.
export function AskOfficeOwnerLine() {
  const { t } = useI18n();
  return (
    <p
      style={{
        fontSize: 12,
        color: "var(--text-muted)",
        margin: "4px 0 0",
      }}
    >
      {t("settings.signIn.askOfficeOwner")}
    </p>
  );
}

// Under a failed turn that another model fixes: opens the agent settings,
// as the header name does.
export function PickModelButton({ onClick }: { onClick: () => void }) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      data-pick-model
      data-chat-export="omit"
      onClick={onClick}
      style={{
        margin: "4px 0 8px",
        padding: "4px 10px",
        borderRadius: 6,
        border: "1px solid var(--border-medium)",
        background: "var(--btn-surface)",
        color: "var(--text-secondary)",
        fontSize: 12,
        cursor: "pointer",
      }}
    >
      {t("logView.pickModel")}
    </button>
  );
}
