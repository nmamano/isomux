// The corner of a chat bubble: its time, its buttons and the row they sit in.
import { useCallback } from "react";
import type { ReactNode } from "react";
import type { LogEntry, SubagentOrigin } from "../../shared/types.ts";
import { CopyButton } from "../components/CopyButton.tsx";
import { useI18n } from "../i18n.tsx";
import type { DetachedSubagentStep } from "./tool-call-groups.ts";
import { formatDateTime } from "../../shared/i18n/time.ts";
import { hasCopyableEntry, serializeEntries } from "./chat-copy.ts";
import { SubagentPill } from "./SubagentPill.tsx";

function EntryTimestamp({ timestamp }: { timestamp: number }) {
  const { language } = useI18n();
  return (
    <time
      dateTime={new Date(timestamp).toISOString()}
      title={new Date(timestamp).toISOString()}
      data-message-timestamp=""
      style={{
        color: "var(--text-ghost)",
        fontSize: 10,
        fontWeight: 400,
        letterSpacing: "normal",
        textTransform: "none",
        whiteSpace: "nowrap",
      }}
    >
      {formatDateTime(language, timestamp, "dateTime")}
    </time>
  );
}

/**
 * The date and that bubble's action buttons, as one cluster in the bubble's
 * top right corner. Every bubble kind in the agent chat uses it, so the date
 * reads the same way everywhere (Nil, 2026-09-12).
 *
 * It FLOATS rather than sitting in an absolutely positioned corner: the text
 * wraps around it, so the date costs no line of its own and no line below it
 * runs underneath the date or the buttons. The buttons keep their own flex
 * row inside the cluster, so the gap that separates the date from the buttons
 * never reaches the gap between the buttons themselves. The bubble around it
 * needs `display: flow-root`, which makes the bubble contain the float.
 * Markdown blocks that scroll (code, tables, diagrams, display math) clear
 * the float in ui/styles.ts, so the date never narrows them. Its class
 * paints it above the Markdown box, which is a stacking context so that
 * reply content cannot leave it (task 1b92a224).
 */
export function BubbleCorner({
  timestamp,
  children,
}: {
  timestamp?: number;
  children: ReactNode;
}) {
  return (
    <div
      className="bubble-corner"
      style={{
        float: "right",
        display: "flex",
        alignItems: "center",
        gap: TIMESTAMP_GAP,
        marginLeft: TIMESTAMP_GAP,
      }}
    >
      {timestamp !== undefined && <EntryTimestamp timestamp={timestamp} />}
      <div style={{ display: "flex", gap: BUTTON_GAP }}>{children}</div>
    </div>
  );
}

// The gap between the date and the first button. The gap BETWEEN the buttons
// is a separate number and stays what it has always been.
const TIMESTAMP_GAP = 8;
export const BUTTON_GAP = 4;

/**
 * The header row of a tool card whose step is detached: the jump pill is a
 * button of its own, so it sits beside the card's toggle button, never
 * inside it - on a phone on its own line above it, where the job's name has
 * room. Other cards render the toggle alone.
 */
export function DetachedPillRow({
  subagent,
  detached,
  isMobile,
  children,
}: {
  subagent?: SubagentOrigin;
  detached?: DetachedSubagentStep;
  isMobile?: boolean;
  children: ReactNode;
}) {
  if (!subagent || !detached) return <>{children}</>;
  return (
    <div
      style={{
        display: "flex",
        gap: isMobile ? 2 : 6,
        ...(isMobile
          ? { flexDirection: "column" as const, alignItems: "flex-start" }
          : { alignItems: "center" }),
      }}
    >
      <SubagentPill
        origin={subagent}
        isMobile={isMobile}
        detached={detached}
        ownLine={isMobile}
      />
      {children}
    </div>
  );
}

export function TurnCopyButton({ turnEntries }: { turnEntries?: LogEntry[] }) {
  const i18n = useI18n();
  const getText = useCallback(
    () => (turnEntries ? serializeEntries(i18n, turnEntries) : ""),
    [i18n, turnEntries],
  );
  // A turn of only no-update replies has nothing to copy.
  if (!turnEntries || !hasCopyableEntry(turnEntries)) return null;
  return (
    // Centred, so a one-row card holds it.
    <div
      style={{
        position: "absolute",
        top: "50%",
        right: 8,
        transform: "translateY(-50%)",
      }}
    >
      <CopyButton getText={getText} />
    </div>
  );
}
