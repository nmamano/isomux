// Makes the app's own page, mobile/dist:
//
//   bun build.ts          the app of the stores: https offices only
//   bun build.ts --test   also takes an http office, for the phone tests

import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { extensionCatalogs } from "../scripts/build-browser-extension.ts";

const WEB = join(import.meta.dir, "web");
const DIST = join(import.meta.dir, "dist");

rmSync(DIST, { recursive: true, force: true });
mkdirSync(DIST, { recursive: true });
const result = await Bun.build({
  entrypoints: [join(WEB, "main.ts")],
  outdir: DIST,
  target: "browser",
  format: "iife",
  minify: true,
  define: { ALLOW_HTTP: String(process.argv.includes("--test")) },
  plugins: [extensionCatalogs(undefined, "mobile.")],
});
if (!result.success) throw new AggregateError(result.logs, "build failed");
for (const file of ["index.html", "style.css", "mark.svg"])
  copyFileSync(join(WEB, file), join(DIST, file));
