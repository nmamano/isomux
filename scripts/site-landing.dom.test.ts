// The landing page's script, site/landing.js (task d1d69693), run on the real
// parts of each landing and Hosted page that loads it. The live offices: a box shows a
// picture until the demo in its frame says ready, then the frame takes the
// picture's place and gets "go" (the demo's half is in
// ui/demo-hero.dom.test.tsx). Then the "Get started" buttons, the changing words,
// the row of quotes and the clips. The frames, the sizes on screen and the window width
// are fakes: happy-dom lays out nothing.

import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assetVersion } from "../site-host/server.ts";
import { pageVersioner } from "../site-host/version-assets.ts";
import { setUpDomTestFile, stubGlobal } from "../ui/test-support/dom.ts";

setUpDomTestFile();
// Before the fake timers, which put back what they find.
stubGlobal("requestAnimationFrame", (done: () => void) => setTimeout(done, 16));

const SITE = join(import.meta.dir, "..", "site");
const SCRIPT = readFileSync(join(SITE, "landing.js"), "utf8");
const pagesOf = (page: string) =>
  ["", "es/", "ca/", "zh/"]
    .map((lang) => ({
      name: `${lang}${page}.html`,
      html: readFileSync(join(SITE, `${lang}${page}.html`), "utf8"),
    }))
    .filter(({ html }) => html.includes('src="/landing.js"'));
const PAGES = pagesOf("index");
const HOSTED = pagesOf("hosted");

type Frame = HTMLElement & { src: string; words: string[] };
type Watcher = {
  report(entries: object[]): void;
  targets: Set<Element>;
  near: boolean;
};

let width = 1440;
let calm = false;
let watchers: Watcher[] = [];
let queries: { max: number; tell: (() => void)[] }[] = [];
let sizers: { report(): void; targets: Set<Element> }[] = [];
let putBack: () => void = () => {};

// Own members over the document's prototype ones: a delete puts those back.
function ownMember(
  name: "readyState" | "createElement" | "hidden" | "visibilityState",
  value: unknown,
): void {
  Object.defineProperty(document, name, { configurable: true, value });
}

// The visitor goes to another tab, or comes back.
function tabHidden(hidden: boolean): void {
  ownMember("hidden", hidden);
  ownMember("visibilityState", hidden ? "hidden" : "visible");
  document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
}

beforeEach(() => {
  watchers = [];
  queries = [];
  sizers = [];
  calm = false;
  jest.useFakeTimers();
  ownMember("readyState", "complete");
  stubGlobal("matchMedia", (query: string) => {
    const max = Number(/max-width: (\d+)px/.exec(query)?.[1] ?? -1);
    const entry = { max, tell: [] as (() => void)[] };
    queries.push(entry);
    return {
      get matches() {
        return query.includes("reduced-motion") ? calm : width <= max;
      },
      addEventListener: (_: string, fn: () => void) => entry.tell.push(fn),
    };
  });
  stubGlobal(
    "IntersectionObserver",
    class {
      watcher: Watcher;
      constructor(
        report: Watcher["report"],
        options: { rootMargin?: string } = {},
      ) {
        this.watcher = {
          report,
          targets: new Set(),
          near: options.rootMargin !== undefined,
        };
        watchers.push(this.watcher);
      }
      observe(el: Element) {
        this.watcher.targets.add(el);
      }
      unobserve(el: Element) {
        this.watcher.targets.delete(el);
      }
      disconnect() {
        this.watcher.targets.clear();
      }
    },
  );
  stubGlobal(
    "ResizeObserver",
    class {
      targets = new Set<Element>();
      constructor(public report: () => void) {
        sizers.push(this);
      }
      observe(el: Element) {
        this.targets.add(el);
      }
      disconnect() {
        this.targets.clear();
      }
    },
  );
  const create = document.createElement.bind(document);
  ownMember("createElement", (tag: string) => {
    if (tag !== "iframe") return create(tag);
    const words: string[] = [];
    return Object.assign(create("div"), {
      src: "",
      words,
      contentWindow: {
        postMessage: (word: string, to: string) =>
          words.push(to === location.origin ? word : `${word} to ${to}`),
      },
    });
  });
});
afterEach(() => {
  putBack();
  putBack = () => {};
  jest.useRealTimers();
  delete (document as { readyState?: unknown }).readyState;
  delete (document as { createElement?: unknown }).createElement;
  delete (document as { hidden?: unknown }).hidden;
  delete (document as { visibilityState?: unknown }).visibilityState;
  document.body.innerHTML = "";
  document.documentElement.removeAttribute("data-theme-mode");
});

const parsed = new Map<string, Document>();
/** Puts the page's two boxes, and its other parts that match, in the document. */
function put(html: string, parts = ""): void {
  let page = parsed.get(html);
  if (!page) {
    // Without the page's own scripts and styles, which happy-dom tries to load.
    page = new DOMParser().parseFromString(
      html.replace(/<(script|style)\b[^]*?<\/\1>|<link\b[^>]*>/g, ""),
      "text/html",
    );
    parsed.set(html, page);
  }
  const found = page.querySelectorAll(".live-office" + parts);
  document.body.innerHTML = [...found].map((b) => b.outerHTML).join("");
  // The page's own script puts the picture in while the page is read.
  document
    .querySelector(".hero-pic")
    ?.appendChild(document.createElement("img"));
}
/** The page's two boxes at a window width, with the script run on them. */
function open(html: string, at: number) {
  width = at;
  put(html);
  const hero = document.querySelector<HTMLElement>(".hero-pic")!;
  const below = document.querySelector<HTMLElement>(".whole-office")!;
  new Function(SCRIPT)();
  return { hero, below };
}
const framesOf = (box: HTMLElement) =>
  [...box.children].filter((el) => "words" in el) as Frame[];
const frameOf = (box: HTMLElement) => framesOf(box)[0];
// The pictures show the English demo, so each page asks for that one.
const langOf = (frame: Frame) =>
  new URL(frame.src, location.origin).searchParams.get("lang");
const isLive = (box: HTMLElement) => box.classList.contains("live");
function ready(frame: Frame): void {
  window.dispatchEvent(
    Object.assign(new Event("message"), {
      data: "isomux-hero-ready",
      source: (frame as unknown as { contentWindow: unknown }).contentWindow,
      origin: location.origin,
    }),
  );
}
function sharp(hero: HTMLElement): void {
  hero.classList.add("sharp");
  hero.querySelector("img")!.dispatchEvent(new Event("load"));
}
/** The height of each box on screen. */
function onScreen(heights: [HTMLElement, number][]): void {
  for (const w of watchers) {
    const entries = heights
      .filter(([box]) => w.targets.has(box))
      .map(([target, height]) => ({
        target,
        isIntersecting: height > 0,
        intersectionRect: { height },
      }));
    if (entries.length && !w.near) w.report(entries);
  }
}
function comesNear(box: HTMLElement): void {
  for (const w of watchers)
    if (w.near && w.targets.has(box))
      w.report([{ target: box, isIntersecting: true }]);
}
/** The report of a change on the page's root, which comes in a later task. */
async function themeSeen(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve();
    jest.advanceTimersByTime(1);
  }
}
function resize(to: number): void {
  const was = width;
  width = to;
  for (const q of queries)
    if (was <= q.max !== to <= q.max) for (const fn of q.tell) fn();
}

it("runs on the English landing and Hosted pages", () => {
  expect(PAGES.map((p) => p.name)).toContain("index.html");
  expect(HOSTED.map((p) => p.name)).toContain("hosted.html");
});

// Its one office is on the first screen, with no hero before it.
describe.each(HOSTED)("the live office of $name", ({ html }) => {
  const openHosted = (at: number) => {
    width = at;
    put(html);
    new Function(SCRIPT)();
    const boxes = document.querySelectorAll<HTMLElement>(".live-office");
    expect(boxes.length).toBe(1);
    return boxes[0];
  };

  it("loads after the page, with no scroll, and moves only on screen", () => {
    ownMember("readyState", "interactive");
    const box = openHosted(1440);
    jest.advanceTimersByTime(2000);
    expect(framesOf(box).length).toBe(0);
    window.dispatchEvent(new Event("load"));
    expect(framesOf(box).map(langOf)).toEqual(["en"]);
    onScreen([[box, 400]]);
    ready(frameOf(box));
    jest.advanceTimersByTime(2000);
    expect(isLive(box)).toBe(true);
    onScreen([[box, 0]]);
    expect(frameOf(box).words).toEqual(["isomux-hero-go", "isomux-hero-stop"]);
  });

  it("stays a picture on a phone, and loads when the window gets wide", () => {
    const box = openHosted(390);
    onScreen([[box, 300]]);
    jest.advanceTimersByTime(2000);
    expect(framesOf(box).length).toBe(0);
    resize(1440);
    expect(framesOf(box).length).toBe(1);
    ready(frameOf(box));
    jest.advanceTimersByTime(2000);
    expect(isLive(box)).toBe(true);
  });
});

describe.each(PAGES)("the live offices of $name", ({ html }) => {
  it("loads the second office after the hero's, near the screen and at rest; only the office with the most of it on screen moves", () => {
    const { hero, below } = open(html, 1440);
    onScreen([[hero, 700]]);
    // Ready is not enough: the hero's sharp picture comes first.
    ready(frameOf(hero));
    jest.advanceTimersByTime(2000);
    expect(isLive(hero)).toBe(false);
    comesNear(below);
    jest.advanceTimersByTime(2000);
    expect(framesOf(below).length).toBe(0);

    sharp(hero);
    jest.advanceTimersByTime(2000);
    expect([isLive(hero), frameOf(hero).words.join()]).toEqual([
      true,
      "isomux-hero-go",
    ]);
    // At rest, but the second office is far from the screen.
    window.dispatchEvent(new Event("scroll"));
    jest.advanceTimersByTime(2000);
    expect(framesOf(below).length).toBe(0);
    comesNear(below);
    // A scroll starts the wait again.
    jest.advanceTimersByTime(200);
    window.dispatchEvent(new Event("scroll"));
    jest.advanceTimersByTime(200);
    expect(framesOf(below).length).toBe(0);
    jest.advanceTimersByTime(200);
    expect(framesOf(below).length).toBe(1);

    const words = () =>
      [hero, below].map((box) =>
        frameOf(box)
          .words.map((w) => w.replace("isomux-hero-", ""))
          .join(),
      );
    onScreen([
      [hero, 100],
      [below, 400],
    ]);
    // The second office is not there yet: the hero goes on.
    expect(words()).toEqual(["go", ""]);
    ready(frameOf(below));
    jest.advanceTimersByTime(2000);
    expect(isLive(below)).toBe(true);
    expect(words()).toEqual(["go,stop", "go"]);
    onScreen([
      [hero, 500],
      [below, 100],
    ]);
    expect(words()).toEqual(["go,stop,go", "go,stop"]);
    onScreen([
      [hero, 0],
      [below, 0],
    ]);
    expect(words()).toEqual(["go,stop,go,stop", "go,stop"]);
  });

  it("puts only the frame of the present width in the picture's place", () => {
    const { hero } = open(html, 1440);
    onScreen([[hero, 700]]);
    sharp(hero);
    const wide = frameOf(hero);
    resize(600);
    expect(framesOf(hero).length).toBe(1);
    const phone = frameOf(hero);
    expect(phone.src).not.toBe(wide.src);
    expect([wide, phone].map(langOf)).toEqual(["en", "en"]);
    // The replaced frame says ready late.
    ready(wide);
    jest.advanceTimersByTime(2000);
    expect(isLive(hero)).toBe(false);
    // The width changes between ready and the swap.
    ready(phone);
    resize(1440);
    jest.advanceTimersByTime(2000);
    expect(isLive(hero)).toBe(false);
    expect(framesOf(hero).map((f) => f.src)).toEqual([wide.src]);
    ready(frameOf(hero));
    jest.advanceTimersByTime(2000);
    expect(isLive(hero)).toBe(true);
    expect([wide, phone, frameOf(hero)].map((f) => f.words.length)).toEqual([
      0, 0, 1,
    ]);

    // The width changes while the office moves: the new frame hears nothing
    // before it is live, then its own go.
    resize(600);
    onScreen([[hero, 300]]);
    expect(frameOf(hero).words).toEqual([]);
    ready(frameOf(hero));
    jest.advanceTimersByTime(2000);
    expect(frameOf(hero).words).toEqual(["isomux-hero-go"]);
  });

  // The hero's still comes from a script in the page's head, the second
  // office's from its <source>, and the live scenes from the boxes' data.
  it("shows the building once: below the hero on a wide window, in the hero on a phone, the still and the live office alike", () => {
    const early = [...html.matchAll(/<script>([^]*?)<\/script>/g)].find(
      ([, code]) => code.includes("window.heroStill ="),
    )![1];
    const building = (address: string) => /building|overview/.test(address);
    const at = (px: number) => {
      const { hero, below } = open(html, px);
      new Function(early)();
      const page = window as unknown as { heroStill?: HTMLImageElement };
      const still = page.heroStill!.getAttribute("src")!;
      delete page.heroStill;
      const picture = below.querySelector("picture")!;
      const source = picture.querySelector("source")!;
      const max = /max-width: (\d+)px/.exec(source.getAttribute("media")!)![1];
      const second =
        px <= Number(max)
          ? source.getAttribute("srcset")!
          : picture.querySelector("img")!.getAttribute("src")!;
      onScreen([[hero, 300]]);
      sharp(hero);
      ready(frameOf(hero));
      jest.advanceTimersByTime(2000);
      comesNear(below);
      jest.advanceTimersByTime(2000);
      return {
        px,
        hero: [still, frameOf(hero).src].map(building),
        below: [second, ...framesOf(below).map((f) => f.src)].map(building),
      };
    };
    const widths = [390, 700, 701, 900, 1440];
    expect(widths.map(at)).toEqual(
      widths.map((px) =>
        px <= 700
          ? { px, hero: [true, true], below: [false] }
          : { px, hero: [false, false], below: [true, true] },
      ),
    );
  });

  it("keeps the second picture on a phone, and loads its office when the window gets wide", () => {
    const { hero, below } = open(html, 390);
    onScreen([[hero, 300]]);
    sharp(hero);
    ready(frameOf(hero));
    jest.advanceTimersByTime(2000);
    expect(isLive(hero)).toBe(true);
    comesNear(below);
    jest.advanceTimersByTime(2000);
    expect(framesOf(below).length).toBe(0);
    resize(1440);
    expect(framesOf(below).map(langOf)).toEqual(["en"]);
  });
});

describe.each(PAGES)("the parts below the hero of $name", ({ name, html }) => {
  it("Get started takes the keyboard to the ways to start, which light up once they are on screen", () => {
    put(html, ', .ways, a[href="#get-started"]');
    const ways = document.querySelector<HTMLElement>(".ways")!;
    ways.scrollIntoView = () => {};
    new Function(SCRIPT)();
    const buttons = document.querySelectorAll<HTMLElement>("body > a");
    expect(buttons.length).toBe(1);
    const lit = () => ways.classList.contains("lit");
    for (const button of buttons) {
      button.focus();
      button.click();
      expect(document.activeElement).toBe(ways);
      // A browser focuses it only with this; happy-dom always does.
      expect(ways.getAttribute("tabindex")).toBe("-1");
      onScreen([[ways, 0]]);
      expect(lit()).toBe(false);
      onScreen([[ways, 130]]);
      expect(lit()).toBe(true);
      ways.firstElementChild!.dispatchEvent(
        new Event("animationend", { bubbles: true }),
      );
      expect(lit()).toBe(false);
    }
  });

  // The headings with a word that changes, and the time between two changes. The
  // hero's word changes in English only.
  const HERO = {
    name: "the hero link",
    at: ".hero h1",
    part: ".step-up",
    every: 6000,
  };
  const OFFICE = {
    name: "the office heading",
    at: "#whole-office h2",
    part: "",
    every: 2500,
  };
  const english = name === "index.html";
  const TURNS = english ? [HERO, OFFICE] : [OFFICE];
  const text = (el: Element) => el.textContent!.replace(/\s+/g, " ").trim();
  function putTurn({ at, part }: { at: string; part: string }) {
    put(html, `, ${at}`);
    const heading = document.querySelector<HTMLElement>(at.split(" ")[1])!;
    const turn = heading.querySelector<HTMLElement>(`${part} .turn`)!;
    expect(turn).not.toBeNull();
    const words = [text(turn), ...turn.dataset.words!.split("|")];
    // The script watches the element that holds the word.
    const seen = (height: number) => onScreen([[turn.parentElement!, height]]);
    // The part that rolls, which a screen reader does not read.
    const place = () =>
      turn.querySelector<HTMLElement>('[aria-hidden="true"]')!;
    // After the roll, only the new word is left.
    const shown = () => text(place());
    return { heading, turn, words, seen, place, shown };
  }

  it.each(TURNS)(
    "the word of $name goes round while it is in view, and a screen reader keeps the first one",
    ({ every, ...which }) => {
      const { heading, words, seen, shown } = putTurn(which);
      const written = text(heading);
      expect(words.length).toBeGreaterThan(1);
      expect(new Set(words).size).toBe(words.length);
      new Function(SCRIPT)();
      const read = () => {
        const copy = heading.cloneNode(true) as Element;
        for (const el of copy.querySelectorAll('[aria-hidden="true"]'))
          el.remove();
        return text(copy);
      };
      // From one second after a change to one second after the next one.
      const next = (from: string, to: string) => {
        jest.advanceTimersByTime(every - 1100);
        expect(shown()).toBe(from);
        jest.advanceTimersByTime(1100);
        expect(shown()).toBe(to);
        expect(read()).toBe(written);
      };
      jest.advanceTimersByTime(20_000);
      expect(text(heading)).toBe(written);

      seen(40);
      // A second report must not make a second clock.
      seen(40);
      expect(shown()).toBe(words[0]);
      jest.advanceTimersByTime(1000);
      const round = [...words, words[0], words[1]];
      for (let i = 1; i < round.length; i++) next(round[i - 1], round[i]);
      seen(0);
      jest.advanceTimersByTime(20_000);
      expect(shown()).toBe(words[1]);
      seen(40);
      jest.advanceTimersByTime(1000);
      next(words[1], words[2 % words.length]);
    },
  );

  it.each(TURNS)(
    "a visitor who comes to the tab sees the same word of $name for a full wait",
    ({ every, ...which }) => {
      const { words, seen, shown } = putTurn(which);
      const word = (i: number) => words[i % words.length];
      // The word stays until just before the end of a wait that starts now, and
      // one roll after the end the next word is alone.
      const fullWait = (i: number) => {
        jest.advanceTimersByTime(every - 100);
        expect(shown()).toBe(word(i));
        jest.advanceTimersByTime(900);
        expect(shown()).toBe(word(i + 1));
      };
      // From the end of a full wait to just before the next change.
      const late = () => jest.advanceTimersByTime(every - 900);

      // The page opens in a tab behind this one.
      tabHidden(true);
      new Function(SCRIPT)();
      seen(40);
      jest.advanceTimersByTime(every * 3 + 1000);
      expect(shown()).toBe(word(0));
      tabHidden(false);
      fullWait(0);

      // The visitor leaves late in a wait, for a long time.
      late();
      tabHidden(true);
      jest.advanceTimersByTime(every * 3 + 1000);
      expect(shown()).toBe(word(1));
      tabHidden(false);
      fullWait(1);

      // The tab was in view behind another window: only the window's focus tells.
      late();
      window.dispatchEvent(new Event("focus"));
      fullWait(2);

      // A browser can tell both at once, which makes one clock.
      late();
      tabHidden(true);
      tabHidden(false);
      window.dispatchEvent(new Event("focus"));
      fullWait(3);

      // Another window takes the focus and this one stays in view.
      window.dispatchEvent(new Event("blur"));
      jest.advanceTimersByTime(every);
      expect(shown()).toBe(word(5));

      // Out of view, neither starts it; back in view, it goes on.
      seen(0);
      tabHidden(true);
      tabHidden(false);
      window.dispatchEvent(new Event("focus"));
      jest.advanceTimersByTime(every * 3 + 1000);
      expect(shown()).toBe(word(5));
      seen(40);
      fullWait(5);
    },
  );

  it.each(TURNS)(
    "leaves $name as written for a visitor who wants less motion",
    (which) => {
      calm = true;
      const { heading, seen } = putTurn(which);
      const written = heading.innerHTML;
      new Function(SCRIPT)();
      seen(40);
      tabHidden(true);
      tabHidden(false);
      window.dispatchEvent(new Event("focus"));
      jest.advanceTimersByTime(20_000);
      expect(heading.innerHTML).toBe(written);
    },
  );

  // The words laid out: each phrase has the width that the test gives it. The
  // script writes its sizes in em, and these are in px.
  function openTurn(which: typeof HERO, widths: number[]) {
    const FONT = 20;
    const { turn, words, seen, place } = putTurn(which);
    turn.style.fontSize = `${FONT}px`;
    let now = widths;
    const own = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "offsetWidth",
    )!;
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
      configurable: true,
      get(this: HTMLElement) {
        return now[words.indexOf(text(this))] ?? 0;
      },
    });
    putBack = () =>
      Object.defineProperty(HTMLElement.prototype, "offsetWidth", own);
    new Function(SCRIPT)();
    seen(40);
    const px = (em: string) => Math.round(parseFloat(em) * FONT * 100) / 100;
    const sizes = () => {
      // "none" gives NaN, which equals no size.
      const move = turn.nextElementSibling
        ?.getAttribute("style")
        ?.match(/transform:([^;]+)/);
      return {
        place: px(place().style.width),
        arrow: move ? px(/translateX\((.+)em\)/.exec(move[1])?.[1] ?? "") : 0,
      };
    };
    return {
      turn,
      sizes,
      next: () => {
        jest.advanceTimersByTime(which.every);
        return sizes();
      },
      // A font arrives, or the text gets another size.
      resize: (to: number[]) => {
        now = to;
        for (const s of sizers)
          if ([...s.targets].some((el) => turn.contains(el))) s.report();
        return sizes();
      },
    };
  }

  if (english)
    it("the hero's line keeps the first word's width, and the arrow goes to the end of the word that shows", () => {
      // A narrower second word, and a wider one.
      for (const [first, second] of [
        [60, 45],
        [60, 63],
      ]) {
        const { turn, sizes, next, resize } = openTurn(HERO, [first, second]);
        // Nothing between the word and the arrow, a space neither.
        expect((turn.nextSibling as Element).tagName.toLowerCase()).toBe("svg");
        const one = { place: first, arrow: 0 };
        const two = { place: first, arrow: second - first };
        expect([sizes(), next(), next(), next()]).toEqual([one, two, one, two]);
        // Both words get new widths while the second one shows.
        expect(resize([80, 50])).toEqual({ place: 80, arrow: -30 });
        expect(next()).toEqual({ place: 80, arrow: 0 });
        putBack();
      }
    });

  it("the office heading's line goes with the width of the word that shows", () => {
    const { sizes, next, resize } = openTurn(OFFICE, [60, 90, 40, 70]);
    const places = [sizes(), next(), next()].map((s) => s.place);
    expect(places).toEqual([60, 90, 40]);
    expect(resize([60, 90, 50, 70]).place).toBe(50);
  });

  // The row laid out: each quote is 300 px, and `shown` of them fit. A smooth
  // move ends when the test says so.
  function openQuotes(shown = 1) {
    put(html, ", .quote-box");
    const row = document.querySelector<HTMLElement>(".quotes")!;
    const written = [...row.children];
    const count = written.length;
    const STEP = 300;
    let goal: number | null = null;
    const targets: number[] = [];
    const scrolled = (left: number) => {
      row.scrollLeft = left;
      row.dispatchEvent(new Event("scroll"));
    };
    Object.defineProperty(row, "clientWidth", { value: STEP * shown });
    const rect = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const place = [...row.children].indexOf(this);
      const left = place < 0 ? 0 : place * STEP - row.scrollLeft;
      return { left } as DOMRect;
    };
    putBack = () => (Element.prototype.getBoundingClientRect = rect);
    row.scrollTo = ((to: { left: number; behavior: string }) => {
      targets.push(to.left);
      goal = to.behavior === "smooth" ? to.left : null;
      if (goal === null) scrolled(to.left);
    }) as typeof row.scrollTo;
    new Function(SCRIPT)();
    const watcher = watchers.find((w) => w.targets.has(row))!;
    const [back, on] =
      document.querySelectorAll<HTMLElement>(".quote-nav button");
    return {
      ...{ row, written, count, back, on, scrolled },
      // Which quote is at the left edge.
      first: () => Math.round(row.scrollLeft / STEP) % count,
      moving: () => goal !== null,
      // A smooth move ends, and the row stands still.
      arrive: () => {
        if (goal !== null) scrolled(goal);
        goal = null;
        jest.advanceTimersByTime(200);
      },
      inView: () => watcher.report([{ target: row, isIntersecting: true }]),
      // Every move so far ended on quotes, never past an end of the row.
      inRow: () =>
        targets.every(
          (left) => left >= 0 && left <= (row.children.length - shown) * STEP,
        ),
    };
  }

  it("the quotes go round in both directions, and a visitor meets each one once", () => {
    const q = openQuotes();
    // For a screen reader, the keyboard and the page search.
    const met = [...q.row.children].filter(
      (el) =>
        !(el as HTMLElement).inert && el.getAttribute("aria-hidden") !== "true",
    );
    expect(met.length).toBe(q.count);
    expect(met.every((el, at) => el === q.written[at])).toBe(true);
    const ids = [...document.querySelectorAll("[id]")].map((el) => el.id);
    expect(new Set(ids).size).toBe(ids.length);

    expect(q.first()).toBe(0);
    const next = (button: HTMLElement) => {
      button.click();
      q.arrive();
      return q.first();
    };
    const last = q.count - 1;
    const round = q.written.map((_, at) => (at + 1) % q.count);
    expect(round.map(() => next(q.on))).toEqual(round);
    expect([next(q.back), next(q.back), next(q.on)]).toEqual([
      last,
      last - 1,
      last,
    ]);
  });

  it("many fast clicks on an arrow never reach an end of the row", () => {
    for (const shown of [1, 2, 3]) {
      const q = openQuotes(shown);
      for (const button of [q.on, q.back]) {
        // Three rounds, and no move ends before the next click.
        for (let click = 0; click < 3 * q.count; click++) button.click();
        q.arrive();
        const left = q.row.scrollLeft;
        button.click();
        q.arrive();
        expect({ shown, moved: q.row.scrollLeft !== left }).toEqual({
          shown,
          moved: true,
        });
      }
      expect({ shown, inRow: q.inRow() }).toEqual({ shown, inRow: true });
      putBack();
    }
  });

  it("the quotes move on by themselves only in view, not under the mouse or the keyboard, and not after the visitor moved them", () => {
    const q = openQuotes();
    // True when the row moved by itself, to the next quote.
    const moves = () => {
      const from = q.first();
      jest.advanceTimersByTime(9000);
      const moved = q.moving();
      q.arrive();
      return moved && q.first() === (from + 1) % q.count;
    };
    const pointer = (type: string) =>
      q.row.parentElement!.dispatchEvent(
        Object.assign(new Event(type), { pointerType: "mouse" }),
      );
    const seen: Record<string, boolean> = { "out of view": moves() };
    q.inView();
    seen["in view"] = moves();
    pointer("pointerenter");
    seen["under the mouse"] = moves();
    pointer("pointerleave");
    seen["mouse gone"] = moves();
    q.row.focus();
    seen["with the keyboard"] = moves();
    q.row.blur();
    seen["keyboard gone"] = moves();
    q.on.click();
    q.arrive();
    seen["after a click"] = moves();
    expect(seen).toEqual({
      "out of view": false,
      "in view": true,
      "under the mouse": false,
      "mouse gone": true,
      "with the keyboard": false,
      "keyboard gone": true,
      "after a click": false,
    });
  });

  it("the row waits for the finger to go before it comes back from a copy, and a swipe ends the moves by themselves", () => {
    const q = openQuotes();
    q.inView();
    const touch = (type: string, touches: number) =>
      q.row.dispatchEvent(
        Object.assign(new Event(type), { touches: { length: touches } }),
      );
    const start = q.row.scrollLeft;
    const copy = start + 300 * q.count;
    touch("touchstart", 1);
    q.scrolled(copy);
    jest.advanceTimersByTime(1000);
    expect(q.row.scrollLeft).toBe(copy);
    touch("touchend", 0);
    jest.advanceTimersByTime(1000);
    expect(q.row.scrollLeft).toBe(start);
    jest.advanceTimersByTime(20_000);
    expect(q.moving()).toBe(false);
  });

  it("for a visitor who wants less motion, the quotes move only by the arrows, with no slide", () => {
    calm = true;
    const q = openQuotes();
    q.inView();
    jest.advanceTimersByTime(20_000);
    expect(q.first()).toBe(0);
    q.on.click();
    expect([q.moving(), q.first()]).toEqual([false, 1]);
  });

  // A browser stops a video that gets a new file.
  function openClips(page = html) {
    put(page, ", .clips");
    const clips = [...document.querySelectorAll<HTMLVideoElement>(".clip")];
    const plays = new Set<Element>();
    const loads: string[] = [];
    for (const clip of clips) {
      let file = "";
      Object.defineProperties(clip, {
        src: {
          get: () => file,
          set: (to: string) => {
            file = to;
            loads.push(to);
            plays.delete(clip);
          },
        },
        poster: { value: "", writable: true },
        paused: { get: () => !plays.has(clip) },
        play: { value: async () => void plays.add(clip) },
        pause: { value: () => void plays.delete(clip) },
      });
    }
    new Function(SCRIPT)();
    const file = (clip: HTMLVideoElement, mode: string) =>
      `/features/${clip.dataset.clip}-${mode}.mp4`;
    return { clips, plays, loads, file };
  }

  it("a clip plays only in view, also when a jump down the page shows it before it comes near, and keeps on in the other theme", async () => {
    const { clips, plays, loads, file } = openClips();
    const [clip, other] = clips;
    comesNear(other);
    expect([other.src, plays.size]).toEqual([file(other, "dark"), 0]);

    // The browser reports the two in any order.
    onScreen([[clip, 300]]);
    comesNear(clip);
    expect([clip.src, plays.has(clip)]).toEqual([file(clip, "dark"), true]);
    onScreen([[clip, 0]]);
    expect(plays.size).toBe(0);
    onScreen([[clip, 300]]);
    expect(plays.has(clip)).toBe(true);
    // It goes on from where it was: a new load starts it again.
    expect(loads).toEqual([other, clip].map((c) => file(c, "dark")));

    document.documentElement.setAttribute("data-theme-mode", "light");
    await themeSeen();
    expect(clips.slice(0, 3).map((c) => c.src)).toEqual([
      file(clip, "light"),
      file(other, "light"),
      "",
    ]);
    expect([...plays]).toEqual([clip]);
  });

  // The page as the image serves it (site-host/version-assets.ts). An address
  // that a script puts together from parts has no version, and a browser then
  // shows an old clip in a new page.
  it("loads each clip and its poster with the version of the file", async () => {
    const { clips } = openClips((await pageVersioner(SITE)(html)).html);
    const files = new Set<string>();
    const unversioned = () =>
      clips
        .flatMap((clip) => [clip.src, clip.poster])
        .filter((address) => {
          const [path, query] = address.split("?");
          files.add(path);
          return query !== `v=${assetVersion(readFileSync(join(SITE, path)))}`;
        });
    clips.forEach(comesNear);
    expect(unversioned()).toEqual([]);
    document.documentElement.setAttribute("data-theme-mode", "light");
    await themeSeen();
    expect(unversioned()).toEqual([]);
    // A clip and a poster for each theme.
    expect(files.size).toBe(clips.length * 4);
  });

  it("the clips show a still picture to a visitor who wants less motion", () => {
    calm = true;
    const { clips, plays } = openClips();
    comesNear(clips[0]);
    onScreen([[clips[0], 300]]);
    expect(clips[0].poster).toContain(`${clips[0].dataset.clip}-dark.jpg`);
    expect(plays.size).toBe(0);
  });
});
