// What a list walk keeps, and where it starts (task ed329783; Nil,
// 2026-12-08: "Follow where you opened the chat"): a page opened over the
// chat and closed keeps the walk; a walk with no other agent stays put
// rather than walking the room; a folded section is not walked; the phone
// drawer's Pinned rows start it, and the swipe follows it. The walk itself
// is in ui/App.chat-sidebar-cycle-list.dom.test.tsx. The setup is in
// ui/test-support/chat-sidebar-fixture.tsx.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act } = await import("@testing-library/react");
const {
  agentAt,
  backbencher,
  bootInR1,
  bootPhone,
  builder,
  click,
  faraway,
  listRow,
  markedRows,
  navRow,
  press,
  pressShiftTab,
  ranger,
  receptionist,
  scout,
  setAgents,
  setSelfUser,
  setUpChatSidebarTests,
  titleAgent,
} = await import("./test-support/chat-sidebar-fixture.tsx");

setUpChatSidebarTests();

// Pinned: Faraway (r2, alone at r2's desks), Scout (r1). Recent: Ranger
// (r1). The list walk is Faraway, Scout, Ranger.
const RECORD = {
  pinnedAgents: [faraway.id, scout.id],
  recentAgents: [ranger.id],
};

it("a page opened over the chat and closed keeps the list walk", async () => {
  setSelfUser(RECORD);
  const view = await bootInR1();
  await click(listRow(view, "pinned", faraway.id));
  expect(titleAgent()).toBe(faraway.id);

  await click(navRow(view, "asks"));
  expect(navRow(view, "asks")?.getAttribute("aria-current")).toBe("page");
  await press("Escape");
  expect(navRow(view, "asks")?.getAttribute("aria-current")).toBeNull();
  expect(titleAgent()).toBe(faraway.id);
  expect(markedRows(view)).toEqual([`pinned:${faraway.id}`]);
  // Faraway is alone at r2's desks: the room walk would stay.
  await press("Tab");
  expect(titleAgent()).toBe(scout.id);
  view.unmount();
});

/** One finger at (x, y): a touch event of `type` on `target`. */
async function finger(
  target: Element,
  type: "touchstart" | "touchmove" | "touchend",
  x: number,
  y: number,
): Promise<void> {
  const point = { clientX: x, clientY: y, target, identifier: 0 };
  const e = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(e, {
    touches: { value: type === "touchend" ? [] : [point] },
    changedTouches: { value: [point] },
  });
  await act(async () => {
    target.dispatchEvent(e);
  });
}

it("on a phone, a Pinned row in the drawer starts the list walk: the swipe goes to the next listed agent", async () => {
  setSelfUser(RECORD);
  const view = await bootPhone();
  const opener = view.baseElement.querySelector("button[data-show-sidebar]");
  await click(opener);
  await click(listRow(view, "pinned", faraway.id));
  expect(view.baseElement.querySelector("[data-phone-sidebar]")).toBeNull();
  expect(titleAgent()).toBe(faraway.id);

  // Faraway is alone at r2's desks: the room swipe would stay.
  const messages = view.baseElement.querySelector(".chat-messages")!;
  await finger(messages, "touchstart", 300, 300);
  await finger(messages, "touchmove", 150, 300);
  await finger(messages, "touchend", 50, 300);
  expect(titleAgent()).toBe(scout.id);
  view.unmount();
});

it("a list of one: Tab stays on the agent and does not fall back to the room; a folded section is not walked", async () => {
  // Faraway has a room mate, so a fallback to the room would move.
  const mate = agentAt("a9", "r2", 1);
  setAgents([scout, ranger, builder, faraway, mate, backbencher, receptionist]);
  setSelfUser({ pinnedAgents: [faraway.id], recentAgents: [ranger.id] });
  const view = await bootInR1();
  // Recent is folded: only Pinned's Faraway is walked.
  const recentHeader = view.container.querySelector(
    'nav[data-chat-sidebar] button[data-sidebar-section="recent"]',
  );
  await click(recentHeader);
  expect(listRow(view, "recent", ranger.id)).toBeNull();

  await click(listRow(view, "pinned", faraway.id));
  expect(titleAgent()).toBe(faraway.id);
  expect(markedRows(view)).toEqual([`pinned:${faraway.id}`]);
  await press("Tab");
  expect(titleAgent()).toBe(faraway.id);
  await pressShiftTab();
  expect(titleAgent()).toBe(faraway.id);
  view.unmount();
});
