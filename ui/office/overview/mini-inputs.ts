// What one small room of the office overview draws from the app state
// (task 6edb6b07). One selector feeds both the small room's state override
// and its memo compare, so an input the scene reads but the compare misses
// shows here.
import { isBackSeat } from "../../../shared/desks.ts";
import { inDefaultTaskList } from "../../../shared/task-board.ts";
import {
  LOBBY_ROOM_ID,
  ordinaryRooms,
  type AgentInfo,
  type RoomWire,
} from "../../../shared/types.ts";
import type { AppState } from "../../store.tsx";

export interface MiniRoomInputs {
  /** The room, or null for the Lobby. */
  room: RoomWire | null;
  /** The agents the scene draws: a room's front-desk agents. The Lobby's
   *  are its receptionist and every room's front-desk agents, which pick
   *  the Lobby's star. */
  agents: readonly AgentInfo[];
  /** The member ghosts standing in it. */
  presences: AppState["presences"];
  /** Per agent of `agents`, whether it needs attention. */
  attention: readonly boolean[];
  /** Per agent of `agents`, when its state last changed. */
  stateChangedAt: readonly (number | undefined)[];
  /** Per agent of `agents`, since when it works. */
  workingSince: readonly (number | undefined)[];
  /** The Lobby's room names and office name; empty and null for a room. */
  rooms: readonly RoomWire[];
  office: AppState["office"] | null;
  /** The task board's count on a room's wall (office-wide); null for the
   *  Lobby, which has no board. */
  taskCount: number | null;
}

export function miniRoomInputs(
  state: AppState,
  roomId: string,
): MiniRoomInputs {
  const lobby = roomId === LOBBY_ROOM_ID;
  const agents = state.agents.filter((a) =>
    lobby
      ? a.roomId === LOBBY_ROOM_ID || !isBackSeat(a.desk)
      : a.roomId === roomId && !isBackSeat(a.desk),
  );
  return {
    room: lobby ? null : (state.rooms.find((r) => r.id === roomId) ?? null),
    agents,
    presences: state.presences.filter((p) => p.currentRoomId === roomId),
    attention: agents.map((a) => state.needsAttention.has(a.id)),
    stateChangedAt: agents.map((a) => state.stateChangedAt.get(a.id)),
    workingSince: agents.map((a) => state.workingSince.get(a.id)),
    rooms: lobby ? ordinaryRooms(state.rooms) : [],
    office: lobby ? state.office : null,
    taskCount: lobby ? null : state.tasks.filter(inDefaultTaskList).length,
  };
}

function sameList(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((x, n) => x === b[n]);
}

/** True when two inputs draw the same scene: element-wise by reference. */
export function sameMiniInputs(a: MiniRoomInputs, b: MiniRoomInputs): boolean {
  return (
    a.room === b.room &&
    a.office === b.office &&
    a.taskCount === b.taskCount &&
    sameList(a.agents, b.agents) &&
    sameList(a.presences, b.presences) &&
    sameList(a.attention, b.attention) &&
    sameList(a.stateChangedAt, b.stateChangedAt) &&
    sameList(a.workingSince, b.workingSince) &&
    sameList(a.rooms, b.rooms)
  );
}
