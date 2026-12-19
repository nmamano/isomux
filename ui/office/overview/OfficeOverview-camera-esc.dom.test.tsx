// The office overview's camera (task 6edb6b07, agreed with the worker at the
// design): Esc during the flight into a room closes the overview and opens
// nothing. The flight itself is in OfficeOverview-camera.dom.test.tsx. The
// setup is in
// ui/test-support/chat-sidebar-fixture.tsx and overview-fixture.ts.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "../../test-support/dom.ts";

setUpDomTestFile();

const { activeRoom, press, setUpChatSidebarTests } =
  await import("../../test-support/chat-sidebar-fixture.tsx");
const { bootIn, clickRoom, clickTab, overview, wait } =
  await import("../../test-support/overview-fixture.ts");

setUpChatSidebarTests();

// The camera's pull back on open and its flight into a room take about
// 520 ms; this is past both.
const CAMERA_DONE_MS = 700;

it("Esc during the flight closes the overview and opens nothing", async () => {
  const view = await bootIn("r2");
  await clickTab(view);
  await wait(CAMERA_DONE_MS);
  await clickRoom(view, "r1");
  expect(overview(view)).not.toBeNull();
  await press("Escape");
  expect(overview(view)).toBeNull();
  await wait(CAMERA_DONE_MS);
  expect(activeRoom(view)).toBe("r2");
  view.unmount();
});
