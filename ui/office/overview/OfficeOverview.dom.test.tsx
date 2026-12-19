// The office overview (task 6edb6b07, agreed with the worker at the design),
// through the real App and store: every room the member can open and the
// Lobby, never a back room; a plaque per room with the count of front-desk
// agents at work and the attention count; small rooms that are the real scenes, inert,
// their name tags hidden, following their room; a click that flies into a
// room and then opens it; and envelopes only between two rooms. The doors in
// and out are in ui/App.overview.dom.test.tsx. The setup is in
// ui/test-support/chat-sidebar-fixture.tsx and overview-fixture.ts.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "../../test-support/dom.ts";
import { BACK_SEAT_BASE } from "../../../shared/desks.ts";

setUpDomTestFile();

const { act } = await import("@testing-library/react");
const { shimEmit } = await import("../../ws.ts");
const {
  ALL_ROOMS,
  agentAt,
  faraway,
  receptionist,
  setAgents,
  setRooms,
  setSelfUser,
  setUpChatSidebarTests,
} = await import("../../test-support/chat-sidebar-fixture.tsx");
const {
  LOBBY_ROOM_ID,
  attention,
  bootIn,
  clickTab,
  working,
  miniDesks,
  miniIds,
  miniScene,
  target,
  targetIds,
} = await import("../../test-support/overview-fixture.ts");

setUpChatSidebarTests();

const emit = (frame: unknown) =>
  act(async () => {
    shimEmit(frame as never);
  });

it("draws every room the member can open, tucked ones too, and the Lobby; never a back room or a back seat", async () => {
  setRooms(ALL_ROOMS);
  setSelfUser({ tucked: ["r3"] });
  const view = await bootIn("r2");
  await clickTab(view);
  const all = [LOBBY_ROOM_ID, "r1", "r2", "r3"].sort();
  expect(targetIds(view)).toEqual(all);
  expect(miniIds(view)).toEqual(all);
  const r1 = target(view, "r1")!;
  expect(r1.getAttribute("role")).toBe("button");
  expect(r1.getAttribute("aria-label")).toBe("First room");
  // r1: Scout and Ranger at desks, Builder on a back seat. r2: Faraway at a
  // desk, Backbencher on a back seat.
  expect(miniDesks(view, "r1")).toBe(2);
  expect(miniDesks(view, "r2")).toBe(1);
  view.unmount();
});

it("a room's hover outline paints in its own layer, under the rooms in front, and lights from its hit target at rest", async () => {
  setRooms(ALL_ROOMS);
  const view = await bootIn("r2");
  await clickTab(view);
  const root = view.container.querySelector("[data-office-overview]")!;
  // Paint order is document order: each outline comes right after its own
  // small room and before the next room's.
  const painted = [
    ...root.querySelectorAll("[data-mini-scene], [data-overview-outline]"),
  ].map((el) =>
    el.hasAttribute("data-mini-scene")
      ? `room ${el.getAttribute("data-mini-scene")}`
      : `outline ${el.getAttribute("data-overview-outline")}`,
  );
  const hits = [...root.querySelectorAll("[data-overview-hit]")];
  expect(hits).toHaveLength(4);
  const placeOf = new Map(
    hits.map((h) => [
      h.getAttribute("data-overview-room"),
      h.getAttribute("data-overview-hit"),
    ]),
  );
  const expected = painted
    .filter((x) => x.startsWith("room "))
    .flatMap((x) => [x, `outline ${placeOf.get(x.slice(5))}`]);
  expect(painted).toEqual(expected);
  // The rule for place n: at rest, a hover or focus on hit n lights
  // outline n. The hit targets draw no stroke of their own.
  const css = root.querySelector("style")?.textContent ?? "";
  const rules = css.split("}").map((r) => r.replace(/\s+/g, " ").trim());
  for (const n of placeOf.values()) {
    const hit = `[data-overview-hit="${n}"]`;
    const rule = rules.find((r) => r.includes(`${hit}:hover`)) ?? "";
    expect({ n, rule }).toEqual({
      n,
      rule: `[data-camera="idle"]:has(${hit}:hover, ${hit}:focus-visible) [data-overview-outline="${n}"] { stroke: var(--accent); stroke-width: 3;`,
    });
  }
  expect(
    rules.some((r) => r.startsWith(".ov-hit {") && r.includes("stroke: none")),
  ).toBe(true);
  view.unmount();
});

it("a plaque counts its front agents at work, none shows nothing, and its badge counts the agents that need attention", async () => {
  setAgents([
    agentAt("w1", "r1", 0, { state: "thinking", turnMemberIds: ["u1"] }),
    agentAt("w2", "r1", 1, { state: "tool_executing" }),
    agentAt("w3", "r1", 2, { state: "waiting_for_response" }),
    agentAt("w4", "r1", 3, { state: "error" }),
    agentAt("w5", "r1", 4, { state: "idle" }),
    agentAt("w6", "r1", 5, { state: "stopped" }),
    // At work, but on a back seat: not on the plaque.
    agentAt("w7", "r1", BACK_SEAT_BASE, { state: "thinking" }),
    faraway,
    receptionist,
  ]);
  const view = await bootIn("r2");
  await clickTab(view);
  expect(working(view, "r1")).toBe("2");
  // Faraway and the receptionist are idle.
  expect(working(view, "r2")).toBeNull();
  expect(working(view, LOBBY_ROOM_ID)).toBeNull();
  expect(attention(view, "r1")).toBeNull();
  // w1's turn, started by this member, ends while the member is elsewhere.
  await emit({
    type: "agent_updated",
    agentId: "w1",
    changes: { state: "waiting_for_response" },
  });
  expect(working(view, "r1")).toBe("1");
  expect(attention(view, "r1")).toBe("1");
  expect(attention(view, "r2")).toBeNull();
  view.unmount();
});

it("the small rooms are inert, hide desk and ghost name tags, and follow their room", async () => {
  const view = await bootIn("r2");
  // Another member stands in r1, before the open: the move below is the
  // only change the small rooms must follow.
  await emit({
    type: "presence_list",
    entries: [
      {
        connectionId: "other-conn",
        userId: "u2",
        username: "Other",
        device: null,
        avatarColor: "#4a90d9",
        avatarVariant: "classic",
        currentRoomId: "r1",
        focusedAgentId: null,
        viewMode: "office",
      },
    ],
    totalOnlineUsers: 2,
    onlineUserIds: ["u1", "u2"],
  });
  await clickTab(view);
  const r1 = miniScene(view, "r1")!;
  expect(r1.closest("[inert]")).not.toBeNull();
  const tags = [...r1.querySelectorAll("[data-desk-tag], [data-ghost-tag]")];
  const kinds = tags.map((t) =>
    t.hasAttribute("data-desk-tag") ? "desk" : "ghost",
  );
  // Both kinds are drawn, so the hiding is what keeps them out of sight.
  expect(new Set(kinds)).toEqual(new Set(["desk", "ghost"]));
  expect(tags.map((t) => getComputedStyle(t).display)).toEqual(
    tags.map(() => "none"),
  );
  // The door labels name the room tab's neighbours, not the rooms drawn
  // beside a small room: the room view shows them, the small room does not.
  const shown = (root: Element) =>
    [...root.querySelectorAll("text")]
      .filter((t) => t.getAttribute("visibility") !== "hidden")
      .map((t) => t.textContent);
  const roomView = view.container.querySelector("[data-floor-scene]")!;
  const doors = [...roomView.querySelectorAll("g.isomux-wall-door")].map(
    (g) => g.getAttribute("aria-label") ?? "",
  );
  expect(doors.length).toBeGreaterThan(0);
  const r2 = miniScene(view, "r2")!;
  // The small room draws a door (its label's hidden measure).
  expect(
    r2.querySelectorAll('text[aria-hidden="true"][visibility="hidden"]').length,
  ).toBeGreaterThan(0);
  for (const door of doors) {
    expect({ door, room: shown(roomView).includes(door) }).toEqual({
      door,
      room: true,
    });
    expect({ door, mini: shown(r2).includes(door) }).toEqual({
      door,
      mini: false,
    });
  }
  // Faraway moves from r2 to an r1 desk: both small rooms redraw.
  await emit({
    type: "agent_updated",
    agentId: faraway.id,
    changes: { roomId: "r1", desk: 3 },
  });
  expect(miniDesks(view, "r1")).toBe(3);
  expect(miniDesks(view, "r2")).toBe(0);
  view.unmount();
});
