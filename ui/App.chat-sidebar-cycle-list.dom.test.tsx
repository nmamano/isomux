// Tab follows where the chat was opened (task ed329783; Nil, 2026-12-08:
// "Follow where you opened the chat"). A chat opened from a Pinned or Recent
// row: Tab and Shift+Tab walk the agent rows those two sections showed at
// that open, across rooms, idle agents too, and the room behind the chat
// follows each step. The sidebar marks the open agent in the section Tab
// walks. A walk never pushes onto the chat trail. The other doors (room
// rows, Back, a page over the chat, the phone drawer) are in
// ui/App.chat-sidebar-cycle-doors.dom.test.tsx, a list of one and a page
// over the chat in ui/App.chat-sidebar-cycle-keep.dom.test.tsx, the step
// rules (a gone agent) in ui/agent-cycle.test.ts. The setup is in
// ui/test-support/chat-sidebar-fixture.tsx.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act } = await import("@testing-library/react");
const { shimEmit } = await import("./ws.ts");
const { selfUserRecord } = await import("./test-support/language-fixture.tsx");
const { loadSavedView } = await import("./view-persistence.ts");
const {
  backbencher,
  bootInR1,
  builder,
  click,
  faraway,
  listRow,
  markedRows,
  memberWire,
  press,
  pressShiftTab,
  ranger,
  receptionist,
  scout,
  setAgents,
  setMembers,
  setSelfUser,
  titleAgent,
} = await import("./test-support/chat-sidebar-fixture.tsx");
const { expectLanded, setUpAgentChatBackTests } =
  await import("./test-support/agent-chat-back-fixture.tsx");
type View = import("./test-support/chat-sidebar-fixture.tsx").View;

setUpAgentChatBackTests();

// Pinned shows Faraway (r2), the member Pat, Scout (r1); Recent shows Ranger
// (r1) and Backbencher (r2's back room), Faraway being pinned. Tab walks
// Faraway, Scout, Ranger, Backbencher.
const RECORD = {
  pinnedAgents: [faraway.id, "member:u2", scout.id],
  recentAgents: [ranger.id, faraway.id, backbencher.id],
};

/** Where the open chat is: its agent, the current room (the room tabs are
 *  hidden behind a chat, so as the view a reload comes back to), and the
 *  rows the sidebar marks. */
const at = (view: View) => ({
  agent: titleAgent(),
  room: loadSavedView("member")?.roomId ?? null,
  marked: markedRows(view),
});

it("opened from a Pinned row, Tab walks the Pinned and Recent agents across rooms, idle ones too, the room following; Escape returns where the first chat came from", async () => {
  // Backbencher is busy, every other agent idle: the room walk would visit
  // only the busy agents of a room, the list walk visits all.
  setAgents([
    scout,
    ranger,
    builder,
    faraway,
    { ...backbencher, state: "thinking" },
    receptionist,
  ]);
  setMembers([memberWire("u2", "Pat")]);
  setSelfUser(RECORD);
  const view = await bootInR1();

  await click(listRow(view, "pinned", faraway.id));
  expect(at(view)).toEqual({
    agent: faraway.id,
    room: "r2",
    marked: [`pinned:${faraway.id}`],
  });
  await press("Tab");
  expect(at(view)).toEqual({
    agent: scout.id,
    room: "r1",
    marked: [`pinned:${scout.id}`],
  });
  await press("Tab");
  expect(at(view)).toEqual({
    agent: ranger.id,
    room: "r1",
    marked: [`recent:${ranger.id}`],
  });
  await press("Tab");
  expect(at(view)).toEqual({
    agent: backbencher.id,
    room: "r2",
    marked: [`recent:${backbencher.id}`],
  });
  // The walk wraps.
  await press("Tab");
  expect(at(view)).toEqual({
    agent: faraway.id,
    room: "r2",
    marked: [`pinned:${faraway.id}`],
  });
  await pressShiftTab();
  expect(titleAgent()).toBe(backbencher.id);
  await pressShiftTab();
  expect(titleAgent()).toBe(ranger.id);

  // No step pushed: Escape goes where the first chat came from.
  await press("Escape");
  expectLanded(view, "r1", "front");
  view.unmount();
});

it("the walk keeps the rows of the open: a later send that reorders Recent, or an unpin, changes nothing until the next open", async () => {
  setMembers([memberWire("u2", "Pat")]);
  setSelfUser(RECORD);
  const view = await bootInR1();

  await click(listRow(view, "recent", ranger.id));
  expect(at(view).marked).toEqual([`recent:${ranger.id}`]);
  // A send from another device: Backbencher first in Recent, Scout unpinned.
  // Walked live, Tab would go Ranger -> Faraway -> Backbencher.
  await act(async () => {
    shimEmit({
      type: "user_self_updated",
      user: {
        ...selfUserRecord(null),
        id: "u1",
        name: "member",
        role: "member",
        allowedRooms: ["r1", "r2", "r3"],
        pinnedAgents: [faraway.id, "member:u2"],
        recentAgents: [backbencher.id, ranger.id],
      },
    } as never);
  });
  await press("Tab");
  expect(titleAgent()).toBe(backbencher.id);
  await press("Tab");
  expect(titleAgent()).toBe(faraway.id);
  await press("Tab");
  // Scout, unpinned since the open, is still walked. No Pinned or Recent row
  // shows it now, so its room row carries the mark.
  expect(at(view)).toEqual({
    agent: scout.id,
    room: "r1",
    marked: [`room:${scout.id}`],
  });
  view.unmount();
});
