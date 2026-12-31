// The theme in the page (task 4cbcebd8): a pick is a PATCH of the member's own
// preferences, one at a time; the member's record moves the page; and the
// browser keeps the theme in localStorage only for the first paint. The races
// are the reducer's (ui/theme-state.test.ts); this file holds what only the
// provider does: the requests, the page's data-theme and the kept key. The
// office embedded in the landing shows only the landing's two looks.

import { afterAll, afterEach, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile, stubGlobal } from "./test-support/dom.ts";

setUpDomTestFile();

const { act, cleanup, render } = await import("@testing-library/react");
const { createElement, useEffect } = await import("react");
const { ApiError, setApiShim } = await import("./api.ts");
const { ThemeProvider, useFollowMemberTheme, useTheme } =
  await import("./theme-provider.tsx");
const { getThemeById } = await import("./themes.ts");
const { openAppChannel } = await import("./app-channel.ts");
const { appShell } = await import("./test-support/app-shell.ts");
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
afterEach(() => {
  cleanup();
  delete window.isomuxApp;
});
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

it("our phone app gets the color of the page, and each new one", async () => {
  const shell = appShell();
  openAppChannel();
  const color = (id: ThemeId) => getThemeById(id).vars["--bg-base"];
  // No pick: the phone's own look, which is dark here.
  render(page({}));
  expect(shell.theme).toBe(color("dark"));
  await pick("nord");
  expect(shell.theme).toBe(color("nord"));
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

// The landing has one picture for dark and one for light, and the live office
// takes the picture's place (task 89a92335).
type Look = "dark" | "light";
const LOOK_OF: Record<ThemeId, Look> = {
  dark: "dark",
  light: "light",
  nord: "dark",
  dracula: "dark",
  "solarized-dark": "dark",
  "solarized-light": "light",
};
const EMBEDDED: { saved: string | null; system: Look; look: Look }[] = [
  // The system is the other look, so only the saved theme can give the answer.
  ...Object.entries(LOOK_OF).map(([saved, look]) => ({
    saved,
    look,
    system: look === "dark" ? ("light" as const) : ("dark" as const),
  })),
  { saved: null, system: "dark", look: "dark" },
  { saved: null, system: "light", look: "light" },
  { saved: "a-theme-of-a-later-version", system: "light", look: "dark" },
];

const embeddedPage = () =>
  createElement(ThemeProvider, {
    embedded: true,
    children: createElement(Probe, { self: {} }),
  });
const systemIs = (look: Look) =>
  stubGlobal("matchMedia", (query: string) => ({
    matches: look === "light" && query === "(prefers-color-scheme: light)",
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
// Everything that draws with the theme: the CSS, the drawings and the browser.
const drawnWith = () => ({
  css: shown(),
  cssMode: document.documentElement.getAttribute("data-theme-mode"),
  scene: theme.theme,
  sceneMode: theme.mode,
  bar: document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
    ?.content,
});
const plain = (look: Look) => ({
  css: look,
  cssMode: look,
  scene: look,
  sceneMode: look,
  bar: getThemeById(look).vars["--bg-base"],
});

it.each(EMBEDDED)(
  "an embedded office with $saved saved on a $system system shows plain $look and leaves the saved theme",
  ({ saved, system, look }) => {
    systemIs(system);
    if (saved !== null) window.localStorage.setItem(KEY, saved);
    render(embeddedPage());
    expect(drawnWith()).toEqual(plain(look));
    expect(kept()).toBe(saved);
  },
);

it("an embedded office follows the page's theme button and never touches the saved theme", async () => {
  window.localStorage.setItem(KEY, "nord");
  render(embeddedPage());
  // The other window has written `now` by the time the event arrives here.
  const written = (value: string | null, now = value) =>
    act(async () => {
      if (now === null) window.localStorage.removeItem(KEY);
      else window.localStorage.setItem(KEY, now);
      window.dispatchEvent(
        new StorageEvent("storage", { key: KEY, newValue: value }),
      );
    });

  await written("light");
  expect([drawnWith(), kept()]).toEqual([plain("light"), "light"]);
  await written("dracula");
  expect([drawnWith(), kept()]).toEqual([plain("dark"), "dracula"]);
  // Two quick changes: the event of the first finds the second one saved.
  await written("light", "nord");
  expect([drawnWith(), kept()]).toEqual([plain("light"), "nord"]);
  await written(null, "solarized-light");
  expect([drawnWith(), kept()]).toEqual([plain("dark"), "solarized-light"]);
  expect(sent).toEqual([]);
});
