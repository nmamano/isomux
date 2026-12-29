// The site's pictures of the demo office: the landing page's (site/hero/),
// light and dark, and the link preview's (site/link-preview-2.jpg).
// Run it when the demo's rooms or the hero change, after `bun run build:demo`,
// against a server with that demo at /demo:
//   bun scripts/landing-stills.mjs http://127.0.0.1:3000 [building-phone ...]
// Names after the address take those pictures only.
// The hero's pictures are the held scene of ui/demo-hero.tsx, so the live demo
// takes a picture's place with no visible change. A blurred copy of each hero
// picture goes into the landing page of each language, for the first paint.
// Chat apps keep a link preview by its address. When the office's look changed,
// give link-preview-2.jpg a new file name, here and in every file that names it
// (git grep link-preview-2.jpg). Else keep the committed picture.
import { chromium } from "playwright-core";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [base, ...only] = process.argv.slice(2);
if (!base) throw new Error("usage: bun scripts/landing-stills.mjs <origin>");
const site = new URL("../site/", import.meta.url).pathname;
const rooms = (...names) =>
  `/demo?embed&rooms=${names.map(encodeURIComponent)}`;
const SHOTS = [
  {
    name: "rooms-wide",
    w: 1440,
    h: 728,
    path: rooms(
      "Dev",
      "Growth",
      "Security",
      "Support",
      "Personal",
      "Side Projects",
    ),
  },
  {
    name: "building-phone",
    w: 390,
    h: 296,
    dpr: 3,
    path: "/demo?embed&overview",
  },
  { name: "building-wide", w: 1128, h: 720, path: "/demo?embed&overview=wide" },
  {
    name: "whole-office-phone",
    w: 390,
    h: 299,
    path: rooms("Dev", "Family", "Support", "Personal"),
  },
];
const MODES = ["dark", "light"];
// The Dev room, dark, close up.
const LINK_PREVIEW = {
  name: "link-preview",
  path: "/demo?embed",
  clip: { x: 176, y: 255, width: 800, height: 420 },
  scale: 3,
  maxBytes: 300_000,
  // Left out: the picture's edge would cut it.
  frontDesk: 7,
};
const names = [...SHOTS, LINK_PREVIEW].map((shot) => shot.name);
const unknown = only.filter((name) => !names.includes(name));
if (unknown.length > 0)
  throw new Error(`no picture ${unknown.join(", ")}; have ${names.join(", ")}`);
const wanted = (shot) => only.length === 0 || only.includes(shot.name);
const PY = `import sys
from PIL import Image
i = Image.open(sys.argv[1])
i.save(sys.argv[2], quality=74, method=6)`;
const PY_JPEG = `import sys
from PIL import Image
i = Image.open(sys.argv[1]).convert("RGB")
i.save(sys.argv[2], quality=85, progressive=True, optimize=True, subsampling=0)`;
const PY_BLUR = `import sys, io, base64
from PIL import Image
i = Image.open(sys.argv[1])
o = io.BytesIO()
i.resize((64, round(64 * i.height / i.width)), Image.LANCZOS).save(o, "WEBP", quality=50, method=6)
print(base64.b64encode(o.getvalue()).decode(), end="")`;

const tmp = mkdtempSync(join(tmpdir(), "landing-stills-"));
const browser = await chromium.launch({ channel: "chrome" });
async function take(shot, mode) {
  const page = await browser.newPage({
    viewport: { width: shot.w, height: shot.h },
    deviceScaleFactor: shot.dpr ?? 2,
  });
  await page.addInitScript(
    (m) => localStorage.setItem("isomux-theme", m),
    mode,
  );
  await page.goto(base + shot.path);
  await page
    .locator("html[data-hero-ready]")
    .waitFor({ state: "attached", timeout: 40_000 });
  const id = `${shot.name}-${mode}`;
  const png = join(tmp, `${id}.png`);
  await page.screenshot({ path: png, omitBackground: true, timeout: 60_000 });
  execFileSync("python3", ["-c", PY, png, `${site}hero/${id}.webp`]);
  await page.close();
}
// This page has no held scene, so the script stops the page's clock and moves
// it on until the ghosts stand well.
async function takeLinkPreview({ path, clip, scale, maxBytes, frontDesk }) {
  const page = await browser.newPage({
    viewport: { width: 1200, height: 930 },
    deviceScaleFactor: scale,
  });
  await page.addInitScript(() => localStorage.setItem("isomux-theme", "dark"));
  // A June date: no holiday decorations.
  await page.clock.install({ time: new Date(2026, 5, 9, 10, 10) });
  await page.goto(base + path);
  await page
    .locator("[data-ghost-body]")
    .first()
    .waitFor({ state: "attached", timeout: 40_000 });
  await page.evaluate(() => document.fonts.ready.then(() => {}));
  const desk = `[data-desk-tag="${frontDesk}"]`;
  if ((await page.locator(`:has(+ ${desk})`).count()) !== 1)
    throw new Error(`link-preview: no front desk at ${desk}`);
  await page.addStyleTag({
    content: `${desk}, ${desk} *, :has(+ ${desk}), :has(+ ${desk}) *,
      [data-desk-placeholder], [data-desk-placeholder-tag] {
        visibility: hidden !important;
      }
      /* A ghost is at its new place at once, not on its way there. */
      [data-ghost-body], [data-ghost-tag] { transition: none !important; }`,
  });
  await page.clock.pauseAt(new Date(2026, 5, 9, 10, 10, 30));
  const ghostsStandWell = () =>
    page.evaluate((c) => {
      const boxes = (selector) =>
        [...document.querySelectorAll(selector)]
          .filter((e) => getComputedStyle(e).visibility === "visible")
          .map((e) => e.getBoundingClientRect());
      const ghosts = boxes("[data-ghost-body], [data-ghost-tag]");
      const tags = boxes("[data-desk-tag]");
      const inside = (g) =>
        g.left >= c.x &&
        g.right <= c.x + c.width &&
        g.top >= c.y &&
        g.bottom <= c.y + c.height;
      const covers = (g, t) =>
        g.left < t.right &&
        t.left < g.right &&
        g.top < t.bottom &&
        t.top < g.bottom;
      // Two ghosts, each a body and a name.
      return (
        ghosts.length === 4 &&
        ghosts.every((g) => inside(g) && !tags.some((t) => covers(g, t)))
      );
    }, clip);
  for (let step = 0; !(await ghostsStandWell()); step++) {
    if (step === 60)
      throw new Error("link-preview: the ghosts never stood well");
    await page.clock.runFor(1000);
  }
  await page.evaluate(() => {
    for (const svg of document.querySelectorAll("svg")) {
      if (svg.ownerSVGElement) continue;
      svg.pauseAnimations();
      // A waving arm is away from the face.
      svg.setCurrentTime(0.45);
    }
  });
  const png = join(tmp, "link-preview.png");
  const jpg = join(tmp, "link-preview-2.jpg");
  await page.screenshot({ path: png, clip, animations: "disabled" });
  await page.close();
  execFileSync("python3", ["-c", PY_JPEG, png, jpg]);
  const { size } = statSync(jpg);
  if (size > maxBytes)
    throw new Error(`link-preview: ${size} bytes, more than ${maxBytes}`);
  copyFileSync(jpg, `${site}link-preview-2.jpg`);
}
// Two at a time: each page draws every room.
const heroShots = SHOTS.filter(wanted);
const jobs = heroShots.flatMap((shot) =>
  MODES.map((mode) => () => take(shot, mode)),
);
if (wanted(LINK_PREVIEW)) jobs.push(() => takeLinkPreview(LINK_PREVIEW));
try {
  await Promise.all(
    [0, 1].map(async () => {
      for (let job = jobs.shift(); job; job = jobs.shift()) await job();
    }),
  );
} finally {
  await browser.close();
  rmSync(tmp, { recursive: true });
}
if (heroShots.length === 0) process.exit();

// As the page's own colors: dark, light by the system, then a saved theme.
const rules = (picture) => {
  const on = (mode) => {
    const small = execFileSync("python3", [
      "-c",
      PY_BLUR,
      `${site}hero/${picture}-${mode}.webp`,
    ]);
    return `{ --hero-blur: url(data:image/webp;base64,${small}); }`;
  };
  return `:root ${on("dark")}
@media (prefers-color-scheme: light) { :root ${on("light")} }
:root[data-theme-mode="dark"] ${on("dark")}
:root[data-theme-mode="light"] ${on("light")}`;
};
const css = `<style>
${rules("rooms-wide")}
@media (max-width: 700px) {
${rules("building-phone")}
}
    </style>`;
const marked =
  /(<!-- hero-blur: .*? -->\n {4})[^]*?(\n {4}<!-- \/hero-blur -->)/;
for (const lang of ["", "es/", "ca/", "zh/"]) {
  const index = `${site}${lang}index.html`;
  const html = readFileSync(index, "utf8");
  if (marked.test(html))
    writeFileSync(
      index,
      html.replace(marked, (_m, a, b) => a + css + b),
    );
  else console.warn(`no hero-blur markers in site/${lang}index.html`);
}
