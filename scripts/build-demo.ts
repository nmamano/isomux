#!/usr/bin/env bun

import {
  copyFileSync,
  cpSync,
  mkdirSync,
  readdirSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { addModulePreloads } from "../server/ui-build.ts";
import { isHashedChunk } from "../site-host/server.ts";
import { checkPageSyntax } from "./page-syntax.ts";

// site/demo by default; scripts/loading-check.mjs builds into its own /tmp dir.
const OUT_DIR = process.argv[2] ?? "site/demo";

mkdirSync(OUT_DIR, { recursive: true });

// Each build names its chunks anew: remove those of the build before.
for (const name of readdirSync(OUT_DIR))
  if (isHashedChunk(name)) unlinkSync(join(OUT_DIR, name));

// One build per entry: a joint build puts what both entries use into one large
// chunk, and the small app page then loads most of the office.
for (const entrypoint of ["ui/demo-entry.tsx", "ui/demo-app-entry.tsx"]) {
  const build = Bun.spawn({
    cmd: [
      "bun",
      "build",
      entrypoint,
      "--outdir",
      OUT_DIR,
      "--production",
      "--splitting",
    ],
    stdout: "pipe",
    stderr: "inherit",
  });
  const output = await new Response(build.stdout).text();
  const exitCode = await build.exited;
  // Bun lists every chunk; the entry's line and any message are enough.
  process.stdout.write(
    output
      .split("\n")
      .filter((line) => !line.trimEnd().endsWith("(chunk)"))
      .join("\n"),
  );
  if (exitCode !== 0) process.exit(exitCode);
}

copyFileSync("ui/demo.html", `${OUT_DIR}/index.html`);
copyFileSync("ui/demo-app.html", `${OUT_DIR}/app.html`);
addModulePreloads(OUT_DIR, { entry: "demo-entry.js", base: "/demo/" });
addModulePreloads(OUT_DIR, {
  page: "app.html",
  entry: "demo-app-entry.js",
  base: "/demo/",
});
copyFileSync("node_modules/@xterm/xterm/css/xterm.css", `${OUT_DIR}/xterm.css`);
rmSync(`${OUT_DIR}/assets/fonts`, { recursive: true, force: true });
cpSync("ui/fonts", `${OUT_DIR}/assets/fonts`, { recursive: true });
rmSync(`${OUT_DIR}/katex`, { recursive: true, force: true });
mkdirSync(`${OUT_DIR}/katex/fonts`, { recursive: true });
copyFileSync(
  "node_modules/katex/dist/katex.min.css",
  `${OUT_DIR}/katex/katex.min.css`,
);
cpSync("node_modules/katex/dist/fonts", `${OUT_DIR}/katex/fonts`, {
  recursive: true,
});

checkPageSyntax(OUT_DIR);
