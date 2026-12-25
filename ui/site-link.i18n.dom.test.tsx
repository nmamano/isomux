// S10 of the office i18n loop (internal-docs/i18n-loop.md): the neon isomux
// sign on the office wall sends a member to the public site in the language they
// read the office in.
//
// The sign is drawn twice, once for each theme mode (`.neon-sign-on` for dark,
// `.neon-sign-off` for light), and each copy carries its own click target. Both
// are exercised here: the two handlers are separate code, so a fix applied to
// one of them is not evidence about the other. The selectors name the sign's
// own class, not the first `data-no-pan` element in the scene, which belongs to
// whatever the wall happens to draw first.
//
// The expected URLs remain literal because they are the navigation protocol;
// deriving them from landingUrl would let the implementation approve itself.

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";
import { translatorFor } from "../shared/i18n/translate.ts";
import type { SupportedLanguageCode } from "../shared/languages.ts";

setUpDomTestFile();

const { act, render } = await import("@testing-library/react");
const { Walls } = await import("./office/Floor.tsx");
const { onLanguage } = await import("./test-support/language-fixture.tsx");
const { asDevice, IPHONE_HOME_SCREEN } =
  await import("./test-support/ios-home-screen.ts");
const { FLOOR_BROWSER_STORAGE_KEY } = await import("./elevator-panel-store.ts");

const originalOpen = window.open;
afterEach(() => {
  window.open = originalOpen;
});

/** Click one of the two signs on a wall rendered for `language`. */
function openedBy(
  language: SupportedLanguageCode,
  sign: "on" | "off",
): string[] {
  const opened: string[] = [];
  window.open = (url?: string | URL) => {
    opened.push(String(url));
    return null;
  };

  const view = render(onLanguage(language, <Walls />));
  const tooltip = translatorFor(language).t("office.openWebsite");
  expect(
    view.container.querySelector(`.neon-sign-${sign} title`)?.textContent,
  ).toBe(tooltip);
  const target = view.container.querySelector(
    `.neon-sign-${sign} rect[data-no-pan]`,
  );
  expect(target).not.toBeNull();
  act(() => {
    target!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  view.unmount();
  return opened;
}

describe("the office's link to the public site", () => {
  it("labels every interactive wall control and includes available shortcuts", () => {
    const noop = () => {};
    const view = render(
      onLanguage(
        "en",
        <Walls
          onToggleTheme={noop}
          onOpenTasks={noop}
          onOpenCronjobs={noop}
          onOpenApps={noop}
          onOpenSettings={noop}
        />,
      ),
    );
    const svgTitles = Array.from(view.container.querySelectorAll("title")).map(
      (node) => node.textContent,
    );
    const { t } = translatorFor("en");
    for (const title of [
      t("common.changeTheme"),
      t("nav.tasksShortcut"),
      t("common.automations"),
      t("nav.appsShortcut"),
      t("nav.settingsShortcut"),
    ])
      expect(svgTitles.filter((text) => text === title).length, title).toBe(1);
    expect(
      svgTitles.filter((text) => text === t("office.openWebsite")).length,
    ).toBe(2);
  });

  it("opens the English landing for a member on English", () => {
    expect(openedBy("en", "on")).toEqual(["https://isomux.com"]);
    expect(openedBy("en", "off")).toEqual(["https://isomux.com"]);
  });

  // Spanish and Catalan take the same path as Chinese; their URLs are pinned
  // in shared/i18n/site-url.test.ts, which has no Chinese case.
  it("opens the Chinese landing for a member on Chinese", () => {
    expect(openedBy("zh", "on")).toEqual(["https://isomux.com/zh"]);
    expect(openedBy("zh", "off")).toEqual(["https://isomux.com/zh"]);
  });

  // The iPhone Home Screen app opens a window.open page in an in-app view, not
  // in the member's browser (task 7800e38b).
  it("goes to the member's browser from the iPhone Home Screen app", () => {
    const assigned: string[] = [];
    const assign = spyOn(window.location, "assign").mockImplementation(
      (url: string | URL) => void assigned.push(String(url)),
    );
    const undo = asDevice(IPHONE_HOME_SCREEN);
    localStorage.setItem(FLOOR_BROWSER_STORAGE_KEY, "safari");
    try {
      const windows = [...openedBy("en", "on"), ...openedBy("en", "off")];
      expect({ assigned, windows }).toEqual({
        assigned: [
          "x-safari-https://isomux.com",
          "x-safari-https://isomux.com",
        ],
        windows: [],
      });
    } finally {
      localStorage.removeItem(FLOOR_BROWSER_STORAGE_KEY);
      undo();
      assign.mockRestore();
    }
  });
});
