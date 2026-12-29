// isomux.com/blog shows the Isomux posts of nilmamano.com's feed. The feed is
// HTML from another server, and the pages allow inline scripts, so the
// sanitizer is the only thing between a post and the visitor's browser. The
// tests go through the site's request handler, with a local server as
// nilmamano.com: its feed and the covers of its posts.
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  spyOn,
} from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Window, type Document, type Element, type Node } from "happy-dom";
import { createBlog } from "./blog.ts";
import { cspAllows, resourceLoads } from "./csp-loads.ts";
import { createSiteHandler, ROUTES_FILE } from "./server.ts";

const REPO = resolve(import.meta.dir, "..");
const ORIGIN = "https://isomux.com";
const SOURCE = "https://nilmamano.com";
const TEMPLATE = readFileSync(join(REPO, "site/blog.html"), "utf8");
const ROUTES: unknown = JSON.parse(
  readFileSync(join(REPO, ROUTES_FILE), "utf8"),
);
const FRESH = "public, max-age=0, s-maxage=300";

// --- The feed, in the form that nilmamano.com's app/rss.xml/route.ts writes ---

type Item = {
  slug: string;
  title: string;
  date: string;
  categories: string[];
  excerpt: string;
  cover?: string;
  html: string;
};

const escapeXml = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("'", "&apos;")
    .replaceAll('"', "&quot;");
const cdata = (text: string) =>
  `<![CDATA[${text.replaceAll("]]>", "]]]]><![CDATA[>")}]]>`;

function post(slug: string, over: Partial<Item> = {}): Item {
  return {
    slug,
    title: `Title of ${slug}`,
    date: "Thu, 01 Oct 2026 00:00:00 GMT",
    categories: ["isomux", "ai"],
    excerpt: `Excerpt of ${slug}.`,
    html: `<p>Body of ${slug}.</p>`,
    ...over,
  };
}

function itemXml(item: Item): string {
  const url = `${SOURCE}/blog/${item.slug}`;
  return `
    <item>
      <title>${escapeXml(item.title)}</title>
      <link>${url}</link>
      <guid>${url}</guid>
      <pubDate>${item.date}</pubDate>${item.categories
        .map((name) => `\n      <category>${escapeXml(name)}</category>`)
        .join("")}${
        item.cover === undefined
          ? ""
          : `\n      <media:content url="${escapeXml(item.cover)}" medium="image"/>`
      }
      <description>${cdata(item.excerpt)}</description>
      <content:encoded>${cdata(item.html)}</content:encoded>
    </item>`;
}

function feedXml(items: Item[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:media="http://search.yahoo.com/mrss/">
  <channel>
    <title>Nil Pointers</title>
    <link>${SOURCE}</link>
    <atom:link href="${SOURCE}/rss.xml" rel="self" type="application/rss+xml" />
    <description>Computer scientist, software engineer, author.</description>
    <language>en</language>
    <lastBuildDate>Thu, 24 Dec 2026 04:05:17 GMT</lastBuildDate>
${items.map(itemXml).join("\n")}
  </channel>
</rss>`;
}

// --- The site, with a feed server that answers what a test sets ---

const xml = (body: string | Uint8Array<ArrayBuffer>, headers = {}) =>
  new Response(body, {
    headers: { "Content-Type": "application/rss+xml", ...headers },
  });

let feedServer: ReturnType<typeof Bun.serve>;
let answer: (request: Request) => Response;
let feedRequests = 0;
/** What the server answers for a cover, by its path; 404 for any other. */
const covers = new Map<
  string,
  (request: Request) => Response | Promise<Response>
>();
let dir = "";

beforeAll(() => {
  feedServer = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const { pathname } = new URL(request.url);
      if (!pathname.endsWith(".xml"))
        return (
          covers.get(pathname)?.(request) ?? new Response(null, { status: 404 })
        );
      feedRequests++;
      return answer(request);
    },
  });
  dir = mkdtempSync(join(tmpdir(), "site-blog-"));
});

afterAll(async () => {
  await feedServer.stop(true);
  rmSync(dir, { recursive: true, force: true });
});

let copies = 0;
let copyFile = "";
beforeEach(() => {
  answer = () => new Response("no feed set", { status: 500 });
  feedRequests = 0;
  covers.clear();
  copyFile = join(dir, `copy-${++copies}.xml`);
});

/** A boot of the site: the blog with this test's copy file, not refreshed. */
async function boot(over: { copyFile?: string; feedUrl?: string } = {}) {
  const blog = await createBlog({
    page: TEMPLATE,
    copyFile,
    feedUrl: new URL("/rss.xml", feedServer.url).href,
    coverOrigin: feedServer.url.origin,
    ...over,
  });
  const handle = await createSiteHandler({ root: REPO, routes: ROUTES, blog });
  return {
    refresh: () => blog.refresh(),
    get: (path: string, init?: RequestInit) =>
      handle(new Request(ORIGIN + path, init)),
  };
}

/** The site after it read a feed with these posts. */
async function siteWith(items: Item[]) {
  answer = () => xml(feedXml(items));
  const site = await boot();
  expect(await site.refresh()).toBe(true);
  return site;
}

async function pageOf(response: Response): Promise<Document> {
  expect(response.status).toBe(200);
  return parse(await response.text());
}

function parse(html: string): Document {
  const window = new Window({ url: ORIGIN });
  return new window.DOMParser().parseFromString(html, "text/html");
}

const attribute = (page: Document, selector: string, name: string) =>
  page.querySelector(selector)?.getAttribute(name) ?? null;

// --- The posts most tests use: out of order, one of another category ---

const ALPHA = post("alpha", { date: "Wed, 30 Sep 2026 00:00:00 GMT" });
const BETA = post("beta-2", { date: "Thu, 17 Dec 2026 00:00:00 GMT" });
const OTHER = post("knights-tour", { categories: ["algorithms"] });
const POSTS = [ALPHA, OTHER, BETA];

describe("the blog's pages", () => {
  it("lists only the Isomux posts, newest first, each with its link, date and excerpt", async () => {
    const page = await pageOf(await (await siteWith(POSTS)).get("/blog"));
    const items = [...page.querySelectorAll("main ul.post-list > li")];
    expect(
      items.map((li) => ({
        href: li.querySelector("h2 > a")?.getAttribute("href"),
        title: li.querySelector("h2 > a")?.textContent,
        date: li.querySelector("time")?.getAttribute("datetime"),
        excerpt: li.querySelector("p")?.textContent.trim(),
      })),
    ).toEqual([
      {
        href: "/blog/beta-2",
        title: BETA.title,
        date: "2026-12-17",
        excerpt: BETA.excerpt,
      },
      {
        href: "/blog/alpha",
        title: ALPHA.title,
        date: "2026-09-30",
        excerpt: ALPHA.excerpt,
      },
    ]);
    expect(attribute(page, 'link[rel="canonical"]', "href")).toBe(
      `${ORIGIN}/blog`,
    );
    expect(
      page.querySelectorAll('script[type="application/ld+json"]'),
    ).toHaveLength(0);
  });

  it("shows a date as the feed's UTC day in any time zone", async () => {
    const zone = process.env.TZ;
    process.env.TZ = "America/Los_Angeles";
    try {
      // The zone took effect: a local date is the day before.
      expect(new Date(BETA.date).getDate()).toBe(16);
      const site = await siteWith(POSTS);
      for (const path of ["/blog", "/blog/beta-2"]) {
        const time = (await pageOf(await site.get(path))).querySelector(
          'main time[datetime="2026-12-17"]',
        );
        expect(time?.textContent).toContain("17");
      }
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });

  // A title that ends each place it goes into: an element, an attribute, a script.
  const TITLE = `"Agents" & &copy; </title></script><script>alert(1)</script> <b>more</b>`;
  const EXCERPT = `An "excerpt" &amp; with <i>marks</i> & ]]> in it`;

  it("names itself the original, with its card and article data, whatever its title holds", async () => {
    const cover = `${SOURCE}/images/other-folder/cover.jpeg`;
    const site = await siteWith([
      { ...ALPHA, title: TITLE, excerpt: EXCERPT, cover },
      BETA,
    ]);
    const page = await pageOf(await site.get("/blog/alpha"));
    const url = `${ORIGIN}/blog/alpha`;

    expect(page.querySelector("main h1")?.textContent).toBe(TITLE);
    expect(page.querySelector("main div.post p")?.textContent).toBe(
      "Body of alpha.",
    );
    expect(page.title).toContain(TITLE);
    expect(page.querySelectorAll('link[rel="canonical"]')).toHaveLength(1);
    expect(attribute(page, 'link[rel="canonical"]', "href")).toBe(url);
    const meta = (key: string) =>
      attribute(
        page,
        `meta[name="${key}"], meta[property="${key}"]`,
        "content",
      );
    expect({
      description: meta("description"),
      type: meta("og:type"),
      url: meta("og:url"),
      title: meta("og:title"),
      image: meta("og:image"),
      card: meta("twitter:card"),
      twitterTitle: meta("twitter:title"),
      twitterImage: meta("twitter:image"),
    }).toEqual({
      description: EXCERPT,
      type: "article",
      url,
      title: TITLE,
      image: cover,
      card: "summary_large_image",
      twitterTitle: TITLE,
      twitterImage: cover,
    });

    const scripts = page.querySelectorAll("script").length;
    expect(scripts).toBe(parse(TEMPLATE).querySelectorAll("script").length + 1);
    const data = JSON.parse(
      page.querySelector('script[type="application/ld+json"]')!.textContent,
    ) as Record<string, unknown>;
    expect(data["@type"]).toBe("BlogPosting");
    expect(data.headline).toBe(TITLE);
    expect(data.url).toBe(url);
    expect(String(data.datePublished)).toStartWith("2026-09-30");

    // The list shows the same strings as text too.
    const list = await pageOf(await site.get("/blog"));
    expect(list.querySelector('a[href="/blog/alpha"]')?.textContent).toBe(
      TITLE,
    );
    expect(list.querySelector("main")!.textContent).toContain(EXCERPT);
    expect(list.querySelectorAll("main script, main b, main i")).toHaveLength(
      0,
    );
  });

  it("uses the site's own card picture for a post with no cover of nilmamano.com", async () => {
    const site = await siteWith([
      ALPHA,
      { ...BETA, cover: "https://evil.example/cover.png" },
    ]);
    const own = attribute(
      parse(TEMPLATE),
      'meta[property="og:image"]',
      "content",
    );
    expect(own).toStartWith(ORIGIN);
    for (const path of ["/blog/alpha", "/blog/beta-2"]) {
      const page = await pageOf(await site.get(path));
      expect(attribute(page, 'meta[property="og:image"]', "content")).toBe(own);
      expect(attribute(page, 'meta[name="twitter:image"]', "content")).toBe(
        own,
      );
    }
  });
});

describe("the blog's answers", () => {
  it("answers 404 for a slug that no Isomux post has", async () => {
    const site = await siteWith(POSTS);
    expect((await site.get("/blog/alpha")).status).toBe(200);
    for (const path of ["/blog/nothing", "/blog/knights-tour", "/blog/Alpha"])
      expect({ path, status: (await site.get(path)).status }).toEqual({
        path,
        status: 404,
      });
  });

  it("redirects a trailing slash and keeps the query", async () => {
    const site = await siteWith(POSTS);
    for (const [path, location] of [
      ["/blog/", "/blog"],
      ["/blog/alpha/", "/blog/alpha"],
      ["/blog/alpha/?utm_source=x", "/blog/alpha?utm_source=x"],
    ]) {
      const response = await site.get(path);
      expect({
        path,
        status: response.status,
        location: response.headers.get("location"),
      }).toEqual({ path, status: 308, location });
    }
  });

  it.each([
    ["/blog", "text/html"],
    ["/blog/alpha", "text/html"],
    ["/blog/rss.xml", "application/rss+xml"],
    ["/blog/sitemap.xml", "application/xml"],
  ])(
    "sends %s fresh within minutes, and answers HEAD, a matching ETag and other methods",
    async (path, type) => {
      const site = await siteWith(POSTS);
      const got = await site.get(path);
      const etag = got.headers.get("etag");
      expect(got.status).toBe(200);
      expect(got.headers.get("content-type")).toStartWith(type);
      // Not the day the edge keeps other pages: no deploy purges an edited post.
      expect(got.headers.get("cache-control")).toBe(FRESH);
      expect(etag).toMatch(/^"[^"]+"$/);
      expect((await got.text()).length).toBeGreaterThan(0);

      const head = await site.get(path, { method: "HEAD" });
      expect(head.status).toBe(200);
      expect(head.headers.get("etag")).toBe(etag);
      expect(await head.text()).toBe("");

      // Cloudflare marks the ETag of an answer it compresses as weak.
      for (const known of [etag!, `W/${etag}`]) {
        const same = await site.get(path, {
          headers: { "If-None-Match": known },
        });
        expect(same.status).toBe(304);
        expect(same.headers.get("cache-control")).toBe(FRESH);
        expect(await same.text()).toBe("");
      }
      const old = await site.get(path, { headers: { "If-None-Match": '"x"' } });
      expect(old.status).toBe(200);

      const posted = await site.get(path, { method: "POST", body: "x" });
      expect(posted.status).toBe(405);
      expect(posted.headers.get("cache-control")).toBe("no-store");
    },
  );

  it("lets a post load its pictures from nilmamano.com, and no other page of the site", async () => {
    const picture = `${SOURCE}/blog/alpha/a.png`;
    const site = await siteWith([
      {
        ...ALPHA,
        html: `<figure><img src="${picture}" alt="A" width="10" height="5"></figure>`,
      },
    ]);
    const response = await site.get("/blog/alpha");
    const csp = response.headers.get("content-security-policy")!;
    const loads = await resourceLoads("html", await response.text());
    expect(loads).toContainEqual({ directive: "img-src", url: picture });
    expect(
      loads.filter(
        ({ directive, url }) =>
          !cspAllows(csp, directive, new URL(url, ORIGIN).href, ORIGIN),
      ),
    ).toEqual([]);

    const about = await site.get("/about");
    expect(about.status).toBe(200);
    expect(
      cspAllows(
        about.headers.get("content-security-policy")!,
        "img-src",
        picture,
        ORIGIN,
      ),
    ).toBe(false);
  });
});

describe("the covers on the list", () => {
  const PREVIEW = readFileSync(join(REPO, "site/link-preview-2.jpg"));
  /** A picture of this size. The tests tell pictures apart by their shape. */
  const picture = (width: number, height: number) =>
    new Bun.Image(PREVIEW).resize(width, height).png().bytes();
  let wide: Uint8Array;
  let flat: Uint8Array;
  beforeAll(async () => {
    wide = await picture(1200, 600);
    flat = await picture(1200, 400);
  });

  const address = (slug: string) => `/blog/${slug}/cover.png`;
  const withCover = (item: Item): Item => ({
    ...item,
    cover: SOURCE + address(item.slug),
  });
  /** A file as nilmamano.com sends it: it answers 304 to its own ETag. */
  const file = (bytes: Uint8Array) => (request: Request) => {
    const etag = `W/"${Bun.hash(bytes).toString(16)}"`;
    return request.headers.get("if-none-match") === etag
      ? new Response(null, { status: 304, headers: { ETag: etag } })
      : new Response(Buffer.from(bytes), {
          headers: { "Content-Type": "image/png", ETag: etag },
        });
  };

  type Site = Awaited<ReturnType<typeof boot>>;
  /** The address of the picture in each entry of the list, by slug. */
  async function pictures(site: Site) {
    const page = await pageOf(await site.get("/blog"));
    return Object.fromEntries(
      [...page.querySelectorAll("ul.post-list > li")].map((li) => [
        li.querySelector("h2 > a")!.getAttribute("href")!.split("/").at(-1)!,
        li.querySelector("img")?.getAttribute("src") ?? null,
      ]),
    );
  }
  /** Which picture the site serves at this address of a list. */
  async function shape(site: Site, src: string | null) {
    if (src === null) return null;
    const response = await site.get(src);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/webp");
    const { format, width, height } = await new Bun.Image(
      await response.bytes(),
    ).metadata();
    expect(format).toBe("webp");
    // Small: the cover itself is 1200 wide.
    expect(width).toBeLessThanOrEqual(720);
    const ratio = width / height;
    return Math.abs(ratio - 2) < 0.02
      ? "wide"
      : Math.abs(ratio - 3) < 0.02
        ? "flat"
        : `${width}x${height}`;
  }

  it("come small and from this site, with their size, and an entry has one link with or without one", async () => {
    covers.set(address("alpha"), file(wide));
    const site = await siteWith([
      withCover(ALPHA),
      BETA,
      post("gamma", { cover: "https://evil.example/cover.png" }),
    ]);
    const page = await pageOf(await site.get("/blog"));
    const entries = [...page.querySelectorAll("ul.post-list > li")];
    expect(entries).toHaveLength(3);
    for (const entry of entries)
      expect(entry.querySelectorAll("a, button, [tabindex]")).toHaveLength(1);

    const images = [...page.querySelectorAll("main img")];
    expect(images).toHaveLength(1);
    // The title says what the picture shows: a screen reader skips it.
    expect(images[0].getAttribute("alt")).toBe("");
    // The browser keeps its place before it loads.
    for (const side of ["width", "height"])
      expect(Number(images[0].getAttribute(side))).toBeGreaterThan(0);

    const shown = await pictures(site);
    expect(shown).toEqual({
      alpha: expect.stringMatching(/^\/blog\/covers\/alpha\.webp\?v=\w+$/),
      "beta-2": null,
      gamma: null,
    });
    expect(await shape(site, shown.alpha)).toBe("wide");
  });

  it("are kept for a year only at the address of their content, and answer HEAD, a matching ETag and other methods", async () => {
    covers.set(address("alpha"), file(wide));
    const site = await siteWith([withCover(ALPHA), BETA]);
    const src = (await pictures(site)).alpha!;
    const plain = src.split("?")[0];
    const year = "public, max-age=31536000, immutable";
    const etag = (await site.get(src)).headers.get("etag")!;
    expect(etag).toMatch(/^"[^"]+"$/);
    for (const [path, cache] of [
      [src, year],
      [plain, FRESH],
      [`${plain}?v=000000000000`, FRESH],
    ]) {
      const got = await site.get(path);
      expect({
        path,
        status: got.status,
        cache: got.headers.get("cache-control"),
      }).toEqual({ path, status: 200, cache });
      const same = await site.get(path, { headers: { "If-None-Match": etag } });
      expect({
        path,
        status: same.status,
        cache: same.headers.get("cache-control"),
      }).toEqual({ path, status: 304, cache });
    }
    const head = await site.get(src, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect((await head.bytes()).length).toBe(0);
    expect((await site.get(src, { method: "POST", body: "x" })).status).toBe(
      405,
    );
    for (const slug of ["beta-2", "nothing"])
      expect((await site.get(`/blog/covers/${slug}.webp`)).status).toBe(404);
  });

  // Each answer holds or leads to a picture that would show without its fault.
  const BAD: [string, () => Promise<Response>][] = [
    [
      "an error status",
      async () => new Response(Buffer.from(wide), { status: 500 }),
    ],
    [
      "a partial answer (206)",
      async () => new Response(Buffer.from(wide), { status: 206 }),
    ],
    [
      "a redirect",
      async () =>
        new Response(null, { status: 302, headers: { Location: "/good.png" } }),
    ],
    ["a file that is no picture", async () => new Response("<html></html>")],
    [
      "a file of more than 10 MB",
      async () =>
        new Response(Buffer.concat([wide, Buffer.alloc(10 * 1024 * 1024)])),
    ],
    [
      "a picture of more than 8 million pixels",
      async () => new Response(Buffer.from(await picture(4200, 2100))),
    ],
  ];

  it.each(BAD)(
    "%s in the place of one leaves only that picture out, until a refresh gets it",
    async (_, bad) => {
      // The newest post has it, so the site reads it first.
      covers.set(address("beta-2"), bad);
      covers.set("/good.png", file(wide));
      covers.set(address("alpha"), file(flat));
      const site = await siteWith([withCover(ALPHA), withCover(BETA)]);
      const shown = await pictures(site);
      expect(shown["beta-2"]).toBeNull();
      expect(await shape(site, shown.alpha)).toBe("flat");
      expect((await site.get("/blog/beta-2")).status).toBe(200);

      // The feed is the same one.
      covers.set(address("beta-2"), file(wide));
      expect(await site.refresh()).toBe(true);
      const later = await pictures(site);
      expect(await shape(site, later["beta-2"])).toBe("wide");
      expect(later.alpha).toBe(shown.alpha);
    },
  );

  it("stay while a new one cannot be read, and the next refresh gets it", async () => {
    covers.set(address("alpha"), file(wide));
    const site = await siteWith([withCover(ALPHA), BETA]);
    const old = (await pictures(site)).alpha;

    covers.set(address("alpha"), () => new Response(null, { status: 503 }));
    // Twice: the site still has the old one after the first failure.
    for (const title of ["First edit", "Second edit"]) {
      const edited = { ...withCover(ALPHA), title };
      answer = () => xml(feedXml([edited, BETA]));
      expect(await site.refresh()).toBe(true);
      expect(await (await site.get("/blog")).text()).toContain(title);
      expect((await pictures(site)).alpha).toBe(old);
      expect(await shape(site, old)).toBe("wide");
    }

    covers.set(address("alpha"), file(flat));
    expect(await site.refresh()).toBe(true);
    const { alpha } = await pictures(site);
    expect(alpha).not.toBe(old);
    expect(await shape(site, alpha)).toBe("flat");
  });

  it("do not hold back the posts while they load", async () => {
    const asked = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    covers.set(address("alpha"), async (request) => {
      asked.resolve();
      await release.promise;
      return file(wide)(request);
    });
    answer = () => xml(feedXml([withCover(ALPHA), BETA]));
    const site = await boot();
    const refreshed = site.refresh();
    try {
      const first = asked.promise.then(() => "a cover is asked for");
      expect(await Promise.race([first, refreshed])).toBe(
        "a cover is asked for",
      );
      expect((await site.get("/blog/alpha")).status).toBe(200);
      expect(await pictures(site)).toEqual({ alpha: null, "beta-2": null });
    } finally {
      release.resolve();
    }
    expect(await refreshed).toBe(true);
    expect(await shape(site, (await pictures(site)).alpha)).toBe("wide");
  });

  it("load when the one before them never ends", async () => {
    // A tenth of each real limit, so that the test does not wait for seconds.
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const limits = spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
      timeout(ms / 10),
    );
    try {
      covers.set(
        address("beta-2"),
        () =>
          new Response(
            new ReadableStream({
              start: (stream) => stream.enqueue(wide.slice(0, 1000)),
            }),
          ),
      );
      covers.set(address("alpha"), file(flat));
      const site = await siteWith([withCover(ALPHA), withCover(BETA)]);
      const shown = await pictures(site);
      expect(shown["beta-2"]).toBeNull();
      expect(await shape(site, shown.alpha)).toBe("flat");
    } finally {
      limits.mockRestore();
    }
  });
});

describe("the last good copy", () => {
  const EDITED = [{ ...ALPHA, title: "Edited title" }, BETA];
  const titleOf = async (site: Awaited<ReturnType<typeof boot>>) =>
    (await pageOf(await site.get("/blog/alpha"))).querySelector("main h1")
      ?.textContent;

  it("shows an edit, a new post and a removal after one refresh", async () => {
    const site = await siteWith([ALPHA, BETA]);
    const before = (await site.get("/blog/alpha")).headers.get("etag");
    answer = () => xml(feedXml([EDITED[0], post("gamma")]));
    expect(await site.refresh()).toBe(true);
    expect(await titleOf(site)).toBe("Edited title");
    expect((await site.get("/blog/alpha")).headers.get("etag")).not.toBe(
      before,
    );
    expect((await site.get("/blog/gamma")).status).toBe(200);
    expect((await site.get("/blog/beta-2")).status).toBe(404);
  });

  // Each bad answer holds the edited post, so a refresh that takes any part of
  // it shows the edit.
  const good = feedXml(EDITED);
  const without = (part: RegExp) => {
    const cut = good.replace(part, "");
    expect(cut).not.toBe(good);
    return cut;
  };
  const BAD: [string, () => Response][] = [
    ["an error status", () => new Response(good, { status: 500 })],
    ["a partial answer (206)", () => new Response(good, { status: 206 })],
    [
      "a small compressed answer that unpacks to more than 10 MB",
      () => {
        const padding = `<!--${"x".repeat(11 * 1024 * 1024)}-->`;
        const packed = Bun.gzipSync(
          good.replace("</channel>", `${padding}</channel>`),
        );
        expect(packed.length).toBeLessThan(100_000);
        return xml(packed, { "Content-Encoding": "gzip" });
      },
    ],
    [
      "a feed cut off after a whole post",
      () => xml(good.slice(0, good.lastIndexOf("<item>"))),
    ],
    ["a page that is no feed", () => new Response("<html><p>Hi</p></html>")],
    [
      "a feed with no Isomux post",
      () => xml(feedXml([{ ...EDITED[0], categories: ["ai"] }])),
    ],
    [
      "an Isomux post with no title",
      () => xml(without(/<title>Title of beta-2<\/title>/)),
    ],
    [
      "an Isomux post with an empty title",
      () => xml(feedXml([EDITED[0], { ...BETA, title: "" }])),
    ],
    [
      "an Isomux post with a broken date",
      () => xml(feedXml([EDITED[0], { ...BETA, date: "soon" }])),
    ],
    [
      "an Isomux post with a slug that is no path segment",
      () => xml(feedXml([EDITED[0], { ...BETA, slug: "../about" }])),
    ],
    [
      "an Isomux post with no body",
      () =>
        xml(
          without(
            /<content:encoded><!\[CDATA\[<p>Body of beta-2\.<\/p>\]\]><\/content:encoded>/,
          ),
        ),
    ],
    [
      "an Isomux post with an empty body",
      () => xml(feedXml([EDITED[0], { ...BETA, html: "" }])),
    ],
    [
      "two Isomux posts with one slug",
      () => xml(feedXml([...EDITED, { ...BETA, title: "Twin" }])),
    ],
  ];

  it.each(BAD)("stays after %s, on the pages and on disk", async (_, bad) => {
    const site = await siteWith([ALPHA, BETA]);
    const copy = readFileSync(copyFile, "utf8");
    const seen = feedRequests;
    answer = bad;
    expect(await site.refresh()).toBe(false);
    expect(feedRequests).toBe(seen + 1);
    expect(await titleOf(site)).toBe(ALPHA.title);
    expect((await site.get("/blog/beta-2")).status).toBe(200);
    expect(readFileSync(copyFile, "utf8")).toBe(copy);

    answer = () => xml(good);
    expect(await site.refresh()).toBe(true);
    expect(await titleOf(site)).toBe("Edited title");
  });

  it("stays when the feed redirects: only the feed's own address is read", async () => {
    const site = await siteWith([ALPHA, BETA]);
    answer = (request) =>
      new URL(request.url).pathname === "/moved.xml"
        ? xml(good)
        : new Response(null, {
            status: 302,
            headers: { Location: "/moved.xml" },
          });
    expect(await site.refresh()).toBe(false);
    expect(await titleOf(site)).toBe(ALPHA.title);
  });

  it("serves the posts after a restart, before and without the feed", async () => {
    await siteWith([ALPHA, BETA]);
    const seen = feedRequests;
    // A port that nothing listens on.
    const gone = Bun.serve({ port: 0, fetch: () => new Response() });
    const feedUrl = new URL("/rss.xml", gone.url).href;
    await gone.stop(true);

    const site = await boot({ feedUrl });
    expect(feedRequests).toBe(seen);
    expect(await titleOf(site)).toBe(ALPHA.title);
    expect(await site.refresh()).toBe(false);
    expect(await titleOf(site)).toBe(ALPHA.title);
    expect((await site.get("/blog/rss.xml")).status).toBe(200);
  });

  it("shows the posts even when the copy cannot be written", async () => {
    answer = () => xml(good);
    const site = await boot({ copyFile: join(dir, "missing", "copy.xml") });
    expect(await site.refresh()).toBe(true);
    expect(await titleOf(site)).toBe("Edited title");
  });

  it.each([
    ["no copy", null],
    ["a copy that is no feed", "<rss><chan"],
  ])(
    "with %s, answers 503 until the first good refresh, and the site stays up",
    async (_, content) => {
      if (content !== null) writeFileSync(copyFile, content);
      const site = await boot();
      for (const path of [
        "/blog",
        "/blog/alpha",
        "/blog/rss.xml",
        "/blog/sitemap.xml",
      ]) {
        const response = await site.get(path);
        expect({
          path,
          status: response.status,
          cache: response.headers.get("cache-control"),
        }).toEqual({ path, status: 503, cache: "no-store" });
        expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
      }
      const page = parse(await (await site.get("/blog")).text());
      expect(attribute(page, "main a", "href")).toStartWith(SOURCE);
      expect((await site.get("/about")).status).toBe(200);
      expect((await site.get("/blog/no.such")).status).toBe(404);

      answer = () => xml(good);
      expect(await site.refresh()).toBe(true);
      expect(await titleOf(site)).toBe("Edited title");
    },
  );
});

// --- What a post's HTML becomes ---

type Tree = string | { tag: string; attrs: object; children: Tree[] };

/** An element's content, with no regard for attribute order or entity style. */
function tree(element: Element): Tree[] {
  const out: Tree[] = [];
  for (const node of element.childNodes as unknown as Iterable<Node>) {
    if (node.nodeType === node.ELEMENT_NODE) {
      const child = node as unknown as Element;
      out.push({
        tag: child.tagName.toLowerCase(),
        attrs: Object.fromEntries(
          [...child.attributes].map(({ name, value }) => [name, value]),
        ),
        children: tree(child),
      });
    } else {
      const last = out.at(-1);
      const value =
        node.nodeType === node.TEXT_NODE
          ? node.textContent!
          : `[node ${node.nodeType}]`;
      if (typeof last === "string") out[out.length - 1] = last + value;
      else out.push(value);
    }
  }
  return out;
}

const fragment = (html: string) =>
  tree(parse(`<div id="x">${html}</div>`).querySelector("#x")!);

/** The page of a post with this HTML, and the raw text of the page. */
async function render(html: string) {
  const site = await siteWith([{ ...ALPHA, html }, BETA]);
  const text = await (await site.get("/blog/alpha")).text();
  const page = parse(text);
  const body = page.querySelector("main > div.post");
  expect(body).not.toBeNull();
  return { page, text, body: body! };
}

/** The text of a page inside its div.post, as sent. */
function rawBody(text: string): string {
  const open = '<div class="post">';
  const start = text.indexOf(open) + open.length;
  return text.slice(start, text.lastIndexOf("</div>", text.indexOf("</main>")));
}

/**
 * What in this HTML a browser would have to repair: a tag that is not whole, a
 * bare < or >, an end tag with no start, an element left open. The parser of
 * these tests repairs some of them another way than a browser does.
 */
function repairs(html: string): string[] {
  const token =
    /<\/([a-z][a-z0-9]*)>|<([a-z][a-z0-9]*)(?:\s+[a-z][a-z-]*="[^"]*")*\s*\/?>|[^<>]+/y;
  const open: string[] = [];
  while (token.lastIndex < html.length) {
    const at = token.lastIndex;
    const found = token.exec(html);
    if (!found) return [`broken at: ${html.slice(at, at + 60)}`];
    const [, end, start] = found;
    if (start && !["img", "br", "hr"].includes(start)) open.push(start);
    if (end && open.pop() !== end) return [`unexpected </${end}>`];
  }
  return open.map((tag) => `open <${tag}>`);
}

const PIC = `${SOURCE}/blog/alpha/a.png`;

describe("a post's HTML", () => {
  const CASES: [string, string, string][] = [
    [
      "event handlers, styles and classes go",
      `<p onclick="alert(1)" style="position:fixed" class="topbar">a</p>`,
      `<p>a</p>`,
    ],
    [
      "a slash in the place of a space does not hide an attribute",
      `<p/onclick=alert(1)>a</p>`,
      `<p>a</p>`,
    ],
    ...[
      "script",
      "style",
      "iframe",
      "object",
      "svg",
      "math",
      "template",
      "noscript",
      "textarea",
      "title",
    ].map((tag): [string, string, string] => [
      `${tag} goes with its content`,
      `<p>a</p><${tag}>gone</${tag}><p>b</p>`,
      `<p>a</p><p>b</p>`,
    ]),
    [
      "select goes with its options",
      `<p>a</p><select><option>gone</option></select><p>b</p>`,
      `<p>a</p><p>b</p>`,
    ],
    ["embed goes", `<p>a</p><embed src="${PIC}"><p>b</p>`, `<p>a</p><p>b</p>`],
    [
      "markup that a style in an svg hides goes",
      `<svg><style><img src=x onerror=alert(1)></style></svg><p>b</p>`,
      `<p>b</p>`,
    ],
    [
      "an element the site does not know keeps its text",
      `<div class="grid"><p>press <kbd>Ctrl</kbd> or <span>that</span></p><x-new>new</x-new></div>`,
      `<p>press Ctrl or that</p>new`,
    ],
    ["comments go", `<!-- <p>x</p> --><p>a</p>`, `<p>a</p>`],
    [
      "a tag that the text cuts off goes",
      `<p>a</p><img src=x onerror=alert(1) `,
      `<p>a</p>`,
    ],
    [
      "a tag that the text cuts off in a value goes",
      `<p>a</p><a href="https://a.example/" title="`,
      `<p>a</p>`,
    ],
    ["a cut-off tag name goes", `<p>a</p><scr`, `<p>a</p>`],
    [
      "an open script takes the rest",
      `<p>a</p><script>alert(1)<p>b</p>`,
      `<p>a</p>`,
    ],
    [
      "stray end tags do not close the page around the post",
      `<p>a</p></div></main></body></html><p>b</p>`,
      `<p>a</p><p>b</p>`,
    ],
    [
      "open elements are closed",
      `<blockquote><p>a <strong>b`,
      `<blockquote><p>a <strong>b</strong></p></blockquote>`,
    ],
    [
      "an end tag closes what is open inside its element",
      `<p><strong>a <em>b</strong> c</p>`,
      `<p><strong>a <em>b</em></strong> c</p>`,
    ],
    [
      "text stays text",
      `<p>1 < 2, &lt;script&gt;, &amp;lt;, &quot;, ]]></p>`,
      `<p>1 &lt; 2, &lt;script&gt;, &amp;lt;, ", ]]&gt;</p>`,
    ],
    [
      "a quote in a value does not end it",
      `<img src="${PIC}" alt='x" onerror="alert(1)'>`,
      `<img src="${PIC}" alt="x&quot; onerror=&quot;alert(1)">`,
    ],
    [
      "a value that looks like the feed's own marks stays in its post",
      `<img src="${PIC}" alt="an </item> &amp; ]]> <title>"><p>b</p>`,
      `<img src="${PIC}" alt="an &lt;/item&gt; &amp; ]]&gt; &lt;title&gt;"><p>b</p>`,
    ],
    [
      "a picture with its size loads when it is near",
      `<figure><img src="${PIC}" alt="A" width="640" height="480"><figcaption>c</figcaption></figure>`,
      `<figure><img src="${PIC}" alt="A" width="640" height="480" loading="lazy"><figcaption>c</figcaption></figure>`,
    ],
    [
      "a paragraph keeps the id that links point to",
      `<p id="appendix-a"><strong>Appendix A</strong></p>`,
      `<p id="appendix-a"><strong>Appendix A</strong></p>`,
    ],
    [
      "code keeps its language and nothing else",
      `<pre><code class="language-tla">a\n  b</code></pre><code class="topbar">c</code>`,
      `<pre><code class="language-tla">a\n  b</code></pre><code>c</code>`,
    ],
    ...[
      ["a language the site does not know", `permit(principal);`, "cedar"],
      ["an element in it", `return <strong>1</strong>;`, "typescript"],
      ["an entity the site does not read", `return "a&hellip;";`, "typescript"],
    ].map(([what, code, language]): [string, string, string] => [
      `a code block with ${what} stays plain`,
      `<pre><code class="language-${language}">${code}</code></pre>`,
      `<pre><code class="language-${language}">${code}</code></pre>`,
    ]),
    [
      "code with no language, and code in a sentence, stay plain",
      `<pre><code>return 1;</code></pre><p>a <code class="language-typescript">return 1;</code></p>`,
      `<pre><code>return 1;</code></pre><p>a <code class="language-typescript">return 1;</code></p>`,
    ],
    [
      "a table and a numbered list keep their shape",
      `<table><thead><tr><th colspan="2" align="right">h</th></tr></thead><tbody><tr><td rowspan="2">a</td><td>b</td></tr></tbody></table><ol start="3"><li>c</li></ol>`,
      `<table><thead><tr><th colspan="2" align="right">h</th></tr></thead><tbody><tr><td rowspan="2">a</td><td>b</td></tr></tbody></table><ol start="3"><li>c</li></ol>`,
    ],
  ];

  it.each(CASES)("%s", async (_, html, expected) => {
    const { page, text, body } = await render(html);
    expect(tree(body)).toEqual(fragment(expected));
    expect(repairs(rawBody(text))).toEqual([]);
    // The page around the post is whole.
    expect(page.querySelectorAll("main")).toHaveLength(1);
    expect(page.querySelector("body > footer.site-footer")).not.toBeNull();
    expect(text.slice(text.indexOf("</main>"))).toBe(
      TEMPLATE.slice(TEMPLATE.indexOf("</main>")),
    );
  });

  it.each([
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "javascript&colon;alert(1)",
    "java&#10;script:alert(1)",
    "java\nscript:alert(1)",
    "&#x6A;avascript:alert(1)",
    " javascript:alert(1)",
    "vbscript:x",
    "data:text/html,<script>alert(1)</script>",
    "//evil.example/",
    "/about",
  ])("a link to %j keeps its text and loses its address", async (href) => {
    const { body, text } = await render(
      `<p>go <a href="${href}">there</a></p>`,
    );
    expect(tree(body)).toEqual(fragment(`<p>go <a>there</a></p>`));
    expect(repairs(rawBody(text))).toEqual([]);
  });

  it.each([
    "https://evil.example/a.png",
    "http://nilmamano.com/a.png",
    "https://nilmamano.com.evil.example/a.png",
    "https://nilmamano.com@evil.example/a.png",
    "https://evil.example/https://nilmamano.com/a.png",
    "data:image/png;base64,AAAA",
    "/blog/a.png",
  ])("a picture at %j is not loaded", async (src) => {
    const { body } = await render(`<p>a</p><img src="${src}" alt="A"><p>b</p>`);
    expect(body.querySelectorAll("img[src]")).toHaveLength(0);
    expect(body.querySelectorAll("p")).toHaveLength(2);
  });

  // [language, the code, the text of some of its parts by their kind]
  const COLOURED: [string, string, Record<string, string>][] = [
    [
      "tla",
      `---- MODULE Read ----
EXTENDS Naturals
(* A (* nested *) note. *)
Init == /\\ x = <<1, "a & b">> \\* the start
Next == \\E t \\in Tokens : x' = [x EXCEPT ![t] = TRUE] \\/ x < 2`,
      {
        keyword: "EXTENDS",
        comment: "(* A (* nested *) note. *)",
        string: `"a & b"`,
        number: "1",
      },
    ],
    [
      "typescript",
      `// <b>no</b> &lt;
const page = "</code></pre><script>alert(1)</script>";`,
      {
        keyword: "const",
        comment: "// <b>no</b> &lt;",
        string: `"</code></pre><script>alert(1)</script>"`,
      },
    ],
    ["bash", `# a note\ncd "$HOME" && ls`, { comment: "# a note" }],
  ];

  it.each(COLOURED)(
    "a block of %s gets colours and keeps its text",
    async (language, code, parts) => {
      // remark writes "<" and "&" as numbers.
      const raw = code.replaceAll("&", "&#x26;").replaceAll("<", "&#x3C;");
      const { body, text } = await render(
        `<pre><code class="language-${language}">${raw}</code></pre>`,
      );
      expect(repairs(rawBody(text))).toEqual([]);
      expect(body.children).toHaveLength(1);
      const block = body.querySelector("pre > code")!;
      expect(block.getAttribute("class")).toBe(`language-${language}`);
      expect(block.textContent).toBe(code);
      for (const [kind, part] of Object.entries(parts))
        expect(
          [...block.querySelectorAll(`.hljs-${kind}`)].map(
            (span) => span.textContent,
          ),
        ).toContain(part);
      for (const element of block.querySelectorAll("*")) {
        expect(element.tagName).toBe("SPAN");
        expect(element.getAttributeNames()).toEqual(["class"]);
      }
    },
  );

  // An iPhone draws the character as an emoji.
  it.each([
    ["alone", ""],
    ["a text mark", "\u{fe0e}"],
    ["an emoji mark", "\u{fe0f}"],
  ])(
    "the arrow back from a footnote (%s) is a drawing, and the same character in the text stays",
    async (_, mark) => {
      const back = (n: string, after: string) =>
        `<a href="${SOURCE}/blog/alpha#user-content-fnref-one${n}" data-footnote-backref="" aria-label="Back to reference 1${n}" class="data-footnote-backref">\u21a9${mark}${after}</a>`;
      const { body } = await render(
        `<p>Press \u21a9${mark} <a href="https://a.example/">\u21a9${mark}</a></p><p id="note">${back("", "")} ${back("-2", "<sup>2</sup>")}</p>`,
      );
      expect(body.querySelector("p")!.textContent).toBe(
        `Press \u21a9${mark} \u21a9${mark}`,
      );
      const links = [...body.querySelectorAll("#note a")];
      expect(links.map((a) => a.textContent)).toEqual(["", "2"]);
      expect(links.map((a) => a.getAttribute("aria-label"))).toEqual([
        "Back to reference 1",
        "Back to reference 1-2",
      ]);
      const drawings = body.querySelectorAll("svg");
      expect(drawings).toHaveLength(2);
      for (const [i, svg] of [...drawings].entries()) {
        expect(svg.closest("a")).toBe(links[i]);
        expect(svg.getAttribute("aria-hidden")).toBe("true");
      }
    },
  );

  // The feed names each in-page anchor by the post's full address.
  const FOOTNOTES = `<h2 id="the-gap">The gap</h2>
<p>A claim.<sup><a href="${SOURCE}/blog/alpha#user-content-fn-one" id="user-content-fnref-one" data-footnote-ref aria-describedby="footnote-label">1</a></sup> See <a href="${SOURCE}/blog/alpha#the-gap">above</a>.</p>
<section data-footnotes class="footnotes"><h2 class="sr-only" id="footnote-label">Footnotes</h2>
<ol><li id="user-content-fn-one"><p>A note. <a href="${SOURCE}/blog/alpha#user-content-fnref-one" data-footnote-backref aria-label="Back to reference 1" class="data-footnote-backref">↩</a></p></li></ol></section>`;

  it("footnotes and heading links lead to their place on the same page", async () => {
    const { page, body } = await render(FOOTNOTES);
    const links = [...body.querySelectorAll("a")];
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "#user-content-fn-one",
      "#the-gap",
      "#user-content-fnref-one",
    ]);
    for (const a of links)
      expect(
        body.querySelectorAll(`[id="${a.getAttribute("href")!.slice(1)}"]`),
      ).toHaveLength(1);
    // What a screen reader says for the two footnote links.
    const label = links[0].getAttribute("aria-describedby");
    expect(page.getElementById(label!)?.textContent).toBe("Footnotes");
    expect(links[2].getAttribute("aria-label")).toBe("Back to reference 1");
  });
});

describe("links between posts, and the blog's own feed and sitemap", () => {
  // [in the feed, on the page of alpha, in /blog/rss.xml]
  const LINKS = [
    [`${SOURCE}/blog/beta-2`, "/blog/beta-2", `${ORIGIN}/blog/beta-2`],
    [
      `${SOURCE}/blog/beta-2#part`,
      "/blog/beta-2#part",
      `${ORIGIN}/blog/beta-2#part`,
    ],
    [`${SOURCE}/blog/alpha#top`, "#top", `${ORIGIN}/blog/alpha#top`],
    [`${SOURCE}/blog/alpha`, "/blog/alpha", `${ORIGIN}/blog/alpha`],
    // Not on isomux.com: a post of another category, and one the feed lacks.
    ...[
      `${SOURCE}/blog/knights-tour`,
      `${SOURCE}/blog/beta`,
      `${SOURCE}/posts/alpha`,
      `${SOURCE}/`,
      "https://evil.example/blog/beta-2",
      "https://nilmamano.com.evil.example/blog/beta-2",
      "http://a.example/?a=1&amp;b=2",
      "mailto:llc@isomux.com",
    ].map((href) => [href, href, href]),
  ];
  const HTML = LINKS.map(([href]) => `<a href="${href}">x</a>`).join("");
  const plain = (href: string) => href.replaceAll("&amp;", "&");

  it("stay on isomux.com for a post that it has, and only then", async () => {
    const site = await siteWith([{ ...ALPHA, html: HTML }, BETA, OTHER]);
    const page = await pageOf(await site.get("/blog/alpha"));
    expect(
      [...page.querySelectorAll("div.post a")].map((a) =>
        a.getAttribute("href"),
      ),
    ).toEqual(LINKS.map(([, onPage]) => plain(onPage)));
  });

  // The parts of the blog's feed, read as an XML reader does.
  const readText = (raw: string) =>
    raw.startsWith("<![CDATA[")
      ? raw
          .split(/(?<=\]\]>)(?=<!\[CDATA\[)/)
          .map((part) => {
            // A section ends at its first "]]>".
            expect(part.indexOf("]]>")).toBe(part.length - "]]>".length);
            return part.slice("<![CDATA[".length, -"]]>".length);
          })
          .join("")
      : raw
          .replaceAll("&lt;", "<")
          .replaceAll("&gt;", ">")
          .replaceAll("&quot;", '"')
          .replaceAll("&apos;", "'")
          .replaceAll("&#39;", "'")
          .replaceAll("&amp;", "&");
  const field = (item: string, name: string) => {
    const found = new RegExp(`<${name}(?: [^>]*)?>([\\s\\S]*?)</${name}>`).exec(
      item,
    );
    expect(found, name).not.toBeNull();
    return readText(found![1].trim());
  };

  it("the feed holds each whole post, cleaned, with addresses that work in a reader", async () => {
    const title = `"A" & <b>`;
    const html = `${HTML}<script>alert(1)</script><img src="${PIC}" alt="a ]]> b">`;
    const excerpt = "An <i>excerpt</i> & ]]> in it";
    const site = await siteWith([
      { ...ALPHA, title, excerpt, html },
      OTHER,
      BETA,
    ]);
    const feed = await (await site.get("/blog/rss.xml")).text();
    const items = feed.split("<item>").slice(1);
    expect(items.map((item) => field(item, "link"))).toEqual([
      `${ORIGIN}/blog/beta-2`,
      `${ORIGIN}/blog/alpha`,
    ]);
    expect(items.map((item) => field(item, "guid"))).toEqual([
      `${ORIGIN}/blog/beta-2`,
      `${ORIGIN}/blog/alpha`,
    ]);
    expect(field(items[1], "title")).toBe(title);
    expect(field(items[1], "description")).toBe(excerpt);
    expect(new Date(field(items[1], "pubDate")).toISOString()).toBe(
      "2026-09-30T00:00:00.000Z",
    );

    const links = LINKS.map(([, , inFeed]) => `<a href="${inFeed}">x</a>`);
    expect(fragment(field(items[1], "content:encoded"))).toEqual(
      fragment(`${links.join("")}<img src="${PIC}" alt="a ]]&gt; b">`),
    );
  });

  it("the feed has the characters and the plain code of a post: a reader has none of the site's styles", async () => {
    const html = `<pre><code class="language-typescript">return 1;</code></pre><p><a href="https://a.example/" data-footnote-backref="" aria-label="Back">\u21a9</a></p>`;
    const site = await siteWith([{ ...ALPHA, html }]);
    const feed = await (await site.get("/blog/rss.xml")).text();
    expect(fragment(field(feed, "content:encoded"))).toEqual(
      fragment(html.replace(' data-footnote-backref=""', "")),
    );
  });

  it("the sitemap, which robots.txt names, lists the posts", async () => {
    const site = await siteWith(POSTS);
    const robots = await (await site.get("/robots.txt")).text();
    expect(robots).toMatch(
      /^Sitemap: https:\/\/isomux\.com\/blog\/sitemap\.xml$/m,
    );
    const sitemap = await (await site.get("/blog/sitemap.xml")).text();
    expect(
      [...sitemap.matchAll(/<loc>([^<]*)<\/loc>/g)].map(([, loc]) => loc),
    ).toEqual([`${ORIGIN}/blog/beta-2`, `${ORIGIN}/blog/alpha`]);
  });
});
