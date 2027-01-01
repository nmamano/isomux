// Makes the app's own page, mobile/dist:
//
//   bun build.ts          the app of the stores: https offices only
//   bun build.ts --test   also takes an http office, for the phone tests

import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { extensionCatalogs } from "../scripts/build-browser-extension.ts";
import { checkPageSyntax } from "../scripts/page-syntax.ts";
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

// The demo of isomux.com, which needs no network here. It keeps its address, /demo/.
const ROOT = join(import.meta.dir, "..");
const demo = Bun.spawnSync(
  ["bun", "scripts/build-demo.ts", join(DIST, "demo")],
  { cwd: ROOT, stdout: "ignore", stderr: "inherit" },
);
if (!demo.success) throw new Error("the demo's build failed");
const demoPage = join(DIST, "demo/index.html");
// What only the site has: its chat, its analytics, and what a link to it shows.
const SITE_ONLY =
  '[src="/chatbot.js"], [src="/analytics.js"], [href="/chatbot.css"], #chat-widget, link[rel="icon"], link[rel="canonical"], meta[property^="og:"], meta[name^="twitter:"]';
const cleaned = new HTMLRewriter()
  .on(SITE_ONLY, { element: (element) => void element.remove() })
  .transform(readFileSync(demoPage, "utf8"));
const outside = [...cleaned.matchAll(/(?:src|href)="(?!\/demo\/)[^"]*"/g)];
if (outside.length > 0)
  throw new Error(`the demo asks for ${outside.map(([it]) => it).join(", ")}`);
writeFileSync(demoPage, cleaned);
// The app itself keeps the demo out from under the camera and the phone's edges.
for (const name of readdirSync(join(DIST, "demo")))
  if (/\.(js|css|html)$/.test(name)) {
    const file = join(DIST, "demo", name);
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace(
        /env\(safe-area-inset-\w+(?:, *0px)?\)/g,
        "0px",
      ),
    );
  }

// The phone's own words for a share: it can come before the first screen ever ran.
const LANGUAGES = Object.keys(CATALOGS) as SupportedLanguageCode[];
const MOST_FILES = 20;

function bothPhones(code: SupportedLanguageCode) {
  const { t } = translatorFor(code);
  return {
    share_copying: t("mobile.share.copying"),
    share_office: t("mobile.share.office"),
    share_failed: t("mobile.share.failed"),
    share_many: t("mobile.share.many", { count: MOST_FILES }),
    share_too_old: t("mobile.share.tooOld"),
    // The phone puts the address in.
    company_address: t("mobile.company.address", { address: "{address}" }),
    file_failed: t("mobile.file.failed"),
    close: t("mobile.report.close"),
  };
}

const APPLE_LANGUAGE: Record<SupportedLanguageCode, string> = {
  en: "en",
  ca: "ca",
  es: "es",
  zh: "zh-Hans",
};

function writeApple(
  file: string,
  texts: (code: SupportedLanguageCode) => Record<string, string>,
): void {
  const localizations = (name: string) =>
    Object.fromEntries(
      LANGUAGES.map((code) => [
        APPLE_LANGUAGE[code],
        { stringUnit: { state: "translated", value: texts(code)[name] } },
      ]),
    );
  const strings = Object.fromEntries(
    Object.keys(texts("en")).map((name) => [
      name,
      { extractionState: "manual", localizations: localizations(name) },
    ]),
  );
  writeFileSync(
    join(import.meta.dir, "ios/App", file),
    JSON.stringify({ sourceLanguage: "en", strings, version: "1.0" }),
  );
}

writeApple("Share/Share.xcstrings", (code) => ({
  ...bothPhones(code),
  share_open: CATALOGS[code]["mobile.share.openApp"],
}));

// "New message in Isomux" is the key that our server names (wake-server/apple.ts).
writeApple("News/Localizable.xcstrings", (code) => ({
  "New message in Isomux": CATALOGS[code]["mobile.push.unreadable"],
  news_nothing: CATALOGS[code]["mobile.push.nothing"],
  // The phone puts the number and the address in.
  news_more: translatorFor(code).t("mobile.push.more", { count: "{count}" }),
  news_ask: translatorFor(code).t("mobile.push.ask", { address: "{address}" }),
  news_allow: CATALOGS[code]["mobile.push.allow"],
  news_cancel: CATALOGS[code]["mobile.cancel"],
  news_reopen: CATALOGS[code]["mobile.push.reopen"],
}));

for (const code of LANGUAGES) {
  const texts = {
    ...bothPhones(code),
    cancel: CATALOGS[code]["mobile.cancel"],
    file_saving: CATALOGS[code]["mobile.file.saving"],
    file_saved: CATALOGS[code]["mobile.file.saved"],
    attach_photo: CATALOGS[code]["mobile.attach.photo"],
    attach_file: CATALOGS[code]["mobile.attach.file"],
    no_camera: CATALOGS[code]["mobile.attach.noCamera"],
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

checkPageSyntax(DIST);

function xml(text: string): string {
  return text
    .replace(/[\\'"]/g, "\\$&")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;");
}
