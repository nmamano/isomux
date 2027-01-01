// Whether a member uses the office or one chat now, and when they last did
// (server/presence.ts, task 04db1d0c). The notifications read it
// (server/web-push-delivery.ts).
//
// Pins: a use is an input in the last 5 minutes on a visible page whose
// connection still sends; a hidden page ends it at once and keeps the time of
// the last use; a chat counts only while it is the one in view, and a call
// also on a hidden page.

import { beforeEach, describe, expect, it } from "bun:test";
import {
  _testClearPresence,
  atOffice,
  inChat,
  inputAtFromWire,
  lastChatUse,
  lastUse,
  notePresenceActivity,
  notePresenceInput,
  PRESENCE_STALE_MS,
  refreshPresenceForUser,
  removePresence,
  setPresence,
  type PresenceState,
} from "./presence.ts";
import { SEEN_ACTIVE_MS } from "../shared/member-input.ts";

const T = 1_000_000_000;
const ME = "u-morgan";
const YOU = "u-mia";

beforeEach(() => _testClearPresence());

// A frame of a visible page at T, with an input right then.
const frame = (over: Partial<PresenceState> = {}): PresenceState => ({
  connectionId: "c1",
  userId: ME,
  username: "Morgan",
  device: null,
  avatarColor: "#123456",
  avatarVariant: "classic",
  currentRoomId: "room-a",
  focusedAgentId: null,
  viewMode: "office",
  page: null,
  lastSeenAt: T,
  lastInputAt: T,
  ...over,
});
// The same page, hidden (ui/App.tsx).
const hidden = (over: Partial<PresenceState> = {}) =>
  frame({
    currentRoomId: null,
    focusedAgentId: null,
    lastInputAt: null,
    ...over,
  });

describe("presence: a frame's inputAgoMs", () => {
  it("gives the time of the input, and nothing for a value that is no age", () => {
    expect(inputAtFromWire(0, T)).toBe(T);
    expect(inputAtFromWire(1500, T)).toBe(T - 1500);
    for (const bad of [undefined, null, "5", -1, NaN, Infinity, {}, true])
      expect([bad, inputAtFromWire(bad, T)]).toEqual([bad, null]);
  });
});

describe("presence: at the office", () => {
  it("for 5 minutes after the input, as long as the page sends", () => {
    expect(atOffice(ME, T)).toBe(false);
    expect(lastUse(ME)).toBeNull();
    setPresence(frame());
    expect(atOffice(ME, T)).toBe(true);
    expect(atOffice(YOU, T)).toBe(false);
    notePresenceActivity("c1", T + SEEN_ACTIVE_MS);
    expect(atOffice(ME, T + SEEN_ACTIVE_MS)).toBe(true);
    expect(atOffice(ME, T + SEEN_ACTIVE_MS + 1)).toBe(false);
    // A ping that says when the last input was.
    notePresenceInput("c1", T + SEEN_ACTIVE_MS);
    expect(atOffice(ME, T + SEEN_ACTIVE_MS + 1)).toBe(true);
    expect(lastUse(ME)).toBe(T + SEEN_ACTIVE_MS);
  });

  // No sweep ran: a phone that is put away must ring at once.
  it("not on a connection that sends no more", () => {
    setPresence(frame());
    expect(atOffice(ME, T + PRESENCE_STALE_MS)).toBe(true);
    expect(atOffice(ME, T + PRESENCE_STALE_MS + 1)).toBe(false);
    notePresenceActivity("c1", T + PRESENCE_STALE_MS + 2);
    expect(atOffice(ME, T + PRESENCE_STALE_MS + 2)).toBe(true);
  });

  it("a hidden page and a closed one end it at once, and the last use stays", () => {
    setPresence(frame());
    setPresence(hidden());
    expect(atOffice(ME, T)).toBe(false);
    expect(lastUse(ME)).toBe(T);
    setPresence(frame({ lastInputAt: T + 1 }));
    expect(atOffice(ME, T + 1)).toBe(true);
    removePresence("c1");
    expect(atOffice(ME, T + 1)).toBe(false);
    expect(lastUse(ME)).toBe(T + 1);
    // A late ping of the closed page brings nobody back.
    notePresenceInput("c1", T + 2);
    expect(atOffice(ME, T + 2)).toBe(false);
  });

  it("a visible page with no room in view counts", () => {
    setPresence(frame({ currentRoomId: null, viewMode: "away" }));
    expect(atOffice(ME, T)).toBe(true);
  });

  it("one page in use is enough, and an older input never moves the last use back", () => {
    setPresence(frame());
    setPresence(hidden({ connectionId: "c2" }));
    setPresence(frame({ connectionId: "c3", lastInputAt: T - 1000 }));
    notePresenceInput("c3", T - 500);
    expect(atOffice(ME, T)).toBe(true);
    expect(lastUse(ME)).toBe(T);
  });

  it("a change of the member's name, look or rooms keeps it", () => {
    setPresence(
      frame({ viewMode: "log", focusedAgentId: "a1", chatMemberId: YOU }),
    );
    refreshPresenceForUser(
      ME,
      { name: "Morgana", avatarColor: "#654321", avatarVariant: "classic" },
      new Set(["room-a"]),
    );
    expect(atOffice(ME, T)).toBe(true);
    expect(inChat(ME, { agentId: "a1" }, T)).toBe(true);
    expect(inChat(ME, { memberId: YOU }, T)).toBe(true);
  });
});

describe("presence: in an agent's chat", () => {
  const A1 = { agentId: "a1" };

  it("only that agent's, with its chat in view and a fresh input", () => {
    setPresence(frame({ viewMode: "log", focusedAgentId: "a1" }));
    expect(inChat(ME, A1, T)).toBe(true);
    expect(inChat(ME, { agentId: "a2" }, T)).toBe(false);
    expect(inChat(YOU, A1, T)).toBe(false);
    notePresenceActivity("c1", T + SEEN_ACTIVE_MS + 1);
    expect(inChat(ME, A1, T + SEEN_ACTIVE_MS + 1)).toBe(false);
    // A page over the chat keeps the focus.
    setPresence(frame({ viewMode: "away", focusedAgentId: "a1" }));
    expect(inChat(ME, A1, T)).toBe(false);
    expect(atOffice(ME, T)).toBe(true);
  });

  it("a call counts also on a hidden page with no input, and not once it stops to send", () => {
    setPresence(hidden({ callAgentId: "a1" }));
    expect(inChat(ME, A1, T)).toBe(true);
    expect(inChat(ME, { agentId: "a2" }, T)).toBe(false);
    expect(atOffice(ME, T)).toBe(false);
    expect(inChat(ME, A1, T + PRESENCE_STALE_MS + 1)).toBe(false);
    setPresence(hidden({ callAgentId: null }));
    expect(inChat(ME, A1, T)).toBe(false);
  });
});

describe("presence: in a 1:1 chat", () => {
  const WITH_YOU = { memberId: YOU };

  it("only with that member, and its last use is not the office's", () => {
    setPresence(frame({ chatMemberId: YOU }));
    expect(inChat(ME, WITH_YOU, T)).toBe(true);
    expect(inChat(ME, { memberId: "u-pau" }, T)).toBe(false);
    // The other side is not there.
    expect(inChat(YOU, { memberId: ME }, T)).toBe(false);
    expect(lastChatUse(ME, YOU)).toBe(T);
    expect(lastChatUse(YOU, ME)).toBeNull();
    expect(lastChatUse(ME, "u-pau")).toBeNull();
    // An input in the chat, told by a ping.
    notePresenceInput("c1", T + 10);
    expect(lastChatUse(ME, YOU)).toBe(T + 10);
    // The chat is closed, and the member goes on elsewhere.
    setPresence(frame({ chatMemberId: null, lastInputAt: T + 20 }));
    expect(inChat(ME, WITH_YOU, T + 20)).toBe(false);
    expect(lastChatUse(ME, YOU)).toBe(T + 10);
    expect(lastUse(ME)).toBe(T + 20);
  });

  it("not on an empty desk, and not on a hidden page", () => {
    setPresence(frame({ chatMemberId: YOU }));
    notePresenceActivity("c1", T + SEEN_ACTIVE_MS + 1);
    expect(inChat(ME, WITH_YOU, T + SEEN_ACTIVE_MS + 1)).toBe(false);
    setPresence(hidden({ chatMemberId: YOU }));
    expect(inChat(ME, WITH_YOU, T)).toBe(false);
  });
});
