// The "o" shortcut (Nil, 2026-12-17), continued from
// ui/App.office-shortcut.dom.test.tsx: from a back agent's chat it goes to the
// back room of the agent's room, where nothing covers the room view and it
// does nothing; from a page or a member's chat it goes to the room view.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { saveView } = await import("./view-persistence.ts");
const {
  LOAD_ENTRY,
  activeRoom,
  backScreen,
  backbencher,
  boot,
  chatOpen,
  click,
  goBack,
  memberWire,
  openBackAgent,
  press,
  setMemberDms,
  setMembers,
  setUpChatSidebarTests,
} = await import("./test-support/chat-sidebar-fixture.tsx");
type View = import("./test-support/chat-sidebar-fixture.tsx").View;

setUpChatSidebarTests();

/** The office, in the front of r1 (not the lobby), on the load entry. */
async function bootInR1(): Promise<View> {
  saveView("member", {
    roomId: "r1",
    agentId: null,
    panel: null,
    lobby: false,
  });
  const view = await boot();
  expect(activeRoom(view)).toBe("r1");
  return view;
}

const tasksOpen = (view: View) =>
  view.container.querySelector("[data-tasks-page]") !== null;
const humanChat = (view: View) =>
  view.container
    .querySelector("[data-human-chat]")
    ?.getAttribute("data-human-chat") ?? null;

/** The front of `room` with nothing over it, on the load entry, and a Back
 *  brings no chat or page back. */
async function expectFrontOffice(view: View, room: string): Promise<void> {
  expect({
    chat: chatOpen(view),
    human: humanChat(view),
    tasks: tasksOpen(view),
    back: backScreen(view),
    room: activeRoom(view),
    entry: window.history.state,
  }).toEqual({
    chat: false,
    human: null,
    tasks: false,
    back: false,
    room,
    entry: LOAD_ENTRY,
  });
  await goBack();
  expect({
    chat: chatOpen(view),
    human: humanChat(view),
    tasks: tasksOpen(view),
  }).toEqual({ chat: false, human: null, tasks: false });
}

it("from a back agent's chat, goes to its room's back room, where it does nothing; from a page or a member's chat, to the room view", async () => {
  setMembers([memberWire("u3", "Bea")]);
  setMemberDms([]);
  const view = await bootInR1();
  // Backbencher sits in the back room of r2, not the room in view.
  await openBackAgent(view, "r2", backbencher.id);
  await press("o");
  expect({ chat: chatOpen(view), back: backScreen(view) }).toEqual({
    chat: false,
    back: true,
  });
  // Nothing covers the back room now: "o" leaves it open ("b" is the way to
  // the front).
  await press("o");
  expect({ chat: chatOpen(view), back: backScreen(view) }).toEqual({
    chat: false,
    back: true,
  });
  // Back steps out of the back room to its room's front: r2, so the back
  // room was r2's.
  await goBack();
  await expectFrontOffice(view, "r2");

  // A page over the room view.
  await press("t");
  expect(tasksOpen(view)).toBe(true);
  await press("o");
  await expectFrontOffice(view, "r2");

  // A member's chat.
  await click(
    view.container.querySelector(
      'nav[data-chat-sidebar] button[data-sidebar-member="u3"]',
    ),
  );
  expect(humanChat(view)).toBe("u3");
  await press("o");
  await expectFrontOffice(view, "r2");
});
