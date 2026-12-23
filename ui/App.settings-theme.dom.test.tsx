// The theme through the real App (task 4cbcebd8; Nil, 2026-12-22: "Theme
// follows you, in You > Looks"): the bar's Theme button opens You > Looks,
// also while the member's record is still on its way; a pick there saves to
// the member's preferences; a refused one says why; and a pick on another
// device shows here when the record changes. The saves' order is in
// ui/theme-provider.dom.test.tsx and ui/theme-state.test.ts.
//
// DOM contract: the picker is [data-theme-block], its choices, in the order of
// THEMES, [data-theme-row] with data-selected on the shown one; a refused
// save's line is [data-theme-error] with role="alert".

import { afterAll, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { App } = await import("./App.tsx");
const { ThemeProvider } = await import("./store.tsx");
const { ApiError, setApiShim } = await import("./api.ts");
const { onLanguage, selfUserRecord } =
  await import("./test-support/language-fixture.tsx");
const { THEMES } = await import("./themes.ts");
const { en } = await import("../shared/i18n/en.ts");
type ThemeId = import("../shared/theme-ids.ts").ThemeId;

let refuse = false;
let sent: unknown[] = [];
beforeEach(() => {
  refuse = false;
  sent = [];
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
  setApiShim(async (method, path, body) => {
    if (method === "PATCH" && path === "/api/me/preferences") {
      sent.push(body);
      if (refuse) throw new ApiError(500, "internal", "fixture: disk full");
      return undefined;
    }
    if (/^\/api\/rooms\/[^/]+\/chat(\?|$)/.test(path))
      return { messages: [], hasMore: false, readPointer: null, unread: 0 };
    return { text: "", version: "v", size: 0, cap: 1000 };
  });
});
afterAll(() => setApiShim(null));

// The signed-in member's record, or null while it has not loaded.
const app = (record: { theme?: ThemeId } | null) =>
  createElement(
    ThemeProvider,
    null,
    onLanguage("en", createElement(App), {
      lobbyOpen: true,
      hasReceivedInitialState: true,
      connected: true,
      tasksLoaded: true,
      appsLoaded: true,
      users: new Map(
        record ? [["tester", { ...selfUserRecord("en"), ...record }]] : [],
      ),
    }),
  );
const shown = () => document.documentElement.getAttribute("data-theme");

it("the Theme button opens You > Looks before the record loads; a pick saves, a refused one says why, and another device's pick shows", async () => {
  const view = render(app(null));
  await act(async () => {
    fireEvent.click(view.getByTitle(en["common.changeTheme"]));
  });
  const root = view.baseElement;
  expect(
    [
      ...root.querySelectorAll('button[data-sidebar-row][aria-current="true"]'),
    ].map((el) => el.getAttribute("data-sidebar-row")),
  ).toEqual(["self:looks"]);
  const rows = () => [
    ...root.querySelectorAll<HTMLElement>(
      "[data-theme-block] [data-theme-row]",
    ),
  ];
  expect(rows().length).toBe(THEMES.length);
  const selected = () =>
    rows().flatMap((el, i) =>
      el.hasAttribute("data-selected") ? [THEMES[i]!.id as string] : [],
    );
  const pick = (id: ThemeId) =>
    act(async () => {
      fireEvent.click(rows()[THEMES.findIndex((t) => t.id === id)]!);
    });
  const error = () =>
    root.querySelector('[data-theme-block] [data-theme-error][role="alert"]')
      ?.textContent ?? null;

  await pick("nord");
  expect([shown(), selected(), sent, error()]).toEqual([
    "nord",
    ["nord"],
    [{ theme: "nord" }],
    null,
  ]);

  refuse = true;
  await pick("dracula");
  expect([shown(), selected()]).toEqual(["nord", ["nord"]]);
  expect(error()).toContain("fixture: disk full");

  // The record, then a pick on another device.
  await act(async () => view.rerender(app({ theme: "nord" })));
  await act(async () => view.rerender(app({ theme: "solarized-light" })));
  expect([shown(), selected(), error()]).toEqual([
    "solarized-light",
    ["solarized-light"],
    null,
  ]);
  expect(sent).toHaveLength(2);
  view.unmount();
});
