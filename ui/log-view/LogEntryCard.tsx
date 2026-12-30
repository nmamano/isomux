import { StatusShape } from "../components/StatusShape.tsx";
import { useState, useCallback, useContext, memo } from "react";
import type { ReactNode } from "react";
import type { AskCommandRun, LogEntry } from "../../shared/types.ts";
import { isNoUpdateReply } from "../../shared/no-update.ts";
import { Markdown } from "./Markdown.tsx";
import { SystemMessage } from "./SystemMessage.tsx";
import { CopyButton } from "../components/CopyButton.tsx";
import { useI18n } from "../i18n.tsx";
import { SpeakButton } from "../components/SpeakButton.tsx";
import { InlineMarkdown } from "../members-chat/InlineMarkdown.tsx";
import { SystemPromptButton } from "../components/SystemPromptButton.tsx";
import { DiffCard } from "./DiffCard.tsx";
import { PlainTaskText, type TaskMap } from "./task-links.tsx";
import { EditRequestCard } from "./EditRequestCard.tsx";
import { FileViewCard } from "./FileViewCard.tsx";
import { TerminalCommandCard } from "./TerminalCommandCard.tsx";
import { SecretRequestCard } from "./SecretRequestCard.tsx";
import { MemberAvatar } from "./chat-avatars.tsx";
import {
  PreviousConversationContext,
  PreviousConversationLink,
} from "./previous-conversation-link.tsx";
import { AskRunResult } from "./AskRunResult.tsx";
import {
  isFoldedToolResult,
  DetachedSubagentSteps,
  ToolEntries,
} from "./tool-call-groups.ts";
import { noTranslate } from "../no-translate.ts";
import { useMinuteTick } from "./use-minute-tick.ts";
import { failedEditText } from "../../shared/failed-edit.ts";
import {
  hasLiveTimeParam,
  localizeLogParts,
  logEntryText,
} from "../../shared/i18n/log-message.ts";
import { AskLink, askAnswerText, askRefOf } from "./ask-link.tsx";
import { parseReviewFindings } from "../../shared/review-findings.ts";
import {
  BubbleCorner,
  DetachedPillRow,
  TurnCopyButton,
} from "./bubble-corner.tsx";
import { findMatchingToolResult, serializeEntries } from "./chat-copy.ts";
import { describeMessageSender } from "./message-sender.tsx";
import {
  EditableUserMessage,
  PeerMessage,
  TaskBreadcrumb,
  UserMessage,
} from "./MessageCards.tsx";
import {
  PermissionDeniedCard,
  type RunDeniedCommand,
} from "./PermissionDeniedCard.tsx";
import { ReviewFindingsCard } from "./ReviewFindingsCard.tsx";
import { subagentOf, SubagentPill } from "./SubagentPill.tsx";
import { DurationLabel, ToolCall, ToolResult } from "./ToolCallCards.tsx";

function SystemEntryCard({
  content,
  button,
}: {
  content: string;
  button: ReactNode;
}) {
  return (
    <div
      style={{
        margin: "4px 0",
        padding: "10px 12px",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
        border: "1px solid var(--border)",
        borderRadius: 8,
        background: "var(--bg-subtle)",
        color: "var(--text-dim)",
        fontSize: 12,
      }}
    >
      <span>
        <InlineMarkdown content={content} />
      </span>
      {button}
    </div>
  );
}

export const LogEntryCard = memo(function LogEntryCard({
  entry,
  isLastInTurn,
  turnEntries,
  isMobile,
  canEdit,
  isEditing,
  onStartEdit,
  onCancelEdit,
  onSubmitEdit,
  onRestoreFailedEdit,
  onOpenInEditor,
  onCopyToTerminal,
  onRunDeniedCommand,
  tasks,
  onOpenTask,
  messageExpanded,
  onToggleMessage,
  exportView,
  inOpenRun,
}: {
  entry: LogEntry;
  messageExpanded?: boolean;
  // The HTML export's snapshot (chat-export.ts): a message in edit also
  // renders as sent, beside its editor.
  exportView?: boolean;
  // The card is in a folded line the member opened, so its pictures show.
  inOpenRun?: boolean;
  onToggleMessage?: (entryId: string) => void;
  isLastInTurn?: boolean;
  turnEntries?: LogEntry[];
  isMobile?: boolean;
  canEdit?: boolean;
  isEditing?: boolean;
  onStartEdit?: (entryId: string) => void;
  onCancelEdit?: () => void;
  onSubmitEdit?: (entryId: string, newText: string) => void;
  // Puts the text of a failed edit back in the composer. Passed only to
  // viewers who can edit messages here.
  onRestoreFailedEdit?: (text: string) => void;
  onOpenInEditor?: (path: string) => void;
  onCopyToTerminal?: (command: string) => void;
  // The refused card's Run (task 0faacc4e). Passed only to viewers who may
  // use the agent's terminal.
  onRunDeniedCommand?: RunDeniedCommand;
  tasks?: TaskMap;
  onOpenTask?: (id: string) => void;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  useMinuteTick(hasLiveTimeParam(entry.message));
  // A server-written line in the reader's language (task c37a7365). Only what
  // is shown reads it; the detectors below keep reading entry.content.
  const display = logEntryText(i18n, entry);
  const detached = useContext(DetachedSubagentSteps).get(entry.id);
  const toolEntries = useContext(ToolEntries);
  const previousConversation = useContext(PreviousConversationContext);
  switch (entry.kind) {
    case "user_message": {
      const {
        label: senderLabel,
        device: senderDevice,
        fromHuman,
      } = describeMessageSender(i18n, entry.metadata);
      // An answer to an ask: the link above it, and a dismiss in the
      // viewer's language (the agent reads the English word).
      const ask = askRefOf(entry);
      const content = askAnswerText(t, ask, entry.content);
      // A message from another agent: one compact row. From a member: their
      // avatar before the name.
      const senderAgentName = entry.metadata?.sender_agent_name as
        string | undefined;
      const sent = senderAgentName ? (
        <PeerMessage
          content={content}
          agentId={entry.metadata?.sender_agent_id as string | undefined}
          agentName={senderAgentName}
          isMobile={isMobile}
          expanded={!!messageExpanded}
          onToggle={
            onToggleMessage ? () => onToggleMessage(entry.id) : undefined
          }
          attachments={entry.attachments}
          logAgentId={entry.agentId}
          tasks={tasks}
          onOpenTask={onOpenTask}
          timestamp={entry.timestamp}
        />
      ) : (
        <UserMessage
          avatar={
            fromHuman ? (
              <MemberAvatar
                username={entry.metadata?.username as string | undefined}
              />
            ) : undefined
          }
          content={content}
          beforeContent={
            ask ? <AskLink ask={ask} isMobile={isMobile} /> : undefined
          }
          onCall={entry.metadata?.call === true}
          renderedContent={
            tasks && onOpenTask ? (
              <PlainTaskText
                content={content}
                tasks={tasks}
                onOpen={onOpenTask}
              />
            ) : undefined
          }
          isMobile={isMobile}
          username={senderLabel}
          device={senderDevice}
          fromNonHuman={!fromHuman}
          // Collapse app reports; scheduled-job messages stay fully visible.
          collapsible={!!entry.metadata?.sender_app_name}
          expanded={messageExpanded}
          onToggle={
            onToggleMessage ? () => onToggleMessage(entry.id) : undefined
          }
          attachments={entry.attachments}
          agentId={entry.agentId}
          canEdit={
            canEdit &&
            fromHuman &&
            !ask &&
            // Read inside a running turn: the engine has no message of its
            // own to edit.
            entry.metadata?.delivery !== "tool_boundary"
          }
          onEdit={onStartEdit ? () => onStartEdit(entry.id) : undefined}
          timestamp={entry.timestamp}
        />
      );
      if (!isEditing) return sent;
      // The editor stays mounted in the export view, so the draft is kept.
      return (
        <>
          <EditableUserMessage
            content={entry.content}
            entryId={entry.id}
            isMobile={isMobile}
            username={senderLabel}
            device={senderDevice}
            onCancel={onCancelEdit}
            onSubmit={onSubmitEdit}
          />
          {exportView && sent}
        </>
      );
    }
    // The chat filters both out (chat-entries.ts); this is only a backstop.
    case "api_token_outbound":
    case "agent_outbound":
      return null;
    case "text":
      // A reply that is only the no-update keyword draws nothing: the chat
      // folds it into a line (task 51c187f4).
      if (isNoUpdateReply(entry)) return null;
      return (
        <AssistantText
          agentId={entry.agentId}
          content={entry.content}
          isLastInTurn={isLastInTurn}
          turnEntries={turnEntries}
          isMobile={isMobile}
          timestamp={entry.timestamp}
          tasks={tasks}
          onOpenTask={onOpenTask}
        />
      );
    case "thinking": {
      const durationMs = entry.metadata?.duration_ms as number | undefined;
      return (
        <ThinkingBlock
          content={entry.content}
          durationMs={durationMs}
          isLastInTurn={isLastInTurn}
          turnEntries={turnEntries}
          isMobile={isMobile}
        />
      );
    }
    case "tool_call": {
      const matchingResult = findMatchingToolResult(
        entry,
        turnEntries,
        toolEntries,
      );
      const durationMs = matchingResult?.metadata?.duration_ms as
        number | undefined;
      const resultIsError = matchingResult?.metadata?.isError === true;
      return (
        <ToolCall
          name={entry.content}
          input={entry.metadata?.input}
          hasResult={matchingResult != null}
          resultContent={matchingResult?.content}
          resultIsError={resultIsError}
          pictures={matchingResult?.attachments}
          agentId={entry.agentId}
          inOpenRun={inOpenRun}
          durationMs={durationMs}
          subagent={subagentOf(entry)}
          detached={detached}
          isLastInTurn={isLastInTurn}
          turnEntries={turnEntries}
          isMobile={isMobile}
        />
      );
    }
    case "tool_result": {
      if (isFoldedToolResult(entry, turnEntries, toolEntries)) return null;
      return (
        <ToolResult
          entry={entry}
          detached={detached}
          isLastInTurn={isLastInTurn}
          turnEntries={turnEntries}
          isMobile={isMobile}
        />
      );
    }
    case "error":
      return (
        <ErrorBlock
          content={display}
          isLastInTurn={isLastInTurn}
          turnEntries={turnEntries}
          isMobile={isMobile}
          failedEditText={failedEditText(entry.metadata)}
          onRestoreFailedEdit={onRestoreFailedEdit}
        />
      );
    case "system": {
      // The previous session's last reply, carried into the fresh chat at a
      // handoff (task d45313eb): drawn as the agent's reply, with Speak and
      // a Copy of this entry only.
      // With a previous conversation, the label is the link that opens it
      // (task cf2a3311).
      if (entry.metadata?.carriedReply === true)
        return (
          <div data-carried-reply="">
            {previousConversation ? (
              <PreviousConversationLink
                title={previousConversation.title}
                onOpen={previousConversation.open}
                isMobile={isMobile}
                inline
              />
            ) : (
              <div
                style={{
                  fontSize: isMobile ? 13 : 11,
                  fontWeight: 600,
                  color: "var(--text-faint)",
                  margin: "4px 0 -4px",
                }}
              >
                {t("cards.carriedReply.label")}
              </div>
            )}
            <AssistantText
              agentId={entry.agentId}
              content={entry.content}
              copyEntryOnly
              isMobile={isMobile}
              timestamp={entry.timestamp}
              tasks={tasks}
              onOpenTask={onOpenTask}
            />
          </div>
        );
      if (typeof entry.metadata?.helpContent === "string") {
        return (
          <SystemEntryCard
            content={display}
            button={
              <SystemPromptButton
                // The whole body in the reader's language, else the stored
                // English (task c37a7365).
                helpContent={
                  localizeLogParts(i18n, entry.metadata.helpContentMessage) ??
                  entry.metadata.helpContent
                }
              />
            }
          />
        );
      }
      if (entry.metadata?.systemPrompt === true) {
        return (
          <SystemEntryCard
            content={display}
            button={
              <SystemPromptButton
                agentId={entry.agentId}
                cronjobId={
                  typeof entry.metadata?.cronjobId === "string"
                    ? entry.metadata.cronjobId
                    : undefined
                }
              />
            }
          />
        );
      }
      // Auto-denied tool calls carry metadata.permissionDenied (see
      // agent-manager's permission_denied case). Sessions from before this
      // feature (or older SDKs that never emit the event) simply have no such
      // entries; nothing else guards on it.
      const permissionDenied = entry.metadata?.permissionDenied as
        | {
            toolUseId?: string;
            toolName?: string;
            message?: string;
            decisionReason?: string;
          }
        | undefined;
      // The end of a refused command's Run (task 0faacc4e): the line, and
      // how the run went, as under an ask's command.
      const deniedRun = entry.metadata?.deniedCommandRun as
        AskCommandRun | undefined;
      if (deniedRun) {
        return (
          <div>
            <SystemMessage
              content={display}
              message={entry.message}
              isMobile={isMobile}
            />
            <div
              style={{
                margin: "0 0 8px",
                borderRadius: 10,
                border: "1px solid var(--border)",
                overflow: "hidden",
              }}
            >
              <AskRunResult run={deniedRun} isMobile={!!isMobile} />
            </div>
          </div>
        );
      }
      if (permissionDenied) {
        return (
          <PermissionDeniedCard
            denial={permissionDenied}
            turnEntries={turnEntries}
            onRunDeniedCommand={onRunDeniedCommand}
            isMobile={isMobile}
          />
        );
      }
      // Background-task lifecycle breadcrumbs carry metadata.taskEvent (see
      // agent-manager's task_lifecycle case). Render with a status dot so
      // settle outcomes scan at a glance; everything else stays SystemMessage.
      const taskEvent = entry.metadata?.taskEvent as
        { phase?: string; report?: unknown } | undefined;
      if (taskEvent) {
        return (
          <TaskBreadcrumb
            content={display}
            phase={taskEvent.phase}
            report={
              typeof taskEvent.report === "string" ? taskEvent.report : ""
            }
            tasks={tasks}
            onOpenTask={onOpenTask}
            isMobile={isMobile}
          />
        );
      }
      // A notice from isomux (metadata.notice names it, e.g. "settings"):
      // a system message whatever its line count.
      if (typeof entry.metadata?.notice === "string") {
        return (
          <SystemMessage
            content={display}
            message={entry.message}
            isMobile={isMobile}
            notice
          />
        );
      }
      // Subprocess stderr surfaced by a backend adapter (Codex prefixes it
      // "[codex stderr]"). Multiline SystemMessage renders through Markdown
      // and reads as agent prose - stderr needs a log block.
      if (entry.content.startsWith("[codex stderr]")) {
        return <StderrBlock content={entry.content} isMobile={isMobile} />;
      }
      // Claude Code's /code-review output: a fenced JSON findings array.
      const findings = parseReviewFindings(entry.content);
      if (findings) {
        return <ReviewFindingsCard findings={findings} isMobile={isMobile} />;
      }
      return (
        <SystemMessage
          content={display}
          message={entry.message}
          isMobile={isMobile}
        />
      );
    }
    case "diff": {
      if (!entry.diff)
        return <SystemMessage content={display} isMobile={isMobile} />;
      return <DiffCard payload={entry.diff} />;
    }
    case "edit-request": {
      if (!entry.file || !onOpenInEditor)
        return <SystemMessage content={display} isMobile={isMobile} />;
      return <EditRequestCard payload={entry.file} onOpen={onOpenInEditor} />;
    }
    case "terminal-command": {
      if (!entry.terminal || !onCopyToTerminal)
        return <SystemMessage content={display} isMobile={isMobile} />;
      return (
        <TerminalCommandCard
          payload={entry.terminal}
          onCopy={onCopyToTerminal}
        />
      );
    }
    case "secret-request": {
      if (!entry.secretRequest)
        return <SystemMessage content={display} isMobile={isMobile} />;
      return <SecretRequestCard payload={entry.secretRequest} />;
    }
    case "file-view": {
      if (!entry.attachments || entry.attachments.length === 0)
        return <SystemMessage content={display} isMobile={isMobile} />;
      // preview-url marks its entries with metadata.preview and sets content
      // to the captured page's sanitized URL - show it as a caption. Other
      // file-view producers (read-file) carry no marker and stay caption-free;
      // explicit contract rather than inferring from content/filename drift.
      const caption =
        entry.metadata?.preview === true && entry.content
          ? entry.content
          : undefined;
      return (
        <FileViewCard
          attachments={entry.attachments}
          agentId={entry.agentId}
          isMobile={isMobile}
          caption={caption}
        />
      );
    }
    default:
      return (
        <div
          style={{
            padding: "4px 0",
            color: "var(--text-muted)",
            fontSize: isMobile ? 14 : 12,
          }}
        >
          {display}
        </div>
      );
  }
});

export function RawToolCallGroupCard({
  entries,
  isLastInTurn,
  turnEntries,
  isMobile,
  onCopyToTerminal,
  onRunDeniedCommand,
}: {
  entries: LogEntry[];
  isLastInTurn?: boolean;
  turnEntries?: LogEntry[];
  isMobile?: boolean;
  onCopyToTerminal?: (command: string) => void;
  onRunDeniedCommand?: RunDeniedCommand;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const subagent = subagentOf(entries[0]);
  // A group never spans a member message or two subagents, so its first
  // entry speaks for all of them.
  const detached = useContext(DetachedSubagentSteps).get(entries[0].id);
  if (open) {
    return (
      <div>
        <button
          onClick={() => setOpen(false)}
          style={{
            border: "none",
            background: "transparent",
            color: "var(--text-dim)",
            cursor: "pointer",
            fontSize: isMobile ? 13 : 11,
            padding: "2px 8px",
          }}
        >
          <StatusShape kind="triangle" rotate={90} />{" "}
          {t("cards.toolCall.groupCount", { count: entries.length })}
        </button>
        {entries.map((entry, index) => (
          <LogEntryCard
            key={entry.id}
            entry={entry}
            isLastInTurn={isLastInTurn && index === entries.length - 1}
            turnEntries={turnEntries}
            isMobile={isMobile}
            onCopyToTerminal={onCopyToTerminal}
            onRunDeniedCommand={onRunDeniedCommand}
          />
        ))}
      </div>
    );
  }
  return (
    <div
      style={{
        margin: "2px 0",
        position: "relative",
        ...(subagent && {
          marginLeft: 12,
          paddingLeft: 8,
          borderLeft: "2px solid var(--border-light)",
        }),
      }}
    >
      <DetachedPillRow
        subagent={subagent}
        detached={detached}
        isMobile={isMobile}
      >
        <button
          onClick={() => setOpen(true)}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: "3px 10px",
            paddingRight: isLastInTurn ? 40 : 10,
            border: "1px solid var(--green-border)",
            borderRadius: 6,
            background: "var(--tool-call-bg)",
            color: "var(--green-text)",
            fontSize: isMobile ? 14 : 12,
            cursor: "pointer",
            fontFamily: "'JetBrains Mono',monospace",
            width: "100%",
            minWidth: 0,
            textAlign: "left",
          }}
        >
          <span style={{ fontSize: 8 }}>
            <StatusShape kind="triangle" />
          </span>
          {subagent && !detached && (
            <SubagentPill origin={subagent} isMobile={isMobile} />
          )}
          <span style={{ fontWeight: 600 }}>
            {t("cards.toolCall.groupCount", { count: entries.length })}
          </span>
        </button>
      </DetachedPillRow>
      {isLastInTurn && <TurnCopyButton turnEntries={turnEntries} />}
    </div>
  );
}

function AssistantText({
  agentId,
  content,
  copyEntryOnly,
  isLastInTurn,
  turnEntries,
  isMobile,
  timestamp,
  tasks,
  onOpenTask,
}: {
  agentId: string;
  content: string;
  // Copy gives this entry's text, not the turn's.
  copyEntryOnly?: boolean;
  isLastInTurn?: boolean;
  turnEntries?: LogEntry[];
  isMobile?: boolean;
  timestamp: number;
  tasks?: TaskMap;
  onOpenTask?: (id: string) => void;
}) {
  const i18n = useI18n();
  const getText = useCallback(() => content, [content]);
  return (
    // Out of page translation: the corner controls are translated already.
    <div
      {...noTranslate()}
      data-agent-reply=""
      style={{
        margin: "8px 0",
        padding: "10px 14px",
        borderRadius: 10,
        background: "var(--bg-subtle)",
        position: "relative",
        display: "flow-root",
        fontSize: isMobile ? 15 : undefined,
      }}
    >
      <BubbleCorner timestamp={timestamp}>
        <SpeakButton getText={getText} agentId={agentId} />
        {copyEntryOnly ? (
          <CopyButton getText={getText} />
        ) : (
          isLastInTurn &&
          turnEntries && (
            <CopyButton getText={() => serializeEntries(i18n, turnEntries)} />
          )
        )}
      </BubbleCorner>
      <Markdown content={content} tasks={tasks} onOpenTask={onOpenTask} />
    </div>
  );
}

function ThinkingBlock({
  content,
  durationMs,
  isLastInTurn,
  turnEntries,
  isMobile,
}: {
  content: string;
  durationMs?: number;
  isLastInTurn?: boolean;
  turnEntries?: LogEntry[];
  isMobile?: boolean;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <div style={{ margin: "4px 0", position: "relative" }}>
      <button
        onClick={() => setOpen(!open)}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          padding: "4px 8px",
          border: "none",
          background: "transparent",
          color: "var(--text-faint)",
          fontSize: isMobile ? 13 : 11,
          cursor: "pointer",
          width: "100%",
          textAlign: "left",
        }}
      >
        <span
          style={{
            transform: open ? "rotate(90deg)" : "rotate(0deg)",
            transition: "transform 0.15s",
            display: "inline-block",
          }}
        >
          <StatusShape kind="triangle" />
        </span>
        {t("cards.thinking.label")}
        {durationMs != null && (
          <DurationLabel ms={durationMs} isMobile={isMobile} />
        )}
      </button>
      {open && (
        <div
          style={{
            margin: "4px 0 4px 20px",
            padding: "8px 12px",
            borderRadius: 8,
            background: "var(--thinking-bg)",
            borderLeft: "2px solid var(--thinking-border)",
            color: "var(--text-faint)",
            fontSize: isMobile ? 14 : 12,
            fontFamily: "var(--font-ui)",
            lineHeight: 1.6,
            whiteSpace: "pre-wrap",
            maxHeight: 300,
            overflowY: "auto",
            overflowWrap: "break-word",
            wordBreak: "break-word",
          }}
        >
          {content}
        </div>
      )}
      {isLastInTurn && <TurnCopyButton turnEntries={turnEntries} />}
    </div>
  );
}

function ErrorBlock({
  content,
  isLastInTurn,
  turnEntries,
  isMobile,
  failedEditText,
  onRestoreFailedEdit,
}: {
  content: string;
  isLastInTurn?: boolean;
  turnEntries?: LogEntry[];
  isMobile?: boolean;
  // The edited text of a failed edit (FAILED_EDIT_TEXT_KEY), kept in the log.
  failedEditText?: string | null;
  onRestoreFailedEdit?: (text: string) => void;
}) {
  const { t } = useI18n();
  return (
    <div
      style={{
        margin: "8px 0",
        padding: "10px 14px",
        borderRadius: 8,
        background: "var(--red-bg)",
        borderLeft: "3px solid var(--red)",
        color: "var(--red-text)",
        fontSize: isMobile ? 14 : 12,
        fontFamily: "'JetBrains Mono',monospace",
        lineHeight: 1.5,
        whiteSpace: "pre-wrap",
        overflowWrap: "break-word",
        wordBreak: "break-word",
        position: "relative",
      }}
    >
      {content}
      {failedEditText && (
        <div
          data-failed-edit-text=""
          style={{
            marginTop: 8,
            padding: "6px 10px",
            borderRadius: 6,
            background: "var(--bg-code)",
            border: "1px solid var(--border)",
            color: "var(--text-primary)",
          }}
        >
          {failedEditText}
        </div>
      )}
      {failedEditText && onRestoreFailedEdit && (
        <button
          type="button"
          data-restore-failed-edit=""
          onClick={() => onRestoreFailedEdit(failedEditText)}
          style={{
            marginTop: 8,
            padding: "4px 10px",
            borderRadius: 6,
            border: "1px solid var(--border)",
            background: "var(--bg-surface)",
            color: "var(--text-primary)",
            fontSize: isMobile ? 13 : 11,
            cursor: "pointer",
          }}
        >
          {t("cards.failedEdit.restore")}
        </button>
      )}
      {isLastInTurn && <TurnCopyButton turnEntries={turnEntries} />}
    </div>
  );
}

// Raw subprocess stderr (system entries prefixed "[codex stderr]"): a dim
// monospace log block, never Markdown. Entries persisted
// before the server-side ANSI stripping still carry escape codes, so they
// are stripped here too.
function StderrBlock({
  content,
  isMobile,
}: {
  content: string;
  isMobile?: boolean;
}) {
  // eslint-disable-next-line no-control-regex -- ESC is the point here
  const clean = content.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
  return (
    <div
      style={{
        margin: "8px 0",
        padding: "10px 14px",
        borderRadius: 8,
        background: "var(--bg-code)",
        borderLeft: "3px solid var(--border)",
        color: "var(--text-dim)",
        fontSize: isMobile ? 13 : 12,
        fontFamily: "'JetBrains Mono',monospace",
        lineHeight: 1.5,
        whiteSpace: "pre-wrap",
        overflowWrap: "break-word",
        wordBreak: "break-word",
      }}
    >
      {clean}
    </div>
  );
}
