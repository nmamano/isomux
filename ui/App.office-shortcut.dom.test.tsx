// The "o" shortcut (Nil, 2026-12-17): the keyboard for the sidebar's Office
// row. From an agent's chat it goes to the room view the agent sits in, and
// it stays out of the way while you type. A back agent, a page and a member's
// chat are in ui/App.office-shortcut-back.dom.test.tsx, because the 5 s cap is
// per file. The rule itself is in ui/routes.test.ts, with Settings on top (a
// Settings render costs too much of the cap); these files prove App's wiring.
// The setup is in ui/test-support/chat-sidebar-fixture.tsx.

import { afterEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act } = await import("@testing-library/react");
const { saveView } = await import("./view-persistence.ts");
const {
  LOAD_ENTRY,
  activeRoom,
  backScreen,
  boot,
  chatOpen,
  goBack,
  openFirstDesk,
  press,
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

let typingField: HTMLTextAreaElement | null = null;
afterEach(() => {
  typingField?.remove();
  typingField = null;
});

const tasksOpen = (view: View) =>
  view.container.querySelector("[data-tasks-page]") !== null;
const humanChat = (view: View) =>
  view.container
    .querySelector("[data-human-chat]")
    ?.getAttribute("data-human-chat") ?? null;

async function key(
  key: string,
  init: KeyboardEventInit = {},
  from: EventTarget = window,
): Promise<void> {
  await act(async () => {
    from.dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        ...init,
      }),
    );
  });
}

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

it("from a front agent's chat, or a page over it, goes to the front of the agent's room; not while typing, with a modifier, or for Shift+O", async () => {
  const view = await bootInR1();
  await openFirstDesk(view);
  typingField = document.createElement("textarea");
  document.body.appendChild(typingField);
  await key("o", {}, typingField);
  for (const mod of ["metaKey", "ctrlKey", "altKey"] as const)
    await key("o", { [mod]: true });
  await key("O", { shiftKey: true });
  expect(chatOpen(view)).toBe(true);
  await press("o");
  await expectFrontOffice(view, "r1");

  await openFirstDesk(view);
  await press("t");
  expect(tasksOpen(view)).toBe(true);
  await press("o");
  await expectFrontOffice(view, "r1");
});
