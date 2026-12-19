// Esc over a menu of the tab bar closes only the menu (task 6edb6b07, agreed
// with the worker at the design: Esc closes the office overview only when
// nothing else was open when the key came). The tab bar shows over the
// overview, so its tucked-rooms menu can be open there. Its Escape listener
// is on document, which the key reaches before App's handler on window.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent } = await import("@testing-library/react");
const { ALL_ROOMS, click, setRooms, setSelfUser, setUpChatSidebarTests } =
  await import("./test-support/chat-sidebar-fixture.tsx");
const { bootIn, clickTab, overview, withReducedMotion } =
  await import("./test-support/overview-fixture.ts");

setUpChatSidebarTests();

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

const chipButton = (view: { container: HTMLElement }) =>
  view.container.querySelector<HTMLButtonElement>("[data-tucked-chip] button");

it("Esc with the tucked-rooms menu open over the overview closes only the menu", async () => {
  setRooms(ALL_ROOMS);
  setSelfUser({ tucked: ["r3"] });
  // With reduced motion, Esc goes into the room at once.
  await withReducedMotion(async () => {
    const view = await bootIn("r2");
    await clickTab(view);
    await click(chipButton(view));
    expect(chipButton(view)?.getAttribute("aria-expanded")).toBe("true");
    await escape();
    expect(chipButton(view)?.getAttribute("aria-expanded")).toBe("false");
    expect(overview(view)).not.toBeNull();
    await escape();
    expect(overview(view)).toBeNull();
    view.unmount();
  });
});
