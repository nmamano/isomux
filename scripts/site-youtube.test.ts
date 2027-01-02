// The videos on /small-business and /hosted (site/youtube.js). A page shows
// its own picture in a button, and nothing of YouTube loads before the
// visitor presses it: the privacy policy says so. The video ids are not
// repeated here, so a new upload changes one line of site/youtube.js.
//
// On /small-business the videos stand in a row with two arrows. happy-dom has no
// layout, so those cases give the row one: columns of a set width, a slide that
// ends when the case says so, and a clock. Snapping, full screen and a real
// slide need a browser.
//
// Each case has its own window, so a listener on the document never outlives
// its case.

import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Window } from "happy-dom";
import { cspAllows } from "../site-host/csp-loads.ts";

const REPO = join(import.meta.dir, "..");
const SITE = join(REPO, "site");
const SCRIPT = readFileSync(join(SITE, "youtube.js"), "utf8");
const ROUTES = JSON.parse(
  readFileSync(join(REPO, "site-routes.json"), "utf8"),
) as {
  headers: { source: string; headers: { key: string; value: string }[] }[];
};
const CSP = ROUTES.headers
  .find((rule) => rule.source === "/((?!demo$).*)")!
  .headers.find((h) => h.key === "Content-Security-Policy")!.value;
/** An address on one of YouTube's hosts, not our own /youtube.js. */
const YOUTUBE = /\/\/[^/\s"']*(?:youtube|youtu\.be|ytimg|googlevideo)/i;

type Doc = Window["document"];
let opened: Window[] = [];
afterEach(async () => {
  for (const window of opened) await window.happyDOM.close();
  opened = [];
  // The windows share the prototype that gets the row's layout.
  mock.restore();
});

function open(html: string): Doc {
  const window = new Window({
    url: "https://isomux.com/",
    settings: {
      disableJavaScriptEvaluation: true,
      disableCSSFileLoading: true,
      disableJavaScriptFileLoading: true,
      disableIframePageLoading: true,
    },
  });
  opened.push(window);
  window.document.write(html);
  return window.document;
}

function run(document: Doc): void {
  new Function("window", "document", SCRIPT)(document.defaultView, document);
}

function press(document: Doc, video: string): void {
  // The page's own button, not a copy of it in a row that goes round.
  const button = Array.from(
    document.querySelectorAll(`button[data-video="${video}"]`),
  ).find((el) => !el.closest('[aria-hidden="true"]'));
  if (!button) throw new Error(`no button for the video ${video}`);
  (button as unknown as { click(): void }).click();
}

const VIDEOS = ["bakery", "hvac"];

/** The page of the behavior cases: two videos, with the script run. */
function twoVideos(): Doc {
  const places = VIDEOS.map(
    (video) =>
      `<div id="${video}"><button type="button" class="yt" data-video="${video}" aria-label="Play the video: ${video}"><img src="/videos/${video}.webp" alt="" /></button></div>`,
  );
  const document = open(`<!doctype html><body>${places.join("")}</body>`);
  run(document);
  return document;
}

/** What each video's place holds. */
const places = (document: Doc) =>
  Object.fromEntries(
    VIDEOS.map((video) => [
      video,
      Array.from(document.getElementById(video)!.children, (el) => el.tagName),
    ]),
  );

/** Checks the page's one player and returns its path, which names the video. */
function player(document: Doc): string {
  const frames = document.querySelectorAll("iframe");
  expect(frames.length).toBe(1);
  const frame = frames[0];
  const url = new URL(frame.getAttribute("src")!);
  expect(url.origin).toBe("https://www.youtube-nocookie.com");
  expect(url.pathname).toMatch(/^\/embed\/[\w-]{11}$/);
  expect(url.searchParams.get("autoplay")).toBe("1");
  expect(cspAllows(CSP, "frame-src", url.href, "https://isomux.com")).toBe(
    true,
  );
  expect(frame.getAttribute("allow")).toContain("autoplay");
  expect(frame.getAttribute("title")?.trim()).toBeTruthy();
  // YouTube does not play in a page that sends no referrer (error 153).
  expect(frame.getAttribute("referrerpolicy")).toBe(
    "strict-origin-when-cross-origin",
  );
  return url.pathname;
}

describe("site/youtube.js", () => {
  it("opens no player before a press", () => {
    const document = twoVideos();
    expect(places(document)).toEqual({ bakery: ["BUTTON"], hvac: ["BUTTON"] });
    expect(document.documentElement.outerHTML).not.toMatch(YOUTUBE);
  });

  it("puts the player in the pressed picture's place and moves the focus to it", () => {
    const document = twoVideos();
    press(document, "hvac");
    expect(places(document)).toEqual({ bakery: ["BUTTON"], hvac: ["IFRAME"] });
    player(document);
    expect(document.activeElement?.tagName).toBe("IFRAME");
  });

  it("plays one video at a time: the next press brings the last picture back", () => {
    const document = twoVideos();
    press(document, "bakery");
    const bakery = player(document);
    press(document, "hvac");
    expect(places(document)).toEqual({ bakery: ["BUTTON"], hvac: ["IFRAME"] });
    expect(document.querySelectorAll("#bakery button img").length).toBe(1);
    expect(player(document)).not.toBe(bakery);
    // The picture that came back still plays.
    press(document, "bakery");
    expect(places(document)).toEqual({ bakery: ["IFRAME"], hvac: ["BUTTON"] });
    expect(player(document)).toBe(bakery);
  });
});

const ROW = ["bakery", "hvac", "creator", "founders"];
const ROW_LEFT = 300;
const ROW_WIDTH = 800;
/** Longer than the row needs to see that nothing moves it any more. */
const REST = 1000;

/** The row of /small-business, with a layout that shows `shown` videos at a
 *  time. Places count from the first video that the page itself has: the
 *  script's copies are before it and after the last one. */
function videoRow(shown: number, { calm = false } = {}) {
  const document = open(
    `<!doctype html><body><div class="video-row">${ROW.map(
      (video) =>
        `<div id="${video}"><button type="button" class="yt" data-video="${video}" aria-label="Play the video: ${video}"></button></div>`,
    ).join("")}</div><div class="video-nav" hidden>
      <button type="button" data-turn="-1" aria-label="Back"></button>
      <button type="button" data-turn="1" aria-label="On"></button>
    </div></body>`,
  );
  const window = document.defaultView!;
  const row = document.querySelector(".video-row")!;
  const first = row.children[0];
  let columns = shown;
  let left = 0;
  let top = 0;
  /** Where a slide that is under way ends. */
  let goal = 0;
  const step = () => ROW_WIDTH / columns;
  const end = () => (row.children.length - columns) * step();
  const origin = () => Array.from(row.children).indexOf(first) * step();
  const rect = (x: number, width: number) => ({
    ...{ left: x, x, right: x + width, width },
    ...{ top, y: top, bottom: top + 500, height: 500 },
  });
  const place = (i: number) => rect(ROW_LEFT + i * step() - left, step());
  const stub = (el: unknown, values: Record<string, () => unknown>) => {
    for (const [name, get] of Object.entries(values))
      Object.defineProperty(el, name, { configurable: true, get });
  };
  const moveTo = (x: number) => {
    left = Math.min(Math.max(x, 0), end());
    row.dispatchEvent(new window.Event("scroll"));
  };
  stub(row, {
    clientWidth: () => ROW_WIDTH,
    scrollWidth: () => row.children.length * step(),
    scrollLeft: () => left,
    scrollTo: () => (to: { left: number; behavior?: string }) => {
      goal = Math.min(Math.max(to.left, 0), end());
      if (to.behavior !== "smooth") moveTo(goal);
    },
  });
  // On the prototype: the script adds places.
  spyOn(window.Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: unknown) {
      const i = Array.from(row.children).findIndex((el) =>
        el.contains(this as typeof el),
      );
      return (i < 0
        ? rect(ROW_LEFT, ROW_WIDTH)
        : place(i)) as unknown as DOMRect;
    } as never,
  );
  const sized: (() => void)[] = [];
  let clock = 0;
  let lastTimer = 0;
  const timers = new Map<number, { at: number; call: () => void }>();
  const setTimer = (call: () => void, ms = 0) => {
    timers.set(++lastTimer, { at: clock + ms, call });
    return lastTimer;
  };
  const clearTimer = (id: number) => void timers.delete(id);
  stub(window, {
    setTimeout: () => setTimer,
    clearTimeout: () => clearTimer,
    matchMedia: () => (query: string) => ({
      matches: calm && query.includes("reduced-motion"),
      addEventListener() {},
    }),
    ResizeObserver: () =>
      class {
        constructor(callback: () => void) {
          sized.push(callback);
        }
        observe() {}
      },
  });
  new Function("window", "document", "setTimeout", "clearTimeout", SCRIPT)(
    window,
    document,
    setTimer,
    clearTimer,
  );

  const arrow = (turn: number) =>
    document.querySelector(`.video-nav [data-turn="${turn}"]`)!;
  const shownPlaces = () =>
    Array.from(row.children).filter((_, i) => {
      const { left, right } = place(i);
      return left > ROW_LEFT - 1 && right < ROW_LEFT + ROW_WIDTH + 1;
    });
  const videoOf = (el: (typeof row.children)[number]) =>
    el.querySelector("button")?.getAttribute("data-video") ??
    // The player has the place of its picture.
    el.id;
  return {
    document,
    row,
    press: (turn: 1 | -1) =>
      (arrow(turn) as unknown as { click(): void }).click(),
    /** How far the slide under way still goes, in videos. */
    ahead: () => (goal - left) / step(),
    /** The slide gets to its end, or a part of the way there. */
    arrive: (part = 1) => moveTo(left + (goal - left) * part),
    wait: (ms = REST) => {
      const until = clock + ms;
      for (;;) {
        const next = [...timers].sort(([, a], [, b]) => a.at - b.at)[0];
        if (!next || next[1].at > until) break;
        timers.delete(next[0]);
        clock = next[1].at;
        next[1].call();
      }
      clock = until;
    },
    /** The visitor moves the row by hand, to this place. */
    drag: (to: number) => {
      row.dispatchEvent(new window.Event("wheel", { bubbles: true }));
      goal = origin() + to * step();
      moveTo(goal);
    },
    scrollPage: () => {
      top -= 2000;
      window.dispatchEvent(new window.Event("scroll"));
      moveTo(left);
    },
    resize: (count: number) => {
      const at = left / step();
      const before = left;
      columns = count;
      left = Math.min(at * step(), end());
      goal = left;
      // A browser keeps the first video in its place, and tells the row so
      // before it tells an observer of the width.
      if (left !== before) moveTo(left);
      for (const callback of sized) callback();
      window.dispatchEvent(new window.Event("resize"));
    },
    at: () => (left - origin()) / step(),
    /** The videos that are in view from side to side. */
    view: () => shownPlaces().map(videoOf),
    /** The picture of this video that the visitor sees, and where it is. */
    seen: (video: string) => {
      const el = Array.from(row.children).find(
        (el, i) =>
          videoOf(el) === video &&
          place(i).right > ROW_LEFT + 1 &&
          place(i).left < ROW_LEFT + ROW_WIDTH - 1,
      );
      const button = el?.querySelector("button");
      if (!button) throw new Error(`no picture of ${video} in view`);
      return {
        button,
        left: button.getBoundingClientRect().left,
        click: () => (button as unknown as { click(): void }).click(),
      };
    },
    /** The films that play. A screen reader must get to each. */
    playing: () =>
      Array.from(document.querySelectorAll("iframe"), (film) =>
        film.closest('[aria-hidden="true"]')
          ? "in a copy"
          : film.parentElement!.id,
      ),
    film: () => document.querySelector("iframe"),
  };
}

/** `count` videos from this place on, round and round. */
const from = (place: number, count: number) =>
  Array.from(
    { length: count },
    (_, i) => ROW[(((place + i) % ROW.length) + ROW.length) % ROW.length],
  );

describe("the row of videos", () => {
  it.each([
    [2, 1],
    [2, -1],
    [1, 1],
    [1, -1],
  ] as const)(
    "goes round by the %i in view, without an end (turn %i)",
    (shown, turn) => {
      const row = videoRow(shown);
      const nav = row.document.querySelector(".video-nav")!;
      expect(nav.hasAttribute("hidden")).toBe(false);
      expect(row.view()).toEqual(from(0, shown));
      for (let i = 1; i <= 2 * ROW.length; i++) {
        row.press(turn);
        expect(row.ahead()).toBeCloseTo(turn * shown);
        row.arrive();
        const view = from(i * turn * shown, shown);
        expect(row.view()).toEqual(view);
        // At rest it stands on the page's own videos, and nobody saw it move.
        row.wait();
        expect(row.view()).toEqual(view);
        expect(row.at()).toBeGreaterThanOrEqual(0);
        expect(row.at()).toBeLessThan(ROW.length);
        expect(nav.querySelectorAll("[aria-disabled], [disabled]").length).toBe(
          0,
        );
      }
    },
  );

  it.each([
    [2, 1],
    [2, -1],
    [1, 1],
    [1, -1],
  ] as const)(
    "counts fast presses past the last copy: %i in view, turn %i",
    (shown, turn) => {
      const row = videoRow(shown);
      for (let i = 1; i <= 10; i++) {
        row.press(turn);
        // Each press slides on, and none back across the row.
        expect(row.ahead() * turn).toBeGreaterThan(0);
        row.arrive(0.3);
      }
      row.arrive();
      row.wait();
      expect(row.view()).toEqual(from(10 * turn * shown, shown));
    },
  );

  it("counts from where the visitor has moved the row by hand", () => {
    const row = videoRow(1);
    row.press(1);
    row.press(1);
    row.arrive(0.5);
    row.drag(0);
    row.press(1);
    row.arrive();
    expect(row.view()).toEqual(["hvac"]);
  });

  it("still gets to its goal when a busy computer stops a slide for a while", () => {
    const row = videoRow(2);
    row.press(-1);
    row.arrive(0.6);
    row.wait();
    row.arrive();
    expect(row.view()).toEqual(["creator", "founders"]);
  });

  it("offers each video once to the keyboard and to a screen reader", () => {
    const { row } = videoRow(2);
    const buttons = Array.from(row.querySelectorAll("button"));
    const names = (list: typeof buttons) =>
      list.map((button) => button.getAttribute("data-video"));
    expect(buttons.length).toBeGreaterThan(ROW.length);
    expect(
      names(buttons.filter((el) => el.getAttribute("tabindex") !== "-1")),
    ).toEqual(ROW);
    expect(
      names(buttons.filter((el) => !el.closest('[aria-hidden="true"]'))),
    ).toEqual(ROW);
    expect(Array.from(row.querySelectorAll("[id]"), (el) => el.id)).toEqual(
      ROW,
    );
  });

  it("moves by the new number in view after a new width", () => {
    const row = videoRow(2);
    row.press(1);
    row.arrive();
    row.resize(1);
    expect(row.view()).toEqual(["creator"]);
    for (const video of ["founders", "bakery"]) {
      row.press(1);
      row.arrive();
      expect(row.view()).toEqual([video]);
    }
  });

  it.each([
    ["hvac", 0],
    ["founders", 2],
    ["bakery", -1],
  ])(
    "keeps the film in view when a turned phone shows fewer videos: %s",
    (video, place) => {
      const row = videoRow(2);
      row.drag(place);
      row.seen(video).click();
      const film = row.film();
      row.resize(1);
      row.wait();
      expect(row.playing()).toEqual([video]);
      expect(row.film() === film).toBe(true);
      expect(row.at()).toBe(ROW.indexOf(video));
    },
  );

  it("slides, or jumps for a visitor who wants less motion", () => {
    const views = [false, true].map((calm) => {
      const row = videoRow(1, { calm });
      row.press(1);
      return row.view();
    });
    expect(views).toEqual([["bakery"], ["hvac"]]);
  });

  it("does not move under a slow scroll by hand", () => {
    const row = videoRow(2);
    for (const to of [-0.2, -0.5, -0.8, -1, -1.2, -1.5, -1.8, -2]) {
      row.drag(to);
      row.wait(50);
      expect(row.at()).toBeCloseTo(to);
    }
    row.wait();
    expect(row.at()).toBe(2);
  });

  // A click whose press and release meet different elements goes to neither.
  it.each([
    [
      "finger",
      // The browser takes the pan: the pointer ends, the finger stays.
      ["pointerdown", "touchstart", "pointercancel"],
      ["touchend"],
    ],
    ["mouse button", ["pointerdown", "mousedown"], ["pointerup", "mouseup"]],
  ])("does not move under a %s that is down", (by, down, up) => {
    const row = videoRow(2);
    const send = (el: { dispatchEvent(e: never): void }, names: string[]) => {
      for (const name of names) {
        const event = new row.document.defaultView!.Event(name, {
          bubbles: true,
        });
        const touches = down.includes(name) ? [{}] : [];
        Object.assign(event, {
          pointerType: by === "finger" ? "touch" : "mouse",
          isPrimary: true,
          button: 0,
          touches,
          targetTouches: touches,
          changedTouches: [{}],
        });
        el.dispatchEvent(event as never);
      }
    };
    const picture = row.seen("bakery").button;
    send(picture, down);
    row.drag(-1);
    row.wait();
    expect(row.at()).toBe(-1);
    // A mouse can leave the row before its release.
    send(by === "finger" ? picture : row.document.body, up);
    // The click comes after the release.
    expect(row.at()).toBe(-1);
    row.wait();
    expect(row.at()).toBe(3);
  });

  it.each([
    ["founders", -1],
    ["creator", -2],
    ["bakery", 3],
  ])(
    "plays the page's own video in the place of a copy: %s",
    (video, place) => {
      const row = videoRow(2);
      row.drag(place);
      const view = row.view();
      const picture = row.seen(video);
      expect(!!picture.button.closest('[aria-hidden="true"]')).toBe(true);
      picture.click();
      expect(row.playing()).toEqual([video]);
      const film = row.film()!;
      expect(film.getBoundingClientRect().left).toBe(picture.left);
      expect(row.view()).toEqual(view);
      row.wait();
      expect(row.playing()).toEqual([video]);
      expect(row.film() === film).toBe(true);
      expect(row.view()).toEqual(view);
    },
  );

  it("leaves a film in its place beside a copy, and goes back after it", () => {
    const row = videoRow(2);
    row.seen("bakery").click();
    const film = row.film();
    row.drag(-1);
    row.wait();
    expect(row.at()).toBe(-1);
    expect(row.playing()).toEqual(["bakery"]);
    expect(row.film() === film).toBe(true);
    // The copy beside it: one film at a time.
    row.seen("founders").click();
    expect(row.playing()).toEqual(["founders"]);
    row.drag(-1);
    row.wait();
    expect(row.playing()).toEqual([]);
    expect(row.at()).toBe(3);
  });

  it.each([
    ["an original", "bakery", 1, 1, 0.5],
    ["a copy", "founders", 1, -1, 0.5],
    ["an original", "hvac", 2, -1, 0.4],
    ["a copy", "creator", 2, -1, 0.6],
  ] as const)(
    "keeps %s in view that is pressed during a slide: %s, %i in view",
    (_, video, shown, turn, part) => {
      const row = videoRow(shown);
      row.press(turn);
      row.arrive(part);
      row.seen(video).click();
      expect(row.playing()).toEqual([video]);
      const film = row.film();
      row.arrive();
      row.wait();
      expect(row.playing()).toEqual([video]);
      expect(row.film() === film).toBe(true);
      expect(row.view()).toContain(video);
    },
  );

  it("stops a film only when the row has moved all of it out of view", () => {
    const row = videoRow(2);
    row.seen("hvac").click();
    const film = row.film();
    // First in the row, then half of it, then the page moves on.
    for (const move of [
      () => row.drag(1),
      () => row.drag(1.5),
      () => row.scrollPage(),
    ]) {
      move();
      expect(row.playing()).toEqual(["hvac"]);
      // Another player would start the film again.
      expect(row.film() === film).toBe(true);
    }
    row.drag(2);
    expect(row.playing()).toEqual([]);
    expect(row.document.querySelectorAll("#hvac button.yt").length).toBe(1);
    // The same on the other side, and a picture that came back still plays.
    row.seen("creator").click();
    expect(row.playing()).toEqual(["creator"]);
    row.drag(0);
    expect(row.playing()).toEqual([]);
    row.seen("hvac").click();
    expect(row.playing()).toEqual(["hvac"]);
  });
});

const PAGES = ["", "es/", "ca/", "zh/"].flatMap((folder) => [
  { file: `${folder}small-business.html`, videos: ROW },
  { file: `${folder}hosted.html`, videos: ["founders"] },
]);
for (const { file, videos } of PAGES)
  describe(`the videos of site/${file}`, () => {
    const path = join(SITE, file);
    const html = existsSync(path) ? readFileSync(path, "utf8") : "";

    it("shows each video as a named button with a picture of our own", () => {
      const buttons = Array.from(
        open(html).querySelectorAll("button[data-video]"),
        (el) => {
          const picture = el.querySelector("img")?.getAttribute("src") ?? "";
          return {
            video: el.getAttribute("data-video"),
            type: el.getAttribute("type"),
            named: !!el.getAttribute("aria-label")?.trim(),
            ours:
              picture.startsWith("/videos/") && existsSync(join(SITE, picture)),
          };
        },
      );
      expect(buttons).toEqual(
        videos.map((video) => ({
          video,
          type: "button",
          named: true,
          ours: true,
        })),
      );
    });

    // Without the script an arrow does nothing, so the page hides them.
    it("has named arrows, hidden until the script runs, where it has a row", () => {
      const document = open(html);
      const inRow = document.querySelectorAll(".video-row > div > button.yt");
      const nav = document.querySelector(".video-row + .video-nav[hidden]");
      const arrows = Array.from(
        nav?.querySelectorAll("button") ?? [],
        (el) => ({
          turn: el.getAttribute("data-turn"),
          type: el.getAttribute("type"),
          named: !!el.getAttribute("aria-label")?.trim(),
        }),
      );
      const row = videos === ROW;
      expect(inRow.length).toBe(row ? ROW.length : 0);
      expect(arrows).toEqual(
        row
          ? ["-1", "1"].map((turn) => ({ turn, type: "button", named: true }))
          : [],
      );
    });

    it("asks YouTube for nothing as it loads", () => {
      const document = open(html);
      // A link to a video is fine; a preconnect or a picture is not.
      const loads = Array.from(
        document.querySelectorAll("link[href], [src], [srcset], [poster]"),
        (el) =>
          ["href", "src", "srcset", "poster"]
            .map((name) => el.getAttribute(name) ?? "")
            .join(" ")
            .trim(),
      );
      expect(loads).toContain("/youtube.js");
      expect(loads.filter((load) => YOUTUBE.test(load))).toEqual([]);
    });

    it("plays each of them, none twice", () => {
      const played = videos.map((video) => {
        const document = open(html);
        run(document);
        press(document, video);
        return player(document);
      });
      expect(new Set(played).size).toBe(videos.length);
    });
  });
