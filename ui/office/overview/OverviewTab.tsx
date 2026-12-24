// The building tab (task 6edb6b07), left of the Lobby tab and pinned outside
// the scrolling room tabs (task aa44f532): opens and closes the office overview.
import type { RefObject } from "react";
import { useAppState, useDispatch } from "../../store.tsx";
import { useI18n } from "../../i18n.tsx";
import type { OverviewControls } from "./OfficeOverview.tsx";

export function OverviewTab({
  controlsRef,
}: {
  controlsRef?: RefObject<OverviewControls | null>;
}) {
  const { overviewOpen } = useAppState();
  const dispatch = useDispatch();
  const { t } = useI18n();
  const label = t("office.overview.label");
  return (
    <button
      type="button"
      data-overview-tab=""
      aria-label={label}
      aria-pressed={overviewOpen}
      title={label}
      onClick={(e) => {
        e.currentTarget.blur();
        // The camera flies back into the room under the overview, as Escape
        // does.
        if (overviewOpen && controlsRef?.current?.close()) return;
        dispatch({ type: "set_overview_open", open: !overviewOpen });
      }}
      style={{
        flexShrink: 0,
        padding: "4px 8px",
        borderRadius: 6,
        border: overviewOpen
          ? "1px solid var(--accent)"
          : "1px solid transparent",
        background: overviewOpen ? "var(--accent-bg)" : "transparent",
        color: overviewOpen ? "var(--accent-text)" : "var(--text-dim)",
        cursor: "pointer",
        display: "inline-flex",
        alignItems: "center",
        outline: "none",
      }}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {/* A building seen from above at an angle: a diamond of four rooms
            on a plate. */}
        <path d="M8 1.5 L14.5 5 L8 8.5 L1.5 5 Z" />
        <path d="M4.75 3.25 L11.25 6.75 M11.25 3.25 L4.75 6.75" />
        <path d="M1.5 5 V9.5 L8 13 L14.5 9.5 V5" />
        <path d="M8 8.5 V13" />
      </svg>
    </button>
  );
}
