// The office overview and the room view's keys (task 6edb6b07, agreed with
// the worker at the design): the back room and the overview are never open
// together; while the overview shows, the room view's keys (Tab, + - 0) do
// nothing; and the "-" key at the room's smallest zoom opens it. The number
// keys under the overview are in ui/App.overview-digits.dom.test.tsx, the
// tab and Esc in ui/App.overview.dom.test.tsx. The setup is in
// ui/test-support/chat-sidebar-fixture.tsx and overview-fixture.ts.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { activeRoom, backScreen, press, setUpChatSidebarTests } =
  await import("./test-support/chat-sidebar-fixture.tsx");
const { bootIn, clickTab, overview, withReducedMotion } =
  await import("./test-support/overview-fixture.ts");

setUpChatSidebarTests();

it("b over the overview opens the back room and closes the overview", async () => {
  const view = await bootIn("r2");
  await clickTab(view);
  await press("b");
  expect(backScreen(view)).toBe(true);
  expect(overview(view)).toBeNull();
  view.unmount();
});

it("the room view's keys do nothing while the overview shows", async () => {
  // With reduced motion, Esc goes into the room at once.
  await withReducedMotion(async () => {
    const view = await bootIn("r2");
    await clickTab(view);
    // Tab walks the rooms in the room view.
    for (const key of ["Tab", "+", "-", "0"]) {
      await press(key);
      expect({ key, open: overview(view) !== null }).toEqual({
        key,
        open: true,
      });
    }
    await press("Escape");
    expect(activeRoom(view)).toBe("r2");
    view.unmount();
  });
});

it("the - key zooms the room out, and at its smallest zoom opens the overview", async () => {
  const view = await bootIn("r2");
  let presses = 0;
  while (overview(view) === null && presses < 12) {
    await press("-");
    presses++;
  }
  expect(overview(view)).not.toBeNull();
  // The first press zooms the room out; the overview needs the floor first.
  expect(presses).toBeGreaterThan(1);
  view.unmount();
});
