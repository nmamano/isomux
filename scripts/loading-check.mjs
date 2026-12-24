// The loading check (task d3593a12): shows one view of the demo bundle while
// its data is held, then after it arrives, and reports what jumped. AGENTS.md
// "UI rules": a view keeps its layout while it loads.
//
//   bash scripts/loading-check.sh <out-dir> [--phone] [--light] [--warm]
//        [--root <css>] [--name <name>] [-- <step>...]
//
// With no selectors, the demo is held from boot (the office state and every
// fetch): for the office, the sidebar, the lobby. With selectors, they are
// clicked in order with nothing held, and the hold starts just before the
// last click, the one that opens the view under test. At phone width the
// sidebar is a drawer: open it first, as in
//   --phone -- '[data-show-sidebar]' '[data-sidebar-nav="integrations"]'. An element that takes
// no pointer events (a lobby control) is clicked with the mouse at its
// center, so the click lands on the prop drawn under it. A step
// `<selector> -> <option label>` picks that option in a select instead.
//
// With --warm, the demo first loads once with nothing held, runs the clicks
// and then leaves the page, so the shapes the views store on this device for
// their placeholders (the sidebar's, the office's, a token list's) are there
// for the checked load.
// Without it, the check is a first visit: only the default shapes can draw.
//
// Writes <out-dir>/loading-<name>.png (Loading and Loaded, labelled, a red
// box on each jump) and <out-dir>/report-<name>.txt. Exit 0: nothing jumped;
// 1: something jumped (the report lists it); 2: the check itself failed.
//
// Needs Google Chrome: playwright-core drives it through channel "chrome".

/* global Bun */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { layoutChanges, unstableIds } from "./loading-check-diff.ts";
import { clickPoint, rootShown, snapshot } from "./loading-check-snapshot.ts";
import { parseLoadingCheckStep } from "./loading-check-step.ts";

const repo = resolve(dirname(new URL(import.meta.url).pathname), "..");

function fail(message) {
  console.error(`loading-check: ${message}`);
  process.exit(2);
}

// A failure of the check itself, inside the browser run: reported as exit 2
// after the browser and the server are closed.
class CheckError extends Error {}
const die = (message) => {
  throw new CheckError(message);
};

function usage() {
  fail(
    "usage: loading-check.sh <out-dir under /tmp> [--phone] [--light] [--warm] [--root <css>] [--name <name>] [-- <step>...]\n  a step: '<selector>' to click, or '<selector> -> <option label>' to pick in a select",
  );
}

// Arguments.
const argv = process.argv.slice(2);
const dash = argv.indexOf("--");
const opts = dash === -1 ? argv : argv.slice(0, dash);
const clicks = dash === -1 ? [] : argv.slice(dash + 1);
let outArg = null;
let phone = false;
let warm = false;
let theme = "dark";
let rootSel = "body";
let name = "view";
for (let i = 0; i < opts.length; i++) {
  const a = opts[i];
  if (a === "--phone") phone = true;
  else if (a === "--light") theme = "light";
  else if (a === "--warm") warm = true;
  else if (a === "--root") rootSel = opts[++i] ?? usage();
  else if (a === "--name") name = opts[++i] ?? usage();
  else if (a.startsWith("--")) usage();
  else if (outArg === null) outArg = a;
  else usage();
}
if (!outArg) usage();
let steps;
try {
  steps = clicks.map(parseLoadingCheckStep);
} catch (err) {
  fail(err.message);
}
if (!/^[\w.-]+$/.test(name))
  fail("--name takes letters, digits, '.', '_' and '-'");
const outDir = resolve(outArg);
if (!outDir.startsWith("/tmp/"))
  fail(`the out dir must be under /tmp: ${outDir}`);
const toplevel = execFileSync(
  "git",
  ["-C", repo, "rev-parse", "--show-toplevel"],
  {
    encoding: "utf8",
  },
).trim();
if (outDir === toplevel || outDir.startsWith(`${toplevel}/`))
  fail(`the out dir must be outside the repo: ${outDir}`);
mkdirSync(outDir, { recursive: true });

// Build the demo bundle into the out dir and serve it.
const serveDir = join(outDir, "serve");
rmSync(serveDir, { recursive: true, force: true });
const build = spawnSync(
  "bun",
  ["scripts/build-demo.ts", join(serveDir, "demo")],
  {
    cwd: repo,
    encoding: "utf8",
  },
);
if (build.status !== 0)
  fail(`the demo build failed:\n${build.stdout}${build.stderr}`);

const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(req) {
    let path = decodeURIComponent(new URL(req.url).pathname);
    if (path === "/demo" || path === "/demo/") path = "/demo/index.html";
    const file = Bun.file(join(serveDir, path));
    return file
      .exists()
      .then((ok) =>
        ok && !path.includes("..")
          ? new Response(file)
          : new Response("", { status: 404 }),
      );
  },
});
const url = `http://127.0.0.1:${server.port}/demo/`;

// In the page: resolves when nothing under the root changed for quietMs,
// rejects after capMs.
function quiet([sel, quietMs, capMs]) {
  return new Promise((ok, no) => {
    const root = document.querySelector(sel) ?? document.body;
    let timer = setTimeout(done, quietMs);
    const cap = setTimeout(() => {
      obs.disconnect();
      clearTimeout(timer);
      no(new Error(`the view did not settle in ${capMs} ms`));
    }, capMs);
    const obs = new MutationObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(done, quietMs);
    });
    obs.observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    function done() {
      obs.disconnect();
      clearTimeout(cap);
      ok();
    }
  });
}

// In the page: fonts loaded, finite animations done, SVG animations paused,
// and each endless animation that only moves a box (a bob, a shake) paused at
// its start, so every snapshot sees that box in the same place. An endless
// fade or pulse runs on: its first frame can hide its element.
async function still(capMs) {
  await document.fonts.ready;
  const end = Date.now() + capMs;
  while (
    document
      .getAnimations()
      .some(
        (a) =>
          a.playState === "running" &&
          a.effect?.getTiming().iterations !== Infinity,
      ) &&
    Date.now() < end
  )
    await new Promise((r) => setTimeout(r, 50));
  const motion = new Set(["transform", "translate", "rotate", "scale"]);
  const timing = new Set(["offset", "computedOffset", "easing", "composite"]);
  for (const a of document.getAnimations()) {
    if (a.effect?.getTiming().iterations !== Infinity) continue;
    const props = (a.effect.getKeyframes?.() ?? []).flatMap((k) =>
      Object.keys(k).filter((p) => !timing.has(p)),
    );
    if (props.length === 0 || !props.every((p) => motion.has(p))) continue;
    a.pause();
    a.currentTime = 0;
  }
  for (const svg of document.querySelectorAll("svg")) svg.pauseAnimations?.();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The page's viewport. The snapshot's boxes are in its coordinates
// (getBoundingClientRect), and a size change wholly out of it is no jump.
const viewport = phone
  ? { width: 390, height: 844 }
  : { width: 1280, height: 800 };

let exitCode = 2;
const browser = await chromium
  .launch({ channel: "chrome", headless: true })
  .catch((err) => fail(`cannot start Chrome: ${err}`));
try {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 1,
    hasTouch: phone,
    isMobile: phone,
  });
  // The demo's timers (the phone ghost) stay still, so only the held data
  // changes the view between the snapshots.
  // The elevator gets two floors whose names wait for the hold.
  await context.addInitScript(() => {
    window.__isomuxDemoStill = true;
    window.__isomuxDemoFloors = true;
  });
  await context.addInitScript((mode) => {
    localStorage.setItem("isomux-theme", mode);
  }, theme);
  // The clicks in order, each after the page went quiet; with hold, the hold
  // starts just before the last.
  async function runClicks(page, hold) {
    await page.evaluate(quiet, ["body", 500, 10000]);
    for (const [i, step] of steps.entries()) {
      const sel = step.selector;
      const target = page.locator(sel).first();
      const found = await target.waitFor({ timeout: 10000 }).then(
        () => true,
        () => false,
      );
      if (!found) {
        // waitFor waits for a shown match. A closed sidebar (the phone's
        // drawer, a collapsed desktop sidebar) holds no nav rows.
        const hidden = (await page.locator(sel).count()) > 0;
        const closed =
          (await page.locator("[data-show-sidebar]:visible").count()) > 0;
        die(
          `no ${hidden ? "shown " : ""}element matches click ${i + 1}: ${sel}` +
            (closed
              ? "; the sidebar is closed: if the target is in it, click '[data-show-sidebar]' first"
              : ""),
        );
      }
      if (hold && i === clicks.length - 1)
        await page.evaluate(() => window.__isomuxDemoHold.hold());
      await target.scrollIntoViewIfNeeded();
      if (step.kind === "select") {
        const labels = await target.evaluate((el) =>
          [...(el.options ?? [])].map((o) => o.label),
        );
        if (!labels.includes(step.option))
          die(
            `step ${i + 1}: no option "${step.option}" in ${sel} (${labels.join(", ") || "not a select"})`,
          );
        await target.selectOption({ label: step.option });
        if (i < steps.length - 1)
          await page.evaluate(quiet, ["body", 500, 10000]);
        continue;
      }
      const point = await target.evaluate(clickPoint);
      if (point === null) await target.click();
      else {
        // An element that takes no pointer events: a mouse click at its
        // center lands on what is drawn under it, as a person's would.
        if (
          point.x < 0 ||
          point.y < 0 ||
          point.x >= viewport.width ||
          point.y >= viewport.height
        )
          die(`click ${i + 1} is outside the window: ${sel}`);
        await page.mouse.click(point.x, point.y);
      }
      if (i < clicks.length - 1)
        await page.evaluate(quiet, ["body", 500, 10000]);
    }
  }

  if (warm) {
    // A visit before: loaded, the clicks run with nothing held, then left,
    // which stores the shapes.
    const before = await context.newPage();
    await before.goto(url, { waitUntil: "load" });
    if (clicks.length > 0) await runClicks(before, false);
    await before.evaluate(quiet, ["body", 500, 10000]);
    await before.goto("about:blank");
    await before.close();
  }
  const page = await context.newPage();
  if (clicks.length === 0) {
    await page.addInitScript(() => {
      window.__isomuxDemoHoldAtBoot = true;
    });
  }
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(url, { waitUntil: "load" });

  if (clicks.length > 0) await runClicks(page, true);

  // Held.
  // The root may have no box (the body at phone width), but must be shown.
  const shown = await page
    .waitForFunction(rootShown, rootSel, { timeout: 10000 })
    .then(
      () => true,
      () => false,
    );
  if (!shown) {
    const matches = await page.evaluate(
      (sel) => document.querySelector(sel) !== null,
      rootSel,
    );
    die(
      matches
        ? `--root ${rootSel} is hidden while held: pick an outer --root`
        : `no element matches --root ${rootSel} while held`,
    );
  }
  await sleep(800);
  await page.evaluate(still, 3000);
  const heldSnap = await page.evaluate(snapshot, rootSel);
  const heldShot = join(outDir, `loading-${name}.held.png`);
  await page.screenshot({ path: heldShot });

  // Loaded.
  await page.evaluate(() => window.__isomuxDemoHold.release());
  await page.evaluate(quiet, [rootSel, 500, 10000]);
  await page.evaluate(still, 3000);
  const loadedSnap = await page.evaluate(snapshot, rootSel);
  const loadedShot = join(outDir, `loading-${name}.loaded.png`);
  await page.screenshot({ path: loadedShot });
  await sleep(1000);
  await page.evaluate(still, 3000);
  const loaded2Snap = await page.evaluate(snapshot, rootSel);
  if (!heldSnap || !loadedSnap || !loaded2Snap)
    die(`--root ${rootSel} left the page`);
  // Every comparison hangs off the root, recorded even with no box: a root
  // hidden while held, or one replaced at release, would read as a clean run.
  if (heldSnap.rootId === null)
    die(`--root ${rootSel} is hidden while held: pick an outer --root`);
  if (
    loadedSnap.rootId !== heldSnap.rootId ||
    loaded2Snap.rootId !== heldSnap.rootId
  )
    die(`--root ${rootSel} was replaced at release: pick an outer --root`);
  const held = heldSnap.boxes;
  const loaded = loadedSnap.boxes;
  const loaded2 = loaded2Snap.boxes;

  const unstable = unstableIds(loaded, loaded2);
  const changes = layoutChanges(held, loaded, {
    ignore: unstable,
    viewport: { w: viewport.width, h: viewport.height },
  });
  const r = (n) => Math.round(n);
  // Siblings pushed by the same amount (same parent, same dx, dy, dw, dh)
  // read as one line and one red box around them all.
  const groups = [];
  const byKey = new Map();
  for (const c of changes) {
    const key =
      c.kind === "moved"
        ? [c.after.parent, r(c.dx), r(c.dy), r(c.dw), r(c.dh)].join(" ")
        : null;
    const group = key === null ? undefined : byKey.get(key);
    if (group) group.push(c);
    else {
      const fresh = [c];
      groups.push(fresh);
      if (key !== null) byKey.set(key, fresh);
    }
  }
  const union = (boxes) => {
    const x0 = Math.min(...boxes.map((b) => b.x));
    const y0 = Math.min(...boxes.map((b) => b.y));
    const x1 = Math.max(...boxes.map((b) => b.x + b.w));
    const y1 = Math.max(...boxes.map((b) => b.y + b.h));
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  };
  const describe = (g) => {
    const c = g[0];
    if (c.kind === "appeared")
      return `  appeared ${c.label} at ${r(c.after.x)},${r(c.after.y)} ${r(c.after.w)}x${r(c.after.h)}`;
    const deltas = `dx ${r(c.dx)} dy ${r(c.dy)} dw ${r(c.dw)} dh ${r(c.dh)}`;
    if (g.length === 1) return `  ${c.kind} ${c.label} ${deltas}`;
    return `  moved ${g.length} siblings ${deltas}: ${g[0].label} ... ${g[g.length - 1].label}`;
  };
  const lines = [
    `loading check: ${name} (${phone ? "phone" : "desktop"}, ${theme}), root ${rootSel}`,
    clicks.length
      ? `clicks: ${clicks.join("  >  ")} (held from the last)`
      : "held from boot",
    `elements: ${held.length} held, ${loaded.length} loaded; unstable, ignored: ${unstable.size}`,
    ...errors.map((e) => `page error: ${e}`),
    changes.length ? `${changes.length} jump(s):` : "no jumps",
    ...groups.map(describe),
  ];
  writeFileSync(join(outDir, `report-${name}.txt`), `${lines.join("\n")}\n`);
  console.log(lines.join("\n"));

  // The image: the boxes to mark in each shot, then python3 PIL stitches it.
  const marks = groups.map((g) => ({
    held: union(g.map((c) => c.before ?? c.after)),
    loaded: union(g.map((c) => c.after)),
  }));
  const image = join(outDir, `loading-${name}.png`);
  const py = spawnSync(
    "python3",
    [
      "-I",
      join(repo, "scripts/loading-check-image.py"),
      heldShot,
      loadedShot,
      image,
    ],
    { input: JSON.stringify(marks), encoding: "utf8" },
  );
  if (py.status !== 0) die(`the image failed: ${py.stderr}`);
  console.log(`image: ${image}`);
  rmSync(heldShot);
  rmSync(loadedShot);
  exitCode = changes.length ? 1 : 0;
} catch (err) {
  console.error(
    `loading-check: ${err instanceof CheckError ? err.message : (err?.stack ?? err)}`,
  );
  exitCode = 2;
} finally {
  await browser.close();
  server.stop(true);
  if (existsSync(serveDir)) rmSync(serveDir, { recursive: true, force: true });
}
process.exit(exitCode);
