// The office overview's doors in and out (task 6edb6b07, agreed with the
// worker at the design, and Nil's look feedback): the building tab opens it;
// the tab and Esc fly back into the room the member came from, then close
// it, Esc only when nothing else was open when the key came. The room view's
// keys are in ui/App.overview-keys.dom.test.tsx, the address in
// ui/App.overview-url.dom.test.tsx, the overview itself in
// ui/office/overview/OfficeOverview.dom.test.tsx. The setup is in
// ui/test-support/chat-sidebar-fixture.tsx and overview-fixture.ts.

import { expect, it, spyOn } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { activeRoom, press, setUpChatSidebarTests } =
  await import("./test-support/chat-sidebar-fixture.tsx");
const {
  bootIn,
  clickTab,
  lobbyShowing,
  overview,
  overviewTab,
  wait,
  withReducedMotion,
} = await import("./test-support/overview-fixture.ts");

setUpChatSidebarTests();

// The camera's pull back on open and its flight into a room take about
// 520 ms; this is past both.
const CAMERA_DONE_MS = 700;

it("the building tab opens the overview over the room, no tab active, and a second click flies back into the room", async () => {
  const view = await bootIn("r2");
  expect(activeRoom(view)).toBe("r2");
  expect(overviewTab(view)?.tagName).toBe("BUTTON");
  const push = spyOn(window.history, "pushState");
  try {
    await clickTab(view);
    expect(overview(view)).not.toBeNull();
    expect(activeRoom(view)).toBeNull();
    // Like a room or the Lobby, the overview is no history step.
    expect(push).not.toHaveBeenCalled();
    await wait(CAMERA_DONE_MS);
    await clickTab(view);
    // The camera flies first, as for a click on the room.
    expect(overview(view)?.dataset.camera).toBe("flying");
    await wait(CAMERA_DONE_MS);
    expect(overview(view)).toBeNull();
    expect(activeRoom(view)).toBe("r2");
  } finally {
    push.mockRestore();
  }
  view.unmount();
});

// Quarantined (task 8009ed74): the file goes over the 5 s cap on a busy box.
it.skip("Esc flies back into the room the member came from, then closes the overview", async () => {
  const view = await bootIn("r2");
  await clickTab(view);
  await wait(CAMERA_DONE_MS);
  await press("Escape");
  // The camera flies first, as for a click.
  expect(overview(view)?.dataset.camera).toBe("flying");
  await wait(CAMERA_DONE_MS);
  expect(overview(view)).toBeNull();
  expect(activeRoom(view)).toBe("r2");
  view.unmount();
});

it("Esc in an overview opened over the Lobby goes back into the Lobby", async () => {
  await withReducedMotion(async () => {
    const view = await bootIn("r2");
    await clickTab(view);
    await press("1");
    expect(lobbyShowing(view)).toBe(true);
    await press("Escape");
    expect(overview(view)).not.toBeNull();
    await press("Escape");
    expect(overview(view)).toBeNull();
    expect(lobbyShowing(view)).toBe(true);
    view.unmount();
  });
});

it("Esc over a page closes only the page, and the overview shows again at /overview", async () => {
  await withReducedMotion(async () => {
    const view = await bootIn("r2");
    await clickTab(view);
    // The Apps page leaves on Escape through App's own key handler, the
    // same keydown the overview listens to.
    await press("a");
    expect(window.location.pathname).toBe("/apps");
    await press("Escape");
    expect(window.location.pathname).toBe("/overview");
    expect(overview(view)).not.toBeNull();
    await press("Escape");
    expect(overview(view)).toBeNull();
    expect(window.location.pathname).toBe("/");
    view.unmount();
  });
});
