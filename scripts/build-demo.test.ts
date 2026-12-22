// The demo that isomux.com serves at /demo and embeds on its landing page, as
// scripts/build-demo.ts builds it: the first load holds no part that the app
// loads only when it is used, and its chunks load under the URLs the site
// publishes (task bb690e46).
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { versionAssets } from "../site-host/version-assets.ts";

const REPO = join(import.meta.dir, "..");
const PAGES = [
  { page: "index.html", entry: "demo-entry.js" },
  { page: "app.html", entry: "demo-app-entry.js" },
];
const STALE_CHUNK = "demo-entry-0a1b2c3d.js";

let site = "";
let demo = "";
// Each script of the built demo and what it imports: read once, since they
// hold 10 MB.
const built = new Map<string, { text: string; imports: Bun.Import[] }>();

beforeAll(async () => {
  site = mkdtempSync(join(tmpdir(), "isomux-build-demo-"));
  demo = join(site, "demo");
  mkdirSync(demo);
  // What an earlier build and another tool left in the folder.
  writeFileSync(join(demo, STALE_CHUNK), "export {};\n");
  writeFileSync(join(demo, "keep.js"), "export {};\n");
  const build = Bun.spawn({
    cmd: [process.execPath, "scripts/build-demo.ts", demo],
    cwd: REPO,
    stdout: "ignore",
    stderr: "pipe",
  });
  const stderr = await new Response(build.stderr).text();
  if ((await build.exited) !== 0) throw new Error(stderr);
  // As the image workflow does after the build.
  await versionAssets(site);
  const transpiler = new Bun.Transpiler({ loader: "js" });
  for (const name of readdirSync(demo)) {
    if (!name.endsWith(".js")) continue;
    const text = readFileSync(join(demo, name), "utf8");
    built.set(name, { text, imports: transpiler.scanImports(text) });
  }
}, 60_000);

afterAll(() => {
  if (site) rmSync(site, { recursive: true, force: true });
});

// The files of the demo folder that a script imports, each as the browser
// resolves it from the script's own URL.
function imports(file: string, kind: "import-statement" | "dynamic-import") {
  return built
    .get(file)!
    .imports.filter((found) => found.kind === kind)
    .map(({ path }) => new URL(path, `https://isomux.test/demo/${file}`))
    .map((url) => url.pathname.replace(/^\/demo\//, ""));
}

/** The entry and every chunk that the browser needs before the entry runs. */
function firstLoad(entry: string): string[] {
  const files = [entry];
  for (const file of files)
    for (const next of imports(file, "import-statement"))
      if (!files.includes(next)) files.push(next);
  return files;
}

async function attributes(page: string, selector: string, name: string) {
  const found: string[] = [];
  await new HTMLRewriter()
    .on(selector, {
      element(el) {
        found.push(el.getAttribute(name) ?? "");
      },
    })
    .transform(new Response(readFileSync(join(demo, page), "utf8")))
    .text();
  return found;
}

describe("the demo build", () => {
  // Each marker is a string of the library's own code. It must be in some
  // script: a marker that a new version drops would prove nothing.
  it.each([
    ["diagrams (mermaid)", "flowchart-elk"],
    ["the editor (CodeMirror)", "cm-gutters"],
    ["the terminal (xterm)", "xterm-screen"],
    ["math (KaTeX)", "KaTeX parse error"],
    ["the diff renderer (diff2html)", "generic-file-path"],
  ])("keeps %s out of the first load", (_part, marker) => {
    const holders = [...built]
      .filter(([, { text }]) => text.includes(marker))
      .map(([name]) => name);
    expect(holders.length).toBeGreaterThan(0);
    const first = firstLoad("demo-entry.js");
    expect(holders.filter((name) => first.includes(name))).toEqual([]);
  });

  // The page loads the entry as demo-entry.js?v=<version>. For the browser
  // demo-entry.js is another module, so a chunk that imports it would run the
  // whole app a second time.
  it("no script imports an entry", () => {
    const entries = PAGES.map(({ entry }) => entry);
    const targets = [...built.keys()].flatMap((name) => [
      ...imports(name, "import-statement"),
      ...imports(name, "dynamic-import"),
    ]);
    expect(targets.length).toBeGreaterThan(0);
    expect(targets.filter((name) => entries.includes(name))).toEqual([]);
  });

  // A preload under any other URL, such as one with a ?v=, downloads the
  // chunk twice.
  it.each(PAGES)(
    "$page loads its entry and preloads each chunk of the first load",
    async ({ page, entry }) => {
      const sources = await attributes(page, 'script[type="module"]', "src");
      expect(
        sources.map((src) => src.replace(/\?v=[0-9a-f]{12}$/, "")),
      ).toEqual([`/demo/${entry}`]);
      const preloads = await attributes(
        page,
        'link[rel="modulepreload"]',
        "href",
      );
      const chunks = firstLoad(entry).slice(1);
      expect(preloads.sort()).toEqual(
        chunks.map((name) => `/demo/${name}`).sort(),
      );
    },
  );

  it("removes the chunks of an earlier build, and no other file", () => {
    expect(existsSync(join(demo, STALE_CHUNK))).toBe(false);
    expect(existsSync(join(demo, "keep.js"))).toBe(true);
    for (const { page, entry } of PAGES) {
      expect(existsSync(join(demo, page))).toBe(true);
      expect(existsSync(join(demo, entry))).toBe(true);
    }
  });
});
