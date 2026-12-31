// Makes the app's own page, mobile/dist:
//
//   bun build.ts          the app of the stores: https offices only
//   bun build.ts --test   also takes an http office, for the phone tests

import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { extensionCatalogs } from "../scripts/build-browser-extension.ts";
import { CATALOGS, translatorFor } from "../shared/i18n/translate.ts";
import type { SupportedLanguageCode } from "../shared/languages.ts";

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

// Android's own words for what the person shares (ShareActivity). That can come
// before the first screen ever ran, so the build puts them into the app.
for (const code of Object.keys(CATALOGS) as SupportedLanguageCode[]) {
  const { t } = translatorFor(code);
  const texts = {
    share_copying: t("mobile.share.copying"),
    share_office: t("mobile.share.office"),
    share_failed: t("mobile.share.failed"),
    // Share.MOST_FILES.
    share_many: t("mobile.share.many", { count: 20 }),
    share_too_old: t("mobile.share.tooOld"),
    cancel: t("mobile.cancel"),
    close: t("mobile.report.close"),
  };
  const folder = join(
    import.meta.dir,
    `android/app/src/main/res/values${code === "en" ? "" : `-${code}`}`,
  );
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "texts.xml"),
    `<resources>\n${Object.entries(texts)
      .map(
        ([name, text]) => `    <string name="${name}">${xml(text)}</string>\n`,
      )
      .join("")}</resources>\n`,
  );
}

function xml(text: string): string {
  return text
    .replace(/[\\'"]/g, "\\$&")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;");
}
