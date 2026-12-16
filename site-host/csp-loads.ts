// What a page of isomux.com makes the browser fetch, and whether the page's
// Content Security Policy allows it. site-host/server.test.ts walks every
// served page with these, so a new outside host fails a test instead of being
// blocked in the visitor's browser. Hosts that a third-party script picks at
// run time (gtag.js) are out of reach: only a browser that runs it sees them.

/** One fetch a file asks the browser for: the CSP directive that governs it
 * and the URL as written (a relative URL stays relative). A script that sets
 * an absolute URL on an element this file cannot name gives the directive
 * "unknown". */
export type Load = { directive: string; url: string };

/** The directives of a policy, each with its source list. */
export function parseCsp(policy: string): Map<string, string[]> {
  const directives = new Map<string, string[]>();
  for (const part of policy.split(";")) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name) directives.set(name.toLowerCase(), sources);
  }
  return directives;
}

/** Whether `policy` lets a page at origin `self` fetch `url` under
 * `directive`. A directive the policy does not name falls back to
 * default-src; with neither, the fetch is allowed. */
export function cspAllows(
  policy: string,
  directive: string,
  url: string,
  self: string,
): boolean {
  const csp = parseCsp(policy);
  const sources = csp.get(directive) ?? csp.get("default-src");
  if (!sources) return true;
  const page = new URL(self);
  const target = new URL(url, page);
  return sources.some((source) => sourceMatches(source, target, page));
}

function sourceMatches(source: string, url: URL, page: URL): boolean {
  const lower = source.toLowerCase();
  if (lower === "'self'") return url.origin === page.origin;
  // 'none', 'unsafe-inline', nonces and hashes allow no URL.
  if (lower.startsWith("'")) return false;
  if (lower === "*") return /^(https?|wss?):$/.test(url.protocol);
  if (/^[a-z][a-z0-9+.-]*:$/.test(lower)) return schemeMatches(lower, url);
  const host =
    /^(?:([a-z][a-z0-9+.-]*):\/\/)?([^/:]+)(?::(\d+|\*))?(\/.*)?$/.exec(lower);
  if (!host) return false;
  const [, scheme, name, port, path] = host;
  if (!schemeMatches(`${scheme ?? page.protocol.slice(0, -1)}:`, url))
    return false;
  if (name.startsWith("*.")) {
    if (!url.hostname.endsWith(name.slice(1))) return false;
  } else if (url.hostname !== name) return false;
  if (port !== "*" && (port ?? "") !== url.port) return false;
  if (path) {
    const want = decodeURIComponent(path);
    const got = decodeURIComponent(url.pathname);
    if (want.endsWith("/") ? !got.startsWith(want) : got !== want) return false;
  }
  return true;
}

// A source's scheme admits its secure upgrade (http: admits https:).
function schemeMatches(scheme: string, url: URL): boolean {
  if (scheme === url.protocol) return true;
  return (
    (scheme === "http:" && url.protocol === "https:") ||
    (scheme === "ws:" && url.protocol === "wss:")
  );
}

/** The loads one HTML page, stylesheet or script asks for. */
export async function resourceLoads(
  kind: "html" | "css" | "js",
  text: string,
): Promise<Load[]> {
  if (kind === "css") return cssLoads(text);
  if (kind === "js") return jsLoads(text);
  return htmlLoads(text);
}

// A string literal in any of the three quotes; a template literal stops at
// its first ${ so only its fixed prefix counts.
const LITERAL = String.raw`"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|\x60((?:[^\x60\\$]|\\.|\$(?!\{))*)`;

function literal(match: RegExpExecArray, first: number): string {
  return match[first] ?? match[first + 1] ?? match[first + 2] ?? "";
}

// The directive of `<tag>.<attribute> = url` in a script; null when that
// assignment fetches nothing (an anchor's href).
const ELEMENT_DIRECTIVES: Record<string, Record<string, string>> = {
  script: { src: "script-src" },
  img: { src: "img-src" },
  iframe: { src: "frame-src" },
  frame: { src: "frame-src" },
  video: { src: "media-src", poster: "img-src" },
  audio: { src: "media-src" },
  source: { src: "media-src" },
  track: { src: "media-src" },
  embed: { src: "object-src" },
  object: { data: "object-src" },
  input: { src: "img-src" },
};

function jsLoads(text: string): Load[] {
  const loads: Load[] = [];
  const tags = new Map<string, string>();
  const created =
    /([A-Za-z_$][\w$]*)\s*=\s*document\.createElement\(\s*["'](\w+)["']\s*\)/g;
  for (const m of text.matchAll(created)) tags.set(m[1], m[2].toLowerCase());

  const fetches = new RegExp(String.raw`\bfetch\(\s*(?:${LITERAL})`, "g");
  for (let m; (m = fetches.exec(text));)
    loads.push({ directive: "connect-src", url: literal(m, 1) });

  const assigns = new RegExp(
    String.raw`([A-Za-z_$][\w$]*)\.(src|href|poster|data)\s*=\s*(?:${LITERAL})`,
    "g",
  );
  for (let m; (m = assigns.exec(text));) {
    const url = literal(m, 3);
    const tag = tags.get(m[1]);
    if (tag) {
      const directive = ELEMENT_DIRECTIVES[tag]?.[m[2]];
      if (directive) loads.push({ directive, url });
      else if (!(tag === "a" || tag === "area") && isAbsolute(url))
        loads.push({ directive: "unknown", url });
    } else if (m[1] !== "location" && isAbsolute(url)) {
      loads.push({ directive: "unknown", url });
    }
  }
  return loads;
}

function isAbsolute(url: string): boolean {
  return /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(url);
}

function cssLoads(text: string): Load[] {
  // Comments and @import rules out of the way first, keeping offsets.
  const blank = (s: string) => s.replace(/[^\n]/g, " ");
  let css = text.replace(/\/\*[\s\S]*?\*\//g, blank);
  const loads: Load[] = [];
  css = css.replace(
    /@import\s+(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)|"([^"]*)"|'([^']*)')[^;]*;?/gi,
    (rule, ...m: (string | undefined)[]) => {
      const url = m.slice(0, 5).find((v) => v !== undefined) ?? "";
      loads.push({ directive: "style-src", url });
      return blank(rule);
    },
  );
  const fontFaces: [number, number][] = [];
  for (const m of css.matchAll(/@font-face\s*\{[^}]*\}/gi))
    fontFaces.push([m.index, m.index + m[0].length]);
  for (const m of css.matchAll(
    /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s"']*))\s*\)/gi,
  )) {
    const url = m[1] ?? m[2] ?? m[3] ?? "";
    if (!url) continue;
    const inFont = fontFaces.some(([a, b]) => m.index >= a && m.index < b);
    loads.push({ directive: inFont ? "font-src" : "img-src", url });
  }
  return loads;
}

// The candidate URLs of a srcset (HTML's parse, without the descriptors).
function srcsetUrls(srcset: string): string[] {
  const urls: string[] = [];
  let i = 0;
  while (i < srcset.length) {
    while (i < srcset.length && /[\s,]/.test(srcset[i])) i++;
    let end = i;
    while (end < srcset.length && !/\s/.test(srcset[end])) end++;
    let url = srcset.slice(i, end);
    const listEnd = url.endsWith(",");
    url = url.replace(/,+$/, "");
    if (url) urls.push(url);
    i = end;
    if (listEnd) continue;
    // Skip the descriptors up to the next comma.
    while (i < srcset.length && srcset[i] !== ",") i++;
  }
  return urls;
}

const JS_TYPES = new Set([
  "",
  "module",
  "text/javascript",
  "application/javascript",
  "text/ecmascript",
  "application/ecmascript",
]);

const PRELOAD_DIRECTIVES: Record<string, string> = {
  font: "font-src",
  image: "img-src",
  style: "style-src",
  script: "script-src",
  fetch: "connect-src",
  audio: "media-src",
  video: "media-src",
  track: "media-src",
};

async function htmlLoads(html: string): Promise<Load[]> {
  const loads: Load[] = [];
  const add = (directive: string, url: string | null) => {
    if (url) loads.push({ directive, url: url.trim() });
  };
  const inlineCss: string[] = [];
  const inlineJs: string[] = [];
  // <source> fetches an image in <picture>, media in <video> and <audio>.
  let media = 0;
  let picture = 0;
  const nest = (
    el: HTMLRewriterTypes.Element,
    open: () => void,
    close: () => void,
  ) => {
    open();
    el.onEndTag(close);
  };

  const rewriter = new HTMLRewriter()
    .on("img, input[type=image i]", {
      element(el) {
        add("img-src", el.getAttribute("src"));
        for (const url of srcsetUrls(el.getAttribute("srcset") ?? ""))
          add("img-src", url);
      },
    })
    .on("picture", {
      element(el) {
        nest(
          el,
          () => picture++,
          () => picture--,
        );
      },
    })
    .on("video, audio", {
      element(el) {
        add("media-src", el.getAttribute("src"));
        add("img-src", el.getAttribute("poster"));
        if (el.selfClosing) return;
        nest(
          el,
          () => media++,
          () => media--,
        );
      },
    })
    .on("source", {
      element(el) {
        const directive = picture > 0 && media === 0 ? "img-src" : "media-src";
        add(directive, el.getAttribute("src"));
        for (const url of srcsetUrls(el.getAttribute("srcset") ?? ""))
          add(directive, url);
      },
    })
    .on("track", {
      element(el) {
        add("media-src", el.getAttribute("src"));
      },
    })
    .on("iframe, frame", {
      element(el) {
        add("frame-src", el.getAttribute("src"));
      },
    })
    .on("object", {
      element(el) {
        add("object-src", el.getAttribute("data"));
      },
    })
    .on("embed", {
      element(el) {
        add("object-src", el.getAttribute("src"));
      },
    })
    .on("link[href]", {
      element(el) {
        const rel = (el.getAttribute("rel") ?? "").toLowerCase().split(/\s+/);
        const href = el.getAttribute("href");
        if (rel.includes("stylesheet")) add("style-src", href);
        else if (rel.includes("icon") || rel.includes("apple-touch-icon"))
          add("img-src", href);
        else if (rel.includes("manifest")) add("manifest-src", href);
        else if (rel.includes("modulepreload")) add("script-src", href);
        else if (rel.includes("preload")) {
          const as = (el.getAttribute("as") ?? "").toLowerCase();
          const directive = PRELOAD_DIRECTIVES[as];
          if (directive) add(directive, href);
        }
      },
    })
    .on("script", {
      element(el) {
        const src = el.getAttribute("src");
        if (src !== null) return add("script-src", src);
        const type = (el.getAttribute("type") ?? "").trim().toLowerCase();
        if (!JS_TYPES.has(type)) return;
        let body = "";
        el.onEndTag(() => {
          inlineJs.push(body);
        });
        scriptText = (chunk) => (body += chunk);
      },
      text(chunk) {
        scriptText?.(chunk.text);
        if (chunk.lastInTextNode) scriptText = null;
      },
    })
    .on("style", {
      text(chunk) {
        styleText += chunk.text;
        if (chunk.lastInTextNode) {
          inlineCss.push(styleText);
          styleText = "";
        }
      },
    })
    .on("[style]", {
      element(el) {
        inlineCss.push(el.getAttribute("style") ?? "");
      },
    });
  let scriptText: ((chunk: string) => void) | null = null;
  let styleText = "";
  await rewriter.transform(new Response(html)).text();

  for (const css of inlineCss) loads.push(...cssLoads(css));
  for (const js of inlineJs) loads.push(...jsLoads(js));
  return loads;
}
