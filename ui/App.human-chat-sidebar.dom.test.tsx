// The desktop sidebar's Members section (task 019e4d7c), through the real App,
// store and socket shim: Members chat, then a row per other member, newest
// chat first, like a chat app (task b2889127; Nil, 2026-11-12: "Do members
// reorder based on most recent chat, like a chat app? I think they should"),
// then the members with no chat by name. A read or a sign-in never moves a
// row. An owner's settings button opens Settings on that member, and the
// Members chat row opens that chat full screen from a page over a chat.
// ui/App.human-chat-open.dom.test.tsx holds what a row opens: its chat full
// screen in the main pane, in place of an agent chat. The setup is in
// ui/test-support/chat-sidebar-fixture.tsx.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act } = await import("@testing-library/react");
const { shimEmit } = await import("./ws.ts");
const {
  boot,
  chatOpen,
  click,
  memberWire,
  openFirstDesk,
  press,
  setMemberDms,
  setMembers,
  setOnline,
  setRole,
  setRoomChats,
  setUpChatSidebarTests,
} = await import("./test-support/chat-sidebar-fixture.tsx");
type View = import("./test-support/chat-sidebar-fixture.tsx").View;

setUpChatSidebarTests();

// Ann has no chat; Bea, Cid and Dan have one; Cid has 2 unread; Eve is online
// and has no chat; Zed was removed and has a chat. "member" (u1) is the
// signed-in member and gets no row.
function seedOffice(): void {
  setMembers([
    memberWire("u2", "Ann"),
    memberWire("u3", "Bea"),
    memberWire("u4", "Cid"),
    memberWire("u5", "Dan"),
    memberWire("u6", "Eve"),
  ]);
  setOnline(["u1", "u6"]);
  const chat = (peerId: string, peerName: string, lastAt: number) => ({
    peerId,
    peerName,
    removed: false,
    readPointer: null,
    unread: 0,
    lastAt,
  });
  setMemberDms([
    chat("u3", "Bea", 100),
    { ...chat("u4", "Cid", 50), unread: 2 },
    chat("u5", "Dan", 200),
    { ...chat("u9", "Zed", 10), removed: true },
  ]);
}

const memberRow = (view: View, id: string) =>
  view.container.querySelector<HTMLButtonElement>(
    `nav[data-chat-sidebar] button[data-sidebar-member="${id}"]`,
  );
const memberRowIds = (view: View) =>
  [
    ...view.container.querySelectorAll(
      "nav[data-chat-sidebar] button[data-sidebar-member]",
    ),
  ].map((row) => row.getAttribute("data-sidebar-member"));
const humanChat = (view: View) =>
  view.container
    .querySelector("[data-human-chat]")
    ?.getAttribute("data-human-chat") ?? null;

it("lists each other member under Members, and no room chat there: newest chat first (sent or received), then the name; unread and online never move a row", async () => {
  seedOffice();
  const view = await boot();
  const section = view.container.querySelector("[data-sidebar-members]");
  expect(section).not.toBeNull();
  // Document order: the section header, then the member rows. The room chats
  // left Members for their rooms' sections (task 5b055cf3).
  const order = [
    ...view.container.querySelectorAll(
      "[data-sidebar-members], [data-sidebar-member]",
    ),
  ].map((el) => el.getAttribute("data-sidebar-member") ?? "header");
  expect(
    section?.parentElement?.querySelectorAll("[data-sidebar-nav='room-chat']")
      .length,
  ).toBe(0);
  expect(order).toEqual(["header", "u5", "u3", "u4", "u9", "u2", "u6"]);
  expect(memberRow(view, "u4")?.textContent).toContain("Cid");
  expect(
    memberRow(view, "u4")?.querySelector("[data-sidebar-badge]")?.textContent,
  ).toContain("2");
  expect(
    memberRow(view, "u5")?.querySelector("[data-sidebar-badge]") ?? null,
  ).toBeNull();
  // Only Zed's row is a removed member's; only Eve's is online.
  expect(
    memberRowIds(view).filter((id) =>
      memberRow(view, id!)!.hasAttribute("data-removed"),
    ),
  ).toEqual(["u9"]);
  expect(
    memberRowIds(view).filter((id) =>
      memberRow(view, id!)!.hasAttribute("data-online"),
    ),
  ).toEqual(["u6"]);
  // A member who is not an owner gets no settings button.
  expect(
    view.container.querySelectorAll("[data-sidebar-member-settings]").length,
  ).toBe(0);

  // A first message from Ann makes her chat, unread, at the top.
  await act(async () => {
    shimEmit({
      type: "dm_message",
      peerId: "u2",
      message: {
        id: "202611-000000a1",
        kind: "user",
        userId: "u2",
        userName: "Ann",
        timestamp: 300,
        content: "hello",
        attachments: [],
      },
    } as never);
  });
  expect(memberRowIds(view)).toEqual(["u2", "u5", "u3", "u4", "u9", "u6"]);
  expect(
    memberRow(view, "u2")?.querySelector("[data-sidebar-badge]")?.textContent,
  ).toContain("1");

  // Reading Cid's chat clears its unread and does not move its row.
  await act(async () => {
    shimEmit({
      type: "dm_read",
      peerId: "u4",
      readPointer: null,
      unread: 0,
    } as never);
  });
  expect(
    memberRow(view, "u4")?.querySelector("[data-sidebar-badge]") ?? null,
  ).toBeNull();
  expect(memberRowIds(view)).toEqual(["u2", "u5", "u3", "u4", "u9", "u6"]);

  // A message the member sends moves that chat to the top too.
  await act(async () => {
    shimEmit({
      type: "dm_message",
      peerId: "u4",
      message: {
        id: "202611-000000a2",
        kind: "user",
        userId: "u1",
        userName: "member",
        timestamp: 400,
        content: "hi Cid",
        attachments: [],
      },
    } as never);
  });
  expect(memberRowIds(view)).toEqual(["u4", "u2", "u5", "u3", "u9", "u6"]);
});

// The office's online count moved from the room tab bar to the Members header
// (task 5799ea81; Nil at sign-off of 76e081d5: "find a new home for it"). It
// is the office aggregate, totalOnlineUsers (self included), the number the
// members chat header shows; not the count of rows or of online rows.
const onlineCount = (view: View) =>
  view.container.querySelector(
    "[data-sidebar-members] [data-sidebar-online-count]",
  );
const digits = (el: Element | null) => el?.textContent?.match(/\d+/g) ?? null;

it("the Members header shows the office's online count, open or collapsed, and follows presence", async () => {
  seedOffice();
  setOnline(["u1", "u3", "u6"]);
  const view = await boot();
  // 6 member rows, 2 of them online, 3 members online in the office.
  expect(memberRowIds(view).length).toBe(6);
  expect(
    memberRowIds(view).filter((id) =>
      memberRow(view, id!)!.hasAttribute("data-online"),
    ).length,
  ).toBe(2);
  expect(digits(onlineCount(view))).toEqual(["3"]);

  // Collapsed: the rows go, the count stays.
  await click(view.container.querySelector("[data-sidebar-members]"));
  expect(memberRowIds(view).length).toBe(0);
  expect(digits(onlineCount(view))).toEqual(["3"]);

  // A new presence list sets the number; an empty office draws none.
  await act(async () => {
    shimEmit({
      type: "presence_list",
      entries: [],
      totalOnlineUsers: 4,
      onlineUserIds: ["u1", "u2", "u3", "u6"],
    } as never);
  });
  expect(digits(onlineCount(view))).toEqual(["4"]);
  await act(async () => {
    shimEmit({
      type: "presence_list",
      entries: [],
      totalOnlineUsers: 0,
      onlineUserIds: [],
    } as never);
  });
  expect(view.container.querySelector("[data-sidebar-members]")).not.toBeNull();
  expect(onlineCount(view)).toBeNull();
});

it("an owner gets a settings button on each live member's row, which opens Settings on that member", async () => {
  seedOffice();
  setRole("owner");
  const view = await boot();
  const gears = [
    ...view.container.querySelectorAll("[data-sidebar-member-settings]"),
  ].map((g) => g.getAttribute("data-sidebar-member-settings"));
  expect(gears.sort()).toEqual(["u2", "u3", "u4", "u5", "u6"]);
  // Reachable by keyboard.
  const beaGear = view.container.querySelector<HTMLElement>(
    '[data-sidebar-member-settings="u3"]',
  )!;
  expect(beaGear.tabIndex).toBeGreaterThanOrEqual(0);

  await click(beaGear);
  const detail = view.container.querySelector(
    "[data-testid='settings-content']",
  );
  expect(detail).not.toBeNull();
  expect(
    view.container.querySelector('[aria-current="true"]')?.textContent,
  ).toContain("Bea");
  expect(humanChat(view)).toBeNull();
});

it("a room's chat row, from a page over a chat, opens that room's chat full screen with no page or agent chat left", async () => {
  const view = await boot();
  await openFirstDesk(view);
  await press("t");
  const row = () =>
    view.container.querySelector<HTMLButtonElement>(
      'nav[data-chat-sidebar] button[data-sidebar-nav="room-chat"][data-room-chat="r1"]',
    );
  await click(row());
  expect({
    chat: humanChat(view),
    agentChat: chatOpen(view),
    tasks: view.container.querySelector("[data-tasks-page]") !== null,
    current: row()?.getAttribute("aria-current"),
  }).toEqual({
    chat: "room:r1",
    agentChat: false,
    tasks: false,
    current: "page",
  });
});

it("the collapsed sidebar's open button shows a dot while a human chat has unread", async () => {
  seedOffice();
  const view = await boot();
  await click(memberRow(view, "u3"));
  expect(view.container.querySelector("[data-sidebar-unread-dot]")).toBeNull();
  await click(view.container.querySelector("button[data-sidebar-collapse]"));
  // Cid's 2 unread.
  expect(
    view.container.querySelector("[data-sidebar-unread-dot]"),
  ).not.toBeNull();

  // Cid's chat read on another device: no unread anywhere, no dot.
  await act(async () => {
    shimEmit({
      type: "dm_read",
      peerId: "u4",
      readPointer: "202611-00000009",
      unread: 0,
    } as never);
  });
  expect(view.container.querySelector("[data-sidebar-unread-dot]")).toBeNull();
});

// Task 5b055cf3: each room the member sees has a room chat row first in its
// section, with that chat's unread badge. A hidden room (r9: its summary
// comes, it is not in the member's rooms) has no row and counts nowhere.
it("puts a room chat row first in each open room section and in the Lobby section, with its badge; a hidden room has none", async () => {
  setRoomChats({ lobby: 1, r1: 4, r2: 0, r9: 7 });
  const view = await boot();
  const rows = () =>
    [
      ...view.container.querySelectorAll<HTMLElement>(
        'nav[data-chat-sidebar] [data-sidebar-nav="room-chat"]',
      ),
    ].map((row) => ({
      room: row.getAttribute("data-room-chat"),
      badge:
        row.querySelector("[data-sidebar-badge]")?.textContent?.trim() ?? null,
    }));
  // The open sections: r1 (the room in view) and the Lobby.
  expect(rows()).toEqual([
    { room: "r1", badge: "4" },
    { room: "lobby", badge: "1" },
  ]);
  // First in its section: the first row after the room's header (the
  // header's own action buttons are not rows).
  const header = view.container.querySelector(
    'nav[data-chat-sidebar] button[data-sidebar-room="r1"]',
  );
  const rowButtons = [
    ...view.container.querySelectorAll(
      "nav[data-chat-sidebar] button.chat-sidebar-row",
    ),
  ];
  const next = rowButtons[rowButtons.findIndex((b) => b === header) + 1];
  expect(next?.getAttribute("data-room-chat")).toBe("r1");
  // r2's section, opened, shows its row with no badge.
  await click(
    view.container.querySelector<HTMLButtonElement>(
      'nav[data-chat-sidebar] button[data-sidebar-room="r2"]',
    ),
  );
  expect(rows().map((r) => r.room)).toContain("r2");
  expect(rows().find((r) => r.room === "r2")?.badge).toBeNull();
  expect(rows().some((r) => r.room === "r9")).toBe(false);
});
