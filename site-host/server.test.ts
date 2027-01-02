// The self-hosted isomux.com must answer as Vercel answered before the move,
// except where this file says it differs on purpose. site-host/parity.json
// holds the live Vercel responses recorded on 2026-10-25. It is a frozen
// record: the script that recorded it was deleted with the Vercel project, so
// its "source" names a file that is gone. The replay sends each request to
// createSiteHandler over a copy of site/ with the docs built into it, and
// compares status, Location, the header set and the body.
//
// On purpose, the site host differs from what Vercel answered in:
// - Cache-Control: the policy of cachePolicy() below, so that Cloudflare can
//   cache pages and files and can never cache markdown, a 406 or the chat.
// - The CSP: Vercel Web Analytics is gone, so va.vercel-scripts.com is too.
// - Headers the Vercel platform added (IGNORED below).
// - The rows in DIVERGES, each with its reason.

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import {
  assetVersion,
  createSiteHandler,
  serveSite,
  type SiteHandler,
} from "./server.ts";
import { cspAllows, resourceLoads } from "./csp-loads.ts";
import { versionAssets } from "./version-assets.ts";

const REPO = resolve(import.meta.dir, "..");
const PARITY = JSON.parse(
  readFileSync(join(REPO, "site-host/parity.json"), "utf8"),
) as { cases: Row[] };
const ROUTES_JSON = JSON.parse(
  readFileSync(join(REPO, "site-routes.json"), "utf8"),
);

type Row = {
  name: string;
  method: string;
  url: string;
  requestHeaders: Record<string, string>;
  status: number;
  headers: Record<string, string>;
  bodyBytes: number;
  bodySha256: string;
};

// Pages and redirects: the edge keeps them a day (a deploy purges it); the
// browser shows its copy and fetches the new one behind it.
const PAGE = "public, max-age=0, s-maxage=86400, stale-while-revalidate=604800";
// The pages of the demo: a browser never shows its old copy, because an old
// page names chunks that a deploy removed.
const DEMO_PAGE = "public, max-age=0, s-maxage=86400";
// Every other file of site/, asked for without its version.
const FILE = "public, max-age=3600, s-maxage=86400";
// A file asked for with ?v=<its version>.
const IMMUTABLE = "public, max-age=31536000, immutable";
const ANALYTICS_CSP = " https://va.vercel-scripts.com";
// site-routes.json changed after the recording: the main rule (not /demo, which
// alone frames nilmamano.com) admits Cloudflare Turnstile for the contact
// forms, and the player that site/youtube.js opens on a press.
const TURNSTILE = " https://challenges.cloudflare.com";
const YOUTUBE = " https://www.youtube-nocookie.com";
// Both rules admit the images gtag.js loads from Google Tag Manager.
const TAG_MANAGER_IMAGES = " https://www.googletagmanager.com";
function cspSinceRecording(value: string): string {
  const csp = value
    .replace(ANALYTICS_CSP, "")
    .replace(/(img-src [^;]*)/, `$1${TAG_MANAGER_IMAGES}`);
  if (!csp.includes("frame-ancestors 'self';")) return csp;
  return csp
    .replace("frame-src 'self';", `frame-src 'self'${TURNSTILE}${YOUTUBE};`)
    .replace(/(script-src [^;]*)/, `$1${TURNSTILE}`);
}
// Vercel platform headers the site host does not send.
const IGNORED = new Set([
  "server",
  "access-control-allow-origin",
  "content-disposition",
  "content-encoding",
  "transfer-encoding",
  "connection",
  "refresh",
]);
// Headers the site host may add that the recording does not hold.
const OURS_EXTRA = new Set(["etag", "content-length", "date", "last-modified"]);

const NOT_FOUND_HTML = PARITY.cases.find((r) => r.name === "not found page")!;

/**
 * Rows where the site host answers differently on purpose. `headers: false`
 * skips the header-set comparison (the response is of another kind).
 */
const DIVERGES: Record<
  string,
  {
    why: string;
    status: number;
    contentType?: string;
    cacheControl?: string;
    location?: string;
    bodySha256?: string;
    body?: (text: string) => void;
    headers: boolean;
  }
> = {
  "redirect self-hosted trailing slash": {
    why: "no route matches; Vercel sends its platform 404, the site host its own 404",
    status: 404,
    headers: true,
  },
  "api chat ts source": {
    why: "Vercel redirects a function's source name to the function; the site host serves the API 404",
    status: 404,
    contentType: "application/json; charset=utf-8",
    cacheControl: "public, max-age=60",
    body: (text) => {
      expect(JSON.parse(text).error.code).toBe("not_found");
      expect(text).not.toContain("export default");
    },
    headers: false,
  },
  traversal: {
    why: "Vercel's platform 400; the site host serves the not-found page",
    status: 404,
    contentType: "text/html; charset=utf-8",
    cacheControl: "public, max-age=60",
    bodySha256: NOT_FOUND_HTML.bodySha256,
    headers: false,
  },
  "null byte": {
    why: "Vercel's platform 400; the site host serves the not-found page",
    status: 404,
    contentType: "text/html; charset=utf-8",
    cacheControl: "public, max-age=60",
    bodySha256: NOT_FOUND_HTML.bodySha256,
    headers: false,
  },
  "bad percent": {
    why: "Vercel's platform 400; the site host serves the not-found page",
    status: 404,
    contentType: "text/html; charset=utf-8",
    cacheControl: "public, max-age=60",
    bodySha256: NOT_FOUND_HTML.bodySha256,
    headers: false,
  },
  "www apex": {
    why: "the site host redirects www/ to the apex; Vercel served the home page there (path-to-regexp does not match / with /:path*)",
    status: 308,
    location: "https://isomux.com/",
    cacheControl: PAGE,
    headers: false,
  },
  "vercel insights": {
    why: "Vercel Web Analytics is removed; the path is a Vercel platform path",
    status: 404,
    contentType: "text/html; charset=utf-8",
    cacheControl: "public, max-age=60",
    bodySha256: NOT_FOUND_HTML.bodySha256,
    headers: false,
  },
};

// The file under site/ each 200 row serves.
const FILES: Record<string, string> = {
  home: "index.html",
  "home HEAD": "index.html",
  "home markdown": "_agent/index.md",
  "home markdown HEAD": "_agent/index.md",
  "home markdown q-lower": "index.html",
  "home browser accept": "index.html",
  "clean page": "about.html",
  "clean page trailing slash": "about.html",
  "clean page HEAD": "about.html",
  "clean page markdown (no middleware)": "about.html",
  "clean page 406 (no middleware)": "about.html",
  "double slash": "about.html",
  encoded: "about.html",
  docs: "docs/index.html",
  "docs slash": "docs/index.html",
  "docs markdown": "_agent/docs/index.md",
  "docs slash markdown": "_agent/docs/index.md",
  "doc page": "docs/hosting/index.html",
  "doc page slash": "docs/hosting/index.html",
  "doc page markdown": "_agent/docs/hosting/index.md",
  "agent md file": "_agent/docs/hosting/index.md",
  "agent index md": "_agent/index.md",
  "security.txt rewrite": "security.txt",
  "security.txt": "security.txt",
  "api-catalog rewrite": "api-catalog.json",
  "api-catalog file": "api-catalog.json",
  demo: "demo/index.html",
  "demo slash": "demo/index.html",
  "demo app": "demo/app.html",
  robots: "robots.txt",
  llms: "llms.txt",
  openapi: "openapi.json",
  sitemap: "sitemap.xml",
  css: "footer.css",
  js: "chatbot.js",
  svg: "favicon.svg",
  ico: "favicon.ico",
  png: "favicon.png",
  jpeg: "add-to-home-screen.jpeg",
  mp4: "office-trimmed.mp4",
  gif: "office.gif",
  "indexnow key": "fbffa404de590d880791f3058b42c157.txt",
  "locale page": "es/index.html",
  "locale page no slash": "es/index.html",
  "locale hosted": "zh/hosted.html",
  "hosted-terms": "hosted-terms.html",
  "hosted-privacy": "hosted-privacy.html",
};

/** The Cache-Control the site host sends for a recorded row. */
function cachePolicy(row: Row): string {
  const type = row.headers["content-type"] ?? "";
  const path = new URL(row.url).pathname;
  if (path === "/api/chat") return "no-store";
  if (type.startsWith("text/markdown")) return "no-store";
  if (row.status === 405 || row.status === 406) return "no-store";
  // api/not-found keeps its own value.
  if (row.headers["cache-control"] === "public, max-age=60")
    return "public, max-age=60";
  if (row.status === 200 && FILES[row.name]?.startsWith("demo/"))
    return DEMO_PAGE;
  if (row.status === 200) return type.startsWith("text/html") ? PAGE : FILE;
  if (row.status >= 300 && row.status < 400) return PAGE;
  throw new Error(`no cache policy for row ${row.name}`);
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

// --- Fixture: the repository with a private copy of site/, docs built ---

let root = "";
let served = "";
let handlerPromise: Promise<SiteHandler> | undefined;
const realFetch = globalThis.fetch;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "site-host-"));
  // Every top-level entry but site/ is the repository's own, so build-docs
  // reads what it reads in CI and writes only into the copy.
  for (const entry of readdirSync(REPO)) {
    if (entry === "site" || entry === ".git") continue;
    symlinkSync(join(REPO, entry), join(root, entry));
  }
  // Not what build-docs writes: the build below writes it again, and the docs
  // tests can remove it while the copy walks it.
  const buildOutput = ["docs", "_agent/docs", "hosted-welcome.html"].map(
    (path) => join(REPO, "site", path),
  );
  cpSync(join(REPO, "site"), join(root, "site"), {
    recursive: true,
    filter: (source) => !buildOutput.includes(source),
  });
  const build = Bun.spawnSync({
    cmd: [process.execPath, join(REPO, "scripts/build-docs.ts")],
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (build.exitCode !== 0) throw new Error(build.stderr.toString());
  // build:demo bundles the UI; routing needs only the two pages it copies.
  mkdirSync(join(root, "site/demo"), { recursive: true });
  copyFileSync(join(REPO, "ui/demo.html"), join(root, "site/demo/index.html"));
  copyFileSync(
    join(REPO, "ui/demo-app.html"),
    join(root, "site/demo/app.html"),
  );
  served = join(root, ROUTES_JSON.outputDirectory);
  // As the image workflow does after the build.
  await versionAssets(served);
});

afterAll(() => {
  globalThis.fetch = realFetch;
  if (root) rmSync(root, { recursive: true, force: true });
});

function site(): Promise<SiteHandler> {
  return (handlerPromise ??= createSiteHandler({
    root,
    routes: ROUTES_JSON,
  }));
}

describe("parity with isomux.com on Vercel", () => {
  const rows = PARITY.cases.map((row, i) => [row.name, row, i] as const);

  it("covers every recorded 200 with a file, and every divergence with a row", () => {
    const names = new Set(PARITY.cases.map((r) => r.name));
    for (const name of [...Object.keys(FILES), ...Object.keys(DIVERGES)])
      expect(names.has(name) ? name : `missing row: ${name}`).toBe(name);
    for (const row of PARITY.cases)
      if (row.status === 200 && !DIVERGES[row.name])
        expect(FILES[row.name] ? row.name : `no file: ${row.name}`).toBe(
          row.name,
        );
  });

  it.each(rows)("%s", async (_name, row, i) => {
    const handle = await site();
    const res = await handle(
      new Request(row.url, {
        method: row.method,
        // One fresh address per row, so the chat rows start with a full quota.
        headers: { ...row.requestHeaders, "x-forwarded-for": `192.0.2.${i}` },
      }),
    );
    const body = new Uint8Array(await res.arrayBuffer());
    const diverges = DIVERGES[row.name];
    const status = diverges?.status ?? row.status;
    expect(res.status).toBe(status);

    const cache = res.headers.get("cache-control");
    if (diverges) {
      expect(cache).not.toBeNull();
      if (diverges.cacheControl) expect(cache).toBe(diverges.cacheControl);
      if (diverges.contentType)
        expect(res.headers.get("content-type")).toBe(diverges.contentType);
      if (diverges.bodySha256) expect(sha256(body)).toBe(diverges.bodySha256);
      if (diverges.location)
        expect(res.headers.get("location")).toBe(diverges.location);
      diverges.body?.(new TextDecoder().decode(body));
    } else {
      expect(cache).toBe(cachePolicy(row));
    }

    if (!diverges || diverges.headers) {
      const redirect = status >= 300 && status < 400;
      const expected: Record<string, string> = {};
      for (const [name, value] of Object.entries(row.headers)) {
        if (IGNORED.has(name) || name === "cache-control") continue;
        if (redirect && name === "content-type") continue;
        if (diverges && name === "content-type") continue;
        expected[name] =
          name === "content-security-policy" ? cspSinceRecording(value) : value;
      }
      const actual: Record<string, string> = {};
      for (const [name, value] of res.headers) {
        if (OURS_EXTRA.has(name) || name === "cache-control") continue;
        if (diverges && name === "content-type") continue;
        if (redirect && name === "content-type") continue;
        actual[name] = value;
      }
      expect(actual).toEqual(expected);
    }

    if (diverges) return;
    if (row.bodyBytes === 0) {
      expect(body.length).toBe(0);
    } else if (row.status === 200) {
      const file = readFileSync(join(served, FILES[row.name]));
      expect(sha256(body)).toBe(sha256(file));
    } else if (row.status < 300 || row.status >= 400) {
      // Bodies the code writes (not-found, 406, chat errors) match Vercel's.
      expect(sha256(body)).toBe(row.bodySha256);
    }
  });
});

describe("every page loads only what its CSP allows", () => {
  const ORIGIN = "https://isomux.com";

  // The clean URL of a served page: about.html -> /about, es/index.html -> /es.
  function pageUrl(file: string): string {
    const path = `/${file}`.replace(/\.html$/, "").replace(/\/index$/, "");
    return path === "" ? "/" : path;
  }

  it("holds each load of each page, and of the scripts and styles it includes, to the page's CSP", async () => {
    const handle = await site();
    const get = (url: string) => handle(new Request(url));
    const pages = (readdirSync(served, { recursive: true }) as string[])
      .filter((file) => file.endsWith(".html"))
      .map(pageUrl)
      .sort();
    // The same-origin scripts and styles, read once each.
    const included = new Map<string, Promise<string | null>>();
    const read = (url: string) => {
      let text = included.get(url);
      if (!text) {
        text = get(url).then((res) => (res.ok ? res.text() : null));
        included.set(url, text);
      }
      return text;
    };

    const violations: string[] = [];
    const seen = new Set<string>();
    for (const page of pages) {
      const res = await get(ORIGIN + page);
      expect(`${page} ${res.status}`).toBe(`${page} 200`);
      const csp = res.headers.get("content-security-policy");
      expect(csp ? page : `${page}: no CSP`).toBe(page);
      const files: [string, "html" | "css" | "js", string][] = [
        [ORIGIN + page, "html", await res.text()],
      ];
      for (let i = 0; i < files.length; i++) {
        const [file, kind, text] = files[i];
        for (const load of await resourceLoads(kind, text)) {
          const url = new URL(load.url, file);
          seen.add(`${load.directive} ${url.host}`);
          if (
            load.directive === "unknown" ||
            !cspAllows(csp!, load.directive, url.href, ORIGIN)
          )
            violations.push(`${page}: ${file} ${load.directive} ${load.url}`);
          // site/demo's UI bundle and its assets are build:demo output,
          // which this copy does not build.
          const sub =
            load.directive === "script-src"
              ? "js"
              : load.directive === "style-src"
                ? "css"
                : null;
          if (
            !sub ||
            kind !== "html" ||
            url.origin !== ORIGIN ||
            url.pathname.startsWith("/demo/")
          )
            continue;
          const body = await read(url.href);
          if (body !== null) files.push([url.href, sub, body]);
        }
      }
    }

    expect(violations).toStrictEqual([]);
    // The walk reached the pages Google flagged and the outside hosts the
    // site loads today, so a walk or a parser that finds nothing fails here.
    for (const page of ["/", "/demo", "/demo/app", "/docs/how-it-works", "/es"])
      expect(pages).toContain(page);
    for (const load of [
      "style-src fonts.googleapis.com",
      "script-src challenges.cloudflare.com",
      "script-src www.googletagmanager.com",
      "connect-src api.github.com",
    ])
      expect([...seen]).toContain(load);
  });
});

describe("site-routes.json strict parse", () => {
  type Config = {
    [key: string]: unknown;
    redirects: Record<string, unknown>[];
  };
  const refusals: [string, (config: Config) => void][] = [
    ["an unknown top-level key", (c) => (c.trailingSlash = false)],
    ["another unknown top-level key", (c) => (c.functions = {})],
    [
      "a has type other than host",
      (c) =>
        (c.redirects[0].has = [{ type: "header", key: "x-a", value: "1" }]),
    ],
    [
      "an unknown rule key",
      (c) => (c.redirects[0].missing = [{ type: "host", value: "a.b" }]),
    ],
    ["a redirect status code", (c) => (c.redirects[0].statusCode = 301)],
  ];
  // The key the refusal must name, per case.
  const named = [
    "trailingSlash",
    "functions",
    "header",
    "missing",
    "statusCode",
  ];

  it("accepts the site-routes.json in the repository", async () => {
    expect(typeof (await site())).toBe("function");
  });

  it.each(refusals.map(([label, edit], i) => [label, edit, named[i]] as const))(
    "refuses %s at boot, naming it",
    async (_label, edit, key) => {
      const config = structuredClone(ROUTES_JSON) as Config;
      edit(config);
      const refusal = await createSiteHandler({
        root,
        routes: config,
      }).then(
        () => null,
        (error: unknown) => error,
      );
      expect(refusal).toBeInstanceOf(Error);
      expect((refusal as Error).message).toContain(key);
    },
  );
});

describe("files outside the served directory", () => {
  const paths = [
    "/..%2fpackage.json",
    "/%2e%2e%2fpackage.json",
    "/..%5cpackage.json",
    "/docs/..%2f..%2fpackage.json",
    "/api/..%2fmiddleware.ts",
    "/..%2fapi%2fchat.ts",
    "/%2e%2e/site-routes.json",
    "/package.json%00.html",
  ];

  it.each(paths)("%s serves the not-found page", async (path) => {
    // The files exist beside site/, so a traversal would find them.
    for (const file of ["package.json", "middleware.ts", "site-routes.json"])
      expect(existsSync(join(root, file))).toBe(true);
    const res = await (await site())(new Request(`https://isomux.com${path}`));
    const body = new Uint8Array(await res.arrayBuffer());
    expect(res.status).toBe(404);
    for (const file of ["package.json", "middleware.ts", "site-routes.json"])
      expect(sha256(body)).not.toBe(sha256(readFileSync(join(root, file))));
    expect(new TextDecoder().decode(body)).not.toContain("export default");
  });
});

describe("redirects stay on isomux.com", () => {
  // A path that starts with two slashes is a protocol-relative URL when it
  // comes back in Location: //evil.example/x sends the visitor to evil.example.
  const paths = [
    "//evil.example/x.html",
    "/\\evil.example/x.html",
    "//evil.example/index",
    "///evil.example/a.html",
    "//about.html",
    "//docs/index.html",
  ];

  it.each(paths)("%s", async (path) => {
    const handle = await site();
    // The cleanUrls redirect is live: a plain .html path redirects on site.
    const plain = await handle(new Request("https://isomux.com/about.html"));
    expect(plain.status).toBe(308);
    expect(plain.headers.get("location")).toBe("/about");

    const res = await handle(new Request(`https://isomux.com${path}`));
    await res.arrayBuffer();
    const location = res.headers.get("location");
    if (location !== null)
      expect(new URL(location, "https://isomux.com/").host).toBe("isomux.com");
  });
});

describe("www root redirect", () => {
  it("keeps the query", async () => {
    const res = await (
      await site()
    )(new Request("https://www.isomux.com/?x=1&y=2"));
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe("https://isomux.com/?x=1&y=2");
  });

  it("answers HEAD with the redirect and no body", async () => {
    const res = await (
      await site()
    )(new Request("https://www.isomux.com/", { method: "HEAD" }));
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe("https://isomux.com/");
    expect((await res.arrayBuffer()).byteLength).toBe(0);
  });
});

describe("cleanUrls redirects", () => {
  // Vercel builds them from the files of the output directory.
  it("redirects only a .html path whose file exists", async () => {
    const handle = await site();
    const named = await handle(new Request("https://isomux.com/about.html"));
    expect(named.status).toBe(308);
    expect(existsSync(join(served, "no-such-page.html"))).toBe(false);
    const missing = await handle(
      new Request("https://isomux.com/no-such-page.html"),
    );
    expect(missing.status).toBe(404);
    expect(missing.headers.get("location")).toBeNull();
  });
});

describe("byte ranges", () => {
  const VIDEO = "/office-trimmed.mp4";
  const get = async (range: string) =>
    (await site())(
      new Request(`https://isomux.com${VIDEO}`, { headers: { range } }),
    );
  const whole = () => readFileSync(join(served, VIDEO));

  it("serves one range with 206 and its Content-Range, never cached", async () => {
    const res = await get("bytes=10-19");
    const body = new Uint8Array(await res.arrayBuffer());
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe(
      `bytes 10-19/${whole().length}`,
    );
    expect(res.headers.get("content-length")).toBe("10");
    expect(sha256(body)).toBe(sha256(whole().subarray(10, 20)));
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("accept-ranges")).toBe("bytes");
  });

  it("serves a suffix range: the last bytes", async () => {
    const size = whole().length;
    const res = await get("bytes=-10");
    const body = new Uint8Array(await res.arrayBuffer());
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe(
      `bytes ${size - 10}-${size - 1}/${size}`,
    );
    expect(sha256(body)).toBe(sha256(whole().subarray(size - 10)));
  });

  it("answers 416 with the size to a range past the end", async () => {
    const size = whole().length;
    const res = await get(`bytes=${size}-`);
    expect(res.status).toBe(416);
    expect(res.headers.get("content-range")).toBe(`bytes */${size}`);
    expect((await res.arrayBuffer()).byteLength).toBe(0);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  // RFC 9110 14.2: a server may ignore Range; an invalid one (last before
  // first) or several ranges get the whole file.
  it.each(["bytes=0-1,5-6", "bytes=20-10", "items=0-1"])(
    "sends the whole file for %s",
    async (range) => {
      const res = await get(range);
      const body = new Uint8Array(await res.arrayBuffer());
      expect(res.status).toBe(200);
      expect(res.headers.get("content-range")).toBeNull();
      expect(sha256(body)).toBe(sha256(whole()));
      expect(res.headers.get("cache-control")).toBe(FILE);
    },
  );
});

describe("conditional requests", () => {
  it("answers 304 with no body to a matching If-None-Match", async () => {
    const handle = await site();
    const first = await handle(new Request("https://isomux.com/about"));
    await first.arrayBuffer();
    const etag = first.headers.get("etag");
    expect(etag).not.toBeNull();
    const again = await handle(
      new Request("https://isomux.com/about", {
        headers: { "if-none-match": etag! },
      }),
    );
    expect(again.status).toBe(304);
    expect((await again.arrayBuffer()).byteLength).toBe(0);
    expect(again.headers.get("etag")).toBe(etag);
    expect(again.headers.get("cache-control")).toBe(PAGE);
    const other = await handle(
      new Request("https://isomux.com/about", {
        headers: { "if-none-match": '"not-this-one"' },
      }),
    );
    expect(other.status).toBe(200);
  });
});

describe("versioned scripts and styles", () => {
  const version = (path: string) =>
    assetVersion(readFileSync(join(served, path)));
  const get = async (path: string, init: RequestInit = {}) =>
    (await site())(new Request(`https://isomux.com${path}`, init));

  it("every page links each script and style of site/ with its version, which is served as immutable", async () => {
    const pages = readdirSync(served, { recursive: true, encoding: "utf8" })
      .filter((path) => path.endsWith(".html"))
      .map((path) => join(served, path));
    const urls = new Set<string>();
    for (const page of pages) {
      const html = readFileSync(page, "utf8");
      for (const [, url] of html.matchAll(
        /(?:src|href)="(\/(?!\/)[^"#?]+\.(?:js|css)(?:\?[^"#]*)?)"/g,
      )) {
        const [path, query] = url.split("?");
        // A reference with a query of its own stays as written.
        if (query !== undefined && !query.startsWith("v=")) continue;
        if (!existsSync(join(served, path))) continue;
        expect({ page: relative(served, page), url }).toEqual({
          page: relative(served, page),
          url: `${path}?v=${version(path)}`,
        });
        urls.add(url);
      }
    }
    // The site's own pages and the built docs pages.
    expect([...urls]).toContain(`/footer.css?v=${version("/footer.css")}`);
    expect([...urls]).toContain(
      `/docs/_styles.css?v=${version("/docs/_styles.css")}`,
    );
    for (const url of urls) {
      const res = await get(url);
      const body = new Uint8Array(await res.arrayBuffer());
      expect({ url, status: res.status }).toEqual({ url, status: 200 });
      expect(res.headers.get("cache-control")).toBe(IMMUTABLE);
      expect(sha256(body)).toBe(
        sha256(readFileSync(join(served, url.split("?")[0]))),
      );
    }
  });

  // Reads more forms than the rewrite does, in markup, styles and inline
  // scripts, so an address that a script puts together from parts
  // ("-dark.mp4") is found too. A link to a picture, an absolute address, and
  // the Markdown text that a docs page holds stay as written.
  it("every page names each picture and clip of site/ in full with its version, which is served as immutable", async () => {
    const NAME =
      /(\bhref=)?(?:["'`=,]|(?<!\])\()\s*([^"'`\s<>(),]*\.(?:webp|png|jpe?g|gif|svg|mp4))(\?[^"'`\s<>(),]*)?(?=["'`\s<>(),])/gi;
    const urls = new Set<string>();
    const wrong: string[] = [];
    const read = (file: string, inPage: boolean) => {
      const text = readFileSync(join(served, file), "utf8");
      for (const [, href, path, query = ""] of text.matchAll(NAME)) {
        if (href || /^https?:/.test(path)) continue;
        const own =
          inPage && path.startsWith("/") && existsSync(join(served, path));
        if (own && query === `?v=${version(path)}`) urls.add(path + query);
        else wrong.push(`${file}: ${path}${query}`);
      }
    };
    const files = readdirSync(served, { recursive: true, encoding: "utf8" });
    for (const file of files) {
      if (file.endsWith(".html")) read(file, true);
      // The rewrite reads pages only, so a script's own file names no picture.
      else if (/^[^/]+\.js$/.test(file)) read(file, false);
    }
    expect(wrong).toEqual([]);
    expect(urls.size).toBeGreaterThan(20);
    for (const url of urls) {
      const res = await get(url, { method: "HEAD" });
      expect({
        url,
        status: res.status,
        cache: res.headers.get("cache-control"),
      }).toEqual({ url, status: 200, cache: IMMUTABLE });
    }
  });

  // The chat's script draws what its style lays out, so a new one with an old
  // other one from a cache is a broken chat. The case above reads the form the
  // rewrite reads; this one reads every quoted or bare URL, in markup and in
  // inline scripts, so a form the rewrite skips cannot ship without a version.
  it("loads the chat's script and style together, each with its version, on every page that has the chat", () => {
    const both = ["/chatbot.css", "/chatbot.js"].map(
      (path) => `${path}?v=${version(path)}`,
    );
    const pages = readdirSync(served, { recursive: true, encoding: "utf8" })
      .filter((path) => path.endsWith(".html"))
      .map((path) => {
        const html = readFileSync(join(served, path), "utf8");
        const loads = html.match(
          /(?<=["'`=])[^"'`=\s<>]*chatbot\.(?:js|css)[^"'`\s<>]*/g,
        );
        const chat = /\bid\s*=\s*["']?chat-widget\b/.test(html);
        return { path, chat, loads: [...new Set(loads)].sort() };
      });
    const having = pages.filter(({ chat, loads }) => chat || loads.length > 0);
    expect(having).toEqual(
      having.map(({ path }) => ({ path, chat: true, loads: both })),
    );
    expect(pages.map(({ path }) => path)).toContain("demo/index.html");
    // The site's own pages and the built docs pages.
    for (const path of ["index.html", "docs/index.html"])
      expect(having.map((page) => page.path)).toContain(path);
  });

  it("finds the version in any position of the query", async () => {
    const v = version("/chatbot.js");
    for (const query of [`?v=${v}&x=1`, `?x=1&v=${v}`]) {
      const res = await get(`/chatbot.js${query}`);
      await res.arrayBuffer();
      expect(res.headers.get("cache-control")).toBe(IMMUTABLE);
    }
  });

  // A page the edge kept from before a deploy, or a made-up value: the file
  // served now is not the one the URL names, so it must not be kept a year.
  it("serves a file asked for with another version as a plain file", async () => {
    const v = version("/chatbot.js");
    const others = [
      "000000000000",
      version("/footer.css"),
      v.slice(0, 6),
      `${v}0`,
      "",
    ];
    expect(others).not.toContain(v);
    for (const other of others) {
      const res = await get(`/chatbot.js?v=${other}`);
      await res.arrayBuffer();
      expect({ other, cache: res.headers.get("cache-control") }).toEqual({
        other,
        cache: FILE,
      });
    }
  });

  it("never serves a page as immutable, even with its own version", async () => {
    const res = await get(`/about?v=${version("/about.html")}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toStartWith("text/html");
    await res.arrayBuffer();
    expect(res.headers.get("cache-control")).toBe(PAGE);
  });

  it("keeps the policy on a 304 and a HEAD", async () => {
    const v = version("/footer.css");
    const first = await get("/footer.css");
    await first.arrayBuffer();
    const etag = first.headers.get("etag")!;
    expect(etag).not.toBeNull();
    for (const [path, cache] of [
      [`/footer.css?v=${v}`, IMMUTABLE],
      ["/footer.css", FILE],
    ]) {
      const again = await get(path, { headers: { "if-none-match": etag } });
      expect(again.status).toBe(304);
      expect((await again.arrayBuffer()).byteLength).toBe(0);
      expect({ path, cache: again.headers.get("cache-control") }).toEqual({
        path,
        cache,
      });
      const head = await get(path, { method: "HEAD" });
      expect(head.status).toBe(200);
      expect((await head.arrayBuffer()).byteLength).toBe(0);
      expect({ path, cache: head.headers.get("cache-control") }).toEqual({
        path,
        cache,
      });
    }
  });

  it("never caches a byte range, even of a versioned file", async () => {
    const res = await get(`/chatbot.js?v=${version("/chatbot.js")}`, {
      headers: { range: "bytes=0-9" },
    });
    await res.arrayBuffer();
    expect(res.status).toBe(206);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});

// build:demo names each chunk by its content, and the chunks import each other
// by those names, so no ?v= can reach them.
describe("the demo's chunks", () => {
  const ADDED = [
    "demo/demo-entry-0a1b2c3d.js",
    "demo/unhashed.js",
    "demo/demo-entry-0a1b2c3d.css",
    "hand-0a1b2c3d.js",
  ];
  beforeAll(() => {
    for (const path of ADDED)
      writeFileSync(join(served, path), `/* ${path} */\n`);
  });
  afterAll(() => {
    for (const path of ADDED) rmSync(join(served, path));
  });

  it.each([
    ["a chunk of the demo", "/demo/demo-entry-0a1b2c3d.js", 200, IMMUTABLE],
    ["a script of the demo with no hash", "/demo/unhashed.js", 200, FILE],
    ["a style of the demo", "/demo/demo-entry-0a1b2c3d.css", 200, FILE],
    // A person can give a file of the site such a name and edit it later.
    ["a file outside the demo named so", "/hand-0a1b2c3d.js", 200, FILE],
    // A deploy removed it, and a later one can bring it back.
    [
      "a chunk that is gone",
      "/demo/demo-entry-9z8y7x6w.js",
      404,
      "public, max-age=60",
    ],
  ])("%s", async (_name, path, status, cache) => {
    const handle = await site();
    const res = await handle(
      new Request(`https://isomux.com${path}`, { headers: { accept: "*/*" } }),
    );
    await res.arrayBuffer();
    expect({
      status: res.status,
      cache: res.headers.get("cache-control"),
    }).toEqual({ status, cache });
  });
});

describe("chat through the site host", () => {
  it("streams the answer with no-store", async () => {
    globalThis.fetch = (async (url: string) =>
      String(url) === "https://api.anthropic.com/v1/messages"
        ? new Response(
            `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "Hi." } })}\n\n`,
          )
        : new Response(null, { status: 204 })) as unknown as typeof fetch;
    try {
      const res = await (
        await site()
      )(
        new Request("https://isomux.com/api/chat", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": "192.0.2.250",
          },
          body: JSON.stringify({ messages: [{ role: "user", content: "Hi" }] }),
        }),
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/event-stream");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.text()).toContain('"text":"Hi."');
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("answers 500 with a body and no-store when a function throws", async () => {
    const boom = mkdtempSync(join(tmpdir(), "site-host-boom-"));
    try {
      mkdirSync(join(boom, "site"));
      writeFileSync(join(boom, "site/index.html"), "<p>home</p>");
      mkdirSync(join(boom, "api"));
      writeFileSync(
        join(boom, "api/boom.ts"),
        'export default function () { throw new Error("boom"); }\n',
      );
      const handle = await createSiteHandler({
        root: boom,
        routes: { outputDirectory: "site", cleanUrls: true },
      });
      // The fixture serves its page, so the 500 below comes from the function.
      expect((await handle(new Request("https://isomux.com/"))).status).toBe(
        200,
      );
      const res = await handle(new Request("https://isomux.com/api/boom"));
      expect(res.status).toBe(500);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect((await res.text()).length).toBeGreaterThan(0);
    } finally {
      rmSync(boom, { recursive: true, force: true });
    }
  });
});

describe("serveSite", () => {
  it("serves on a Unix socket, takes the host from Host and the visitor from X-Forwarded-For", async () => {
    const handle = await site();
    const socket = join(root, "site.sock");
    const server = serveSite(handle, { unix: socket });
    try {
      const get = (url: string, headers: Record<string, string> = {}) =>
        fetch(url, { unix: socket, redirect: "manual", headers } as never);
      const home = await get("http://isomux.com/");
      expect(home.status).toBe(200);
      expect(sha256(new Uint8Array(await home.arrayBuffer()))).toBe(
        sha256(readFileSync(join(served, "index.html"))),
      );
      const www = await get("http://www.isomux.com/docs/hosting?x=1");
      expect(www.status).toBe(308);
      expect(www.headers.get("location")).toBe(
        "https://isomux.com/docs/hosting?x=1",
      );

      // Caddy sets X-Forwarded-For; the limit counts the visitor it names.
      const post = (ip: string) =>
        fetch("http://isomux.com/api/chat", {
          unix: socket,
          method: "POST",
          headers: { "x-forwarded-for": ip },
          body: "{",
        } as never);
      for (let n = 0; n < 5; n++)
        expect((await post("192.0.2.251")).status).toBe(400);
      expect((await post("192.0.2.251")).status).toBe(429);
      expect((await post("192.0.2.252")).status).toBe(400);
    } finally {
      await server.stop(true);
    }
  });

  it("serves on a TCP port", async () => {
    const server = serveSite(await site(), { port: 0, hostname: "127.0.0.1" });
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/robots.txt`);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(
        readFileSync(join(served, "robots.txt"), "utf8"),
      );
    } finally {
      await server.stop(true);
    }
  });
});
