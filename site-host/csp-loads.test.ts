// The parts of site-host/csp-loads.ts that the site-wide walk in
// server.test.ts cannot pin with today's pages: source matching the pages do
// not use yet, and loads of element kinds no page has yet.

import { describe, expect, it } from "bun:test";
import { cspAllows, parseCsp, resourceLoads, type Load } from "./csp-loads.ts";

const SELF = "https://isomux.com";

describe("parseCsp", () => {
  it("maps each directive, by its lowercase name, to its source list", () => {
    const csp = parseCsp(
      " Default-Src 'self';;img-src  'self' data:  https://a.test ; object-src 'none';upgrade-insecure-requests",
    );
    expect([...csp.entries()]).toStrictEqual([
      ["default-src", ["'self'"]],
      ["img-src", ["'self'", "data:", "https://a.test"]],
      ["object-src", ["'none'"]],
      ["upgrade-insecure-requests", []],
    ]);
  });
});

describe("cspAllows", () => {
  const POLICY = [
    "default-src 'self'",
    "img-src 'self' data: https://*.example.com https://cdn.test:8443/assets/",
    "script-src https://www.googletagmanager.com",
    "connect-src https: http://plain.test",
    "font-src fonts.gstatic.com",
    "object-src 'none'",
  ].join("; ");

  const cases: [string, string, boolean][] = [
    // 'self'
    ["img-src", "/a.png", true],
    ["img-src", "a.png", true],
    ["img-src", "https://isomux.com/a.png", true],
    ["img-src", "https://cloud.isomux.com/a.png", false],
    ["img-src", "https://evil.test/a.png", false],
    // scheme source
    ["img-src", "data:image/png;base64,AAAA", true],
    ["connect-src", "https://anything.test/x", true],
    ["connect-src", "http://other.test/x", false],
    ["connect-src", "http://plain.test/x", true],
    // *. wildcard: any depth of subdomain, never the bare host
    ["img-src", "https://a.example.com/x.png", true],
    ["img-src", "https://a.b.example.com/x.png", true],
    ["img-src", "https://example.com/x.png", false],
    ["img-src", "https://notexample.com/x.png", false],
    // port and path prefix
    ["img-src", "https://cdn.test:8443/assets/x.png", true],
    ["img-src", "https://cdn.test/assets/x.png", false],
    ["img-src", "https://cdn.test:8443/other/x.png", false],
    // host source with no scheme takes the page's
    ["font-src", "https://fonts.gstatic.com/s/x.woff2", true],
    ["font-src", "https://fonts.googleapis.com/s/x.woff2", false],
    // a present directive replaces default-src, even for 'self'
    ["script-src", "https://www.googletagmanager.com/gtag/js?id=G-1", true],
    ["script-src", "/analytics.js", false],
    // an absent one falls back to default-src
    ["style-src", "/a.css", true],
    ["style-src", "https://fonts.googleapis.com/css2", false],
    // 'none'
    ["object-src", "/o.pdf", false],
  ];

  it.each(cases)("%s %s -> %p", (directive, url, allowed) => {
    expect(cspAllows(POLICY, directive, url, SELF)).toBe(allowed);
  });
});

function sorted(loads: Load[]): string[] {
  return loads.map((l) => `${l.directive} ${l.url}`).sort();
}

describe("resourceLoads", () => {
  it("html: each element kind that fetches, under its directive, and nothing that only links", async () => {
    const html = `<!doctype html>
<html>
  <head>
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=X" />
    <link rel="icon" href="/favicon.svg" />
    <link rel="apple-touch-icon" href="/touch.png" />
    <link rel="manifest" href="/site.webmanifest" />
    <link rel="preload" as="font" href="/f.woff2" crossorigin />
    <link rel="preload" as="image" href="/hero.jpg" />
    <link rel="modulepreload" href="/mod.js" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link rel="dns-prefetch" href="https://dns.test" />
    <link rel="canonical" href="https://isomux.com/" />
    <link rel="alternate" hreflang="es" href="https://isomux.com/es/" />
    <meta property="og:image" content="https://og.test/card.png" />
    <script src="https://cdn.test/lib.js"></script>
    <script type="application/ld+json">
      {"image": "https://ld.test/a.png", "x": "fetch('https://ld.test/f')"}
    </script>
    <style>
      @import url("https://cssimport.test/a.css");
      @font-face { font-family: X; src: url(https://fontfile.test/x.woff2) format("woff2"); }
      .hero { background: url("/bg.png"); }
    </style>
  </head>
  <body>
    <a href="https://link.test/">x</a>
    <img src="https://img.test/a.png" srcset="https://img.test/a-1x.png 1x, https://img2.test/a-2x.png 2x" alt="" />
    <picture><source srcset="/p.webp" type="image/webp" /><img src="/p.png" alt="" /></picture>
    <video src="/v.mp4" poster="/v.jpg"><source src="/v.webm" type="video/webm" /></video>
    <audio src="https://audio.test/a.mp3"></audio>
    <iframe src="https://frame.test/embed"></iframe>
    <object data="/o.pdf"></object>
    <embed src="/e.swf" />
    <div style="background-image: url('https://inline.test/bg.png')"></div>
    <script>
      fetch("https://api.github.com/repos/x").then((r) => r.json());
    </script>
  </body>
</html>`;
    expect(sorted(await resourceLoads("html", html))).toStrictEqual(
      [
        "style-src https://fonts.googleapis.com/css2?family=X",
        "img-src /favicon.svg",
        "img-src /touch.png",
        "manifest-src /site.webmanifest",
        "font-src /f.woff2",
        "img-src /hero.jpg",
        "script-src /mod.js",
        "script-src https://cdn.test/lib.js",
        "style-src https://cssimport.test/a.css",
        "font-src https://fontfile.test/x.woff2",
        "img-src /bg.png",
        "img-src https://img.test/a.png",
        "img-src https://img.test/a-1x.png",
        "img-src https://img2.test/a-2x.png",
        "img-src /p.webp",
        "img-src /p.png",
        "media-src /v.mp4",
        "img-src /v.jpg",
        "media-src /v.webm",
        "media-src https://audio.test/a.mp3",
        "frame-src https://frame.test/embed",
        "object-src /o.pdf",
        "object-src /e.swf",
        "img-src https://inline.test/bg.png",
        "connect-src https://api.github.com/repos/x",
      ].sort(),
    );
  });

  it("css: url() under img-src, inside @font-face under font-src, @import under style-src", async () => {
    const css = `@import "https://cssimport.test/b.css";
@font-face {
  font-family: Y;
  src: url("/fonts/y.woff2") format("woff2"), url('https://fontfile.test/y.woff') format("woff");
}
.a { background: url(data:image/svg+xml;base64,AAAA) no-repeat; }
.b { mask: url( "https://mask.test/m.svg" ); }
`;
    expect(sorted(await resourceLoads("css", css))).toStrictEqual(
      [
        "style-src https://cssimport.test/b.css",
        "font-src /fonts/y.woff2",
        "font-src https://fontfile.test/y.woff",
        "img-src data:image/svg+xml;base64,AAAA",
        "img-src https://mask.test/m.svg",
      ].sort(),
    );
  });

  it("js: fetch and .src of a created element by their leading literal; an absolute .src on an element it cannot name is unknown", async () => {
    const js = `var MEASUREMENT_ID = "G-1";
var tag = document.createElement("script");
tag.async = true;
tag.src = "https://www.googletagmanager.com/gtag/js?id=" + MEASUREMENT_ID;
const pixel = document.createElement('img');
pixel.src = 'https://pixel.test/p.gif';
const link = document.createElement("a");
link.href = "https://nav.test/";
someElement.src = "https://mystery.test/x";
fetch("https://api.github.com/repos/nmamano/isomux").then(function () {});
fetch("/api/chat", { method: "POST" });
fetch(base + "/x");
`;
    expect(sorted(await resourceLoads("js", js))).toStrictEqual(
      [
        "script-src https://www.googletagmanager.com/gtag/js?id=",
        "img-src https://pixel.test/p.gif",
        "unknown https://mystery.test/x",
        "connect-src https://api.github.com/repos/nmamano/isomux",
        "connect-src /api/chat",
      ].sort(),
    );
  });
});
