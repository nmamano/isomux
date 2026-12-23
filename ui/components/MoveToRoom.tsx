// The Move to room buttons of the Agent settings page (EditAgentDialog).

import type { AgentInfo } from "../../shared/types.ts";
import {
  roomSlotCount,
  isBackSeat,
  hasBackRoom,
  BACK_ROOM_SEATS,
} from "../../shared/desks.ts";
import { useI18n } from "../i18n.tsx";
import { useAppState } from "../store.tsx";
import { dialogLabel } from "./dialog-styles.ts";

// Each room offers its front and, outside the lobby, its back room (tasks
// f0af4677, e2fb9fa0). The agent's own room offers the area it is not in.
export function MoveToRoom({
  agent,
  moveTo,
}: {
  agent: AgentInfo;
  // No desk: the server picks one. Null: a back seat.
  moveTo: (targetRoomId: string, desk?: number | null) => void;
}) {
  const { t } = useI18n();
  const { agents, rooms } = useAppState();
  if (
    rooms.length <= 1 &&
    !hasBackRoom(rooms.find((r) => r.id === agent.roomId))
  )
    return null;
  return (
    <>
      <label style={{ ...dialogLabel, marginTop: 14 }}>
        {t("dialogs.agent.moveToRoom")}
      </label>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {rooms.map((target, i) => {
          const own = target.id === agent.roomId;
          const lobby = target.type === "lobby";
          const back = hasBackRoom(target);
          if (own && !back) return null;
          const inRoom = agents.filter(
            (candidate) => candidate.roomId === target.id,
          );
          const taken = new Set(inRoom.map((a) => a.desk));
          const freeDesk =
            Array.from({ length: roomSlotCount(target) }, (_, d) => d).find(
              (d) => !taken.has(d),
            ) ?? null;
          const backFull =
            inRoom.filter((a) => isBackSeat(a.desk)).length >= BACK_ROOM_SEATS;
          const inBack = isBackSeat(agent.desk);
          const frontOff = freeDesk === null || (own && !inBack);
          const backOff = backFull || (own && inBack);
          const roomName =
            target.name ?? t("common.roomFallback", { number: i + 1 });
          const backLabel = t("dialogs.agent.moveToBackOf", {
            room: roomName,
          });
          return (
            <div key={target.id} style={{ display: "inline-flex" }}>
              <button
                disabled={frontOff}
                // The lobby's one desk needs no number.
                onClick={() => moveTo(target.id, lobby ? undefined : freeDesk)}
                style={moveButtonStyle(frontOff, back ? "left" : "only")}
              >
                {roomName}
              </button>
              {back && (
                <button
                  disabled={backOff}
                  onClick={() => moveTo(target.id, null)}
                  aria-label={backLabel}
                  title={backLabel}
                  style={moveButtonStyle(backOff, "right")}
                >
                  {t("dialogs.agent.backRoom")}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}

const moveButtonStyle = (
  disabled: boolean,
  side: "only" | "left" | "right",
): React.CSSProperties => ({
  padding: "5px 12px",
  borderRadius:
    side === "only" ? 6 : side === "left" ? "6px 0 0 6px" : "0 6px 6px 0",
  border: "1px solid var(--border)",
  marginLeft: side === "right" ? -1 : 0,
  background: disabled ? "var(--bg-input)" : "var(--btn-surface)",
  color: disabled ? "var(--text-hint)" : "var(--text-dim)",
  fontSize: 12,
  cursor: "pointer",
  fontFamily: "var(--font-ui)",
});
