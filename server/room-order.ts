// The one order in which the server lists rooms for a member: the lobby first,
// then the rooms of the member's own order, then the rest in office order. No
// member: the lobby, then office order.

import { applyRoomOrder } from "../shared/room-order.ts";
import type { UserRecord } from "../shared/types.ts";

export function roomsForMember<R extends { id: string; type?: string }>(
  rooms: readonly R[],
  user: Pick<UserRecord, "order"> | undefined,
): R[] {
  return [
    ...rooms.filter((room) => room.type === "lobby"),
    ...applyRoomOrder(
      rooms.filter((room) => room.type !== "lobby"),
      user?.order ?? [],
    ),
  ];
}
