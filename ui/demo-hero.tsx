// The landing's live offices, /demo?embed&rooms=<name>,<name> and
// /demo?embed&overview, in the hero and in the whole-office section. The
// landing shows a still picture of the scene first and puts the live scene in
// its place in one step, so the two must be the same picture and nothing may
// turn up late:
// - the scene holds (no ghost steps, every animation at its first frame) and
//   tells the page HERO_READY only when the rooms, the ghosts, the fonts and
//   the images are drawn;
// - the page swaps, then sends HERO_GO, and the scene starts to move;
// - HERO_STOP holds the scene where it is until the next HERO_GO: only the
//   office on screen moves.
// The still pictures are screenshots of the held scene.
import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { DEMO_FEATURES, type Features } from "../shared/features.ts";
import { useAppState } from "./store.tsx";

export const HERO_READY = "isomux-hero-ready";
export const HERO_GO = "isomux-hero-go";
export const HERO_STOP = "isomux-hero-stop";

export const HERO_FEATURES: Features = {
  ...DEMO_FEATURES,
  embed: true,
  clockAt: new Date(2026, 5, 9, 10, 10),
};

const HERO_CSS = `
  /* The landing shows through around the rooms. */
  :root { --bg-base: transparent !important; }
  body { background: transparent !important; }
  /* Nobody touches the scene: a swipe on it scrolls the landing. On an iPhone
     the frame's own pointer-events: none does not reach in here. */
  * { pointer-events: none !important; }
  html { overflow: hidden !important; }
  [data-hero-hold] *, [data-hero-hold] *::before, [data-hero-hold] *::after {
    animation-play-state: paused !important;
    transition: none !important;
  }
  /* A ghost glides in the building too, which else shows no motion. */
  :root:not([data-hero-hold]) [data-office-overview] [data-mini-scene] [data-ghost-body] {
    transition: left 220ms ease-out, top 220ms ease-out !important;
  }
  /* Fewer layers for the graphics card: each blurred tag makes one. */
  * {
    -webkit-backdrop-filter: none !important;
    backdrop-filter: none !important;
  }
  /* The building's shadow ends below its box: the page's box is higher. */
  body :has([data-office-overview]), [data-office-overview] {
    overflow: visible !important;
  }`;

const root = document.documentElement;
const svgs = () =>
  [...document.querySelectorAll("svg")].filter((s) => !s.ownerSVGElement);
const frame = () => new Promise((done) => requestAnimationFrame(done));

/** From the start of the page, before anything draws. */
export function holdHero(): void {
  root.dataset.heroHold = "";
}

async function settled(): Promise<void> {
  // The fonts start to load when the text is laid out, and a name measured
  // again with its font draws once more: two rounds.
  for (let round = 0; round < 2; round++) {
    await frame();
    await frame();
    await document.fonts.ready;
  }
  await Promise.all(
    [...document.images].map((i) => i.decode().catch(() => {})),
  );
  for (const svg of svgs()) {
    svg.pauseAnimations();
    svg.setCurrentTime(0);
  }
  await frame();
  await frame();
}

function start(): void {
  delete root.dataset.heroHold;
  // The building's small rooms stay frozen, as in the office.
  for (const svg of svgs())
    if (!svg.closest("[data-office-overview]")) svg.unpauseAnimations();
}

function stop(): void {
  holdHero();
  for (const svg of svgs()) svg.pauseAnimations();
}

export function Hero({
  children,
  onGo,
  onStop,
}: {
  children: ReactNode;
  onGo: () => void;
  onStop: () => void;
}) {
  const { hasReceivedInitialState, presences } = useAppState();
  const drawn = hasReceivedInitialState && presences.length > 0;
  useEffect(() => {
    if (!drawn) return;
    let gone = false;
    let moves = false;
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== location.origin) return;
      if (e.data === HERO_GO && !moves) {
        moves = true;
        start();
        onGo();
      } else if (e.data === HERO_STOP && moves) {
        moves = false;
        stop();
        onStop();
      }
    };
    window.addEventListener("message", onMessage);
    void settled().then(() => {
      if (gone) return;
      root.dataset.heroReady = "";
      window.parent.postMessage(HERO_READY, location.origin);
    });
    return () => {
      gone = true;
      window.removeEventListener("message", onMessage);
    };
  }, [drawn, onGo, onStop]);
  return (
    <>
      <style>{HERO_CSS}</style>
      {children}
    </>
  );
}

// The building's names and margins do not shrink with the window, so the
// building is laid out in one box per layout and the box is scaled: at each
// width the live scene is the still picture. The page's box is some
// pixels higher, for the shadow.
// The hero shows the phone's building, and draws its name signs itself, at one
// size (site/index.html, .signs). The whole-office section shows the wide one
// (?overview=wide), with the signs.
const BUILDING_BOX = {
  phone: { w: 390, h: 284 },
  wide: { w: 1128, h: 695 },
} as const;

export function HeroBox({
  wide,
  children,
}: {
  wide: boolean;
  children: ReactNode;
}) {
  const [width, setWidth] = useState(root.clientWidth);
  useLayoutEffect(() => {
    const measure = () => setWidth(root.clientWidth);
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  const box = wide ? BUILDING_BOX.wide : BUILDING_BOX.phone;
  return (
    <div
      style={{
        position: "absolute",
        width: box.w,
        height: box.h,
        transform: `scale(${width / box.w})`,
        transformOrigin: "0 0",
        // The office is as high as the window less the banner: here, the box.
        ...({
          "--banner-h": `calc(100vh - ${box.h}px)`,
        } as React.CSSProperties),
      }}
    >
      {!wide && <style>{`[data-overview-plaque] { display: none; }`}</style>}
      {children}
    </div>
  );
}
