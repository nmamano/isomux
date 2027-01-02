// What shows under a finished turn in the chat.
import type {
  AgentInfo,
  LogEntry,
  ProviderAccountProvider,
  ProviderAccountWire,
} from "../../shared/types.ts";
import { apiFetch } from "../api.ts";
import type { AgentSettingsSection } from "../components/EditAgentDialog.tsx";
import { useAgentWrite } from "../hooks/useCan.ts";
import { useI18n } from "../i18n.tsx";
import type { AppState } from "../store.tsx";
import { ChatSignInCard } from "./ChatSignInCard.tsx";

// Under the OpenCode free usage limit notice, for anyone but the agent's
// owner, who gets the sign-in cards.
function AskOfficeOwnerLine() {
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
function PickModelButton({ onClick }: { onClick: () => void }) {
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

export function TurnFollowUps({
  entry,
  agent,
  sessionContext,
  providerAccounts,
  onEditAgent,
}: {
  entry: LogEntry;
  agent: AgentInfo;
  sessionContext: AppState["sessionContext"];
  providerAccounts: ProviderAccountWire[];
  onEditAgent: (section?: AgentSettingsSection) => void;
}) {
  const canWrite = useAgentWrite(agent.id) === "all";
  const isOwner =
    agent.userId !== null && sessionContext?.userId === agent.userId;
  const providerLogin = entry.metadata?.providerLogin;
  const ownEngine = providerLogin === "codex" || providerLogin === "claude";
  // The OpenCode free usage limit notice, or a failed turn, on
  // an office free model: a row per engine to switch the agent
  // to, with no new conversation, which would stay on the same
  // free model.
  const providers: readonly ProviderAccountProvider[] = ownEngine
    ? [providerLogin]
    : (entry.metadata?.providerLogins ?? []);
  const canChangeOffice = sessionContext?.role === "owner";
  return (
    <>
      {entry.metadata?.pickModel === true && (
        <PickModelButton onClick={() => onEditAgent("engine")} />
      )}
      {providers.length > 0 &&
        (isOwner ? (
          // Sign-in controls: not in the chat's HTML file.
          <div data-chat-export="omit">
            {ownEngine ? (
              <ChatSignInCard
                kind="ownEngine"
                agentId={agent.id}
                provider={providerLogin}
                accounts={providerAccounts}
                canChangeOffice={canChangeOffice}
                onStartNewConversation={
                  canWrite
                    ? async () => {
                        await apiFetch(
                          "POST",
                          `/api/agents/${agent.id}/new-conversation`,
                        );
                      }
                    : undefined
                }
              />
            ) : (
              <ChatSignInCard
                kind="freeLimit"
                agentId={agent.id}
                providers={providers}
                accounts={providerAccounts}
                canChangeOffice={canChangeOffice}
              />
            )}
          </div>
        ) : (
          !ownEngine && <AskOfficeOwnerLine />
        ))}
    </>
  );
}
