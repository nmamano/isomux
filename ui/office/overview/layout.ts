// The office overview's building plan (task 6edb6b07): which cell of the
// grid each room takes. Pure and DOM-free.
import type { RoomWire } from "../../../shared/types.ts";

export type Cell = [number, number];

export interface BuildingPlan {
  /** The Lobby's cell: the top of the building. */
  lobby: Cell;
  /** One cell per room, in the order of the rooms given. */
  cells: Cell[];
  /** The cells the floor plate lies under: the taken ones. */
  plate: Cell[];
}

/** The Lobby, then the rooms, as a snake from the top of the screen: rows of
 *  a near-square grid, each row the other way round from the one before.
 *  Cell (i, j): i runs down-right on screen, j down-left; a row is one j. */
export function placeBuilding(roomCount: number): BuildingPlan {
  const n = roomCount + 1;
  const cols = Math.ceil(Math.sqrt(n));
  const plate: Cell[] = [];
  for (let p = 0; p < n; p++) {
    const row = Math.floor(p / cols);
    const c = p % cols;
    plate.push([row % 2 === 0 ? c : cols - 1 - c, row]);
  }
  return { lobby: plate[0], cells: plate.slice(1), plate };
}

/** The rooms the overview draws, in order: the room tabs, then the tucked
 *  rooms that are not tabs, in the member's order. */
export function overviewRoomOrder(list: {
  tabs: readonly RoomWire[];
  rooms: readonly RoomWire[];
}): RoomWire[] {
  const inTabs = new Set(list.tabs.map((r) => r.id));
  return [...list.tabs, ...list.rooms.filter((r) => !inTabs.has(r.id))];
}
