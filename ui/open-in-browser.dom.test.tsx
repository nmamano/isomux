// Which browser outside links open in (task 7800e38b): from the iPhone Home
// Screen app the first tap asks, once per device, and the answer is kept. iOS
// does not tell a page whether Chrome is installed, so an open in Chrome is
// watched: a page that stays on screen for CHROME_WAIT_MS brings the question
// back for the same link.
//
// Driven through the page's own listener (ChatLinksToBrowser) and rendered
// chat links. Which links count is in ui/safari-link.dom.test.ts and
// ui/log-view/chat-link-browser.dom.test.tsx; the elevator's rides are in
// ui/components/ElevatorDialog.dom.test.tsx.
//
// Markers: the sheet is data-open-links-sheet, on data-open-links-backdrop;
// its buttons are data-floor-browser-option="chrome|safari" and
// data-open-links-close; data-open-links-failed is its line about Chrome.

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
  spyOn,
} from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const { ChatLinksToBrowser } = await import("./log-view/chat-link-browser.tsx");
const { Markdown } = await import("./log-view/Markdown.tsx");
const { DevicePane } = await import("./components/DevicePane.tsx");
const { CHROME_WAIT_MS } = await import("./open-in-browser.ts");
const { FLOOR_BROWSER_STORAGE_KEY, readFloorBrowser, saveFloorBrowser } =
  await import("./elevator-panel-store.ts");
const { onLanguage } = await import("./test-support/language-fixture.tsx");
const { asDevice, IPHONE_HOME_SCREEN, leavePage } =
  await import("./test-support/ios-home-screen.ts");
const { blockStorage } = await import("./test-support/block-storage.ts");

type Browser = "chrome" | "safari";
const BOOK = "https://parking.example/book?day=3";
const PAY = "https://pay.example/invoice";
const inBrowser = (browser: Browser, url: string) =>
  browser === "chrome"
    ? url.replace("https://", "googlechromes://")
    : "x-safari-" + url;

let assigned: string[] = [];
let assign: ReturnType<typeof spyOn>;
let undoDevice: () => void = () => {};
let view: ReturnType<typeof render>;
const stopNavigation = (e: Event) => e.preventDefault();

beforeEach(() => {
  jest.useFakeTimers();
  assigned = [];
  window.addEventListener("click", stopNavigation);
  assign = spyOn(window.location, "assign").mockImplementation(
    (url: string | URL) => void assigned.push(String(url)),
  );
  undoDevice = asDevice(IPHONE_HOME_SCREEN);
  view = render(
    onLanguage(
      "en",
      <>
        <ChatLinksToBrowser />
        <Markdown content={`[book](${BOOK}) and [pay](${PAY})`} />
        <DevicePane />
      </>,
    ),
  );
});
afterEach(() => {
  act(() => leavePage());
  const close = sheet()?.querySelector("[data-open-links-close]");
  if (close) fireEvent.click(close);
  view.unmount();
  undoDevice();
  assign.mockRestore();
  window.removeEventListener("click", stopNavigation);
  // A saved choice also drops one held in memory.
  saveFloorBrowser("safari");
  localStorage.clear();
  jest.useRealTimers();
});

const sheet = () =>
  document.body.querySelector<HTMLElement>("[data-open-links-sheet]");
// "asks", "failed" (it also says that Chrome did not open), or null.
const sheetState = () =>
  !sheet()
    ? null
    : sheet()!.querySelector("[data-open-links-failed]")
      ? "failed"
      : "asks";
const stored = () => localStorage.getItem(FLOOR_BROWSER_STORAGE_KEY);

function tap(url: string) {
  const link = [...view.container.querySelectorAll("a")].find(
    (a) => a.getAttribute("href") === url,
  );
  if (!link) throw new Error(`no link to ${url} rendered`);
  fireEvent.click(link);
}
function pick(browser: Browser) {
  const button = sheet()?.querySelector(
    `[data-floor-browser-option="${browser}"]`,
  );
  if (!button) throw new Error(`no ${browser} button on a sheet`);
  fireEvent.click(button);
}
const wait = (ms: number) => act(() => void jest.advanceTimersByTime(ms));

// A press as a browser sends it, for a backdrop that closes on either event.
function press(el: Element) {
  fireEvent.mouseDown(el);
  fireEvent.mouseUp(el);
  if (el.isConnected) fireEvent.click(el);
}

describe("the first outside link", () => {
  it("asks for the browser, with neither one preselected, and opens nothing yet", () => {
    tap(BOOK);
    expect(sheetState()).toBe("asks");
    expect(sheet()!.getAttribute("role")).toBe("dialog");
    const options = [
      ...sheet()!.querySelectorAll("[data-floor-browser-option]"),
    ];
    expect(
      options.map((o) => [
        o.getAttribute("data-floor-browser-option"),
        o.getAttribute("aria-pressed") === "true",
      ]),
    ).toEqual([
      ["chrome", false],
      ["safari", false],
    ]);
    expect({ assigned, stored: stored() }).toEqual({
      assigned: [],
      stored: null,
    });
  });

  for (const browser of ["chrome", "safari"] as const)
    it(`opens in ${browser} in the tap that picks it, and never asks again`, () => {
      tap(BOOK);
      pick(browser);
      expect(assigned).toEqual([inBrowser(browser, BOOK)]);
      expect([sheetState(), stored()]).toEqual([null, browser]);
      act(() => leavePage());
      tap(PAY);
      expect(sheetState()).toBeNull();
      expect(assigned).toEqual([
        inBrowser(browser, BOOK),
        inBrowser(browser, PAY),
      ]);
    });

  for (const [name, dismiss] of [
    ["Close", () => press(sheet()!.querySelector("[data-open-links-close]")!)],
    [
      "a tap beside it",
      () => press(document.querySelector("[data-open-links-backdrop]")!),
    ],
    ["Escape", () => void fireEvent.keyDown(document.body, { key: "Escape" })],
  ] as const)
    it(`goes away on ${name}, opens and stores nothing, and asks at the next tap`, () => {
      tap(BOOK);
      expect(sheetState()).toBe("asks");
      // A tap on the sheet itself is no dismissal.
      press(sheet()!);
      expect(sheetState()).toBe("asks");
      dismiss();
      expect({ sheet: sheetState(), assigned, stored: stored() }).toEqual({
        sheet: null,
        assigned: [],
        stored: null,
      });
      tap(PAY);
      expect(sheetState()).toBe("asks");
      pick("safari");
      expect(assigned).toEqual([inBrowser("safari", PAY)]);
    });

  it("asks when the stored value is no browser it knows", () => {
    localStorage.setItem(FLOOR_BROWSER_STORAGE_KEY, "firefox");
    tap(BOOK);
    expect([sheetState(), assigned.length]).toEqual(["asks", 0]);
  });
});

describe("a choice that storage refuses", () => {
  it("holds until the page reloads", () => {
    const blocked = blockStorage(FLOOR_BROWSER_STORAGE_KEY, "setItem");
    try {
      tap(BOOK);
      pick("chrome");
      expect(blocked.calls.length).toBeGreaterThan(0);
      act(() => leavePage());
      tap(PAY);
      expect(sheetState()).toBeNull();
      expect(assigned).toEqual([
        inBrowser("chrome", BOOK),
        inBrowser("chrome", PAY),
      ]);
    } finally {
      blocked.restore();
    }
    expect(stored()).toBeNull();
  });

  it("wins over an older stored one, and ends with the next choice that storage keeps", () => {
    saveFloorBrowser("safari");
    const blocked = blockStorage(FLOOR_BROWSER_STORAGE_KEY, "setItem");
    try {
      saveFloorBrowser("chrome");
    } finally {
      blocked.restore();
    }
    expect(readFloorBrowser()).toBe("chrome");
    saveFloorBrowser("safari");
    expect(readFloorBrowser()).toBe("safari");
    // Another window of the office changed it.
    localStorage.setItem(FLOOR_BROWSER_STORAGE_KEY, "chrome");
    expect(readFloorBrowser()).toBe("chrome");
  });
});

describe("a link opened in Chrome", () => {
  beforeEach(() => act(() => saveFloorBrowser("chrome")));

  it("asks again, with the reason, when the page stays on screen, and Safari then opens it", () => {
    tap(BOOK);
    wait(CHROME_WAIT_MS - 1);
    expect(sheetState()).toBeNull();
    wait(1);
    expect(sheetState()).toBe("failed");
    expect(assigned).toEqual([inBrowser("chrome", BOOK)]);
    pick("safari");
    expect(assigned).toEqual([
      inBrowser("chrome", BOOK),
      inBrowser("safari", BOOK),
    ]);
    expect([sheetState(), stored()]).toEqual([null, "safari"]);
    // Safari always opens: nothing to wait for.
    wait(CHROME_WAIT_MS * 2);
    expect(sheetState()).toBeNull();
  });

  it("tries Chrome again from that sheet, and watches that open too", () => {
    tap(BOOK);
    wait(CHROME_WAIT_MS);
    pick("chrome");
    expect(sheetState()).toBeNull();
    expect(assigned).toEqual([
      inBrowser("chrome", BOOK),
      inBrowser("chrome", BOOK),
    ]);
    wait(CHROME_WAIT_MS);
    expect(sheetState()).toBe("failed");
  });

  it("asks nothing when the page left the screen, also when it is back before the wait ends", () => {
    tap(BOOK);
    wait(400);
    act(() => leavePage());
    expect(document.visibilityState).toBe("visible");
    wait(CHROME_WAIT_MS * 2);
    expect(sheetState()).toBeNull();
    // The enabling condition: the same wait brings the sheet for a page that
    // stays.
    tap(PAY);
    wait(CHROME_WAIT_MS);
    expect(sheetState()).toBe("failed");
  });

  // iOS froze the page before it said that it is hidden: the timer fires when
  // the member comes back, long after its time.
  it("reads a wait that ends much too late as a page that left", () => {
    tap(BOOK);
    const later = 60_000;
    const date = Date.now.bind(Date);
    const perf = performance.now.bind(performance);
    const clocks = [
      spyOn(Date, "now").mockImplementation(() => date() + later),
      spyOn(performance, "now").mockImplementation(() => perf() + later),
    ];
    try {
      wait(CHROME_WAIT_MS);
      expect(sheetState()).toBeNull();
    } finally {
      for (const clock of clocks) clock.mockRestore();
    }
  });

  // iOS can hold its own "Open in Chrome?" question over a visible page. The
  // member says yes after the sheet came up under it.
  it("takes the sheet away when the page leaves the screen after all", () => {
    tap(BOOK);
    wait(CHROME_WAIT_MS);
    expect(sheetState()).toBe("failed");
    act(() => leavePage());
    expect(sheetState()).toBeNull();
  });

  it("waits only for the last link opened", () => {
    tap(BOOK);
    wait(CHROME_WAIT_MS - 500);
    tap(PAY);
    wait(600);
    expect(sheetState()).toBeNull();
    wait(CHROME_WAIT_MS - 600);
    expect(sheetState()).toBe("failed");
    pick("safari");
    expect(assigned.at(-1)).toBe(inBrowser("safari", PAY));
  });

  it("stops waiting when the next link opens in Safari", () => {
    tap(BOOK);
    wait(CHROME_WAIT_MS - 500);
    act(() => saveFloorBrowser("safari"));
    tap(PAY);
    expect(assigned.at(-1)).toBe(inBrowser("safari", PAY));
    wait(CHROME_WAIT_MS);
    expect(sheetState()).toBeNull();
  });
});

// The same choice in Settings > You > This device.
describe("the choice in Settings", () => {
  const group = () =>
    view.container.querySelector<HTMLElement>("[data-floor-browser]");
  const pressed = () =>
    [...group()!.querySelectorAll('[aria-pressed="true"]')].map((o) =>
      o.getAttribute("data-floor-browser-option"),
    );

  it("has no browser pressed until the member picks one, and follows the sheet", () => {
    expect(group()).not.toBeNull();
    expect(pressed()).toEqual([]);
    tap(BOOK);
    pick("chrome");
    expect(pressed()).toEqual(["chrome"]);
  });

  it("saves at the tap, without the label's Save, and the next link follows it", () => {
    const footer = () =>
      [
        ...view.container.querySelectorAll<HTMLButtonElement>(
          "[data-settings-footer] button",
        ),
      ].map((b) => b.disabled);
    const before = footer();
    expect(before).toContain(true);
    fireEvent.click(
      group()!.querySelector('[data-floor-browser-option="safari"]')!,
    );
    expect([pressed(), stored(), footer()]).toEqual([
      ["safari"],
      "safari",
      before,
    ]);
    tap(BOOK);
    expect([sheetState(), assigned]).toEqual([
      null,
      [inBrowser("safari", BOOK)],
    ]);
  });

  it("is only in the Home Screen app", () => {
    view.unmount();
    undoDevice();
    undoDevice = asDevice({ ...IPHONE_HOME_SCREEN, standalone: false });
    view = render(onLanguage("en", <DevicePane />));
    expect(view.container.querySelector("input")).not.toBeNull();
    expect(group()).toBeNull();
  });
});
