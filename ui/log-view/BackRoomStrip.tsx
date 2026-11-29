// The strip under a back agent's log header (tasks 5b503e32, 4f70fda4): it
// says that the agent works in the back room, with a link to the front of
// its room. It points the way; the composer stays open. The link is a small
// button like the header's (task 20084087), not a web link.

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
  // Undefined where the chat renders without the office: the word then
  // reads as plain text, not a dead link.
  onGoFront: (() => void) | undefined;
}) {
  const { rich } = useI18n();
  if (!isBackSeat(agent.desk)) return null;
  const room = rooms.find((r) => r.id === agent.roomId)?.name ?? "";
  return (
    <div
      data-back-room-strip
      style={{
        padding: "7px 16px",
        fontSize: 12,
        color: "var(--text-secondary)",
        background: "var(--bg-tag)",
        borderBottom: "1px solid var(--border-subtle)",
        flexShrink: 0,
      }}
    >
      <span {...noTranslate()}>
        {rich("logView.backRoomStrip", {
          room: <Data>{room}</Data>,
          front: (chunk) =>
            onGoFront ? (
              <button
                type="button"
                className="back-room-front-link"
                onClick={onGoFront}
              >
                {DoorIcon}
                {chunk}
              </button>
            ) : (
              <strong>{chunk}</strong>
            ),
        })}
      </span>
    </div>
  );
}
