// The number keys under the office overview (task 6edb6b07, Nil's look
// feedback, agreed with the worker): 1-9 go into that place, 1 the Lobby,
// then the rooms in the overview's order, the same way as a click; never a
// desk's chat, as the same keys open in the room view. With reduced motion
// the overview opens and goes into a room at once, so no test waits for the
// camera; the flight itself is in OfficeOverview-camera.dom.test.tsx. The
// setup is in ui/test-support/chat-sidebar-fixture.tsx and
// overview-fixture.ts.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act } = await import("@testing-library/react");
const { activeRoom, chatOpen, press, setUpChatSidebarTests } =
  await import("./test-support/chat-sidebar-fixture.tsx");
const { bootIn, clickTab, lobbyShowing, overview, withReducedMotion } =
  await import("./test-support/overview-fixture.ts");

setUpChatSidebarTests();

it("a number key goes into its place: 1 the Lobby, 2 the first room; not a desk's chat", async () => {
  await withReducedMotion(async () => {
    // Faraway sits at r2's desk 0: "1" in the room view opens its chat.
    const view = await bootIn("r2");
    await clickTab(view);
    await press("2");
    expect(overview(view)).toBeNull();
    expect(activeRoom(view)).toBe("r1");
    await clickTab(view);
    await press("1");
    expect(overview(view)).toBeNull();
    expect(lobbyShowing(view)).toBe(true);
    expect(chatOpen(view)).toBe(false);
    view.unmount();
  });
});

it("a number key past the last place, or with a modifier, does nothing", async () => {
  await withReducedMotion(async () => {
    // Three places: the Lobby, r1 and r2.
    const view = await bootIn("r2");
    await clickTab(view);
    await press("4");
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "2",
          ctrlKey: true,
          bubbles: true,
        }),
      );
    });
    expect(overview(view)).not.toBeNull();
    // The enabling condition: a plain "2" in the same overview goes in.
    await press("2");
    expect(overview(view)).toBeNull();
    expect(activeRoom(view)).toBe("r1");
    view.unmount();
  });
});
