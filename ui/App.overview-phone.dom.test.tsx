// On a phone, a one-finger drag across the office overview pans the overview
// (task 6edb6b07, agreed at the design: the overview sits beside the room
// view's container, not in it). In the mock it sat inside the container, so
// the room view's swipe took the drag, switched to the next room and closed
// the overview.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act } = await import("@testing-library/react");
const { activeRoom, setUpChatSidebarTests } =
  await import("./test-support/chat-sidebar-fixture.tsx");
const { bootIn, clickTab, overview, withReducedMotion } =
  await import("./test-support/overview-fixture.ts");

setUpChatSidebarTests();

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

async function swipeLeft(target: Element): Promise<void> {
  await finger(target, "touchstart", 300, 300);
  await finger(target, "touchmove", 150, 300);
  await finger(target, "touchend", 50, 300);
}

it("a one-finger swipe across the overview on a phone does not switch the room", async () => {
  const view = await bootIn("r1", { phone: true });
  // The same swipe on the room view walks to the next room: the swipe works
  // in this harness.
  await swipeLeft(view.container.querySelector("[data-floor-view]")!);
  expect(activeRoom(view)).toBe("r2");

  // With reduced motion, the tab goes back into the room at once.
  await withReducedMotion(async () => {
    await clickTab(view);
    await swipeLeft(overview(view)!);
    expect(overview(view)).not.toBeNull();
    await clickTab(view);
    expect(activeRoom(view)).toBe("r2");
  });
  view.unmount();
});
