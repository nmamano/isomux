// A paged ask's alarm on its card (task 74e8fc07): a bell and the state, and
// Ack while it rings: beside the state, or in the button row of an ask with no
// agent. The ack stops the alerts on every member's Discord and devices; the
// ask stays open for a reply.

import type { CSSProperties, ReactNode } from "react";
import type { AskPageWire } from "../../shared/types.ts";
import { useI18n } from "../i18n.tsx";
import { Data } from "../components/Data.tsx";

// An SVG, not a glyph: Safari draws a bell glyph through the emoji font.
function Bell({ size }: { size: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden="true"
      style={{ flexShrink: 0 }}
    >
      <path
        d="M8 1.5a4 4 0 0 0-4 4v2.7L2.6 11h10.8L12 8.2V5.5a4 4 0 0 0-4-4Z M6.3 12.5a1.8 1.8 0 0 0 3.4 0"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function AskAckButton({
  acking,
  onAck,
  style,
}: {
  acking: boolean;
  onAck: () => void;
  style: CSSProperties;
}) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      data-ask-ack=""
      title={t("asks.page.ackTitle")}
      disabled={acking}
      onClick={onAck}
      style={style}
    >
      {t("asks.page.ack")}
    </button>
  );
}

export function AskPageLine({
  page,
  isMobile,
  fontSize,
  children,
}: {
  page: AskPageWire;
  isMobile: boolean;
  fontSize: number;
  /** Beside the state. */
  children?: ReactNode;
}) {
  const { t, rich } = useI18n();
  const ringing = page.state === "ringing";
  const label = ringing
    ? t("asks.page.ringing")
    : page.ackedBy
      ? rich("asks.page.ackedBy", { name: <Data>{page.ackedBy}</Data> })
      : t("asks.page.acked");
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 10,
        marginTop: 7,
      }}
    >
      <span
        data-ask-page={page.state}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          minWidth: 0,
          color: ringing ? "var(--red-text)" : "var(--text-ghost)",
          fontSize,
          fontWeight: ringing ? 600 : 400,
        }}
      >
        <Bell size={isMobile ? 15 : 14} />
        {label}
      </span>
      {children}
    </div>
  );
}
