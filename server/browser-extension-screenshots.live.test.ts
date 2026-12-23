// Agents' screenshots through the extension in a real Chrome.

import { test, expect } from "bun:test";
import { LIFT_LINGER_MS } from "./browser-extension-bridge";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import {
  decodePng,
  expectations,
  html,
  withOfferedTab,
} from "./test-support/offered-tab";

const DEADLINE_MS = 5000;

// Task f6dc01e6: a tab an agent drove painted black in the member's Chrome.
// Two captures of one tab in flight leave Chrome's capture emulation on, so
// the window shows a frozen or empty view; the bridge freed a stuck capture
// with a second one. The check reads the window's pixels on the X display,
// not a CDP capture: a capture sets its own emulation and looks right.
const ROWS = 40;
const ROW_PX = 600;
const rowColor = (i: number) => [
  (i * 53 + 17) % 256,
  (i * 97 + 71) % 256,
  (i * 29 + 133) % 256,
];
const packed = ([r, g, b]: number[]) => (r << 16) | (g << 8) | b;

// The count of each colour in an X screenshot of the whole display.
function displayColours(file: string): Map<number, number> {
  const shot = Bun.spawnSync(["scrot", "-o", file]);
  if (shot.exitCode !== 0) throw new Error(`scrot failed: ${shot.stderr}`);
  const ppm = readFileSync(file);
  // P6, then width, height and maxval; a # starts a comment line.
  const fieldsFound: number[] = [];
  let at = 2;
  while (fieldsFound.length < 3) {
    while (/\s/.test(String.fromCharCode(ppm[at]))) at++;
    if (ppm[at] === 0x23) {
      while (ppm[at] !== 0x0a) at++;
      continue;
    }
    const start = at;
    while (!/\s/.test(String.fromCharCode(ppm[at]))) at++;
    fieldsFound.push(Number(ppm.subarray(start, at).toString()));
  }
  at++;
  const counts = new Map<number, number>();
  for (let p = at; p + 2 < ppm.length; p += 3) {
    const colour = (ppm[p] << 16) | (ppm[p + 1] << 8) | ppm[p + 2];
    counts.set(colour, (counts.get(colour) ?? 0) + 1);
  }
  return counts;
}

// Whether the member's window paints the tab's current scroll position: the
// rows in view fill most of the viewport, and no row out of view shows.
async function windowPaints(page: Page, file: string) {
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await Bun.sleep(500);
  const view = await page.evaluate(() => ({
    y: scrollY,
    height: innerHeight,
    width: document.documentElement.clientWidth,
  }));
  const counts = displayColours(file);
  let painted = 0;
  const stale: number[] = [];
  for (let i = 0; i < ROWS; i++) {
    const seen = counts.get(packed(rowColor(i))) ?? 0;
    const inView =
      i * ROW_PX < view.y + view.height && (i + 1) * ROW_PX > view.y;
    if (inView) painted += seen;
    else if (seen) stale.push(i);
  }
  return {
    filled: painted >= 0.8 * view.width * view.height,
    stale,
  };
}

test.skipIf(process.env.ISOMUX_TEST_BROWSER_EXTENSION !== "1")(
  "an agent's screenshots free a stuck capture with no second capture, and the member's window keeps painting the tab",
  async () => {
    const colours = new Set(
      Array.from({ length: ROWS }, (_, i) => packed(rowColor(i))),
    );
    // Each row colour is its own, so a count names one row.
    expect(colours.size).toBe(ROWS);
    await withOfferedTab(
      (url) =>
        url.pathname === "/idle"
          ? html(`<!doctype html><title>Idle</title><p>idle</p>`)
          : html(
              `<!doctype html><title>Rows</title><body style="margin:0">${Array.from(
                { length: ROWS },
                (_, i) =>
                  `<div style="height:${ROW_PX}px;background:rgb(${rowColor(i).join(",")})"></div>`,
              ).join("")}</body>`,
            ),
      async ({ act, dir, origin, setupPage }) => {
        const { ok } = expectations(act);
        const context = setupPage.context();
        const worker = context
          .serviceWorkers()
          .find((w) => w.url().endsWith("/background.js"))!;
        expect(worker).toBeDefined();
        // Records what reaches Chrome: the screencast commands, and the most
        // captures of one tab in flight at once.
        await worker.evaluate(() => {
          type Target = { tabId: number; sessionId?: string };
          const g = globalThis as unknown as {
            chrome: {
              debugger: {
                sendCommand(
                  target: Target,
                  method: string,
                  params?: unknown,
                ): Promise<unknown>;
              };
            };
            captureLog: {
              inFlight: Record<string, number>;
              most: number;
              captures: number;
              starts: number;
              stops: number;
            };
          };
          const log = {
            inFlight: {} as Record<string, number>,
            most: 0,
            captures: 0,
            starts: 0,
            stops: 0,
          };
          g.captureLog = log;
          const send = g.chrome.debugger.sendCommand.bind(g.chrome.debugger);
          g.chrome.debugger.sendCommand = async (target, method, params) => {
            if (method === "Page.startScreencast") log.starts++;
            if (method === "Page.stopScreencast") log.stops++;
            if (method !== "Page.captureScreenshot")
              return send(target, method, params);
            const key = `${target.tabId}/${target.sessionId ?? ""}`;
            log.captures++;
            log.inFlight[key] = (log.inFlight[key] ?? 0) + 1;
            log.most = Math.max(log.most, log.inFlight[key]);
            try {
              return await send(target, method, params);
            } finally {
              log.inFlight[key]--;
            }
          };
        });
        const readLog = async () => {
          // The screencast stops LIFT_LINGER_MS after the last answer.
          await Bun.sleep(LIFT_LINGER_MS + 300);
          return worker.evaluate(() => {
            const g = globalThis as unknown as {
              captureLog: {
                inFlight: Record<string, number>;
                most: number;
                captures: number;
                starts: number;
                stops: number;
              };
            };
            const log = { ...g.captureLog };
            Object.assign(g.captureLog, {
              most: 0,
              captures: 0,
              starts: 0,
              stops: 0,
            });
            return {
              most: log.most,
              captures: log.captures,
              starts: log.starts,
              stops: log.stops,
            };
          });
        };
        const height = (png: Buffer) => png.readUInt32BE(20);

        // The instrument: the window paints the tab before any capture.
        await setupPage.evaluate(() => scrollTo(0, 2600));
        const before = await windowPaints(
          setupPage,
          join(dir, "window-before.ppm"),
        );

        // The agent's tab in the background, behind an idle tab that draws
        // nothing: Chrome leaves its captures unanswered.
        await setupPage.evaluate(() => scrollTo(0, 400));
        // In the agent tab's own window: Chrome on Linux keeps painting a tab
        // that is in front of another window.
        await worker.evaluate(async (site) => {
          const tabs = (
            globalThis as unknown as {
              chrome: {
                tabs: {
                  query(q: object): Promise<{ windowId: number }[]>;
                  create(p: object): Promise<unknown>;
                };
              };
            }
          ).chrome.tabs;
          const [agentTab] = await tabs.query({ url: site + "/" });
          await tabs.create({
            windowId: agentTab.windowId,
            url: site + "/idle",
            active: true,
          });
        }, origin);
        // The extension's focus emulation keeps the page's visibilityState
        // visible, so the tab's own state is the check.
        expect(
          await worker.evaluate(async (site) => {
            const tabs = (
              globalThis as unknown as {
                chrome: {
                  tabs: { query(q: object): Promise<{ active: boolean }[]> };
                };
              }
            ).chrome.tabs;
            return (await tabs.query({ url: site + "/" })).map((t) => t.active);
          }, origin),
        ).toEqual([false]);
        await Bun.sleep(500);
        const viewport = ok(await act({ action: "screenshot" }));
        const full = ok(await act({ action: "screenshot", fullPage: true }));
        const hidden = await readLog();
        await setupPage.bringToFront();
        await setupPage.evaluate(() => scrollTo(0, 1600));
        const afterHidden = await windowPaints(
          setupPage,
          join(dir, "window-after-hidden.ppm"),
        );

        // The tab in front: a long full-page capture.
        await setupPage.evaluate(() => scrollTo(0, 400));
        const visibleFull = ok(
          await act({ action: "screenshot", fullPage: true }),
        );
        const visible = await readLog();
        await setupPage.evaluate(() => scrollTo(0, 5000));
        const afterVisible = await windowPaints(
          setupPage,
          join(dir, "window-after-visible.ppm"),
        );
        console.log(
          "Capture kicks:",
          JSON.stringify({
            before,
            hidden,
            afterHidden,
            visible,
            afterVisible,
          }),
        );

        expect(before).toEqual({ filled: true, stale: [] });
        expect(height(viewport.png!)).toBeLessThan(ROW_PX * 3);
        expect(height(full.png!)).toBe(ROWS * ROW_PX);
        expect(height(visibleFull.png!)).toBe(ROWS * ROW_PX);
        expect({
          // The enabling conditions: each capture was drawn.
          hiddenKicked: hidden.starts > 0,
          visibleKicked: visible.starts > 0,
          // Every screencast ends.
          hiddenStops: hidden.stops,
          visibleStops: visible.stops,
          hiddenMost: hidden.most,
          visibleMost: visible.most,
          afterHidden,
          afterVisible,
        }).toEqual({
          hiddenKicked: true,
          visibleKicked: true,
          hiddenStops: hidden.starts,
          visibleStops: visible.starts,
          hiddenMost: 1,
          visibleMost: 1,
          afterHidden: { filled: true, stale: [] },
          afterVisible: { filled: true, stale: [] },
        });
      },
      15_000,
    );
  },
  90_000,
);

// Task 03cc142c: Playwright sends the clip in CSS px and Chrome reads it in
// DIPs, so in a tab with page zoom (Cmd +) a screenshot showed only the
// top-left part of the view.
const BANDS = 30;
const BAND_PX = 100;
const bandColor = (i: number) => [
  (i * 83 + 20) % 256,
  (i * 47 + 90) % 256,
  (i * 151 + 40) % 256,
];
const MARK = [255, 0, 255];

test.skipIf(process.env.ISOMUX_TEST_BROWSER_EXTENSION !== "1")(
  "an agent's screenshots of a zoomed, scrolled tab show the whole view and the whole page",
  async () => {
    const colours = new Set(
      [...Array.from({ length: BANDS }, (_, i) => bandColor(i)), MARK].map(
        packed,
      ),
    );
    expect(colours.size).toBe(BANDS + 1);
    await withOfferedTab(
      () =>
        html(
          `<!doctype html><title>Zoom</title><style>html{scrollbar-width:none}body{margin:0}</style><body>${Array.from(
            { length: BANDS },
            (_, i) =>
              `<div style="height:${BAND_PX}px;background:rgb(${bandColor(i).join(",")})"></div>`,
          ).join(
            "",
          )}<div style="position:fixed;right:0;bottom:0;width:40px;height:40px;background:rgb(${MARK.join(",")})"></div></body>`,
        ),
      async ({ act, origin, setupPage }) => {
        const { ok } = expectations(act);
        const worker = setupPage
          .context()
          .serviceWorkers()
          .find((w) => w.url().endsWith("/background.js"))!;
        expect(worker).toBeDefined();
        const ratio = () => setupPage.evaluate(() => devicePixelRatio);
        const unzoomed = await ratio();
        // Chrome's page zoom, as the member's Cmd + sets it.
        await worker.evaluate(async (site) => {
          const tabs = (
            globalThis as unknown as {
              chrome: {
                tabs: {
                  query(q: object): Promise<{ id: number }[]>;
                  setZoom(tabId: number, factor: number): Promise<void>;
                };
              };
            }
          ).chrome.tabs;
          const [tab] = await tabs.query({ url: site + "/" });
          await tabs.setZoom(tab.id, 1.5);
        }, origin);
        const deadline = Date.now() + 5000;
        while ((await ratio()) === unzoomed && Date.now() < deadline)
          await Bun.sleep(50);
        await setupPage.evaluate(() => scrollTo(0, 1050));

        const shot = decodePng(ok(await act({ action: "screenshot" })).png!);
        // Read after the shot: Chrome lays out the debugger bar late, so a
        // read before it can see a taller view (task 138f617b).
        const view = await setupPage.evaluate(() => ({
          y: scrollY,
          width: innerWidth,
          height: innerHeight,
          ratio: devicePixelRatio,
        }));
        // The enabling conditions: the tab draws at 150% and is scrolled.
        expect(view.ratio).toBeCloseTo(unzoomed * 1.5, 5);
        expect(view.y).toBeCloseTo(1050, 0);
        const full = decodePng(
          ok(await act({ action: "screenshot", fullPage: true })).png!,
        );
        console.log(
          "Zoomed shots:",
          JSON.stringify({
            view,
            shot: [shot.width, shot.height],
            full: [full.width, full.height],
          }),
        );
        const near = (got: number, want: number) =>
          Math.abs(got - want) <= 1 ? want : got;
        const band = (cssY: number) => bandColor(Math.floor(cssY / BAND_PX));
        expect({
          // The view in device pixels.
          width: near(shot.width, view.width * view.ratio),
          height: near(shot.height, view.height * view.ratio),
          // Its top edge is the scrolled-to band; the corner mark is in.
          topLeft: shot.pixel(5, 5),
          bottomRight: shot.pixel(shot.width - 5, shot.height - 5),
        }).toEqual({
          width: view.width * view.ratio,
          height: view.height * view.ratio,
          topLeft: band(view.y + 5 / view.ratio),
          bottomRight: MARK,
        });
        expect({
          height: near(full.height, BANDS * BAND_PX * view.ratio),
          top: full.pixel(5, 5),
          bottom: full.pixel(5, full.height - 5),
        }).toEqual({
          height: BANDS * BAND_PX * view.ratio,
          top: bandColor(0),
          bottom: bandColor(BANDS - 1),
        });
      },
      DEADLINE_MS,
    );
  },
  60_000,
);
