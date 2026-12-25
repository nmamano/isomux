// The landing's hero (task d1d69693): the page shows a picture of the scene and
// puts the live scene in its place, so the scene must hold still and complete
// until the page says go (ui/demo-hero.tsx). Two promises to the page:
// - HERO_READY comes only when the ghosts and the fonts are there, and the
//   scene's animations are stopped at their start;
// - the scene starts on HERO_GO and holds again on HERO_STOP, from the page's
//   own origin only; a word it already follows does nothing.
// And one to the visitor (task 369457cd): no part of the scene takes a finger,
// so a swipe that starts on the picture scrolls the page. By its source, iOS
// Safari reads the styles inside the frame, not the frame's own pointer-events.
// The swap itself, and the picture against the live scene, are checked in a
// real browser: happy-dom paints nothing.

import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act, cleanup, render } = await import("@testing-library/react");
const { Hero, HERO_GO, HERO_READY, HERO_STOP, holdHero } =
  await import("./demo-hero.tsx");
const { StateCtx, initialState } = await import("./store.tsx");

type AppState = import("./store.tsx").AppState;

const root = document.documentElement;
const ghost = { connectionId: "g", userId: "u", username: "Marco" };
let fontsReady!: () => void;
let svgCalls: string[] = [];
let toPage: ReturnType<typeof spyOn>;

beforeEach(() => {
  svgCalls = [];
  // happy-dom has no font set, no list of images and no SVG clock.
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { ready: new Promise<void>((done) => (fontsReady = done)) },
  });
  Object.defineProperty(document, "images", { configurable: true, value: [] });
  Object.assign(SVGSVGElement.prototype, {
    pauseAnimations: () => svgCalls.push("pause"),
    setCurrentTime: (at: number) => svgCalls.push(`at ${at}`),
    unpauseAnimations: () => svgCalls.push("run"),
  });
  toPage = spyOn(window.parent, "postMessage").mockImplementation(() => {});
  holdHero();
});
afterEach(() => {
  cleanup();
  toPage.mockRestore();
  delete (document as { fonts?: unknown }).fonts;
  delete (document as { images?: unknown }).images;
  for (const name of ["pauseAnimations", "setCurrentTime", "unpauseAnimations"])
    delete (SVGSVGElement.prototype as unknown as Record<string, unknown>)[
      name
    ];
  delete root.dataset.heroHold;
  delete root.dataset.heroReady;
});

const settle = () =>
  act(async () => {
    await new Promise((done) => setTimeout(done, 200));
  });
const say = (data: unknown, origin: string) =>
  act(async () => {
    window.dispatchEvent(new MessageEvent("message", { data, origin }));
  });

it("says ready only with the ghosts and the fonts there, and moves only between go and stop from its own origin", async () => {
  const told: string[] = [];
  const onGo = () => void told.push("go");
  const onStop = () => void told.push("stop");
  const scene = (presences: unknown[]) => (
    <StateCtx.Provider
      value={
        {
          ...initialState,
          hasReceivedInitialState: true,
          presences,
        } as AppState
      }
    >
      <Hero onGo={onGo} onStop={onStop}>
        <svg />
      </Hero>
    </StateCtx.Provider>
  );
  const view = render(scene([]));
  fontsReady();
  await settle();
  // The rooms and the fonts are there, the ghosts are not.
  expect(toPage.mock.calls).toEqual([]);

  // The ghosts are there, the fonts load again.
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { ready: new Promise<void>((done) => (fontsReady = done)) },
  });
  view.rerender(scene([ghost]));
  await settle();
  expect(toPage.mock.calls).toEqual([]);

  fontsReady();
  await settle();
  expect(toPage.mock.calls).toEqual([[HERO_READY, location.origin]]);
  expect(svgCalls).toEqual(["pause", "at 0"]);
  expect("heroHold" in root.dataset).toBe(true);

  const now = () => ({ told: told.join(), held: "heroHold" in root.dataset });
  await say(HERO_GO, "https://other.example.com");
  await say("something else", location.origin);
  await say(HERO_STOP, location.origin);
  expect(now()).toEqual({ told: "", held: true });
  await say(HERO_GO, location.origin);
  await say(HERO_GO, location.origin);
  expect(now()).toEqual({ told: "go", held: false });
  await say(HERO_STOP, "https://other.example.com");
  expect(now()).toEqual({ told: "go", held: false });
  await say(HERO_STOP, location.origin);
  await say(HERO_STOP, location.origin);
  expect(now()).toEqual({ told: "go,stop", held: true });
  await say(HERO_GO, location.origin);
  expect(now()).toEqual({ told: "go,stop,go", held: false });
  expect(svgCalls).toEqual(["pause", "at 0", "run", "pause", "run"]);
});

it("takes no finger from the page: no part of the scene is hit, and its own page does not scroll", () => {
  const view = render(
    <Hero onGo={() => {}} onStop={() => {}}>
      <div data-testid="office" style={{ touchAction: "none" }}>
        <svg>
          <g data-testid="prop" style={{ pointerEvents: "auto" }} />
        </svg>
      </div>
    </Hero>,
  );
  const prop = view.getByTestId("prop");
  // As in the office, the prop asks for the finger itself.
  expect(prop.style.pointerEvents).toBe("auto");
  expect(getComputedStyle(view.getByTestId("office")).pointerEvents).toBe(
    "none",
  );
  expect(getComputedStyle(prop).pointerEvents).toBe("none");
  expect(getComputedStyle(root).overflow).toBe("hidden");
});
