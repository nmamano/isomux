import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkPageSyntax, unreadableScripts } from "./page-syntax.ts";

const REPO = join(import.meta.dir, "..");
// Safari before 26 and Chrome before 125 refuse a file with this in it.
const NEWER = "export const found = /(?i:a)/.test(location.href);";
// Newer parts that every browser we support knows, up to ES2022.
const KNOWN =
  'class A { #b = 1; has(x) { return #b in x; } } await import("./x.js"); /(?<=a)b/.test("ab");';

let top = "";
beforeAll(() => {
  top = mkdtempSync(join(tmpdir(), "isomux-page-syntax-"));
});
afterAll(() => {
  rmSync(top, { recursive: true, force: true });
});

function page(files: Record<string, string>): string {
  const dir = mkdtempSync(join(top, "page-"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

/** The files that are named, each with its path in the folder. */
const named = (dir: string) =>
  unreadableScripts(dir)
    .map((line) => line.slice(0, line.indexOf(": ")))
    .sort();

describe("the scripts of a built page", () => {
  it("names each file that an older browser refuses", () => {
    const dir = page({
      "index.js": KNOWN,
      "chunk.js": NEWER,
      "sub/worker.mjs": NEWER,
      // The first script is good, the second one is not.
      "index.html": `<script>${KNOWN}</script><p>a</p><script type="module">${NEWER}</script>`,
      "old/app.html": `<script>${NEWER}</script>`,
    });
    expect(named(dir)).toEqual([
      "chunk.js",
      "index.html",
      "old/app.html",
      "sub/worker.mjs",
    ]);
    expect(() => checkPageSyntax(dir)).toThrow("sub/worker.mjs");
  });

  it("finds nothing in a page that they can read", () => {
    const dir = page({
      "index.js": KNOWN,
      // Not JavaScript, or not in this file.
      "index.html":
        '<script type="application/ld+json">{"a": 1}</script><script type="importmap">{"imports": {}}</script>' +
        `<script type="module" src="/index.js">${NEWER}</script><style>a { b: c }</style>`,
      "manifest.json": '{"a": 1}',
      "style.css": "a { b: c }",
    });
    expect(unreadableScripts(dir)).toEqual([]);
    checkPageSyntax(dir);
  });

  // A wrong folder, or a build that made nothing, is no clean page.
  it.each([
    ["is empty", {}],
    [
      "has no script",
      {
        "style.css": "a { b: c }",
        "index.html": '<script src="/index.js"></script>',
      },
    ],
  ])("throws for a folder that %s", (_what, files) => {
    const dir = page(files as Record<string, string>);
    expect(() => unreadableScripts(dir)).toThrow();
  });
});

// The demo's build checks itself (build-demo.ts). The office's own page does
// not: an office that updates would pay for it. Built as in scripts/build.sh,
// but not into ui/dist, which keeps the files of earlier builds.
it("the office page is one that an older browser can read", async () => {
  const dir = page({});
  const build = Bun.spawn({
    cmd: [
      process.execPath,
      ...["build", "ui/index.tsx", "--outdir", dir],
      ...["--production", "--splitting"],
    ],
    cwd: REPO,
    stdout: "ignore",
    stderr: "pipe",
  });
  const stderr = await new Response(build.stderr).text();
  if ((await build.exited) !== 0) throw new Error(stderr);
  for (const file of ["index.html", "sw.js"])
    copyFileSync(join(REPO, "ui", file), join(dir, file));
  expect(unreadableScripts(dir)).toEqual([]);
}, 60_000);
