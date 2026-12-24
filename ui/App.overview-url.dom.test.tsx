// The office overview's address (task 6edb6b07, agreed with the worker at the
// design): the store is the truth and the address follows it. While the
// overview shows and nothing deep covers it, the address is /overview; a page
// over it pushes its own entry as today, and leaving the page comes back to
// /overview. A load at /overview opens the overview over the saved room: the
// saved-spot restore, which switches rooms after full_state, must not close
// it. The rule itself is in ui/routes.test.ts (overviewPathFor).

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { activeRoom, goBack, press, setUpChatSidebarTests } =
  await import("./test-support/chat-sidebar-fixture.tsx");
const { bootIn, clickTab, overview, withReducedMotion } =
  await import("./test-support/overview-fixture.ts");

setUpChatSidebarTests();

it("opening the overview writes /overview and closing it writes /", async () => {
  // With reduced motion, the tab goes back into the room at once.
  await withReducedMotion(async () => {
    const view = await bootIn("r2");
    expect(window.location.pathname).toBe("/");
    await clickTab(view);
    expect(window.location.pathname).toBe("/overview");
    await clickTab(view);
    expect(window.location.pathname).toBe("/");
    view.unmount();
  });
});

it("a load at /overview opens the overview over the saved room", async () => {
  // With reduced motion, Esc goes into the room at once.
  await withReducedMotion(async () => {
    const view = await bootIn("r2", { path: "/overview" });
    expect(overview(view)).not.toBeNull();
    expect(window.location.pathname).toBe("/overview");
    await press("Escape");
    expect(overview(view)).toBeNull();
    expect(activeRoom(view)).toBe("r2");
    expect(window.location.pathname).toBe("/");
    view.unmount();
  });
});

it("Back from a page opened over the overview returns to /overview with the overview open", async () => {
  const view = await bootIn("r2");
  await clickTab(view);
  await press("a");
  expect(window.location.pathname).toBe("/apps");
  await goBack();
  expect(window.location.pathname).toBe("/overview");
  expect(overview(view)).not.toBeNull();
  view.unmount();
});
