// The previous conversation (task cf2a3311, GitHub #112): a link at the top
// of the agent's conversation opens the session before it in the same pane,
// read only. The agent does not see it. The read lives in the store
// (sessionReads), so App's Escape and Back can close it too.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { sessionResumeLabel } from "../../shared/session-label.ts";
import { formatDateTime } from "../../shared/i18n/time.ts";
import type { SessionInfo } from "../../shared/types.ts";
import { useI18n } from "../i18n.tsx";
import { dialogSaveBtn } from "../components/dialog-styles.ts";
import { send } from "../ws.ts";
import { newLogRequestId } from "../agent-log.ts";
import { noteLoadAsked, useLoadWatch } from "../load-watch.ts";
import {
  useAppState,
  useDispatch,
  type Action,
  type SessionRead,
} from "../store.tsx";
import { ChatTranscript, useChatTranscript } from "./ChatTranscript.tsx";
import {
  PreviousConversationContext,
  PreviousConversationLink,
} from "./previous-conversation-link.tsx";
import type { TaskMap } from "./task-links.tsx";
import type { ChatFollow } from "./use-chat-follow.ts";

export { PreviousConversationContext };

/** The session the link opens: sessions in lastModified order, newest first
 *  (the session menu's), without the agent's current one. shownSessionId
 *  null (the agent's conversation) gives the first; a past session gives the
 *  one after it; a session not in the list gives null. */
export function previousSession(
  sessions: readonly SessionInfo[],
  currentSessionId: string | null,
  shownSessionId: string | null,
): SessionInfo | null {
  const past = sessions
    .filter((s) => s.sessionId !== currentSessionId)
    .sort((a, b) => b.lastModified - a.lastModified);
  if (shownSessionId === null) return past[0] ?? null;
  const at = past.findIndex((s) => s.sessionId === shownSessionId);
  if (at === -1) return null;
  return past[at + 1] ?? null;
}

// The socket each read was sent on, by request id: a read still loading is
// sent again on a new socket.
const sentOn = new Map<string, number>();
let lastSocketGen = 0;

/** Open a read of the agent's past session: open_log with sessionId. */
export function openSessionRead(
  dispatch: (action: Action) => void,
  agentId: string,
  sessionId: string,
): string {
  const requestId = newLogRequestId();
  sentOn.set(requestId, lastSocketGen);
  dispatch({ type: "session_read_sent", agentId, sessionId, requestId });
  noteLoadAsked();
  send({ type: "open_log", agentId, requestId, sessionId });
  return requestId;
}

/** Close the agent's read; a read still loading is cancelled (close_log with
 *  sessionId). */
export function closeSessionRead(
  dispatch: (action: Action) => void,
  agentId: string,
  read: SessionRead | undefined,
): void {
  if (!read) return;
  sentOn.delete(read.requestId);
  if (read.state === "loading")
    send({
      type: "close_log",
      agentId,
      requestId: read.requestId,
      sessionId: read.sessionId,
    });
  dispatch({ type: "session_read_closed", agentId });
}

/** App's hold on the reads: one lasts while its agent has the focus, also
 *  under a page over the chat, and closes when the focus leaves the agent.
 *  Returns the close of an agent's read, whose identity does not change with
 *  the reads: a loading read changes them at each frame. */
export function useCloseSessionRead(
  focusedAgentId: string | null,
): (agentId: string) => void {
  const { sessionReads } = useAppState();
  const dispatch = useDispatch();
  const readsRef = useRef(sessionReads);
  useEffect(() => {
    readsRef.current = sessionReads;
  });
  const close = useCallback(
    (agentId: string) =>
      closeSessionRead(dispatch, agentId, readsRef.current.get(agentId)),
    [dispatch],
  );
  useEffect(() => {
    if (focusedAgentId === null) return;
    return () => close(focusedAgentId);
  }, [focusedAgentId, close]);
  return close;
}

/** Send the agent's read again after a reconnect, while it still loads, and
 *  watch it (ui/load-watch.ts). */
export function useSessionReadResend(agentId: string): void {
  const { sessionReads, logSocketGen, logsOnOpen } = useAppState();
  const dispatch = useDispatch();
  const read = sessionReads.get(agentId);
  useLoadWatch(read?.requestId, read?.state);
  useEffect(() => {
    lastSocketGen = logSocketGen;
  });
  useEffect(() => {
    lastSocketGen = logSocketGen;
    // A read that ended needs no resend.
    if (read && read.state !== "loading") sentOn.delete(read.requestId);
    if (!logsOnOpen || read?.state !== "loading") return;
    const gen = sentOn.get(read.requestId);
    if (gen === undefined || gen === logSocketGen) return;
    sentOn.delete(read.requestId);
    openSessionRead(dispatch, agentId, read.sessionId);
  }, [agentId, read, logSocketGen, logsOnOpen, dispatch]);
}

/** In place of the composer while a past session is open for reading:
 *  nothing is typed or sent, and its button is the way back to the
 *  current conversation. */
export function SessionReadComposer({
  onBack,
  isMobile,
}: {
  onBack: () => void;
  isMobile: boolean;
}) {
  const { t } = useI18n();
  return (
    <div
      data-session-read-composer=""
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 8,
        minHeight: 36,
        padding: "6px 10px",
        borderRadius: 6,
        border: "1px solid var(--border)",
        background: "var(--bg-hover)",
        color: "var(--text-muted)",
        fontSize: isMobile ? 13 : 12,
      }}
    >
      <button
        type="button"
        data-session-read-composer-back=""
        onClick={onBack}
        style={{ ...dialogSaveBtn, fontSize: isMobile ? 13 : 12 }}
      >
        {t("logView.sessionReadBack")}
      </button>
      <span style={{ flex: 1, minWidth: 160 }}>
        {t("logView.sessionReadComposer")}
      </span>
    </div>
  );
}

/** The read view's layer: over the pinned line and the floating portrait too.
 *  The jump-to-bottom button goes one above it. */
export const SESSION_READ_LAYER = 11;

/** The read view of a past session: over the live chat in the same pane,
 *  which stays laid out under it. A banner with its title and date, the
 *  link to the session before it, then the session's entries with no
 *  control that acts on the agent's conversation (no edit, retry or
 *  abort). Task and ask ids are chips that open their page, as in the live
 *  chat. */
export function SessionReadView({
  read,
  follow,
  session,
  before,
  onOpen,
  tasks,
  onOpenTask,
  isMobile,
}: {
  read: SessionRead;
  follow: ChatFollow;
  // The session read, from the sessions list; null while the list is not in.
  session: SessionInfo | null;
  // The session before it; null for the oldest.
  before: SessionInfo | null;
  onOpen: (sessionId: string) => void;
  tasks: TaskMap;
  onOpenTask?: (id: string) => void;
  isMobile: boolean;
}) {
  const { t, language } = useI18n();
  const untitled = t("common.untitledConversation");
  const entries = read.entries;
  const view = useChatTranscript(entries, false);
  const { attach, onScroll, toBottom } = follow;
  const hasCarried = entries.some(
    (e) => e.kind === "system" && e.metadata?.carriedReply === true,
  );
  const link = useMemo(
    () =>
      before
        ? {
            title: sessionResumeLabel(before, untitled),
            open: () => onOpen(before.sessionId),
          }
        : null,
    [before, untitled, onOpen],
  );
  // Opens at the end of the conversation, as a chat does. Before the paint: the
  // read before it can have left the jump-to-bottom button on.
  const done = read.state === "complete";
  useLayoutEffect(() => {
    toBottom();
  }, [done, read.requestId, toBottom]);
  const title = session ? sessionResumeLabel(session, untitled) : untitled;
  return (
    <div
      data-session-read={read.sessionId}
      ref={attach}
      onScroll={onScroll}
      style={{
        position: "absolute",
        inset: 0,
        zIndex: SESSION_READ_LAYER,
        overflowY: "auto",
        overflowX: "hidden",
        padding: isMobile ? "0 12px 12px" : "0 24px 16px",
        background: "var(--bg-base)",
        color: "var(--text-secondary)",
      }}
    >
      <div
        style={{
          position: "sticky",
          top: 0,
          // Over the cards that scroll under it, as the live pinned bar.
          zIndex: 5,
          margin: isMobile ? "0 -12px 12px" : "0 -24px 14px",
          padding: isMobile ? "8px 12px" : "8px 24px",
          borderBottom: "1px solid var(--border-strong)",
          // Opaque, since the entries scroll under it.
          background:
            "linear-gradient(var(--bg-surface), var(--bg-surface)), var(--bg-base)",
          fontSize: isMobile ? 13 : 12,
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 8,
        }}
      >
        <span style={{ flex: 1, minWidth: 160 }}>
          {t("logView.sessionReadBanner", {
            title,
            when: session
              ? formatDateTime(language, session.lastModified, "dateTime")
              : "",
          })}
        </span>
      </div>
      {link && !hasCarried && done && (
        <PreviousConversationLink
          title={link.title}
          onOpen={link.open}
          isMobile={isMobile}
        />
      )}
      {read.state === "loading" && (
        <div style={{ color: "var(--text-ghost)", textAlign: "center" }}>
          {t("common.loading")}
        </div>
      )}
      {read.state === "refused" && (
        <div style={{ color: "var(--text-ghost)", textAlign: "center" }}>
          {t("logView.sessionReadFailed")}
        </div>
      )}
      <PreviousConversationContext.Provider value={link}>
        <ChatTranscript
          logs={entries}
          view={view}
          isMobile={isMobile}
          entryProps={() => ({ tasks, onOpenTask })}
        />
      </PreviousConversationContext.Provider>
    </div>
  );
}
