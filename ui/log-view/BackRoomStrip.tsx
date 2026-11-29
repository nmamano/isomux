// The strip under a back agent's log header (tasks 5b503e32, 4f70fda4): it
// says that the agent works in the back room, then a small button like the
// header's (task 20084087) goes to the front of its room. The button comes
// after the sentence and names its action (task 0e87911f). It points the
// way; the composer stays open.

import type { AgentInfo, RoomWire } from "../../shared/types.ts";
import { isBackSeat } from "../../shared/desks.ts";
import { useI18n } from "../i18n.tsx";
import { noTranslate } from "../no-translate.ts";
import { Data } from "../components/Data.tsx";
import { DoorIcon } from "../components/NavIcons.tsx";

export function BackRoomStrip({
  agent,
  rooms,
  onGoFront,
}: {
  agent: AgentInfo;
  rooms: RoomWire[];
  // Undefined where the chat renders without the office: the sentence then
  // shows alone, with no dead button.
  onGoFront: (() => void) | undefined;
}) {
  const { t, rich } = useI18n();
  if (!isBackSeat(agent.desk)) return null;
  const room = rooms.find((r) => r.id === agent.roomId)?.name ?? "";
  return (
    <div
      data-back-room-strip
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 8,
        padding: "7px 16px",
        fontSize: 12,
        color: "var(--text-secondary)",
        background: "var(--bg-tag)",
        borderBottom: "1px solid var(--border-subtle)",
        flexShrink: 0,
      }}
    >
      <span {...noTranslate()}>
        {rich("logView.backRoomStrip", { room: <Data>{room}</Data> })}
      </span>
      {onGoFront && (
        <button
          type="button"
          className="back-room-front-link"
          onClick={onGoFront}
        >
          {DoorIcon}
          {t("logView.backRoomGoFront")}
        </button>
      )}
    </div>
  );
}
