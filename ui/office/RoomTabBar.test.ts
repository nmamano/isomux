import { describe, it, expect } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { initialState, StateCtx, type AppState } from "../store.tsx";
import { EMPTY_ROOM_CHAT } from "../room-chats-reducer.ts";
import { RoomTabBar } from "./RoomTabBar.tsx";

describe("RoomTabBar: the Lobby tab", () => {
  const html = (overrides: Partial<AppState>) =>
    renderToStaticMarkup(
      createElement(
        StateCtx.Provider,
        {
          value: {
            ...initialState,
            rooms: [
              {
                id: "r1",
                name: "Alpha",
                prompt: null,
                canCloseWhenEmpty: true,
              },
            ],
            currentRoomId: "r1",
            ...overrides,
          },
        },
        createElement(RoomTabBar),
      ),
    );

  // The tabs' dots (task 5b055cf3): a room chat with unread posts lights its
  // room's tab, and the Lobby tab for the lobby's chat, never on the tab in
  // view. The colour rule is room-activity.test.ts.
  const beta = {
    id: "r2",
    name: "Beta",
    prompt: null,
    canCloseWhenEmpty: true,
  };
  const chats = (unread: Record<string, number>) => ({
    roomChats: Object.fromEntries(
      Object.entries(unread).map(([id, n]) => [
        id,
        { ...EMPTY_ROOM_CHAT, unread: n },
      ]),
    ),
  });
  // The room ids whose tab button holds a dot.
  const dotted = (markup: string) =>
    markup
      .split('data-room-tab-button="')
      .slice(1)
      .filter((part) => {
        const end = part.indexOf("data-room-tab-button");
        return (end === -1 ? part : part.slice(0, end)).includes(
          "data-room-tab-dot",
        );
      })
      .map((part) => part.slice(0, part.indexOf('"')));

  it("is first and takes the active style from the rooms", () => {
    const quiet = html({});
    expect(quiet.indexOf("Lobby")).toBeLessThan(quiet.indexOf("Alpha"));
    expect(quiet).toContain("data-active-room-tab");
    const open = html({ lobbyOpen: true });
    expect(open.indexOf("Lobby")).toBeLessThan(open.indexOf("Alpha"));
    expect(open).not.toContain("data-active-room-tab");
  });

  it("lights the tab of a room chat with unread posts, never the one in view", () => {
    const rooms = [
      { id: "r1", name: "Alpha", prompt: null, canCloseWhenEmpty: true },
      beta,
    ];
    const quiet = html({ rooms, ...chats({ lobby: 0, r1: 0, r2: 0 }) });
    expect({
      lobby: quiet.includes("data-lobby-tab-dot"),
      rooms: dotted(quiet),
    }).toEqual({ lobby: false, rooms: [] });
    // Alpha is in view.
    const unread = html({ rooms, ...chats({ lobby: 7, r1: 4, r2: 2 }) });
    expect({
      lobby: unread.includes("data-lobby-tab-dot"),
      rooms: dotted(unread),
    }).toEqual({ lobby: true, rooms: ["r2"] });
    // The lobby is in view: its tab has no dot, and Alpha's has.
    const inLobby = html({
      rooms,
      lobbyOpen: true,
      ...chats({ lobby: 7, r1: 4, r2: 0 }),
    });
    expect({
      lobby: inLobby.includes("data-lobby-tab-dot"),
      rooms: dotted(inLobby),
    }).toEqual({ lobby: false, rooms: ["r1"] });
    // The dot shows the chat's colour.
    expect(unread).toContain('data-room-tab-dot="var(--accent)"');
  });
});
