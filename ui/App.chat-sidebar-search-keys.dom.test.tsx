// The sidebar search field's keys (task 0f0b78ea): the arrows move a
// highlight over the hits, Enter opens the highlighted one, Escape clears the
// query and then leaves the field, never closing the chat under it, and keys
// that confirm an input method's pick do nothing. Opening hits is in
// ui/App.chat-sidebar-search-open.dom.test.tsx. The 5 s cap is per file. The
// setup and the agreed hooks are in ui/test-support/chat-sidebar-fixture.tsx.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act } = await import("@testing-library/react");
const {
  SEARCH_AGENTS,
  boot,
  chatOpen,
  currentRows,
  listsShown,
  openFirstDesk,
  searchActive,
  searchField,
  searchHits,
  searchKey,
  setAgents,
  setUpChatSidebarTests,
  typeSearch,
} = await import("./test-support/chat-sidebar-fixture.tsx");
const { frame } = await import("./test-support/office-shape-fixture.tsx");

setUpChatSidebarTests();

it("the first hit is highlighted; the arrows move the highlight, held at both ends, and Enter opens the highlighted hit", async () => {
  setAgents(SEARCH_AGENTS);
  const view = await boot();

  await typeSearch(view, "scout");
  expect(searchHits(view)).toEqual(["a1", "a5", "a4"]);
  expect(searchActive(view)).toEqual(["a1"]);

  // The arrows keep the caret where it is.
  expect(await searchKey(view, "ArrowUp")).toBe(false);
  expect(searchActive(view)).toEqual(["a1"]);
  expect(await searchKey(view, "ArrowDown")).toBe(false);
  expect(searchActive(view)).toEqual(["a5"]);
  await searchKey(view, "ArrowDown");
  await searchKey(view, "ArrowDown");
  expect(searchActive(view)).toEqual(["a4"]);
  await searchKey(view, "ArrowUp");
  expect(searchActive(view)).toEqual(["a5"]);

  await searchKey(view, "Enter");
  expect(chatOpen(view)).toBe(true);
  expect(currentRows(view)).toEqual(["a5"]);
});

it("a new query highlights its first hit again, and when the hits shrink the highlight stays on a hit", async () => {
  setAgents(SEARCH_AGENTS);
  const view = await boot();

  await typeSearch(view, "scout");
  await searchKey(view, "ArrowDown");
  await searchKey(view, "ArrowDown");
  expect(searchActive(view)).toEqual(["a4"]);
  await typeSearch(view, "scou");
  expect(searchActive(view)).toEqual(["a1"]);

  // The last hit, Far Scout, leaves the office while it is highlighted.
  await searchKey(view, "ArrowDown");
  await searchKey(view, "ArrowDown");
  expect(searchActive(view)).toEqual(["a4"]);
  await frame({ type: "agent_removed", agentId: "a4", roomId: "r2" });
  expect(searchHits(view)).toEqual(["a1", "a5"]);
  expect(searchActive(view)).toEqual(["a5"]);
  await searchKey(view, "Enter");
  expect(currentRows(view)).toEqual(["a5"]);
});

it("Escape clears the query and keeps the open chat; a second Escape leaves the field and still keeps the chat", async () => {
  setAgents(SEARCH_AGENTS);
  const view = await boot();
  await openFirstDesk(view);
  await act(async () => searchField(view).focus());

  await typeSearch(view, "far");
  expect(searchHits(view)).toEqual(["a4"]);
  await searchKey(view, "Escape");
  expect(searchField(view).value).toBe("");
  expect(listsShown(view)).toBe(true);
  expect(document.activeElement === searchField(view)).toBe(true);
  expect(chatOpen(view)).toBe(true);

  await searchKey(view, "Escape");
  expect(document.activeElement === searchField(view)).toBe(false);
  expect(chatOpen(view)).toBe(true);
  expect(currentRows(view)).toEqual(["a1"]);
});

it("while an input method composes, Enter and the arrows do nothing", async () => {
  setAgents(SEARCH_AGENTS);
  const view = await boot();
  // Enabling condition: the keydown the handler gets says it is composing.
  const seen: boolean[] = [];
  const record = (e: KeyboardEvent) => seen.push(e.isComposing);
  window.addEventListener("keydown", record, true);
  try {
    await typeSearch(view, "scout");
    await searchKey(view, "ArrowDown", { isComposing: true });
    expect(searchActive(view)).toEqual(["a1"]);
    await searchKey(view, "Enter", { isComposing: true });
    expect(chatOpen(view)).toBe(false);
    expect(searchField(view).value).toBe("scout");
  } finally {
    window.removeEventListener("keydown", record, true);
  }
  expect(seen).toEqual([true, true]);

  // The same keys with the pick done do act.
  await searchKey(view, "ArrowDown");
  expect(searchActive(view)).toEqual(["a5"]);
});
