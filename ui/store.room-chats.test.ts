// The store's room chats: the lobby's slice, the chats by room, and the pins.

import { describe, it, expect } from "bun:test";
import { reducer, initialState, type AppState } from "./store.tsx";
import { EMPTY_ROOM_CHAT } from "./room-chats-reducer.ts";
import type { MembersChatMessage } from "../shared/types.ts";
import { lobbyChat, LOBBY_ROOM_ID } from "./test-support/room-chats.ts";

describe("reducer: room chat slice (the lobby's)", () => {
  const msg = (id: string, userId = "u-other"): MembersChatMessage => ({
    id,
    kind: "user",
    userId,
    userName: userId,
    timestamp: 1,
    content: id,
    attachments: [],
  });
  const withMe: AppState = {
    ...initialState,
    // full_state's lobby summary landed: the lobby chat has an entry.
    roomChats: { [LOBBY_ROOM_ID]: EMPTY_ROOM_CHAT },
    sessionContext: {
      userId: "u-me",
      username: "Me",
      role: "member",
      currentSessionPrefix: "x",
      connectionId: "c",
    } as unknown as AppState["sessionContext"],
  };

  it("updates held messages only while normal arrivals still raise unread", () => {
    const first = reducer(withMe, {
      type: "room_chat_message",
      roomId: LOBBY_ROOM_ID,
      message: msg("held"),
    });
    const update = {
      ...msg("held"),
      thumbsUp: [
        { kind: "agent" as const, userId: "u-me", userName: "Worker" },
      ],
    };
    const replaced = reducer(first, {
      type: "room_chat_message",
      roomId: LOBBY_ROOM_ID,
      message: update,
      updateOnly: true,
    });
    expect(lobbyChat(replaced).messages).toEqual([update]);
    expect(lobbyChat(replaced).unread).toBe(1);
    const ignored = reducer(replaced, {
      type: "room_chat_message",
      roomId: LOBBY_ROOM_ID,
      message: msg("unheld"),
      updateOnly: true,
    });
    expect(lobbyChat(ignored).messages).toEqual([update]);
    expect(lobbyChat(ignored).unread).toBe(1);
    const arrived = reducer(ignored, {
      type: "room_chat_message",
      roomId: LOBBY_ROOM_ID,
      message: msg("new"),
    });
    expect(lobbyChat(arrived).messages).toEqual([update, msg("new")]);
    expect(lobbyChat(arrived).unread).toBe(2);
  });

  it("a fresh page replaces the slice but keeps a live message that arrived after it was built", () => {
    const live = reducer(withMe, {
      type: "room_chat_message",
      roomId: LOBBY_ROOM_ID,
      message: msg("202609-00000009"),
    });
    expect(lobbyChat(live).unread).toBe(1);
    const paged = reducer(live, {
      type: "room_chat_page",
      roomId: LOBBY_ROOM_ID,
      messages: [msg("202609-00000001"), msg("202609-00000002")],
      hasMore: true,
      readPointer: "202609-00000001",
      unread: 1,
      prepend: false,
    });
    expect(lobbyChat(paged).messages.map((m) => m.id)).toEqual([
      "202609-00000001",
      "202609-00000002",
      "202609-00000009",
    ]);
    expect(lobbyChat(paged).loaded).toBe(true);
    expect(lobbyChat(paged).readPointer).toBe("202609-00000001");
  });

  it("replaces request-time cache but retains a lower-ID arrival during a fresh fetch", () => {
    const old = msg("202609-ffffffff");
    const liveMessage = msg("202609-00000001");
    const state = {
      ...withMe,
      roomChats: {
        [LOBBY_ROOM_ID]: { ...EMPTY_ROOM_CHAT, messages: [old, liveMessage] },
      },
    };
    const result = reducer(state, {
      type: "room_chat_page",
      roomId: LOBBY_ROOM_ID,
      prepend: false,
      messages: [msg("202609-eeeeeeee")],
      heldAtRequest: [old.id],
      hasMore: true,
      readPointer: null,
      unread: 1,
    });
    expect(lobbyChat(result).messages.map((message) => message.id)).toEqual([
      "202609-eeeeeeee",
      "202609-00000001",
    ]);
  });

  it("an older page goes above what is held, without duplicates", () => {
    const base = reducer(withMe, {
      type: "room_chat_page",
      roomId: LOBBY_ROOM_ID,
      messages: [msg("202609-00000005"), msg("202609-00000006")],
      hasMore: true,
      readPointer: null,
      unread: 2,
      prepend: false,
    });
    const older = reducer(base, {
      type: "room_chat_page",
      roomId: LOBBY_ROOM_ID,
      messages: [msg("202608-00000001"), msg("202609-00000005")],
      hasMore: false,
      readPointer: null,
      unread: 2,
      prepend: true,
    });
    expect(lobbyChat(older).messages.map((m) => m.id)).toEqual([
      "202608-00000001",
      "202609-00000005",
      "202609-00000006",
    ]);
    expect(lobbyChat(older).hasMore).toBe(false);
  });

  it("upserts an edit in place, appends a new message, and counts only others' as unread", () => {
    const one = reducer(withMe, {
      type: "room_chat_message",
      roomId: LOBBY_ROOM_ID,
      message: msg("202609-00000001", "u-me"),
    });
    expect(lobbyChat(one).unread).toBe(0);
    const two = reducer(one, {
      type: "room_chat_message",
      roomId: LOBBY_ROOM_ID,
      message: msg("202609-00000002"),
    });
    expect(lobbyChat(two).unread).toBe(1);
    const edited = reducer(two, {
      type: "room_chat_message",
      roomId: LOBBY_ROOM_ID,
      message: { ...msg("202609-00000001", "u-me"), content: "edited" },
    });
    expect(lobbyChat(edited).messages.map((m) => m.content)).toEqual([
      "edited",
      "202609-00000002",
    ]);
    expect(lobbyChat(edited).unread).toBe(1);
    const gone = reducer(edited, {
      type: "room_chat_deleted",
      roomId: LOBBY_ROOM_ID,
      id: "202609-00000002",
    });
    expect(lobbyChat(gone).messages.map((m) => m.id)).toEqual([
      "202609-00000001",
    ]);
    expect(
      reducer(gone, {
        type: "room_chat_deleted",
        roomId: LOBBY_ROOM_ID,
        id: "nope",
      }),
    ).toBe(gone);
    const read = reducer(gone, {
      type: "room_chat_read",
      roomId: LOBBY_ROOM_ID,
      readPointer: "202609-00000001",
      unread: 0,
    });
    expect(lobbyChat(read).readPointer).toBe("202609-00000001");
    expect(lobbyChat(read).unread).toBe(0);
  });

  // The panel holds the pinned bar's place from this count until the page
  // fills pinned (task 133710db).
  it("takes the pin count from full_state's summary and replaces it on the next one", () => {
    const fullState = (lobby?: {
      readPointer: string | null;
      unread: number;
      pins?: number;
    }) =>
      ({
        type: "full_state",
        agents: [],
        recentCwds: [],
        office: { prompt: null, name: null },
        rooms: [],
        killedAgents: [],
        interactions: [],
        ...(lobby ? { roomChats: { [LOBBY_ROOM_ID]: lobby } } : {}),
      }) as unknown as Parameters<typeof reducer>[1];
    const first = reducer(
      withMe,
      fullState({ readPointer: null, unread: 3, pins: 2 }),
    );
    expect(lobbyChat(first).pinCount).toBe(2);
    expect(lobbyChat(first).unread).toBe(3);
    const next = reducer(
      first,
      fullState({ readPointer: null, unread: 3, pins: 0 }),
    );
    expect(lobbyChat(next).pinCount).toBe(0);
    // An older server sends no count: nothing to hold a place for.
    const older = reducer(withMe, fullState({ readPointer: null, unread: 1 }));
    expect(lobbyChat(older).unread).toBe(1);
    expect(lobbyChat(older).pinCount).toBeUndefined();
  });
});

// Room chats by room (task 5b055cf3): each room's chat is its own slice; a
// hidden room's slice lives in the store but counts nowhere; an open room chat
// closes when its room leaves the member's reach.
describe("reducer: room chats by room", () => {
  const post = (
    id: string,
    over: Partial<MembersChatMessage> = {},
  ): MembersChatMessage => ({
    id,
    kind: "user",
    userId: "u-other",
    userName: "Other",
    timestamp: 1,
    content: id,
    attachments: [],
    ...over,
  });
  const room = (id: string) => ({
    id,
    name: id.toUpperCase(),
    prompt: null,
    canCloseWhenEmpty: true,
  });
  const fullState = (
    rooms: string[],
    summaries: Record<string, number> | undefined,
  ) =>
    ({
      type: "full_state",
      agents: [],
      recentCwds: [],
      office: { prompt: null, name: null },
      rooms: rooms.map(room),
      killedAgents: [],
      interactions: [],
      ...(summaries
        ? {
            roomChats: Object.fromEntries(
              Object.entries(summaries).map(([id, unread]) => [
                id,
                { readPointer: null, unread },
              ]),
            ),
          }
        : {}),
    }) as unknown as Parameters<typeof reducer>[1];
  const me = {
    userId: "u-me",
    username: "Me",
    role: "member",
    currentSessionPrefix: "x",
    connectionId: "c",
  } as unknown as AppState["sessionContext"];
  // Rooms a and b, both reached; the member is u-me.
  const landed = (): AppState => ({
    ...reducer(initialState, fullState(["a", "b"], { lobby: 0, a: 0, b: 0 })),
    sessionContext: me,
  });
  const unreadOf = (st: AppState) =>
    Object.fromEntries(
      Object.entries(st.roomChats).map(([id, c]) => [id, c.unread]),
    );
  const arrive = (
    st: AppState,
    roomId: string,
    message: MembersChatMessage,
    updateOnly?: boolean,
  ) =>
    reducer(st, {
      type: "room_chat_message",
      roomId,
      message,
      ...(updateOnly ? { updateOnly } : {}),
    });

  it("an event for one room leaves the other rooms' chats as they were", () => {
    const st = landed();
    const after = arrive(st, "a", post("p1"));
    expect(unreadOf(after)).toEqual({ lobby: 0, a: 1, b: 0 });
    expect(after.roomChats.b).toBe(st.roomChats.b);
    expect(after.roomChats.lobby).toBe(st.roomChats.lobby);
    const deleted = reducer(after, {
      type: "room_chat_deleted",
      roomId: "b",
      id: "p1",
    });
    expect(deleted.roomChats.a.messages.map((m) => m.id)).toEqual(["p1"]);
    const read = reducer(after, {
      type: "room_chat_read",
      roomId: "b",
      readPointer: "x",
      unread: 0,
    });
    expect(read.roomChats.a).toBe(after.roomChats.a);
  });

  it("counts a post from someone else or from my agent, not my own or my token's", () => {
    const st = landed();
    const cases: Array<[string, Partial<MembersChatMessage>, number]> = [
      ["someone else", {}, 1],
      ["me", { userId: "u-me" }, 0],
      ["my token", { userId: "u-me", kind: "api" }, 0],
      ["my agent", { userId: "u-me", kind: "agent", agentId: "ag-1" }, 1],
    ];
    for (const [label, over, unread] of cases)
      expect({
        label,
        unread: arrive(st, "a", post("p", over)).roomChats.a.unread,
      }).toEqual({ label, unread });
  });

  it("a new post in a room with no slice makes one; an edit or a pin there is no news", () => {
    const st = landed();
    const edit = arrive(st, "c", post("p1"), true);
    expect(edit).toBe(st);
    // A pinned post's update (a pin, or an edit of a pinned post) for a room
    // the store does not hold (pruned at room_closed or a lost access) makes
    // no slice either.
    const pin = arrive(st, "c", post("p1", { pinnedAt: 5 }), true);
    expect(Object.keys(pin.roomChats).sort()).toEqual(["a", "b", "lobby"]);
    const fresh = arrive(st, "c", post("p2"));
    expect({
      unread: fresh.roomChats.c?.unread,
      ids: fresh.roomChats.c?.messages.map((m) => m.id),
    }).toEqual({ unread: 1, ids: ["p2"] });
  });

  it("full_state sets each summary, keeps held posts unloaded, and drops a room it leaves out", () => {
    let st = landed();
    st = arrive(st, "a", post("p1"));
    st = reducer(st, {
      type: "room_chat_page",
      roomId: "a",
      messages: [post("p1")],
      hasMore: false,
      readPointer: null,
      unread: 1,
    } as Parameters<typeof reducer>[1]);
    expect(st.roomChats.a.loaded).toBe(true);
    const next = reducer(st, fullState(["a"], { lobby: 2, a: 5 }));
    expect({
      keys: Object.keys(next.roomChats).sort(),
      unread: unreadOf(next),
      held: next.roomChats.a.messages.map((m) => m.id),
      loaded: next.roomChats.a.loaded,
    }).toEqual({
      keys: ["a", "lobby"],
      unread: { lobby: 2, a: 5 },
      held: ["p1"],
      loaded: false,
    });
  });

  it("a closed room's chat goes", () => {
    const st = landed();
    const closed = reducer(st, { type: "room_closed", roomId: "b" });
    expect(Object.keys(closed.roomChats).sort()).toEqual(["a", "lobby"]);
  });

  it("an open room chat closes when its room leaves the member's reach, and stays while it is reached", () => {
    const open = (st: AppState, roomId: string) =>
      reducer(st, {
        type: "open_human_chat",
        chat: { kind: "room", roomId },
      });
    const inA = open(landed(), "a");
    expect(inA.openHumanChat).toEqual({ kind: "room", roomId: "a" });
    // A post elsewhere keeps it open.
    expect(arrive(inA, "b", post("p")).openHumanChat).toEqual({
      kind: "room",
      roomId: "a",
    });
    const cases: Array<[string, AppState]> = [
      ["room closed", reducer(inA, { type: "room_closed", roomId: "a" })],
      ["access lost", reducer(inA, fullState(["b"], { lobby: 0, b: 0 }))],
      // Hidden: the room left state.rooms, its summary is still sent.
      ["room hidden", reducer(inA, fullState(["b"], { lobby: 0, a: 0, b: 0 }))],
    ];
    for (const [label, st] of cases)
      expect({ label, open: st.openHumanChat }).toEqual({ label, open: null });
    // The lobby's chat stays open across a full_state.
    const lobby = open(landed(), "lobby");
    expect(
      reducer(lobby, fullState(["a"], { lobby: 0, a: 0 })).openHumanChat,
    ).toEqual({ kind: "room", roomId: "lobby" });
    // A room you never reached does not open.
    expect(open(landed(), "zzz").openHumanChat).toBeNull();
  });
});

describe("room chat pins outside the loaded page", () => {
  const pin = {
    id: "202608-00000001",
    kind: "user" as const,
    userId: "other",
    userName: "Sam",
    timestamp: 1,
    content: "old pin",
    attachments: [],
    pinnedAt: 10,
  };
  const start: AppState = {
    ...initialState,
    roomChats: {
      [LOBBY_ROOM_ID]: {
        ...EMPTY_ROOM_CHAT,
        loaded: true,
        messages: [],
        unread: 7,
        pinned: [],
      },
    },
  };
  it("updates an unloaded pin without appending a message or increasing unread, and deletes it", () => {
    const pinned = reducer(start, {
      type: "room_chat_message",
      roomId: LOBBY_ROOM_ID,
      message: pin,
      updateOnly: true,
    });
    expect(lobbyChat(pinned).pinned).toEqual([pin]);
    expect(lobbyChat(pinned).messages).toEqual([]);
    expect(lobbyChat(pinned).unread).toBe(7);
    expect(lobbyChat(pinned).pinsStale).toBe(true);
    const edited = reducer(pinned, {
      type: "room_chat_message",
      roomId: LOBBY_ROOM_ID,
      message: { ...pin, content: "edited" },
      updateOnly: true,
    });
    expect(lobbyChat(edited).pinned?.[0].content).toBe("edited");
    const removed = reducer(edited, {
      type: "room_chat_deleted",
      roomId: LOBBY_ROOM_ID,
      id: pin.id,
    });
    expect(lobbyChat(removed).pinned).toEqual([]);
    expect(lobbyChat(removed).unread).toBe(7);
  });
  it("unpins immediately and refuses stale HTTP pin snapshots", () => {
    const pinned = reducer(start, {
      type: "room_chat_message",
      roomId: LOBBY_ROOM_ID,
      message: pin,
      updateOnly: true,
    });
    const { pinnedAt: _time, ...unpinned } = pin;
    const removed = reducer(pinned, {
      type: "room_chat_message",
      roomId: LOBBY_ROOM_ID,
      message: unpinned,
      updateOnly: true,
    });
    expect(lobbyChat(removed).pinned).toEqual([]);
    const stale = reducer(removed, {
      type: "room_chat_pins",
      roomId: LOBBY_ROOM_ID,
      pinned: [pin],
      pinsRevisionAtRequest: 1,
    });
    expect(lobbyChat(stale).pinned).toEqual([]);
    const stalePage = reducer(removed, {
      type: "room_chat_page",
      roomId: LOBBY_ROOM_ID,
      messages: [],
      pinned: [pin],
      hasMore: false,
      unread: 7,
      readPointer: null,
      prepend: false,
      pinsRevisionAtRequest: 1,
    });
    expect(lobbyChat(stalePage).pinned).toEqual([]);
    const refreshed = reducer(removed, {
      type: "room_chat_pins",
      roomId: LOBBY_ROOM_ID,
      pinned: [],
      pinsRevisionAtRequest: 2,
    });
    expect(lobbyChat(refreshed).pinsStale).toBe(false);
    expect(lobbyChat(refreshed).unread).toBe(7);
  });
});
