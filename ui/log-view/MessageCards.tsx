// The bubbles of messages in a chat: a member's, another agent's, and a
// message while its member edits it.
import { StatusShape } from "../components/StatusShape.tsx";
import {
  useState,
  useCallback,
  useRef,
  useEffect,
  useMemo,
  useId,
} from "react";
import type { ReactNode } from "react";
import type { Attachment } from "../../shared/types.ts";
import { Markdown } from "./Markdown.tsx";
import { CopyButton } from "../components/CopyButton.tsx";
import { useI18n } from "../i18n.tsx";
import { PlainTaskText, type TaskMap } from "./task-links.tsx";
import { AgentAvatar, AgentLink } from "./chat-avatars.tsx";
import { noTranslate } from "../no-translate.ts";
import { secondaryBorder, secondaryFill } from "../components/dialog-styles.ts";
import { isTouchPrimary } from "../touch-primary.ts";
import { AttachmentDisplay } from "./AttachmentDisplay.tsx";
import { BubbleCorner, BUTTON_GAP } from "./bubble-corner.tsx";
import { CallMark, SenderDevice } from "./message-sender.tsx";

function EditIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path
        d="M11.5 1.5L14.5 4.5L5 14H2V11L11.5 1.5Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M9.5 3.5L12.5 6.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function UserMessage({
  variant,
  hideAuthor = false,
  footer,
  beforeContent,
  renderedContent,
  inlineAccessory,
  title,
  content,
  isMobile,
  username,
  device,
  onCall = false,
  fromNonHuman,
  outgoing,
  collapsible = false,
  expanded = false,
  onToggle,
  attachments,
  agentId,
  fileBase,
  avatar,
  extraActions,
  editTitle,
  canEdit,
  onEdit,
  timestamp,
}: {
  variant?: "members-chat";
  hideAuthor?: boolean;
  footer?: ReactNode;
  beforeContent?: ReactNode;
  renderedContent?: ReactNode;
  inlineAccessory?: ReactNode;
  title?: string;
  content: string;
  isMobile?: boolean;
  username?: string;
  // The device part of a member's label, shown after the name in its own case.
  device?: string;
  // Said on a call with the agent.
  onCall?: boolean;
  // Sender is not a person: another agent, or one of this agent's apps. Drives
  // the muted/dashed/italic treatment that keeps a non-human message from
  // reading like the member.
  fromNonHuman?: boolean;
  // The agent SENT this, rather than received it. Mirrors the card - accent
  // bar on the right and a small left inset - so direction is readable at a
  // glance without reading the header text.
  outgoing?: boolean;
  collapsible?: boolean;
  expanded?: boolean;
  onToggle?: () => void;
  attachments?: Attachment[];
  agentId?: string;
  // Members chat: attachments live under its own route, a small avatar sits
  // before the author label, a delete control follows the edit button, and
  // the edit is in place rather than a branch. All absent in the agent chat.
  fileBase?: string;
  avatar?: ReactNode;
  extraActions?: ReactNode;
  editTitle?: string;
  canEdit?: boolean;
  onEdit?: () => void;
  timestamp?: number;
}) {
  const { t } = useI18n();
  const getText = useCallback(() => content, [content]);
  const bodyId = useId();
  const bodyRef = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  const compact = variant === "members-chat";
  const messageFontSize = compact ? 15 : isMobile ? 15 : 13;
  const messageLineHeight = compact ? 1.4 : 1.6;
  const previewHeight = messageFontSize * messageLineHeight * 6;
  useEffect(() => {
    const body = bodyRef.current;
    if (!collapsible || !body) return;
    const measure = () => setOverflows(body.scrollHeight > previewHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    return () => observer.disconnect();
  }, [collapsible, previewHeight, content, attachments]);
  const collapsed = collapsible && !expanded;
  const accentColor = fromNonHuman ? "var(--text-muted)" : "var(--accent)";
  const edge = `3px ${fromNonHuman ? "dashed" : "solid"} ${accentColor}`;
  const actions = (
    <>
      {canEdit && onEdit && (
        <button
          data-edit-message=""
          data-chat-export="omit"
          onClick={onEdit}
          title={editTitle ?? t("cards.userMessage.editAndBranch")}
          // The Copy button's box, beside it.
          style={{
            width: 24,
            height: 24,
            background: "var(--btn-surface)",
            border: "1px solid var(--border-medium)",
            cursor: "pointer",
            color: "var(--text-ghost)",
            padding: 0,
            borderRadius: 6,
            flexShrink: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            transition: "color 0.15s",
          }}
          onMouseEnter={(e) =>
            (e.currentTarget.style.color = "var(--accent-text)")
          }
          onMouseLeave={(e) =>
            (e.currentTarget.style.color = "var(--text-ghost)")
          }
        >
          <EditIcon />
        </button>
      )}
      {extraActions}
      <CopyButton getText={getText} />
    </>
  );
  return (
    <div
      title={title}
      data-members-chat-message={compact ? "" : undefined}
      style={{
        fontFamily: compact ? "var(--font-ui)" : undefined,
        margin: compact
          ? hideAuthor
            ? "2px 0"
            : "8px 0 2px"
          : outgoing
            ? "12px 0 12px 18px"
            : "12px 0",
        padding: compact ? "5px 10px" : "10px 14px",
        ...(compact ? { paddingRight: 70 } : { display: "flow-root" }),
        borderRadius: 10,
        background: "var(--user-msg-bg)",
        ...(compact
          ? {}
          : outgoing
            ? { borderRight: edge }
            : { borderLeft: edge }),
        position: "relative",
      }}
    >
      {!compact && <BubbleCorner timestamp={timestamp}>{actions}</BubbleCorner>}
      {!hideAuthor && (
        <div
          {...noTranslate()}
          data-members-chat-author={compact ? "" : undefined}
          style={{
            fontSize: compact ? 12 : isMobile ? 12 : 10,
            fontWeight: 600,
            color: fromNonHuman ? "var(--text-muted)" : "var(--accent-text)",
            marginBottom: 4,
            textTransform: compact ? "none" : "uppercase",
            letterSpacing: compact ? "normal" : "0.05em",
            fontStyle: fromNonHuman ? "italic" : "normal",
          }}
        >
          {avatar}
          {/* The style uppercases it: the text stays the name as written,
              so recording mode's member rule finds it. */}
          {username ?? t("common.you")}
          <SenderDevice device={device} />
          {onCall && <CallMark />}
        </div>
      )}
      {beforeContent}
      <div
        id={bodyId}
        onFocusCapture={() => {
          // Reveal clipped attachments when a keyboard user reaches them.
          if (collapsed && overflows) onToggle?.();
        }}
        style={{
          ...(inlineAccessory
            ? { display: "flex", alignItems: "flex-end", gap: 8 }
            : {}),
          maxHeight: collapsed ? previewHeight : undefined,
          overflow: collapsed ? "hidden" : undefined,
        }}
      >
        <div
          ref={bodyRef}
          style={inlineAccessory ? { flex: 1, minWidth: 0 } : undefined}
        >
          {content && (
            // What a member or agent wrote stays out of page translation.
            <div
              {...noTranslate()}
              style={{
                color: "var(--text-secondary)",
                fontFamily: "var(--font-ui)",
                fontSize: messageFontSize,
                lineHeight: messageLineHeight,
                whiteSpace: "pre-wrap",
                overflowWrap: "break-word",
                wordBreak: "break-word",
              }}
            >
              {renderedContent ?? content}
            </div>
          )}
          {attachments && attachments.length > 0 && (agentId || fileBase) && (
            <AttachmentDisplay
              attachments={attachments}
              agentId={agentId ?? ""}
              fileBase={fileBase}
              isMobile={isMobile}
              hasContent={!!content}
            />
          )}
        </div>
        {inlineAccessory}
      </div>
      {footer}
      {collapsible && overflows && (
        <button
          type="button"
          data-chat-export="omit"
          aria-expanded={expanded}
          aria-controls={bodyId}
          onClick={onToggle}
          style={{
            display: "block",
            marginTop: 6,
            padding: isMobile ? "8px 0" : "4px 0",
            border: "none",
            background: "transparent",
            color: "var(--accent-text)",
            fontSize: isMobile ? 14 : 12,
            cursor: "pointer",
          }}
        >
          {t(
            expanded
              ? "cards.userMessage.collapse"
              : "cards.userMessage.expand",
          )}
        </button>
      )}
      {/* Members chat keeps its buttons in the corner, above the text, and
          shows no date in the bubble. */}
      {compact && (
        <div
          style={{
            position: "absolute",
            top: 8,
            right: 8,
            display: "flex",
            gap: BUTTON_GAP,
          }}
        >
          {actions}
        </div>
      )}
    </div>
  );
}

// A message from another agent, compact: the sender's avatar and linked name
// lead the first line, the text follows on the same line with its line
// breaks folded, and the chevron opens the full text.
export function PeerMessage({
  content,
  agentId,
  agentName,
  isMobile,
  expanded,
  onToggle,
  attachments,
  logAgentId,
  tasks,
  onOpenTask,
  timestamp,
}: {
  content: string;
  agentId?: string;
  agentName: string;
  isMobile?: boolean;
  expanded: boolean;
  onToggle?: () => void;
  attachments?: Attachment[];
  logAgentId: string;
  tasks?: TaskMap;
  onOpenTask?: (id: string) => void;
  timestamp: number;
}) {
  const { t } = useI18n();
  const bodyId = useId();
  const [overflows, setOverflows] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const getText = useCallback(() => content, [content]);
  const fontSize = isMobile ? 14 : 13;
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || expanded) return;
    const measure = () =>
      setOverflows(
        body.scrollHeight > body.clientHeight + 1 || content.includes("\n"),
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    return () => observer.disconnect();
  }, [content, expanded]);
  const canToggle = !!onToggle && (overflows || expanded);
  return (
    <div
      data-peer-message=""
      style={{
        margin: "4px 0",
        padding: "5px 12px",
        borderRadius: 8,
        background: "var(--user-msg-bg)",
        borderLeft: "3px dashed var(--text-muted)",
      }}
    >
      {/* The corner floats: the collapsed lines (a line clamp, so a block
          formatting context) sit beside it, and the expanded text wraps under
          it at full width instead of in a column beside it. */}
      <div style={{ display: "flow-root" }}>
        <BubbleCorner timestamp={timestamp}>
          {canToggle && (
            <button
              type="button"
              data-chat-export="omit"
              aria-expanded={expanded}
              aria-controls={bodyId}
              title={t(
                expanded
                  ? "cards.userMessage.collapse"
                  : "cards.userMessage.expand",
              )}
              onClick={onToggle}
              style={{
                background: "transparent",
                border: "none",
                padding: 2,
                cursor: "pointer",
                color: "var(--text-muted)",
                display: "flex",
              }}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                style={{
                  transform: expanded ? "rotate(180deg)" : undefined,
                  transition: "transform 0.15s",
                }}
              >
                <path d="M4 6l4 4 4-4" />
              </svg>
            </button>
          )}
          <CopyButton getText={getText} />
        </BubbleCorner>
        <div
          ref={bodyRef}
          id={bodyId}
          style={{
            fontFamily: "var(--font-ui)",
            fontSize,
            lineHeight: 1.45,
            color: "var(--text-secondary)",
            overflowWrap: "break-word",
            ...(expanded
              ? { whiteSpace: "pre-wrap" }
              : {
                  display: "-webkit-box",
                  WebkitLineClamp: isMobile ? 3 : 2,
                  WebkitBoxOrient: "vertical",
                  overflow: "hidden",
                }),
          }}
        >
          <span
            {...noTranslate()}
            style={{
              fontWeight: 600,
              color: "var(--text-muted)",
              marginRight: 8,
            }}
          >
            <span style={{ whiteSpace: "nowrap" }}>
              <AgentAvatar agentId={agentId} />
              <AgentLink agentId={agentId}>{agentName}</AgentLink>
            </span>
          </span>
          {expanded && "\n"}
          <span {...noTranslate()}>
            {!expanded ? (
              content.replace(/\s*\n+\s*(?:[-*]\s+)?/g, " · ")
            ) : tasks && onOpenTask ? (
              <PlainTaskText
                content={content}
                tasks={tasks}
                onOpen={onOpenTask}
              />
            ) : (
              content
            )}
          </span>
        </div>
      </div>
      {attachments && attachments.length > 0 && (
        <AttachmentDisplay
          attachments={attachments}
          agentId={logAgentId}
          isMobile={isMobile}
          hasContent={!!content}
        />
      )}
    </div>
  );
}

export function EditableUserMessage({
  content,
  entryId,
  isMobile,
  username,
  device,
  onCancel,
  onSubmit,
}: {
  content: string;
  entryId: string;
  isMobile?: boolean;
  username?: string;
  device?: string;
  onCancel?: () => void;
  onSubmit?: (entryId: string, newText: string) => void;
}) {
  const { t } = useI18n();
  const [text, setText] = useState(content);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // The input device, not viewport `isMobile`, so narrow desktop
  // windows (split-screen) with a hardware keyboard still send on Enter,
  // matching the main composer in LogView.tsx.
  const touchPrimary = useMemo(() => isTouchPrimary(), []);

  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.focus();
      textareaRef.current.style.height = "auto";
      textareaRef.current.style.height =
        textareaRef.current.scrollHeight + "px";
    }
  }, []);

  function handleKeyDown(e: React.KeyboardEvent) {
    if (
      e.key === "Enter" &&
      !e.shiftKey &&
      !e.nativeEvent.isComposing &&
      !touchPrimary
    ) {
      e.preventDefault();
      if (text.trim()) onSubmit?.(entryId, text.trim());
    }
    if (e.key === "Escape") {
      e.preventDefault();
      onCancel?.();
    }
  }

  return (
    <div
      data-chat-export="omit"
      style={{
        margin: "12px 0",
        padding: "10px 14px",
        borderRadius: 10,
        background: "var(--user-msg-bg)",
        borderLeft: "3px solid var(--accent)",
        position: "relative",
      }}
    >
      <div
        {...noTranslate()}
        style={{
          fontSize: isMobile ? 12 : 10,
          fontWeight: 600,
          color: "var(--accent-text)",
          marginBottom: 4,
          fontFamily: "var(--font-ui)",
          textTransform: "uppercase",
          letterSpacing: "0.05em",
        }}
      >
        {username ?? t("common.you")}
        <SenderDevice device={device} />
      </div>
      <textarea
        ref={textareaRef}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          e.target.style.height = "auto";
          e.target.style.height = e.target.scrollHeight + "px";
        }}
        onKeyDown={handleKeyDown}
        style={{
          width: "100%",
          resize: "none",
          border: "1px solid var(--accent)",
          borderRadius: 6,
          padding: "8px 10px",
          fontSize: isMobile ? 15 : 13,
          fontFamily: "var(--font-ui)",
          lineHeight: 1.6,
          background: "var(--bg-base)",
          color: "var(--text-secondary)",
          outline: "none",
          minHeight: 40,
          boxSizing: "border-box",
        }}
      />
      <div
        style={{
          display: "flex",
          gap: 8,
          marginTop: 8,
          justifyContent: "flex-end",
        }}
      >
        <button
          onClick={onCancel}
          style={{
            padding: "4px 14px",
            borderRadius: 6,
            border: secondaryBorder,
            background: secondaryFill,
            color: "var(--text-muted)",
            fontSize: isMobile ? 14 : 12,
            fontFamily: "var(--font-ui)",
            cursor: "pointer",
          }}
        >
          {t("common.cancel")}
        </button>
        <button
          onClick={() => text.trim() && onSubmit?.(entryId, text.trim())}
          disabled={!text.trim()}
          style={{
            padding: "4px 14px",
            borderRadius: 6,
            border: "none",
            background: "var(--accent-text)",
            color: "var(--bg-base)",
            fontSize: isMobile ? 14 : 12,
            fontFamily: "var(--font-ui)",
            cursor: "pointer",
            fontWeight: 600,
          }}
        >
          {t("common.send")}
        </button>
      </div>
    </div>
  );
}

// A multi-line entry is command output (/help, /context) and renders as
// Markdown; a `notice` keeps the one-line style and its line breaks.
// One-line background-task lifecycle breadcrumb (metadata.taskEvent on a
// system entry). Same unobtrusive centered style as single-line SystemMessage,
// plus a CSS status dot - a plain <span>, deliberately not a Unicode glyph
// (iOS Safari emoji-renders glyphs like ▶/●, overriding CSS color).
// A background agent's settle carries its final report: the line is then a
// toggle that opens the report below it, so the report is not shown as the
// agent's own message.
export function TaskBreadcrumb({
  content,
  phase,
  report,
  tasks,
  onOpenTask,
  isMobile,
}: {
  content: string;
  phase?: string;
  report: string;
  tasks?: TaskMap;
  onOpenTask?: (id: string) => void;
  isMobile?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const dotColor =
    phase === "failed"
      ? "var(--red)"
      : phase === "completed"
        ? "var(--green)"
        : "var(--text-ghost)"; // started / stopped / unknown
  const line = (
    <>
      <span
        style={{
          display: "inline-block",
          width: 6,
          height: 6,
          borderRadius: "50%",
          background: dotColor,
          marginRight: 6,
          verticalAlign: "middle",
        }}
      />
      {content}
    </>
  );
  const lineStyle = {
    color: "var(--text-ghost)",
    fontSize: isMobile ? 13 : 11,
    fontStyle: "italic",
  } as const;
  if (!report)
    return (
      <div
        style={{
          margin: "8px 0",
          padding: "6px 0",
          textAlign: "center",
          ...lineStyle,
        }}
      >
        {line}
      </div>
    );
  return (
    <div style={{ margin: "8px 0", padding: "6px 0", textAlign: "center" }}>
      <button
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        style={{
          border: "none",
          background: "transparent",
          padding: 0,
          cursor: "pointer",
          fontFamily: "inherit",
          ...lineStyle,
        }}
      >
        {line} <StatusShape kind="triangle" rotate={open ? 90 : 0} />
      </button>
      {open && (
        <div
          {...noTranslate()}
          style={{
            marginTop: 6,
            padding: "10px 14px",
            borderRadius: 10,
            border: "1px solid var(--border-light)",
            textAlign: "left",
            fontSize: isMobile ? 15 : undefined,
          }}
        >
          <Markdown content={report} tasks={tasks} onOpenTask={onOpenTask} />
        </div>
      )}
    </div>
  );
}
