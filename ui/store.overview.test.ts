// The Lobby tab in the store, and the office overview (task 6edb6b07, agreed
// with the worker at the design). The overview is client state, like
// lobbyOpen. Every door into a room or the Lobby closes it, also one that
// changes nothing else (the tab of the room or the Lobby the overview opened
// from).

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

describe("reducer: the Lobby tab", () => {
  it("opens on a full_state with no visible room, and stays put otherwise", () => {
    const landed = reducer(initialState, fullState([]));
    expect(landed.lobbyOpen).toBe(true);
    const withRoom = reducer(
      initialState,
      fullState([{ id: "r1", name: "A" }]),
    );
    expect(withRoom.lobbyOpen).toBe(false);
    const reconnect = reducer(
      { ...withRoom, lobbyOpen: true },
      fullState([{ id: "r1", name: "A" }]),
    );
    expect(reconnect.lobbyOpen).toBe(true);
  });

  it("opens the lobby when the user's last visible room closes", () => {
    const withRoom = reducer(
      initialState,
      fullState([{ id: "r1", name: "A" }]),
    );
    const selected = reducer(withRoom, {
      type: "set_current_room",
      roomId: "r1",
    });
    expect(selected.lobbyOpen).toBe(false);
    const closed = reducer(selected, { type: "room_closed", roomId: "r1" });
    expect(closed.rooms).toEqual([]);
    expect(closed.currentRoomId).toBeNull();
    expect(closed.lobbyOpen).toBe(true);
  });

  it("selecting a room closes it; set_lobby_open is a no-op when unchanged", () => {
    const open = reducer(initialState, { type: "set_lobby_open", open: true });
    expect(open.lobbyOpen).toBe(true);
    expect(reducer(open, { type: "set_lobby_open", open: true })).toBe(open);
    const room = reducer(open, { type: "set_current_room", roomId: "r1" });
    expect(room.lobbyOpen).toBe(false);
    expect(room.currentRoomId).toBe("r1");
  });
});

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
