// The videos on /small-business and /hosted (site/youtube.js). A page shows
// its own picture in a button, and nothing of YouTube loads before the
// visitor presses it: the privacy policy says so. The video ids are not
// repeated here, so a new upload changes one line of site/youtube.js.
//
// On /small-business the videos stand in a row with two arrows. happy-dom has no
// layout, so those cases give the row one: columns of a set width, and a slide
// that ends when the case says so. Snapping, full screen and a real slide need
// a browser.
//
// Each case has its own window, so a listener on the document never outlives
// its case.

import { afterEach, describe, expect, it } from "bun:test";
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
  const button = document.querySelector(`button[data-video="${video}"]`);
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

/** The row of /small-business, with a layout that shows `shown` videos at a
 *  time. */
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
  let columns = shown;
  let left = 0;
  let top = 0;
  /** Where a slide that is under way ends. */
  let goal = 0;
  const behaviors: string[] = [];
  const step = () => ROW_WIDTH / columns;
  const end = () => (ROW.length - columns) * step();
  const rect = (x: number, width: number) => ({
    ...{ left: x, x, right: x + width, width },
    ...{ top, y: top, bottom: top + 500, height: 500 },
  });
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
    offsetWidth: () => ROW_WIDTH,
    scrollWidth: () => ROW.length * step(),
    scrollLeft: () => left,
    getBoundingClientRect: () => () => rect(ROW_LEFT, ROW_WIDTH),
    scrollTo: () => (to: { left: number; behavior?: string }) => {
      behaviors.push(to.behavior ?? "auto");
      goal = Math.min(Math.max(to.left, 0), end());
      if (to.behavior !== "smooth") moveTo(goal);
    },
  });
  Array.from(row.children).forEach((place, i) =>
    stub(place, {
      offsetWidth: step,
      offsetLeft: () => ROW_LEFT + i * step(),
      getBoundingClientRect: () => () =>
        rect(ROW_LEFT + i * step() - left, step()),
    }),
  );
  const sized: (() => void)[] = [];
  stub(window, {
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
  run(document);

  const arrow = (turn: number) =>
    document.querySelector(`.video-nav [data-turn="${turn}"]`)!;
  return {
    document,
    behaviors,
    press: (turn: 1 | -1) =>
      (arrow(turn) as unknown as { click(): void }).click(),
    /** The slide gets to its end. */
    arrive: () => moveTo(goal),
    /** The visitor moves the row by hand, to this many videos from its start. */
    drag: (place: number) => moveTo(place * step()),
    scrollPage: () => {
      top -= 2000;
      window.dispatchEvent(new window.Event("scroll"));
      moveTo(left);
    },
    resize: (count: number) => {
      const place = left / step();
      const before = left;
      columns = count;
      left = Math.min(place * step(), end());
      goal = left;
      // A browser keeps the first video in its place, and tells the row so
      // before it tells an observer of the width.
      if (left !== before) moveTo(left);
      for (const callback of sized) callback();
      window.dispatchEvent(new window.Event("resize"));
    },
    /** The first video in view, and the arrows that can still move the row. */
    state: () => ({
      first: Math.round(left / step()),
      arrows: [-1, 1].filter(
        (turn) => arrow(turn).getAttribute("aria-disabled") !== "true",
      ),
    }),
    playing: () =>
      ROW.filter((video) =>
        document.getElementById(video)!.querySelector("iframe"),
      ),
  };
}

describe("the row of videos", () => {
  it.each([
    [2, [0, 2]],
    [1, [0, 1, 2, 3]],
  ])("moves by the %i in view and stops at its ends", (shown, stops) => {
    const row = videoRow(shown);
    const last = stops.length - 1;
    const at = (i: number) => ({
      first: stops[i],
      arrows: [...(i > 0 ? [-1] : []), ...(i < last ? [1] : [])],
    });
    const turn = (by: 1 | -1) => {
      row.press(by);
      row.arrive();
    };
    expect(
      row.document.querySelector(".video-nav")!.hasAttribute("hidden"),
    ).toBe(false);
    expect(row.state()).toEqual(at(0));
    for (let i = 1; i <= last; i++) {
      turn(1);
      expect(row.state()).toEqual(at(i));
    }
    turn(1);
    expect(row.state()).toEqual(at(last));
    for (let i = last - 1; i >= 0; i--) {
      turn(-1);
      expect(row.state()).toEqual(at(i));
    }
    turn(-1);
    expect(row.state()).toEqual(at(0));
  });

  it("counts a second press from where the first one goes", () => {
    const row = videoRow(1);
    row.press(1);
    row.press(1);
    row.arrive();
    expect(row.state().first).toBe(2);
    // By hand to another place: the next press counts from there.
    row.drag(0);
    row.press(1);
    row.arrive();
    expect(row.state().first).toBe(1);
  });

  it("knows its ends again after a new width", () => {
    const row = videoRow(2);
    row.press(1);
    row.arrive();
    row.resize(1);
    expect(row.state()).toEqual({ first: 2, arrows: [-1, 1] });
    row.press(1);
    row.arrive();
    expect(row.state()).toEqual({ first: 3, arrows: [-1] });
  });

  it.each([
    ["hvac", 1, 0],
    ["founders", 3, 2],
  ])(
    "keeps the film in view when a turned phone shows fewer videos: %s",
    (video, place, first) => {
      const row = videoRow(2);
      row.drag(first);
      press(row.document, video);
      row.resize(1);
      expect(row.playing()).toEqual([video]);
      expect(row.state().first).toBe(place);
    },
  );

  it("slides, or jumps for a visitor who wants less motion", () => {
    const slides = [false, true].map((calm) => {
      const row = videoRow(1, { calm });
      row.press(1);
      row.arrive();
      expect(row.state().first).toBe(1);
      return row.behaviors.at(-1) === "smooth";
    });
    expect(slides).toEqual([true, false]);
  });

  it("stops a film only when the row has moved all of it out of view", () => {
    const row = videoRow(2);
    press(row.document, "hvac");
    const film = row.document.querySelector("iframe");
    // First in the row, then half of it, then the page moves on.
    for (const move of [
      () => row.drag(1),
      () => row.drag(1.5),
      () => row.scrollPage(),
    ]) {
      move();
      expect(row.playing()).toEqual(["hvac"]);
      // Another player would start the film again.
      expect(row.document.querySelector("iframe") === film).toBe(true);
    }
    row.drag(2);
    expect(row.playing()).toEqual([]);
    expect(row.document.querySelectorAll("#hvac button.yt").length).toBe(1);
    // The same on the other side, and a picture that came back still plays.
    press(row.document, "creator");
    expect(row.playing()).toEqual(["creator"]);
    row.drag(0);
    expect(row.playing()).toEqual([]);
    press(row.document, "hvac");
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
