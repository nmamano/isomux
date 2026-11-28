// The office while it loads (task ea29a8e2): until the first full_state, the
// tab bar and the room scene draw dim placeholders in the shape this device
// last drew - a tab per stored tab width, the tucked chip at its width, and
// per stored desk a desk placeholder with its name tag box - and full_state
// replaces them all. The bar draws no online count, loading or loaded (task
// 76e081d5). Hooks and setup:
// ui/test-support/office-shape-fixture.tsx. The parse is in
// ui/office-shape.test.ts; the real layout (the widths matching) is the
// loading check's (scripts/loading-check.sh --warm).

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { setUpChatSidebarTests } =
  await import("./test-support/chat-sidebar-fixture.tsx");
const {
  SHAPE,
  SHAPE_KEY,
  all,
  drawn,
  expected,
  frame,
  fullState,
  mount,
  one,
  selfFrame,
  sessionContext,
  store,
  tabIds,
} = await import("./test-support/office-shape-fixture.tsx");
const { OFFICE_SHAPE_DEFAULT } = await import("./office-shape.ts");

setUpChatSidebarTests();

const follows = (a: Element, b: Element) =>
  (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

it("before full_state draws the stored shape: a tab per width, the tucked chip, a desk placeholder per desk; full_state replaces them all", async () => {
  // Stored before task 76e081d5, with the online chip's width: the shape
  // still draws, and nothing in place of the chip.
  store({ ...SHAPE, online: 130 });
  const view = await mount();
  await frame(sessionContext);

  expect(drawn(view)).toEqual(expected(SHAPE));
  // Placeholders only: hidden from assistive tech, nothing to click, no real
  // tab, no desk.
  for (const el of all(
    view,
    "[data-room-tab-placeholder], [data-tucked-placeholder]",
  )) {
    expect(el.getAttribute("aria-hidden")).toBe("true");
    expect(el.querySelectorAll("button, a, input, [tabindex]").length).toBe(0);
  }
  expect(all(view, "[data-room-tab-button]").length).toBe(0);
  expect(all(view, "[data-desk-tag]").length).toBe(0);
  expect(all(view, "[data-online-placeholder]").length).toBe(0);
  // The tab placeholders sit after the Lobby tab.
  const lobby = one(view, "[data-lobby-tab]")!;
  for (const el of all(view, "[data-room-tab-placeholder]")) {
    expect(follows(lobby, el)).toBe(true);
  }

  // The member's own record does not end the wait; full_state does: the real
  // bar and desks, no placeholder left.
  await frame(selfFrame(["r3"]));
  expect(drawn(view)).toEqual(expected(SHAPE));
  await frame(fullState);
  expect(all(view, "[data-room-tab-placeholder]").length).toBe(0);
  expect(all(view, "[data-tucked-placeholder]").length).toBe(0);
  expect(all(view, "[data-desk-placeholder]").length).toBe(0);
  expect(tabIds(view)).toEqual(["r1", "r2"]);
  expect(one(view, "[data-tucked-chip]")).not.toBeNull();
  expect(
    all(view, "[data-desk-tag]")
      .map((el) => el.getAttribute("data-desk-tag"))
      .sort(),
  ).toEqual(["0", "1"]);
});

// Nil, 2026-11-28: the "N online members" count does not belong in the room
// bar. The count is distinct (37 here) so no tab label can hold it.
it("draws no online count in the tab bar when members are online", async () => {
  const view = await mount();
  await frame(sessionContext);
  await frame(selfFrame([]));
  await frame(fullState);
  const ids = Array.from({ length: 37 }, (_, i) => `u${i}`);
  await frame({
    type: "presence_list",
    entries: [],
    totalOnlineUsers: ids.length,
    onlineUserIds: ids,
  });
  const bar = one(view, "[data-room-tab-bar]");
  expect(bar).not.toBeNull();
  // The bar is loaded: real tabs, no placeholder.
  expect(tabIds(view).length).toBeGreaterThan(0);
  expect(bar!.textContent).not.toContain("37");
  expect(bar!.querySelectorAll("[data-online-chip]").length).toBe(0);
});

it("with a broken stored value draws the default shape, without an error", async () => {
  for (const raw of [
    "{not json",
    JSON.stringify({ ...SHAPE, desks: [{ desk: 0, w: -1, h: 1 }] }),
  ]) {
    window.localStorage.setItem(SHAPE_KEY, raw);
    const view = await mount();
    await frame(sessionContext);
    expect(drawn(view), raw.slice(0, 20)).toEqual(
      expected(OFFICE_SHAPE_DEFAULT),
    );
    view.unmount();
  }
});
