// The line at the top of the chat that shows the member message above the view.
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { AgentState, LogEntry } from "../../shared/types.ts";
import { getUsername } from "../device-settings.ts";
import { useI18n } from "../i18n.tsx";
import { useAppState } from "../store.tsx";
import {
  PINNED_BAR_HEIGHT,
  pinnedHumanMessageId,
  pinnedMessageSenderLabel,
  pinnedViewport,
} from "./pinned-message.ts";

export function usePinnedMessage(
  logs: LogEntry[],
  scrollRef: RefObject<HTMLElement | null>,
  agentState: AgentState,
) {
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
  }, [logs, scrollRef]);
  // Recompute after every render that could affect positions, on the next
  // frame so layout has settled (including auto-scroll's double-rAF).
  useEffect(() => {
    const id = requestAnimationFrame(() =>
      requestAnimationFrame(recomputePinned),
    );
    return () => cancelAnimationFrame(id);
  }, [recomputePinned, agentState]);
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

  return {
    pinnedMessage,
    recomputePinned,
    getUserMsgRefCb,
    scrollToPinnedMessage,
  };
}

// Pinned user message - overlays the top band of the messages
// when no user_message is visible below that band. Click scrolls the
// conversation back to that message. It takes no layout space: in
// the flow, showing it shrank the scroller, which could reveal the
// message and hide it again in a loop.
export function PinnedMessageBar({
  message,
  onClick,
  isMobile,
}: {
  message: LogEntry;
  onClick: () => void;
  isMobile: boolean;
}) {
  const i18n = useI18n();
  const { sessionContext } = useAppState();
  return (
    <div
      onClick={onClick}
      title={message.content}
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
            message.metadata,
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
        {message.content}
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
  );
}
