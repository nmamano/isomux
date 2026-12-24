// The landing page's pictures of the demo office (site/hero/), light and dark.
// Run it when the demo's rooms or the hero change, after `bun run build:demo`,
// against a server with that demo at /demo:
//   bun scripts/landing-stills.mjs http://127.0.0.1:3000 [building-phone ...]
// Names after the address take those pictures only.
// The hero's pictures are the held scene of ui/demo-hero.tsx, so the live demo
// takes a picture's place with no visible change. A blurred copy of each hero
// picture goes into the landing page of each language, for the first paint.
import { chromium } from "playwright-core";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
const PY = `import sys
from PIL import Image
i = Image.open(sys.argv[1])
i.save(sys.argv[2], quality=74, method=6)`;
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
// Two at a time: each page draws every room.
const jobs = SHOTS.filter(
  (shot) => only.length === 0 || only.includes(shot.name),
).flatMap((shot) => MODES.map((mode) => [shot, mode]));
await Promise.all(
  [0, 1].map(async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) await take(...job);
  }),
);
await browser.close();
rmSync(tmp, { recursive: true });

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
