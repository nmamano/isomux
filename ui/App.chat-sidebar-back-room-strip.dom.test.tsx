// The back room strip's link to the front (task 4f70fda4; Nil: "In the back
// room of Isomux. Go to the [front]."). The strip shows in a back agent's
// chat only where no sidebar shows: a desktop with the sidebar hidden, and a
// phone. Its link leaves the chat (and a back room screen) for the back
// agent's room's front office view, as that room's show-room button does
// (ui/App.chat-sidebar-show-room.dom.test.tsx): the browser history ends on
// the load entry. The strip itself is in
// ui/log-view/BackRoomStrip.dom.test.tsx; the setup in
// ui/test-support/chat-sidebar-fixture.tsx.

import { afterEach, expect, it, spyOn } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act } = await import("@testing-library/react");
const {
  LOAD_ENTRY,
  activeRoom,
  backScreen,
  backbencher,
  boot,
  bootPhone,
  chatOpen,
  click,
  goBack,
  openBackAgent,
  setUpChatSidebarTests,
  sidebar,
} = await import("./test-support/chat-sidebar-fixture.tsx");
type View = import("./test-support/chat-sidebar-fixture.tsx").View;

setUpChatSidebarTests();

let backSpy: ReturnType<typeof spyOn> | null = null;
afterEach(() => {
  backSpy?.mockRestore();
  backSpy = null;
});
/** happy-dom fires popstate inside history.back(); a browser fires it later.
 *  Defer it as a browser does, so the room the link sets must survive the
 *  popstate that lands after it. */
function deferBack(): void {
  const realBack = window.history.back.bind(window.history);
  backSpy = spyOn(window.history, "back").mockImplementation(() => {
    setTimeout(realBack, 0);
  });
}
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const frontLink = (view: View) =>
  view.container.querySelector<HTMLButtonElement>(
    "[data-back-room-strip] button",
  );

it("the back room strip's front link, with the sidebar hidden, shows the back agent's room's front office", async () => {
  deferBack();
  const view = await boot();
  await openBackAgent(view, "r2", backbencher.id);
  await click(
    view.container.querySelector(
      "nav[data-chat-sidebar] button[data-sidebar-collapse]",
    ),
  );
  expect(sidebar(view)).toBeNull();
  await click(frontLink(view));
  await settle();
  expect({
    chat: chatOpen(view),
    back: backScreen(view),
    room: activeRoom(view),
    entry: window.history.state,
  }).toEqual({ chat: false, back: false, room: "r2", entry: LOAD_ENTRY });
  await goBack();
  expect({ chat: chatOpen(view), room: activeRoom(view) }).toEqual({
    chat: false,
    room: "r2",
  });
});

it("on a phone, the back room strip's front link shows the back agent's room's front office", async () => {
  deferBack();
  const view = await bootPhone();
  const inDrawer = (selector: string) =>
    view.baseElement.querySelector<HTMLButtonElement>(
      `[data-phone-sidebar] nav[data-chat-sidebar] ${selector}`,
    );
  const drawer = () => view.baseElement.querySelector("[data-phone-sidebar]");
  await click(view.baseElement.querySelector("button[data-show-sidebar]"));
  if (
    inDrawer('button[data-sidebar-room="r2"]')?.getAttribute(
      "aria-expanded",
    ) !== "true"
  )
    await click(inDrawer('button[data-sidebar-room="r2"]'));
  if (
    inDrawer('button[data-sidebar-back-room="r2"]')?.getAttribute(
      "aria-expanded",
    ) !== "true"
  )
    await click(inDrawer('button[data-sidebar-back-room="r2"]'));
  await click(inDrawer(`button[data-sidebar-agent="${backbencher.id}"]`));
  await settle();
  expect({ chat: chatOpen(view), drawer: drawer() !== null }).toEqual({
    chat: true,
    drawer: false,
  });
  await click(frontLink(view));
  await settle();
  expect({
    chat: chatOpen(view),
    back: backScreen(view),
    room: activeRoom(view),
    entry: window.history.state,
    drawer: drawer() !== null,
  }).toEqual({
    chat: false,
    back: false,
    room: "r2",
    entry: LOAD_ENTRY,
    drawer: false,
  });
  await goBack();
  expect({ chat: chatOpen(view), room: activeRoom(view) }).toEqual({
    chat: false,
    room: "r2",
  });
});
