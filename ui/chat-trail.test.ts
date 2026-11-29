// The chat trail (task 68ead740; Nil: "esc, back button and browser back
// arrow always go back to where you came from"): the reducer and the Back
// target, without the DOM. App wires them in; ui/App.chat-trail*.dom.test.tsx
// drive the doors. Every input is frozen: App keeps the trail in React state,
// so a reducer that changed an array in place would not render.

import { describe, expect, it } from "bun:test";
import {
  TRAIL_CAP,
  backTrailOf,
  chatKeyOf,
  fallbackTarget,
  trailAfter,
  trailTarget,
  type ChatTrail,
  type TrailIntent,
  type TrailView,
} from "./chat-trail.ts";
import { roomChat } from "./human-chat.ts";
import { BACK_SEAT_BASE } from "../shared/desks.ts";
import { LOBBY_ROOM_ID } from "../shared/types.ts";

const office: TrailView = Object.freeze({
  pages: Object.freeze([]),
  agentId: null,
  humanChat: null,
  roomId: "r1",
  lobby: false,
  backRoom: false,
  inboxChat: null,
});
const view = (over: Partial<TrailView>): TrailView =>
  Object.freeze({ ...office, ...over });
const chatA = view({ agentId: "a" });
const chatB = view({ agentId: "b" });
const chatC = view({ agentId: "c" });
const dm = (peerId: string) => view({ humanChat: { kind: "dm", peerId } });
const trail = (...views: TrailView[]): ChatTrail => Object.freeze(views);
const intent = (
  kind: "cycle" | "back" | "boot",
  to: TrailView,
): TrailIntent => ({
  kind,
  to: chatKeyOf(to)!,
});

describe("chatKeyOf", () => {
  it("is null with no chat open, the Inbox chat panel and pages included", () => {
    expect(chatKeyOf(office)).toBeNull();
    expect(chatKeyOf(view({ pages: ["asks"], inboxChat: "a" }))).toBeNull();
    expect(chatKeyOf(view({ backRoom: true }))).toBeNull();
    expect(chatKeyOf(view({ lobby: true }))).toBeNull();
  });

  it("names the open chat: a page over it keeps the key, and no two chats share one", () => {
    expect(chatKeyOf(view({ agentId: "a", pages: ["tasks", "asks"] }))).toBe(
      chatKeyOf(chatA),
    );
    expect(chatKeyOf(view({ agentId: "a", backRoom: true }))).toBe(
      chatKeyOf(chatA),
    );
    const keys = [
      chatA,
      chatB,
      dm("a"),
      dm("b"),
      view({ humanChat: roomChat("a") }),
      view({ humanChat: roomChat("r1") }),
    ].map(chatKeyOf);
    for (const key of keys) expect(key).not.toBeNull();
    // An agent, a member and a room with the same id are three chats.
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("takes the human chat over the agent, as the content render does", () => {
    expect(
      chatKeyOf(
        view({ agentId: "a", humanChat: { kind: "dm", peerId: "u2" } }),
      ),
    ).toBe(chatKeyOf(dm("u2")));
  });
});

describe("trailAfter", () => {
  it("opening a chat from a view with none pushes that view", () => {
    const inbox = view({ pages: ["asks"], inboxChat: "a" });
    expect(trailAfter(trail(), inbox, chatA, null)).toEqual([inbox]);
    expect(trailAfter(trail(), office, dm("u2"), null)).toEqual([office]);
  });

  it("moving to another chat pushes the view it left, a page over the chat included", () => {
    const tasksOverA = view({ agentId: "a", pages: ["tasks"] });
    expect(trailAfter(trail(office), tasksOverA, chatB, null)).toEqual([
      office,
      tasksOverA,
    ]);
    // Agent to human chat and back are moves between chats too.
    expect(trailAfter(trail(office), chatA, dm("u2"), null)).toEqual([
      office,
      chatA,
    ]);
    expect(trailAfter(trail(office, chatA), dm("u2"), chatB, null)).toEqual([
      office,
      chatA,
      dm("u2"),
    ]);
  });

  it("a change that keeps the chat leaves the trail: a page over it, the same chat opened again", () => {
    const before = trail(office);
    const tasksOverA = view({ agentId: "a", pages: ["tasks"] });
    expect(trailAfter(before, chatA, tasksOverA, null)).toEqual([office]);
    expect(trailAfter(before, tasksOverA, chatA, null)).toEqual([office]);
    expect(
      trailAfter(before, chatA, view({ agentId: "a", backRoom: true }), null),
    ).toEqual([office]);
    expect(trailAfter(before, chatA, chatA, null)).toEqual([office]);
  });

  it("a view with no chat clears the trail, whatever the intent", () => {
    const deep = trail(office, chatA);
    expect(trailAfter(deep, chatB, office, null)).toEqual([]);
    expect(trailAfter(deep, chatB, view({ pages: ["asks"] }), null)).toEqual(
      [],
    );
    expect(
      trailAfter(deep, chatB, view({ backRoom: true }), intent("back", chatA)),
    ).toEqual([]);
  });

  it("a cycle, a Back restore or a boot open does not push, but only for the chat it names", () => {
    for (const kind of ["cycle", "back", "boot"] as const) {
      expect(
        trailAfter(trail(office), chatA, chatB, intent(kind, chatB)),
      ).toEqual([office]);
      // An intent for another chat is spent on nothing: the move pushes.
      expect(
        trailAfter(trail(office), chatA, chatB, intent(kind, chatC)),
      ).toEqual([office, chatA]);
    }
  });

  it("keeps the invariant itself: a push from a view with no chat starts a new trail", () => {
    // A trail the caller failed to clear: only the view the chat opened from
    // stays, at the bottom.
    expect(trailAfter(trail(chatA, chatB), office, chatC, null)).toEqual([
      office,
    ]);
  });

  it(`keeps at most ${TRAIL_CAP} views, dropping the oldest`, () => {
    const views = Array.from({ length: TRAIL_CAP }, (_, i) =>
      view({ agentId: `x${i}` }),
    );
    const out = trailAfter(trail(...views), chatA, chatB, null);
    expect(out.length).toBe(TRAIL_CAP);
    expect(out[0]).toEqual(views[1]);
    expect(out[TRAIL_CAP - 1]).toEqual(chatA);
  });
});

describe("backTrailOf", () => {
  it("skips top views that would bring back the open chat as it is: a cycle back to the chat a door left", () => {
    // A (from the office) -> link to B pushes A -> Tab back to A pushes
    // nothing: Back from A must reach the office, not A again.
    expect(backTrailOf(trail(office, chatA), chatA)).toEqual([office]);
    expect(backTrailOf(trail(office, chatA, chatA), chatA)).toEqual([office]);
    // The same chat on a back screen still shows the same chat.
    expect(
      backTrailOf(trail(office, view({ agentId: "a", backRoom: true })), chatA),
    ).toEqual([office]);
  });

  it("keeps a top view with a page over the open chat, and any other chat", () => {
    const tasksOverA = view({ agentId: "a", pages: ["tasks"] });
    expect(backTrailOf(trail(office, tasksOverA), chatA)).toEqual([
      office,
      tasksOverA,
    ]);
    expect(backTrailOf(trail(office, chatB), chatA)).toEqual([office, chatB]);
    expect(backTrailOf(trail(office), chatA)).toEqual([office]);
  });
});

describe("trailTarget", () => {
  const names: Record<string, string> = { a: "Agent A" };
  const nameOf = (id: string) => names[id] ?? null;

  it("names the top page first, over a chat or the Inbox chat panel", () => {
    expect(
      trailTarget(view({ pages: ["tasks", "asks"], agentId: "a" }), nameOf),
    ).toEqual({
      kind: "page",
      page: "asks",
    });
    expect(
      trailTarget(view({ pages: ["asks"], inboxChat: "a" }), nameOf),
    ).toEqual({
      kind: "page",
      page: "asks",
    });
  });

  it("then the human chat, then the agent by name", () => {
    expect(trailTarget(dm("u2"), nameOf)).toEqual({
      kind: "chat",
      chat: { kind: "dm", peerId: "u2" },
    });
    expect(trailTarget(view({ agentId: "a", backRoom: true }), nameOf)).toEqual(
      {
        kind: "agent",
        name: "Agent A",
      },
    );
  });

  it("an agent that is gone counts as no chat: the room view under it", () => {
    expect(trailTarget(view({ agentId: "gone" }), nameOf)).toEqual({
      kind: "office",
    });
    expect(
      trailTarget(view({ agentId: "gone", backRoom: true }), nameOf),
    ).toEqual({
      kind: "backRoom",
    });
  });

  it("with no chat: the back screen, the Lobby, else the office", () => {
    expect(trailTarget(view({ backRoom: true }), nameOf)).toEqual({
      kind: "backRoom",
    });
    expect(trailTarget(view({ lobby: true, roomId: "r1" }), nameOf)).toEqual({
      kind: "lobby",
    });
    expect(trailTarget(office, nameOf)).toEqual({ kind: "office" });
  });
});

describe("fallbackTarget", () => {
  it("goes up to the agent's own room view", () => {
    expect(fallbackTarget({ desk: 0, roomId: "r1" })).toEqual({
      kind: "office",
    });
    expect(fallbackTarget({ desk: BACK_SEAT_BASE, roomId: "r1" })).toEqual({
      kind: "backRoom",
    });
    expect(fallbackTarget({ desk: 0, roomId: LOBBY_ROOM_ID })).toEqual({
      kind: "lobby",
    });
  });
});
