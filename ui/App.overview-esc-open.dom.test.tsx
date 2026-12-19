// Esc in a room opens the office overview (task 6edb6b07, Nil's look
// feedback, agreed with the worker): only from the front of a room, only
// when nothing else takes that Esc (a page, a menu, a text field), and never
// in the back room or the landing-page embed. One press does one thing.
// Esc over the overview is in ui/App.overview.dom.test.tsx. The setup is in
// ui/test-support/chat-sidebar-fixture.tsx and overview-fixture.ts.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent } = await import("@testing-library/react");
const { DEMO_FEATURES } = await import("../shared/features.ts");
const { saveView } = await import("./view-persistence.ts");
const {
  activeRoom,
  backScreen,
  boot,
  chatOpen,
  faraway,
  press,
  setUpChatSidebarTests,
} = await import("./test-support/chat-sidebar-fixture.tsx");
const { bootIn, overview, withReducedMotion } =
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

it("Esc in a room opens the overview, and Esc again goes back to the room", async () => {
  // With reduced motion, the second Esc goes into the room at once; the
  // flight back is in ui/App.overview.dom.test.tsx.
  await withReducedMotion(async () => {
    const view = await bootIn("r2");
    await escape();
    expect(overview(view)).not.toBeNull();
    expect(window.location.pathname).toBe("/overview");
    await escape();
    expect(overview(view)).toBeNull();
    expect(activeRoom(view)).toBe("r2");
    view.unmount();
  });
});

it("Esc over a page, an agent's menu or a dialog in a room closes only that", async () => {
  const view = await bootIn("r2");
  await press("a");
  expect(window.location.pathname).toBe("/apps");
  await escape();
  expect(window.location.pathname).toBe("/");
  expect(overview(view)).toBeNull();

  await act(async () =>
    fireEvent.contextMenu(
      view.container.querySelector(
        `nav[data-chat-sidebar] button[data-sidebar-agent="${faraway.id}"]`,
      )!,
      { clientX: 60, clientY: 200 },
    ),
  );
  const menu = () =>
    view.baseElement.querySelector(`[data-agent-menu="${faraway.id}"]`);
  expect(menu()).not.toBeNull();
  await escape();
  expect({ menu: menu() !== null, overview: overview(view) !== null }).toEqual({
    menu: false,
    overview: false,
  });

  // The pet's picker, a dialog whose own Escape listener leaves the key's
  // default alone.
  await act(async () => {
    fireEvent.click(
      view.container.querySelector(
        '[data-floor-scene] [data-turn-anchor="120,470"]',
      )!,
    );
  });
  const picker = () => view.baseElement.querySelector('[role="dialog"]');
  expect(picker()).not.toBeNull();
  await escape();
  expect({
    picker: picker() !== null,
    overview: overview(view) !== null,
  }).toEqual({ picker: false, overview: false });

  // The enabling condition: with nothing open, the same key opens it.
  await escape();
  expect(overview(view)).not.toBeNull();
  view.unmount();
});

it("Esc in a text field or in the back room leaves the overview shut", async () => {
  const view = await bootIn("r2");
  // A text field of the room view: the key is the field's.
  const field = document.createElement("input");
  view.container.appendChild(field);
  field.focus();
  await act(async () => {
    fireEvent.keyDown(field, { key: "Escape", bubbles: true });
  });
  expect(overview(view)).toBeNull();
  field.remove();

  await press("b");
  expect(backScreen(view)).toBe(true);
  await escape();
  expect(overview(view)).toBeNull();
  view.unmount();
});

it("Esc in the landing-page embed leaves the overview shut, and the room's keys still work", async () => {
  saveView("member", {
    roomId: "r2",
    agentId: null,
    panel: null,
    lobby: false,
  });
  const view = await boot({ ...DEMO_FEATURES, embed: true });
  await escape();
  expect(overview(view)).toBeNull();
  // The embed never draws the overview; an Esc that marked it open would
  // still turn off the room's keys. Faraway sits at r2's desk 0.
  await press("1");
  expect(chatOpen(view)).toBe(true);
  view.unmount();
});
