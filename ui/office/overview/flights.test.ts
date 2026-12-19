// The messages the office overview draws (task 6edb6b07, agreed at the
// design): a store flight between agents in two different drawn rooms arcs
// between those rooms. A back-seat agent's flight starts or ends at its
// room's cell (the room is drawn, the seat is not); a flight inside one room,
// or with an end in no drawn room, is not drawn.

import { expect, it } from "bun:test";
import { crossRoomFlights } from "./flights.ts";
import { BACK_SEAT_BASE } from "../../../shared/desks.ts";
import { LOBBY_ROOM_ID, type AgentInfo } from "../../../shared/types.ts";

const agent = (id: string, roomId: string, desk: number) =>
  ({ id, roomId, desk, name: id, state: "idle" }) as unknown as AgentInfo;

const agents = [
  agent("a1", "r1", 0),
  agent("a2", "r2", 1),
  agent("a3", "r1", 2),
  agent("back", "r2", BACK_SEAT_BASE),
  agent("desk", LOBBY_ROOM_ID, 0),
  agent("hidden", "r9", 0),
];
const drawn = new Set([LOBBY_ROOM_ID, "r1", "r2"]);

it("keeps the flights between two drawn rooms, as room pairs keyed by the flight", () => {
  const flights = [
    { id: 1, from: "a1", to: "a2" },
    // One room: the room view draws it, the overview does not.
    { id: 2, from: "a1", to: "a3" },
    // A back seat: from its room.
    { id: 3, from: "back", to: "a1" },
    // The receptionist: from the Lobby.
    { id: 4, from: "desk", to: "a2" },
    // An end in a room the overview does not draw.
    { id: 5, from: "a1", to: "hidden" },
    // An agent the store no longer has.
    { id: 6, from: "gone", to: "a1" },
    { id: 7, from: "a2", to: "a1" },
  ];
  expect(crossRoomFlights(flights, agents, drawn)).toEqual([
    { key: 1, from: "r1", to: "r2" },
    { key: 3, from: "r2", to: "r1" },
    { key: 4, from: LOBBY_ROOM_ID, to: "r2" },
    { key: 7, from: "r2", to: "r1" },
  ]);
});
