// The office overview's camera (task 6edb6b07, agreed with the worker at the
// design): a click on a room flies into it, then opens it; a click during
// the flight does nothing. Esc during the flight is in
// OfficeOverview-camera-esc.dom.test.tsx. The setup is in
// ui/test-support/chat-sidebar-fixture.tsx and overview-fixture.ts.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "../../test-support/dom.ts";

setUpDomTestFile();

const { activeRoom, setUpChatSidebarTests } =
  await import("../../test-support/chat-sidebar-fixture.tsx");
const { LOBBY_ROOM_ID, bootIn, clickRoom, clickTab, overview, wait } =
  await import("../../test-support/overview-fixture.ts");

setUpChatSidebarTests();

// The camera's pull back on open and its flight into a room take about
// 520 ms; this is past both.
const CAMERA_DONE_MS = 700;

it("the open ends at rest; a click flies into the room, then opens it; another click during the flight does nothing", async () => {
  const view = await bootIn("r2");
  await clickTab(view);
  await wait(CAMERA_DONE_MS);
  // The room names and the hover outline show only at rest.
  expect(overview(view)?.dataset.camera).toBe("idle");
  await clickRoom(view, "r1");
  // The camera flies first.
  expect(overview(view)?.dataset.camera).toBe("flying");
  expect(activeRoom(view)).toBeNull();
  await clickRoom(view, LOBBY_ROOM_ID);
  await wait(CAMERA_DONE_MS);
  expect(overview(view)).toBeNull();
  expect(activeRoom(view)).toBe("r1");
  expect(window.location.pathname).toBe("/");
  view.unmount();
});
