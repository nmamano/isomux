// The office overview in the store (task 6edb6b07, agreed with the worker at
// the design): client state, like lobbyOpen. Every door into a room or the
// Lobby closes it, also one that changes nothing else (the tab of the room or
// the Lobby the overview opened from). Next to "reducer: the Lobby tab" in
// ui/store.test.ts, which is at its line cap.

import { describe, expect, it } from "bun:test";
import { initialState, reducer, type AppState } from "./store.tsx";

const fullState = (rooms: { id: string; name: string }[]) =>
  ({
    type: "full_state",
    agents: [],
    recentCwds: [],
    office: { prompt: null, name: "The Demo" },
    rooms: rooms.map((r) => ({ ...r, prompt: null })),
    killedAgents: [],
    interactions: [],
  }) as unknown as Parameters<typeof reducer>[1];

describe("the office overview", () => {
  const withRoom = reducer(
    initialState,
    fullState([
      { id: "r1", name: "A" },
      { id: "r2", name: "B" },
    ]),
  );
  const inR1 = reducer(withRoom, { type: "set_current_room", roomId: "r1" });
  const onLobby = reducer(inR1, { type: "set_lobby_open", open: true });
  const opened = (s: AppState) =>
    reducer(s, { type: "set_overview_open", open: true });

  it("opens and closes, and a full_state (a reconnect) keeps it open", () => {
    const open = opened(inR1);
    expect(open.overviewOpen).toBe(true);
    expect(open.currentRoomId).toBe("r1");
    expect(
      reducer(open, { type: "set_overview_open", open: false }).overviewOpen,
    ).toBe(false);
    const again = reducer(
      open,
      fullState([
        { id: "r1", name: "A" },
        { id: "r2", name: "B" },
      ]),
    );
    expect(again.overviewOpen).toBe(true);
  });

  it("closes on every room and Lobby switch, also one to where it already stands", () => {
    const cases: [string, AppState, Parameters<typeof reducer>[1]][] = [
      ["another room", inR1, { type: "set_current_room", roomId: "r2" }],
      ["the same room", inR1, { type: "set_current_room", roomId: "r1" }],
      ["the Lobby", inR1, { type: "set_lobby_open", open: true }],
      [
        "the Lobby, already open",
        onLobby,
        { type: "set_lobby_open", open: true },
      ],
      ["out of the Lobby", onLobby, { type: "set_lobby_open", open: false }],
      [
        "a room, the Lobby closed",
        inR1,
        { type: "set_lobby_open", open: false },
      ],
    ];
    const seen = cases.map(([what, from, action]) => {
      const before = opened(from);
      expect({ what, before: before.overviewOpen }).toEqual({
        what,
        before: true,
      });
      return [what, reducer(before, action).overviewOpen];
    });
    expect(seen).toEqual(cases.map(([what]) => [what, false]));
  });
});
