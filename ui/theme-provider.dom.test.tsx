// The theme in the page (task 4cbcebd8): a pick is a PATCH of the member's own
// preferences, one at a time; the member's record moves the page; and the
// browser keeps the theme in localStorage only for the first paint. The races
// are the reducer's (ui/theme-state.test.ts); this file holds what only the
// provider does: the requests, the page's data-theme and the kept key.

import { afterAll, afterEach, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile, stubGlobal } from "./test-support/dom.ts";

setUpDomTestFile();

const { act, cleanup, render } = await import("@testing-library/react");
const { createElement, useEffect } = await import("react");
const { ApiError, setApiShim } = await import("./api.ts");
const { ThemeProvider, useFollowMemberTheme, useTheme } =
  await import("./theme-provider.tsx");
type ThemeId = import("../shared/theme-ids.ts").ThemeId;

const KEY = "isomux-theme";

// Every PATCH waits until the test answers it, in order.
let sent: { path: string; body: unknown }[] = [];
let answers: { ok: () => void; refuse: (e: unknown) => void }[] = [];
beforeEach(() => {
  sent = [];
  answers = [];
  window.localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
  // A dark system.
  stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  setApiShim(async (method, path, body) => {
    sent.push({ path: `${method} ${path}`, body });
    return new Promise((resolve, reject) =>
      answers.push({ ok: () => resolve(undefined), refuse: reject }),
    );
  });
});
afterEach(() => cleanup());
afterAll(() => setApiShim(null));

let theme: ReturnType<typeof useTheme>;
type Self = { theme?: ThemeId } | null;
function Probe({ self }: { self: Self }) {
  const value = useTheme();
  useEffect(() => {
    theme = value;
  });
  useFollowMemberTheme(self);
  return null;
}
const page = (self: Self) =>
  createElement(ThemeProvider, null, createElement(Probe, { self }));

const shown = () => document.documentElement.getAttribute("data-theme");
const kept = () => window.localStorage.getItem(KEY);
const pick = (id: ThemeId) => act(async () => theme.setTheme(id));
const patch = (id: ThemeId) => ({
  path: "PATCH /api/me/preferences",
  body: { theme: id },
});

it("a pick shows at once and sends the member's preference; quick picks send one request at a time, the last one last", async () => {
  render(page({}));
  await pick("nord");
  expect([shown(), kept()]).toEqual(["nord", "nord"]);
  expect(sent).toEqual([patch("nord")]);

  await pick("dracula");
  await pick("light");
  expect(shown()).toBe("light");
  expect(sent).toHaveLength(1);

  await act(async () => answers[0].ok());
  expect(sent).toEqual([patch("nord"), patch("light")]);
  await act(async () => answers[1].ok());
  expect([shown(), kept(), theme.saveError]).toEqual(["light", "light", null]);
  expect(sent).toHaveLength(2);
});

it("the wall window's step goes through the same save", async () => {
  render(page({ theme: "light" }));
  await act(async () => theme.cycleTheme());
  const stepped = shown() as ThemeId;
  expect(stepped).not.toBe("light");
  expect(sent).toEqual([patch(stepped)]);
});

it("a refused first pick goes back to following the system, keeps nothing in the browser and says why; the next pick takes the line down", async () => {
  render(page({}));
  await pick("nord");
  expect(kept()).toBe("nord");
  await act(async () =>
    answers[0].refuse(new ApiError(500, "internal", "fixture: disk full")),
  );
  expect([shown(), kept(), theme.saveError]).toEqual([
    "dark",
    null,
    "fixture: disk full",
  ]);

  await pick("light");
  expect([shown(), theme.saveError]).toEqual(["light", null]);
  expect(sent).toHaveLength(2);
  // A failure with no words from the server still says something.
  await act(async () => answers[1].refuse(new Error("offline")));
  expect(shown()).toBe("dark");
  expect(theme.saveError).toBeTruthy();
});

it("follows the member's record once it loads, and never writes it back", async () => {
  window.localStorage.setItem(KEY, "light");
  const view = render(page(null));
  // Not loaded, then loaded with no theme: the browser's own earlier pick.
  expect(shown()).toBe("light");
  await act(async () => view.rerender(page({})));
  expect([shown(), kept()]).toEqual(["light", "light"]);
  // A pick on another device.
  await act(async () => view.rerender(page({ theme: "nord" })));
  expect([shown(), kept()]).toEqual(["nord", "nord"]);
  expect(sent).toEqual([]);
});

it("another window's theme shows here and is not saved again", async () => {
  render(page({}));
  await act(async () => {
    window.dispatchEvent(
      new StorageEvent("storage", { key: KEY, newValue: "dracula" }),
    );
  });
  expect(shown()).toBe("dracula");
  expect(sent).toEqual([]);
});
