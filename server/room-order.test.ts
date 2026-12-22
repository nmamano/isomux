// The server's one member room order (task 609eb394): the lobby, then the
// member's own order, then the rest in office order. The office list can hold
// the lobby after other rooms (OfficeState.ensureLobby adds it at the end).
// The order rule itself is shared/room-order.test.ts.

import { expect, it } from "bun:test";
import { LOBBY_ROOM } from "../shared/types.ts";
import { roomsForMember } from "./room-order.ts";

const OFFICE = [{ id: "a" }, { id: "b" }, LOBBY_ROOM, { id: "c" }];
const order = (user: { order: string[] } | undefined) =>
  roomsForMember(OFFICE, user).map((room) => room.id);

it("puts the lobby first, then the member's order, then the rest in office order", () => {
  expect(order({ order: ["c", "gone", "a"] })).toEqual([
    LOBBY_ROOM.id,
    "c",
    "a",
    "b",
  ]);
  // A stored order that names the lobby does not move it.
  expect(order({ order: ["b", LOBBY_ROOM.id] })).toEqual([
    LOBBY_ROOM.id,
    "b",
    "a",
    "c",
  ]);
});

it("keeps the lobby first for a member with no order, and for no member", () => {
  const plain = [LOBBY_ROOM.id, "a", "b", "c"];
  expect(order({ order: [] })).toEqual(plain);
  expect(order(undefined)).toEqual(plain);
});
