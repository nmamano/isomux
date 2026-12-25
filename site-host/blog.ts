// isomux.com/blog: the Isomux posts of nilmamano.com, read from its feed and
// shown on pages of this site. The posts are written and edited only there, and
// these pages name themselves the original (canonical).
//
// A refresh builds every page, then swaps all of them in at once. Whatever goes
// wrong before that (the feed is down, cut off, or lacks a part of a post)
// leaves the last good pages and the last good copy on disk. The covers follow:
// small copies, served from here and kept only in memory.
//
// The feed is HTML from another server, and the pages allow inline scripts. So
// a post's HTML is never passed through: clean() reads its parts and writes new
// HTML with only the elements and attributes of ALLOWED.
import { createHash } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import hljs from "highlight.js/lib/common";
import type { HLJSApi, Language } from "highlight.js";

const SOURCE = "https://nilmamano.com";
const ORIGIN = "https://isomux.com";

/** Where the posts come from: every post, with its full HTML and categories. */
export const FEED_URL = `${SOURCE}/rss.xml`;

const CATEGORY = "isomux";
const NAME = "Isomux Blog";
const AUTHOR = "Nil Mamano";
const FEED_TIMEOUT_MS = 20_000;
const MAX_FEED_BYTES = 10 * 1024 * 1024;

// The list shows a cover at most about 360 pixels wide, on screens with two
// pixels or more to each.
const COVER_WIDTH = 720;
const COVER_TIMEOUT_MS = 5_000;
const MAX_COVER_BYTES = 10 * 1024 * 1024;
// The server has 256 MB, and reading a picture of this size takes about 70.
const MAX_COVER_PIXELS = 8_000_000;
// The first entries are in view when the page opens.
const EAGER_COVERS = 3;

// No deploy purges an edited post from the edge, so the edge keeps it for
// minutes and the browser always asks.
const CACHE = "public, max-age=0, s-maxage=300";
// A cover asked for with ?v=<its version>: a new picture gets a new address.
const COVER_CACHE = "public, max-age=31536000, immutable";
const VERSION_LENGTH = 12;
// The wait until the server reads the feed again after a failure (server.ts).
const RETRY_AFTER_SECONDS = 60;

const SLUG = "[a-z0-9][a-z0-9-]*";
const POST_ADDRESS = new RegExp(`^${SOURCE}/blog/(${SLUG})$`);
const POST_PATH = new RegExp(`^/blog/(${SLUG})/?$`);

export type BlogOptions = {
  /** The text of site/blog.html: the page around the list and each post. */
  page: string;
  /** Where the last good feed is kept, so that a restart has the posts. */
  copyFile?: string;
  feedUrl?: string;
  /** The site that the covers are read from: another one only in a test. */
  coverOrigin?: string;
};

export type Blog = {
  /**
   * Reads the feed and swaps in the new pages. False when that failed: then
   * the last good pages stay. Never rejects.
   */
  refresh(): Promise<boolean>;
  /** The answer for a path of the blog; null for any other path or post. */
  respond(request: Request): Response | null;
};

type Post = {
  slug: string;
  title: string;
  date: Date;
  excerpt: string;
  /** The cover for the social card, on nilmamano.com. */
  image: string | null;
  html: string;
};

type Page = {
  type: string;
  body: string | Uint8Array<ArrayBuffer>;
  etag: string;
  /** What ?v= must be for the page to be kept for a year. */
  version?: string;
};

type Cover = {
  /** The small picture, and the start of its sha1. */
  webp: Uint8Array<ArrayBuffer>;
  version: string;
  /** What nilmamano.com calls the picture it was made from. */
  sourceEtag: string | null;
};
/** The covers that could be read, by their address on nilmamano.com. */
type Covers = Map<string, Cover>;

function log(message: string): void {
  console.error(`blog: ${message}`);
}

const reason = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const sha1 = (content: string | Uint8Array) =>
  createHash("sha1").update(content).digest("hex");

/** Text for an element or a double-quoted attribute. */
function escapeText(text: string): string {
  return text.replaceAll("&", "&amp;").replace(/[<>"]/g, escapeMark);
}

/** Text that has its entities already: only the marks are escaped. */
function escapeMarks(raw: string): string {
  return raw.replace(/[<>"]/g, escapeMark);
}

function escapeMark(mark: string): string {
  return mark === "<" ? "&lt;" : mark === ">" ? "&gt;" : "&quot;";
}

// --- Reading the feed ---

/** Null when the address still has the content that `known` names. */
async function download(
  address: string,
  limits: { bytes: number; ms: number },
  known: string | null = null,
): Promise<{ bytes: Buffer; etag: string | null } | null> {
  const response = await fetch(address, {
    redirect: "error",
    signal: AbortSignal.timeout(limits.ms),
    headers: known === null ? {} : { "If-None-Match": known },
  });
  if (known !== null && response.status === 304) return null;
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();
    throw new Error(`${address} answered ${response.status}`);
  }
  // Counted while it arrives: a compressed answer names only its packed size.
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > limits.bytes) throw new Error(`${address} is too large`);
    chunks.push(chunk);
  }
  return { bytes: Buffer.concat(chunks), etag: response.headers.get("etag") };
}

/** The cover at this address: `held` when that is still the one. */
async function readCover(address: string, held?: Cover): Promise<Cover> {
  const source = await download(
    address,
    { bytes: MAX_COVER_BYTES, ms: COVER_TIMEOUT_MS },
    held?.sourceEtag,
  );
  if (source === null) return held!;
  const webp = await new Bun.Image(source.bytes, {
    maxPixels: MAX_COVER_PIXELS,
  })
    .resize(COVER_WIDTH, undefined, { withoutEnlargement: true })
    .webp({ quality: 80 })
    .bytes();
  return {
    webp: new Uint8Array(webp),
    version: sha1(webp).slice(0, VERSION_LENGTH),
    sourceEtag: source.etag,
  };
}

const XML_ENTITIES: Record<string, string> = {
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  amp: "&",
};

function decodeXml(raw: string): string {
  return raw.replace(
    /&(?:(lt|gt|quot|apos|amp)|#(\d{1,7})|#x([0-9a-fA-F]{1,6}));/g,
    (whole, name?: string, decimal?: string, hex?: string) => {
      if (name) return XML_ENTITIES[name];
      const code = decimal ? Number(decimal) : parseInt(hex!, 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    },
  );
}

/**
 * The Isomux posts of a feed, newest first. Throws when the feed is not whole,
 * has no Isomux post, or lacks a part of one.
 */
function parseFeed(source: string): Post[] {
  // CDATA becomes escaped text first, so that nothing in a post can look like
  // a mark of the feed, and split sections join.
  const xml = source
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, text: string) =>
      escapeText(text),
    )
    .replace(/<!--[\s\S]*?-->/g, "");
  if (!/<rss[\s>]/.test(xml) || !xml.trimEnd().endsWith("</rss>"))
    throw new Error("the feed is not a whole RSS feed");

  const posts: Post[] = [];
  const seen = new Set<string>();
  for (const [, item] of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const fields = (name: string) =>
      [
        ...item.matchAll(
          new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "g"),
        ),
      ].map(([, raw]) => decodeXml(raw).trim());
    if (!fields("category").some((name) => name.toLowerCase() === CATEGORY))
      continue;

    const [link = ""] = fields("link");
    const refuse = (what: string): never => {
      throw new Error(`the post at "${link}" has ${what}`);
    };
    const slug = POST_ADDRESS.exec(link)?.[1] ?? refuse("no usable address");
    if (seen.has(slug)) refuse("the address of another post");
    seen.add(slug);
    const title = fields("title")[0] || refuse("no title");
    const html = fields("content:encoded")[0] || refuse("no body");
    const date = new Date(fields("pubDate")[0] ?? "");
    if (Number.isNaN(date.getTime())) refuse("no date");
    const cover = /<media:content\s[^>]*?\burl="([^"]*)"/.exec(item);
    posts.push({
      slug,
      title,
      date,
      excerpt: fields("description")[0] ?? "",
      image: cover && onSource(decodeXml(cover[1])),
      html,
    });
  }
  if (posts.length === 0) throw new Error("the feed has no Isomux post");
  return posts.sort((a, b) => b.date.getTime() - a.date.getTime());
}

// --- Cleaning a post's HTML ---

function parseUrl(address: string): URL | null {
  try {
    return new URL(address);
  } catch {
    return null;
  }
}

/** The address when it is on nilmamano.com, else null. */
function onSource(address: string): string | null {
  return parseUrl(address)?.origin === SOURCE ? address : null;
}

/** Turns an address of a post's link into the one to write; null removes it. */
type Linker = (address: string) => string | null;

type AttributeRule = (value: string, link: Linker) => string | null;

const any: AttributeRule = (value) => value;
const number: AttributeRule = (value) =>
  /^\d{1,5}$/.test(value) ? value : null;
const cell = {
  colspan: number,
  rowspan: number,
  align: (value: string) =>
    /^(?:left|right|center)$/.test(value) ? value : null,
};

// The elements a post may have, and the attributes of each one. `id` is allowed
// on all of them: links and footnotes point to it.
const ALLOWED = new Map<string, Record<string, AttributeRule>>([
  ...(
    "p br hr h1 h2 h3 h4 h5 h6 ul li blockquote pre em strong b i s del sup sub " +
    "figure figcaption table caption thead tbody tfoot tr section"
  )
    .split(" ")
    .map((tag): [string, Record<string, AttributeRule>] => [tag, {}]),
  [
    "a",
    {
      href: (value, link) => link(value),
      title: any,
      "aria-label": any,
      "aria-describedby": any,
    },
  ],
  [
    "img",
    { src: onSource, alt: any, title: any, width: number, height: number },
  ],
  ["ol", { start: number }],
  ["td", cell],
  ["th", cell],
  [
    "code",
    { class: (value) => /\blanguage-[\w+#.-]+/.exec(value)?.[0] ?? null },
  ],
]);

// Elements that go with their content: their content is no text of the post.
// Any other element that is not in ALLOWED loses only its tags.
const DROPPED = new Set(
  (
    "script style iframe object embed applet svg math template noscript noembed " +
    "noframes textarea title select option button input xmp plaintext head"
  ).split(" "),
);

/** An element that clean() has written the start of. */
type Open = {
  tag: string;
  /** It is the link from a footnote back to the text. */
  isBack?: boolean;
  /** It is a code block, whose content starts at this part of the output. */
  code?: { language: string; from: number };
};

// --- The colours of code ---

// highlight.js has no TLA+. A proof is not covered: no post shows one.
const tla = ({
  C_LINE_COMMENT_MODE,
  COMMENT,
  NUMBER_MODE,
  QUOTE_STRING_MODE,
}: HLJSApi): Language => ({
  name: "TLA+",
  aliases: ["tlaplus"],
  keywords: {
    keyword:
      "ASSUME ASSUMPTION AXIOM BOOLEAN CASE CHOOSE CONSTANT CONSTANTS DOMAIN " +
      "ELSE ENABLED EXCEPT EXTENDS IF IN INSTANCE INVARIANT LAMBDA LEMMA LET " +
      "LOCAL MODULE OTHER PROPERTY RECURSIVE SPECIFICATION STRING SUBSET " +
      "THEN THEOREM UNCHANGED UNION VARIABLE VARIABLES WITH",
    literal: "TRUE FALSE",
  },
  contains: [
    { ...C_LINE_COMMENT_MODE, begin: /\\\*/ },
    COMMENT(/\(\*/, /\*\)/, { contains: ["self"] }),
    QUOTE_STRING_MODE,
    // \A, \in, \cup; the start of WF_vars.
    { scope: "keyword", begin: /\\[A-Za-z]+|\b[WS]F_/ },
    { scope: "operator", begin: /\/\\|\\\/|=>|<=>|\|->|==|~>|\[\]|<>/ },
    // The name that is defined: Next ==, Expire(t) ==
    {
      scope: "title",
      begin: /\b[A-Za-z_]\w*(?=(?:\([^()\n]*\))?[ \t]*==)/,
    },
    NUMBER_MODE,
  ],
});
hljs.registerLanguage("tla", tla);

/**
 * The colours for the inside of a code block, which is HTML with only text in
 * it; null to leave it as it is.
 */
function highlight(raw: string, language: string): string | null {
  if (!hljs.getLanguage(language)) return null;
  // With an element, or an entity that decodeXml does not know, the text that
  // goes to highlight.js would not be the text of the post.
  if (/<|&(?!(?:lt|gt|quot|apos|amp);)[a-z]/i.test(raw)) return null;
  return hljs.highlight(decodeXml(raw), { language, ignoreIllegals: true })
    .value;
}

// The link from a footnote back to the text. iPhones draw its character as an
// emoji.
const BACK_CHARACTER = /\u21a9[\ufe0e\ufe0f]?/g;
const BACK_ARROW =
  '<svg class="back-arrow" aria-hidden="true" viewBox="0 0 16 16">' +
  '<path d="M6 3 2.5 6.5 6 10M2.5 6.5h7a3.5 3.5 0 0 1 0 7H7"></path></svg>';

/**
 * Writes a post's HTML anew from the parts that Bun's HTMLRewriter finds in it.
 * The rewriter's own output is not used: what it does not report (a tag that the
 * text cuts off, an end tag with no start) is in there unchanged. `skipped` gets
 * the names of the elements that did not pass. `styled` is for our own pages,
 * which have the CSS for it: code gets colours, and a footnote a drawn arrow.
 */
function clean(
  html: string,
  link: Linker,
  skipped: Set<string>,
  styled: boolean,
): string {
  const out: string[] = [];
  const open: Open[] = [];
  let dropping = false;

  const start = (element: HTMLRewriterTypes.Element) => {
    if (dropping) return;
    const tag = element.tagName;
    const rules = ALLOWED.get(tag);
    if (!rules) {
      skipped.add(tag);
      if (!DROPPED.has(tag) || !element.canHaveContent) return;
      dropping = true;
      element.onEndTag(() => {
        dropping = false;
      });
      return;
    }

    // getAttribute gives the value as it is in the source, entities and all. An
    // address with a coded scheme ("javascript&colon;") is then no URL and goes.
    const values = new Map<string, string>();
    for (const [name, rule] of Object.entries({ id: any, ...rules })) {
      const raw = element.getAttribute(name);
      const value = raw === null ? null : rule(raw, link);
      if (value !== null) values.set(name, value);
    }
    if (tag === "img") {
      if (!values.has("src")) return;
      // With no size, a picture that loads late moves the text below it.
      if (values.has("width") && values.has("height"))
        values.set("loading", "lazy");
    }
    const attributes = [...values].map(
      ([name, value]) => ` ${name}="${escapeMarks(value)}"`,
    );
    out.push(`<${tag}${attributes.join("")}>`);
    if (!element.canHaveContent) return;

    const entry: Open = { tag };
    if (styled && tag === "a")
      entry.isBack = element.hasAttribute("data-footnote-backref");
    if (styled && tag === "code" && open.at(-1)?.tag === "pre") {
      const language = values.get("class")?.slice("language-".length);
      if (language) entry.code = { language, from: out.length };
    }
    open.push(entry);
    element.onEndTag(() => {
      const at = open.indexOf(entry);
      // Not there: an element around it ended first.
      if (at >= 0) close(at);
    });
  };
  /** Ends the open elements from this depth on, the innermost first. */
  const close = (depth: number) => {
    for (const { tag, code } of open.splice(depth).reverse()) {
      if (code) {
        const raw = out.splice(code.from).join("");
        out.push(highlight(raw, code.language) ?? raw);
      }
      out.push(`</${tag}>`);
    }
  };

  new HTMLRewriter()
    .on("*", { element: start })
    .onDocument({
      text(chunk) {
        if (dropping) return;
        const text = escapeMarks(chunk.text);
        out.push(
          open.some((entry) => entry.isBack)
            ? text.replace(BACK_CHARACTER, BACK_ARROW)
            : text,
        );
      },
    })
    .transform(html);
  close(0);
  return out.join("");
}

/**
 * The links of one post. A link to a post that this blog has stays on
 * isomux.com; `absolute` is for the feed, where a path has no site.
 */
function linker(post: Post, slugs: Set<string>, absolute: boolean): Linker {
  return (address) => {
    const url = parseUrl(address);
    if (!url || !["https:", "http:", "mailto:"].includes(url.protocol))
      return null;
    const slug = POST_PATH.exec(url.pathname)?.[1];
    if (url.origin !== SOURCE || slug === undefined || !slugs.has(slug))
      return address;
    const rest = url.search + url.hash;
    if (absolute) return postUrl(slug) + rest;
    return slug === post.slug && url.hash && !url.search
      ? url.hash
      : `/blog/${slug}${rest}`;
  };
}

// --- Building the pages ---

const postUrl = (slug: string) => `${ORIGIN}/blog/${slug}`;
const day = (date: Date) => date.toISOString().slice(0, 10);
const coverPath = (post: Post) => `/blog/covers/${post.slug}.webp`;
const coverOf = (post: Post, covers: Covers) =>
  post.image === null ? undefined : covers.get(post.image);

/** The day in the feed's zone: pubDate is midnight UTC. */
function timeElement(date: Date): string {
  const text = date.toLocaleDateString("en-US", {
    timeZone: "UTC",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
  return `<time datetime="${day(date)}">${text}</time>`;
}

/** The template with another <main>, for the list. */
function listPage(template: string, posts: Post[], covers: Covers): string {
  const items = posts.map((post, at) => {
    const cover = coverOf(post, covers);
    const loading = at < EAGER_COVERS ? "" : ' loading="lazy"';
    // No text for the picture: it says what the title says.
    const picture =
      cover &&
      `
          <img src="${coverPath(post)}?v=${cover.version}" alt="" width="1200" height="630"${loading}>`;
    return `
        <li>${picture ?? ""}
          <div>
            <h2><a href="/blog/${post.slug}">${escapeText(post.title)}</a></h2>
            ${timeElement(post.date)}
            <p>${escapeText(post.excerpt)}</p>
          </div>
        </li>`;
  });
  const main = `
      <h1>${NAME}</h1>
      <ul class="post-list">${items.join("")}
      </ul>
    `;
  return new HTMLRewriter()
    .on("main", {
      element: (e) => void e.setInnerContent(main, { html: true }),
    })
    .transform(template);
}

function postPage(template: string, post: Post, body: string): string {
  const url = postUrl(post.slug);
  const main = `
      <p class="post-back"><a href="/blog">${NAME}</a></p>
      <h1>${escapeText(post.title)}</h1>
      <p class="post-meta">${AUTHOR}, ${timeElement(post.date)}</p>
      <div class="post">${body}</div>
    `;
  const metas: Record<string, string> = {
    description: post.excerpt,
    "og:type": "article",
    "og:url": url,
    "og:title": post.title,
    "og:description": post.excerpt,
    "twitter:title": post.title,
    "twitter:description": post.excerpt,
    ...(post.image && { "og:image": post.image, "twitter:image": post.image }),
  };
  const article = {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: post.title,
    description: post.excerpt,
    url,
    mainEntityOfPage: url,
    datePublished: day(post.date),
    ...(post.image && { image: post.image }),
    author: { "@type": "Person", name: AUTHOR, url: SOURCE },
    publisher: {
      "@type": "Organization",
      "@id": `${ORIGIN}/#organization`,
      name: "Isomux",
      url: `${ORIGIN}/`,
    },
  };
  // "<" written as an escape: no title can end the script.
  const json = JSON.stringify(article).replaceAll("<", "\\u003c");
  return new HTMLRewriter()
    .on("title", {
      element: (e) => void e.setInnerContent(`${post.title} | ${NAME}`),
    })
    .on('link[rel="canonical"]', {
      element: (e) => void e.setAttribute("href", url),
    })
    .on("meta", {
      element(e) {
        const key = e.getAttribute("property") ?? e.getAttribute("name");
        // setAttribute escapes the quotes, and nothing else.
        if (key !== null && Object.hasOwn(metas, key))
          e.setAttribute("content", metas[key].replaceAll("&", "&amp;"));
      },
    })
    .on("head", {
      element: (e) =>
        void e.append(
          `<script type="application/ld+json">${json}</script>\n  `,
          { html: true },
        ),
    })
    .on("main", {
      element: (e) => void e.setInnerContent(main, { html: true }),
    })
    .transform(template);
}

const cdata = (text: string) =>
  `<![CDATA[${text.replaceAll("]]>", "]]]]><![CDATA[>")}]]>`;

function feed(posts: { post: Post; body: string }[]): string {
  const items = posts.map(
    ({ post, body }) => `
    <item>
      <title>${escapeText(post.title)}</title>
      <link>${postUrl(post.slug)}</link>
      <guid>${postUrl(post.slug)}</guid>
      <pubDate>${post.date.toUTCString()}</pubDate>
      <description>${cdata(post.excerpt)}</description>
      <content:encoded>${cdata(body)}</content:encoded>
    </item>`,
  );
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>${NAME}</title>
    <link>${ORIGIN}/blog</link>
    <atom:link href="${ORIGIN}/blog/rss.xml" rel="self" type="application/rss+xml" />
    <description>Posts by ${AUTHOR} on building Isomux and working with agents.</description>
    <language>en</language>${items.join("")}
  </channel>
</rss>
`;
}

// /blog itself is in the site's own sitemap (scripts/build-docs.ts). The feed
// has no edit date, so there is no lastmod.
function sitemap(posts: Post[]): string {
  const urls = posts.map(
    (post) => `  <url><loc>${postUrl(post.slug)}</loc></url>\n`,
  );
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join("")}</urlset>
`;
}

/** Every page of the blog, by path. */
function build(
  template: string,
  posts: Post[],
  covers: Covers,
): Map<string, Page> {
  const slugs = new Set(posts.map((post) => post.slug));
  const skipped = new Set<string>();
  const body = (post: Post, absolute: boolean) =>
    clean(post.html, linker(post, slugs, absolute), skipped, !absolute);

  const pages = new Map<string, Page>();
  const add = (path: string, type: string, text: string) =>
    pages.set(path, {
      type,
      body: text,
      etag: `"${sha1(text)}"`,
    });
  const HTML = "text/html; charset=utf-8";
  add("/blog", HTML, listPage(template, posts, covers));
  for (const post of posts) {
    const cover = coverOf(post, covers);
    if (cover)
      pages.set(coverPath(post), {
        type: "image/webp",
        body: cover.webp,
        etag: `"${cover.version}"`,
        version: cover.version,
      });
  }
  for (const post of posts)
    add(
      `/blog/${post.slug}`,
      HTML,
      postPage(template, post, body(post, false)),
    );
  add(
    "/blog/rss.xml",
    "application/rss+xml; charset=utf-8",
    feed(posts.map((post) => ({ post, body: body(post, true) }))),
  );
  add("/blog/sitemap.xml", "application/xml; charset=utf-8", sitemap(posts));
  if (skipped.size > 0)
    log(`elements that did not pass: ${[...skipped].sort().join(", ")}`);
  return pages;
}

/** Builds the blog from the copy file, if there is a good one. Reads no feed. */
export async function createBlog(options: BlogOptions): Promise<Blog> {
  const {
    page: template,
    copyFile,
    feedUrl = FEED_URL,
    coverOrigin = SOURCE,
  } = options;
  let pages: Map<string, Page> | null = null;
  // The feed the pages show, and whether the copy file holds it.
  let shown: string | null = null;
  let posts: Post[] = [];
  let covers: Covers = new Map();
  let saved = copyFile === undefined;

  if (copyFile !== undefined)
    try {
      const copy = await readFile(copyFile, "utf8");
      posts = parseFeed(copy);
      pages = build(template, posts, covers);
      shown = copy;
      saved = true;
    } catch (error) {
      log(`starts with no copy: ${reason(error)}`);
    }

  async function save(source: string): Promise<void> {
    if (copyFile === undefined) return;
    try {
      // A rename, so that a stop halfway leaves the old copy whole.
      await writeFile(`${copyFile}.tmp`, source);
      await rename(`${copyFile}.tmp`, copyFile);
      saved = true;
    } catch (error) {
      log(`the copy was not written: ${reason(error)}`);
    }
  }

  /** Reads the covers of the posts, and shows those that are new. */
  async function refreshCovers(): Promise<void> {
    const next: Covers = new Map();
    // One at a time, for the memory that a picture takes.
    for (const address of new Set(posts.map((post) => post.image))) {
      if (address === null) continue;
      const held = covers.get(address);
      if (held) next.set(address, held);
      try {
        const { pathname, search } = new URL(address);
        const from = coverOrigin + pathname + search;
        next.set(address, await readCover(from, held));
      } catch (error) {
        log(`a cover stays as it was: ${reason(error)}`);
      }
    }
    const changed = [...next].some(([key, cover]) => covers.get(key) !== cover);
    covers = next;
    if (changed) pages = build(template, posts, covers);
  }

  async function refresh(): Promise<boolean> {
    try {
      const feed = await download(feedUrl, {
        bytes: MAX_FEED_BYTES,
        ms: FEED_TIMEOUT_MS,
      });
      const source = feed!.bytes.toString("utf8");
      if (source !== shown) {
        const read = parseFeed(source);
        pages = build(template, read, covers);
        posts = read;
        shown = source;
        saved = copyFile === undefined;
      }
      if (!saved) await save(source);
    } catch (error) {
      log(`the last good posts stay: ${reason(error)}`);
      return false;
    }
    // After the pages: a slow or broken cover holds back no post.
    await refreshCovers();
    return true;
  }

  function respond(request: Request): Response | null {
    const { pathname, search, searchParams } = new URL(request.url);
    const path = pathname.replace(/\/$/, "");
    const isPage = path === "/blog" || POST_PATH.test(path);
    const page = pages?.get(path);
    if (
      !page &&
      !isPage &&
      path !== "/blog/rss.xml" &&
      path !== "/blog/sitemap.xml"
    )
      return null;
    if (pages && !page) return null;
    if (request.method !== "GET" && request.method !== "HEAD")
      return new Response(null, {
        status: 405,
        headers: { Allow: "GET, HEAD" },
      });
    if (path !== pathname)
      return new Response(null, {
        status: 308,
        headers: { Location: path + search },
      });

    const body = (content: Page["body"]) =>
      request.method === "HEAD" ? null : content;
    if (!page)
      return new Response(
        body(isPage ? template : "The posts are not available right now.\n"),
        {
          status: 503,
          headers: {
            "Content-Type": isPage
              ? "text/html; charset=utf-8"
              : "text/plain; charset=utf-8",
            "Retry-After": String(RETRY_AFTER_SECONDS),
          },
        },
      );
    const headers = {
      "Content-Type": page.type,
      ETag: page.etag,
      "Cache-Control":
        page.version !== undefined && searchParams.get("v") === page.version
          ? COVER_CACHE
          : CACHE,
    };
    // Cloudflare marks the ETag of a page it compresses as weak (W/).
    const known = (request.headers.get("if-none-match") ?? "")
      .split(",")
      .map((tag) => tag.trim().replace(/^W\//, ""));
    if (known.includes(page.etag))
      return new Response(null, { status: 304, headers });
    return new Response(body(page.body), { headers });
  }

  return { refresh, respond };
}
