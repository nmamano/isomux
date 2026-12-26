// The office overview's doors in and out (task 6edb6b07, agreed with the
// worker at the design, and Nil's look feedback): the building tab opens it;
// the tab and Esc fly back into the room the member came from, then close
// it, Esc only when nothing else was open when the key came. The room view's
// keys are in ui/App.overview-keys.dom.test.tsx, the address in
// ui/App.overview-url.dom.test.tsx, the overview itself in
// ui/office/overview/OfficeOverview.dom.test.tsx. The setup is in
// ui/test-support/chat-sidebar-fixture.tsx and overview-fixture.ts.

import { expect, it, jest, spyOn } from "bun:test";
import type { View } from "./test-support/chat-sidebar-fixture.tsx";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act } = await import("@testing-library/react");
const { activeRoom, press, setUpChatSidebarTests } =
  await import("./test-support/chat-sidebar-fixture.tsx");
const {
  bootIn,
  clickTab,
  lobbyShowing,
  overview,
  overviewTab,
  withReducedMotion,
} = await import("./test-support/overview-fixture.ts");

setUpChatSidebarTests();

// The camera's flight into a room takes about 520 ms; this is past it.
const CAMERA_DONE_MS = 700;

/** Starts a flight on fake timers, checks that the camera flies first, and
 *  runs the clock past the flight. The test ends on fake timers; the harness
 *  switches back after it (settleFakeTimers in dom.ts). */
async function flyBack(view: View, start: () => Promise<void>) {
  // happy-dom lays nothing out, so the open has no pull back to wait for.
  expect(overview(view)?.dataset.camera).toBe("idle");
  jest.useFakeTimers();
  await start();
  expect(overview(view)?.dataset.camera).toBe("flying");
  await act(async () => void jest.advanceTimersByTime(CAMERA_DONE_MS));
}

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
    await flyBack(view, () => clickTab(view));
    expect(overview(view)).toBeNull();
    expect(activeRoom(view)).toBe("r2");
  } finally {
    push.mockRestore();
  }
  view.unmount();
});

it("Esc flies back into the room the member came from, then closes the overview", async () => {
  const view = await bootIn("r2");
  await clickTab(view);
  await flyBack(view, () => press("Escape"));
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
