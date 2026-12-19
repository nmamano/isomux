// The messages the office overview draws (task 6edb6b07): store flights
// between agents in two different drawn rooms. A back-seat agent flies from
// its room (the room is drawn, the seat is not).
import type { AgentInfo } from "../../../shared/types.ts";
import type { MessageFlight } from "../../store.tsx";

export interface OverviewFlight {
  key: string | number;
  /** Room ids (the Lobby's id for the receptionist). */
  from: string;
  to: string;
}

export function crossRoomFlights(
  flights: readonly MessageFlight[],
  agents: readonly AgentInfo[],
  drawnRoomIds: ReadonlySet<string>,
): OverviewFlight[] {
  const roomOf = new Map(agents.map((a) => [a.id, a.roomId]));
  return flights.flatMap((f) => {
    const from = roomOf.get(f.from);
    const to = roomOf.get(f.to);
    return from &&
      to &&
      from !== to &&
      drawnRoomIds.has(from) &&
      drawnRoomIds.has(to)
      ? [{ key: f.id, from, to }]
      : [];
  });
}
