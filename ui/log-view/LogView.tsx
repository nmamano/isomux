import type { PageCloseLabel } from "../page-close.tsx";
import { SidebarUnreadDot } from "../members-chat/SidebarUnreadDot.tsx";
import { useAgentLog } from "../agent-log.ts";
import { useLoadRest } from "./load-rest.ts";
import { HeaderBackgroundPill } from "../components/BackgroundWork.tsx";
import { BackRoomStrip } from "./BackRoomStrip.tsx";
import { CHAT_BAR_TWINS } from "../chat-sidebar.ts";
import { useTwinFade } from "../hooks/useTwinFade.ts";
import {
  STATE_LABEL_KEYS,
  escalationColor,
  formatElapsed,
  stateLabelKey,
} from "./ActivityIndicator.tsx";
import { useHideAgentMessages } from "../hooks/useHideAgentMessages.ts";
import { useHideToolCalls } from "../hooks/useHideToolCalls.ts";
import { StatusShape } from "../components/StatusShape.tsx";
import { coalesceCodexDiagnostics } from "../../shared/codex-diagnostics.ts";
import { chatVisibleEntries, chatVisibleQueue } from "./chat-entries.ts";
import { isSendNowKey, sendQueueNow } from "./send-now.ts";
import {
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useMemo,
  useCallback,
  type RefCallback,
} from "react";
import type {
  AgentInfo,
  AgentChoiceInteraction,
  AgentState,
  PendingPromptKind,
  LogEntry,
  QueuedMessage,
  ProviderAccountProvider,
  SessionInfo,
} from "../../shared/types.ts";
import { familyDisplayLabel, showEngineCue } from "../../shared/types.ts";
import { styleForModel } from "../model-styles.ts";
import { StatusLight } from "../office/StatusLight.tsx";
import { LiveCharacter } from "../office/LiveCharacter.tsx";
import { ghostBodyBottomOffset } from "../office/Ghost.tsx";
import { MiniGhostCluster } from "../office/MiniGhostCluster.tsx";
import { useComposerVoice } from "../hooks/useComposerVoice.ts";
import { MicIcon } from "../components/MicIcon.tsx";
import { useConfirmStep } from "../hooks/useConfirmStep.ts";
import { VoiceInputAlert } from "./VoiceInputAlert.tsx";
import { apiFetch, ApiError } from "../api.ts";
import { sendFailureText } from "../send-failure.ts";
import { sendFailureNode } from "../send-failure-node.tsx";
import type { TopicReq } from "../../shared/contract-shapes.ts";
import type { AgentSettingsSection } from "../components/EditAgentDialog.tsx";
import {
  isTopicSource,
  sessionResumeLabel,
} from "../../shared/session-label.ts";
import { useAppState, useDispatch, useFeatures } from "../store.tsx";
import {
  SenderDevice,
  chatCopyEntries,
  chatCopyText,
  messagingSenderLabel,
  type ChatCopyScope,
} from "./LogEntryCard.tsx";
import {
  buildChatHtml,
  chatExportFileName,
  collectExportCss,
  downloadHtml,
  fetchImageAsDataUrl,
  snapshotChatEntries,
} from "./chat-export.ts";
import type { ChatCopyFormat } from "./plain-copy.ts";
import {
  PINNED_BAR_HEIGHT,
  pinnedHumanMessageId,
  pinnedMessageSenderLabel,
  pinnedViewport,
} from "./pinned-message.ts";
import { ChatTranscript, useChatTranscript } from "./ChatTranscript.tsx";
import { citationBlock, insertCite } from "./cite.ts";
import { appendBlockToDraft } from "./draft-append.ts";
import {
  asDraftAttachments,
  type DraftAttachment,
  uploadDraftFiles,
  uploadedOnly,
} from "./draft-attachments.ts";
import { sendAttempt, takeAttempt } from "./outbox.ts";
import { OutboxRows } from "./OutboxRows.tsx";
import { AsksStack, MOBILE_VISIBLE_SHARE } from "./AsksStack.tsx";
import { errMessage } from "../../shared/errors.ts";
import { NavActions, type NavAction } from "../components/NavActions.tsx";
import { ContextBattery } from "./ContextBattery.tsx";
import { SubscriptionPill } from "./SubscriptionPill.tsx";
import {
  TasksIcon,
  AgentIcon,
  TerminalIcon,
  EditorIcon,
  CopyIcon,
  CheckIcon,
  EndConversationIcon,
  SidebarIcon,
} from "../components/NavIcons.tsx";
import { lazyComponent } from "../lazy-component.tsx";
import { PanelResizer } from "./PanelResizer.tsx";
import { useSwipeLeftRight } from "../hooks/useSwipeLeftRight.ts";
import {
  getChatCopyFormat,
  getDevice,
  getUsername,
  setChatCopyFormat,
} from "../device-settings.ts";
import { useSelectionCite } from "./useSelectionCite.ts";
import { CiteSelectionButton } from "./CiteSelectionButton.tsx";
import {
  chatCitePinnedBox,
  JUMP_GAP,
  JUMP_RIGHT,
  JUMP_SIZE,
} from "./chat-cite-box.ts";
import { citeModeHere } from "./cite-mode.ts";
import { SkillsPopover, type CommandEntry } from "./SkillsPopover.tsx";
import type { TaskMap } from "./task-links.tsx";
import { AskLink, askAnswerText } from "./ask-link.tsx";
import { fillTakenBackAnswer, givesAnswerBack } from "./ask-take-back.ts";
import { shortenCwd } from "../cwd-display.ts";
import { PENDING_PROMPT_LABEL } from "../pending-prompt.ts";
import { ChatSignInCard } from "./ChatSignInCard.tsx";
import { useI18n } from "../i18n.tsx";
import { COMMAND_DESCRIPTION_KEYS } from "../../shared/i18n/command-keys.ts";
import { keyFrom } from "../../shared/i18n/translate.ts";
import { choiceCardText } from "../../shared/i18n/log-message.ts";
import { noTranslate } from "../no-translate.ts";
import { QueueChipText } from "./QueueChipText.tsx";
import { useInboxNavAction } from "../inbox.ts";
import {
  COMPOSER_MOBILE_FONT_SIZE,
  composerMaxHeight,
  fitComposer,
  placeComposerCaret,
} from "../composer-height.ts";
import {
  armedConfirmLook,
  composerToolBtn,
  ownDisabledLook,
  secondaryBorder,
  secondaryFill,
  tintedFill,
} from "../components/dialog-styles.ts";
import { useCan, useHasPack } from "../hooks/useCan.ts";
import { isTouchPrimary } from "../touch-primary.ts";
import { PHONE_TOP } from "../safe-area.ts";
import { useVisibleArea } from "../visible-area.ts";
import {
  closeSessionRead,
  openSessionRead,
  previousSession,
  SessionReadComposer,
  SessionReadView,
  useSessionReadResend,
} from "./previous-conversation.tsx";
import {
  PreviousConversationContext,
  PreviousConversationLink,
} from "./previous-conversation-link.tsx";

// The terminal and editor libraries load when a panel first opens, not with
// the office.
const TerminalPanel = lazyComponent(() =>
  import("./TerminalPanel.tsx").then((m) => m.TerminalPanel),
);
const EditorPanel = lazyComponent(() =>
  import("./EditorPanel.tsx").then((m) => m.EditorPanel),
);

// Header label for an agent parked on a two-step prompt. It
// sits where the activity indicator would be if a turn were running - which is
// blank for a parked agent, since `waiting_for_response` has no STATE_LABEL_KEYS
// entry, so a parked agent rendered identically to one that had simply finished
// its turn. Static, with no elapsed timer: the wait ends when a human or agent
// answers, and counting up would imply the agent is working on something.
function PendingPromptLabel({ kind }: { kind: PendingPromptKind }) {
  const { t } = useI18n();
  return (
    <span
      style={{
        fontSize: 11,
        fontWeight: 600,
        color: "var(--orange-text)",
        whiteSpace: "nowrap",
      }}
    >
      {t(PENDING_PROMPT_LABEL[kind])}
    </span>
  );
}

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

// The agent's model is gone from its engine's list (AgentInfo.goneModel). An
// SVG, not a glyph: iOS draws glyphs through the emoji font.
function GoneModelMark({
  model,
  onClick,
}: {
  model: string;
  onClick: () => void;
}) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      data-gone-model
      onClick={onClick}
      title={t("logView.goneModelTitle", { model })}
      style={{
        display: "inline-flex",
        alignItems: "center",
        padding: 0,
        border: "none",
        background: "none",
        color: "var(--orange-text)",
        cursor: "pointer",
        lineHeight: 1,
        flexShrink: 0,
      }}
    >
      <svg
        width="13"
        height="13"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
        <line x1="12" y1="9" x2="12" y2="13" />
        <line x1="12" y1="17" x2="12.01" y2="17" />
      </svg>
    </button>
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

// The composer's list when the draft has no attachments.
const NO_ATTACHMENTS: DraftAttachment[] = [];

// Side panel size constraints. Mins below differ between terminal and editor
// because the editor's tab strip + line numbers need more horizontal room
// before content starts wrapping uselessly.
const PANEL_MIN = { terminal: 300, editor: 380 } as const;
const PANEL_MAX = { terminal: 1000, editor: 1200 } as const;
// The chat column always keeps at least this many pixels regardless of how
// far the member drags the panel. Window-resize clamping shrinks the panel
// rather than letting the chat dip below this floor.
const CHAT_COLUMN_FLOOR = 300;

function readPanelWidth(kind: "terminal" | "editor", fallback: number): number {
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(`isomux:panel-width:${kind}`);
    if (raw === null) return fallback;
    const n = parseInt(raw, 10);
    if (!Number.isFinite(n) || n <= 0) return fallback;
    return Math.max(PANEL_MIN[kind], Math.min(PANEL_MAX[kind], n));
  } catch {
    return fallback;
  }
}

function writePanelWidth(kind: "terminal" | "editor", width: number): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(
      `isomux:panel-width:${kind}`,
      String(Math.round(width)),
    );
  } catch {}
}

// Debounce abort sends across all sites (textarea Ctrl+C, ActivityIndicator
// button, mobile Stop). Users tap Ctrl+C twice when the first tap doesn't
// visibly do anything, and the second frame races with the in-flight abort -
// see task 154e2c14, still open, for the full investigation.
const lastAbortAtPerAgent = new Map<string, number>();
function sendAbortDebounced(agentId: string) {
  const now = performance.now();
  const last = lastAbortAtPerAgent.get(agentId) ?? 0;
  if (now - last < 2000) return;
  lastAbortAtPerAgent.set(agentId, now);
  apiFetch("POST", `/api/agents/${agentId}/abort`).catch(() => {});
}

function SessionSwapIndicator({ swapping }: { swapping: boolean }) {
  const i18n = useI18n();
  if (!swapping) return null;
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        marginBottom: 8,
        color: "var(--text-muted)",
        fontSize: 12,
        animation: "fadeIn 0.2s ease-out",
      }}
    >
      <span style={{ display: "inline-flex", gap: 3 }}>
        <span
          style={{
            width: 4,
            height: 4,
            borderRadius: "50%",
            background: "var(--text-muted)",
            animation: "dotBounce 1.4s ease-in-out infinite",
            animationDelay: "0s",
          }}
        />
        <span
          style={{
            width: 4,
            height: 4,
            borderRadius: "50%",
            background: "var(--text-muted)",
            animation: "dotBounce 1.4s ease-in-out infinite",
            animationDelay: "0.2s",
          }}
        />
        <span
          style={{
            width: 4,
            height: 4,
            borderRadius: "50%",
            background: "var(--text-muted)",
            animation: "dotBounce 1.4s ease-in-out infinite",
            animationDelay: "0.4s",
          }}
        />
      </span>
      <span>{i18n.t("logView.restartingSession")}</span>
    </div>
  );
}

function QueueChips({
  queue,
  agentId,
  isMobile,
}: {
  queue: QueuedMessage[];
  agentId: string;
  isMobile?: boolean;
}) {
  const i18n = useI18n();
  const dispatch = useDispatch();
  // A removed message's text is lost: the x asks first, except on an answer
  // to an ask, which it gives back. Before the early return, so the hooks
  // keep their order.
  const removeStep = useConfirmStep();
  if (queue.length === 0) return null;
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 6,
        marginBottom: 8,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <span
          style={{
            fontSize: isMobile ? 11 : 10,
            fontWeight: 600,
            color: "var(--text-muted)",
            textTransform: "uppercase",
            letterSpacing: "0.05em",
          }}
        >
          {i18n.t("logView.queue.count", { count: queue.length })}
        </span>
        <button
          onClick={() => sendQueueNow(agentId)}
          style={{
            padding: "2px 10px",
            borderRadius: 4,
            border: "1px solid var(--green)",
            background: "var(--green-text)",
            color: "var(--bg-base)",
            fontSize: 11,
            fontWeight: 600,
            cursor: "pointer",
          }}
          title={i18n.t("logView.queue.flushHint")}
        >
          {i18n.t("logView.queue.flushNow")}
        </button>
      </div>
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: 6,
          // Keep the textarea reachable when many messages are queued. The cap
          // is 50 server-side so this can grow tall; constrain and scroll.
          maxHeight: isMobile ? 200 : 240,
          overflowY: "auto",
        }}
      >
        {queue.map((msg) => {
          // Not-from-a-human, which is what the styling below distinguishes: an
          // agent or one of this agent's own apps.
          const isAgent = msg.sender.kind !== "user";
          // The same four sender shapes a delivered message shows, so they
          // read from the same common.sender.* keys the card uses.
          const label =
            msg.sender.kind === "agent"
              ? i18n.t("common.sender.agentInRoom", {
                  name: msg.sender.agentName,
                  room: msg.sender.roomName,
                })
              : msg.sender.kind === "cronjob"
                ? i18n.t("common.sender.cronjob", {
                    name: msg.sender.cronjobName,
                  })
                : msg.sender.kind === "app"
                  ? i18n.t("common.sender.app", { name: msg.sender.appName })
                  : msg.sender.kind === "webhook"
                    ? i18n.t("common.sender.webhook", {
                        name: msg.sender.webhookName,
                      })
                    : msg.sender.kind === "messaging"
                      ? messagingSenderLabel(
                          i18n,
                          msg.sender.routeName,
                          msg.sender.app,
                        )
                      : msg.sender.username || i18n.t("common.you");
          // A member's device keeps its own case after the shouted name; a
          // device without a name shows nothing (task 0a911d08).
          const device =
            msg.sender.kind === "user" && msg.sender.username
              ? msg.sender.device
              : undefined;
          const attachmentCount = msg.attachments?.length ?? 0;
          const givesBack = givesAnswerBack(msg);
          return (
            <div
              key={msg.id}
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: 8,
                padding: "6px 10px",
                borderRadius: 8,
                background: isAgent ? "var(--bg-base)" : "var(--bg-hover)",
                border: `1px ${isAgent ? "dashed" : "solid"} var(--border-medium)`,
                fontSize: isMobile ? 13 : 12,
                fontFamily: "var(--font-ui)",
                color: "var(--text-secondary)",
              }}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                <div
                  {...noTranslate()}
                  style={{
                    fontSize: isMobile ? 11 : 10,
                    fontWeight: 600,
                    color: isAgent ? "var(--text-muted)" : "var(--accent-text)",
                    marginBottom: 2,
                    textTransform: "uppercase",
                    letterSpacing: "0.05em",
                    fontStyle: isAgent ? "italic" : "normal",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {i18n.rich("logView.queue.chip", {
                    label: (
                      <>
                        {label}
                        <SenderDevice device={device} />
                      </>
                    ),
                  })}
                </div>
                {/* An answer to an ask says so, as the sent message will. */}
                {msg.ask && <AskLink ask={msg.ask} isMobile={isMobile} />}
                {msg.text && (
                  <QueueChipText
                    text={askAnswerText(i18n.t, msg.ask, msg.text)}
                    isMobile={isMobile}
                  />
                )}
                {attachmentCount > 0 && (
                  <div
                    style={{
                      fontSize: isMobile ? 11 : 10,
                      color: "var(--text-muted)",
                      marginTop: msg.text ? 4 : 0,
                      fontStyle: "italic",
                    }}
                  >
                    📎 {i18n.tn("logView.queue.attachments", attachmentCount)}
                  </div>
                )}
              </div>
              <button
                {...(givesBack ? {} : removeStep.bind(msg.id))}
                onClick={() => {
                  const remove = () => {
                    apiFetch("DELETE", `/api/agents/${agentId}/queue/${msg.id}`)
                      .then(() => {
                        if (givesBack) fillTakenBackAnswer(msg, dispatch);
                      })
                      .catch(() => {});
                  };
                  if (givesBack) remove();
                  else removeStep.confirm(msg.id, remove);
                }}
                style={{
                  background: secondaryFill,
                  border: secondaryBorder,
                  borderRadius: 4,
                  color: "var(--text-dim)",
                  cursor: "pointer",
                  padding: "1px 6px",
                  fontSize: 16,
                  lineHeight: 1,
                  flexShrink: 0,
                  // Armed, it widens to the left: the row's right edge, and
                  // the pointer on the x, stay where they were.
                  ...(removeStep.armed === msg.id
                    ? {
                        ...armedConfirmLook,
                        padding: "2px 8px",
                        borderRadius: 4,
                        fontSize: 11,
                        fontWeight: 600,
                        whiteSpace: "nowrap",
                      }
                    : {}),
                }}
                title={i18n.t("logView.queue.cancel")}
              >
                {removeStep.armed === msg.id
                  ? i18n.t("common.confirmQuestion")
                  : "×"}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function HeaderTimer({
  state,
  stateChangedAt,
}: {
  state: AgentState;
  stateChangedAt?: number;
}) {
  const { t } = useI18n();
  const labelKey = stateLabelKey(state, useHideToolCalls());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(id);
  }, []);
  const elapsedMs = stateChangedAt ? now - stateChangedAt : 0;
  const baseColor =
    state === "waiting_for_response"
      ? "var(--purple-text)"
      : "var(--green-text)";
  const color = escalationColor(elapsedMs, baseColor);
  return (
    <>
      <span style={{ color: "var(--text-ghost)" }}>&middot;</span>
      <span
        style={{
          color,
          fontSize: 12,
          display: "inline-flex",
          whiteSpace: "nowrap",
          flexShrink: 0,
        }}
      >
        {labelKey && t(labelKey)}
        <span
          {...noTranslate()}
          style={{
            width: "5ch",
            marginLeft: "0.35em",
            textAlign: "right",
            fontVariantNumeric: "tabular-nums",
          }}
        >
          {formatElapsed(elapsedMs)}
        </span>
      </span>
    </>
  );
}

export function ChoiceInteractionCard({
  interaction,
}: {
  interaction: AgentChoiceInteraction;
}) {
  const i18n = useI18n();
  const [submitting, setSubmitting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const text = choiceCardText(i18n, interaction);

  async function choose(value: string) {
    if (submitting) return;
    setSubmitting(value);
    setError(null);
    try {
      await apiFetch(
        "POST",
        `/api/agents/${interaction.agentId}/interactions/${interaction.id}/respond`,
        { value },
      );
    } catch {
      setSubmitting(null);
      setError(i18n.t("logView.interaction.failed"));
    }
  }

  return (
    <section
      aria-label={text.title}
      style={{
        margin: "12px 0 16px",
        padding: 16,
        border: "1px solid var(--border-strong)",
        borderRadius: 12,
        background: "var(--bg-surface)",
        boxShadow: "0 8px 24px rgba(0, 0, 0, 0.12)",
      }}
    >
      <div
        style={{
          color: "var(--text-primary)",
          fontSize: 14,
          fontWeight: 650,
          marginBottom: 10,
        }}
      >
        {text.title}
      </div>
      <div style={{ display: "grid", gap: 8 }}>
        {interaction.choices.map((choice, index) => (
          <button
            key={choice.value}
            type="button"
            disabled={submitting !== null}
            aria-current={choice.current ? "true" : undefined}
            onClick={() => void choose(choice.value)}
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              width: "100%",
              minHeight: 42,
              padding: "9px 12px",
              border: choice.current
                ? "1px solid var(--accent)"
                : "1px solid var(--border)",
              borderRadius: 9,
              color:
                submitting && submitting !== choice.value
                  ? "var(--text-hint)"
                  : "var(--text-primary)",
              background: choice.current ? "var(--bg-hover)" : "var(--bg-code)",
              cursor: submitting ? "wait" : "pointer",
              textAlign: "left",
            }}
          >
            <span>
              <span style={{ display: "block", fontWeight: 600 }}>
                {index + 1}. {text.choices[index]?.label}
              </span>
              {text.choices[index]?.description && (
                <span
                  style={{
                    display: "block",
                    color: "var(--text-secondary)",
                    fontSize: 12,
                    marginTop: 2,
                  }}
                >
                  {text.choices[index]?.description}
                </span>
              )}
            </span>
            {choice.current && (
              <span
                style={{
                  color: "var(--accent-text)",
                  fontSize: 11,
                  flexShrink: 0,
                }}
              >
                {i18n.t("logView.interaction.current")}
              </span>
            )}
          </button>
        ))}
      </div>
      <div
        style={{
          color: "var(--text-secondary)",
          fontSize: 12,
          marginTop: 10,
        }}
      >
        {text.instruction}
      </div>
      {error && (
        <div
          role="alert"
          style={{ color: "var(--red-text)", fontSize: 12, marginTop: 8 }}
        >
          {error}
        </div>
      )}
    </section>
  );
}

function showAgentSubscriptionUsageIndicator(
  agentType: AgentInfo["agentType"],
): boolean {
  return agentType !== "opencode";
}

// True when the member has a text selection inside el.
function selectionInside(el: HTMLElement): boolean {
  const sel = window.getSelection();
  return !!(
    sel &&
    !sel.isCollapsed &&
    sel.anchorNode &&
    el.contains(sel.anchorNode)
  );
}

export function LogView({
  agent,
  logs: rawLogs,
  onBack,
  backLabel,
  onEditAgent,
  onOpenTasks,
  onOpenTask,
  onOpenInbox,
  onSwipeLeft,
  onSwipeRight,
  sidebarOpen = false,
  onShowSidebar,
  onGoFront,
}: {
  agent: AgentInfo;
  logs: LogEntry[];
  onBack: () => void;
  // Where Back goes, by name (task 68ead740): App's choice. Absent in
  // fixtures that render the chat without the office: Back names the office.
  backLabel?: PageCloseLabel;
  // Opens the agent's settings, on `section` when given.
  onEditAgent: (section?: AgentSettingsSection) => void;
  onOpenTasks?: () => void;
  onOpenTask?: (id: string) => void;
  // Absent in fixtures that render the chat without the Inbox.
  onOpenInbox?: () => void;
  onSwipeLeft?: () => void;
  onSwipeRight?: () => void;
  // The desktop sidebar (ui/components/ChatSidebar.tsx) sits beside the
  // chat: its Office row and room lists take the place of the Back button
  // and the back room strip, and its rows of the header's Tasks and Inbox.
  sidebarOpen?: boolean;
  // Given while the sidebar is collapsed on a desktop: the header's button
  // that shows it again. On a phone: the button after Back that opens the
  // drawer (task 3cced5be).
  onShowSidebar?: () => void;
  // A back agent's strip links to the front of its room. Absent in fixtures
  // that render the chat without the office; the word then reads as text.
  onGoFront?: () => void;
}) {
  // Loads this chat when the server loads chats on open (task 9ebe887d).
  useAgentLog(agent.id);
  const logs = useMemo(
    () => chatVisibleEntries(coalesceCodexDiagnostics(rawLogs)),
    [rawLogs],
  );
  const i18n = useI18n();
  const backName = backLabel ?? {
    text: i18n.t("sidebar.office"),
    noTranslate: false,
  };
  const inboxAction = useInboxNavAction(onOpenInbox, agent.id);
  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const {
    drafts,
    draftAttachments,
    slashCommands,
    stateChangedAt,
    isMobile,
    connected,
    sidePanels,
    pendingEditorPaths,
    pendingTerminalCommands,
    quietTerminalCommands,
    autoOpen,
    pendingComposerFocus,
    presences,
    sessionContext,
    interactions,
    providerAccounts,
    tasks,
    agents: allAgents,
    rooms: allRooms,
    sessionsList,
    sessionReads,
    logsOnOpen,
  } = useAppState();
  const taskMap: TaskMap = useMemo(
    () => new Map(tasks.map((task) => [task.id, task])),
    [tasks],
  );
  const interaction = interactions.find((item) => item.agentId === agent.id);
  // The input device, not viewport `isMobile`, so narrow desktop windows
  // (split-screen) with a hardware keyboard still send on Enter and focus the
  // composer when an agent opens.
  const touchPrimary = useMemo(() => isTouchPrimary(), []);
  const dispatch = useDispatch();
  const officeFeatures = useFeatures();
  // A member with a permission pack has no terminal, and opens files only
  // with the files area.
  const hasPack = useHasPack();
  const canFiles = useCan("files", "read");
  const canTasks = useCan("tasks", "read");
  const features = useMemo(
    () => ({
      ...officeFeatures,
      terminal: officeFeatures.terminal && !hasPack,
      editor: officeFeatures.editor && canFiles,
    }),
    [officeFeatures, hasPack, canFiles],
  );
  const device = getDevice();
  const input = drafts.get(agent.id) ?? "";
  const inputRef = useRef(input);
  inputRef.current = input;
  function setInput(text: string) {
    text = voice.reconcileEdit(text);
    dispatch({ type: "set_draft", agentId: agent.id, text });
  }
  // Whether the view follows the bottom. The ref mirrors the state for the
  // image load listener and the resize observer below, which must see the
  // member's latest scroll, not the value from the render that created them.
  const [autoScroll, setAutoScrollState] = useState(true);
  const followRef = useRef(true);
  const setAutoScroll = useCallback((follow: boolean) => {
    followRef.current = follow;
    setAutoScrollState(follow);
  }, []);
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [slashMenuDismissed, setSlashMenuDismissed] = useState(false);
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
  // Side panel state (terminal vs editor vs none) lives in the store keyed
  // by agent id so it survives LogView remount on agent switch. Toggling a
  // panel dispatches set_side_panel; opening one closes the other.
  const sidePanel = sidePanels.get(agent.id) ?? null;
  const terminalOpen = sidePanel === "terminal";
  const editorOpen = sidePanel === "editor";
  const [terminalWidth, setTerminalWidth] = useState<number>(() =>
    readPanelWidth("terminal", 500),
  );
  const [editorWidth, setEditorWidth] = useState<number>(() =>
    readPanelWidth("editor", 600),
  );
  const terminalContainerRef = useRef<HTMLDivElement>(null);
  const editorContainerRef = useRef<HTMLDivElement>(null);
  const commitTerminalWidth = useCallback((w: number) => {
    setTerminalWidth(w);
    writePanelWidth("terminal", w);
  }, []);
  const commitEditorWidth = useCallback((w: number) => {
    setEditorWidth(w);
    writePanelWidth("editor", w);
  }, []);
  // The chat's own width, not the window's: the desktop chat sidebar takes a
  // column beside it (ui/components/ChatSidebar.tsx).
  const shellRef = useRef<HTMLDivElement>(null);
  const shellWidth = useCallback(
    () => shellRef.current?.clientWidth || window.innerWidth,
    [],
  );
  // Live max: reading the width at call time so a resize mid-drag is
  // reflected immediately (vs a value captured at mousedown).
  const getTerminalMax = useCallback(() => {
    return Math.max(
      PANEL_MIN.terminal,
      Math.min(PANEL_MAX.terminal, shellWidth() - CHAT_COLUMN_FLOOR),
    );
  }, [shellWidth]);
  const getEditorMax = useCallback(() => {
    return Math.max(
      PANEL_MIN.editor,
      Math.min(PANEL_MAX.editor, shellWidth() - CHAT_COLUMN_FLOOR),
    );
  }, [shellWidth]);
  // Resize clamp: when the window shrinks, or the sidebar opens, so far that
  // the panel + min chat column would overflow, shrink the panel.
  useEffect(() => {
    function clamp() {
      const maxAllowed = Math.max(
        PANEL_MIN.terminal,
        shellWidth() - CHAT_COLUMN_FLOOR,
      );
      setTerminalWidth((w) => (w > maxAllowed ? maxAllowed : w));
      const maxAllowedEditor = Math.max(
        PANEL_MIN.editor,
        shellWidth() - CHAT_COLUMN_FLOOR,
      );
      setEditorWidth((w) => (w > maxAllowedEditor ? maxAllowedEditor : w));
    }
    window.addEventListener("resize", clamp);
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(clamp);
    if (shellRef.current) observer?.observe(shellRef.current);
    clamp();
    return () => {
      window.removeEventListener("resize", clamp);
      observer?.disconnect();
    };
  }, [shellWidth]);
  // First-render flag so we can tell "user just toggled the terminal open"
  // from "agent-switch restored a previously-open terminal" - only the
  // former should grab keyboard focus from the chat textarea.
  const isFirstRenderRef = useRef(true);
  useEffect(() => {
    isFirstRenderRef.current = false;
  }, []);
  const terminalAutoFocus = !isFirstRenderRef.current;
  const setTerminalOpen = useCallback(
    (value: boolean | ((prev: boolean) => boolean)) => {
      const prev = sidePanels.get(agent.id) === "terminal";
      const next = typeof value === "function" ? value(prev) : value;
      dispatch({
        type: "set_side_panel",
        agentId: agent.id,
        panel: next ? "terminal" : null,
      });
    },
    [dispatch, agent.id, sidePanels],
  );
  const setEditorOpen = useCallback(
    (value: boolean | ((prev: boolean) => boolean)) => {
      const prev = sidePanels.get(agent.id) === "editor";
      const next = typeof value === "function" ? value(prev) : value;
      dispatch({
        type: "set_side_panel",
        agentId: agent.id,
        panel: next ? "editor" : null,
      });
    },
    [dispatch, agent.id, sidePanels],
  );
  // Path to focus when the editor is opened or re-targeted, and the command
  // the terminal panel sends after it receives the first owner event. Both
  // live in the store per agent, so an ask card on the Inbox can set them
  // before this chat mounts; the panel clears each once it has used it.
  const editorInitialPath = pendingEditorPaths.get(agent.id) ?? null;
  const pendingTerminalCommand = pendingTerminalCommands.get(agent.id) ?? null;
  const openInEditor = useCallback(
    (path: string) =>
      dispatch({ type: "open_in_editor", agentId: agent.id, path }),
    [dispatch, agent.id],
  );
  const copyToTerminal = useCallback(
    (command: string) =>
      dispatch({ type: "copy_to_terminal", agentId: agent.id, command }),
    [dispatch, agent.id],
  );
  // The refused card's Run (task 0faacc4e); its end comes as a chat entry.
  const runDeniedCommand = useCallback(
    async (toolUseId: string, command: string) => {
      await apiFetch("POST", `/api/agents/${agent.id}/denied-command-runs`, {
        toolUseId,
        command,
      });
    },
    [agent.id],
  );
  const terminalQuiet = quietTerminalCommands.has(agent.id);
  // An agent's card sent with `open: true` (task 043bf145) does what its
  // button does, once, while this chat is on screen. A request from before
  // this view mounted is never acted on. It leaves the card alone when the
  // member is typing where the open would land: in a side panel (one per
  // agent, so either open replaces it), or, on a phone, in any text field,
  // which the full-screen panel would cover.
  const autoOpenSeenRef = useRef(autoOpen?.seq ?? 0);
  useEffect(() => {
    if (!autoOpen || autoOpen.seq === autoOpenSeenRef.current) return;
    autoOpenSeenRef.current = autoOpen.seq;
    if (autoOpen.agentId !== agent.id) return;
    const focused = document.activeElement as HTMLElement | null;
    const typing = isMobile
      ? !!focused &&
        (focused.tagName === "INPUT" ||
          focused.tagName === "TEXTAREA" ||
          focused.isContentEditable)
      : !!focused?.closest("[data-side-panel]");
    if (typing) return;
    const { target } = autoOpen;
    if (target.kind === "editor") {
      if (features.editor) openInEditor(target.path);
    } else if (features.terminal) {
      dispatch({
        type: "copy_to_terminal",
        agentId: agent.id,
        command: target.command,
        quiet: true,
      });
    }
  }, [
    autoOpen,
    agent.id,
    isMobile,
    features.editor,
    features.terminal,
    openInEditor,
    dispatch,
  ]);
  const handleTerminalCommandHandled = useCallback(
    () => dispatch({ type: "terminal_command_handled", agentId: agent.id }),
    [dispatch, agent.id],
  );
  const handleEditorPathOpened = useCallback(
    () => dispatch({ type: "editor_path_opened", agentId: agent.id }),
    [dispatch, agent.id],
  );
  const [showAvatar, setShowAvatar] = useState(
    () => localStorage.getItem("isomux-show-avatar") !== "false",
  );
  const modelStyle = styleForModel(agent.modelFamily);
  const toggleAvatar = () =>
    setShowAvatar((prev) => {
      const next = !prev;
      localStorage.setItem("isomux-show-avatar", String(next));
      return next;
    });
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [showMicHint, setShowMicHint] = useState(false);
  const handleSendRef = useRef<
    (opts?: {
      sendNow?: boolean;
      text?: string;
      keepListening?: boolean;
    }) => boolean
  >(() => false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const stagedAttachments = draftAttachments.get(agent.id) ?? NO_ATTACHMENTS;
  const hasUploading = stagedAttachments.some((a) => a.uploading);
  const validAttachments = stagedAttachments.filter((a) => !a.error);
  const [draggingOver, setDraggingOver] = useState(false);
  const [editingLogEntryId, setEditingLogEntryId] = useState<string | null>(
    null,
  );
  const [sendError, setSendError] = useState(false);
  // The browser refused to save the last attempt, so it was not sent.
  const [saveError, setSaveError] = useState(false);
  // Why the last edit request was rejected before it reached the server's
  // edit path. Its text is already back in the composer.
  const [editError, setEditError] = useState<string | null>(null);
  // Don't surface the inline error after a reconnect - `connected` flipping
  // back to true is enough signal to the user that their previous send
  // attempt is stale.
  const showSendError = sendError && !connected;
  const dragCounterRef = useRef(0);
  const swipeRef = useSwipeLeftRight(
    onSwipeLeft ?? (() => {}),
    onSwipeRight ?? (() => {}),
    isMobile,
  );
  // An image that loads late, or a scroller that shrinks (the composer),
  // moves the bottom with no logs change and no scroll event. Follow those
  // here: Safari before 27 has no scroll anchoring, and there the view stayed
  // where the old bottom was. Other growth is left alone: a card the member
  // expands at the bottom must open downward, not scroll away.
  const stopFollowingResizesRef = useRef<(() => void) | null>(null);
  const messagesRef: RefCallback<HTMLDivElement> = useCallback(
    (node: HTMLDivElement | null) => {
      scrollRef.current = node;
      swipeRef(node);
      stopFollowingResizesRef.current?.();
      stopFollowingResizesRef.current = null;
      if (!node) return;
      const pin = () => {
        if (!followRef.current || selectionInside(node)) return;
        node.scrollTop = node.scrollHeight;
      };
      // load does not bubble; a capture listener sees every image inside.
      node.addEventListener("load", pin, true);
      const observer =
        typeof ResizeObserver === "undefined" ? null : new ResizeObserver(pin);
      observer?.observe(node);
      stopFollowingResizesRef.current = () => {
        node.removeEventListener("load", pin, true);
        observer?.disconnect();
      };
    },
    // useSwipeLeftRight returns a stable callback (memoized internally), so
    // omitting swipeRef from deps is safe.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // Dismiss edit textarea when agent is no longer idle (e.g. another tab sent a message)
  useEffect(() => {
    if (agent.state !== "waiting_for_response" && editingLogEntryId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setEditingLogEntryId(null);
    }
    // We only react to agent.state transitions, not to edit start/stop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent.state]);

  // On a phone the shell fills the visible area and follows a pan of it, or
  // the area under it shows empty (task c968aa63). --banner-h: the demo's.
  const area = useVisibleArea(!!isMobile);
  // The visible height for the open asks stack's cap.
  const visibleHeight = useMemo(() => {
    if (!area) return null;
    const root = getComputedStyle(document.documentElement);
    const banner = parseFloat(root.getPropertyValue("--banner-h")) || 0;
    return area.height - banner;
  }, [area]);
  // The log goes to its bottom when the visible area gets shorter (the
  // keyboard opens), never on a pan alone.
  const prevAreaHeight = useRef<number | null>(null);
  useLayoutEffect(() => {
    const h = area?.height ?? null;
    const prev = prevAreaHeight.current;
    prevAreaHeight.current = h;
    if (h !== null && prev !== null && h < prev && scrollRef.current)
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [area?.height]);

  // Build the full popover's command list with localized descriptions.
  const agentCmds = slashCommands.get(agent.id);
  const menuCommands = useMemo(() => {
    const commands: CommandEntry[] = [];
    if (agentCmds) {
      for (const c of agentCmds.commands) {
        // Handle both old string format and new { name, description } format
        const name = typeof c === "string" ? c : c.name;
        // A config command's words come from the catalog, keyed by its name:
        // the wire carries none, because it is broadcast per agent rather than
        // per reader (server/commands.ts). A name the catalog does not know is
        // a backend-reported command and keeps the description it arrived with.
        const key = keyFrom(COMMAND_DESCRIPTION_KEYS, name);
        const desc = key
          ? i18n.t(key)
          : typeof c === "string"
            ? undefined
            : c.description;
        commands.push({
          ...(typeof c === "string" ? { name } : c),
          description: desc,
        });
      }
    }
    return commands;
  }, [agentCmds, i18n]);

  // The slash token is the text between "/" and the first whitespace (space,
  // newline or tab); anything after it is ignored by the filter. Once the
  // token is an exact skill or command name and whitespace follows, the
  // member is typing arguments and the menu stays out of the way.
  const slashToken = input.startsWith("/")
    ? input.slice(1).split(/\s/, 1)[0]
    : null;
  const slashHasArgs = slashToken !== null && /\s/.test(input);
  const slashExact =
    slashToken !== null &&
    ((agentCmds?.skills ?? []).some((s) => s.name === slashToken) ||
      menuCommands.some((c) => c.name === slashToken));
  const slashDraft =
    slashToken !== null && !(slashHasArgs && slashExact) ? slashToken : null;
  const showSlashMenu = slashDraft !== null && !slashMenuDismissed;

  // Re-enable auto-scroll when logs are cleared (e.g. /resume, /clear)
  const prevLogsLen = useRef(logs.length);
  useEffect(() => {
    if (logs.length === 0 && prevLogsLen.current > 0) {
      setAutoScroll(true);
    }
    prevLogsLen.current = logs.length;
  }, [logs.length, setAutoScroll]);

  useEffect(() => {
    if (!autoScroll || !scrollRef.current) return;
    const el = scrollRef.current;
    // Defer scroll until after browser layout so scrollHeight is final.
    // Double-rAF ensures content (images, code blocks, etc.) has been measured.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        // Skip if the user has an active selection inside the log - a
        // scrollTop assignment here combined with sibling DOM churn (e.g.
        // the sticky avatar remounting on agent.state change) clears it.
        if (selectionInside(el)) return;
        el.scrollTop = el.scrollHeight;
      });
    });
  }, [logs, autoScroll, agent.state]);

  // Auto-resize textarea and place cursor at end when draft is restored
  useEffect(() => {
    const ta = textareaRef.current;
    if (ta && input) {
      placeComposerCaret(ta, ta.value.length, isMobile, { focus: false });
    }
    // Mount-only - we read `input` at mount and don't re-apply selection on
    // every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // An ask card's "Discuss in chat" put the ask at the end of the draft and
  // asks for focus with the caret after it. React runs this effect inside the click,
  // and a phone opens the keyboard only for a focus in the tap itself, so no
  // frame is waited for. It runs after the effect above, which on a fresh
  // mount puts the caret at the end. The request is spent in every case, so
  // it never focuses the composer later.
  const composerFocusCaret = pendingComposerFocus.get(agent.id);
  useEffect(() => {
    if (composerFocusCaret === undefined) return;
    dispatch({ type: "composer_focus_handled", agentId: agent.id });
    const ta = textareaRef.current;
    if (!ta) return;
    placeComposerCaret(ta, composerFocusCaret, isMobile);
  }, [composerFocusCaret, agent.id, dispatch, isMobile]);

  // Ctrl+` to toggle terminal panel
  useEffect(() => {
    function handleTerminalShortcut(e: KeyboardEvent) {
      if (isMobile || !features.terminal) return;
      if (e.key === "`" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        setTerminalOpen((prev) => !prev);
      }
    }
    window.addEventListener("keydown", handleTerminalShortcut);
    return () => window.removeEventListener("keydown", handleTerminalShortcut);
  }, [isMobile, features.terminal, setTerminalOpen]);

  // Ctrl+E to toggle editor panel. Sharing the side slot with the terminal -
  // opening one closes the other for v1 (40% width × two panels would crush
  // the chat).
  useEffect(() => {
    function handleEditorShortcut(e: KeyboardEvent) {
      if (isMobile || !features.editor) return;
      if (
        e.key === "e" &&
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        !e.altKey
      ) {
        // Only intercept when no editor input is focused - Ctrl+E is also
        // "go to end of line" in the textarea on some platforms.
        const tag = (document.activeElement?.tagName ?? "").toLowerCase();
        if (tag === "textarea" || tag === "input") return;
        e.preventDefault();
        setEditorOpen((prev) => !prev);
      }
    }
    window.addEventListener("keydown", handleEditorShortcut);
    return () => window.removeEventListener("keydown", handleEditorShortcut);
  }, [isMobile, features.editor, setEditorOpen]);

  // Cite-from-selection: when the member highlights text in the chat log, show
  // a floating "Cite" pill that inserts the selection into the draft as a
  // triple-quoted block. citeMode says where the pill goes on this device:
  // next to the selection with a mouse, pinned just above the message box at
  // the right on iOS touch, and nowhere on other touch platforms. The
  // hook is a pure observer (no scroll/focus side-effects); the click handler
  // below (handleCite) is the only place we mutate draft / focus / selection.
  // Scroll-hide lives in handleScroll below - keeping the hook
  // selection-only, with the chat's existing scroll path owning geometry
  // invalidation.
  const chatCiteMode = useMemo(() => citeModeHere(), []);
  const citeEnabled = chatCiteMode !== null && !editingLogEntryId;
  const { cite, clearCite } = useSelectionCite(scrollRef, citeEnabled);

  const lastScrollTopRef = useRef(0);
  function handleScroll() {
    if (!scrollRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = scrollRef.current;
    // Only a move up leaves the bottom. Content that grew between a pin and
    // its scroll event (an image loading) widens the gap without moving the
    // view up, and the image load listener re-pins it.
    const movedUp = scrollTop < lastScrollTopRef.current;
    lastScrollTopRef.current = scrollTop;
    setAutoScroll(
      scrollHeight - scrollTop - clientHeight < 50 ||
        (followRef.current && !movedUp),
    );
    recomputePinned();
    // Hide cite pill when the chat scrolls - its cached viewport rect goes
    // stale and `selectionchange` won't fire for a pure scroll. The hook
    // could listen at document level, but routing through this existing
    // handler avoids a second DOM listener and keeps the hook focused on
    // selection. Guard avoids a redundant render on every scroll event.
    // A pinned pill does not follow the selection, so it stays.
    if (cite && chatCiteMode === "anchored") clearCite();
  }

  const isBusy = agent.state === "thinking" || agent.state === "tool_executing";
  const transcript = useChatTranscript(
    logs,
    isBusy,
    useHideToolCalls(),
    useHideAgentMessages(),
  );
  // Recent then complete (task 9ebe887d slice 3): the whole-chat Copy
  // choices wait for the whole chat; last exchange needs only a member
  // message in the loaded entries.
  const rest = useLoadRest(scrollRef, agent.id, logs);
  const chatWhole = rest.level === null || rest.level === "complete";

  // The previous conversation (task cf2a3311): a link at the top of a whole
  // chat opens the session before it over the chat, read only. The sessions
  // come again at each new first entry: a new conversation, a resume or a
  // handoff changes the agent's session.
  const linkWhole = logsOnOpen ? rest.level === "complete" : chatWhole;
  const firstEntryId = linkWhole ? (logs[0]?.id ?? "") : null;
  // Not behind features.sessions (the picker and resume): a read changes
  // nothing, and the demo has past sessions to read.
  useEffect(() => {
    if (firstEntryId === null) return;
    let live = true;
    apiFetch<{ sessions: SessionInfo[]; currentSessionId: string | null }>(
      "GET",
      `/api/agents/${agent.id}/sessions`,
    )
      .then((data) => {
        // An older server or a test shim can answer without a list.
        if (!live || !Array.isArray(data?.sessions)) return;
        dispatch({
          type: "sessions_list",
          agentId: agent.id,
          sessions: data.sessions,
          currentSessionId: data.currentSessionId,
        });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [agent.id, firstEntryId, dispatch]);
  const sessionsData = sessionsList.get(agent.id);
  const sessionRead = sessionReads.get(agent.id);
  // While a past conversation is open for reading, the composer is read only.
  const reading = sessionRead !== undefined;
  const sessionReadRef = useRef(sessionRead);
  useEffect(() => {
    sessionReadRef.current = sessionRead;
  });
  useSessionReadResend(agent.id);
  // Leaving the agent's chat (another agent, the office) leaves its read.
  useEffect(
    () => () => closeSessionRead(dispatch, agent.id, sessionReadRef.current),
    [agent.id, dispatch],
  );
  const closeRead = useCallback(
    () => closeSessionRead(dispatch, agent.id, sessionReadRef.current),
    [agent.id, dispatch],
  );
  const openRead = useCallback(
    (sessionId: string) => openSessionRead(dispatch, agent.id, sessionId),
    [agent.id, dispatch],
  );
  const untitled = i18n.t("common.untitledConversation");
  const previousLink = useMemo(() => {
    const previous =
      sessionsData && linkWhole
        ? previousSession(
            sessionsData.sessions,
            sessionsData.currentSessionId,
            null,
          )
        : null;
    if (!previous) return null;
    return {
      title: sessionResumeLabel(previous, untitled),
      open: () => openRead(previous.sessionId),
    };
  }, [sessionsData, linkWhole, untitled, openRead]);
  // The phone header's Back (an arrow) leaves a read of a past session
  // first, as Escape and the browser's Back do. The desktop button is named
  // for where it goes and keeps going there.
  const backTitle = sessionRead
    ? i18n.t("logView.sessionReadBack")
    : i18n.t("logView.backToTitle", { target: backName.text });
  const liveHasCarried = logs.some(
    (e) => e.kind === "system" && e.metadata?.carriedReply === true,
  );
  const lastExchangeReady =
    chatWhole || logs.some((entry) => entry.kind === "user_message");

  // Pin a user message to the top of the chat when none are visible in the
  // viewport, so the user always has context for what they asked. The pinned
  // one is the most-recent user_message that's scrolled above the viewport.
  // We measure positions from the DOM (rather than relying on IntersectionObserver
  // history) because IO only fires on isIntersecting flips - when the auto-scroll
  // jumps from top to bottom on initial mount, middle messages go below→above
  // without ever being visible, and IO never fires for them.
  const userMsgNodesRef = useRef<Map<string, HTMLElement>>(new Map());
  // Stable per-id ref callbacks: returning the same function for the same id
  // across renders keeps React from triggering cleanup+setup on every render.
  const userMsgRefCbsRef = useRef<
    Map<string, (node: HTMLDivElement | null) => void>
  >(new Map());
  const getUserMsgRefCb = useCallback((id: string) => {
    let cb = userMsgRefCbsRef.current.get(id);
    if (!cb) {
      cb = (node: HTMLDivElement | null) => {
        if (node) userMsgNodesRef.current.set(id, node);
        else {
          userMsgNodesRef.current.delete(id);
          userMsgRefCbsRef.current.delete(id);
        }
      };
      userMsgRefCbsRef.current.set(id, cb);
    }
    return cb;
  }, []);
  const [pinnedMessageId, setPinnedMessageId] = useState<string | null>(null);
  const recomputePinned = useCallback(() => {
    const root = scrollRef.current;
    if (!root) return;
    const rootRect = root.getBoundingClientRect();
    setPinnedMessageId(
      pinnedHumanMessageId(
        logs,
        (id) => userMsgNodesRef.current.get(id)?.getBoundingClientRect(),
        pinnedViewport(rootRect),
      ),
    );
  }, [logs]);
  // Recompute after every render that could affect positions, on the next
  // frame so layout has settled (including auto-scroll's double-rAF).
  useEffect(() => {
    const id = requestAnimationFrame(() =>
      requestAnimationFrame(recomputePinned),
    );
    return () => cancelAnimationFrame(id);
  }, [recomputePinned, agent.state]);
  const pinnedMessage = useMemo(
    () =>
      pinnedMessageId
        ? (logs.find((e) => e.id === pinnedMessageId) ?? null)
        : null,
    [logs, pinnedMessageId],
  );
  function scrollToPinnedMessage() {
    if (!pinnedMessage) return;
    const target = userMsgNodesRef.current.get(pinnedMessage.id);
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  const handleCancelEdit = useCallback(() => setEditingLogEntryId(null), []);
  const handleSubmitEdit = useCallback(
    (id: string, newText: string) => {
      setEditingLogEntryId(null);
      setEditError(null);
      // Fire-and-forget: the corrected turn streams back over WS; the ack is
      // ignored. username is server-derived (attributionFor), not body-sent.
      // A failure the server reports lands in the log with the text; a
      // rejected request never reaches the log, so the text comes back here.
      apiFetch("PATCH", `/api/agents/${agent.id}/messages/${id}`, {
        newText,
        device: device || undefined,
      }).catch((err: unknown) => {
        restoreFailedEditRef.current(newText);
        setEditError(
          err instanceof ApiError
            ? sendFailureText(i18n.t, err)
            : errMessage(err),
        );
      });
    },
    [agent.id, device, i18n.t],
  );

  // Markdown, Plain text or HTML file, remembered per browser.
  const [copyFormat, setCopyFormat] = useState(getChatCopyFormat);
  const pickCopyFormat = useCallback((format: ChatCopyFormat) => {
    setCopyFormat(format);
    setChatCopyFormat(format);
  }, []);

  const handleCopy = useCallback(
    async (scope: ChatCopyScope) => {
      if (copyFormat === "html") {
        const root = scrollRef.current;
        if (!root) return;
        const self = sessionContext?.username ?? getUsername();
        const ids = new Set(
          chatCopyEntries(logs, scope, self).map((entry) => entry.id),
        );
        // Before any await: the snapshot renders the export view and back
        // in this task.
        const entries = snapshotChatEntries(
          root,
          ids,
          transcript.setExportView,
        );
        const at = Date.now();
        const html = await buildChatHtml({
          entries,
          title: agent.name,
          exportedAt: at,
          language: i18n.language,
          theme: document.documentElement.getAttribute("data-theme") ?? "",
          themeMode:
            document.documentElement.getAttribute("data-theme-mode") ?? "",
          css: collectExportCss(document),
          fetchImage: fetchImageAsDataUrl,
        });
        downloadHtml(chatExportFileName(agent.name, at), html);
        return;
      }
      const text = chatCopyText(i18n, logs, scope, {
        self: sessionContext?.username ?? getUsername(),
        agentName: agent.name,
        format: copyFormat,
      });
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      setCopied(true);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 1500);
    },
    [
      i18n,
      logs,
      sessionContext?.username,
      agent.name,
      copyFormat,
      transcript.setExportView,
    ],
  );

  // Returns whether the command was handed to the outbox, so a caller that
  // clears the composer does so only then.
  const runSlashCommand = useCallback(
    (command: string): boolean => {
      if (!connected) {
        setSendError(true);
        return false;
      }
      const recorded = sendAttempt({
        agentId: agent.id,
        text: command,
        device: device || undefined,
      });
      setSaveError(!recorded);
      if (!recorded) return false;
      setSendError(false);
      setAutoScroll(true);
      return true;
    },
    [agent.id, connected, device, setAutoScroll],
  );

  const baseAgentActions: NavAction[] = [
    ...(onOpenTasks && canTasks
      ? [
          {
            id: "tasks",
            icon: TasksIcon,
            label: i18n.t("common.tasks"),
            title: i18n.t("nav.tasksShortcut"),
            onClick: onOpenTasks,
          },
        ]
      : []),
    ...(inboxAction ? [inboxAction] : []),
    ...(logs.length > 0
      ? [
          {
            id: "copy",
            icon: copied ? CheckIcon : CopyIcon,
            label: i18n.t(copied ? "common.copied" : "common.copy"),
            title: i18n.t("logView.nav.copyTitle"),
            onMenuOpen: rest.loadRest,
            menuNote: chatWhole ? undefined : (
              <div
                data-chat-rest-note
                style={{
                  padding: "6px 10px",
                  fontSize: 12,
                  color: "var(--text-faint)",
                }}
              >
                {i18n.t("logView.rest.copyWaits")}
              </div>
            ),
            menu: [
              {
                id: "messages",
                label: i18n.t("logView.nav.copyMessages"),
                disabled: !chatWhole,
                onClick: () => void handleCopy("messages"),
              },
              {
                id: "myMessages",
                label: i18n.t("logView.nav.copyMyMessages"),
                disabled: !chatWhole,
                onClick: () => void handleCopy("myMessages"),
              },
              {
                id: "everything",
                label: i18n.t("logView.nav.copyEverything"),
                disabled: !chatWhole,
                onClick: () => void handleCopy("everything"),
              },
              {
                id: "lastExchange",
                label: i18n.t("logView.nav.copyLastExchange"),
                disabled: !lastExchangeReady,
                onClick: () => void handleCopy("lastExchange"),
              },
              {
                id: "markdown",
                label: i18n.t("logView.nav.copyMarkdown"),
                checked: copyFormat === "markdown",
                onClick: () => pickCopyFormat("markdown"),
              },
              {
                id: "plain",
                label: i18n.t("logView.nav.copyPlainText"),
                checked: copyFormat === "plain",
                onClick: () => pickCopyFormat("plain"),
              },
              {
                id: "html",
                label: i18n.t("logView.nav.copyHtml"),
                checked: copyFormat === "html",
                onClick: () => pickCopyFormat("html"),
              },
            ],
            active: copied,
          },
        ]
      : []),
    // Always in the bar, inert with no conversation (Nil, 2026-09-16): a
    // control that appears and disappears reads as a broken layout.
    {
      id: "endConversation",
      icon: EndConversationIcon,
      label: i18n.t("logView.nav.endConversation"),
      title: i18n.t("logView.nav.endConversationTitle"),
      // The click focused End, which turns inert once the log empties: give
      // the focus back to the composer so the member types the next
      // conversation at once. Not on a touch screen, where focus opens the
      // keyboard.
      onClick: () => {
        if (runSlashCommand("/clear") && !touchPrimary)
          textareaRef.current?.focus({ preventScroll: true });
      },
      disabled: logs.length === 0,
    },
    // Agent settings open from a click on the shown avatar (Nil, 2026-11-11).
    {
      id: "viewAvatar",
      icon: AgentIcon,
      label: i18n.t("common.avatar"),
      onClick: toggleAvatar,
      active: showAvatar,
      title: i18n.t("logView.nav.avatarTitle"),
    },
  ];

  const desktopAgentActions: NavAction[] = (() => {
    let acts = baseAgentActions;
    if (features.editor) {
      acts = [
        ...acts,
        {
          id: "editor",
          icon: EditorIcon,
          label: i18n.t("logView.nav.editor"),
          onClick: () => setEditorOpen((v) => !v),
          active: editorOpen,
          title: i18n.t("logView.nav.editorTitle"),
        },
      ];
    }
    if (features.terminal) {
      acts = [
        ...acts,
        {
          id: "terminal",
          icon: TerminalIcon,
          label: i18n.t("common.terminal"),
          onClick: () => setTerminalOpen((v) => !v),
          active: terminalOpen,
          title: i18n.t("logView.nav.terminalTitle"),
        },
      ];
    }
    return acts;
  })();
  const chatBarActions = useTwinFade(
    sidebarOpen,
    desktopAgentActions,
    CHAT_BAR_TWINS,
  );

  // Mobile overflow menu - adds Editor and Terminal entries when their
  // features are enabled. The flow mirrors desktop (full-screen overlay
  // instead of a side panel - see the {isMobile && ... overlay blocks below).
  const mobileAgentActions: NavAction[] = (() => {
    let acts = baseAgentActions;
    if (features.editor) {
      acts = [
        ...acts,
        {
          id: "editor",
          icon: EditorIcon,
          label: i18n.t(
            editorOpen ? "panels.editor.close" : "logView.nav.editor",
          ),
          onClick: () => setEditorOpen((v) => !v),
          active: editorOpen,
        },
      ];
    }
    if (features.terminal) {
      acts = [
        ...acts,
        {
          id: "terminal",
          icon: TerminalIcon,
          label: i18n.t(
            terminalOpen ? "panels.terminal.close" : "common.terminal",
          ),
          onClick: () => setTerminalOpen((v) => !v),
          active: terminalOpen,
        },
      ];
    }
    return acts;
  })();

  function autoResize(el: HTMLTextAreaElement) {
    fitComposer(el, isMobile);
  }

  const voice = useComposerVoice({
    keywords: allAgents.map((a) => a.name),
    draft: () => inputRef.current,
    setDraft: (text) =>
      dispatch({ type: "set_draft", agentId: agent.id, text }),
    send: (o) => handleSendRef.current(o),
    onDictated: () => {
      const el = textareaRef.current;
      if (el) {
        autoResize(el);
        // Keep the latest dictated text in view as the composer fills.
        el.scrollTop = el.scrollHeight;
      }
    },
    // Nothing is said into a read of a past conversation.
    pushToTalk: !reading,
  });
  const { voiceInput, recorded, listening, micShown, micNeedsHttps } = voice;
  // Opening a read stops the mic; its words stay on the draft.
  const voiceStopRef = useRef(voice.stop);
  useLayoutEffect(() => {
    voiceStopRef.current = voice.stop;
  });
  // Back from the read-only composer puts the focus in the textarea, once
  // it shows again.
  const focusAfterReadRef = useRef(false);
  useEffect(() => {
    if (reading) voiceStopRef.current();
    else if (focusAfterReadRef.current) {
      focusAfterReadRef.current = false;
      textareaRef.current?.focus({ preventScroll: true });
    }
  }, [reading]);
  const backFromReadComposer = useCallback(() => {
    focusAfterReadRef.current = !touchPrimary;
    closeRead();
  }, [touchPrimary, closeRead]);

  function handleFileSelect(files: FileList | null) {
    if (!files || files.length === 0) return;
    uploadDraftFiles(dispatch, agent.id, Array.from(files));
    // Reset file input so the same file can be re-selected
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  function removeStaged(id: string) {
    dispatch({
      type: "remove_draft_attachments",
      agentId: agent.id,
      ids: [id],
    });
  }

  function handleDragOver(e: React.DragEvent) {
    // Prevented during a read too, so the browser does not open the file.
    e.preventDefault();
    e.dataTransfer.dropEffect = reading ? "none" : "copy";
  }

  function handleDragEnter(e: React.DragEvent) {
    e.preventDefault();
    if (reading) return;
    dragCounterRef.current++;
    if (dragCounterRef.current === 1) setDraggingOver(true);
  }

  function handleDragLeave(e: React.DragEvent) {
    e.preventDefault();
    if (reading) return;
    dragCounterRef.current--;
    if (dragCounterRef.current === 0) setDraggingOver(false);
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    dragCounterRef.current = 0;
    setDraggingOver(false);
    // A file dropped on a read of a past conversation is not staged.
    if (!reading && e.dataTransfer.files.length > 0) {
      handleFileSelect(e.dataTransfer.files);
    }
  }

  function handlePaste(e: React.ClipboardEvent) {
    const items = e.clipboardData.items;
    const files: File[] = [];
    for (let i = 0; i < items.length; i++) {
      if (items[i].kind === "file") {
        const file = items[i].getAsFile();
        if (file) files.push(file);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      const dt = new DataTransfer();
      files.forEach((f) => dt.items.add(f));
      handleFileSelect(dt.files);
    }
    // If no files, let default text paste through
  }

  // Insert a multi-line block into the draft: at the caret when the textarea
  // is focused, appended at the end otherwise, always separated from
  // surrounding text by newlines. Shared by the cite pills (chat and editor)
  // and the terminal "send to chat" affordance.
  function insertBlockIntoDraft(block: string) {
    const ta = textareaRef.current;
    const current = inputRef.current;

    // Insert at the textarea caret, replacing any active selection in the
    // textarea. selectionStart/End are always defined for a focused textarea
    // - fall back to end-of-draft just to be safe with edge browser quirks.
    // Unfocused, append after a blank line so a half-written prompt and the
    // citation don't smush together.
    const { draft: newDraft, caret: caretPos } = insertCite(
      current,
      block,
      ta && document.activeElement === ta
        ? {
            start: ta.selectionStart ?? current.length,
            end: ta.selectionEnd ?? current.length,
          }
        : undefined,
    );

    setInput(newDraft);
    // The textarea is controlled - wait one frame for React to flush the new
    // value into the DOM, then focus + position caret + resize. preventScroll
    // keeps the chat from jumping when the textarea grabs focus.
    requestAnimationFrame(() => {
      const ta2 = textareaRef.current;
      if (!ta2) return;
      placeComposerCaret(ta2, caretPos, isMobile);
    });
  }

  // Put the text of a failed edit back at the end of the composer. Always an
  // append, even when the composer has focus: it never replaces newer text.
  function restoreFailedEdit(text: string) {
    const newDraft = appendBlockToDraft(inputRef.current, text);
    setInput(newDraft);
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      placeComposerCaret(ta, newDraft.length, isMobile);
    });
  }
  const restoreFailedEditRef = useRef(restoreFailedEdit);
  restoreFailedEditRef.current = restoreFailedEdit;

  function handleCite(text: string) {
    insertBlockIntoDraft(citationBlock(text));
    // Collapse the chat selection so the pill goes away. selectionchange will
    // null out the hook state too, but clearCite first for snappy feedback.
    clearCite();
    window.getSelection()?.removeAllRanges();
  }

  // Skills popover pick. A no-arg command (autoRun) EXECUTES immediately -
  // same fire-and-forget POST as handleSend, with the bare `/name` as the
  // message - instead of being copied into the draft. Everything else (skills,
  // and commands that take an argument) inserts `/name ` at the caret so the
  // user can type the rest. Draft-driven picks replace only the slash token;
  // any whitespace and arguments after it stay in the draft.
  function handleSkillPick(name: string, autoRun?: boolean) {
    const pickedFromDraft = showSlashMenu;
    // Only a literal true executes - any other value (mixed-version or replay
    // wire data) falls through to the safe insert path.
    if (autoRun === true) {
      setSkillsOpen(false);
      const recorded = runSlashCommand(`/${name}`);
      if (pickedFromDraft) {
        setSlashMenuDismissed(true);
        if (recorded) setInput("");
      }
      return;
    }
    if (pickedFromDraft) {
      setSkillsOpen(false);
      setSlashMenuDismissed(true);
      const current = inputRef.current;
      const tokenEnd = current.search(/\s/);
      const suffix = tokenEnd < 0 ? "" : current.slice(tokenEnd);
      const command = `/${name}`;
      const newDraft = command + (suffix || " ");
      const caretPos = command.length + (suffix ? 0 : 1);
      setInput(newDraft);
      requestAnimationFrame(() => {
        const ta = textareaRef.current;
        if (!ta) return;
        placeComposerCaret(ta, caretPos, isMobile);
      });
      return;
    }
    const current = inputRef.current;
    const ta = textareaRef.current;
    const snippet = `/${name} `;
    const start = Math.min(
      ta?.selectionStart ?? current.length,
      current.length,
    );
    const end = Math.min(ta?.selectionEnd ?? current.length, current.length);
    const newDraft = current.slice(0, start) + snippet + current.slice(end);
    const caretPos = start + snippet.length;
    setInput(newDraft);
    setSkillsOpen(false);
    requestAnimationFrame(() => {
      const ta2 = textareaRef.current;
      if (!ta2) return;
      placeComposerCaret(ta2, caretPos, isMobile);
    });
  }

  // Terminal "send to chat": wrap the terminal selection in a fenced code
  // block and add it to the draft. The fence is longer than any backtick run
  // inside the selection so terminal output containing ``` can't break out.
  function handleTerminalSendToChat(text: string) {
    const body = text.replace(/\s+$/, "");
    if (!body) return;
    const longestRun = (body.match(/`+/g) ?? []).reduce(
      (m, r) => Math.max(m, r.length),
      0,
    );
    const fence = "`".repeat(Math.max(3, longestRun + 1));
    insertBlockIntoDraft(`${fence}\n${body}\n${fence}\n`);
  }

  // Edit on a not-sent row: its text and attachments come back into the
  // composer as a new draft, and the attempt is dropped. The text is
  // appended, like a failed edit, so nothing already typed is lost.
  function editFailedAttempt(id: string) {
    const attempt = takeAttempt(id);
    if (!attempt) return;
    if (attempt.attachments && attempt.attachments.length > 0) {
      dispatch({
        type: "add_draft_attachments",
        agentId: agent.id,
        items: asDraftAttachments(attempt.attachments),
      });
    }
    if (attempt.text) restoreFailedEdit(attempt.text);
  }

  function handleSend(opts?: {
    sendNow?: boolean;
    text?: string;
    keepListening?: boolean;
  }): boolean {
    const text = (opts?.text ?? input).trim();
    // A read of a past conversation sends nothing, not even a spoken "send"
    // whose words arrive after the mic stopped: they stay on the draft.
    if (reading || hasUploading || editingLogEntryId) return false;
    if (!text && validAttachments.length === 0) {
      // Ctrl/Cmd+Enter with an empty composer still means "deliver the queue
      // now" - hit the same endpoint as the Send-now button instead of
      // silently doing nothing. No-op when nothing is queued.
      if (opts?.sendNow && chatVisibleQueue(agent.queue).length > 0) {
        sendQueueNow(agent.id);
      }
      return false;
    }
    const attachments =
      validAttachments.length > 0 ? uploadedOnly(validAttachments) : undefined;
    if (!connected) {
      // Socket isn't open - the message route is reachable over HTTP, but the
      // streamed echo won't arrive, so a "sent" message would mislead. Leave the
      // composer state intact so the user can retry once the banner clears
      // (matches the old send()===false path). The top-level ConnectionBanner
      // explains the broader state.
      setSendError(true);
      return false;
    }
    // The outbox records the attempt as pending before the composer clears,
    // and keeps it until the server acknowledges it (task 51de8814); the
    // user_message echo + reply stream back over WS. username is
    // server-derived (attributionFor), not body-sent. sendNow (Ctrl/Cmd+Enter)
    // asks the server to interrupt the current turn and flush the queue right
    // after this message lands in it - the flag is inert when the agent is
    // idle (plain send) or the message takes a non-queue path (slash command,
    // permission/multi-step reply), so it's always safe to set.
    const recorded = sendAttempt({
      agentId: agent.id,
      text,
      attachments,
      device: device || undefined,
      sendNow: opts?.sendNow,
    });
    // Not saved, so not sent: the composer keeps the only copy.
    setSaveError(!recorded);
    if (!recorded) return false;
    setSendError(false);
    setEditError(null);
    setInput("");
    dispatch({ type: "clear_draft_attachments", agentId: agent.id });
    if (!opts?.keepListening) voice.stop(true);
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
    setAutoScroll(true);
    return true;
  }
  handleSendRef.current = handleSend;

  return (
    <div
      ref={shellRef}
      className="log-view-shell"
      style={{
        ...(isMobile
          ? {
              position: "fixed" as const,
              top: area ? area.top : 0,
              left: 0,
              right: 0,
              height: area
                ? `calc(${area.height}px - var(--banner-h, 0px))`
                : "calc(100dvh - var(--banner-h, 0px))",
              overflow: "hidden",
            }
          : {
              height: "calc(100vh - var(--banner-h, 0px))",
            }),
        display: "flex",
        flexDirection: isMobile ? "row" : "column",
        containerType: "inline-size",
        background: "var(--bg-base)",
        animation: "termEnter 0.3s ease-out",
      }}
    >
      {!isMobile && (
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
                  {familyDisplayLabel(
                    agent.modelFamily,
                    agent.claudeFamilyModels,
                  )}
                </span>
                {agent.goneModel && (
                  <GoneModelMark
                    model={agent.goneModel}
                    onClick={() => onEditAgent("engine")}
                  />
                )}
                {/* The shared predicate keeps the engine cue consistent with
                    the listing while preserving the Codex header rule. */}
                {showEngineCue(
                  agent.agentType,
                  agent.modelFamily,
                  "header",
                ) && (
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
                // Remount on agent/engine change so the pinned-limit state is
                // re-read for the new identity instead of being synced.
                key={`${agent.id}:${agent.agentType}`}
                usage={agent.subscriptionUsage}
                signIn={agent.signIn}
                auth={agent.auth}
                agentId={agent.id}
                provider={agent.agentType}
              />
            )}
            <ContextBattery usage={agent.contextUsage} />
            <NavActions actions={chatBarActions} viewport="desktop" />
          </div>
        </div>
      )}
      <div
        style={{
          display: "flex",
          flexDirection: "row",
          flex: 1,
          minHeight: 0,
          position: "relative",
        }}
      >
        <div
          className="log-view-column"
          onDragOver={handleDragOver}
          onDragEnter={handleDragEnter}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          style={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            minWidth: 0,
            position: "relative",
            containerType: "inline-size",
          }}
        >
          {/* Header */}
          {isMobile && (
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
                onClick={sessionRead ? closeRead : onBack}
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
                    />
                  )}
                  {agent.pendingPrompt && !interaction && (
                    <PendingPromptLabel kind={agent.pendingPrompt} />
                  )}
                  <HeaderBackgroundPill
                    tasks={agent.backgroundTasks ?? []}
                    phone
                  />
                  {showAgentSubscriptionUsageIndicator(agent.agentType) && (
                    <SubscriptionPill
                      key={`${agent.id}:${agent.agentType}`}
                      usage={agent.subscriptionUsage}
                      signIn={agent.signIn}
                      auth={agent.auth}
                      agentId={agent.id}
                      provider={agent.agentType}
                      isMobile
                    />
                  )}
                  <ContextBattery usage={agent.contextUsage} isMobile />
                  <NavActions actions={mobileAgentActions} viewport="mobile" />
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
          )}
          {!sidebarOpen && (
            <BackRoomStrip
              agent={agent}
              rooms={allRooms}
              onGoFront={onGoFront}
            />
          )}

          {/* Pinned line + messages share one positioned box so the portrait
          can float over both. */}
          <div
            style={{
              flex: 1,
              minHeight: PINNED_BAR_HEIGHT,
              display: "flex",
              flexDirection: "column",
              position: "relative",
            }}
          >
            {/* Floating agent portrait: absolute in this wrapper, outside the
            scroll container, so the pinned "you:" line does not move it (Nil,
            2026-09-13). Only mounted when visible, so the backdrop-filter
            element is not in any layer tree when hidden (suspected to
            deactivate selections on layout commit). */}
            {showAvatar && (
              <div
                style={{
                  position: "absolute",
                  // Below the pinned "you:" line's band whether or not that
                  // line is showing, so it never covers the line and never
                  // moves (Nil, 2026-09-13).
                  top: PINNED_BAR_HEIGHT + (isMobile ? 2 : 6),
                  right: isMobile ? 12 : 24,
                  zIndex: 10,
                  display: "flex",
                  alignItems: "flex-start",
                  justifyContent: "center",
                }}
              >
                <MiniGhostCluster
                  presences={presences}
                  selfConnectionId={sessionContext?.connectionId ?? null}
                  size={30}
                  max={3}
                  overlap={-8}
                  paintedHitTest
                  filter={(presence) =>
                    presence.viewMode === "log" &&
                    presence.focusedAgentId === agent.id
                  }
                  ghostStyle={{
                    transform: `translateY(${ghostBodyBottomOffset(30)}px)`,
                  }}
                />
                <div
                  onClick={() => onEditAgent()}
                  style={{
                    width: 62,
                    height: 78,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    borderRadius: 8,
                    border: `2px solid ${modelStyle.border}`,
                    background: modelStyle.bg,
                    backdropFilter: "blur(8px)",
                    WebkitBackdropFilter: "blur(8px)",
                    cursor: "pointer",
                    transition: "opacity 0.2s",
                  }}
                  title={i18n.t("logView.editAgent")}
                >
                  <LiveCharacter agent={agent} />
                </div>
              </div>
            )}
            {/* Pinned user message - overlays the top band of the messages
            when no user_message is visible below that band. Click scrolls the
            conversation back to that message. It takes no layout space: in
            the flow, showing it shrank the scroller, which could reveal the
            message and hide it again in a loop. */}
            {pinnedMessage && (
              <div
                onClick={scrollToPinnedMessage}
                title={pinnedMessage.content}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  right: 0,
                  height: PINNED_BAR_HEIGHT,
                  boxSizing: "border-box",
                  zIndex: 5,
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  padding: isMobile ? "0 12px" : "0 24px",
                  // Opaque, since messages scroll under it.
                  background:
                    "linear-gradient(var(--bg-subtle), var(--bg-subtle)), var(--bg-base)",
                  borderBottom: "1px solid var(--border)",
                  cursor: "pointer",
                  color: "var(--text-muted)",
                  fontSize: 12,
                }}
              >
                <span
                  style={{
                    color: "var(--text-ghost)",
                    flexShrink: 0,
                    fontWeight: 600,
                  }}
                >
                  {i18n.t("logView.lastMessageFrom", {
                    name: pinnedMessageSenderLabel(
                      i18n,
                      pinnedMessage.metadata,
                      sessionContext?.username ?? getUsername(),
                    ),
                  })}
                </span>
                <span
                  style={{
                    flex: 1,
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    minWidth: 0,
                  }}
                >
                  {pinnedMessage.content}
                </span>
                <span
                  style={{
                    color: "var(--text-ghost)",
                    flexShrink: 0,
                    fontSize: 11,
                    lineHeight: 1,
                  }}
                >
                  ↑
                </span>
              </div>
            )}

            {/* Messages */}
            <div
              ref={messagesRef}
              onScroll={handleScroll}
              className="chat-messages"
              // Covered by a read of a past session: out of reach of a
              // screen reader too.
              inert={sessionRead !== undefined}
              style={{
                flex: 1,
                overflowY: "auto",
                overflowX: "hidden",
                padding: isMobile ? "12px 12px" : "16px 24px",
                // Scrolls into view stop below the pinned bar.
                scrollPaddingTop: PINNED_BAR_HEIGHT,
                color: "var(--text-secondary)",
                position: "relative",
              }}
            >
              {previousLink && !liveHasCarried && (
                <PreviousConversationLink
                  title={previousLink.title}
                  onOpen={previousLink.open}
                  isMobile={isMobile}
                />
              )}
              {logs.length === 0 && (
                <div
                  style={{
                    color: "var(--text-ghost)",
                    textAlign: "center",
                    marginTop: 40,
                  }}
                >
                  {connected ? (
                    <>
                      {i18n.t("logView.emptyStart")}{" "}
                      <button
                        type="button"
                        onClick={() => runSlashCommand("/resume")}
                        style={{
                          padding: 0,
                          border: "none",
                          background: "none",
                          color: "var(--accent-text)",
                          cursor: "pointer",
                          font: "inherit",
                          textDecoration: "underline",
                        }}
                      >
                        {i18n.t("logView.emptyResume")}
                      </button>
                      .
                    </>
                  ) : (
                    i18n.t("common.loading")
                  )}
                </div>
              )}
              <PreviousConversationContext.Provider value={previousLink}>
                <ChatTranscript
                  logs={logs}
                  view={transcript}
                  rest={rest}
                  isMobile={isMobile}
                  getUserMessageRef={getUserMsgRefCb}
                  entryProps={(entry) => ({
                    canEdit:
                      entry.kind === "user_message" &&
                      agent.state === "waiting_for_response" &&
                      !editingLogEntryId &&
                      agent.capabilities.edit,
                    isEditing: editingLogEntryId === entry.id,
                    onStartEdit: setEditingLogEntryId,
                    onCancelEdit: handleCancelEdit,
                    onSubmitEdit: handleSubmitEdit,
                    onRestoreFailedEdit: agent.capabilities.edit
                      ? restoreFailedEdit
                      : undefined,
                    onOpenInEditor: features.editor ? openInEditor : undefined,
                    onCopyToTerminal: features.terminal
                      ? copyToTerminal
                      : undefined,
                    onRunDeniedCommand: features.terminal
                      ? runDeniedCommand
                      : undefined,
                    tasks: taskMap,
                    onOpenTask,
                  })}
                  onCopyToTerminal={
                    features.terminal ? copyToTerminal : undefined
                  }
                  onRunDeniedCommand={
                    features.terminal ? runDeniedCommand : undefined
                  }
                  interaction={
                    interaction && (
                      <ChoiceInteractionCard interaction={interaction} />
                    )
                  }
                  activity={{
                    state: agent.state,
                    stateChangedAt: stateChangedAt.get(agent.id),
                    onAbort: () => sendAbortDebounced(agent.id),
                  }}
                  afterEntry={(entry) => {
                    const isOwner =
                      agent.userId !== null &&
                      sessionContext?.userId === agent.userId;
                    const providerLogin = entry.metadata?.providerLogin;
                    const ownEngine =
                      providerLogin === "codex" || providerLogin === "claude";
                    // The OpenCode free usage limit notice, or a failed turn, on
                    // an office free model: a row per engine to switch the agent
                    // to, with no new conversation, which would stay on the same
                    // free model.
                    const providers: readonly ProviderAccountProvider[] =
                      ownEngine
                        ? [providerLogin]
                        : (entry.metadata?.providerLogins ?? []);
                    const canChangeOffice = sessionContext?.role === "owner";
                    return (
                      <>
                        {entry.metadata?.pickModel === true && (
                          <PickModelButton
                            onClick={() => onEditAgent("engine")}
                          />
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
                                  onStartNewConversation={async () => {
                                    await apiFetch(
                                      "POST",
                                      `/api/agents/${agent.id}/new-conversation`,
                                    );
                                  }}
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
                  }}
                />
              </PreviousConversationContext.Provider>
            </div>
            {sessionRead && (
              <SessionReadView
                read={sessionRead}
                session={
                  sessionsData?.sessions.find(
                    (s) => s.sessionId === sessionRead.sessionId,
                  ) ?? null
                }
                before={
                  sessionsData
                    ? previousSession(
                        sessionsData.sessions,
                        sessionsData.currentSessionId,
                        sessionRead.sessionId,
                      )
                    : null
                }
                onOpen={openRead}
                onBack={closeRead}
                isMobile={isMobile}
              />
            )}
          </div>

          {/* Input. It shrinks only by the open asks stack, so the textarea
          stays in the shell however tall the asks are; every other child
          keeps its content height. The box above keeps the pinned bar's
          height, always, so the bar never covers the stack's toggle. */}
          <div
            ref={composerRef}
            data-chat-composer=""
            style={{
              position: "relative",
              display: "flex",
              flexDirection: "column",
              minHeight: 0,
              padding: isMobile ? "10px 12px 10px 11px" : "10px 24px 10px 11px",
              paddingBottom: isMobile
                ? "calc(10px + env(safe-area-inset-bottom, 0px))"
                : undefined,
              borderTop: draggingOver
                ? "2px solid var(--green)"
                : "2px solid var(--border-strong)",
              background: draggingOver
                ? "var(--bg-hover)"
                : "var(--bg-surface)",
              transition: "background 0.15s, border-color 0.15s",
            }}
          >
            {/* Scroll to bottom - anchored above the composer's top edge so it
            can never overlap the input controls, no matter how tall the
            composer grows (multiline draft, queue chips, attachments). */}
            {!autoScroll && !sessionRead && (
              <button
                data-jump-to-bottom=""
                onClick={() => {
                  if (scrollRef.current) {
                    scrollRef.current.scrollTop =
                      scrollRef.current.scrollHeight;
                  }
                  setAutoScroll(true);
                }}
                style={{
                  position: "absolute",
                  bottom: `calc(100% + ${JUMP_GAP}px)`,
                  right: JUMP_RIGHT,
                  width: JUMP_SIZE,
                  height: JUMP_SIZE,
                  borderRadius: "50%",
                  border: "1px solid var(--border-medium)",
                  background: "var(--bg-surface)",
                  color: "var(--text-muted)",
                  fontSize: 16,
                  cursor: "pointer",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  boxShadow: "0 2px 8px rgba(0,0,0,0.3)",
                  zIndex: 5,
                  transition: "opacity 0.15s",
                }}
                title={i18n.t("logView.scrollToBottom")}
              >
                ↓
              </button>
            )}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              style={{ display: "none" }}
              onChange={(e) => handleFileSelect(e.target.files)}
            />
            {reading && (
              <SessionReadComposer
                onBack={backFromReadComposer}
                isMobile={isMobile}
              />
            )}
            {/* Mounted during a read, so the draft, its files and the mic's
            words stay; nothing in it shows or acts until the read closes. */}
            <div style={{ display: reading ? "none" : "contents" }}>
              <AsksStack
                key={agent.id}
                agentId={agent.id}
                isMobile={isMobile}
                maxHeight={
                  isMobile && visibleHeight != null
                    ? Math.round(visibleHeight * MOBILE_VISIBLE_SHARE)
                    : undefined
                }
              />
              <SessionSwapIndicator swapping={agent.sessionSwapping ?? false} />
              {editError !== null && (
                <div
                  role="alert"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    marginBottom: 8,
                    padding: "6px 10px",
                    borderRadius: 6,
                    background: "var(--red-bg, rgba(192,57,43,0.12))",
                    border: "1px solid var(--red, #c0392b)",
                    color: "var(--red-text)",
                    fontSize: isMobile ? 12 : 11,
                    fontWeight: 600,
                  }}
                >
                  <span>⚠</span>
                  <span>
                    {i18n.rich("logView.editFailedBanner", {
                      error: sendFailureNode(editError),
                    })}
                  </span>
                </div>
              )}
              {showSendError && (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    marginBottom: 8,
                    padding: "6px 10px",
                    borderRadius: 6,
                    background: "var(--red-bg, rgba(192,57,43,0.12))",
                    border: "1px solid var(--red, #c0392b)",
                    color: "var(--red-text)",
                    fontSize: isMobile ? 12 : 11,
                    fontWeight: 600,
                  }}
                >
                  <span>⚠</span>
                  <span>{i18n.t("logView.sendFailedBanner")}</span>
                </div>
              )}
              {saveError && (
                <div
                  role="alert"
                  data-outbox-save-failed
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    marginBottom: 8,
                    padding: "6px 10px",
                    borderRadius: 6,
                    background: "var(--red-bg, rgba(192,57,43,0.12))",
                    border: "1px solid var(--red, #c0392b)",
                    color: "var(--red-text)",
                    fontSize: isMobile ? 12 : 11,
                    fontWeight: 600,
                  }}
                >
                  <span>⚠</span>
                  <span>{i18n.t("logView.outbox.saveFailed")}</span>
                </div>
              )}
              {voiceInput === "openai" && (
                <VoiceInputAlert dictation={recorded} isMobile={isMobile} />
              )}
              {voiceInput !== "openai" && voice.error && (
                <div
                  role="alert"
                  style={{
                    marginBottom: 8,
                    color: "var(--red-text)",
                    fontSize: isMobile ? 12 : 11,
                  }}
                >
                  {voice.error}
                </div>
              )}
              <QueueChips
                queue={chatVisibleQueue(agent.queue)}
                agentId={agent.id}
                isMobile={isMobile}
              />
              <OutboxRows
                agentId={agent.id}
                isMobile={isMobile}
                onEdit={editFailedAttempt}
              />
              {stagedAttachments.length > 0 && (
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: 6,
                    marginBottom: 8,
                  }}
                >
                  {stagedAttachments.map((att) => (
                    <div
                      key={att.id}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 6,
                        padding: "4px 8px",
                        borderRadius: 6,
                        background: att.error
                          ? "var(--red-bg)"
                          : "var(--bg-hover)",
                        border: `1px solid ${att.error ? "var(--red)" : "var(--border)"}`,
                        fontSize: isMobile ? 13 : 11,
                        fontFamily: "var(--font-ui)",
                        color: att.error
                          ? "var(--red-text)"
                          : "var(--text-secondary)",
                        maxWidth: "100%",
                      }}
                    >
                      {att.mediaType.startsWith("image/")
                        ? "🖼️"
                        : att.mediaType === "application/pdf"
                          ? "📄"
                          : "📎"}
                      <span
                        style={{
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          maxWidth: 150,
                        }}
                      >
                        {att.originalName}
                      </span>
                      {att.uploading && (
                        <span style={{ color: "var(--text-ghost)" }}>
                          {i18n.t("logView.attachUploading")}
                        </span>
                      )}
                      {att.error && (
                        <span style={{ fontSize: isMobile ? 11 : 10 }}>
                          {att.error.kind === "key"
                            ? i18n.t(att.error.key)
                            : att.error.kind === "status"
                              ? i18n.t("logView.uploadFailed", {
                                  status: att.error.status,
                                })
                              : att.error.text}
                        </span>
                      )}
                      <button
                        onClick={() => removeStaged(att.id)}
                        style={{
                          background: "none",
                          border: "none",
                          color: att.error
                            ? "var(--red-text)"
                            : "var(--text-ghost)",
                          cursor: "pointer",
                          padding: "0 2px",
                          fontSize: 14,
                          lineHeight: 1,
                          flexShrink: 0,
                        }}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {(skillsOpen || showSlashMenu) && (
                <SkillsPopover
                  skills={agentCmds?.skills ?? []}
                  commands={menuCommands}
                  isMobile={isMobile}
                  draftFilter={showSlashMenu ? (slashDraft ?? "") : undefined}
                  onPick={handleSkillPick}
                  onClose={() => {
                    setSkillsOpen(false);
                    if (showSlashMenu) setSlashMenuDismissed(true);
                  }}
                />
              )}
              <div
                data-chat-input-row=""
                style={{ display: "flex", alignItems: "flex-start", gap: 8 }}
              >
                <button
                  onClick={() => fileInputRef.current?.click()}
                  style={composerToolBtn}
                  title={i18n.t("logView.attachFiles")}
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
                  </svg>
                </button>
                {(agentCmds?.skills.length ?? 0) +
                  (agentCmds?.commands.length ?? 0) >
                  0 &&
                  // Only offered on an empty draft: slash commands/skills are
                  // recognized only as the very first thing in a message
                  // (agent-manager isSlash checks startsWith), so mid-draft
                  // insertion would produce text that never expands.
                  input.trim() === "" && (
                    // A plain-text face on purpose: decorative Unicode glyphs
                    // get hijacked by iOS Safari's emoji renderer (see
                    // StatusShape), and plain text needs no such
                    // gating. The face is a translated word ("Skill"), and the
                    // button grows to fit it (minWidth, not width).
                    <button
                      data-skills-toggle
                      onClick={() => setSkillsOpen((o) => !o)}
                      style={{
                        ...composerToolBtn,
                        padding: "0 5px",
                        background: skillsOpen
                          ? tintedFill("var(--green)")
                          : composerToolBtn.background,
                        color: skillsOpen
                          ? "var(--green-text)"
                          : "var(--text-muted)",
                        fontSize: 12,
                        fontWeight: 700,
                        fontFamily: "'JetBrains Mono',monospace",
                        whiteSpace: "nowrap",
                        transition: "color 0.15s, background 0.15s",
                      }}
                      title={i18n.t("logView.skills.title")}
                    >
                      {i18n.t("logView.skills.buttonLabel")}
                    </button>
                  )}
                <span
                  style={{
                    color: isBusy ? "var(--text-ghost)" : "var(--green-text)",
                    fontWeight: 600,
                    lineHeight: "20px",
                    position: "relative",
                    top: -2,
                  }}
                >
                  &#10095;
                </span>
                <div style={{ flex: 1, position: "relative", top: -2 }}>
                  <textarea
                    ref={textareaRef}
                    value={input}
                    onPaste={handlePaste}
                    onChange={(e) => {
                      if (
                        !e.target.value.startsWith("/") ||
                        !input.startsWith("/")
                      )
                        setSlashMenuDismissed(false);
                      setInput(e.target.value);
                      autoResize(e.target);
                    }}
                    onKeyDown={(e) => {
                      // While the OS IME is composing (CJK / accent input), let
                      // the composition consume Enter and other keys; we don't
                      // want to send, autocomplete, or abort mid-composition.
                      if (e.nativeEvent.isComposing) return;
                      if (isSendNowKey(e) && !touchPrimary) {
                        // Ctrl/Cmd+Enter: "deliver now". Identical to plain Enter
                        // when the agent is idle; when it's busy, the server
                        // interrupts the current turn and flushes the queue (same
                        // machinery as the Send-now button). Must be checked
                        // BEFORE the plain-Enter branch below, whose condition
                        // also matches modifier+Enter.
                        e.preventDefault();
                        handleSend({ sendNow: true });
                        return;
                      }
                      if (
                        e.key === "Enter" &&
                        !e.shiftKey &&
                        !e.ctrlKey &&
                        !e.metaKey &&
                        !touchPrimary
                      ) {
                        e.preventDefault();
                        handleSend();
                      }
                      if (e.key === "c" && (e.ctrlKey || e.metaKey) && isBusy) {
                        // Don't intercept Ctrl/Cmd+C while the user has a real
                        // selection - they're trying to copy. The textarea is no
                        // longer disabled while busy (typing now queues), so this
                        // path is more reachable than before.
                        const sel = window.getSelection()?.toString() ?? "";
                        if (!sel) {
                          e.preventDefault();
                          sendAbortDebounced(agent.id);
                        }
                      }
                    }}
                    placeholder={
                      editingLogEntryId
                        ? i18n.t("logView.composer.editing")
                        : isBusy
                          ? isMobile
                            ? i18n.t("logView.composer.queueShort")
                            : i18n.t("logView.composer.queueLong", {
                                modifier: (navigator.platform || "").includes(
                                  "Mac",
                                )
                                  ? "⌘"
                                  : "Ctrl+",
                              })
                          : isMobile
                            ? i18n.t("logView.composer.typeShort")
                            : i18n.t("logView.composer.type")
                    }
                    autoFocus={!touchPrimary}
                    rows={1}
                    style={{
                      width: "100%",
                      background: "transparent",
                      border: "none",
                      outline: "none",
                      color:
                        isBusy || editingLogEntryId
                          ? "var(--text-muted)"
                          : "var(--text-secondary)",
                      fontFamily: "var(--font-ui)",
                      fontSize: isMobile ? COMPOSER_MOBILE_FONT_SIZE : 13,
                      caretColor: "var(--green)",
                      resize: "none",
                      padding: "0 0 4px",
                      lineHeight: "20px",
                      maxHeight: composerMaxHeight(isMobile),
                      overflowY: "auto",
                    }}
                  />
                </div>
                {micShown ? (
                  <button
                    // Toggle: click to start dictation, click again to stop.
                    onClick={voice.toggle}
                    aria-busy={recorded.state === "transcribing" || undefined}
                    style={{
                      flexShrink: 0,
                      // Pin to the row's bottom edge (viewport-stable) so the
                      // button doesn't ride up as dictation fills the textarea.
                      // marginTop -9 keeps the single-line position unchanged.
                      alignSelf: "flex-end",
                      width: 36,
                      height: 36,
                      marginTop: -9,
                      touchAction: "none",
                      borderRadius: 6,
                      border: listening
                        ? "1px solid var(--red)"
                        : secondaryBorder,
                      background: listening
                        ? "rgba(255,50,50,0.15)"
                        : secondaryFill,
                      color: listening
                        ? "var(--red-text)"
                        : "var(--text-muted)",
                      cursor:
                        recorded.state === "transcribing"
                          ? "progress"
                          : "pointer",
                      opacity: recorded.state === "transcribing" ? 0.6 : 1,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      padding: 0,
                      transition: "all 0.15s",
                      animation: listening
                        ? "mic-pulse 1.5s ease-in-out infinite"
                        : "none",
                      userSelect: "none",
                      WebkitUserSelect: "none",
                    }}
                    title={i18n.t(
                      recorded.state === "transcribing"
                        ? "voice.mic.transcribing"
                        : "logView.voice.talkHint",
                    )}
                  >
                    <MicIcon />
                  </button>
                ) : micNeedsHttps ? (
                  <div
                    style={{
                      position: "relative",
                      flexShrink: 0,
                      alignSelf: "flex-end",
                    }}
                  >
                    <button
                      onClick={() => setShowMicHint((v) => !v)}
                      style={{
                        width: 36,
                        height: 36,
                        marginTop: -9,
                        borderRadius: 6,
                        border: secondaryBorder,
                        background: secondaryFill,
                        color: "var(--text-muted)",
                        cursor: "pointer",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        padding: 0,
                        opacity: 0.4,
                      }}
                      title={i18n.t("logView.voice.httpsTitle")}
                    >
                      <MicIcon />
                    </button>
                    {showMicHint && (
                      <div
                        style={{
                          position: "absolute",
                          bottom: "calc(100% + 8px)",
                          right: 0,
                          width: 320,
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-medium)",
                          borderRadius: 8,
                          padding: "12px 14px",
                          fontSize: 12,
                          color: "var(--text-secondary)",
                          boxShadow: "0 4px 16px rgba(0,0,0,0.4)",
                          zIndex: 20,
                          animation: "fadeIn 0.1s ease-out",
                        }}
                      >
                        <div
                          style={{
                            fontWeight: 600,
                            marginBottom: 8,
                            color: "var(--text-primary)",
                          }}
                        >
                          {i18n.t("logView.voice.httpsTitle")}
                        </div>
                        <div style={{ marginBottom: 8, lineHeight: 1.5 }}>
                          {i18n.rich("logView.voice.httpsStep1", {
                            console: (chunk) => (
                              <span style={{ color: "var(--text-primary)" }}>
                                {chunk}
                              </span>
                            ),
                          })}
                        </div>
                        <code
                          style={{
                            display: "block",
                            background: "var(--bg-base)",
                            border: "1px solid var(--border)",
                            borderRadius: 4,
                            padding: "8px 10px",
                            fontSize: 11,
                            fontFamily: "'JetBrains Mono',monospace",
                            color: "var(--text-secondary)",
                            whiteSpace: "pre-wrap",
                            wordBreak: "break-all",
                            lineHeight: 1.6,
                          }}
                        >
                          {`sudo tailscale set --operator=$USER\ntailscale serve --bg http://localhost:${window.location.port || "4000"}`}
                        </code>
                        <div
                          style={{
                            marginTop: 8,
                            lineHeight: 1.5,
                            color: "var(--text-muted)",
                          }}
                        >
                          {/* The example URL is code and carries angle
                            brackets, so it is passed in rather than written
                            into the catalog (ruling 19). */}
                          {i18n.rich("logView.voice.httpsStep2", {
                            example: "https://my-mac-mini.<tailnet>.ts.net",
                            url: (chunk) => (
                              <code
                                style={{
                                  background: "var(--bg-base)",
                                  padding: "1px 5px",
                                  borderRadius: 3,
                                  fontFamily: "'JetBrains Mono',monospace",
                                  fontSize: 11,
                                }}
                              >
                                {chunk}
                              </code>
                            ),
                          })}
                        </div>
                        <button
                          onClick={() => setShowMicHint(false)}
                          style={{
                            position: "absolute",
                            top: 8,
                            right: 10,
                            background: "none",
                            border: "none",
                            color: "var(--text-ghost)",
                            cursor: "pointer",
                            fontSize: 14,
                            padding: 0,
                          }}
                        >
                          &times;
                        </button>
                      </div>
                    )}
                  </div>
                ) : null}
                {isMobile &&
                  (isBusy &&
                  chatVisibleQueue(agent.queue).length === 0 &&
                  !input.trim() &&
                  validAttachments.length === 0 ? (
                    <button
                      onClick={() => sendAbortDebounced(agent.id)}
                      style={{
                        flexShrink: 0,
                        alignSelf: "flex-end",
                        width: 36,
                        height: 36,
                        borderRadius: 8,
                        border: "1px solid var(--red)",
                        background: tintedFill("var(--red)"),
                        color: "var(--red-text)",
                        fontSize: 16,
                        cursor: "pointer",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        lineHeight: 1,
                      }}
                      title={i18n.t("logView.abortTitle")}
                    >
                      ■
                    </button>
                  ) : (
                    <button
                      // Wrapped so the click's MouseEvent doesn't leak into
                      // handleSend's opts parameter.
                      onClick={() => handleSend()}
                      disabled={
                        (!input.trim() && validAttachments.length === 0) ||
                        hasUploading ||
                        !!editingLogEntryId
                      }
                      style={{
                        flexShrink: 0,
                        alignSelf: "flex-end",
                        width: 36,
                        height: 36,
                        borderRadius: 8,
                        border: "none",
                        background:
                          (input.trim() || validAttachments.length > 0) &&
                          !hasUploading &&
                          !editingLogEntryId
                            ? "var(--green-text)"
                            : "var(--bg-hover)",
                        color:
                          (input.trim() || validAttachments.length > 0) &&
                          !hasUploading &&
                          !editingLogEntryId
                            ? "var(--bg-base)"
                            : "var(--text-ghost)",
                        fontSize: 16,
                        cursor:
                          (input.trim() || validAttachments.length > 0) &&
                          !hasUploading &&
                          !editingLogEntryId
                            ? "pointer"
                            : "default",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        lineHeight: 1,
                        transition: "background 0.15s, color 0.15s",
                      }}
                      title={i18n.t(
                        isBusy ? "logView.composer.queue" : "common.send",
                      )}
                    >
                      <StatusShape kind="triangle" rotate={-90} />
                    </button>
                  ))}
              </div>
            </div>
          </div>
        </div>
        {features.terminal && !isMobile && terminalOpen && (
          <div
            ref={terminalContainerRef}
            data-side-panel=""
            style={{
              width: terminalWidth,
              flexShrink: 0,
              position: "relative",
            }}
          >
            <PanelResizer
              panelRef={terminalContainerRef}
              min={PANEL_MIN.terminal}
              getMax={getTerminalMax}
              onCommit={commitTerminalWidth}
            />
            <TerminalPanel
              agentId={agent.id}
              onClose={() => setTerminalOpen(false)}
              autoFocus={terminalAutoFocus && !terminalQuiet}
              quiet={terminalQuiet}
              onSendToChat={handleTerminalSendToChat}
              pendingCommand={pendingTerminalCommand}
              onCommandHandled={handleTerminalCommandHandled}
            />
          </div>
        )}
        {features.editor && !isMobile && editorOpen && (
          <div
            ref={editorContainerRef}
            data-side-panel=""
            style={{ width: editorWidth, flexShrink: 0, position: "relative" }}
          >
            <PanelResizer
              panelRef={editorContainerRef}
              min={PANEL_MIN.editor}
              getMax={getEditorMax}
              onCommit={commitEditorWidth}
            />
            <EditorPanel
              agentId={agent.id}
              initialPath={editorInitialPath}
              onClose={() => setEditorOpen(false)}
              onPathOpened={handleEditorPathOpened}
              onCite={insertBlockIntoDraft}
            />
          </div>
        )}
      </div>
      {/* Mobile side panel: full-screen overlay above the chat column. The
        outer LogView is position:fixed and fills the visible area on
        mobile, so this absolute child inherits it via height: 100% - when
        the soft keyboard opens the shell shrinks and we shrink with it.
        paddingTop honors the safe-area inset so the panel header
        clears the camera notch / Dynamic Island on iOS. */}
      {isMobile && features.terminal && terminalOpen && (
        <div
          data-side-panel=""
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            height: "100%",
            paddingTop: PHONE_TOP,
            boxSizing: "border-box",
            background: "var(--bg-base)",
            zIndex: 30,
            display: "flex",
            flexDirection: "column",
          }}
        >
          <TerminalPanel
            agentId={agent.id}
            onClose={() => setTerminalOpen(false)}
            autoFocus={terminalAutoFocus && !terminalQuiet}
            quiet={terminalQuiet}
            mobile
            pendingCommand={pendingTerminalCommand}
            onCommandHandled={handleTerminalCommandHandled}
            // On mobile the terminal is a full-screen overlay covering the
            // composer, so also close it - otherwise the insert would be
            // invisible and the tap would appear to do nothing.
            onSendToChat={(text) => {
              handleTerminalSendToChat(text);
              setTerminalOpen(false);
            }}
          />
        </div>
      )}
      {isMobile && features.editor && editorOpen && (
        <div
          data-side-panel=""
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            height: "100%",
            // Symmetric notch + home-indicator insets so the editor chrome
            // never sits under the camera island or the home bar. The editor
            // has no soft-key bar (CodeMirror 6 handles touch input natively),
            // so we don't need the keyboard-aware bottom-pad gymnastics that
            // TerminalPanel does.
            paddingTop: PHONE_TOP,
            paddingBottom: "env(safe-area-inset-bottom, 0px)",
            boxSizing: "border-box",
            background: "var(--bg-base)",
            zIndex: 30,
            display: "flex",
            flexDirection: "column",
          }}
        >
          <EditorPanel
            agentId={agent.id}
            initialPath={editorInitialPath}
            onClose={() => setEditorOpen(false)}
            onPathOpened={handleEditorPathOpened}
            // Full-screen overlay over the composer: close it, as the
            // terminal does, so the inserted cite is visible.
            onCite={(block) => {
              insertBlockIntoDraft(block);
              setEditorOpen(false);
            }}
            mobile
          />
        </div>
      )}
      {cite && scrollRef.current && (
        <CiteSelectionButton
          cite={cite}
          containerRect={
            (chatCiteMode === "pinned" &&
              composerRef.current &&
              chatCitePinnedBox(composerRef.current)) ||
            scrollRef.current.getBoundingClientRect()
          }
          onClick={() => handleCite(cite.text)}
          pinned={chatCiteMode === "pinned" ? "bottom" : undefined}
        />
      )}
    </div>
  );
}
