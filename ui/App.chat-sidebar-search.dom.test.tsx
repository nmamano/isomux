// The sidebar's search field (task 0f0b78ea; Nil, 2026-11-30): it finds an
// agent or a member by name and opens the chat. This file holds what the
// results show, the field while the office loads, and the stored lists
// shape; ui/App.chat-sidebar-search-open.dom.test.tsx opens hits,
// ui/App.chat-sidebar-search-keys.dom.test.tsx holds the field's keys, and
// ui/chat-sidebar.test.ts the ranking. The 5 s cap is per file. The setup and
// the agreed hooks are in ui/test-support/chat-sidebar-fixture.tsx.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act } = await import("@testing-library/react");
const { en } = await import("../shared/i18n/en.ts");
const {
  SEARCH_AGENTS,
  agentRow,
  boot,
  chatOpen,
  click,
  listsShown,
  memberWire,
  navRow,
  pageRowsShown,
  searchField,
  searchHitRow,
  searchHits,
  searchResults,
  setAgents,
  setMembers,
  setUpChatSidebarTests,
  typeSearch,
} = await import("./test-support/chat-sidebar-fixture.tsx");
const { loadAll, mount, size } =
  await import("./test-support/office-shape-fixture.tsx");

setUpChatSidebarTests();

it("typing shows the agents whose name matches, ranked, in place of the lists (the page rows stay); a back agent of a folded back room is a hit; clearing the field brings the lists back", async () => {
  setAgents(SEARCH_AGENTS);
  const view = await boot();
  // Enabling condition: r2's back room is folded, so Bench Scout has no row.
  expect(agentRow(view, "a5")).toBeNull();
  expect(listsShown(view)).toBe(true);
  expect(pageRowsShown(view)).toBe(true);
  expect(searchResults(view)).toBeNull();

  await typeSearch(view, "scout");
  expect(searchHits(view)).toEqual(["a1", "a5", "a4"]);
  expect(listsShown(view)).toBe(false);
  // The page rows are not subject to search (Nil, sign-off 2026-11-30).
  expect(pageRowsShown(view)).toBe(true);
  // Typing opens nothing.
  expect(chatOpen(view)).toBe(false);

  await typeSearch(view, "");
  expect(searchResults(view)).toBeNull();
  expect(listsShown(view)).toBe(true);
  expect(pageRowsShown(view)).toBe(true);
  // Still folded: the search opened no section.
  expect(agentRow(view, "a5")).toBeNull();
});

it("the field sits below the page rows and above the lists or the results; a page row opens its page while a query is typed", async () => {
  setAgents(SEARCH_AGENTS);
  const view = await boot();
  const inNav = (selector: string) =>
    view.baseElement.querySelector<HTMLElement>(
      `nav[data-chat-sidebar] ${selector}`,
    );
  // b comes after a in the document, and not inside it.
  const after = (a: Element | null, b: Element | null) =>
    a !== null &&
    b !== null &&
    !a.contains(b) &&
    (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  const top = () => inNav('[data-sidebar-block="top"]');
  const lists = () => inNav('[data-sidebar-block="lists"]');

  expect(after(top(), searchField(view))).toBe(true);
  expect(after(searchField(view), lists())).toBe(true);

  await typeSearch(view, "scout");
  expect(after(top(), searchField(view))).toBe(true);
  expect(after(searchField(view), searchResults(view))).toBe(true);

  await click(navRow(view, "tasks"));
  expect(view.container.querySelector("[data-tasks-page]")).not.toBeNull();
});

it("a hit's second line names its room in place of the topic: the back room for a back agent, the Lobby for the receptionist", async () => {
  setAgents(
    SEARCH_AGENTS.map((a) =>
      a.id === "a1" ? { ...a, topic: "Mapping the trail" } : a,
    ),
  );
  const view = await boot();
  const backRoom = en["office.backRoom.title"];

  await typeSearch(view, "scout");
  const front = searchHitRow(view, "a1")?.textContent ?? "";
  const back = searchHitRow(view, "a5")?.textContent ?? "";
  expect(front).toContain("First room");
  expect(front).not.toContain(backRoom);
  expect(front).not.toContain("Mapping the trail");
  expect(back).toContain("Second room");
  expect(back).toContain(backRoom);

  await typeSearch(view, "front desk");
  expect(searchHits(view)).toEqual(["a6"]);
  expect(searchHitRow(view, "a6")?.textContent ?? "").toContain(
    en["common.lobby"],
  );
});

it("with no hit, the results hold one no-match line and no row", async () => {
  setAgents(SEARCH_AGENTS);
  setMembers([memberWire("u2", "Scout Lee")]);
  const view = await boot();
  const noneLines = () =>
    view.baseElement.querySelectorAll(
      "nav[data-chat-sidebar] [data-sidebar-search-none]",
    ).length;

  await typeSearch(view, "zzz");
  expect(searchResults(view)).not.toBeNull();
  expect(searchHits(view).length).toBe(0);
  expect(noneLines()).toBe(1);

  // A query with hits draws no such line.
  await typeSearch(view, "scout");
  expect(searchHits(view).length).toBe(4);
  expect(noneLines()).toBe(0);
});

it("a page hide during a search keeps the stored lists shape: the results are never measured as the lists", async () => {
  const SHAPE_KEY = "isomux-chat-sidebar-shape";
  setAgents(SEARCH_AGENTS);
  const view = await boot();
  const lists = () =>
    view.baseElement.querySelector<HTMLElement>(
      'nav[data-chat-sidebar] [data-sidebar-block="lists"]',
    )!;
  const pageHide = () =>
    act(async () => {
      window.dispatchEvent(new Event("pagehide"));
    });
  // happy-dom lays nothing out: give the lists block a height, so a measure
  // of it would store a shape.
  const block = lists();
  size(block, 260, 400);

  await typeSearch(view, "scout");
  // The block left the DOM: a block kept and hidden would still measure.
  expect(block.isConnected).toBe(false);
  await pageHide();
  expect(window.localStorage.getItem(SHAPE_KEY)).toBeNull();

  // Enabling condition: with the lists in view, the same page hide stores.
  await typeSearch(view, "");
  size(lists(), 260, 400);
  await pageHide();
  expect(window.localStorage.getItem(SHAPE_KEY)).not.toBeNull();
});

it("the field is disabled until the first full_state, then takes a query", async () => {
  const view = await mount();
  expect(searchField(view).disabled).toBe(true);

  await loadAll();
  expect(searchField(view).disabled).toBe(false);
  // The fixture office's agents are named "Agent <id>".
  await typeSearch(view, "agent a4");
  expect(searchHits(view)).toEqual(["a4"]);
});
