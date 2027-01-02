// The public pages in four languages: site/index.html, site/hosted.html and
// site/small-business.html in English, and their Spanish, Catalan and Simplified
// Chinese copies under site/es, site/ca and site/zh.
//
// The copies are full static files, not a template render, so nothing but a
// check like this stops them drifting from the English: a link that stayed
// English, an asset a nested copy lost, a canonical that still names the
// English URL, a page that was copied and only half translated.
//
// Two things the checker is deliberately not: it does not read the files as
// text laid out a particular way, and it does not resolve links against the
// disk. Attributes are parsed, so a reformatted tag is the same tag; and a
// reference is resolved the way a browser resolves it, against the URL the
// page is SERVED at, before the resulting path is looked for under site/. A
// disk-relative check would call `../../README.md` on a page two directories
// down a valid link, which a browser would not.
//
// The expected rows below are written out literally on purpose: they are the
// oracle for the pages. SITE_LANGUAGE_PATH, the paths the office links
// through, is checked against the files on disk instead, so a wrong helper
// cannot approve itself.

import { beforeAll, describe, expect, it } from "bun:test";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { main as buildDocs } from "./build-docs.ts";
import { PLANS } from "../control-plane/plans.ts";
import { SITE_LANGUAGE_PATH } from "../shared/i18n/site-url.ts";
import { SUPPORTED_LANGUAGES } from "../shared/languages.ts";

const ROOT = join(import.meta.dir, "..");

// Pages link into the generated docs (site/docs is gitignored build output),
// so build them rather than depend on a stale build or on another test file
// having run first.
beforeAll(() => buildDocs());
const SITE = join(ROOT, "site");
const ORIGIN = "https://isomux.com";

type Row = {
  lang: string;
  family: "index" | "hosted" | "small-business";
  file: string;
  url: string;
  self: string;
};

const PAGES: Row[] = [
  {
    lang: "zh",
    family: "index",
    file: "zh/index.html",
    url: "https://isomux.com/zh",
    self: "/zh",
  },
  {
    lang: "zh",
    family: "hosted",
    file: "zh/hosted.html",
    url: "https://isomux.com/zh/hosted",
    self: "/zh/hosted",
  },
  {
    lang: "en",
    family: "index",
    file: "index.html",
    url: "https://isomux.com/",
    self: "/",
  },
  {
    lang: "es",
    family: "index",
    file: "es/index.html",
    url: "https://isomux.com/es",
    self: "/es",
  },
  {
    lang: "ca",
    family: "index",
    file: "ca/index.html",
    url: "https://isomux.com/ca",
    self: "/ca",
  },
  {
    lang: "en",
    family: "hosted",
    file: "hosted.html",
    url: "https://isomux.com/hosted",
    self: "/hosted",
  },
  {
    lang: "es",
    family: "hosted",
    file: "es/hosted.html",
    url: "https://isomux.com/es/hosted",
    self: "/es/hosted",
  },
  {
    lang: "ca",
    family: "hosted",
    file: "ca/hosted.html",
    url: "https://isomux.com/ca/hosted",
    self: "/ca/hosted",
  },
  {
    lang: "en",
    family: "small-business",
    file: "small-business.html",
    url: "https://isomux.com/small-business",
    self: "/small-business",
  },
  {
    lang: "es",
    family: "small-business",
    file: "es/small-business.html",
    url: "https://isomux.com/es/small-business",
    self: "/es/small-business",
  },
  {
    lang: "ca",
    family: "small-business",
    file: "ca/small-business.html",
    url: "https://isomux.com/ca/small-business",
    self: "/ca/small-business",
  },
  {
    lang: "zh",
    family: "small-business",
    file: "zh/small-business.html",
    url: "https://isomux.com/zh/small-business",
    self: "/zh/small-business",
  },
];

// What each family's five alternate links must say, on all four of its pages.
const ALTERNATES: Record<Row["family"], Record<string, string>> = {
  index: {
    en: "https://isomux.com/",
    es: "https://isomux.com/es",
    ca: "https://isomux.com/ca",
    zh: "https://isomux.com/zh",
    "x-default": "https://isomux.com/",
  },
  hosted: {
    en: "https://isomux.com/hosted",
    es: "https://isomux.com/es/hosted",
    ca: "https://isomux.com/ca/hosted",
    zh: "https://isomux.com/zh/hosted",
    "x-default": "https://isomux.com/hosted",
  },
  "small-business": {
    en: "https://isomux.com/small-business",
    es: "https://isomux.com/es/small-business",
    ca: "https://isomux.com/ca/small-business",
    zh: "https://isomux.com/zh/small-business",
    "x-default": "https://isomux.com/small-business",
  },
};

// Paths that exist only after a build (see .gitignore) or are served by the
// host, so they cannot be looked for under site/.
const DOC_SLUGS = readdirSync(join(ROOT, "docs"))
  .filter((f) => f.endsWith(".md"))
  .map((f) => f.slice(0, -3));
const BUILT_PATHS = new Set<string>([
  "/demo",
  "/docs",
  "/hosted-welcome",
  ...DOC_SLUGS.filter((slug) => slug !== "features").map((s) => `/docs/${s}`),
]);

const EXTERNAL = /^(?:https?:)?\/\/|^(?:data|mailto|tel|javascript):/i;

// ---- small, layout-insensitive HTML reading ----

// One open tag: the name, then attributes whose values may be double-quoted,
// single-quoted or bare. Quoted values may contain ">" (an inline SVG data
// URL does), so a naive `[^>]*` would cut that tag in half.
const OPEN_TAG =
  /<([a-zA-Z][\w-]*)((?:\s+[\w:.-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*\/?>/g;
const ATTRIBUTE = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;

function attributesOf(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const a of raw.matchAll(ATTRIBUTE))
    attrs[a[1].toLowerCase()] = a[2] ?? a[3] ?? a[4] ?? "";
  return attrs;
}

/** Every `<name ...>` in `html` as an attribute map, in document order. */
function tags(html: string, name: string): Record<string, string>[] {
  const out: Record<string, string>[] = [];
  for (const m of html.matchAll(OPEN_TAG)) {
    if (m[1].toLowerCase() !== name) continue;
    out.push(attributesOf(m[2] ?? ""));
  }
  return out;
}

/** Every href and src the page carries, in document order. */
function references(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(OPEN_TAG)) {
    const attrs = attributesOf(m[2] ?? "");
    for (const key of ["href", "src"]) if (attrs[key]) out.push(attrs[key]);
  }
  return out;
}

/** The insides of every `<name class="className">`, whatever its attribute order. */
function blocksOf(html: string, name: string, className: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(OPEN_TAG)) {
    if (m[1].toLowerCase() !== name) continue;
    if (attributesOf(m[2] ?? "").class !== className) continue;
    const start = m.index + m[0].length;
    const end = html.indexOf(`</${name}>`, start);
    if (end >= 0) out.push(html.slice(start, end));
  }
  return out;
}

type SwitchItem = {
  href: string;
  hreflang: string;
  lang: string;
  current: boolean;
  text: string;
};

function switchItems(block: string): SwitchItem[] {
  // The formatter may break the line before a closing bracket (`</a\n>`).
  return [...block.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/g)].map((m) => {
    const a = attributesOf(m[1]);
    return {
      href: a.href ?? "",
      hreflang: a.hreflang ?? "",
      lang: a.lang ?? "",
      current: a["aria-current"] === "page",
      text: m[2].trim(),
    };
  });
}

type StorefrontLink = {
  path: string;
  query: Record<string, string>;
  html: string;
};

/** Every link to cloud.isomux.com, with what the link holds. */
function storefrontLinks(html: string): StorefrontLink[] {
  return [
    ...withoutComments(html).matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/g),
  ].flatMap((m) => {
    const href = attributesOf(m[1]).href ?? "";
    if (!href.startsWith("https://cloud.isomux.com")) return [];
    // In an attribute, "&" between two parameters is written "&amp;".
    const url = new URL(href.replaceAll("&amp;", "&"));
    return [
      {
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        html: m[2],
      },
    ];
  });
}

/** What the menu must list on `row`: every other language, in table order. */
function expectedSwitch(row: Row): SwitchItem[] {
  const suffix = row.family === "index" ? "" : `/${row.family}`;
  return SUPPORTED_LANGUAGES.filter(({ code }) => code !== row.lang).map(
    ({ code, label }) => ({
      href: SITE_LANGUAGE_PATH[code] + suffix || "/",
      hreflang: code,
      lang: code,
      current: false,
      text: label,
    }),
  );
}

/** The summary's language and visible text, icons dropped. */
function switchSummary(block: string): { lang: string; text: string } {
  const m = block.match(/<summary\b([^>]*)>([\s\S]*?)<\/summary\s*>/);
  if (!m) return { lang: "", text: "" };
  return {
    lang: attributesOf(m[1]).lang ?? "",
    text: m[2]
      .replace(/<svg\b[\s\S]*?<\/svg\s*>/g, "")
      .replace(/<[^>]+>/g, "")
      .trim(),
  };
}

/** The page with its HTML comments removed. */
function withoutComments(html: string): string {
  return html.replace(/<!--[\s\S]*?-->/g, "").replace(/\s+/g, " ");
}

function renderedText(html: string): string {
  return withoutComments(html)
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The text a reader sees, where a tag inside a word (`<wbr />`) adds no space. */
function shownText(html: string): string {
  return withoutComments(html)
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The insides of every `<name>`, whatever its attributes. */
function insidesOf(html: string, name: string): string[] {
  const pattern = `<${name}\\b[^>]*>([\\s\\S]*?)</${name}\\s*>`;
  return [...html.matchAll(new RegExp(pattern, "gi"))].map((m) => m[1]);
}

/** The content of every meta tag that `key` (a name or a property) names. */
function metaContents(html: string, key: string): string[] {
  return tags(html, "meta")
    .filter((m) => m.name === key || m.property === key)
    .map((m) => m.content);
}

type SemanticText = { tag: string; text: string };

function sectionText(html: string): SemanticText[][] {
  return [
    ...withoutComments(html).matchAll(
      /<section\b[^>]*>([\s\S]*?)<\/section>/gi,
    ),
  ].map((section) =>
    [...section[1].matchAll(/<(h[1-6]|p|li|summary)\b[^>]*>([\s\S]*?)<\/\1>/gi)]
      .map((match) => ({
        tag: match[1].toLowerCase(),
        text: renderedText(match[2]),
      }))
      .filter(({ text }) => text.length > 0),
  );
}

/** The title, then the description, in search results and link previews. */
const PREVIEW_TEXTS = {
  title: ["og:title", "twitter:title"],
  description: ["description", "og:description", "twitter:description"],
};

/**
 * The words of a page above its footer: the head's title and descriptions, each
 * run of text between two tags, and the labels that only a screen reader says.
 * A tag inside a sentence cuts it in two.
 */
function words(html: string): string[] {
  const page = withoutComments(html);
  const body = page
    .slice(page.indexOf("<body"), page.indexOf("<footer"))
    .replace(/<(svg|script|style)\b[\s\S]*?<\/\1\s*>/gi, "");
  const labels = [...body.matchAll(OPEN_TAG)].flatMap((m) => {
    const { alt, placeholder, "aria-label": label } = attributesOf(m[2] ?? "");
    return [alt, placeholder, label];
  });
  return [
    ...insidesOf(page, "title"),
    ...Object.values(PREVIEW_TEXTS)
      .flat()
      .flatMap((key) => metaContents(page, key)),
    ...body.split(/<[^>]+>/),
    ...labels,
  ]
    .map((text) => (text ?? "").trim())
    .filter((text) => /\p{L}/u.test(text));
}

function read(row: Row): string {
  return readFileSync(join(SITE, row.file), "utf8");
}

// ---- reference resolution, the way a browser does it ----

/**
 * The path a browser would request for `ref` written on a page served at
 * `pageUrl`, or null when the reference leaves this origin. `new URL` does the
 * normalization, so "../../x" cannot climb above the site root and a query or
 * fragment is dropped here rather than trimmed by hand.
 */
function requestedPath(ref: string, pageUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(ref, pageUrl);
  } catch {
    return null;
  }
  return url.origin === ORIGIN ? url.pathname : null;
}

/** The file under site/ the deployed site answers `pathname` with, or null. */
function servedFile(pathname: string): string | null {
  const rel = pathname.replace(/^\/+/, "");
  const candidates =
    rel === "" ? ["index.html"] : [rel, `${rel}.html`, join(rel, "index.html")];
  for (const candidate of candidates) {
    const abs = resolve(SITE, candidate);
    // A path that resolved outside site/ is not something the site can serve,
    // whatever exists at it on this disk.
    if (abs !== SITE && !abs.startsWith(SITE + sep)) continue;
    if (existsSync(abs) && statSync(abs).isFile()) return abs;
  }
  return null;
}

// build:demo copies the office's fonts (ui/fonts) here; a page may load them.
const DEMO_FONTS = "/demo/assets/fonts/";

/** Whether the deployed site answers `pathname` with a FILE. */
function servesAFile(pathname: string): boolean {
  if (pathname.startsWith(DEMO_FONTS))
    return existsSync(
      join(ROOT, "ui/fonts", pathname.slice(DEMO_FONTS.length)),
    );
  return BUILT_PATHS.has(pathname) || servedFile(pathname) !== null;
}

describe("public site in four languages", () => {
  it("SITE_LANGUAGE_PATH matches the paths the pages are actually served at", () => {
    for (const { code } of SUPPORTED_LANGUAGES) {
      for (const suffix of ["", "/hosted", "/small-business"]) {
        const path = SITE_LANGUAGE_PATH[code] + suffix || "/";
        const file = servedFile(path);
        expect(file, path).not.toBeNull();
        const html = tags(readFileSync(file!, "utf8"), "html");
        expect(html.length, path).toBe(1);
        expect(html[0].lang, path).toBe(code);
      }
    }
  });

  for (const row of PAGES) {
    const name = `${row.lang}/${row.family}`;

    it(`${name} exists and declares its language`, () => {
      expect(existsSync(join(SITE, row.file))).toBe(true);
      const html = tags(read(row), "html");
      expect(html.length).toBe(1);
      expect(html[0].lang).toBe(row.lang);
    });

    it(`${name} names itself in canonical, og:url and twitter:url`, () => {
      const html = read(row);
      const canonical = tags(html, "link").filter((l) => l.rel === "canonical");
      expect(canonical.length).toBe(1);
      expect(canonical[0].href).toBe(row.url);
      const metas = tags(html, "meta");
      const og = metas.filter((m) => m.property === "og:url");
      const tw = metas.filter((m) => m.name === "twitter:url");
      expect(og.length).toBe(1);
      expect(tw.length).toBe(1);
      expect(og[0].content).toBe(row.url);
      expect(tw[0].content).toBe(row.url);
    });

    it(`${name} names one preview picture that the site serves, with its real size`, async () => {
      const html = read(row);
      const pictures = ["og:image", "twitter:image"].map((key) =>
        metaContents(html, key),
      );
      const [picture] = pictures[0];
      expect(pictures).toStrictEqual([[picture], [picture]]);
      // Full address: a preview reader does not resolve a relative one.
      expect(picture).toStartWith(`${ORIGIN}/`);
      const file = servedFile(new URL(picture).pathname);
      expect(file, picture).not.toBeNull();

      const { width, height } = await new Bun.Image(
        readFileSync(file!),
      ).metadata();
      const sizes = ["og:image:width", "og:image:height"].map((key) =>
        metaContents(html, key),
      );
      expect(sizes).toStrictEqual([[`${width}`], [`${height}`]]);
    });

    if (row.family === "index") {
      // The headline changed once and search results and link previews kept
      // the old one.
      it(`${name} shows its hero's own text in search results and link previews`, () => {
        const html = read(row);
        const [head] = insidesOf(html, "head");
        const headlines = insidesOf(html, "h1").map(shownText);
        const lines = blocksOf(html, "p", "hero-line").map(shownText);
        expect([headlines.length, lines.length]).toEqual([1, 1]);
        expect(headlines[0]).not.toBe("");
        expect(lines[0]).not.toBe("");

        const titles = [
          insidesOf(head, "title").map(shownText),
          metaContents(html, "og:title"),
          metaContents(html, "twitter:title"),
        ];
        const [title] = titles[0];
        expect(titles).toStrictEqual([[title], [title], [title]]);
        expect(title).toStartWith("Isomux");
        expect(title).toEndWith(headlines[0]);

        const app = insidesOf(head, "script")
          .filter((text) => text.includes('"SoftwareApplication"'))
          .map((text) => JSON.parse(text).description);
        const descriptions = [
          metaContents(html, "description"),
          metaContents(html, "og:description"),
          metaContents(html, "twitter:description"),
          app,
        ];
        const [description] = descriptions[0];
        expect(descriptions).toStrictEqual([
          [description],
          [description],
          [description],
          [description],
        ]);
        expect(description).toStartWith(lines[0]);
      });
    }

    if (row.family === "small-business") {
      it(`${name} has one title and one description, the same in search results and link previews`, () => {
        const html = read(row);
        const titles = [
          insidesOf(html, "title").map(shownText),
          ...PREVIEW_TEXTS.title.map((key) => metaContents(html, key)),
        ];
        const [title] = titles[0];
        expect(title).toBeTruthy();
        expect(titles).toStrictEqual([[title], [title], [title]]);
        const descriptions = PREVIEW_TEXTS.description.map((key) =>
          metaContents(html, key),
        );
        const [description] = descriptions[0];
        expect(description).toBeTruthy();
        expect(descriptions).toStrictEqual([
          [description],
          [description],
          [description],
        ]);
      });
    }

    if (row.family === "small-business" && row.lang !== "en") {
      // The check of the sections, below, sees no hero, form label or button.
      it(`${name} leaves no English words above its footer`, () => {
        const english = words(read({ ...row, file: "small-business.html" }));
        const translated = words(read(row));
        // Proves the reader sees more than the head.
        expect(english.length).toBeGreaterThan(15);
        expect(translated.length).toBeGreaterThan(15);
        // The two names that stay: Chinese has its own for Hosted.
        expect(translated.filter((text) => english.includes(text))).toEqual([
          ...(row.lang === "zh" ? [] : ["Hosted Isomux"]),
          "llc@isomux.com",
        ]);
      });
    }

    it(`${name} carries the five alternate links of its family, once each`, () => {
      const alternates = tags(read(row), "link").filter(
        (l) => l.rel === "alternate",
      );
      // Counted before the map is built: a duplicate hreflang with a wrong URL
      // followed by the right one collapses into a correct-looking map.
      expect(alternates.length).toBe(5);
      const found = Object.fromEntries(
        alternates.map((l) => [l.hreflang, l.href]),
      );
      expect(found).toEqual(ALTERNATES[row.family]);
      expect(found["x-default"]).toBe(found.en);
    });

    it(`${name} carries the language menu once, naming itself and linking the others`, () => {
      const blocks = blocksOf(read(row), "details", "lang-switch");
      expect(blocks.length).toBe(1);
      const own = SUPPORTED_LANGUAGES.find(({ code }) => code === row.lang);
      expect(switchSummary(blocks[0])).toEqual({
        lang: row.lang,
        text: own?.label ?? "",
      });
      expect(switchItems(blocks[0])).toEqual(expectedSwitch(row));
    });

    it(`${name} has no broken local link or asset`, () => {
      const html = read(row);
      const broken: string[] = [];
      let checked = 0;
      for (const ref of references(html)) {
        if (!ref || EXTERNAL.test(ref)) continue;
        checked++;
        if (ref.startsWith("#")) {
          const id = ref.slice(1);
          if (!html.includes(`id="${id}"`) && !html.includes(`name="${id}"`))
            broken.push(ref);
          continue;
        }
        // Resolved against the URL this page is SERVED at, not its place on
        // disk, so a nested copy is a real test of one.
        const path = requestedPath(ref, row.url);
        if (path === null || !servesAFile(path)) broken.push(ref);
      }
      // Proves the reader found the page's local references at all.
      expect(checked).toBeGreaterThan(0);
      expect(broken).toEqual([]);
    });

    if (row.family === "hosted") {
      it(`${name} sells each plan at its own link and has one plain sign-in link, in its language`, () => {
        const lang: Record<string, string> =
          row.lang === "en" ? {} : { lang: row.lang };
        const links = storefrontLinks(read(row));
        const plans = links.filter(({ query }) => "plan" in query);
        // The plan a card names, the price it shows and the plan it opens: a
        // swapped id sells the other plan at the wrong price.
        expect(
          plans.map(({ path, query, html }) => {
            const [price] = blocksOf(html, "span", "price");
            return {
              path,
              query,
              label: renderedText(
                html.match(/<h3\b[^>]*>([\s\S]*?)<span\b/)?.[1] ?? "",
              ),
              usd: Number(price?.match(/\d+/)?.[0]),
            };
          }),
        ).toEqual(
          PLANS.map((plan) => ({
            path: "/signin",
            query: { plan: plan.id, ...lang },
            label: plan.label,
            usd: plan.customerPrice!.amounts.USD,
          })),
        );
        const others = links.filter(({ query }) => !("plan" in query));
        expect(others.map(({ path, query }) => ({ path, query }))).toEqual([
          { path: "/signin", query: lang },
        ]);
      });
    }

    if (row.lang !== "en") {
      it(`${name} is translated, not a copy of the English file`, () => {
        const english = PAGES.find(
          (candidate) =>
            candidate.lang === "en" && candidate.family === row.family,
        );
        if (!english) throw new Error(`missing English ${row.family} page`);
        // A copy that misses a script loses what the script does, with no error.
        const scripts = (page: Row) =>
          tags(read(page), "script").flatMap((s) => (s.src ? [s.src] : []));
        expect(scripts(row)).toEqual(scripts(english));
        const translatedSections = sectionText(read(row));
        const englishSections = sectionText(read(english));
        expect(translatedSections.length).toBeGreaterThan(0);
        expect(translatedSections.length).toBe(englishSections.length);
        for (const [sectionIndex, translated] of translatedSections.entries()) {
          const source = englishSections[sectionIndex];
          expect(translated.length, `section ${sectionIndex + 1}`).toBe(
            source.length,
          );
          for (const [textIndex, block] of translated.entries()) {
            const englishBlock = source[textIndex];
            expect(block.tag).toBe(englishBlock.tag);
            // Product names do not translate. Catalan also uses the English
            // loanword "Plans" for this heading.
            const invariant =
              block.tag === "h1" ||
              (row.lang === "ca" &&
                row.family === "hosted" &&
                block.tag === "h2" &&
                block.text === "Plans");
            if (invariant) continue;
            expect(
              block.text,
              `section ${sectionIndex + 1}, ${block.tag} ${textIndex + 1}`,
            ).not.toBe(englishBlock.text);
          }
        }
      });
    }
  }
});

describe("the note on the legal pages, which are in English only", () => {
  it("is on each translated Hosted page, in its own words, and not on the English one", () => {
    const notes = PAGES.filter(({ family }) => family === "hosted").flatMap(
      (row) =>
        blocksOf(read(row), "p", "legal-note").map((note) => ({
          lang: row.lang,
          text: renderedText(note),
        })),
    );
    expect(notes.map(({ lang }) => lang).sort()).toEqual(["ca", "es", "zh"]);
    for (const { lang, text } of notes) expect(text, lang).not.toBe("");
    // A note copied from another language's page.
    expect(new Set(notes.map(({ text }) => text)).size).toBe(notes.length);
  });
});

describe("how the checker resolves a reference", () => {
  it("reads a tag the same however it is laid out", () => {
    const spread = '<link\n  rel="alternate"\n  hreflang="ca"\n  href="/x"\n/>';
    const tight = '<link href="/x" hreflang="ca" rel="alternate">';
    expect(tags(spread, "link")).toEqual(tags(tight, "link"));
  });

  it("keeps a tag whose quoted value contains a closing bracket", () => {
    const dataUrl = `<link rel="icon" href="data:image/svg+xml,<svg><g/></svg>" />`;
    expect(tags(dataUrl, "link")[0].rel).toBe("icon");
  });

  it("resolves a relative reference against the served URL, not the disk", () => {
    // The regression this exists for: site/ca/index.html is two directories
    // down on disk but is served at /ca, so "../../README.md" is a request for
    // /README.md, which the site does not serve. A disk-relative check would
    // have found the repository's README and called the link good.
    const ca = "https://isomux.com/ca";
    expect(requestedPath("../../README.md", ca)).toBe("/README.md");
    expect(servesAFile("/README.md")).toBe(false);
    expect(requestedPath("../../../etc/passwd", ca)).toBe("/etc/passwd");
    expect(servesAFile("/etc/passwd")).toBe(false);
  });

  it("resolves a document-relative reference against the page's directory", () => {
    expect(requestedPath("chatbot.css", "https://isomux.com/ca")).toBe(
      "/chatbot.css",
    );
    expect(requestedPath("chatbot.css", "https://isomux.com/ca/hosted")).toBe(
      "/ca/chatbot.css",
    );
    expect(servesAFile("/ca/chatbot.css")).toBe(false);
  });

  it("refuses a directory with no index and a path that is not there", () => {
    // site/_agent holds index.md, not index.html: a browser gets nothing.
    expect(existsSync(join(SITE, "_agent"))).toBe(true);
    expect(servesAFile("/_agent")).toBe(false);
    expect(servesAFile("/nope")).toBe(false);
  });
});
