// The bar at the top of an agent's chat: one for the desktop, one for the
// phone. The parts they share are in chat-header-parts.tsx.
import { useMemo, useRef, useState } from "react";
import type { TopicReq } from "../../shared/contract-shapes.ts";
import { isTopicSource } from "../../shared/session-label.ts";
import type {
  AgentChoiceInteraction,
  AgentInfo,
  LogEntry,
} from "../../shared/types.ts";
import { familyDisplayLabel, showEngineCue } from "../../shared/types.ts";
import { apiFetch } from "../api.ts";
import { HeaderBackgroundPill } from "../components/BackgroundWork.tsx";
import { ownDisabledLook, secondaryFill } from "../components/dialog-styles.ts";
import type { AgentSettingsSection } from "../components/EditAgentDialog.tsx";
import { NavActions, type NavAction } from "../components/NavActions.tsx";
import { SidebarIcon } from "../components/NavIcons.tsx";
import { shortenCwd } from "../cwd-display.ts";
import { useI18n } from "../i18n.tsx";
import { SidebarUnreadDot } from "../members-chat/SidebarUnreadDot.tsx";
import { noTranslate } from "../no-translate.ts";
import { StatusLight } from "../office/StatusLight.tsx";
import type { PageCloseLabel } from "../page-close.tsx";
import { PHONE_TOP } from "../safe-area.ts";
import { STATE_LABEL_KEYS } from "./ActivityIndicator.tsx";
import {
  GoneModelMark,
  HeaderTimer,
  PendingPromptLabel,
  showAgentSubscriptionUsageIndicator,
} from "./chat-header-parts.tsx";
import { ContextBattery } from "./ContextBattery.tsx";
import { SubscriptionPill } from "./SubscriptionPill.tsx";

// The desktop header's topic: what it shows, and the edit in progress. LogView
// calls it, so the edit outlives the header when the window crosses the phone
// width.
export function useTopicEditor(agent: AgentInfo, logs: LogEntry[]) {
  const [editingTopic, setEditingTopic] = useState(false);
  const [topicDraft, setTopicDraft] = useState("");
  const topicInputRef = useRef<HTMLInputElement>(null);
  const topicSavedRef = useRef(false);
  // The header has one topic slot once the chat has a kept user message (the only
  // input the topic generator reads): the label, or a "No topic" placeholder
  // that says why when the last generation failed,
  // then the ↻ button, which spins while a generation runs. The label stays
  // during a generation; with no label the spinner stands alone. A blank chat
  // shows nothing.
  const hasTopicableHistory = useMemo(() => logs.some(isTopicSource), [logs]);
  const topicGenerating = agent.topicState === "generating";
  const showTopicRefresh = hasTopicableHistory && agent.capabilities.topicGen;
  const showTopicPlaceholder = hasTopicableHistory && !topicGenerating;
  return {
    editingTopic,
    setEditingTopic,
    topicDraft,
    setTopicDraft,
    topicInputRef,
    topicSavedRef,
    topicGenerating,
    showTopicRefresh,
    showTopicPlaceholder,
  };
}

type ChatHeaderProps = {
  agent: AgentInfo;
  // The choice card open in the chat: it stands for the agent's prompt.
  interaction: AgentChoiceInteraction | undefined;
  stateChangedAt: ReadonlyMap<string, number>;
  onEditAgent: (section?: AgentSettingsSection) => void;
  onShowSidebar?: () => void;
  actions: NavAction[];
  onBack: () => void;
};

export function DesktopChatHeader({
  agent,
  interaction,
  stateChangedAt,
  onEditAgent,
  onShowSidebar,
  actions,
  onBack,
  topic,
  sidebarOpen,
  backName,
}: ChatHeaderProps & {
  topic: ReturnType<typeof useTopicEditor>;
  sidebarOpen: boolean;
  backName: PageCloseLabel;
}) {
  const i18n = useI18n();
  const {
    editingTopic,
    setEditingTopic,
    topicDraft,
    setTopicDraft,
    topicInputRef,
    topicSavedRef,
    topicGenerating,
    showTopicRefresh,
    showTopicPlaceholder,
  } = topic;
  return (
    <div
      style={{
        display: "flex",
        alignItems: "stretch",
        justifyContent: "space-between",
        padding: "0 16px 0 0",
        height: 48,
        background: "var(--bg-surface)",
        borderBottom: "1px solid var(--border-strong)",
        flexShrink: 0,
      }}
    >
      {onShowSidebar && (
        <button
          type="button"
          data-show-sidebar=""
          className="nav-action-fade-in"
          onClick={onShowSidebar}
          title={i18n.t("sidebar.show")}
          aria-label={i18n.t("sidebar.show")}
          style={{
            position: "relative",
            display: "flex",
            alignItems: "center",
            padding: "0 12px",
            border: "none",
            borderRight: "1px solid var(--border-medium)",
            background: "var(--btn-surface)",
            color: "var(--text-dim)",
            cursor: "pointer",
            flexShrink: 0,
          }}
        >
          {SidebarIcon}
          <SidebarUnreadDot />
        </button>
      )}
      {!sidebarOpen && (
        <button
          data-log-back=""
          onClick={onBack}
          title={i18n.t("logView.backToTitle", {
            target: backName.text,
          })}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "0 16px",
            border: "none",
            borderRight: "1px solid var(--border-medium)",
            background: "var(--btn-surface)",
            color: "var(--text-dim)",
            fontSize: 13,
            cursor: "pointer",
            flexShrink: 0,
          }}
        >
          <span aria-hidden="true">←</span>
          <span {...(backName.noTranslate ? noTranslate() : {})}>
            {backName.text}
          </span>
        </button>
      )}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          fontSize: 13,
          flex: 1,
          minWidth: 0,
          marginLeft: 12,
        }}
      >
        <span style={{ flexShrink: 0 }}>
          <StatusLight state={agent.state} size={8} />
        </span>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            justifyContent: "center",
            gap: 1,
            flexShrink: 0,
            minWidth: 0,
          }}
        >
          <span
            {...noTranslate()}
            onClick={() => onEditAgent()}
            style={{
              fontWeight: 600,
              color: "var(--text-primary)",
              cursor: "pointer",
              whiteSpace: "nowrap",
              lineHeight: 1.2,
            }}
            title={i18n.t("logView.editAgent")}
          >
            {agent.name}
          </span>
          <span
            style={{
              display: "flex",
              alignItems: "center",
              gap: 4,
              lineHeight: 1,
            }}
          >
            <span
              {...noTranslate()}
              style={{
                fontFamily: "var(--font-ui)",
                color: "var(--text-ghost)",
                fontSize: 11,
                whiteSpace: "nowrap",
              }}
            >
              {familyDisplayLabel(agent.modelFamily, agent.claudeFamilyModels)}
            </span>
            {agent.goneModel && (
              <GoneModelMark
                model={agent.goneModel}
                onClick={() => onEditAgent("engine")}
              />
            )}
            {/* The shared predicate keeps the engine cue consistent with
                the listing while preserving the Codex header rule. */}
            {showEngineCue(agent.agentType, agent.modelFamily, "header") && (
              <>
                <span style={{ color: "var(--text-ghost)" }}>&middot;</span>
                <span
                  style={{
                    fontFamily: "var(--font-ui)",
                    fontSize: 10,
                    fontWeight: 600,
                    letterSpacing: 0.5,
                    textTransform: "uppercase",
                    color: "var(--accent-text)",
                    whiteSpace: "nowrap",
                  }}
                  title={i18n.t("logView.backendTitle", {
                    backend: agent.agentType,
                  })}
                >
                  {agent.agentType}
                </span>
              </>
            )}
          </span>
        </div>
        {STATE_LABEL_KEYS[agent.state] && (
          <HeaderTimer
            state={agent.state}
            stateChangedAt={stateChangedAt.get(agent.id)}
          />
        )}
        {agent.pendingPrompt && !interaction && (
          <PendingPromptLabel kind={agent.pendingPrompt} />
        )}
        <HeaderBackgroundPill tasks={agent.backgroundTasks ?? []} />
        {/* Topic (conversation summary) stacked over cwd. */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            justifyContent: "center",
            gap: 1,
            minWidth: 0,
            flexShrink: 1,
          }}
        >
          <span
            style={{
              display: "flex",
              alignItems: "center",
              gap: 4,
              minWidth: 0,
              lineHeight: 1.2,
            }}
          >
            {!editingTopic && (agent.topic || showTopicPlaceholder) && (
              <span
                {...noTranslate()}
                data-topic-text={agent.topic ? "label" : "placeholder"}
                onClick={() => {
                  setEditingTopic(true);
                  setTopicDraft(agent.topic ?? "");
                  setTimeout(() => topicInputRef.current?.focus(), 0);
                }}
                style={{
                  color: agent.topic
                    ? "var(--text-secondary)"
                    : "var(--text-ghost)",
                  fontStyle: agent.topic ? undefined : "italic",
                  fontSize: 13,
                  cursor: "text",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  minWidth: 0,
                }}
                title={agent.topic ?? i18n.t("logView.editTopic")}
              >
                {agent.topic ??
                  i18n.t(
                    agent.topicState === "usage_limit"
                      ? "logView.noTopicUsageLimit"
                      : agent.topicState === "failed"
                        ? "logView.noTopicFailed"
                        : "logView.noTopic",
                  )}
              </span>
            )}
            {!editingTopic && showTopicRefresh && (
              <button
                data-topic-refresh
                onClick={() => {
                  apiFetch("DELETE", `/api/agents/${agent.id}/topic`).catch(
                    () => {},
                  );
                }}
                disabled={topicGenerating}
                // It spins while the topic is generated.
                {...ownDisabledLook}
                title={i18n.t("logView.regenerateTopic")}
                style={{
                  background: secondaryFill,
                  border: "none",
                  borderRadius: 5,
                  cursor: topicGenerating ? "default" : "pointer",
                  color: "var(--text-secondary)",
                  fontSize: 15,
                  width: 20,
                  height: 20,
                  padding: 0,
                  lineHeight: 1,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}
              >
                {/* The glyph spins, not its box. */}
                <span
                  style={{
                    display: "inline-block",
                    animation: topicGenerating
                      ? "topicSpin 1s linear infinite"
                      : undefined,
                  }}
                >
                  ↻
                </span>
              </button>
            )}
            {editingTopic && (
              <input
                {...noTranslate()}
                ref={topicInputRef}
                value={topicDraft}
                onChange={(e) => setTopicDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    const trimmed = topicDraft.trim();
                    if (trimmed !== (agent.topic ?? "")) {
                      apiFetch("PUT", `/api/agents/${agent.id}/topic`, {
                        topic: trimmed,
                      } satisfies TopicReq).catch(() => {});
                    }
                    topicSavedRef.current = true;
                    setEditingTopic(false);
                  }
                  if (e.key === "Escape") {
                    topicSavedRef.current = true;
                    setEditingTopic(false);
                  }
                }}
                onBlur={() => {
                  if (topicSavedRef.current) {
                    topicSavedRef.current = false;
                    setEditingTopic(false);
                    return;
                  }
                  const trimmed = topicDraft.trim();
                  if (trimmed !== (agent.topic ?? "")) {
                    apiFetch("PUT", `/api/agents/${agent.id}/topic`, {
                      topic: trimmed,
                    } satisfies TopicReq).catch(() => {});
                  }
                  setEditingTopic(false);
                }}
                style={{
                  background: "transparent",
                  border: "1px solid var(--border-medium)",
                  borderRadius: 4,
                  color: "var(--text-muted)",
                  fontSize: 12,
                  padding: "1px 6px",
                  outline: "none",
                  width: 200,
                }}
              />
            )}
          </span>
          <span
            {...noTranslate()}
            title={agent.cwd}
            style={{
              fontFamily: "'JetBrains Mono',monospace",
              color: "var(--text-muted)",
              fontSize: 11,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              minWidth: 0,
            }}
          >
            {shortenCwd(agent.cwd)}
          </span>
        </div>
      </div>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          flexShrink: 0,
          marginLeft: 12,
          gap: "var(--log-header-controls-gap)",
        }}
      >
        {showAgentSubscriptionUsageIndicator(agent.agentType) && (
          <SubscriptionPill
            usage={agent.subscriptionUsage}
            signIn={agent.signIn}
            auth={agent.auth}
          />
        )}
        <ContextBattery usage={agent.contextUsage} />
        <NavActions actions={actions} viewport="desktop" />
      </div>
    </div>
  );
}

export function PhoneChatHeader({
  agent,
  interaction,
  stateChangedAt,
  onEditAgent,
  onShowSidebar,
  actions,
  onBack,
  backTitle,
}: ChatHeaderProps & {
  backTitle: string;
}) {
  const i18n = useI18n();
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "row",
        alignItems: "stretch",
        padding: "0 12px 0 0",
        paddingTop: PHONE_TOP,
        background: "var(--bg-surface)",
        borderBottom: "1px solid var(--border-strong)",
        flexShrink: 0,
      }}
    >
      <button
        onClick={onBack}
        title={backTitle}
        aria-label={backTitle}
        style={{
          padding: "12px 14px",
          border: "none",
          borderRight: "1px solid var(--border-medium)",
          background: "var(--btn-surface)",
          color: "var(--text-dim)",
          fontSize: 20,
          cursor: "pointer",
          lineHeight: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
        }}
      >
        ←
      </button>
      {onShowSidebar && (
        <button
          type="button"
          data-show-sidebar=""
          onClick={onShowSidebar}
          title={i18n.t("sidebar.show")}
          aria-label={i18n.t("sidebar.show")}
          style={{
            position: "relative",
            display: "flex",
            alignItems: "center",
            padding: "0 12px",
            border: "none",
            borderRight: "1px solid var(--border-medium)",
            background: "var(--btn-surface)",
            color: "var(--text-dim)",
            cursor: "pointer",
            flexShrink: 0,
          }}
        >
          {SidebarIcon}
          <SidebarUnreadDot />
        </button>
      )}
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          flex: 1,
          overflow: "hidden",
          padding: "8px 10px",
          gap: 2,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <StatusLight state={agent.state} size={8} />
          <span
            {...noTranslate()}
            onClick={() => onEditAgent()}
            style={{
              fontWeight: 600,
              color: "var(--text-primary)",
              fontSize: 15,
              cursor: "pointer",
              flex: 1,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {agent.name}
          </span>
          {agent.goneModel && (
            <GoneModelMark
              model={agent.goneModel}
              onClick={() => onEditAgent("engine")}
            />
          )}
          {STATE_LABEL_KEYS[agent.state] && (
            <HeaderTimer
              state={agent.state}
              stateChangedAt={stateChangedAt.get(agent.id)}
              phone
            />
          )}
          {agent.pendingPrompt && !interaction && (
            <PendingPromptLabel kind={agent.pendingPrompt} />
          )}
          <HeaderBackgroundPill tasks={agent.backgroundTasks ?? []} phone />
          {showAgentSubscriptionUsageIndicator(agent.agentType) && (
            <SubscriptionPill
              usage={agent.subscriptionUsage}
              signIn={agent.signIn}
              auth={agent.auth}
              isMobile
            />
          )}
          <ContextBattery usage={agent.contextUsage} isMobile />
          <NavActions actions={actions} viewport="mobile" />
        </div>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            paddingLeft: 16,
          }}
        >
          <span
            {...noTranslate()}
            style={{
              fontFamily: "'JetBrains Mono',monospace",
              color: "var(--text-muted)",
              fontSize: 12,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              flex: 1,
            }}
          >
            {shortenCwd(agent.cwd)}
          </span>
        </div>
      </div>
    </div>
  );
}
