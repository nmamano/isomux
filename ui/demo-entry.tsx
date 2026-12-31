// First: its Escape listener must be added before any other (ui/escape-layer.ts).
import "./escape-layer.ts";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { startRecordingMode } from "./recording-mode.ts";
import { StoreProvider, ThemeProvider, FeaturesProvider } from "./store.tsx";
import { LanguageProvider } from "./i18n.tsx";
import { DemoBanner } from "./demo-banner.tsx";
import { DemoRoomsGrid } from "./demo-rooms-grid.tsx";
import { Hero, HERO_FEATURES, HeroBox, holdHero } from "./demo-hero.tsx";
import { DEMO_FEATURES } from "../shared/features.ts";
import { App } from "./App.tsx";
import { setShim } from "./ws.ts";
import { setApiShim } from "./api.ts";
import {
  DEMO_USERNAME,
  demoApi,
  handleCommand,
  seedDemoHeldLayouts,
  sendInitialState,
  setDemoFloors,
  setDemoStill,
  setEmbedMode,
  setHeroMode,
  startHero,
  stopHero,
} from "./demo-server.ts";
import { held, hold, release } from "./demo-hold.ts";
import { turnOffInstall } from "./app-install.ts";

const params = new URLSearchParams(window.location.search);
const isEmbed = params.has("embed");
// ?embed&rooms=<name>,<name>: several rooms in a grid, for the landing.
const gridRooms = isEmbed ? (params.get("rooms")?.split(",") ?? null) : null;
// ?embed&overview: the whole building with every room, for the landing.
const embedOverview = isEmbed && params.has("overview");

// The demo is not an office to install: no Install as app hint or entry.
turnOffInstall();

// In embed mode, seed only room 0 (the landing page shows one room)
if (isEmbed && gridRooms === null && !embedOverview) setEmbedMode();
else if (isEmbed) {
  setHeroMode();
  holdHero();
}

// Wire the shims before anything connects: the WS shim handles commands still
// on the bus; the API shim handles commands already migrated to apiFetch.
// scripts/loading-check.sh holds the demo server to show a view while it
// loads: from boot when it sets __isomuxDemoHoldAtBoot, and later through
// window.__isomuxDemoHold. The shipped demo never holds. It also sets
// __isomuxDemoStill, so no demo timer (the ghosts) changes the view
// between its snapshots, and __isomuxDemoFloors, so the elevator has floors
// whose names load.
const demoHold = { hold, release };
Object.assign(window, { __isomuxDemoHold: demoHold });
if ((window as { __isomuxDemoHoldAtBoot?: unknown }).__isomuxDemoHoldAtBoot)
  hold();
if ((window as { __isomuxDemoStill?: unknown }).__isomuxDemoStill)
  setDemoStill(true);
if ((window as { __isomuxDemoFloors?: unknown }).__isomuxDemoFloors)
  setDemoFloors(true);

const heldCommand = held(handleCommand);
const heldInitialState = held(sendInitialState);
setShim(
  (cmd) => void heldCommand(cmd),
  () => void heldInitialState(),
);
setApiShim(held(demoApi));

// Hardcode username so the modal is skipped.
// Safe: demo runs at isomux.com/demo, real app is self-hosted (different origin).
localStorage.setItem("isomux-username", DEMO_USERNAME);
// The demo's data resets at each load, so it knows the layout each held card
// will get: a first visit holds that, not a real office's first-visit guess.
seedDemoHeldLayouts();

// The one-line height, used until the first measurement.
const DEMO_BANNER_HEIGHT = 29;

const features = embedOverview
  ? { ...HERO_FEATURES, overviewFirst: true }
  : { ...DEMO_FEATURES, embed: isEmbed, overviewFirst: !isEmbed };

// The page's chat (ui/demo.html) moves into the office's layer, over the zoom
// controls and the phone's header (500) and under the menus (600 and more) and
// the dialogs (900 and more).
const CHAT_LAYER = 550;
function takeChat(host: HTMLDivElement | null) {
  const chat = document.getElementById("chat-widget");
  if (host && chat) host.append(chat);
}

function DemoApp() {
  const [bannerHeight, setBannerHeight] = useState(DEMO_BANNER_HEIGHT);
  if (gridRooms)
    return (
      <Hero onGo={startHero} onStop={stopHero}>
        <DemoRoomsGrid names={gridRooms} />
      </Hero>
    );
  if (embedOverview)
    return (
      <Hero onGo={startHero} onStop={stopHero}>
        <HeroBox wide={params.get("overview") === "wide"}>
          <App routing={false} />
        </HeroBox>
      </Hero>
    );
  if (isEmbed)
    return (
      <div style={{ position: "fixed", inset: 0, transform: "translateZ(0)" }}>
        <App routing={false} />
      </div>
    );
  return (
    <>
      <style>{`:root { --banner-h: ${bannerHeight}px; }`}</style>
      <DemoBanner onHeight={setBannerHeight} />
      <div
        style={{
          // The banner has the status bar's space, and in our phone app the
          // app's own page has it (mobile/web/style.css), so the views in this
          // box keep none (ui/safe-area.ts). An overlay in <body> is not in it.
          ["--phone-top" as string]: "0px",
          position: "fixed",
          top: bannerHeight,
          left: 0,
          right: 0,
          bottom: 0,
          transform: "translateZ(0)",
        }}
      >
        <App routing={false} />
        <div
          ref={takeChat}
          style={{ position: "absolute", zIndex: CHAT_LAYER }}
        />
      </div>
    </>
  );
}

startRecordingMode();
const root = createRoot(document.getElementById("root")!);
root.render(
  <ThemeProvider embedded={isEmbed}>
    <FeaturesProvider features={features}>
      <StoreProvider>
        <LanguageProvider>
          <DemoApp />
        </LanguageProvider>
      </StoreProvider>
    </FeaturesProvider>
  </ThemeProvider>,
);
