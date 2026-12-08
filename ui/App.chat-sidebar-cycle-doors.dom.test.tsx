// Which door sets what Tab walks (task ed329783; Nil, 2026-12-08: "Follow
// where you opened the chat"). Only a Pinned or Recent row starts the list
// walk; every other open of a chat (a room row, Back to an earlier chat)
// walks the room, as before, and the sidebar marks only the open agent's
// room row. The list walk itself is in
// ui/App.chat-sidebar-cycle-list.dom.test.tsx, the phone drawer and a page
// over the chat in ui/App.chat-sidebar-cycle-keep.dom.test.tsx. The setup is
// in ui/test-support/chat-sidebar-fixture.tsx.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const {
  bootInR1,
  click,
  faraway,
  listRow,
  markedRows,
  press,
  pressShiftTab,
  ranger,
  roomHeader,
  roomRow,
  scout,
  setSelfUser,
  setUpChatSidebarTests,
  titleAgent,
} = await import("./test-support/chat-sidebar-fixture.tsx");

setUpChatSidebarTests();

// Pinned: Faraway (r2, alone at r2's desks), Scout (r1). Recent: Ranger
// (r1). The list walk is Faraway, Scout, Ranger; r1's room walk is Scout,
// Ranger (every agent idle).
const RECORD = {
  pinnedAgents: [faraway.id, scout.id],
  recentAgents: [ranger.id],
};

it("opened from a room row, Tab walks the room and only the room row is marked; a click on the agent's Pinned row then switches to the list walk, and its room row back to the room", async () => {
  setSelfUser(RECORD);
  const view = await bootInR1();

  // Ranger is in Recent too; opened from r1, the room is walked.
  await click(await roomRow(view, "r1", ranger.id));
  expect(titleAgent()).toBe(ranger.id);
  expect(markedRows(view)).toEqual([`room:${ranger.id}`]);
  await press("Tab");
  expect(titleAgent()).toBe(scout.id);
  expect(markedRows(view)).toEqual([`room:${scout.id}`]);

  // The Pinned row of the agent already open: same chat, list walk.
  await click(listRow(view, "pinned", scout.id));
  expect(titleAgent()).toBe(scout.id);
  expect(markedRows(view)).toEqual([`pinned:${scout.id}`]);
  // Shift+Tab from Scout: Faraway in the list (Ranger in the room).
  await pressShiftTab();
  expect(titleAgent()).toBe(faraway.id);
  await press("Tab");
  expect(titleAgent()).toBe(scout.id);

  // Its room row while the list is walked: back to the room.
  await click(await roomRow(view, "r1", scout.id));
  expect(titleAgent()).toBe(scout.id);
  expect(markedRows(view)).toEqual([`room:${scout.id}`]);
  await pressShiftTab();
  expect(titleAgent()).toBe(ranger.id);
  view.unmount();
});

it("Back to the chat before a list open walks the room, also when a room step lands on the agent the list was opened on; with its room row folded away, its list row is marked", async () => {
  setSelfUser(RECORD);
  const view = await bootInR1();
  await click(await roomRow(view, "r1", ranger.id));
  await click(listRow(view, "pinned", scout.id));
  expect(markedRows(view)).toEqual([`pinned:${scout.id}`]);

  await press("Escape");
  expect(titleAgent()).toBe(ranger.id);
  expect(markedRows(view)).toEqual([`room:${ranger.id}`]);
  // The room walk reaches Scout, the agent the list was opened on: still the
  // room, so Shift+Tab goes to Ranger (Faraway in the list).
  await press("Tab");
  expect(titleAgent()).toBe(scout.id);
  expect(markedRows(view)).toEqual([`room:${scout.id}`]);
  await pressShiftTab();
  expect(titleAgent()).toBe(ranger.id);
  expect(markedRows(view)).toEqual([`room:${ranger.id}`]);

  // With r1 folded, no room row shows Ranger: its Recent row takes the mark.
  await click(roomHeader(view, "r1"));
  expect(markedRows(view)).toEqual([`recent:${ranger.id}`]);
  view.unmount();
});
