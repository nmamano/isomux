// The "Powered by Isomux" mark of public apps (task e48158dc): one link to
// isomux.com in the bottom left corner of each page of a public app that a
// person opens directly. It has no script and loads nothing, so Isomux hears
// of a visitor only after a click.
//
// It sits in a declarative shadow root. An important rule in there beats an
// important rule of the page, so the app's styles do not reach it by accident.
// The z-index is low on purpose: the app's dialogs, and its bars with a
// z-index, stay above the mark.

import { plainHtmlPage } from "./app-view-script.ts";

const STYLE =
  `:host{all:initial!important;color-scheme:inherit!important;position:fixed!important;z-index:1!important;` +
  `left:max(8px,env(safe-area-inset-left))!important;bottom:max(8px,env(safe-area-inset-bottom))!important}` +
  // The plain colors are for a browser without light-dark().
  `a{display:flex;align-items:center;gap:5px;box-sizing:border-box;height:24px;padding:0 9px 0 7px;` +
  `border:1px solid #00000024;border-radius:12px;font:500 11px/1 system-ui,sans-serif;white-space:nowrap;` +
  `text-decoration:none;color:#4b5563;background:#fffffff0;color:light-dark(#4b5563,#b6bec9);` +
  `background:light-dark(#fffffff0,#1b2027f0);border-color:light-dark(#00000024,#ffffff2e)}` +
  `a:hover{color:light-dark(#111827,#fff)}` +
  `a:focus-visible{outline:2px solid #209050;outline-offset:2px}` +
  `svg{width:14px;height:14px;flex:none}` +
  `@media print{:host{display:none!important}}`;

const STYLE_SOURCE = `'sha256-${new Bun.CryptoHasher("sha256")
  .update(STYLE)
  .digest("base64")}'`;

// The cube of site/favicon.svg, without its prompt: unreadable at this size.
const LOGO =
  `<svg viewBox="0 0 32 32" aria-hidden="true">` +
  `<path fill="#209050" d="M2 10l14 8v12L2 22z"/>` +
  `<path fill="#186840" d="M30 10l-14 8v12l14-8z"/>` +
  `<path fill="#0d1117" d="M16 8l8 4.5-8 4.5-8-4.5z"/>` +
  `<path fill="#3AC874" d="M16 2L2 10l6 2.5L16 8z"/>` +
  `<path fill="#4BE88A" d="M16 2l14 8-6 2.5L16 8z"/>` +
  `<path fill="#30B76A" d="M2 10l14 8v-1l-8-4.5z"/>` +
  `<path fill="#41D57E" d="M30 10l-14 8v-1l8-4.5z"/></svg>`;

// `hidden` holds until the style runs: where a policy blocks the style, the
// page has no mark, not loose text.
const MARK =
  `<isomux-mark hidden><template shadowrootmode="open"><style>${STYLE}</style>` +
  `<a href="https://isomux.com" target="_blank" rel="noopener noreferrer">${LOGO}Powered by Isomux</a>` +
  `</template></isomux-mark>`;

// True for a page that a person opens directly, not in a frame: the only
// request whose answer may get the mark. A form POST answers with a page too.
export function directDocumentRequest(req: Request): boolean {
  return req.headers.get("Sec-Fetch-Dest") === "document";
}

// A Content-Security-Policy value with the mark's own style allowed, and
// nothing else changed. A hash beside a working 'unsafe-inline' would switch
// that off for the app's styles, so such a policy stays as it is.
function allowMarkStyle(value: string): string {
  return value
    .split(",")
    .map((policy) => {
      const parts = policy.split(";");
      const find = (name: string): number =>
        parts.findIndex(
          (part) => part.trim().split(/\s+/)[0].toLowerCase() === name,
        );
      const own = find("style-src-elem");
      const inherited = find("style-src");
      const governing =
        own !== -1 ? own : inherited !== -1 ? inherited : find("default-src");
      if (governing === -1) return policy;
      const sources = parts[governing].trim().split(/\s+/).slice(1);
      if (
        sources.some((source) => source.toLowerCase() === "'unsafe-inline'") &&
        !sources.some((source) => /^'(?:nonce|sha\d+)-/i.test(source))
      )
        return policy;
      const directive = [
        "style-src-elem",
        ...sources.filter((source) => source.toLowerCase() !== "'none'"),
        STYLE_SOURCE,
      ].join(" ");
      if (own !== -1)
        return parts
          .map((part, i) => (i === own ? ` ${directive}` : part))
          .join(";")
          .trim();
      return `${policy.trim().replace(/;$/, "")}; ${directive}`;
    })
    .join(",");
}

// The upstream response with the mark appended, or the same response when it
// is not a page that Isomux can add to. Runs before the framing policy adds
// its own CSP.
export function injectAppMark(response: Response): Response {
  if (!plainHtmlPage(response)) return response;
  // They describe other bytes. A stored copy must not be confirmed either: it
  // would keep the mark after the app is private again.
  response.headers.delete("Content-Length");
  response.headers.delete("ETag");
  response.headers.delete("Last-Modified");
  for (const name of [
    "Content-Security-Policy",
    // So that the app's report address does not hear of the mark.
    "Content-Security-Policy-Report-Only",
  ]) {
    const policy = response.headers.get(name);
    if (policy !== null) response.headers.set(name, allowMarkStyle(policy));
  }
  return new HTMLRewriter()
    .on("meta[http-equiv]", {
      element(element) {
        if (
          element.getAttribute("http-equiv")?.trim().toLowerCase() !==
          "content-security-policy"
        )
          return;
        const policy = element.getAttribute("content");
        // The rewriter does not decode character references, and their ";"
        // would cut the app's policy in the wrong place.
        if (policy === null || policy.includes("&")) return;
        const allowed = allowMarkStyle(policy);
        if (allowed !== policy) element.setAttribute("content", allowed);
      },
    })
    .onDocument({
      end(end) {
        end.append(MARK, { html: true });
      },
    })
    .transform(response);
}
