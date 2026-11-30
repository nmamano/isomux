// The sidebar search's hits open their chat (task 0f0b78ea): Enter in the
// field or a click on a hit, for an agent and for a member, and on a phone.
// An open clears the field; the row actions of a hit do not. What the results
// show is in ui/App.chat-sidebar-search.dom.test.tsx, the field's other keys
// in ui/App.chat-sidebar-search-keys.dom.test.tsx. The 5 s cap is per file.
// The setup and the agreed hooks are in
// ui/test-support/chat-sidebar-fixture.tsx.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const {
  SEARCH_AGENTS,
  boot,
  bootPhone,
  chatOpen,
  click,
  currentRows,
  listsShown,
  memberWire,
  searchField,
  searchHitRow,
  searchHits,
  searchKey,
  searchResults,
  setAgents,
  setMembers,
  setUpChatSidebarTests,
  typeSearch,
} = await import("./test-support/chat-sidebar-fixture.tsx");
type View = import("./test-support/chat-sidebar-fixture.tsx").View;

setUpChatSidebarTests();

const humanChat = (view: View) =>
  view.baseElement
    .querySelector("[data-human-chat]")
    ?.getAttribute("data-human-chat") ?? null;

it("Enter opens the first hit's chat and clears the field, and the lists come back", async () => {
  setAgents(SEARCH_AGENTS);
  const view = await boot();

  await typeSearch(view, "scout");
  await searchKey(view, "Enter");
  expect(chatOpen(view)).toBe(true);
  expect(currentRows(view)).toEqual(["a1"]);
  expect(searchField(view).value).toBe("");
  expect(searchResults(view)).toBeNull();
  expect(listsShown(view)).toBe(true);
});

it("a click on a hit opens its chat and clears the field", async () => {
  setAgents(SEARCH_AGENTS);
  const view = await boot();

  await typeSearch(view, "scout");
  await click(searchHitRow(view, "a4"));
  expect(chatOpen(view)).toBe(true);
  expect(currentRows(view)).toEqual(["a4"]);
  expect(searchField(view).value).toBe("");
  expect(searchResults(view)).toBeNull();
});

it("a member is a hit, ranked with the agents, and opening it opens the 1:1 chat", async () => {
  setAgents(SEARCH_AGENTS);
  setMembers([memberWire("u2", "Scout Lee"), memberWire("u3", "Ann")]);
  const view = await boot();

  // "Scout Lee" starts with the query, as Scout does, and sorts after it.
  await typeSearch(view, "scout");
  expect(searchHits(view)).toEqual(["a1", "member:u2", "a5", "a4"]);

  await typeSearch(view, "lee");
  expect(searchHits(view)).toEqual(["member:u2"]);
  await searchKey(view, "Enter");
  expect(humanChat(view)).toBe("u2");
  expect(searchField(view).value).toBe("");
});

it("the pin button of a hit pins the agent and keeps the query and the results", async () => {
  setAgents(SEARCH_AGENTS);
  const view = await boot();
  const pin = () =>
    searchResults(view)?.querySelector<HTMLElement>(
      'button[data-sidebar-pin="a5"]',
    ) ?? null;

  await typeSearch(view, "scout");
  expect(pin()?.getAttribute("aria-pressed")).toBe("false");
  await click(pin());
  expect(pin()?.getAttribute("aria-pressed")).toBe("true");
  expect(searchField(view).value).toBe("scout");
  expect(searchHits(view)).toEqual(["a1", "a5", "a4"]);
  expect(chatOpen(view)).toBe(false);
});

it("on a phone, Enter on a hit opens its chat and closes the drawer; the field's text is at least 16 px, so focus does not zoom the page", async () => {
  setAgents(SEARCH_AGENTS);
  const view = await bootPhone();
  const drawer = () => view.baseElement.querySelector("[data-phone-sidebar]");
  await click(view.baseElement.querySelector("button[data-show-sidebar]"));
  expect(drawer()).not.toBeNull();

  expect(parseFloat(searchField(view).style.fontSize)).toBeGreaterThanOrEqual(
    16,
  );
  await typeSearch(view, "far");
  expect(searchHits(view)).toEqual(["a4"]);
  await searchKey(view, "Enter");
  expect(drawer()).toBeNull();
  expect(chatOpen(view)).toBe(true);
});
