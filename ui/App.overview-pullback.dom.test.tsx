// The office overview's open pulls back from the room only when the member
// comes from the front room view (task 6edb6b07, Nil's look feedback, agreed
// with the worker): not when a page over the overview closes, not at a load
// of /overview, not from the back room. happy-dom lays nothing out, so every
// box measures 0 wide and the open never pulls back; the test gives every
// element a box. A pull-back shows as data-camera="opening" right after the
// open; no pull-back shows "idle" at once. The setup is in
// ui/test-support/chat-sidebar-fixture.tsx and overview-fixture.ts.

import { afterEach, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent } = await import("@testing-library/react");
const { backScreen, press, setUpChatSidebarTests } =
  await import("./test-support/chat-sidebar-fixture.tsx");
const { bootIn, clickTab, overview, overviewTab, wait } =
  await import("./test-support/overview-fixture.ts");

// The camera's flight back into the room on Esc takes about 520 ms; this is
// past it.
const CAMERA_DONE_MS = 700;

setUpChatSidebarTests();

const savedRect = Element.prototype.getBoundingClientRect;
beforeEach(() => {
  Element.prototype.getBoundingClientRect = () =>
    DOMRect.fromRect({ x: 0, y: 0, width: 800, height: 600 });
});
afterEach(() => {
  Element.prototype.getBoundingClientRect = savedRect;
});

/** Escape as a browser sends it: at the focused element, bubbling through
 *  document to window. */
async function escape(): Promise<void> {
  await act(async () => {
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
      bubbles: true,
    });
  });
}

const camera = (view: Parameters<typeof overview>[0]) =>
  overview(view)?.dataset.camera ?? null;

it("the tab in a room pulls back; Esc after a page over the overview does not", async () => {
  const view = await bootIn("r2");
  await clickTab(view);
  expect(camera(view)).toBe("opening");
  await press("a");
  expect(window.location.pathname).toBe("/apps");
  await escape();
  expect(window.location.pathname).toBe("/overview");
  expect(camera(view)).toBe("idle");
  view.unmount();
});

it("a load of /overview does not pull back; the next open from the room does", async () => {
  const view = await bootIn("r2", { path: "/overview" });
  expect(camera(view)).toBe("idle");
  await escape();
  await wait(CAMERA_DONE_MS);
  expect(overview(view)).toBeNull();
  await clickTab(view);
  expect(camera(view)).toBe("opening");
  view.unmount();
});

it("an open from the back room does not pull back", async () => {
  const view = await bootIn("r2");
  await press("b");
  expect(backScreen(view)).toBe(true);
  // The enabling condition: the back room shows the building tab.
  expect(overviewTab(view)).not.toBeNull();
  await clickTab(view);
  expect(camera(view)).toBe("idle");
  view.unmount();
});
